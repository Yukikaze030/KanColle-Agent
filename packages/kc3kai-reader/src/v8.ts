// Decoder for V8's structured-clone format (v8::ValueSerializer), the way IndexedDB stores values.
// Node's own v8.deserialize only reads the format versions of the V8 it ships with, while the data
// here was written by Damecon's Electron, so this reads it independently of the Node version.
// Covers what structured clone produces for plain data; host objects (Blob, File…) and errors throw.
import { readVarint } from "./leveldb.js";

export class V8FormatError extends Error {}

const textUtf8 = new TextDecoder("utf-8");
const textUtf16 = new TextDecoder("utf-16le");

export function deserializeV8(buf: Uint8Array): unknown {
  return new Reader(buf).readRoot();
}

class Reader {
  private pos = 0;
  private version = 0;
  private readonly objects: unknown[] = [];
  private readonly view: DataView;

  constructor(private readonly buf: Uint8Array) {
    this.view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  }

  readRoot(): unknown {
    if (this.byte() !== 0xff) throw new V8FormatError("missing V8 version header");
    this.version = this.varint();
    if (this.version < 13) throw new V8FormatError(`V8 format version ${this.version} is too old`);
    return this.value();
  }

  private byte(): number {
    if (this.pos >= this.buf.length) throw new V8FormatError("unexpected end of data");
    return this.buf[this.pos++]!;
  }

  private varint(): number {
    const [value, next] = readVarint(this.buf, this.pos);
    this.pos = next;
    return value;
  }

  private double(): number {
    if (this.pos + 8 > this.buf.length) throw new V8FormatError("unexpected end of data");
    const value = this.view.getFloat64(this.pos, true);
    this.pos += 8;
    return value;
  }

  private bytes(length: number): Uint8Array {
    if (this.pos + length > this.buf.length) throw new V8FormatError("unexpected end of data");
    const out = this.buf.subarray(this.pos, this.pos + length);
    this.pos += length;
    return out;
  }

  private tag(): number {
    let tag: number;
    do tag = this.byte();
    while (tag === 0x00); // padding
    return tag;
  }

  /** The next tag, skipping padding; -1 at the end of the data. */
  private nextTag(): number {
    let p = this.pos;
    while (this.buf[p] === 0x00) p++;
    return p < this.buf.length ? this.buf[p]! : -1;
  }

  private peekTag(): number {
    const tag = this.nextTag();
    if (tag === -1) throw new V8FormatError("unexpected end of data");
    return tag;
  }

  private remember<T>(value: T): T {
    this.objects.push(value);
    return value;
  }

  private value(): unknown {
    const tag = this.tag();
    switch (tag) {
      case 0x3f: // '?' verify object count
        this.varint();
        return this.value();
      case 0x5f: // '_'
        return undefined;
      case 0x30: // '0'
        return null;
      case 0x54: // 'T'
        return true;
      case 0x46: // 'F'
        return false;
      case 0x49: { // 'I' zigzag int32
        const z = this.varint();
        return z % 2 === 0 ? z / 2 : -(z + 1) / 2;
      }
      case 0x55: // 'U'
        return this.varint();
      case 0x4e: // 'N'
        return this.double();
      case 0x5a: // 'Z'
        return this.bigint();
      case 0x22: // '"' latin1
        return Buffer.from(this.bytes(this.varint())).toString("latin1"); // TextDecoder("latin1") is really windows-1252
      case 0x63: // 'c' utf-16
        return textUtf16.decode(this.bytes(this.varint()));
      case 0x53: // 'S' utf-8
        return textUtf8.decode(this.bytes(this.varint()));
      case 0x5e: { // '^' back reference
        const id = this.varint();
        if (id >= this.objects.length) throw new V8FormatError(`bad object reference ${id}`);
        const object = this.objects[id];
        // a second view onto an array buffer seen before: the reference, then the view
        if (object instanceof Uint8Array && this.nextTag() === 0x56) return this.arrayBufferView(object);
        return object;
      }
      case 0x6f: { // 'o' object
        const obj = this.remember({} as Record<string, unknown>);
        this.properties(obj, 0x7b); // '{'
        this.varint(); // property count
        return obj;
      }
      case 0x41: { // 'A' dense array
        const length = this.varint();
        const arr = this.remember(new Array<unknown>(length));
        for (let i = 0; i < length; i++) {
          if (this.peekTag() === 0x2d) { // '-' hole
            this.tag();
            continue;
          }
          arr[i] = this.value();
        }
        this.properties(arr as unknown as Record<string, unknown>, 0x24); // '$'
        this.varint(); // property count
        this.varint(); // length
        return arr;
      }
      case 0x61: { // 'a' sparse array
        const arr = this.remember(new Array<unknown>(this.varint()));
        this.properties(arr as unknown as Record<string, unknown>, 0x40); // '@'
        this.varint();
        this.varint();
        return arr;
      }
      case 0x44: // 'D' date
        return this.remember(new Date(this.double()));
      case 0x79: // 'y'
        return this.remember(true);
      case 0x78: // 'x'
        return this.remember(false);
      case 0x6e: // 'n'
        return this.remember(this.double());
      case 0x7a: // 'z'
        return this.remember(this.bigint());
      case 0x73: { // 's' boxed string
        const index = this.objects.length;
        this.objects.push(undefined);
        const s = this.value();
        if (typeof s !== "string") throw new V8FormatError("boxed string without a string");
        this.objects[index] = s;
        return s;
      }
      case 0x52: { // 'R' regexp
        const index = this.objects.length;
        this.objects.push(undefined);
        const source = this.value();
        const flags = this.varint();
        // bit order of v8::RegExp::Flags; "linear" (bit 6) has no JS flag letter
        const letters = ["g", "i", "m", "y", "u", "s", "", "d", "v"].filter((_, i) => flags & (1 << i));
        const re = new RegExp(String(source), letters.join(""));
        this.objects[index] = re;
        return re;
      }
      case 0x3b: { // ';' map
        const map = this.remember(new Map<unknown, unknown>());
        while (this.peekTag() !== 0x3a) map.set(this.value(), this.value()); // ':'
        this.tag();
        this.varint();
        return map;
      }
      case 0x27: { // '\'' set
        const set = this.remember(new Set<unknown>());
        while (this.peekTag() !== 0x2c) set.add(this.value()); // ','
        this.tag();
        this.varint();
        return set;
      }
      case 0x42: { // 'B' array buffer, possibly followed by a view onto it
        const data = this.remember(this.bytes(this.varint()).slice());
        if (this.nextTag() === 0x56) return this.arrayBufferView(data);
        return data;
      }
      default:
        throw new V8FormatError(`unsupported V8 tag 0x${tag.toString(16)}`);
    }
  }

  private arrayBufferView(data: Uint8Array): Uint8Array {
    this.tag(); // 'V'
    this.byte(); // view type
    const offset = this.varint();
    const length = this.varint();
    if (this.version >= 14) this.varint(); // flags
    return this.remember(data.subarray(offset, offset + length));
  }

  private properties(target: Record<string, unknown>, endTag: number) {
    while (this.peekTag() !== endTag) {
      const key = this.value();
      if (typeof key !== "string" && typeof key !== "number") throw new V8FormatError("bad property key");
      target[String(key)] = this.value();
    }
    this.tag();
  }

  private bigint(): bigint {
    const bitfield = this.varint();
    const digits = this.bytes(bitfield >> 1);
    let value = 0n;
    for (let i = digits.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(digits[i]!);
    return bitfield & 1 ? -value : value;
  }
}
