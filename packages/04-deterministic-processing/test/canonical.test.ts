// @provenance sanitised-adaptation
// @origin ai-content-engine
// @changes M-04-24, M-04-25, M-04-38

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";

import { describe, expect, it } from "vitest";

import { canonicalize, hashCanonical, HASH_ALGORITHM } from "../src/canonical";
import { byCodeUnit } from "../src/order";

/** Read the key order back out of a canonical serialisation of a flat object. */
function keyOrder(serialised: string): string[] {
  return [...serialised.matchAll(/"((?:[^"\\]|\\.)*)":/g)].map((m) => JSON.parse(`"${m[1]!}"`) as string);
}

describe("canonicalize: adapted source cases", () => {
  it("is independent of key insertion order and byte-stable", () => {
    const a = { b: 1, a: 2, nested: { y: [1, 2], x: "k" } };
    const b = { nested: { x: "k", y: [1, 2] }, a: 2, b: 1 };
    expect(canonicalize(a)).toBe(canonicalize(b));
    expect(hashCanonical(a)).toBe(hashCanonical(b));
    expect(canonicalize({ a: 1 })).toBe('{"a":1}');
  });

  it("keeps array order significant and handles undefined and non-finite numbers", () => {
    expect(hashCanonical([1, 2, 3])).not.toBe(hashCanonical([3, 2, 1]));
    expect(canonicalize({ a: undefined, b: 1 })).toBe('{"b":1}');
    expect(canonicalize(Number.POSITIVE_INFINITY)).toBe("null");
  });

  it("orders object keys by UTF-16 code unit (explicit expected order)", () => {
    const keys = ["Zebra", "apple", "10", "2", "_x", "Apple", "kilo", "\u4E00", "aa", "Z"];
    const obj: Record<string, number> = {};
    keys.forEach((k, i) => (obj[k] = i));
    expect(keyOrder(canonicalize(obj))).toEqual([...keys].sort(byCodeUnit));
    // Pinned independently of byCodeUnit; keys[7] is U+4E00, above every ASCII key.
    expect(keyOrder(canonicalize(obj))).toEqual(["10", "2", "Apple", "Z", "Zebra", "_x", "aa", "apple", "kilo", keys[7]]);
  });
});

describe("canonicalize: key order", () => {
  it("uses UTF-16 code-unit order where it differs from code-point order (astral vs U+FF01)", () => {
    const astral = "\u{1F600}"; // U+1F600, code units D83D DE00
    const fullwidth = "\uFF01"; // U+FF01
    // Code-point order puts U+FF01 first; code-unit order puts the astral character first.
    expect(astral.codePointAt(0)! > fullwidth.codePointAt(0)!).toBe(true);
    expect(byCodeUnit(astral, fullwidth)).toBeLessThan(0);
    const obj = { [fullwidth]: 1, [astral]: 2 };
    expect(keyOrder(canonicalize(obj))).toEqual([astral, fullwidth]);
    expect(keyOrder(canonicalize(obj))).toEqual([fullwidth, astral].sort(byCodeUnit));
  });

  it("matches the RFC 8785 section 3.2.3 key-sorting example", () => {
    const obj: Record<string, number> = {};
    ["\u20AC", "\r", "\uFB33", "1", "\u{1F600}", "\u0080", "\u00F6"].forEach((k, i) => (obj[k] = i));
    expect(keyOrder(canonicalize(obj))).toEqual(["\r", "1", "\u0080", "\u00F6", "\u20AC", "\u{1F600}", "\uFB33"]);
  });

  it("sorts integer-like keys as strings, not numerically", () => {
    // A plain object enumerates integer keys numerically; canonical order is code-unit order.
    expect(canonicalize({ b: 1, 10: 2, 2: 3 })).toBe('{"10":2,"2":3,"b":1}');
  });
});

