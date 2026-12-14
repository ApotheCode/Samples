# @provenance new
#
# Draws figures/one_compartment_curves.svg: concentration against time for a single
# dose given as an IV bolus and by first-order absorption at three absorption rates
# (ka = 4k, ka = k and ka = k/4). Standard library only.
#
# The curves are an illustration. They are computed here, in Python, from the same
# closed-form equations that core/include/kinetics/one_compartment.hpp documents and
# core/src/one_compartment.cpp implements, in the same units (s, L, mg, mg/L, 1/s):
#
#   IV bolus (ka == 0):     C(t) = (D / V) exp(-k t)
#   absorption (ka > 0):    C(t) = (D / V) ka S(k, ka, t)
#   S(k1, k2, t)            = exp(-lo t) (-expm1(-(hi - lo) t)) / (hi - lo),
#                             or t exp(-lo t) (1 - x/2) when x = (hi - lo) t < 1e-8
#   peak (absorption):      t_max = log1p((hi - lo) / lo) / (hi - lo)   (1 / k if ka == k),
#                           C_max = (D / V) exp(-k t_max)
#   AUC to infinity:        D / (V k)
#
# This script does not call the C++ core, so it says nothing about the core's
# correctness; the CTest suite establishes that. Before drawing, it checks its own
# arithmetic: the kernel against the textbook difference of exponentials away from
# ka = k, each closed-form peak against a dense sampled maximum, and each AUC against
# Simpson quadrature. Any failed check exits with status 1 and writes nothing.
#
# Usage (from the sample directory):
#   py -3 -I tools/plot_concentration.py           write the SVG
#   py -3 -I tools/plot_concentration.py --check   regenerate in memory and compare
#                                                  byte for byte with the committed SVG
#
# Output is deterministic: every number is written with a fixed format, the element
# order is fixed, and the file is UTF-8 (ASCII only) with LF line endings.
#
# ILLUSTRATIVE NUMERICAL SAMPLE. NOT CLINICAL OR DOSING ADVICE. The parameters are the
# synthetic round numbers of the core's tests (10 L, 100 mg, 1 h elimination half-life).

import argparse
import hashlib
import math
import sys
from pathlib import Path

SAMPLE_DIR = Path(__file__).resolve().parent.parent
SVG_REL = "figures/one_compartment_curves.svg"
SVG_PATH = SAMPLE_DIR / SVG_REL

# Same series limit as the core (kSeriesLimit in core/src/one_compartment.cpp).
SERIES_LIMIT = 1e-8

# Synthetic parameters, as in the core's tests.
DOSE_MG = 100.0
VOLUME_L = 10.0
HALF_LIFE_S = 3600.0
K_PER_S = math.log(2.0) / HALF_LIFE_S

# (label, ka in 1/s, colour, dash pattern). The IV bolus is a neutral reference curve;
# the absorption curves use three categorical hues that pass an all-pairs colour-vision
# check on white, and every curve also has its own dash pattern.
CURVES = [
    ("IV bolus (ka = 0)", 0.0, "#4d4d4d", None),
    ("Absorption, ka = 4k", 4.0 * K_PER_S, "#257de0", "9 5"),
    ("Absorption, ka = k", K_PER_S, "#f47230", "2 4"),
    ("Absorption, ka = k/4", 0.25 * K_PER_S, "#00b894", "12 4 3 4"),
]

T_END_H = 8.0
T_STEP_S = 120.0


# ---------------------------------------------------------------------------- model


def bateman_kernel(k1: float, k2: float, t: float) -> float:
    """S(k1, k2, t), evaluated as the core evaluates it (symmetric, no threshold on k2 - k1)."""
    lo = min(k1, k2)
    hi = max(k1, k2)
    d = hi - lo
    x = d * t
    decay = math.exp(-lo * t)
    if x < SERIES_LIMIT:
        return decay * t * (1.0 - 0.5 * x)
    return decay * (-math.expm1(-x)) / d


def concentration(ka: float, t: float) -> float:
    """Single-dose concentration (mg/L) at elapsed time t (s); 0 before the dose."""
    if t < 0.0:
        return 0.0
    c0 = DOSE_MG / VOLUME_L
    if ka == 0.0:
        return c0 * math.exp(-K_PER_S * t)
    return c0 * ka * bateman_kernel(K_PER_S, ka, t)


