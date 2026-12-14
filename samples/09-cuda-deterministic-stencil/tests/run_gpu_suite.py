# @provenance sanitised-adaptation
# @origin native-simulation-codebase
# @changes M-09-29, M-09-30, M-09-31, M-09-32, M-09-33
"""Mutation round and compute-sanitizer round for the GPU parity harness (standard library only).

Usage, from the sample directory (CPython 3.12 or later):
  python -I tests/run_gpu_suite.py mutate   [--repeats 3]
  python -I tests/run_gpu_suite.py sanitize [--build-dir build/cuda]

mutate
  Writes one COPY of include/tracer_stencil/stencil_kernels.cuh per mutant under
  build/mutant-sources/<id>/tracer_stencil/, each with one anchored edit and a line that
  names the mutant, then builds every mutant harness in one CMake build (preset
  cuda-mutants) and runs each. The real header is never written; its SHA-256 is checked
  before and after the round. Passes only when:
    - the identity copy (M00, no edit) PASSES, so the harness does not fail every build;
    - every other mutant is DETECTED (the harness exits 1 with failing cases);
    - each harness reports the mutant id it was built with (the shadow copy was compiled);
    - the in-place mutants (M01, M03) are detected by the bitwise launch-invariance checks
      (repeat or launch-configuration mismatches), not only by the comparison with the
      reference: the before/after demonstration that an in-place blend is not deterministic.

sanitize
  Runs compute-sanitizer memcheck (with --padding), initcheck (with the scratch buffer left uninitialised)
  and racecheck over every case of fewer than one million cells, with the built harness.
  Each tool must first REPORT its canary (a deliberate out-of-bounds read, uninitialised
  read or shared-memory race), so a clean run cannot be vacuous. racecheck inspects shared
  memory only; the kernels use none, so its clean result is expected and weak evidence.
  The global-memory race of an in-place blend is caught by the launch-invariance checks.

The CUDA toolkit is never located by a hard-coded path: compute-sanitizer is taken from
the TRACER_STENCIL_COMPUTE_SANITIZER environment variable, from PATH, from beside the nvcc
recorded in the build's CMakeCache.txt, or from CUDA_PATH, in that order.
Exit code 0 only when every required behaviour was observed.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path

SAMPLE = Path(__file__).resolve().parents[1]
HEADER = SAMPLE / "include" / "tracer_stencil" / "stencil_kernels.cuh"
MUTANT_SOURCES = SAMPLE / "build" / "mutant-sources"
MUTANT_BUILD = SAMPLE / "build" / "cuda-mutants"
LARGE_CELLS = 1_000_000


def sha256(path):
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def find_exe(build_dir, name):
    exe = name + (".exe" if os.name == "nt" else "")
    for sub in ("tests/Release", "tests", "Release", "."):
        p = Path(build_dir) / sub / exe
        if p.is_file():
            return p
    raise SystemExit(f"{exe} not found under {build_dir}; build the preset first")


def run_harness(exe, args, timeout=3600):
    t0 = time.time()
    r = subprocess.run([str(exe), *args], capture_output=True, text=True, timeout=timeout)
    try:
        doc = json.loads("".join(l for l in r.stdout.splitlines() if l.strip()))
    except json.JSONDecodeError:
        doc = {"unparsed_stdout": r.stdout[-4000:]}
    doc["exit_code"] = r.returncode
    doc["stderr_tail"] = r.stderr[-2000:]
    doc["seconds"] = round(time.time() - t0, 1)
    return doc


# ---------------------------------------------------------------------------------------------
# Mutants: anchored replacements; each anchor must occur exactly once in the real header.
# ---------------------------------------------------------------------------------------------
STEP_BLEND = "        coastal_blend_kernel<<<grid, block>>>(d_field, d_scratch, d_mask, params.coast_self_weight, width, height);\n"
STEP_SWAP2 = ("        std::swap(d_field, d_scratch);   // d_field = blended field (step n+1); "
              "d_scratch = advected field (no longer needed)\n")
INPLACE_KERNEL = """
    // The coastal blend written IN PLACE: one buffer, read and written by every thread.
    __global__ void coastal_blend_kernel_inplace(
        double* __restrict__ field,
        const unsigned char* __restrict__ mask,
        double self_weight,
        int width, int height)
    {
        int x = blockIdx.x * blockDim.x + threadIdx.x;
        int y = blockIdx.y * blockDim.y + threadIdx.y;

        if (x >= width || y >= height) return;

        int idx = y * width + x;

        if (mask[idx] == 1) {
            int xp = (x + 1) % width;
            int xm = (x - 1 + width) % width;

            bool land_adjacent = false;
            if (mask[y * width + xp] == 0) land_adjacent = true;
            if (mask[y * width + xm] == 0) land_adjacent = true;
            if (y > 0 && mask[(y - 1) * width + x] == 0) land_adjacent = true;
            if (y < height - 1 && mask[(y + 1) * width + x] == 0) land_adjacent = true;

            if (land_adjacent) {
                int count = 0;
                double sum = 0.0;

                if (mask[y * width + xp] == 1) { sum += field[y * width + xp]; count++; }
                if (mask[y * width + xm] == 1) { sum += field[y * width + xm]; count++; }
                if (y > 0 && mask[(y - 1) * width + x] == 1) { sum += field[(y - 1) * width + x]; count++; }
                if (y < height - 1 && mask[(y + 1) * width + x] == 1) { sum += field[(y + 1) * width + x]; count++; }

                if (count > 0) {
                    field[idx] = self_weight * field[idx] + (1.0 - self_weight) * (sum / count);
                }
            }
        }
    }

