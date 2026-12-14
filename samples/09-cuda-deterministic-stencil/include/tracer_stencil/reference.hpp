// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-09-10, M-09-11

// Serial CPU reference for the stencil of stencil_kernels.cuh.
//
// It is an independent re-implementation of the documented scheme, written as plain loops
// over the grid, and it never includes the kernel header. Each step is:
//   1. forward-Euler centred advection-diffusion with the polar caps and the [0,1] clamp;
//   2. the coastal blend as a SIMULTANEOUS update of every coastal ocean cell from the
//      post-advection field.
// The simultaneous update is the only order-independent reading of "blend each coastal
// cell with its ocean neighbours"; a sequential (Gauss-Seidel) reading depends on the
// traversal order (tests/cpu_reference_tests.cpp demonstrates that).
//
// Build it without floating-point contraction (the CMake build passes /fp:precise on MSVC
// and -ffp-contract=off elsewhere), so every operation is rounded once, in program order.

#pragma once

#include "tracer_stencil/stencil_params.hpp"

#include <string>
#include <vector>

namespace tracer_stencil
{
    // One problem instance: grid, mask, initial field, velocities and parameters.
    struct Problem
    {
        std::string name;
        int width = 0;
        int height = 0;
        int steps = 1;
        std::vector<unsigned char> mask;  // 1 = ocean (active), 0 = land (fixed)
        std::vector<double> field;        // initial tracer, in [0,1]
        std::vector<double> u, v;         // zonal and meridional velocity (m/s)
        StencilParams params{};
    };

    // True when (x, y) is an ocean cell with at least one land 4-neighbour.
    bool is_coastal(const std::vector<unsigned char>& mask, int width, int height, int x, int y);

    // One advection-diffusion step: in -> out (out is resized).
    void reference_advect(const Problem& p, const std::vector<double>& in, std::vector<double>& out);

    // One simultaneous coastal blend: in -> out (out is resized; in and out must differ).
    void reference_blend(const std::vector<unsigned char>& mask, int width, int height, double self_weight,
                         const std::vector<double>& in, std::vector<double>& out);

    // p.steps full steps from p.field. field = final state; accumulated = sum over steps of the
    // state after each step, on ocean cells only (0 on land).
    void reference_run(const Problem& p, std::vector<double>& field, std::vector<double>& accumulated);

    // Observed growth of a rounding-size perturbation over p.steps steps: the run is repeated
    // from the initial field perturbed by +-1 ulp on every ocean cell (seeded, deterministic),
    // and G = max(1, max|dT| / max|perturbation|). Returns 1 for a single step.
    double perturbation_growth(const Problem& p, const std::vector<double>& reference_field);
}
