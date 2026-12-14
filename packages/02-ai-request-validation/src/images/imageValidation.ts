// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-18, M-02-19, M-02-20, M-02-35

/**
 * Offline structural checks on raw downloaded image bytes, with no decoder,
 * network, or provider. Pure and deterministic. Four different things are involved,
 * and only the first three are done:
 *
 * 1. Format identification: the PNG 8-byte signature or the JPEG SOI marker (FF D8).
 *    Bodies under 24 bytes are rejected first; anything else is rejected as an
 *    unsupported format.
 * 2. Dimension inspection: for PNG, the first chunk header must declare length 13
 *    and type IHDR, and width and height are read from its first 8 data bytes; the
 *    rest of the IHDR data and its CRC are not read. For JPEG, width and height come
 *    from the first start-of-frame segment reached by walking the marker segments.
 *    Zero and over-cap sizes are rejected.
 * 3. Truncation detection: the body must end with the PNG IEND chunk (its type and
 *    fixed CRC) or the JPEG EOI marker (FF D9). Only the final bytes are compared.
 *    This rejects a partial download whose last bytes are not the end marker, but it
 *    is not a guarantee: a body cut where it happens to end on the same bytes, or one
 *    with bytes missing from the middle, is accepted.
 * 4. Decoding: NOT done. Chunk CRCs are not computed (the IEND CRC is only compared
 *    as a fixed constant in step 3). The IDAT stream, the JPEG tables and scan data,
 *    and even the presence of IDAT or a scan, are not checked. A body with a valid
 *    header and trailer but corrupt image data is accepted.
 *
 * Fail-closed within those checks: bytes that do not pass all three are rejected.
 */

export type ImageMime = 'image/png' | 'image/jpeg';

export interface ImageInspection {
  ok: boolean;
  mime: ImageMime | null;
  width: number;
  height: number;
  reason: string | null;
}

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
/** A generous sanity cap so a corrupt header cannot claim an absurd size. */
export const MAX_IMAGE_DIMENSION = 16384;
const MIN_IMAGE_BYTES = 24;

function isPng(b: Uint8Array): boolean {
  if (b.length < PNG_SIG.length) return false;
  for (let i = 0; i < PNG_SIG.length; i++) if (b[i] !== PNG_SIG[i]) return false;
  return true;
}

/** The trailing bytes of a complete PNG (the IEND chunk: 'IEND' + its fixed CRC). */
const PNG_IEND_TAIL = [0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82];
function endsWith(b: Uint8Array, tail: number[]): boolean {
  if (b.length < tail.length) return false;
  const off = b.length - tail.length;
  for (let i = 0; i < tail.length; i++) if (b[off + i] !== tail[i]) return false;
  return true;
}

function parsePng(b: Uint8Array): ImageInspection {
  // Signature (8) + IHDR length (4) + 'IHDR' (4) + width (4) + height (4) => needs >= 24 bytes.
  if (b.length < 24) return { ok: false, mime: 'image/png', width: 0, height: 0, reason: 'PNG truncated before IHDR' };
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const ihdrLen = dv.getUint32(8, false);
  if (ihdrLen !== 13) return { ok: false, mime: 'image/png', width: 0, height: 0, reason: `PNG first chunk length ${ihdrLen} != 13 (not IHDR)` };
  if (b[12] !== 0x49 || b[13] !== 0x48 || b[14] !== 0x44 || b[15] !== 0x52) return { ok: false, mime: 'image/png', width: 0, height: 0, reason: 'PNG first chunk is not IHDR' };
  const width = dv.getUint32(16, false);
  const height = dv.getUint32(20, false);
  const dims = boundDims('image/png', width, height);
  if (!dims.ok) return dims;
  // Truncation check: a valid PNG terminates with the IEND chunk. A header-valid
  // download cut off before its end (for example mid-IDAT) is rejected here. Only the
  // last 8 bytes are compared; the chunks in between are not walked or CRC-checked.
  if (!endsWith(b, PNG_IEND_TAIL)) return { ok: false, mime: 'image/png', width, height, reason: 'PNG truncated (missing IEND end chunk — partial download?)' };
  return dims;
}

