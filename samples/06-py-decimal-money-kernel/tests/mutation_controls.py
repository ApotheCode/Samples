# @provenance new
#
# Mutation controls: proof that the test suite can fail.
#
# Each mutant below re-introduces one defect into an in-memory copy of a kernel
# module (the files on disk are never written). The mutated source is compiled
# and installed in sys.modules under the real module name, the test modules are
# imported afresh so that they bind to it, and the whole suite is run. A mutant
# is KILLED when at least one test fails or errors, and every mutant must be
# killed. Each mutation is an exact text replacement that must match exactly
# once, so a refactoring that silently disarms a mutant fails this script
# instead of passing it.
#
# Eight mutants restore source behaviour that this sample fixes (P06-D01 to
# P06-D07; P06-D05 has two halves), so their regression tests are shown to fail
# without the fix.
# Before and after the mutants the unmutated suite must pass in the same process,
# which shows the original modules were restored.
#
# Usage: python -I -B tests/mutation_controls.py
# Prints MUTATION-CONTROLS-OK on success; exits 1 otherwise.

from __future__ import annotations

import importlib
import io
import sys
import types
import unittest
from dataclasses import dataclass
from pathlib import Path

sys.dont_write_bytecode = True
TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parent
for p in (str(TESTS), str(ROOT)):
    if p not in sys.path:
        sys.path.insert(0, p)

KERNEL = {"money_kernel.money": ROOT / "money_kernel" / "money.py",
          "money_kernel.fifo_lots": ROOT / "money_kernel" / "fifo_lots.py"}
TEST_MODULES = ("test_money", "test_fifo_lots", "test_properties")
NL = "\n"  # line break inside the replacement patterns


@dataclass(frozen=True)
class Mutant:
    name: str
    module: str
    replacements: tuple[tuple[str, str], ...]
    expect_killed_by: str  # a test that must be among the failures


