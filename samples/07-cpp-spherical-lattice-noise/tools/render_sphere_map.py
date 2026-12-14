# @provenance new
#
# Renders the README figure: one fBm field of this sample, shown as an
# equirectangular map (longitude -180..180, latitude -90..90). Python 3 standard
# library only.
#
# The values come from the sample's Python differential oracle
# (tests/oracle/lattice_noise_oracle.py), not from the C++ library. The oracle's
# octave_sum(..., ridged=False) is the specification of fbm_sphere; the
# oracle-crosscheck step compares the two at the emitter's sample points, which
# include the parameters used here, but not at this figure's grid points.
#
# The figure is an illustration, not a test. --check only detects a figure that no
# longer matches what this script and the oracle produce.
#
# Usage (from the sample directory):
#   python -I tools/render_sphere_map.py --write   rewrites docs/sphere-noise-equirectangular.svg
#   python -I tools/render_sphere_map.py --check   regenerates in memory and compares bytes
# --check prints SPHERE-MAP-FIGURE-OK when the committed file is identical, and
# exits 1 with SPHERE-MAP-FIGURE-FAIL otherwise.

import importlib.util
import math
import os
import sys

sys.dont_write_bytecode = True  # importing the oracle must not leave a __pycache__ directory

HERE = os.path.dirname(os.path.abspath(__file__))
SAMPLE_DIR = os.path.dirname(HERE)
ORACLE_PATH = os.path.join(SAMPLE_DIR, "tests", "oracle", "lattice_noise_oracle.py")
FIGURE_REL = "docs/sphere-noise-equirectangular.svg"
FIGURE_PATH = os.path.join(SAMPLE_DIR, *FIGURE_REL.split("/"))

# Field parameters: one of the seeds, the larger base period and the larger octave
# count that tests/emit_oracle_outputs.cpp emits.
SEED = 0x6A09E667F3BCC91F
PERIOD = 6
OCTAVES = 5
GAIN = 0.5

# Raster: cell centres of a CELL_DEG x CELL_DEG degree grid.
CELL_DEG = 2
COLS = 360 // CELL_DEG
ROWS = 180 // CELL_DEG

# Grey scale: values are clamped to [LO, HI] and quantised to LEVELS levels, black (low) to white (high).
LEVELS = 16
LO = 0.2
HI = 0.8

# Layout in SVG user units.
PX = 4  # per raster cell
MAP_X, MAP_Y = 70, 44
MAP_W, MAP_H = COLS * PX, ROWS * PX
LEGEND_X = MAP_X + MAP_W + 30
WIDTH = LEGEND_X + 90
CAPTION_Y = MAP_Y + MAP_H + 66
CAPTION_LINE = 17


def load_oracle():
    spec = importlib.util.spec_from_file_location("lattice_noise_oracle", ORACLE_PATH)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def sample_field(oracle):
    """Returns (levels, lowest, highest): a ROWS x COLS list of grey levels, north row first."""
    levels = []
    lowest, highest = math.inf, -math.inf
    for j in range(ROWS):
        # Latitude of the cell centre is 90 - CELL_DEG * (j + 0.5); v = (90 - latitude) / 180.
        v = CELL_DEG * (2 * j + 1) / 360.0
        row = []
        for i in range(COLS):
            # Longitude of the cell centre is -180 + CELL_DEG * (i + 0.5) degrees, in half-degrees
            # below; u is that longitude as a fraction of a turn, taken into [0, 1).
            lon_half_deg = -360 + CELL_DEG * (2 * i + 1)
            u = (lon_half_deg % 720) / 720.0
            p = oracle.sphere_from_uv(u, v)
            value = oracle.octave_sum(p, PERIOD, OCTAVES, GAIN, SEED, False)
            lowest = min(lowest, value)
            highest = max(highest, value)
            k = math.floor((value - LO) / (HI - LO) * LEVELS)
            row.append(min(max(k, 0), LEVELS - 1))
        levels.append(row)
    return levels, lowest, highest


