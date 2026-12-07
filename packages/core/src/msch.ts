import { unzlibSync, zlibSync } from 'fflate';

/** Big-endian writer mirroring java.io.DataOutputStream. */
class ByteWriter {
  private buf = new Uint8Array(1024);
  private pos = 0;

  private ensure(n: number): void {
    if (this.pos + n <= this.buf.length) return;
    let size = this.buf.length * 2;
    while (size < this.pos + n) size *= 2;
    const next = new Uint8Array(size);
    next.set(this.buf.subarray(0, this.pos));
    this.buf = next;
  }

  u8(v: number): void {
    this.ensure(1);
    this.buf[this.pos++] = v & 0xff;
  }

  i16(v: number): void {
    this.ensure(2);
    this.buf[this.pos++] = (v >> 8) & 0xff;
    this.buf[this.pos++] = v & 0xff;
  }

  i32(v: number): void {
    this.ensure(4);
    this.buf[this.pos++] = (v >>> 24) & 0xff;
    this.buf[this.pos++] = (v >>> 16) & 0xff;
    this.buf[this.pos++] = (v >>> 8) & 0xff;
    this.buf[this.pos++] = v & 0xff;
  }

  bytes(b: Uint8Array): void {
    this.ensure(b.length);
    this.buf.set(b, this.pos);
    this.pos += b.length;
  }

  /** DataOutputStream.writeUTF (modified UTF-8 with a u16 length prefix). */
  utf(s: string): void {
    const out: number[] = [];
    for (let i = 0; i < s.length; i++) {
      const c = s.charCodeAt(i);
      if (c >= 1 && c <= 0x7f) out.push(c);
      else if (c <= 0x7ff) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
      else out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    }
    if (out.length > 65535) throw new Error('String too long for writeUTF');
    this.i16(out.length);
    this.bytes(Uint8Array.from(out));
  }

  result(): Uint8Array {
    return this.buf.slice(0, this.pos);
  }
}

export interface LogicLink {
  name: string;
  /** Position relative to the processor tile. */
  x: number;
  y: number;
}

/** LogicBlock.compress: zlib(version 1, code, links). */
export function processorConfig(code: string, links: LogicLink[]): Uint8Array {
  const w = new ByteWriter();
  const codeBytes = new TextEncoder().encode(code);
  w.u8(1);
  w.i32(codeBytes.length);
  w.bytes(codeBytes);
  w.i32(links.length);
  for (const l of links) {
    w.utf(l.name);
    w.i16(l.x);
    w.i16(l.y);
  }
  return zlibSync(w.result(), { level: 6 });
}

export function processorConfigSize(code: string): number {
  return processorConfig(code, [{ name: 'display1', x: 0, y: 0 }]).length;
}

export interface SchematicTile {
  block: string;
  /** Building origin tile (Building.tileX/tileY), relative to the schematic. */
  x: number;
  y: number;
  config: Uint8Array | null;
  rotation: number;
}

export interface SchematicData {
  width: number;
  height: number;
  tags: Record<string, string>;
  tiles: SchematicTile[];
}

const TYPE_NULL = 0;
const TYPE_BYTES = 14;

/** Schematics.write (format version 1). */
export function writeSchematic(s: SchematicData): Uint8Array {
  const w = new ByteWriter();
  w.i16(s.width);
  w.i16(s.height);
  const tags = Object.entries({ labels: '[]', ...s.tags });
  w.u8(tags.length);
  for (const [k, v] of tags) {
    w.utf(k);
    w.utf(v);
  }
  const blocks = [...new Set(s.tiles.map((t) => t.block))];
  if (blocks.length > 127) throw new Error('Too many block types');
  w.u8(blocks.length);
  for (const b of blocks) w.utf(b);
  w.i32(s.tiles.length);
  for (const t of s.tiles) {
    w.u8(blocks.indexOf(t.block));
    w.i32(((t.x & 0xffff) << 16) | (t.y & 0xffff));
    if (t.config) {
      w.u8(TYPE_BYTES);
      w.i32(t.config.length);
      w.bytes(t.config);
    } else {
      w.u8(TYPE_NULL);
    }
    w.u8(t.rotation);
  }
  const body = zlibSync(w.result(), { level: 6 });
  const out = new Uint8Array(5 + body.length);
  out.set([0x6d, 0x73, 0x63, 0x68, 1]);
  out.set(body, 5);
  return out;
}

