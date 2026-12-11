// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-03-10, M-03-11, M-03-55, M-03-56

/**
 * Per-host request pacing: request spacing, a learned cooldown, and the narrow
 * question of what is worth retrying.
 *
 * WHY THIS EXISTS. A client that fans one task out across several upstream APIs
 * and then pages through each of them must pace itself. An unpaced loop is
 * indistinguishable from abuse from the server's side of the wire, and the
 * realistic penalty is not a slow run but a block on the client's address, which
 * no amount of retrying repairs.
 *
 * THE FOUR PROPERTIES THAT ARE THE WHOLE POINT:
 *
 *   1. SPACING IS PER HOST, NEVER GLOBAL. Waiting on one host must not slow another.
 *      A global lock would make an N-host fan-out N times slower for no
 *      politeness gain, and the pressure to remove it would eventually win.
 *
 *   2. THE EFFECTIVE DELAY IS A MAXIMUM, NEVER AN ASSIGNMENT. It is
 *      max(HARD_MIN_DELAY_MS, configured minDelayMs, robots Crawl-delay). Taking the
 *      max means neither a permissive config nor a permissive robots.txt can LOWER
 *      the floor: politeness can only ever be tightened. A setCrawlDelay that
 *      overwrote the delay would silently turn a well-meaning `Crawl-delay: 0` into
 *      a licence to hammer.
 *
 *   3. Retry-After IS HONOURED BUT CLAMPED. An origin naming its own wait is the most
 *      authoritative signal there is, so it outranks our own backoff. It is still
 *      clamped ({@link MAX_RETRY_AFTER_MS}) because a mistaken or hostile
 *      `Retry-After: 86400` would otherwise wedge a run for a day inside a sleep,
 *      with nothing an operator could see to tell it apart from a hang.
 *
 *   4. RETRY IS FOR HICCUPS, NOT FOR ANSWERS. See {@link shouldRetry}.
 *
 * DETERMINISM. Both the clock and the sleeper are injected, because pacing that
 * can only be observed by actually waiting is pacing that never gets tested.
 * Date.now() and setTimeout are used only as the defaults for those seams.
 */

/** Absolute floor between two requests to the same host, whatever the config says. */
export const HARD_MIN_DELAY_MS = 500;

/** Upper clamp on any honoured Retry-After, so one header cannot wedge a run. */
export const MAX_RETRY_AFTER_MS = 60_000;

/**
 * Upper clamp on a robots.txt `Crawl-delay`.
 *
 * A host asking for more than two minutes between requests is not asking to be
 * crawled slowly, it is asking not to be crawled by an automated run at all. That is
 * a POLICY decision belonging above this layer (decline the host, fall back to a
 * manual process); it must not be honoured here by parking the whole run inside
 * a sleep, which is indistinguishable from a hang.
 */
export const MAX_CRAWL_DELAY_MS = 120_000;

/**
 * Cooldown applied to a 429 that arrives with no usable Retry-After.
 *
 * The origin has said "too many" and declined to say for how long. Continuing at the
 * previous cadence is the one response guaranteed to be wrong, so we fail closed
 * TOWARDS politeness and back the host off a fixed, modest amount.
 */
export const UNSPECIFIED_429_COOLDOWN_MS = 5_000;

/**
 * Bound on how many times {@link HostRateLimiter.acquire} re-checks its wait.
 *
 * Re-checking exists so a cooldown that lands WHILE we are already sleeping is still
 * honoured. It is bounded rather than a `while` loop because an injected sleeper that
 * does not advance the injected clock would otherwise spin forever — a hung test
 * suite is a worse failure than one slightly-early request.
 */
const MAX_ACQUIRE_PASSES = 8;

export type Sleeper = (ms: number) => Promise<void>;

/**
 * Per-host request pacer.
 *
 * `noteResponse` is how the limiter LEARNS: the caller's HTTP layer should pass it
 * every response, and a 429 with a Retry-After becomes a cooldown that every later
 * request to that host waits out. Without it, backoff would be per-request and the
 * next request in the queue would walk straight back into the wall the previous one
 * just hit. (Nothing in this package calls it; the provider uses only
 * parseRetryAfterMs.)
 */
