# Verification record

The sections up to "Verification pipeline for later releases" were recorded on 2026-12-11 for the first release (packages 01 to 04); the isolated-sample sections that follow it record the release of 2026-12-14, and the section "Independent review remediation (2026-12-14)" records the later corrections and their verification. The first release was checked on Windows 11 (win32-x64) with Node.js 24.18.0, npm 10.6.0 and git 2.55. The checks were run against the exact published file tree, in a fresh clone made with `npm ci`. Nothing outside this repository was used except the npm registry.

## Build, lint, type-check and test

| Check | Command | Result |
| --- | --- | --- |
| TypeScript compilation (all 4 packages, strict, `noUncheckedIndexedAccess`) | `npm run typecheck` | Pass (0 errors) |
| Lint (typescript-eslint `strictTypeChecked` for 02-04; `eslint-config-next` core-web-vitals and TypeScript for 01) | `npm run lint` | Pass (0 problems) |
| Unit and integration tests | `npm test` | **473 passed / 473** (01: 109, 02: 147, 03: 118, 04: 99) |
| Production build (Next.js 16.5.1, offline, no external font fetch) | `npm run build` | Pass. Routes: `/`, `/book` and `/_not-found` are static; `/thank-you` is dynamic |
| End-to-end gate | `npm run verify` | Pass (exit 0) |
| Repeat stability | `npm test` under `TZ=Pacific/Kiritimati LANG=tr_TR.UTF-8` and `TZ=America/Los_Angeles LANG=de_DE.UTF-8` | 473/473 on both runs |

The integration tests in package 03 run the real Anthropic SDK against an HTTP server on `127.0.0.1`, with a placeholder key. One wiring test addresses the default API host, but a mocked `fetch` answers that request in-process. The package was also run with hostile `ANTHROPIC_*` and proxy variables set, and with a preload that logs every socket connection, DNS lookup and `fetch`. All 118 tests passed, and only `127.0.0.1` was contacted. That run was made for the first release; the tests added since then use fakes or the same loopback server. No test needs network access or a real API key.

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

The table above records the scans of the first published release (2026-12-11). The release published on 2026-12-14, which added samples 06 to 12, was verified with the extended pipeline described next.

## Verification pipeline for later releases

These tools are in this repository. They were first used for the release published on 2026-12-14; its results are recorded in the sections that follow.

- **`npm run verify:all`** (`scripts/verify-all.mjs`) runs every gate:
  - provenance, registers, the secret scan, the pipeline's own tests and `npm run verify`;
  - every isolated sample's declared steps, each with a deadline, a progress-based stall rule, process-tree kill and its own completion marker.

  It reports PASS only when everything ran on a clean tree. A sample skipped on a host without a required capability, a filtered run or a dirty tree gives INCOMPLETE, never PASS. The `npm run verify` step runs with `TEMP`, `TMP` and `TMPDIR` pointed into the run's own scratch directory, which is removed at the end.
- **Platform declarations for npm packages.** An isolated sample declares its platforms in `sample.json`. An npm package declares them in its own `package.json`, under an `apothecode` key:

  ```json
  "apothecode": { "platforms": ["windows-x64"] }
  ```

  The values are the same as in `sample.json`: `windows-x64`, `linux-x64` or `any`. A package without the key runs on any platform. npm ignores the key, and it does not appear in `package-lock.json`. An empty list, an unknown value or an unknown key inside `apothecode` is a catalogue error in `verify-provenance`.
  - On a host the package does not cover, `verify-all` records the package as SKIPPED, with the reason, and the run's verdict is INCOMPLETE, never PASS.
  - The root `typecheck`, `lint`, `test` and `build` scripts run through `scripts/npm-workspaces.mjs`. It runs the npm script only in the packages whose declaration covers the host, as `npm run <script> --if-present --workspace=<package>...`, and prints a SKIPPED line for each other package. The skipped package's scripts do not run. When no package remains, npm is not started. An invalid declaration fails before any script runs. Packages without the key, including packages 01-04, run exactly as before.
  - `npm run verify` ends with `scripts/verify-summary.mjs`. It prints one line, for example `VERIFY-SUMMARY: 5 packages; SKIPPED: 08-example (platform not available (needs windows-x64))`, or `SKIPPED: none`, so the skip shows at the end of the run.
