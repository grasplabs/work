import { describe, expect, it } from "vite-plus/test";

import {
  canonicalJson,
  deepFreeze,
  definedFields,
  isRecord,
  valueAtPointer,
} from "../src/json.ts";
import type { Json } from "../src/json.ts";

/** `canonicalJson` of what untyped data can hold, past the `Json` type. */
const untyped = (value: unknown): unknown =>
  Reflect.apply(canonicalJson, undefined, [value]);

const callOn = (
  target: object,
  method: string,
  ...args: readonly unknown[]
): string => {
  const fn: unknown = Reflect.get(target, method);
  if (typeof fn !== "function") {
    return "missing";
  }
  try {
    Reflect.apply(fn, target, args);
    return "mutated";
  } catch (error) {
    return error instanceof TypeError ? "frozen" : "other";
  }
};

describe("canonical JSON", () => {
  it("gives the same text whatever order the keys were written in", () => {
    expect(
      canonicalJson({ b: 1, a: { d: [2, { f: 3, e: 4 }], c: null } })
    ).toBe(canonicalJson({ a: { c: null, d: [2, { e: 4, f: 3 }] }, b: 1 }));
  });

  it("sorts keys, drops undefined members and adds no whitespace", () => {
    expect(
      canonicalJson({ b: "x", a: [true, "é\n"], skipped: undefined, "": 0 })
    ).toBe('{"":0,"a":[true,"é\\n"],"b":"x"}');
  });

  it("orders keys by UTF-16 code unit, not by locale", () => {
    expect(canonicalJson({ é: 1, z: 2, a: 3, B: 4 })).toBe(
      '{"B":4,"a":3,"z":2,"é":1}'
    );
  });

  it("keeps array order, which carries meaning", () => {
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
  });

  it("refuses numbers JSON can't represent", () => {
    expect(() => canonicalJson({ amount: Number.NaN })).toThrow(TypeError);
  });

  it("refuses an array entry JSON can't write, never making text that isn't JSON", () => {
    expect(() => untyped([undefined, undefined])).toThrow(TypeError);
    expect(() => untyped({ items: [() => 1] })).toThrow(TypeError);
  });
});

describe("JSON Pointers", () => {
  // RFC 6901, section 5's document and pointers.
  const document = {
    foo: ["bar", "baz"],
    "": 0,
    "a/b": 1,
    "c%d": 2,
    "e^f": 3,
    "g|h": 4,
    "i\\j": 5,
    'k"l': 6,
    " ": 7,
    "m~n": 8,
  };

  it("resolves the RFC's examples", () => {
    expect(
      [
        "",
        "/foo",
        "/foo/0",
        "/",
        "/a~1b",
        "/c%d",
        "/e^f",
        "/g|h",
        "/i\\j",
        '/k"l',
        "/ ",
        "/m~0n",
      ].map((pointer) => valueAtPointer(document, pointer))
    ).toStrictEqual([
      document,
      ["bar", "baz"],
      "bar",
      0,
      1,
      2,
      3,
      4,
      5,
      6,
      7,
      8,
    ]);
  });

  it("finds nothing where the document has nothing, nor for what isn't a pointer", () => {
    const pointers = [
      "/foo/2",
      "/foo/01",
      "/foo/-",
      "/missing/deeper",
      "/foo/0/x",
      "foo",
      "/~2",
      "/a~",
      "{{ secrets }}",
      "/constructor",
      "/__proto__",
    ];
    expect(
      pointers.filter(
        (pointer) => valueAtPointer(document, pointer) !== undefined
      )
    ).toStrictEqual([]);
  });
});

describe("JSON records", () => {
  it("tells an object from an array and null, and keeps only the keys JSON keeps", () => {
    const record: Json = { kept: 1, missing: undefined, empty: null };
    expect({
      record: isRecord(record),
      list: isRecord([1]),
      none: isRecord(null),
      defined: isRecord(record) ? definedFields(record) : undefined,
    }).toStrictEqual({
      record: true,
      list: false,
      none: false,
      defined: { kept: 1, empty: null },
    });
  });
});

describe(deepFreeze, () => {
  it("freezes Maps, Sets, and their nested entries, blocking mutators including getOrInsert*", () => {
    const key = { k: 1 };
    const value = { v: 1 };
    const member = { m: 1 };
    const map = deepFreeze(new Map([[key, value]]));
    const set = deepFreeze(new Set([member]));

    expect({
      mapSet: callOn(map, "set", { k: 2 }, { v: 2 }),
      mapDelete: callOn(map, "delete", key),
      mapClear: callOn(map, "clear"),
      mapGetOrInsert: callOn(map, "getOrInsert", { k: 2 }, { v: 2 }),
      mapGetOrInsertComputed: callOn(
        map,
        "getOrInsertComputed",
        { k: 2 },
        () => ({ v: 2 })
      ),
      setAdd: callOn(set, "add", { m: 2 }),
      setDelete: callOn(set, "delete", member),
      setClear: callOn(set, "clear"),
      keyFrozen: Object.isFrozen(key),
      valueFrozen: Object.isFrozen(value),
      memberFrozen: Object.isFrozen(member),
      mapSize: map.size,
      setSize: set.size,
    }).toStrictEqual({
      mapSet: "frozen",
      mapDelete: "frozen",
      mapClear: "frozen",
      mapGetOrInsert: "frozen",
      mapGetOrInsertComputed: "frozen",
      setAdd: "frozen",
      setDelete: "frozen",
      setClear: "frozen",
      keyFrozen: true,
      valueFrozen: true,
      memberFrozen: true,
      mapSize: 1,
      setSize: 1,
    });
  });

  it("handles already-frozen Maps and Sets without throwing while freezing their nested entries", () => {
    const mapEntry = { nested: 1 };
    const setEntry = { nested: 2 };
    const frozenMap = Object.freeze(new Map([["a", mapEntry]]));
    const frozenSet = Object.freeze(new Set([setEntry]));

    expect(() => deepFreeze(frozenMap)).not.toThrow();
    expect(() => deepFreeze(frozenSet)).not.toThrow();
    // Repeated deepFreeze on a previously deep-frozen collection is idempotent.
    const twice = deepFreeze(new Map([["b", { nested: 3 }]]));
    expect(() => deepFreeze(twice)).not.toThrow();
    expect({
      mapEntryFrozen: Object.isFrozen(mapEntry),
      setEntryFrozen: Object.isFrozen(setEntry),
    }).toStrictEqual({
      mapEntryFrozen: true,
      setEntryFrozen: true,
    });
  });
});
