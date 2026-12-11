// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-11, M-02-12, M-02-13, M-02-27, M-02-28

/**
 * Pre-flight validation for an image-generation request. Reject malformed/unsafe
 * requests BEFORE any provider call (fail-closed). This guards correctness and
 * filesystem safety, not cost: a request must carry a non-empty bounded prompt,
 * a concrete model, a known resolution and a well-formed aspect ratio, a usable
 * policy cap, and ids that are safe to use in an output filename.
 *
 * Fields are read as `unknown`, so input from an untyped caller (for example
 * parsed JSON) with a missing or wrongly typed field is reported in `errors`
 * instead of throwing.
 */
import { checkAssetId } from '../audio/sanitize';
import { policyCapError } from '../policyCap';
import { describeValue, isRecord, notAnObjectError, stringFieldError } from '../untypedInput';

/** Resolutions the image provider adapter can map to pixel dimensions. */
export const KNOWN_RESOLUTIONS = ['720p', '1080p', '1440p', '2160p'] as const;
export type KnownResolution = (typeof KNOWN_RESOLUTIONS)[number];

export interface ImageRequestSpec {
  prompt: string;
  model: string;
  resolution: string;
  aspectRatio: string;
  assetId: string;
  /** Id of the collection the image belongs to; also used in output paths. */
  collectionId: string;
  /** Hard cap on prompt length from the active policy (UTF-16 code units). */
  policyMaxPromptChars: number;
}

export interface ImageRequestValidation {
  ok: boolean;
  errors: string[];
}

/** One or two digits on each side, e.g. 16:9 or 21:9. */
const ASPECT_RE = /^\d{1,2}:\d{1,2}$/;

export function validateImageRequest(spec: ImageRequestSpec): ImageRequestValidation {
  const input: unknown = spec;
  if (!isRecord(input)) return { ok: false, errors: [notAnObjectError(input)] };
  const errors: string[] = [];

  const cap = input.policyMaxPromptChars;
  const capError = policyCapError('policyMaxPromptChars', cap);
  if (capError) errors.push(capError);

  const prompt = input.prompt;
  if (typeof prompt !== 'string' || prompt.trim().length === 0) errors.push('image prompt is empty');
  else if (!capError && typeof cap === 'number' && prompt.length > cap) errors.push(`image prompt ${prompt.length} chars exceeds policy cap ${cap}`);

  const modelError = stringFieldError(input.model, 'model');
  if (modelError) errors.push(modelError);

  const resolution = input.resolution;
  if (typeof resolution !== 'string') errors.push(`resolution must be a string (got ${describeValue(resolution)})`);
  else if (!(KNOWN_RESOLUTIONS as readonly string[]).includes(resolution)) errors.push(`unknown resolution '${resolution}' (known: ${KNOWN_RESOLUTIONS.join(', ')})`);

  const aspectRatio = input.aspectRatio;
  if (typeof aspectRatio !== 'string') errors.push(`aspect ratio must be a string (got ${describeValue(aspectRatio)})`);
  else if (!ASPECT_RE.test(aspectRatio)) errors.push(`malformed aspect ratio '${aspectRatio}' (expected e.g. 16:9)`);
  else {
    const [aw, ah] = aspectRatio.split(':').map(Number);
    if (!aw || !ah) errors.push(`aspect ratio '${aspectRatio}' has a zero term`);
  }

  const idCheck = checkAssetId(input.assetId);
  if (!idCheck.ok) errors.push(`unsafe asset id: ${idCheck.reason ?? 'unknown'} (suggested: ${idCheck.sanitized})`);
  const collectionCheck = checkAssetId(input.collectionId);
  if (!collectionCheck.ok) errors.push(`unsafe collection id: ${collectionCheck.reason ?? 'unknown'} (suggested: ${collectionCheck.sanitized})`);

  return { ok: errors.length === 0, errors };
}
