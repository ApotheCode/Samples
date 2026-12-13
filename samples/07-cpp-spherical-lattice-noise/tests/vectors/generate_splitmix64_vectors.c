// @provenance new

/*
 * Dev-only generator for tests/vectors/splitmix64_reference.txt. It is NOT part of
 * the CMake build, and the reference source is never committed.
 *
 * It compiles the UNMODIFIED reference implementation splitmix64.c by Sebastiano
 * Vigna (obtained separately from the author's xoshiro/xoroshiro generator pages at
 * prng.di.unimi.it) by including it, sets the reference generator's state, and prints
 * the reference outputs. The C++ under test is not involved.
 *
 * PROVENANCE IS ENFORCED, NOT TRUSTED. The SHA-256 of the reference file is a
 * required build definition. Before printing anything, the generator hashes the very
 * file it included and refuses (exit 1, no output) unless that hash equals the
 * definition and is 64 lowercase hexadecimal digits. Its output therefore always
 * carries the hash of the file that produced the vectors, and no placeholder can
 * reach the data file.
 *
 * SPLITMIX64_REFERENCE MUST BE AN ABSOLUTE PATH. The include directive resolves a relative name
 * against this source file's directory and the include path, but fopen resolves it
 * against the current directory, so a relative name could make the generator hash a
 * different file from the one it compiled. An absolute path names one file for both,
 * and the generator refuses (exit 1, no output) to run with a relative one. The CTest
 * test generator_guards checks this refusal.
 *
 * Build and run (clang-cl shown; any C99 compiler works; output goes to a scratch
 * directory, never into the repository):
 *   clang-cl /nologo /W4 /TC
 *     /DSPLITMIX64_REFERENCE=\"<absolute path to splitmix64.c>\"
 *     /DSPLITMIX64_SOURCE_SHA256=\"<sha256 of that file>\"
 *     /DSPLITMIX64_RETRIEVED=\"<retrieval date, YYYY-MM-DD>\"
 *     generate_splitmix64_vectors.c /Fe<scratch>/gen.exe
 *   <scratch>/gen.exe > tests/vectors/splitmix64_reference.txt
 * then review the output before committing it.
 */

/* fopen is used deliberately (portable C99); silence the MSVC CRT deprecation warning. */
#define _CRT_SECURE_NO_WARNINGS

#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>

#ifndef SPLITMIX64_REFERENCE
#error "define SPLITMIX64_REFERENCE as the quoted path of the unmodified reference splitmix64.c"
#endif
#ifndef SPLITMIX64_SOURCE_SHA256
#error "define SPLITMIX64_SOURCE_SHA256 as the quoted SHA-256 (64 lowercase hex digits) of the reference file"
#endif
#ifndef SPLITMIX64_RETRIEVED
#error "define SPLITMIX64_RETRIEVED as the quoted retrieval date (YYYY-MM-DD) of the reference file"
#endif

/* Provides: static uint64_t x (the state) and uint64_t next(void). */
#include SPLITMIX64_REFERENCE

/* ---- SHA-256 (FIPS 180-4), used only to verify the included reference file. ---- */

static const uint32_t kSha256K[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u,
};

typedef struct
{
    uint32_t h[8];
    uint64_t length;
    unsigned char block[64];
    size_t fill;
} Sha256;

static uint32_t rotr32(uint32_t v, unsigned n) { return (v >> n) | (v << (32u - n)); }

