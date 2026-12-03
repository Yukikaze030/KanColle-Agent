// Read-only LevelDB reader: SSTables (.ldb) and the write-ahead log (.log), snappy-compressed
// blocks included. It reads the files directly and never takes LevelDB's lock, so it works while
// the browser has the database open. Which files count comes from CURRENT → MANIFEST, as LevelDB
// itself decides; the newest sequence number wins for each key.
import fs from "node:fs";
import path from "node:path";

export class LevelDbChangedError extends Error {}

export function readVarint(buf: Uint8Array, pos: number): [value: number, next: number] {
  let value = 0;
  let scale = 1;
  for (;;) {
    if (pos >= buf.length) throw new RangeError("varint runs past the end of the buffer");
    const b = buf[pos++]!;
    value += (b & 0x7f) * scale;
    if (!(b & 0x80)) return [value, pos];
    scale *= 128;
  }
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0x82f63b78 ^ (c >>> 1) : c >>> 1;
    table[i] = c >>> 0;
  }
  return table;
})();

/** CRC-32C (Castagnoli), as LevelDB uses. */
export function crc32c(...parts: Uint8Array[]): number {
  let crc = 0xffffffff;
  for (const part of parts) for (const b of part) crc = CRC_TABLE[(crc ^ b) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** LevelDB stores CRCs masked so that CRCs of data containing CRCs stay well distributed. */
export function maskCrc(crc: number): number {
  return (((crc >>> 15) | (crc << 17)) + 0xa282ead8) >>> 0;
}

export function snappyDecompress(src: Buffer): Buffer {
  const [length, start] = readVarint(src, 0);
  const out = Buffer.alloc(length);
  let pos = start;
  let o = 0;
  const need = (n: number) => {
    if (pos + n > src.length) throw new RangeError("snappy data ends early");
  };
  while (pos < src.length) {
    const tag = src[pos++]!;
    const kind = tag & 3;
    if (kind === 0) {
      let n = tag >> 2;
      if (n >= 60) {
        const bytes = n - 59;
        need(bytes);
        n = 0;
        for (let i = 0; i < bytes; i++) n += src[pos++]! * 2 ** (8 * i);
      }
      n += 1;
      need(n);
      if (o + n > length) throw new RangeError("snappy literal out of bounds");
      src.copy(out, o, pos, pos + n);
      pos += n;
      o += n;
      continue;
    }
    let n: number;
    let offset: number;
    if (kind === 1) {
      need(1);
      n = ((tag >> 2) & 7) + 4;
      offset = ((tag >> 5) << 8) | src[pos++]!;
    } else if (kind === 2) {
      need(2);
      n = (tag >> 2) + 1;
      offset = src.readUInt16LE(pos);
      pos += 2;
    } else {
      need(4);
      n = (tag >> 2) + 1;
      offset = src.readUInt32LE(pos);
      pos += 4;
    }
    if (offset === 0 || offset > o || o + n > length) throw new RangeError("snappy copy out of bounds");
    for (let i = 0; i < n; i++, o++) out[o] = out[o - offset]!;
  }
  if (o !== length) throw new RangeError(`snappy: expected ${length} bytes, got ${o}`);
  return out;
}

interface Entry {
  key: Buffer;
  seq: bigint;
  live: boolean;
  value: Buffer | null;
}

// ---------------------------------------------------------------- tables

const TABLE_MAGIC = Buffer.from("57fb808b247547db", "hex");

function readBlock(file: Buffer, offset: number, size: number): Buffer {
  if (offset + size + 5 > file.length) throw new RangeError("block runs past the end of the table");
  const raw = file.subarray(offset, offset + size);
  const compression = file[offset + size]!;
  if (file.readUInt32LE(offset + size + 1) !== maskCrc(crc32c(raw, Buffer.from([compression]))))
    throw new RangeError("block checksum mismatch");
  if (compression === 0) return raw;
  if (compression === 1) return snappyDecompress(raw);
  throw new Error(`unsupported block compression ${compression}`);
}

function blockEntries(block: Buffer): [Buffer, Buffer][] {
  if (block.length < 4) throw new RangeError("block too short");
  const restarts = block.readUInt32LE(block.length - 4);
  const end = block.length - 4 - 4 * restarts;
  if (end < 0) throw new RangeError("bad restart count");
  const entries: [Buffer, Buffer][] = [];
  let pos = 0;
  let key = Buffer.alloc(0);
  while (pos < end) {
    let shared: number, unshared: number, valueLength: number;
    [shared, pos] = readVarint(block, pos);
    [unshared, pos] = readVarint(block, pos);
    [valueLength, pos] = readVarint(block, pos);
    if (shared > key.length || pos + unshared + valueLength > end) throw new RangeError("block entry out of bounds");
    key = Buffer.concat([key.subarray(0, shared), block.subarray(pos, pos + unshared)]);
    pos += unshared;
    entries.push([key, block.subarray(pos, pos + valueLength)]);
    pos += valueLength;
  }
  return entries;
}

/** True when the file ends in a complete table footer (a table still being written doesn't). */
function isCompleteTable(file: Buffer): boolean {
  return file.length >= 48 && file.subarray(file.length - 8).equals(TABLE_MAGIC);
}

function* readTable(file: Buffer): Generator<Entry> {
  if (!isCompleteTable(file)) throw new RangeError("table has no footer");
  const footer = file.subarray(file.length - 48);
  let pos = 0;
  let offset: number, size: number;
  [, pos] = readVarint(footer, pos); // metaindex offset
  [, pos] = readVarint(footer, pos); // metaindex size
  [offset, pos] = readVarint(footer, pos);
  [size, pos] = readVarint(footer, pos);
  for (const [, handle] of blockEntries(readBlock(file, offset, size))) {
    const [blockOffset, p] = readVarint(handle, 0);
    const [blockSize] = readVarint(handle, p);
    for (const [internalKey, value] of blockEntries(readBlock(file, blockOffset, blockSize))) {
      if (internalKey.length < 8) throw new RangeError("internal key too short");
      const trailer = internalKey.readBigUInt64LE(internalKey.length - 8);
      const live = (trailer & 0xffn) === 1n;
      yield { key: internalKey.subarray(0, internalKey.length - 8), seq: trailer >> 8n, live, value: live ? value : null };
    }
  }
}

// ---------------------------------------------------------------- logs (also the MANIFEST's format)

/**
 * Whole records of a log file. Records are split into 32 KiB blocks (FIRST/MIDDLE/LAST fragments).
 * A damaged or cut-off record costs the rest of its block, as in LevelDB's own reader; at the end of
 * the file that's simply a write still in progress.
 */
function* logRecords(file: Buffer): Generator<Buffer> {
  const BLOCK = 32768;
  let pending: Buffer[] | null = null;
  for (let blockStart = 0; blockStart < file.length; blockStart += BLOCK) {
    const blockEnd = Math.min(blockStart + BLOCK, file.length);
    let pos = blockStart;
    while (pos + 7 <= blockEnd) {
      const length = file.readUInt16LE(pos + 4);
      const type = file[pos + 6]!;
      if (type === 0 && length === 0) break; // zero padding at a block's end
      const data = file.subarray(pos + 7, pos + 7 + length);
      if (pos + 7 + length > blockEnd || file.readUInt32LE(pos) !== maskCrc(crc32c(Buffer.from([type]), data))) {
        pending = null;
        break; // skip to the next block
      }
      pos += 7 + length;
      if (type === 1) yield data;
      else if (type === 2) pending = [data];
      else if (type === 3) pending?.push(data);
      else if (type === 4 && pending) {
        pending.push(data);
        yield Buffer.concat(pending);
        pending = null;
      }
    }
  }
}

function* readBatch(batch: Buffer): Generator<Entry> {
  if (batch.length < 12) throw new RangeError("write batch too short");
  let seq = batch.readBigUInt64LE(0);
  const count = batch.readUInt32LE(8);
  let pos = 12;
  for (let i = 0; i < count; i++, seq++) {
    const tag = batch[pos++];
    if (tag !== 0 && tag !== 1) throw new RangeError(`unknown write batch tag ${tag}`);
    let keyLength: number;
    [keyLength, pos] = readVarint(batch, pos);
    if (pos + keyLength > batch.length) throw new RangeError("write batch key out of bounds");
    const key = batch.subarray(pos, pos + keyLength);
    pos += keyLength;
    let value: Buffer | null = null;
    if (tag === 1) {
      let valueLength: number;
      [valueLength, pos] = readVarint(batch, pos);
      if (pos + valueLength > batch.length) throw new RangeError("write batch value out of bounds");
      value = batch.subarray(pos, pos + valueLength);
      pos += valueLength;
    }
    yield { key, seq, live: tag === 1, value };
  }
}

function* readLog(file: Buffer): Generator<Entry> {
  for (const record of logRecords(file)) yield* readBatch(record);
}

// ---------------------------------------------------------------- which files are live

interface LiveFiles {
  tables: Set<number>;
  logNumber: number;
  prevLogNumber: number;
  /** CURRENT's contents and the MANIFEST's size, to notice a new version while reading */
  version: string;
}

/** Replays the MANIFEST's version edits; null when the folder has no CURRENT (not a full LevelDB). */
function liveFiles(dir: string): LiveFiles | null {
  let current: string;
  try {
    current = fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  if (!/^MANIFEST-\d+$/.test(current)) throw new Error(`unexpected CURRENT: ${current}`);
  const manifest = fs.readFileSync(path.join(dir, current));
  const live: LiveFiles = { tables: new Set(), logNumber: 0, prevLogNumber: 0, version: `${current}:${manifest.length}` };
  for (const edit of logRecords(manifest)) {
    let p = 0;
    const skipSlice = () => {
      const [n, next] = readVarint(edit, p);
      p = next + n;
    };
    while (p < edit.length) {
      let tag: number, number: number;
      [tag, p] = readVarint(edit, p);
      switch (tag) {
        case 1: // comparator name
          skipSlice();
          break;
        case 2:
          [live.logNumber, p] = readVarint(edit, p);
          break;
        case 3: // next file number
        case 4: // last sequence
          [, p] = readVarint(edit, p);
          break;
        case 5: // compact pointer: level, key
          [, p] = readVarint(edit, p);
          skipSlice();
          break;
        case 6: // deleted file: level, number
          [, p] = readVarint(edit, p);
          [number, p] = readVarint(edit, p);
          live.tables.delete(number);
          break;
        case 7: // new file: level, number, size, smallest key, largest key
          [, p] = readVarint(edit, p);
          [number, p] = readVarint(edit, p);
          [, p] = readVarint(edit, p);
          skipSlice();
          skipSlice();
          live.tables.add(number);
          break;
        case 9:
          [live.prevLogNumber, p] = readVarint(edit, p);
          break;
        default:
          throw new Error(`unknown MANIFEST tag ${tag}`);
      }
    }
  }
  return live;
}

export interface LevelDbContents {
  /** Latest live value of every key; keys are the raw key bytes as a latin1 string. */
  entries: Map<string, Buffer>;
  /** Newest modification time of the files read, in ms. */
  newestWrite: number;
}

function manifestVersion(dir: string): string | null {
  try {
    const current = fs.readFileSync(path.join(dir, "CURRENT"), "utf8").trim();
    return `${current}:${fs.statSync(path.join(dir, current)).size}`;
  } catch {
    return null;
  }
}

/**
 * Throws LevelDbChangedError when the database changed underneath (a file listed as live vanished,
 * a live table isn't complete, or a new version was committed while reading); reading again a
 * moment later gets a consistent view. `keep` drops entries the caller has no use for up front.
 */
export function readLevelDb(dir: string, keep: (key: Buffer) => boolean = () => true): LevelDbContents {
  const live = liveFiles(dir);
  const files = fs.readdirSync(dir).flatMap((name) => {
    const m = /^(\d+)\.(ldb|sst|log)$/.exec(name);
    return m ? [{ name, number: Number(m[1]), isTable: m[2] !== "log" }] : [];
  });
  if (live) {
    const present = new Set(files.filter((f) => f.isTable).map((f) => f.number));
    for (const number of live.tables)
      if (!present.has(number)) throw new LevelDbChangedError(`table ${number} listed in the MANIFEST is gone`);
    if (live.logNumber > 0 && !files.some((f) => !f.isTable && f.number === live.logNumber))
      throw new LevelDbChangedError(`log ${live.logNumber} listed in the MANIFEST is gone`);
  }

  const latest = new Map<string, Entry>();
  let newestWrite = 0;
  for (const { name, number, isTable } of files) {
    if (live) {
      if (isTable && !live.tables.has(number)) continue; // obsolete, or not yet committed
      if (!isTable && number < live.logNumber && number !== live.prevLogNumber) continue; // already compacted
    }
    const file = path.join(dir, name);
    let data: Buffer;
    try {
      data = fs.readFileSync(file);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") throw new LevelDbChangedError(`${name} vanished`);
      throw error;
    }
    if (isTable && !isCompleteTable(data)) {
      if (live) throw new LevelDbChangedError(`${name} isn't complete`);
      continue; // without a MANIFEST, a table still being written is simply skipped
    }
    newestWrite = Math.max(newestWrite, fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0);
    for (const entry of isTable ? readTable(data) : readLog(data)) {
      if (!keep(entry.key)) continue;
      const key = entry.key.toString("latin1");
      const previous = latest.get(key);
      if (!previous || previous.seq < entry.seq) latest.set(key, entry);
    }
  }
  if (live && manifestVersion(dir) !== live.version) throw new LevelDbChangedError("a new version was committed while reading");
  const entries = new Map<string, Buffer>();
  for (const [key, entry] of latest) if (entry.live && entry.value) entries.set(key, entry.value);
  return { entries, newestWrite };
}
