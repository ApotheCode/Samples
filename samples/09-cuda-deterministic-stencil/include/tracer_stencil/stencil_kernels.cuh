// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-09-04, M-09-05, M-09-06, M-09-07, M-09-08, M-09-09, M-09-36

// Device kernels and the per-step launch sequence of a passive-tracer advection-diffusion
// stencil on a periodic latitude-longitude grid.
//
// Grid convention. width x height cells, row-major (index y * width + x). Longitude is
// periodic: column width-1 neighbours column 0. Rows are not periodic: row y has latitude
// (y - height/2) * dlat, so row 0 lies exactly on the south pole (-90 degrees) and the
// last row at 90 degrees - dlat. There is no neighbour beyond the first and last rows.
// The tracer is normalised to [0,1]. mask[i] is 1 for an ocean (active) cell and 0 for
// land (inactive); land values are held fixed. Other mask values are not validated: the
// advection-diffusion kernel treats any non-zero value as ocean, while the blend and the
// accumulator treat only 1 as ocean and only 0 as land.
//
// The first and last rows. Their own meridional advection and diffusion terms are 0, but
// the stencils of rows 1 and height-2 read them, so they are one-way boundaries: they feed
// their neighbours and receive nothing back. The width cells of row 0 all lie on the south
// pole, but they are evolved as separate cells, by the zonal terms only. Nothing makes them
// one value, and nothing connects the grid across a pole.
//
// One step (advance_step) is two kernels:
//   1. advect_diffuse_kernel: forward-Euler centred advection-diffusion with the polar caps
//      of stencil_params.hpp and a [0,1] clamp. Reads field_in, writes field_out.
//   2. coastal_blend_kernel: every ocean cell with a land 4-neighbour takes
//      w * own + (1 - w) * mean(ocean 4-neighbours). Reads field_in, writes field_out.
//
// Determinism. The blend is a SIMULTANEOUS (Jacobi) update: every thread reads only the
// post-advection field and writes only the output field, so no thread reads a value
// another thread writes in the same launch. The result is therefore independent of the
// launch configuration and of the order in which the hardware schedules blocks and warps.
// An in-place blend (one buffer read and written by every thread) is a data race: a coastal
// cell whose ocean neighbour is itself coastal may read that neighbour before or after it
// is overwritten, depending on scheduling. The tests show that the in-place variant is not
// launch-invariant and that this one is bitwise launch-invariant.

#pragma once

#include "tracer_stencil/stencil_params.hpp"

#include <cuda_runtime.h>

#include <cmath>
#include <utility>

namespace tracer_stencil
{
    //------------------------------------------------------------
    // Spatial derivatives (centred differences)
    //------------------------------------------------------------
    __device__ inline double ddx_centered(const double* __restrict__ f, int x, int y, int width, double dx)
    {
        int xp = (x + 1) % width;
        int xm = (x - 1 + width) % width;
        return (f[y * width + xp] - f[y * width + xm]) / (2.0 * dx);
    }

    __device__ inline double ddy_centered(const double* __restrict__ f, int x, int y, int width, int height, double dy)
    {
        if (y == 0 || y == height - 1) return 0.0;
        return (f[(y + 1) * width + x] - f[(y - 1) * width + x]) / (2.0 * dy);
    }

    // kappa * laplacian(f), with the zonal coefficient capped in the polar band (kDiffusionCap).
    __device__ inline double diffusion_term(const double* __restrict__ f, int x, int y, int width, int height,
                                            double dx, double dy, double kappa, double dt)
    {
        int idx = y * width + x;
        int xp = (x + 1) % width;
        int xm = (x - 1 + width) % width;

        double d2dx2 = (f[y * width + xp] - 2.0 * f[idx] + f[y * width + xm]) / (dx * dx);

        double d2dy2 = 0.0;
        if (y > 0 && y < height - 1) {
            d2dy2 = (f[(y + 1) * width + x] - 2.0 * f[idx] + f[(y - 1) * width + x]) / (dy * dy);
        }

        double kappa_x = fmin(kappa, kDiffusionCap * dx * dx / dt);
        return kappa_x * d2dx2 + kappa * d2dy2;
    }

    //------------------------------------------------------------
    // Kernel: advection-diffusion step (reads field_in, writes field_out; separate buffers)
    //------------------------------------------------------------
    __global__ void advect_diffuse_kernel(
        const double* __restrict__ field_in,
        double* __restrict__ field_out,
        const double* __restrict__ u,
        const double* __restrict__ v,
        const unsigned char* __restrict__ mask,
        StencilParams params,
        int width, int height)
    {
        int x = blockIdx.x * blockDim.x + threadIdx.x;
        int y = blockIdx.y * blockDim.y + threadIdx.y;

        if (x >= width || y >= height) return;

        int idx = y * width + x;

        // Land cells: held fixed
        if (mask[idx] == 0) {
            field_out[idx] = field_in[idx];
            return;
        }

        double lat = (y - height / 2.0) * params.dlat;
        double dx = params.radius * cos(lat) * params.dlon;
        double dy = params.radius * params.dlat;

        double t_curr = field_in[idx];
        double u_curr = u[idx];
        double v_curr = v[idx];

        // Advection: -u . grad T (zonal velocity capped in the polar band)
        if (params.kappa * params.dt > kDiffusionCap * dx * dx) {
            double u_max = kAdvectionCap * dx / params.dt;
            u_curr = fmax(-u_max, fmin(u_max, u_curr));
        }
        double dTdx = ddx_centered(field_in, x, y, width, dx);
        double dTdy = ddy_centered(field_in, x, y, width, height, dy);
        double advection = -(u_curr * dTdx + v_curr * dTdy);

        // Diffusion: kappa * laplacian T
        double diffusion = diffusion_term(field_in, x, y, width, height, dx, dy, params.kappa, params.dt);

        // Forward Euler
        double t_new = t_curr + params.dt * (advection + diffusion);

        // Clamp to the valid range [0, 1]
        field_out[idx] = fmax(0.0, fmin(1.0, t_new));
    }

