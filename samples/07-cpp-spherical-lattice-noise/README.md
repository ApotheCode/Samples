# 07: Seam-free hash-lattice noise on the sphere

A standalone C++17 library of deterministic value noise defined **on the sphere**. It samples a 3-D integer hash lattice at points of the unit sphere, rather than wrapping a 2-D torus around a globe. A Python 3 standard-library oracle cross-checks it.

- **Languages:** C++17 (library and tests); Python 3 (the differential test oracle and the README figure script only).
- **Platform:** Windows x64, built with MSVC 19.44 and clang-cl 19.1.7 through the Visual Studio 17 2022 generator.
- **Dependencies:** the C++ standard library only.

## Engineering problem

Planet-scale procedural fields are often generated as periodic 2-D noise on the unit torus [0,1)^2 and then mapped onto an equirectangular raster. That has two defects, which this sample measures rather than asserts:

1. **No spherical metric.** The torus phase advances by the same amount per cell on every row. Polar cells are therefore as decorrelated as equatorial ones, although geometry puts them cos(latitude) times closer together. At 256×128 the first row's cos(latitude) is 0.0123, so the polar field is about 81 times too rough, and the factor grows with resolution.
2. **Wrong topology.** Periodicity in V identifies row 0 with row H−1, so the two polar regions come out near-duplicates of each other.

The fix is the coordinate system, not a correction factor. A field sampled at points *on* the sphere:
- has no V period to wrap;
- contracts toward the poles because the sample points really are closer together;
- is periodic in longitude for free;
- has exactly one value at each pole.

### Figure

![Equirectangular map of one fBm value-noise field on the sphere](docs/sphere-noise-equirectangular.svg)

The map shows one `fbm_sphere` field (base period 6, 5 octaves, gain 0.5, seed 0x6A09E667F3BCC91F), sampled at the centres of a 2° × 2° grid and drawn in equirectangular projection. The grey level is the value, clamped to [0.2, 0.8] and quantised to 16 levels.
- The left and right edges are the same meridian (±180°). The field has no seam there, because it is sampled at points on the sphere, not on a 2-D tile.
- The east-west stretching near the poles comes from the projection, not from the noise.
- The values are computed by the Python oracle, not by the C++ library. The `oracle-crosscheck` step compares the two at the emitter's sample points, which include these parameters, but not at the figure's grid points.
- The figure is an illustration, not a test. `tools/render_sphere_map.py --check` (the `figure-check` step) regenerates it in memory and fails if the committed SVG differs from what the script and the oracle now produce. The comparison is at the figure's resolution (16 grey levels and a four-decimal value range), so an oracle change too small to move a cell to another grey level is not detected.

## Implementation approach

| Module | Purpose |
| --- | --- |
| `include/lattice_noise/hash.hpp`, `src/hash.cpp` | `splitmix64` and `hash_combine64`: portable, bit-deterministic 64-bit integer hashing |
| `include/lattice_noise/torus_noise.hpp`, `src/torus_noise.cpp` | The periodic torus field, kept as the **control arm** of the tests: it must show each defect, or the gates that compare against it could not fail |
| `include/lattice_noise/sphere_noise.hpp`, `src/sphere_noise.cpp` | Sphere mapping; the 3-D lattice hash; trilinear `value3`; `fbm_sphere`; `ridged_sphere`; position-space domain warps (isotropic, polar-axis anisotropic and curl); the surface gradient |
| `tests/sphere_gates.cpp` | The five analytic gates |
| `tests/mutation_controls.cpp` | Test-only variants with one design decision removed, used as negative controls by the gates |
| `tests/reference_checks.cpp` | SplitMix64 reference vectors; integer and float goldens, and their generators |
| `tests/emit_oracle_outputs.cpp`, `tests/oracle/lattice_noise_oracle.py` | Output emitter and Python differential oracle |
| `tools/render_sphere_map.py`, `docs/sphere-noise-equirectangular.svg` | Figure script (standard library only; evaluates the field through the oracle) and the SVG it writes |
| `tests/no_engine_includes.cmake` | Fails if any engine header, type alias or macro appears in the C or C++ sources |
| `tests/sanitizer_canary.cmake` | Sanitizer build only: proves that AddressSanitizer and UndefinedBehaviorSanitizer are live |
| `tests/vectors/generate_splitmix64_vectors.c` | Dev-only generator of the SplitMix64 reference vectors. The build compiles it only against a test-only stand-in, for `generator_guards` |
| `tests/vectors/guard_test_reference.c`, `tests/generator_guards.cmake` | The `generator_guards` test: the generator refuses a relative reference path and a wrong hash, and runs with an absolute path and the right hash |

## Design decisions and trade-offs

