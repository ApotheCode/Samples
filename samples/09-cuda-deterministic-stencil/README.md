# 09: Deterministic CUDA advection-diffusion stencil with a serial reference

A CUDA C++17 stencil that transports a passive tracer on a periodic latitude-longitude grid, and the test suite that shows it is correct and bitwise reproducible. The suite has four parts: a serial CPU reference with an error bound derived from ulp analysis, bitwise launch-invariance checks, a mutation round, and compute-sanitizer runs with positive controls.

- **Languages:** CUDA C++17 (kernels and GPU harness); C++17 (serial reference and CPU tests); Python 3 (mutation and sanitizer driver, standard library only); CMake.
- **Platform:** Windows x64, MSVC 19.44 host compiler, CUDA 12.8, Visual Studio 17 2022 generator. Verified on one GPU with compute capability 12.0.
- **Dependencies:** the C++ standard library and the CUDA runtime. Nothing is installed.

## Engineering problem

The scheme is one explicit step of

    dT/dt = -u . grad T + kappa * laplacian T

on a width x height grid, with a land/ocean mask. It has four parts:
- forward-Euler time stepping with centred differences;
- a zonally periodic grid;
- polar caps on the zonal diffusion coefficient and the zonal velocity, because the zonal spacing shrinks to almost nothing at the poles;
- a [0,1] clamp.

After each step, every coastal ocean cell is blended with the mean of its ocean neighbours: w × own + (1 − w) × mean.

The engineering problem is **determinism**. Written in place (one buffer, read and written by every thread), the blend is a data race. A coastal cell whose neighbour is also coastal may read that neighbour before or after another thread overwrites it, depending on how the hardware schedules blocks and warps. The result then changes with the launch configuration, and from run to run. The output looks plausible, so this is easy to miss. This sample:
- makes the blend a simultaneous (Jacobi) update, so it is launch-invariant by construction;
- proves that the GPU matches an independent serial reference;
- proves that the GPU result is bitwise identical across repeats and block shapes;
- shows that the in-place variant fails exactly those checks.

## Design

| Module | Purpose |
| --- | --- |
| `include/tracer_stencil/stencil_params.hpp` | Parameters and the two polar-cap constants, shared by the kernels and the reference |
| `include/tracer_stencil/stencil_kernels.cuh` | `advect_diffuse_kernel`, `coastal_blend_kernel`, `accumulate_kernel` and `advance_step`, the per-step launch sequence |
| `include/tracer_stencil/reference.hpp`, `src/reference.cpp` | Serial CPU reference and the perturbation-growth measurement. It never includes the kernel header |
| `tests/cases.hpp`, `tests/cases.cpp` | Twelve synthetic cases from seeded generators, six with closed-form checks |
| `tests/cpu_reference_tests.cpp`, `tests/reference_variant.*` | CPU-only tests, and a reference copy with switchable faults used as negative controls |
| `tests/gpu_parity_tests.cu` | GPU harness: reference comparison, bitwise repeat and launch-configuration checks, guard rows, sanitizer canaries |
| `tests/run_gpu_suite.py` | Mutation round and compute-sanitizer round |
| `tests/portability_lint.cmake` | Fails on any drive-letter path, toolkit install path or user directory in the code |

### Key decisions and invariants

