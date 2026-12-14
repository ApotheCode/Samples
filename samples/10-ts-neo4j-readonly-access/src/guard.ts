// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-10-01, M-10-02, M-10-03, M-10-04, M-10-05, M-10-35

/**
 * Read-only Cypher guard: fail-closed rejection of mutating or administrative text BEFORE any driver, session or
 * transaction exists.
 *
 * Defence-in-depth layers, outermost first:
 *  1. Allowlist registry (registry.ts): callers can only name registry entries, so arbitrary Cypher never reaches the
 *     adapter.
 *  2. This guard: a lexical scan of the RAW query text. Comments and string literals are deliberately NOT stripped:
 *     a stripper that misreads where a comment or a literal ends (for example `'/*'` inside a string) would hide real
 *     code from the scan. Registry authors simply keep these words out of comments and literals. Matching is
 *     whole-word and case-insensitive.
 *  3. CALL allowlist: every `CALL` must name an explicitly allowed read-only procedure. `CALL { ... }` subqueries and
 *     unknown or plugin procedures are rejected outright, because blocklisting write-capable procedures is a losing
 *     game.
 *  4. Namespaced-function allowlist: every `a.b(...)` invocation must name an allowed function. Plugin functions are
 *     namespaced, and some of them execute a Cypher string that can be assembled by concatenation, which no keyword
 *     scan can see.
 *  5. Session access mode READ (adapter.ts): the driver declares every transaction a read, which routes it to a
 *     reader in a cluster and asks the server to refuse writes inside it. The mode is chosen by the client, so it
 *     guards against this adapter's own mistakes, not against other code holding the same credentials.
 *
 * None of these layers is the authorisation boundary. That is the server-enforced privileges of the database user
 * the application connects as, which must be a user whose roles grant only read privileges. The deployer configures
 * that user; nothing in this sample creates or checks it. Layers 1 to 5 are defence in depth and
 * mistake prevention, and they are not a substitute for such a user.
 *
 * Multi-statement note: the Bolt protocol carries one statement per run, and the server rejects `;`-separated input.
 * The `;` rejection here is belt and braces, not the load-bearing defence.
 */

/**
 * Whole-word mutation and administration keywords rejected anywhere in the text. The list is not proved complete
 * against every server version: it is a lexical layer in front of the server-side READ access mode and the database
 * user's privileges.
 */
export const BLOCKED_KEYWORDS: readonly string[] = Object.freeze([
  'CREATE', 'MERGE', 'SET', 'DELETE', 'DETACH', 'REMOVE', 'DROP', 'FOREACH',
  'LOAD', 'PERIODIC', 'INSTALL', 'ALTER', 'GRANT', 'DENY', 'REVOKE',
  'TERMINATE', 'STOP', 'START', 'IMPORT', 'COPY',
  // GQL-style INSERT (a synonym of CREATE in recent server releases) and administration verbs without a CREATE,
  // ALTER or DROP prefix: RENAME ROLE/USER/SERVER, ENABLE SERVER, DEALLOCATE / REALLOCATE DATABASES.
  'INSERT', 'RENAME', 'ENABLE', 'DEALLOCATE', 'REALLOCATE',
]);

/** The only procedures a registry query may CALL (read-only metadata). Compared in lower case. */
export const ALLOWED_PROCEDURES: ReadonlySet<string> = new Set(['db.labels', 'db.relationshiptypes']);

/**
 * Namespaced functions a registry query may invoke, compared in lower case with backticks, whitespace and comments
 * removed. Empty: no registry query needs one. Built-in namespaced functions (`point.distance`, `date.truncate`, ...)
 * must be added here explicitly before a query can use them.
 */
export const ALLOWED_FUNCTIONS: ReadonlySet<string> = new Set<string>([]);

/** Longest query text the guard accepts. Registry queries are a few hundred characters; this bounds the scan's cost. */
export const MAX_QUERY_CHARS = 10_000;

