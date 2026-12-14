// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-07-27, M-07-28, M-07-29, M-07-30, M-07-31, M-07-32, M-07-36, M-07-38

// The analytic gates. They show that the spherical field fixes the two measured
// topology defects of the torus field, and they measure the torus field beside it,
// so that each improvement is a number rather than a claim.
//
// Every assertion is a PROPERTY of the coordinate system or of the specification,
// not a pinned output value: no golden literal appears here. The constants that do
// appear are geometric targets (cos(latitude), chord lengths, the sqrt(231/181)
// identity) or statistical margins stated beside the assertion.

#include "test_support.hpp"

#include "lattice_noise/sphere_noise.hpp"
#include "lattice_noise/torus_noise.hpp"

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <initializer_list>
#include <vector>

namespace lattice_noise_test
{
    using namespace lattice_noise;

    namespace
    {
        constexpr double kPi = 3.14159265358979323846;
        constexpr int kW = 256, kH = 128;

        double lat_of_row(int y, int h) { return 90.0 - ((static_cast<double>(y) + 0.5) / h) * 180.0; }
        double deg_to_rad(double d) { return d * (kPi / 180.0); }

        /** Mean absolute difference between longitudinally adjacent cells of one row ("along-row roughness"). */
        double row_roughness_sphere(int y, int w, int h, std::int32_t period_x, std::int32_t oct, std::uint64_t seed)
        {
            const double v = (static_cast<double>(y) + 0.5) / h;
            double prev = fbm_sphere(sphere_from_uv(0.0, v), period_x, oct, 0.5, seed);
            const double first = prev;
            double sum = 0.0;
            for (int x = 1; x < w; ++x)
            {
                const double u = static_cast<double>(x) / w;
                const double cur = fbm_sphere(sphere_from_uv(u, v), period_x, oct, 0.5, seed);
                sum += std::abs(cur - prev);
                prev = cur;
            }
            sum += std::abs(first - prev); // close the ring
            return sum / w;
        }

        double row_roughness_torus(int y, int w, int h, std::int32_t px, std::int32_t py, std::int32_t oct, std::uint64_t seed)
        {
            const double v = (static_cast<double>(y) + 0.5) / h;
            double prev = fbm_periodic(0.0, v, px, py, oct, 0.5, seed);
            const double first = prev;
            double sum = 0.0;
            for (int x = 1; x < w; ++x)
            {
                const double u = static_cast<double>(x) / w;
                const double cur = fbm_periodic(u, v, px, py, oct, 0.5, seed);
                sum += std::abs(cur - prev);
                prev = cur;
            }
            sum += std::abs(first - prev);
            return sum / w;
        }

        /** Pearson correlation between two rows sampled at matching longitudes. */
        double row_correlation(const std::vector<double>& a, const std::vector<double>& b)
        {
            const std::size_t n = a.size();
            if (n != b.size() || n < 2) { return 0.0; }
            double ma = 0.0, mb = 0.0;
            for (std::size_t i = 0; i < n; ++i) { ma += a[i]; mb += b[i]; }
            ma /= static_cast<double>(n);
            mb /= static_cast<double>(n);
            double sab = 0.0, saa = 0.0, sbb = 0.0;
            for (std::size_t i = 0; i < n; ++i)
            {
                const double da = a[i] - ma, db = b[i] - mb;
                sab += da * db; saa += da * da; sbb += db * db;
            }
            const double d = std::sqrt(saa * sbb);
            return d > 1e-300 ? (sab / d) : 0.0;
        }

        std::vector<double> row_sphere(int y, int w, int h, std::int32_t period_x, std::int32_t oct, std::uint64_t seed)
        {
            std::vector<double> r;
            r.reserve(static_cast<std::size_t>(w));
            const double v = (static_cast<double>(y) + 0.5) / h;
            for (int x = 0; x < w; ++x) { r.push_back(fbm_sphere(sphere_from_uv(static_cast<double>(x) / w, v), period_x, oct, 0.5, seed)); }
            return r;
        }

