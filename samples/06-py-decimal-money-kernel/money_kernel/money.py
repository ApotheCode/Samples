# @provenance sanitised-adaptation
# @origin python-application-codebase
# @changes M-06-01, M-06-02, M-06-03, M-06-04, M-06-05, M-06-06, M-06-17, M-06-18, M-06-22

"""Decimal money kernel: one representation for booked money.

Conventions:

* Money that is booked (cash, prices, fees, balances) is :class:`decimal.Decimal`
  tagged with a currency: :class:`Money`. Statistics and simulations may use
  binary floats, but they never mix with this module.
* Floats cross into Decimal at exactly one door, :func:`to_decimal`, which routes
  them through ``str`` (``0.1`` becomes ``Decimal("0.1")``) and rejects non-finite
  values. ``Money`` itself refuses floats.
* All arithmetic runs in :func:`money_context`, a context built from fixed
  values (34 digits, half-even, default exponent limits) that copies nothing
  from the caller's context and traps invalid operations, division by zero,
  overflow and any implicit float/Decimal mixing.
* Rounding is always explicit and named for the bound it protects: amounts the
  payer pays round UP (:attr:`RoundingPolicy.COST_UP`), amounts received round
  DOWN (:attr:`RoundingPolicy.PROCEEDS_DOWN`), simulated execution prices round
  adversely to the price increment (:func:`round_to_tick`), unit counts are
  floored integers (:func:`floor_units`).
* Where a silent rounding would break an invariant (an affordability bound, a
  conservation law), the arithmetic is exact: rational (:func:`floor_units`)
  or in :func:`exact_context`, which raises rather than round.
"""

from __future__ import annotations

import math
import numbers
import re
from fractions import Fraction
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import date, datetime
from decimal import (
    ROUND_CEILING,
    ROUND_FLOOR,
    ROUND_HALF_EVEN,
    ROUND_HALF_UP,
    Context,
    Decimal,
    DivisionByZero,
    FloatOperation,
    Inexact,
    InvalidOperation,
    Overflow,
    localcontext,
)
from enum import StrEnum
from typing import Final, Literal, get_args

__all__ = [
    "D_ZERO",
    "MINOR_UNIT_EXPONENT",
    "MONEY_PRECISION",
    "SUPPORTED_CURRENCIES",
    "Currency",
    "CurrencyMismatchError",
    "Money",
    "RoundingPolicy",
    "Side",
    "TickBand",
    "TickSchedule",
    "TickScheduleNotInEffectError",
    "exact_context",
    "floor_units",
    "format_decimal",
    "is_on_tick",
    "money_context",
    "parse_currency",
    "parse_side",
    "quantize_cents",
    "round_to_tick",
    "sum_money",
    "tick_for_price",
    "to_decimal",
]

D_ZERO: Final = Decimal("0")

#: Significant digits for money arithmetic (IEEE 754 decimal128). 34 digits hold
#: 1e12 currency units at 1e-20 resolution, far beyond any booked amount.
MONEY_PRECISION: Final = 34

Currency = Literal["AUD", "USD"]
SUPPORTED_CURRENCIES: Final[tuple[str, ...]] = get_args(Currency)

#: Decimal exponent of each currency's minor unit (cents for AUD and USD).
MINOR_UNIT_EXPONENT: Final[dict[str, Decimal]] = {
    "AUD": Decimal("0.01"),
    "USD": Decimal("0.01"),
}


class CurrencyMismatchError(ValueError):
    """Arithmetic or comparison attempted across two currencies.

    Cross-currency values must go through an explicit, dated FX conversion.
    """


class Side(StrEnum):
    """Order side. Determines which rounding direction is adverse."""

    BUY = "BUY"
    SELL = "SELL"


