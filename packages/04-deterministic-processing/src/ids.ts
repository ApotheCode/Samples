// @provenance sanitised-adaptation
// @origin research-ingestion
// @changes M-04-11, M-04-12, M-04-13, M-04-14, M-04-15, M-04-16, M-04-17, M-04-31

/**
 * Name-based identifiers and stable serialisation helpers.
 *
 * `uuidV5` derives an RFC 9562 (formerly RFC 4122) version-5 UUID from a
 * namespace UUID and a name, without a third-party dependency. The same
 * (namespace, name) pair always yields the same UUID, so identifiers can be
 * recomputed from their natural keys instead of being stored.
 */
import { createHash } from "node:crypto";

import { canonicalize } from "./canonical";
import { sha256 } from "./hash";

/** RFC 9562 Appendix A: namespace for fully qualified domain names. */
export const UUID_NAMESPACE_DNS = "6ba7b810-9dad-11d1-80b4-00c04fd430c8";
/** RFC 9562 Appendix A: namespace for URLs. */
export const UUID_NAMESPACE_URL = "6ba7b811-9dad-11d1-80b4-00c04fd430c8";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function namespaceBytes(namespace: string): Buffer {
  if (!UUID_PATTERN.test(namespace)) {
    throw new TypeError(`Invalid UUID namespace (expected 8-4-4-4-12 hex form): ${namespace}`);
  }
  return Buffer.from(namespace.replace(/-/g, ""), "hex");
}

/**
 * Version-5 (SHA-1, name-based) UUID of `name` within `namespace`.
 *
 * The namespace is required: callers choose a standard namespace
 * (`UUID_NAMESPACE_DNS`, `UUID_NAMESPACE_URL`) or their own application
 * namespace UUID. The name is hashed as UTF-8; output is lowercase.
 *
 * SHA-1 is what the RFC specifies for version 5. The result is an identifier,
 * not a security digest.
 */
export function uuidV5(name: string, namespace: string): string {
  const hash = createHash("sha1")
    .update(Buffer.concat([namespaceBytes(namespace), Buffer.from(name, "utf8")]))
    .digest();
  hash.writeUInt8((hash.readUInt8(6) & 0x0f) | 0x50, 6); // version 5 in the high nibble of octet 6
  hash.writeUInt8((hash.readUInt8(8) & 0x3f) | 0x80, 8); // RFC variant (binary 10) in octet 8
  const hex = hash.subarray(0, 16).toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Text normalisation for de-duplication: Unicode NFKC, then every run of
 * whitespace collapsed to one space, then trimmed.
 *
 * NFKC is deliberately lossy: it folds compatibility characters (full-width
 * forms, ligatures, superscripts) into their plain equivalents, so visually
 * distinct inputs can normalise to the same text. Use it for matching, never
 * to store the text.
 */
export function normalizeText(text: string): string {
  return text.normalize("NFKC").replace(/\s+/gu, " ").trim();
}

/** SHA-256 of `normalizeText(text)`. */
export function normalizedTextHash(text: string): string {
  return sha256(normalizeText(text));
}

/**
 * Stable JSON for hashing. Delegates to `canonicalize` (./canonical.ts), so it
 * has the same contract: `JSON.stringify` value model, UTF-16 code-unit key
 * order, and a TypeError on cycles, BigInt, `JSON.rawJSON` values and
 * top-level values with no JSON representation.
 */
export function stableJson(value: unknown): string {
  return canonicalize(value);
}
