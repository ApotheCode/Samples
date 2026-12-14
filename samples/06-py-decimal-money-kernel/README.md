# 06: Defensive Decimal money kernel

A small Python library that gives booked money one representation and makes the usual ways of corrupting it fail loudly: binary floats leaking in, ambient decimal precision, silent rounding in the wrong direction, and arithmetic across currencies. A FIFO acquisition-lot book built on the kernel shows it in use.

- **Language:** Python 3.12 or later (standard library only).
- **Verified on:** CPython 3.14.6 and 3.12.10, Windows x64.
- **Dependencies:** none, for the library or the tests.

## Engineering problem

Most money bugs are not exotic. They come from a few habits:

1. **Floats as money.** `0.1 + 0.2` is `0.30000000000000004`, and `Decimal(0.1)` is `0.1000000000000000055511151231257827...`. Once a float has entered an amount, nothing downstream can tell.
2. **Ambient precision.** `decimal` arithmetic, including unary minus and `abs()`, rounds to whatever context is active. A library that changes the global context, or a caller that set `prec = 6`, silently changes every amount.
3. **Rounding without a stated purpose.** Banker's rounding of a fee understates it about half the time, and ceiling on a cost booked as a negative debit rounds it toward zero.
4. **Mixed currencies.** Adding AUD to USD is a type error, not a number.

The kernel makes each of these impossible, or an immediate exception, rather than relying on discipline at each call site.

## Design

| Module | Purpose |
| --- | --- |
| `money_kernel/money.py` | `to_decimal`, `money_context`, `exact_context`, `RoundingPolicy`, `Money`, `quantize_cents`, `sum_money`, price-increment schedules (`TickSchedule`, `round_to_tick`, `is_on_tick`) and `floor_units` |
| `money_kernel/fifo_lots.py` | `LotBook`: FIFO acquisition lots that store their total cost as Money, with exact splits that conserve quantity and basis |
| `tests/test_money.py`, `tests/test_fifo_lots.py` | Example-based tests and regression tests |
| `tests/test_properties.py` | Seeded randomised property tests (no third-party property-testing library) |
| `tests/mutation_controls.py` | Nineteen mutants, each of which must make the suite fail |
| `tests/run_tests.py` | Runner that fails unless exactly the expected number of tests ran, with no skips |

### Key decisions and invariants

