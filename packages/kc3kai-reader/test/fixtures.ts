// Builders for synthetic LevelDB / IndexedDB / localStorage data in the layouts Chromium writes.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import v8 from "node:v8";
import { crc32c, maskCrc } from "../src/leveldb.js";

export function varint(n: number): Buffer {
  const out: number[] = [];
  do {
    let b = n % 128;
    n = Math.floor(n / 128);
    if (n > 0) b |= 0x80;
    out.push(b);
  } while (n > 0);
  return Buffer.from(out);
}

export type Put = [key: Buffer, value: Buffer | null];

/** A write-ahead log holding one batch per call, records split across 32 KiB blocks as LevelDB does. */
export function logFile(batches: { seq: number; puts: Put[] }[]): Buffer {
  return logOf(
    batches.map(({ seq, puts }) => {
      const parts = [Buffer.alloc(12)];
      parts[0]!.writeBigUInt64LE(BigInt(seq), 0);
      parts[0]!.writeUInt32LE(puts.length, 8);
      for (const [key, value] of puts) {
        parts.push(Buffer.from([value ? 1 : 0]), varint(key.length), key);
        if (value) parts.push(varint(value.length), value);
      }
      return Buffer.concat(parts);
    }),
  );
}

/** Log-format file of raw records (write batches, or version edits for a MANIFEST). */
export function logOf(records: Buffer[]): Buffer {
  const BLOCK = 32768;
  const out: Buffer[] = [];
  let offset = 0;
  const record = (type: number, data: Buffer) => {
    const header = Buffer.alloc(7);
    header.writeUInt32LE(maskCrc(crc32c(Buffer.from([type]), data)), 0);
    header.writeUInt16LE(data.length, 4);
    header[6] = type;
    out.push(header, data);
    offset += 7 + data.length;
  };
  for (const recordData of records) {
    let data = recordData;
    let first = true;
    while (true) {
      let left = BLOCK - (offset % BLOCK);
      if (left < 7) {
        out.push(Buffer.alloc(left));
        offset += left;
        left = BLOCK;
      }
      const room = left - 7;
      if (data.length <= room) {
        record(first ? 1 : 4, data);
        break;
      }
      record(first ? 2 : 3, data.subarray(0, room));
      data = data.subarray(room);
      first = false;
    }
  }
  return Buffer.concat(out);
}

function block(entries: [Buffer, Buffer][]): Buffer {
  const parts: Buffer[] = [];
  for (const [key, value] of entries) parts.push(varint(0), varint(key.length), varint(value.length), key, value);
  const restarts = Buffer.alloc(8);
  restarts.writeUInt32LE(0, 0);
  restarts.writeUInt32LE(1, 4);
  return Buffer.concat([...parts, restarts]);
}

/** An SSTable with one uncompressed data block. Entries must be sorted; seq numbers per entry. */
export function tableFile(entries: { key: Buffer; seq: number; value: Buffer | null }[]): Buffer {
  const internal = entries.map(({ key, seq, value }): [Buffer, Buffer] => {
    const trailer = Buffer.alloc(8);
    trailer.writeBigUInt64LE((BigInt(seq) << 8n) | (value ? 1n : 0n));
    return [Buffer.concat([key, trailer]), value ?? Buffer.alloc(0)];
  });
  const withTrailer = (b: Buffer) => {
    const trailer = Buffer.alloc(5); // compression 0 (none), then the masked CRC of block + type
    trailer.writeUInt32LE(maskCrc(crc32c(b, trailer.subarray(0, 1))), 1);
    return Buffer.concat([b, trailer]);
  };
  const data = block(internal);
  const meta = block([]);
  const handle = (offset: number, size: number) => Buffer.concat([varint(offset), varint(size)]);
  const index = block([[internal.at(-1)![0], handle(0, data.length)]]);
  const metaOffset = data.length + 5;
  const indexOffset = metaOffset + meta.length + 5;
  const footer = Buffer.alloc(48);
  Buffer.concat([handle(metaOffset, meta.length), handle(indexOffset, index.length)]).copy(footer);
  Buffer.from("57fb808b247547db", "hex").copy(footer, 40);
  return Buffer.concat([withTrailer(data), withTrailer(meta), withTrailer(index), footer]);
}

/** CURRENT + MANIFEST naming the live tables and the log in use, as LevelDB keeps them. */
export function writeManifest(dir: string, edits: { newFiles?: number[]; deletedFiles?: number[]; logNumber?: number }[]) {
  const records = edits.map(({ newFiles = [], deletedFiles = [], logNumber }) => {
    const parts: Buffer[] = [];
    if (logNumber !== undefined) parts.push(varint(2), varint(logNumber));
    for (const n of deletedFiles) parts.push(varint(6), varint(0), varint(n));
    for (const n of newFiles) parts.push(varint(7), varint(0), varint(n), varint(100), varint(1), Buffer.from("a"), varint(1), Buffer.from("z"));
    return Buffer.concat(parts);
  });
  fs.writeFileSync(path.join(dir, "MANIFEST-000002"), logOf(records));
  fs.writeFileSync(path.join(dir, "CURRENT"), "MANIFEST-000002\n");
}

