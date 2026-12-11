// @provenance new

import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { canonicalize } from "../src/canonical";
import {
  UUID_NAMESPACE_DNS,
  UUID_NAMESPACE_URL,
  normalizeText,
  normalizedTextHash,
  stableJson,
  uuidV5,
} from "../src/ids";

/**
 * Independent reference: SHA-1 over namespace bytes + UTF-8 name, then set the
 * version and variant bits by string manipulation (RFC 9562 section 5.5).
 */
function referenceUuidV5(name: string, namespace: string): string {
  const digest = createHash("sha1")
    .update(Buffer.from(namespace.split("-").join(""), "hex"))
    .update(name, "utf8")
    .digest("hex")
    .slice(0, 32);
  const versioned = digest.slice(0, 12) + "5" + digest.slice(13);
  const variantNibble = ((parseInt(versioned.charAt(16), 16) & 0x3) | 0x8).toString(16);
  const full = versioned.slice(0, 16) + variantNibble + versioned.slice(17);
  return [full.slice(0, 8), full.slice(8, 12), full.slice(12, 16), full.slice(16, 20), full.slice(20)].join("-");
}

describe("uuidV5", () => {
  it("matches the RFC 9562 / RFC 4122 known-answer vector for DNS 'www.example.com'", () => {
    const expected = "2ed6657d-e927-568b-95e1-2665a8aea6a2";
    expect(UUID_NAMESPACE_DNS).toBe("6ba7b810-9dad-11d1-80b4-00c04fd430c8");
    // Check the published value against an independent computation, then the module against both.
    expect(referenceUuidV5("www.example.com", UUID_NAMESPACE_DNS)).toBe(expected);
    expect(uuidV5("www.example.com", UUID_NAMESPACE_DNS)).toBe(expected);
  });

  it("agrees with the independent reference for other names and namespaces", () => {
    const names = ["", "a", "https://example.org/", "\u00E9\u{1F600}", "x".repeat(1000)];
    for (const ns of [UUID_NAMESPACE_DNS, UUID_NAMESPACE_URL, "00000000-0000-0000-0000-000000000000"]) {
      for (const name of names) expect(uuidV5(name, ns)).toBe(referenceUuidV5(name, ns));
    }
  });

  it("sets the version (5) and RFC variant (10xx) bits", () => {
    for (let i = 0; i < 256; i++) {
      const id = uuidV5(`name-${i}`, UUID_NAMESPACE_URL);
      expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    }
  });

  it("is deterministic and namespace-sensitive", () => {
    expect(uuidV5("item", UUID_NAMESPACE_URL)).toBe(uuidV5("item", UUID_NAMESPACE_URL));
    expect(uuidV5("item", UUID_NAMESPACE_URL)).not.toBe(uuidV5("item", UUID_NAMESPACE_DNS));
    expect(uuidV5("item-a", UUID_NAMESPACE_URL)).not.toBe(uuidV5("item-b", UUID_NAMESPACE_URL));
  });

  it("accepts an upper-case namespace and emits lower case", () => {
    expect(uuidV5("www.example.com", UUID_NAMESPACE_DNS.toUpperCase())).toBe("2ed6657d-e927-568b-95e1-2665a8aea6a2");
  });

  it("rejects malformed namespaces with a TypeError", () => {
    for (const bad of ["", "not-a-uuid", "6ba7b8109dad11d180b400c04fd430c8", "6ba7b810-9dad-11d1-80b4-00c04fd430c", "6ba7b810-9dad-11d1-80b4-00c04fd430cg"]) {
      expect(() => uuidV5("x", bad)).toThrow(TypeError);
    }
  });
});

describe("normalizeText / normalizedTextHash", () => {
  it("collapses whitespace runs and trims", () => {
    expect(normalizeText("  a \t\n b  ")).toBe("a b");
  });

  it("applies NFKC (lossy compatibility folding)", () => {
    expect(normalizeText("\uFF21\uFF22\uFF23")).toBe("ABC"); // full-width letters
    expect(normalizeText("\uFB01")).toBe("fi"); // ligature
    expect(normalizeText("e\u0301")).toBe("\u00E9"); // composition
    expect(normalizeText("x\u00A0y")).toBe("x y"); // NBSP folds to a space
  });

  it("hashes the normalised text", () => {
    expect(normalizedTextHash(" \uFF21  b ")).toBe(createHash("sha256").update("A b", "utf8").digest("hex"));
    expect(normalizedTextHash("A b")).toBe(normalizedTextHash("  A\n\nb"));
  });
});

describe("stableJson (regression for defect P04-D03)", () => {
  it("gives the same output as canonicalize, including where a separate sort-then-JSON.stringify serialiser differs", () => {
    const plain = { b: [1, { d: 2, c: 3 }], a: "x" };
    expect(stableJson(plain)).toBe('{"a":"x","b":[1,{"c":3,"d":2}]}');
    // Each value below serialises differently under a serialiser that sorts keys with
    // Array.prototype.sort and then calls JSON.stringify: Dates and other toJSON objects,
    // boxed primitives and integer-like keys.
    const tricky: unknown[] = [
      plain,
      { at: new Date(0) },
      { nested: { toJSON: () => ({ z: 1, a: 2 }) } },
      [new Number(1), new String("s")],
      { b: 1, 10: 2, 2: 3 },
    ];
    for (const value of tricky) expect(stableJson(value)).toBe(canonicalize(value));
  });

  it("throws the same TypeError as canonicalize for a cycle", () => {
    const a: Record<string, unknown> = { k: [] };
    (a.k as unknown[]).push(a);
    expect(() => canonicalize(a)).toThrow('canonicalize: circular reference at $["k"][0]');
    expect(() => stableJson(a)).toThrow('canonicalize: circular reference at $["k"][0]');
  });

  it("honours toJSON, so Dates do not collapse to {}", () => {
    expect(stableJson({ d: new Date(0) })).toBe('{"d":"1970-01-01T00:00:00.000Z"}');
  });

  it("throws TypeError on cycles instead of overflowing the stack", () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => stableJson(a)).toThrow(TypeError);
  });

  it("orders integer-like keys by code unit (RFC 8785), not numerically", () => {
    expect(stableJson({ b: 1, 10: 2, 2: 3 })).toBe('{"10":2,"2":3,"b":1}');
  });

  it("is independent of key insertion order", () => {
    expect(stableJson({ x: 1, y: { q: 1, p: 2 } })).toBe(stableJson({ y: { p: 2, q: 1 }, x: 1 }));
  });
});
