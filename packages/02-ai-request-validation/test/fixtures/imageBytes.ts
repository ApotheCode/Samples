// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-21, M-02-36

/**
 * Synthetic image byte fixtures. The JPEG arrays are inline literals. PNGs come
 * from a literal 1x1 file and from a small local encoder (signature, IHDR, one
 * deflated IDAT, IEND, all with correct CRCs), so every PNG fixture is a
 * structurally valid, decodable file. The JPEG fixtures carry no quantisation or
 * Huffman tables and no real scan data, so they are not decodable; they pass because
 * the validator does not decode. JPEG_1280x720 is structurally complete: SOI, SOF0, a
 * well-formed SOS header, padding bytes and a separate EOI. JPEG_200x100 is not: its
 * SOS header declares length 8, so it runs to the end of the array, and the last two
 * bytes (FF D9) are the final bytes of that header, which only look like EOI. It is
 * accepted only because the end-marker check compares the final two bytes.
 */
import { deflateSync } from 'node:zlib';

/** A complete, decodable 1x1 RGB PNG (69 bytes). */
export const PNG_1x1 = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, // signature
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52, // IHDR, length 13
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // width 1, height 1
  0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde, // 8-bit RGB + CRC
  0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54, // IDAT, length 12
  0x78, 0xda, 0x63, 0x30, 0x4e, 0x9b, 0x09, 0x00, 0x02, 0x02, 0x01, 0x33, 0x68, 0x7a, 0x31, 0xf8,
  0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82, // IEND + CRC
]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const b of bytes) crc = CRC_TABLE[(crc ^ b) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function u32(n: number): Uint8Array {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setUint32(0, n >>> 0, false);
  return out;
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

function chunk(type: string, data: Uint8Array): Uint8Array {
  const typeAndData = concat([new TextEncoder().encode(type), data]);
  return concat([u32(data.length), typeAndData, u32(crc32(typeAndData))]);
}

/** Encode a solid-colour 8-bit RGB PNG of the given size. */
export function encodePng(width: number, height: number, rgb: readonly [number, number, number]): Uint8Array {
  const ihdr = concat([u32(width), u32(height), new Uint8Array([8, 2, 0, 0, 0])]);
  const row = new Uint8Array(1 + width * 3); // filter byte 0, then RGB triples
  for (let x = 0; x < width; x++) row.set(rgb, 1 + x * 3);
  const raw = new Uint8Array(row.length * height);
  for (let y = 0; y < height; y++) raw.set(row, y * row.length);
  return concat([
    new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', new Uint8Array(deflateSync(raw))),
    chunk('IEND', new Uint8Array(0)),
  ]);
}

// A valid 1280x720 PNG (16:9), a square PNG, and format fixtures.
export const PNG_720 = encodePng(1280, 720, [10, 30, 60]);
export const PNG_SQUARE = encodePng(200, 200, [1, 2, 3]);
export const JPEG_200x100 = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x64, 0x00, 0xc8, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01, 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0xff, 0xd9]);
export const GARBAGE = new Uint8Array(80).fill(0x7a); // neither PNG nor JPEG magic
export const TRUNCATED_PNG = PNG_720.slice(0, 12); // signature only, no IHDR
// A structurally complete 1280x720 (16:9) JPEG: SOI + SOF0(1280x720) + SOS + padded scan data + EOI.
// Padded > 64 bytes so it clears the default minBytes floor.
export const JPEG_1280x720 = new Uint8Array([
  0xff, 0xd8,
  0xff, 0xc0, 0x00, 0x11, 0x08, 0x02, 0xd0, 0x05, 0x00, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01,
  0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00,
  ...new Array<number>(60).fill(0x00), // inert scan padding (parseJpeg returns at the SOF, never reads this)
  0xff, 0xd9,
]);
export const JPEG_NO_EOI = JPEG_1280x720.slice(0, JPEG_1280x720.length - 2); // header-valid but truncated (no EOI)
export const PNG_NO_IEND = PNG_720.slice(0, PNG_720.length - 8); // header-valid but truncated (no IEND)
