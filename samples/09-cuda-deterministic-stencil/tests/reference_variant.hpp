// @provenance new
//
// A test-only copy of the serial reference with switchable faults, used as negative
// controls by tests/cpu_reference_tests.cpp. With every switch off it must be bit-identical
// to the library reference (the variant_controls test checks that first), so each control
// differs from the library in the one switched behaviour alone.
//
// The fma switch is not a fault: it emulates the floating-point contraction that nvcc
// applies by default (--fmad=true), turning each a*b+c of the scheme into one fused
// multiply-add. It lets the CPU tests show that the GPU-vs-CPU tolerance covers
// contraction, without a GPU.

#pragma once

#include "tracer_stencil/reference.hpp"

#include <vector>

namespace tracer_stencil_test
{
    struct Variant
    {
        bool advection_sign_flipped = false;  // +u . grad T instead of -u . grad T
        bool seam_not_periodic = false;       // zonal neighbours clamped at x = 0 and x = W-1 (advection and blend)
        bool blend_omitted = false;           // the coastal blend is not applied
        bool diffusion_cap_removed = false;   // zonal diffusion uses kappa everywhere
        bool clamp_removed = false;           // no [0,1] clamp
        bool fma = false;                     // contraction as nvcc --fmad=true (not a fault)
        double kappa_scale = 1.0;             // multiplies kappa (a small coefficient error)
        double weight_offset = 0.0;           // added to the blend self-weight (a small coefficient error)
    };

    void variant_run(const tracer_stencil::Problem& p, const Variant& v, std::vector<double>& field, std::vector<double>& accumulated);
}
