import { describe, expect, it } from "vite-plus/test";

import { deepFreeze } from "../src/json.ts";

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
