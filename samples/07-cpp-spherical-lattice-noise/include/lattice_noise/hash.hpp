// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-07-01, M-07-02, M-07-03, M-07-04

// Portable, bit-deterministic 64-bit hashing used by the lattice noise.
//
// Both functions are pure integer arithmetic on std::uint64_t (unsigned, so every
// overflow wraps modulo 2^64 by definition), and their results are therefore
// identical on every conforming C++17 compiler and platform.

#pragma once

#include <cstdint>

namespace lattice_noise
{
    /**
     * SplitMix64 finaliser. Bijective 64-bit mix used for seed derivation.
     *
     * Adds the golden-ratio increment 0x9E3779B97F4A7C15 and applies the 30/27/31
     * shift-multiply mix, so splitmix64(x) equals the first output of the SplitMix64
     * reference generator (Steele, Lea and Flood, 2014; constants as in Sebastiano
     * Vigna's public-domain reference implementation) when its state is set to x.
     * The test splitmix64_reference_vectors checks this against reference output.
     */
    std::uint64_t splitmix64(std::uint64_t x);

    /**
     * Combines two 64-bit values with SplitMix64 avalanche. Order-sensitive:
     * hash_combine64(a, b) != hash_combine64(b, a) in general.
     */
    std::uint64_t hash_combine64(std::uint64_t a, std::uint64_t b);
}