    //------------------------------------------------------------
    // Kernel: coastal blend (simultaneous update; reads field_in only, writes field_out only)
    //
    // An ocean cell with at least one land 4-neighbour (periodic in longitude, no neighbour
    // beyond the first and last rows) takes w * own + (1 - w) * mean of its OCEAN neighbours.
    // Ocean cells whose neighbours are all land, ocean cells away from the coast and land
    // cells are copied unchanged. field_in and field_out must be different buffers.
    //------------------------------------------------------------
    __global__ void coastal_blend_kernel(
        const double* __restrict__ field_in,
        double* __restrict__ field_out,
        const unsigned char* __restrict__ mask,
        double self_weight,
        int width, int height)
    {
        int x = blockIdx.x * blockDim.x + threadIdx.x;
        int y = blockIdx.y * blockDim.y + threadIdx.y;

        if (x >= width || y >= height) return;

        int idx = y * width + x;
        double value = field_in[idx];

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

                if (mask[y * width + xp] == 1) { sum += field_in[y * width + xp]; count++; }
                if (mask[y * width + xm] == 1) { sum += field_in[y * width + xm]; count++; }
                if (y > 0 && mask[(y - 1) * width + x] == 1) { sum += field_in[(y - 1) * width + x]; count++; }
                if (y < height - 1 && mask[(y + 1) * width + x] == 1) { sum += field_in[(y + 1) * width + x]; count++; }

                if (count > 0) {
                    value = self_weight * field_in[idx] + (1.0 - self_weight) * (sum / count);
                }
            }
        }
        field_out[idx] = value;
    }

    //------------------------------------------------------------
    // Kernel: time-mean accumulator (each thread touches only its own cell)
    //------------------------------------------------------------
    __global__ void accumulate_kernel(
        const double* __restrict__ field,
        double* __restrict__ accumulated,
        const unsigned char* __restrict__ mask,
        int width, int height)
    {
        int x = blockIdx.x * blockDim.x + threadIdx.x;
        int y = blockIdx.y * blockDim.y + threadIdx.y;

        if (x >= width || y >= height) return;

        int idx = y * width + x;

        if (mask[idx] == 1) {
            accumulated[idx] += field[idx];
        }
    }

    //------------------------------------------------------------
    // One integration step: advection-diffusion, then the coastal blend.
    // On entry d_field holds the state at step n; on exit it holds the state at step n+1.
    // d_scratch is a second buffer of the same size; its contents are undefined on entry and
    // on exit. All launches go to the default stream, so each kernel sees the complete
    // output of the previous one. The two pointers are swapped by reference.
    //
    // Error handling is the caller's. advance_step returns nothing, checks nothing and does
    // not synchronise; the launches are asynchronous. A caller must call cudaGetLastError()
    // for launch and configuration errors, and synchronise for errors raised while a kernel
    // runs. tests/gpu_parity_tests.cu does both once, after the last step of a run, so it
    // detects that some launch failed but not which one. No CUDA error is raised for a wrong
    // or non-finite value, or for an out-of-range access that stays inside an allocation.
    // The harness's comparison with the CPU reference (tolerance kTolStep * steps * G) and
    // its closed-form cases detect a wrong finite value; its finiteness check detects a
    // non-finite value; its guard rows and compute-sanitizer detect out-of-range accesses.
    // Not checked in advance: the int index y * width + x needs width * height <= 2^31 (an
    // overflow raises no error of its own), and the launch grid must fit the device's limits
    // (a launch that exceeds them fails, and cudaGetLastError() reports it).
    //------------------------------------------------------------
    inline void advance_step(double*& d_field, double*& d_scratch,
                             const double* d_u, const double* d_v, const unsigned char* d_mask,
                             const StencilParams& params, int width, int height, dim3 grid, dim3 block)
    {
        advect_diffuse_kernel<<<grid, block>>>(d_field, d_scratch, d_u, d_v, d_mask, params, width, height);
        std::swap(d_field, d_scratch);   // d_field = advected field; d_scratch = step-n state (no longer needed)
        coastal_blend_kernel<<<grid, block>>>(d_field, d_scratch, d_mask, params.coast_self_weight, width, height);
        std::swap(d_field, d_scratch);   // d_field = blended field (step n+1); d_scratch = advected field (no longer needed)
    }
}
