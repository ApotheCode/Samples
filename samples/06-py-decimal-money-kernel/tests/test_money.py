# @provenance sanitised-adaptation
# @origin python-application-codebase
# @changes M-06-12, M-06-13, M-06-14, M-06-15, M-06-16, M-06-20, M-06-23

"""Tests for money_kernel.money (standard-library unittest only)."""

from __future__ import annotations

import dataclasses
import decimal
import numbers
import random
import unittest
from datetime import date
from decimal import Decimal as D
from fractions import Fraction

from money_kernel.money import (
    MONEY_PRECISION,
    CurrencyMismatchError,
    Money,
    RoundingPolicy,
    Side,
    TickBand,
    TickSchedule,
    TickScheduleNotInEffectError,
    exact_context,
    floor_units,
    format_decimal,
    is_on_tick,
    money_context,
    parse_currency,
    parse_side,
    quantize_cents,
    round_to_tick,
    sum_money,
    tick_for_price,
    to_decimal,
)


def aud(value: str) -> Money:
    return Money(D(value), "AUD")


def usd(value: str) -> Money:
    return Money(D(value), "USD")


class Float64Like(float):
    """Stand-in for a third-party float scalar type (a float subclass)."""


class Int64Like:
    """Stand-in for a third-party integer scalar: a virtual numbers.Integral."""

    def __init__(self, value: int) -> None:
        self._value = value

    def __int__(self) -> int:
        return self._value

    def __index__(self) -> int:
        return self._value


numbers.Integral.register(Int64Like)


def _schedule(*bands: tuple[str, str], **extra: object) -> TickSchedule:
    return TickSchedule(
        name=str(extra.pop("name", "t")),
        currency=extra.pop("currency", "AUD"),  # type: ignore[arg-type]
        bands=tuple(TickBand(D(lo), D(t)) for lo, t in bands),
        source="illustrative test fixture",
        source_url="",
        as_of=date(2026, 1, 1),
        verification="UNVERIFIED",
        **extra,  # type: ignore[arg-type]
    )


#: Illustrative three-band schedule: 0.001 below 0.10, 0.005 from 0.10, 0.01 from 2.00.
THREE_BAND = _schedule(
    ("0", "0.001"), ("0.10", "0.005"), ("2.00", "0.01"), name="example three-band schedule"
)
#: Illustrative two-band USD schedule with a known end of validity.
DATED_TWO_BAND = _schedule(
    ("0", "0.0001"),
    ("1.00", "0.01"),
    name="example dated two-band schedule",
    currency="USD",
    notes="A finer increment is assumed to apply to some prices after valid_through.",
    valid_through=date(2030, 6, 30),
)
LAST_VALID = date(2030, 6, 30)
FIRST_INVALID = date(2030, 7, 1)


# -- to_decimal ---------------------------------------------------------------------


class ToDecimalTests(unittest.TestCase):
    def test_to_decimal_routes_floats_through_str(self) -> None:
        self.assertEqual(to_decimal(0.1), D("0.1"))
        # A computed float keeps its binary error (documented, not hidden).
        self.assertEqual(to_decimal(0.1 + 0.2), D("0.30000000000000004"))
        self.assertEqual(to_decimal(Float64Like(2.5)), D("2.5"))

    def test_to_decimal_ints_strings_and_decimals(self) -> None:
        self.assertEqual(to_decimal(7), D("7"))
        self.assertEqual(to_decimal(Int64Like(12)), D("12"))
        self.assertEqual(to_decimal(" 1.25 "), D("1.25"))
        self.assertEqual(to_decimal(D("3.30")), D("3.30"))

    def test_to_decimal_rejects_non_finite(self) -> None:
        bads = [float("nan"), float("inf"), float("-inf"), D("NaN"), D("sNaN"),
                D("Infinity"), D("-Infinity"), "NaN", "inf", "-Infinity"]
        for bad in bads:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                to_decimal(bad)

    def test_to_decimal_rejects_bool_none_and_other_types(self) -> None:
        # bool is an int subclass; Decimal(str(True)) would raise InvalidOperation,
        # which is not a TypeError.
        for bad in [True, False, None, [1], object()]:
            with self.subTest(bad=bad), self.assertRaises(TypeError):
                to_decimal(bad)

    def test_to_decimal_rejects_unparsable_strings(self) -> None:
        bads = [
            "", "   ", "abc", "1,000",
            # Decimal() itself accepts these: '1_000' -> 1000, '1_0' -> 10, and
            # Arabic-Indic / full-width digits -> 123. A strict loader must not.
            "1_000", "1_0", "١٢٣", "１２",
            "1 000", "0x10", "--1",
        ]
        for bad in bads:
            with self.subTest(bad=bad), self.assertRaises(ValueError):
                to_decimal(bad)

    def test_to_decimal_accepts_plain_literals(self) -> None:
        for text, expected in [("-12.5", "-12.5"), ("+3", "3"), (".5", "0.5"),
                               ("5.", "5"), ("1e3", "1E+3")]:
            with self.subTest(text=text):
                self.assertEqual(to_decimal(text), D(expected))


