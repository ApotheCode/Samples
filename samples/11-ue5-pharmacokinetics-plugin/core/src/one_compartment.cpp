// @provenance sanitised-adaptation
// @origin unreal-game-project
// @changes M-11-07, M-11-08, M-11-09, M-11-10, M-11-11, M-11-12, M-11-29

#include "kinetics/one_compartment.hpp"

#include <cmath>

namespace kinetics
{
    namespace
    {
        // Below this value of the dimensionless x = |ka - k| * t, (1 - exp(-x)) / x is
        // evaluated by its two-term series 1 - x/2. The truncation error is at most x^2/6,
        // under 1.7e-17, which is below half an ulp of 1.0, so the series and the expm1
        // form agree to rounding where they meet. The limit is relative (x is a pure
        // number), unlike an absolute tolerance on ka - k, which depends on the time unit.
        constexpr double kSeriesLimit = 1e-8;

        bool finite_non_negative(double v) noexcept { return std::isfinite(v) && v >= 0.0; }

        Status validate_dose(double dose_mg) noexcept
        {
            return finite_non_negative(dose_mg) ? Status::ok : Status::invalid_dose;
        }

        // Single-dose concentration for validated inputs and elapsed time t >= 0 (finite).
        double single_dose(const OneCompartment& m, double dose_mg, double t) noexcept
        {
            const double c0 = dose_mg / m.volume_l;
            if (m.absorption_per_s == 0.0)
            {
                return c0 * std::exp(-m.elimination_per_s * t); // IV bolus
            }
            return c0 * m.absorption_per_s * bateman_kernel(m.elimination_per_s, m.absorption_per_s, t);
        }

        Result checked(double value) noexcept
        {
            if (!std::isfinite(value)) { return { 0.0, Status::non_finite_result }; }
            return { value, Status::ok };
        }
    }

    Status validate(const OneCompartment& model) noexcept
    {
        if (!std::isfinite(model.volume_l) || model.volume_l <= 0.0) { return Status::invalid_volume; }
        if (!finite_non_negative(model.elimination_per_s)) { return Status::invalid_elimination; }
        if (!finite_non_negative(model.absorption_per_s)) { return Status::invalid_absorption; }
        return Status::ok;
    }

    double one_minus_exp_neg_over_x(double x) noexcept
    {
        if (x < kSeriesLimit) { return 1.0 - 0.5 * x; }
        return -std::expm1(-x) / x;
    }

    double bateman_kernel(double k1, double k2, double t) noexcept
    {
        // Symmetric in (k1, k2): order them, then
        //   S = exp(-lo t) * (1 - exp(-(hi - lo) t)) / (hi - lo).
        // hi - lo is exact whenever the rates are within a factor of two (Sterbenz), and
        // expm1 has no cancellation, so S keeps full relative precision as hi -> lo and
        // reaches t * exp(-lo t) continuously. The textbook difference of exponentials
        // loses about log10(1 / x) digits instead, and is 0 / 0 at hi == lo.
        const double lo = k1 < k2 ? k1 : k2;
        const double hi = k1 < k2 ? k2 : k1;
        const double d = hi - lo;
        const double x = d * t;
        const double decay = std::exp(-lo * t);
        if (x < kSeriesLimit) { return decay * t * (1.0 - 0.5 * x); }
        // Dividing by d (not multiplying t by (1 - exp(-x)) / x) stays finite when x overflows.
        return decay * (-std::expm1(-x)) / d;
    }

    Result concentration(const OneCompartment& model, double dose_mg, double t_s) noexcept
    {
        Status s = validate(model);
        if (s == Status::ok) { s = validate_dose(dose_mg); }
        if (s == Status::ok && !std::isfinite(t_s)) { s = Status::invalid_time; }
        if (s != Status::ok) { return { 0.0, s }; }
        if (t_s < 0.0) { return { 0.0, Status::ok }; } // not given yet
        return checked(single_dose(model, dose_mg, t_s));
    }