- **The poles are snapped to (0, 0, ±1).** cos(π/2) evaluates to about 6.1e-17, not 0. Without the snap, "the pole has one value" would hold only up to rounding.
- **π is double precision.** A π rounded to single precision (3.1415927410125732) is larger than π. The latitude (0.5 − v)·π would then pass ±90° for v within about 1.4e-8 of a pole, and the point would jump to longitude + 180°. The `pole_and_seam` gate checks that this cannot happen, and shows that its check detects the single-precision variant.
- **The lattice is offset per seed.** Otherwise the poles sit on exact integer lattice coordinates. There, smootherstep's derivative 30t²(1−t)² vanishes, and the polar neighbourhood is artificially flat. The isotropy gate's negative control removes the offset: the ratio of polar to equatorial |df| at matched separations falls from about 0.77 to about 0.07, and the gate rejects it.
- **Contrast compensation by sqrt(231/181).** A trilinear blend averages eight corners where the torus's bilinear blend averages four, which lowers contrast. For smootherstep weights with uniform lattice fractions, each axis multiplies the variance by c = 2E[s²] = 181/231, so the factor is sqrt(1/c). It is derived, not fitted. It is exact only where lattice fractions are uniform; at very low frequencies a 2-D shell fills 3-D cells unevenly, and it under-delivers.
- **Analytic range bound.** A single compensated octave can leave [0,1] by at most 0.5·(sqrt(231/181)−1) ≈ 0.0649. The ridged transform squares r = 1 − |2n − 1|, which therefore lies in [−0.13, 1], so each ridged term, and the ridged output, lies in [0,1].
- **Warps act on the 3-D position and re-normalise.** The anisotropic warp is anisotropic about the polar axis, not about a local east/north frame, because that frame is undefined at the poles. By the hairy-ball theorem, every continuous anisotropic warp must degenerate somewhere. This one degenerates smoothly toward the poles; the header gives the exact ratio as a function of latitude.
- **Component seeds of the warp are hashed, not offset.** If they were offset by the octave stride, one component's octave *o* would reuse another component's octave *o+1* seed, and the components would correlate. Hashing removes that built-in overlap. It decorrelates the components; it does not make them provably independent, and no test measures their correlation (see Known limitations).
- **Determinism scope.**
  - Integer hashes are identical on every conforming compiler.
  - Floating-point outputs use `sin`, `cos` and `sqrt`, so they are bit-reproducible only on a fixed toolchain and C runtime. Cross-compiler bit identity is **not** claimed. (At the golden inputs, MSVC 19.44 and clang-cl 19.1.7 happen to agree bit for bit; the goldens are still pinned per toolchain.)

## Correctness and reliability mechanisms

**What establishes correctness:**

1. **The five analytic gates** (`hemisphere_independence`, `metric`, `pole_and_seam`, `isotropy`, `determinism`). They check properties derived from the specification and from geometry, not values produced by the implementation. They cover:
   - a mean signed (Pearson) correlation between mirror polar rows, over 24 seeds, compared with a null that correlates rows drawn from two different seeds. This is a test of decorrelation, not of independence (see Known limitations);
   - an adjacent-sample chord ratio equal to cos(latitude), and monotone polar contraction;
   - one value at each pole, and pole continuity;
   - no pole overshoot for v within 1e-8 of either pole;
   - seam position within the analytic 2.5e-16 bound (|sin(2π)| ≈ 2.449e-16), and seam value continuity;
   - the analytic range bounds and the sqrt(231/181) identity;
   - equal |df| at matched separations at the pole and the equator, over 12 seeds;
   - bit-identical repeats, and no degradation with resolution.

   **Negative controls.** Every gate contains a check that a defective field fails, so it cannot pass vacuously:
   - `hemisphere_independence`, `metric` and `determinism` measure the torus field beside the spherical one and assert that the torus field has the defect (pole coupling, no metric, degradation with resolution).
   - `pole_and_seam` asserts that the torus field's pole row is not one value, the control for its single-pole-value checks. Its overshoot check has its own control, the single-precision-π variant. Its seam, range, identity and warp checks assert absolute analytic properties, which the torus field also satisfies, so they have no torus control.
   - `isotropy` has no torus arm. Its control is the field without the per-seed lattice offset (`tests/mutation_controls.cpp`). The gate first checks that the variant, with the offset kept, is bit-identical to the library's `value3` and `fbm_sphere`, so the control differs from the library in the offset alone.
