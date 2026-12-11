// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-03-53, M-03-62

// Per-host pacing, retry-status policy and Retry-After parsing.
//
// NO WALL CLOCK. Every test injects `now` and `sleep`. The clock advances only when
// the injected sleeper is called, so pacing assertions are exact numbers rather
// than tolerances, and the suite takes no real time to run.

import { describe, expect, it } from 'vitest';
import {
  HARD_MIN_DELAY_MS,
  MAX_CRAWL_DELAY_MS,
  MAX_RETRY_AFTER_MS,
  UNSPECIFIED_429_COOLDOWN_MS,
  makeHostRateLimiter,
  parseRetryAfterMs,
  shouldRetry,
} from '../src/rateLimiter';

/** The one instant this suite happens at. Nothing here reads a real clock. */
const NOW_ISO = '2026-09-05T00:00:00.000Z';
const NOW_MS = Date.parse(NOW_ISO);

const HOST_A = 'api-a.example.org';
const HOST_B = 'api-b.example.org';
const HOST_C = 'api-c.example.org';

interface FakeClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  /** Every sleep duration requested, in order. The pacing assertions read this. */
  readonly slept: number[];
  at: () => number;
}

/**
 * A clock that only moves when something sleeps.
 *
 * This is what makes the pacing assertions exact. A test-supplied sleeper that did
 * NOT advance the clock would make the limiter's bounded re-check loop spin
 * MAX_ACQUIRE_PASSES times and then proceed early — which is the documented,
 * deliberate behaviour, but it would turn every wait assertion into a guess.
 */
function makeClock(startMs: number = NOW_MS): FakeClock {
  let t = startMs;
  const slept: number[] = [];
  return {
    now: () => t,
    sleep: (ms: number): Promise<void> => {
      slept.push(ms);
      if (ms > 0) t += ms;
      return Promise.resolve();
    },
    slept,
    at: () => t,
  };
}

