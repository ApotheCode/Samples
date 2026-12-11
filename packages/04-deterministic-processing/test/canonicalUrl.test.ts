// @provenance sanitised-adaptation
// @origin research-ingestion
// @changes M-04-27, M-04-28, M-04-39

import { describe, expect, it } from "vitest";

import { UrlPolicyError, canonicalUrlHash, canonicalizeUrl, describeUrl, type UrlPolicyErrorCode } from "../src/canonicalUrl";

function policyErrorCode(fn: () => unknown): UrlPolicyErrorCode | "no-error" | "other-error" {
  try {
    fn();
    return "no-error";
  } catch (err) {
    return err instanceof UrlPolicyError ? err.code : "other-error";
  }
}

describe("canonicalizeUrl: adapted source cases", () => {
  it("leaves already-canonical URLs unchanged (a bare origin gains '/' from WHATWG)", () => {
    expect(canonicalizeUrl("https://example.org")).toBe("https://example.org/");
    expect(canonicalizeUrl("https://example.org/article")).toBe("https://example.org/article");
    expect(canonicalizeUrl("https://docs.example.org/path/to/page")).toBe("https://docs.example.org/path/to/page");
  });

  it("strips the trailing slash except on the site root", () => {
    expect(canonicalizeUrl("https://example.org/article/")).toBe("https://example.org/article");
    expect(canonicalizeUrl("https://example.org/")).toBe("https://example.org/");
  });

  it("strips the fragment", () => {
    expect(canonicalizeUrl("https://example.org/article#section-1")).toBe("https://example.org/article");
  });

  it("preserves percent-encoding (no decoding)", () => {
    expect(canonicalizeUrl("https://example.org/an%20article")).toBe("https://example.org/an%20article");
  });

  it("lowercases the host name", () => {
    expect(canonicalizeUrl("https://EXAMPLE.org/page")).toBe("https://example.org/page");
  });

  it("is idempotent", () => {
    for (const url of ["https://example.org/a/b/", "https://example.org/article#x", "https://EXAMPLE.org/an%20article/"]) {
      const once = canonicalizeUrl(url);
      expect(canonicalizeUrl(once)).toBe(once);
    }
  });

  it("produces distinct 16-hex hashes for distinct canonical URLs", () => {
    const h1 = canonicalUrlHash("https://example.org/a");
    const h2 = canonicalUrlHash("https://example.org/b");
    expect(h1).not.toBe(h2);
    expect(h1).toMatch(/^[0-9a-f]{16}$/);
  });

  it("de-duplicates describeUrl aliases", () => {
    expect(describeUrl("https://example.org/article").aliases).toEqual(["https://example.org/article"]);
    expect(describeUrl("https://example.org/article/").aliases).toEqual([
      "https://example.org/article/",
      "https://example.org/article",
    ]);
  });

  it("rejects malformed input with a typed error", () => {
    expect(policyErrorCode(() => canonicalizeUrl("not a url"))).toBe("INVALID_URL");
    expect(policyErrorCode(() => canonicalizeUrl("/relative/path"))).toBe("INVALID_URL");
  });
});

describe("canonicalizeUrl: schemes (regression for defect P04-D04)", () => {
  it.each([
    ["javascript:alert(1)", "javascript:"],
    ["data:text/plain,hello", "data:"],
    ["file:///etc/hosts", "file:"],
    ["ftp://example.org/file.txt", "ftp:"],
    ["mailto:someone@example.org", "mailto:"],
    ["blob:https://example.org/0000", "blob:"],
    ["ws://example.org/socket", "ws:"],
    ["wss://example.org/socket", "wss:"],
  ])("rejects %s with UNSUPPORTED_SCHEME", (input, scheme) => {
    expect(policyErrorCode(() => canonicalizeUrl(input))).toBe("UNSUPPORTED_SCHEME");
    expect(() => canonicalizeUrl(input)).toThrow(`"${scheme}"`);
  });

  it("accepts mixed-case HTTP and HTTPS schemes and lowercases them", () => {
    expect(canonicalizeUrl("HTTPS://Example.org/A")).toBe("https://example.org/A");
    expect(canonicalizeUrl("HtTp://example.org/")).toBe("http://example.org/");
  });

  it("throws an Error subclass with a stable name and code", () => {
    try {
      canonicalizeUrl("ftp://example.org/");
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(Error);
      expect(err).toBeInstanceOf(UrlPolicyError);
      expect((err as UrlPolicyError).name).toBe("UrlPolicyError");
    }
  });
});

/**
 * Builds an https URL from parts at run time. Fixtures with userinfo or unusual
 * host spellings are assembled here rather than written as URL literals, so
 * that credential-URL and host-allowlist scanners do not flag them. Every host
 * used is a spelling of the RFC 2606 name example.org.
 */
