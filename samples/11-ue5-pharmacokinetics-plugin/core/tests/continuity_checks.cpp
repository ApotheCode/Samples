// @provenance new

// Checks of the removable singularity at ka == k, and the regression check for
// P11-D01 (an absolute threshold on |ka - k| that selected the ka == k limit far
// outside its range of validity).

#include "test_support.hpp"

#include <cmath>

namespace kinetics_test
{
    namespace
    {
        constexpr double kLn2 = 0.69314718055994530942;
        constexpr double kV = 10.0;
        constexpr double kDose = 100.0;

        // The ka == k limit, written out independently of the library:
        // C(t) = (D/V) * k * t * exp(-k t).
        double limit_concentration(double k, double t) { return kDose / kV * k * t * std::exp(-k * t); }
    }

    void check_continuity_equal_rates(Checker& c, ConcentrationFn conc)
    {
        // Three elimination rates over five orders of magnitude (half-lives of about
        // 11.6 days, 1 h and 0.7 s), so that no fixed absolute tolerance on ka - k can pass.
        const double rates[] = { kLn2 / 1e6, kLn2 / 3600.0, 1.0 };
        const double kt_points[] = { 0.25, 1.0, 2.0, 5.0 };
        int worst_exponent = 0;
        double worst_ratio = 0.0;
        bool exact_ok = true, bounded_ok = true;
        for (double k : rates)
        {
            for (double kt : kt_points)
            {
                const double t = kt / k;
                const double lim = limit_concentration(k, t);
                // At ka == k exactly the value is the limit.
                exact_ok = exact_ok && near(conc(kinetics::OneCompartment{ kV, k, k }, kDose, t), lim, 4e-15);
                // ka = k (1 + eps) and k (1 - eps): to first order the relative change is
                // eps * (1 - k t / 2), so |C - C_lim| / C_lim <= eps * (1 + k t) for small eps
                // (with room for the second-order term at eps = 0.1). The extra 4e-15 allows
                // a few ulp of rounding. A value that jumps, or loses digits to cancellation,
                // exceeds this bound.
                for (int e = 1; e <= 15; ++e)
                {
                    const double eps = std::pow(10.0, -e);
                    const double signs[] = { 1.0, -1.0 };
                    for (double sign : signs)
                    {
                        const double ka = k * (1.0 + sign * eps);
                        const double got = conc(kinetics::OneCompartment{ kV, k, ka }, kDose, t);
                        const double bound = eps * (1.0 + kt) + 4e-15;
                        const double rel = std::isfinite(got) ? std::fabs(got - lim) / lim : HUGE_VAL;
                        bounded_ok = bounded_ok && rel <= bound;
                        if (!(rel / bound <= worst_ratio)) { worst_ratio = rel / bound; worst_exponent = e; }
                    }
                }
            }
        }
        c.check(exact_ok, "ka == k exactly: C equals (D/V) k t exp(-k t) for 3 rates x 4 times");
        c.check(bounded_ok, "ka = k (1 +- 10^-e), e = 1..15: |C - C_lim| / C_lim <= eps (1 + k t) + 4e-15 (largest ratio to the bound %.3g, at e = %d)",
            worst_ratio, worst_exponent);
    }

