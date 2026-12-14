# 11: Unreal Engine 5 plugin over an engine-agnostic kinetics core

An Unreal Engine 5.6 plugin that exposes one-compartment kinetics to Blueprints: an IV bolus and first-order absorption (the Bateman function), computed in closed form. All the mathematics sit in a standalone C++17 core with no engine dependency. The plugin compiles that core's own source files, so the maths exist in one place only. The core has its own CMake and CTest build, and the plugin is built by the engine's `BuildPlugin` command.

> Illustrative numerical sample; not clinical or dosing advice. The parameters in the tests are synthetic round numbers, not calibrated values for any substance.

- **Languages:** C++17 (core, plugin, tests); C# (the engine's module build rules); Python 3 (the plugin build wrapper, standard library only).
- **Platform:** Windows x64. The core is built with MSVC 19.44 and clang-cl 19.1.7; the plugin with Unreal Engine 5.6.1.
- **Dependencies:** the C++ standard library for the core. The plugin uses the engine modules Core, CoreUObject and Engine.

## Engineering problem

The model is the standard one-compartment system, with volume V, elimination rate k, absorption rate ka and a dose D given at time 0:

- IV bolus: C(t) = (D/V) e^(-k t);
- first-order absorption: C(t) = (D/V) ka (e^(-k t) - e^(-ka t)) / (ka - k).

The absorption formula is 0/0 at ka = k, where its limit is (D/V) k t e^(-k t). The source code switched to that limit whenever |ka - k| was below an absolute 1e-4. Rate constants per second are usually far smaller than that: an elimination half-life of 4 hours is k = 4.8e-5 per second. The limit formula was therefore used for parameters nowhere near ka = k. With ka = 2k, the concentration at the peak came out as 3.47 mg/L instead of 5 mg/L, and the curve jumped where |ka - k| crossed 1e-4 (defect `P11-D01`).

The second problem is the engine boundary. The maths must be testable, and reviewable, without the engine. The plugin must still use the same code, not a copy that can drift.

## Implementation approach

- **One kernel, no threshold on ka - k.** The core evaluates S(a, b, t) = (e^(-a t) - e^(-b t)) / (b - a), which is symmetric in a and b. With lo = min(a, b), d = |b - a| and x = d t, it computes e^(-lo t) (-expm1(-x)) / d. `expm1` keeps full precision for small x, so there is no cancellation. Below x = 1e-8, a dimensionless and time-unit-free limit, it uses the series t e^(-lo t) (1 - x/2), whose truncation error (x²/6 < 1.7e-17) is below rounding. The value is continuous through ka = k for any choice of units.
- **Peak and AUC in closed form.** t_max = log1p(d/lo)/d, which tends to 1/lo as d → 0 without a branch. C_max = (D/V) e^(-k t_max), and AUC = D/(V k). With k = 0 there is no finite peak or AUC, and the result is `unbounded`.
- **Fail closed, with a reason.** Every call returns a `Result {value, status}`. Invalid input (a volume ≤ 0, a negative or non-finite rate, a negative or non-finite dose, a non-finite time) and an overflowing result give value 0 with a specific status, never a silent 0 or a different model. A regimen is validated in full before any dose is summed.
- **Doses not yet given contribute 0.** This holds for a single dose and for a regimen alike. The source clamped a negative time to t = 0 for a single dose (`P11-D02`).
- **Thin adapter.** `UKineticsLibrary` is a Blueprint function library of static pure functions: `Concentration`, `ConcentrationFromDoses`, `PeakOfSingleDose` and `AreaUnderCurveToInfinity`. Each converts its arguments, calls the core once and maps the status to `EKineticsStatus`, which mirrors the core's statuses one to one.

Layout:

```
core/include/kinetics/one_compartment.hpp   the core API (no engine types)
core/src/one_compartment.cpp                its implementation
core/tests/                                 CTest suite (13 tests)
plugin/Kinetics/                            the UE5 plugin: Kinetics (runtime) and KineticsTests (editor)
plugin/build_plugin.py                      stages and runs BuildPlugin, then checks the package
```

## Design decisions and trade-offs