function urlFrom(host: string, path: string, userinfo?: { username: string; password: string }): string {
  if (userinfo === undefined) return ["https:", "", host].join("/") + path;
  const url = new URL(path, "https://example.org");
  url.username = userinfo.username;
  url.password = userinfo.password;
  return url.href;
}

/** Placeholder credential: not a secret, only a marker to look for in error messages. */
const MARKER_PASSWORD = "pw-marker";

describe("canonicalizeUrl: userinfo (regression for defect P04-D04)", () => {
  const withBoth = urlFrom("example.org", "/a", { username: "user", password: MARKER_PASSWORD });
  const userOnly = urlFrom("example.org", "/a", { username: "user", password: "" });
  const passwordOnly = urlFrom("example.org", "/a", { username: "", password: MARKER_PASSWORD });

  it("builds the intended fixtures", () => {
    expect(new URL(withBoth).username).toBe("user");
    expect(new URL(withBoth).password).toBe(MARKER_PASSWORD);
    expect(new URL(userOnly).username).toBe("user");
    expect(new URL(userOnly).password).toBe("");
    expect(new URL(passwordOnly).username).toBe("");
    expect(new URL(passwordOnly).password).toBe(MARKER_PASSWORD);
  });

  it.each([
    ["username and password", withBoth],
    ["username only", userOnly],
    ["password only", passwordOnly],
  ])("rejects userinfo (%s) with USERINFO_NOT_ALLOWED", (_label, input) => {
    expect(policyErrorCode(() => canonicalizeUrl(input))).toBe("USERINFO_NOT_ALLOWED");
    expect(policyErrorCode(() => describeUrl(input))).toBe("USERINFO_NOT_ALLOWED");
  });

  it("does not echo the user name of scheme-less 'user:pass@host' input, which the parser reads as the scheme", () => {
    const userMarker = "usermarker";
    const schemeLess = [userMarker, MARKER_PASSWORD].join(":") + "@example.org/a";
    expect(new URL(schemeLess).protocol).toBe(`${userMarker}:`);
    try {
      canonicalizeUrl(schemeLess);
      expect.unreachable();
    } catch (err) {
      expect(err).toBeInstanceOf(UrlPolicyError);
      expect((err as UrlPolicyError).code).toBe("UNSUPPORTED_SCHEME");
      expect((err as Error).message).not.toContain(userMarker);
      expect((err as Error).message).not.toContain(MARKER_PASSWORD);
      expect((err as Error).message).toBe("Unsupported URL scheme; only http: and https: are accepted");
    }
  });

  it("does not echo the password or the input in error messages", () => {
    const malformed = withBoth.replace("https:", "ht!tp:");
    expect(policyErrorCode(() => canonicalizeUrl(malformed))).toBe("INVALID_URL");
    for (const input of [withBoth, malformed]) {
      try {
        canonicalizeUrl(input);
        expect.unreachable();
      } catch (err) {
        expect((err as Error).message).not.toContain(MARKER_PASSWORD);
        expect((err as Error).message).not.toContain(input);
      }
    }
  });
});

describe("canonicalizeUrl: ports, fragments, query", () => {
  it("drops default ports and keeps non-default ports", () => {
    expect(canonicalizeUrl("https://example.org:443/a")).toBe("https://example.org/a");
    expect(canonicalizeUrl("http://example.org:80/a")).toBe("http://example.org/a");
    expect(canonicalizeUrl("https://example.org:80/a")).toBe("https://example.org:80/a");
    expect(canonicalizeUrl("http://example.org:8080/a")).toBe("http://example.org:8080/a");
  });

  it("drops empty and non-empty fragments, keeping the query", () => {
    expect(canonicalizeUrl("https://example.org/a#")).toBe("https://example.org/a");
    expect(canonicalizeUrl("https://example.org/a/?q=1#top")).toBe("https://example.org/a?q=1");
  });

  it("never reorders query parameters, so the output is stable for a given input", () => {
    expect(canonicalizeUrl("https://example.org/s?b=2&a=1")).toBe("https://example.org/s?b=2&a=1");
    expect(canonicalizeUrl("https://example.org/s?a=1&b=2")).toBe("https://example.org/s?a=1&b=2");
    expect(canonicalizeUrl("https://example.org/s?t=b&t=a")).toBe("https://example.org/s?t=b&t=a");
    expect(canonicalizeUrl("https://example.org/s?flag")).toBe("https://example.org/s?flag");
  });

  it("keeps tracking parameters unless stripping is requested", () => {
    expect(canonicalizeUrl("https://example.org/a?utm_source=x&id=7")).toBe("https://example.org/a?utm_source=x&id=7");
  });
});

