// @provenance new

// Edge cases of the model's inputs (test zero_dose_and_route).
//
// ZERO DOSE. With D = 0 the concentration is 0 at every time, for every route and
// every elimination rate, so the area under the curve is exactly 0, even when k == 0.
// Only a positive dose with k == 0 has an unbounded AUC (P11-D05).
//
// ROUTE SELECTOR, NOT AN ABSORPTION RATE. absorption_per_s == 0 selects the IV bolus.
// It does not mean "no absorption". In the first-order absorption model the limit
// ka -> 0+ absorbs nothing in finite time (C -> 0), and the IV bolus is the limit
// ka -> infinity. The model is therefore discontinuous at ka == 0 by design; these
// checks pin that behaviour, so it is explicit rather than incidental. A dose that is
// not absorbed at all is modelled as a dose of 0.
//
// Every expected value is derived from the model equations, never produced by the
// implementation under test. The parameters are synthetic round numbers: V = 10 L,
// dose 100 mg, elimination half-life 1 h.

#include "test_support.hpp"

#include <cmath>

namespace kinetics_test
{
    namespace
    {
        constexpr double kLn2 = 0.69314718055994530942;
        constexpr double kV = 10.0;
        constexpr double kDose = 100.0;
        const double kHalfLife = 3600.0;
        const double kK = kLn2 / kHalfLife;

        kinetics::OneCompartment model(double k, double ka) { return kinetics::OneCompartment{ kV, k, ka }; }
    }

    void check_zero_dose_and_route(Checker& c)
    {
        using kinetics::Status;

        // --- Zero dose -------------------------------------------------------------
        // AUC = integral of 0 = 0 for both routes and any k, including k == 0.
        const struct { const char* label; kinetics::OneCompartment m; } zero_dose_models[] = {
            { "IV, k > 0", model(kK, 0.0) },
            { "IV, k = 0", model(0.0, 0.0) },
            { "absorption, k > 0", model(kK, 2.0 * kK) },
            { "absorption, k = 0", model(0.0, 2.0 * kK) },
        };
        for (const auto& z : zero_dose_models)
        {
            const kinetics::Result auc = kinetics::auc_to_infinity(z.m, 0.0);
            c.check(auc.status == Status::ok && auc.value == 0.0, "%s: dose 0 gives AUC 0 with status ok (got %g, %s)", z.label,
                auc.value, kinetics::status_name(auc.status));
            bool zero_everywhere = true;
            const double times[] = { 0.0, 1.0, 3600.0, 1e6 };
            for (const double t : times)
            {
                const kinetics::Result r = kinetics::concentration(z.m, 0.0, t);
                zero_everywhere = zero_everywhere && r.status == Status::ok && r.value == 0.0;
            }
            c.check(zero_everywhere, "%s: dose 0 gives C(t) = 0 with status ok at every sampled time", z.label);
        }

        // A positive dose with k == 0 still has no finite AUC, for both routes.
        const double rates[] = { 0.0, 2.0 * kK };
        for (const double ka : rates)
        {
            const kinetics::Result auc = kinetics::auc_to_infinity(model(0.0, ka), kDose);
            c.check(auc.status == Status::unbounded && auc.value == 0.0, "ka = %g, k = 0, dose > 0: AUC unbounded, value 0", ka);
        }

        // Peak of a zero dose. IV: time 0, value 0. Absorption with k > 0: t_max does not
        // depend on the dose in a linear model, so it is the positive-dose t_max, and
        // C_max = 0. Absorption with k == 0: no finite peak time exists for any dose.
        kinetics::Peak p;
        c.check(kinetics::peak(model(kK, 0.0), 0.0, p) == Status::ok && p.time_s == 0.0 && p.concentration_mg_per_l == 0.0,
            "IV, dose 0: peak at t = 0 with C = 0");
        kinetics::Peak p_dose;
        const Status s_dose = kinetics::peak(model(kK, 2.0 * kK), kDose, p_dose);
        const Status s_zero = kinetics::peak(model(kK, 2.0 * kK), 0.0, p);
        // ka = 2k: t_max = ln 2 / k = one half-life.
        c.check(s_dose == Status::ok && s_zero == Status::ok && near(p.time_s, kHalfLife, 1e-12) && p.time_s == p_dose.time_s
                && p.concentration_mg_per_l == 0.0,
            "absorption, dose 0: t_max = ln 2 / k = %g s (the dose-independent t_max), C_max = 0", p.time_s);
        c.check(kinetics::peak(model(0.0, 2.0 * kK), 0.0, p) == Status::unbounded && p.time_s == 0.0
                && p.concentration_mg_per_l == 0.0,
            "absorption, k = 0, dose 0: no finite peak time (unbounded), zeros");

        // --- ka == 0 selects the IV route; it is not a zero absorption rate --------------
        const double iv_c0 = kDose / kV; // 10 mg/L
        const kinetics::Result iv0 = kinetics::concentration(model(kK, 0.0), kDose, 0.0);
        c.check(iv0.status == Status::ok && near(iv0.value, iv_c0, 1e-15), "ka = 0 is the IV bolus: C(0) = D/V = 10 mg/L");

        // ka -> 0+: C = (D/V) ka (exp(-ka t) - exp(-k t)) / (k - ka), proportional to ka,
        // so a vanishing absorption rate gives a vanishing concentration, not the IV curve.
        const double tiny_ka = 1e-30;
        const double t = kHalfLife;
        const double expected_tiny = iv_c0 * tiny_ka * (std::exp(-tiny_ka * t) - std::exp(-kK * t)) / (kK - tiny_ka);
        const kinetics::Result tiny = kinetics::concentration(model(kK, tiny_ka), kDose, t);
        const kinetics::Result iv_t = kinetics::concentration(model(kK, 0.0), kDose, t);
        c.check(tiny.status == Status::ok && near(tiny.value, expected_tiny, 1e-12),
            "ka = 1e-30: C(t_half) = (D/V) ka (exp(-ka t) - exp(-k t)) / (k - ka) = %.6g mg/L", expected_tiny);
        c.check(iv_t.status == Status::ok && near(iv_t.value, 5.0, 1e-13) && tiny.value < 1e-20 * iv_t.value,
            "the model is discontinuous at ka = 0 by design: IV gives %.6g mg/L, ka = 1e-30 gives %.3g mg/L", iv_t.value,
            tiny.value);

        // ka -> infinity is the IV limit: with ka = 1e6 k, at one half-life,
        // C = (D/V) e^(-k t) * ka / (ka - k) * (1 - e^(-(ka - k) t)), within 2e-6 of the IV value.
        const double fast_ka = 1e6 * kK;
        const kinetics::Result fast = kinetics::concentration(model(kK, fast_ka), kDose, t);
        c.check(fast.status == Status::ok && near(fast.value, iv_t.value, 2e-6),
            "ka = 1e6 k approaches the IV bolus: %.12g vs %.12g mg/L", fast.value, iv_t.value);
    }
}