- **One door for floats.** `to_decimal` is the only place a float becomes a Decimal, and it goes through `str`, so `0.1` becomes `Decimal("0.1")`. A computed float keeps its binary error, and the docstring says so. NaN, sNaN, infinities, `bool` and `None` are refused. Strings must be plain ASCII decimal literals: `Decimal()` itself accepts `"1_000"` and non-ASCII digits, and the kernel does not.
- **`Money` refuses floats everywhere.** The amount must already be a finite `Decimal`, and the operands of `*` and `/` must be `Decimal` or `int` (never `float` or `bool`). `Money.of()` is the explicit conversion.
- **A trapped, pinned context.** Every operation that can round runs in `money_context()`: 34 significant digits (decimal128), half-even, and traps for `InvalidOperation`, `DivisionByZero`, `Overflow` and `FloatOperation`. The context is built from fixed values and copies nothing from the caller's context: the exponent limits are fixed at ±999999 (the `decimal` module's defaults), no other signal is trapped, and flags raised inside it do not reach the caller. A caller that lowered the precision, disabled the traps, trapped `Inexact` or `Rounded`, or narrowed the exponent range gets the same results and the same four exceptions. The source copied the caller's context instead; that was defect P06-D07. With `FloatOperation` trapped, `Decimal(0.1)` and `Decimal("1") < 0.5` raise inside the kernel. Quantising an amount beyond 34 digits raises instead of returning a wrong value. Ordinary arithmetic still rounds at 34 digits; `exact_context()` also traps `Inexact`, for code whose invariants cannot tolerate any rounding.
- **Rounding is named for the bound it protects.** `COST_UP` (ceiling) for amounts paid, so a cost is never understated. `PROCEEDS_DOWN` (floor) for amounts received. `HALF_EVEN` and `HALF_UP` for neutral reporting. The two directional policies take non-negative magnitudes only, and a negative amount raises, because ceiling on a signed debit would round the cost toward zero.
- **Same-currency arithmetic only.** Arithmetic and ordering across currencies raise `CurrencyMismatchError`. Equality across currencies is simply `False`.
- **No signed zero.** `Decimal` keeps the sign of zero, so `-0.004` rounded half-even to cents is `-0.00`. `Money` stores an unsigned zero, with the same exponent, so a report never prints `AUD -0.00`.
- **Price increments are dated, validated data.** A `TickSchedule` is a list of price bands, each with a minimum increment, plus its own source, date and verification status. Construction rejects bands that do not start at zero, do not increase, or whose lower bound is off its own or the previous band's grid. The last check matters: rounding up inside one band can land exactly on the next band's lower bound, which must then be valid in both. A schedule may carry a `valid_through` date. A dated query after it raises. An undated `is_on_tick` on such a schedule also raises, because a "not on tick" answer could be wrong under a later, finer schedule.
- **Adverse rounding to the grid.** `round_to_tick` rounds a simulated BUY up and a SELL down, so a simulated fill is never better than the raw price. The randomised test checks over 2,000 prices that the result is on the grid, on the adverse side, and less than one increment away.
- **Integer sizing that never over-buys.** `floor_units` computes `floor(notional / price)` in exact rational arithmetic (`fractions.Fraction`), so the result is the largest affordable lot multiple for every finite input. Decimal arithmetic is not enough here. A quotient that rounds up at 34 digits (for example `0.999…9` with 40 nines, divided by 1) buys one unit too many. A check of `price × units ≤ notional` in the 34-digit context is not exact either, because the product itself rounds: at a price of `0.333…34` (34 threes, then a 4), 3 units appear to cost exactly 1. That was defect P06-D04.
- **FIFO lots conserve quantity and basis exactly, or refuse.** `LotBook.consume` takes from the oldest lot first and splits a partly consumed lot.
  - Lots must be added in acquisition order. `add` refuses, with `ValueError`, a lot whose `acquired_at` is earlier than the latest acquisition time the book has accepted, including lots since consumed, so the queue order is the acquisition order. The source queued lots in insertion order; that was defect P06-D06. Lots with the same `acquired_at` are consumed in the order they were added. Disposals carry no time, so a late-booked earlier acquisition cannot be placed among past disposals; it needs a new book replayed from the full history in time order.
  - Each lot stores its fee-inclusive total cost (its basis), not a unit cost. A unit cost such as `9099250.48 / 14.0892` needs more than 34 digits, and a book that multiplies it back out often loses a unit in the last digit: in random tests at 28 and 34 digits, 15 to 20 per cent of splits were not conserved. That was defect P06-D05.
  - A split gives the consumed slice its pro-rata share of the basis, computed exactly and rounded half-even to the split resolution. The split resolution is the finer of the currency's minor unit and the basis's last significant digit. The remainder gets `basis − share`, so `basis before = basis(consumed) + basis after` holds by construction.
  - Quantities and totals are computed in `exact_context()`. A state whose totals would need more than 34 significant digits is refused with `ValueError`. Two examples are consuming `1E-20` from a lot of `1E+20`, and adding lots of 34-digit costs at different magnitudes. `consume` builds the new state in full before replacing the old one, so a refusal leaves the book unchanged.
  - Lots are immutable, and every input is validated before the book changes.

## Correctness mechanisms

- **70 tests** (`unittest`, standard library only):
  - 43 for `money.py`, of which 35 are ported from the source suite;
  - 19 for the lot book;
  - 8 seeded property tests.
  The property tests check:
  - summed `COST_UP` roundings are never below the exact sum, and summed `PROCEEDS_DOWN` roundings never above it;
  - every policy lands on the cent grid, is idempotent and moves an amount by less than one cent;
  - arithmetic stays within one currency, and mixing raises;
  - random finite doubles enter through their shortest `repr` and round-trip;
  - `floor_units` returns the largest affordable multiple of the lot size, checked with exact rationals, including 34-digit prices whose notional sits just below an affordability boundary;
  - FIFO order holds over random sequences of acquisitions and disposals. Quantity and basis are conserved exactly, and each split share is within half a unit of the exact pro-rata share. This is checked with cent costs and with 34-digit costs derived from a unit cost of `Money / quantity`. With 34-digit costs, every refused operation must leave the book unchanged, and the test requires that both the split path and the refusal path were reached.