def peak(ka: float) -> tuple[float, float]:
    """(t_max in s, C_max in mg/L) in closed form, for k > 0."""
    c0 = DOSE_MG / VOLUME_L
    if ka == 0.0:
        return 0.0, c0
    lo = min(K_PER_S, ka)
    hi = max(K_PER_S, ka)
    d = hi - lo
    t_max = 1.0 / lo if d == 0.0 else math.log1p(d / lo) / d
    return t_max, c0 * math.exp(-K_PER_S * t_max)


def auc_to_infinity() -> float:
    """D / (V k), in mg s / L. The same for both routes and every ka > 0."""
    return DOSE_MG / VOLUME_L / K_PER_S


# ---------------------------------------------------------------------- self-checks


def self_checks() -> list[str]:
    """Checks this script's own arithmetic. Returns a list of failures (empty when all pass)."""
    failures = []
    # Kernel against the textbook form, where the textbook form is well conditioned.
    for ka in (4.0 * K_PER_S, 0.25 * K_PER_S):
        for t in (60.0, 1800.0, 3600.0, 14400.0):
            textbook = (math.exp(-K_PER_S * t) - math.exp(-ka * t)) / (ka - K_PER_S)
            got = bateman_kernel(K_PER_S, ka, t)
            if abs(got - textbook) > 1e-12 * abs(textbook):
                failures.append(f"kernel ka={ka:.6e} t={t}: {got!r} != textbook {textbook!r}")
    # At ka == k the kernel must be the limit t exp(-k t).
    for t in (60.0, 3600.0, 14400.0):
        limit = t * math.exp(-K_PER_S * t)
        got = bateman_kernel(K_PER_S, K_PER_S, t)
        if abs(got - limit) > 1e-14 * limit:
            failures.append(f"kernel at ka=k t={t}: {got!r} != limit {limit!r}")
    # Peaks: the closed form against a 1 s sampled maximum, and C(t_max) against C_max.
    for label, ka, _, _ in CURVES:
        t_max, c_max = peak(ka)
        if abs(concentration(ka, t_max) - c_max) > 1e-12 * c_max:
            failures.append(f"{label}: C(t_max) != C_max")
        sampled = max(concentration(ka, float(s)) for s in range(0, 6 * 3600 + 1))
        if sampled > c_max * (1.0 + 1e-12) or sampled < c_max * (1.0 - 1e-6):
            failures.append(f"{label}: sampled maximum {sampled!r} disagrees with C_max {c_max!r}")
    # AUC: composite Simpson over 0..400 h (the slowest rate here has a 4 h half-life,
    # so the omitted tail is below 2^-100 of the total).
    expected = auc_to_infinity()
    n = 200000
    h = 400.0 * 3600.0 / n
    for label, ka, _, _ in CURVES:
        acc = concentration(ka, 0.0) + concentration(ka, n * h)
        for i in range(1, n):
            acc += (4.0 if i % 2 else 2.0) * concentration(ka, i * h)
        auc = acc * h / 3.0
        if abs(auc - expected) > 1e-9 * expected:
            failures.append(f"{label}: Simpson AUC {auc!r} != D/(V k) {expected!r}")
    return failures


# ---------------------------------------------------------------------------- drawing

WIDTH, HEIGHT = 860, 550
PLOT_X0, PLOT_X1 = 76.0, 836.0
PLOT_Y0, PLOT_Y1 = 76.0, 396.0  # top, bottom
C_MAX_AXIS = 10.0
FONT = "Segoe UI, Helvetica, Arial, sans-serif"
INK = "#191919"
INK_2 = "#595959"
GRID = "#e3e3e3"


def px(t_s: float) -> float:
    return PLOT_X0 + (t_s / 3600.0) / T_END_H * (PLOT_X1 - PLOT_X0)


def py(c: float) -> float:
    return PLOT_Y1 - c / C_MAX_AXIS * (PLOT_Y1 - PLOT_Y0)


def f2(v: float) -> str:
    s = f"{v:.2f}"
    return "0.00" if s == "-0.00" else s


