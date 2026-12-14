// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-09-12, M-09-13, M-09-14

#include "tracer_stencil/reference.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace tracer_stencil
{
    namespace
    {
        // Seeded 64-bit LCG (Knuth's MMIX constants) for the +-1 ulp perturbation signs.
        struct PerturbationLcg
        {
            std::uint64_t s;
            explicit PerturbationLcg(std::uint64_t seed) : s(seed * 6364136223846793005ULL + 1442695040888963407ULL) {}
            double next()
            {
                s = s * 6364136223846793005ULL + 1442695040888963407ULL;
                return static_cast<double>(s >> 11) * (1.0 / 9007199254740992.0);
            }
        };
    }

    bool is_coastal(const std::vector<unsigned char>& m, int W, int H, int x, int y)
    {
        if (m[static_cast<std::size_t>(y) * W + x] != 1) return false;
        return m[static_cast<std::size_t>(y) * W + (x + 1) % W] == 0 || m[static_cast<std::size_t>(y) * W + (x - 1 + W) % W] == 0 ||
               (y > 0 && m[static_cast<std::size_t>(y - 1) * W + x] == 0) || (y < H - 1 && m[static_cast<std::size_t>(y + 1) * W + x] == 0);
    }

    void reference_advect(const Problem& c, const std::vector<double>& in, std::vector<double>& out)
    {
        const int W = c.width, H = c.height;
        const StencilParams& p = c.params;
        out.resize(in.size());
        for (int y = 0; y < H; ++y)
            for (int x = 0; x < W; ++x)
            {
                const std::size_t i = static_cast<std::size_t>(y) * W + x;
                if (c.mask[i] == 0) { out[i] = in[i]; continue; }
                const double lat = (y - H / 2.0) * p.dlat;
                const double dx = p.radius * std::cos(lat) * p.dlon;
                const double dy = p.radius * p.dlat;
                const std::size_t row = static_cast<std::size_t>(y) * W;
                const std::size_t xp = row + (x + 1) % W, xm = row + (x - 1 + W) % W;
                double uc = c.u[i];
                if (p.kappa * p.dt > kDiffusionCap * dx * dx)
                {
                    const double um = kAdvectionCap * dx / p.dt;
                    uc = std::max(-um, std::min(um, uc));
                }
                const double ddx = (in[xp] - in[xm]) / (2.0 * dx);
                const double ddy = (y == 0 || y == H - 1) ? 0.0 : (in[i + W] - in[i - W]) / (2.0 * dy);
                const double adv = -(uc * ddx + c.v[i] * ddy);
                const double d2x = (in[xp] - 2.0 * in[i] + in[xm]) / (dx * dx);
                const double d2y = (y > 0 && y < H - 1) ? (in[i + W] - 2.0 * in[i] + in[i - W]) / (dy * dy) : 0.0;
                const double kx = std::min(p.kappa, kDiffusionCap * dx * dx / p.dt);
                const double n = in[i] + p.dt * (adv + (kx * d2x + p.kappa * d2y));
                out[i] = std::max(0.0, std::min(1.0, n));
            }
    }

    void reference_blend(const std::vector<unsigned char>& m, int W, int H, double w,
                         const std::vector<double>& in, std::vector<double>& out)
    {
        out.resize(in.size());
        for (int y = 0; y < H; ++y)
            for (int x = 0; x < W; ++x)
            {
                const std::size_t i = static_cast<std::size_t>(y) * W + x;
                out[i] = in[i];
                if (!is_coastal(m, W, H, x, y)) continue;
                // Neighbour order east, west, north (y-1), south (y+1): the kernel's summation order.
                double s = 0;
                int n = 0;
                const int nb[4][2] = {{(x + 1) % W, y}, {(x - 1 + W) % W, y}, {x, y - 1}, {x, y + 1}};
                for (const auto& q : nb)
                {
                    if (q[1] < 0 || q[1] >= H) continue;
                    const std::size_t j = static_cast<std::size_t>(q[1]) * W + q[0];
                    if (m[j] == 1) { s += in[j]; ++n; }
                }
                if (n > 0) out[i] = w * in[i] + (1.0 - w) * (s / n);
            }
    }

    void reference_run(const Problem& c, std::vector<double>& T, std::vector<double>& acc)
    {
        T = c.field;
        acc.assign(T.size(), 0.0);
        std::vector<double> a(T.size());
        for (int s = 0; s < c.steps; ++s)
        {
            reference_advect(c, T, a);
            reference_blend(c.mask, c.width, c.height, c.params.coast_self_weight, a, T);
            for (std::size_t i = 0; i < T.size(); ++i)
                if (c.mask[i] == 1) acc[i] += T[i];
        }
    }

    double perturbation_growth(const Problem& c, const std::vector<double>& refT)
    {
        if (c.steps <= 1) return 1.0;
        Problem p = c;
        PerturbationLcg r(4242);
        double d0 = 0;
        for (std::size_t i = 0; i < p.field.size(); ++i)
            if (p.mask[i] == 1)
            {
                p.field[i] = std::nextafter(c.field[i], r.next() < 0.5 ? 0.0 : 1.0);
                d0 = std::max(d0, std::fabs(p.field[i] - c.field[i]));
            }
        std::vector<double> pT, pA;
        reference_run(p, pT, pA);
        double d = 0;
        for (std::size_t i = 0; i < pT.size(); ++i) d = std::max(d, std::fabs(pT[i] - refT[i]));
        return d0 > 0 ? std::max(1.0, d / d0) : 1.0;
    }
}
