// Chromium's IndexedDB-on-LevelDB layout, as far as reading object store records needs:
// https://chromium.googlesource.com/chromium/src/+/main/content/browser/indexed_db/docs/leveldb_coding_scheme.md
import { readLevelDb, readVarint, snappyDecompress } from "./leveldb.js";
import { deserializeV8 } from "./v8.js";

export interface IdbDatabase {
  /**
   * object store name → its records in primary key order. Decoded on each call and not kept, so
   * a large history only has to fit in memory one store at a time.
   */
  stores: Map<string, () => unknown[]>;
}

export interface IdbContents {
  databases: Map<string, IdbDatabase>;
  skipped: { where: string; reason: string }[];
  newestWrite: number;
}

interface KeyPrefix {
  database: number;
  store: number;
  index: number;
  rest: Buffer;
}

function intLE(buf: Buffer, pos: number, length: number): number {
  let value = 0;
  for (let i = 0; i < length; i++) value += buf[pos + i]! * 2 ** (8 * i);
  return value;
}

function keyPrefix(key: Buffer): KeyPrefix | null {
  if (key.length < 4) return null;
  const lengths = key[0]!;
  const databaseLength = (lengths >> 5) + 1;
  const storeLength = ((lengths >> 2) & 7) + 1;
  const indexLength = (lengths & 3) + 1;
  let pos = 1;
  if (pos + databaseLength + storeLength + indexLength > key.length) return null;
  const database = intLE(key, pos, databaseLength);
  pos += databaseLength;
  const store = intLE(key, pos, storeLength);
  pos += storeLength;
  const index = intLE(key, pos, indexLength);
  pos += indexLength;
  return { database, store, index, rest: key.subarray(pos) };
}

const utf16be = (buf: Buffer) => Buffer.from(buf).swap16().toString("utf16le");

function stringWithLength(buf: Buffer, pos: number): [string, number] {
  const [chars, start] = readVarint(buf, pos);
  const end = start + chars * 2;
  if (end > buf.length) throw new RangeError("string runs past the end of the key");
  return [utf16be(buf.subarray(start, end)), end];
}

/** Primary key, for ordering records and for putting back into values (see injectKey). */
function idbKey(buf: Buffer): number | string | null {
  const type = buf[0];
  if ((type === 3 || type === 2) && buf.length >= 9) return buf.readDoubleLE(1); // number, date
  if (type === 1) return stringWithLength(buf, 1)[0];
  return null;
}

/** An object store's key path: a raw UTF-16BE string in old databases, typed (0x00 0x00 type …) in newer ones. */
function keyPath(value: Buffer): string | null {
  if (value.length >= 3 && value[0] === 0 && value[1] === 0) {
    return value[2] === 1 ? stringWithLength(value, 3)[0] : null; // only string paths, not null or arrays
  }
  return utf16be(value);
}

/**
 * Chromium stores records of auto-increment stores without the generated key and puts it into the
 * value only when it's read back, so a record that was never written again lacks it (KC3Kai's
 * `++id` stores). Put it back the same way.
 */
function injectKey(value: unknown, path: string | undefined, key: number | string | null) {
  if (!path || key === null || !value || typeof value !== "object") return;
  const parts = path.split(".");
  let target = value as Record<string, unknown>;
  for (const part of parts.slice(0, -1)) {
    const next = target[part];
    if (!next || typeof next !== "object") return;
    target = next as Record<string, unknown>;
  }
  const last = parts.at(-1)!;
  if (!(last in target)) target[last] = key;
}

const VERSION_TAG = 0xff;
const TRAILER_OFFSET_TAG = 0xfe;
// Blink's wrappers for values it moved out of line (IDBValueWrapper)
const REQUIRES_PROCESSING_VERSION = 0x11;
const REPLACE_WITH_BLOB = 0x01;
const COMPRESSED_WITH_SNAPPY = 0x02;

/** A record's value: IndexedDB's version varint, Blink's envelope, then V8's serialization. */
export function decodeIdbValue(value: Buffer): unknown {
  let [, pos] = readVarint(value, 0);
  let body = value.subarray(pos);
  if (body[0] === VERSION_TAG && body[1] === REQUIRES_PROCESSING_VERSION) {
    if (body[2] === COMPRESSED_WITH_SNAPPY) body = snappyDecompress(body.subarray(3));
    else if (body[2] === REPLACE_WITH_BLOB) throw new Error("value is stored in a blob file");
    else throw new Error(`unknown Blink wrapper 0x${body[2]?.toString(16)}`);
  }
  if (body[0] !== VERSION_TAG) throw new Error("missing Blink version header");
  [, pos] = readVarint(body, 1);
  if (body[pos] === TRAILER_OFFSET_TAG) pos += 1 + 8 + 4; // trailer offset (u64) and size (u32)
  return deserializeV8(body.subarray(pos));
}

