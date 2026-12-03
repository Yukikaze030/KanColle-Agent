import fs from "node:fs";
import path from "node:path";
import v8 from "node:v8";
import { describe, expect, it } from "vitest";
import { readIndexedDb, readLocalStorage } from "../src/idb.js";
import { crc32c, LevelDbChangedError, readLevelDb, snappyDecompress } from "../src/leveldb.js";
import { deserializeV8 } from "../src/v8.js";
import { logFile, tableFile, tempDir, writeDameconData, writeManifest } from "./fixtures.js";

const b = (s: string) => Buffer.from(s, "latin1");

describe("snappy", () => {
  it("expands literals and back-references", () => {
    // 12 bytes: literal "abcd", then copy 8 bytes from 4 back
    const compressed = Buffer.from([12, 0x0c, ...b("abcd"), 0x11, 4]);
    expect(snappyDecompress(compressed).toString()).toBe("abcdabcdabcd");
  });

  it("rejects a back-reference before the start", () => {
    expect(() => snappyDecompress(Buffer.from([8, 0x11, 4]))).toThrow();
  });
});

describe("LevelDB", () => {
  it("computes CRC-32C like LevelDB", () => {
    expect(crc32c(Buffer.from("123456789"))).toBe(0xe3069283);
  });

  it("reads only the files the MANIFEST lists as live", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "000005.ldb"), tableFile([{ key: b("a"), seq: 1, value: b("obsolete") }]));
    fs.writeFileSync(path.join(dir, "000007.ldb"), tableFile([{ key: b("b"), seq: 2, value: b("live") }]));
    fs.writeFileSync(path.join(dir, "000003.log"), logFile([{ seq: 1, puts: [[b("c"), b("compacted log")]] }]));
    fs.writeFileSync(path.join(dir, "000008.log"), logFile([{ seq: 3, puts: [[b("d"), b("current log")]] }]));
    writeManifest(dir, [{ newFiles: [5], logNumber: 3 }, { newFiles: [7], deletedFiles: [5], logNumber: 8 }]);
    expect([...readLevelDb(dir).entries.keys()].sort()).toEqual(["b", "d"]);
  });

  it("reports a change underneath when a live table is gone or unfinished", () => {
    const dir = tempDir();
    writeManifest(dir, [{ newFiles: [9], logNumber: 1 }]);
    expect(() => readLevelDb(dir)).toThrow(LevelDbChangedError);
    const table = tableFile([{ key: b("a"), seq: 1, value: b("x") }]);
    fs.writeFileSync(path.join(dir, "000009.ldb"), table.subarray(0, table.length - 10));
    expect(() => readLevelDb(dir)).toThrow(LevelDbChangedError);
  });

  it("skips an unfinished table when there's no MANIFEST", () => {
    const dir = tempDir();
    const table = tableFile([{ key: b("a"), seq: 1, value: b("x") }]);
    fs.writeFileSync(path.join(dir, "000009.ldb"), table.subarray(0, table.length - 10));
    fs.writeFileSync(path.join(dir, "000010.log"), logFile([{ seq: 2, puts: [[b("b"), b("y")]] }]));
    expect([...readLevelDb(dir).entries.keys()]).toEqual(["b"]);
  });

  it("loses only the rest of the block around a damaged log record", () => {
    const dir = tempDir();
    // the damaged record spans into the second block; the next record starts after it there
    const log = logFile([{ seq: 1, puts: [[b("bad"), Buffer.alloc(40_000, "x")]] }, { seq: 2, puts: [[b("good"), b("2")]] }]);
    log[10] = log[10]! ^ 0xff; // inside the first fragment
    fs.writeFileSync(path.join(dir, "000003.log"), log);
    expect([...readLevelDb(dir).entries.keys()]).toEqual(["good"]);
  });

  it("takes the newest value of each key across tables and logs, and drops deleted keys", () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, "000005.ldb"),
      tableFile([
        { key: b("a"), seq: 1, value: b("old") },
        { key: b("b"), seq: 2, value: b("kept") },
        { key: b("c"), seq: 3, value: b("gone") },
      ]),
    );
    fs.writeFileSync(
      path.join(dir, "000006.log"),
      logFile([{ seq: 10, puts: [[b("a"), b("new")], [b("c"), null], [b("d"), b("added")]] }]),
    );
    const { entries } = readLevelDb(dir);
    expect(Object.fromEntries([...entries].map(([k, v]) => [k, v.toString()]))).toEqual({ a: "new", b: "kept", d: "added" });
  });

  it("reassembles records split across log blocks", () => {
    const dir = tempDir();
    const big = Buffer.alloc(80_000, "x");
    fs.writeFileSync(path.join(dir, "000003.log"), logFile([{ seq: 1, puts: [[b("small"), b("1")]] }, { seq: 2, puts: [[b("big"), big]] }]));
    const { entries } = readLevelDb(dir);
    expect(entries.get("big")?.length).toBe(80_000);
    expect(entries.get("small")?.toString()).toBe("1");
  });

  it("reads a log whose MANIFEST-listed file is gone only after it reappears", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "000003.log"), logFile([{ seq: 1, puts: [[b("a"), b("1")]] }]));
    writeManifest(dir, [{ logNumber: 4 }]);
    expect(() => readLevelDb(dir)).toThrow(LevelDbChangedError);
  });

  it("ignores a record still being written at the end of the log", () => {
    const dir = tempDir();
    const log = logFile([{ seq: 1, puts: [[b("done"), b("1")]] }, { seq: 2, puts: [[b("half"), b("2")]] }]);
    fs.writeFileSync(path.join(dir, "000003.log"), log.subarray(0, log.length - 3));
    expect([...readLevelDb(dir).entries.keys()]).toEqual(["done"]);
  });
});

