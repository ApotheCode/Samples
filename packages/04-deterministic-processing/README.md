# @portfolio/deterministic-processing

Canonical JSON, content hashing, locale-independent ordering, URL canonicalisation and name-based UUIDs. Every function is pure and does not depend on the process locale. For a given Unicode and IDNA data version, each function gives the same bytes on every machine. `normalizeText` (NFKC) and `canonicalizeUrl` (IDNA host mapping) use the Unicode tables of the running Node.js build, so their output for newly assigned code points can change between Node.js versions.

## Engineering problem

A content hash, de-duplication key or derived identifier is only useful when the same logical input always produces the same bytes. Four things commonly break that:

- **Key order.** `JSON.stringify` emits keys in insertion order, so two equal objects can hash differently.
- **Locale-dependent sorting.** `localeCompare` and `Intl.Collator` depend on the process locale and on the ICU data in the running Node.js build.
- **Values JSON cannot represent.** Dates, holes, functions, cycles and BigInt are handled inconsistently, which causes silent collisions or crashes.
- **URL spellings.** Equivalent URLs can be written in many forms, and some forms (embedded credentials, non-web schemes) should never be accepted.

## Implementation approach

| Module | Exports | What it does |
| --- | --- | --- |
| `src/order.ts` | `byCodeUnit` | UTF-16 code-unit comparator: a total order that does not depend on locale. |
| `src/canonical.ts` | `canonicalize`, `hashCanonical`, `HASH_ALGORITHM` | Canonical JSON with keys sorted by `byCodeUnit`, following the `JSON.stringify` value model, plus its SHA-256. |
| `src/hash.ts` | `sha256` | Hex SHA-256 of a UTF-8 string (`node:crypto`). |
| `src/ids.ts` | `uuidV5`, `UUID_NAMESPACE_DNS`, `UUID_NAMESPACE_URL`, `normalizeText`, `normalizedTextHash`, `stableJson` | RFC 9562 version-5 UUIDs without a dependency, NFKC text normalisation, and `stableJson`, which delegates to `canonicalize`. |
| `src/canonicalUrl.ts` | `canonicalizeUrl`, `describeUrl`, `canonicalUrlHash`, `UrlPolicyError`, `TRACKING_PARAM_NAMES` | Conservative http(s) URL canonicalisation with typed rejection errors. |
| `src/index.ts` | all of the above | Public entry point. |

`canonicalize` walks the value recursively. For each value it applies `toJSON(key)`, unwraps boxed primitives, renders strings and numbers with `JSON.stringify`, and sorts object keys with `byCodeUnit`. It emits no whitespace.

## Design decisions and trade-offs

**Code-unit order, not code-point or locale order.** Object keys are sorted by UTF-16 code unit, which is what `<` on strings does. Array order is preserved, because it is usually meaningful. Callers should sort any array whose order is not meaningful with `byCodeUnit` before hashing. RFC 8785 (JCS) specifies the same key order, it costs nothing, and it is identical on every runtime. For well-formed strings, it differs from Unicode code-point order only when an astral character is compared with a character in U+E000 to U+FFFF; strings with lone surrogates, which `canonicalize` accepts, can differ in other cases too. For example, `"\u{1F600}"` sorts before `"\uFF01"` by code unit but after it by code point. `canonicalize` sorts keys with `byCodeUnit` itself, so the two cannot diverge. Changing the comparator would change canonical key order, so it would no longer match the RFC 8785 key order, and every existing hash would change. Tests with explicit expected orders, including this astral case, pin the order.

**RFC 8785 compatibility, not conformance.** The key order follows RFC 8785, and strings and numbers are rendered by `JSON.stringify`, whose escaping and number formatting RFC 8785 adopts. `canonicalize` is not a conforming RFC 8785 implementation: it accepts lone surrogates (I-JSON forbids them) and turns `NaN` and `Infinity` into `null` (RFC 8785 requires an error). Its output equals RFC 8785 output only for I-JSON input with finite numbers. The tests check the RFC 8785 key-sorting example and six of its number examples.

**Why `localeCompare` makes hashes machine-dependent.** The order it returns depends on the locale:

```ts
const words = ["d", "ch"];
[...words].sort(new Intl.Collator("en").compare); // ["ch", "d"]
[...words].sort(new Intl.Collator("cs").compare); // ["d", "ch"]  Czech collates "ch" after "h"
[...words].sort(byCodeUnit);                      // ["ch", "d"]  on every machine

hashCanonical(sortedWithLocale); // differs between an English and a Czech machine
```

An argument-less `a.localeCompare(b)` uses the process default locale, which comes from the environment, and the ICU/CLDR version bundled with Node.js. The same data can therefore sort, and hash, differently in CI and on a developer machine. `test/order.test.ts` runs this example. It is skipped on runtimes without the locale data. Sort any array that is later hashed with `byCodeUnit`, not with `localeCompare`.