export interface HostRateLimiter {
  /** Resolves when it is polite to issue the next request to `host`. */
  acquire(host: string): Promise<void>;
  /** Feed one response back in so the host's pacing can tighten. */
  noteResponse(host: string, status: number, retryAfterHeader: string | null): void;
  /** Record a robots.txt `Crawl-delay` (or an operator directive) for `host`. */
  setCrawlDelay(host: string, ms: number): void;
}

export interface HostRateLimiterOptions {
  /** Injected clock, milliseconds. Only ever compared and subtracted, never persisted. */
  now?: () => number;
  /** Injected sleeper. Tests supply one that advances the injected clock instead of waiting. */
  sleep?: Sleeper;
  /** Configured floor. Raises the delay; can never lower {@link HARD_MIN_DELAY_MS}. */
  minDelayMs?: number;
}

interface HostState {
  /**
   * Start time of the most recently issued (or reserved) request to this host.
   *
   * Kept alongside `nextAllowedAt` because the two answer different questions.
   * `nextAllowedAt` is a RESERVATION made with the delay that was in force when it
   * was made; measuring from `lastStartAt` with the CURRENT delay is what lets a
   * Crawl-delay learned from robots.txt after the first request take effect
   * immediately, instead of one request later.
   */
  lastStartAt: number;
  /** Earliest time at which the next request to this host may START. */
  nextAllowedAt: number;
  /** Cooldown deadline learned from a Retry-After or a bare 429. */
  penaltyUntilMs: number;
  /** robots.txt Crawl-delay, already clamped. 0 when the host has declared none. */
  crawlDelayMs: number;
}

/**
 * Normalise a politeness bucket key.
 *
 * Lower-cased because DNS is case-insensitive: `API.Example.org` and
 * `api.example.org` are one host, and two buckets would halve the effective
 * delay for a host that appeared in both spellings. Brackets are stripped so an IPv6
 * literal buckets identically whether or not the caller kept them.
 */
function hostKey(host: string): string {
  return host.trim().toLowerCase().replace(/^\[/, '').replace(/\]$/, '');
}

/** Treat a non-finite or negative delay as "no opinion" — never as a licence to speed up. */
function sanitiseDelay(ms: number, max: number): number {
  if (!Number.isFinite(ms) || ms <= 0) return 0;
  return Math.min(Math.floor(ms), max);
}

/**
 * Which HTTP statuses are worth another attempt.
 *
 * Deliberately narrow, and narrower than `isTransient` in ./retry, which also
 * treats 408 as transient. A 4xx other than 429 is a POLICY ANSWER — 401 means the key
 * is wrong, 403 means we are not allowed, 404 means it is not there — and retrying it
 * is both pointless and rude: it turns one refusal into three, which is how a client
 * earns the rate limit it then complains about.
 *
 * 429 is the origin naming its own limit; 5xx is the origin having a bad moment. Both
 * get another attempt. Network-layer failures (DNS, reset, socket hang-up) never
 * arrive as a status and are classified by the caller, which is the only place that
 * can tell a genuine transport failure from a caller-initiated abort.
 */