describe("V8 deserializer", () => {
  const cases: [string, unknown][] = [
    ["plain record", { hour: 498939, type: "sortie258", data: [-122, -92, 0], hq: "11171492" }],
    ["nested arrays and objects", { fleet: [{ mst_id: 145, stats: { ev: 85 }, equip: [407, 0, -1] }], empty: [], o: {} }],
    ["numbers", [0, -1, 2 ** 31, -(2 ** 31) - 1, 1.5, -0.25, Number.MAX_SAFE_INTEGER, 1e300]],
    ["strings", ["", "ascii", "日本語の艦名", "Ünïcödé", "emoji 🚢"]],
    ["primitives", [true, false, null, undefined]],
    ["dates", { at: new Date(1796280413000) }],
    ["integer-like keys", { 1: "a", 22: "b", x: "c" }],
    ["maps and sets", { m: new Map<unknown, unknown>([["k", 1], [2, [3]]]), s: new Set(["a", 1]) }],
    ["bigint", { n: 2n ** 70n, m: -5n }],
  ];
  for (const [name, value] of cases) {
    it(`round-trips ${name} from node:v8`, () => {
      expect(deserializeV8(v8.serialize(value))).toEqual(value);
    });
  }

  it("reads typed arrays, including two views onto one buffer", () => {
    // V8's own format for views (Node's v8.serialize writes them as Node host objects instead)
    const native = (value: unknown) => {
      const serializer = new v8.Serializer();
      serializer.writeHeader();
      serializer.writeValue(value);
      return serializer.releaseBuffer();
    };
    const buffer = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]).buffer;
    const result = deserializeV8(native({ a: new Uint8Array(buffer, 0, 4), b: new Uint8Array(buffer, 4, 4) })) as Record<string, Uint8Array>;
    expect([...result.a!]).toEqual([1, 2, 3, 4]);
    expect([...result.b!]).toEqual([5, 6, 7, 8]);
    expect([...(deserializeV8(native(new Uint8Array([1, 2, 3]))) as Uint8Array)]).toEqual([1, 2, 3]);
  });

  it("reads one-byte strings as Latin-1, not windows-1252", () => {
    expect(deserializeV8(v8.serialize("\u0085\u0080\u00ff"))).toBe("\u0085\u0080\u00ff");
  });

  it("keeps sparse array holes", () => {
    const sparse: unknown[] = [];
    sparse[3] = "x";
    const result = deserializeV8(v8.serialize(sparse)) as unknown[];
    expect(result.length).toBe(4);
    expect(result[3]).toBe("x");
    expect(0 in result).toBe(false);
  });

  it("resolves references to an object seen earlier", () => {
    const shared = { id: 1 };
    const result = deserializeV8(v8.serialize({ a: shared, b: shared })) as { a: unknown; b: unknown };
    expect(result.a).toBe(result.b);
  });

  it("reads format version 16, which Electron 44 writes", () => {
    // {"hour": 498939, "hq": "1"} as V8 16 serializes it
    const bytes = Buffer.from([0xff, 0x10, 0x6f, 0x22, 4, ...b("hour"), 0x49, 0xf6, 0xf3, 0x3c, 0x22, 2, ...b("hq"), 0x22, 1, ...b("1"), 0x7b, 2]);
    expect(deserializeV8(bytes)).toEqual({ hour: 498939, hq: "1" });
  });

  it("throws on host objects instead of guessing", () => {
    expect(() => deserializeV8(Buffer.from([0xff, 0x0f, 0x5c]))).toThrow(/unsupported/);
  });
});

