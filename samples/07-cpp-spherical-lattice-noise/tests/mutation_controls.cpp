// @provenance new

// Negative controls for the analytic gates: test-only variants of the library with
// ONE design decision removed. A gate whose property depends on that decision must
// reject the variant; if it did not, the gate could not detect the decision's loss.
//
// value3_variant rebuilds lattice_noise::value3 from the library's public pieces
// (hash_to_unit3, smootherstep and kTrilinearContrast), with the same arithmetic in the
// same order. With the per-seed lattice offset enabled it must equal value3 bit for
// bit, and the isotropy gate checks that before it uses the variant. The variant with
// the offset disabled therefore differs from the library in that one respect only.
//
// sphere_from_uv_single_precision_pi reproduces the latitude computation with a pi
// rounded to single precision, for the pole-overshoot regression check (P07-D04).

#include "test_support.hpp"

#include "lattice_noise/sphere_noise.hpp"
#include "lattice_noise/torus_noise.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>

namespace lattice_noise_test
{
    using namespace lattice_noise;

    namespace
    {
        constexpr double kPi = 3.14159265358979323846;
        constexpr double kTwoPi = 6.28318530717958647692;

        inline double lerp(double a, double b, double t) { return a + (b - a) * t; }
    }

    double value3_variant(const SphereDir& p, double frequency, std::uint64_t seed, bool lattice_offset)
    {
        const double off_x = lattice_offset ? hash_to_unit3(seed, 0x5EEDF00D, 1, 0) : 0.0;
        const double off_y = lattice_offset ? hash_to_unit3(seed, 0x5EEDF00D, 2, 0) : 0.0;
        const double off_z = lattice_offset ? hash_to_unit3(seed, 0x5EEDF00D, 3, 0) : 0.0;
        const double fx = p.x * frequency + off_x;
        const double fy = p.y * frequency + off_y;
        const double fz = p.z * frequency + off_z;
        const std::int64_t ix0 = static_cast<std::int64_t>(std::floor(fx));
        const std::int64_t iy0 = static_cast<std::int64_t>(std::floor(fy));
        const std::int64_t iz0 = static_cast<std::int64_t>(std::floor(fz));
        const double tx = smootherstep(fx - static_cast<double>(ix0));
        const double ty = smootherstep(fy - static_cast<double>(iy0));
        const double tz = smootherstep(fz - static_cast<double>(iz0));

        const double v000 = hash_to_unit3(seed, ix0,     iy0,     iz0);
        const double v100 = hash_to_unit3(seed, ix0 + 1, iy0,     iz0);
        const double v010 = hash_to_unit3(seed, ix0,     iy0 + 1, iz0);
        const double v110 = hash_to_unit3(seed, ix0 + 1, iy0 + 1, iz0);
        const double v001 = hash_to_unit3(seed, ix0,     iy0,     iz0 + 1);
        const double v101 = hash_to_unit3(seed, ix0 + 1, iy0,     iz0 + 1);
        const double v011 = hash_to_unit3(seed, ix0,     iy0 + 1, iz0 + 1);
        const double v111 = hash_to_unit3(seed, ix0 + 1, iy0 + 1, iz0 + 1);

        const double a00 = lerp(v000, v100, tx);
        const double a10 = lerp(v010, v110, tx);
        const double a01 = lerp(v001, v101, tx);
        const double a11 = lerp(v011, v111, tx);
        const double b0 = lerp(a00, a10, ty);
        const double b1 = lerp(a01, a11, ty);
        const double raw = lerp(b0, b1, tz);
        return 0.5 + (raw - 0.5) * kTrilinearContrast;
    }

    double fbm_sphere_variant(const SphereDir& p, std::int32_t base_period_x, std::int32_t octaves, double gain,
        std::uint64_t seed, bool lattice_offset)
    {
        octaves = std::clamp(octaves, 1, 12);
        gain = std::clamp(gain, 0.05, 1.0);
        double sum = 0.0, amp = 1.0, norm = 0.0;
        double freq = static_cast<double>(std::max(1, base_period_x)) / kTwoPi;
        for (std::int32_t o = 0; o < octaves; ++o)
        {
            sum += amp * value3_variant(p, freq, seed + static_cast<std::uint64_t>(o) * 0x9E3779B97F4A7C15ull, lattice_offset);
            norm += amp;
            amp *= gain;
            freq *= 2.0;
        }
        return (norm > 0.0) ? (sum / norm) : 0.0;
    }

    SphereDir sphere_from_uv_single_precision_pi(double u, double v)
    {
        const double vc = std::clamp(v, 0.0, 1.0);
        if (vc <= 0.0) { return SphereDir{ 0.0, 0.0, 1.0 }; }
        if (vc >= 1.0) { return SphereDir{ 0.0, 0.0, -1.0 }; }
        const double pi_single = static_cast<double>(static_cast<float>(kPi)); // 3.1415927410125732
        const double lat_rad = (0.5 - vc) * pi_single;
        const double lon_rad = u * kTwoPi;
        const double cos_lat = std::cos(lat_rad);
        return SphereDir{ cos_lat * std::cos(lon_rad), cos_lat * std::sin(lon_rad), std::sin(lat_rad) };
    }
}
