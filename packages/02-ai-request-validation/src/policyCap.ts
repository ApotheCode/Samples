// @provenance new

import { describeValue } from './untypedInput';

/**
 * Validate a numeric policy cap before it is used in a comparison.
 *
 * `length > cap` is false for every length when cap is NaN, so an unvalidated cap
 * fails open. A cap must be a positive safe integer; anything else (NaN, Infinity,
 * zero, negative, fractional, or a non-number from an untyped caller) is reported
 * as an error so the request is rejected.
 *
 * Returns an error message, or null when the cap is usable.
 */
export function policyCapError(name: string, cap: unknown): string | null {
  if (typeof cap === 'number' && Number.isSafeInteger(cap) && cap > 0) return null;
  return `policy cap ${name} must be a positive integer (got ${describeValue(cap)})`;
}
