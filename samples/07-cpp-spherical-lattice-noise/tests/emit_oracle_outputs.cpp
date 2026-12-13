// @provenance new

// Writes the outputs that the Python differential oracle (tests/oracle) recomputes.
//
//   emit_oracle_outputs <output.json>
//
// Inputs are a fixed, seeded coordinate set that includes both poles and the seam.
// 64-bit integers are written as decimal strings (JSON numbers cannot hold them
// exactly); doubles are written with 17 significant digits, which round-trips.

#include "lattice_noise/hash.hpp"
#include "lattice_noise/sphere_noise.hpp"
#include "lattice_noise/torus_noise.hpp"

#include <cinttypes>
#include <cstdint>
#include <cstdio>
#include <fstream>
#include <string>

#ifndef LATTICE_NOISE_TOOLCHAIN_ID
#define LATTICE_NOISE_TOOLCHAIN_ID "unknown-toolchain"
#endif

using namespace lattice_noise;

namespace
{
    constexpr double kTwoPi = 6.28318530717958647692;

    std::string num(double d)
    {
        char buf[64];
        std::snprintf(buf, sizeof buf, "%.17g", d);
        return buf;
    }

    std::string u64(std::uint64_t v)
    {
        char buf[32];
        std::snprintf(buf, sizeof buf, "\"%" PRIu64 "\"", v);
        return buf;
    }

    std::string i64(std::int64_t v)
    {
        char buf[32];
        std::snprintf(buf, sizeof buf, "%" PRId64, v);
        return buf;
    }
}

int main(int argc, char** argv)
{
    if (argc != 2)
    {
        std::fprintf(stderr, "usage: emit_oracle_outputs <output.json>\n");
        return 2;
    }
    std::ofstream out(argv[1], std::ios::binary | std::ios::trunc);
    if (!out)
    {
        std::fprintf(stderr, "cannot open %s for writing\n", argv[1]);
        return 1;
    }

    const std::uint64_t seeds[] = { 1ull, 0xC0FFEE01ull, 0x6A09E667F3BCC91Full };
    const std::int32_t periods[] = { 1, 6 };
    const std::int32_t octave_counts[] = { 1, 5 };
    const double vs[] = { 0.0, 1.0 / 256.0, 0.125, 0.3, 0.5, 0.71, 0.875, 255.0 / 256.0, 1.0 };
    const std::int64_t coords[] = { -9007199254740993LL, -7, -1, 0, 1, 3, 1000003 };
    const double gain = 0.5;

    std::size_t n_int = 0, n_float = 0;
    out << "{\n  \"schema\": \"apothecode.lattice-noise.oracle-outputs/1\",\n";
    out << "  \"toolchain\": \"" << LATTICE_NOISE_TOOLCHAIN_ID << "\",\n";
    out << "  \"integer\": [\n";
    bool first = true;
    auto sep = [&]() { out << (first ? "    " : ",\n    "); first = false; };
    for (std::uint64_t seed : seeds)
    {
        sep();
        out << "{\"fn\": \"splitmix64\", \"x\": " << u64(seed) << ", \"out\": " << u64(splitmix64(seed)) << "}";
        sep();
        out << "{\"fn\": \"hash_combine64\", \"a\": " << u64(seed) << ", \"b\": " << u64(~seed) << ", \"out\": " << u64(hash_combine64(seed, ~seed)) << "}";
        n_int += 2;
        for (std::int64_t x : coords)
        {
            sep();
            out << "{\"fn\": \"lattice_hash3\", \"seed\": " << u64(seed) << ", \"ix\": " << i64(x) << ", \"iy\": " << i64(-x)
                << ", \"iz\": " << i64(x / 3) << ", \"out\": " << u64(lattice_hash3(seed, x, -x, x / 3)) << "}";
            sep();
            out << "{\"fn\": \"lattice_hash2\", \"seed\": " << u64(seed) << ", \"ix\": " << i64(x) << ", \"iy\": " << i64(x + 5)
                << ", \"out\": " << u64(lattice_hash2(seed, x, x + 5)) << "}";
            n_int += 2;
        }
    }
    out << "\n  ],\n  \"float\": [\n";
    first = true;
    for (std::uint64_t seed : seeds)
    {
        for (std::int32_t period : periods)
        {
            for (std::int32_t octaves : octave_counts)
            {
                for (int iu = 0; iu <= 16; ++iu)
                {
                    const double u = static_cast<double>(iu) / 16.0;
                    for (double v : vs)
                    {
                        const SphereDir p = sphere_from_uv(u, v);
                        const double freq = static_cast<double>(period) / kTwoPi;
                        const SphereDir w = warp_sphere(p, 0.2, period, octaves, gain, seed);
                        sep();
                        out << "{\"u\": " << num(u) << ", \"v\": " << num(v) << ", \"period\": " << period << ", \"octaves\": " << octaves
                            << ", \"gain\": " << num(gain) << ", \"seed\": " << u64(seed)
                            << ", \"x\": " << num(p.x) << ", \"y\": " << num(p.y) << ", \"z\": " << num(p.z)
                            << ", \"value3\": " << num(value3(p, freq, seed))
                            << ", \"fbm\": " << num(fbm_sphere(p, period, octaves, gain, seed))
                            << ", \"ridged\": " << num(ridged_sphere(p, period, octaves, gain, seed))
                            << ", \"warp_amp\": " << num(0.2)
                            << ", \"warp\": [" << num(w.x) << ", " << num(w.y) << ", " << num(w.z) << "]}";
                        ++n_float;
                    }
                }
            }
        }
    }
    out << "\n  ]\n}\n";
    out.close();
    if (!out)
    {
        std::fprintf(stderr, "write to %s failed\n", argv[1]);
        return 1;
    }
    std::printf("EMIT-ORACLE-OUTPUTS: wrote %zu integer and %zu float samples to %s\n", n_int, n_float, argv[1]);
    return 0;
}
