// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-02-14, M-02-15, M-02-16, M-02-17, M-02-29

/**
 * Pre-flight validation for a text-generation request. Reject malformed requests
 * BEFORE any API call (fail-closed). This guards correctness, not cost: a request
 * must carry a prompt, a prompt id, version and SHA-256 hash, a concrete model, a
 * temperature in [0, 1], a bounded output budget under a usable policy cap, and a
 * known stage. When a stage requires a prior approval, anything other than an
 * explicit `approvalSatisfied: true` is rejected.
 *
 * Fields are read as `unknown`, so input from an untyped caller (for example
 * parsed JSON) with a missing or wrongly typed field is reported in `errors`
 * instead of throwing.
 */
import { policyCapError } from '../policyCap';
import { describeValue, isRecord, notAnObjectError, stringFieldError } from '../untypedInput';

/** Synthetic request stages for this example; a real system supplies its own. */
export const REQUEST_STAGES = ['draft', 'review', 'publish'] as const;
export type RequestStage = (typeof REQUEST_STAGES)[number];

/** Stages that must not run until a prior approval has been recorded. */
export const APPROVAL_GATED_STAGES: ReadonlySet<RequestStage> = new Set<RequestStage>(['publish']);

export interface LiveRequestSpec {
  promptText: string;
  promptId: string;
  promptVersion: string;
  promptHash: string | null;
  model: string;
  temperature: number;
  maxOutputTokens: number;
  stage: RequestStage;
  /** Gated stages must supply `true`; a missing flag counts as not approved. */
  approvalSatisfied?: boolean;
  /** Hard cap on output tokens from the active policy. */
  policyMaxOutputTokens: number;
}

export interface RequestValidation {
  ok: boolean;
  errors: string[];
}

function isRequestStage(value: unknown): value is RequestStage {
  return typeof value === 'string' && (REQUEST_STAGES as readonly string[]).includes(value);
}

export function validateLiveRequest(spec: LiveRequestSpec): RequestValidation {
  const input: unknown = spec;
  if (!isRecord(input)) return { ok: false, errors: [notAnObjectError(input)] };
  const errors: string[] = [];

  const promptText = input.promptText;
  if (typeof promptText !== 'string' || promptText.trim().length === 0) errors.push('prompt is empty');
  for (const [value, name] of [[input.promptId, 'prompt_id'], [input.promptVersion, 'prompt_version']] as const) {
    const fieldError = stringFieldError(value, name);
    if (fieldError) errors.push(fieldError);
  }
  const promptHash = input.promptHash;
  if (typeof promptHash !== 'string' || !/^[0-9a-f]{64}$/.test(promptHash)) errors.push('prompt_hash is missing or not a sha256');
  const modelError = stringFieldError(input.model, 'model');
  if (modelError) errors.push(modelError);

  const temperature = input.temperature;
  if (typeof temperature !== 'number') errors.push(`temperature must be a number (got ${describeValue(temperature)})`);
  else if (!Number.isFinite(temperature) || temperature < 0 || temperature > 1) errors.push(`temperature ${temperature} out of range [0,1]`);

  const cap = input.policyMaxOutputTokens;
  const capError = policyCapError('policyMaxOutputTokens', cap);
  if (capError) errors.push(capError);
  const maxOutputTokens = input.maxOutputTokens;
  if (typeof maxOutputTokens !== 'number') errors.push(`maxOutputTokens must be a positive integer (got ${describeValue(maxOutputTokens)})`);
  else if (!Number.isInteger(maxOutputTokens) || maxOutputTokens <= 0) errors.push(`maxOutputTokens ${maxOutputTokens} must be a positive integer`);
  else if (!capError && typeof cap === 'number' && maxOutputTokens > cap) errors.push(`maxOutputTokens ${maxOutputTokens} exceeds policy cap ${cap}`);

  const stage = input.stage;
  if (!isRequestStage(stage)) errors.push(typeof stage === 'string' ? `unknown request stage '${stage}'` : `unknown request stage (got ${describeValue(stage)})`);
  else if (APPROVAL_GATED_STAGES.has(stage) && input.approvalSatisfied !== true) errors.push(`stage '${stage}' requires a satisfied prior approval`);

  return { ok: errors.length === 0, errors };
}
