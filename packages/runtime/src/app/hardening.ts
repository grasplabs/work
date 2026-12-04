import * as asyncHooks from "node:async_hooks";

import type { Harden, HardenIntrinsics, RepairIntrinsics } from "ses";
import "ses/lockdown-shim.js";

// JavaScript's built-in objects in an App's server isolate, frozen once the
// App's modules have loaded, so that what one call does to them no later
// call finds: not App code that deep-merges a person's input
// (`{"__proto__": {…}}`, `{"constructor": {"prototype": {…}}}`), nor a
// package that patches one as it runs. Core's isolates load this module
// before any other (core's call-modules.ts), in the order Hardened
// JavaScript (Endo's SES) documents for code that extends built-ins
// before they freeze: repair, load, harden.
//
// - Repair, as this module loads, with the settings MetaMask runs SES
//   with: SES readies the built-ins to be frozen. Data whose keys a
//   built-in has too (`valueOf`, `constructor`) is assigned as before
//   (`overrideTaming: "severe"`, the override mistake), errors keep their
//   stacks, formatting stays locale-aware, and code a module compiles from
//   text as it loads (a template engine's) runs as on the platform
//   (`evalTaming: "unsafe-eval"`: workerd refuses it in a call anyway).
//   What the repair drops that the platform had is put back, so App code
//   sees the platform's built-ins, the newest included, but for what stays
//   removed on purpose (`removedOnPurpose`).
// - Load: the call runtime, the SDK, every package and the App's modules,
//   which may patch a built-in as they load (a polyfill,
//   `reflect-metadata`): it works, and is frozen with the rest.
// - Harden (`hardenBuiltIns`, once the run or inspection module's imports
//   have loaded): every built-in SES knows; every value the platform put
//   on the global (workerd's Web APIs, `Intl`, `console`, `crypto`, what
//   is newer than SES such as `DisposableStack`), as it was before any App
//   module loaded, and the objects one property away from them
//   (`crypto.subtle`); the Web APIs' iterators; `node:async_hooks`. Not
//   `globalThis` and the platform's classes of it, so the global stays the
//   App's to write, nor what a module put there or replaced there.
//
// What a module does as it loads can't keep any of that from freezing:
// everything the freezing uses is taken before any App module loads. A
// frozen object can't be thawed, so a call that changes one fails with a
// TypeError ("Cannot add property sum, object is not extensible") and the
// next call finds it as it was. What crosses calls is release-runner.ts's
// to say. Assigning a method to an instance of a frozen built-in whose
// prototype SES doesn't tame for it (a generator's `return`, a promise's
// `then`, a Web API object's) fails too: SES tames a fixed table of its
// own, which no option extends, so such an instance takes a method of its
// own through `Object.defineProperty` (the guide says so).

// Reflect's and Object's functions, as this module loads.
const {
  defineProperty,
  get,
  getOwnPropertyDescriptor,
  getPrototypeOf,
  ownKeys,
  setPrototypeOf,
} = Reflect;
const { hasOwn } = Object;

/** Whether `value` is an object or a function: what has properties of its own. */
const isObject = (value: unknown): value is object =>
  (typeof value === "object" && value !== null) || typeof value === "function";

/** `globalThis` and the prototypes it inherits from, `Object.prototype` aside. */
const globalScopes = (): object[] => {
  const scopes: object[] = [];
  for (
    let scope: object | null = globalThis;
    scope !== null && scope !== Object.prototype;
    scope = getPrototypeOf(scope)
  ) {
    scopes.push(scope);
  }
  return scopes;
};

/** The value of each of `names` on `owner`, as it is now. */
const valuesOf = (owner: object, names: readonly PropertyKey[]): unknown[] =>
  names.map((name): unknown => get(owner, name));

/** Every object `roots` reach through properties and prototypes, each with its own properties. */
const reachable = (
  roots: readonly unknown[]
): Map<object, [PropertyKey, PropertyDescriptor | undefined][]> => {
  const found = new Map<
    object,
    [PropertyKey, PropertyDescriptor | undefined][]
  >();
  const queue = [...roots];
  for (const value of queue) {
    if (isObject(value) && value !== globalThis && !found.has(value)) {
      const properties = ownKeys(value).map(
        (key): [PropertyKey, PropertyDescriptor | undefined] => [
          key,
          getOwnPropertyDescriptor(value, key),
        ]
      );
      found.set(value, properties);
      queue.push(getPrototypeOf(value));
      for (const [, descriptor] of properties) {
        // An accessor's functions are objects too, never called here.
        queue.push(
          descriptor?.value,
          // oxlint-disable-next-line typescript/unbound-method -- see above
          descriptor?.get,
          // oxlint-disable-next-line typescript/unbound-method -- see above
          descriptor?.set
        );
      }
    }
  }
  return found;
};

/**
 * What the repair removes and stays removed, a fixed set that never
 * grows: V8's legacy statics of `RegExp` (`$1`…`$9`, `lastMatch` and the
 * rest), which hold the last match of whichever call ran a regular
 * expression last, and `Function.prototype`'s `caller` and `arguments`,
 * which hand sloppy code the function that called it and throw for any
 * other.
 */
