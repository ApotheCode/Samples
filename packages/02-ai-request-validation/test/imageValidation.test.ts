// @provenance new

import { describe, expect, it } from 'vitest';
import { inspectImage, MAX_IMAGE_DIMENSION, validateImageBytes } from '../src/images/imageValidation';
import { encodePng, JPEG_1280x720, JPEG_200x100, PNG_1x1, PNG_720 } from './fixtures/imageBytes';

/** JPEG: SOI, then the given segments, then a minimal SOS and EOI. */
function jpeg(...segments: number[][]): Uint8Array {
  return new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xda, 0x00, 0x08, 0x01, 0x01, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x00, 0xff, 0xd9]);
}
/** A baseline SOF0 segment for the given size (3 components). */
const sof0 = (w: number, h: number): number[] => [0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 0xff, w >> 8, w & 0xff, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01];
/** An APP0 segment with a 14-byte payload. */
const app0 = [0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00, 0x00];
/** A DHT segment (marker 0xC4 sits in the SOF range but carries no dimensions). */
const dht = [0xff, 0xc4, 0x00, 0x05, 0x00, 0x00, 0x00];

/** Overwrite a big-endian u32 at `offset` in a copy of `bytes`. */
function withU32(bytes: Uint8Array, offset: number, value: number): Uint8Array {
  const copy = bytes.slice();
  new DataView(copy.buffer).setUint32(offset, value, false);
  return copy;
}

describe('inspectImage: PNG', () => {
  it('parses a complete, decodable 1x1 PNG', () => {
    expect(inspectImage(PNG_1x1)).toEqual({ ok: true, mime: 'image/png', width: 1, height: 1, reason: null });
  });

  it('rejects every strict prefix of a valid PNG (partial download)', () => {
    for (let n = 0; n < PNG_1x1.length; n++) expect(inspectImage(PNG_1x1.subarray(0, n)).ok, `prefix ${n}`).toBe(false);
  });

  it('respects byteOffset when given a subarray view', () => {
    const padded = new Uint8Array(PNG_1x1.length + 7);
    padded.set(PNG_1x1, 7);
    expect(inspectImage(padded.subarray(7))).toMatchObject({ ok: true, width: 1, height: 1 });
  });

  it('rejects a first chunk that is not a 13-byte IHDR', () => {
    expect(inspectImage(withU32(PNG_1x1, 8, 14)).reason).toMatch(/!= 13/);
    const notIhdr = PNG_1x1.slice();
    notIhdr[12] = 0x58; // 'XHDR'
    expect(inspectImage(notIhdr).reason).toMatch(/not IHDR/);
  });

  it('rejects zero and over-cap dimensions, and accepts the cap itself', () => {
    expect(inspectImage(withU32(PNG_1x1, 16, 0)).reason).toMatch(/non-positive/);
    expect(inspectImage(withU32(PNG_1x1, 20, MAX_IMAGE_DIMENSION + 1)).reason).toMatch(/exceed cap/);
    expect(inspectImage(withU32(PNG_1x1, 16, 0xffffffff)).reason).toMatch(/exceed cap/);
    expect(inspectImage(encodePng(MAX_IMAGE_DIMENSION, 1, [0, 0, 0]))).toMatchObject({ ok: true, width: MAX_IMAGE_DIMENSION, height: 1 });
  });

  it('rejects bytes after IEND (strict trailer check; see known limitations)', () => {
    const trailing = new Uint8Array(PNG_1x1.length + 1);
    trailing.set(PNG_1x1);
    expect(inspectImage(trailing).ok).toBe(false);
  });
});

describe('inspectImage: JPEG', () => {
  it('walks past APPn and DHT segments to the SOF', () => {
    expect(inspectImage(jpeg(app0, dht, sof0(640, 480)))).toMatchObject({ ok: true, mime: 'image/jpeg', width: 640, height: 480 });
  });

  it('skips fill bytes and standalone markers before a segment', () => {
    expect(inspectImage(jpeg([0xff, 0xff, 0xff], [0xff, 0xd0], app0, sof0(3, 2)))).toMatchObject({ ok: true, width: 3, height: 2 });
  });

  it('accepts progressive SOF2 as a start-of-frame', () => {
    const sof2 = sof0(10, 20);
    sof2[1] = 0xc2;
    expect(inspectImage(jpeg(sof2))).toMatchObject({ ok: true, width: 10, height: 20 });
  });

  it('rejects a scan that starts before any SOF', () => {
    expect(inspectImage(jpeg(app0)).reason).toMatch(/before a start-of-frame/);
  });

  it('rejects a malformed segment length', () => {
    expect(inspectImage(jpeg([0xff, 0xe0, 0x00, 0x01, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0])).reason).toMatch(/malformed segment length/);
  });

  it('rejects a JPEG truncated inside the SOF', () => {
    const cut = new Uint8Array([0xff, 0xd8, ...app0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00]);
    expect(inspectImage(cut).reason).toMatch(/truncated inside SOF/);
  });

  it('rejects zero dimensions in the SOF', () => {
    expect(inspectImage(jpeg(sof0(0, 10))).reason).toMatch(/non-positive/);
  });

  it('respects byteOffset when given a subarray view', () => {
    const padded = new Uint8Array(JPEG_1280x720.length + 7).fill(0xab);
    padded.set(JPEG_1280x720, 7);
    expect(inspectImage(padded.subarray(7))).toMatchObject({ ok: true, mime: 'image/jpeg', width: 1280, height: 720 });
  });

  it('rejects every strict prefix of a valid JPEG', () => {
    for (let n = 0; n < JPEG_1280x720.length; n++) expect(inspectImage(JPEG_1280x720.subarray(0, n)).ok, `prefix ${n}`).toBe(false);
  });
});