static void sha256_compress(Sha256* s, const unsigned char* p)
{
    uint32_t w[64], a, b, c, d, e, f, g, h;
    int i;
    for (i = 0; i < 16; ++i)
    {
        w[i] = ((uint32_t)p[4 * i] << 24) | ((uint32_t)p[4 * i + 1] << 16) | ((uint32_t)p[4 * i + 2] << 8) | (uint32_t)p[4 * i + 3];
    }
    for (i = 16; i < 64; ++i)
    {
        const uint32_t s0 = rotr32(w[i - 15], 7) ^ rotr32(w[i - 15], 18) ^ (w[i - 15] >> 3);
        const uint32_t s1 = rotr32(w[i - 2], 17) ^ rotr32(w[i - 2], 19) ^ (w[i - 2] >> 10);
        w[i] = w[i - 16] + s0 + w[i - 7] + s1;
    }
    a = s->h[0]; b = s->h[1]; c = s->h[2]; d = s->h[3];
    e = s->h[4]; f = s->h[5]; g = s->h[6]; h = s->h[7];
    for (i = 0; i < 64; ++i)
    {
        const uint32_t t1 = h + (rotr32(e, 6) ^ rotr32(e, 11) ^ rotr32(e, 25)) + ((e & f) ^ (~e & g)) + kSha256K[i] + w[i];
        const uint32_t t2 = (rotr32(a, 2) ^ rotr32(a, 13) ^ rotr32(a, 22)) + ((a & b) ^ (a & c) ^ (b & c));
        h = g; g = f; f = e; e = d + t1;
        d = c; c = b; b = a; a = t1 + t2;
    }
    s->h[0] += a; s->h[1] += b; s->h[2] += c; s->h[3] += d;
    s->h[4] += e; s->h[5] += f; s->h[6] += g; s->h[7] += h;
}

static void sha256_init(Sha256* s)
{
    static const uint32_t iv[8] = { 0x6a09e667u, 0xbb67ae85u, 0x3c6ef372u, 0xa54ff53au, 0x510e527fu, 0x9b05688cu, 0x1f83d9abu, 0x5be0cd19u };
    memcpy(s->h, iv, sizeof iv);
    s->length = 0;
    s->fill = 0;
}

static void sha256_update(Sha256* s, const unsigned char* p, size_t n)
{
    while (n > 0)
    {
        const size_t take = (64 - s->fill < n) ? (64 - s->fill) : n;
        memcpy(s->block + s->fill, p, take);
        s->fill += take;
        s->length += (uint64_t)take;
        p += take;
        n -= take;
        if (s->fill == 64)
        {
            sha256_compress(s, s->block);
            s->fill = 0;
        }
    }
}

static void sha256_hex(Sha256* s, char out[65])
{
    static const char digits[] = "0123456789abcdef";
    const uint64_t bits = s->length * 8u;
    unsigned char pad = 0x80, zero = 0, len[8];
    int i;
    sha256_update(s, &pad, 1);
    while (s->fill != 56) { sha256_update(s, &zero, 1); }
    for (i = 0; i < 8; ++i) { len[i] = (unsigned char)(bits >> (56 - 8 * i)); }
    sha256_update(s, len, 8);
    for (i = 0; i < 32; ++i)
    {
        const unsigned char byte = (unsigned char)(s->h[i / 4] >> (24 - 8 * (i % 4)));
        out[2 * i] = digits[byte >> 4];
        out[2 * i + 1] = digits[byte & 15];
    }
    out[64] = '\0';
}

/* Returns 1 when text is exactly 64 lowercase hexadecimal digits. */
static int is_sha256_hex(const char* text)
{
    size_t i;
    if (strlen(text) != 64) { return 0; }
    for (i = 0; i < 64; ++i)
    {
        const char c = text[i];
        if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) { return 0; }
    }
    return 1;
}

/* Returns 1 when path is absolute: a drive-letter path (C:\ or C:/) or a UNC path
   (\\server or //server) on Windows; a path starting with '/' elsewhere. A rooted path
   without a drive letter (\dir) is relative to the current drive, so it is refused. */