        std::vector<double> row_torus(int y, int w, int h, std::int32_t px, std::int32_t py, std::int32_t oct, std::uint64_t seed)
        {
            std::vector<double> r;
            r.reserve(static_cast<std::size_t>(w));
            const double v = (static_cast<double>(y) + 0.5) / h;
            for (int x = 0; x < w; ++x) { r.push_back(fbm_periodic(static_cast<double>(x) / w, v, px, py, oct, 0.5, seed)); }
            return r;
        }
    }

    // =============================================================================
    // 1) NORTH/SOUTH DECORRELATION (ctest name: hemisphere_independence).
    // =============================================================================
    void gate_hemisphere_independence(Checker& c)
    {
        // The torus field is periodic in v, so rows 0 and H-1 sit 1/H apart in wrapped
        // v (lattice-adjacent) and the two polar regions come out near-identical. The
        // sphere has no v period, so they are different points, and the gate checks that
        // they are no more correlated than a different-seed null.
        //
        // WHAT IS MEASURED. Despite the gate's name, it tests decorrelation, not statistical
        // independence. The statistic is the Pearson (linear) correlation of two rows,
        // averaged with its sign over 24 seeds, and the property check is
        // |mean| <= |null mean| + 0.20. Zero linear correlation does not imply independence,
        // and a finite sample establishes neither.
        //
        // WHICH ROWS. Correlation between two near-CONSTANT signals measures rounding
        // residue, and on the spherical field the pole rows are almost constant by design.
        // So the comparison uses the mirror pair rows 4 and H-5: still deep in the polar
        // cap (latitude +-83.7 degrees), still lattice-adjacent under the torus v wrap
        // (|dv| = 0.070, 0.21 of a period-3 cell), so they still show the defect, but they
        // carry real variance on both fields. A variance guard makes that explicit.
        //
        // WHICH STATISTIC. A period-6 row carries only about 10 independent features, so
        // the per-seed correlation has a large standard error, and |r| around 0.6 is
        // ordinary under the null. The signature of a SYSTEMATIC effect is that its sign
        // does not flip, so the statistic is the MEAN SIGNED correlation across seeds.
        //
        // THE NULL. The control samples the two rows from two DIFFERENT SEEDS: the second
        // is the first XOR a constant, and the lattice hash passes each seed through
        // SplitMix64. Fields of different seeds are decorrelated by that hash, not proven
        // independent, so the null is empirical: it is the mean correlation that two
        // unrelated-looking fields show over this sample.
        // A same-seed mirror pair at another latitude is not a null: a z-mirror pair at
        // latitude L is a chord of 2*sin(L) apart, so a +-45 degree pair sits CLOSER in
        // the lattice than the pair under test.
        const int seeds = 24;
        const int row_n = 4, row_s = kH - 5;
        double worst_sphere = 0.0, best_torus = 0.0, worst_control = 0.0, min_sphere_spread = 1e9;
        double sum_torus = 0.0, sum_sphere = 0.0, sum_control = 0.0;
        for (int s = 0; s < seeds; ++s)
        {
            // Base seed: the first 64 bits of the fractional part of sqrt(2), an arbitrary
            // publicly derivable constant. The gate's claim must hold for any seeds.
            const std::uint64_t seed = 0x6A09E667F3BCC908ull + static_cast<std::uint64_t>(s);

            const std::vector<double> tn = row_torus(row_n, kW, kH, 6, 3, 5, seed);
            const std::vector<double> ts = row_torus(row_s, kW, kH, 6, 3, 5, seed);
            const std::vector<double> sn = row_sphere(row_n, kW, kH, 6, 5, seed);
            const std::vector<double> ss = row_sphere(row_s, kW, kH, 6, 5, seed);

            const auto mm = std::minmax_element(sn.begin(), sn.end());
            const double spread = *mm.second - *mm.first;
            min_sphere_spread = std::min(min_sphere_spread, spread);

            const double corr_torus = row_correlation(tn, ts);
            const double corr_sphere = row_correlation(sn, ss);
            const double corr_control = row_correlation(row_sphere(row_n, kW, kH, 6, 5, seed),
                row_sphere(row_s, kW, kH, 6, 5, seed ^ 0xD1CE5EEDD1CE5EEDull));

            c.info("seed %2d corr(row %d, row %d): torus %+.4f sphere %+.4f | different-seed null %+.4f (sphere row spread %.5f)",
                s, row_n, row_s, corr_torus, corr_sphere, corr_control, spread);
            best_torus = std::max(best_torus, std::abs(corr_torus));
            worst_sphere = std::max(worst_sphere, std::abs(corr_sphere));
            worst_control = std::max(worst_control, std::abs(corr_control));
            sum_torus += corr_torus; sum_sphere += corr_sphere; sum_control += corr_control;
        }
        const double mean_torus = sum_torus / seeds;
        const double mean_sphere = sum_sphere / seeds;
        const double mean_control = sum_control / seeds;
        c.info("mean signed corr over %d seeds: torus %+.4f | sphere %+.4f | null %+.4f (worst |r|: torus %.4f sphere %.4f null %.4f)",
            seeds, mean_torus, mean_sphere, mean_control, best_torus, worst_sphere, worst_control);

        c.check(min_sphere_spread > 0.01, "the compared rows carry real variance (min spread %.5f > 0.01), so correlation is meaningful", min_sphere_spread);
        // Non-vacuity: the torus field must exhibit the defect, or this proves nothing.
        c.check(mean_torus > 0.8, "the torus field IS systematically pole-coupled (mean r %+.4f > 0.8)", mean_torus);
        // The property: no more coupling than the different-seed null, plus a margin.
        c.check(std::abs(mean_sphere) <= std::abs(mean_control) + 0.20,
            "the sphere is no more pole-coupled than a different-seed null (|%+.4f| <= |%+.4f| + 0.20)", mean_sphere, mean_control);
        c.check(std::abs(mean_sphere) * 2.0 < mean_torus,
            "the sphere coupling is far weaker than the torus coupling (2 x %.4f < %.4f)", std::abs(mean_sphere), mean_torus);
    }