def grey(k):
    g = (2 * 255 * k + (LEVELS - 1)) // (2 * (LEVELS - 1))  # round(255 * k / (LEVELS - 1))
    return "#%02x%02x%02x" % (g, g, g)


def escape(text):
    return text.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def render(levels, lowest, highest):
    # One path per grey level; each horizontal run of equal level is one unit-high rectangle.
    runs = [[] for _ in range(LEVELS)]
    for y, row in enumerate(levels):
        x = 0
        while x < COLS:
            k = row[x]
            end = x + 1
            while end < COLS and row[end] == k:
                end += 1
            w = end - x
            runs[k].append("M%d %dh%dv1h-%dz" % (x, y, w, w))
            x = end

    seed_text = "0x%016X" % SEED
    title = "Spherical fBm value noise, equirectangular map"
    desc = (
        "One fBm value-noise field of this sample (base period %d, %d octaves, gain %s, seed %s), "
        "evaluated by the sample's Python oracle at the centres of a %d by %d degree grid (%d by %d cells) "
        "and drawn in equirectangular projection, longitude -180 to 180 degrees left to right and "
        "latitude 90 to -90 degrees top to bottom. Grey level is the value clamped to [%.1f, %.1f] and "
        "quantised to %d levels, black low and white high. Sampled values range from %.4f to %.4f. "
        "Longitude -180 and +180 are the same meridian, and the field is continuous across it because "
        "it is sampled at points on the sphere. The horizontal stretching toward the poles is the "
        "projection, not the noise. This is an illustration, not a test."
        % (PERIOD, OCTAVES, GAIN, seed_text, CELL_DEG, CELL_DEG, COLS, ROWS, LO, HI, LEVELS, lowest, highest)
    )
    caption = [
        "One fBm value-noise field on the sphere: base period %d, %d octaves, gain %s, seed %s,"
        % (PERIOD, OCTAVES, GAIN, seed_text),
        "evaluated by the sample's Python oracle at %d° × %d° cell centres. Grey: value clamped to [%.1f, %.1f], %d levels."
        % (CELL_DEG, CELL_DEG, LO, HI, LEVELS),
        "Longitude −180° and +180° are the same meridian; there is no seam there because the field is sampled on the sphere.",
        "The stretching near the poles is the map projection, not the noise. An illustration, not a test.",
    ]

    out = []
    a = out.append
    a("<!-- @provenance new -->")
    a("")
    a("<!-- Generated by tools/render_sphere_map.py; do not edit by hand. -->")
    height = CAPTION_Y + CAPTION_LINE * (len(caption) - 1) + 14
    a('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 %d %d" role="img" '
      'aria-labelledby="fig-title fig-desc" font-family="sans-serif" font-size="12" fill="#222222">'
      % (WIDTH, height, WIDTH, height))
    a('<title id="fig-title">%s</title>' % escape(title))
    a('<desc id="fig-desc">%s</desc>' % escape(desc))
    a('<rect width="%d" height="%d" fill="#ffffff"/>' % (WIDTH, height))
    a('<text x="%d" y="24" font-size="15" font-weight="bold">%s</text>' % (MAP_X, escape(title)))

    a('<g transform="translate(%d %d) scale(%d)" shape-rendering="crispEdges">' % (MAP_X, MAP_Y, PX))
    for k in range(LEVELS):
        if runs[k]:
            a('<path fill="%s" d="%s"/>' % (grey(k), "".join(runs[k])))
    a("</g>")
    a('<rect x="%d" y="%d" width="%d" height="%d" fill="none" stroke="#222222" stroke-width="1"/>'
      % (MAP_X, MAP_Y, MAP_W, MAP_H))

    # Longitude axis.
    for lon in range(-180, 181, 60):
        x = MAP_X + (lon + 180) * MAP_W // 360
        a('<line x1="%d" y1="%d" x2="%d" y2="%d" stroke="#222222"/>' % (x, MAP_Y + MAP_H, x, MAP_Y + MAP_H + 5))
        a('<text x="%d" y="%d" text-anchor="middle">%s</text>' % (x, MAP_Y + MAP_H + 19, ("%d" % lon).replace("-", "−")))
    a('<text x="%d" y="%d" text-anchor="middle">Longitude (degrees)</text>' % (MAP_X + MAP_W // 2, MAP_Y + MAP_H + 38))

    # Latitude axis.
    for lat in range(90, -91, -30):
        y = MAP_Y + (90 - lat) * MAP_H // 180
        a('<line x1="%d" y1="%d" x2="%d" y2="%d" stroke="#222222"/>' % (MAP_X - 5, y, MAP_X, y))
        a('<text x="%d" y="%d" text-anchor="end">%s</text>' % (MAP_X - 8, y + 4, ("%d" % lat).replace("-", "−")))
    a('<text x="18" y="%d" text-anchor="middle" transform="rotate(-90 18 %d)">Latitude (degrees)</text>'
      % (MAP_Y + MAP_H // 2, MAP_Y + MAP_H // 2))

    # Grey-scale legend, high values at the top, spanning the full map height. Each step is
    # MAP_H / LEVELS units (a multiple of 0.5 here, so "%g" prints it exactly).
    step = MAP_H / LEVELS
    a('<text x="%d" y="%d">fBm value</text>' % (LEGEND_X, MAP_Y - 8))
    a('<g shape-rendering="crispEdges">')
    for k in range(LEVELS):
        y = MAP_Y + (LEVELS - 1 - k) * step
        a('<rect x="%d" y="%g" width="18" height="%g" fill="%s"/>' % (LEGEND_X, y, step, grey(k)))
    a("</g>")
    a('<rect x="%d" y="%d" width="18" height="%d" fill="none" stroke="#222222"/>' % (LEGEND_X, MAP_Y, MAP_H))
    for label, y in (("≥ %.2f" % HI, MAP_Y + 4), ("%.2f" % ((LO + HI) / 2), MAP_Y + MAP_H // 2 + 4),
                     ("≤ %.2f" % LO, MAP_Y + MAP_H)):
        a('<text x="%d" y="%d">%s</text>' % (LEGEND_X + 24, y, label))

    for n, line in enumerate(caption):
        a('<text x="%d" y="%d">%s</text>' % (MAP_X, CAPTION_Y + n * CAPTION_LINE, escape(line)))
    a("</svg>")
    return ("\n".join(out) + "\n").encode("utf-8")


def build():
    return render(*sample_field(load_oracle()))


def main(argv):
    if len(argv) != 2 or argv[1] not in ("--write", "--check"):
        print("usage: render_sphere_map.py --write | --check", file=sys.stderr)
        return 2
    svg = build()
    if argv[1] == "--write":
        with open(FIGURE_PATH, "wb") as fh:
            fh.write(svg)
        print("wrote %s (%d bytes)" % (FIGURE_REL, len(svg)))
        return 0
    try:
        with open(FIGURE_PATH, "rb") as fh:
            committed = fh.read()
    except OSError as exc:
        print("cannot read %s: %s" % (FIGURE_REL, exc.strerror))
        print("SPHERE-MAP-FIGURE-FAIL")
        return 1
    if committed != svg:
        hint = " (differs only in line endings)" if committed.replace(b"\r\n", b"\n") == svg else ""
        print("%s does not match the regenerated figure%s; run tools/render_sphere_map.py --write and review the change"
              % (FIGURE_REL, hint))
        print("SPHERE-MAP-FIGURE-FAIL")
        return 1
    print("%s matches the regenerated figure (%d bytes, %d x %d cells)" % (FIGURE_REL, len(svg), COLS, ROWS))
    print("SPHERE-MAP-FIGURE-OK")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
