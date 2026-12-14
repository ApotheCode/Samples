// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-09-15, M-09-16

// Synthetic test cases shared by the CPU tests and the GPU parity harness.
//
// Every field, velocity and mask is generated from a seeded integer generator (no library
// RNG), so the cases are identical on every platform and compiler. No external data is read.

#pragma once

#include "tracer_stencil/reference.hpp"

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

namespace tracer_stencil_test
{
    using tracer_stencil::Problem;

    // GPU-vs-CPU tolerance per step: about 45 ulp(1.0). See tolerance_for().
    constexpr double kTolStep = 1e-14;

    struct Case
    {
        Problem p;
        // Optional closed-form check of a final field T (from either implementation).
        // Returns false with a reason when the property does not hold; sets why either way.
        std::function<bool(const Case&, const std::vector<double>& T, std::string& why)> closed_form;
    };

    // Deterministic generator (Knuth's MMIX LCG constants), uniform in [0,1).
    struct Lcg
    {
        std::uint64_t s;
        explicit Lcg(std::uint64_t seed) : s(seed * 6364136223846793005ULL + 1442695040888963407ULL) {}
        double next()
        {
            s = s * 6364136223846793005ULL + 1442695040888963407ULL;
            return static_cast<double>(s >> 11) * (1.0 / 9007199254740992.0);
        }
    };

    // The neutral test parameters for a width x height grid.
    tracer_stencil::StencilParams test_params(int width, int height);

    // All synthetic cases, in a fixed order. include_large adds the large-grid case.
    std::vector<Case> build_cases(bool include_large);

    // GPU-vs-CPU bound for a case: kTolStep * steps * G, with G the measured perturbation growth.
    double tolerance_for(const Problem& p, double growth);

    // Number of coastal cells (for reporting).
    std::size_t coastal_cells(const Problem& p);
}