describe("canonicalize: number formatting", () => {
  it("formats numbers as ECMAScript does (RFC 8785 examples)", () => {
    expect(canonicalize([1e30, 4.5, 0.002, 0.000001, 1e-7, 333333333.3333333])).toBe(
      "[1e+30,4.5,0.002,0.000001,1e-7,333333333.3333333]",
    );
  });

  it("renders -0 as 0 and NaN / -Infinity as null", () => {
    expect(canonicalize(-0)).toBe("0");
    expect(canonicalize([Number.NaN, Number.NEGATIVE_INFINITY])).toBe("[null,null]");
  });
});

describe("canonicalize: cycles (regression for defect P04-D01)", () => {
  it("throws a TypeError naming the path for a self-referencing object", () => {
    const a: Record<string, unknown> = { x: 1 };
    a.self = a;
    expect(() => canonicalize(a)).toThrow(TypeError);
    expect(() => canonicalize(a)).toThrow('canonicalize: circular reference at $["self"]');
  });

  it("throws a TypeError for a cyclic array and for an indirect cycle", () => {
    const arr: unknown[] = [1];
    arr.push(arr);
    expect(() => canonicalize(arr)).toThrow("circular reference at $[1]");
    const b: Record<string, unknown> = {};
    const c = { b };
    b.c = c;
    expect(() => canonicalize({ root: b })).toThrow('circular reference at $["root"]["c"]["b"]');
  });

  it("accepts shared acyclic references (a DAG) and serialises each occurrence in full", () => {
    const shared = { v: 1 };
    const dag = { a: shared, b: [shared, shared], c: { d: shared } };
    expect(canonicalize(dag)).toBe('{"a":{"v":1},"b":[{"v":1},{"v":1}],"c":{"d":{"v":1}}}');
  });

  it("is reusable after a cycle error (no state leaks between calls)", () => {
    const a: Record<string, unknown> = {};
    a.self = a;
    expect(() => canonicalize(a)).toThrow(TypeError);
    expect(canonicalize({ ok: true })).toBe('{"ok":true}');
  });
});