    void check_regression_slow_elimination(Checker& c, ConcentrationFn conc)
    {
        // P11-D01. With ka = 2k, t_max = ln 2 / k and exp(-k t_max) = 1/2, so
        //   C(t_max) = (D/V) * 2 * (1/2 - 1/4) = D / (2 V) = 5 mg/L
        // for EVERY k. The source selected the ka == k limit whenever |ka - k| was below an
        // absolute 1e-4 (1/s), so for slow elimination it returned (D/V) ln2 / 2 = 3.4657 here.
        const double k4h = kLn2 / 14400.0;
        const double got = conc(kinetics::OneCompartment{ kV, k4h, 2.0 * k4h }, kDose, kLn2 / k4h);
        c.info("half-life 4 h, ka = 2k: C(t_max) = %.17g mg/L (the defective threshold gives %.6g)", got, kDose / kV * kLn2 / 2.0);
        c.check(near(got, 5.0, 1e-12), "half-life 4 h, ka = 2k: C(t_max) = D/(2V) = 5 mg/L");

        // The identity C(ln 2 / k) = D / (2V) at ka = 2k, swept over half-lives from 1 s to 30 days.
        bool sweep_ok = true;
        double worst = 0.0;
        for (double half_life = 1.0; half_life <= 30.0 * 86400.0; half_life *= 1.5)
        {
            const double k = kLn2 / half_life;
            const double v = conc(kinetics::OneCompartment{ kV, k, 2.0 * k }, kDose, half_life);
            const double rel = std::isfinite(v) ? std::fabs(v - 5.0) / 5.0 : HUGE_VAL;
            if (rel > worst) { worst = rel; }
            sweep_ok = sweep_ok && rel <= 1e-12;
        }
        c.check(sweep_ok, "ka = 2k, half-lives 1 s to 30 days: C(t_half) = 5 mg/L (worst relative error %.3g)", worst);

        // Across the source's threshold: |ka - k| = 1e-4 (1/s) is not a special point. With
        // k = 1e-3, the two values of ka differ by 2e-10 (relative 1.8e-7), and C's relative
        // sensitivity to ka is below 1 here, so the values must agree within 1e-6. Switching
        // between the two formulas of the source changes C by about 7% at this point.
        const double k = 1e-3;
        const double t = 1500.0;
        const double below = conc(kinetics::OneCompartment{ kV, k, k + 1e-4 * (1.0 - 1e-6) }, kDose, t);
        const double above = conc(kinetics::OneCompartment{ kV, k, k + 1e-4 * (1.0 + 1e-6) }, kDose, t);
        c.check(near(below, above, 1e-6), "no jump across |ka - k| = 1e-4: %.17g vs %.17g", below, above);
    }

    void check_kernel_precision(Checker& c)
    {
        // (1 - exp(-x)) / x against its Taylor series 1 - x/2 + x^2/6 - x^3/24 for small x,
        // where the series is exact to rounding, and against the direct formula for x >= 1,
        // where 1 - exp(-x) has no cancellation.
        bool small_ok = true, large_ok = true;
        for (int e = 0; e <= 290; e += 2)
        {
            const double x = std::pow(10.0, -4.0 - e / 10.0); // 1e-4 .. 1e-33; the next series term, x^4/120, is below 1e-18
            const double series = 1.0 - x / 2.0 + x * x / 6.0 - x * x * x / 24.0;
            small_ok = small_ok && near(kinetics::one_minus_exp_neg_over_x(x), series, 3e-16);
        }
        for (double x = 1.0; x < 700.0; x *= 1.37)
        {
            large_ok = large_ok && near(kinetics::one_minus_exp_neg_over_x(x), (1.0 - std::exp(-x)) / x, 6e-16);
        }
        c.check(small_ok, "(1 - e^-x)/x matches its Taylor series for x in [1e-33, 1e-4] (relative 3e-16)");
        c.check(large_ok, "(1 - e^-x)/x matches the direct formula for x in [1, 700] (relative 6e-16)");
        c.check(kinetics::one_minus_exp_neg_over_x(0.0) == 1.0, "(1 - e^-x)/x at x = 0 is its limit 1");
        // 0.9999999e-8 takes the series branch, 1.0000001e-8 the expm1 branch.
        c.check(near(kinetics::one_minus_exp_neg_over_x(0.9999999e-8), 1.0 - 0.49999995e-8, 1.2e-16)
                && near(kinetics::one_minus_exp_neg_over_x(1.0000001e-8), 1.0 - 0.50000005e-8, 1.2e-16),
            "both sides of the series limit agree with 1 - x/2 to rounding");

        // S is symmetric and reaches t exp(-k t) at k1 == k2.
        const double k = kLn2 / 3600.0;
        bool symmetric = true;
        const double ratios[] = { 0.1, 0.9, 1.0, 1.1, 10.0 };
        for (double r : ratios)
        {
            symmetric = symmetric && kinetics::bateman_kernel(k, r * k, 5000.0) == kinetics::bateman_kernel(r * k, k, 5000.0);
        }
        c.check(symmetric, "bateman_kernel(k1, k2, t) == bateman_kernel(k2, k1, t) bit for bit");
        c.check(near(kinetics::bateman_kernel(k, k, 5000.0), 5000.0 * std::exp(-k * 5000.0), 1e-15), "bateman_kernel(k, k, t) = t exp(-k t)");
        // k1 = 0: S = (1 - exp(-k2 t)) / k2, finite even when k2 t overflows.
        c.check(near(kinetics::bateman_kernel(0.0, 2.0, 1e308), 0.5, 1e-15), "bateman_kernel(0, 2, 1e308) = 1/2 (no overflow to 0)");
    }
}
