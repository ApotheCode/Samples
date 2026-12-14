// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-07-20, M-07-21, M-07-22, M-07-23, M-07-24, M-07-25, M-07-26, M-07-33, M-07-34, M-07-37

#include "lattice_noise/sphere_noise.hpp"
#include "lattice_noise/torus_noise.hpp" // smootherstep, shared so the easing is identical in both fields
#include "lattice_noise/hash.hpp"

#include <algorithm>
#include <cmath>

namespace lattice_noise
{
    namespace
    {
        // pi to full double precision. A pi rounded to single precision (3.1415927410125732)
        // is LARGER than pi, so (0.5 - v) * pi would pass +-90 degrees for v within about
        // 1.4e-8 of a pole and flip the point to longitude + 180 (P07-D04).
        constexpr double kPi = 3.14159265358979323846;
        constexpr double kTwoPi = 6.28318530717958647692;
        // A warp that cancels the position to within this length is treated as degenerate.
        constexpr double kDegenerateLength = 1e-8;

        inline double lerp(double a, double b, double t) { return a + (b - a) * t; }

        // PeriodX features around a great circle of arc length 2*pi => this many lattice
        // cells per unit length. Preserves the torus API's equatorial feature scale.
        inline double freq_from_period(std::int32_t period_x)
        {
            return static_cast<double>(std::max(1, period_x)) / kTwoPi;
        }

        SphereDir from_lat_lon_rad(double lat_rad, double lon_rad)
        {
            const double cos_lat = std::cos(lat_rad);
            SphereDir p;
            p.x = cos_lat * std::cos(lon_rad);
            p.y = cos_lat * std::sin(lon_rad);
            p.z = std::sin(lat_rad);
            return p;
        }
    }

    SphereDir sphere_from_uv(double u, double v)
    {
        // v is CLAMPED, never wrapped. Wrapping it is the torus defect: it identifies
        // row 0 with row H-1, which puts the two poles on top of each other at the same
        // longitude instead of the same hemisphere at longitude + 180 degrees.
        const double vc = std::clamp(v, 0.0, 1.0);
        // THE POLES ARE SNAPPED, and this is not cosmetic. cos(pi/2) evaluates to about
        // 6.1e-17 rather than 0, so without this every longitude at v = 0 would sample a
        // slightly DIFFERENT 3-D point, and "the pole has one value" would hold only to
        // floating-point noise instead of exactly.
        if (vc <= 0.0) { return SphereDir{ 0.0, 0.0, 1.0 }; }
        if (vc >= 1.0) { return SphereDir{ 0.0, 0.0, -1.0 }; }
        const double lat_rad = (0.5 - vc) * kPi; // v = 0 -> +pi/2 (north), v = 1 -> -pi/2 (south)
        const double lon_rad = u * kTwoPi;       // u wraps naturally: lon and lon + 2*pi are one point
        return from_lat_lon_rad(lat_rad, lon_rad);
    }

    SphereDir sphere_from_lat_lon(double latitude_deg, double longitude_frac)
    {
        const double lat = std::clamp(latitude_deg, -90.0, 90.0);
        if (lat >= 90.0) { return SphereDir{ 0.0, 0.0, 1.0 }; } // snapped, as in sphere_from_uv
        if (lat <= -90.0) { return SphereDir{ 0.0, 0.0, -1.0 }; }
        return from_lat_lon_rad(lat * (kPi / 180.0), longitude_frac * kTwoPi);
    }

    std::uint64_t lattice_hash3(std::uint64_t seed, std::int64_t ix, std::int64_t iy, std::int64_t iz)
    {
        // The same construction and constants as lattice_hash2, extended by one axis, so
        // the two fields share one determinism argument.
        std::uint64_t h = splitmix64(seed ^ 0x27D4EB2F165667C5ull);
        h = hash_combine64(h, static_cast<std::uint64_t>(ix) * 0x9E3779B97F4A7C15ull);
        h = hash_combine64(h, static_cast<std::uint64_t>(iy) * 0xC2B2AE3D27D4EB4Full);
        h = hash_combine64(h, static_cast<std::uint64_t>(iz) * 0x165667B19E3779F9ull);
        return splitmix64(h);
    }