- **The plugin compiles the core in place.** `Private/KineticsCoreBridge.cpp` includes `one_compartment.cpp`, and the module's build rules add `core/include` and `core/src` to its include paths. The core header carries an export hook, `KINETICS_CORE_API`, which is empty by default. The build rules define it as the module's own export macro, so the automation-test module can call the core directly. The alternative, a prebuilt static library, would tie the plugin to one compiler and runtime configuration.
- **Precise floating point.** The engine compiles with `/fp:fast` by default on MSVC, which allows value-changing rewrites and lets the compiler assume no NaN or infinity. The core's finiteness checks and its cancellation-free kernel depend on IEEE semantics. Both plugin modules therefore set `FPSemantics = Precise`. That setting needs a module without a shared precompiled header, so they use none, and unity builds are off.
- **Double precision throughout,** including the Blueprint structures. Single precision loses about four digits in e^(-k t) at k ~ 1e-5 per second and t ~ 1e5 seconds.
- **Staging for packaging.** The engine's `BuildPlugin` copies only the plugin directory. `build_plugin.py` therefore stages a self-contained copy under `build/ue-stage`: the plugin, plus the core's header and source under `Source/KineticsCore`. It verifies every staged file by SHA-256 against the repository, and refuses a stage that contains any file it did not put there. The module's build rules look for the core in the staged location first, then beside the plugin in the repository. The wrapper also writes the stage's `Config/FilterPlugin.ini`, which `BuildPlugin` would otherwise write into the source tree.
- **Short names.** The engine's build tool refuses any intermediate path of 260 characters or more. Its longest path here is the test module's linker response file under the package directory: 141 characters plus the length of this sample directory's path. The plugin and package names are short (`Kinetics`, `build/ue`) for that reason, and the wrapper computes this path and refuses before building if it would be too long.

## Correctness and reliability mechanisms

The CTest suite (13 tests) runs on both compilers:

- `iv_bolus`, `oral_absorption`: closed-form values, hand-derived peaks for ka = 2k, ka = k and ka = k/2, an independent golden-section maximisation of C(t), and AUC.
- `continuity_equal_rates`: ka = k(1 + ε) for ε from 1e-1 to 1e-15 stays within ε(1 + kt) of the ka = k limit.
- `regression_slow_elimination` (`P11-D01`): the 4-hour half-life case gives 5 mg/L at the peak; the identity C(t_max) = D/(2V) for ka = 2k holds for half-lives from 1 second to 30 days; and there is no jump across |ka - k| = 1e-4.
- `kernel_precision`: the kernel and its helper against series values.
- `ode_cross_check`: the closed form against an RK4 integration of the two-compartment ODE (gut → central), at a relative tolerance of 1e-10, in 8 cases including ka = k, ka near k, k = 0 and an IV bolus.
- `integrator_convergence`: the reference integrators themselves converge at their order (RK4 order between 3.8 and 4.2; Euler between 0.95 and 1.05), so the cross-check cannot pass with a broken reference.
- `auc_quadrature`: Simpson quadrature of C(t) against D/(V k).
- `superposition`: regimens, including absorption doses, equal the sum of time-shifted single doses; the result is independent of dose order and linear in dose.
- `invalid_input_refusal`: each invalid input class gives its status and value 0, in every function.
- `mutation_controls`: four mutants (the source's threshold logic, the naive difference of exponentials, a naive t_max and a single-dose time clamp). Each paired check must pass on the core and fail on its mutant. The source's logic reproduces the defective 3.4657 mg/L.
- `no_engine_includes`: the core includes only standard headers, with a negative control.
- `plugin_reuses_core`: the plugin contains no copy of the core and no exponential of its own, includes the core source exactly once, calls every core entry point, and its build rules carry the include paths and the export mapping.

The plugin's automation tests (`Kinetics.OneCompartment.IvBolus`, `OralAbsorption`, `ContinuityNearEqualRates` and `AdapterCoreParity`) check the adapter against hand-derived values and against direct core calls, including the status mapping. They are compiled by the `BuildPlugin` run, but nothing here runs them. Run them yourself in the editor (Session Frontend, Automation tab, filter `Kinetics.OneCompartment`).

## Known limitations

- Windows x64 only; the core is portable C++17, but other platforms are not verified.
- The plugin's automation tests compile in the verified build but are not run by it; they need the editor.
- The model is linear one-compartment kinetics only: no saturable elimination, no lag time, no bioavailability factor and no multi-compartment distribution.
- This sample directory's full path must be at most 118 characters long, because of the engine's 260-character limit (the verified build used 113). The wrapper reports the predicted length.
- `BuildPlugin` leaves its own logs under the user's application-data directory, outside the sample.

## Provenance and authorship

- **Classification:**
  - 7 files are `sanitised-adaptation`: the core header and source, `core/tests/analytic_checks.cpp`, both module build rules, `KineticsLibrary.h` and `OneCompartmentTests.cpp`.
  - The remaining files are `new`.
  - None is `extracted-verbatim`.

  See [`provenance.json`](provenance.json).
- **Origin.** The adapted files come from a plugin of a private ApotheCode Unreal Engine 5 project (`unreal-game-project`). The model was moved out of the engine into a standard C++17 core and changed to double precision. Product-specific identifiers were renamed. A per-compound parameter registry, a concentration-to-effect normaliser and the surrounding pipeline's provider interface were dropped. Product references were removed.
- **Defects found in the source:** four, recorded in the manifest as `P11-D01` to `P11-D04`, all fixed here with regression checks.
- **Published techniques acknowledged:** the Bateman function (H. Bateman, 1910); the classical fourth-order Runge-Kutta method; Simpson's rule. No third-party source text is included.
- **AI assistance.** This code was developed with AI assistance, and it is not presented as hand-written.
  - **Source code.** It was developed with AI coding assistants at the owner's direction. The per-file proportion is not stated here.
  - **Adaptation work.** The port and every modification recorded in the manifest were made with Claude Code at the owner's direction.
  - **Files classified `new`.** They were written for this repository by Claude Code at the owner's direction. The engine boilerplate (module implementations, plugin descriptor) is freshly written.
  - **Reviews.** The disclosure, licence and code reviews were carried out by Claude Code agents. Publication follows the owner's review and approval of the exact release.

## Build and test

Pinned toolchain:
- CMake 3.31.4;
- Visual Studio 2022 17.14 with MSVC 19.44, including the C++ Clang tools (ClangCL platform toolset);
- LLVM 19.1.7 (clang-cl), in the default `Program Files\LLVM` location;
- Python 3.14 or 3.12, for the plugin wrapper;
- Unreal Engine 5.6 (verified with 5.6.1), for the plugin build only.

Core (from this directory):

```sh
cmake -S core --preset msvc     && cmake --build build/msvc --config Release     && ctest --test-dir build/msvc -C Release --no-tests=error
cmake -S core --preset clang-cl && cmake --build build/clang-cl --config Release && ctest --test-dir build/clang-cl -C Release --no-tests=error
```

Expected marker: `100% tests passed, 0 tests failed out of 13` from each run.

Plugin:

```sh
py -3 -I plugin/build_plugin.py --self-test
py -3 -I plugin/build_plugin.py [--engine-root <UE_5.6 directory>]
```

The wrapper finds the engine through `--engine-root`, the `KINETICS_UE_ROOT` environment variable or the default Epic Games install location. It runs `RunUAT BuildPlugin -TargetPlatforms=Win64 -Rocket` into `build/ue`. Before it starts RunUAT, it places itself in a Windows job object that kills every process in the job when the job's last handle closes. Only the wrapper holds that handle, so RunUAT, the build tool and the compilers end whenever the wrapper exits, even if the wrapper alone is hard-killed. A wall-clock deadline, or any abnormal exit from the read loop, also kills the tree explicitly. For the caller's stall rule, the wrapper prints `UPLUGIN-PROGRESS:` lines only when the build advances: a new build tool invocation, a new action batch, a higher action number, an invocation's end, or one of the wrapper's own stages. Warnings and repeated lines do not count. It requires the log's success lines, both editor DLLs and the game-target objects of the core, and checks the build output against a 1 GiB budget. The self-test needs no engine. It checks staging, log judging and progress detection. A negative control confirms that a growing log of warnings and repeated lines is not progress. It also checks that the deadline and an exception both end a real child and grandchild, and that a hard kill of a job member ends its grandchild. A control without the job shows that the grandchild would otherwise survive. Expected markers: `BUILD-PLUGIN-SELFTEST: OK` and `UPLUGIN-BUILD: OK`. The verified build took under a minute and wrote about 21 MiB.

`node scripts/verify-all.mjs --only 11-ue5-pharmacokinetics-plugin` from the repository root runs every declared step in [`sample.json`](sample.json). The plugin build step requires the `unreal-engine` capability. On a machine without Unreal Engine 5 it is reported as skipped, and the sample as partial.

## Third-party notices and legal limitations

- No third-party code is included, and no third-party dependency is installed. Unreal Engine is not included; building the plugin needs a licensed engine installation, under Epic Games' own terms.
- The core is engine-independent and contains no engine source, header, type or macro. The `no_engine_includes` test enforces this. The plugin's engine-facing files contain only freshly written code that uses the engine's public APIs.
- The adapted files derive from a private ApotheCode project whose own licensing is separate and is not affected by this sample. This sample releases only the generic kinetics model and its adapter under the evaluation licence, with product-specific code and parameters removed. It does not grant rights in, or describe, any other product.
- The licence is the ApotheCode Evaluation Licence v1.0 (see the repository `LICENSE`). It has not been professionally reviewed.
- Copyright may not subsist in AI-generated portions of the code.