**Match `JSON.stringify` for plain data, then reject what it cannot represent canonically.** For every value `v` that `JSON.stringify` serialises without throwing, that contains no `JSON.rawJSON` value, and whose `toJSON` methods and getters are pure, `canonicalize(v) === canonicalize(JSON.parse(JSON.stringify(v)))`. A value therefore hashes the same in memory as after a write/read round trip. The rules follow from that:

- `toJSON` is honoured, so a `Date` becomes its ISO string. As in `JSON.stringify`, this includes functions and classes that have a `toJSON` method.
- Boxed primitives are unwrapped. They are recognised by internal slot, as `JSON.stringify` does, so this also works across realms.
- `undefined`, symbol and function properties (functions without `toJSON`) are omitted. In arrays, and for array holes, they become `null`.
- `NaN` and `Infinity` become `null`, and `-0` becomes `0`.

The function throws `TypeError` for:

- circular references;
- BigInt (after `toJSON`, as `JSON.stringify` does);
- `JSON.rawJSON` values, including one returned by `toJSON` (the `BigInt.prototype.toJSON` recipe). `JSON.stringify` would emit their caller-chosen source text (`1.0`, `1e2`), which is not canonical;
- a top-level value that, after any `toJSON` call, is `undefined`, a symbol or a function, where `JSON.stringify` returns `undefined`.

Errors thrown by `toJSON` methods or getters propagate unchanged and need not be `TypeError`.

The source version hashed `undefined` as `null` and `1n` as `"1"`. Both were silent collisions.

The contract holds only within `canonicalize`'s nesting-depth limit, which is lower than `JSON.stringify`'s (see Known limitations).

**Cycles are detected with an ancestor set, not a visited set.** An object is added on entry and removed on exit, so shared acyclic references (DAGs) are still accepted and serialised in full at each occurrence.

**Map and Set are not special-cased.** Like `JSON.stringify`, they serialise as `{}`. Convert them to arrays or objects before hashing. Special-casing them would break the round-trip contract.

**URL canonicalisation is conservative.** Rules that cannot change which resource a URL names are always applied:

- parse with WHATWG URL, which lowercases the scheme and host, converts IDN hosts to punycode and removes the default port;
- drop the fragment.

Rules that could change it are either avoided or documented:

- **Trailing slash.** Removed from the path, except at the root. This is inherited from the source and is the one non-neutral rule: `/a` and `/a/` become the same key.
- **Query order.** Never reordered. Reordered queries stay distinct keys, which costs at most a duplicate entry and never merges two resources.
- **Trailing-dot hosts.** `example.org.` is kept distinct from `example.org`, so the canonical form never changes which host would be contacted.
- **Percent-encoding.** Never decoded.

**Tracking-parameter stripping is opt-in and narrow.** `{ stripTrackingParams: true }` removes only `utm_*` and the names in `TRACKING_PARAM_NAMES` (gclid, fbclid, msclkid, dclid, yclid, mc_cid, mc_eid, _ga, _gl, igshid). The list was reduced from a tracking-name list in the `research-ingestion` source. Matching is exact and case-sensitive. Generic names such as `ref`, `source`, `share` or `session` are kept, because sites use them as record ids or filters. Stripping them would merge `?ref=ITEM-001` and `?ref=ITEM-002` into one key, and the second resource would be silently lost. The query string is filtered without being re-serialised, so `?flag` does not become `?flag=` and repeated keys keep their order. Empty pairs (`&&`, `?&`, a trailing `&`) are dropped when stripping, so `?utm_source=x&` and `?utm_source=x` give the same key. A query left empty is removed, including a bare `?` already in the input, so `/a?`, `/a?&` and `/a` give the same key. Without stripping, the query text is never changed, so `/a?` and `/a` stay distinct keys. The trade-off is that unlisted tracking parameters still produce distinct keys.

**Reject rather than strip userinfo.** A URL with `user:pass@` is rejected (`USERINFO_NOT_ALLOWED`) rather than silently cleaned, so callers notice credentials in their input. `UrlPolicyError` messages never contain the input URL. An `UNSUPPORTED_SCHEME` message names the scheme only when it is ftp:, file:, data:, javascript:, mailto:, blob:, ws: or wss:. For scheme-less input such as `user:pass@host` the WHATWG parser reads the user name as the scheme, so any other scheme gets a generic message.

**UUIDv5 takes an explicit namespace.** Callers pass a standard namespace or their own. The function has no hidden default.

## Correctness and reliability mechanisms

Defects found in the adapted source code and fixed here. Each regression test fails when the fix is reverted.