const DATABASE_NAME = 201;
const OBJECT_STORE_META = 50;
const OBJECT_STORE_NAME = 0;
const OBJECT_STORE_KEY_PATH = 1;
const OBJECT_STORE_DATA = 1;

// Only metadata and object store records are needed; index entries and "exists" entries are dropped.
function wanted(key: Buffer): boolean {
  const prefix = keyPrefix(key);
  return !!prefix && (prefix.database === 0 || prefix.store === 0 || prefix.index === OBJECT_STORE_DATA);
}

export function readIndexedDb(dir: string): IdbContents {
  const { entries, newestWrite } = readLevelDb(dir, wanted);
  const databaseNames = new Map<number, string>();
  const storeNames = new Map<string, string>();
  const keyPaths = new Map<string, string>();
  const records = new Map<string, { rawKey: Buffer; value: Buffer }[]>();

  for (const [rawKey, value] of entries) {
    const key = Buffer.from(rawKey, "latin1");
    const prefix = keyPrefix(key);
    if (!prefix) continue;
    const { database, store, index, rest } = prefix;
    try {
      if (database === 0 && store === 0 && index === 0 && rest[0] === DATABASE_NAME) {
        const [, afterOrigin] = stringWithLength(rest, 1);
        const [name] = stringWithLength(rest, afterOrigin);
        databaseNames.set(intLE(value, 0, value.length), name); // a fixed-width little-endian int, not a varint
      } else if (database > 0 && store === 0 && index === 0 && rest[0] === OBJECT_STORE_META) {
        const [storeId, pos] = readVarint(rest, 1);
        const id = `${database}:${storeId}`;
        if (rest[pos] === OBJECT_STORE_NAME) storeNames.set(id, utf16be(value));
        else if (rest[pos] === OBJECT_STORE_KEY_PATH) {
          const path = keyPath(value);
          if (path) keyPaths.set(id, path);
        }
      } else if (database > 0 && store > 0 && index === OBJECT_STORE_DATA) {
        const id = `${database}:${store}`;
        let list = records.get(id);
        if (!list) records.set(id, (list = []));
        list.push({ rawKey: rest, value });
      }
    } catch {
      // a metadata entry this reader doesn't understand; the records still decode without it
    }
  }

  // every database and store that exists, even with no records yet
  const databases = new Map<string, IdbDatabase>();
  const databaseOf = (id: number) => {
    const name = databaseNames.get(id) ?? `#${id}`;
    let database = databases.get(name);
    if (!database) databases.set(name, (database = { stores: new Map() }));
    return [name, database] as const;
  };
  for (const id of databaseNames.keys()) databaseOf(id);
  for (const [id, name] of storeNames) databaseOf(Number(id.split(":")[0]))[1].stores.set(name, () => []);

  // a record that can't be decoded is reported once, however often its store is read
  const skipped: IdbContents["skipped"] = [];
  const reported = new Set<string>();
  for (const [id, list] of records) {
    const [databaseName, database] = databaseOf(Number(id.split(":")[0]));
    const storeName = storeNames.get(id) ?? `#${id}`;
    const keyed = list.map(({ rawKey, value }) => {
      let key: number | string | null = null;
      try {
        key = idbKey(rawKey);
      } catch {
        // ordered last; the value may still decode
      }
      return { key, value };
    });
    keyed.sort((a, b) =>
      typeof a.key === "number" && typeof b.key === "number" ? a.key - b.key : String(a.key).localeCompare(String(b.key)),
    );
    database.stores.set(storeName, () => {
      const decoded: unknown[] = [];
      for (const { key, value } of keyed) {
        try {
          const record = decodeIdbValue(value);
          injectKey(record, keyPaths.get(id), key);
          decoded.push(record);
        } catch (error) {
          const where = `${databaseName}.${storeName}[${String(key)}]`;
          if (!reported.has(where)) skipped.push({ where, reason: (error as Error).message });
          reported.add(where);
        }
      }
      return decoded;
    });
  }
  return { databases, skipped, newestWrite };
}

/** localStorage of one origin: Chromium keys are `_<origin>\0` + a 0x00 (UTF-16LE) or 0x01 (Latin-1) encoded key. */
export function readLocalStorage(dir: string, origin: string) {
  const { entries, newestWrite } = readLevelDb(dir);
  const prefix = `_${origin}\x00`;
  const decode = (buf: Buffer) =>
    buf[0] === 0 ? buf.subarray(1).toString("utf16le") : buf.subarray(1).toString("latin1");
  const items: Record<string, unknown> = {};
  for (const [rawKey, value] of entries) {
    if (!rawKey.startsWith(prefix)) continue;
    const key = decode(Buffer.from(rawKey.slice(prefix.length), "latin1"));
    const text = decode(value);
    try {
      items[key] = JSON.parse(text);
    } catch {
      items[key] = text;
    }
  }
  return { items, newestWrite };
}
