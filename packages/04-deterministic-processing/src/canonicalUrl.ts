// @provenance sanitised-adaptation
// @origin research-ingestion
// @changes M-04-18, M-04-19, M-04-20, M-04-21, M-04-22, M-04-23, M-04-32, M-04-36, M-04-37

/**
 * Generic, conservative URL canonicalisation for de-duplication keys.
 *
 * The module contains no host-specific rules. Every rule below either cannot
 * change which resource a URL names, or is a documented, deliberate trade-off:
 * trailing-slash removal (always on; merges `/a` and `/a/`) and tracking-
 * parameter stripping (opt-in; see `stripTrackingParams`).
 */
import { sha256 } from "./hash";

export type CanonicalizedUrl = {
  raw: string;
  canonical: string;
  /** First 16 hex characters (64 bits) of sha256(canonical). A de-duplication key, not a security digest. */
  hash: string;
  /** [raw, canonical], de-duplicated. */
  aliases: string[];
};

export type UrlPolicyErrorCode = "INVALID_URL" | "UNSUPPORTED_SCHEME" | "USERINFO_NOT_ALLOWED";

/**
 * Raised when an input cannot be canonicalised. Messages never echo the input
 * URL, because it may carry credentials. An `UNSUPPORTED_SCHEME` message names
 * the scheme only when it is one of a few well-known schemes
 * (`NAMED_REJECTED_SCHEMES`): for scheme-less input such as `user:pass@host`
 * the parser reads the user name as the scheme, so arbitrary scheme text is
 * never echoed.
 */
export class UrlPolicyError extends Error {
  override readonly name = "UrlPolicyError";
  readonly code: UrlPolicyErrorCode;

  constructor(code: UrlPolicyErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

export interface CanonicalizeUrlOptions {
  /**
   * Remove query parameters that are unambiguously analytics click or campaign
   * identifiers (see `TRACKING_PARAM_NAMES`). Off by default.
   */
  readonly stripTrackingParams?: boolean;
}

const ALLOWED_SCHEMES = new Set(["http:", "https:"]);

/** Rejected schemes that an `UNSUPPORTED_SCHEME` message may name. Any other scheme text is not echoed. */
const NAMED_REJECTED_SCHEMES: ReadonlySet<string> = new Set([
  "ftp:",
  "file:",
  "data:",
  "javascript:",
  "mailto:",
  "blob:",
  "ws:",
  "wss:",
]);

/**
 * Exact (case-sensitive) parameter names removed by `stripTrackingParams`, plus
 * any name starting with `utm_`. The list is intentionally short: generic names
 * such as `ref`, `source`, `share` or `session` are often real content
 * parameters (record ids, filters), and stripping them would merge distinct
 * resources into one key.
 */
export const TRACKING_PARAM_NAMES: ReadonlySet<string> = new Set([
  "gclid",
  "fbclid",
  "msclkid",
  "dclid",
  "yclid",
  "mc_cid",
  "mc_eid",
  "_ga",
  "_gl",
  "igshid",
]);

function isTrackingParamName(name: string): boolean {
  return name.startsWith("utm_") || TRACKING_PARAM_NAMES.has(name);
}

function decodeParamName(pair: string): string {
  const rawName = pair.split("=", 1)[0] ?? "";
  try {
    return decodeURIComponent(rawName.replace(/\+/g, " "));
  } catch {
    return rawName; // malformed percent-encoding: compare the raw text
  }
}

/**
 * Filter tracking parameters out of a serialised query (`?a=1&b=2`) without
 * re-serialising it: the remaining parameters keep their original order and
 * spelling (`?flag` stays `?flag`, repeated keys keep their relative order).
 * Empty pairs (from `&&`, a leading `?&` or a trailing `&`) are dropped too:
 * form-urlencoded parsing ignores them, and keeping them would leave a bare
 * `?` once the tracking parameters around them are removed.
 */
function stripTracking(search: string): string {
  const kept = search
    .slice(1)
    .split("&")
    .filter((pair) => pair !== "" && !isTrackingParamName(decodeParamName(pair)));
  return kept.length === 0 ? "" : `?${kept.join("&")}`;
}

function parseHttpUrl(rawUrl: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new UrlPolicyError("INVALID_URL", "Input is not a valid absolute URL");
  }
  // WHATWG lowercases the scheme, so "HTTPS:" is accepted here.
  if (!ALLOWED_SCHEMES.has(url.protocol)) {
    const named = NAMED_REJECTED_SCHEMES.has(url.protocol) ? ` "${url.protocol}"` : "";
    throw new UrlPolicyError("UNSUPPORTED_SCHEME", `Unsupported URL scheme${named}; only http: and https: are accepted`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new UrlPolicyError("USERINFO_NOT_ALLOWED", "URLs with embedded credentials (userinfo) are rejected");
  }
  return url;
}

/**
 * Canonicalise an absolute http(s) URL:
 *   - parse with the WHATWG URL parser, which lowercases the scheme and host,
 *     converts internationalised host names to their ASCII (punycode) form,
 *     removes the scheme's default port (:80 for http, :443 for https) and
 *     resolves dot segments;
 *   - reject anything but http: and https:, and reject userinfo
 *     (`user:pass@`), with a `UrlPolicyError`;
 *   - remove the fragment (`#...`);
 *   - trade-off (inherited from the source): remove trailing slashes from the
 *     path, keeping "/" for the site root. `/a/` and `/a` can be different
 *     resources on some servers, and this rule gives them the same key;
 *   - trade-off, opt-in: remove unambiguous tracking parameters and empty
 *     query pairs (see `stripTrackingParams`), and a query left empty, including
 *     a bare `?` already in the input. Unlisted tracking names still produce
 *     distinct keys.
 *
 * Not changed: percent-encoding (no decoding), query parameter order (and,
 * without stripping, the query text itself, including empty pairs and a bare
 * `?`), and a
 * trailing dot on the host name (`example.org.` and `example.org` stay
 * distinct keys, because the canonical form never changes the host that would
 * be contacted).
 *
 * Idempotent: canonicalizeUrl(canonicalizeUrl(x)) === canonicalizeUrl(x).
 */
export function canonicalizeUrl(rawUrl: string, options: CanonicalizeUrlOptions = {}): string {
  const url = parseHttpUrl(rawUrl);

  url.hash = "";

  if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.replace(/\/+$/, "");
  }

  if (options.stripTrackingParams === true) {
    // Also runs when url.search is "": a present-but-empty query ("/a?") then
    // gets the same key as "/a" and "/a?&". Setting search to "" removes the "?".
    url.search = stripTracking(url.search);
  }

  return url.toString();
}

/** First 16 hex characters of sha256(canonicalUrl). */
export function canonicalUrlHash(canonicalUrl: string): string {
  return sha256(canonicalUrl).slice(0, 16);
}

export function describeUrl(rawUrl: string, options: CanonicalizeUrlOptions = {}): CanonicalizedUrl {
  const canonical = canonicalizeUrl(rawUrl, options);
  const aliasSet = new Set<string>([rawUrl, canonical]);
  return {
    raw: rawUrl,
    canonical,
    hash: canonicalUrlHash(canonical),
    aliases: [...aliasSet],
  };
}
