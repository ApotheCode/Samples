// @provenance new

// The independent numerical oracle: the one-compartment model written as its
// ordinary differential equations and integrated with fixed-step explicit methods.
// It shares no code with the closed form. The singularity at ka == k does not
// exist in the ODEs, so the integrator is a reference exactly where the closed
// form needs care.
//
//   gut amount   g' = -ka g                 g(0) = D (oral) or 0 (IV)
//   central      a' =  ka g - k a           a(0) = 0 (oral) or D (IV)
//   concentration C = a / V

#pragma once

#include "kinetics/one_compartment.hpp"

namespace kinetics_test
{
    enum class Integrator { euler, rk4 };

    struct OdeState
    {
        double gut_mg;
        double central_mg;
    };

    inline OdeState ode_rhs(const kinetics::OneCompartment& m, const OdeState& y)
    {
        const double absorbed = m.absorption_per_s * y.gut_mg;
        return OdeState{ -absorbed, absorbed - m.elimination_per_s * y.central_mg };
    }

    inline OdeState ode_axpy(const OdeState& y, double h, const OdeState& d)
    {
        return OdeState{ y.gut_mg + h * d.gut_mg, y.central_mg + h * d.central_mg };
    }

    /** One step of length h. */
    inline OdeState ode_step(const kinetics::OneCompartment& m, const OdeState& y, double h, Integrator method)
    {
        if (method == Integrator::euler) { return ode_axpy(y, h, ode_rhs(m, y)); }
        const OdeState k1 = ode_rhs(m, y);
        const OdeState k2 = ode_rhs(m, ode_axpy(y, 0.5 * h, k1));
        const OdeState k3 = ode_rhs(m, ode_axpy(y, 0.5 * h, k2));
        const OdeState k4 = ode_rhs(m, ode_axpy(y, h, k3));
        return OdeState{ y.gut_mg + h / 6.0 * (k1.gut_mg + 2.0 * k2.gut_mg + 2.0 * k3.gut_mg + k4.gut_mg),
            y.central_mg + h / 6.0 * (k1.central_mg + 2.0 * k2.central_mg + 2.0 * k3.central_mg + k4.central_mg) };
    }

    /** Initial state of a single dose: into the gut when ka > 0, else straight into the central compartment. */
    inline OdeState ode_initial(const kinetics::OneCompartment& m, double dose_mg)
    {
        return m.absorption_per_s > 0.0 ? OdeState{ dose_mg, 0.0 } : OdeState{ 0.0, dose_mg };
    }

    /** Concentration at time t_end after a single dose, with n equal steps. */
    inline double ode_concentration(const kinetics::OneCompartment& m, double dose_mg, double t_end, long n, Integrator method)
    {
        OdeState y = ode_initial(m, dose_mg);
        const double h = t_end / static_cast<double>(n);
        for (long i = 0; i < n; ++i) { y = ode_step(m, y, h, method); }
        return y.central_mg / m.volume_l;
    }
}
