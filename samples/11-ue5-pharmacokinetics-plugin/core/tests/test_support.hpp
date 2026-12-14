// @provenance new

// A minimal check harness for the CTest executable, and the declarations shared by
// the test files. Each check function receives a Checker and records every
// assertion. A test passes only when at least one check ran and none failed, so an
// emptied test cannot pass vacuously.
//
// The behavioural checks take the implementation under test as function pointers.
// Their own CTest tests pass the core library; mutation_controls passes deliberately
// defective variants and requires each check to FAIL on them.

#pragma once

#include "kinetics/one_compartment.hpp"

#include <cstdarg>
#include <cstddef>
#include <cstdio>

namespace kinetics_test
{
    class Checker
    {
    public:
        /** quiet: count assertions without printing each one (used for mutant runs). */
        explicit Checker(const char* name, bool quiet = false) : name_(name), quiet_(quiet) {}

        /** Records one assertion. The message is a printf format. */
        void check(bool ok, const char* format, ...)
        {
            ++checks_;
            if (!ok) { ++failures_; }
            if (quiet_) { return; }
            std::printf("  [%s] ", ok ? "ok  " : "FAIL");
            std::va_list args;
            va_start(args, format);
            std::vprintf(format, args);
            va_end(args);
            std::printf("\n");
        }

        /** Prints an informational line (a measured value), which is never an assertion. */
        void info(const char* format, ...)
        {
            if (quiet_) { return; }
            std::printf("  [info] ");
            std::va_list args;
            va_start(args, format);
            std::vprintf(format, args);
            va_end(args);
            std::printf("\n");
        }

        bool passed() const { return checks_ > 0 && failures_ == 0; }
        int checks() const { return checks_; }
        int failures() const { return failures_; }

        /** Prints the verdict and returns the process exit code (0 only on a pass). */
        int finish() const
        {
            std::printf("%s %s (%d checks, %d failed)\n", passed() ? "TEST-PASS" : "TEST-FAIL", name_, checks_, failures_);
            std::fflush(stdout);
            return passed() ? 0 : 1;
        }

    private:
        const char* name_;
        bool quiet_;
        int checks_ = 0;
        int failures_ = 0;
    };

    /** |a - b| <= rel * |b| + abs_tol. */
    bool near(double a, double b, double rel, double abs_tol = 0.0);

    // Implementations under test, as plain functions (the core, or a mutant).
    /** Single-dose concentration; returns NaN when the implementation refuses the input. */
    using ConcentrationFn = double (*)(const kinetics::OneCompartment& model, double dose_mg, double t_s);
    /** Superposition of a regimen; returns NaN on refusal. */
    using RegimenFn = double (*)(const kinetics::OneCompartment& model, const kinetics::Dose* doses, std::size_t count, double t_s);
    /** Peak time and value; returns false on refusal. */
    using PeakFn = bool (*)(const kinetics::OneCompartment& model, double dose_mg, double& t_max, double& c_max);

    double core_concentration(const kinetics::OneCompartment& model, double dose_mg, double t_s);
    double core_regimen(const kinetics::OneCompartment& model, const kinetics::Dose* doses, std::size_t count, double t_s);
    bool core_peak(const kinetics::OneCompartment& model, double dose_mg, double& t_max, double& c_max);

    // Analytic checks (analytic_checks.cpp).
    void check_iv_bolus(Checker& c, ConcentrationFn conc);
    void check_oral_absorption(Checker& c, ConcentrationFn conc, PeakFn peak);
    void check_superposition(Checker& c, ConcentrationFn conc, RegimenFn regimen);
    void check_invalid_input_refusal(Checker& c);

    // Singularity checks (continuity_checks.cpp).
    void check_continuity_equal_rates(Checker& c, ConcentrationFn conc);
    void check_regression_slow_elimination(Checker& c, ConcentrationFn conc);
    void check_kernel_precision(Checker& c);

    // Independent numerical oracle (ode_checks.cpp, reference_ode.hpp).
    void check_ode_cross_check(Checker& c, ConcentrationFn conc);
    void check_integrator_convergence(Checker& c, ConcentrationFn conc);
    void check_auc_quadrature(Checker& c, ConcentrationFn conc);

    // Negative controls (mutation_controls.cpp).
    void check_mutation_controls(Checker& c);

    // Zero dose and the IV route selector (edge_case_checks.cpp).
    void check_zero_dose_and_route(Checker& c);
}