    double hash_to_unit3(std::uint64_t seed, std::int64_t ix, std::int64_t iy, std::int64_t iz)
    {
        return static_cast<double>(lattice_hash3(seed, ix, iy, iz) >> 11) * (1.0 / 9007199254740992.0); // top 53 bits -> [0,1)
    }

    double value3(const SphereDir& p, double frequency, std::uint64_t seed)
    {
        // THE LATTICE IS OFFSET PER SEED, AND THIS IS A CORRECTNESS FIX, NOT A FLOURISH.
        //
        // The poles are (0, 0, +-1), so without an offset they land on EXACT integer x and
        // y at every frequency. Smootherstep has ZERO derivative at a cell boundary (the
        // derivative of 6t^5 - 15t^4 + 10t^3 is 30t^2(1-t)^2, which vanishes at t = 0 and
        // t = 1), so a neighbourhood pinned to a lattice corner is artificially flat, and
        // the field over-contracts at the poles. The isotropy gate's negative control removes
        // the offset and shows the effect: the polar-to-equatorial |df| ratio at matched
        // separations falls from about 0.77 to about 0.07, which the gate rejects.
        //
        // A per-seed offset puts the pole at a generic position inside a cell, and since
        // every octave uses a different seed, no octave shares the alignment.
        const double off_x = hash_to_unit3(seed, 0x5EEDF00D, 1, 0);
        const double off_y = hash_to_unit3(seed, 0x5EEDF00D, 2, 0);
        const double off_z = hash_to_unit3(seed, 0x5EEDF00D, 3, 0);
        const double fx = p.x * frequency + off_x;
        const double fy = p.y * frequency + off_y;
        const double fz = p.z * frequency + off_z;
        const std::int64_t ix0 = static_cast<std::int64_t>(std::floor(fx));
        const std::int64_t iy0 = static_cast<std::int64_t>(std::floor(fy));
        const std::int64_t iz0 = static_cast<std::int64_t>(std::floor(fz));
        const double tx = smootherstep(fx - static_cast<double>(ix0));
        const double ty = smootherstep(fy - static_cast<double>(iy0));
        const double tz = smootherstep(fz - static_cast<double>(iz0));

        // No wrapping: the lattice is infinite and the sphere lives inside it.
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

        // CONTRAST COMPENSATION, SO THAT MOVING FROM THE TORUS TO THE SPHERE CHANGES THE
        // TOPOLOGY AND NOTHING ELSE.
        //
        // A trilinear blend averages EIGHT lattice values where the torus field's bilinear
        // blend averages four, so without this the 3-D field would be systematically
        // flatter than the 2-D field it replaces: the same feature scale with less contrast.
        //
        // THE FACTOR IS DERIVED, NOT FITTED. For smootherstep-eased multilinear
        // interpolation the lattice weights along each axis are (1-s) and s, with
        // s = 6t^5 - 15t^4 + 10t^3 and t uniform, so each axis multiplies the variance by
        //
        //     c = E[(1-s)^2 + s^2] = 1 - 2E[s] + 2E[s^2] = 2E[s^2]   (because E[s] = 1/2 exactly)
        //     E[s^2] = 36/11 - 18 + 345/9 - 300/8 + 100/7 = 181/462
        //     c = 181/231
        //
        // Going from two axes to three multiplies the standard deviation by
        // sqrt(c^3 / c^2) = sqrt(c), so undoing it is a multiply by
        // sqrt(231/181) = 1.1297092962008641 (kTrilinearContrast).
        //
        // THE CORRECTION IS EXACT ONLY WHERE THE LATTICE FRACTIONS ARE UNIFORM, AND ON A
        // SPHERE THEY ARE NOT. A 2-D shell does not fill 3-D cells evenly, so at LOW
        // PeriodX, where the whole sphere spans about one cell, occupancy is skewed and the
        // compensation under-delivers. It is a large improvement there, not a complete one.
        //
        // RANGE. A single compensated octave can land outside [0,1] by at most
        // 0.5 * (kTrilinearContrast - 1), about 0.0649, because raw lies in [0,1]. fBm
        // averages several octaves, and the ridged transform SQUARES its result, so the
        // worst-case excursion becomes a small positive value at a valley floor, never a
        // sign flip. Clamping here instead would bite every octave and put atoms at 0 and 1.
        return 0.5 + (raw - 0.5) * kTrilinearContrast;
    }