    // =============================================================================
    // 2) THE SPHERICAL METRIC: roughness must contract toward the pole.
    // =============================================================================
    void gate_metric(Checker& c)
    {
        // ANALYTIC PART. Adjacent samples of row y are a chord of 2*cos(lat)*sin(pi/W)
        // apart, so the ratio of a row's adjacent-sample chord to the equator's is
        // cos(lat) exactly, up to rounding. This checks the coordinate mapping itself.
        bool chord_ok = true;
        double worst_rel = 0.0;
        const double eq_chord = 2.0 * std::sin(kPi / kW); // equator: cos(0) = 1
        for (int y : { 0, 1, 2, 8, kH / 4, kH / 2 - 1 })
        {
            const double v = (static_cast<double>(y) + 0.5) / kH;
            const SphereDir a = sphere_from_uv(0.25, v);
            const SphereDir b = sphere_from_uv(0.25 + 1.0 / kW, v);
            const double chord = std::sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y) + (a.z - b.z) * (a.z - b.z));
            const double want = std::cos(deg_to_rad(lat_of_row(y, kH)));
            const double rel = std::abs(chord / eq_chord - want) / want;
            worst_rel = std::max(worst_rel, rel);
            if (rel > 1e-9) { chord_ok = false; }
        }
        c.check(chord_ok, "adjacent-sample chord ratio equals cos(latitude) on every tested row (worst relative error %.3e <= 1e-9)", worst_rel);

        // STATISTICAL PART. Along-row roughness must FALL toward the pole on the sphere,
        // while the torus field returns about 1 at every latitude.
        //
        // cos(lat) is reported here only as the naive reference. The like-for-like
        // comparison, at matched separations, is the isotropy gate.
        const std::uint64_t seed = 0xBEEF0001ull;
        const int eq_row = kH / 2;
        const double eq_sphere = row_roughness_sphere(eq_row, kW, kH, 6, 5, seed);
        const double eq_torus = row_roughness_torus(eq_row, kW, kH, 6, 3, 5, seed);

        bool monotone = true;
        double prev_sphere_ratio = 1e9;
        for (int y : { eq_row, kH / 4, 8, 2, 0 })
        {
            const double lat = lat_of_row(y, kH);
            const double cl = std::cos(deg_to_rad(lat));
            const double rt = row_roughness_torus(y, kW, kH, 6, 3, 5, seed) / std::max(eq_torus, 1e-12);
            const double rs = row_roughness_sphere(y, kW, kH, 6, 5, seed) / std::max(eq_sphere, 1e-12);
            c.info("row %3d lat %8.4f cos(lat) %10.6f torus ratio %8.4f sphere ratio %10.6f", y, lat, cl, rt, rs);
            if (y != eq_row && rs > prev_sphere_ratio + 1e-9) { monotone = false; }
            prev_sphere_ratio = rs;
        }

        const double pole_cos = std::cos(deg_to_rad(lat_of_row(0, kH)));
        const double pole_torus = row_roughness_torus(0, kW, kH, 6, 3, 5, seed) / std::max(eq_torus, 1e-12);
        const double pole_sphere = row_roughness_sphere(0, kW, kH, 6, 5, seed) / std::max(eq_sphere, 1e-12);
        c.info("pole row: naive cos(lat) reference %.6f; torus %.4f; sphere %.6f", pole_cos, pole_torus, pole_sphere);

        // Non-vacuity: the torus field must really lack the metric.
        c.check(pole_torus > 0.5, "the torus field lacks the metric (pole ratio %.4f > 0.5)", pole_torus);
        c.check(monotone, "sphere roughness contracts monotonically toward the pole");
        c.check(pole_sphere * 10.0 < pole_torus, "sphere pole roughness (%.6f) is at least 10x smaller than torus (%.4f)", pole_sphere, pole_torus);
    }

    // =============================================================================
    // 3) POLE AND SEAM BEHAVIOUR, RANGE, AND THE ANALYTIC CONSTANTS.
    // =============================================================================
    void gate_pole_and_seam(Checker& c)
    {
        const std::uint64_t seed = 0xC0FFEE01ull;

        // NO ARBITRARY LONGITUDE AT THE POLE. v = 0 is the pole itself: every longitude
        // is the SAME point, so the value must be identical. Exact equality.
        const double at_pole0 = fbm_sphere(sphere_from_uv(0.0, 0.0), 6, 5, 0.5, seed);
        bool pole_identical = true;
        for (int k = 1; k < 16; ++k)
        {
            if (fbm_sphere(sphere_from_uv(static_cast<double>(k) / 16.0, 0.0), 6, 5, 0.5, seed) != at_pole0) { pole_identical = false; }
        }
        c.check(pole_identical, "the NORTH pole has ONE value, independent of longitude");

        const double at_south0 = fbm_sphere(sphere_from_uv(0.0, 1.0), 6, 5, 0.5, seed);
        bool south_identical = true;
        for (int k = 1; k < 16; ++k)
        {
            if (fbm_sphere(sphere_from_uv(static_cast<double>(k) / 16.0, 1.0), 6, 5, 0.5, seed) != at_south0) { south_identical = false; }
        }
        c.check(south_identical, "the SOUTH pole has ONE value, independent of longitude");
        c.check(at_pole0 != at_south0, "the two poles are DIFFERENT values (north %.9f, south %.9f), not identified by a v wrap", at_pole0, at_south0);

        // Negative control for the single-pole-value checks: the torus field's v = 0 row is
        // an ordinary lattice row, so it takes a different value at each longitude (W
        // one-sided limits at the pole). The checks above can therefore fail.
        const double torus_pole0 = fbm_periodic(0.0, 0.0, 6, 3, 5, 0.5, seed);
        bool torus_pole_varies = false;
        for (int k = 1; k < 16; ++k)
        {
            if (fbm_periodic(static_cast<double>(k) / 16.0, 0.0, 6, 3, 5, 0.5, seed) != torus_pole0) { torus_pole_varies = true; }
        }
        c.check(torus_pole_varies, "control: the torus field's pole row is NOT one value, so the single-value checks can fail");

        // NO POLE OVERSHOOT (regression check for P07-D04). For every v strictly inside (0,1)
        // the latitude must stay within [-90, 90] degrees, so the point stays on the meridian
        // of its own longitude: cos(lat) >= 0, which is x >= 0 at u = 0. A pi rounded to
        // single precision is LARGER than pi, so (0.5 - v) * pi_single passes +-90 degrees
        // for v within about 1.4e-8 of either pole, and the point jumps to longitude + 180.
        // The control evaluates that variant and must see the overshoot.
        bool no_overshoot = true, control_overshoots = false;
        for (double v : { 1e-15, 1e-12, 1e-9, 5e-9, 1e-8 })
        {
            for (double vv : { v, 1.0 - v })
            {
                const SphereDir p = sphere_from_uv(0.0, vv);
                if (!(p.x >= 0.0) || std::abs(p.z) > 1.0) { no_overshoot = false; }
                if (sphere_from_uv_single_precision_pi(0.0, vv).x < 0.0) { control_overshoots = true; }
            }
        }
        c.check(no_overshoot, "no pole overshoot: cos(latitude) >= 0 and |z| <= 1 for v within 1e-8 of either pole");
        c.check(control_overshoots, "control: the same check detects the overshoot of a single-precision pi");

        // POLE CONTINUITY. Approaching the pole, the along-row spread must go to zero.
        double prev_spread = 1e9;
        bool shrinking = true;
        for (int h : { 128, 512, 2048, 8192 })
        {
            const double v = 0.5 / h;
            double lo = 1e9, hi = -1e9;
            for (int k = 0; k < 64; ++k)
            {
                const double val = fbm_sphere(sphere_from_uv(static_cast<double>(k) / 64.0, v), 6, 5, 0.5, seed);
                lo = std::min(lo, val); hi = std::max(hi, val);
            }
            c.info("pole continuity: H=%5d (lat %.5f) row spread %.9f", h, 90.0 - (0.5 / h) * 180.0, hi - lo);
            if (hi - lo > prev_spread + 1e-12) { shrinking = false; }
            prev_spread = hi - lo;
        }
        c.check(shrinking, "row spread shrinks monotonically as the row approaches the pole (continuity)");
        c.check(prev_spread < 1e-3, "the limiting spread is essentially zero (%.3e < 1e-3)", prev_spread);

        // LONGITUDE SEAM, POSITION. u = 0 and u = 1 are one point up to the rounding of
        // sin(2*pi), about 2.449e-16 in magnitude: x and z are equal, and y differs by at
        // most cos(lat) * |sin(2*pi)|. The bound 2.5e-16 is that analytic value plus margin.
        bool seam_position = true;
        double worst_dy = 0.0;
        for (int y = 0; y < kH; y += 7)
        {
            const double v = (static_cast<double>(y) + 0.5) / kH;
            const SphereDir a = sphere_from_uv(0.0, v);
            const SphereDir b = sphere_from_uv(1.0, v);
            worst_dy = std::max(worst_dy, std::abs(a.y - b.y));
            if (a.x != b.x || a.z != b.z || std::abs(a.y - b.y) > 2.5e-16) { seam_position = false; }
        }
        c.check(seam_position, "seam: u=0 and u=1 give the same x and z, and y within 2.5e-16 (worst |dy| %.3e)", worst_dy);

        // LONGITUDE SEAM, VALUE. The field is continuous across the seam.
        bool seam_value = true;
        double worst_seam = 0.0;
        for (int y = 0; y < kH; y += 7)
        {
            const double v = (static_cast<double>(y) + 0.5) / kH;
            const double a = fbm_sphere(sphere_from_uv(0.0, v), 6, 5, 0.5, seed);
            const double b = fbm_sphere(sphere_from_uv(1.0, v), 6, 5, 0.5, seed);
            worst_seam = std::max(worst_seam, std::abs(a - b));
            if (std::abs(a - b) > 1e-12) { seam_value = false; }
        }
        c.check(seam_value, "the longitude seam is continuous in value (worst |f(0,v) - f(1,v)| %.3e <= 1e-12)", worst_seam);

        // FINITENESS AND RANGE, everywhere including both poles. Ridged output is in
        // [0,1] for ANY parameters: each octave squares r = 1 - |2n - 1|, and since a single
        // octave n lies within [-0.0649, 1.0649], r lies within [-0.13, 1] and r^2 within
        // [0, 1]. fBm is checked at the test settings.
        bool finite = true, in_range = true, single_octave_bound = true;
        const double bound = 0.5 * (kTrilinearContrast - 1.0);
        for (int y = 0; y < kH; ++y)
        {
            for (int x = 0; x < kW; x += 13)
            {
                const double v = (static_cast<double>(y) + 0.5) / kH;
                const SphereDir p = sphere_from_uv(static_cast<double>(x) / kW, v);
                const double a = fbm_sphere(p, 6, 5, 0.5, seed);
                const double b = ridged_sphere(p, 8, 4, 0.5, seed);
                const double one = value3(p, 6.0 / (2.0 * kPi), seed);
                if (!std::isfinite(a) || !std::isfinite(b) || !std::isfinite(one)) { finite = false; }
                if (a < 0.0 || a > 1.0 || b < 0.0 || b > 1.0) { in_range = false; }
                if (one < -bound || one > 1.0 + bound) { single_octave_bound = false; }
            }
        }
        c.check(finite, "no NaN or Inf anywhere on the sphere, poles included");
        c.check(in_range, "fBm and ridged both stay within [0,1]");
        c.check(single_octave_bound, "a single octave stays within [-%.6f, 1 + %.6f], the analytic bound 0.5*(k-1)", bound, bound);

        // THE CONTRAST LITERAL IS sqrt(231/181) TO FULL DOUBLE PRECISION.
        const double k2 = kTrilinearContrast * kTrilinearContrast;
        c.check(std::abs(k2 - 231.0 / 181.0) <= 4.0 * 2.220446049250313e-16,
            "kTrilinearContrast^2 equals 231/181 within 4 ulp (difference %.3e)", k2 - 231.0 / 181.0);

        // WARP stays on the sphere and is defined AT the pole.
        const SphereDir wp = warp_sphere(sphere_from_uv(0.3, 0.0), 0.2, 5, 3, 0.5, seed);
        const double wlen = std::sqrt(wp.x * wp.x + wp.y * wp.y + wp.z * wp.z);
        c.check(std::abs(wlen - 1.0) < 1e-9, "the warped point is still ON the unit sphere (|P| = %.12f)", wlen);
        const SphereDir cp = curl_warp_sphere(sphere_from_uv(0.7, 1.0), 0.05, 5, 3, 0.5, seed);
        const double clen = std::sqrt(cp.x * cp.x + cp.y * cp.y + cp.z * cp.z);
        c.check(std::isfinite(clen) && std::abs(clen - 1.0) < 1e-9, "the curl-warped point at the south pole is finite and on the unit sphere (|P| = %.12f)", clen);

        // Large base periods do not overflow the torus octave ladder (64-bit periods).
        const double big = fbm_periodic(0.37, 0.61, 1 << 30, 1 << 30, 12, 0.5, seed);
        c.check(std::isfinite(big) && big >= 0.0 && big <= 1.0, "torus fBm with base period 2^30 and 12 octaves is finite and in [0,1] (%.6f)", big);
    }

    // =============================================================================
    // 4) ISOTROPY: equal separation must give equal |df| at the pole and the equator.
    // =============================================================================
    void gate_isotropy(Checker& c)
    {
        // The polar row is far smoother than the equatorial row. That is expected, but
        // "smoother" is not by itself evidence of correctness: an OVER-CONTRACTING field
        // would look the same on that statistic. The real question is whether the field
        // depends only on the DISTANCE between two points, not on WHERE they sit.
        const int samples = 512;
        const int seed_count = 12;
        const double pole_lat = lat_of_row(0, kH);
        const double cos_pole = std::cos(deg_to_rad(pole_lat));

        // AVERAGED OVER SEEDS, AND THAT IS NOT OPTIONAL. A polar row occupies a tiny disc
        // in x and y, so its samples sit at essentially ONE position inside a lattice
        // cell. Smootherstep's derivative there is 30t^2(1-t)^2, which ranges over
        // [0, 1.875] and averages 1, so a single seed measures one arbitrary draw.
        //
        // offset_removed selects the negative-control variant (tests/mutation_controls.cpp):
        // the same field with the per-seed lattice offset removed.
        auto field = [](const SphereDir& p, std::uint64_t seed, bool offset_removed) -> double
        {
            return offset_removed ? fbm_sphere_variant(p, 6, 5, 0.5, seed, false) : fbm_sphere(p, 6, 5, 0.5, seed);
        };
        auto mean_abs_delta = [&](double lat_deg, double arc, std::uint64_t seed, bool offset_removed) -> double
        {
            const double cl = std::cos(deg_to_rad(lat_deg));
            if (cl <= 1e-9) { return 0.0; }
            const double dlon_frac = (arc / cl) / (2.0 * kPi); // arc -> longitude fraction at this latitude
            double sum = 0.0;
            for (int i = 0; i < samples; ++i)
            {
                const double u = static_cast<double>(i) / samples;
                const double a = field(sphere_from_lat_lon(lat_deg, u), seed, offset_removed);
                const double b = field(sphere_from_lat_lon(lat_deg, u + dlon_frac), seed, offset_removed);
                sum += std::abs(b - a);
            }
            return sum / samples;
        };
        auto seed_of = [](int k) { return 0x15071234ull + static_cast<std::uint64_t>(k) * 0x9E3779B9ull; };
        auto mean_over_seeds = [&](double lat_deg, double arc, bool offset_removed = false) -> double
        {
            double acc = 0.0;
            for (int k = 0; k < seed_count; ++k) { acc += mean_abs_delta(lat_deg, arc, seed_of(k), offset_removed); }
            return acc / seed_count;
        };

        bool isotropic = true;
        // Separations must satisfy arc / cos(pole_lat) < pi, or the polar step wraps more than half the ring.
        for (double d : { 1e-4, 1e-3, 1e-2 })
        {
            const double eq = mean_over_seeds(0.0, d);
            const double po = mean_over_seeds(pole_lat, d);
            const double r = eq > 1e-15 ? (po / eq) : 0.0;
            c.info("arc %.5f | equator E|df| %15.10f | polar row E|df| %17.10f | ratio %.4f", d, eq, po, r);
            // A finite sample makes isotropy statistical; a factor of 2 either way is still
            // far tighter than the ~80x effect being ruled out.
            if (r < 0.5 || r > 2.0) { isotropic = false; }
        }
        c.check(isotropic, "the field is ISOTROPIC: equal separation gives equal |df| at the pole and the equator (ratios within 0.5..2)");

        // NEGATIVE CONTROL: THE PER-SEED LATTICE OFFSET. Without it the poles sit on exact
        // integer x and y lattice coordinates, where smootherstep's derivative vanishes, so
        // the polar neighbourhood is artificially flat. The same statistic must REJECT that
        // variant. The variant is first shown to be the library's own value3 and fbm_sphere,
        // bit for bit, when the offset is kept, so it differs in the offset alone.
        bool variant_exact = true;
        for (int k = 0; k <= 32; ++k)
        {
            const double u = static_cast<double>(k) * 0.123;
            for (double v : { 0.0, 0.002, 0.25, 0.5, 0.9, 1.0 })
            {
                const SphereDir p = sphere_from_uv(u, v);
                const std::uint64_t seed = seed_of(k % seed_count);
                if (value3_variant(p, 6.0 / (2.0 * kPi), seed, true) != value3(p, 6.0 / (2.0 * kPi), seed)) { variant_exact = false; }
                if (fbm_sphere_variant(p, 6, 5, 0.5, seed, true) != fbm_sphere(p, 6, 5, 0.5, seed)) { variant_exact = false; }
            }
        }
        c.check(variant_exact, "control variant with the offset kept is bit-identical to value3 and fbm_sphere");
        bool control_rejected = true;
        for (double d : { 1e-4, 1e-3, 1e-2 })
        {
            const double eq = mean_over_seeds(0.0, d, true);
            const double po = mean_over_seeds(pole_lat, d, true);
            const double r = eq > 1e-15 ? (po / eq) : 0.0;
            c.info("control without lattice offset: arc %.5f | equator E|df| %15.10f | polar row E|df| %17.10f | ratio %.4f", d, eq, po, r);
            if (r >= 0.5 && r <= 2.0) { control_rejected = false; }
        }
        c.check(control_rejected, "control: the isotropy statistic REJECTS the field without the per-seed lattice offset at every separation");

        // THE CORRECT COMPARATOR, DERIVED RATHER THAN ASSUMED. The along-row ratio of the
        // metric gate is |df| at the POLAR separation over |df| at the EQUATORIAL
        // separation. Measure both at the equator, where the field is well sampled, and
        // the prediction follows with no scaling assumption.
        const double sep_eq = (2.0 * kPi) / kW;
        const double sep_pole = sep_eq * cos_pole;
        const double df_eq_sep = mean_over_seeds(0.0, sep_eq);
        const double df_pole_sep = mean_over_seeds(0.0, sep_pole);
        const double predicted = df_eq_sep > 1e-15 ? (df_pole_sep / df_eq_sep) : 0.0;

        double meas_acc = 0.0;
        for (int k = 0; k < seed_count; ++k)
        {
            meas_acc += row_roughness_sphere(0, kW, kH, 6, 5, seed_of(k)) / std::max(row_roughness_sphere(kH / 2, kW, kH, 6, 5, seed_of(k)), 1e-15);
        }
        const double measured = meas_acc / seed_count;
        const double rel = predicted > 1e-15 ? (measured / predicted) : 0.0;
        const double pred_vs_cos = predicted / cos_pole;
        c.info("separations: equator %.8f polar %.8f (cos lat %.8f)", sep_eq, sep_pole, cos_pole);
        c.info("predicted row ratio %.8f | measured %.8f | cos(lat) %.8f", predicted, measured, cos_pole);

        c.check(rel > 0.33 && rel < 3.0, "the measured row ratio matches the separation-derived prediction (measured/predicted %.4f within 0.33..3)", rel);
        // At these small separations both rows are in the linear regime |df| ~ d * |grad f|,
        // so the prediction must land on cos(lat).
        c.check(pred_vs_cos > 0.5 && pred_vs_cos < 2.0, "the separation-derived prediction agrees with cos(lat) (predicted/cos %.4f within 0.5..2)", pred_vs_cos);
    }

    // =============================================================================
    // 5) DETERMINISM AND RESOLUTION STABILITY.
    // =============================================================================
    void gate_determinism(Checker& c)
    {
        const std::uint64_t seed = 0xD00D1234ull;

        // Bit-exact repeatability, and non-vacuity: the samples must actually vary.
        std::vector<double> a, b;
        for (int i = 0; i < 512; ++i)
        {
            const double u = static_cast<double>(i % 32) / 32.0;
            const double v = static_cast<double>(i / 32) / 16.0;
            a.push_back(fbm_sphere(sphere_from_uv(u, v), 6, 5, 0.5, seed));
            b.push_back(fbm_sphere(sphere_from_uv(u, v), 6, 5, 0.5, seed));
        }
        const auto mm = std::minmax_element(a.begin(), a.end());
        c.check(*mm.second - *mm.first > 0.05, "the sample set is NOT constant (spread %.6f > 0.05), so the comparison is not vacuous", *mm.second - *mm.first);
        c.check(a == b, "two evaluations are bit-identical");

        // Resolution stability: the pole ratio must not DEGRADE as the raster grows. This
        // is the property the torus field fails hardest.
        double first_torus_err = 0.0, last_torus_err = 0.0, worst_sphere_err = 0.0;
        int idx = 0;
        for (int h : { 128, 256, 512 })
        {
            const int w = h * 2;
            const double cl = std::cos(deg_to_rad(lat_of_row(0, h)));
            const double eq_t = row_roughness_torus(h / 2, w, h, 6, 3, 5, seed);
            const double eq_s = row_roughness_sphere(h / 2, w, h, 6, 5, seed);
            const double rt = row_roughness_torus(0, w, h, 6, 3, 5, seed) / std::max(eq_t, 1e-12);
            const double rs = row_roughness_sphere(0, w, h, 6, 5, seed) / std::max(eq_s, 1e-12);
            c.info("%4dx%-4d demanded cos(lat) %.8f torus ratio %.4f sphere ratio %.8f", w, h, cl, rt, rs);
            const double torus_err = rt / std::max(cl, 1e-12); // how many times too rough
            if (idx == 0) { first_torus_err = torus_err; }
            last_torus_err = torus_err;
            worst_sphere_err = std::max(worst_sphere_err, rs / std::max(cl, 1e-12));
            ++idx;
        }
        c.info("torus over-roughness %.0fx -> %.0fx with resolution; sphere worst %.2fx", first_torus_err, last_torus_err, worst_sphere_err);
        c.check(last_torus_err > first_torus_err * 1.5, "the torus field really does DEGRADE with resolution (%.0fx -> %.0fx)", first_torus_err, last_torus_err);
        c.check(worst_sphere_err < first_torus_err, "the sphere field does NOT degrade with resolution (worst %.2fx off geometry < %.0fx)", worst_sphere_err, first_torus_err);
    }
}
