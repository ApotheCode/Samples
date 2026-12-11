// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-04-26

import { describe, expect, it } from "vitest";

import { hashCanonical } from "../src/canonical";
import { byCodeUnit } from "../src/order";

describe("byCodeUnit: adapted source cases", () => {
  it("is a UTF-16 code-unit total order, not locale collation", () => {
    // Uppercase precedes lowercase by code unit (B = 0x42 < a = 0x61), the opposite of
    // typical case-insensitive collation.
    expect(byCodeUnit("B", "a")).toBeLessThan(0);
    expect(byCodeUnit("a", "B")).toBeGreaterThan(0);
    expect(byCodeUnit("x", "x")).toBe(0);
    expect(byCodeUnit("2foo", "Zfoo")).toBeLessThan(0);
  });
});

describe("byCodeUnit: astral characters", () => {
  it("orders by code unit, which differs from code-point order for astral vs U+E000-U+FFFF", () => {
    const astral = "\u{1F600}";
    const fullwidth = "\uFF01";
    const byCodePoint = (a: string, b: string): number => a.codePointAt(0)! - b.codePointAt(0)!;
    expect(byCodePoint(astral, fullwidth)).toBeGreaterThan(0);
    expect(byCodeUnit(astral, fullwidth)).toBeLessThan(0);
    expect([fullwidth, astral].sort(byCodeUnit)).toEqual([astral, fullwidth]);
  });

  it("never reports distinct strings as equal", () => {
    // "\u00E9" (precomposed) and "e\u0301" (combining) are canonically equivalent and
    // can collate as equal; byCodeUnit still separates them.
    expect(byCodeUnit("\u00E9", "e\u0301")).not.toBe(0);
  });
});

/**
 * Worked example: locale-aware comparison makes sorted output, and therefore any
 * hash of it, depend on the machine's locale. Skipped when the runtime lacks the
 * locale data (for example a small-ICU Node.js build).
 */
const hasLocales = Intl.Collator.supportedLocalesOf(["en", "cs"]).length === 2;

describe("locale collation vs byCodeUnit", () => {
  it.skipIf(!hasLocales)("localeCompare orders differently per locale; byCodeUnit does not", () => {
    const words = ["d", "ch"];
    const english = [...words].sort(new Intl.Collator("en").compare);
    const czech = [...words].sort(new Intl.Collator("cs").compare);
    expect(english).toEqual(["ch", "d"]);
    expect(czech).toEqual(["d", "ch"]); // Czech collates "ch" as one letter after "h"
    expect(hashCanonical(english)).not.toBe(hashCanonical(czech));

    const stable = [...words].sort(byCodeUnit);
    expect(stable).toEqual(["ch", "d"]);
    expect(hashCanonical(stable)).toBe(hashCanonical(["ch", "d"]));
  });
});
