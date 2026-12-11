// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-04-05, M-04-06, M-04-07, M-04-08, M-04-09, M-04-10, M-04-30, M-04-33, M-04-34, M-04-40

/**
 * Canonical JSON serialisation for content hashing.
 *
 * A content hash is only useful if the same logical value always produces the
 * same bytes, on every platform and on every run, whatever key order the
 * producer happened to use. `canonicalize` produces that byte string:
 *
 *   - It follows the value model of `JSON.stringify` for plain data (see the
 *     contract on `canonicalize` below), so a value hashes the same in memory
 *     and after a JSON round trip.
 *   - Object keys are sorted by UTF-16 code unit (`byCodeUnit`, ./order.ts), not
 *     by locale collation. This is the RFC 8785 (JCS) key order.
 *   - No whitespace is emitted.
 *
 * Leaves (strings and numbers) are rendered by `JSON.stringify`, so escaping and
 * number formatting are the ECMAScript ones that RFC 8785 also adopts. This is
 * not a conforming RFC 8785 implementation: it accepts lone surrogates and
 * turns non-finite numbers into `null`, where RFC 8785 requires I-JSON input
 * and an error. For I-JSON input with finite numbers, the output is intended
 * to be identical to RFC 8785 canonical JSON.
 */
import { types } from "node:util";

import { sha256 } from "./hash";
import { byCodeUnit } from "./order";

export const HASH_ALGORITHM = "sha256" as const;
export type HashAlgorithm = typeof HASH_ALGORITHM;

type PathSegment = string | number;

interface WalkState {
  /** Objects on the current path from the root. Removed again on exit, so shared acyclic references are allowed. */
  readonly ancestors: Set<object>;
  readonly path: PathSegment[];
}

function formatPath(path: readonly PathSegment[]): string {
  return `$${path.map((segment) => `[${typeof segment === "number" ? String(segment) : JSON.stringify(segment)}]`).join("")}`;
}

/**
 * `JSON.isRawJSON` (ES2025, present in current Node.js). Looked up at run time
 * because the compile-time library target predates it.
 */
const isRawJSON: (value: unknown) => boolean =
  (JSON as { isRawJSON?: (value: unknown) => boolean }).isRawJSON ?? (() => false);

/**
 * Apply `toJSON` and unwrap boxed primitives, in the order `JSON.stringify`
 * does. `toJSON` is looked up on objects, functions and BigInts, as
 * `JSON.stringify` does: a function or class with a `toJSON` method serialises
 * as that method's result. Boxed primitives are recognised by their internal slot
 * (`util.types.is*Object`), as `JSON.stringify` does, not by `instanceof`: a
 * boxed primitive from another realm is still unwrapped, and an ordinary object
 * that merely inherits from `Number.prototype` is serialised as an object.
 */
function toJsonValue(key: string, input: unknown, state: WalkState): unknown {
  let value = input;
  if ((typeof value === "object" && value !== null) || typeof value === "function" || typeof value === "bigint") {
    const holder: object = typeof value === "bigint" ? (Object(value) as object) : value;
    const toJSON: unknown = (holder as { toJSON?: unknown }).toJSON;
    if (typeof toJSON === "function") {
      value = (toJSON as (this: unknown, key: string) => unknown).call(value, key);
    }
  }
  if (typeof value !== "object" || value === null) return value;
  if (isRawJSON(value)) {
    // A raw JSON fragment carries caller-chosen source text ("1.0" vs "1",
    // "1e2" vs "100"), so emitting it would make the output non-canonical.
    throw new TypeError(
      `canonicalize: JSON.rawJSON value at ${formatPath(state.path)} is not accepted; pass the parsed value instead`,
    );
  }
  // Number() and String() run ToPrimitive, exactly as JSON.stringify's ToNumber / ToString do.
  if (types.isNumberObject(value)) return Number(value);
  if (types.isStringObject(value)) return String(value);
  if (types.isBooleanObject(value)) return Boolean.prototype.valueOf.call(value);
  if (types.isBigIntObject(value)) return BigInt.prototype.valueOf.call(value);
  return value;
}

/**
 * Serialise one property value. Returns `undefined` where `JSON.stringify` would
 * produce no text (undefined, symbols, and functions without `toJSON`); the caller decides whether
 * that means "omit the key" (objects) or `null` (arrays).
 */
