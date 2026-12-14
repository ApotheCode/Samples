// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-09-20, M-09-21, M-09-22, M-09-23, M-09-24, M-09-25, M-09-26

// GPU correctness and reproducibility harness for the kernels of stencil_kernels.cuh, run
// through the same launch sequence (advance_step) that a production driver would use.
//
// For every synthetic case (tests/cases.cpp) it checks:
//   (a) every value finite and in [0,1];
//   (b) land cells unchanged and never accumulated; the mask unchanged;
//   (c) no write outside the grid: every device buffer has a guard row before and after the
//       grid, poisoned (NaN for the fields, "ocean" for the mask), and the guards must be
//       intact afterwards. A read outside the grid pulls a NaN into the result, which (a) catches;
//   (d) agreement with the serial CPU reference within kTolStep * steps * G (below);
//   (e) BITWISE equality across repeats with the default launch configuration, and across
//       five launch configurations (block shapes);
//   (f) the case's closed-form property, where it has one.
//
// Tolerance (GPU vs CPU only). nvcc contracts a*b+c into fused multiply-adds by default
// (--fmad=true, kept here), and the CUDA and host cos() may differ by a few ulp, so the two
// implementations differ by rounding only. Values are normalised to [0,1], and one step
// performs fewer than 40 dependent floating-point operations per cell, so the per-step
// discrepancy is bounded by about 45 ulp(1.0) = 1e-14 (kTolStep). The scheme is not
// contractive everywhere: centred advection amplifies grid-scale modes where the Courant
// number is appreciable, until diffusion or the clamp acts, so a rounding difference made at
// one step can grow. The growth is MEASURED, not assumed: the serial reference is rerun
// from the initial field perturbed by +-1 ulp per ocean cell, and G is the observed growth
// of that perturbation over the case's steps. The bound is kTolStep * steps * G.
// Every GPU-vs-GPU comparison (repeats, launch configurations) is BITWISE, with no tolerance.
//
// Usage:
//   gpu_parity_tests [--repeats N] [--only CASE] [--no-large] [--no-scratch-init]
//   gpu_parity_tests --list
//   gpu_parity_tests --sanitizer-canary oob|uninit|race
// --no-scratch-init leaves the scratch buffer's interior uninitialised, as a production
// driver would, for compute-sanitizer initcheck. The canaries commit one deliberate error
// each, for tests/run_gpu_suite.py to prove that the sanitizer tools are live.
// Exit code: 0 all cases passed, 1 a case failed, 2 usage error, 3 CUDA error.

#include "cases.hpp"
#include "tracer_stencil/stencil_kernels.cuh"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <string>
#include <vector>

// The mutation round appends a definition of this macro to each mutant copy of the kernel
// header; the harness reports it, so the runner can confirm which header was compiled.
#ifndef TRACER_STENCIL_KERNEL_VARIANT
#define TRACER_STENCIL_KERNEL_VARIANT "reference"
#endif

#define CK(call)                                                                                          \
    do {                                                                                                  \
        cudaError_t e_ = (call);                                                                          \
        if (e_ != cudaSuccess) {                                                                          \
            std::fprintf(stderr, "CUDA error %s at line %d\n", cudaGetErrorString(e_), __LINE__);         \
            std::exit(3);                                                                                 \
        }                                                                                                 \
    } while (0)

using namespace tracer_stencil_test;
using tracer_stencil::Problem;

static bool g_init_scratch = true;
static const double kInf = std::numeric_limits<double>::infinity();

//------------------------------------------------------------
// GPU run through the launch sequence, with guard rows
//------------------------------------------------------------
struct GpuOut
{
    std::vector<double> T, acc;
    std::vector<unsigned char> mask_after;
    std::size_t guard_violations = 0;
};

static std::size_t count_bad_guard_bytes(const unsigned char* dev, std::size_t bytes, unsigned char expect)
{
    std::vector<unsigned char> h(bytes);
    CK(cudaMemcpy(h.data(), dev, bytes, cudaMemcpyDeviceToHost));
    return static_cast<std::size_t>(std::count_if(h.begin(), h.end(), [&](unsigned char b) { return b != expect; }));
}