# -- money_context -------------------------------------------------------------------


class MoneyContextTests(unittest.TestCase):
    def test_money_context_pins_precision_regardless_of_global(self) -> None:
        with decimal.localcontext() as outer:
            outer.prec = 6
            third = aud("1") / 3
        # 1/3 at 34 significant digits = 0.333...3 (34 threes); at prec 6 it
        # would be 0.333333.
        self.assertEqual(third.amount, D("0." + "3" * MONEY_PRECISION))

    def test_negation_and_abs_ignore_the_ambient_context(self) -> None:
        # Decimal unary minus and abs() ROUND to the active context. Evaluated
        # outside money_context, an ambient prec of 6 turns -1234.5678 into -1234.57.
        m = aud("1234.5678")
        with decimal.localcontext() as outer:
            outer.prec = 6
            self.assertEqual((-m).amount, D("-1234.5678"))
            self.assertEqual(abs(aud("-1234.5678")).amount, D("1234.5678"))
        # Default global context (prec 28) vs a 34-significant-digit amount: an
        # ambient evaluation would give -123456789012.1234567890123457.
        big = aud("123456789012.1234567890123456789012")
        self.assertEqual((-big).amount, D("-123456789012.1234567890123456789012"))
        self.assertEqual(-big, aud("0") - big)
        self.assertEqual(abs(-big), big)
        # Negating zero gives +0, never a '-0' in reports.
        self.assertEqual(str(-aud("0")), "AUD 0")
        self.assertEqual(str(-aud("0.00")), "AUD 0.00")

    def test_money_context_traps(self) -> None:
        with money_context() as ctx:
            self.assertEqual(ctx.prec, MONEY_PRECISION)
            with self.assertRaises(decimal.FloatOperation):
                value = 0.1
                D(value)  # the binary expansion would sneak in silently
            with self.assertRaises(decimal.FloatOperation):
                _ = D("1") < 0.5  # implicit float comparison
            with self.assertRaises(decimal.DivisionByZero):
                _ = D("1") / D("0")
            with self.assertRaises(decimal.InvalidOperation):
                _ = D("NaN") < D("1")

    def test_money_context_does_not_leak_traps(self) -> None:
        before = decimal.getcontext().traps[decimal.FloatOperation]
        with money_context():
            pass
        self.assertEqual(decimal.getcontext().traps[decimal.FloatOperation], before)

    def test_exact_context_raises_instead_of_rounding(self) -> None:
        big, tiny = D("1E+20"), D("1E-20")
        with money_context():
            self.assertEqual(big - tiny, big)  # 41 digits: silently rounded
        with exact_context():
            with self.assertRaises(decimal.Inexact):
                _ = big - tiny
            self.assertEqual(D("1234.5678") - D("0.0001"), D("1234.5677"))  # exact: fine
            with self.assertRaises(decimal.FloatOperation):  # the money traps still apply
                _ = D(0.1)
        self.assertFalse(decimal.getcontext().traps[decimal.Inexact])  # not leaked

    def test_quantize_beyond_precision_raises_instead_of_truncating(self) -> None:
        # 1e33 at cent resolution needs 36 significant digits (> 34): the trapped
        # context raises InvalidOperation rather than returning a wrong amount.
        with self.assertRaises(decimal.InvalidOperation):
            quantize_cents(aud("1E+33"), RoundingPolicy.HALF_EVEN)
        # 1e31 at cent resolution is exactly 34 digits: allowed.
        self.assertEqual(
            str(quantize_cents(aud("1E+31"), RoundingPolicy.HALF_EVEN)), "AUD 1" + "0" * 31 + ".00"
        )

    def test_kernel_results_ignore_every_ambient_context_setting(self) -> None:
        # Regression test for P06-D07: money_context copied the caller's
        # context and pinned only precision, rounding and four traps. An extra trap the
        # caller had enabled (Inexact, Rounded) made an ordinary division raise,
        # a narrowed Emin silently cut 1E-30 / 3 to 6 digits, a narrowed Emax
        # made a 7-digit sum overflow, and a caller clamp of 1 rewrote a large
        # product's exponent. Every kernel context is now built from fixed
        # values, so each result below has exactly its default-context
        # representation: as_tuple() compares sign, digits and exponent, not
        # just numeric value. The caller's capitals setting is not tested: the
        # kernel writes no exponent text (format_decimal is fixed-point), so it
        # has no observable effect.
        def results() -> tuple[object, ...]:
            return tuple(
                amount.as_tuple()
                for amount in (
                    (aud("1") / 3).amount,
                    (aud("1E-30") / 3).amount,
                    (aud("1000000") + aud("1")).amount,
                    (aud("1E+30") * 1).amount,
                    (-aud("1234.5678")).amount,
                    quantize_cents(aud("2.005"), RoundingPolicy.HALF_EVEN).amount,
                    round_to_tick(aud("10.001"), THREE_BAND, Side.BUY).amount,
                )
            )

        expected = results()
        self.assertEqual(expected[0], D("0." + "3" * MONEY_PRECISION).as_tuple())
        self.assertEqual(expected[1], D("3." + "3" * (MONEY_PRECISION - 1) + "E-31").as_tuple())
        self.assertEqual(expected[3], D("1E+30").as_tuple())
        all_signals = (decimal.Clamped, decimal.DivisionByZero, decimal.Inexact, decimal.InvalidOperation,
                       decimal.Overflow, decimal.Rounded, decimal.Subnormal, decimal.Underflow,
                       decimal.FloatOperation)
        hostile = {
            "prec 6, ROUND_DOWN, no traps": dict(prec=6, rounding=decimal.ROUND_DOWN, traps=()),
            "every signal trapped": dict(traps=all_signals),
            "narrow Emin": dict(Emin=-3),
            "narrow Emax": dict(Emax=5),
            "clamp 1 with Emax 40": dict(Emax=40, clamp=1),
        }
        for label, settings in hostile.items():
            with self.subTest(context=label), decimal.localcontext() as outer:
                traps = settings.pop("traps", None)
                for name, value in settings.items():
                    setattr(outer, name, value)
                if traps is not None:
                    for signal in all_signals:
                        outer.traps[signal] = signal in traps
                outer.clear_flags()
                self.assertEqual(results(), expected)
                with self.assertRaises(decimal.DivisionByZero):  # the kernel's own traps still apply
                    _ = aud("1") / 0
                with exact_context():
                    with self.assertRaises(decimal.Inexact):
                        _ = D("1E+20") - D("1E-20")
                # The caller's context is unchanged by the kernel.
                self.assertFalse(any(outer.flags[s] for s in all_signals))


