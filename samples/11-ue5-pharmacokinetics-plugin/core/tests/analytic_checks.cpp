// @provenance sanitised-adaptation
// @origin unreal-game-project
// @changes M-11-13, M-11-14, M-11-15, M-11-16

// Analytic checks against hand-derived values. Every expected value below is
// derived from the model equations in the comment beside it, never produced by
// the implementation under test. The parameters are synthetic round numbers:
// V = 10 L, dose 100 mg, elimination half-life 1 h (k = ln 2 / 3600 1/s).

#include "test_support.hpp"

#include <cmath>
#include <cstring>
#include <limits>

namespace kinetics_test
{
    namespace
    {
        constexpr double kLn2 = 0.69314718055994530942;
        constexpr double kE = 2.71828182845904523536;
        constexpr double kV = 10.0;
        constexpr double kDose = 100.0;
        const double kHalfLife = 3600.0;
        const double kK = kLn2 / kHalfLife;
        const double kNaN = std::numeric_limits<double>::quiet_NaN();
        const double kInf = std::numeric_limits<double>::infinity();

        kinetics::OneCompartment model(double k, double ka) { return kinetics::OneCompartment{ kV, k, ka }; }

        // Golden-section search for the maximum of a unimodal function on [lo, hi].
        double argmax_golden(ConcentrationFn conc, const kinetics::OneCompartment& m, double lo, double hi)
        {
            const double r = 0.61803398874989484820;
            double a = lo, b = hi;
            double x1 = b - r * (b - a), x2 = a + r * (b - a);
            double f1 = conc(m, kDose, x1), f2 = conc(m, kDose, x2);
            for (int i = 0; i < 200; ++i)
            {
                if (f1 < f2) { a = x1; x1 = x2; f1 = f2; x2 = a + r * (b - a); f2 = conc(m, kDose, x2); }
                else { b = x2; x2 = x1; f2 = f1; x1 = b - r * (b - a); f1 = conc(m, kDose, x1); }
            }
            return 0.5 * (a + b);
        }
    }

    bool near(double a, double b, double rel, double abs_tol)
    {
        return std::isfinite(a) && std::isfinite(b) && std::fabs(a - b) <= rel * std::fabs(b) + abs_tol;
    }

    double core_concentration(const kinetics::OneCompartment& model, double dose_mg, double t_s)
    {
        const kinetics::Result r = kinetics::concentration(model, dose_mg, t_s);
        return r.status == kinetics::Status::ok ? r.value : std::numeric_limits<double>::quiet_NaN();
    }

    double core_regimen(const kinetics::OneCompartment& model, const kinetics::Dose* doses, std::size_t count, double t_s)
    {
        const kinetics::Result r = kinetics::concentration_from_doses(model, doses, count, t_s);
        return r.status == kinetics::Status::ok ? r.value : std::numeric_limits<double>::quiet_NaN();
    }

    bool core_peak(const kinetics::OneCompartment& model, double dose_mg, double& t_max, double& c_max)
    {
        kinetics::Peak p;
        const bool ok = kinetics::peak(model, dose_mg, p) == kinetics::Status::ok;
        t_max = p.time_s;
        c_max = p.concentration_mg_per_l;
        return ok;
    }

    void check_iv_bolus(Checker& c, ConcentrationFn conc)
    {
        const kinetics::OneCompartment iv = model(kK, 0.0);
        // C(0) = D / V = 10 mg/L; C(t_half) = 5; C(2 t_half) = 2.5.
        c.check(near(conc(iv, kDose, 0.0), 10.0, 1e-15), "C(0) = D/V = 10 mg/L (got %.17g)", conc(iv, kDose, 0.0));
        c.check(near(conc(iv, kDose, kHalfLife), 5.0, 1e-13), "C(t_half) = 5 mg/L (got %.17g)", conc(iv, kDose, kHalfLife));
        c.check(near(conc(iv, kDose, 2.0 * kHalfLife), 2.5, 1e-13), "C(2 t_half) = 2.5 mg/L");

        bool decreasing = true;
        bool log_linear = true;
        for (int i = 1; i <= 48; ++i)
        {
            const double t0 = 900.0 * (i - 1), t1 = 900.0 * i;
            const double c0 = conc(iv, kDose, t0), c1 = conc(iv, kDose, t1);
            decreasing = decreasing && c1 < c0;
            // ln C is linear in t with slope -k: ln(C(t1) / C(t0)) = -k (t1 - t0).
            log_linear = log_linear && near(std::log(c1 / c0), -kK * 900.0, 1e-11);
        }
        c.check(decreasing, "strictly decreasing over 12 h in 15 min steps");
        c.check(log_linear, "ln C is linear in t with slope -k (relative 1e-11)");

        // Linear in dose; constant when nothing is eliminated.
        c.check(near(conc(iv, 2.0 * kDose, 5000.0), 2.0 * conc(iv, kDose, 5000.0), 1e-15), "C is proportional to the dose");
        const kinetics::OneCompartment no_elimination = model(0.0, 0.0);
        c.check(near(conc(no_elimination, kDose, 1e7), 10.0, 1e-15), "k = 0: C stays at D/V");

        // Negative elapsed time: the dose has not been given yet.
        c.check(conc(iv, kDose, -10.0) == 0.0, "t < 0: C = 0 (dose not yet given)");
    }

