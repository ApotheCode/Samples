# @provenance new
#
# Differential oracle for the C++ port (Python 3 standard library only).
#
# It reads the JSON written by the CTest test emit_oracle_outputs and recomputes
# every value from the written specification, with no code shared with the C++:
#
#   * 64-bit integer hashes (splitmix64, hash_combine64, lattice_hash2/3) must be
#     EQUAL. Python integers are exact, so this is an independent check of the
#     integer arithmetic.
#   * Floating-point outputs (sphere mapping, value3, fbm, ridged, warp) must agree
#     within an absolute TOLERANCE. This is a DIFFERENTIAL check of the port, not an
#     independent reference for the transcendental paths: on Windows, CPython's
#     math.sin/cos/sqrt and the C++ builds may call the same C runtime, so agreement
#     shows that the port computes the same arithmetic, not that the arithmetic is
#     right. Correctness rests on the analytic gates and the SplitMix64 vectors.
#
# Usage: python -I tests/oracle/lattice_noise_oracle.py --check <outputs.json>
# Prints ORACLE-CROSSCHECK-OK on success; exits 1 with ORACLE-CROSSCHECK-FAIL otherwise.

import json
import math
import sys

MASK = 0xFFFFFFFFFFFFFFFF
GOLDEN = 0x9E3779B97F4A7C15
TWO_PI = 2.0 * math.pi
CONTRAST = 1.1297092962008641  # sqrt(231/181), checked below
DEGENERATE_LENGTH = 1e-8
# Absolute tolerance on values in about [-1, 1]. Measured on 2026-12-13 against the
# outputs of the msvc, clang-cl and clang-cl-asan builds with CPython 3.12 and 3.14:
# max |diff| = 0 (all 16524 float values bit-identical). The tolerance leaves margin for
# a C runtime whose sin, cos or sqrt differ from these by a few ulp; it was set after
# that measurement, not tuned to pass.
TOLERANCE = 1e-12
MIN_INTEGER_SAMPLES = 40
MIN_FLOAT_SAMPLES = 1000


def splitmix64(x):
    x = (x + GOLDEN) & MASK
    x = ((x ^ (x >> 30)) * 0xBF58476D1CE4E5B9) & MASK
    x = ((x ^ (x >> 27)) * 0x94D049BB133111EB) & MASK
    return x ^ (x >> 31)


def hash_combine64(a, b):
    return splitmix64(a ^ ((splitmix64(b) + GOLDEN + ((a << 6) & MASK) + (a >> 2)) & MASK))


def lattice_hash2(seed, ix, iy):
    h = splitmix64(seed ^ 0x27D4EB2F165667C5)
    h = hash_combine64(h, ((ix & MASK) * GOLDEN) & MASK)
    h = hash_combine64(h, ((iy & MASK) * 0xC2B2AE3D27D4EB4F) & MASK)
    return splitmix64(h)


def lattice_hash3(seed, ix, iy, iz):
    h = splitmix64(seed ^ 0x27D4EB2F165667C5)
    h = hash_combine64(h, ((ix & MASK) * GOLDEN) & MASK)
    h = hash_combine64(h, ((iy & MASK) * 0xC2B2AE3D27D4EB4F) & MASK)
    h = hash_combine64(h, ((iz & MASK) * 0x165667B19E3779F9) & MASK)
    return splitmix64(h)


def hash_to_unit3(seed, ix, iy, iz):
    return float(lattice_hash3(seed, ix, iy, iz) >> 11) * (1.0 / 9007199254740992.0)


def smootherstep(t):
    if t <= 0.0:
        return 0.0
    if t >= 1.0:
        return 1.0
    return t * t * t * (t * (t * 6.0 - 15.0) + 10.0)


def lerp(a, b, t):
    return a + (b - a) * t


def sphere_from_uv(u, v):
    vc = min(max(v, 0.0), 1.0)
    if vc <= 0.0:
        return (0.0, 0.0, 1.0)
    if vc >= 1.0:
        return (0.0, 0.0, -1.0)
    lat = (0.5 - vc) * math.pi
    lon = u * TWO_PI
    c = math.cos(lat)
    return (c * math.cos(lon), c * math.sin(lon), math.sin(lat))


def value3(p, frequency, seed):
    off = [hash_to_unit3(seed, 0x5EEDF00D, k, 0) for k in (1, 2, 3)]
    f = [p[k] * frequency + off[k] for k in range(3)]
    i0 = [math.floor(f[k]) for k in range(3)]
    t = [smootherstep(f[k] - float(i0[k])) for k in range(3)]
    ix, iy, iz = i0

    def corner(dx, dy, dz):
        return hash_to_unit3(seed, ix + dx, iy + dy, iz + dz)

    a00 = lerp(corner(0, 0, 0), corner(1, 0, 0), t[0])
    a10 = lerp(corner(0, 1, 0), corner(1, 1, 0), t[0])
    a01 = lerp(corner(0, 0, 1), corner(1, 0, 1), t[0])
    a11 = lerp(corner(0, 1, 1), corner(1, 1, 1), t[0])
    b0 = lerp(a00, a10, t[1])
    b1 = lerp(a01, a11, t[1])
    raw = lerp(b0, b1, t[2])
    return 0.5 + (raw - 0.5) * CONTRAST


def octave_sum(p, period, octaves, gain, seed, ridged):
    octaves = min(max(octaves, 1), 12)
    gain = min(max(gain, 0.05), 1.0)
    total, amp, norm = 0.0, 1.0, 0.0
    freq = float(max(1, period)) / TWO_PI
    for o in range(octaves):
        n = value3(p, freq, (seed + o * GOLDEN) & MASK)
        if ridged:
            r = 1.0 - abs(2.0 * n - 1.0)
            n = r * r
        total += amp * n
        norm += amp
        amp *= gain
        freq *= 2.0
    return total / norm if norm > 0.0 else 0.0


