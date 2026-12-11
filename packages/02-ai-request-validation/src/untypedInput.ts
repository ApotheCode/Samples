// @provenance new

/**
 * Helpers for reading a request that may come from an untyped caller (parsed
 * JSON, a plain JavaScript caller). The validators read every field as `unknown`
 * and use these helpers, so a missing, null or wrongly typed value becomes an
 * error message rather than a thrown TypeError.
 */

/** True for a non-null, non-array object. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Short description of a value for an error message. Numbers are shown as
 * written; anything else is shown by its type, so the message never echoes an
 * arbitrary object and building it never throws.
 */
export function describeValue(value: unknown): string {
  if (typeof value === 'number') return String(value);
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

/**
 * Error for a required, non-empty string field, or null when the value is
 * usable. A missing (undefined or null) or blank value reports `<name> is
 * missing`; any other non-string reports its type.
 */
export function stringFieldError(value: unknown, name: string): string | null {
  if (typeof value === 'string') return value.trim().length === 0 ? `${name} is missing` : null;
  if (value === undefined || value === null) return `${name} is missing`;
  return `${name} must be a string (got ${describeValue(value)})`;
}

/** Error returned when the whole request is not an object. */
export function notAnObjectError(value: unknown): string {
  return `request must be an object (got ${describeValue(value)})`;
}