describe("canonicalize: JSON.stringify value model (regression for defect P04-D02)", () => {
  it("omits function- and symbol-valued properties, as JSON.stringify does", () => {
    expect(canonicalize({ a: 1, f: () => 1, s: Symbol("s") })).toBe('{"a":1}');
  });

  it("emits null for undefined, function and symbol array elements", () => {
    expect(canonicalize([undefined, () => 1, Symbol("s")])).toBe("[null,null,null]");
  });

  it("emits null for array holes (never an empty slot)", () => {
    // eslint-disable-next-line no-sparse-arrays -- the sparse array is the input under test
    const sparse = [1, , 3];
    expect(canonicalize(sparse)).toBe("[1,null,3]");
    expect(canonicalize(new Array(2))).toBe("[null,null]");
  });

  it("honours toJSON, so Dates serialise as ISO strings and distinct Dates hash differently", () => {
    expect(canonicalize({ at: new Date(0) })).toBe('{"at":"1970-01-01T00:00:00.000Z"}');
    expect(hashCanonical({ at: new Date(1) })).not.toBe(hashCanonical({ at: new Date(2) }));
  });

  it("passes the property key to toJSON and applies toJSON before sorting nested keys", () => {
    const seen: string[] = [];
    const value = {
      k: {
        toJSON(key: string) {
          seen.push(key);
          return { z: 1, a: 2 };
        },
      },
    };
    expect(canonicalize(value)).toBe('{"k":{"a":2,"z":1}}');
    expect(seen).toEqual(["k"]);
  });

  it("unwraps boxed primitives", () => {
    const boxedFalse = Object(false);
    expect(canonicalize([new Number(3), new String("x"), boxedFalse])).toBe('[3,"x",false]');
  });

  it("unwraps boxed primitives from another realm (internal-slot check, not instanceof)", () => {
    const foreign = runInNewContext("[new Number(5), new String('s'), new Boolean(true), Object(7n)]") as unknown[];
    expect(foreign[0] instanceof Number).toBe(false);
    expect(canonicalize(foreign.slice(0, 3))).toBe(JSON.stringify(foreign.slice(0, 3)));
    expect(canonicalize(foreign.slice(0, 3))).toBe('[5,"s",true]');
    expect(() => canonicalize(foreign[3])).toThrow(TypeError);
  });

  it("serialises an ordinary object that inherits from Number.prototype as an object, as JSON.stringify does", () => {
    const fake = Object.create(Number.prototype) as object;
    expect(JSON.stringify(fake)).toBe("{}");
    expect(canonicalize(fake)).toBe("{}");
  });

  it("calls valueOf on boxed numbers and strings, as JSON.stringify's ToNumber / ToString do", () => {
    const n = Object.assign(new Number(1), { valueOf: () => 2 });
    expect(canonicalize([n])).toBe(JSON.stringify([n]));
  });

  it("throws TypeError for BigInt, as JSON.stringify does", () => {
    expect(() => canonicalize(1n)).toThrow(TypeError);
    expect(() => canonicalize({ n: [1n] })).toThrow('BigInt at $["n"][0]');
  });

  describe("JSON.rawJSON values (rejected: their source text is not canonical)", () => {
    const rawJSON = (JSON as { rawJSON?: (text: string) => unknown }).rawJSON;

    it.skipIf(rawJSON === undefined)("throws TypeError for a JSON.rawJSON value, at any depth", () => {
      const raw = rawJSON!("1.0");
      expect(JSON.stringify({ a: raw })).toBe('{"a":1.0}');
      expect(() => canonicalize(raw)).toThrow(TypeError);
      expect(() => canonicalize({ a: [raw] })).toThrow('JSON.rawJSON value at $["a"][0]');
    });

    it.skipIf(rawJSON === undefined)("rejects a toJSON that returns JSON.rawJSON (the BigInt recipe)", () => {
      const big = { toJSON: () => rawJSON!("12345678901234567890") };
      expect(JSON.stringify({ n: big })).toBe('{"n":12345678901234567890}');
      expect(() => canonicalize({ n: big })).toThrow(TypeError);
    });

    it("still accepts a plain object with a rawJSON key", () => {
      expect(canonicalize({ rawJSON: "1" })).toBe('{"rawJSON":"1"}');
    });
  });

  it("propagates errors thrown by toJSON unchanged (not converted to TypeError)", () => {
    const boom = new RangeError("boom");
    expect(() =>
      canonicalize({
        toJSON() {
          throw boom;
        },
      }),
    ).toThrow(boom);
  });

  describe("toJSON on functions and classes (callable objects), as JSON.stringify does", () => {
    const fn = Object.assign(() => 1, { toJSON: (key: string) => `fn:${key}` });
    class WithStaticToJSON {
      readonly instanceField = 1;
      static toJSON(): { kind: string; b: number; a: number } {
        return { kind: "class", b: 2, a: 1 };
      }
    }

    it("honours toJSON on a top-level function", () => {
      expect(JSON.stringify(fn)).toBe('"fn:"');
      expect(canonicalize(fn)).toBe('"fn:"');
    });

    it("honours toJSON on a function-valued property, passing the key", () => {
      expect(JSON.stringify({ f: fn })).toBe('{"f":"fn:f"}');
      expect(canonicalize({ f: fn })).toBe('{"f":"fn:f"}');
    });

    it("honours toJSON on a function in an array, passing the index", () => {
      expect(JSON.stringify([fn])).toBe('["fn:0"]');
      expect(canonicalize([fn])).toBe('["fn:0"]');
    });

    it("honours a static toJSON on a class, at top level, as a property and in an array", () => {
      expect(canonicalize(WithStaticToJSON)).toBe('{"a":1,"b":2,"kind":"class"}');
      expect(canonicalize({ k: WithStaticToJSON })).toBe('{"k":{"a":1,"b":2,"kind":"class"}}');
      expect(canonicalize([WithStaticToJSON])).toBe('[{"a":1,"b":2,"kind":"class"}]');
      const value = { k: WithStaticToJSON, f: fn, list: [fn, WithStaticToJSON] };
      expect(canonicalize(value)).toBe(canonicalize(JSON.parse(JSON.stringify(value))));
    });

    it("still omits, nulls or rejects a function without toJSON", () => {
      expect(canonicalize({ a: 1, g: () => 2 })).toBe('{"a":1}');
      expect(canonicalize([() => 2])).toBe("[null]");
      expect(() => canonicalize(() => 2)).toThrow(TypeError);
    });
  });

  it("throws TypeError for a top-level value with no JSON representation", () => {
    expect(() => canonicalize(undefined)).toThrow(TypeError);
    expect(() => canonicalize(() => 1)).toThrow(TypeError);
    expect(() => canonicalize(Symbol("s"))).toThrow(TypeError);
  });

  it("ignores symbol keys and non-enumerable properties", () => {
    const obj = { a: 1, [Symbol("hidden")]: 2 };
    Object.defineProperty(obj, "b", { value: 3, enumerable: false });
    expect(canonicalize(obj)).toBe('{"a":1}');
  });

  it("serialises Map and Set as {} (documented limitation shared with JSON.stringify)", () => {
    expect(canonicalize({ m: new Map([["k", 1]]), s: new Set([1]) })).toBe('{"m":{},"s":{}}');
  });

  it("escapes lone surrogates, so they survive hashing distinctly", () => {
    expect(canonicalize("\uD800")).toBe('"\\ud800"');
    expect(hashCanonical("\uD800")).not.toBe(hashCanonical("\uD801"));
  });
});