2. **SplitMix64 reference vectors** (`splitmix64_reference_vectors`). This is the independent integer oracle. The vectors were produced by compiling Sebastiano Vigna's unmodified reference implementation `splitmix64.c` with `tests/vectors/generate_splitmix64_vectors.c`. The data file records:
   - where the reference file was obtained, and its retrieval date;
   - its licence text, a public-domain dedication with a permission notice;
   - its SHA-256.

   The generator hashes the file it compiled and refuses to print anything unless that hash equals the declared one. The reference path must be absolute, because a relative name could resolve to one file for the compiler and another for the hash; the generator refuses a relative path. The `generator_guards` test checks both refusals against a test-only stand-in (a plain counter, not SplitMix64), with a positive control. The test fails unless the recorded SHA-256 is present, is 64 lowercase hex digits, and equals the hash pinned in `tests/reference_checks.cpp`. The reference file itself is not included.

**What only detects change (regression and differential checks):**

3. **Integer lattice-hash goldens** (`integer_lattice_goldens`). One set of 85 rows serves every toolchain. They are generated by this implementation, so they detect change, not error. The same file was produced by all three builds.
4. **Float goldens** (`float_goldens`), pinned per toolchain (`tests/golden/msvc-19.44.txt`, `tests/golden/clang-cl-19.1.7.txt`), 252 rows each. Also generated by this implementation. Each set was generated twice, with identical output, and reviewed before it was committed: every value is finite, fBm and ridged values lie in [0,1], and mapped and warped points have unit length. The sanitizer build reproduces the clang-cl set bit for bit.
5. **The Python oracle** (`oracle-crosscheck` step). It recomputes every output from `build/clang-cl/outputs.json`, which `emit_oracle_outputs` writes: 48 integer samples and 1836 float samples of 9 values each.
   - Integer hashes must be equal. Python integers are exact, so this part is independent.
   - Floating-point values must agree within an absolute tolerance of 1e-12. The tolerance was set after measurement. Against the outputs of all three builds, with CPython 3.12 and 3.14, the measured maximum difference was 0: all 16,524 float values were bit-identical. The margin allows for a C runtime whose `sin`, `cos` or `sqrt` differ by a few ulp.
   - The float comparison is a **differential check of the port, not an independent reference**: CPython's `math` functions and the C++ builds may call the same C runtime on Windows.
   - The oracle also plants one integer error and one float error ten times the tolerance, and fails unless it flags both.

**Other checks.**
- **Sanitizers.** AddressSanitizer and UndefinedBehaviorSanitizer (non-recoverable) run the whole suite under clang-cl. The sanitizer build adds a twelfth test, `sanitizer_canary`, which commits a deliberate heap buffer overflow and a deliberate signed integer overflow. Each must stop the process and leave the matching sanitizer report, so a clean sanitizer run cannot be vacuous.
- **Standalone code.** The `no_engine_includes` test, with its own negative control, enforces that the code is standalone.
- **No silent skips.** Every `ctest` step runs with `--no-tests=error` and fails on any skipped or not-run test.

## Known limitations

- Windows x64 only; other platforms are not verified.
- Inputs must be finite, and frequency × coordinate must stay well inside the range of `int64_t`. A NaN or huge input makes the lattice-index conversion undefined.
- The contrast compensation under-delivers at very low frequencies (see above).
- `kRidgedSphereMean` (0.4588187) is a Monte-Carlo statistic of the idealised model, accurate to about ±2e-5. The header records the estimates. The test suite does not re-measure it.
- The sanitizer build differs from the release builds in two ways. It links the static C runtime (`/MT`), because the dynamic sanitizer runtime of LLVM 19 cannot hook some functions of the system C runtime DLL on current Windows builds, and the process then crashes before `main`. It also disables the MSVC STL's container-overflow annotations, which need an optional Visual Studio component. Heap, stack and global buffer overflows and use-after-free are still detected.
- Statistical gates use fixed seeds and margins stated beside each assertion. Each gate is a test of a property over a finite sample, not a proof.
- **Seeds are decorrelated, not shown to be independent.** Each derived seed is a deterministic function of the caller's seed. Octave seeds add the golden-ratio stride, and the lattice hash mixes every seed through SplitMix64. Warp component seeds are SplitMix64 of the seed XOR a distinct salt. Fields from different seeds therefore look unrelated, but their statistical independence is not established, and the tests do not claim it.
  - `hemisphere_independence` measures linear correlation only, despite its name. Its statistic is the mean signed Pearson correlation of two mirror polar rows (rows 4 and H-5) over 24 seeds. It makes four checks: for every seed, the spherical row 4 has a spread (max - min) above 0.01; the torus field's mean correlation is above 0.8, so the torus shows the defect; the spherical mean satisfies |mean| ≤ |null mean| + 0.20, where the null is the same statistic for rows drawn from two different seeds; and 2 × |spherical mean| is below the torus mean.
  - The SplitMix64 reference vectors check the hash's output values, not its statistical quality.
  - No test measures the correlation between the warp's components, or between octaves.

