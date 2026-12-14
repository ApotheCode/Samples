// @provenance new
//
// A minimal check harness for the CPU test executable. Each test function receives a
// Checker and records every assertion with its message. A test passes only when at least
// one check ran and none failed, so an emptied test cannot pass vacuously.

#pragma once

#include <cstdarg>
#include <cstdio>

namespace tracer_stencil_test
{
    class Checker
    {
    public:
        explicit Checker(const char* test_name) : name_(test_name) {}

        bool check(bool ok, const char* fmt, ...)
        {
            ++checks_;
            if (!ok) ++failures_;
            std::printf("  [%s] ", ok ? "ok  " : "FAIL");
            va_list ap;
            va_start(ap, fmt);
            std::vprintf(fmt, ap);
            va_end(ap);
            std::printf("\n");
            return ok;
        }

        void note(const char* fmt, ...)
        {
            std::printf("  [note] ");
            va_list ap;
            va_start(ap, fmt);
            std::vprintf(fmt, ap);
            va_end(ap);
            std::printf("\n");
        }

        int finish() const
        {
            const bool pass = checks_ > 0 && failures_ == 0;
            std::printf("%s: %s (%d checks, %d failed)\n", name_, pass ? "PASS" : "FAIL", checks_, failures_);
            return pass ? 0 : 1;
        }

    private:
        const char* name_;
        int checks_ = 0;
        int failures_ = 0;
    };
}
