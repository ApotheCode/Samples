// @provenance sanitised-adaptation
// @origin native-simulation-codebase
// @changes M-07-15, M-07-16, M-07-17, M-07-18, M-07-19, M-07-35

// Procedural noise fields ON THE SPHERE, by sampling a 3-D integer lattice at
// points of the unit sphere.
//
// WHY THIS EXISTS. torus_noise.hpp evaluates lattice noise on the unit TORUS
// [0,1)^2, and an equirectangular raster then pretends that the torus is a
// planet. It is not, and the tests measure the mismatch:
//
//   * NO SPHERICAL METRIC. The torus phase advances by 1/W per cell on EVERY row,
//     so two adjacent cells near a pole are as decorrelated as two at the equator,
//     although geometry puts them cos(latitude) times closer together. At 256x128
//     the first row's cos(latitude) is 0.0123, so the polar field is about 81 times
//     too rough, and the factor grows with resolution.
//   * WRONG TOPOLOGICAL IDENTIFICATION. The torus is periodic in V as well as U,
//     which identifies row 0 with row H-1. Crossing a pole on a sphere returns you
//     to the SAME hemisphere at longitude + 180 degrees; the V wrap returns you to
//     the OTHER hemisphere at the SAME longitude, so the two polar regions come out
//     near-duplicates.
//
// THE FIX IS THE COORDINATE SYSTEM, NOT A CORRECTION FACTOR. Sampling a 3-D lattice
// at a point ON the sphere fixes both defects structurally:
//
//   * There is no V period to wrap, so north and south are simply different points.
//   * Longitudinal contraction is automatic: near a pole the sampled positions
//     really are close together, so the field really is smoother there. No
//     cos(latitude) factor is applied anywhere; it falls out of the metric.
//   * Longitude periodicity is free: lon and lon + 2*pi are the same 3-D point up to
//     floating point. It is NOT bitwise exact. sin(2*pi) evaluates to about
//     -2.449e-16, not 0, so U = 0 and U = 1 differ by at most about 2.45e-16 in Y.
//     That is a tolerance, not an identity, and the seam gate asserts it as one.
//   * The pole is one point. Sampling AT it gives one value regardless of longitude,
//     so the field descends to a genuine function on S^2. The torus field does not:
//     it has W distinct one-sided limits at each pole.
//
// WHAT THIS DELIBERATELY DOES NOT CLAIM. It does not make a pole ROW constant, and
// must not: row 0 of a raster is a band spanning [90 - 180/H, 90] degrees, whose
// cells are wedges covering different longitudes, genuinely different places. What
// it guarantees is CONTINUITY: cells become more alike as latitude approaches the
// pole, at the rate the geometry demands.
//
// FREQUENCY CONTRACT. Callers express scale as PeriodX, the number of features
// around the equator, exactly as the torus API does. A great circle has arc length
// 2*pi on the unit sphere, so PeriodX features around it means a lattice frequency
// of PeriodX / (2*pi) cells per unit length. Equatorial feature size is therefore
// preserved by construction; only the polar behaviour changes.
//
// DETERMINISM. Pure integer-hash lattice noise over splitmix64 and hash_combine64,
// no RNG and no order-dependent accumulation. The integer lattice hashes are
// identical on every conforming compiler. The floating-point outputs call sin, cos
// and sqrt, so they are bit-reproducible on a FIXED toolchain and C runtime only;
// cross-compiler bit identity is not claimed.
//
// PRECONDITIONS. Inputs must be finite, and frequency times the coordinate must stay
// well inside the range of std::int64_t; a NaN or huge input makes the lattice-index
// conversion undefined.

#pragma once

#include <cstdint>

namespace lattice_noise
{
    /** A direction on (or, for gradient probes, near) the unit sphere. */
    struct SphereDir
    {
        double x = 0.0, y = 0.0, z = 0.0;
    };

    /**
     * Raster coordinates to a point on the unit sphere.
     *
     * u is the longitude fraction in [0,1) (it wraps); v is the latitude fraction in
     * [0,1], where v = 0 is the NORTH pole and v = 1 the south, matching a raster's
     * row order and its 90 - v*180 latitude convention. v is clamped rather than
     * wrapped: wrapping it is precisely the torus defect. The poles are snapped to
     * (0,0,+-1) exactly (see sphere_noise.cpp).
     */
    SphereDir sphere_from_uv(double u, double v);