- **Two buffers per kernel.** Each kernel reads only its input buffer and writes only its output buffer, and `advance_step` swaps the two pointers between kernels. No thread can then read a value that another thread writes in the same launch, so the result does not depend on scheduling. The arithmetic, the neighbour set and the summation order are fixed, so the result is also bitwise fixed for a given binary.
- **The polar caps bind only where they must.** The zonal diffusion coefficient is capped at 0.25·dx²/dt, so r_x ≤ 0.25, and only where κ·dt > 0.25·dx². In that band the zonal velocity is capped at 0.5·dx/dt, which gives C² ≤ 2·r_x. Without the caps, the clamp would hide a polar blow-up instead of preventing it. The caps are the only stability measures, and they do not cover the rows just outside the band (`P09-D04`; see Known limitations).
- **Grid convention.** Row y has latitude (y − height/2)·dlat, so row 0 lies exactly on the south pole. That is where the caps matter most: there dx is about 1e-11 m.
- **The reference is independent and strictly rounded.** It is written as plain loops in a separate host library, and compiled with `/fp:precise` (`-ffp-contract=off` on GCC and Clang). Every operation is therefore rounded once, in program order. The GPU build keeps nvcc's default `--fmad=true`.
- **The tolerance is derived, then calibrated against measurement.**
  - Per step, the GPU and the CPU differ only by contraction and by the cosine, which may differ by a few ulp. One step performs fewer than 40 dependent operations on values in [0,1], so the per-step bound is about 45 ulp(1.0) = 1e-14.
  - Centred advection is not contractive everywhere, so a rounding difference can grow over the steps. The growth G is measured, not assumed: the reference is rerun from the initial field perturbed by ±1 ulp on every ocean cell.
  - The bound is 1e-14 × steps × G.
  - All GPU-vs-GPU comparisons are bitwise, with no tolerance.
- **Guard rows.** Every device buffer has a poisoned row before and after the grid: NaN for the fields, "ocean" for the mask. A read outside the grid therefore always produces a non-finite value, and a write outside the grid always fails the guard check. Neither depends on what happens to lie in adjacent device memory.

## Correctness evidence

**CPU tests** (`ctest --preset cpu`, 6 tests, no GPU needed):
- `cpu_closed_forms`. The reference satisfies every closed form, stays in [0,1] and never changes a land cell. The closed forms:
  - a uniform field is preserved;
  - a sinusoid matches the analytic centred differences within 1e-13;
  - with u = v = 0, no land and a field that varies only in longitude, only zonal diffusion acts, and each row sum changes by at most 1e-12 over 50 steps;
  - an isolated cell is left unchanged, and each cell of an isolated pair blends with its partner;
  - the seam cell's blend wraps across longitude 0;
  - a sharp front is clamped exactly.
- `cpu_variant_controls`. The fault-switch copy of the reference, with no fault switched on, is bit-identical to the library. Each of five faults then fails the closed form built for it: advection sign, non-periodic seam, omitted blend, removed diffusion cap, removed clamp.
- `cpu_blend_order`. The simultaneous blend gives identical results in forward and reverse traversal order. An in-place sequential blend does not: on the complex-coastline case, 4,245 of 5,220 coastal cells differ between the two orders.
- `cpu_fma_bound`. Emulated contraction (`std::fma` wherever nvcc would fuse) stays within the tolerance on all 12 cases. The largest difference is 0.011 of its bound. A 1 ppm error in κ, or a 1e-9 error in w, exceeds the bound, so the bound is tight enough to catch small coefficient errors.
- `cpu_growth`. G is finite and at least 1, and exactly 1 for single-step cases.
- `portability_lint`, with its own negative control.

**GPU tests** (`ctest --preset cuda`: the 6 tests above plus `gpu_parity`). Results for each case, with the default configuration and 10 repeats (5 on the large grid):

| Case | Grid | Steps | max \|GPU − CPU\| | G | Tolerance |
| --- | --- | --- | --- | --- | --- |
| uniform_field | 96×48 | 20 | 0 | 1 | 2.0e-13 |
| known_gradient | 128×64 | 1 | 1.1e-16 | 1 | 1.0e-14 |
| zonal_diffusion_conservation | 128×64 | 50 | 2.2e-16 | 1 | 5.0e-13 |
| isolated_cells | 32×16 | 1 | 5.6e-17 | 1 | 1.0e-14 |
| narrow_passages | 96×48 | 20 | 3.3e-16 | 3 | 6.0e-13 |
| complex_coastline | 256×128 | 30 | 1.2e-15 | 31.3 | 9.4e-12 |
| island_chains | 96×48 | 20 | 2.2e-16 | 4 | 8.0e-13 |
| polar_coastlines | 96×48 | 20 | 4.4e-16 | 3 | 6.0e-13 |
| longitude_seam | 96×48 | 1 | 1.1e-16 | 1 | 1.0e-14 |
| mixed_neighbourhoods | 96×48 | 20 | 5.6e-16 | 5 | 1.0e-12 |
| sharp_front | 128×64 | 1 | 8.7e-19 | 1 | 1.0e-14 |
| large_grid | 2048×1024 | 3 | 3.3e-16 | 5 | 1.5e-13 |

