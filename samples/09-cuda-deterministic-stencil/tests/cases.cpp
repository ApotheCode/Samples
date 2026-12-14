// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-09-15, M-09-16, M-09-17, M-09-18, M-09-19

#include "cases.hpp"

#include <algorithm>
#include <cmath>
#include <cstddef>
#include <cstdio>

namespace tracer_stencil_test
{
    using tracer_stencil::kAdvectionCap;
    using tracer_stencil::kDiffusionCap;
    using tracer_stencil::StencilParams;

    namespace
    {
        const double kPi = 3.14159265358979323846;

        // Scientific notation for the closed-form notes (std::to_string prints 6 fixed decimals).
        std::string sci(double v)
        {
            char b[32];
            std::snprintf(b, sizeof b, "%.3e", v);
            return b;
        }

        std::size_t at(const Problem& p, int x, int y) { return static_cast<std::size_t>(y) * p.width + x; }

        Case base(const std::string& name, int w, int h, int steps, std::uint64_t seed, bool random_field = true)
        {
            Case c;
            Problem& p = c.p;
            p.name = name;
            p.width = w;
            p.height = h;
            p.steps = steps;
            p.params = test_params(w, h);
            const std::size_t N = static_cast<std::size_t>(w) * h;
            p.mask.assign(N, 1);
            p.field.assign(N, 0.5);
            p.u.assign(N, 0.0);
            p.v.assign(N, 0.0);
            Lcg r(seed);
            for (std::size_t i = 0; i < N; ++i)
            {
                if (random_field) p.field[i] = 0.15 + 0.7 * r.next();
                p.u[i] = 2.0 * r.next() - 1.0;  // m/s
                p.v[i] = 2.0 * r.next() - 1.0;
            }
            return c;
        }

        // Smoothed value noise on three octaves, thresholded at the requested ocean fraction.
        void fractal_mask(Problem& p, std::uint64_t seed, double ocean_fraction)
        {
            const int W = p.width, H = p.height;
            std::vector<double> f(static_cast<std::size_t>(W) * H, 0.0);
            Lcg r(seed);
            for (int oct = 0; oct < 3; ++oct)
            {
                const int gs = 4 << (oct * 2);
                const int gw = W / gs + 2, gh = H / gs + 2;
                std::vector<double> g(static_cast<std::size_t>(gw) * gh);
                for (auto& q : g) q = r.next();
                auto G = [&](int a, int b) { return g[static_cast<std::size_t>(b % gh) * gw + (a % (gw - 1))]; };
                for (int y = 0; y < H; ++y)
                    for (int x = 0; x < W; ++x)
                    {
                        const double fx = static_cast<double>(x) / gs, fy = static_cast<double>(y) / gs;
                        const int ix = static_cast<int>(fx), iy = static_cast<int>(fy);
                        const double tx = fx - ix, ty = fy - iy;
                        f[static_cast<std::size_t>(y) * W + x] +=
                            (G(ix, iy) * (1 - tx) * (1 - ty) + G(ix + 1, iy) * tx * (1 - ty) + G(ix, iy + 1) * (1 - tx) * ty +
                             G(ix + 1, iy + 1) * tx * ty) / (1 << oct);
                    }
            }
            std::vector<double> s = f;
            const std::size_t k = static_cast<std::size_t>(ocean_fraction * static_cast<double>(s.size()));
            std::nth_element(s.begin(), s.begin() + static_cast<std::ptrdiff_t>(k), s.end());
            const double thr = s[k];
            for (std::size_t i = 0; i < f.size(); ++i) p.mask[i] = f[i] < thr ? 1 : 0;
        }

        // The post-advection field of the LAST step (the input of the last blend), from the reference.
        std::vector<double> last_advected(const Problem& p)
        {
            Problem before = p;
            before.steps = p.steps - 1;
            std::vector<double> T, acc, a;
            tracer_stencil::reference_run(before, T, acc);
            tracer_stencil::reference_advect(p, T, a);
            return a;
        }
    }

    StencilParams test_params(int w, int h)
    {
        // Neutral, illustrative values (not calibrated to any physical system). The polar caps
        // bind on row 0 of every grid, and within a few rows of the pole on the large grid.
        StencilParams p{};
        p.kappa = 200.0;            // m^2/s
        p.dt = 1800.0;              // s
        p.radius = 6.0e6;           // m
        p.dlon = 2.0 * kPi / w;
        p.dlat = kPi / h;
        p.coast_self_weight = 0.8;  // own value 0.8, ocean-neighbour mean 0.2
        return p;
    }