# -- Money ---------------------------------------------------------------------------


class MoneyTests(unittest.TestCase):
    def test_money_refuses_float_amount(self) -> None:
        # A float price can never silently become booked money.
        with self.assertRaises(TypeError):
            Money(10.5, "AUD")  # type: ignore[arg-type]
        with self.assertRaises(TypeError):
            Money(Float64Like(10.5), "AUD")  # type: ignore[arg-type]

    def test_money_refuses_float_operands(self) -> None:
        price = aud("10")
        with self.assertRaises(TypeError):
            _ = price * 1.1  # type: ignore[operator]
        with self.assertRaises(TypeError):
            _ = price / 2.0  # type: ignore[operator]
        with self.assertRaises(TypeError):
            _ = price * True
        with self.assertRaises(TypeError):
            _ = price + 1  # type: ignore[operator]

    def test_money_rejects_non_finite_and_unknown_currency(self) -> None:
        with self.assertRaises(ValueError):
            Money(D("NaN"), "AUD")
        with self.assertRaises(ValueError):
            Money(D("Infinity"), "USD")
        with self.assertRaises(ValueError):
            Money(D("1"), "EUR")  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            Money(D("1"), "aud")  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            parse_currency("Aud")

    def test_money_same_currency_arithmetic_is_exact(self) -> None:
        # 0.10 + 0.20 = 0.30 exactly (the float sum would be 0.30000000000000004).
        self.assertEqual(aud("0.10") + aud("0.20"), aud("0.30"))
        self.assertEqual(aud("5") - aud("7.25"), aud("-2.25"))
        self.assertEqual(aud("33.33") * 3, aud("99.99"))
        self.assertEqual(3 * aud("33.33"), aud("99.99"))
        self.assertEqual(aud("33.33") * D("0.5"), aud("16.665"))
        self.assertEqual(aud("10") / 4, aud("2.5"))
        self.assertEqual(aud("1.50").ratio(aud("3")), D("0.5"))
        self.assertEqual(-aud("2"), aud("-2"))
        self.assertEqual(abs(aud("-2")), aud("2"))

    def test_money_currency_mismatch_raises(self) -> None:
        with self.assertRaises(CurrencyMismatchError):
            _ = aud("1") + usd("1")
        with self.assertRaises(CurrencyMismatchError):
            _ = aud("1") - usd("1")
        with self.assertRaises(CurrencyMismatchError):
            _ = aud("1") < usd("2")
        with self.assertRaises(CurrencyMismatchError):
            aud("1").ratio(usd("2"))
        # Equality across currencies is simply False, never an implicit conversion.
        self.assertNotEqual(aud("1"), usd("1"))

    def test_money_division_by_zero_and_non_finite_divisor(self) -> None:
        with self.assertRaises(ZeroDivisionError):
            _ = aud("1") / 0
        with self.assertRaises(ValueError):
            _ = aud("1") / D("NaN")

    def test_money_comparisons_predicates_and_equality(self) -> None:
        self.assertEqual(aud("1.0"), aud("1.00"))
        self.assertEqual(hash(aud("1.0")), hash(aud("1.00")))
        self.assertTrue(aud("1") < aud("2") <= aud("2") < aud("3"))
        self.assertTrue(aud("3") > aud("2") >= aud("2"))
        self.assertTrue(aud("0").is_zero() and aud("1").is_positive() and aud("-1").is_negative())

    def test_money_is_frozen(self) -> None:
        m = aud("1")
        with self.assertRaises(dataclasses.FrozenInstanceError):
            m.amount = D("2")  # type: ignore[misc]

    def test_money_of_and_str_use_fixed_point(self) -> None:
        self.assertEqual(Money.of("12.34", "AUD"), aud("12.34"))
        self.assertEqual(Money.of(0.1, "USD"), usd("0.1"))
        self.assertEqual(str(aud("12.30")), "AUD 12.30")
        # str(Decimal) would print 0E-8.
        self.assertEqual(str(Money(D("0E-8"), "AUD")), "AUD 0.00000000")
        self.assertEqual(format_decimal(D("5.0E-7")), "0.00000050")
        with self.assertRaises(ValueError):
            format_decimal(D("NaN"))

    def test_signed_zero_never_reaches_a_report(self) -> None:
        # Regression test for P06-D01: Decimal keeps the sign of zero, so a small
        # negative amount rounded half-even to cents was Decimal('-0.00') and a
        # report printed "AUD -0.00"; Money.of("-0") printed "AUD -0".
        rounded = quantize_cents(aud("-0.004"), RoundingPolicy.HALF_EVEN)
        self.assertEqual(str(rounded), "AUD 0.00")
        self.assertFalse(rounded.amount.is_signed())
        self.assertEqual(str(quantize_cents(usd("-0.001"), RoundingPolicy.HALF_UP)), "USD 0.00")
        self.assertEqual(str(Money.of("-0", "AUD")), "AUD 0")
        self.assertEqual(str(Money(D("-0.000"), "USD")), "USD 0.000")  # exponent kept
        self.assertEqual(str(aud("-1.25") + aud("1.25")), "AUD 0.00")
        # Equality and hashing are unaffected (-0 == 0 in Decimal).
        self.assertEqual(Money(D("-0.00"), "AUD"), aud("0.00"))
        self.assertEqual(hash(Money(D("-0.00"), "AUD")), hash(aud("0")))

    def test_sum_money(self) -> None:
        self.assertEqual(sum_money([], "AUD"), aud("0"))
        self.assertEqual(sum_money([aud("1.10"), aud("2.20")], "AUD"), aud("3.30"))
        with self.assertRaises(CurrencyMismatchError):
            sum_money([aud("1"), usd("1")], "AUD")