    double fbm_sphere(const SphereDir& p, std::int32_t base_period_x, std::int32_t octaves, double gain, std::uint64_t seed)
    {
        octaves = std::clamp(octaves, 1, 12);
        gain = std::clamp(gain, 0.05, 1.0);
        double sum = 0.0, amp = 1.0, norm = 0.0;
        double freq = freq_from_period(base_period_x);
        for (std::int32_t o = 0; o < octaves; ++o)
        {
            sum += amp * value3(p, freq, seed + static_cast<std::uint64_t>(o) * 0x9E3779B97F4A7C15ull);
            norm += amp;
            amp *= gain;
            freq *= 2.0; // lacunarity 2, matching the torus field
        }
        return (norm > 0.0) ? (sum / norm) : 0.0;
    }

    double ridged_sphere(const SphereDir& p, std::int32_t base_period_x, std::int32_t octaves, double gain, std::uint64_t seed)
    {
        octaves = std::clamp(octaves, 1, 12);
        gain = std::clamp(gain, 0.05, 1.0);
        double sum = 0.0, amp = 1.0, norm = 0.0;
        double freq = freq_from_period(base_period_x);
        for (std::int32_t o = 0; o < octaves; ++o)
        {
            const double n = value3(p, freq, seed + static_cast<std::uint64_t>(o) * 0x9E3779B97F4A7C15ull);
            double r = 1.0 - std::abs(2.0 * n - 1.0);
            r = r * r;
            sum += amp * r;
            norm += amp;
            amp *= gain;
            freq *= 2.0;
        }
        return (norm > 0.0) ? (sum / norm) : 0.0;
    }

    SphereDir warp_sphere_aniso(const SphereDir& p, double amp_equatorial, double amp_axial,
        std::int32_t base_period_x, std::int32_t octaves, double gain, std::uint64_t seed)
    {
        // Three components, one per axis, each an fBm with its own derived seed. Displacing
        // the position and re-normalising keeps the result ON the sphere, so the warp is well
        // defined at every latitude, including the poles.
        //
        // THE COMPONENT SEEDS ARE HASHED, NOT OFFSET. Deriving them by ADDING the octave
        // stride 0x9E3779B97F4A7C15 would make component y's octave o draw the SAME seed as
        // component x's octave o + 1, so most octave seeds would be shared outright and
        // the components would correlate. Each component seed is instead SplitMix64 of the
        // seed XOR a distinct salt. SplitMix64 is a bijection, so the three component seeds
        // are always distinct, and by construction they are not one additive ladder. Two
        // octave seeds of different components coincide only if the difference of their
        // component seeds is a multiple k of the stride with |k| < 12, a chance 64-bit
        // coincidence.
        // This decorrelates the components by hashing. It does not establish that they are
        // statistically independent, and no test measures their correlation.
        const std::uint64_t seed_x = splitmix64(seed ^ 0x51D3A1F0B7C2E965ull);
        const std::uint64_t seed_y = splitmix64(seed ^ 0x2F8B4A6E13C7D059ull);
        const std::uint64_t seed_z = splitmix64(seed ^ 0x7A3E5C91D6482BF7ull);
        const double dx = fbm_sphere(p, base_period_x, octaves, gain, seed_x) - 0.5;
        const double dy = fbm_sphere(p, base_period_x, octaves, gain, seed_y) - 0.5;
        const double dz = fbm_sphere(p, base_period_x, octaves, gain, seed_z) - 0.5;

        // The anisotropy is about the polar axis, not about a local frame (see the header).
        SphereDir q;
        q.x = p.x + amp_equatorial * dx;
        q.y = p.y + amp_equatorial * dy;
        q.z = p.z + amp_axial * dz;
        const double len = std::sqrt(q.x * q.x + q.y * q.y + q.z * q.z);
        if (len <= kDegenerateLength) { return p; } // degenerate only if the warp cancels the position
        q.x /= len; q.y /= len; q.z /= len;
        return q;
    }