def esc(s: str) -> str:
    return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def build_svg() -> str:
    auc_h = auc_to_infinity() / 3600.0
    peaks = [(label, *peak(ka)) for label, ka, _, _ in CURVES]
    peak_text = [f"peak {c:.2f} mg/L at {t / 3600.0:.2f} h" for _, t, c in peaks]

    desc = (
        "Line chart of concentration (mg/L, 0 to 10) against time after a single dose (h, 0 to 8). "
        "Synthetic parameters: dose 100 mg, volume 10 L, elimination half-life 1 h. "
        + " ".join(f"{label}: {pt}." for (label, _, _), pt in zip(peaks, peak_text))
        + f" Every curve has the same area under the curve to infinity, D/(V k) = {auc_h:.2f} mg h/L. "
        "The curves are computed by tools/plot_concentration.py from the closed-form equations "
        "documented in core/include/kinetics/one_compartment.hpp, as an illustration; the C++ core "
        "is verified by its own tests. Not clinical or dosing advice."
    )

    out = []
    w = out.append
    w("<!-- @provenance new -->")
    w("")
    w(
        f'<svg xmlns="http://www.w3.org/2000/svg" width="{WIDTH}" height="{HEIGHT}" '
        f'viewBox="0 0 {WIDTH} {HEIGHT}" role="img" aria-labelledby="fig-title fig-desc" '
        f'font-family="{FONT}">'
    )
    w('<title id="fig-title">One-compartment concentration after a single 100 mg dose</title>')
    w(f'<desc id="fig-desc">{esc(desc)}</desc>')
    w(f'<rect x="0" y="0" width="{WIDTH}" height="{HEIGHT}" fill="#ffffff"/>')

    # Title and subtitle.
    w(f'<text x="{f2(PLOT_X0)}" y="30" font-size="18" font-weight="600" fill="{INK}">'
      "One-compartment concentration after a single 100 mg dose</text>")
    w(f'<text x="{f2(PLOT_X0)}" y="52" font-size="13" fill="{INK_2}">'
      "IV bolus and first-order absorption at three absorption rates ka; elimination rate k from a 1 h half-life; V = 10 L</text>")

    # Grid and y ticks.
    w(f'<g stroke="{GRID}" stroke-width="1">')
    for c in range(2, 11, 2):
        y = f2(py(float(c)))
        w(f'<line x1="{f2(PLOT_X0)}" y1="{y}" x2="{f2(PLOT_X1)}" y2="{y}"/>')
    w("</g>")
    w(f'<g font-size="12" fill="{INK_2}" text-anchor="end">')
    for c in range(0, 11, 2):
        w(f'<text x="{f2(PLOT_X0 - 8)}" y="{f2(py(float(c)) + 4)}">{c}</text>')
    w("</g>")
    w(f'<g font-size="12" fill="{INK_2}" text-anchor="middle">')
    for hour in range(0, int(T_END_H) + 1):
        w(f'<text x="{f2(px(hour * 3600.0))}" y="{f2(PLOT_Y1 + 20)}">{hour}</text>')
    w("</g>")
    w(f'<g stroke="{INK_2}" stroke-width="1">')
    w(f'<line x1="{f2(PLOT_X0)}" y1="{f2(PLOT_Y1)}" x2="{f2(PLOT_X1)}" y2="{f2(PLOT_Y1)}"/>')
    w(f'<line x1="{f2(PLOT_X0)}" y1="{f2(PLOT_Y0)}" x2="{f2(PLOT_X0)}" y2="{f2(PLOT_Y1)}"/>')
    for hour in range(0, int(T_END_H) + 1):
        x = f2(px(hour * 3600.0))
        w(f'<line x1="{x}" y1="{f2(PLOT_Y1)}" x2="{x}" y2="{f2(PLOT_Y1 + 5)}"/>')
    w("</g>")

    # Axis labels.
    w(f'<text x="{f2((PLOT_X0 + PLOT_X1) / 2)}" y="{f2(PLOT_Y1 + 42)}" font-size="13" fill="{INK}" '
      'text-anchor="middle">Time after the dose, t (h; computed in s)</text>')
    yc = f2((PLOT_Y0 + PLOT_Y1) / 2)
    w(f'<text x="24" y="{yc}" font-size="13" fill="{INK}" text-anchor="middle" '
      f'transform="rotate(-90 24 {yc})">Concentration, C(t) (mg/L)</text>')

    # Curves.
    steps = int(round(T_END_H * 3600.0 / T_STEP_S))
    for label, ka, colour, dash in CURVES:
        pts = " ".join(f"{f2(px(i * T_STEP_S))},{f2(py(concentration(ka, i * T_STEP_S)))}" for i in range(steps + 1))
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
        w(f'<polyline fill="none" stroke="{colour}" stroke-width="2.5" stroke-linecap="round" '
          f'stroke-linejoin="round"{dash_attr} points="{pts}"><title>{esc(label)}</title></polyline>')

    # Peak markers: the closed-form (t_max, C_max) of each curve.
    for (label, t_max, c_max), (_, _, colour, _), pt in zip(peaks, CURVES, peak_text):
        w(f'<circle cx="{f2(px(t_max))}" cy="{f2(py(c_max))}" r="5" fill="{colour}" stroke="#ffffff" '
          f'stroke-width="2"><title>{esc(label)}: {pt}</title></circle>')

    # Legend, in the upper right, where every curve is below 2.5 mg/L.
    lx0, ly0, row = 452.0, 84.0, 24.0
    w(f'<rect x="{f2(lx0)}" y="{f2(ly0)}" width="{f2(PLOT_X1 - 8 - lx0)}" height="{f2(row * 5 + 12)}" '
      f'fill="#ffffff" stroke="#cccccc" stroke-width="1"/>')
    w(f'<g font-size="12" fill="{INK}">')
    for i, ((label, _, colour, dash), pt) in enumerate(zip(CURVES, peak_text)):
        y = ly0 + 20 + i * row
        dash_attr = f' stroke-dasharray="{dash}"' if dash else ""
        w(f'<line x1="{f2(lx0 + 12)}" y1="{f2(y - 4)}" x2="{f2(lx0 + 52)}" y2="{f2(y - 4)}" stroke="{colour}" '
          f'stroke-width="2.5" stroke-linecap="round"{dash_attr}/>')
        w(f'<circle cx="{f2(lx0 + 32)}" cy="{f2(y - 4)}" r="4" fill="{colour}" stroke="#ffffff" stroke-width="1.5"/>')
        w(f'<text x="{f2(lx0 + 62)}" y="{f2(y)}">{esc(label)}</text>')
        w(f'<text x="{f2(lx0 + 206)}" y="{f2(y)}" fill="{INK_2}">{esc(pt)}</text>')
    y = ly0 + 20 + 4 * row
    w(f'<text x="{f2(lx0 + 12)}" y="{f2(y)}" fill="{INK_2}">'
      "Markers: the closed-form peak (t_max, C_max) of each curve.</text>")
    w("</g>")

    # Caption.
    caption = [
        f"All four curves have the same AUC to infinity, D/(V k) = {auc_h:.2f} mg h/L "
        f"({auc_to_infinity():.1f} mg s/L); the route and ka change only the shape.",
        "Computed by tools/plot_concentration.py from the closed-form equations documented in "
        "core/include/kinetics/one_compartment.hpp,",
        "in the core's units, as an illustration. The script does not call the C++ core; the core's "
        "correctness is established by its own tests.",
        "Synthetic parameters (D = 100 mg, V = 10 L, k = ln 2 / 3600 per s). Illustrative only; "
        "not clinical or dosing advice.",
    ]
    w(f'<g font-size="12" fill="{INK_2}">')
    for i, line in enumerate(caption):
        w(f'<text x="{f2(PLOT_X0)}" y="{f2(PLOT_Y1 + 80 + i * 18)}">{esc(line)}</text>')
    w("</g>")
    w("</svg>")
    return "\n".join(out) + "\n"


