// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-07-05, M-07-06

#include "lattice_noise/hash.hpp"

namespace lattice_noise
{
    std::uint64_t splitmix64(std::uint64_t x)
    {
        x += 0x9E3779B97F4A7C15ull;
        x = (x ^ (x >> 30)) * 0xBF58476D1CE4E5B9ull;
        x = (x ^ (x >> 27)) * 0x94D049BB133111EBull;
        x = x ^ (x >> 31);
        return x;
    }

    std::uint64_t hash_combine64(std::uint64_t a, std::uint64_t b)
    {
        // Mix b into a with SplitMix64 avalanche; order-sensitive by construction.
        // The shape (seed ^ (h + golden + (seed << 6) + (seed >> 2))) is the widely
        // used hash-combine idiom, widened to 64 bits and wrapped in SplitMix64.
        return splitmix64(a ^ (splitmix64(b) + 0x9E3779B97F4A7C15ull + (a << 6) + (a >> 2)));
    }
}