static GpuOut gpu_run(const Problem& c, dim3 block)
{
    const std::size_t N = static_cast<std::size_t>(c.width) * c.height;
    const std::size_t P = static_cast<std::size_t>(c.width);  // one guard row before and after the grid
    const std::size_t total = N + 2 * P, B = N * sizeof(double), GB = P * sizeof(double);
    double* base[5] = {};  // field, scratch, accumulator, u, v
    unsigned char* mask_base = nullptr;
    for (double*& b : base) CK(cudaMalloc(&b, total * sizeof(double)));
    CK(cudaMalloc(&mask_base, total));
    // Poison: 0xFF bytes are a NaN double; mask guards claim "ocean" so that a read past the grid uses a NaN.
    for (int k = 0; k < 5; ++k)
    {
        if (k == 1 && !g_init_scratch)
        {
            CK(cudaMemset(base[1], 0xFF, GB));
            CK(cudaMemset(base[1] + P + N, 0xFF, GB));
        }
        else CK(cudaMemset(base[k], 0xFF, total * sizeof(double)));
    }
    CK(cudaMemset(mask_base, 1, total));
    double* d_field = base[0] + P;
    double* d_tmp = base[1] + P;
    double* d_acc = base[2] + P;
    double* d_u = base[3] + P;
    double* d_v = base[4] + P;
    unsigned char* d_mask = mask_base + P;
    CK(cudaMemcpy(d_field, c.field.data(), B, cudaMemcpyHostToDevice));
    CK(cudaMemset(d_acc, 0, B));
    CK(cudaMemcpy(d_u, c.u.data(), B, cudaMemcpyHostToDevice));
    CK(cudaMemcpy(d_v, c.v.data(), B, cudaMemcpyHostToDevice));
    CK(cudaMemcpy(d_mask, c.mask.data(), N, cudaMemcpyHostToDevice));

    const dim3 grid((c.width + block.x - 1) / block.x, (c.height + block.y - 1) / block.y);
    for (int s = 0; s < c.steps; ++s)
    {
        tracer_stencil::advance_step(d_field, d_tmp, d_u, d_v, d_mask, c.params, c.width, c.height, grid, block);
        tracer_stencil::accumulate_kernel<<<grid, block>>>(d_field, d_acc, d_mask, c.width, c.height);
    }
    CK(cudaGetLastError());
    CK(cudaDeviceSynchronize());

    GpuOut o;
    o.T.resize(N);
    o.acc.resize(N);
    o.mask_after.resize(N);
    CK(cudaMemcpy(o.T.data(), d_field, B, cudaMemcpyDeviceToHost));
    CK(cudaMemcpy(o.acc.data(), d_acc, B, cudaMemcpyDeviceToHost));
    CK(cudaMemcpy(o.mask_after.data(), d_mask, N, cudaMemcpyDeviceToHost));
    for (double* b : base)
    {
        o.guard_violations += count_bad_guard_bytes(reinterpret_cast<unsigned char*>(b), GB, 0xFF);
        o.guard_violations += count_bad_guard_bytes(reinterpret_cast<unsigned char*>(b + P + N), GB, 0xFF);
    }
    o.guard_violations += count_bad_guard_bytes(mask_base, P, 1);
    o.guard_violations += count_bad_guard_bytes(mask_base + P + N, P, 1);
    for (double* b : base) CK(cudaFree(b));
    CK(cudaFree(mask_base));
    return o;
}

//------------------------------------------------------------
// Sanitizer canaries: each commits one deliberate error that its tool must report.
//------------------------------------------------------------
__global__ void canary_oob_read(const double* p, double* out, int n)
{
    out[threadIdx.x] = p[n + threadIdx.x];  // reads past the end of p
}

__global__ void canary_uninit_read(const double* p, double* out)
{
    out[threadIdx.x] = 2.0 * p[threadIdx.x];  // p was never written
}

__global__ void canary_shared_race(int* out)
{
    volatile __shared__ int s;
    s = static_cast<int>(threadIdx.x);  // every thread writes the same shared word, no barrier
    out[threadIdx.x] = s;               // and reads it back: hazards between the two warps
}

