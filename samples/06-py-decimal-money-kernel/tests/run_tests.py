# @provenance new
#
# Test runner for a clean interpreter (run with python -I -B, so no environment
# variable, user site directory or current directory leaks in). It discovers
# tests/test_*.py, runs them verbosely, and passes only when exactly the
# expected number of tests ran, none failed or errored, and none was skipped
# or marked as an expected failure, so a run cannot pass vacuously.
#
# Usage: python -I -B tests/run_tests.py --expect <number of tests>
# Prints MONEY-KERNEL-TESTS-OK on success; exits 1 otherwise.

from __future__ import annotations

import argparse
import platform
import sys
import unittest
from pathlib import Path

sys.dont_write_bytecode = True
TESTS = Path(__file__).resolve().parent
ROOT = TESTS.parent


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--expect", type=int, required=True, help="exact number of tests that must run")
    args = parser.parse_args()
    # -I drops the script directory from sys.path; add the sample root and tests/ explicitly.
    for p in (str(TESTS), str(ROOT)):
        if p not in sys.path:
            sys.path.insert(0, p)
    suite = unittest.defaultTestLoader.discover(start_dir=str(TESTS), pattern="test_*.py", top_level_dir=str(TESTS))
    result = unittest.TextTestRunner(stream=sys.stdout, verbosity=2).run(suite)
    problems = []
    if result.testsRun != args.expect:
        problems.append(f"ran {result.testsRun} tests, expected exactly {args.expect}")
    for label, items in (("failures", result.failures), ("errors", result.errors), ("skips", result.skipped),
                         ("expected failures", result.expectedFailures),
                         ("unexpected successes", result.unexpectedSuccesses)):
        if items:
            problems.append(f"{len(items)} {label}")
    if problems:
        print("MONEY-KERNEL-TESTS-FAIL: " + "; ".join(problems))
        return 1
    print(f"MONEY-KERNEL-TESTS-OK: {result.testsRun} tests passed on Python {platform.python_version()}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