class RoundingPolicy(StrEnum):
    """Named rounding policies. Pick the one whose bound you need to protect.

    ``COST_UP`` and ``PROCEEDS_DOWN`` take non-negative MAGNITUDES. Book the
    sign (debit/credit) separately: a negative amount raises ``ValueError``,
    because ceiling/floor on a signed debit would round a cost toward zero
    (``-6.670504`` -> ``-6.67``), which understates it.
    """

    #: Amounts the payer PAYS (fees, taxes, estimated costs in an affordability
    #: check), as a magnitude >= 0: rounded up, so a cost is never understated.
    COST_UP = "COST_UP"
    #: Amounts the payee RECEIVES (sale proceeds, credits), as a magnitude
    #: >= 0: rounded down, so proceeds are never overstated.
    PROCEEDS_DOWN = "PROCEEDS_DOWN"
    #: Banker's rounding, for neutral reporting / statement reconciliation.
    HALF_EVEN = "HALF_EVEN"
    #: Half away from zero, for statements that use commercial rounding.
    HALF_UP = "HALF_UP"


_ROUNDING_MODE: Final[dict[RoundingPolicy, str]] = {
    RoundingPolicy.COST_UP: ROUND_CEILING,
    RoundingPolicy.PROCEEDS_DOWN: ROUND_FLOOR,
    RoundingPolicy.HALF_EVEN: ROUND_HALF_EVEN,
    RoundingPolicy.HALF_UP: ROUND_HALF_UP,
}
#: Policies defined on non-negative magnitudes only (see RoundingPolicy).
_MAGNITUDE_POLICIES: Final = frozenset(
    {RoundingPolicy.COST_UP, RoundingPolicy.PROCEEDS_DOWN}
)

#: A plain decimal literal: optional sign, ASCII digits, optional fraction and
#: exponent. No underscores ('1_000'), grouping commas, non-ASCII digits or
#: NaN/Infinity spellings, all of which Decimal() itself would accept or
#: half-accept.
_DECIMAL_LITERAL: Final = re.compile(
    r"[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?"
)


#: Exponent limits of the kernel's contexts: the decimal module's default values,
#: fixed here so that neither the caller's context nor a modified
#: ``decimal.DefaultContext`` changes them.
_MONEY_EMAX: Final = 999_999
_MONEY_EMIN: Final = -999_999


@contextmanager
def money_context() -> Iterator[Context]:
    """Local Decimal context for money arithmetic.

    The context is built from fixed values and copies nothing from the
    caller's context: precision :data:`MONEY_PRECISION`, half-even rounding,
    exponent limits of +/-999999, ``clamp`` 0, ``capitals`` 1 and no flags.
    Exactly four signals are trapped: ``InvalidOperation`` (e.g. NaN
    comparisons), ``DivisionByZero``, ``Overflow`` and ``FloatOperation`` (any
    implicit float/Decimal mixing, including ``Decimal(0.1)`` and
    ``Decimal("1") < 0.5``). A trap the caller enabled or disabled, or a
    narrowed exponent range, has no effect inside it. Flags raised inside it
    do not reach the caller's context.
    """
    ctx = Context(prec=MONEY_PRECISION, rounding=ROUND_HALF_EVEN, Emin=_MONEY_EMIN, Emax=_MONEY_EMAX,
                  capitals=1, clamp=0, flags=[], traps=[])
    for signal in (InvalidOperation, DivisionByZero, Overflow, FloatOperation):
        ctx.traps[signal] = True
    with localcontext(ctx) as active:
        yield active


@contextmanager
def exact_context() -> Iterator[Context]:
    """:func:`money_context` with ``Inexact`` also trapped.

    Any operation whose exact result needs more than :data:`MONEY_PRECISION`
    significant digits raises :class:`decimal.Inexact` instead of returning a
    rounded value. Use it where a silent rounding would break an invariant, such
    as conservation of quantity across a split.
    """
    with money_context() as ctx:
        ctx.traps[Inexact] = True
        yield ctx


