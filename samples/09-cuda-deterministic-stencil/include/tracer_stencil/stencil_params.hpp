// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-09-01, M-09-02, M-09-03

// Parameters of one explicit step of passive-tracer advection-diffusion on a periodic
// latitude-longitude grid:
//
//     dT/dt = -u . grad T + kappa * laplacian T
//
// Shared by the CUDA kernels (stencil_kernels.cuh) and the serial CPU reference
// (reference.hpp). Plain data and two constants only, so the header compiles as C++17
// on the host and as CUDA C++17 on the device. It is deliberately separate from the
// kernel header: the mutation round edits copies of the kernel header only, so the
// reference never sees a mutant.

#pragma once

namespace tracer_stencil
{
    struct StencilParams
    {
        double kappa;              // diffusion coefficient (m^2/s)
        double dt;                 // time step (s)
        double radius;             // sphere radius (m)
        double dlon;               // longitude spacing (rad), 2*pi / width
        double dlat;               // latitude spacing (rad), pi / height
        double coast_self_weight;  // coastal blend: weight w of a cell's own value; its ocean neighbours' mean gets 1 - w
    };

    // Polar caps.
    //
    // The zonal spacing dx = radius * cos(lat) * dlon shrinks to metres near the poles, and
    // on row 0 (lat = -90 degrees exactly, see the grid convention in stencil_kernels.cuh)
    // to about 1e-11 m. Explicit diffusion is stable only while kappa * dt / dx^2 <= 0.5,
    // and the centred zonal advection fails the same way (u * dt / dx grows without bound).
    //
    // - Diffusion: the zonal coefficient is capped at kDiffusionCap * dx^2 / dt, so the
    //   zonal diffusion number r_x never exceeds 0.25 (a polar filter). The cap binds only
    //   where kappa * dt > kDiffusionCap * dx^2; elsewhere kappa is used unchanged.
    //   Meridional diffusion (dy constant) is never capped.
    // - Advection: only where the diffusion cap binds, the zonal advecting velocity is
    //   capped at kAdvectionCap * dx / dt. With r_x = 0.25 the explicit zonal step then
    //   meets C^2 <= 2 * r_x (C = 0.5), the usual stability condition for centred
    //   advection with explicit diffusion. Outside the band advection is unchanged.
    //
    // Without the caps a [0,1] clamp would hide the polar blow-up instead of preventing it.
    constexpr double kDiffusionCap = 0.25;
    constexpr double kAdvectionCap = 0.5;
}