static int is_absolute_path(const char* path)
{
#ifdef _WIN32
    const char c = path[0];
    if (((c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z')) && path[1] == ':' && (path[2] == '\\' || path[2] == '/')) { return 1; }
    return (path[0] == '\\' || path[0] == '/') && (path[1] == '\\' || path[1] == '/');
#else
    return path[0] == '/';
#endif
}

/* Self-test against the FIPS 180-4 example "abc". */
static int sha256_self_test(void)
{
    Sha256 s;
    char hex[65];
    sha256_init(&s);
    sha256_update(&s, (const unsigned char*)"abc", 3);
    sha256_hex(&s, hex);
    return strcmp(hex, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad") == 0;
}

int main(void)
{
    static const uint64_t states[] = {
        UINT64_C(0x0000000000000000), UINT64_C(0x0000000000000001), UINT64_C(0x0000000000000002),
        UINT64_C(0x000000000012D687), UINT64_C(0x00000000C0FFEE01), UINT64_C(0x9E3779B97F4A7C15),
        UINT64_C(0x6A09E667F3BCC908), UINT64_C(0x8000000000000000), UINT64_C(0xFFFFFFFFFFFFFFFF),
    };
    const int outputs_per_state = 4;
    const char* declared = SPLITMIX64_SOURCE_SHA256;
    char actual[65];
    unsigned char buf[4096];
    size_t got, i;
    int k;
    Sha256 s;
    FILE* f;

    if (!sha256_self_test())
    {
        fprintf(stderr, "generator: SHA-256 self-test failed\n");
        return 1;
    }
    if (!is_sha256_hex(declared))
    {
        fprintf(stderr, "generator: SPLITMIX64_SOURCE_SHA256 is not 64 lowercase hex digits: '%s'\n", declared);
        return 1;
    }
    if (!is_absolute_path(SPLITMIX64_REFERENCE))
    {
        fprintf(stderr, "generator: SPLITMIX64_REFERENCE must be an absolute path, so that the file hashed is the file included (found '%s')\n", SPLITMIX64_REFERENCE);
        return 1;
    }
    f = fopen(SPLITMIX64_REFERENCE, "rb");
    if (!f)
    {
        fprintf(stderr, "generator: cannot reopen the included reference file to hash it\n");
        return 1;
    }
    sha256_init(&s);
    while ((got = fread(buf, 1, sizeof buf, f)) > 0) { sha256_update(&s, buf, got); }
    fclose(f);
    sha256_hex(&s, actual);
    if (strcmp(actual, declared) != 0)
    {
        fprintf(stderr, "generator: reference file SHA-256 %s does not equal the declared %s\n", actual, declared);
        return 1;
    }

    printf("# format apothecode.lattice-noise.splitmix64-vectors/1\n");
    printf("# status complete\n");
    printf("#\n");
    printf("# SplitMix64 reference vectors: the INDEPENDENT integer oracle for splitmix64.\n");
    printf("# Produced by compiling the UNMODIFIED reference file named below with\n");
    printf("# tests/vectors/generate_splitmix64_vectors.c, which verified the file's SHA-256\n");
    printf("# before printing. No value in this file is written by hand.\n");
    printf("#\n");
    printf("# source splitmix64.c, written in 2015 by Sebastiano Vigna\n");
    printf("# source-location prng.di.unimi.it/splitmix64.c (retrieved over https)\n");
    printf("# source-retrieved %s\n", SPLITMIX64_RETRIEVED);
    printf("# source-sha256 %s\n", actual);
    printf("# source-licence public-domain dedication. The file header reads: \"To the extent\n");
    printf("#   possible under law, the author has dedicated all copyright and related and\n");
    printf("#   neighboring rights to this software to the public domain worldwide.\" It adds:\n");
    printf("#   \"Permission to use, copy, modify, and/or distribute this software for any\n");
    printf("#   purpose with or without fee is hereby granted.\", followed by a warranty\n");
    printf("#   disclaimer. The file does not name or link CC0, although its first sentence\n");
    printf("#   matches the notice Creative Commons suggests for CC0 software. The reference\n");
    printf("#   file itself is not included in this repository.\n");
    printf("#\n");
    printf("# Mapping: the reference next() adds 0x9E3779B97F4A7C15 to its state and then applies\n");
    printf("# the 30/27/31 shift-multiply mix, so splitmix64(x) in this sample equals the first\n");
    printf("# output of next() with the state set to x, and output k equals\n");
    printf("# splitmix64(x + (k - 1) * 0x9E3779B97F4A7C15).\n");
    printf("#\n");
    printf("# columns: state, then %d consecutive outputs of the reference next() from that state\n", outputs_per_state);
    for (i = 0; i < sizeof states / sizeof states[0]; ++i)
    {
        x = states[i];
        printf("%016" PRIx64, states[i]);
        for (k = 0; k < outputs_per_state; ++k)
        {
            printf(" %016" PRIx64, next());
        }
        printf("\n");
    }
    return 0;
}
