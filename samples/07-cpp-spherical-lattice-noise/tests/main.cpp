// @provenance new

// Test driver. CTest runs one test per invocation:
//
//   lattice_noise_tests <test-name> [data-file]
//
// and the golden generators, a dev step whose output is reviewed before commit:
//
//   lattice_noise_tests --print-integer-goldens
//   lattice_noise_tests --print-float-goldens
//
// Sanitizer builds also accept the canaries run by tests/sanitizer_canary.cmake:
//
//   lattice_noise_tests --sanitizer-canary asan|ubsan <n>

#include "test_support.hpp"

#include <climits>
#include <cstdio>
#include <cstdlib>
#include <cstring>

using namespace lattice_noise_test;

#ifdef LATTICE_NOISE_SANITIZER_CANARIES
namespace lattice_noise_test
{
    // Deliberate defects that an active sanitizer must stop. n comes from the command
    // line, so the compiler cannot fold the defect away. Returning normally means the
    // sanitizer did NOT catch the defect, and sanitizer_canary.cmake then fails.
    int sanitizer_canary(const char* kind, int argc, char** argv)
    {
        const int n = argc >= 4 ? std::atoi(argv[3]) : 1;
        if (std::strcmp(kind, "asan") == 0)
        {
            char* buf = new char[8];
            std::memset(buf, 0, 8);
            const volatile char read = buf[7 + n]; // heap buffer overflow for n >= 1
            delete[] buf;
            std::printf("canary asan: read %d, so the sanitizer did not stop the overflow\n", static_cast<int>(read));
            return 0;
        }
        if (std::strcmp(kind, "ubsan") == 0)
        {
            const volatile int big = INT_MAX;
            const int sum = big + n; // signed integer overflow for n >= 1
            std::printf("canary ubsan: sum %d, so the sanitizer did not stop the overflow\n", sum);
            return 0;
        }
        std::fprintf(stderr, "unknown canary '%s'\n", kind);
        return 2;
    }
}
#endif

int main(int argc, char** argv)
{
    if (argc < 2)
    {
        std::fprintf(stderr, "usage: lattice_noise_tests <test-name> [data-file] | --print-integer-goldens | --print-float-goldens\n");
        return 2;
    }
    const char* name = argv[1];
    const char* data = argc >= 3 ? argv[2] : nullptr;

    if (std::strcmp(name, "--print-integer-goldens") == 0) { return print_integer_goldens(); }
    if (std::strcmp(name, "--print-float-goldens") == 0) { return print_float_goldens(); }
#ifdef LATTICE_NOISE_SANITIZER_CANARIES
    if (std::strcmp(name, "--sanitizer-canary") == 0 && data) { return sanitizer_canary(data, argc, argv); }
#endif

    Checker c(name);
    if (std::strcmp(name, "hemisphere_independence") == 0) { gate_hemisphere_independence(c); }
    else if (std::strcmp(name, "metric") == 0) { gate_metric(c); }
    else if (std::strcmp(name, "pole_and_seam") == 0) { gate_pole_and_seam(c); }
    else if (std::strcmp(name, "isotropy") == 0) { gate_isotropy(c); }
    else if (std::strcmp(name, "determinism") == 0) { gate_determinism(c); }
    else if (data && std::strcmp(name, "splitmix64_reference_vectors") == 0) { check_splitmix64_vectors(c, data); }
    else if (data && std::strcmp(name, "integer_lattice_goldens") == 0) { check_integer_goldens(c, data); }
    else if (data && std::strcmp(name, "float_goldens") == 0) { check_float_goldens(c, data); }
    else
    {
        std::fprintf(stderr, "unknown test '%s' (or its data file argument is missing)\n", name);
        return 2;
    }
    return c.finish();
}
