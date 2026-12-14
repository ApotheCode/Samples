# @provenance new

"""Tests for money_kernel.fifo_lots (standard-library unittest only)."""

from __future__ import annotations

import dataclasses
import decimal
import unittest
from datetime import UTC, datetime, timedelta, timezone
from decimal import Decimal as D

from money_kernel.fifo_lots import InsufficientLotsError, Lot, LotBook, basis_of, split_resolution
from money_kernel.money import CurrencyMismatchError, Money


def aud(value: str) -> Money:
    return Money(D(value), "AUD")


T0 = datetime(2026, 1, 5, 9, 30, tzinfo=UTC)


def book_of(*lots: tuple[str, str]) -> LotBook:
    """A book of (quantity, total fee-inclusive cost) lots, one day apart."""
    book = LotBook("AUD")
    for i, (qty, cost) in enumerate(lots):
        book.add(D(qty), aud(cost), T0 + timedelta(days=i))
    return book


class LotBookBehaviourTests(unittest.TestCase):
    def test_consume_is_fifo_and_splits_the_head_lot(self) -> None:
        book = book_of(("10", "10.00"), ("5", "10.00"), ("8", "24.00"))
        slices = book.consume(D("12"))
        self.assertEqual([(s.quantity, s.basis) for s in slices], [(D("10"), aud("10.00")), (D("2"), aud("4.00"))])
        self.assertEqual([s.acquired_at for s in slices], [T0, T0 + timedelta(days=1)])
        # The split remainder keeps the rest of the basis and its acquisition time, at the front.
        head = book.lots()[0]
        self.assertEqual((head.quantity, head.basis, head.acquired_at), (D("3"), aud("6.00"), T0 + timedelta(days=1)))
        self.assertEqual(head.unit_cost(), aud("2.00"))
        self.assertEqual(book.total_quantity(), D("11"))
        self.assertEqual(len(book), 2)

    def test_consuming_everything_empties_the_book(self) -> None:
        book = book_of(("1.5", "6.00"), ("2.5", "15.00"))
        slices = book.consume(4)
        self.assertEqual(sum((s.quantity for s in slices), D("0")), D("4"))
        self.assertEqual(basis_of(slices, "AUD"), aud("21.00"))
        self.assertEqual(len(book), 0)
        self.assertEqual(book.total_quantity(), D("0"))
        self.assertEqual(book.cost_basis(), aud("0"))
        self.assertEqual(book.average_unit_cost(), aud("0"))

    def test_insufficient_quantity_raises_and_leaves_the_book_unchanged(self) -> None:
        book = book_of(("3", "3.00"), ("4", "8.00"))
        before = book.lots()
        with self.assertRaises(InsufficientLotsError):
            book.consume(D("7.0001"))
        self.assertEqual(book.lots(), before)

    def test_cost_basis_and_average_unit_cost(self) -> None:
        book = book_of(("10", "10.00"), ("30", "60.00"))
        self.assertEqual(book.cost_basis(), aud("70.00"))
        self.assertEqual(book.average_unit_cost(), aud("1.75"))
        self.assertEqual(basis_of(book.lots(), "AUD"), aud("70.00"))

    def test_split_allocates_basis_pro_rata_and_conserves_it_exactly(self) -> None:
        # A unit cost of 9099250.48 / 14.0892 needs more than 34 digits, so a
        # book that stores unit costs cannot conserve this basis. Storing the
        # lot's basis and giving the remainder basis - share conserves it.
        book = book_of(("14.0892", "9099250.48"))
        slices = book.consume(D("11.5813"))
        # 9099250.48 x 11.5813 / 14.0892 = 7479569.4279..., half-even to cents.
        self.assertEqual(slices[0].basis, aud("7479569.43"))
        self.assertEqual(book.lots()[0].basis, aud("1619681.05"))
        self.assertEqual(basis_of(slices, "AUD") + book.cost_basis(), aud("9099250.48"))
        self.assertEqual(slices[0].quantity + book.total_quantity(), D("14.0892"))

    def test_split_resolution_is_the_finer_of_the_basis_and_the_minor_unit(self) -> None:
        self.assertEqual(split_resolution(aud("7.00")), -2)
        self.assertEqual(split_resolution(aud("7")), -2)
        self.assertEqual(split_resolution(aud("5E+3")), -2)
        self.assertEqual(split_resolution(aud("1.2345678")), -7)
        self.assertEqual(split_resolution(aud("1.2300000")), -2)  # the value's digits, not its exponent
        self.assertEqual(split_resolution(aud("0E-9")), -2)
        # Thirds of AUD 7.00 are allocated in cents and still add back to 7.00.
        book = book_of(("3", "7.00"))
        parts = [book.consume(1)[0].basis for _ in range(3)]
        self.assertEqual(parts, [aud("2.33"), aud("2.34"), aud("2.33")])
        self.assertEqual(parts[0] + parts[1] + parts[2], aud("7.00"))

    def test_unrepresentable_split_is_refused_and_leaves_the_book_unchanged(self) -> None:
        # 1E+20 - 1E-20 needs 41 digits. Rounding it would leave 1E+20 held
        # after a disposal; the book refuses instead.
        book = book_of(("1E+20", "100.00"), ("5", "5.00"))
        before = book.lots()
        with self.assertRaisesRegex(ValueError, "34 significant digits"):
            book.consume(D("1E-20"))
        self.assertEqual(book.lots(), before)
        self.assertEqual(book.total_quantity(), D("1E+20") + 5)

    def test_add_refuses_a_lot_whose_totals_would_be_inexact(self) -> None:
        book = book_of(("1E+20", "100.00"))
        with self.assertRaisesRegex(ValueError, "34 significant digits"):
            book.add(D("1E-20"), aud("0.01"), T0)
        with self.assertRaisesRegex(ValueError, "34 significant digits"):
            book.add(D("1"), Money(D("0." + "3" * 40), "AUD"), T0)  # a 40-digit cost
        self.assertEqual(len(book), 1)

    def test_lots_are_immutable_snapshots(self) -> None:
        book = book_of(("10", "10.00"))
        snapshot = book.lots()
        with self.assertRaises(dataclasses.FrozenInstanceError):
            snapshot[0].quantity = D("99")  # type: ignore[misc]
        book.consume(D("4"))
        self.assertEqual(snapshot[0].quantity, D("10"))  # the snapshot did not change

    def test_acquired_at_is_normalised_to_utc(self) -> None:
        book = LotBook("AUD")
        local = datetime(2026, 1, 5, 17, 30, tzinfo=timezone(timedelta(hours=8)))
        book.add(D("1"), aud("1"), local)
        self.assertEqual(book.lots()[0].acquired_at, T0)
        self.assertIs(book.lots()[0].acquired_at.tzinfo, UTC)


