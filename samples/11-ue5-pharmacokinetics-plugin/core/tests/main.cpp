// @provenance new

// Test driver. CTest runs one test per invocation:
//
//   kinetics_tests <test-name>

#include "test_support.hpp"

#include <cstdio>
#include <cstring>

using namespace kinetics_test;

int main(int argc, char** argv)
{
    if (argc != 2)
    {
        std::fprintf(stderr, "usage: kinetics_tests <test-name>\n");
        return 2;
    }
    const char* name = argv[1];
    Checker c(name);
    if (std::strcmp(name, "iv_bolus") == 0) { check_iv_bolus(c, core_concentration); }
    else if (std::strcmp(name, "oral_absorption") == 0) { check_oral_absorption(c, core_concentration, core_peak); }
    else if (std::strcmp(name, "superposition") == 0) { check_superposition(c, core_concentration, core_regimen); }
    else if (std::strcmp(name, "invalid_input_refusal") == 0) { check_invalid_input_refusal(c); }
    else if (std::strcmp(name, "continuity_equal_rates") == 0) { check_continuity_equal_rates(c, core_concentration); }
    else if (std::strcmp(name, "regression_slow_elimination") == 0) { check_regression_slow_elimination(c, core_concentration); }
    else if (std::strcmp(name, "kernel_precision") == 0) { check_kernel_precision(c); }
    else if (std::strcmp(name, "ode_cross_check") == 0) { check_ode_cross_check(c, core_concentration); }
    else if (std::strcmp(name, "integrator_convergence") == 0) { check_integrator_convergence(c, core_concentration); }
    else if (std::strcmp(name, "auc_quadrature") == 0) { check_auc_quadrature(c, core_concentration); }
    else if (std::strcmp(name, "mutation_controls") == 0) { check_mutation_controls(c); }
    else if (std::strcmp(name, "zero_dose_and_route") == 0) { check_zero_dose_and_route(c); }
    else
    {
        std::fprintf(stderr, "unknown test '%s'\n", name);
        return 2;
    }
    return c.finish();
}