export function shouldRetry(status: number): boolean {
  if (!Number.isFinite(status)) return false;
  if (status === 429) return true;
  return status >= 500 && status <= 599;
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH = MONTHS.join('|');
const DAY = 'Mon|Tue|Wed|Thu|Fri|Sat|Sun';
const LONG_DAY = 'Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday';
const TIME = '(\\d{2}):(\\d{2}):(\\d{2})';

/** IMF-fixdate, the preferred form: `Sun, 06 Nov 1994 08:49:37 GMT`. */
const IMF_FIXDATE = new RegExp(`^(?:${DAY}), (\\d{2}) (${MONTH}) (\\d{4}) ${TIME} GMT$`);
/** Obsolete RFC 850 form: `Sunday, 06-Nov-94 08:49:37 GMT`. */
const RFC850_DATE = new RegExp(`^(?:${LONG_DAY}), (\\d{2})-(${MONTH})-(\\d{2}) ${TIME} GMT$`);
/** Obsolete asctime form: `Sun Nov  6 08:49:37 1994` (a single-digit day is space-padded). */
const ASCTIME_DATE = new RegExp(`^(?:${DAY}) (${MONTH}) ( \\d|\\d{2}) ${TIME} (\\d{4})$`);

/** Epoch milliseconds for UTC calendar fields, or null when they name no real instant. */
function utcMs(year: number, monthName: string, day: number, h: number, m: number, s: number): number | null {
  const month = MONTHS.indexOf(monthName);
  if (h > 23 || m > 59 || s > 60) return null; // 60 allows a leap second
  const ms = Date.UTC(year, month, day, h, m, Math.min(s, 59));
  const d = new Date(ms);
  // Rejects a day the month does not have (31 Feb rolls over into March).
  if (d.getUTCFullYear() !== year || d.getUTCMonth() !== month || d.getUTCDate() !== day) return null;
  return ms;
}

/**
 * Parse an RFC 9110 HTTP-date in any of its three forms, or return null.
 *
 * The day name is required by the grammar but not checked against the date. A
 * two-digit RFC 850 year is read in the century that puts it no more than 50 years
 * after `nowMs`, as RFC 9110 section 5.6.7 requires.
 */
function parseHttpDateMs(raw: string, nowMs: number): number | null {
  let match = IMF_FIXDATE.exec(raw);
  if (match) {
    const [, day, mon, year, h, m, s] = match;
    return utcMs(Number(year), mon ?? '', Number(day), Number(h), Number(m), Number(s));
  }
  match = RFC850_DATE.exec(raw);
  if (match) {
    const [, day, mon, yy, h, m, s] = match;
    const nowYear = new Date(nowMs).getUTCFullYear();
    let year = nowYear - (nowYear % 100) + Number(yy);
    if (year > nowYear + 50) year -= 100;
    return utcMs(year, mon ?? '', Number(day), Number(h), Number(m), Number(s));
  }
  match = ASCTIME_DATE.exec(raw);
  if (match) {
    const [, mon, day, h, m, s, year] = match;
    return utcMs(Number(year), mon ?? '', Number(day), Number(h), Number(m), Number(s));
  }
  return null;
}

/**
 * Parse a `Retry-After` header into clamped milliseconds, or null when it says
 * nothing usable.
 *
 * Both RFC 9110 forms are accepted: delta-seconds (`120`) and an HTTP-date
 * (`Wed, 21 Oct 2026 07:28:00 GMT`, or the obsolete RFC 850 and asctime forms).
 * Each must match its grammar exactly; surrounding whitespace is trimmed, but any
 * other extra text makes the header unusable. The date form is resolved against the INJECTED
 * `nowMs` rather than Date.now(), so a test can assert an exact wait without the
 * expected value drifting by however long the test itself took to reach this line.
 *
 * Returns null — not 0 — for an unparsable header. Null means "the origin told us
 * nothing", which a caller must be able to tell apart from "the origin says go now";
 * collapsing the two would let a garbage header read as permission.
 */
export function parseRetryAfterMs(header: string | null, nowMs: number): number | null {
  if (header === null) return null;
  const raw = header.trim();
  if (raw.length === 0) return null;

  if (/^\d+$/.test(raw)) {
    const seconds = Number(raw);
    // A digit string longer than about 308 characters overflows to Infinity. It is
    // still a well-formed (enormous) delta-seconds value, so it takes the clamp; it
    // must not read as "no header", which would apply a much shorter default cooldown.
    if (!Number.isFinite(seconds)) return MAX_RETRY_AFTER_MS;
    return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
  }

  // The date form is matched against the three RFC 9110 HTTP-date grammars and
  // never handed to Date.parse. Date.parse is dangerously permissive: it reads '-5',
  // 'retry 5' and a valid date followed by junk as dates (often in 2001), so a
  // malformed header would parse as a date in the past, yield a delta <= 0, and be
  // reported as 0. The caller cannot distinguish 0 ("the origin says go now") from
  // null ("the origin told us nothing"), so that path would let a garbage header
  // read as permission to proceed immediately. Anything that is not delta-seconds
  // and not an exact HTTP-date is unusable, and unusable means null.
  const when = parseHttpDateMs(raw, nowMs);
  if (when === null) return null;
  const delta = when - nowMs;
  // A date already in the past is a legitimate "you may go now", not a parse failure.
  if (delta <= 0) return 0;
  return Math.min(delta, MAX_RETRY_AFTER_MS);
}

const defaultSleep: Sleeper = (ms) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

/**
 * Build a per-host rate limiter.
 *
 * SLOT RESERVATION, NOT LAST-SEEN. A simpler design records the time of the last
 * request and derives the wait from it. That is correct for a single sequential
 * caller, but with concurrent callers two requests to the same host would both
 * read the same last-request time, both compute a wait of zero, and both fire at
 * once — precisely the burst the limiter exists to prevent. Here each caller RESERVES
 * the next slot (`nextAllowedAt`) before it awaits, so concurrent callers queue
 * instead of colliding. A caller whose slot falls inside a cooldown that arrives
 * while it waits reserves again at the back of the queue, so callers stay at least
 * the delay apart after a cooldown too (a displaced caller may then go after callers
 * that queued later than it did).
 */
export function makeHostRateLimiter(opts: HostRateLimiterOptions = {}): HostRateLimiter {
  const now = opts.now ?? ((): number => Date.now());
  const sleep = opts.sleep ?? defaultSleep;
  const configuredFloorMs = sanitiseDelay(opts.minDelayMs ?? 0, MAX_CRAWL_DELAY_MS);
  const hosts = new Map<string, HostState>();

  function stateFor(key: string): HostState {
    let st = hosts.get(key);
    if (st === undefined) {
      st = { lastStartAt: Number.NEGATIVE_INFINITY, nextAllowedAt: 0, penaltyUntilMs: 0, crawlDelayMs: 0 };
      hosts.set(key, st);
    }
    return st;
  }

  /** The strictest of every applicable source. Never the smallest, never an override. */
  function effectiveDelayMs(st: HostState): number {
    return Math.max(HARD_MIN_DELAY_MS, configuredFloorMs, st.crawlDelayMs);
  }

  return {
    async acquire(host: string): Promise<void> {
      const st = stateFor(hostKey(host));
      const delayMs = effectiveDelayMs(st);

      // Reserve this caller's slot up front, so a concurrent acquire() for the same
      // host queues behind it rather than racing it. `lastStartAt + delayMs` is taken
      // as well as the standing reservation, so a delay that TIGHTENED since that
      // reservation was made (a Crawl-delay read from robots.txt after the first
      // request) applies now rather than one request from now. A cooldown in force
      // is part of the reservation, so callers that arrive during it take spaced
      // slots after it instead of all targeting its end.
      const reserve = (): number => {
        const slot = Math.max(now(), st.nextAllowedAt, st.lastStartAt + delayMs, st.penaltyUntilMs);
        st.lastStartAt = slot;
        st.nextAllowedAt = slot + delayMs;
        return slot;
      };

      let slotAt = reserve();
      for (let pass = 0; pass < MAX_ACQUIRE_PASSES; pass++) {
        const wait = slotAt - now();
        if (wait <= 0) break;
        await sleep(wait);
        // A 429 against this host may have landed while we slept. A slot inside that
        // cooldown is void: take a new one behind the cooldown AND behind every slot
        // already reserved. Moving only this caller to the cooldown's end would make
        // every displaced caller fire together when it ends.
        if (st.penaltyUntilMs > slotAt) slotAt = reserve();
      }
    },

    noteResponse(host: string, status: number, retryAfterHeader: string | null): void {
      // A response the origin is content with teaches us nothing: the configured
      // spacing already governs. Only a refusal or a stumble tightens pacing.
      if (!shouldRetry(status)) return;

      const nowMs = now();
      const explicit = parseRetryAfterMs(retryAfterHeader, nowMs);
      let cooldownMs: number;
      if (explicit !== null) {
        cooldownMs = explicit;
      } else if (status === 429) {
        cooldownMs = UNSPECIFIED_429_COOLDOWN_MS;
      } else {
        // A 5xx with no Retry-After is the origin stumbling, not throttling. The
        // caller's backoff covers that attempt; widening the HOST cooldown here would
        // punish every other request to that host for one bad response.
        return;
      }
      if (cooldownMs <= 0) return;

      const st = stateFor(hostKey(host));
      // Monotonic: a later, shorter cooldown never shortens one already in force.
      st.penaltyUntilMs = Math.max(st.penaltyUntilMs, nowMs + cooldownMs);
    },

    setCrawlDelay(host: string, ms: number): void {
      const st = stateFor(hostKey(host));
      // Monotonic in the tightening direction only. A host that once asked for 10s and
      // later reports 0 (or a nonsense value) does not get to relax the floor
      // mid-run; if the operator genuinely wants that, the run restarts.
      st.crawlDelayMs = Math.max(st.crawlDelayMs, sanitiseDelay(ms, MAX_CRAWL_DELAY_MS));
    },
  };
}