// JPEG start-of-frame markers carry the dimensions. Exclude non-SOF C-range markers.
const NON_SOF = new Set([0xc4 /* DHT */, 0xc8 /* JPG */, 0xcc /* DAC */]);
function isSof(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && !NON_SOF.has(marker);
}

function parseJpeg(b: Uint8Array): ImageInspection {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  let i = 2; // past SOI (FF D8)
  while (i + 1 < b.length) {
    if (b[i] !== 0xff) { i++; continue; } // resync to a marker prefix
    // Skip any fill bytes (0xFF 0xFF ...).
    let marker = b[i + 1] ?? -1;
    while (marker === 0xff && i + 2 < b.length) { i++; marker = b[i + 1] ?? -1; }
    if (marker === 0xd9 || marker === 0xda) return { ok: false, mime: 'image/jpeg', width: 0, height: 0, reason: 'JPEG reached SOS/EOI before a start-of-frame (no dimensions)' };
    // Standalone markers (RSTn, TEM) carry no length segment.
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) { i += 2; continue; }
    if (i + 3 >= b.length) return { ok: false, mime: 'image/jpeg', width: 0, height: 0, reason: 'JPEG truncated inside a marker segment' };
    const segLen = dv.getUint16(i + 2, false); // includes the 2 length bytes
    if (segLen < 2) return { ok: false, mime: 'image/jpeg', width: 0, height: 0, reason: 'JPEG malformed segment length' };
    if (isSof(marker)) {
      if (i + 9 > b.length) return { ok: false, mime: 'image/jpeg', width: 0, height: 0, reason: 'JPEG truncated inside SOF' };
      const height = dv.getUint16(i + 5, false);
      const width = dv.getUint16(i + 7, false);
      const dims = boundDims('image/jpeg', width, height);
      if (!dims.ok) return dims;
      // Truncation check: a valid JPEG terminates with EOI (FF D9). A file cut off
      // mid-scan keeps a reachable SOF header; unless its last 2 bytes happen to be
      // FF D9, it is rejected here. Only the last 2 bytes are compared; the segments
      // after the SOF, and the scan data, are not read.
      if (!(b[b.length - 2] === 0xff && b[b.length - 1] === 0xd9)) return { ok: false, mime: 'image/jpeg', width, height, reason: 'JPEG truncated (missing EOI end marker — partial download?)' };
      return dims;
    }
    i += 2 + segLen; // marker (2) then the segment payload
  }
  return { ok: false, mime: 'image/jpeg', width: 0, height: 0, reason: 'JPEG ended without a start-of-frame (partial/corrupt)' };
}

function boundDims(mime: ImageMime, width: number, height: number): ImageInspection {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return { ok: false, mime, width, height, reason: `non-positive dimensions ${width}x${height}` };
  }
  if (width > MAX_IMAGE_DIMENSION || height > MAX_IMAGE_DIMENSION) {
    return { ok: false, mime, width, height, reason: `dimensions ${width}x${height} exceed cap ${MAX_IMAGE_DIMENSION}` };
  }
  return { ok: true, mime, width, height, reason: null };
}

/**
 * Identify the format from its signature, read the dimensions from the header and
 * require the end marker (see the module comment). Does not decode the image data,
 * so `ok: true` does not mean the image is decodable. Never throws.
 */
export function inspectImage(bytes: Uint8Array | null | undefined): ImageInspection {
  if (!bytes || bytes.length === 0) return { ok: false, mime: null, width: 0, height: 0, reason: 'empty body' };
  if (bytes.length < MIN_IMAGE_BYTES) return { ok: false, mime: null, width: 0, height: 0, reason: `body too small (${bytes.length} bytes) to be a valid image` };
  if (isPng(bytes)) return parsePng(bytes);
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return parseJpeg(bytes);
  return { ok: false, mime: null, width: 0, height: 0, reason: 'unsupported format (magic bytes are neither PNG nor JPEG)' };
}

