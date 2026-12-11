// @provenance new

import { describe, expect, it } from "vitest";

import * as api from "../src/index";

describe("public entry point", () => {
  it("exposes the documented functions", () => {
    expect(Object.keys(api).sort()).toEqual(
      [
        "HASH_ALGORITHM",
        "TRACKING_PARAM_NAMES",
        "UUID_NAMESPACE_DNS",
        "UUID_NAMESPACE_URL",
        "UrlPolicyError",
        "byCodeUnit",
        "canonicalUrlHash",
        "canonicalize",
        "canonicalizeUrl",
        "describeUrl",
        "hashCanonical",
        "normalizeText",
        "normalizedTextHash",
        "sha256",
        "stableJson",
        "uuidV5",
      ].sort(),
    );
  });

  it("composes: a stable content key for a record that contains a URL", () => {
    const record = { url: api.canonicalizeUrl("HTTPS://Example.org/a/#x"), tags: ["b", "a"].sort(api.byCodeUnit) };
    expect(api.canonicalize(record)).toBe('{"tags":["a","b"],"url":"https://example.org/a"}');
    expect(api.hashCanonical(record)).toBe(api.sha256(api.canonicalize(record)));
  });
});
