# @provenance sanitised-adaptation
# @origin python-platform-codebase
# @changes M-06-07, M-06-08, M-06-09, M-06-10, M-06-11, M-06-19, M-06-21

"""FIFO acquisition-lot book for one holding, built on the money kernel.

Each acquisition creates a :class:`Lot` that stores its quantity and its
``basis``: the fee-inclusive total cost of the lot as
:class:`~money_kernel.money.Money` (acquisition fees are capitalised into the
basis by the caller). Disposals consume lots strictly oldest first (FIFO); a
partially consumed head lot is split, and the remainder keeps its
``acquired_at``.

Lots must be added in acquisition order. :meth:`LotBook.add` refuses a lot
whose ``acquired_at`` is earlier than that of any lot the book has already
accepted, including lots since consumed, so the queue order is the acquisition
order. Lots with the same ``acquired_at`` are consumed in the order they were
added. A late-booked earlier acquisition needs a new book, replayed from the
full history in time order; disposals carry no time, so the book cannot place
it among them.

Invariants:

* every quantity is a finite Decimal and every basis is non-negative Money in
  the book's currency (floats are refused at the door, so the book can never
  be left holding a value that later arithmetic rejects);
* quantity and basis are conserved exactly across :meth:`LotBook.consume`:
  ``quantity_before == quantity(consumed) + quantity_after`` and
  ``basis_before == basis(consumed) + basis_after``. A split gives the
  consumed slice its pro-rata share of the basis, rounded half-even to the
  split resolution (see :func:`split_resolution`), and gives the remainder
  ``basis - share``, so the two always add back to the original;
* the lots are held in non-decreasing ``acquired_at`` order (see above);
* quantities and totals are computed in
  :func:`~money_kernel.money.exact_context`. An operation that would need more
  than 34 significant digits (for example consuming ``1E-20`` from a lot of
  ``1E+20``) raises ``ValueError`` and leaves the book unchanged, instead of
  rounding a quantity away. The ambient decimal context is never used.

This is a cost-basis book, not tax-reporting software.
"""

from __future__ import annotations

from collections import deque
from collections.abc import Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal, Inexact
from fractions import Fraction

from money_kernel.money import (
    D_ZERO,
    MINOR_UNIT_EXPONENT,
    Currency,
    CurrencyMismatchError,
    Money,
    exact_context,
    parse_currency,
)

__all__ = ["InsufficientLotsError", "Lot", "LotBook", "basis_of", "split_resolution"]


class InsufficientLotsError(Exception):
    """A consume request exceeds the total quantity held in the book."""


def _require_quantity(value: object, what: str) -> Decimal:
    """A strictly positive, finite Decimal or int quantity (never float or bool)."""
    if isinstance(value, bool) or not isinstance(value, (Decimal, int)):
        raise TypeError(f"{what} must be Decimal or int (never float/bool), got {type(value)!r}")
    result = Decimal(value) if isinstance(value, int) else value
    if not result.is_finite():
        raise ValueError(f"{what} must be finite, got {result!r}")
    if result <= D_ZERO:
        raise ValueError(f"{what} must be > 0, got {result}")
    return result


def _require_utc(when: object) -> datetime:
    """An aware datetime, converted to UTC. Naive datetimes are refused."""
    if not isinstance(when, datetime):
        raise TypeError(f"acquired_at must be a datetime, got {type(when)!r}")
    if when.tzinfo is None or when.utcoffset() is None:
        raise ValueError("acquired_at must be timezone-aware; a naive time has no defined instant")
    return when.astimezone(UTC)


@dataclass(frozen=True, slots=True)
class Lot:
    """A single acquisition slice. Immutable.

    ``basis`` is the fee-inclusive total cost of the slice:
    ``acquisition notional + fees`` for a whole lot, or its allocated share
    after a split.
    """

    quantity: Decimal
    basis: Money
    acquired_at: datetime

    def unit_cost(self) -> Money:
        """``basis / quantity``, rounded to 34 significant digits (informational)."""
        return self.basis / self.quantity


def split_resolution(basis: Money) -> int:
    """Decimal exponent to which a split allocates ``basis``.

    The finer of the currency's minor unit and the exponent of the basis's
    last non-zero digit, so a basis booked in cents is allocated in cents, a
    basis with more significant digits keeps them, and trailing zeros
    (``31569.9900000``) do not change the result.
    """
    minor = int(MINOR_UNIT_EXPONENT[basis.currency].as_tuple().exponent)
    _, digits, exponent = basis.amount.as_tuple()  # Money amounts are finite
    text = "".join(map(str, digits)).rstrip("0")
    if not text:  # a zero basis: every share is zero
        return minor
    return min(int(exponent) + len(digits) - len(text), minor)


def _pro_rata_share(basis: Money, part: Decimal, whole: Decimal) -> Decimal:
    """``basis * part / whole`` rounded half-even to :func:`split_resolution`.

    Computed in exact rational arithmetic, so the only rounding is the final,
    stated one. Runs in :func:`exact_context`, where ``scaleb`` raises if the
    share needs more than 34 digits at that resolution.
    """
    exponent = split_resolution(basis)
    scaled = Fraction(basis.amount) * Fraction(part) / Fraction(whole) * 10 ** (-exponent)
    with exact_context():
        return Decimal(round(scaled)).scaleb(exponent)  # round(Fraction) is half-even