"""
STEP_COMMENT = "    //------------------------------------------------------------\n    // One integration step"

MUTANTS = {
    "M00_identity": {
        "what": "no edit (control: the shadow copy must pass)",
        "edits": []},
    "M01_inplace_blend_kernel": {
        "what": "the blend as an in-place kernel on one buffer (the data race the two-buffer design removes)",
        "edits": [(STEP_BLEND + STEP_SWAP2,
                   "        coastal_blend_kernel_inplace<<<grid, block>>>(d_field, d_mask, params.coast_self_weight, width, height);\n"),
                  (STEP_COMMENT, INPLACE_KERNEL + STEP_COMMENT)]},
    "M02_wrong_buffer_selection": {
        "what": "the blend reads the step-n state (scratch) instead of the advected field and writes over the advected field",
        "edits": [(STEP_BLEND,
                   "        coastal_blend_kernel<<<grid, block>>>(d_scratch, d_field, d_mask, params.coast_self_weight, width, height);\n")]},
    "M03_inplace_launch": {
        "what": "the two-buffer kernel launched in place (same buffer for input and output)",
        "edits": [(STEP_BLEND + STEP_SWAP2,
                   "        coastal_blend_kernel<<<grid, block>>>(d_field, d_field, d_mask, params.coast_self_weight, width, height);\n")]},
    "M04_blend_seam_not_periodic": {
        "what": "blend neighbours clamped at x = 0 and x = W-1 instead of wrapping across the longitude seam",
        "edits": [("            int xp = (x + 1) % width;\n            int xm = (x - 1 + width) % width;\n\n            bool land_adjacent",
                   "            int xp = min(x + 1, width - 1);\n            int xm = max(x - 1, 0);\n\n            bool land_adjacent")]},
    "M05_land_neighbour_averaged": {
        "what": "the eastern neighbour is averaged into the coastal mean even when it is land",
        "edits": [("                if (mask[y * width + xp] == 1) { sum += field_in[y * width + xp]; count++; }",
                   "                if (true) { sum += field_in[y * width + xp]; count++; }")]},
    "M06_coast_test_inverted": {
        "what": "an eastern OCEAN neighbour (instead of land) marks the cell as coastal",
        "edits": [("            if (mask[y * width + xp] == 0) land_adjacent = true;",
                   "            if (mask[y * width + xp] == 1) land_adjacent = true;")]},
    "M07_blend_omitted": {
        "what": "the coastal blend is not applied",
        "edits": [(STEP_BLEND + STEP_SWAP2, "")]},
    "M08_advection_sign": {
        "what": "advection term sign reversed (+u . grad T)",
        "edits": [("        double advection = -(u_curr * dTdx + v_curr * dTdy);",
                   "        double advection = (u_curr * dTdx + v_curr * dTdy);")]},
    "M09_meridional_orientation": {
        "what": "meridional derivative orientation reversed (rows y-1 and y+1 swapped)",
        "edits": [("        return (f[(y + 1) * width + x] - f[(y - 1) * width + x]) / (2.0 * dy);",
                   "        return (f[(y - 1) * width + x] - f[(y + 1) * width + x]) / (2.0 * dy);")]},
    "M10_blend_weights_swapped": {
        "what": "blend weights exchanged (1 - w own, w neighbours)",
        "edits": [("                    value = self_weight * field_in[idx] + (1.0 - self_weight) * (sum / count);",
                   "                    value = (1.0 - self_weight) * field_in[idx] + self_weight * (sum / count);")]},
    "M11_last_row_guard_removed": {
        "what": "the y < height-1 guard removed from the southern neighbour sum (reads past the last row)",
        "edits": [("                if (y < height - 1 && mask[(y + 1) * width + x] == 1) { sum += field_in[(y + 1) * width + x]; count++; }",
                   "                if (mask[(y + 1) * width + x] == 1) { sum += field_in[(y + 1) * width + x]; count++; }")]},
    "M12_first_row_derivative_guard_removed": {
        "what": "the pole-row guard removed from the meridional derivative (reads before the first row)",
        "edits": [("        if (y == 0 || y == height - 1) return 0.0;\n", "")]},
    "M13_polar_diffusion_cap_removed": {
        "what": "zonal diffusion uses kappa everywhere (no polar filter)",
        "edits": [("        double kappa_x = fmin(kappa, kDiffusionCap * dx * dx / dt);",
                   "        double kappa_x = kappa;")]},
    "M14_polar_advection_cap_removed": {
        "what": "the zonal advecting velocity is never capped",
        "edits": [("            u_curr = fmax(-u_max, fmin(u_max, u_curr));\n", "")]},
    "M15_clamp_removed": {
        "what": "the [0,1] clamp is removed",
        "edits": [("        field_out[idx] = fmax(0.0, fmin(1.0, t_new));", "        field_out[idx] = t_new;")]},
    "M16_advection_seam_not_periodic": {
        "what": "the zonal derivative clamps at x = 0 and x = W-1 instead of wrapping",
        "edits": [("    __device__ inline double ddx_centered(const double* __restrict__ f, int x, int y, int width, double dx)\n    {\n"
                   "        int xp = (x + 1) % width;\n        int xm = (x - 1 + width) % width;",
                   "    __device__ inline double ddx_centered(const double* __restrict__ f, int x, int y, int width, double dx)\n    {\n"
                   "        int xp = min(x + 1, width - 1);\n        int xm = max(x - 1, 0);")]},
    "M17_accumulate_land": {
        "what": "the time-mean accumulator also accumulates land cells",
        "edits": [("        if (mask[idx] == 1) {\n            accumulated[idx] += field[idx];",
                   "        if (mask[idx] <= 1) {\n            accumulated[idx] += field[idx];")]},
}
# Mutants that must be detected by the bitwise launch-invariance checks.
RACE_MUTANTS = ("M01_inplace_blend_kernel", "M03_inplace_launch")


def write_mutants(src):
    nl = "\r\n" if "\r\n" in src else "\n"  # anchors are written with "\n" line ends; follow the file
    for mid, spec in MUTANTS.items():
        text = src
        for old, new in spec["edits"]:
            old, new = old.replace("\n", nl), new.replace("\n", nl)
            n = text.count(old)
            if n != 1:
                raise SystemExit(f"{mid}: anchor occurs {n} times: {old[:90]!r}")
            text = text.replace(old, new)
        if spec["edits"] and text == src:
            raise SystemExit(f"{mid}: edits left the header unchanged")
        text += f'{nl}#define TRACER_STENCIL_KERNEL_VARIANT "{mid}"{nl}'
        d = MUTANT_SOURCES / mid / "tracer_stencil"
        d.mkdir(parents=True, exist_ok=True)
        (d / "stencil_kernels.cuh").write_bytes(text.encode("utf-8"))


def cmake(args, log):
    r = subprocess.run(["cmake", *args], cwd=SAMPLE, capture_output=True, text=True)
    log.write(r.stdout + r.stderr)
    if r.returncode != 0:
        tail = (r.stdout + r.stderr)[-3000:]
        raise SystemExit(f"cmake {' '.join(args)} failed ({r.returncode}):\n{tail}")


def mutate(a):
    before = sha256(HEADER)
    src = HEADER.read_bytes().decode("utf-8")
    write_mutants(src)
    MUTANT_BUILD.mkdir(parents=True, exist_ok=True)
    with open(MUTANT_BUILD / "mutation-build.log", "w", encoding="utf-8", errors="replace") as log:
        cmake(["--preset", "cuda-mutants"], log)
        targets = [f"gpu_parity_{m}" for m in MUTANTS]
        cmake(["--build", "--preset", "cuda-mutants", "--parallel", "--target", *targets], log)
    results, problems = {}, []
    for mid, spec in MUTANTS.items():
        exe = find_exe(MUTANT_BUILD, f"gpu_parity_{mid}")
        doc = run_harness(exe, ["--repeats", str(a.repeats)])
        cases = doc.get("results", [])
        failed = [r["case"] for r in cases if not r["pass"]]
        race_cases = [r["case"] for r in cases if r.get("repeat_mismatches", 0) or r.get("config_mismatches", 0)]
        variant = doc.get("kernel_variant")
        detected = doc["exit_code"] != 0
        rec = {"what": spec["what"], "exit_code": doc["exit_code"], "kernel_variant": variant, "detected": detected,
               "failed_cases": failed, "launch_variance_cases": race_cases, "seconds": doc["seconds"]}
        if variant != mid:
            problems.append(f"{mid}: harness reports kernel_variant {variant!r}; the shadow header was not compiled")
        if mid == "M00_identity":
            if doc["exit_code"] != 0:
                problems.append(f"{mid}: the unmodified copy failed (exit {doc['exit_code']}); the round proves nothing")
        elif doc["exit_code"] != 1 or not failed:
            problems.append(f"{mid}: not detected as a test failure (exit {doc['exit_code']}, failed cases {failed})")
        if mid in RACE_MUTANTS and not race_cases:
            problems.append(f"{mid}: not detected by the launch-invariance checks")
        results[mid] = rec
        print(f"{mid}: exit {doc['exit_code']}, failed {len(failed)}/{len(cases)} cases, "
              f"launch-variant in {race_cases or 'none'} ({doc['seconds']} s)", flush=True)
    after = sha256(HEADER)
    if before != after:
        problems.append("the real kernel header changed during the round")
    out = {"header_sha256_before": before, "header_sha256_after": after, "mutants": results, "problems": problems}
    (MUTANT_BUILD / "mutation-results.json").write_text(json.dumps(out, indent=1), encoding="utf-8")
    detected = sum(1 for m, r in results.items() if m != "M00_identity" and r["detected"])
    print(f"mutants detected: {detected} of {len(MUTANTS) - 1}; identity control "
          f"{'passed' if results['M00_identity']['exit_code'] == 0 else 'FAILED'}")
    for m in RACE_MUTANTS:
        print(f"{m} launch-invariance evidence: {results[m]['launch_variance_cases']}")
    if problems:
        for p in problems:
            print("PROBLEM:", p)
        print("mutation round: FAIL")
        return 1
    print("MUTATION-ROUND-" + "OK")
    return 0


# ---------------------------------------------------------------------------------------------
# compute-sanitizer
# ---------------------------------------------------------------------------------------------
def find_sanitizer(build_dir):
    names = ["compute-sanitizer.exe", "compute-sanitizer.bat"] if os.name == "nt" else ["compute-sanitizer"]
    env = os.environ.get("TRACER_STENCIL_COMPUTE_SANITIZER")
    if env and Path(env).is_file():
        return Path(env), "TRACER_STENCIL_COMPUTE_SANITIZER"
    w = shutil.which("compute-sanitizer")
    if w:
        return Path(w), "PATH"
    dirs = []
    cache = Path(build_dir) / "CMakeCache.txt"
    if cache.is_file():
        m = re.search(r"^CMAKE_CUDA_COMPILER:\w+=(.+)$", cache.read_text(encoding="utf-8", errors="replace"), re.M)
        if m:
            nvcc_dir = Path(m.group(1).strip()).parent
            dirs += [(nvcc_dir, "beside nvcc (CMakeCache.txt)"), (nvcc_dir.parent / "compute-sanitizer", "toolkit (CMakeCache.txt)")]
    if os.environ.get("CUDA_PATH"):
        root = Path(os.environ["CUDA_PATH"])
        dirs += [(root / "bin", "CUDA_PATH"), (root / "compute-sanitizer", "CUDA_PATH")]
    for d, how in dirs:
        for n in names:
            if (d / n).is_file():
                return d / n, how
    return None, None


def sanitizer_run(tool_path, tool, tool_args, exe, args, timeout=1800):
    cmd = [str(tool_path), "--tool", tool, *tool_args, "--error-exitcode", "9", str(exe), *args]
    r = subprocess.run(cmd, capture_output=True, text=True, timeout=timeout)
    text = r.stdout + r.stderr
    summary = [l.strip() for l in text.splitlines() if "ERROR SUMMARY" in l or "RACECHECK SUMMARY" in l]
    return r.returncode, (summary[-1] if summary else text[-300:].strip())


def sanitize(a):
    build_dir = (SAMPLE / a.build_dir).resolve()
    exe = find_exe(build_dir, "gpu_parity_tests")
    tool_path, how = find_sanitizer(build_dir)
    if tool_path is None:
        print("compute-sanitizer not found (TRACER_STENCIL_COMPUTE_SANITIZER, PATH, CMakeCache.txt, CUDA_PATH)")
        print("sanitizer round: FAIL")
        return 2
    print(f"compute-sanitizer: {tool_path.name} (found via {how})")
    listing = subprocess.run([str(exe), "--list"], capture_output=True, text=True, check=True).stdout.split("\n")
    cases = [l.split()[0] for l in listing if l.strip() and int(l.split()[1]) * int(l.split()[2]) < LARGE_CELLS]
    if len(cases) < 5:
        raise SystemExit(f"too few cases listed: {cases}")
    # tool: (its own options, canary, harness options). memcheck reports an access only outside every
    # allocation, and the CUDA allocator rounds allocations up, so a read just past the end of a buffer
    # lands in allocated memory; --padding adds an unallocated buffer after each allocation. (Without it,
    # the canary's read just past the end goes unreported, which is how this was found.)
    tools = {"memcheck": (["--padding", "4096"], "oob", []),
             "initcheck": ([], "uninit", ["--no-scratch-init"]),
             "racecheck": ([], "race", [])}
    out, problems = {}, []
    for tool, (tool_args, canary, extra) in tools.items():
        code, summary = sanitizer_run(tool_path, tool, tool_args, exe, ["--sanitizer-canary", canary])
        out[f"{tool}:canary-{canary}"] = {"exit_code": code, "summary": summary}
        print(f"{tool} canary {canary}: exit {code}; {summary}", flush=True)
        if code != 9:
            problems.append(f"{tool} did not report its canary ({canary}): exit {code}")
        for case in cases:
            code, summary = sanitizer_run(tool_path, tool, tool_args, exe, ["--repeats", "2", "--only", case, *extra])
            out[f"{tool}:{case}"] = {"exit_code": code, "summary": summary}
            print(f"{tool} {case}: exit {code}; {summary}", flush=True)
            if code != 0:
                problems.append(f"{tool} {case}: exit {code}")
    (build_dir / "sanitizer-results.json").write_text(json.dumps({"tool": str(tool_path.name), "results": out,
                                                                  "problems": problems}, indent=1), encoding="utf-8")
    print(f"sanitizer runs: {len(out)} ({len(tools)} canaries, {len(out) - len(tools)} case runs)")
    if problems:
        for p in problems:
            print("PROBLEM:", p)
        print("sanitizer round: FAIL")
        return 1
    print("SANITIZER-ROUND-" + "OK")
    return 0


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("cmd", choices=["mutate", "sanitize"])
    ap.add_argument("--repeats", type=int, default=3)
    ap.add_argument("--build-dir", default="build/cuda")
    a = ap.parse_args()
    if a.repeats < 2:
        ap.error("--repeats must be at least 2")
    return mutate(a) if a.cmd == "mutate" else sanitize(a)


if __name__ == "__main__":
    sys.exit(main())