describe('makeHostRateLimiter', () => {
  it('spaces requests PER HOST: waiting on one host must not slow another', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });

    await limiter.acquire(HOST_A);
    await limiter.acquire(HOST_B);
    // Two different hosts, two free slots; a global lock would slow a fan-out for no gain.
    expect(clock.slept).toEqual([]);

    await limiter.acquire(HOST_A);
    expect(clock.slept).toEqual([HARD_MIN_DELAY_MS]); // only the repeat host paid
  });

  it('buckets hosts case- and bracket-insensitively, so one host is never two buckets', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    await limiter.acquire('API-B.Example.ORG');
    await limiter.acquire(HOST_B);
    expect(clock.slept).toEqual([HARD_MIN_DELAY_MS]);

    const v6 = makeClock();
    const v6Limiter = makeHostRateLimiter({ now: v6.now, sleep: v6.sleep });
    await v6Limiter.acquire('[2001:db8::1]');
    await v6Limiter.acquire('2001:db8::1');
    expect(v6.slept).toEqual([HARD_MIN_DELAY_MS]);
  });

  it('takes the MAX of every source: a permissive config cannot lower the floor', async () => {
    const permissive = makeClock();
    const loose = makeHostRateLimiter({ now: permissive.now, sleep: permissive.sleep, minDelayMs: 1 });
    await loose.acquire(HOST_A);
    await loose.acquire(HOST_A);
    expect(permissive.slept).toEqual([HARD_MIN_DELAY_MS]); // minDelayMs: 1 is ignored

    const strict = makeClock();
    const tight = makeHostRateLimiter({ now: strict.now, sleep: strict.sleep, minDelayMs: 2_000 });
    await tight.acquire(HOST_A);
    await tight.acquire(HOST_A);
    expect(strict.slept).toEqual([2_000]); // a stricter config is honoured
  });

  it('treats a nonsense configured delay as "no opinion", never as a licence to speed up', async () => {
    for (const bad of [0, -5_000, Number.NaN, Number.POSITIVE_INFINITY]) {
      const clock = makeClock();
      const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep, minDelayMs: bad });
      await limiter.acquire(HOST_C);
      await limiter.acquire(HOST_C);
      expect(clock.slept, `minDelayMs ${String(bad)}`).toEqual([HARD_MIN_DELAY_MS]);
    }
  });

  it('raises the delay for a robots Crawl-delay, monotonic in the tightening direction only', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep, minDelayMs: 1_000 });
    limiter.setCrawlDelay(HOST_C, 3_000);
    await limiter.acquire(HOST_C);
    await limiter.acquire(HOST_C);
    expect(clock.slept).toEqual([3_000]); // beats both the 1 s config and the 500 ms floor

    // A host that once asked for 3 s and later reports 0 does not get to relax the
    // floor mid-run; a well-meaning `Crawl-delay: 0` must not become a licence to hammer.
    limiter.setCrawlDelay(HOST_C, 0);
    await limiter.acquire(HOST_C);
    expect(clock.slept).toEqual([3_000, 3_000]);
  });

  it('clamps an absurd Crawl-delay rather than parking the run inside a sleep', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.setCrawlDelay('slow.example.org', 86_400_000); // one day
    await limiter.acquire('slow.example.org');
    await limiter.acquire('slow.example.org');
    expect(clock.slept).toEqual([MAX_CRAWL_DELAY_MS]);
  });

  it('backs the whole host off after a 429 with no Retry-After, not just the one request', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    await limiter.acquire(HOST_A);
    limiter.noteResponse(HOST_A, 429, null);
    await limiter.acquire(HOST_A);
    // The learned cooldown, not the 500 ms floor: the next request in the queue must
    // not walk straight back into the wall the previous one just hit.
    expect(clock.slept).toEqual([UNSPECIFIED_429_COOLDOWN_MS]);
  });

  it('keeps a 429 cooldown monotonic: a later, shorter one never shortens one in force', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.noteResponse(HOST_A, 429, '30');
    limiter.noteResponse(HOST_A, 429, '1'); // must not win
    await limiter.acquire(HOST_A);
    expect(clock.slept).toEqual([30_000]);
  });

  it('learns nothing from a 2xx or a 3xx', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.noteResponse(HOST_A, 200, '600');
    limiter.noteResponse(HOST_A, 301, '600');
    await limiter.acquire(HOST_A);
    expect(clock.slept).toEqual([]);
  });

  it('does not widen the HOST cooldown for a 5xx with no Retry-After', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    await limiter.acquire(HOST_A);
    limiter.noteResponse(HOST_A, 503, null);
    await limiter.acquire(HOST_A);
    expect(clock.slept).toEqual([HARD_MIN_DELAY_MS]);
  });

  it('honours a 5xx WITH a Retry-After as a cooldown', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.noteResponse(HOST_A, 503, '10');
    await limiter.acquire(HOST_A);
    expect(clock.slept).toEqual([10_000]);
  });

  it('honours a cooldown that lands while a caller is already sleeping', async () => {
    let t = NOW_MS;
    const slept: number[] = [];
    let noted = false;
    const limiter = makeHostRateLimiter({
      now: () => t,
      sleep: (ms) => {
        slept.push(ms);
        if (!noted) {
          // Another request to the same host gets a 429 while this caller waits.
          noted = true;
          limiter.noteResponse(HOST_A, 429, '10');
        }
        t += ms;
        return Promise.resolve();
      },
    });
    await limiter.acquire(HOST_A);
    await limiter.acquire(HOST_A);
    // 500 ms of spacing, then the remainder of the 10 s cooldown noted at NOW_MS.
    expect(slept).toEqual([HARD_MIN_DELAY_MS, 10_000 - HARD_MIN_DELAY_MS]);
  });

  it('applies an overflowing Retry-After as the 60 s clamp, not the 5 s default (regression: P03-D07)', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.noteResponse(HOST_A, 429, '9'.repeat(400));
    await limiter.acquire(HOST_A);
    expect(clock.slept).toEqual([MAX_RETRY_AFTER_MS]);
  });
});

/**
 * A clock in which concurrent sleeps overlap, as real timers do. `drive()` moves the
 * clock to the earliest pending deadline, resolves that sleeper (or runs that
 * scheduled event), and lets every runnable continuation finish before time moves
 * again.
 */
function makeOverlappingClock(startMs: number = NOW_MS): {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  at: (whenMs: number, event: () => void) => void;
  drive: (done: () => boolean) => Promise<void>;
} {
  let t = startMs;
  const pending: { until: number; resolve: () => void }[] = [];
  return {
    now: () => t,
    sleep: (ms) => new Promise<void>((resolve) => { pending.push({ until: t + ms, resolve }); }),
    at: (whenMs, event) => { pending.push({ until: whenMs, resolve: event }); },
    drive: async (done) => {
      for (let step = 0; step < 1_000 && !done(); step++) {
        await new Promise<void>((resolve) => { setImmediate(resolve); });
        if (done()) break;
        pending.sort((a, b) => a.until - b.until);
        const next = pending.shift();
        if (!next) break;
        t = Math.max(t, next.until);
        next.resolve();
      }
    },
  };
}

/** Smallest gap between consecutive issue times. */
function minGap(times: readonly number[]): number {
  let gap = Number.POSITIVE_INFINITY;
  for (let i = 1; i < times.length; i++) gap = Math.min(gap, (times[i] ?? 0) - (times[i - 1] ?? 0));
  return gap;
}