    /** The same mapping from a signed latitude in degrees and a longitude fraction. */
    SphereDir sphere_from_lat_lon(double latitude_deg, double longitude_frac);

    /** Deterministic integer hash of a 3-D lattice cell (the bits behind hash_to_unit3). */
    std::uint64_t lattice_hash3(std::uint64_t seed, std::int64_t ix, std::int64_t iy, std::int64_t iz);

    /** Deterministic hash of a 3-D lattice cell -> uniform double in [0,1) (top 53 bits). */
    double hash_to_unit3(std::uint64_t seed, std::int64_t ix, std::int64_t iy, std::int64_t iz);

    /**
     * Contrast factor of the trilinear blend: sqrt(231/181), to full double precision.
     * Derivation in sphere_noise.cpp; the pole_and_seam gate checks the literal.
     */
    constexpr double kTrilinearContrast = 1.1297092962008641;

    /**
     * Trilinear value noise over a 3-D integer lattice, smootherstep-eased and
     * contrast-compensated (see sphere_noise.cpp). Nominally [0,1]; a SINGLE octave
     * can land slightly outside it, by at most 0.5 * (kTrilinearContrast - 1), about
     * 0.0649, which is why the range is written as nominal.
     *
     * NOT periodic, and it does not need to be: the sphere is a closed surface
     * embedded in the lattice, so there is no seam to match and no period to choose.
     */
    double value3(const SphereDir& p, double frequency, std::uint64_t seed);

    /**
     * fBm on the sphere. base_period_x is the number of features around a great
     * circle, matching the torus API's PeriodX. Lacunarity is fixed at 2. octaves is
     * clamped to [1,12] and gain to [0.05,1]; gain weights higher octaves.
     */
    double fbm_sphere(const SphereDir& p, std::int32_t base_period_x, std::int32_t octaves, double gain, std::uint64_t seed);

    /**
     * Ridged multifractal on the sphere: (1 - |2v - 1|)^2 per octave. Always in
     * [0,1]: a single octave v lies within [-0.0649, 1.0649] (see value3), so
     * r = 1 - |2v - 1| lies within [-0.13, 1], its square within [0, 1], and the
     * normalised sum of those squares within [0, 1] as well.
     */
    double ridged_sphere(const SphereDir& p, std::int32_t base_period_x, std::int32_t octaves, double gain, std::uint64_t seed);

    /**
     * THE MEAN OF ridged_sphere. It is NOT 0.5. A consumer that re-centres a ridged
     * field on 0.5, or on any eyeballed constant, leaves a DC offset behind.
     *
     * A STATISTIC OF THE MODEL, NOT A TUNED VALUE. Per octave R = 1 - 2|W| + W^2 with
     * W = 2 * sqrt(231/181) * (Raw - 0.5). For uniform lattice fractions
     *     E[W^2] = (181/231)^2 / 3 = 32761/160083 = 0.2046501   exactly,
     * while E|W| has no simple closed form and is estimated by Monte-Carlo. The value
     * carried over with the code is 0.4588187. It is APPROXIMATE: the E|W| estimate it
     * came with (0.3729141, se 1.0e-5) gives 1 - 2E|W| + E[W^2] = 0.4588219, not
     * 0.4588187, so the constant evidently came from a direct estimate of E[R] rather
     * than from that formula. An independent Monte-Carlo of the same model, made while
     * preparing this sample (6e9 samples, not part of the test suite), gives
     *     E|W| = 0.372912 (se 3.3e-6),  E[R] measured directly = 0.458820 (se 3.8e-6),
     * and 1 - 2E|W| + E[W^2] = 0.458826 (se 6.6e-6). The constant agrees with both within
     * about two standard errors. Treat it as accurate to about +-2e-5.
     * It is independent of octave count and gain, because every octave is identically
     * distributed and the fBm normalisation is a convex combination of them. On the
     * sphere the lattice fractions are not exactly uniform (see value3), so the mean of
     * ridged_sphere at very low PeriodX can differ slightly.
     *
     * fbm_sphere is different: E[fbm_sphere] = 0.5 EXACTLY, because value3 is a convex
     * combination of uniform corner draws and the contrast compensation is affine about
     * 0.5. Re-centre fBm on 0.5 and ridged on this constant, never the reverse.
     */
    constexpr double kRidgedSphereMean = 0.4588187;