def to_decimal(value: object) -> Decimal:
    """Coerce ``value`` to a FINITE Decimal, strictly.

    * ``Decimal`` is returned unchanged if finite.
    * ``int`` (and other :class:`numbers.Integral` types) convert exactly.
    * ``float`` converts via ``str`` so ``0.1`` becomes ``Decimal("0.1")``. Note
      that a *computed* float carries its binary error:
      ``to_decimal(0.1 + 0.2) == Decimal("0.30000000000000004")``.
    * ``str`` must be a plain decimal literal (``"-12.5"``, ``"1e3"``, surrounding
      whitespace allowed); ``"1_000"``, ``"1,000"`` and non-ASCII digits are
      refused.

    Raises ``TypeError`` for ``bool``, ``None`` and any other type, and
    ``ValueError`` for NaN, sNaN, +/-Infinity or an unparsable string.
    """
    if isinstance(value, bool):
        # bool is an int subclass: True would silently become 1.
        raise TypeError("bool is not a numeric amount")
    if value is None:
        raise TypeError("cannot convert None to Decimal")
    if isinstance(value, Decimal):
        result = value
    elif isinstance(value, float):
        if not math.isfinite(value):
            raise ValueError(f"non-finite float {value!r} is not a valid amount")
        result = Decimal(str(value))
    elif isinstance(value, numbers.Integral):
        result = Decimal(int(value))
    elif isinstance(value, str):
        text = value.strip()
        if not text:
            raise ValueError("empty string is not a valid amount")
        if _DECIMAL_LITERAL.fullmatch(text) is None:
            # Decimal() alone accepts '1_000' (-> 1000) and non-ASCII digits.
            raise ValueError(f"not a plain decimal literal: {value!r}")
        try:
            result = Decimal(text)
        except InvalidOperation as exc:  # pragma: no cover - regex is stricter
            raise ValueError(f"not a decimal literal: {value!r}") from exc
    else:
        raise TypeError(f"unsupported type for Decimal conversion: {type(value)!r}")
    if not result.is_finite():
        raise ValueError(f"non-finite amount {result!r} is not allowed")
    return result


def parse_currency(value: str) -> Currency:
    """Validate a currency code (exact, upper-case ISO 4217 among the supported)."""
    if value == "AUD":
        return "AUD"
    if value == "USD":
        return "USD"
    raise ValueError(
        f"unsupported currency {value!r}; supported: {', '.join(SUPPORTED_CURRENCIES)}"
    )


def parse_side(value: Side | str) -> Side:
    """Validate an order side ('BUY' or 'SELL', exact)."""
    if isinstance(value, Side):
        return value
    if value in (Side.BUY.value, Side.SELL.value):
        return Side(value)
    raise ValueError(f"side must be 'BUY' or 'SELL', got {value!r}")


def _require_decimal_operand(value: object, what: str) -> Decimal:
    """Scalar operand for Money * k or Money / k: Decimal or int only."""
    if isinstance(value, bool) or not isinstance(value, (Decimal, int)):
        raise TypeError(
            f"{what} must be Decimal or int (never float/bool), got {type(value)!r}"
        )
    result = Decimal(value) if isinstance(value, int) else value
    if not result.is_finite():
        raise ValueError(f"{what} must be finite, got {result!r}")
    return result