static int run_canary(const std::string& kind)
{
    const int n = 256;
    if (kind == "oob" || kind == "uninit")
    {
        double *p = nullptr, *out = nullptr;
        CK(cudaMalloc(&p, n * sizeof(double)));
        CK(cudaMalloc(&out, 32 * sizeof(double)));
        CK(cudaMemset(out, 0, 32 * sizeof(double)));
        if (kind == "oob")
        {
            CK(cudaMemset(p, 0, n * sizeof(double)));
            canary_oob_read<<<1, 32>>>(p, out, n);
        }
        else canary_uninit_read<<<1, 32>>>(p, out);
        CK(cudaGetLastError());
        CK(cudaDeviceSynchronize());
        CK(cudaFree(p));
        CK(cudaFree(out));
    }
    else if (kind == "race")
    {
        int* out = nullptr;
        CK(cudaMalloc(&out, 64 * sizeof(int)));
        canary_shared_race<<<1, 64>>>(out);
        CK(cudaGetLastError());
        CK(cudaDeviceSynchronize());
        CK(cudaFree(out));
    }
    else
    {
        std::fprintf(stderr, "unknown canary %s\n", kind.c_str());
        return 2;
    }
    std::printf("canary %s executed\n", kind.c_str());
    return 0;
}

//------------------------------------------------------------
// Driver
//------------------------------------------------------------
static std::string sci(double v)
{
    char b[32];
    std::snprintf(b, sizeof b, "%.3e", v);
    return b;
}

// A JSON number, or the string "non-finite" (JSON has no infinity or NaN).
static std::string jnum(double v) { return std::isfinite(v) ? sci(v) : std::string("\"non-finite\""); }

static std::string json_escape(const std::string& s)
{
    std::string o;
    for (char ch : s) o += (ch == '"' || ch == '\\') ? std::string("\\") + ch : std::string(1, ch);
    return o;
}