    void check_oral_absorption(Checker& c, ConcentrationFn conc, PeakFn peak)
    {
        const kinetics::OneCompartment oral = model(kK, 5.0 * kK);
        c.check(conc(oral, kDose, 0.0) == 0.0, "oral C(0) = 0 (no bolus)");
        bool positive = true;
        for (int i = 1; i <= 40; ++i) { positive = positive && conc(oral, kDose, 600.0 * i) > 0.0; }
        c.check(positive, "oral C(t) > 0 for t > 0");

        // ka = 0 is the IV bolus, exactly: C = (D/V) exp(-k t).
        const kinetics::OneCompartment iv = model(kK, 0.0);
        c.check(near(conc(iv, kDose, 4321.0), 10.0 * std::exp(-kK * 4321.0), 1e-15), "ka = 0 reproduces the IV bolus");

        // Hand-derived peaks. With ka = a k, t_max = ln(a) / ((a - 1) k), and at t_max
        // ka exp(-ka t) = k exp(-k t), so C_max = (D/V) exp(-k t_max):
        //   a = 2:   t_max = ln 2 / k,      C_max = (D/V) / 2 = 5
        //   a = 1:   t_max = 1 / k,         C_max = (D/V) / e
        //   a = 1/2: t_max = 2 ln 2 / k,    C_max = (D/V) / 4 = 2.5   (absorption slower than elimination)
        struct Case { double a; double t_max; double c_max; const char* label; };
        const Case cases[] = {
            { 2.0, kLn2 / kK, 5.0, "ka = 2k" },
            { 1.0, 1.0 / kK, 10.0 / kE, "ka = k" },
            { 0.5, 2.0 * kLn2 / kK, 2.5, "ka = k/2" },
        };
        for (const Case& cs : cases)
        {
            const kinetics::OneCompartment m = model(kK, cs.a * kK);
            double t_max = 0.0, c_max = 0.0;
            const bool ok = peak(m, kDose, t_max, c_max);
            c.check(ok && near(t_max, cs.t_max, 1e-12), "%s: t_max = %.10g s (got %.17g)", cs.label, cs.t_max, t_max);
            c.check(ok && near(c_max, cs.c_max, 1e-12), "%s: C_max = %.10g mg/L (got %.17g)", cs.label, cs.c_max, c_max);
            c.check(near(conc(m, kDose, cs.t_max), cs.c_max, 1e-12), "%s: C(t_max) equals the hand-derived C_max", cs.label);
        }

        // The closed-form peak against an independent golden-section maximisation of C(t).
        const double ratios[] = { 5.0, 1.0 + 1e-9, 1.0 - 1e-9, 0.2, 40.0 };
        for (double a : ratios)
        {
            const kinetics::OneCompartment m = model(kK, a * kK);
            double t_max = 0.0, c_max = 0.0;
            const bool ok = peak(m, kDose, t_max, c_max);
            const double t_search = argmax_golden(conc, m, 0.0, 30.0 / (kK * (a < 1.0 ? a : 1.0)));
            c.check(ok && near(t_max, t_search, 1e-6), "ka = %.10g k: t_max %.12g s matches the maximisation (%.12g s)", a, t_max, t_search);
            c.check(ok && near(c_max, conc(m, kDose, t_search), 1e-12), "ka = %.10g k: C_max matches C at the maximiser", a);
            c.check(ok && conc(m, kDose, 0.99 * t_max) < c_max && conc(m, kDose, 1.01 * t_max) < c_max,
                "ka = %.10g k: C is lower 1%% before and after t_max", a);
        }

        double t_iv = -1.0, c_iv = -1.0;
        c.check(peak(iv, kDose, t_iv, c_iv) && t_iv == 0.0 && near(c_iv, 10.0, 1e-15), "IV bolus peak: t = 0, C = D/V");
    }