export class GraphGuardError extends Error {
  readonly reason: string;
  constructor(reason: string) {
    super(`read-only guard rejected query: ${reason}`);
    this.name = 'GraphGuardError';
    this.reason = reason;
  }
}

const IDENT_CHAR = 'A-Za-z0-9_';
const KEYWORD_PATTERNS: readonly (readonly [string, RegExp])[] = BLOCKED_KEYWORDS.map(
  (kw) => [kw, new RegExp(`(?<![${IDENT_CHAR}])${kw}(?![${IDENT_CHAR}])`, 'i')] as const,
);
const CALL_WORD = /(?<![A-Za-z0-9_])CALL(?![A-Za-z0-9_])/gi;
const CALL_PROC = /(?<![A-Za-z0-9_])CALL\s+([A-Za-z0-9_.]+)/gi;

/** One name segment: a plain identifier or a backtick-quoted one. */
const SEGMENT = '(?:[A-Za-z_][A-Za-z0-9_]*|`[^`]*`)';
/**
 * What may separate tokens: single whitespace characters and comments. Each alternative can match a given stretch of
 * text in exactly one way (a block comment ends at its FIRST `*` + `/`, a line comment runs to the end of its line), so
 * a failed match cannot backtrack through exponentially many ways of splitting a run of comments.
 */
const GAP = String.raw`(?:\s|/\*(?:[^*]|\*(?!/))*\*/|//[^\n]*(?![^\n]))*`;
/** `seg . seg [. seg ...] (` with whitespace or comments allowed around every dot and before the parenthesis. */
const NAMESPACED_CALL = new RegExp(String.raw`(?<![A-Za-z0-9_\x60])(${SEGMENT}(?:${GAP}\.${GAP}${SEGMENT})+)${GAP}\(`, 'g');
const NAME_NOISE = /\/\*(?:[^*]|\*(?!\/))*\*\/|\/\/[^\n]*|\s|`/g;

/**
 * Throw GraphGuardError unless `cypher` is acceptable read-only text.
 * Pure and synchronous: callable (and called) before any driver module loads.
 */
export function assertReadOnlyCypher(cypher: string): void {
  if (typeof cypher !== 'string' || cypher.trim().length === 0) {
    throw new GraphGuardError('empty query');
  }
  if (cypher.length > MAX_QUERY_CHARS) {
    throw new GraphGuardError(`query text longer than ${MAX_QUERY_CHARS} characters`);
  }
  if (cypher.includes(';')) {
    throw new GraphGuardError('semicolon (multi-statement) not allowed');
  }
  for (const [kw, pattern] of KEYWORD_PATTERNS) {
    if (pattern.test(cypher)) {
      throw new GraphGuardError(`mutation/administration keyword '${kw}'`);
    }
  }
  // Every CALL must name an allowlisted procedure. Count CALL words against CALL+name matches: a mismatch means a
  // `CALL { ... }` subquery or a malformed CALL (a quoted or commented name, for example), and is rejected.
  const callCount = (cypher.match(CALL_WORD) ?? []).length;
  if (callCount > 0) {
    const procs = [...cypher.matchAll(CALL_PROC)].map((m) => (m[1] ?? '').toLowerCase());
    if (procs.length !== callCount) {
      throw new GraphGuardError('CALL without an allowlisted procedure (subquery or malformed)');
    }
    for (const p of procs) {
      if (!ALLOWED_PROCEDURES.has(p)) {
        throw new GraphGuardError(`procedure '${p}' is not on the read-only allowlist`);
      }
    }
  }
  // Every namespaced invocation must be an allowlisted function, or an allowlisted procedure named by a CALL.
  for (const m of cypher.matchAll(NAMESPACED_CALL)) {
    const name = (m[1] ?? '').replace(NAME_NOISE, '').toLowerCase();
    if (!ALLOWED_FUNCTIONS.has(name) && !ALLOWED_PROCEDURES.has(name)) {
      throw new GraphGuardError(`namespaced function '${name}' is not on the read-only allowlist`);
    }
  }
}