export function tempDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "kc3kai-reader-test-"));
}

// ---- IndexedDB

const utf16be = (s: string) => Buffer.from(s, "utf16le").swap16();
const stringWithLength = (s: string) => Buffer.concat([varint(s.length), utf16be(s)]);

export function keyPrefix(database: number, store: number, index: number): Buffer {
  return Buffer.from([0, database, store, index]); // every id fits in one byte here
}

export function databaseNameKey(origin: string, name: string): Buffer {
  return Buffer.concat([keyPrefix(0, 0, 0), Buffer.from([201]), stringWithLength(origin), stringWithLength(name)]);
}

export function storeNameKey(database: number, store: number): Buffer {
  return Buffer.concat([keyPrefix(database, 0, 0), Buffer.from([50]), varint(store), Buffer.from([0])]);
}

export function storeKeyPathKey(database: number, store: number): Buffer {
  return Buffer.concat([keyPrefix(database, 0, 0), Buffer.from([50]), varint(store), Buffer.from([1])]);
}

export function recordKey(database: number, store: number, id: number): Buffer {
  const number = Buffer.alloc(9);
  number[0] = 3;
  number.writeDoubleLE(id, 1);
  return Buffer.concat([keyPrefix(database, store, 1), number]);
}

/** A record value the way Chromium stores it: IDB version, Blink envelope with trailer tag, V8 data. */
export function recordValue(value: unknown): Buffer {
  return Buffer.concat([varint(1), Buffer.from([0xff, 0x15, 0xfe]), Buffer.alloc(12), v8.serialize(value)]);
}

export interface FakeKc3 {
  extensionId: string;
  /** IndexedDB's id for the KC3 database (one byte here); above 127 it tells a fixed-width int from a varint */
  databaseId?: number;
  /** KC3Kai's own quest data by language ("jp", "scn"), written where the web store keeps the extension */
  questLang?: Record<string, Record<string, { code?: string; name: string }>>;
  stores: Record<string, unknown[]>;
  localStorage: Record<string, unknown>;
}

/** Writes a Damecon data folder (userdata/IndexedDB + Local Storage) holding a fake KC3Kai. */
export function writeDameconData(dataDir: string, kc3: FakeKc3) {
  const origin = `chrome-extension://${kc3.extensionId}`;
  const idbDir = path.join(dataDir, "userdata", "IndexedDB", `chrome-extension_${kc3.extensionId}_0.indexeddb.leveldb`);
  const lsDir = path.join(dataDir, "userdata", "Local Storage", "leveldb");
  fs.mkdirSync(idbDir, { recursive: true });
  fs.mkdirSync(lsDir, { recursive: true });

  const id = kc3.databaseId ?? 1;
  const puts: Put[] = [[databaseNameKey(origin, "KC3"), Buffer.from([id])]]; // EncodeInt: little-endian, no varint
  Object.entries(kc3.stores).forEach(([name, records], i) => {
    puts.push([storeNameKey(id, i + 1), utf16be(name)]);
    // typed key path "id", as Chromium writes it for Dexie's "++id"
    puts.push([storeKeyPathKey(id, i + 1), Buffer.concat([Buffer.from([0, 0, 1]), stringWithLength("id")])]);
    records.forEach((record, j) => puts.push([recordKey(id, i + 1, j + 1), recordValue(record)]));
  });
  fs.writeFileSync(path.join(idbDir, "000003.log"), logFile([{ seq: 1, puts }]));

  // Chromium stores a string as Latin-1 (prefix 1) when it can, as UTF-16LE (prefix 0) otherwise
  const encode = (s: string) =>
    /^[\x00-\xff]*$/.test(s)
      ? Buffer.concat([Buffer.from([1]), Buffer.from(s, "latin1")])
      : Buffer.concat([Buffer.from([0]), Buffer.from(s, "utf16le")]);
  const lsPuts: Put[] = Object.entries(kc3.localStorage).map(([key, value]) => [
    Buffer.concat([Buffer.from(`_${origin}\x00`, "latin1"), encode(key)]),
    encode(typeof value === "string" ? value : JSON.stringify(value)),
  ]);
  fs.writeFileSync(path.join(lsDir, "000003.log"), logFile([{ seq: 1, puts: lsPuts }]));

  for (const [lang, quests] of Object.entries(kc3.questLang ?? {})) {
    const dir = path.join(dataDir, "userdata", "Extensions", kc3.extensionId, "35.8.2_0", "data", "lang", "data", lang);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "quests.json"), JSON.stringify(quests));
    fs.writeFileSync(path.join(dataDir, "userdata", "Extensions", kc3.extensionId, "35.8.2_0", "manifest.json"), JSON.stringify({ version: "35.8.2" }));
  }
}