Every case:
- is bitwise identical across all repeats and across five block shapes: 16×16, 8×8, 32×8, 32×32 and 128×2;
- passes its closed form;
- leaves the land cells, the mask and the guard rows untouched.

**Mutation round** (`tests/run_gpu_suite.py mutate`). The runner writes 18 copies of the kernel header, builds them in one CMake build, and runs each harness. The real header's SHA-256 is checked before and after the round.
- The identity copy (no edit) passes. The round therefore does not fail every build.
- All 17 mutants are detected, and each harness reports the mutant id it was built with. The mutants cover:
  - an in-place blend kernel; the two-buffer kernel launched in place; the wrong buffer selection;
  - a non-periodic blend seam; a land neighbour averaged; an inverted coast test; the blend omitted; the weights swapped;
  - the advection sign; the meridional orientation;
  - the last-row and pole-row guards removed;
  - the diffusion cap, the advection cap and the clamp removed;
  - a non-periodic advection seam;
  - land accumulated.
- **Before/after demonstration.** Both in-place mutants must be caught by the launch-invariance checks, and are:
  - On `narrow_passages`, the in-place kernel matches the serial reference to 3.3e-16 under the default launch configuration. Only the comparison across block shapes exposes it: 32 to 35 cells differ.
  - On the large grid, repeats with the same configuration differ in about 95,000 to 99,000 of 2,097,152 cells (about 4.6 %), by up to about 1.6e-2 from the reference.

  The two-buffer kernel is bitwise identical in every run.

**compute-sanitizer** (`tests/run_gpu_suite.py sanitize`). Each tool runs over the 11 cases below one million cells, 33 runs in all:
- memcheck runs with `--padding 4096`;
- initcheck runs with the scratch buffer left uninitialised, as in a production driver;
- racecheck.

All 33 runs are clean. Each tool must first report its canary: a deliberate out-of-bounds read, an uninitialised read and a shared-memory race. Without `--padding`, memcheck did not report the out-of-bounds canary, because the allocator rounds allocations up; that is why the padding is used. racecheck inspects shared memory only. The kernels use none, so its clean result is expected and is weak evidence. The global-memory race of an in-place blend is caught by the launch-invariance checks above.

## Build and test

Pinned toolchain:
- CMake 3.31.4;
- Visual Studio 2022 17.14 with MSVC 19.44;
- CUDA 12.8 with its Visual Studio integration;
- Python 3.14 or 3.12, for the driver only.

```sh
cmake --preset cpu  && cmake --build --preset cpu  && ctest --preset cpu  --no-tests=error
cmake --preset cuda && cmake --build --preset cuda && ctest --preset cuda --no-tests=error
py -3 -I tests/run_gpu_suite.py mutate --repeats 3
py -3 -I tests/run_gpu_suite.py sanitize --build-dir build/cuda
```

Expected markers:
- `100% tests passed` (6 tests for `cpu`, 7 for `cuda`);
- `MUTATION-ROUND-OK`;
- `SANITIZER-ROUND-OK`.

From the repository root, `node scripts/verify-all.mjs --only 09-cuda-deterministic-stencil --receipt ../verify-all-receipt.json` (the receipt must be outside the repository) runs every step declared in [`sample.json`](sample.json). The GPU steps declare `"requires": ["cuda-gpu", "cuda-toolkit"]`. On a machine without an NVIDIA GPU, or without a CUDA toolkit of release 12.8 or later, they are reported as SKIPPED and the sample as PARTIAL, never as PASS. The CPU steps run everywhere.

`cuda-gpu` means an NVIDIA driver is present (`nvidia-smi -L` succeeds); `cuda-toolkit` means `nvcc --version` reports release 12.8 or later. The CUDA steps also need the toolkit's Visual Studio integration. If that integration is missing, `configure-cuda` stops early with a message that names the missing requirement.