    SphereDir warp_sphere(const SphereDir& p, double amplitude, std::int32_t base_period_x,
        std::int32_t octaves, double gain, std::uint64_t seed)
    {
        // The isotropic case IS the anisotropic one with equal amplitudes. Delegating
        // rather than copying stops the two drifting apart.
        return warp_sphere_aniso(p, amplitude, amplitude, base_period_x, octaves, gain, seed);
    }

    SphereDir grad_sphere(const SphereDir& p, std::int32_t base_period_x, std::int32_t octaves,
        double gain, std::uint64_t seed, double epsilon)
    {
        const double e = std::max(epsilon, 1e-12);
        const double inv = 1.0 / (2.0 * e);
        // The probes leave the sphere on purpose: fbm_sphere and value3 never require
        // |p| == 1, so the AMBIENT field is sampled, which is what makes a central
        // difference an actual gradient.
        auto sample = [&](double ddx, double ddy, double ddz) -> double
        {
            const SphereDir q{ p.x + ddx, p.y + ddy, p.z + ddz };
            return fbm_sphere(q, base_period_x, octaves, gain, seed);
        };
        SphereDir g;
        g.x = (sample(e, 0.0, 0.0) - sample(-e, 0.0, 0.0)) * inv;
        g.y = (sample(0.0, e, 0.0) - sample(0.0, -e, 0.0)) * inv;
        g.z = (sample(0.0, 0.0, e) - sample(0.0, 0.0, -e)) * inv;

        // Project out the radial part: grad_S f = grad f - (grad f . p) p, for unit p.
        const double dot = g.x * p.x + g.y * p.y + g.z * p.z;
        g.x -= dot * p.x; g.y -= dot * p.y; g.z -= dot * p.z;
        return g;
    }

    SphereDir curl_warp_sphere(const SphereDir& p, double amount, std::int32_t base_period_x,
        std::int32_t octaves, double gain, std::uint64_t seed)
    {
        // The difference step is a quarter of the FINEST octave's cell, so the central
        // difference stays well inside one cell and still resolves the finest structure.
        octaves = std::clamp(octaves, 1, 12);
        const double fine_freq = freq_from_period(base_period_x) * std::ldexp(1.0, octaves - 1);
        const double e = 0.25 / std::max(fine_freq, 1e-9);

        const SphereDir g = grad_sphere(p, base_period_x, octaves, gain, seed, e);

        // T = p x grad_S f: the 90-degree rotation of the gradient WITHIN the tangent
        // plane. No local frame is constructed, so nothing is singular at the poles.
        const SphereDir t{
            p.y * g.z - p.z * g.y,
            p.z * g.x - p.x * g.z,
            p.x * g.y - p.y * g.x };

        SphereDir q{ p.x + amount * t.x, p.y + amount * t.y, p.z + amount * t.z };
        const double len = std::sqrt(q.x * q.x + q.y * q.y + q.z * q.z);
        if (len <= kDegenerateLength) { return p; }
        q.x /= len; q.y /= len; q.z /= len;
        return q;
    }

    double sphere_warp_amp_from_uv(double uv_amplitude)
    {
        // S = 2*pi*A; derivation in the header.
        return uv_amplitude * kTwoPi;
    }

    double sphere_curl_amp_from_uv(double uv_amount)
    {
        // S = 2*pi^2*C: one extra pi because a curl amount multiplies a per-unit-v
        // DERIVATIVE, and v spans pi radians of latitude.
        return uv_amount * kTwoPi * kPi;
    }
}