    void check_superposition(Checker& c, ConcentrationFn conc, RegimenFn regimen)
    {
        const kinetics::OneCompartment iv = model(kK, 0.0);
        const kinetics::Dose two[] = { { kDose, 0.0 }, { kDose, kHalfLife } };
        // At t = t_half: 5 (first dose, one half-life old) + 10 (second dose, given now) = 15.
        c.check(near(regimen(iv, two, 2, kHalfLife), 15.0, 1e-13), "two IV doses one half-life apart: C = 5 + 10 = 15 mg/L");
        c.check(near(regimen(iv, two, 2, 1800.0), conc(iv, kDose, 1800.0), 1e-15), "a future dose does not contribute");
        c.check(regimen(iv, two, 2, -1.0) == 0.0, "before the first dose: C = 0");
        c.check(regimen(iv, nullptr, 0, 100.0) == 0.0, "empty regimen: C = 0");

        const kinetics::OneCompartment oral = model(kK, 3.0 * kK);
        const kinetics::Dose doses[] = { { 50.0, 0.0 }, { 80.0, 7200.0 }, { 20.0, 9000.0 }, { 60.0, 21600.0 } };
        const kinetics::Dose shuffled[] = { doses[2], doses[0], doses[3], doses[1] };
        const kinetics::Dose doubled[] = { { 100.0, 0.0 }, { 160.0, 7200.0 }, { 40.0, 9000.0 }, { 120.0, 21600.0 } };
        bool sum_ok = true, order_ok = true, linear_ok = true;
        for (int i = 0; i <= 36; ++i)
        {
            const double t = 1000.0 * i;
            double expected = 0.0;
            for (const kinetics::Dose& d : doses)
            {
                if (d.time_s <= t) { expected += conc(oral, d.amount_mg, t - d.time_s); }
            }
            const double got = regimen(oral, doses, 4, t);
            sum_ok = sum_ok && near(got, expected, 1e-14, 1e-300);
            order_ok = order_ok && near(regimen(oral, shuffled, 4, t), got, 1e-14, 1e-300);
            linear_ok = linear_ok && near(regimen(oral, doubled, 4, t), 2.0 * got, 1e-14, 1e-300);
        }
        c.check(sum_ok, "oral regimen equals the sum of time-shifted single doses (37 times)");
        c.check(order_ok, "the result does not depend on the order of the doses");
        c.check(linear_ok, "doubling every dose doubles the concentration");
    }

