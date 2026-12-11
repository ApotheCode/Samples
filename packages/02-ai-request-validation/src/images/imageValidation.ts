// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-18, M-02-19, M-02-20

/**
 * Offline image validation — inspect raw downloaded bytes WITHOUT any decoder,
 * network, or provider. Detect the format from magic bytes (PNG / JPEG), parse the
 * pixel dimensions from the header, and reject anything corrupt, partial, empty, or
 * of an unsupported format. Fail-closed: an image that cannot be positively parsed
 * and bounded is rejected, so a bad/partial download is never registered as a real
 * asset. Pure + deterministic.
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
  // Completeness: a valid PNG terminates with the IEND chunk. A header-valid but
  // truncated download (cut off mid-IDAT) is rejected here (partial-download defense).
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
      // Completeness: a valid JPEG terminates with EOI (FF D9). A file cut off mid-scan
      // retains a reachable SOF header but no EOI — reject it (partial-download defense).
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

/** Detect the format from magic bytes and parse dimensions. Never throws. */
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
 * Full validation of downloaded image bytes against a requested spec. Rejects
 * corrupt/partial/unsupported/empty bytes and, when expected dimensions are given,
 * a gross aspect-ratio mismatch (providers may round the exact pixel count, so the
 * check is on aspect ratio within a tolerance, not exact equality). Invalid options
 * are rejected rather than ignored. Fail-closed.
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