describe("IndexedDB and localStorage", () => {
  const extensionId = "abcdefghijklmnopabcdefghijklmnop";

  it("decodes KC3Kai's object stores in key order", () => {
    const dir = tempDir();
    writeDameconData(dir, {
      extensionId,
      stores: { sortie: [{ id: 1, world: 2 }, { id: 2, world: 5 }], battle: [{ sortie_id: 1, rating: "S" }] },
      localStorage: {},
    });
    const idbDir = path.join(dir, "userdata", "IndexedDB", `chrome-extension_${extensionId}_0.indexeddb.leveldb`);
    const { databases, skipped } = readIndexedDb(idbDir);
    expect(skipped).toEqual([]);
    const kc3 = databases.get("KC3")!;
    expect(kc3.stores.get("sortie")!()).toEqual([{ id: 1, world: 2 }, { id: 2, world: 5 }]);
    expect(kc3.stores.get("battle")!()).toEqual([{ id: 1, sortie_id: 1, rating: "S" }]); // key put back
  });

  it("decodes a database id above 127 as Chromium writes it", () => {
    const dir = tempDir();
    writeDameconData(dir, { extensionId, databaseId: 200, stores: { sortie: [{ id: 1 }] }, localStorage: {} });
    const idbDir = path.join(dir, "userdata", "IndexedDB", `chrome-extension_${extensionId}_0.indexeddb.leveldb`);
    expect(readIndexedDb(idbDir).databases.get("KC3")!.stores.get("sortie")!()).toEqual([{ id: 1 }]);
  });

  it("puts generated keys back into records stored without them", () => {
    const dir = tempDir();
    writeDameconData(dir, { extensionId, stores: { battle: [{ rating: "S" }, { id: 9, rating: "A" }] }, localStorage: {} });
    const idbDir = path.join(dir, "userdata", "IndexedDB", `chrome-extension_${extensionId}_0.indexeddb.leveldb`);
    expect(readIndexedDb(idbDir).databases.get("KC3")!.stores.get("battle")!()).toEqual([{ id: 1, rating: "S" }, { id: 9, rating: "A" }]);
  });

  it("lists a database and its stores before they have any records", () => {
    const dir = tempDir();
    writeDameconData(dir, { extensionId, stores: { sortie: [] }, localStorage: {} });
    const idbDir = path.join(dir, "userdata", "IndexedDB", `chrome-extension_${extensionId}_0.indexeddb.leveldb`);
    expect(readIndexedDb(idbDir).databases.get("KC3")!.stores.get("sortie")!()).toEqual([]);
  });

  it("reads one origin's localStorage, parsing JSON values", () => {
    const dir = tempDir();
    writeDameconData(dir, { extensionId, stores: {}, localStorage: { ships: { x1: { rosterId: 1 } }, gameVersion: "6.1.2" } });
    const { items } = readLocalStorage(path.join(dir, "userdata", "Local Storage", "leveldb"), `chrome-extension://${extensionId}`);
    expect(items).toEqual({ ships: { x1: { rosterId: 1 } }, gameVersion: "6.1.2" });
  });
});