@dataclass(frozen=True, slots=True)
class Money:
    """A finite Decimal amount in one currency. Immutable.

    Arithmetic: ``Money +/- Money`` (same currency), ``Money * k`` and
    ``Money / k`` for Decimal/int ``k``, ``Money / Money`` (same currency) gives a
    plain Decimal ratio. Floats are refused everywhere.

    A signed zero (``-0``, ``-0.00``) is stored as an unsigned zero with the same
    exponent, so no amount ever formats as ``-0.00``.
    """

    amount: Decimal
    currency: Currency

    def __post_init__(self) -> None:
        if not isinstance(self.amount, Decimal):
            raise TypeError(
                f"Money.amount must be Decimal, got {type(self.amount)!r}; "
                "use Money.of() to convert explicitly"
            )
        if not self.amount.is_finite():
            raise ValueError(f"Money.amount must be finite, got {self.amount!r}")
        parse_currency(self.currency)
        if self.amount.is_zero() and self.amount.is_signed():
            # Decimal keeps the sign of zero ('-0.004' rounded half-even to cents
            # is Decimal('-0.00')). copy_abs is exact and keeps the exponent.
            object.__setattr__(self, "amount", self.amount.copy_abs())

    # -- construction -----------------------------------------------------------

    @classmethod
    def of(cls, value: object, currency: Currency | str) -> Money:
        """Build from any value accepted by :func:`to_decimal`."""
        return cls(to_decimal(value), parse_currency(str(currency)))

    @classmethod
    def zero(cls, currency: Currency | str) -> Money:
        return cls(D_ZERO, parse_currency(str(currency)))

    # -- helpers ------------------------------------------------------------------

    def _same(self, other: object, op: str) -> Money:
        if not isinstance(other, Money):
            raise TypeError(f"cannot {op} Money and {type(other)!r}")
        if other.currency != self.currency:
            raise CurrencyMismatchError(
                f"cannot {op} {self.currency} and {other.currency} without an "
                "explicit FX conversion"
            )
        return other

    # -- arithmetic ---------------------------------------------------------------

    def __add__(self, other: Money) -> Money:
        o = self._same(other, "add")
        with money_context():
            return Money(self.amount + o.amount, self.currency)

    def __sub__(self, other: Money) -> Money:
        o = self._same(other, "subtract")
        with money_context():
            return Money(self.amount - o.amount, self.currency)

    def __mul__(self, factor: Decimal | int) -> Money:
        k = _require_decimal_operand(factor, "multiplier")
        with money_context():
            return Money(self.amount * k, self.currency)

    __rmul__ = __mul__

    def __truediv__(self, divisor: Decimal | int) -> Money:
        k = _require_decimal_operand(divisor, "divisor")
        with money_context():
            return Money(self.amount / k, self.currency)

    def ratio(self, other: Money) -> Decimal:
        """``self / other`` for two amounts in the same currency (a pure number)."""
        o = self._same(other, "divide")
        with money_context():
            return self.amount / o.amount

    def __neg__(self) -> Money:
        # Decimal unary minus ROUNDS to the active context: without money_context
        # an ambient prec of 6 would turn -1234.5678 into -1234.57.
        with money_context():
            return Money(-self.amount, self.currency)

    def __abs__(self) -> Money:
        with money_context():
            return Money(abs(self.amount), self.currency)

    # -- comparisons (same currency only) -----------------------------------------

    def __lt__(self, other: Money) -> bool:
        return self.amount < self._same(other, "compare").amount

    def __le__(self, other: Money) -> bool:
        return self.amount <= self._same(other, "compare").amount

    def __gt__(self, other: Money) -> bool:
        return self.amount > self._same(other, "compare").amount

    def __ge__(self, other: Money) -> bool:
        return self.amount >= self._same(other, "compare").amount

    def is_zero(self) -> bool:
        return self.amount == D_ZERO

    def is_positive(self) -> bool:
        return self.amount > D_ZERO

    def is_negative(self) -> bool:
        return self.amount < D_ZERO

    # -- rounding / formatting ------------------------------------------------------

    def quantize_cents(self, policy: RoundingPolicy) -> Money:
        """Round to the currency's minor unit with an explicit policy."""
        return quantize_cents(self, policy)

    def __str__(self) -> str:
        return f"{self.currency} {format_decimal(self.amount)}"


def quantize_cents(value: Money, policy: RoundingPolicy) -> Money:
    """Round ``value`` to its currency's minor unit (cents) using ``policy``.

    Example: ``AUD 6.6000001`` with ``COST_UP`` -> ``AUD 6.61``;
    with ``PROCEEDS_DOWN`` -> ``AUD 6.60``.
    """
    if not isinstance(policy, RoundingPolicy):
        raise TypeError(f"policy must be a RoundingPolicy, got {policy!r}")
    if not isinstance(value, Money):
        raise TypeError(f"value must be Money, got {type(value)!r}")
    if policy in _MAGNITUDE_POLICIES and value.is_negative():
        raise ValueError(
            f"{policy.value} rounds a non-negative magnitude; got {value}. Book the "
            "sign separately (a signed debit would round toward zero and "
            "understate the cost)"
        )
    exponent = MINOR_UNIT_EXPONENT[value.currency]
    with money_context():
        return Money(
            value.amount.quantize(exponent, rounding=_ROUNDING_MODE[policy]),
            value.currency,
        )


