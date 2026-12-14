# AI request validation

Fail-closed checks that run before a request is sent to an AI provider (text, speech, image), path-safe identifiers for generated assets, and validation of the untrusted image bytes a provider returns. The package has no runtime dependencies beyond Node built-ins (`node:path`).

## Engineering problem

AI provider calls cost money and their outputs are written to disk. A malformed request should never reach the provider, a caller-supplied id should never be able to choose where a file is written, and a download that is empty, is not an image, or is cut off before its end should not be recorded as a valid asset. The image checks are structural, do not decode the image, and catch these cases only as far as [Image byte checks](#image-byte-checks) describes. Each check must fail closed: when a value is missing, malformed or unusable (including a misconfigured policy cap), the request is rejected rather than allowed through.

## Implementation approach

| Module | Responsibility |
| --- | --- |
| `src/audio/sanitize.ts` | `checkAssetId` validates an id used as a file or directory name and returns a typed result with a reason and a safe suggestion. `safeResolve` resolves path parts under a base directory and returns `null` if the result escapes it. `createSafeResolve(path.posix \| path.win32)` binds the same check to one path flavour. |
| `src/audio/requestValidation.ts` | `validateAudioRequest`: non-empty text under a policy cap, voice id, model, safe asset and collection ids. |
| `src/images/requestValidation.ts` | `validateImageRequest`: non-empty prompt under a policy cap, model, a known resolution, an `N:M` aspect ratio with non-zero terms, safe ids. |
| `src/llm/requestValidation.ts` | `validateLiveRequest`: prompt, prompt id/version, a lowercase 64-hex SHA-256 prompt hash, model, temperature in [0, 1], a positive integer output budget under a policy cap, a known stage, and an explicit approval for gated stages. The stage names are synthetic placeholders. |
| `src/images/imageValidation.ts` | `inspectImage` identifies PNG or JPEG from the signature bytes, reads dimensions from the PNG IHDR or by walking JPEG marker segments to the start-of-frame, and requires the IEND chunk or EOI marker as the final bytes. `validateImageBytes` adds a minimum size and an aspect-ratio check within a relative tolerance. The image data is not decoded. See [Image byte checks](#image-byte-checks). |
| `src/policyCap.ts` | `policyCapError`: a cap must be a positive safe integer. |
| `src/untypedInput.ts` | Helpers the validators use to read fields as `unknown`: an object check, a required-string check and a short value description for error messages. Not exported from the package index. |
| `src/index.ts` | Public exports. |

Request validators collect every error instead of stopping at the first, so one response lists everything a caller must fix. They read every field as `unknown`, so a request from an untyped caller (for example parsed JSON) with a missing, null or wrongly typed field returns `{ ok: false, errors }` instead of throwing. A request that is not an object returns a single error.

## Design decisions and trade-offs

- **Lowercase-only ids.** `checkAssetId` accepts `[a-z0-9._-]`, at most 128 characters, with no leading or trailing dot, no `..`, and no Windows reserved device name (`con`, `prn`, `aux`, `nul`, `com0`-`com9`, `lpt0`-`lpt9`, with or without an extension). A validator that sees one id at a time cannot detect that `Intro` and `intro` collide on a case-insensitive filesystem; allowing only lowercase rules the collision out. The cost is that mixed-case ids are rejected.
- **Suggestions are only suggestions.** `IdCheck.sanitized` is always itself a valid id, so it can be shown to the user, but a caller must not substitute it for a rejected id: two different raw ids can map to the same suggestion.
- **Lexical containment.** `safeResolve` never touches the filesystem. This keeps it pure, fast and testable for both path flavours on any host, but it constrains path strings, not files. See [Filesystem containment guarantees](#filesystem-containment-guarantees).
- **Injectable path flavour.** `createSafeResolve` takes `path.posix` or `path.win32`, so the Windows rules (drive letters, UNC shares, both separators) are tested on any host.
- **Absolute bases only.** The base directory must be absolute under the bound flavour; on win32 it must also start with a drive root, a complete UNC share root or a device-namespace prefix (`\\?\`, `\\.\`). A relative or drive-relative base would otherwise be resolved against the process working directory or current drive, so it returns `null`. The base therefore never depends on the working directory of the host. The cost is that callers must resolve a relative base themselves.
- **Structural image checks, no decoding.** Reading headers and trailers rejects an empty body, a non-image body and a download whose final bytes are not the end marker, without a decoder dependency. It does not prove that the image data decodes: a body with an intact header and trailer but corrupt data is accepted.
- **Strict trailers.** A PNG must end with IEND and a JPEG with EOI. This rejects a partial download whose final bytes are not the end marker, but also rejects files that carry trailing bytes after the end marker.

## Image byte checks

`inspectImage` (and so `validateImageBytes`) does three structural checks and no decoding. Bodies shorter than 24 bytes are rejected before any of them, and `validateImageBytes` also applies its `minBytes` option (default 64).

| Check | PNG | JPEG |
| --- | --- | --- |
| Format identification | Done. The first 8 bytes must be the PNG signature. | Done. The first 2 bytes must be the SOI marker (`FF D8`). |
| Dimension inspection | Done. The first chunk header must declare length 13 and type `IHDR`; width and height are read from its first 8 data bytes. The rest of the IHDR data and its CRC are not read. | Done. Marker segments after SOI are walked by their length fields, skipping fill bytes, standalone markers and stray non-marker bytes, to the first start-of-frame (`C0` to `CF` except `C4`, `C8`, `CC`); height and width are read from it. An SOS or EOI before any start-of-frame is rejected. |
| Truncation detection | Done, on the last 8 bytes only: they must be the `IEND` chunk type and its fixed CRC. The chunks between IHDR and the end are not walked. | Done, on the last 2 bytes only: they must be EOI (`FF D9`). Apart from those 2 bytes, nothing after the start-of-frame header is read. |
| Decoding | Not done. Chunk CRCs (including IHDR's) are not computed; the IEND CRC is only compared as a fixed constant by the truncation check. The IHDR bit depth and colour type are not checked, and IDAT is neither required nor inflated. | Not done. Quantisation and Huffman tables, the presence of a scan (SOS) and the scan data are not checked. |

For both formats each dimension must be an integer from 1 to `MAX_IMAGE_DIMENSION` (16384).

**What is rejected:** an empty or unsupported body; a PNG whose first chunk header does not declare length 13 and type IHDR; a JPEG with no start-of-frame before its first SOS or EOI, or with a malformed or truncated segment before it; zero or over-cap dimensions; a body that does not end with the end marker. The last covers a partial download whose final bytes are not the end marker, and also a file with trailing bytes after the end marker.

**What is accepted, although the file is damaged** (each case is pinned by a test in `test/imageValidation.test.ts` under "known limitations"):
- a valid header and trailer around corrupt image data: a PNG whose IDAT is garbage (it does not inflate), or a JPEG whose scan data contains an illegal marker (`FF 02`);
- no image data at all: a PNG without IDAT, or a JPEG without a scan;
- a PNG whose IHDR chunk stops after width and height (no bit depth, colour type or CRC), provided the body still ends with the IEND bytes;
- a body cut at a point where its final bytes happen to equal the end marker, for example inside a PNG text chunk or a JPEG comment segment;
- a body with bytes missing from the middle: a PNG with bytes removed from its IDAT, or a JPEG with bytes removed from its scan.

The truncation check therefore rejects a partial download whose last bytes are not the end marker, but it is not a guarantee of completeness, and `ok: true` does not mean the image decodes. A caller that needs that assurance must decode the image; this package does not.

## Filesystem containment guarantees

`safeResolve(baseDir, ...parts)` (and `createSafeResolve` for an injected flavour) makes a lexical guarantee about path strings.

**What it guarantees.** It returns a non-null path only when all of the following hold:
- `baseDir` is absolute under the bound flavour. On win32 it must be rooted at a drive (`C:\`), a complete UNC share, or a device-namespace prefix (`\\?\`, `\\.\`). For a device-namespace base, traversal that leaves the base is rejected like any other;
- no argument contains a NUL byte;
- the normalised result is `baseDir` itself, or lies under it on a separator boundary, so `/srv/base-evil` is not inside `/srv/base`.

`..` segments, absolute parts, other drives, UNC paths and drive-relative parts are resolved first, so they cannot escape the returned string.

The guarantee applies to the operating system whose rules the bound flavour implements. For real filesystem paths, use `safeResolve`, which uses the host flavour. Inject `path.posix` or `path.win32` only to compute or test paths for that system. A posix-bound resolver keeps a part such as `..\x` as one segment, but Windows would treat its backslash as a separator.

The prefix comparison is case-sensitive. On a case-insensitive filesystem, a part that re-enters the base with different casing is rejected (fail closed).

**What it does not guarantee.** These limits apply to the file the operating system opens for the returned path:
- **Symbolic links, Windows junctions, mount points and other reparse points.** A link anywhere in the returned path, including `baseDir` itself, is followed by the operating system and can lead outside the base. `safeResolve` does not detect links.
- **Hard links.** A file inside the base can be a hard link to a file elsewhere, so writing through it changes that file.
- **Time of check to time of use.** The filesystem can change between the check and the open. For example, a directory can be replaced by a link.
- **Name aliasing within the base.** These names stay lexically inside the base but can refer to a file other than the one the string suggests:
  - Windows 8.3 short names;
  - trailing dots and spaces, which Windows strips;
  - case folding;
  - Unicode normalisation on some filesystems;
  - NTFS alternate data streams (`file.txt:stream`).
- **Device names.** `safeResolve` does not reject Windows reserved device names such as `con` or `nul` in a part. `checkAssetId` does. The audio and image validators apply it to `assetId` and `collectionId`, the ids used in output paths.

**What a caller that needs physical containment should add:**
- Resolve the base once with `fs.realpath.native`, and pass the real path. The native form also returns the stored letter case on Windows.
- Validate every caller-supplied component with `checkAssetId`, or an equivalent allow-list, before building a path.
- Create new files with an exclusive flag (`fs.open(path, 'wx')`):
  - On POSIX the open fails if anything, including a dangling symbolic link, exists at the final name.
  - On Windows the flag maps to `CREATE_NEW`, which follows a reparse point at the final name. Through a dangling junction the open can succeed and create an object at the junction's target, outside the base. Check the final name with `fs.lstat` first, and confirm the result's real path afterwards.
- Before writing to an existing file, refuse it if `fs.lstat` reports a symbolic link. Node also reports Windows junctions as symbolic links. Then compare `fs.realpath.native` of the target itself, not only its parent directory, with the real base.
- Write only into an output directory that untrusted parties cannot modify. This removes the check-to-use race, which the checks above cannot fully close.

## Correctness and reliability mechanisms

Defects fixed relative to the source. Each has a regression test that fails when the fix is reverted; defect ids refer to `provenance.json`.

- P02-D01: `safeResolve` rejected every child of a root base (`/`, a drive root, a UNC share root), because it appended a separator to a path that already ends with one. Tests: `test/sanitize.test.ts`.
- P02-D02: the suggestion for an id such as `a..b` was `a..b`, which `checkAssetId` itself rejects. A seeded property test over 5,000 random strings now checks that every suggestion is accepted and that accepted ids are returned unchanged. Tests: `test/sanitize.test.ts`.
- P02-D03: `checkAssetId` accepted reserved device names, trailing dots and mixed case. It now rejects them, as described above. This is hardening of an exported guard; the source's own callers were not shown to reach the gap. Tests: `test/sanitize.test.ts`.
- P02-D04 to P02-D06: all three request validators compared against an unvalidated policy cap. `length > NaN` is always false, so a `NaN` cap let any input through. Caps that are `NaN`, infinite, zero, negative, fractional or not numbers now reject the request. Tests: `test/requestValidation.test.ts`.
- P02-D07: the text validator rejected a gated stage only when `approvalSatisfied === false`, so omitting the flag let the request through. Only an explicit `true` now satisfies a gate. Tests: `test/requestValidation.test.ts`.
- P02-D08: `validateImageBytes` ignored invalid options: a `NaN` `minBytes` skipped the size check, a `NaN`, zero or one-sided expected dimension skipped the aspect check, and an infinite `aspectTolerance` let any aspect ratio pass. These options are now rejected. A `NaN` or negative tolerance, which the original reported as an aspect mismatch, is rejected with an explicit `invalid aspectTolerance` reason. Tests: `test/imageValidation.test.ts`.
- P02-D09 to P02-D11: the request validators called `.trim()` or `.split()` on fields without checking their type, so a null request or a field of the wrong type (a number, object, array, symbol or function) threw a `TypeError` instead of returning `{ ok: false, errors }`. In the text validator, a prompt hash given as an array or object whose string form is a valid hash passed the regex check. Every field is now type-checked first. Tests: `test/requestValidation.test.ts` (non-object requests, an empty object, and wrongly typed values for each field of all three validators).

Change made after extraction, also tested:

- `createSafeResolve` and `safeResolve` return `null` for a base that is not absolute under the bound flavour (for win32, one without a drive root, a complete UNC share root or a device-namespace prefix). Before this change such a base was resolved against the process working directory or current drive, even with `path.posix` or `path.win32` injected. Containment was enforced either way. The tests in `test/sanitize.test.ts` for relative and drive-less bases fail without the change.

Other mechanisms covered by tests:

- Containment cases for both path flavours: `..` traversal, prefix siblings (`/srv/base` against `/srv/base-evil`), absolute injection (other drive, UNC share, drive-root-relative), NUL bytes, empty and relative bases, mixed separators, and a child named `..foo`.
- Every strict prefix of the valid PNG and JPEG fixtures is rejected, which models a partial download. This holds for these fixtures; a cut that ends on bytes equal to the end marker is accepted (see [Image byte checks](#image-byte-checks)). `inspectImage` returns a result rather than throwing on 2,000 seeded random buffers that start with a JPEG SOI, a PNG signature, or a PNG signature and IHDR header with bounded random dimensions (with and without an IEND trailer); the test asserts that the PNG dimension and IEND paths are reached. PNG and JPEG subarray views with a non-zero `byteOffset` parse correctly.
- Fixtures are synthetic: a literal, decodable 1x1 PNG, a small local PNG encoder with correct CRCs, and two inline JPEG byte arrays that are not decodable (they carry no quantisation or Huffman tables). `JPEG_1280x720` is structurally complete (SOI, SOF0, a well-formed SOS header, padding and a separate EOI). `JPEG_200x100` is not: its SOS header runs to the end of the array, so its last two bytes belong to that header and only look like EOI; it is accepted because the end-marker check compares only the final two bytes. Tests use no network, filesystem writes or timers.

Known limitations:

- Images are not decoded. PNG chunk CRCs are not computed and IDAT presence is not checked; JPEG tables and scan data are not checked. A file with a valid header and trailer but corrupt or missing image data passes, and the trailer check compares only the final bytes. See [Image byte checks](#image-byte-checks); the cases are pinned by the "known limitations" tests in `test/imageValidation.test.ts`.
- JPEG: dimensions are read from the first start-of-frame marker without checking that the segment length is at least 8. Reads stay within the buffer.
- Text length caps count UTF-16 code units, not characters or bytes.
- Models are checked only for non-emptiness; there is no allow-list. The text prompt has no length cap.
- The image aspect-ratio format accepts at most two digits per term (`21:9` passes, `256:135` does not).
- Ids may start with `-`. If an id is ever passed to a command-line tool as an argument, the caller must separate it from options (for example with `--`).
- `safeResolve` is lexical (see above).
- `IdCheck.sanitized` is a suggestion only. The validators never substitute it for a rejected id, but a caller that does so can map two different raw ids to one file name.

## Provenance

Origin: `ai-content-engine`, an ApotheCode AI content-generation engine. Modification ids are defined in `provenance.json`, which also lists the defects and the excluded material with reasons. Source files are described generically below; the exact source references are retained privately by the owner. The source repository uses its own test harness; the adapted tests were translated to vitest.

| File | Classification | Source |
| --- | --- | --- |
| `src/audio/sanitize.ts` | sanitised-adaptation (M-02-01 to M-02-07, M-02-30, M-02-34) | source id-safety module |
| `src/audio/requestValidation.ts` | sanitised-adaptation (M-02-08 to M-02-10, M-02-25, M-02-26) | source speech-request validator |
| `src/images/requestValidation.ts` | sanitised-adaptation (M-02-11 to M-02-13, M-02-27, M-02-28) | source image-request validator |
| `src/llm/requestValidation.ts` | sanitised-adaptation (M-02-14 to M-02-17, M-02-29) | source text-request validator (generic subset; stage vocabulary replaced) |
| `src/images/imageValidation.ts` | sanitised-adaptation (M-02-18 to M-02-20, M-02-35) | source image-byte validator |
| `src/policyCap.ts` | new | none |
| `src/untypedInput.ts` | new | none |
| `src/index.ts` | new | none |
| `test/fixtures/imageBytes.ts` | sanitised-adaptation (M-02-21, M-02-36) | source image test suite, fixture block |
| `test/adapted/audioIds.test.ts` | sanitised-adaptation (M-02-22, M-02-31, M-02-32) | source speech test suite, id-safety assertions |
| `test/adapted/imageRequestAndBytes.test.ts` | sanitised-adaptation (M-02-23, M-02-33, M-02-37) | source image test suite, request and byte-validation assertions |
| `test/adapted/textRequest.test.ts` | sanitised-adaptation (M-02-24) | source text test suite, request-validation assertions |
| `test/sanitize.test.ts` | new | none |
| `test/requestValidation.test.ts` | new | none |
| `test/imageValidation.test.ts` | new | none |
| `package.json`, `tsconfig.json`, `vitest.config.ts`, `eslint.config.mjs` | new | none |

## Build and test

From this directory, after `npm install` at the repository root:

```sh
npx tsc --noEmit -p tsconfig.json
npx eslint .
npx vitest run
```
