// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-08, M-02-09, M-02-10, M-02-25, M-02-26

/**
 * Pre-flight validation for a text-to-speech request. Reject malformed/unsafe
 * requests BEFORE any provider call (fail-closed). This guards correctness and
 * filesystem safety, not cost: a request must carry non-empty bounded text, a
 * concrete voice id and model, a usable policy cap, and ids that are safe to use
 * in an output filename.
 *
 * Fields are read as `unknown`, so input from an untyped caller (for example
 * parsed JSON) with a missing or wrongly typed field is reported in `errors`
 * instead of throwing.
 */
import { checkAssetId } from './sanitize';
import { policyCapError } from '../policyCap';
import { isRecord, notAnObjectError, stringFieldError } from '../untypedInput';

export interface AudioRequestSpec {
  text: string;
  voiceId: string | null;
  model: string;
  assetId: string;
  /** Id of the collection the asset belongs to; also used in output paths. */
  collectionId: string;
  /** Hard cap on input length from the active policy (UTF-16 code units). */
  policyMaxInputChars: number;
}

export interface AudioRequestValidation {
  ok: boolean;
  errors: string[];
}

export function validateAudioRequest(spec: AudioRequestSpec): AudioRequestValidation {
  const input: unknown = spec;
  if (!isRecord(input)) return { ok: false, errors: [notAnObjectError(input)] };
  const errors: string[] = [];

  const cap = input.policyMaxInputChars;
  const capError = policyCapError('policyMaxInputChars', cap);
  if (capError) errors.push(capError);

  const text = input.text;
  if (typeof text !== 'string' || text.trim().length === 0) errors.push('input text is empty');
  else if (!capError && typeof cap === 'number' && text.length > cap) errors.push(`input text ${text.length} chars exceeds policy cap ${cap}`);

  const voiceError = stringFieldError(input.voiceId, 'voice id');
  if (voiceError) errors.push(voiceError);
  const modelError = stringFieldError(input.model, 'model');
  if (modelError) errors.push(modelError);

  const idCheck = checkAssetId(input.assetId);
  if (!idCheck.ok) errors.push(`unsafe asset id: ${idCheck.reason ?? 'unknown'} (suggested: ${idCheck.sanitized})`);
  const collectionCheck = checkAssetId(input.collectionId);
  if (!collectionCheck.ok) errors.push(`unsafe collection id: ${collectionCheck.reason ?? 'unknown'} (suggested: ${collectionCheck.sanitized})`);

  return { ok: errors.length === 0, errors };
}
