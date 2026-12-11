// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-04-01, M-04-02, M-04-35, M-04-41

/**
 * Deterministic string ordering: the one comparator to use for any array whose
 * order is persisted or hashed.
 *
 * `byCodeUnit` compares strings by UTF-16 code unit (JavaScript's native `<` on
 * strings). That order is:
 *   - locale-independent. `String.prototype.localeCompare` and `Intl.Collator`
 *     depend on the process locale and on the ICU/CLDR data bundled with the
 *     running Node.js, so the same data can sort differently on two machines and
 *     change every hash derived from it;
 *   - a total order: distinct strings never compare equal;
 *   - the object-key order RFC 8785 (JSON Canonicalization Scheme) specifies.
 *     `canonicalize()` (./canonical.ts) sorts object keys with this comparator,
 *     so callers that sort hashed arrays with it get the same order as the keys.
 *
 * For well-formed strings, code-unit order differs from Unicode code-point
 * order only when an astral character (U+10000 and above, stored as a
 * surrogate pair 0xD800-0xDFFF) is compared with a BMP character in
 * U+E000-U+FFFF. Strings with lone surrogates can differ in other cases too.
 * Changing this comparator (for example to code-point order) changes
 * canonical key order, so the order
 * would no longer match RFC 8785's and every existing hash would change. Tests
 * with explicit expected orders (including an astral vs U+FF01 case) pin the
 * order.
 */
export function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