    /**
     * Domain warp, done properly: displace the 3-D POSITION and re-project to the
     * sphere. Warping (u,v) instead is incoherent near a pole (a fixed du is a
     * vanishing arc there, and a v push past 0 or 1 leaves the map). amplitude is in
     * units of sphere radius.
     */
    SphereDir warp_sphere(const SphereDir& p, double amplitude, std::int32_t base_period_x,
        std::int32_t octaves, double gain, std::uint64_t seed);

    /**
     * ANISOTROPIC domain warp, anisotropic about the POLAR AXIS, deliberately NOT about
     * a local frame:
     *
     *     Q = normalize( P + (Ae*dx, Ae*dy, Aa*dz) )
     *
     * Displacing along the local east and north unit vectors would be wrong: that
     * frame is undefined at a pole, so approaching the pole from different longitudes
     * would rotate the displacement and leave a discontinuity. Scaling the
     * equatorial-plane components separately from the axial component is continuous
     * everywhere. At the equator the tangent frame IS (in-plane, +z), so Ae scales
     * east-west and Aa north-south. Toward a pole the axial component turns radial and
     * the normalisation removes it, so the warp degenerates to isotropic.
     *
     * It degenerates through the mid-latitudes, not only near the pole. Projecting the
     * displacement into the local frame gives, in standard deviations,
     *
     *     |north| / |east| = sqrt( sin^2(lat) + (Aa/Ae)^2 * cos^2(lat) )
     *
     * so a 2:1 shear (Aa/Ae = 0.5) measures 0.50 at the equator, 0.66 at 30 degrees,
     * 0.90 at 60 degrees and 1.00 at the pole. This is unavoidable: a globally
     * continuous anisotropy DIRECTION on S^2 would be a nowhere-vanishing tangent
     * vector field, which the hairy-ball theorem forbids.
     */
    SphereDir warp_sphere_aniso(const SphereDir& p, double amp_equatorial, double amp_axial,
        std::int32_t base_period_x, std::int32_t octaves, double gain, std::uint64_t seed);

    /**
     * Surface gradient of an fBm scalar field at p: the ambient 3-D gradient by central
     * differences, projected into the tangent plane. epsilon is a distance in
     * unit-sphere units (values below 1e-12 are raised to 1e-12).
     *
     * The probes are deliberately NOT re-normalised onto the sphere. The field is
     * defined on the whole lattice, and a central difference of the AMBIENT field is
     * what makes this an actual gradient.
     */
    SphereDir grad_sphere(const SphereDir& p, std::int32_t base_period_x, std::int32_t octaves,
        double gain, std::uint64_t seed, double epsilon);

    /**
     * Curl-like warp: step along the perpendicular of a scalar potential's surface
     * gradient, so that features follow that potential's contours. Within the tangent
     * plane of the unit sphere the 90-degree rotation is the cross product with the
     * outward normal, which at a point of the unit sphere is p itself:
     *
     *     T = p x grad_S f
     *
     * Since p x (k p) == 0, p x grad f == p x grad_S f exactly. It needs no local frame,
     * so it is defined at every point, including the poles. The difference step is tied
     * to the FINEST octave rather than to a raster resolution, so the result does not
     * depend on the resolution at which it is sampled.
     */
    SphereDir curl_warp_sphere(const SphereDir& p, double amount, std::int32_t base_period_x,
        std::int32_t octaves, double gain, std::uint64_t seed);

    /**
     * Unit conversion for callers migrating a (u,v) warp amplitude A: a (u,v) warp of
     * amplitude A displaces up to A/2 in u, an equatorial arc of 2*pi*(A/2); a spherical
     * warp of amplitude S displaces a chord of about S/2. Matching the two gives
     * S = 2*pi*A, the same 2*pi as the frequency contract.
     *
     * Note what this exposes: v spans pi radians of latitude while u spans 2*pi of
     * longitude, so one (u,v) amplitude applied to both axes was already twice as strong
     * east-west as north-south in arc terms. On the sphere it is genuinely isotropic.
     */
    double sphere_warp_amp_from_uv(double uv_amplitude);

    /**
     * The same conversion for a curl amount, which carries one extra factor of pi
     * because it multiplies a GRADIENT: a per-unit-v derivative is pi times the
     * per-unit-arc derivative, so S = 2*pi^2 * C.
     */
    double sphere_curl_amp_from_uv(double uv_amount);
}
