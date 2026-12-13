// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-07-11, M-07-12, M-07-13, M-07-14

#include "lattice_noise/torus_noise.hpp"
#include "lattice_noise/hash.hpp"

#include <algorithm>
#include <cmath>

namespace lattice_noise
{
    std::uint64_t lattice_hash2(std::uint64_t seed, std::int64_t ix, std::int64_t iy)
    {
        std::uint64_t h = splitmix64(seed ^ 0x27D4EB2F165667C5ull);
        h = hash_combine64(h, static_cast<std::uint64_t>(ix) * 0x9E3779B97F4A7C15ull);
        h = hash_combine64(h, static_cast<std::uint64_t>(iy) * 0xC2B2AE3D27D4EB4Full);
        return splitmix64(h);
    }

    double hash_to_unit(std::uint64_t seed, std::int64_t ix, std::int64_t iy)
    {
        // Top 53 bits -> [0,1). Exact: every 53-bit integer is representable.
        return static_cast<double>(lattice_hash2(seed, ix, iy) >> 11) * (1.0 / 9007199254740992.0);
    }

    double smootherstep(double t)
    {
        if (t <= 0.0) { return 0.0; }
        if (t >= 1.0) { return 1.0; }
        return t * t * t * (t * (t * 6.0 - 15.0) + 10.0);
    }

    namespace
    {
        inline std::int64_t wrap_index(std::int64_t i, std::int64_t period)
        {
            if (period <= 0) { return 0; }
            const std::int64_t m = i % period;
            return (m < 0) ? (m + period) : m;
        }

        inline double lerp(double a, double b, double t) { return a + (b - a) * t; }
    }

    double value_periodic(double u, double v, std::int64_t period_x, std::int64_t period_y, std::uint64_t seed)
    {
        period_x = std::max<std::int64_t>(1, period_x);
        period_y = std::max<std::int64_t>(1, period_y);

        const double fx = u * static_cast<double>(period_x);
        const double fy = v * static_cast<double>(period_y);
        const std::int64_t ix0 = static_cast<std::int64_t>(std::floor(fx));
        const std::int64_t iy0 = static_cast<std::int64_t>(std::floor(fy));
        const double tx = fx - static_cast<double>(ix0);
        const double ty = fy - static_cast<double>(iy0);

        const std::int64_t wx0 = wrap_index(ix0, period_x);
        const std::int64_t wx1 = wrap_index(ix0 + 1, period_x);
        const std::int64_t wy0 = wrap_index(iy0, period_y);
        const std::int64_t wy1 = wrap_index(iy0 + 1, period_y);

        const double v00 = hash_to_unit(seed, wx0, wy0);
        const double v10 = hash_to_unit(seed, wx1, wy0);
        const double v01 = hash_to_unit(seed, wx0, wy1);
        const double v11 = hash_to_unit(seed, wx1, wy1);

        const double sx = smootherstep(tx);
        const double sy = smootherstep(ty);
        const double a = lerp(v00, v10, sx);
        const double b = lerp(v01, v11, sx);
        return lerp(a, b, sy);
    }

    double fbm_periodic(double u, double v, std::int32_t base_period_x, std::int32_t base_period_y,
        std::int32_t octaves, double gain, std::uint64_t seed)
    {
        octaves = std::clamp(octaves, 1, 12);
        gain = std::clamp(gain, 0.05, 1.0);
        double sum = 0.0, amp = 1.0, norm = 0.0;
        // 64-bit periods: doubling a 32-bit period once per octave overflows (undefined
        // behaviour) for large base periods.
        std::int64_t px = std::max<std::int64_t>(1, base_period_x);
        std::int64_t py = std::max<std::int64_t>(1, base_period_y);
        for (std::int32_t o = 0; o < octaves; ++o)
        {
            sum += amp * value_periodic(u, v, px, py, seed + static_cast<std::uint64_t>(o) * 0x9E3779B97F4A7C15ull);
            norm += amp;
            amp *= gain;
            px *= 2;
            py *= 2;
        }
        return (norm > 0.0) ? (sum / norm) : 0.0;
    }

    double ridged_periodic(double u, double v, std::int32_t base_period_x, std::int32_t base_period_y,
        std::int32_t octaves, double gain, std::uint64_t seed)
    {
        octaves = std::clamp(octaves, 1, 12);
        gain = std::clamp(gain, 0.05, 1.0);
        double sum = 0.0, amp = 1.0, norm = 0.0;
        std::int64_t px = std::max<std::int64_t>(1, base_period_x);
        std::int64_t py = std::max<std::int64_t>(1, base_period_y);
        for (std::int32_t o = 0; o < octaves; ++o)
        {
            const double n = value_periodic(u, v, px, py, seed + static_cast<std::uint64_t>(o) * 0x9E3779B97F4A7C15ull);
            double r = 1.0 - std::abs(2.0 * n - 1.0); // ridge
            r = r * r;                                 // sharpen crests
            sum += amp * r;
            norm += amp;
            amp *= gain;
            px *= 2;
            py *= 2;
        }
        return (norm > 0.0) ? (sum / norm) : 0.0;
    }
}
