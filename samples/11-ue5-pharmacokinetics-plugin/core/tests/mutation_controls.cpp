// @provenance new

// Negative controls. Each mutant below is the core with one decision reverted or
// one defect introduced. A behavioural check is credible only if it FAILS on the
// mutant that targets it, and passes on the core in the same run. This test fails
// unless every pairing behaves that way.

#include "test_support.hpp"

#include <cmath>
#include <limits>

namespace kinetics_test
{
    namespace
    {
        const double kNaN = std::numeric_limits<double>::quiet_NaN();

        bool valid_model(const kinetics::OneCompartment& m) { return m.volume_l > 0.0 && m.elimination_per_s >= 0.0; }

        // Mutant 1: the source's branch logic (P11-D01). The ka == k limit is selected whenever
        // |ka - k| < 1e-4, an absolute threshold in 1/s. Evaluated in double here, so that only
        // the branch differs from the core, not the precision.
        double legacy_absolute_threshold(const kinetics::OneCompartment& m, double dose, double t)
        {
            if (!valid_model(m) || !std::isfinite(dose)) { return kNaN; }
            if (t < 0.0) { return 0.0; }
            const double k = m.elimination_per_s;
            const double ka = (std::isfinite(m.absorption_per_s) && m.absorption_per_s > 0.0) ? m.absorption_per_s : 0.0;
            const double c0 = dose / m.volume_l;
            if (ka <= 0.0) { return c0 * std::exp(-k * t); }
            const double denom = ka - k;
            if (std::fabs(denom) < 1e-4) { return c0 * k * t * std::exp(-k * t); }
            return c0 * ka / denom * (std::exp(-k * t) - std::exp(-ka * t));
        }

        // Mutant 2: the textbook difference of exponentials with no treatment of ka == k
        // (cancellation near it, 0/0 at it).
        double naive_difference(const kinetics::OneCompartment& m, double dose, double t)
        {
            if (!valid_model(m)) { return kNaN; }
            if (t < 0.0) { return 0.0; }
            const double k = m.elimination_per_s, ka = m.absorption_per_s, c0 = dose / m.volume_l;
            if (ka == 0.0) { return c0 * std::exp(-k * t); }
            return c0 * ka * (std::exp(-k * t) - std::exp(-ka * t)) / (ka - k);
        }

        // Mutant 3: t_max = ln(ka / k) / (ka - k) evaluated literally (0/0 at ka == k).
        bool naive_peak(const kinetics::OneCompartment& m, double dose, double& t_max, double& c_max)
        {
            const double k = m.elimination_per_s, ka = m.absorption_per_s, c0 = dose / m.volume_l;
            if (ka == 0.0) { t_max = 0.0; c_max = c0; return true; }
            t_max = std::log(ka / k) / (ka - k);
            c_max = c0 * std::exp(-k * t_max);
            return true;
        }

        // Mutant 4: superposition that clamps a negative elapsed time to 0 instead of skipping
        // the dose, so a future dose contributes as if given now.
        double regimen_future_clamped(const kinetics::OneCompartment& m, const kinetics::Dose* doses, std::size_t count, double t)
        {
            double total = 0.0;
            for (std::size_t i = 0; i < count; ++i)
            {
                const double elapsed = t - doses[i].time_s;
                total += core_concentration(m, doses[i].amount_mg, elapsed < 0.0 ? 0.0 : elapsed);
            }
            return total;
        }

        // Runs a check twice: on the core (it must pass) and on a mutant (it must fail).
        template <typename CoreRun, typename MutantRun>
        void pair(Checker& c, const char* check_name, const char* mutant_name, CoreRun core_run, MutantRun mutant_run)
        {
            Checker on_core(check_name, true);
            core_run(on_core);
            Checker on_mutant(check_name, true);
            mutant_run(on_mutant);
            c.info("%-36s core: %d/%d checks pass | %-34s %d/%d checks fail", check_name, on_core.checks() - on_core.failures(),
                on_core.checks(), mutant_name, on_mutant.failures(), on_mutant.checks());
            c.check(on_core.passed(), "%s passes on the core", check_name);
            c.check(on_mutant.checks() > 0 && !on_mutant.passed(), "%s FAILS on mutant '%s'", check_name, mutant_name);
        }
    }

    void check_mutation_controls(Checker& c)
    {
        // The defect reproduces: the source logic gives 3.4657 mg/L where the model gives 5.
        const double k4h = 0.69314718055994530942 / 14400.0;
        const double legacy = legacy_absolute_threshold(kinetics::OneCompartment{ 10.0, k4h, 2.0 * k4h }, 100.0, 14400.0);
        c.check(std::fabs(legacy - 3.4657359027997265) < 1e-12, "the source's threshold logic reproduces P11-D01: %.17g mg/L instead of 5", legacy);

        pair(c, "regression_slow_elimination", "absolute threshold (source)",
            [](Checker& k) { check_regression_slow_elimination(k, core_concentration); },
            [](Checker& k) { check_regression_slow_elimination(k, legacy_absolute_threshold); });
        pair(c, "ode_cross_check", "absolute threshold (source)",
            [](Checker& k) { check_ode_cross_check(k, core_concentration); },
            [](Checker& k) { check_ode_cross_check(k, legacy_absolute_threshold); });
        pair(c, "continuity_equal_rates", "naive difference of exponentials",
            [](Checker& k) { check_continuity_equal_rates(k, core_concentration); },
            [](Checker& k) { check_continuity_equal_rates(k, naive_difference); });
        pair(c, "oral_absorption", "naive t_max",
            [](Checker& k) { check_oral_absorption(k, core_concentration, core_peak); },
            [](Checker& k) { check_oral_absorption(k, core_concentration, naive_peak); });
        pair(c, "superposition", "future doses clamped to t = 0",
            [](Checker& k) { check_superposition(k, core_concentration, core_regimen); },
            [](Checker& k) { check_superposition(k, core_concentration, regimen_future_clamped); });
    }
}
