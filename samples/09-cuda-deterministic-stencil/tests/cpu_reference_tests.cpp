// @provenance new
//
// CPU-only tests of the serial reference. They need no GPU and no CUDA toolkit, so they run
// on any machine. CTest runs one test per invocation:
//
//   cpu_reference_tests closed_forms | variant_controls | blend_order | fma_bound | growth
//
//   closed_forms      the reference satisfies every case's closed-form property, stays in [0,1]
//                     and never changes a land cell
//   variant_controls  the test-only variant with no fault is bit-identical to the reference, and
//                     every fault makes at least one closed-form check fail (the checks can fail)
//   blend_order       the simultaneous blend is independent of traversal order; an in-place
//                     sequential blend is not (the reason the kernel uses two buffers)
//   fma_bound         emulated nvcc contraction stays within the GPU-vs-CPU tolerance, and a
//                     1 ppm coefficient error and a 1e-9 weight error exceed it
//   growth            the measured perturbation growth G is finite, >= 1, exactly 1 for one step

#include "cases.hpp"
#include "reference_variant.hpp"
#include "test_support.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

using namespace tracer_stencil_test;
using tracer_stencil::Problem;

namespace
{
    bool bitwise_equal(const std::vector<double>& a, const std::vector<double>& b)
    {
        return a.size() == b.size() && (a.empty() || std::memcmp(a.data(), b.data(), a.size() * sizeof(double)) == 0);
    }

    double max_abs_diff(const std::vector<double>& a, const std::vector<double>& b)
    {
        double m = 0;
        for (std::size_t i = 0; i < a.size(); ++i) m = std::max(m, std::fabs(a[i] - b[i]));
        return m;
    }

    const Case* find(const std::vector<Case>& cs, const char* name)
    {
        for (const Case& c : cs)
            if (c.p.name == name) return &c;
        return nullptr;
    }

    int test_closed_forms()
    {
        Checker k("closed_forms");
        for (const Case& c : build_cases(true))
        {
            std::vector<double> T, acc;
            tracer_stencil::reference_run(c.p, T, acc);
            std::size_t bad = 0, land_moved = 0;
            for (std::size_t i = 0; i < T.size(); ++i)
            {
                if (!std::isfinite(T[i]) || T[i] < 0.0 || T[i] > 1.0 || !std::isfinite(acc[i])) ++bad;
                if (c.p.mask[i] == 0 && (std::memcmp(&T[i], &c.p.field[i], sizeof(double)) != 0 || acc[i] != 0.0)) ++land_moved;
            }
            k.check(bad == 0, "%s: %zu non-finite or out-of-range values", c.p.name.c_str(), bad);
            k.check(land_moved == 0, "%s: %zu land cells changed or accumulated", c.p.name.c_str(), land_moved);
            if (c.closed_form)
            {
                std::string why;
                const bool ok = c.closed_form(c, T, why);
                k.check(ok, "%s: closed form (%s)", c.p.name.c_str(), why.c_str());
            }
        }
        return k.finish();
    }

    int test_variant_controls()
    {
        Checker k("variant_controls");
        const std::vector<Case> cs = build_cases(false);
        // 1. With no fault the variant is the reference, bit for bit.
        for (const Case& c : cs)
        {
            std::vector<double> T, acc, vT, vAcc;
            tracer_stencil::reference_run(c.p, T, acc);
            variant_run(c.p, Variant{}, vT, vAcc);
            k.check(bitwise_equal(T, vT) && bitwise_equal(acc, vAcc), "%s: fault-free variant bit-identical to the reference", c.p.name.c_str());
        }
        // 2. Each fault must make the closed-form check of the case built to detect it fail. (The
        //    isolated_cells expectation is the regression check for a closed form that asserted only
        //    finiteness and so could not fail.)
        struct Control { const char* name; Variant v; const char* expected; };
        std::vector<Control> controls;
        { Variant v; v.advection_sign_flipped = true; controls.push_back({"advection sign flipped", v, "known_gradient"}); }
        { Variant v; v.seam_not_periodic = true; controls.push_back({"longitude seam not periodic", v, "longitude_seam"}); }
        { Variant v; v.blend_omitted = true; controls.push_back({"coastal blend omitted", v, "isolated_cells"}); }
        { Variant v; v.diffusion_cap_removed = true; controls.push_back({"polar diffusion cap removed", v, "known_gradient"}); }
        { Variant v; v.clamp_removed = true; controls.push_back({"[0,1] clamp removed", v, "sharp_front"}); }
        for (const Control& ctl : controls)
        {
            std::string caught;
            bool expected_caught = false;
            for (const Case& c : cs)
            {
                if (!c.closed_form) continue;
                std::vector<double> T, acc;
                variant_run(c.p, ctl.v, T, acc);
                std::string why;
                if (!c.closed_form(c, T, why))
                {
                    caught += (caught.empty() ? "" : ", ") + c.p.name;
                    expected_caught = expected_caught || c.p.name == ctl.expected;
                }
            }
            k.check(expected_caught, "control '%s' rejected by %s (rejected by: %s)", ctl.name, ctl.expected,
                    caught.empty() ? "(none)" : caught.c_str());
        }
        return k.finish();
    }