| Defect id | Defect in the source | Fix here | Regression test |
| --- | --- | --- | --- |
| P04-D01 | `canonicalize` recursed until stack overflow on cycles, despite a "never throws" contract | Ancestor-set cycle detection, `TypeError` with the path (for example `$["a"]["self"]`); contract rewritten | `test/canonical.test.ts` |
| P04-D02 | Function/symbol properties became `null`, holes produced `[1,,3]`, every `Date` became `{}`, BigInt was stringified | `JSON.stringify` value model for plain data; BigInt, `JSON.rawJSON` values and top-level non-JSON values throw | `test/canonical.test.ts` (including a seeded 2,000-case round-trip property test) |
| P04-D03 | `stableJson`: stack overflow on cycles, `Date` became `{}`, integer-like keys in numeric order | `stableJson` delegates to `canonicalize` | `test/ids.test.ts` |
| P04-D04 | URL canonicaliser accepted userinfo and any scheme | `UrlPolicyError` with `USERINFO_NOT_ALLOWED` / `UNSUPPORTED_SCHEME` / `INVALID_URL` | `test/canonicalUrl.test.ts` |

Defects in this package's own earlier adaptation (P04-D05 to P04-D07), also fixed with regression tests that fail on the earlier code:

- `canonicalize` looked up `toJSON` only on objects and BigInt. A function or class with `toJSON` was omitted, became `null` or threw, where `JSON.stringify` uses the `toJSON` result (M-04-33, `test/canonical.test.ts`).
- An `UNSUPPORTED_SCHEME` message echoed the parsed scheme, which for scheme-less `user:pass@host` input is the user name (M-04-36, `test/canonicalUrl.test.ts`).
- With stripping on, a bare `?` in the input was kept while `?&` was removed (M-04-37, `test/canonicalUrl.test.ts`).

Other checks:

- **UUIDv5.** The RFC known-answer vector `uuidV5("www.example.com", DNS) === "2ed6657d-e927-568b-95e1-2665a8aea6a2"` is checked against both the module and an independent computation written with `node:crypto` in the test. Version and variant bits are checked over 256 names.
- **Canonical JSON.** RFC 8785 key-sorting and number-formatting examples are checked.
- **URL canonicalisation.** Idempotence is checked, including with tracking-parameter stripping enabled.
- **Test conditions.** All fixtures are synthetic (RFC 2606 `example.org`, `example.com` and `.example` hosts). No test uses the network or timers.

## Known limitations

- `canonicalize` is recursive. Deep nesting overflows the call stack and throws `RangeError`. Its limit depends on the caller's stack and is lower than `JSON.stringify`'s: a few thousand levels on a default Node.js stack. Between the two limits `JSON.stringify` succeeds and `canonicalize` throws `RangeError`.
- Errors thrown by `toJSON` methods or property getters propagate. Getters run in sorted key order, not insertion order.
- `sha256` and `uuidV5` encode strings as UTF-8, which maps lone surrogates to U+FFFD, so names that differ only in unpaired surrogates collide. Hashing `canonicalize` output avoids this, because it escapes lone surrogates.
- `canonicalUrlHash` is 64 bits: a de-duplication key, not a security digest.
- `normalizeText` (NFKC) is lossy by design. Use it for matching, not storage.
- NFKC normalisation and IDNA host mapping come from the Unicode data in the running Node.js build. Results for code points assigned in a later Unicode version can differ between builds.
- Unlisted tracking parameters still produce distinct keys when stripping is on.

## Provenance

Origins: `ai-content-engine` and `research-ingestion` (see `docs/PROVENANCE_CONVENTIONS.md`). All modifications (M-04-01 to M-04-41) are listed in `provenance.json`; the exact source references are retained privately by the owner.

| File | Classification | Source |
| --- | --- | --- |
| `src/order.ts` | sanitised-adaptation | `ai-content-engine`: its string-ordering utility |
| `src/hash.ts` | sanitised-adaptation | `ai-content-engine`: its hashing utility (sha256 only), merged with the identical text-hash helper from `research-ingestion` |
| `src/canonical.ts` | sanitised-adaptation | `ai-content-engine`: its canonical JSON module (generic subset, defects fixed) |
| `src/ids.ts` | sanitised-adaptation | `research-ingestion`: its identifier helpers (generic subset) |
| `src/canonicalUrl.ts` | sanitised-adaptation | `research-ingestion`: its URL canonicaliser, plus a reduced tracking-parameter name list from another of its modules |
| `src/index.ts` | new | |
| `test/canonical.test.ts` | sanitised-adaptation | `ai-content-engine`: canonical JSON and key-order cases from two of its test files, plus new tests |
| `test/order.test.ts` | sanitised-adaptation | `ai-content-engine`: comparator cases from one of its test files, plus new tests |
| `test/canonicalUrl.test.ts` | sanitised-adaptation | `research-ingestion`: its URL canonicaliser tests, plus new tests |
| `test/ids.test.ts` | new | Written for this portfolio. The source tested identifiers only inside a larger test suite, which was not adapted |
| `test/index.test.ts` | new | |
| `package.json`, `tsconfig.json`, `eslint.config.mjs`, `vitest.config.ts`, `README.md` | new | |

## Build and test

From this directory (dependencies are installed at the workspace root):

```sh
npx tsc --noEmit -p tsconfig.json
npx eslint .
npx vitest run
```