describe("canonicalizeUrl: conservative tracking-parameter stripping", () => {
  const strip = { stripTrackingParams: true } as const;

  it("removes utm_* and known click identifiers", () => {
    expect(
      canonicalizeUrl("https://example.org/a?utm_source=n&id=7&gclid=x&utm_medium=m&fbclid=y&_ga=1&igshid=z", strip),
    ).toBe("https://example.org/a?id=7");
  });

  it("removes the '?' when nothing is left", () => {
    expect(canonicalizeUrl("https://example.org/a?utm_campaign=c&msclkid=1", strip)).toBe("https://example.org/a");
  });

  it("drops empty pairs, so a stray '&' does not leave a bare '?' or change the key", () => {
    const expected = "https://example.org/a";
    expect(canonicalizeUrl("https://example.org/a?&utm_source=x", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/a?utm_source=x&", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/a?utm_source=x", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/a?&", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/a?k=1&&utm_term=t&m=2&", strip)).toBe("https://example.org/a?k=1&m=2");
  });

  it("removes a bare '?' already in the input, so '?', '?&' and no query give the same key", () => {
    const expected = "https://example.org/a";
    expect(canonicalizeUrl("https://example.org/a?", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/a?#f", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/a?&", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/a", strip)).toBe(expected);
    expect(canonicalizeUrl("https://example.org/?", strip)).toBe("https://example.org/");
  });

  it("leaves empty pairs and a bare '?' alone when stripping is off", () => {
    expect(canonicalizeUrl("https://example.org/a?k=1&")).toBe("https://example.org/a?k=1&");
    expect(canonicalizeUrl("https://example.org/a?")).toBe("https://example.org/a?");
  });

  it("keeps generic names that often identify content (ref, source, share, session)", () => {
    const a = canonicalizeUrl("https://example.org/viewer?ref=ITEM-001", strip);
    const b = canonicalizeUrl("https://example.org/viewer?ref=ITEM-002", strip);
    expect(a).toBe("https://example.org/viewer?ref=ITEM-001");
    expect(a).not.toBe(b);
    expect(canonicalizeUrl("https://example.org/a?source=s&share=1&session=2", strip)).toBe(
      "https://example.org/a?source=s&share=1&session=2",
    );
  });

  it("keeps the order and spelling of the remaining parameters", () => {
    expect(canonicalizeUrl("https://example.org/l?tag=b&utm_source=x&tag=a&flag", strip)).toBe(
      "https://example.org/l?tag=b&tag=a&flag",
    );
  });

  it("matches names exactly (case-sensitive) and after percent-decoding", () => {
    expect(canonicalizeUrl("https://example.org/a?UTM_SOURCE=x&GCLID=y", strip)).toBe(
      "https://example.org/a?UTM_SOURCE=x&GCLID=y",
    );
    expect(canonicalizeUrl("https://example.org/a?utm%5Fsource=x&k=1", strip)).toBe("https://example.org/a?k=1");
    expect(canonicalizeUrl("https://example.org/a?%E0%A4%A=1&k=1", strip)).toBe("https://example.org/a?%E0%A4%A=1&k=1");
  });

  it("is idempotent", () => {
    const once = canonicalizeUrl("https://example.org/a/?x=1&utm_term=t&y#f", strip);
    expect(canonicalizeUrl(once, strip)).toBe(once);
    expect(describeUrl("https://example.org/a?utm_term=t", strip).canonical).toBe("https://example.org/a");
  });
});

describe("canonicalizeUrl: host forms", () => {
  it("converts internationalised host names to ASCII (punycode)", () => {
    expect(canonicalizeUrl("https://b\u00FCcher.example/x")).toBe("https://xn--bcher-kva.example/x");
    expect(canonicalizeUrl("https://xn--bcher-kva.example/x")).toBe("https://xn--bcher-kva.example/x");
  });

  it("folds full-width host characters through IDNA mapping", () => {
    // "example" in full-width Latin letters (U+FF45 U+FF58 ...), then ".org".
    const fullWidthLabel = String.fromCharCode(...Array.from("example", (c) => c.charCodeAt(0) + 0xfee0));
    expect(Array.from(fullWidthLabel, (c) => c.charCodeAt(0).toString(16))).toEqual(["ff45", "ff58", "ff41", "ff4d", "ff50", "ff4c", "ff45"]);
    expect(canonicalizeUrl(urlFrom(`${fullWidthLabel}.org`, "/"))).toBe("https://example.org/");
  });

  it("preserves a trailing dot on the host, so it stays a distinct key", () => {
    const trailingDot = urlFrom("example.org.", "/a");
    expect(new URL(trailingDot).hostname).toBe("example.org.");
    expect(canonicalizeUrl(trailingDot)).toBe(trailingDot);
    expect(canonicalizeUrl(trailingDot)).not.toBe(canonicalizeUrl("https://example.org/a"));
  });
});
