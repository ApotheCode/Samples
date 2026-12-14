// @provenance new

// The closed form against the independent ODE integrator (reference_ode.hpp), the
// integrator's own observed convergence orders, and the AUC against quadrature.

#include "reference_ode.hpp"
#include "test_support.hpp"

#include <cmath>

namespace kinetics_test
{
    namespace
    {
        constexpr double kLn2 = 0.69314718055994530942;
        constexpr double kV = 10.0;
        constexpr double kDose = 100.0;
        const double kK = kLn2 / 3600.0;

        // Composite Simpson rule for C(t) on [0, t_end] with n (even) intervals.
        double simpson(ConcentrationFn conc, const kinetics::OneCompartment& m, double t_end, long n)
        {
            const double h = t_end / static_cast<double>(n);
            double sum = conc(m, kDose, 0.0) + conc(m, kDose, t_end);
            for (long i = 1; i < n; ++i) { sum += (i % 2 ? 4.0 : 2.0) * conc(m, kDose, h * static_cast<double>(i)); }
            return sum * h / 3.0;
        }
    }

    void check_ode_cross_check(Checker& c, ConcentrationFn conc)
    {
        struct Case { double k; double ka; const char* label; };
        const double k4h = kLn2 / 14400.0;
        const Case cases[] = {
            { kK, 0.0, "IV bolus" },
            { kK, 5.0 * kK, "ka = 5k" },
            { kK, kK, "ka = k" },
            { kK, kK * (1.0 + 1e-9), "ka = k (1 + 1e-9)" },
            { kK, 0.3 * kK, "ka = 0.3k (absorption-limited)" },
            { k4h, 2.0 * k4h, "half-life 4 h, ka = 2k (P11-D01)" },
            { 1e-3, 1e-3 + 0.5e-4, "k = 1e-3, ka - k = 5e-5" },
            { 0.0, kK, "k = 0 (no elimination)" },
        };
        for (const Case& cs : cases)
        {
            const kinetics::OneCompartment m{ kV, cs.k, cs.ka };
            const double slowest = cs.k > 0.0 && (cs.ka == 0.0 || cs.k < cs.ka) ? cs.k : cs.ka;
            const double fastest = cs.k > cs.ka ? cs.k : cs.ka;
            const double t_end = 6.0 / slowest;
            // RK4 with max rate * h = 1e-3: the global error is far below the 1e-10 tolerance.
            const long steps_per_checkpoint = static_cast<long>(std::ceil(t_end / 8.0 * fastest / 1e-3));
            const double h = t_end / 8.0 / static_cast<double>(steps_per_checkpoint);
            OdeState y = ode_initial(m, kDose);
            double worst = 0.0;
            bool ok = true;
            for (int j = 1; j <= 8; ++j)
            {
                for (long i = 0; i < steps_per_checkpoint; ++i) { y = ode_step(m, y, h, Integrator::rk4); }
                const double t = h * static_cast<double>(steps_per_checkpoint) * j;
                const double ref = y.central_mg / kV;
                const double got = conc(m, kDose, t);
                const double rel = std::isfinite(got) ? std::fabs(got - ref) / ref : HUGE_VAL;
                if (rel > worst) { worst = rel; }
                ok = ok && rel <= 1e-10;
            }
            c.check(ok, "%s: closed form = RK4 at 8 times to 6/k_slow (worst relative difference %.3g)", cs.label, worst);
        }
    }

    void check_integrator_convergence(Checker& c, ConcentrationFn conc)
    {
        // The observed order of each method against the closed form. If the closed form were
        // wrong, the error would stop shrinking at the size of the defect and the observed
        // order would fall towards 0. Each pair halves h.
        const kinetics::OneCompartment m{ kV, kK, 3.0 * kK };
        const double t_end = 7200.0;
        const double exact = conc(m, kDose, t_end);

        double rk4_err[5];
        for (int i = 0; i < 5; ++i) { rk4_err[i] = std::fabs(ode_concentration(m, kDose, t_end, 16L << i, Integrator::rk4) - exact); }
        bool rk4_ok = true;
        for (int i = 0; i < 4; ++i)
        {
            const double p = std::log2(rk4_err[i] / rk4_err[i + 1]);
            c.info("RK4   n = %3ld -> %3ld: error %.3e -> %.3e, observed order %.3f", 16L << i, 32L << i, rk4_err[i], rk4_err[i + 1], p);
            rk4_ok = rk4_ok && p > 3.8 && p < 4.2;
        }
        c.check(rk4_ok, "RK4 converges to the closed form with observed order 4 (3.8 < p < 4.2 for n = 16..256)");

        double euler_err[5];
        for (int i = 0; i < 5; ++i) { euler_err[i] = std::fabs(ode_concentration(m, kDose, t_end, 256L << i, Integrator::euler) - exact); }
        bool euler_ok = true;
        for (int i = 0; i < 4; ++i)
        {
            const double p = std::log2(euler_err[i] / euler_err[i + 1]);
            c.info("Euler n = %4ld -> %4ld: error %.3e -> %.3e, observed order %.3f", 256L << i, 512L << i, euler_err[i], euler_err[i + 1], p);
            euler_ok = euler_ok && p > 0.95 && p < 1.05;
        }
        c.check(euler_ok, "explicit Euler converges to the closed form with observed order 1 (0.95 < p < 1.05 for n = 256..4096)");
    }

    void check_auc_quadrature(Checker& c, ConcentrationFn conc)
    {
        struct Case { double ka; const char* label; };
        const Case cases[] = { { 0.0, "IV bolus" }, { 3.0 * kK, "ka = 3k" }, { kK, "ka = k" }, { 0.25 * kK, "ka = k/4" } };
        const double expected = kDose / (kV * kK); // AUC(0, inf) = D / (V k) for both routes
        for (const Case& cs : cases)
        {
            const kinetics::OneCompartment m{ kV, kK, cs.ka };
            const double slowest = cs.ka > 0.0 && cs.ka < kK ? cs.ka : kK;
            // exp(-60) < 1e-26: the tail beyond t_end is negligible.
            const double numeric = simpson(conc, m, 60.0 / slowest, 200000);
            const kinetics::Result closed = kinetics::auc_to_infinity(m, kDose);
            c.check(near(numeric, expected, 1e-9), "%s: Simpson AUC %.12g = D/(V k) = %.12g mg s/L", cs.label, numeric, expected);
            c.check(closed.status == kinetics::Status::ok && near(closed.value, expected, 1e-15), "%s: auc_to_infinity = D/(V k)", cs.label);
        }
    }
}