function serialiseValue(key: string, input: unknown, state: WalkState): string | undefined {
  const value = toJsonValue(key, input, state);
  if (value === null) return "null";
  switch (typeof value) {
    case "boolean":
      return value ? "true" : "false";
    case "string":
      return JSON.stringify(value);
    case "number":
      // JSON.stringify renders -0 as "0"; NaN and +/-Infinity have no JSON form and become null.
      return Number.isFinite(value) ? JSON.stringify(value) : "null";
    case "bigint":
      throw new TypeError(
        `canonicalize: BigInt at ${formatPath(state.path)} has no JSON representation; convert it to a string or number first`,
      );
    case "object":
      return Array.isArray(value) ? serialiseArray(value, state) : serialiseObject(value, state);
    default:
      // undefined, function, symbol
      return undefined;
  }
}

function enter(value: object, state: WalkState): void {
  if (state.ancestors.has(value)) {
    throw new TypeError(`canonicalize: circular reference at ${formatPath(state.path)}`);
  }
  state.ancestors.add(value);
}

function serialiseArray(array: readonly unknown[], state: WalkState): string {
  enter(array, state);
  const parts: string[] = [];
  // Index loop rather than map(): map() skips holes, which would leave empty slots in the output.
  for (let index = 0; index < array.length; index++) {
    state.path.push(index);
    parts.push(serialiseValue(String(index), array[index], state) ?? "null");
    state.path.pop();
  }
  state.ancestors.delete(array);
  return `[${parts.join(",")}]`;
}

function serialiseObject(object: object, state: WalkState): string {
  enter(object, state);
  const record = object as Record<string, unknown>;
  const parts: string[] = [];
  for (const key of Object.keys(record).sort(byCodeUnit)) {
    state.path.push(key);
    const text = serialiseValue(key, record[key], state);
    state.path.pop();
    if (text !== undefined) parts.push(`${JSON.stringify(key)}:${text}`);
  }
  state.ancestors.delete(object);
  return `{${parts.join(",")}}`;
}

/**
 * Deterministic canonical JSON string with object keys in UTF-16 code-unit order.
 *
 * Contract (plain data): for every value `v` that `JSON.stringify(v)`
 * serialises to a string without throwing, that contains no `JSON.rawJSON`
 * value, and whose `toJSON` methods and property getters return the same
 * result however often and in whatever order they are called,
 * `JSON.parse(canonicalize(v))` deep-equals `JSON.parse(JSON.stringify(v))`,
 * and `canonicalize(v) === canonicalize(JSON.parse(JSON.stringify(v)))`.
 * In particular:
 *   - `toJSON(key)` is honoured, also on functions and classes (a `Date`
 *     becomes its ISO string), and boxed primitives are unwrapped (recognised by internal slot, so this also
 *     works across realms);
 *   - object properties whose value is `undefined`, a symbol or a function
 *     without `toJSON` are omitted; the same values inside arrays, and array holes, become `null`;
 *   - `NaN` and `+/-Infinity` become `null`; `-0` becomes `0`;
 *   - symbol keys and non-enumerable properties are ignored;
 *   - other objects (including `Map`, `Set` and class instances without
 *     `toJSON`) serialise as their own enumerable string-keyed properties, so a
 *     `Map` or `Set` becomes `{}`. Convert them to plain data before hashing.
 *
 * @throws TypeError on a circular reference (an object that is its own
 *   ancestor; shared acyclic references are accepted), on a `BigInt` (after
 *   `toJSON`, as `JSON.stringify` does), on a `JSON.rawJSON` value (also when a
 *   `toJSON` method returns one, so the `BigInt.prototype.toJSON` /
 *   `JSON.rawJSON` recipe is rejected rather than silently mis-serialised), and
 *   when the top-level value, after any `toJSON` call, has no JSON
 *   representation (`undefined`, a symbol, or a function), where
 *   `JSON.stringify` returns `undefined`. The message names the type of the
 *   value before `toJSON` ran.
 *
 * Errors thrown by `toJSON` methods or property getters propagate unchanged
 * (they need not be TypeErrors). Getters run in sorted key order, not
 * insertion order.
 *
 * Depth: serialisation is recursive, so deep nesting exhausts the call stack
 * and throws RangeError. The limit depends on the caller's stack and is lower
 * than `JSON.stringify`'s (a few thousand levels on a default Node.js stack),
 * so the contract above holds only for values within that limit; between the
 * two limits `JSON.stringify` succeeds and `canonicalize` throws RangeError.
 */
export function canonicalize(value: unknown): string {
  const text = serialiseValue("", value, { ancestors: new Set(), path: [] });
  if (text === undefined) {
    throw new TypeError(`canonicalize: a top-level ${typeof value} has no JSON representation`);
  }
  return text;
}

/** Lowercase hex SHA-256 of `canonicalize(value)`. Throws whenever `canonicalize` throws. */
export function hashCanonical(value: unknown): string {
  return sha256(canonicalize(value));
}