def sum_money(values: Iterable[Money], currency: Currency | str) -> Money:
    """Sum amounts that must all be in ``currency``; empty input gives zero."""
    total = Money.zero(currency)
    for item in values:
        total = total + item
    return total


def format_decimal(value: Decimal) -> str:
    """Canonical fixed-point text (never scientific notation: ``0E-8`` -> ``0.00000000``)."""
    if not isinstance(value, Decimal) or not value.is_finite():
        raise ValueError(f"expected a finite Decimal, got {value!r}")
    return format(value, "f")


# -- price-increment (tick) schedules ---------------------------------------------------

Verification = Literal[
    "VERIFIED_PRIMARY_SOURCE", "VERIFIED_SECONDARY_SOURCE", "UNVERIFIED"
]


@dataclass(frozen=True, slots=True)
class TickBand:
    """Prices ``>= lower`` (up to the next band) trade in multiples of ``tick``."""

    lower: Decimal
    tick: Decimal


class TickScheduleNotInEffectError(ValueError):
    """A tick schedule was asked about a date after its validity window."""


@dataclass(frozen=True, slots=True)
class TickSchedule:
    """A price-banded minimum price increment table, stored as dated data.

    Reference data carries its own provenance (``source``, ``source_url``,
    ``as_of``, ``verification``) so that a reader can tell how it was checked.
    ``valid_through`` is the last date the bands are known to describe the
    market (None = no known end). A dated query after it raises
    :class:`TickScheduleNotInEffectError`; see :func:`is_on_tick`.
    """

    name: str
    currency: Currency
    bands: tuple[TickBand, ...]
    source: str
    source_url: str
    as_of: date
    verification: Verification
    notes: str = ""
    valid_through: date | None = None

    def __post_init__(self) -> None:
        parse_currency(self.currency)
        if self.valid_through is not None and (
            isinstance(self.valid_through, datetime)
            or not isinstance(self.valid_through, date)
        ):
            raise TypeError("valid_through must be a datetime.date or None")
        if not self.bands:
            raise ValueError("a tick schedule needs at least one band")
        if self.bands[0].lower != D_ZERO:
            raise ValueError("the first tick band must start at 0")
        previous: TickBand | None = None
        for band in self.bands:
            for field_value in (band.lower, band.tick):
                if not isinstance(field_value, Decimal) or not field_value.is_finite():
                    raise ValueError(
                        f"tick band values must be finite Decimals: {band}"
                    )
            if band.tick <= D_ZERO:
                raise ValueError(f"tick must be > 0: {band}")
            with money_context():
                if band.lower % band.tick != D_ZERO:
                    raise ValueError(f"band lower bound is not on its own tick: {band}")
                if previous is not None:
                    if band.lower <= previous.lower:
                        raise ValueError("tick bands must be strictly increasing")
                    # Rounding up inside the previous band may land exactly on this
                    # band's lower bound, which must then be valid in both bands.
                    if band.lower % previous.tick != D_ZERO:
                        raise ValueError(
                            f"band lower bound {band.lower} is not on the previous "
                            f"tick {previous.tick}"
                        )
            previous = band


def _require_positive_price(price: Money, schedule: TickSchedule) -> None:
    if not isinstance(price, Money):
        raise TypeError(f"price must be Money, got {type(price)!r}")
    if price.currency != schedule.currency:
        raise CurrencyMismatchError(
            f"{schedule.name} is a {schedule.currency} schedule; got a "
            f"{price.currency} price"
        )
    if price.amount <= D_ZERO:
        raise ValueError(f"price must be > 0, got {price}")


def _require_in_effect(schedule: TickSchedule, on: date | None) -> None:
    if on is None:
        return
    if isinstance(on, datetime) or not isinstance(on, date):
        raise TypeError(f"on must be a datetime.date, got {on!r}")
    if schedule.valid_through is not None and on > schedule.valid_through:
        raise TickScheduleNotInEffectError(
            f"{schedule.name} is valid only through {schedule.valid_through}; "
            f"no tick schedule is modelled for {on}"
        )