# -- cents quantisation ----------------------------------------------------------------


class QuantizeTests(unittest.TestCase):
    def test_fee_rounds_up_to_cents(self) -> None:
        # A 0.08% fee on AUD 8,338.13 = 6.670504 -> COST_UP 6.68.
        # Half-even rounding would give 6.67 (a cost rounded DOWN).
        fee = aud("8338.13") * D("0.0008")
        self.assertEqual(fee, aud("6.670504"))
        self.assertEqual(quantize_cents(fee, RoundingPolicy.COST_UP), aud("6.68"))
        self.assertEqual(quantize_cents(fee, RoundingPolicy.HALF_EVEN), aud("6.67"))
        # A sub-cent fee never rounds to zero under COST_UP.
        self.assertEqual(quantize_cents(aud("0.001"), RoundingPolicy.COST_UP), aud("0.01"))

    def test_quantize_cents_policies(self) -> None:
        self.assertEqual(quantize_cents(aud("999.999"), RoundingPolicy.PROCEEDS_DOWN), aud("999.99"))
        self.assertEqual(quantize_cents(usd("0.125"), RoundingPolicy.HALF_EVEN), usd("0.12"))
        self.assertEqual(quantize_cents(usd("0.135"), RoundingPolicy.HALF_EVEN), usd("0.14"))
        self.assertEqual(quantize_cents(usd("0.125"), RoundingPolicy.HALF_UP), usd("0.13"))
        # Neutral policies are symmetric in sign.
        self.assertEqual(quantize_cents(aud("-0.125"), RoundingPolicy.HALF_EVEN), aud("-0.12"))
        self.assertEqual(quantize_cents(aud("-0.125"), RoundingPolicy.HALF_UP), aud("-0.13"))
        self.assertEqual(aud("6.6000001").quantize_cents(RoundingPolicy.COST_UP), aud("6.61"))
        self.assertEqual(quantize_cents(aud("0"), RoundingPolicy.COST_UP), aud("0.00"))
        self.assertEqual(quantize_cents(aud("0"), RoundingPolicy.PROCEEDS_DOWN), aud("0.00"))
        with self.assertRaises(TypeError):
            quantize_cents(aud("1"), "COST_UP")  # type: ignore[arg-type]
        with self.assertRaises(TypeError):
            quantize_cents(D("1"), RoundingPolicy.COST_UP)  # type: ignore[arg-type]

    def test_directional_policies_refuse_signed_amounts(self) -> None:
        # Ceiling on a cost booked as a signed debit rounds it toward zero:
        # COST_UP(-6.670504) would be -6.67 (the conservative debit is -6.68), and
        # COST_UP(-0.001) would be -0.00. Costs and proceeds are magnitudes; a
        # negative amount raises instead of being rounded the favourable way.
        for policy in (RoundingPolicy.COST_UP, RoundingPolicy.PROCEEDS_DOWN):
            for amount in ("-6.670504", "-0.001", "-0.019", "-5"):
                with self.subTest(policy=policy, amount=amount):
                    with self.assertRaisesRegex(ValueError, "magnitude"):
                        quantize_cents(aud(amount), policy)