    // In-place sequential blend in the given traversal order (forward or reverse), test-only.
    void sequential_blend(const Problem& p, bool reverse, std::vector<double>& f)
    {
        const int W = p.width, H = p.height;
        const double w = p.params.coast_self_weight;
        const long long N = static_cast<long long>(W) * H;
        for (long long n = 0; n < N; ++n)
        {
            const long long i = reverse ? N - 1 - n : n;
            const int x = static_cast<int>(i % W), y = static_cast<int>(i / W);
            if (!tracer_stencil::is_coastal(p.mask, W, H, x, y)) continue;
            double s = 0;
            int cnt = 0;
            const int nb[4][2] = {{(x + 1) % W, y}, {(x - 1 + W) % W, y}, {x, y - 1}, {x, y + 1}};
            for (const auto& q : nb)
            {
                if (q[1] < 0 || q[1] >= H) continue;
                const std::size_t j = static_cast<std::size_t>(q[1]) * W + q[0];
                if (p.mask[j] == 1) { s += f[j]; ++cnt; }
            }
            if (cnt > 0) f[static_cast<std::size_t>(i)] = w * f[static_cast<std::size_t>(i)] + (1.0 - w) * (s / cnt);
        }
    }

    // Simultaneous blend evaluated in reverse traversal order, test-only.
    void jacobi_blend_reverse(const Problem& p, const std::vector<double>& in, std::vector<double>& out)
    {
        const int W = p.width, H = p.height;
        const double w = p.params.coast_self_weight;
        out = in;
        for (int y = H - 1; y >= 0; --y)
            for (int x = W - 1; x >= 0; --x)
            {
                if (!tracer_stencil::is_coastal(p.mask, W, H, x, y)) continue;
                double s = 0;
                int cnt = 0;
                const int nb[4][2] = {{(x + 1) % W, y}, {(x - 1 + W) % W, y}, {x, y - 1}, {x, y + 1}};
                for (const auto& q : nb)
                {
                    if (q[1] < 0 || q[1] >= H) continue;
                    const std::size_t j = static_cast<std::size_t>(q[1]) * W + q[0];
                    if (p.mask[j] == 1) { s += in[j]; ++cnt; }
                }
                const std::size_t i = static_cast<std::size_t>(y) * W + x;
                if (cnt > 0) out[i] = w * in[i] + (1.0 - w) * (s / cnt);
            }
    }

    int test_blend_order()
    {
        Checker k("blend_order");
        const std::vector<Case> cs = build_cases(false);
        for (const char* name : {"narrow_passages", "complex_coastline", "mixed_neighbourhoods", "isolated_cells"})
        {
            const Case* c = find(cs, name);
            if (!k.check(c != nullptr, "case %s exists", name)) continue;
            std::vector<double> a, jac, jacRev;
            tracer_stencil::reference_advect(c->p, c->p.field, a);
            tracer_stencil::reference_blend(c->p.mask, c->p.width, c->p.height, c->p.params.coast_self_weight, a, jac);
            jacobi_blend_reverse(c->p, a, jacRev);
            k.check(bitwise_equal(jac, jacRev), "%s: simultaneous blend identical in forward and reverse order", name);
            std::vector<double> gsF = a, gsR = a;
            sequential_blend(c->p, false, gsF);
            sequential_blend(c->p, true, gsR);
            std::size_t orderDiff = 0, vsJacobi = 0;
            for (std::size_t i = 0; i < a.size(); ++i)
            {
                orderDiff += std::memcmp(&gsF[i], &gsR[i], sizeof(double)) != 0;
                vsJacobi += std::memcmp(&gsF[i], &jac[i], sizeof(double)) != 0;
            }
            k.check(orderDiff > 0, "%s: in-place sequential blend depends on traversal order (%zu of %zu coastal cells differ)", name,
                    orderDiff, coastal_cells(c->p));
            k.check(vsJacobi > 0, "%s: in-place sequential blend differs from the simultaneous blend (%zu cells)", name, vsJacobi);
        }
        return k.finish();
    }