    void check_invalid_input_refusal(Checker& c)
    {
        using kinetics::Status;
        const kinetics::Dose one[] = { { kDose, 0.0 } };
        struct BadModel { kinetics::OneCompartment m; Status want; const char* label; };
        const BadModel bad_models[] = {
            { { 0.0, kK, 0.0 }, Status::invalid_volume, "V = 0" },
            { { -1.0, kK, 0.0 }, Status::invalid_volume, "V < 0" },
            { { kNaN, kK, 0.0 }, Status::invalid_volume, "V = NaN" },
            { { kInf, kK, 0.0 }, Status::invalid_volume, "V = inf" },
            { { kV, -1e-9, 0.0 }, Status::invalid_elimination, "k < 0" },
            { { kV, kNaN, 0.0 }, Status::invalid_elimination, "k = NaN" },
            { { kV, kInf, 0.0 }, Status::invalid_elimination, "k = inf" },
            { { kV, kK, -1e-9 }, Status::invalid_absorption, "ka < 0" },
            { { kV, kK, kNaN }, Status::invalid_absorption, "ka = NaN" },
            { { kV, kK, kInf }, Status::invalid_absorption, "ka = inf" },
        };
        for (const BadModel& b : bad_models)
        {
            const kinetics::Result r1 = kinetics::concentration(b.m, kDose, 10.0);
            const kinetics::Result r2 = kinetics::concentration_from_doses(b.m, one, 1, 10.0);
            const kinetics::Result r3 = kinetics::auc_to_infinity(b.m, kDose);
            kinetics::Peak p{ 1.0, 1.0 };
            const Status s4 = kinetics::peak(b.m, kDose, p);
            c.check(kinetics::validate(b.m) == b.want && r1.status == b.want && r2.status == b.want && r3.status == b.want && s4 == b.want,
                "%s: refused as %s by every function", b.label, kinetics::status_name(b.want));
            c.check(r1.value == 0.0 && r2.value == 0.0 && r3.value == 0.0 && p.time_s == 0.0 && p.concentration_mg_per_l == 0.0,
                "%s: every value is 0 (fail closed)", b.label);
        }

        const kinetics::OneCompartment ok_model = model(kK, 2.0 * kK);
        const double bad_doses[] = { -1.0, kNaN, kInf };
        for (double d : bad_doses)
        {
            const kinetics::Dose regimen[] = { { d, 0.0 } };
            kinetics::Peak p;
            c.check(kinetics::concentration(ok_model, d, 10.0).status == Status::invalid_dose
                    && kinetics::concentration_from_doses(ok_model, regimen, 1, 10.0).status == Status::invalid_dose
                    && kinetics::peak(ok_model, d, p) == Status::invalid_dose
                    && kinetics::auc_to_infinity(ok_model, d).status == Status::invalid_dose,
                "dose %g refused as invalid_dose", d);
        }
        const double bad_times[] = { kNaN, kInf, -kInf };
        for (double t : bad_times)
        {
            const kinetics::Dose regimen[] = { { kDose, t } };
            c.check(kinetics::concentration(ok_model, kDose, t).status == Status::invalid_time
                    && kinetics::concentration_from_doses(ok_model, one, 1, t).status == Status::invalid_time
                    && kinetics::concentration_from_doses(ok_model, regimen, 1, 10.0).status == Status::invalid_time,
                "time %g refused as invalid_time (evaluation time and dose time)", t);
        }

        // A bad dose in the future is still refused: the whole regimen is validated.
        const kinetics::Dose future_bad[] = { { kDose, 0.0 }, { -5.0, 1e6 } };
        c.check(kinetics::concentration_from_doses(ok_model, future_bad, 2, 10.0).status == Status::invalid_dose,
            "an invalid future dose is refused before it is due");
        c.check(kinetics::concentration_from_doses(ok_model, nullptr, 3, 10.0).status == Status::invalid_dose,
            "a null regimen with a non-zero count is refused");
        const kinetics::Dose far_apart[] = { { kDose, -1.7e308 } };
        c.check(kinetics::concentration_from_doses(ok_model, far_apart, 1, 1.7e308).status == Status::invalid_time,
            "an elapsed time that overflows is refused");

        // Valid inputs whose result overflows: refused, never returned as inf.
        const kinetics::OneCompartment tiny_volume{ 1e-300, kK, 0.0 };
        const kinetics::Result overflow = kinetics::concentration(tiny_volume, 1e300, 0.0);
        c.check(overflow.status == Status::non_finite_result && overflow.value == 0.0, "D/V overflow refused as non_finite_result");

        // No elimination: there is no finite peak (oral) or AUC.
        const kinetics::OneCompartment no_elim = model(0.0, kK);
        kinetics::Peak p;
        c.check(kinetics::peak(no_elim, kDose, p) == Status::unbounded && p.time_s == 0.0, "k = 0 oral: no finite peak (unbounded)");
        c.check(kinetics::auc_to_infinity(no_elim, kDose).status == Status::unbounded, "k = 0: AUC unbounded");
        const kinetics::Result rising = kinetics::concentration(no_elim, kDose, 1e9);
        c.check(rising.status == Status::ok && near(rising.value, 10.0, 1e-12), "k = 0 oral: C(t) tends to D/V");

        // Statuses have distinct names.
        const Status all[] = { Status::ok, Status::invalid_volume, Status::invalid_elimination, Status::invalid_absorption,
            Status::invalid_dose, Status::invalid_time, Status::unbounded, Status::non_finite_result };
        bool distinct = true;
        for (std::size_t i = 0; i < 8; ++i)
            for (std::size_t j = i + 1; j < 8; ++j) { distinct = distinct && std::strcmp(kinetics::status_name(all[i]), kinetics::status_name(all[j])) != 0; }
        c.check(distinct, "every status has a distinct name");
    }
}
