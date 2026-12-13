// @provenance new

// A minimal check harness for the CTest executables. Each test function receives a
// Checker, records every assertion with its message, and returns. A test passes
// only when at least one check ran and none failed (a test with zero checks fails,
// so an emptied test cannot pass vacuously).

#pragma once

#include "lattice_noise/sphere_noise.hpp"

#include <cstdarg>
#include <cstdint>
#include <cstdio>

namespace lattice_noise_test
{
    class Checker
    {
    public:
        explicit Checker(const char* name) : name_(name) {}

        /** Records one assertion. The message is a printf format. */
        void check(bool ok, const char* format, ...)
        {
            ++checks_;
            if (!ok) { ++failures_; }
            std::printf("  [%s] ", ok ? "ok  " : "FAIL");
            std::va_list args;
            va_start(args, format);
            std::vprintf(format, args);
            va_end(args);
            std::printf("\n");
        }

        /** Prints an informational line (measured values), which is never an assertion. */
        void info(const char* format, ...)
        {
            std::printf("  [info] ");
            std::va_list args;
            va_start(args, format);
            std::vprintf(format, args);
            va_end(args);
            std::printf("\n");
        }

        /** Prints the verdict and returns the process exit code (0 only on a pass). */
        int finish() const
        {
            const bool pass = checks_ > 0 && failures_ == 0;
            std::printf("%s %s (%d checks, %d failed)\n", pass ? "TEST-PASS" : "TEST-FAIL", name_, checks_, failures_);
            std::fflush(stdout);
            return pass ? 0 : 1;
        }

    private:
        const char* name_;
        int checks_ = 0;
        int failures_ = 0;
    };

    // The five analytic gates (sphere_gates.cpp).
    void gate_hemisphere_independence(Checker& c);
    void gate_metric(Checker& c);
    void gate_pole_and_seam(Checker& c);
    void gate_isotropy(Checker& c);
    void gate_determinism(Checker& c);

    // Reference and regression checks (reference_checks.cpp). Each reads one data file.
    void check_splitmix64_vectors(Checker& c, const char* path);
    void check_integer_goldens(Checker& c, const char* path);
    void check_float_goldens(Checker& c, const char* path);

    // Golden generation (a dev step whose output is reviewed before it is committed).
    int print_integer_goldens();
    int print_float_goldens();

    // Negative-control variants (mutation_controls.cpp): the library with one design
    // decision removed, used by the gates to show that they can fail.
    double value3_variant(const lattice_noise::SphereDir& p, double frequency, std::uint64_t seed, bool lattice_offset);
    double fbm_sphere_variant(const lattice_noise::SphereDir& p, std::int32_t base_period_x, std::int32_t octaves, double gain,
        std::uint64_t seed, bool lattice_offset);
    lattice_noise::SphereDir sphere_from_uv_single_precision_pi(double u, double v);

    // Sanitizer canaries (main.cpp, sanitizer builds only): deliberate defects that the
    // sanitizer must report, run by tests/sanitizer_canary.cmake.
    int sanitizer_canary(const char* kind, int argc, char** argv);
}
