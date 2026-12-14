# @provenance new

"""Runs the whole suite and prints a completion marker only when it is complete and green.

Usage (from the sample directory): ``py -3 -I -B tests/run_tests.py``. The marker is printed
only when every test ran and passed, none was skipped, and the number of tests equals
EXPECTED_TESTS, so that a test silently lost from discovery fails the run.
"""

import sqlite3
import sys
import unittest
from pathlib import Path

SAMPLE_ROOT = Path(__file__).resolve().parent.parent
EXPECTED_TESTS = 67


def main() -> int:
    sys.path.insert(0, str(SAMPLE_ROOT))  # -I does not add the script directory to sys.path
    suite = unittest.defaultTestLoader.discover(str(SAMPLE_ROOT / "tests"), pattern="test_*.py",
                                                top_level_dir=str(SAMPLE_ROOT))
    print(f"Python {sys.version.split()[0]}; SQLite {sqlite3.sqlite_version}", flush=True)
    result = unittest.TextTestRunner(verbosity=2, stream=sys.stdout).run(suite)
    problems = []
    if not result.wasSuccessful():
        problems.append(f"{len(result.failures)} failure(s), {len(result.errors)} error(s)")
    if result.skipped or result.expectedFailures or result.unexpectedSuccesses:
        problems.append("skipped or expected-failure tests are not allowed")
    if result.testsRun != EXPECTED_TESTS:
        problems.append(f"ran {result.testsRun} tests, expected {EXPECTED_TESTS}")
    if problems:
        print("SUITE INCOMPLETE OR FAILING: " + "; ".join(problems))
        return 1
    print(f"SQLGUARD-TESTS-OK ran={result.testsRun} python={sys.version.split()[0]} sqlite={sqlite3.sqlite_version}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