# -- tick schedules and adverse rounding ------------------------------------------------


class TickTests(unittest.TestCase):
    def test_tick_schedules_are_dated_sourced_data(self) -> None:
        self.assertEqual(THREE_BAND.currency, "AUD")
        self.assertEqual(THREE_BAND.verification, "UNVERIFIED")
        self.assertEqual(THREE_BAND.as_of, date(2026, 1, 1))
        self.assertEqual(
            [(b.lower, b.tick) for b in THREE_BAND.bands],
            [(D("0"), D("0.001")), (D("0.10"), D("0.005")), (D("2.00"), D("0.01"))],
        )
        self.assertEqual(DATED_TWO_BAND.currency, "USD")
        self.assertEqual(
            [(b.lower, b.tick) for b in DATED_TWO_BAND.bands],
            [(D("0"), D("0.0001")), (D("1.00"), D("0.01"))],
        )
        self.assertEqual(DATED_TWO_BAND.valid_through, LAST_VALID)
        self.assertIsNone(THREE_BAND.valid_through)

    def test_dated_schedule_is_enforced_after_its_validity_window(self) -> None:
        """A schedule with an end date answers dated queries only up to that date,
        and an undated is_on_tick on it raises, so a price that becomes valid under
        a later, finer schedule is never wrongly rejected."""
        half_increment = usd("10.005")
        self.assertFalse(is_on_tick(half_increment, DATED_TWO_BAND, on=date(2030, 6, 28)))
        self.assertTrue(is_on_tick(usd("10.01"), DATED_TWO_BAND, on=LAST_VALID))
        with self.assertRaisesRegex(TickScheduleNotInEffectError, "2030-06-30"):
            is_on_tick(half_increment, DATED_TWO_BAND, on=FIRST_INVALID)
        with self.assertRaises(TickScheduleNotInEffectError):
            tick_for_price(usd("10.00"), DATED_TWO_BAND, on=FIRST_INVALID)
        with self.assertRaisesRegex(ValueError, "pass on="):
            is_on_tick(half_increment, DATED_TWO_BAND)
        self.assertEqual(tick_for_price(usd("10.00"), DATED_TWO_BAND, on=date(2026, 9, 25)), D("0.01"))
        # Undated rounding on the coarser grid stays adverse: a BUY at 10.003
        # pays 10.01 (>= any finer grid's 10.005).
        self.assertEqual(round_to_tick(usd("10.003"), DATED_TWO_BAND, "BUY"), usd("10.01"))
        # A schedule with no end date: undated and dated queries both work.
        self.assertTrue(is_on_tick(aud("10.01"), THREE_BAND))
        self.assertTrue(is_on_tick(aud("10.01"), THREE_BAND, on=date(2040, 1, 2)))
        with self.assertRaises(TypeError):
            tick_for_price(usd("10.00"), DATED_TWO_BAND, on="2027-01-04")  # type: ignore[arg-type]
        with self.assertRaisesRegex(TypeError, "valid_through"):
            dataclasses.replace(DATED_TWO_BAND, valid_through="2030-06-30")  # type: ignore[arg-type]

    def test_round_to_tick_checks_the_date_when_given(self) -> None:
        self.assertEqual(round_to_tick(usd("10.003"), DATED_TWO_BAND, "BUY", on=LAST_VALID), usd("10.01"))
        with self.assertRaises(TickScheduleNotInEffectError):
            round_to_tick(usd("10.003"), DATED_TWO_BAND, "BUY", on=FIRST_INVALID)
        with self.assertRaises(TypeError):
            round_to_tick(usd("10.003"), DATED_TWO_BAND, "BUY", on="2030-01-01")  # type: ignore[arg-type]

    def test_tick_for_price_band_edges(self) -> None:
        s = THREE_BAND
        self.assertEqual(tick_for_price(aud("0.099"), s), D("0.001"))
        self.assertEqual(tick_for_price(aud("0.10"), s), D("0.005"))
        self.assertEqual(tick_for_price(aud("1.995"), s), D("0.005"))
        self.assertEqual(tick_for_price(aud("2.00"), s), D("0.01"))
        self.assertEqual(tick_for_price(usd("0.9999"), DATED_TWO_BAND), D("0.0001"))
        self.assertEqual(tick_for_price(usd("1.00"), DATED_TWO_BAND), D("0.01"))

    def test_round_to_tick_three_band_is_adverse(self) -> None:
        cases = [
            ("10.001", Side.BUY, "10.01"),  # buyer pays up to the next cent
            ("10.009", Side.SELL, "10.00"),  # seller receives the cent below
            ("10.00", Side.BUY, "10.00"),  # on-tick unchanged
            ("10.00", Side.SELL, "10.00"),
            ("1.9973", Side.BUY, "2.00"),  # 0.005 band rounds up onto 2.00
            ("1.9973", Side.SELL, "1.995"),
            ("0.1234", Side.BUY, "0.125"),
            ("0.1234", Side.SELL, "0.120"),
            ("0.0995", Side.BUY, "0.100"),  # 0.001 band rounds up onto 0.10
            ("0.0995", Side.SELL, "0.099"),
        ]
        for price, side, expected in cases:
            with self.subTest(price=price, side=side):
                result = round_to_tick(aud(price), THREE_BAND, side)
                self.assertEqual(result, aud(expected))
                self.assertTrue(is_on_tick(result, THREE_BAND))

    def test_round_to_tick_two_band(self) -> None:
        cases = [
            ("187.123", "BUY", "187.13"),
            ("187.127", "SELL", "187.12"),
            ("0.51234", "BUY", "0.5124"),
            ("0.99999", "SELL", "0.9999"),
            ("0.99995", "BUY", "1.00"),
        ]
        for price, side, expected in cases:
            with self.subTest(price=price, side=side):
                self.assertEqual(round_to_tick(usd(price), DATED_TWO_BAND, side), usd(expected))

    def test_round_to_tick_property_adverse_on_grid_within_one_tick(self) -> None:
        rng = random.Random(20260925)
        for _ in range(2000):
            units = rng.randint(1, 50_000_000)  # 0.00001 .. 500.00000
            price = aud(str(D(units) / D(100_000)))
            tick = tick_for_price(price, THREE_BAND)
            up = round_to_tick(price, THREE_BAND, Side.BUY)
            if price.amount >= D("0.001"):
                down = round_to_tick(price, THREE_BAND, Side.SELL)
                self.assertLessEqual(down, price)
                self.assertLess(price.amount - down.amount, tick)
                self.assertTrue(is_on_tick(down, THREE_BAND))
            self.assertGreaterEqual(up, price)
            self.assertLess(up.amount - price.amount, tick)
            self.assertTrue(is_on_tick(up, THREE_BAND))

    def test_round_to_tick_rejects_bad_inputs(self) -> None:
        with self.assertRaises(CurrencyMismatchError):
            round_to_tick(usd("10"), THREE_BAND, Side.BUY)
        with self.assertRaises(ValueError):
            round_to_tick(aud("0"), THREE_BAND, Side.BUY)
        with self.assertRaises(ValueError):
            round_to_tick(aud("-1"), THREE_BAND, Side.SELL)
        with self.assertRaises(ValueError):
            # Below the minimum tick there is no valid SELL price.
            round_to_tick(aud("0.0005"), THREE_BAND, Side.SELL)
        with self.assertRaises(ValueError):
            round_to_tick(aud("10"), THREE_BAND, "buy")
        with self.assertRaises(TypeError):
            round_to_tick(D("10"), THREE_BAND, Side.BUY)  # type: ignore[arg-type]
        self.assertIs(parse_side("SELL"), Side.SELL)

    def test_tick_schedule_validation(self) -> None:
        _schedule(("0", "0.001"), ("0.10", "0.005"))  # valid
        with self.assertRaises(ValueError):
            _schedule(("0.01", "0.001"))  # must start at 0
        with self.assertRaises(ValueError):
            _schedule(("0", "0.005"), ("0.102", "0.01"))  # boundary off both grids
        with self.assertRaises(ValueError):
            _schedule(("0", "0.01"), ("0", "0.02"))  # not increasing
        with self.assertRaises(ValueError):
            _schedule(("0", "0"))  # zero tick
        with self.assertRaises(ValueError):
            _schedule(("0", "0.02"), ("0.05", "0.05"))  # 0.05 not on the 0.02 grid


