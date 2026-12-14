# @provenance new

"""Seeded randomised property tests (standard library only, no hypothesis).

Each property runs a fixed number of cases from a fixed seed, so a run is
reproducible; a failing case reports its inputs through subTest.
"""

from __future__ import annotations

import random
import struct
import unittest
from datetime import UTC, datetime, timedelta
from decimal import ROUND_CEILING, ROUND_FLOOR, ROUND_HALF_EVEN, localcontext
from decimal import Decimal as D
from fractions import Fraction

from money_kernel.fifo_lots import LotBook, basis_of, split_resolution
from money_kernel.money import (
    CurrencyMismatchError,
    Money,
    RoundingPolicy,
    floor_units,
    quantize_cents,
    sum_money,
    to_decimal,
)

CASES = 500
CENT = D("0.01")


def random_amount(rng: random.Random, max_units: int = 10**9, places: int = 6) -> D:
    """A non-negative amount with up to ``places`` decimal places."""
    return D(rng.randint(0, max_units)).scaleb(-places)


class RoundingProperties(unittest.TestCase):
    def test_rounded_costs_are_never_under_and_proceeds_never_over(self) -> None:
        rng = random.Random(1)
        for case in range(CASES):
            amounts = [Money(random_amount(rng), "AUD") for _ in range(rng.randint(1, 12))]
            exact = sum_money(amounts, "AUD")
            up = sum_money((quantize_cents(a, RoundingPolicy.COST_UP) for a in amounts), "AUD")
            down = sum_money((quantize_cents(a, RoundingPolicy.PROCEEDS_DOWN) for a in amounts), "AUD")
            with self.subTest(case=case, amounts=[str(a) for a in amounts]):
                self.assertGreaterEqual(up, exact)
                self.assertLessEqual(down, exact)
                # Each item moves by less than one cent.
                self.assertLess((up - exact).amount, CENT * len(amounts))
                self.assertLess((exact - down).amount, CENT * len(amounts))
                # Rounding the total up once is never more than summing rounded items.
                self.assertLessEqual(quantize_cents(exact, RoundingPolicy.COST_UP), up)

    def test_policies_land_on_the_cent_grid_and_are_idempotent(self) -> None:
        rng = random.Random(2)
        for case in range(CASES):
            m = Money(random_amount(rng), "USD")
            for policy in RoundingPolicy:
                r = quantize_cents(m, policy)
                with self.subTest(case=case, amount=str(m), policy=policy):
                    self.assertEqual(r.amount.as_tuple().exponent, -2)
                    self.assertEqual(quantize_cents(r, policy), r)
                    self.assertLess(abs(r - m).amount, CENT)


class CurrencyProperties(unittest.TestCase):
    def test_arithmetic_is_closed_over_one_currency_and_refuses_mixing(self) -> None:
        rng = random.Random(3)
        for case in range(CASES):
            cur, other = rng.sample(["AUD", "USD"], 2)
            a = Money(random_amount(rng), cur)
            b = Money(random_amount(rng), cur)
            k = D(rng.randint(1, 1000))
            with self.subTest(case=case, a=str(a), b=str(b)):
                for result in (a + b, a - b, a * k, k * a, a / k, -a, abs(a)):
                    self.assertEqual(result.currency, cur)
                self.assertEqual((a + b) - b, a)
                with self.assertRaises(CurrencyMismatchError):
                    _ = a + Money(b.amount, other)


class FloatDoorProperties(unittest.TestCase):
    def test_floats_enter_by_their_shortest_repr_and_round_trip(self) -> None:
        rng = random.Random(4)
        for case in range(CASES):
            # Random finite doubles from random bit patterns, plus "price-like" values.
            bits = rng.getrandbits(64)
            x = struct.unpack("<d", struct.pack("<Q", bits))[0]
            if x != x or x in (float("inf"), float("-inf")):
                continue
            for value in (x, rng.randint(0, 10**7) / 100):
                with self.subTest(case=case, value=repr(value)):
                    d = to_decimal(value)
                    self.assertEqual(d, D(repr(value)))
                    self.assertEqual(float(d), value)