class LotBookValidationTests(unittest.TestCase):
    def test_add_refuses_invalid_quantities(self) -> None:
        book = LotBook("AUD")
        for bad, exc in [(0.5, TypeError), (True, TypeError), ("1", TypeError), (None, TypeError),
                         (D("0"), ValueError), (-1, ValueError), (D("NaN"), ValueError), (D("Infinity"), ValueError)]:
            with self.subTest(bad=bad), self.assertRaises(exc):
                book.add(bad, aud("1"), T0)  # type: ignore[arg-type]
        self.assertEqual(len(book), 0)

    def test_add_refuses_invalid_costs_and_times(self) -> None:
        book = LotBook("AUD")
        with self.assertRaises(TypeError):
            book.add(D("1"), D("1.00"), T0)  # type: ignore[arg-type]
        with self.assertRaises(TypeError):
            book.add(D("1"), 1.0, T0)  # type: ignore[arg-type]
        with self.assertRaises(ValueError):
            book.add(D("1"), Money(D("1"), "USD"), T0)
        with self.assertRaises(ValueError):
            book.add(D("1"), aud("-0.01"), T0)
        with self.assertRaisesRegex(ValueError, "timezone-aware"):
            book.add(D("1"), aud("1"), datetime(2026, 1, 5, 9, 30))
        with self.assertRaises(TypeError):
            book.add(D("1"), aud("1"), "2026-01-05")  # type: ignore[arg-type]
        self.assertEqual(len(book), 0)
        book.add(D("1"), aud("0"), T0)  # a zero-cost lot is valid
        self.assertEqual(len(book), 1)

    def test_consume_refuses_invalid_quantities(self) -> None:
        book = book_of(("5", "5.00"))
        for bad, exc in [(1.0, TypeError), (False, TypeError), (D("0"), ValueError), (D("-1"), ValueError)]:
            with self.subTest(bad=bad), self.assertRaises(exc):
                book.consume(bad)  # type: ignore[arg-type]
        self.assertEqual(book.total_quantity(), D("5"))

    def test_book_refuses_an_unknown_currency_and_foreign_lots(self) -> None:
        with self.assertRaises(ValueError):
            LotBook("EUR")
        with self.assertRaises(CurrencyMismatchError):
            basis_of([Lot(D("1"), Money(D("1"), "USD"), T0)], "AUD")


