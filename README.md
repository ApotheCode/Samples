# ApotheCode Engineering Samples

[![verify](https://github.com/ApotheCode/Samples/actions/workflows/verify.yml/badge.svg)](https://github.com/ApotheCode/Samples/actions/workflows/verify.yml)

ApotheCode Pty Ltd is a software engineering and R&D consultancy. It works on systems engineering, simulation, debugging and bespoke software where correctness, performance or domain complexity are hard constraints.

This repository holds working, tested excerpts of ApotheCode's own code in TypeScript, Python, C++, CUDA, Cypher, SQL and Unreal Engine 5. Each sample's README covers:
- the engineering problem;
- the approach;
- design decisions and trade-offs;
- how correctness is checked;
- known limitations.

A sample is added only after an internal disclosure, security and licence-compliance review, and the owner's approval.

## What ApotheCode develops

- **Simulation and scientific software:** numerical kernels on CPU and GPU, procedural generation, and physiological models embedded in real-time engines.
- **Systems and native code:** C++17 and CUDA libraries kept free of engine dependencies, then wrapped for Unreal Engine 5.
- **Reliable services and data access:** integrations with external APIs, least-privilege database access, and file-based state that survives crashes and concurrent writers.
- **AI engineering:** validated, bounded requests to AI providers, and the surrounding pipelines.
- **Web applications:** Next.js and React front ends.

## Engineering capabilities shown here

| Capability | Where |
| --- | --- |
| Deterministic numerics: bitwise-reproducible GPU results, a CPU reference with an error bound, and closed-form models cross-checked by an independent integrator | [09](samples/09-cuda-deterministic-stencil/README.md), [11](samples/11-ue5-pharmacokinetics-plugin/README.md), [07](samples/07-cpp-spherical-lattice-noise/README.md) |
| Decimal financial arithmetic with named rounding policies and a fixed context the caller's settings cannot alter | [06](samples/06-py-decimal-money-kernel/README.md) |
| Concurrency and crash safety across processes, tested with deterministic interleavings and real multi-process races | [08](samples/08-ts-crash-safe-file-state/README.md) |
| Fail-closed input handling and least-privilege data access, with the real authorisation boundary stated | [02](packages/02-ai-request-validation/README.md), [10](samples/10-ts-neo4j-readonly-access/README.md), [12](samples/12-py-sqlite-least-privilege/README.md) |
| External API reliability: error classification, backoff, `Retry-After`, timeouts and rate limiting, with the duplicate-execution risk of retries documented | [03](packages/03-reliable-api-integration/README.md) |
| Verification practice: mutation controls and negative controls that must fail, differential oracles, sanitizers, provenance manifests checked on every run, and public CI that reports skipped checks as skipped | every sample; [docs/VERIFICATION.md](docs/VERIFICATION.md) |

## Featured samples

### 07: Seam-free deterministic noise on the sphere (C++17)

![Equirectangular map of the sample's noise field on the unit sphere](samples/07-cpp-spherical-lattice-noise/docs/sphere-noise-equirectangular.svg)

Value noise is sampled from a 3-D integer hash lattice on the unit sphere, not from a 2-D texture wrapped around it, so there is no seam at longitude ±180° and no pinching at the poles beyond the map projection. Analytic gates each have a negative control that must fail. Per-toolchain goldens are checked in MSVC, clang-cl and ASan/UBSan builds, and a Python differential oracle recomputes the clang-cl build's outputs. The figure is generated from the oracle by a script in the sample, and a verification step fails if it goes stale.

### 11: Pharmacokinetics in an Unreal Engine 5 plugin (C++17, C#)

![Plasma concentration over time for an IV bolus and for first-order absorption at several absorption rates](samples/11-ue5-pharmacokinetics-plugin/figures/one_compartment_curves.svg)

A one-compartment model in closed form (IV bolus and the Bateman function), with a stable evaluation where the absorption and elimination rates nearly coincide. It is cross-checked by an RK4 integrator and wrapped in a thin Blueprint adapter. The numerical core is engine-agnostic C++17, built and tested without the engine; the plugin is built with `RunUAT BuildPlugin`. The figure is drawn by a Python script from the same closed-form equations, as an illustration; the core's correctness rests on its own tests.

### 09: Bitwise-reproducible CUDA stencil

An advection-diffusion step on a periodic latitude-longitude grid. Results are bitwise equal across repeats and across five launch configurations, and they match a serial CPU reference within a tolerance derived from ulp analysis and scaled by a measured error-growth factor. A mutation round, including the classic in-place race, and compute-sanitizer racecheck, initcheck and memcheck runs, each with a positive control, show that the tests can fail. The README states which stability limits the parameters enforce and which they do not.

### 08: Crash-safe file state for Node.js (TypeScript)

Atomic publish (temp file, then rename, with bounded retries on transient Windows errors), and a cross-process file mutex whose release and dead-lock breaking are serialised per lock instance by a guard file, apart from a documented case in which a remover paused for more than 10 s has its guard stepped over. Deterministic in-process interleavings reproduce each race exactly, and real multi-process tests use file handshakes instead of sleeps. The README states the conditions under which mutual exclusion holds, including the short-section contract.

### 03: Reliable API integration (TypeScript)

An Anthropic SDK client that classifies errors, backs off, honours `Retry-After` strictly, combines per-attempt timeouts with caller cancellation, and paces requests per host. Integration tests run the real SDK against a loopback HTTP server. The README documents the retry-safety contract: a retried generation request can run, and be billed, more than once.

## All samples

Numbers are global across packages and samples; there is no sample 05 in this repository.

TypeScript npm workspace packages, which share the root tooling and lockfile:

| Sample | Shows | Main techniques |
| --- | --- | --- |
| [01-nextjs-react](packages/01-nextjs-react/README.md) | Next.js 16 App Router, React 19, TypeScript, Tailwind v4 | Theming without hydration mismatch, a third-party scheduling widget (cross-origin `postMessage` with origin and shape guards, and its URL checked again before the widget starts), pure state updaters under StrictMode, async Server Components with `searchParams` sanitising, a `no-referrer` policy for the confirmation page, safe external links, accessible navigation |
| [02-ai-request-validation](packages/02-ai-request-validation/README.md) | Fail-closed validation of text, speech and image requests to AI providers | Path-safe asset identifiers with lexical containment checks (POSIX and Windows), caps that reject non-finite values, fail-closed handling of untyped or malformed input, structural validation of untrusted image bytes from providers (signature, header dimensions and end marker; the image data is not decoded), seeded fuzz tests |
| [03-reliable-api-integration](packages/03-reliable-api-integration/README.md) | An Anthropic SDK client that copes with failure | Error classification, exponential backoff (deterministic in the provider, full jitter in the generic retry helper), strict `Retry-After` parsing (RFC 9110), per-attempt timeouts combined with caller cancellation, a per-host rate limiter that keeps spacing under concurrent calls and cooldowns, SDK configuration pinned against ambient environment variables, a documented retry-safety contract, and integration tests that run the real SDK against a loopback HTTP server |
| [04-deterministic-processing](packages/04-deterministic-processing/README.md) | Reproducible hashing and identifiers | Canonical JSON (cycle-safe and DAG-tolerant, with RFC 8785 key order), SHA-256 content hashes, RFC 9562 UUIDv5 with known-answer tests, URL canonicalisation that checks the scheme and userinfo |

Isolated samples under `samples/`, each with its own toolchain, build and tests declared in its `sample.json`:

| Sample | Shows | Main techniques |
| --- | --- | --- |
| [06-py-decimal-money-kernel](samples/06-py-decimal-money-kernel/README.md) | A defensive Decimal money kernel in standard-library Python | One float-to-Decimal door, a fixed arithmetic context independent of the caller's, named rounding policies and a currency-safe Money type; a FIFO acquisition-lot book that enforces acquisition order; seeded property tests; in-memory mutation controls; Python 3.14 and 3.12 |
| [07-cpp-spherical-lattice-noise](samples/07-cpp-spherical-lattice-noise/README.md) | Seam-free deterministic value noise on the sphere, in standalone C++17 | A 3-D integer hash lattice sampled on the unit sphere instead of a wrapped 2-D torus; analytic gates, each with a negative control that must fail; SplitMix64 reference vectors; per-toolchain goldens; a Python standard-library differential oracle; MSVC, clang-cl and ASan/UBSan builds |
| [08-ts-crash-safe-file-state](samples/08-ts-crash-safe-file-state/README.md) | Crash-safe file state for Node.js, in dependency-free TypeScript | Atomic publish (temp file, then rename; fsync opt-in through `durableWriteText`; bounded retry on transient Windows errors); a cross-process file mutex with a stated short-section contract; release and dead-lock breaking serialised per lock instance, with one documented exception; multi-process race tests with handshakes instead of sleeps; fault injection between write and rename |
| [09-cuda-deterministic-stencil](samples/09-cuda-deterministic-stencil/README.md) | A bitwise-reproducible CUDA advection-diffusion stencil | Jacobi (out-of-place) update on a periodic latitude-longitude grid; a serial CPU reference with a tolerance from ulp analysis scaled by a measured error-growth factor; bitwise equality across repeats and five launch configurations; a mutation round including the in-place race; compute-sanitizer racecheck, initcheck and memcheck with a positive control |
| [10-ts-neo4j-readonly-access](samples/10-ts-neo4j-readonly-access/README.md) | A read-only Neo4j access layer, in TypeScript and Cypher | A Cypher allowlist registry of reviewed queries; a lexical mutation guard and READ-mode sessions with managed read transactions (defence in depth in front of a read-only database user, which is the authorisation boundary); prototype-safe result normalisation; bounded timeouts, retries and rows; a corpus of .cypher fixtures; a fake driver; mutation tests |
| [11-ue5-pharmacokinetics-plugin](samples/11-ue5-pharmacokinetics-plugin/README.md) | An Unreal Engine 5 plugin over an engine-agnostic C++17 numerical core | One-compartment kinetics in closed form (IV bolus and the Bateman function) with a stable evaluation near ka = k; analytic and RK4 cross-checks; a thin Blueprint adapter and an automation-test module (C# build rules); the plugin built with RunUAT BuildPlugin |
| [12-py-sqlite-least-privilege](samples/12-py-sqlite-least-privilege/README.md) | Least-privilege SQLite connections, in Python and SQL | Deny-by-default authorizer policies per connection role; settings read back before a policy is installed; prepared-statement expiry; verified read-only connections; a SQL schema, migration and per-role statement matrix driving the tests; stated trust assumptions and erasure scope |

## Quick start

Requirements for the TypeScript packages:
- Node.js `^22.22.2 || ^24.15.0 || >=26.0.0`, the test toolchain's engine range. `.npmrc` sets `engine-strict=true`.
- npm 10.

```sh
npm ci                # install the exact locked dependency tree
npm run typecheck     # tsc --noEmit for every package that supports this platform
npm run lint          # ESLint (typescript-eslint strict-type-checked; eslint-config-next for 01)
npm test              # Vitest for every package (no network access needed)
npm run build         # next build for 01 (offline, no external fonts)
npm run verify        # all of the above, then the secret scan, a register freshness check, the provenance checks
                      # and a one-line summary naming any package skipped on this platform
```

Nothing outside this repository is needed except the npm registry, which `npm ci` uses.

To run the Next.js demo:
1. Run `npm run dev -w @portfolio/nextjs-react`.
2. Open `http://localhost:3000`.

The `/book` page shows a configuration notice until `NEXT_PUBLIC_CALENDLY_URL` is set to your own scheduling link. See `packages/01-nextjs-react/.env.example`.

Isolated samples: each README lists its pinned toolchain and the exact build and test commands. To run every gate and every sample's declared steps on the toolchains present, writing a receipt outside the repository:

```sh
node scripts/verify-all.mjs --receipt ../verify-all-receipt.json
```

A step whose capability is absent (an NVIDIA GPU and CUDA toolkit, or Unreal Engine) is reported as SKIPPED, never as passed, and the verdict is then INCOMPLETE. `node scripts/ci-report.mjs --receipt ../verify-all-receipt.json` prints the same results as a table.

## Verification and limitations

- **Public CI** ([`.github/workflows/verify.yml`](.github/workflows/verify.yml)) runs `verify-all` on Ubuntu and on Windows for every push to main, every pull request and on manual dispatch.
  - Ubuntu covers packages 01 to 04 and the static gates.
  - Windows also runs the CPU steps of every isolated sample: Python, TypeScript, and C++ with MSVC and clang-cl.
  - The job summary lists every check that ran as executed (pass or fail), and every skipped check with its reason. A failing step stops the rest of its sample, and those later steps are not listed.
  - CUDA and Unreal Engine steps are always skipped in CI. Their evidence is recorded locally.
- **Local evidence** for each release, including the GPU suite, compute-sanitizer and the Unreal Engine plugin build, is in [docs/VERIFICATION.md](docs/VERIFICATION.md). That document also records the independent review remediation of December 2026: what was confirmed and fixed, what was refuted, and what is documented as a limitation.
- **Limitations.** The isolated samples are verified on Windows x64 only. Each sample README has a Known limitations section, and [docs/SANITISATION_REGISTER.md](docs/SANITISATION_REGISTER.md) records the defects kept as documented-only limitations. These are teaching-scale excerpts, not hardened products.

## Provenance, authorship and licensing

### Where the code comes from

Every source, test and configuration file under `packages/` and `samples/`, apart from the manifests themselves (`provenance.json`) and the isolated samples' run declarations (`sample.json`), is classified as one of the following:
- **extracted-verbatim**: byte-identical to a file in a private ApotheCode production codebase, with only a provenance header added;
- **sanitised-adaptation**: derived from production code, with every change recorded;
- **new**: written for this repository, mainly tests, demo pages, configuration and tooling.

| Classification | Files |
| --- | --- |
| extracted-verbatim | 8 |
| sanitised-adaptation | 87 |
| new | 198 |

Production-derived files name a neutral origin rather than a repository:

| Origin | Description |
| --- | --- |
| `company-website` | ApotheCode's production company website (Next.js and TypeScript) |
| `ai-content-engine` | An ApotheCode AI content-generation engine (TypeScript) |
| `research-ingestion` | An ApotheCode research data-ingestion pipeline (TypeScript) |
| `native-simulation-codebase` | An ApotheCode C++ and CUDA codebase |
| `python-application-codebase` | An ApotheCode Python application |
| `python-platform-codebase` | An earlier ApotheCode Python platform |
| `unreal-game-project` | An ApotheCode Unreal Engine 5 C++ project |
| `python-data-engine` | An ApotheCode Python and SQLite data engine |

The source repositories are private. The owner retains the exact source references (repository, commit, file path and git blob id) and checks them against the source repositories before each release.

`scripts/verify-provenance.mjs` checks, in every `npm run verify`:
- that each package's `provenance.json` agrees with the files on disk;
- that every file header (`@provenance`, `@origin`, `@changes`) agrees with the manifest.

Root documentation, tooling and the CI workflow are outside the manifests. They were all written for this repository.

### Authorship and AI assistance

This code was developed with AI assistance, and it is not presented as hand-written.
- **Source repositories.** Their history credits one human author, the owner.
- **`ai-content-engine` and `research-ingestion`.** For the first-release packages, every commit that touched a file used here carries a `Co-Authored-By: Claude` trailer. Samples 08 and 10 were extracted from `ai-content-engine` as single blobs without commit history, so their trailers are not verified. That code is owner-directed, AI-assisted work.
- **`company-website`.** The commit record shows no AI co-author for the source files used here. This repository makes no claim either way about the original source.
- **`native-simulation-codebase`, `python-application-codebase`, `python-platform-codebase`, `unreal-game-project` and `python-data-engine`.** That code was developed with AI coding assistants at the owner's direction. The per-file proportion is not stated here.
- **Adaptation work.** Every modification recorded in the manifests (sanitisation, decoupling, defect fixes, refactors and test adaptations) was made with Claude Code, an AI coding assistant, at the owner's direction. This includes the files derived from `company-website`.
- **Files classified `new`.** Tests, demo pages, tooling and documentation were written for this repository by Claude Code at the owner's direction.
- **Reviews.** The reviews described in [docs/SECURITY_IP_REVIEW.md](docs/SECURITY_IP_REVIEW.md) were carried out by Claude Code agents, followed by owner review and approval. The December 2026 remediation responded to an independent review of the published code made with another AI assistant.

No original git history is included. See [docs/PROVENANCE_CONVENTIONS.md](docs/PROVENANCE_CONVENTIONS.md).

### Defects found while preparing the samples

Preparing and reviewing the samples recorded 87 defects and limitations: 79 in production-derived code and 8 introduced during adaptation. Seven of the eight were corrected before release; P11-D05 was published in the release of 2026-12-14 and corrected after it. All are recorded in [docs/SANITISATION_REGISTER.md](docs/SANITISATION_REGISTER.md).

| Group | Count | Status in the manifests |
| --- | --- | --- |
| Fixed, each with a regression test confirmed to fail when its fix is reverted. Four of these were introduced and then corrected during adaptation: P03-D22 and P04-D05 to P04-D07. | 38 | `fixed-in-portfolio` |
| Fixed in sample 07, each with a regression check: P07-D01 to P07-D04. P07-D01 is a comment correction whose literal is now checked by a test; the check for P07-D04 is shown to detect the unfixed variant; see the sample README. | 4 | `fixed-in-portfolio` |
| Comment corrections with no regression test: P03-D01 and P03-D02 | 2 | `fixed-in-portfolio` |
| Fixed in samples 06 and 08 to 12, each with a regression test: P06-D01 to P06-D07, P08-D01 to P08-D10, P09-D01 to P09-D03, P10-D01 to P10-D08, P11-D01 to P11-D05 and P12-D01 to P12-D04. Four of these were introduced during adaptation: P10-D08, P12-D02 and P12-D04, corrected before release, and P11-D05, corrected after the 2026-12-14 release. | 37 | `fixed-in-portfolio` |
| Documented known limitations: P03-D13 to P03-D16, P07-D05 and P09-D04 | 6 | `documented-only` |

The independent review remediation of December 2026 added P06-D06, P06-D07, P08-D09, P08-D10, P09-D04, P10-D06, P10-D07, P10-D08 and P11-D05; [docs/VERIFICATION.md](docs/VERIFICATION.md) records how each was reproduced.

### Licence

Copyright © 2026 ApotheCode Pty Ltd. All rights reserved.

The code is published so that it can be read and evaluated. It is not open source.
- [LICENSE](LICENSE) permits inspection and reasonable technical evaluation, including running the code on systems they control.
- It permits brief quotation with attribution.
- It does not permit reuse in other work, redistribution, or use to train machine-learning models. Rights that the hosting platform's terms grant are not affected; see the licence.

Third-party material keeps its own licence; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

This repository does not accept outside contributions. To ask about other uses, open an issue.

## Documentation

| Document | Contents |
| --- | --- |
| [docs/PROVENANCE_MANIFEST.md](docs/PROVENANCE_MANIFEST.md) | Every file, with its classification, origin and modifications |
| [docs/SANITISATION_REGISTER.md](docs/SANITISATION_REGISTER.md) | Every modification, and every defect found and how it was handled |
| [docs/EXCLUDED_FILES.md](docs/EXCLUDED_FILES.md) | Source material assessed and excluded, counted by origin and reason |
| [docs/SECURITY_IP_REVIEW.md](docs/SECURITY_IP_REVIEW.md) | Security, disclosure, copyright and licensing review |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | Build, test, lint, scan and provenance results for each release, CI, and the review remediation |
| [docs/PROVENANCE_CONVENTIONS.md](docs/PROVENANCE_CONVENTIONS.md) | Classification rules, manifest format and authorship |
| [docs/BINARY_AND_DATA_POLICY.md](docs/BINARY_AND_DATA_POLICY.md) | Which file types may appear in the repository |
| [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) | Third-party material and dependency licences |

The three registers are generated from the `provenance.json` files by `node scripts/build-registers.mjs`. Its `--check` option fails when a register is out of date.

## Repository layout

```
├── LICENSE                     evaluation licence (copyright retained)
├── README.md
├── THIRD_PARTY_NOTICES.md
├── catalog.json                machine index of every sample (scripts iterate it)
├── package.json                npm workspaces and root scripts
├── package-lock.json
├── tsconfig.base.json          shared strict compiler options
├── eslint.config.base.mjs      shared ESLint config for packages 02-04
├── .github/workflows/          public CI (verify.yml)
├── docs/                       provenance, registers, review and verification
├── scripts/
│   ├── scan-secrets.mjs        credential and disclosure scanner (every file classified; unknown types fail)
│   ├── scan-allowlist.json
│   ├── provenance-origins.json neutral origin descriptors
│   ├── verify-provenance.mjs   checks the catalogue, manifests and file headers
│   ├── build-registers.mjs     generates the docs/ registers from the manifests
│   ├── verify-all.mjs          runs every gate and every sample's declared steps
│   ├── ci-report.mjs           reports a verify-all receipt as executed, failed and skipped checks (CI)
│   ├── verify-summary.mjs      prints the npm package count and any package skipped on this platform
│   ├── npm-workspaces.mjs      runs an npm script in the packages that support this platform
│   ├── lib/                    header syntax per language, file-type policy, catalogue validation
│   ├── test/                   tests for the scripts themselves (npm run test:pipeline)
│   └── toolchain/              pinned external tool versions and hashes
├── packages/
│   ├── 01-nextjs-react/                 src/app, src/components, src/lib, test/
│   ├── 02-ai-request-validation/        src/{audio,images,llm}, test/
│   ├── 03-reliable-api-integration/     src/, test/ (unit and loopback integration)
│   └── 04-deterministic-processing/     src/, test/
└── samples/                    isolated samples, each with its own toolchain, sample.json and README
    ├── 06-py-decimal-money-kernel/      Python
    ├── 07-cpp-spherical-lattice-noise/  C++17 (+ Python oracle)
    ├── 08-ts-crash-safe-file-state/     TypeScript (node --test)
    ├── 09-cuda-deterministic-stencil/   CUDA C++17, C++17, Python
    ├── 10-ts-neo4j-readonly-access/     TypeScript, Cypher
    ├── 11-ue5-pharmacokinetics-plugin/  Unreal Engine 5 plugin (C++17, C#)
    └── 12-py-sqlite-least-privilege/    Python, SQL
```

## ApotheCode

Website: [apothecode.com.au](https://apothecode.com.au)