class SizingProperties(unittest.TestCase):
    def _check(self, notional: Money, price: Money, lot: int) -> None:
        n = floor_units(notional, price, lot_size=lot)
        with self.subTest(notional=str(notional), price=str(price), lot=lot):
            self.assertIs(type(n), int)
            self.assertEqual(n % lot, 0)
            # Exact rational checks: a Money product would itself round at 34 digits.
            self.assertLessEqual(Fraction(price.amount) * n, Fraction(notional.amount))
            self.assertGreater(Fraction(price.amount) * (n + lot), Fraction(notional.amount))

    def test_floor_units_is_the_largest_affordable_lot_multiple(self) -> None:
        rng = random.Random(5)
        for _ in range(CASES):
            price = Money(D(rng.randint(1, 10**7)).scaleb(-rng.randint(0, 6)), "AUD")
            notional = Money(random_amount(rng, 10**12, rng.randint(0, 8)), "AUD")
            self._check(notional, price, rng.choice([1, 1, 5, 7, 100]))

    def test_floor_units_with_34_digit_prices_at_the_boundary(self) -> None:
        # Prices derived as Money / quantity carry 34 significant digits. The
        # notional is k x price rounded to 34 digits: rounded down, it sits just
        # below the cost of k units, the regime in which a 34-digit product
        # rounds back down onto the notional and k looks affordable.
        rng = random.Random(7)
        for _ in range(CASES):
            qty = D(rng.randint(3, 10**6)).scaleb(-rng.randint(0, 4))
            price = Money(D(rng.randint(1, 10**9)).scaleb(-2), "AUD") / qty
            k = rng.randint(1, 10**4)
            with localcontext() as ctx:
                ctx.prec = 34
                ctx.rounding = rng.choice([ROUND_FLOOR, ROUND_FLOOR, ROUND_CEILING, ROUND_HALF_EVEN])
                notional = Money(price.amount * k, "AUD")
            self._check(notional, price, 1)


class LotBookProperties(unittest.TestCase):
    def _run(self, seed: int, make_cost) -> tuple[int, int]:
        """Random acquisitions and disposals; returns (splits, refusals).

        Every add and consume either succeeds or raises ValueError with the book
        unchanged (a total would not be exact in 34 digits). Every disposal
        conserves quantity and basis exactly, and every split share is within
        half a unit of the split resolution of the exact pro-rata share. The
        test's own running totals are exact rationals, so they cannot round.
        """
        rng = random.Random(seed)
        t0 = datetime(2026, 1, 1, tzinfo=UTC)
        splits = refused = 0
        for case in range(100):
            book = LotBook("USD")
            consumed_qty = consumed_basis = added_qty = added_basis = Fraction(0)
            for step in range(40):
                if rng.random() < 0.6 or book.total_quantity() == 0:
                    qty = D(rng.randint(1, 10**6)).scaleb(-rng.randint(0, 4))
                    cost = make_cost(rng, qty)
                    before = book.lots()
                    try:
                        book.add(qty, cost, t0 + timedelta(minutes=step))
                    except ValueError:
                        refused += 1
                        with self.subTest(case=case, step=step, cost=str(cost)):
                            self.assertEqual(book.lots(), before)
                        continue
                    added_qty += Fraction(qty)
                    added_basis += Fraction(cost.amount)
                else:
                    head = book.lots()[0]
                    total = book.total_quantity()
                    want = (total * D(rng.randint(1, 1000)) / D(1000)).quantize(D("0.0001"))
                    if want <= 0:
                        continue
                    before = book.lots()
                    try:
                        slices = book.consume(want)
                    except ValueError:
                        refused += 1
                        with self.subTest(case=case, step=step, want=str(want)):
                            self.assertEqual(book.lots(), before)
                        continue
                    times = [s.acquired_at for s in slices]
                    with self.subTest(case=case, step=step):
                        self.assertEqual(times, sorted(times))  # FIFO order
                        self.assertEqual(sum((s.quantity for s in slices), D("0")), want)
                        if want < head.quantity:  # a split of the head lot
                            splits += 1
                            exact_share = Fraction(head.basis.amount) * Fraction(want) / Fraction(head.quantity)
                            half_unit = Fraction(1, 2) * Fraction(10) ** split_resolution(head.basis)
                            self.assertLessEqual(abs(Fraction(slices[0].basis.amount) - exact_share), half_unit)
                            self.assertEqual(slices[0].basis + book.lots()[0].basis, head.basis)
                    consumed_qty += Fraction(want)
                    consumed_basis += Fraction(basis_of(slices, "USD").amount)
            with self.subTest(case=case):
                self.assertEqual(consumed_qty + Fraction(book.total_quantity()), added_qty)
                self.assertEqual(consumed_basis + Fraction(book.cost_basis().amount), added_basis)
        return splits, refused

    def test_disposals_conserve_quantity_and_basis_with_cent_costs(self) -> None:
        splits, refused = self._run(6, lambda rng, qty: Money(D(rng.randint(0, 10**9)).scaleb(-2), "USD"))
        self.assertGreater(splits, 500)  # the split path was exercised
        self.assertEqual(refused, 0)  # cent costs of this size always fit

    def test_disposals_conserve_quantity_and_basis_with_34_digit_costs(self) -> None:
        # Costs derived through a unit cost of Money / quantity carry 34
        # significant digits: the regime in which a book of unit costs drifts
        # at each split. Here each split still conserves basis exactly, and a
        # lot whose addition would make the totals inexact is refused.
        def cost(rng: random.Random, qty: D) -> Money:
            unit = Money(D(rng.randint(1, 10**9)).scaleb(-2), "USD") / qty
            return unit * qty

        splits, refused = self._run(8, cost)
        self.assertGreater(splits, 500)  # 34-digit bases were split many times
        self.assertGreater(refused, 0)  # and the refusal path was reached


if __name__ == "__main__":
    unittest.main()
