# Verification record

Recorded on 2026-12-11 for this release, on Windows 11 (win32-x64) with Node.js 24.18.0, npm 10.6.0 and git 2.55. The checks were run against the exact published file tree, in a fresh clone made with `npm ci`. Nothing outside this repository was used except the npm registry.

## Build, lint, type-check and test

| Check | Command | Result |
| --- | --- | --- |
| TypeScript compilation (all 4 packages, strict, `noUncheckedIndexedAccess`) | `npm run typecheck` | Pass (0 errors) |
| Lint (typescript-eslint `strictTypeChecked` for 02-04; `eslint-config-next` core-web-vitals and TypeScript for 01) | `npm run lint` | Pass (0 problems) |
| Unit and integration tests | `npm test` | **473 passed / 473** (01: 109, 02: 147, 03: 118, 04: 99) |
| Production build (Next.js 16.5.1, offline, no external font fetch) | `npm run build` | Pass. Routes: `/`, `/book` and `/_not-found` are static; `/thank-you` is dynamic |
| End-to-end gate | `npm run verify` | Pass (exit 0) |
| Repeat stability | `npm test` under `TZ=Pacific/Kiritimati LANG=tr_TR.UTF-8` and `TZ=America/Los_Angeles LANG=de_DE.UTF-8` | 473/473 on both runs |

The integration tests in package 03 run the real Anthropic SDK against an HTTP server on `127.0.0.1`, with a placeholder key. One wiring test addresses the default API host, but a mocked `fetch` answers that request in-process. The package was also run with hostile `ANTHROPIC_*` and proxy variables set, and with a preload that logs every socket connection, DNS lookup and `fetch`. All 118 tests passed, and only `127.0.0.1` was contacted. No test needs network access or a real API key.

## Dependencies and licences

- `npm audit` reported 0 known vulnerabilities, for both the full tree and `--omit=dev`.
- Every installed package manifest was read for the licence review; see [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md). No GPL or AGPL dependency is installed.
- ESLint is pinned to 9.39.5, which is no longer supported upstream. [SECURITY_IP_REVIEW.md](SECURITY_IP_REVIEW.md) records why this exception was made and when it will be removed.

## Provenance

| Check | Result |
| --- | --- |
| `node scripts/verify-provenance.mjs`. Every file is listed. Classifications and origins are valid. Each `@provenance`, `@origin` and `@changes` header agrees with the manifest. Modification ids resolve. Each defect's files and regression test exist. No repository-level source reference appears. | 0 errors, 0 warnings |
| Register freshness (`node scripts/build-registers.mjs --check`) | Up to date |
| Owner's private check against the source repositories. Every derived file's source blob and pinned commit resolves. Each `extracted-verbatim` body is byte-identical to its source. The public manifests are an exact projection of the private record. | 0 errors |

Totals: 88 files across the four packages, of which 8 are extracted-verbatim, 36 sanitised-adaptation and 44 new. There are 143 recorded modifications and 44 recorded defects and limitations.

## Defect fixes: mutation checks

For each of the 38 defects fixed with a regression test, the original or earlier behaviour was temporarily restored in a working copy, and the named test was run to confirm that it failed. The file was then restored and shown to be byte-identical. All 38 regression tests failed as required.

The other six entries cannot fail by design: the 2 comment corrections and the 4 documented known limitations.

## Targeted investigations

| Area | Outcome |
| --- | --- |
| React state-updater side effects | **Confirmed** in the scheduling-widget component: the countdown updater cleared a timer and navigated, so StrictMode navigated twice. **Fixed** by making the updater pure and navigating once, from an effect behind a guard (P01-D01). A related header scroll-state issue was also fixed (P01-D02). |
| Path containment | **Confirmed.** **Fixed:** a root-directory base bug, an unsafe suggestion for rejected ids, and Windows reserved names (P02-D01 to P02-D03). Relative and drive-less bases are now rejected (M-02-30). Package 02's README states the lexical guarantee precisely, together with its limits: links, junctions, hard links, time-of-check races, and Windows exclusive-create behaviour. The Windows junction behaviour was checked empirically. |
| Circular-reference handling | **Confirmed:** the canonicaliser recursed until the stack overflowed, which broke its "never throws" contract. **Fixed** with ancestor-set cycle detection that still accepts shared acyclic references, and aligned with `JSON.stringify` semantics (P04-D01, P04-D02). The depth limit is documented. |
| URL scheme validation | **Confirmed gaps:** userinfo was accepted, and a rejection message echoed part of the input. **Fixed** (P04-D04 and P04-D06). The booking-URL validator was probed with `javascript:`, `data:`, mixed case, lookalike hosts, ports, backslashes and control characters. It accepts https on the exact host only, and always uses the normalised href. |

## Secret and disclosure scanning

| Scan | Scope | Result |
| --- | --- | --- |
| gitleaks 8.30.1 (official release; SHA-256 verified against the release checksums and the GitHub asset digest), `gitleaks dir` | Published file tree | No leaks found |
| gitleaks 8.30.1, `gitleaks git` | Entire published history | No leaks found |
| `scripts/scan-secrets.mjs` (credential patterns, high-entropy assignments, e-mail addresses, URL hosts and UUIDs not on the allowlist, absolute Windows paths) | Published file tree | Clean |
| The same scanner with an owner-held denylist: production identifiers, private repository names, pinned commit and blob ids, and source file names. The denylist is kept outside the repository because it is itself sensitive. | Published file tree | Clean |

The disclosure reviews were carried out by Claude Code agents, with each finding checked by a second agent, and then by the owner. Each finding was fixed before release, or deferred as a recorded owner or legal-review decision.

## What this verification does not cover

- Dynamic browser testing beyond jsdom. No end-to-end run of the demo against a real scheduling account was made.
- Platforms other than win32-x64.
- Legal review of the licence.
