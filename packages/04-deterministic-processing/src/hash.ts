// @provenance sanitised-adaptation
// @origin ai-content-engine
// @origin research-ingestion
// @changes M-04-03, M-04-04, M-04-29

import { createHash } from "node:crypto";

/**
 * Lowercase hex SHA-256 of the UTF-8 encoding of `input`.
 *
 * Note: UTF-8 encoding replaces a lone surrogate with U+FFFD, so two strings
 * that differ only in unpaired surrogates hash identically. Hash the output of
 * `canonicalize()` (which escapes lone surrogates as `\udXXX`) when the input
 * may contain arbitrary UTF-16.
 */
export function sha256(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}