# -- floor_units -------------------------------------------------------------------------


class FloorUnitsTests(unittest.TestCase):
    def test_floor_units_never_over_buys(self) -> None:
        # 1000 / 33.33 = 30.003 -> 30 (30 x 33.33 = 999.90 <= 1000; 31 x = 1033.23).
        self.assertEqual(floor_units(aud("1000"), aud("33.33")), 30)
        # 1000 / 33.34 = 29.994 -> 29; half-even rounding would give 30 and
        # 30 x 33.34 = 1000.20 > 1000 (an over-spend).
        self.assertEqual(floor_units(aud("1000"), aud("33.34")), 29)
        # Exact multiple: 1000 / 25 = 40.
        result = floor_units(aud("1000"), aud("25"))
        self.assertEqual(result, 40)
        self.assertIs(type(result), int)

    def test_floor_units_is_exact_when_the_quotient_rounds_up(self) -> None:
        # 0.999...9 (40 nines) / 1 rounds UP to 1 at 34 significant digits; the
        # result must still be 0 (1 x 1 > the notional).
        notional = Money(D("0." + "9" * 40), "AUD")
        self.assertEqual(floor_units(notional, aud("1")), 0)
        self.assertEqual(floor_units(Money(D("2." + "9" * 40), "AUD"), aud("1")), 2)

    def test_floor_units_never_over_buys_by_a_rounded_product(self) -> None:
        # Regression test for P06-D04. The source checked price x units <=
        # notional in the 34-digit context, where the product itself rounds:
        # 3 x 0.333...34 (34 threes) = 1.000...002 (35 digits) rounded to 1, so
        # 3 units were returned for a notional of 1. The exact answer is 2.
        price = Money(D("0." + "3" * 34 + "4"), "AUD")
        units = floor_units(aud("1"), price)
        self.assertEqual(units, 2)
        self.assertGreater(Fraction(price.amount) * 3, 1)  # 3 really is unaffordable

    def test_floor_units_is_exact_beyond_34_integer_digits(self) -> None:
        # A quotient with more than 34 integer digits loses whole units when
        # rounded; the exact floor keeps them (largest affordable, not just safe).
        notional = Money(D("1" + "0" * 39 + "7"), "AUD")  # 1E+40 + 7
        self.assertEqual(floor_units(notional, aud("1")), 10**40 + 7)
        self.assertEqual(floor_units(notional, aud("1"), lot_size=5), 10**40 + 5)

    def test_floor_units_lot_size_and_edges(self) -> None:
        # 9999 / 33.33 = 300 exactly; lots of 7 -> 294 (42 lots).
        self.assertEqual(floor_units(aud("9999"), aud("33.33"), lot_size=7), 294)
        self.assertEqual(floor_units(aud("9999"), aud("33.33"), lot_size=100), 300)
        self.assertEqual(floor_units(aud("0"), aud("33.33")), 0)
        self.assertEqual(floor_units(usd("0.99"), usd("1.00")), 0)

    def test_floor_units_rejects(self) -> None:
        cases = [("-1", "10", 1), ("100", "0", 1), ("100", "-5", 1), ("100", "10", 0), ("100", "10", True)]
        for notional, price, lot in cases:
            with self.subTest(notional=notional, price=price, lot=lot), self.assertRaises(ValueError):
                floor_units(aud(notional), aud(price), lot_size=lot)

    def test_floor_units_type_and_currency_checks(self) -> None:
        with self.assertRaises(CurrencyMismatchError):
            floor_units(aud("100"), usd("10"))
        with self.assertRaises(TypeError):
            floor_units(D("100"), aud("10"))  # type: ignore[arg-type]


if __name__ == "__main__":
    unittest.main()