/** Big-endian reader mirroring java.io.DataInputStream. */
class ByteReader {
  pos = 0;
  constructor(private buf: Uint8Array) {}

  u8(): number {
    return this.buf[this.pos++];
  }

  i16(): number {
    const v = (this.buf[this.pos] << 8) | this.buf[this.pos + 1];
    this.pos += 2;
    return v > 0x7fff ? v - 0x10000 : v;
  }

  i32(): number {
    const v = (this.buf[this.pos] << 24) | (this.buf[this.pos + 1] << 16) | (this.buf[this.pos + 2] << 8) | this.buf[this.pos + 3];
    this.pos += 4;
    return v;
  }

  bytes(n: number): Uint8Array {
    const out = this.buf.slice(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }

  utf(): string {
    const len = (this.u8() << 8) | this.u8();
    const end = this.pos + len;
    let s = '';
    while (this.pos < end) {
      const a = this.u8();
      if (a < 0x80) s += String.fromCharCode(a);
      else if ((a & 0xe0) === 0xc0) s += String.fromCharCode(((a & 0x1f) << 6) | (this.u8() & 0x3f));
      else s += String.fromCharCode(((a & 0x0f) << 12) | ((this.u8() & 0x3f) << 6) | (this.u8() & 0x3f));
    }
    return s;
  }
}

/** Reads schematics written by writeSchematic (byte[] / null configs only). */
export function readSchematic(data: Uint8Array): SchematicData {
  if (String.fromCharCode(...data.subarray(0, 4)) !== 'msch') throw new Error('Not a schematic');
  const r = new ByteReader(unzlibSync(data.subarray(5)));
  const width = r.i16();
  const height = r.i16();
  const tags: Record<string, string> = {};
  const tagCount = r.u8();
  for (let i = 0; i < tagCount; i++) tags[r.utf()] = r.utf();
  const blocks: string[] = [];
  const blockCount = r.u8();
  for (let i = 0; i < blockCount; i++) blocks.push(r.utf());
  const total = r.i32();
  const tiles: SchematicTile[] = [];
  for (let i = 0; i < total; i++) {
    const block = blocks[r.u8()];
    const pos = r.i32();
    const type = r.u8();
    let config: Uint8Array | null = null;
    if (type === TYPE_BYTES) config = r.bytes(r.i32());
    else if (type !== TYPE_NULL) throw new Error(`Unsupported config type ${type}`);
    tiles.push({ block, x: pos >> 16, y: (pos << 16) >> 16, config, rotation: r.u8() });
  }
  return { width, height, tags, tiles };
}

export function readProcessorConfig(config: Uint8Array): { code: string; links: LogicLink[] } {
  const r = new ByteReader(unzlibSync(config));
  r.u8();
  const code = new TextDecoder().decode(r.bytes(r.i32()));
  const links: LogicLink[] = [];
  const n = r.i32();
  for (let i = 0; i < n; i++) links.push({ name: r.utf(), x: r.i16(), y: r.i16() });
  return { code, links };
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function toBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i];
    const b = i + 1 < bytes.length ? bytes[i + 1] : 0;
    const c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    out += B64[a >> 2] + B64[((a & 3) << 4) | (b >> 4)];
    out += i + 1 < bytes.length ? B64[((b & 15) << 2) | (c >> 6)] : '=';
    out += i + 2 < bytes.length ? B64[c & 63] : '=';
  }
  return out;
}

export function fromBase64(text: string): Uint8Array {
  const clean = text.replace(/[^A-Za-z0-9+/]/g, '');
  const out = new Uint8Array(Math.floor((clean.length * 3) / 4));
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64.indexOf(clean[i]) << 18) |
      (B64.indexOf(clean[i + 1]) << 12) |
      ((i + 2 < clean.length ? B64.indexOf(clean[i + 2]) : 0) << 6) |
      (i + 3 < clean.length ? B64.indexOf(clean[i + 3]) : 0);
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}