    double tolerance_for(const Problem& p, double growth) { return kTolStep * p.steps * growth; }

    std::size_t coastal_cells(const Problem& p)
    {
        std::size_t n = 0;
        for (int y = 0; y < p.height; ++y)
            for (int x = 0; x < p.width; ++x) n += tracer_stencil::is_coastal(p.mask, p.width, p.height, x, y);
        return n;
    }

    std::vector<Case> build_cases(bool include_large)
    {
        std::vector<Case> cs;
        {  // 1. Uniform field: a constant must be preserved (gradients vanish; the blend of equal values is the value).
            Case c = base("uniform_field", 96, 48, 20, 1, false);
            fractal_mask(c.p, 11, 0.6);
            c.closed_form = [](const Case& k, const std::vector<double>& T, std::string& why) {
                double m = 0;
                for (double t : T) m = std::max(m, std::fabs(t - 0.5));
                why = "max |T-0.5| = " + sci(m);
                return m <= 4e-16 * k.p.steps;
            };
            cs.push_back(c);
        }
        {  // 2. Known gradient: T = a + b sin(kx), uniform u, one step, compared with the closed-form centred
           //    differences (sin(k(x+1)) - sin(k(x-1)) = 2 sin k cos kx; second difference = -4 sin^2(k/2) sin kx),
           //    not with the stencil code.
            Case c = base("known_gradient", 128, 64, 1, 2, false);
            for (int y = 0; y < c.p.height; ++y)
                for (int x = 0; x < c.p.width; ++x)
                {
                    const std::size_t i = at(c.p, x, y);
                    c.p.field[i] = 0.5 + 0.1 * std::sin(2 * kPi * x / c.p.width);
                    c.p.u[i] = 0.3;
                    c.p.v[i] = 0.0;
                }
            c.closed_form = [](const Case& k, const std::vector<double>& T, std::string& why) {
                const double kk = 2 * kPi / k.p.width;
                double m = 0;
                for (int y = 0; y < k.p.height; ++y)
                    for (int x = 0; x < k.p.width; ++x)
                    {
                        const StencilParams& p = k.p.params;
                        const double lat = (y - k.p.height / 2.0) * p.dlat, dx = p.radius * std::cos(lat) * p.dlon;
                        double uc = 0.3;
                        if (p.kappa * p.dt > kDiffusionCap * dx * dx) uc = std::min(uc, kAdvectionCap * dx / p.dt);
                        const double kx = std::min(p.kappa, kDiffusionCap * dx * dx / p.dt);
                        const double ddx = 0.1 * std::sin(kk) * std::cos(kk * x) / dx;
                        const double d2x = -4.0 * 0.1 * std::sin(kk / 2) * std::sin(kk / 2) * std::sin(kk * x) / (dx * dx);
                        const double e = std::max(0.0, std::min(1.0, 0.5 + 0.1 * std::sin(kk * x) + p.dt * (-uc * ddx + kx * d2x)));
                        m = std::max(m, std::fabs(T[at(k.p, x, y)] - e));
                    }
                why = "max |T - closed form| = " + sci(m);
                return m <= 1e-13;
            };
            cs.push_back(c);
        }
        {  // 3. Conservation: u = v = 0 and a field varying only in longitude, so only zonal diffusion acts, and its
           //    periodic stencil conserves every row sum (no coast, no clamp). Checked to rounding.
            Case c = base("zonal_diffusion_conservation", 128, 64, 50, 3, false);
            for (int y = 0; y < c.p.height; ++y)
                for (int x = 0; x < c.p.width; ++x)
                {
                    const std::size_t i = at(c.p, x, y);
                    c.p.field[i] = 0.5 + 0.2 * std::sin(2 * kPi * 3 * x / c.p.width) + 0.05 * std::cos(2 * kPi * 7 * x / c.p.width);
                    c.p.u[i] = 0;
                    c.p.v[i] = 0;
                }
            c.closed_form = [](const Case& k, const std::vector<double>& T, std::string& why) {
                double m = 0;
                for (int y = 0; y < k.p.height; ++y)
                {
                    double s0 = 0, s1 = 0;
                    for (int x = 0; x < k.p.width; ++x)
                    {
                        s0 += k.p.field[at(k.p, x, y)];
                        s1 += T[at(k.p, x, y)];
                    }
                    m = std::max(m, std::fabs(s1 - s0));
                }
                why = "max |row sum change| = " + sci(m);
                return m <= 1e-12;
            };
            cs.push_back(c);
        }
        {  // 4. An isolated ocean cell (no ocean neighbour: the blend must leave it unchanged) and two isolated pairs,
           //    one zonal and one meridional (each cell is coastal with exactly the other as its ocean neighbour: the
           //    minimal case in which an in-place blend races). One step, so the closed form uses the reference's
           //    post-advection field directly.
            Case c = base("isolated_cells", 32, 16, 1, 4);
            std::fill(c.p.mask.begin(), c.p.mask.end(), static_cast<unsigned char>(0));
            c.p.mask[at(c.p, 10, 8)] = 1;
            c.p.mask[at(c.p, 20, 5)] = 1;
            c.p.mask[at(c.p, 21, 5)] = 1;
            c.p.mask[at(c.p, 5, 12)] = 1;
            c.p.mask[at(c.p, 5, 13)] = 1;
            c.closed_form = [](const Case& k, const std::vector<double>& T, std::string& why) {
                const std::vector<double> a = last_advected(k.p);
                const double w = k.p.params.coast_self_weight;
                const std::size_t single = at(k.p, 10, 8);
                const std::size_t pairs[2][2] = {{at(k.p, 20, 5), at(k.p, 21, 5)}, {at(k.p, 5, 12), at(k.p, 5, 13)}};
                double worst = std::fabs(T[single] - a[single]);  // blend leaves the isolated cell unchanged
                double least_change = 1.0;
                for (const auto& pr : pairs)
                    for (int s = 0; s < 2; ++s)
                    {
                        const std::size_t i = pr[s], j = pr[1 - s];
                        const double e = w * a[i] + (1.0 - w) * a[j];
                        worst = std::max(worst, std::fabs(T[i] - e));
                        least_change = std::min(least_change, std::fabs(T[i] - a[i]));
                    }
                why = "max |T - closed form| = " + sci(worst) + ", min pair-cell blend change = " + sci(least_change);
                return worst <= 1e-15 && least_change > 1e-12;
            };
            cs.push_back(c);
        }
        {  // 5. Narrow coastal passages: a 1-cell-wide meandering channel (every cell coastal, two ocean neighbours)
           //    and a 2-cell-wide strait.
            Case c = base("narrow_passages", 96, 48, 20, 5);
            std::fill(c.p.mask.begin(), c.p.mask.end(), static_cast<unsigned char>(0));
            for (int x = 5; x < 90; ++x) c.p.mask[at(c.p, x, 10)] = 1;
            for (int y = 10; y < 40; ++y) c.p.mask[at(c.p, 89, y)] = 1;
            for (int x = 20; x <= 89; ++x) c.p.mask[at(c.p, x, 39)] = 1;
            for (int y = 15; y < 35; ++y)
            {
                c.p.mask[at(c.p, 40, y)] = 1;
                c.p.mask[at(c.p, 41, y)] = 1;
            }
            cs.push_back(c);
        }
        {  // 6. Complex fractal coastline (60 % ocean).
            Case c = base("complex_coastline", 256, 128, 30, 6);
            fractal_mask(c.p, 66, 0.6);
            cs.push_back(c);
        }
        {  // 7. Island chains: single-cell islands every third cell along two rows and along a diagonal.
            Case c = base("island_chains", 96, 48, 20, 7);
            for (int x = 0; x < 96; x += 3)
            {
                c.p.mask[at(c.p, x, 12)] = 0;
                c.p.mask[at(c.p, (x + 1) % 96, 30)] = 0;
            }
            for (int k = 0; k < 40; k += 2) c.p.mask[at(c.p, (k * 2) % 96, k + 4)] = 0;
            cs.push_back(c);
        }
        {  // 8. Polar coastlines: land on the first and last rows over half the longitudes and ocean elsewhere (the blend
           //    must not read beyond the grid), with a coastline one row in from each pole.
            Case c = base("polar_coastlines", 96, 48, 20, 8);
            for (int x = 0; x < 48; ++x)
            {
                c.p.mask[at(c.p, x, 0)] = 0;
                c.p.mask[at(c.p, x, 1)] = 0;
                c.p.mask[at(c.p, x + 48, 47)] = 0;
            }
            for (int x = 30; x < 70; ++x) c.p.mask[at(c.p, x, 46)] = 0;
            cs.push_back(c);
        }
        {  // 9. Longitude seam: a land block across x = 0, and an ocean cell at x = 0 whose ONLY land neighbour is at x = W-1.
            Case c = base("longitude_seam", 96, 48, 1, 9);
            for (int y = 10; y < 20; ++y)
                for (int x : {93, 94, 95, 0, 1, 2}) c.p.mask[at(c.p, x, y)] = 0;
            c.p.mask[at(c.p, 95, 30)] = 0;  // cell (0,30) is coastal only through the seam
            c.closed_form = [](const Case& k, const std::vector<double>& T, std::string& why) {
                // One-step blend of cell (0,30): w a0 + (1-w) mean(a(1,30), a(0,29), a(0,31)) of the advected field.
                const std::vector<double> a = last_advected(k.p);
                const double w = k.p.params.coast_self_weight;
                const double e = w * a[at(k.p, 0, 30)] + (1.0 - w) * ((a[at(k.p, 1, 30)] + a[at(k.p, 0, 29)] + a[at(k.p, 0, 31)]) / 3.0);
                const double d = std::fabs(T[at(k.p, 0, 30)] - e);
                why = "seam cell |T - closed form| = " + sci(d);
                return d <= 1e-15 && std::fabs(T[at(k.p, 0, 30)] - a[at(k.p, 0, 30)]) > 1e-12;
            };
            cs.push_back(c);
        }
        {  // 10. Mixed coastal neighbourhoods: 2x2 checkerboard blocks plus random single cells (1-3 ocean neighbours).
            Case c = base("mixed_neighbourhoods", 96, 48, 20, 10);
            Lcg r(1010);
            for (int y = 0; y < 48; ++y)
                for (int x = 0; x < 96; ++x)
                {
                    const bool land = (((x / 2) + (y / 2)) % 2 == 0) || r.next() < 0.1;
                    c.p.mask[at(c.p, x, y)] = land ? 0 : 1;
                }
            cs.push_back(c);
        }
        {  // 11. Sharp front: T = 1 on the middle half of the longitudes, 0 elsewhere, uniform eastward u, all ocean.
           //     Centred advection overshoots at both edges, so the [0,1] clamp must act: after one step the cell
           //     west of the rising edge is exactly 0 and the cell west of the falling edge is exactly 1. Row 0 is
           //     excluded from that check: there both polar caps bind, and at an edge cell the capped advection
           //     (C/2 = 0.25) and the capped diffusion (r_x = 0.25) cancel to within rounding.
            Case c = base("sharp_front", 128, 64, 1, 13, false);
            for (int y = 0; y < c.p.height; ++y)
                for (int x = 0; x < c.p.width; ++x)
                {
                    const std::size_t i = at(c.p, x, y);
                    c.p.field[i] = (x >= 32 && x < 96) ? 1.0 : 0.0;
                    c.p.u[i] = 1.0;
                    c.p.v[i] = 0.0;
                }
            c.closed_form = [](const Case& k, const std::vector<double>& T, std::string& why) {
                std::size_t wrong = 0, outside = 0;
                for (int y = 1; y < k.p.height; ++y)
                {
                    wrong += T[at(k.p, 31, y)] != 0.0;
                    wrong += T[at(k.p, 95, y)] != 1.0;
                }
                for (double t : T) outside += !(t >= 0.0 && t <= 1.0);
                why = "edge cells not clamped: " + std::to_string(wrong) + ", values outside [0,1]: " + std::to_string(outside);
                return wrong == 0 && outside == 0;
            };
            cs.push_back(c);
        }
        if (include_large)
        {  // 12. Large synthetic grid (2048 x 1024, 8192 blocks of 16 x 16), fractal coastline (70 % ocean).
            Case c = base("large_grid", 2048, 1024, 3, 12);
            fractal_mask(c.p, 1212, 0.7);
            cs.push_back(c);
        }
        return cs;
    }
}