describe("canonicalize: round-trip property", () => {
  /** Deterministic PRNG (mulberry32, a public-domain generator by Tommy Ettinger) so the generated cases are identical on every run. */
  function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function generate(rand: () => number, depth: number): unknown {
    const pick = Math.floor(rand() * (depth > 3 ? 9 : 12));
    switch (pick) {
      case 0:
        return null;
      case 1:
        return rand() < 0.5;
      case 2:
        return Math.floor(rand() * 2000) - 1000;
      case 3:
        return [Number.NaN, Number.POSITIVE_INFINITY, -0, 1e21, 5e-7, rand()][Math.floor(rand() * 6)];
      case 4:
        return ["", "a", "\u00E9", "\u{1F600}", "\uFF01", 'q"\\', "\n\t"][Math.floor(rand() * 7)];
      case 5:
        return undefined;
      case 6:
        return () => 0;
      case 7:
        return new Date(Math.floor(rand() * 1e12));
      case 8:
        return Symbol("s");
      case 9: {
        const length = Math.floor(rand() * 4);
        const arr: unknown[] = new Array<unknown>(length);
        for (let i = 0; i < length; i++) if (rand() < 0.8) arr[i] = generate(rand, depth + 1);
        return arr;
      }
      default: {
        const obj: Record<string, unknown> = {};
        const names = ["b", "a", "10", "2", "\u{1F600}", "\uFF01", "Z"];
        for (const name of names) if (rand() < 0.5) obj[name] = generate(rand, depth + 1);
        return obj;
      }
    }
  }

  it("canonicalize(v) === canonicalize(JSON.parse(JSON.stringify(v))) for generated values", () => {
    const rand = mulberry32(0x5eed);
    let checked = 0;
    for (let i = 0; i < 2000; i++) {
      const value = { root: generate(rand, 0) };
      const json = JSON.stringify(value);
      const expected = canonicalize(JSON.parse(json));
      expect(canonicalize(value)).toBe(expected);
      expect(JSON.parse(canonicalize(value))).toEqual(JSON.parse(json));
      checked++;
    }
    expect(checked).toBe(2000);
  });
});

describe("hashCanonical", () => {
  it("is the lowercase hex SHA-256 of the canonical string", () => {
    const value = { b: [1, "x"], a: null };
    const expected = createHash("sha256").update('{"a":null,"b":[1,"x"]}', "utf8").digest("hex");
    expect(HASH_ALGORITHM).toBe("sha256");
    expect(hashCanonical(value)).toBe(expected);
    expect(hashCanonical(value)).toMatch(/^[0-9a-f]{64}$/);
  });
});