describe('makeHostRateLimiter: concurrent acquire() under a 429 cooldown', () => {
  const CALLERS = 24;

  it('spaces callers that queue during a cooldown instead of releasing them together (regression: P03-D17)', async () => {
    const clock = makeOverlappingClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.noteResponse(HOST_A, 429, null); // a 5 s cooldown from NOW_MS
    const issuedAt: number[] = [];
    const tasks = Array.from({ length: CALLERS }, () => limiter.acquire(HOST_A).then(() => { issuedAt.push(clock.now()); }));
    await clock.drive(() => issuedAt.length === CALLERS);
    await Promise.all(tasks);

    expect(issuedAt).toHaveLength(CALLERS);
    expect(Math.min(...issuedAt)).toBe(NOW_MS + UNSPECIFIED_429_COOLDOWN_MS);
    expect(minGap(issuedAt)).toBeGreaterThanOrEqual(HARD_MIN_DELAY_MS);
  });

  it('spaces queued callers when a cooldown lands while they wait (regression: P03-D17)', async () => {
    const clock = makeOverlappingClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    const noteAt = NOW_MS + 1_000;
    const cooldownEnd = noteAt + 10_000;
    clock.at(noteAt, () => { limiter.noteResponse(HOST_A, 429, '10'); });
    const issuedAt: number[] = [];
    const tasks = Array.from({ length: CALLERS }, () => limiter.acquire(HOST_A).then(() => { issuedAt.push(clock.now()); }));
    await clock.drive(() => issuedAt.length === CALLERS);
    await Promise.all(tasks);

    expect(issuedAt).toHaveLength(CALLERS);
    // Nothing is issued inside the cooldown, and no two requests are closer than the delay.
    expect(issuedAt.filter((ts) => ts > noteAt && ts < cooldownEnd)).toEqual([]);
    expect(issuedAt.filter((ts) => ts >= cooldownEnd).length).toBeGreaterThan(20);
    expect(minGap(issuedAt)).toBeGreaterThanOrEqual(HARD_MIN_DELAY_MS);
  });
});

describe('makeHostRateLimiter: concurrent acquire()', () => {
  it('gives concurrent callers for one host distinct, spaced slots instead of a burst', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    // All three reserve their slot synchronously, before any of them awaits.
    await Promise.all([limiter.acquire(HOST_A), limiter.acquire(HOST_A), limiter.acquire(HOST_A)]);
    // First goes at once; the others reserved the slots 500 ms and 1000 ms out. This
    // fake clock advances as each sleep is requested, so the third caller (which
    // computes its wait after the second's sleep moved the clock) sleeps the
    // remaining 500 ms and the run ends exactly at its 1000 ms slot. Without slot
    // reservation both later callers would compute the same wait and fire together.
    expect(clock.slept).toEqual([HARD_MIN_DELAY_MS, HARD_MIN_DELAY_MS]);
    expect(clock.at()).toBe(NOW_MS + 2 * HARD_MIN_DELAY_MS);
  });

  it('records issue times that are each at least the delay apart', async () => {
    // A clock in which concurrent sleeps overlap, as real timers do: each sleeper is
    // resolved when the clock reaches its deadline.
    let t = NOW_MS;
    const pending: { until: number; resolve: () => void }[] = [];
    const limiter = makeHostRateLimiter({
      now: () => t,
      sleep: (ms) => new Promise<void>((resolve) => { pending.push({ until: t + ms, resolve }); }),
    });
    const issuedAt: number[] = [];
    const tasks = [0, 1, 2, 3].map(() => limiter.acquire(HOST_B).then(() => { issuedAt.push(t); }));
    // Drive the clock forward to each pending deadline in turn.
    for (let i = 0; i < 10 && issuedAt.length < 4; i++) {
      // Let every continuation that is already runnable finish before time moves.
      await new Promise<void>((resolve) => { setImmediate(resolve); });
      pending.sort((a, b) => a.until - b.until);
      const next = pending.shift();
      if (next) { t = next.until; next.resolve(); }
    }
    await Promise.all(tasks);
    expect(issuedAt).toEqual([NOW_MS, NOW_MS + 500, NOW_MS + 1000, NOW_MS + 1500]);
  });

  it('keeps concurrent callers for different hosts independent', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    await Promise.all([limiter.acquire(HOST_A), limiter.acquire(HOST_B), limiter.acquire(HOST_C)]);
    expect(clock.slept).toEqual([]);
  });
});

describe('shouldRetry', () => {
  it('says yes to 429 and 5xx, and no to 4xx policy answers', () => {
    for (const s of [429, 500, 502, 503, 529, 599]) expect(shouldRetry(s), String(s)).toBe(true);
    for (const s of [404, 403, 401, 400, 408, 200, 301, 600, Number.NaN]) expect(shouldRetry(s), String(s)).toBe(false);
  });
});