compute-sanitizer is found through the `TRACER_STENCIL_COMPUTE_SANITIZER` environment variable, `PATH`, the nvcc recorded in the CMake cache, or `CUDA_PATH`, in that order. No install path is hard-coded.

## Known limitations

- Only Windows x64 with MSVC and the Visual Studio generator is verified, on one GPU (compute capability 12.0). The CMake code is written to be portable, but other platforms are not verified.
- Bitwise reproducibility is claimed for a fixed binary on a fixed GPU and driver. Different architectures, compilers or flags may round differently. The reference comparison covers that within the tolerance.
- The grid convention is asymmetric: row 0 lies on the south pole, and the last row lies one spacing short of the north pole.
- The scheme is first-order in time. It is a passive-tracer transport step, not a validated physical model. The parameters in the tests are illustrative.
- **Stability is enforced only inside the polar band, and no input is validated.** Forward Euler with centred differences needs, in each direction, r ≤ 0.5 and C² ≤ 2r, with r = κ·dt/h² and C = |velocity|·dt/h. These are necessary conditions for the frozen-coefficient (von Neumann) analysis. The polar caps impose them for the zonal direction inside the polar band, where κ·dt > 0.25·dx². Nothing checks the meridional direction, or the zonal direction outside the band. Wherever the coefficient is not capped (meridionally everywhere, zonally outside the band), C² ≤ 2r reduces to |velocity| ≤ sqrt(2κ/dt), whatever the spacing. With the test parameters (κ = 200 m²/s, dt = 1800 s) that is 0.47 m/s, and most test cases draw their velocities uniformly from [−1, 1] m/s. Just outside the band the zonal velocity is not capped, and at the band edge C = |u|·sqrt(dt/κ)/2, which is 1.5 for |u| = 1 m/s (`P09-D04`, documented only: a fix would change the CUDA kernel as well as the reference).
  - Measured while preparing this documentation, not by the test suite: with |u| = |v| = 1 m/s, the largest frozen-coefficient amplification factor per step is 1.0018 on the 96×48 grid, 1.079 on 256×128, and 1.65 on 2048×1024. On the large grid the worst row is row 22, just outside the band, where C_x = 1.45.
  - The clamp acts in six of the twelve cases, not only in `sharp_front`, which tests it on purpose. Centred differences are not monotone, and the growth adds to that. Compared with a run without the clamp, it changes 3,507 cells of `complex_coastline`, 50 of `island_chains`, 9 of `polar_coastlines`, 1 of `mixed_neighbourhoods` and 7,816 of `large_grid`. Without the clamp, `complex_coastline` (256×128) leaves [0,1] by up to about 60 after its 30 steps, and `large_grid` by up to 0.86 after its 3 steps and by about 9.6e5 after 30 steps.
  - The tests stay valid: the GPU and the CPU run the same scheme, the measured growth G enters the tolerance, and every GPU-vs-GPU comparison is bitwise. The cases are short (1 to 50 steps), which limits the growth.
- **What is conserved.** On a row with no land, where the clamp does not act and u is the same in every cell (for example u = 0), zonal advection and zonal diffusion change the row sum only by rounding. The periodic differences telescope. `zonal_diffusion_conservation` checks this for diffusion alone. The meridional diffusion of rows 1 to H−2 telescopes too, apart from boundary terms at the first and last rows: with no land, no clamp action and u = v = 0, the unweighted grid total changes only by rounding when the field is flat across rows 0 and 1 and across rows H−2 and H−1. The physical, area-weighted (cos-latitude) total is not kept. No test checks anything beyond the zonal row sums. These figures were measured on a 96×48 grid with no land:
  - With u varying along the row, the advection is not in flux form. One step changed a row sum by 0.033.
  - The first and last rows have no meridional terms of their own, but rows 1 and H−2 read them. The exchange is one-way: with row 0 at 0 and every other row at 1 (u = v = 0, r_y = 0.2), row 1 lost 0.63 in 10 steps while row 0 stayed 0.
  - The meridional diffusion has no cos(latitude) metric term. For a bump away from the first and last rows (u = v = 0), one step changed the unweighted total by a relative 1.75e-14 (rounding), but the area-weighted (cos-latitude) total by a relative 3.1e-4.
  - The coastal blend and the clamp do not conserve either.