MUTANTS = (
    Mutant(
        "float-door-binary-expansion: to_decimal converts a float with Decimal(value), not via str",
        "money_kernel.money",
        (("        result = Decimal(str(value))" + NL, "        result = Decimal(value)" + NL),),
        "test_to_decimal_routes_floats_through_str",
    ),
    Mutant(
        "float-contaminated-operand: Money * k and Money / k accept a float and convert it silently",
        "money_kernel.money",
        (("    if isinstance(value, bool) or not isinstance(value, (Decimal, int)):" + NL + "        raise TypeError(" + NL + "            f\"{what} must be Decimal or int",
          "    if isinstance(value, bool) or not isinstance(value, (Decimal, int, float)):" + NL + "        raise TypeError(" + NL + "            f\"{what} must be Decimal or int"),
         ("    result = Decimal(value) if isinstance(value, int) else value" + NL + "    if not result.is_finite():" + NL + "        raise ValueError(f\"{what} must be finite",
          "    result = Decimal(value) if isinstance(value, (int, float)) else value" + NL + "    if not result.is_finite():" + NL + "        raise ValueError(f\"{what} must be finite")),
        "test_money_refuses_float_operands",
    ),
    Mutant(
        "float-trap-disarmed: money_context no longer traps FloatOperation",
        "money_kernel.money",
        (("(InvalidOperation, DivisionByZero, Overflow, FloatOperation)", "(InvalidOperation, DivisionByZero, Overflow)"),),
        "test_money_context_traps",
    ),
    Mutant(
        "non-finite-accepted: to_decimal no longer rejects NaN and Infinity",
        "money_kernel.money",
        (("    if not result.is_finite():" + NL + "        raise ValueError(f\"non-finite amount", "    if False:" + NL + "        raise ValueError(f\"non-finite amount"),),
        "test_to_decimal_rejects_non_finite",
    ),
    Mutant(
        "loose-string-literal: to_decimal accepts anything Decimal() accepts ('1_000', non-ASCII digits)",
        "money_kernel.money",
        (("        if _DECIMAL_LITERAL.fullmatch(text) is None:" + NL, "        if False:" + NL),),
        "test_to_decimal_rejects_unparsable_strings",
    ),
    Mutant(
        "currency-check-removed: arithmetic across currencies is allowed",
        "money_kernel.money",
        (("        if other.currency != self.currency:" + NL, "        if False:" + NL),),
        "test_money_currency_mismatch_raises",
    ),
    Mutant(
        "negation-in-ambient-context: unary minus rounds to the caller's precision",
        "money_kernel.money",
        (("        with money_context():" + NL + "            return Money(-self.amount, self.currency)",
          "        if True:" + NL + "            return Money(-self.amount, self.currency)"),),
        "test_negation_and_abs_ignore_the_ambient_context",
    ),
    Mutant(
        "P06-D07 restored: money_context copies the caller's context and pins only precision, rounding and four traps",
        "money_kernel.money",
        (("    with localcontext(ctx) as active:" + NL,
          "    with localcontext() as active:" + NL
          + "        active.prec = MONEY_PRECISION" + NL
          + "        active.rounding = ROUND_HALF_EVEN" + NL
          + "        active.clear_flags()" + NL
          + "        for signal in (InvalidOperation, DivisionByZero, Overflow, FloatOperation):" + NL
          + "            active.traps[signal] = True" + NL),),
        "test_kernel_results_ignore_every_ambient_context_setting",
    ),
    Mutant(
        "cost-rounded-half-even: COST_UP uses banker's rounding",
        "money_kernel.money",
        (("    RoundingPolicy.COST_UP: ROUND_CEILING,", "    RoundingPolicy.COST_UP: ROUND_HALF_EVEN,"),),
        "test_fee_rounds_up_to_cents",
    ),
    Mutant(
        "signed-debit-rounded: directional policies accept negative amounts",
        "money_kernel.money",
        (("    if policy in _MAGNITUDE_POLICIES and value.is_negative():" + NL, "    if False:" + NL),),
        "test_directional_policies_refuse_signed_amounts",
    ),
    Mutant(
        "tick-direction-swapped: BUY rounds down and SELL rounds up",
        "money_kernel.money",
        (("    mode = ROUND_CEILING if resolved_side is Side.BUY else ROUND_FLOOR" + NL,
          "    mode = ROUND_FLOOR if resolved_side is Side.BUY else ROUND_CEILING" + NL),),
        "test_round_to_tick_three_band_is_adverse",
    ),
    Mutant(
        "sizing-quotient-rounded: floor_units floors a 34-digit quotient, unchecked",
        "money_kernel.money",
        (("    raw = math.floor(Fraction(notional.amount) / Fraction(price.amount))" + NL,
          "    with money_context():" + NL
          + "        raw = int((notional.amount / price.amount).to_integral_value(rounding=ROUND_FLOOR))" + NL),),
        "test_floor_units_is_exact_when_the_quotient_rounds_up",
    ),
    Mutant(
        "P06-D04 restored: floor_units checks price x units <= notional with a 34-digit product",
        "money_kernel.money",
        (("    raw = math.floor(Fraction(notional.amount) / Fraction(price.amount))" + NL
          + "    units = (raw // lot_size) * lot_size" + NL,
          "    with money_context():" + NL
          + "        raw = int((notional.amount / price.amount).to_integral_value(rounding=ROUND_FLOOR))" + NL
          + "        units = (raw // lot_size) * lot_size" + NL
          + "        while units > 0 and price.amount * units > notional.amount:" + NL
          + "            units -= lot_size" + NL),),
        "test_floor_units_never_over_buys_by_a_rounded_product",
    ),
    Mutant(
        "P06-D01 restored: a signed zero is kept and formats as -0.00",
        "money_kernel.money",
        (("        if self.amount.is_zero() and self.amount.is_signed():" + NL, "        if False:" + NL),),
        "test_signed_zero_never_reaches_a_report",
    ),
    Mutant(
        "P06-D02 restored: the lot split runs in the ambient decimal context",
        "money_kernel.fifo_lots",
        (("            with exact_context():" + NL + "                remaining = wanted" + NL,
          "            if True:" + NL + "                remaining = wanted" + NL),),
        "test_split_ignores_a_low_ambient_precision",
    ),
    Mutant(
        "P06-D03 restored: add() stores the quantity without validating it",
        "money_kernel.fifo_lots",
        (("        qty = _require_quantity(quantity, \"lot quantity\")" + NL, "        qty = quantity" + NL),),
        "test_float_quantity_is_refused_at_the_door",
    ),
    Mutant(
        "P06-D06 restored: add() queues a lot older than one already accepted, so FIFO is insertion order",
        "money_kernel.fifo_lots",
        (("        if self._latest_acquired_at is not None and when < self._latest_acquired_at:" + NL, "        if False:" + NL),),
        "test_add_refuses_an_acquisition_older_than_the_latest",
    ),
    Mutant(
        "P06-D05 restored (quantity): exact_context no longer traps Inexact, so a split rounds silently",
        "money_kernel.money",
        (("        ctx.traps[Inexact] = True" + NL, "        pass" + NL),),
        "test_unrepresentable_split_is_refused_and_leaves_the_book_unchanged",
    ),
    Mutant(
        "P06-D05 restored (basis): split bases are a 34-digit unit cost x quantity, as with unit-cost lots",
        "money_kernel.fifo_lots",
        (("from decimal import Decimal, Inexact" + NL, "from decimal import Context, Decimal, Inexact" + NL),
         ("                        share = _pro_rata_share(head.basis, remaining, head.quantity)" + NL
          + "                        rest = head.basis.amount - share" + NL,
          "                        unit = Context(prec=34).divide(head.basis.amount, head.quantity)" + NL
          + "                        share = Context(prec=34).multiply(unit, remaining)" + NL
          + "                        rest = Context(prec=34).multiply(unit, head.quantity - remaining)" + NL)),
        "test_split_allocates_basis_pro_rata_and_conserves_it_exactly",
    ),
)


