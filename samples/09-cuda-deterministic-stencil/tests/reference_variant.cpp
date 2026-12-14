// @provenance new

#include "reference_variant.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>

namespace tracer_stencil_test
{
    using tracer_stencil::kAdvectionCap;
    using tracer_stencil::kDiffusionCap;
    using tracer_stencil::Problem;
    using tracer_stencil::StencilParams;

    namespace
    {
        // a*b + c, fused when contraction is emulated.
        double mad(bool fused, double a, double b, double c) { return fused ? std::fma(a, b, c) : a * b + c; }

        int east(const Variant& v, int x, int W) { return v.seam_not_periodic ? std::min(x + 1, W - 1) : (x + 1) % W; }
        int west(const Variant& v, int x, int W) { return v.seam_not_periodic ? std::max(x - 1, 0) : (x - 1 + W) % W; }

        void advect(const Problem& c, const Variant& v, const std::vector<double>& in, std::vector<double>& out)
        {
            const int W = c.width, H = c.height;
            const StencilParams& p = c.params;
            const double kappa = p.kappa * v.kappa_scale;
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
                    const std::size_t xp = row + east(v, x, W), xm = row + west(v, x, W);
                    double uc = c.u[i];
                    if (kappa * p.dt > kDiffusionCap * dx * dx)
                    {
                        const double um = kAdvectionCap * dx / p.dt;
                        uc = std::max(-um, std::min(um, uc));
                    }
                    const double ddx = (in[xp] - in[xm]) / (2.0 * dx);
                    const double ddy = (y == 0 || y == H - 1) ? 0.0 : (in[i + W] - in[i - W]) / (2.0 * dy);
                    double adv = -mad(v.fma, uc, ddx, c.v[i] * ddy);
                    if (v.advection_sign_flipped) adv = -adv;
                    const double d2x = (mad(v.fma, -2.0, in[i], in[xp]) + in[xm]) / (dx * dx);
                    const double d2y = (y > 0 && y < H - 1) ? (mad(v.fma, -2.0, in[i], in[i + W]) + in[i - W]) / (dy * dy) : 0.0;
                    const double kx = v.diffusion_cap_removed ? kappa : std::min(kappa, kDiffusionCap * dx * dx / p.dt);
                    const double n = mad(v.fma, p.dt, adv + mad(v.fma, kx, d2x, kappa * d2y), in[i]);
                    out[i] = v.clamp_removed ? n : std::max(0.0, std::min(1.0, n));
                }
        }

        bool coastal(const Variant& v, const std::vector<unsigned char>& m, int W, int H, int x, int y)
        {
            if (m[static_cast<std::size_t>(y) * W + x] != 1) return false;
            return m[static_cast<std::size_t>(y) * W + east(v, x, W)] == 0 || m[static_cast<std::size_t>(y) * W + west(v, x, W)] == 0 ||
                   (y > 0 && m[static_cast<std::size_t>(y - 1) * W + x] == 0) || (y < H - 1 && m[static_cast<std::size_t>(y + 1) * W + x] == 0);
        }

        void blend(const Problem& c, const Variant& v, const std::vector<double>& in, std::vector<double>& out)
        {
            const int W = c.width, H = c.height;
            const double w = c.params.coast_self_weight + v.weight_offset;
            out = in;
            if (v.blend_omitted) return;
            for (int y = 0; y < H; ++y)
                for (int x = 0; x < W; ++x)
                {
                    const std::size_t i = static_cast<std::size_t>(y) * W + x;
                    if (!coastal(v, c.mask, W, H, x, y)) continue;
                    double s = 0;
                    int n = 0;
                    const int nb[4][2] = {{east(v, x, W), y}, {west(v, x, W), y}, {x, y - 1}, {x, y + 1}};
                    for (const auto& q : nb)
                    {
                        if (q[1] < 0 || q[1] >= H) continue;
                        if (v.seam_not_periodic && q[0] == x && q[1] == y) continue;  // a clamped neighbour is the cell itself
                        const std::size_t j = static_cast<std::size_t>(q[1]) * W + q[0];
                        if (c.mask[j] == 1) { s += in[j]; ++n; }
                    }
                    if (n > 0) out[i] = mad(v.fma, w, in[i], (1.0 - w) * (s / n));
                }
        }
    }

    void variant_run(const Problem& c, const Variant& v, std::vector<double>& T, std::vector<double>& acc)
    {
        T = c.field;
        acc.assign(T.size(), 0.0);
        std::vector<double> a(T.size());
        for (int s = 0; s < c.steps; ++s)
        {
            advect(c, v, T, a);
            blend(c, v, a, T);
            for (std::size_t i = 0; i < T.size(); ++i)
                if (c.mask[i] == 1) acc[i] += T[i];
        }
    }
}