- **`npm run test:pipeline`** runs the tests of the scripts themselves, including planted-secret, planted-identifier and unexpected-file negative controls, and controls that a tracked file inside a generated-output directory (`node_modules`, `dist`, `out`, `coverage`, `.next`) or a tracked `*.tsbuildinfo` is still scanned and must still be listed in its manifest.
- **The secret scan** classifies every file. Unknown, binary and denied types fail closed (`docs/BINARY_AND_DATA_POLICY.md`). It covers credentials, hosts and paths in every source language and configuration format the catalogue supports.
- **Provenance headers** are checked in each language's comment syntax (`scripts/lib/headers.mjs`).

The disclosure reviews were carried out by Claude Code agents, with each finding checked by a second agent, and then by the owner. Each finding was fixed before release, or deferred as a recorded owner or legal-review decision.

## Isolated sample 07 (published 2026-12-14)

Recorded on 2026-12-13 on Windows 11 (win32-x64) with CMake 3.31.4, Visual Studio 2022 17.14.46 (MSVC 19.44), clang-cl 19.1.7 and Python 3.14.6 and 3.12. `npm run verify:all` ran every static gate and all 12 declared steps of `samples/07-cpp-spherical-lattice-noise` on a clean tree, and reported PASS.

| Check | Result |
| --- | --- |
| CTest, MSVC 19.44 Release | 11 of 11 passed |
| CTest, clang-cl 19.1.7 Release | 11 of 11 passed |
| CTest, clang-cl 19.1.7 with AddressSanitizer and UndefinedBehaviorSanitizer | 12 of 12 passed. The canary test shows both sanitizers are live; no sanitizer report |
| SplitMix64 reference vectors (36 outputs from the unmodified public-domain reference implementation) | Equal. Also checked by an independent pure-Python SplitMix64: 0 mismatches |
| Python differential oracle, run under Python 3.12 and 3.14 against the outputs of all three builds | 48 integer samples equal; 16,524 of 16,524 floating-point values bit-identical (maximum difference 0, tolerance 1e-12). A planted error is detected |
| Negative controls | Each analytic gate rejects a test-only variant with one design decision removed. The pole-overshoot check rejects the single-precision-pi variant (P07-D04). The generator guard refuses a relative reference path and a wrong hash |
| `no-engine-includes` | No engine header, type alias or macro in any C or C++ source |
| Provenance | 27 files (7 sanitised-adaptation, 20 new); 36 modifications; 5 defects and limitations. `verify-provenance` 0 errors; the owner's private check 0 errors |

Floating-point outputs are reproducible per toolchain only; the sample README states this, and pins golden files per toolchain.

## Isolated samples 06 and 08 to 12 (published 2026-12-14)

Recorded on 2026-12-14 on Windows 11 (win32-x64) with Node 24.18.0, TypeScript 6.0.3, Python 3.14.6 and 3.12.10, CMake 3.31.4, Visual Studio 2022 17.14 (MSVC 19.44), clang-cl 19.1.7, CUDA 12.8 on one GPU with compute capability 12.0, and Unreal Engine 5.6. `npm run verify:all` ran every static gate and all 38 declared steps of samples 06 to 12 on a clean tree and reported PASS. It reported PASS again in a fresh `--no-local` clone after `npm ci`, which also re-ran packages 01 to 04.

| Sample | Checks | Result |
| --- | --- | --- |
| 06 Python Decimal money kernel | unittest suite on Python 3.14 and 3.12; in-memory mutation controls | 67 of 67 tests passed on each version; 17 of 17 mutants killed |
| 08 TypeScript crash-safe file state | `node --test` (multi-process race, fault-injection and reader tests); `tsc` strict type check | 51 of 51 tests passed; type check clean |
| 09 CUDA deterministic stencil | CPU reference tests; GPU parity, bitwise launch-invariance and repeat tests; mutation round; compute-sanitizer | CTest 6 of 6 (CPU) and 7 of 7 (CUDA) passed; every seeded mutant detected, including the in-place blend; racecheck, initcheck and memcheck clean, with a positive control |
| 10 TypeScript and Cypher read-only Neo4j access | `node --test` over the guard, registry, adapter, configuration and probe, driven by a corpus of 53 `.cypher` files; mutation tests; `tsc` type check | 72 of 72 tests passed; 20 of 20 mutants killed; type check clean |
| 11 Unreal Engine 5 kinetics plugin | core CTest with MSVC and clang-cl (analytic, continuity near ka = k, RK4 cross-check, invalid input, mutation control); plugin wrapper self-test; `RunUAT BuildPlugin -TargetPlatforms=Win64` | 13 of 13 passed with each compiler; plugin built. The automation tests compile; they run inside the editor |
| 12 Python and SQL least-privilege SQLite | unittest suite with SQLite 3.50.4 (Python 3.14) and 3.49.1 (Python 3.12), driven by the SQL schema, migration and per-role statement matrix | 66 of 66 tests passed on each version |

