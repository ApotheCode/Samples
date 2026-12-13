// @provenance new

/*
 * Test-only stand-in for the reference file splitmix64.c. The CTest test
 * generator_guards builds tests/vectors/generate_splitmix64_vectors.c against this
 * file to check the generator's refusals; the real reference file is never part of
 * the build. It has the same interface as the reference (a state x and next()), but
 * it is NOT SplitMix64: next() is a plain counter, so no output of a guard-test build
 * can be mistaken for reference vectors.
 */

#include <stdint.h>

static uint64_t x;

uint64_t next(void)
{
    x += 1u;
    return x;
}