const removedOnPurpose = (holder: object, key: PropertyKey): boolean =>
  (holder === RegExp &&
    typeof key === "string" &&
    /^(?:\$.|input|lastMatch|lastParen|leftContext|rightContext)$/u.test(
      key
    )) ||
  (holder === Function.prototype && (key === "caller" || key === "arguments"));

/** What the platform puts on the global, by name: read before any other module loads. */
const platformGlobals = globalScopes().flatMap((scope) => ownKeys(scope));

const platformValues = valuesOf(globalThis, platformGlobals);

// The built-ins as the platform has them, before the repair: the globals'
// and what only an instance reaches (generators', iterators').
const platform = reachable([
  ...platformValues,
  (function* generator() {
    yield;
  })(),
  (async function* asyncGenerator() {
    yield;
  })(),
  [].values(),
  new Map().values(),
  new Set().values(),
  ""[Symbol.iterator](),
  "".matchAll(/x/gu),
]);

/** The platform's own `Error`, which SES hides as it repairs. */
const platformError = Error;

declare const repairIntrinsics: RepairIntrinsics;
declare const hardenIntrinsics: HardenIntrinsics;

repairIntrinsics({
  overrideTaming: "severe",
  errorTaming: "unsafe",
  evalTaming: "unsafe-eval",
  stackFiltering: "verbose",
  localeTaming: "unsafe",
  consoleTaming: "unsafe",
  reporting: "none",
});

/** Puts back on `target` each of `properties` it lost, but what stays removed. */
const restore = (
  target: object,
  properties: readonly [PropertyKey, PropertyDescriptor | undefined][]
): void => {
  for (const [key, descriptor] of properties) {
    if (
      descriptor !== undefined &&
      !hasOwn(target, key) &&
      !removedOnPurpose(target, key)
    ) {
      defineProperty(target, key, descriptor);
    }
  }
};

// What the repair dropped, put back before anything freezes: from an
// object it kept, and from a global it replaced (`RegExp`, `Error`) onto
// the one that replaced it.
for (const [holder, properties] of platform) {
  restore(holder, properties);
}
for (const [index, name] of platformGlobals.entries()) {
  const was = platformValues[index];
  const now: unknown = get(globalThis, name);
  if (isObject(was) && isObject(now) && was !== now) {
    restore(now, platform.get(was) ?? []);
  }
}

// The error classes SES doesn't know (ES2026's `SuppressedError`,
// WebAssembly's) still inherit the platform's own `Error`: given the one
// SES gives those it knows (`TypeError`'s), as it does, so freezing them
// doesn't freeze the platform's, whose stack-trace settings SES keeps
// assignable.
const sharedError = getPrototypeOf(TypeError);
for (const value of [
  ...valuesOf(globalThis, platformGlobals),
  ...valuesOf(WebAssembly, ownKeys(WebAssembly)),
]) {
  if (typeof value === "function" && getPrototypeOf(value) === platformError) {
    setPrototypeOf(value, sharedError);
  }
}

/** SES's own, taken as it repaired: no module that loads later can replace them. */
const hardenIntrinsicsOnce = hardenIntrinsics;
const sesHarden: unknown = get(Object, Symbol.for("harden"));
const isHarden = (value: unknown): value is Harden =>
  typeof value === "function";
if (!isHarden(sesHarden)) {
  throw new Error("Hardened JavaScript installed no harden.");
}
const harden = sesHarden;

/**
 * What freezes the built-ins (see the header), taken now: call it once
 * the call runtime has put its own in place, before any App module
 * loads. Its answer, called once every module has loaded and before any
 * call runs, freezes them.
 */
export const builtInsHardener = (): (() => void) => {
  const scopes = globalScopes();
  const frozen: unknown[] = [];
  // Neither the global nor the platform's classes of it.
  const keep = (value: unknown): void => {
    const instances: unknown =
      typeof value === "function" ? get(value, "prototype") : undefined;
    if (!scopes.some((scope) => scope === value || scope === instances)) {
      frozen.push(value);
    }
  };
  for (const value of valuesOf(globalThis, platformGlobals)) {
    keep(value);
    // A singleton's own objects (`crypto.subtle`), through its getters.
    if (
      typeof value === "object" &&
      value !== null &&
      !scopes.includes(value)
    ) {
      for (
        let holder: object | null = value;
        holder !== null && holder !== Object.prototype;
        holder = getPrototypeOf(holder)
      ) {
        for (const key of ownKeys(holder)) {
          try {
            keep(get(value, key));
          } catch {
            // A getter that refuses here gives nothing to freeze.
          }
        }
      }
    }
  }
  // What only a Web API's instance reaches: its iterators.
  frozen.push(
    getPrototypeOf(new Headers().entries()),
    getPrototypeOf(new URLSearchParams().entries()),
    getPrototypeOf(new FormData().entries()),
    ...Object.values(asyncHooks)
  );
  return () => {
    hardenIntrinsicsOnce();
    // By index, never an iterator a module could have patched as it loaded.
    // oxlint-disable-next-line typescript/prefer-for-of -- see above
    for (let index = 0; index < frozen.length; index += 1) {
      harden(frozen[index]);
    }
  };
};