Provenance for samples 06 and 08 to 12: 171 files (44 sanitised-adaptation, 127 new); 166 modifications; 29 defects, all fixed with regression tests. `verify-provenance` 0 errors; the owner's private check 0 errors. The published tree (342 files) and its history passed gitleaks 8.30.1, as a directory scan and as a git-history scan, and the tree passed the owner's private identifier denylist; neither found anything.

Steps that need an NVIDIA GPU, a CUDA 12.8 or later toolkit, or Unreal Engine declare it under `requires` (`cuda-gpu`, `cuda-toolkit`, `unreal-engine`), so a machine without it reports those steps as SKIPPED, never as PASS. Compilers, CMake, Node and Python are not capabilities: each `sample.json` lists them as toolchain entries. Before any step runs, `verify-all` runs the probe command of every non-optional entry that has one (for example `cmake --version`, `clang-cl --version`, `py -3.12`, or a `vswhere` query for the MSVC C++ tools); if a probe fails, the whole sample is reported FAIL and none of its steps run. A probe checks only that the tool runs, not its version. Entries without a probe, such as the MSVC compiler itself, are recorded from the step output, and the CUDA compiler entry is optional.

## Independent review remediation (2026-12-14)

After the release of 2026-12-14 an independent review of the published code was commissioned (made with another AI assistant). Every finding was reproduced or refuted before any code changed. Each confirmed defect has a regression test, and the test was run against the previous code to show that it fails there.

**Confirmed and corrected:**

| Defect | Reproduction | Regression test |
| --- | --- | --- |
| P08-D09: a release could delete a successor's lock | Deterministic interleaving: the holder reads its record, its lock is broken as stale and re-taken, then the holder's unlink removes the successor's lock | `releaseNeverRemovesSuccessorTakenDuringRelease` and `releaseWaitsForBreakerOfItsInstance` scenarios; mutant `release-unguarded-unlink` |
| P08-D10: a process could be blocked by its own leftover guard | A simulated transient `EPERM` while removing a guard left the guard on disk; the same process's later attempts to remove the lock were turned away by its own guard | `releaseRecoversFromItsOwnLeftoverGuard`; mutant `own-leftover-guard-blocks` |
| P10-D06: a result key named `__proto__` was lost, and set the result object's prototype | Normalising a record with keys `__proto__`, `constructor` and `hasOwnProperty` | Adapter scenario; two mutants |
| P10-D07: a rejected driver-module load or driver creation stayed cached | One simulated load or creation failure made every later call fail | Adapter scenarios; two mutants |
| P10-D08: the first version of the P10-D07 fix rejected a loader returning a non-native thenable (introduced in this repository, corrected before release) | A loader returning an object with only `then` | `adapterAcceptsALoaderThatReturnsAThenable`; one mutant |
| P06-D06: FIFO lots were consumed in insertion order, not acquisition order | Adding an earlier acquisition after a later one | `tests/test_fifo_lots.py`; mutation control |
| P06-D07: the money context inherited the caller's traps, exponent limits and clamp | A caller context with a narrowed `Emax` overflowed a 7-digit sum | `tests/test_money.py`; mutation control |
| P11-D05: a zero dose with zero elimination was reported as an unbounded AUC (published in the 2026-12-14 release) | `auc_to_infinity` with dose 0 and k = 0 | `zero_dose_and_route` in `core/tests/edge_case_checks.cpp` |
| Scanner gap: a tracked file under `node_modules`, `dist`, `out`, `coverage` or `.next`, or a tracked `*.tsbuildinfo`, was skipped by `scan-secrets` and `verify-provenance` | A planted credential in a tracked `dist/` file passed both | `scripts/test/scan-secrets.test.mjs` and `scripts/test/provenance-catalog.test.mjs` negative controls |

**Refuted:** a suspected mishandling of `Retry-After` in package 03 (delta-seconds against HTTP-date, malformed values, the cap, and the interaction with backoff and deadlines). Probes with an injected clock found the parser and provider behaving as documented, and pinning tests were added. Also refuted: the suspicion that tables, triggers or views already present in a database file run while sample 12 opens it with the trusted schema. Before its schema-hash check the opener runs only `SELECT sqlite_version()`, its configuration pragmas and a `sqlite_schema` query, so such a file is refused without running any of its objects; a test now shows this.