- **Mutation controls.** `tests/mutation_controls.py` compiles nineteen mutated copies of the kernel modules in memory (the files on disk are never written) and runs the whole suite against each one. Each mutation is an exact text replacement that must match exactly once, so a refactoring cannot quietly disarm it. Every mutant must be killed, and a named test must be among the failures. The mutants:
  - convert a float with `Decimal(value)`;
  - accept a float operand (the float-contaminated path);
  - disarm the `FloatOperation` trap;
  - accept NaN;
  - accept loose string literals;
  - remove the currency check;
  - negate in the ambient context;
  - round costs half-even;
  - accept signed amounts under a directional policy;
  - swap the adverse rounding direction;
  - floor a 34-digit quotient without any check;
  - eight restore the source defects below (P06-D05 has a quantity half and a basis half).
  The unmutated suite must pass in the same process before and after the mutants.
- **No vacuous passes.** The runner fails unless exactly 70 tests ran, with no failures, errors, skips or expected failures. The verification steps run with `-I -B`: no environment variables, user site directory or current directory reach the interpreter, and no bytecode is written.

## Defects found in the source and fixed here

| Id | Defect | Regression test |
| --- | --- | --- |
| P06-D01 | Signed zero survived construction and neutral rounding, so a report could print `AUD -0.00` | `test_signed_zero_never_reaches_a_report` |
| P06-D02 | The lot split ran in the ambient decimal context: at precision 6, 1234.5678 − 0.0001 became 1234.57, so quantity was not conserved | `test_split_ignores_a_low_ambient_precision` |
| P06-D03 | The lot book accepted a float quantity, after which every later total, consume or basis call raised `TypeError` | `test_float_quantity_is_refused_at_the_door` |
| P06-D04 | The unit-sizing over-buy check ran in the 34-digit context, where the product itself rounds: a notional of 1 at a price of `0.333…34` gave 3 units, whose exact cost is `1.00000000000000000000000000000000002` | `test_floor_units_never_over_buys_by_a_rounded_product` |
| P06-D05 | Lots stored a unit cost, and splits and sums rounded silently. Basis was not conserved on 952 of 5,000 random splits when the unit cost was derived as total ÷ quantity, and consuming `1E-20` from a lot of `1E+20` left `1E+20` held | `test_split_allocates_basis_pro_rata_and_conserves_it_exactly`, `test_unrepresentable_split_is_refused_and_leaves_the_book_unchanged` |
| P06-D06 | The lot book appended each lot without checking its acquisition time, so lots were consumed in insertion order: a lot added out of order was consumed before an older one. `add` now refuses an out-of-order acquisition (M-06-21) | `test_add_refuses_an_acquisition_older_than_the_latest` |
| P06-D07 | `money_context` copied the caller's context and pinned only precision, rounding and four traps, so the caller's other traps, exponent limits and clamp reached kernel arithmetic: with `Inexact` trapped, `AUD 1 / 3` raised, and with `Emax` 5, `1000000 + 1` overflowed. It is now built from fixed values (M-06-22) | `test_kernel_results_ignore_every_ambient_context_setting`, `test_book_ignores_ambient_traps_and_exponent_limits` |

P06-D01 to P06-D05 were reproduced against the original source. P06-D06 and P06-D07 were found by a later independent review of this sample, reproduced on the code before M-06-21 and M-06-22, and confirmed by the owner to be present in the source. The releases published on 2026-12-14 carried both over; they listed the context inheritance as a limitation. Each regression test fails when its fix is reverted (the eight `restored` mutants). P06-D04 and P06-D05 were found in review after the first version of this sample, which had carried both over and described them as exact.

## Build and test