def tick_for_price(
    price: Money, schedule: TickSchedule, *, on: date | None = None
) -> Decimal:
    """The minimum increment that applies at ``price`` (on date ``on``, if
    given: a date after ``schedule.valid_through`` raises)."""
    _require_in_effect(schedule, on)
    _require_positive_price(price, schedule)
    tick = schedule.bands[0].tick
    for band in schedule.bands:
        if price.amount >= band.lower:
            tick = band.tick
    return tick


def round_to_tick(
    price: Money, schedule: TickSchedule, side: Side | str, *, on: date | None = None
) -> Money:
    """Snap a (simulated) execution price to the tick grid, adversely for ``side``.

    BUY rounds UP (the buyer pays at least the raw price), SELL rounds DOWN (the
    seller receives at most the raw price). Prices already on the grid are
    unchanged. For simulated fills only: this is not how to build limit prices.
    ``on``, if given, is checked against the schedule's validity window exactly
    as in :func:`tick_for_price`.

    Examples (three-band schedule 0.001 / 0.005 from 0.10 / 0.01 from 2.00):
    BUY 10.001 -> 10.01; SELL 10.009 -> 10.00;
    BUY 1.9973 -> 2.00 (the 0.005 band rounds up onto the 2.00 boundary).
    """
    resolved_side = parse_side(side)
    tick = tick_for_price(price, schedule, on=on)
    mode = ROUND_CEILING if resolved_side is Side.BUY else ROUND_FLOOR
    with money_context():
        steps = (price.amount / tick).to_integral_value(rounding=mode)
        snapped = steps * tick
        if snapped <= D_ZERO:
            raise ValueError(
                f"{price} is below the minimum tick {tick}; no valid SELL price"
            )
        # Canonical representation: the exponent of the tick of the band the
        # snapped price falls in (e.g. 2.000 -> 2.00).
        snapped = snapped.quantize(
            tick_for_price(Money(snapped, price.currency), schedule)
        )
    return Money(snapped, price.currency)


def is_on_tick(price: Money, schedule: TickSchedule, *, on: date | None = None) -> bool:
    """True if ``price`` is an exact multiple of the tick for its band on ``on``.

    A schedule with a validity end (``valid_through``) needs ``on``: an undated
    answer could wrongly reject a price that is valid under a later schedule, so
    it raises ``ValueError`` instead.
    """
    if schedule.valid_through is not None and on is None:
        raise ValueError(
            f"{schedule.name} is valid only through {schedule.valid_through}; "
            "pass on=<date> to is_on_tick"
        )
    tick = tick_for_price(price, schedule, on=on)
    with money_context():
        return price.amount % tick == D_ZERO


def floor_units(notional: Money, price: Money, *, lot_size: int = 1) -> int:
    """Largest whole number of units (a multiple of ``lot_size``) that
    ``notional`` can buy at ``price``: never rounds up.

    ``floor_units(AUD 1000, AUD 33.33) == 30`` (30 x 33.33 = 999.90 <= 1000;
    31 x 33.33 = 1033.23 > 1000). Costs are NOT included: size against a
    notional that already has worst-case costs removed.

    The quotient is computed exactly, as a rational number, so the result is
    the largest affordable multiple for every finite input: no precision limit
    applies. A quotient or product rounded to 34 digits can round up across an
    integer (one unit too many), and beyond 34 integer digits a rounded
    quotient also loses whole units.
    """
    if not isinstance(notional, Money) or not isinstance(price, Money):
        raise TypeError("notional and price must both be Money")
    if notional.currency != price.currency:
        raise CurrencyMismatchError(
            f"notional is {notional.currency} but price is {price.currency}"
        )
    if isinstance(lot_size, bool) or not isinstance(lot_size, int) or lot_size <= 0:
        raise ValueError(f"lot_size must be a positive int, got {lot_size!r}")
    if price.amount <= D_ZERO:
        raise ValueError(f"price must be > 0, got {price}")
    if notional.amount < D_ZERO:
        raise ValueError(f"notional must be >= 0, got {notional}")
    # Fraction(Decimal) is exact, and so are its division and floor.
    raw = math.floor(Fraction(notional.amount) / Fraction(price.amount))
    units = (raw // lot_size) * lot_size
    return units
