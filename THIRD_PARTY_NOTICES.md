# Third-party notices

## Material included in the repository

| Material | Where | Licence | Notice |
| --- | --- | --- | --- |
| Feather Icons `sun` and `moon` geometry | `packages/01-nextjs-react/src/components/layout/ThemeToggle.tsx` | MIT, Copyright (c) 2013-2023 Cole Bemis. The copyright line was checked against the upstream LICENSE on 2026-12-10. | [packages/01-nextjs-react/THIRD_PARTY_NOTICES.md](packages/01-nextjs-react/THIRD_PARTY_NOTICES.md) |
| mulberry32 pseudo-random generator (test fixtures only) | `packages/02-ai-request-validation/test/sanitize.test.ts`, `packages/04-deterministic-processing/test/canonical.test.ts` | Public domain (Tommy Ettinger) | Credited inline |
| SplitMix64 reference output (36 values) and the generator constants | `samples/07-cpp-spherical-lattice-noise/tests/vectors/splitmix64_reference.txt`, `samples/07-cpp-spherical-lattice-noise/src/hash.cpp`, `samples/07-cpp-spherical-lattice-noise/tests/oracle/lattice_noise_oracle.py` | Output produced by compiling Sebastiano Vigna's reference implementation `splitmix64.c`, which its author dedicates to the public domain. The reference source itself is not included | Credited in the sample README |
| create-next-app template configuration (`eslint.config.mjs`, `next.config.ts`, `postcss.config.mjs`, and the starting point of `tsconfig.json`) | `packages/01-nextjs-react/` | MIT, Copyright (c) 2025 Vercel, Inc. | [packages/01-nextjs-react/THIRD_PARTY_NOTICES.md](packages/01-nextjs-react/THIRD_PARTY_NOTICES.md) |

No other third-party source code is vendored.

## Run-time services, not redistributed

- Calendly `widget.js`. It loads in the browser only when `NEXT_PUBLIC_CALENDLY_URL` is configured, and Calendly's terms apply.
- The Anthropic Messages API. It is reached only when a caller supplies an API key. All tests use local fakes or a loopback HTTP server.

## npm dependencies

Dependencies are installed from the npm registry and are not redistributed in this repository. `package-lock.json` pins exact versions. The licence review on 2026-12-10 read the `license` field of every installed package manifest on a **win32-x64** install (438 third-party packages plus this repository's 4 workspace packages). The lockfile pins 539 entries, including platform-specific optional native binaries. Other platforms install different binaries: SWC, rolldown, Tailwind oxide and lightningcss bindings (MIT or MPL-2.0), and `@img/sharp-libvips-*` (LGPL-3.0-or-later). The counts below are therefore platform-dependent, but the conclusions are not.

| Licence | Count | Notes |
| --- | --- | --- |
| MIT | 368 | |
| Apache-2.0 | 25 | |
| ISC | 19 | |
| BSD-2-Clause / BSD-3-Clause | 12 | |
| BlueOak-1.0.0 | 4 | Permissive |
| 0BSD | 2 | |
| MPL-2.0 | 3 | Development only: `axe-core` (through eslint-plugin-jsx-a11y), and `lightningcss` with its `lightningcss-win32-x64-msvc` binary (through Tailwind). File-level copyleft applies only if those files are modified and distributed. |
| Apache-2.0 AND LGPL-3.0-or-later (one also MIT) | 2 | `@img/sharp-*` prebuilt libvips binaries. These are optional Next.js image-optimisation dependencies, and the demo does not use `next/image`. LGPL obligations apply only when the binaries are distributed, for example in a deployed bundle. |
| CC-BY-4.0 | 1 | `caniuse-lite` browser-support data. Attribution applies if it is redistributed. |
| CC0-1.0 / Python-2.0 | 2 | Permissive |

No GPL or AGPL dependency is installed. `npm audit` reported 0 known vulnerabilities on 2026-12-10.