There is nothing to build. From this directory:

```sh
py -3.14 -I -B tests/run_tests.py --expect 70
py -3.14 -I -B tests/mutation_controls.py
py -3.12 -I -B tests/run_tests.py --expect 70
py -3.12 -I -B tests/mutation_controls.py
```

On other systems use `python3.14` or `python3.12` in place of `py -3.14` or `py -3.12`. Expected markers:
- `MONEY-KERNEL-TESTS-OK: 70 tests passed on Python 3.x.y`;
- `MUTATION-CONTROLS-OK: 19/19 mutants killed`.

`node scripts/verify-all.mjs --only 06-py-decimal-money-kernel --receipt ../verify-all-receipt.json` (the receipt must be outside the repository) from the repository root runs the four steps declared in [`sample.json`](sample.json).

## Known limitations

- Two currencies (AUD and USD, both with cent minor units) are modelled. Adding one means extending the `Currency` literal and `MINOR_UNIT_EXPONENT`. No FX conversion is provided, by design.
- The tick schedules in the tests are illustrative fixtures, not market reference data. The kernel ships no market data.
- `round_to_tick` is meant for simulated execution prices, not for building limit prices.
- The property tests use fixed seeds and a fixed number of cases. They are reproducible tests over a finite sample, not proofs. There is no shrinking of failing cases.
- `floor_units` ignores costs. Size against a notional that already has worst-case costs removed.
- The lot book tracks cost basis. It is not tax-reporting software.
- The lot book's totals are bounded at 34 significant digits. An operation that would exceed the bound is refused, not rounded. Each split share is rounded to the split resolution, so after each split the remainder's basis can differ from its exact pro-rata value by up to half a resolution unit. The total is still conserved exactly. `Lot.unit_cost()` and `average_unit_cost()` are rounded to 34 digits and are informational.
- The kernel's contexts ignore the caller's decimal context, but only inside kernel calls. Arithmetic that a caller does on the `Decimal` values it gets back (for example `money.amount * 3`) runs in the caller's own context.
- The lot book does not reorder lots. A lot booked late with an earlier acquisition time is refused, not inserted; rebuild the book from the full history in time order.
- Verified on Windows x64 only (the declared steps use the `py` launcher). The code is platform-independent standard-library Python.

## Provenance and authorship

- **Classification:**
  - 3 files are `sanitised-adaptation`: `money_kernel/money.py`, `money_kernel/fifo_lots.py` and `tests/test_money.py`.
  - The remaining files are `new`.
  - None is `extracted-verbatim`.

  See [`provenance.json`](provenance.json).
- **Origin.**
  - The kernel and its test suite come from a private ApotheCode Python application (`python-application-codebase`).
  - The lot book comes from an earlier private ApotheCode Python platform (`python-platform-codebase`).
  - Two market-specific reference tables were removed, as were internal identifiers, document references and product names.
  - The tests were ported from pytest to `unittest`, so they run on a clean interpreter.
- **Defects found in the source:** seven, recorded in the manifest as `P06-D01` to `P06-D07`. All seven are fixed here, each with a regression test.
- **AI assistance.** This code was developed with AI assistance, and it is not presented as hand-written.
  - **Source code.** It was developed with AI coding assistants at the owner's direction. The per-file proportion is not stated here.
  - **Adaptation work.** The port and every modification recorded in the manifest were made with Claude Code at the owner's direction.
  - **Files classified `new`.** They were written for this repository by Claude Code at the owner's direction.
  - **Reviews.** The disclosure, licence and code reviews were carried out by Claude Code agents. Publication follows the owner's review and approval of the exact release.

## Third-party notices and legal limitations

- No third-party code is included, and no third-party dependency is installed.
- The adapted files derive from private ApotheCode codebases whose own licensing is separate and is not affected by this sample. This sample releases only the generic money-handling code under the evaluation licence, with product-specific material removed. It does not grant rights in, or describe, any other product.
- The licence is the ApotheCode Evaluation Licence v1.0 (see the repository `LICENSE`). It has not been professionally reviewed.
- Copyright may not subsist in AI-generated portions of the code.