# ------------------------------------------------------------------------------- main


def main() -> int:
    ap = argparse.ArgumentParser(description="Draws " + SVG_REL + " from the one-compartment closed forms.")
    ap.add_argument("--check", action="store_true", help="regenerate in memory and compare with the committed SVG")
    args = ap.parse_args()

    failures = self_checks()
    if failures:
        for f in failures:
            print("self-check failed: " + f, flush=True)
        return 1
    print("self-checks passed: kernel, peaks, AUC", flush=True)

    data = build_svg().encode("ascii")
    digest = hashlib.sha256(data).hexdigest()

    if args.check:
        if not SVG_PATH.is_file():
            print(f"FIGURE-CHECK: FAILED {SVG_REL} is missing", flush=True)
            return 1
        committed = SVG_PATH.read_bytes()
        if committed != data:
            a = committed.split(b"\n")
            b = data.split(b"\n")
            first = next((i for i in range(min(len(a), len(b))) if a[i] != b[i]), min(len(a), len(b)))
            print(f"FIGURE-CHECK: FAILED {SVG_REL} differs from the regenerated figure "
                  f"(committed {len(committed)} bytes, regenerated {len(data)} bytes, first difference at line {first + 1}); "
                  "run tools/plot_concentration.py to rewrite it", flush=True)
            return 1
        print(f"FIGURE-CHECK: OK {SVG_REL} matches ({len(data)} bytes, sha256 {digest})", flush=True)
        return 0

    SVG_PATH.parent.mkdir(parents=True, exist_ok=True)
    SVG_PATH.write_bytes(data)
    print(f"wrote {SVG_REL} ({len(data)} bytes, sha256 {digest})", flush=True)
    return 0


if __name__ == "__main__":
    sys.exit(main())