def purge() -> None:
    """Forget the kernel and test modules, so the next import binds afresh."""
    for name in (*KERNEL, *TEST_MODULES):
        sys.modules.pop(name, None)


def install_mutant(m: Mutant) -> None:
    path = KERNEL[m.module]
    src = path.read_text(encoding="utf-8")
    for old, new in m.replacements:
        count = src.count(old)
        if count != 1:
            raise SystemExit(f"MUTATION-CONTROLS-FAIL: mutant '{m.name}': pattern found {count} times (must be 1)")
        src = src.replace(old, new)
    importlib.import_module("money_kernel")  # the real package object
    if m.module == "money_kernel.fifo_lots":
        importlib.import_module("money_kernel.money")  # unmutated dependency
    module = types.ModuleType(m.module)
    module.__file__ = str(path)
    module.__package__ = "money_kernel"
    sys.modules[m.module] = module
    exec(compile(src, f"{path.name} [mutant]", "exec"), module.__dict__)


def run_suite() -> unittest.TestResult:
    loader = unittest.TestLoader()
    suite = unittest.TestSuite(loader.loadTestsFromModule(importlib.import_module(n)) for n in TEST_MODULES)
    return unittest.TextTestRunner(stream=io.StringIO(), verbosity=0).run(suite)


def failing_tests(result: unittest.TestResult) -> set[str]:
    names = set()
    for test, _ in (*result.failures, *result.errors):
        # A failing subTest is reported as a _SubTest; use its parent's method name.
        names.add(getattr(test, "test_case", test)._testMethodName)
    return names


def baseline(label: str) -> bool:
    purge()
    result = run_suite()
    ok = result.wasSuccessful() and result.testsRun > 0 and not result.skipped
    print(f"baseline {label}: {result.testsRun} tests, {'pass' if ok else 'FAIL'}")
    return ok


def main() -> int:
    if not baseline("before mutants"):
        print("MUTATION-CONTROLS-FAIL: the unmutated suite does not pass")
        return 1
    survived = []
    for m in MUTANTS:
        purge()
        install_mutant(m)
        result = run_suite()
        failed = failing_tests(result)
        killed = bool(failed) and m.expect_killed_by in failed
        print(f"{'KILLED  ' if killed else 'SURVIVED'} {m.name}")
        print(f"         failing tests ({len(failed)}): {', '.join(sorted(failed)) or 'none'}")
        if not killed:
            survived.append(m.name)
    if not baseline("after mutants (originals restored)"):
        print("MUTATION-CONTROLS-FAIL: the unmutated suite does not pass after restoring the originals")
        return 1
    if survived:
        print(f"MUTATION-CONTROLS-FAIL: {len(survived)} of {len(MUTANTS)} mutants survived")
        return 1
    print(f"MUTATION-CONTROLS-OK: {len(MUTANTS)}/{len(MUTANTS)} mutants killed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