- **The poles.** Row 0 lies on the south pole, but its cells evolve separately, under the zonal terms only. Nothing makes them one value: after the 20 steps of `island_chains`, row 0 spans 0.55. Nothing connects the grid across a pole either. The last row lies one spacing short of the north pole. On every test grid except 2048×1024, row 0 is the only row inside the band.
- **CUDA error handling.** `advance_step` returns nothing, checks nothing and does not synchronise. The GPU harness wraps every runtime call in a check. After the last step of a run it calls `cudaGetLastError()`, for launch and configuration errors, then `cudaDeviceSynchronize()`, for errors raised while a kernel runs. A failure is therefore detected, but not which launch failed. A wrong or non-finite value raises no CUDA error, and neither does an out-of-range access that stays inside an allocation. Other checks cover those: the comparison with the CPU reference within the derived tolerance (`kTolStep` × steps × G), and the closed-form cases, detect a wrong finite value; the finiteness check detects a non-finite value; the guard rows and compute-sanitizer detect out-of-range accesses. The int cell index limits a grid to at most 2³¹ cells, and that limit is not checked.
- **Mask values.** The mask must be 0 or 1, and this is not checked. Advection-diffusion treats any non-zero value as ocean, while the blend and the accumulator treat only 1 as ocean.
- G is measured from one seeded perturbation per case. It is an observed growth, not a proven bound.
- racecheck covers shared memory only (see above).

## Provenance and authorship

- **Classification:**
  - 10 files are `sanitised-adaptation`: the parameter, kernel and reference headers, the reference source, the case library, the GPU harness, both CMake files and the Python driver.
  - The remaining files are `new`.
  - None is `extracted-verbatim`.

  See [`provenance.json`](provenance.json).
- **Origin.** The adapted files come from a private ApotheCode C++ and CUDA codebase (`native-simulation-codebase`). They are recast as a generic passive-tracer stencil:
  - product-specific identifiers were renamed;
  - production parameters and blend weights were replaced by neutral values;
  - the test case that read an external data set was removed;
  - the Windows-only build and hard-coded toolkit paths were replaced by portable CMake and toolkit discovery.
- **Defects found in the source test harness:** three, recorded in the manifest as `P09-D01` to `P09-D03`. All three are fixed here, each with a regression check:
  - a closed-form check that could not fail;
  - invalid JSON for non-finite results;
  - a sanitizer round without positive controls, which also lacked memcheck padding.
- **Defect in the scheme, documented only:** one, `P09-D04`. The advection cap applies only where the diffusion cap binds, so just outside the polar band the zonal Courant number is unlimited (see Known limitations). It is not fixed, because a fix would change the CUDA kernel, and the GPU results recorded here would have to be measured again.
- **AI assistance.** This code was developed with AI assistance, and it is not presented as hand-written.
  - **Source code.** It was developed with AI coding assistants at the owner's direction. The per-file proportion is not stated here.
  - **Adaptation work.** The port and every modification recorded in the manifest were made with Claude Code at the owner's direction.
  - **Files classified `new`.** They were written for this repository by Claude Code at the owner's direction.
  - **Reviews.** The disclosure, licence and code reviews were carried out by Claude Code agents. Publication follows the owner's review and approval of the exact release.

## Third-party notices and legal limitations

- No third-party code is included, and no dependency is installed.
- The CUDA toolkit and runtime are used under NVIDIA's licence terms and are not redistributed. No binary is committed.
- The adapted files derive from a private ApotheCode codebase whose own licensing is separate and is not affected by this sample. This sample releases only the generic stencil and its tests under the evaluation licence. It does not grant rights in, or describe, any other product.
- The licence is the ApotheCode Evaluation Licence v1.0 (see the repository `LICENSE`). It has not been professionally reviewed.
- Copyright may not subsist in AI-generated portions of the code.
