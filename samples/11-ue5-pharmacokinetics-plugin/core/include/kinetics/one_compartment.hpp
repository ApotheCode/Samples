// @provenance sanitised-adaptation
// @origin unreal-game-project
// @changes M-11-01, M-11-02, M-11-03, M-11-04, M-11-05, M-11-06, M-11-30

// One-compartment pharmacokinetics in closed form, as an engine-agnostic C++17 core.
//
// ILLUSTRATIVE NUMERICAL SAMPLE. NOT CLINICAL OR DOSING ADVICE. The parameters used
// anywhere in this sample are synthetic round numbers chosen for the arithmetic.
//
// Model (linear, first order, one well-stirred compartment):
//
//   IV bolus (ka == 0):         C(t) = (D / V) * exp(-k t)
//   First-order absorption      C(t) = (D / V) * ka * S(k, ka, t)
//   (ka > 0, Bateman function):
//       S(k, ka, t) = (exp(-k t) - exp(-ka t)) / (ka - k)        for ka != k
//                   = t * exp(-k t)                              for ka == k
//
// ROUTE SELECTOR. ka == 0 selects the IV bolus route. It is not an absorption rate of
// zero. In the absorption model, ka -> 0+ absorbs nothing in finite time (C -> 0), and
// the IV bolus is the limit ka -> infinity. The model is therefore discontinuous at
// ka == 0 by design: a tiny positive ka gives a tiny concentration, ka == 0 the full IV
// curve. A dose that is not absorbed at all is a dose of 0, not ka == 0. The test
// zero_dose_and_route pins this behaviour.
//
// S is symmetric in (k, ka) and continuous across ka == k: the singularity of the
// textbook form is removable. bateman_kernel() evaluates S without a branch on the
// size of ka - k (see the implementation), so there is no threshold at which the
// value jumps.
//
// Units are explicit and never converted: time in s, volume in L, amount in mg,
// concentration in mg/L, rate constants in 1/s. The bioavailable amount is the
// caller's: any bioavailability factor is applied to the dose before the call.
//
// Every function is noexcept, allocates nothing and fails closed: an invalid input
// gives a value of 0 together with a Status that names the first invalid input.
// No function throws, so the core can be compiled into an engine module built
// without exception support.

#pragma once

#include <cstddef>

// Export hook for builds that compile the core into a shared library (for example an
// engine module). It is empty in the standalone build.
#ifndef KINETICS_CORE_API
#define KINETICS_CORE_API
#endif

namespace kinetics
{
    /** Parameters of one compartment. */
    struct OneCompartment
    {
        /** Volume of distribution V (L). Finite and > 0. */
        double volume_l = 1.0;
        /** First-order elimination rate constant k (1/s). Finite and >= 0. k = clearance / V. */
        double elimination_per_s = 0.0;
        /**
         * First-order absorption rate constant ka (1/s). Finite and >= 0. 0 is a route selector:
         * it selects the IV bolus, and does not mean "no absorption" (see the file comment).
         */
        double absorption_per_s = 0.0;
    };

    /** One administered dose, for superposition. */
    struct Dose
    {
        /** Bioavailable amount (mg). Finite and >= 0. */
        double amount_mg = 0.0;
        /** Administration time (s). Finite. */
        double time_s = 0.0;
    };

    /** Outcome of a call. Every status other than ok comes with a value of 0. */
    enum class Status : unsigned char
    {
        ok = 0,
        invalid_volume,       // V not finite or V <= 0
        invalid_elimination,  // k not finite or k < 0
        invalid_absorption,   // ka not finite or ka < 0
        invalid_dose,         // an amount not finite or < 0
        invalid_time,         // a time not finite
        unbounded,            // the quantity does not exist as a finite number (k == 0; see peak, auc_to_infinity)
        non_finite_result     // valid inputs whose result overflows
    };

    /** A value with its status. value is 0 whenever status != Status::ok. */
    struct Result
    {
        double value = 0.0;
        Status status = Status::ok;
    };

    /** The concentration peak of a single dose. Both fields are 0 unless the status is ok. */
    struct Peak
    {
        double time_s = 0.0;
        double concentration_mg_per_l = 0.0;
    };

    /** Validates a parameter set. Returns the first invalid field, or Status::ok. */
    KINETICS_CORE_API Status validate(const OneCompartment& model) noexcept;

    /** (1 - exp(-x)) / x for x >= 0, with its limit 1 at x == 0. Accurate to a few ulp for all x >= 0. */
    KINETICS_CORE_API double one_minus_exp_neg_over_x(double x) noexcept;

    /**
     * S(k1, k2, t) = (exp(-k1 t) - exp(-k2 t)) / (k2 - k1), symmetric in k1 and k2, and
     * t * exp(-k t) when k1 == k2 == k. Requires finite k1, k2 >= 0 and t >= 0 (not checked;
     * the public concentration functions validate first).
     */
    KINETICS_CORE_API double bateman_kernel(double k1, double k2, double t) noexcept;

    /**
     * Concentration (mg/L) of a single dose given at time 0, at elapsed time t (s).
     * t < 0 means the dose has not been given yet: the value is 0 with Status::ok, the same
     * rule that concentration_from_doses() applies to a dose in the future.
     */
    KINETICS_CORE_API Result concentration(const OneCompartment& model, double dose_mg, double t_s) noexcept;

    /**
     * Linear superposition of doses: the sum of single-dose concentrations over the doses
     * with time_s <= t_s. A null pointer with count 0 is an empty regimen (value 0). Every
     * dose is validated, including future ones, so an invalid regimen is refused whatever t_s is.
     */
    KINETICS_CORE_API Result concentration_from_doses(const OneCompartment& model, const Dose* doses, std::size_t count,
        double t_s) noexcept;

    /**
     * Time and value of the single-dose concentration peak.
     *   IV bolus: time 0 and D / V.
     *   Absorption with k > 0: t_max = ln(ka / k) / (ka - k) (1 / k when ka == k), evaluated
     *   without cancellation, and C_max = (D / V) * exp(-k * t_max).
     *   Absorption with k == 0: for a positive dose the concentration rises towards D / V
     *   without reaching it, so there is no finite peak: Status::unbounded. A zero dose with
     *   k == 0 also gives Status::unbounded, because no peak time exists. The peak status
     *   follows t_max, which does not depend on the dose; the AUC status below follows the
     *   integral, which is 0 for a zero dose.
     *   Zero dose otherwise: the status is ok and C_max is 0. The time is 0 for the IV bolus
     *   and, for absorption, the dose-independent t_max above.
     */
    KINETICS_CORE_API Status peak(const OneCompartment& model, double dose_mg, Peak& out) noexcept;

    /**
     * Area under the single-dose curve from 0 to infinity, D / (V k) (mg s / L), for both routes.
     * A zero dose gives 0 with Status::ok for every k, including k == 0, because C(t) = 0 for all t.
     * A positive dose with k == 0 gives Status::unbounded (value 0): the integral diverges.
     */
    KINETICS_CORE_API Result auc_to_infinity(const OneCompartment& model, double dose_mg) noexcept;

    /** A stable, lower-case name for a status (for logs and test output). */
    KINETICS_CORE_API const char* status_name(Status status) noexcept;
}