## Provenance and authorship

- **Classification:**
  - 7 files are `sanitised-adaptation`: the three headers, the three sources and `tests/sphere_gates.cpp`.
  - The remaining files are `new`.
  - None is `extracted-verbatim`.

  See [`provenance.json`](provenance.json).
- **Origin.** The adapted files come from a module of a private ApotheCode C++ codebase (`native-simulation-codebase`). They were ported to standard C++17 with every engine dependency removed. Product-specific identifiers were renamed. Code the noise does not use was dropped: string hashing, hex formatting, a random stream, and seed-derivation and identifier helpers. Product references and production measurements were removed.
- **Defects found in the source:** five, recorded in the manifest as `P07-D01` to `P07-D05`. Four (`P07-D01` to `P07-D04`) are fixed here, each with a regression check. One (`P07-D05`, the accuracy of the ridged-mean constant) is documented only; see Known limitations.
- **Published techniques acknowledged:**
  - SplitMix64 (Steele, Lea and Flood, 2014; constants as in Sebastiano Vigna's public-domain reference implementation);
  - smootherstep easing (Ken Perlin, 2002);
  - the xxHash64 prime constants (Yann Collet), used as hash salts;
  - the common hash-combine idiom (seed ^ (h + golden + (seed << 6) + (seed >> 2))), widened to 64 bits.

  No third-party source text is included.
- **AI assistance.** This code was developed with AI assistance, and it is not presented as hand-written.
  - **Source code.** It was developed with AI coding assistants at the owner's direction. The per-file proportion is not stated here.
  - **Adaptation work.** The port and every modification recorded in the manifest were made with Claude Code at the owner's direction.
  - **Files classified `new`.** They were written for this repository by Claude Code at the owner's direction.
  - **Reviews.** The disclosure, licence and code reviews were carried out by Claude Code agents, followed by owner review and approval.

## Build and test

Pinned toolchain:
- CMake 3.31.4;
- Visual Studio 2022 17.14 with MSVC 19.44 (toolset 14.44), including the C++ Clang tools (ClangCL platform toolset);
- LLVM 19.1.7 (clang-cl), installed in the default `Program Files\LLVM` location;
- Python 3.14 or 3.12, for the oracle and the figure check only.

No Visual Studio developer prompt is needed: the presets use the Visual Studio generator.

```sh
cmake --preset msvc          && cmake --build --preset msvc          && ctest --preset msvc --no-tests=error
cmake --preset clang-cl      && cmake --build --preset clang-cl      && ctest --preset clang-cl --no-tests=error
cmake --preset clang-cl-asan && cmake --build --preset clang-cl-asan && ctest --preset clang-cl-asan --no-tests=error -V
py -3 -I tests/oracle/lattice_noise_oracle.py --check build/clang-cl/outputs.json
py -3 -I tools/render_sphere_map.py --check
```

Expected markers:
- `100% tests passed, 0 tests failed out of 11` from the msvc and clang-cl runs;
- `... out of 12` from the sanitizer run, which adds `sanitizer_canary`;
- `ORACLE-CROSSCHECK-OK` from the oracle;
- `SPHERE-MAP-FIGURE-OK` from the figure check.

After a deliberate change to the oracle or the figure script, `py -3 -I tools/render_sphere_map.py --write` regenerates the SVG; review the change before committing it.

`node scripts/verify-all.mjs --only 07-cpp-spherical-lattice-noise --receipt ../verify-all-receipt.json` (the receipt must be outside the repository) from the repository root runs every declared step in [`sample.json`](sample.json). Its build steps use `--clean-first`, so every expected executable is rebuilt by the run that checks it.

Golden generation (a reviewed dev step, run once per toolchain change):

```sh
build/clang-cl/tests/Release/lattice_noise_tests.exe --print-integer-goldens
build/msvc/tests/Release/lattice_noise_tests.exe --print-float-goldens
build/clang-cl/tests/Release/lattice_noise_tests.exe --print-float-goldens
```

## Third-party notices and legal limitations

- No third-party code is included, and no third-party dependency is installed.
- The library is engine-independent. It contains no engine source, header, type or macro, and must not be presented as an engine plugin. The `no_engine_includes` test enforces this.
- The adapted files derive from a private ApotheCode codebase whose own licensing is separate and is not affected by this sample. This sample releases only the generic noise algorithm under the evaluation licence, with product-specific code and parameters removed. It does not grant rights in, or describe, any other product.
- The licence is the ApotheCode Evaluation Licence v1.0 (see the repository `LICENSE`). It has not been professionally reviewed.
- Copyright may not subsist in AI-generated portions of the code.