class LotBookRegressionTests(unittest.TestCase):
    def test_split_ignores_a_low_ambient_precision(self) -> None:
        # Regression test for P06-D02: the split ran in the ambient decimal
        # context, so with prec 6, 1234.5678 - 0.0001 = 1234.5677 was rounded to
        # 1234.57 and quantity was not conserved.
        book = book_of(("1234.5678", "1234.57"))
        with decimal.localcontext() as ctx:
            ctx.prec = 6
            slices = book.consume(D("0.0001"))
            remaining = book.total_quantity()
        self.assertEqual(slices[0].quantity, D("0.0001"))
        self.assertEqual(remaining, D("1234.5677"))
        self.assertEqual(book.lots()[0].quantity, D("1234.5677"))

    def test_float_quantity_is_refused_at_the_door(self) -> None:
        # Regression test for P06-D03: add() accepted a float quantity; the book
        # then held a float and every later total, consume or basis call raised
        # TypeError far from the cause. It is now refused at add(), with a
        # message that names the problem, and the book stays usable.
        book = book_of(("2", "2.00"))
        with self.assertRaisesRegex(TypeError, "never float"):
            book.add(0.1, aud("1.00"), T0)  # type: ignore[arg-type]
        self.assertEqual(book.total_quantity(), D("2"))
        self.assertEqual(book.consume(D("1"))[0].quantity, D("1"))
        self.assertEqual(book.cost_basis(), aud("1.00"))

    def test_add_refuses_an_acquisition_older_than_the_latest(self) -> None:
        # Regression test for P06-D06: lots were queued in insertion order,
        # whatever their acquired_at. A lot dated 1 March added before one dated
        # 1 January was consumed first, and lots() ("oldest first") listed the
        # newer lot ahead of the older. add() now refuses an acquisition earlier
        # than the latest one the book has accepted, so FIFO by insertion is
        # FIFO by acquisition time. Equal times are allowed and keep insertion order.
        march, january = T0 + timedelta(days=55), T0 - timedelta(days=4)
        book = LotBook("AUD")
        book.add(D("5"), aud("50.00"), march)
        with self.assertRaisesRegex(ValueError, "acquisition order"):
            book.add(D("5"), aud("10.00"), january)
        self.assertEqual([(lot.quantity, lot.basis, lot.acquired_at) for lot in book.lots()],
                         [(D("5"), aud("50.00"), march)])
        # Equal acquisition times are accepted and consumed in insertion order.
        book.add(D("2"), aud("4.00"), march)
        self.assertEqual([s.basis for s in book.consume(D("6"))], [aud("50.00"), aud("2.00")])
        # The bound survives disposals: a disposal already taken from the March
        # lots would have taken the earlier lot first, so the book cannot accept it later.
        book.consume(D("1"))
        self.assertEqual(len(book), 0)
        with self.assertRaisesRegex(ValueError, "acquisition order"):
            book.add(D("1"), aud("1.00"), january)
        # An equal instant in another time zone is the same acquisition time.
        book.add(D("1"), aud("1.00"), march.astimezone(timezone(timedelta(hours=8))))
        self.assertEqual(book.lots()[0].acquired_at, march)

    def test_book_ignores_ambient_traps_and_exponent_limits(self) -> None:
        # P06-D07 in the lot book: with the caller's Emax at 5, adding a lot of
        # 1E+6 overflowed inside exact_context and was reported as "cannot be
        # represented exactly"; with the caller trapping Rounded, an
        # informational unit cost raised. Neither depends on the caller now.
        with decimal.localcontext() as outer:
            outer.Emax = 5
            outer.traps[decimal.Rounded] = True
            book = book_of(("1E+6", "3000000.00"), ("2", "1.00"))
            self.assertEqual(book.total_quantity(), D("1000002"))
            self.assertEqual(book.consume(D("3"))[0].basis, aud("9.00"))
            self.assertEqual(book.lots()[0].unit_cost(), aud("3.00"))
            average = book.average_unit_cost()  # 2999992.00 / 999999: rounded to 34 digits
        self.assertEqual(average, book.average_unit_cost())  # the same as in the default context
        self.assertEqual(len(average.amount.as_tuple().digits), 34)

    def test_lot_unit_cost_is_money(self) -> None:
        lot = Lot(D("3"), aud("3.30"), T0)
        self.assertEqual(lot.unit_cost(), aud("1.10"))


if __name__ == "__main__":
    unittest.main()