export interface ImageValidationResult {
  ok: boolean;
  mime: ImageMime | null;
  width: number;
  height: number;
  bytes: number;
  reason: string | null;
  expected: { width: number; height: number } | null;
  /** null when no expected dims given; otherwise whether the aspect ratio matched within tolerance. */
  aspect_match: boolean | null;
}

export interface ImageBytesOptions {
  /** Requested width. If either expected dimension is given, both must be positive finite numbers. */
  expectedWidth?: number;
  expectedHeight?: number;
  /** Minimum body size in bytes (default 64). Must be a finite number >= 0. */
  minBytes?: number;
  /** Relative aspect-ratio tolerance (default 0.05). Must be a finite number >= 0. */
  aspectTolerance?: number;
}

const isPositiveFinite = (n: number | undefined): n is number => n !== undefined && Number.isFinite(n) && n > 0;
const isNonNegativeFinite = (n: number | undefined): boolean => n === undefined || (Number.isFinite(n) && n >= 0);

/**
 * Reject option values that would silently disable a check: NaN compares false
 * with everything, so a NaN minBytes or expected dimension would otherwise skip
 * its check instead of failing, and an infinite aspectTolerance would accept any
 * aspect ratio.
 */
function optionsError(opts: ImageBytesOptions): string | null {
  const { expectedWidth: w, expectedHeight: h } = opts;
  if ((w !== undefined || h !== undefined) && !(isPositiveFinite(w) && isPositiveFinite(h))) {
    return `invalid expected dimensions ${String(w)}x${String(h)} (both must be positive finite numbers)`;
  }
  if (!isNonNegativeFinite(opts.minBytes)) return `invalid minBytes ${String(opts.minBytes)}`;
  if (!isNonNegativeFinite(opts.aspectTolerance)) return `invalid aspectTolerance ${String(opts.aspectTolerance)}`;
  return null;
}

/**
 * Validate downloaded image bytes against a requested spec: the structural checks of
 * inspectImage (format signature, header dimensions, end marker; no decoding), a
 * minimum body size and, when expected dimensions are given, a gross aspect-ratio
 * mismatch (providers may round the exact pixel count, so the check is on aspect
 * ratio within a tolerance, not exact equality). Empty and unsupported bodies, and a
 * body whose final bytes are not the end marker, are rejected; a body with corrupt
 * image data between an intact header and trailer is not. Invalid options are rejected
 * rather than ignored.
 */
export function validateImageBytes(bytes: Uint8Array | null | undefined, opts: ImageBytesOptions = {}): ImageValidationResult {
  const minBytes = opts.minBytes ?? 64;
  const inspection = inspectImage(bytes);
  const base: ImageValidationResult = {
    ok: false, mime: inspection.mime, width: inspection.width, height: inspection.height,
    bytes: bytes?.byteLength ?? 0, reason: inspection.reason, expected: null, aspect_match: null,
  };
  const badOptions = optionsError(opts);
  if (badOptions) return { ...base, reason: badOptions };
  if (!inspection.ok) return base;
  if (base.bytes < minBytes) return { ...base, reason: `body ${base.bytes} bytes < minimum ${minBytes} (partial download?)` };

  const { expectedWidth, expectedHeight } = opts;
  if (expectedWidth !== undefined && expectedHeight !== undefined) {
    const expected = { width: expectedWidth, height: expectedHeight };
    const tol = opts.aspectTolerance ?? 0.05;
    const gotAspect = inspection.width / inspection.height;
    const wantAspect = expected.width / expected.height;
    const aspectMatch = Math.abs(gotAspect - wantAspect) / wantAspect <= tol;
    if (!aspectMatch) {
      return { ...base, expected, aspect_match: false, reason: `aspect ${inspection.width}x${inspection.height} differs from requested ${expected.width}x${expected.height} beyond ${Math.round(tol * 100)}% tolerance` };
    }
    return { ...base, ok: true, reason: null, expected, aspect_match: true };
  }
  return { ...base, ok: true, reason: null };
}