**Documented as limitations or scope, without a code change:** package 02 checks an image's signature, header dimensions and end marker but does not decode it, so a corrupt image with intact markers is accepted (a limitation test shows this); a retried generation request in package 03 can run and be billed more than once; package 01's booking URL is re-checked in the embed, and `/thank-you` is served with `Referrer-Policy: no-referrer`, but the URL can still appear in browser history and server logs; sample 07's seed decorrelation is not statistical independence; sample 09's stability, conservation and pole behaviour and its CUDA launch-error boundary are stated, and the unenforced stability limit is recorded as P09-D04 (`documented-only`); sample 08's mutual exclusion holds only under its stated short-section and no-long-pause conditions; sample 10's authorisation boundary is the database user's privileges, not READ mode or the lexical guard; sample 12's schema-control and erasure assumptions are stated.

**Local verification.** Recorded on 2026-12-14 on Windows 11 (win32-x64) with Node 24.18.0, Python 3.14.6 and 3.12.10, CMake 3.31.4, Visual Studio 2022 17.14 (MSVC 19.44), clang-cl 19.1.7, CUDA 12.8 on one GPU with compute capability 12.0, and Unreal Engine 5.6. `node scripts/verify-all.mjs` ran, on a clean tree, all 5 static gates and all 40 declared steps of samples 06 to 12, including the CUDA build, GPU tests, mutation round and compute-sanitizer of sample 09 and the `RunUAT BuildPlugin` step of sample 11, and reported PASS. It took 13 minutes.

| Unit | Result |
| --- | --- |
| npm packages 01 to 04 | 526 tests passed (01: 124, 02: 152, 03: 151, 04: 99); type check, lint and build clean |
| Pipeline tests (`npm run test:pipeline`) | 61 passed |
| 06 | 70 of 70 tests on each Python version; 19 of 19 mutants killed |
| 07 | CTest 11 of 11 (MSVC), 11 of 11 (clang-cl), 12 of 12 (ASan/UBSan); oracle cross-check; figure up to date |
| 08 | 56 of 56 tests; 14 of 14 mutants killed; type check clean |
| 09 | CTest 6 of 6 (CPU) and 7 of 7 (CUDA); every seeded mutant detected; racecheck, initcheck and memcheck clean with a positive control |
| 10 | 81 of 81 tests; 25 of 25 mutants killed; type check clean |
| 11 | CTest 14 of 14 with each compiler; plugin wrapper self-test; figure up to date; plugin built |
| 12 | 67 of 67 tests on each Python version |

Provenance: 293 files (8 extracted-verbatim, 87 sanitised-adaptation, 198 new); 87 defects and limitations, 81 fixed and 6 documented-only. `verify-provenance` 0 errors; the owner's private check 0 errors; registers up to date.

**Public CI.** `.github/workflows/verify.yml` runs `verify-all` on GitHub-hosted Ubuntu 24.04 and Windows Server 2022 (`windows-2022`, with Visual Studio 2022) runners, then `scripts/ci-report.mjs`, which writes a job summary that lists every executed check as PASS or FAIL and every skipped check with its reason, and fails the job on any failure, any unexpected skip, or an unclean tree.
- The Ubuntu job covers the static gates and packages 01 to 04. The isolated samples declare `windows-x64` only, so it reports them as expected platform skips.
- The Windows job also runs every CPU step of samples 06 to 12. The CUDA steps of sample 09 and the Unreal Engine step of sample 11 are expected skips; the local run above is their evidence.
- First run, on commit `afe9b27c` (2026-12-14): the Ubuntu job passed. The Windows job then ran on `windows-2025`, which now resolves to an image with Visual Studio 2026 only. It executed 18 checks: 15 passed, including every static gate and the Python and TypeScript samples, and 3 failed. The failures were the CMake configure steps of samples 07, 09 and 11, because the "Visual Studio 17 2022" generator that their presets name was not installed. This was a CI configuration fault, not a code fault. The job now runs on `windows-2022`. Later runs are recorded by the badge in the README and in the repository's Actions tab.
- A local rehearsal of the Ubuntu job under WSL was not executed, because that Linux environment has no Node.js installed.

## What this verification does not cover

- Dynamic browser testing beyond jsdom. No end-to-end run of the demo against a real scheduling account was made.
- Platforms other than win32-x64 for the isolated samples. Every isolated sample (06 to 12) declares `windows-x64` only. Packages 01 to 04 and the static gates are covered on Linux only by the public CI's Ubuntu job, which passed on its first run.
- A live Neo4j server. Sample 10 is tested with a fake driver; no test runs against a real database, and a database user's privileges are not exercised.
- CUDA and Unreal Engine in CI. Those steps run only on a local machine with the hardware and engine.
- Legal review of the licence.