describe('inspectImage: other input', () => {
  it('rejects unsupported formats, tiny bodies and missing input', () => {
    const gif = new Uint8Array(40);
    gif.set([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
    expect(inspectImage(gif)).toMatchObject({ ok: false, mime: null, reason: expect.stringMatching(/unsupported format/) });
    expect(inspectImage(new Uint8Array(23)).reason).toMatch(/too small/);
    expect(inspectImage(null).reason).toBe('empty body');
    expect(inspectImage(undefined).reason).toBe('empty body');
  });

  it('never throws on arbitrary bytes behind a PNG or JPEG signature', () => {
    let seed = 12345;
    // Take the high byte: the low byte of a power-of-two-modulus LCG has period 256.
    const next = (): number => (seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) >>> 24;
    const iendTail = PNG_1x1.subarray(PNG_1x1.length - 8);
    let reachedIendCheck = 0;
    let pngAccepted = 0;
    for (let i = 0; i < 2000; i++) {
      const len = 2 + (next() % 120);
      const body = Uint8Array.from({ length: len }, next);
      const variant = i % 4;
      if (variant === 0) body.set([0xff, 0xd8]);
      else if (variant === 1 && len >= 8) body.set(PNG_1x1.subarray(0, 8));
      else if (variant >= 2 && len >= 32) {
        // Signature and a 13-byte IHDR header, then random dimensions bounded below
        // MAX_IMAGE_DIMENSION so the parser reaches the dimension and IEND checks.
        body.set(PNG_1x1.subarray(0, 16));
        body[16] = 0;
        body[17] = 0;
        body[18] = (body[18] ?? 0) & 0x3f;
        body[20] = 0;
        body[21] = 0;
        body[22] = (body[22] ?? 0) & 0x3f;
        if (variant === 3) body.set(iendTail, len - 8);
      }
      const r = inspectImage(body); // a throw fails the test
      if (r.reason?.includes('missing IEND')) reachedIendCheck++;
      if (r.ok && r.mime === 'image/png') pngAccepted++;
    }
    expect(reachedIendCheck).toBeGreaterThan(0);
    expect(pngAccepted).toBeGreaterThan(0);
  });
});

describe('validateImageBytes', () => {
  it('reports the byte count and accepts a matching aspect within tolerance', () => {
    const r = validateImageBytes(PNG_720, { expectedWidth: 1920, expectedHeight: 1080 });
    expect(r).toMatchObject({ ok: true, aspect_match: true, expected: { width: 1920, height: 1080 }, bytes: PNG_720.byteLength });
  });

  it('applies the tolerance relative to the requested aspect', () => {
    // 200x100 = 2.0 vs requested 1.9: 5.26% off.
    expect(validateImageBytes(JPEG_200x100, { expectedWidth: 190, expectedHeight: 100, minBytes: 0 }).ok).toBe(false);
    expect(validateImageBytes(JPEG_200x100, { expectedWidth: 190, expectedHeight: 100, minBytes: 0, aspectTolerance: 0.06 }).ok).toBe(true);
    expect(validateImageBytes(JPEG_200x100, { expectedWidth: 2, expectedHeight: 1, minBytes: 0, aspectTolerance: 0 }).ok).toBe(true);
  });

  it('skips the aspect check when no expectation is given', () => {
    expect(validateImageBytes(PNG_720)).toMatchObject({ ok: true, expected: null, aspect_match: null });
  });

  it('rejects null input without throwing', () => {
    expect(validateImageBytes(null)).toMatchObject({ ok: false, bytes: 0, reason: 'empty body' });
  });

  // Regression: in the original, NaN compares false, so a NaN minBytes skipped the
  // size check and a NaN expected dimension silently skipped the aspect check; an
  // infinite aspectTolerance made the aspect comparison always true.
  it('rejects option values that would silently disable a check', () => {
    expect(validateImageBytes(JPEG_200x100, { minBytes: Number.NaN })).toMatchObject({ ok: false, reason: expect.stringMatching(/invalid minBytes/) });
    expect(validateImageBytes(encodePng(64, 64, [9, 9, 9]), { expectedWidth: Number.NaN, expectedHeight: 720 }).reason).toMatch(/invalid expected dimensions/);
    expect(validateImageBytes(PNG_720, { expectedWidth: 1280 }).reason).toMatch(/invalid expected dimensions/);
    expect(validateImageBytes(PNG_720, { expectedWidth: 0, expectedHeight: 720 }).reason).toMatch(/invalid expected dimensions/);
    expect(validateImageBytes(PNG_720, { expectedWidth: 1280, expectedHeight: 720, aspectTolerance: Number.NaN }).reason).toMatch(/invalid aspectTolerance/);
    expect(validateImageBytes(PNG_720, { expectedWidth: 1280, expectedHeight: 720, aspectTolerance: -0.1 }).reason).toMatch(/invalid aspectTolerance/);
    expect(validateImageBytes(PNG_720, { expectedWidth: 1280, expectedHeight: 720, aspectTolerance: Number.POSITIVE_INFINITY }).reason).toMatch(/invalid aspectTolerance/);
  });

  it('rejects an infinite tolerance even when the aspect ratio is grossly wrong', () => {
    // The original accepted this: |1.0 - 16/9| / (16/9) <= Infinity is always true.
    expect(validateImageBytes(encodePng(64, 64, [9, 9, 9]), { expectedWidth: 1920, expectedHeight: 1080, aspectTolerance: Number.POSITIVE_INFINITY })).toMatchObject({ ok: false, reason: expect.stringMatching(/invalid aspectTolerance/) });
  });
});
