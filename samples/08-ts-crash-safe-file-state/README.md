# 08: Crash-safe file state for Node.js

A dependency-free TypeScript library for keeping small pieces of state in files that several processes read and write at once:
- **atomic publish:** temp file, then rename, so a reader never sees a half-written file and a crash never truncates one;
- **a cross-process file mutex** for short read-modify-write sections, so concurrent writers do not lose each other's updates while every section stays well inside the stale limit (see [When mutual exclusion holds](#when-mutual-exclusion-holds));
- **race-free reclamation of a lock whose holder died**, so a crashed process cannot block everyone and two processes cannot both take over its lock.

- **Language:** TypeScript, using only erasable syntax. Node runs the sources directly with its built-in type stripping; nothing is compiled or emitted.
- **Platform:** Windows x64, Node 24.18. Other platforms are not verified (see Known limitations).
- **Dependencies:** none at run time; only `node:` built-ins. The type check uses the repository's pinned TypeScript 6.0.3.

## Engineering problem

Many tools keep state in JSON files: a job list, an append-only ledger, a cache index. Three things go wrong as soon as more than one process touches such a file:

1. **Torn reads and torn files.** Writing a file in place truncates it first. A reader that arrives mid-write, or a crash mid-write, sees a prefix of the new document. `test/concurrent-readers.test.ts` shows this deterministically: it pauses an in-place writer half-way and reads truncated JSON.
2. **Lost updates.** Atomic replace protects readers but does nothing about two writers. Two processes that both read a ledger, append a record and write it back publish two complete files, and the second erases the first one's record. Without the mutex, the stress test's 4 × 100 appends lost 286 to 311 of 400 records in four runs on the development machine. With it, it loses none.
3. **Abandoned locks.** A lock file whose holder was killed must be broken eventually. The obvious way is "read it, decide the holder is gone, delete the path". That deletes whatever is at the path *by the time of the delete*. If two processes inspect the same dead lock, the second can delete the first one's new, live lock, and then both hold it. `test/race.test.ts` reproduces this with real processes and a forced interleaving.

On Windows there is a fourth problem. A file that is being deleted is briefly "delete pending", and another handle can block a replace. Opening, reading, deleting or renaming over such a file then fails with `EPERM`, `EACCES` or `EBUSY`. That is contention, not an error, and code that treats it as fatal fails at random under load.

## Implementation approach