describe('parseRetryAfterMs', () => {
  it('handles the delta-seconds form', () => {
    expect(parseRetryAfterMs('120', NOW_MS)).toBe(60_000); // clamped to the 60 s ceiling
    expect(parseRetryAfterMs('30', NOW_MS)).toBe(30_000);
    expect(parseRetryAfterMs('  30  ', NOW_MS)).toBe(30_000);
    expect(parseRetryAfterMs('0', NOW_MS)).toBe(0); // "go now", distinct from null
  });

  it('handles the HTTP-date form against the INJECTED clock', () => {
    expect(parseRetryAfterMs('Sat, 05 Sep 2026 00:00:30 GMT', NOW_MS)).toBe(30_000);
    expect(parseRetryAfterMs('Sat, 05 Sep 2026 00:00:00 GMT', NOW_MS)).toBe(0);
    expect(parseRetryAfterMs('Fri, 04 Sep 2026 23:59:00 GMT', NOW_MS)).toBe(0); // past means "go now"
  });

  it('CLAMPS an absurd value in both forms', () => {
    expect(parseRetryAfterMs('86400', NOW_MS)).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfterMs('Sun, 06 Sep 2026 00:00:00 GMT', NOW_MS)).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfterMs('Mon, 05 Sep 2033 00:00:00 GMT', NOW_MS)).toBe(MAX_RETRY_AFTER_MS);
  });

  it('clamps a delta-seconds string that overflows to Infinity (regression: P03-D07)', () => {
    // Number('9' x 309) and longer is Infinity. The source returned null ("no header") here.
    expect(parseRetryAfterMs('9'.repeat(400), NOW_MS)).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfterMs('9'.repeat(309), NOW_MS)).toBe(MAX_RETRY_AFTER_MS);
    // A 308-digit value is still finite and is clamped like any long delay.
    expect(parseRetryAfterMs('9'.repeat(308), NOW_MS)).toBe(MAX_RETRY_AFTER_MS);
  });

  it('accepts the obsolete RFC 850 and asctime date forms', () => {
    expect(parseRetryAfterMs('Saturday, 05-Sep-26 00:00:30 GMT', NOW_MS)).toBe(30_000);
    expect(parseRetryAfterMs('Sat Sep  5 00:00:30 2026', NOW_MS)).toBe(30_000);
    expect(parseRetryAfterMs('Sat Sep 05 00:00:30 2026', NOW_MS)).toBe(30_000);
  });

  it('returns null for text that is not an exact HTTP-date (regression: P03-D20)', () => {
    // A lenient date parser reads each of these as a date in the past, which would
    // report 0 ("go now") instead of null ("nothing usable").
    for (const junk of [
      'retry 5',
      'abc 10',
      'x 1',
      'in 5',
      'Mon 5',
      'May 5',
      'T 2026',
      'Sat, 05 Sep 2026 00:00:30 GMT junk',
      'Wed, 21 Oct 2026 07:28:00 GMT junk',
      'sat, 05 sep 2026 00:00:30 gmt',
      'Sat, 5 Sep 2026 00:00:30 GMT',
      'Sat, 05 Sep 2026 00:00:30',
      'Sat, 31 Feb 2026 00:00:30 GMT',
      'Sat, 05 Sep 2026 24:00:00 GMT',
      '2026-09-05T00:00:30Z',
    ]) {
      expect(parseRetryAfterMs(junk, NOW_MS), junk).toBeNull();
    }
  });

  it('applies the fail-closed 429 cooldown to a junk Retry-After (regression: P03-D20)', async () => {
    const clock = makeClock();
    const limiter = makeHostRateLimiter({ now: clock.now, sleep: clock.sleep });
    limiter.noteResponse(HOST_A, 429, 'retry 5');
    await limiter.acquire(HOST_A);
    expect(clock.slept).toEqual([UNSPECIFIED_429_COOLDOWN_MS]);
  });

  it('returns null, not 0, when the header says nothing usable', () => {
    expect(parseRetryAfterMs(null, NOW_MS)).toBeNull();
    expect(parseRetryAfterMs('', NOW_MS)).toBeNull();
    expect(parseRetryAfterMs('   ', NOW_MS)).toBeNull();
    expect(parseRetryAfterMs('soon', NOW_MS)).toBeNull();
    expect(parseRetryAfterMs('-5', NOW_MS)).toBeNull(); // not a valid delta-seconds token
    expect(parseRetryAfterMs('1e3', NOW_MS)).toBeNull();
  });
});
