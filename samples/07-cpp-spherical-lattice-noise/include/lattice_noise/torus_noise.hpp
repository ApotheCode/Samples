// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-07-07, M-07-08, M-07-09, M-07-10

// Periodic value noise on the unit torus [0,1)^2: the PREDECESSOR of the spherical
// field in sphere_noise.hpp, kept as the control arm of the tests.
//
// It is retained deliberately. The spherical gates measure this field beside the
// spherical one, so that each defect being fixed is shown to exist (non-vacuity):
// without it, the gates could not fail.
//
// Frequencies are an integer number of lattice cells across the full width
// (PeriodX), so every octave wraps exactly at the longitude seam. Inputs u and v
// are normalised coordinates in [0,1).
//
// KNOWN DEFECTS, measured by the tests, which is why this field must not be used
// as a field on a globe:
//   * It is periodic in V as well as U. Rows 0 and H-1 are 1/H apart in WRAPPED V,
//     i.e. lattice-adjacent, so the V period identifies the two poles: the polar
//     rows come out near-duplicates (test hemisphere_independence).
//   * It carries no latitude metric. The lattice phase advances by 1/W per cell
//     on every row, so polar cells are as decorrelated as equatorial ones although
//     they are cos(latitude) times closer together (tests metric, determinism).

#pragma once

#include <cstdint>

namespace lattice_noise
{
    /** Deterministic integer hash of a 2-D lattice cell (the bits behind hash_to_unit). */
    std::uint64_t lattice_hash2(std::uint64_t seed, std::int64_t ix, std::int64_t iy);

    /** Deterministic hash of a 2-D lattice cell -> uniform double in [0,1) (top 53 bits). */
    double hash_to_unit(std::uint64_t seed, std::int64_t ix, std::int64_t iy);

    /** Smootherstep C2 easing, 6t^5 - 15t^4 + 10t^3 (Perlin 2002), clamped to [0,1]. */
    double smootherstep(double t);

    /**
     * Value noise in [0,1], periodic in BOTH axes (period_x and period_y integer
     * lattice cells; values below 1 are treated as 1).
     */
    double value_periodic(double u, double v, std::int64_t period_x, std::int64_t period_y, std::uint64_t seed);

    /**
     * fBm in [0,1] over value_periodic. Lacunarity is fixed at 2 (each octave doubles
     * the period), so every octave stays an integer period. octaves is clamped to
     * [1,12] and gain to [0.05,1].
     */
    double fbm_periodic(double u, double v, std::int32_t base_period_x, std::int32_t base_period_y,
        std::int32_t octaves, double gain, std::uint64_t seed);

    /** Ridged multifractal in [0,1] over value_periodic: (1 - |2v - 1|)^2 per octave. */
    double ridged_periodic(double u, double v, std::int32_t base_period_x, std::int32_t base_period_y,
        std::int32_t octaves, double gain, std::uint64_t seed);
}