def _totals(lots: Iterable[Lot], currency: Currency) -> tuple[Decimal, Money]:
    """Exact (quantity, basis) totals; raises ``ValueError`` if not representable."""
    try:
        with exact_context():
            quantity = D_ZERO
            basis = D_ZERO
            for lot in lots:
                if lot.basis.currency != currency:
                    raise CurrencyMismatchError(f"lot basis is {lot.basis.currency}; expected {currency}")
                quantity += lot.quantity
                basis += lot.basis.amount
    except Inexact as exc:
        raise ValueError("lot totals cannot be represented exactly in 34 significant digits") from exc
    return quantity, Money(basis, currency)


def basis_of(lots: Iterable[Lot], currency: Currency | str) -> Money:
    """Exact total basis of ``lots`` (all in ``currency``).

    Raises ``ValueError`` if the total cannot be represented exactly in 34
    significant digits (never the case for the lots of one book, or for the
    slices one consume call returns).
    """
    return _totals(lots, parse_currency(str(currency)))[1]


class LotBook:
    """FIFO book of acquisition lots for one holding, in one currency."""

    def __init__(self, currency: Currency | str) -> None:
        self._currency: Currency = parse_currency(str(currency))
        self._lots: deque[Lot] = deque()
        # The latest acquired_at accepted so far; it never decreases, even
        # when the lots that carried it have been consumed.
        self._latest_acquired_at: datetime | None = None

    @property
    def currency(self) -> Currency:
        return self._currency

    def add(self, quantity: Decimal | int, cost: Money, acquired_at: datetime) -> None:
        """Append a new lot at the back of the FIFO queue.

        ``cost`` is the fee-inclusive total cost of the lot (notional plus
        fees), as non-negative Money in the book's currency. ``acquired_at``
        must be timezone-aware and no earlier than the latest acquisition time
        the book has accepted (``ValueError`` otherwise); an equal time is
        allowed and is consumed after the lots added before it. Every argument
        is validated, and the new totals are checked to be exactly
        representable, before the book changes.
        """
        qty = _require_quantity(quantity, "lot quantity")
        if not isinstance(cost, Money):
            raise TypeError(f"cost must be Money, got {type(cost)!r}")
        if cost.currency != self._currency:
            raise ValueError(f"cost is {cost.currency}; this book is {self._currency}")
        if cost.is_negative():
            raise ValueError(f"lot cost must be >= 0, got {cost}")
        when = _require_utc(acquired_at)
        if self._latest_acquired_at is not None and when < self._latest_acquired_at:
            raise ValueError(
                f"acquired_at {when.isoformat()} is earlier than {self._latest_acquired_at.isoformat()}, "
                "already accepted by this book; lots must be added in acquisition order"
            )
        lot = Lot(quantity=qty, basis=cost, acquired_at=when)
        _totals((*self._lots, lot), self._currency)  # raises before any change
        self._lots.append(lot)
        self._latest_acquired_at = when

    def consume(self, quantity: Decimal | int) -> list[Lot]:
        """Consume ``quantity`` from the front of the book (FIFO).

        Returns the consumed slices in consumption order. When the head lot is
        only partially consumed it is split: the consumed slice takes its
        pro-rata share of the basis and the remainder keeps the rest (and its
        ``acquired_at``) at the front of the book.

        The new state is computed in full before it replaces the old one, so
        every failure leaves the book unchanged. Raises
        ``InsufficientLotsError`` when ``quantity`` exceeds
        :meth:`total_quantity`, ``TypeError`` for a float or bool, and
        ``ValueError`` when ``quantity <= 0`` or when the split cannot be
        represented exactly in 34 significant digits.
        """
        wanted = _require_quantity(quantity, "consume quantity")
        total = self.total_quantity()
        if wanted > total:
            raise InsufficientLotsError(
                f"cannot consume {wanted}: only {total} held across {len(self._lots)} lot(s)"
            )

        lots = deque(self._lots)
        consumed: list[Lot] = []
        try:
            with exact_context():
                remaining = wanted
                while remaining > D_ZERO:
                    head = lots[0]
                    if head.quantity <= remaining:
                        # The whole head lot is consumed.
                        lots.popleft()
                        consumed.append(head)
                        remaining -= head.quantity
                    else:
                        # Split the head lot. The two bases add back to the
                        # original by construction: rest = basis - share.
                        share = _pro_rata_share(head.basis, remaining, head.quantity)
                        rest = head.basis.amount - share
                        consumed.append(Lot(remaining, Money(share, self._currency), head.acquired_at))
                        lots[0] = Lot(head.quantity - remaining, Money(rest, self._currency), head.acquired_at)
                        remaining = D_ZERO
        except Inexact as exc:
            raise ValueError(
                f"consuming {wanted} cannot be represented exactly in 34 significant digits; "
                "the book is unchanged"
            ) from exc
        _totals(consumed, self._currency)  # both raise before any change
        _totals(lots, self._currency)
        self._lots = lots
        return consumed

    def lots(self) -> tuple[Lot, ...]:
        """The lots currently held, oldest first (immutable snapshots)."""
        return tuple(self._lots)

    def total_quantity(self) -> Decimal:
        """Exact sum of lot quantities currently held."""
        return _totals(self._lots, self._currency)[0]

    def cost_basis(self) -> Money:
        """Exact total fee-inclusive cost basis: the sum of lot bases."""
        return _totals(self._lots, self._currency)[1]

    def average_unit_cost(self) -> Money:
        """Weighted-average unit cost: cost_basis / total_quantity, rounded to
        34 significant digits (zero when empty)."""
        quantity, basis = _totals(self._lots, self._currency)
        if quantity <= D_ZERO:
            return Money.zero(self._currency)
        return basis / quantity

    def __len__(self) -> int:
        return len(self._lots)