    int test_fma_bound()
    {
        Checker k("fma_bound");
        double worstRatio = 0;
        bool anyNonzero = false;
        std::string kappaCaught, weightCaught;
        for (const Case& c : build_cases(true))
        {
            std::vector<double> T, acc;
            tracer_stencil::reference_run(c.p, T, acc);
            const double G = tracer_stencil::perturbation_growth(c.p, T);
            const double tol = tolerance_for(c.p, G);
            Variant f;
            f.fma = true;
            std::vector<double> fT, fAcc;
            variant_run(c.p, f, fT, fAcc);
            const double d = max_abs_diff(T, fT);
            const double dA = max_abs_diff(acc, fAcc) / c.p.steps;
            anyNonzero = anyNonzero || d > 0;
            worstRatio = std::max(worstRatio, d / tol);
            k.check(d <= tol && dA <= tol, "%s: contraction max|dT| %.3e, time-mean %.3e <= tolerance %.3e (G %.3f)", c.p.name.c_str(), d, dA,
                    tol, G);
            Variant kv;
            kv.kappa_scale = 1.0 + 1e-6;
            std::vector<double> kT, kAcc;
            variant_run(c.p, kv, kT, kAcc);
            if (max_abs_diff(T, kT) > tol) kappaCaught += (kappaCaught.empty() ? "" : ", ") + c.p.name;
            Variant wv;
            wv.weight_offset = 1e-9;
            std::vector<double> wT, wAcc;
            variant_run(c.p, wv, wT, wAcc);
            if (max_abs_diff(T, wT) > tol) weightCaught += (weightCaught.empty() ? "" : ", ") + c.p.name;
        }
        k.check(anyNonzero, "contraction changes the result somewhere (the tolerance is exercised, not idle)");
        k.note("largest contraction difference as a fraction of its tolerance: %.3f", worstRatio);
        k.check(!kappaCaught.empty(), "a 1 ppm diffusion-coefficient error exceeds the tolerance in: %s",
                kappaCaught.empty() ? "(none)" : kappaCaught.c_str());
        k.check(!weightCaught.empty(), "a 1e-9 blend-weight error exceeds the tolerance in: %s", weightCaught.empty() ? "(none)" : weightCaught.c_str());
        return k.finish();
    }

    int test_growth()
    {
        Checker k("growth");
        for (const Case& c : build_cases(true))
        {
            std::vector<double> T, acc;
            tracer_stencil::reference_run(c.p, T, acc);
            const double G = tracer_stencil::perturbation_growth(c.p, T);
            k.check(std::isfinite(G) && G >= 1.0, "%s: G = %.4f (steps %d)", c.p.name.c_str(), G, c.p.steps);
            if (c.p.steps == 1) k.check(G == 1.0, "%s: one step gives G = 1", c.p.name.c_str());
        }
        return k.finish();
    }
}

int main(int argc, char** argv)
{
    if (argc != 2)
    {
        std::fprintf(stderr, "usage: cpu_reference_tests closed_forms|variant_controls|blend_order|fma_bound|growth\n");
        return 2;
    }
    const std::string t = argv[1];
    if (t == "closed_forms") return test_closed_forms();
    if (t == "variant_controls") return test_variant_controls();
    if (t == "blend_order") return test_blend_order();
    if (t == "fma_bound") return test_fma_bound();
    if (t == "growth") return test_growth();
    std::fprintf(stderr, "unknown test %s\n", t.c_str());
    return 2;
}