def warp_sphere(p, amp, period, octaves, gain, seed):
    salts = (0x51D3A1F0B7C2E965, 0x2F8B4A6E13C7D059, 0x7A3E5C91D6482BF7)
    d = [octave_sum(p, period, octaves, gain, splitmix64(seed ^ s), False) - 0.5 for s in salts]
    q = [p[k] + amp * d[k] for k in range(3)]
    length = math.sqrt(q[0] * q[0] + q[1] * q[1] + q[2] * q[2])
    if length <= DEGENERATE_LENGTH:
        return p
    return tuple(c / length for c in q)


def compare(doc):
    """Recomputes every output in doc. Returns (failures, n_int, n_float, identical, max_diff)."""
    failures = []
    if doc.get("schema") != "apothecode.lattice-noise.oracle-outputs/1":
        failures.append("unknown schema %r" % doc.get("schema"))
    if abs(CONTRAST * CONTRAST - 231.0 / 181.0) > 4 * sys.float_info.epsilon:
        failures.append("contrast constant is not sqrt(231/181)")

    n_int = 0
    for row in doc.get("integer", []):
        fn = row["fn"]
        if fn == "splitmix64":
            want = splitmix64(int(row["x"]))
        elif fn == "hash_combine64":
            want = hash_combine64(int(row["a"]), int(row["b"]))
        elif fn == "lattice_hash3":
            want = lattice_hash3(int(row["seed"]), row["ix"], row["iy"], row["iz"])
        elif fn == "lattice_hash2":
            want = lattice_hash2(int(row["seed"]), row["ix"], row["iy"])
        else:
            failures.append("unknown integer function %r" % fn)
            continue
        if int(row["out"]) != want:
            failures.append("%s mismatch: C++ %s, oracle %d (row %r)" % (fn, row["out"], want, row))
        n_int += 1

    n_float = 0
    identical = 0
    max_diff = 0.0
    for row in doc.get("float", []):
        seed = int(row["seed"])
        p = sphere_from_uv(row["u"], row["v"])
        freq = float(row["period"]) / TWO_PI
        pairs = [
            ("x", row["x"], p[0]),
            ("y", row["y"], p[1]),
            ("z", row["z"], p[2]),
            ("value3", row["value3"], value3(p, freq, seed)),
            ("fbm", row["fbm"], octave_sum(p, row["period"], row["octaves"], row["gain"], seed, False)),
            ("ridged", row["ridged"], octave_sum(p, row["period"], row["octaves"], row["gain"], seed, True)),
        ]
        w = warp_sphere(p, row["warp_amp"], row["period"], row["octaves"], row["gain"], seed)
        pairs += [("warp.x", row["warp"][0], w[0]), ("warp.y", row["warp"][1], w[1]), ("warp.z", row["warp"][2], w[2])]
        for name, cpp, ref in pairs:
            if not (math.isfinite(cpp) and math.isfinite(ref)):
                failures.append("%s not finite at u=%r v=%r" % (name, row["u"], row["v"]))
                continue
            diff = abs(cpp - ref)
            max_diff = max(max_diff, diff)
            if diff == 0.0:
                identical += 1
            if diff > TOLERANCE:
                failures.append("%s differs by %.3e at u=%r v=%r period=%r octaves=%r seed=%d"
                                % (name, diff, row["u"], row["v"], row["period"], row["octaves"], seed))
        n_float += 1
    return failures, n_int, n_float, identical, max_diff


def main(argv):
    if len(argv) != 3 or argv[1] != "--check":
        print("usage: lattice_noise_oracle.py --check <outputs.json>", file=sys.stderr)
        return 2
    with open(argv[2], "r", encoding="utf-8") as fh:
        doc = json.load(fh)

    failures, n_int, n_float, identical, max_diff = compare(doc)
    if n_int < MIN_INTEGER_SAMPLES:
        failures.append("only %d integer samples (at least %d expected)" % (n_int, MIN_INTEGER_SAMPLES))
    if n_float < MIN_FLOAT_SAMPLES:
        failures.append("only %d float samples (at least %d expected)" % (n_float, MIN_FLOAT_SAMPLES))

    # Negative control: the same comparison must flag a planted integer error and a planted
    # float error ten times the tolerance, or a pass above would mean nothing.
    control_ok = False
    planted = json.loads(json.dumps(doc))
    if planted.get("integer") and planted.get("float"):
        planted["integer"][0]["out"] = str(int(planted["integer"][0]["out"]) ^ 1)
        planted["float"][0]["fbm"] = planted["float"][0]["fbm"] + 10 * TOLERANCE
        control_failures = compare(planted)[0]
        if len(control_failures) < 2:
            failures.append("negative control: planted errors were not detected (%d flagged)" % len(control_failures))
        else:
            control_ok = True
    else:
        failures.append("negative control could not run: no samples")

    print("integer samples %d; float samples %d; float values bit-identical %d of %d; max |diff| %.3e; tolerance %.1e; toolchain %s"
          % (n_int, n_float, identical, n_float * 9, max_diff, TOLERANCE, doc.get("toolchain")))
    if control_ok:
        print("negative control: planted integer and float errors detected")
    if failures:
        for f in failures[:50]:
            print("  " + f)
        print("ORACLE-CROSSCHECK-FAIL (%d problem(s))" % len(failures))
        return 1
    print("ORACLE-CROSSCHECK-OK")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
