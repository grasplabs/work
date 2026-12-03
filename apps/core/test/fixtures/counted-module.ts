/**
 * A module module-loads.test.ts imports from two objects at once, under a
 * new URL each time: each evaluation of it counts itself.
 */
const key = Symbol.for("grasp.counted-module-evaluations");
const counted: unknown = Reflect.get(globalThis, key);
Reflect.set(globalThis, key, (typeof counted === "number" ? counted : 0) + 1);

/** One per evaluation. */
export const evaluation = crypto.randomUUID();