int main(int argc, char** argv)
{
    std::string only, canary;
    int repeats = 10;
    bool include_large = true, list = false;
    for (int i = 1; i < argc; ++i)
    {
        const std::string a = argv[i];
        if (a == "--repeats" && i + 1 < argc) repeats = std::atoi(argv[++i]);
        else if (a == "--only" && i + 1 < argc) only = argv[++i];
        else if (a == "--sanitizer-canary" && i + 1 < argc) canary = argv[++i];
        else if (a == "--no-scratch-init") g_init_scratch = false;
        else if (a == "--no-large") include_large = false;
        else if (a == "--list") list = true;
        else
        {
            std::fprintf(stderr, "unknown argument %s\n", a.c_str());
            return 2;
        }
    }
    if (repeats < 2)
    {
        std::fprintf(stderr, "--repeats must be at least 2\n");
        return 2;
    }
    const std::vector<Case> cases = build_cases(include_large);
    if (list)
    {
        for (const Case& c : cases) std::printf("%s %d %d\n", c.p.name.c_str(), c.p.width, c.p.height);
        return 0;
    }
    int devices = 0;
    CK(cudaGetDeviceCount(&devices));
    if (devices < 1)
    {
        std::fprintf(stderr, "no CUDA device\n");
        return 3;
    }
    if (!canary.empty()) return run_canary(canary);

    const dim3 configs[] = {dim3(16, 16), dim3(8, 8), dim3(32, 8), dim3(32, 32), dim3(128, 2)};  // [0] = default
    constexpr int kConfigs = static_cast<int>(sizeof(configs) / sizeof(configs[0]));
    int failures = 0, ran = 0;
    std::printf("{\"suite\":\"gpu_parity\",\"kernel_variant\":\"%s\",\"repeats\":%d,\"results\":[\n", TRACER_STENCIL_KERNEL_VARIANT, repeats);
    for (const Case& kc : cases)
    {
        const Problem& c = kc.p;
        if (!only.empty() && c.name != only) continue;
        ++ran;
        std::vector<double> refT, refAcc;
        tracer_stencil::reference_run(c, refT, refAcc);
        std::vector<std::string> fails;
        std::string notes;

        const GpuOut first = gpu_run(c, configs[0]);
        // (a), (b), (c)
        std::size_t bad = 0, land_moved = 0;
        for (std::size_t i = 0; i < first.T.size(); ++i)
        {
            if (!std::isfinite(first.T[i]) || first.T[i] < 0 || first.T[i] > 1 || !std::isfinite(first.acc[i])) ++bad;
            if (c.mask[i] == 0 && (std::memcmp(&first.T[i], &c.field[i], 8) != 0 || first.acc[i] != 0.0)) ++land_moved;
        }
        if (bad) fails.push_back("non-finite or out-of-range values: " + std::to_string(bad));
        if (land_moved) fails.push_back("land cells modified: " + std::to_string(land_moved));
        if (first.mask_after != c.mask) fails.push_back("mask modified");
        if (first.guard_violations) fails.push_back("guard rows overwritten: " + std::to_string(first.guard_violations) + " bytes");
        // (d)
        double dT = 0, dA = 0;
        std::size_t worst = 0;
        for (std::size_t i = 0; i < refT.size(); ++i)
        {
            const double e = std::fabs(first.T[i] - refT[i]);
            if (e > dT || std::isnan(e)) { dT = std::isnan(e) ? kInf : e; worst = i; }
            const double ea = std::fabs(first.acc[i] - refAcc[i]) / c.steps;
            dA = std::isnan(ea) ? kInf : std::max(dA, ea);
        }
        const double growth = tracer_stencil::perturbation_growth(c, refT);
        const double tol = tolerance_for(c, growth);
        if (!(dT <= tol))
            fails.push_back("GPU vs serial reference max|dT| " + sci(dT) + " > " + sci(tol) + " at cell " + std::to_string(worst));
        if (!(dA <= tol)) fails.push_back("GPU vs serial reference time-mean max|d| " + sci(dA) + " > " + sci(tol));
        // (e)
        int rep_mismatch = 0, cfg_mismatch = 0;
        std::size_t max_cells_diff = 0;
        auto cmp = [&](const GpuOut& o) {
            std::size_t n = 0;
            for (std::size_t i = 0; i < o.T.size(); ++i)
                n += (std::memcmp(&o.T[i], &first.T[i], 8) != 0) || (std::memcmp(&o.acc[i], &first.acc[i], 8) != 0);
            return n;
        };
        const int reps = static_cast<std::size_t>(c.width) * c.height > 1000000 ? std::max(2, repeats / 2) : repeats;
        for (int r = 1; r < reps; ++r)
        {
            const std::size_t n = cmp(gpu_run(c, configs[0]));
            if (n) { ++rep_mismatch; max_cells_diff = std::max(max_cells_diff, n); }
        }
        for (int k = 1; k < kConfigs; ++k)
        {
            const std::size_t n = cmp(gpu_run(c, configs[k]));
            if (n) { ++cfg_mismatch; max_cells_diff = std::max(max_cells_diff, n); }
        }
        if (rep_mismatch) fails.push_back("repeats not bitwise identical: " + std::to_string(rep_mismatch) + " of " + std::to_string(reps - 1));
        if (cfg_mismatch) fails.push_back("launch configurations not bitwise identical: " + std::to_string(cfg_mismatch) + " of " + std::to_string(kConfigs - 1));
        // (f)
        if (kc.closed_form)
        {
            std::string why;
            if (!kc.closed_form(kc, first.T, why)) fails.push_back("closed-form check failed: " + why);
            else notes = why;
        }

        failures += !fails.empty();
        std::printf("%s{\"case\":\"%s\",\"grid\":[%d,%d],\"steps\":%d,\"coastal_cells\":%zu,\"pass\":%s,\"max_abs_vs_reference\":%s,"
                    "\"time_mean_max_abs_vs_reference\":%s,\"perturbation_growth\":%.3e,\"tolerance\":%.3e,\"repeats\":%d,\"launch_configs\":%d,"
                    "\"repeat_mismatches\":%d,\"config_mismatches\":%d,\"max_cells_differing\":%zu,\"note\":\"%s\",\"failures\":[",
                    ran > 1 ? "," : "", c.name.c_str(), c.width, c.height, c.steps, coastal_cells(c), fails.empty() ? "true" : "false", jnum(dT).c_str(), jnum(dA).c_str(),
                    growth, tol, reps, kConfigs, rep_mismatch, cfg_mismatch, max_cells_diff, json_escape(notes).c_str());
        for (std::size_t i = 0; i < fails.size(); ++i) std::printf("%s\"%s\"", i ? "," : "", json_escape(fails[i]).c_str());
        std::printf("]}\n");
        std::fflush(stdout);
    }
    std::printf("],\"cases\":%d,\"failed\":%d}\n", ran, failures);
    if (ran == 0)
    {
        std::fprintf(stderr, "no case selected\n");
        return 2;
    }
    std::fprintf(stderr, "=== GPU parity (%s): %s (%d cases, %d failed) ===\n", TRACER_STENCIL_KERNEL_VARIANT, failures ? "FAIL" : "PASS", ran, failures);
    return failures ? 1 : 0;
}
