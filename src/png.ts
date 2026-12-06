// A tiny 8-bit palette PNG encoder. No image library, so it stays well inside
// Cloudflare's free-plan CPU limit. (Copied from the Wordy bot.)

export type RGB = [number, number, number];

export const hex = (h: string): RGB => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
export const blend = (fg: RGB, bg: RGB, a: number): RGB => [0, 1, 2].map((k) => Math.round(bg[k] + (fg[k] - bg[k]) * a)) as RGB;

/** A fixed list of colours. Pixels store an index into it. */
export class Palette {
  readonly colors: RGB[] = [];
  private index = new Map<number, number>();

  add(c: RGB): number {
    const key = (c[0] << 16) | (c[1] << 8) | c[2];
    let i = this.index.get(key);
    if (i === undefined) {
      if (this.colors.length >= 256) throw new Error("Palette is full");
      i = this.colors.length;
      this.colors.push(c);
      this.index.set(key, i);
    }
    return i;
  }
}

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const p of parts) for (let i = 0; i < p.length; i++) c = CRC_TABLE[(c ^ p[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  const typeBytes = new TextEncoder().encode(type);
  out.set(typeBytes, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32([typeBytes, data]));
  return out;
}

// Rows are stored as "difference from the row above" (PNG's Up filter), and
// runs of the same byte are written as deflate back-references with fixed codes.

const LENGTH_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
const LENGTH_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];

class BitWriter {
  private buf = new Uint8Array(1 << 16);
  private len = 0;
  private bits = 0;
  private count = 0;

  write(value: number, n: number): void {
    this.bits |= value << this.count;
    this.count += n;
    while (this.count >= 8) {
      this.byte(this.bits & 0xff);
      this.bits >>>= 8;
      this.count -= 8;
    }
  }

  byte(b: number): void {
    if (this.len === this.buf.length) {
      const bigger = new Uint8Array(this.buf.length * 2);
      bigger.set(this.buf);
      this.buf = bigger;
    }
    this.buf[this.len++] = b;
  }

  finish(): Uint8Array {
    if (this.count > 0) this.byte(this.bits & 0xff);
    this.bits = this.count = 0;
    return this.buf.subarray(0, this.len);
  }
}

const LIT_BITS = new Uint8Array(288);
const LIT_CODE = new Uint16Array(288);
for (let sym = 0; sym < 288; sym++) {
  const [code, n] = sym < 144 ? [0x30 + sym, 8] : sym < 256 ? [0x190 + sym - 144, 9] : sym < 280 ? [sym - 256, 7] : [0xc0 + sym - 280, 8];
  let rev = 0;
  for (let i = 0; i < n; i++) rev |= ((code >> i) & 1) << (n - 1 - i);
  LIT_BITS[sym] = n;
  LIT_CODE[sym] = rev;
}

function writeLiteral(w: BitWriter, sym: number): void {
  w.write(LIT_CODE[sym], LIT_BITS[sym]);
}

function writeRun(w: BitWriter, length: number): void {
  let i = LENGTH_BASE.length - 1;
  while (LENGTH_BASE[i] > length) i--;
  writeLiteral(w, 257 + i);
  if (LENGTH_EXTRA[i]) w.write(length - LENGTH_BASE[i], LENGTH_EXTRA[i]);
  w.write(0, 5); // distance code 0 = "repeat the previous byte"
}

function zlib(data: Uint8Array): Uint8Array {
  const w = new BitWriter();
  w.byte(0x78);
  w.byte(0x01);
  w.write(1, 1);
  w.write(1, 2);
  const n = data.length;
  let i = 0;
  while (i < n) {
    const b = data[i++];
    writeLiteral(w, b);
    let run = 0;
    while (i + run < n && data[i + run] === b && run < 258) run++;
    if (run >= 3) {
      writeRun(w, run);
      i += run;
    }
  }
  writeLiteral(w, 256);
  const body = w.finish();

  let a = 1;
  let b2 = 0;
  for (let k = 0; k < n; ) {
    const end = Math.min(n, k + 5552);
    for (; k < end; k++) {
      a += data[k];
      b2 += a;
    }
    a %= 65521;
    b2 %= 65521;
  }
  const out = new Uint8Array(body.length + 4);
  out.set(body);
  new DataView(out.buffer).setUint32(body.length, ((b2 << 16) | a) >>> 0);
  return out;
}

export function encodePng(width: number, height: number, pixels: Uint8Array, palette: Palette): Uint8Array {
  const ihdr = new Uint8Array(13);
  const v = new DataView(ihdr.buffer);
  v.setUint32(0, width);
  v.setUint32(4, height);
  ihdr.set([8, 3, 0, 0, 0], 8);

  const plte = new Uint8Array(palette.colors.length * 3);
  palette.colors.forEach(([r, g, b], i) => plte.set([r, g, b], i * 3));

  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (width + 1);
    raw[o] = 2;
    const row = y * width;
    for (let x = 0; x < width; x++) raw[o + 1 + x] = (pixels[row + x] - (y ? pixels[row - width + x] : 0)) & 0xff;
  }

  const parts = [
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", ihdr),
    chunk("PLTE", plte),
    chunk("IDAT", zlib(raw)),
    chunk("IEND", new Uint8Array(0)),
  ];
  const png = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let offset = 0;
  for (const p of parts) {
    png.set(p, offset);
    offset += p.length;
  }
  return png;
}