| Module | Purpose |
| --- | --- |
| `src/atomic-file.ts` | `atomicWriteJson`, `atomicWriteText`, `atomicWriteBytes`, `durableWriteText` (fsync before the rename), `writeSynced`, `readJsonFile`, `readJsonFileIfExists`, `InvalidJsonFileError`; `createAtomicFile(ops)` builds the same functions over injected file operations |
| `src/file-mutex.ts` | `withFileMutex(target, section, options)`: an exclusive `<target>.lock` created with `wx`, stale and dead-holder detection, bounded retries, release only of this holder's own lock instance, under that instance's guard |
| `src/stale-lock.ts` | `removeDeadLock`: removes a dead lock only while it is still the exact instance that was inspected, under an instance-scoped guard file (`removeLockInstance`, the same protocol, is used by the mutex's release); `inspectLockFile`, `hostOwnerGone` and the transient-error classification |
| `src/lock-env.ts` | The operating-system seam: the few file operations the lock code uses, the clock, a blocking sleep, the pid, a pid-liveness probe, the host name, the uptime and a random id |
| `src/index.ts` | Public exports |

Tests:

| File | What it covers |
| --- | --- |
| `test/scenarios.ts` | 22 deterministic in-process scenarios, each taking the library as a parameter |
| `test/file-mutex.test.ts`, `test/atomic-file.test.ts` | The scenarios against the real modules, plus round-trip, error-message, byte-exactness, fsync-order and type-level checks |
| `test/mutation.test.ts` | Fourteen mutants of the sources, each killed by the scenarios that guard the decision it removes |
| `test/race.test.ts`, `test/workers/race-worker.ts` | Real multi-process races on the mutex, with a negative control |
| `test/concurrent-readers.test.ts`, `test/workers/file-worker.ts` | Mid-write and crash handshakes, and free-running concurrent writers and readers in separate processes |
| `test/stress.test.ts` | Bounded multi-process read-modify-write stress, gated on zero lost records |
| `test/standalone.test.ts` | `src/` imports only `node:` built-ins and its own modules |
| `test/helpers/` | Fault hooks and a virtual clock; the occupancy (overlap) detector; worker spawning with deadlines and tree kill; a naive mutex used only as a negative control; scratch directories |

## Design decisions and trade-offs

- **Rename, never unlink-then-rename.** On Windows, Node's `renameSync` replaces an existing target. Deleting the old file first would open a window in which readers find no file at all. The concurrent-reader test gates on zero `ENOENT` reads.
- **Unique temp names: `<target>.<pid>.<random id>.tmp`.** A temp name derived from the target alone lets two writers share one temp file. One writer's rename then fails because the other has already renamed the file away, or a shorter payload is published with the tail of a longer one. The pid identifies who left a stray file; the random id separates a process's own concurrent writes. A mutation test restores the shared name and shows that the interleaved-writers scenario fails.
- **Bounded rename retries with a growing pause.** A replace blocked by another handle is retried for at most 2 s, pausing 1 ms, then longer, up to 25 ms, between attempts. On failure the temp file is removed and the error is rethrown, so the caller fails closed and the old file stays intact.
- **Durability is opt-in.** The plain writers do not fsync: after a power loss the new file may be empty or partial on some file systems. `durableWriteText` fsyncs the temp file before the rename. The directory entry is not flushed, because Windows has no directory fsync.
- **The lock is an exclusive create (`wx`), never a rename.** A rename overwrites on Windows, so it cannot serve as a test-and-set.
- **A dead lock is removed only while it is still the inspected instance.** The breaker first creates a guard file named after a hash of the lock's bytes and file identity (file id, modification time and size), with `wx`. Holding the guard, it inspects the lock again and removes it only if both are unchanged. While the instance is on disk nobody can replace it: `wx` fails, and a holder that is still alive releases it only under the same guard. So the check and the removal see the same file. A removed instance never comes back, so a late breaker of the same instance removes nothing.
- **Guards left by a crash.** A guard is never deleted while the instance it guards is on disk. The next breaker steps over it to the next index, but only when the guard's owner is provably gone: same host, and the pid is not running or the host has rebooted since. After four dead guards the break is refused, with a message naming the files an operator should remove. Once the instance is gone, the breaker removes the guards it stepped over.
- **Guards this process could not remove.** Removing a guard is retried on `EPERM`, `EACCES` and `EBUSY`. A guard that still cannot be removed, for example because a scanner holds it, stays on disk with a live owner, and every other process treats it as a break in progress. If the lock instance it guards is still there, they cannot remove that instance. Every release takes a guard, so a release that meets a transient error on the lock and then on its guard could otherwise leave the lock blocked for as long as the process runs. The module therefore remembers the guards it created and could not remove. When it meets one again it removes it, or steps over it if it still cannot. Once the instance is gone, it removes them.
- **Release removes only this holder's lock instance, under that instance's guard.** Each lock record carries a random token. Reading the record and then unlinking the path is not enough: if the lock is broken as stale and re-taken between the read and the unlink, the unlink deletes the successor's live lock, and a third process can then enter beside the successor. The release therefore inspects the lock as one instance (bytes and file identity) and, if it carries this holder's record, removes it through the breaker's own protocol: it takes the guard scoped to that instance, checks again that the instance is still there, and only then unlinks. A breaker of the same instance takes the same guard, so a release and a break of one instance never run at the same time, except in the paused-guard window described under [When mutual exclusion holds](#when-mutual-exclusion-holds). When a breaker holds the guard the release waits; when the instance has changed, it reads the lock again and leaves another holder's lock alone. The release is bounded (50 attempts, about 0.8 s of pauses) and never throws. The cost is a guard file created and deleted on every release: in the two-process contention test, 800 take-and-release cycles took about 5.5 to 6.9 s instead of about 2.9 to 3.4 s, on the same machine under the same load. A release that cannot finish leaves the lock behind, and what happens next depends on why:
  - another process held the instance's guard throughout: that process is breaking the lock and normally removes it;
  - transient errors on the lock throughout, or an unexpected file-system error: another process breaks the lock once this process has exited or the lock is older than `staleMs`;
  - a guard of this process's own that could not be removed: other processes cannot break the lock while this process runs, and time out. This process's own next call on the target, once the lock is older than `staleMs`, removes its guards and the lock. After the process exits, fewer than four such guards are stepped over and the lock is broken;
  - four dead guards for the instance (including four such guards after the process has exited): every later taker is refused with the operator message until an operator removes the files.
- **Short sections are the contract.** A lock older than `staleMs` (default 10 s) is broken even if its holder is alive. The mutex is for read-modify-write sections that take milliseconds, and callers must keep their sections that short.
- **Synchronous only.** `withFileMutex` runs the section to completion before releasing. A section that returns a promise is a type error, and at run time it raises a `TypeError` after the lock has been released. A test with `@ts-expect-error` fails the type check if the type ever accepts an async section.
- **Absolute targets only.** A relative path would lock a different file in each working directory.
- **Not re-entrant, and refused rather than broken.** The lock file cannot tell a holder its own lock from another lock taken by the same pid. A nested call on the same target would wait until the lock passed `staleMs`, break the process's own lock, run, and on release delete the lock while the outer section was still running. The module therefore keeps a per-process set of the lock paths it holds (resolved, and case-folded on Windows). A nested call on a held target throws a `TypeError` at once, before it touches the lock file. Nested calls on different targets are allowed.
- **Liveness is conservative.** A pid counts as gone only on `ESRCH`. `EPERM` (the process exists but belongs to someone else) counts as alive, and so does a guard from another host. A pid that is not a positive integer is never probed: on POSIX, signalling 0 or a negative pid addresses a process group.
- **Everything the lock and writer code asks of the operating system goes through one injected seam.** Tests use it to fail a call with an errno, to run another process's step between two of the library's own operations, and to drive a virtual clock. Nothing patches `node:fs` globally.

## When mutual exclusion holds

Two sections never overlap as long as no live holder loses its lock. A live holder loses its lock, so that another process breaks it and enters while the first section is still running, in these cases:
- **Long section.** The section outlasts `staleMs`. Age is measured by the breaker's clock from the lock file's modification time, which is the time the record was written.
- **Pause before the record write.** The holder is paused for more than `HOLDER_WRITE_GRACE_MS` (1 s) between creating the lock file and writing its record. An empty or unparseable record that old is treated as abandoned.
- **Clock jump or skew.** The breaker's wall clock jumps forward, or runs ahead of the clock that stamped the file's modification time, by enough to make the lock look older than `staleMs`.
- **A pid that looks gone.** The holder runs on another host or in another pid namespace (out of scope; see Known limitations). In theory, a record read while it was being written could also yield a partial pid that names a process that is gone; this has not been observed.
- **Nesting the re-entrancy check cannot see.** A nested call on the same target through a second copy of the module, or through another name for the same file, waits past `staleMs` and breaks the outer lock.
- **External deletion.** Something else deletes the lock file, for example an operator acting on the "stuck" message while a holder is running.

In each case the two sections overlap, and nothing in the library detects it. The release protection limits the damage to that overlap: the old holder's release does not remove the successor's lock file, so the release does not by itself let a third process in. It cannot undo the overlap itself. For example, the old holder may still publish a ledger that erases a record the successor appended.

Two further windows are theoretical; neither has been observed, and neither is prevented:
- **A paused remover's guard stepped over** (described in `src/stale-lock.ts`). A process breaking or releasing a lock that is paused for more than `GUARD_WRITE_GRACE_MS` (10 s) between creating its guard and writing it can have the guard stepped over. If one of the two removers of that instance then also pauses between its re-check and its unlink, it can delete a lock created in between. This needs two long pauses at two exact points.
- **A failed record write.** A holder whose record write failed never runs its section, and it can recognise its lock only as an empty file. If that lock had already been broken and re-taken by a process that had not yet written its own record, the release could remove that process's empty lock.

## Correctness and reliability mechanisms

**Deterministic tier (in-process, exact interleavings).** These scenarios run against the real modules:
- a live holder whose section outlasted `staleMs` has its lock broken and re-taken by a second process between its ownership read and its removal. This runs at two points: before the release's first file mutation, and immediately before its unlink. The successor's lock survives the release;
- a second process that holds the guard of the releasing holder's lock instance makes the release wait without unlinking. Once that process has removed the instance and taken the lock, the release leaves the new lock alone. Both release scenarios fail on the previous read-then-unlink release;
- a release whose lock unlink and guard unlink both fail with `EBUSY` leaves its guard beside the lock, owned by this live process. Its next attempt removes that guard and completes, and another process then takes the lock at once. When the faults outlast every attempt, another process cannot break the lock (it times out), and this process's own next call, once the lock is older than `staleMs`, removes its guards and the lock and enters. Both parts fail when a release treats its own leftover guard like a live process's guard;
- a dead-lock removal whose instance was replaced between inspection and re-check returns `changed` and leaves the new lock in place, including the case where the bytes are the same but the file is a new instance;
- three transient errors are retried; errors beyond the budget time out with the lock path named, and the section never runs;
- a live holder is waited for, then refused, with nothing of its own touched;
- an interrupted reclaim steps over a dead guard and cleans it up, and waits for a live guard and then fails closed;
- four dead guards end in the refusal message;
- the unreadable-record grace and the stale-holder contract;
- owner liveness: rebooted host, foreign host, unknown pid, invalid pid;
- promise-returning sections, relative targets and nested calls on a target this process already holds are refused;
- for the atomic writer: a fault between the write and the rename, a fault during the temp write, transient rename failures with backoff, an exhausted retry budget, a file that vanishes before a read, values with no JSON representation, and two writers interleaved between stage and rename.

**Mutation controls.** `test/mutation.test.ts` copies `src/` into `build/mutants/<id>/` and applies one defect per copy. It then runs the guarding scenarios against the copy, which must fail. Each replacement must match exactly once, so a mutation can never become a no-op. An unmodified copy must pass every scenario, which shows that the copying itself cannot cause a failure. The fourteen mutants are:
- release without the ownership check;
- release that reads its record and then unlinks the path without the instance guard (the previous release);
- a guard this process could not remove treated like a live process's guard;
- removal without the instance re-check;
- transient codes treated as fatal;
- stepped-over guards kept;
- promise sections accepted;
- a nested call on a held target accepted;
- the rename retry without a pause;
- a failed stage that keeps its temp file;
- a vanished file that throws;
- `undefined` written as text;
- writing in place;
- a temp name derived from the target.

Eight of them revert the defect fixes listed under Provenance. All fourteen are killed.

**Real processes.** Workers are separate Node processes. Every wait polls a file marker under a deadline, and no test waits a fixed time for something to "probably" have happened. Overlap between critical sections is detected without a shared clock: each section creates an `occupied` marker with `wx`, so a second section inside at the same time gets `EEXIST`.
- **Forced reclaim race.** This process inspects a dead lock. At the instant it is about to remove the lock, a second process inspects the same lock. This process continues only after the second process has been turned away by this process's guard. Gate: no overlap, both sections complete, no lock and no guard left behind. **Negative control:** the same interleaving with the naive "delete the path" breaker must produce an overlap, and does.
- **Unforced race.** Six processes race for a freshly planted dead lock in each of 25 rounds. Gate: 150 sections, no overlap, no throw, no lock and no guard left behind.
- **Contention.** Two processes run 400 take-and-release cycles each, with no throw, no overlap, and no lock or guard left behind. Transient `EPERM` was observed in some runs; it is counted as information only.
- **Mid-write handshake.** An atomic writer is paused between its write and its rename, and the target still holds the previous complete document. **Negative control:** an in-place writer paused half-way exposes truncated JSON to the same read. Killing the paused atomic writer's process tree leaves the previous document intact, plus exactly one temp file named `<target>.<pid>.<random id>.tmp`.
- **Concurrent readers.** Two writer processes publish 100 self-checking documents each, of up to 100,000 characters. Meanwhile three reader processes read in a loop. Gate: no torn or spliced read, no missing-file read, no failed write, and every reader completed reads. A typical run makes about 20,000 reads and about 400 retried renames. In the runs observed, the slowest single write took at most about 0.5 s of the 2 s budget.
- **Stress.** Four processes append 100 records each by read-modify-write under the mutex. Gate: exactly 400 unique records, with no overlap. The run is bounded by a 180 s deadline and by a 20 s stall rule based on progress counters, not on output. Either one kills every worker's process tree.

**Static.** The type check runs with `strict`, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` and `erasableSyntaxOnly`. `test/standalone.test.ts` checks that `src/` imports only `node:` built-ins and its own modules, and it has its own negative control.

**Results** (development machine, Windows 11, Node 24.18.0, TypeScript 6.0.3):
- `node --test` reports 56 tests, 56 passed, none skipped, in 26 to 54 s on a machine that was running other work at the same time (back to back under the same load, the suite with the guarded release took 29.0 s and the suite before it 29.7 s);
- the type check reports 0 errors.

## Known limitations

- **Windows x64 only.** The suite is verified there. The library uses only portable Node APIs, but POSIX rename and unlink semantics, and the absence of delete-pending, are not exercised by these tests.
- **Single host and pid namespace.** Holder liveness uses the local pid table, and guard owners on another host are never judged gone. Locks on a volume shared by several hosts, or by processes in different pid namespaces (containers), are out of scope.
- **Pid reuse.** If a dead holder's pid has been reused by an unrelated live process, its lock is treated as live until it is older than `staleMs`.
- **Not re-entrant.** A nested `withFileMutex` call on a target the same process already holds throws a `TypeError`. The check is per module instance and per process: two copies of the module loaded in one process do not see each other's locks, and two paths that name one file through different links are not recognised as the same target.
- **Mutual exclusion is conditional.** A live holder can lose its lock while its section runs: when the section outlasts `staleMs`, and in the other cases listed under [When mutual exclusion holds](#when-mutual-exclusion-holds). The release then leaves the successor's lock in place, but the two sections have overlapped.
- **Guard files left behind.** A process killed inside a break or a release, after removing the lock instance and before removing its own guard, leaves a `<lock>.reclaim-*` file for good. No later instance has the same name, so it blocks nothing, but nothing removes it either. A process killed after creating a release guard but before writing it makes the next taker of that lock wait up to `GUARD_WRITE_GRACE_MS` (10 s). A caller whose `timeoutMs` is shorter then fails closed. A guard this process could not remove, after the retries, is handled as described under Design decisions. If it guards a lock instance that is already gone, it blocks nothing but stays on disk. If the release gave up with the guard beside its lock, other processes time out on that lock until this process calls again on the target or exits.
- **Rename starvation under gapless readers.** On Windows, a replacing rename fails while another process has the target open. In a trial with three readers reading in a loop with no gap at all, the slowest write took about 1.3 s of the 2 s retry budget. Sustained, gapless reading of a large file can therefore make a write fail. It fails closed: the error is thrown, the temp file is removed and the previous file is intact. The suite's readers leave a 200 µs gap between reads.
- **Durability.** Only `durableWriteText` fsyncs, and no writer flushes the directory entry.
- **A crash between the write and the rename leaves a temp file.** It is never visible as the target, and its name identifies the process that left it. Removing such files is left to the caller.
- **Test scratch is left in place.** The tests write their scratch directories and mutant copies under the git-ignored `build/` folder and never delete them. Removing `build/` reclaims the space; a full run uses about 4 MB.
- Timing figures in this README are single-machine observations and are not gated.

## Provenance and authorship

- **Classification:**
  - Six files are `sanitised-adaptation`: `src/stale-lock.ts`, `src/file-mutex.ts`, `src/atomic-file.ts`, `test/race.test.ts`, `test/scenarios.ts` and `test/workers/race-worker.ts`.
  - The remaining files are `new`.
  - None is `extracted-verbatim`.

  See [`provenance.json`](provenance.json).
- **Origin.** The adapted files come from a private ApotheCode TypeScript project (`ai-content-engine`). In adapting them:
  - every operating-system call was routed through an injectable seam;
  - product wording, internal identifiers and internal attribution comments were removed, and the modules and identifiers were renamed neutrally;
  - a product-specific operation lock was dropped, and its race scenarios were retargeted at the file mutex;
  - the project's test runner and harness were replaced with `node:test`.
- **Defects found in the source:** ten, recorded in the manifest as `P08-D01` to `P08-D10`. All ten are fixed here, each with a regression test. Eight fixes (`P08-D01`, `P08-D02`, `P08-D03`, `P08-D06`, `P08-D07`, `P08-D08`, `P08-D09` and `P08-D10`) are also shown to be load-bearing by a mutation test that reverts them. `P08-D04` and `P08-D05` were comments that contradicted the code.
- **AI assistance.** This code was developed with AI assistance, and it is not presented as hand-written.
  - **Source code.** The files were extracted as single blobs from one pinned commit, without their commit history. Whether every commit that touched them carries an AI co-author trailer is therefore not verified for this sample, and the per-file proportion of AI-generated code is not stated.
  - **Adaptation work.** The adaptation and every modification recorded in the manifest were made with Claude Code at the owner's direction.
  - **Files classified `new`.** They were written for this repository by Claude Code at the owner's direction.
  - **Reviews.** The disclosure, licence and code reviews were carried out by Claude Code agents. Publication follows the owner's review and approval of the exact release.

## Build and test

Pinned toolchain:
- Node 24.18 (built-in type stripping; no loader, no build step);
- TypeScript 6.0.3 from the repository root `devDependencies`, used for the type check only.

From this directory:

```sh
node --test --test-concurrency=1 "test/*.test.ts"
node ../../node_modules/typescript/bin/tsc -p tsconfig.json
```

The first command needs nothing installed. The second needs the repository's root `npm ci`.

Expected results:
- the TAP summary `# tests 56`, `# pass 56`, `# fail 0`, with nothing skipped;
- a type check with no output and exit code 0.

`RUN_UNSERIALISED_CONTROL=1` adds the informational run without the mutex, which reports how many records were lost and never gates.

`node scripts/verify-all.mjs --only 08-ts-crash-safe-file-state --receipt ../verify-all-receipt.json` (the receipt must be outside the repository) from the repository root runs the declared steps in [`sample.json`](sample.json):
- the test step, which is TAP-gated: at least 56 tests, all passing, none skipped;
- the type check.

## Third-party notices and legal limitations

- No third-party code is included, and nothing is installed. The tests use only `node:test` and `node:assert`.
- The adapted files derive from a private ApotheCode project whose own licensing is separate and is not affected by this sample. This sample releases only the generic file-state techniques, under the evaluation licence, with product-specific code removed. It does not grant rights in, or describe, any other product.
- The licence is the ApotheCode Evaluation Licence v1.0 (see the repository `LICENSE`). It has not been professionally reviewed.
- Copyright may not subsist in AI-generated portions of the code.