    Result concentration_from_doses(const OneCompartment& model, const Dose* doses, std::size_t count, double t_s) noexcept
    {
        Status s = validate(model);
        if (s == Status::ok && !std::isfinite(t_s)) { s = Status::invalid_time; }
        if (s == Status::ok && count > 0 && doses == nullptr) { s = Status::invalid_dose; }
        // Validate the whole regimen first, so a bad entry is refused whatever t_s is.
        for (std::size_t i = 0; s == Status::ok && i < count; ++i)
        {
            s = validate_dose(doses[i].amount_mg);
            if (s == Status::ok && !std::isfinite(doses[i].time_s)) { s = Status::invalid_time; }
        }
        if (s != Status::ok) { return { 0.0, s }; }

        double total = 0.0;
        for (std::size_t i = 0; i < count; ++i)
        {
            if (doses[i].time_s > t_s) { continue; } // not given yet
            const double elapsed = t_s - doses[i].time_s;
            // Two finite times can still differ by more than the largest double.
            if (!std::isfinite(elapsed)) { return { 0.0, Status::invalid_time }; }
            total += single_dose(model, doses[i].amount_mg, elapsed);
        }
        return checked(total);
    }

    Status peak(const OneCompartment& model, double dose_mg, Peak& out) noexcept
    {
        out = Peak{};
        Status s = validate(model);
        if (s == Status::ok) { s = validate_dose(dose_mg); }
        if (s != Status::ok) { return s; }

        const double c0 = dose_mg / model.volume_l;
        if (!std::isfinite(c0)) { return Status::non_finite_result; }
        const double k = model.elimination_per_s;
        const double ka = model.absorption_per_s;
        if (ka == 0.0)
        {
            out = Peak{ 0.0, c0 };
            return Status::ok;
        }
        if (k == 0.0) { return Status::unbounded; }

        // t_max = ln(hi / lo) / (hi - lo) = log1p(r) / (hi - lo) with r = (hi - lo) / lo,
        // which is accurate for small r, where ln(hi / lo) and hi - lo both vanish.
        const double lo = k < ka ? k : ka;
        const double hi = k < ka ? ka : k;
        const double d = hi - lo;
        const double t_max = d == 0.0 ? 1.0 / lo : std::log1p(d / lo) / d;
        // At t_max, ka exp(-ka t) = k exp(-k t), which reduces the Bateman function to this.
        const double c_max = c0 * std::exp(-k * t_max);
        if (!std::isfinite(t_max) || !std::isfinite(c_max)) { return Status::non_finite_result; }
        out = Peak{ t_max, c_max };
        return Status::ok;
    }

    Result auc_to_infinity(const OneCompartment& model, double dose_mg) noexcept
    {
        Status s = validate(model);
        if (s == Status::ok) { s = validate_dose(dose_mg); }
        if (s != Status::ok) { return { 0.0, s }; }
        // A zero dose has C(t) = 0 for all t, so its AUC is exactly 0 whatever k is. Only a
        // positive dose with k == 0 has an unbounded AUC.
        if (dose_mg == 0.0) { return { 0.0, Status::ok }; }
        if (model.elimination_per_s == 0.0) { return { 0.0, Status::unbounded }; }
        return checked(dose_mg / model.volume_l / model.elimination_per_s);
    }

    const char* status_name(Status status) noexcept
    {
        switch (status)
        {
        case Status::ok: return "ok";
        case Status::invalid_volume: return "invalid_volume";
        case Status::invalid_elimination: return "invalid_elimination";
        case Status::invalid_absorption: return "invalid_absorption";
        case Status::invalid_dose: return "invalid_dose";
        case Status::invalid_time: return "invalid_time";
        case Status::unbounded: return "unbounded";
        case Status::non_finite_result: return "non_finite_result";
        }
        return "unknown";
    }
}
