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
//   The repair drops what SES doesn't know of the platform's built-ins;
//   what of it App code may use is put back (`putBack`), the rest stays
//   gone. core's app-invocation-isolation.test.ts fails when the repair
//   drops anything else, so a person decides whether it comes back.
// - Load: the call runtime, the SDK, every package and the App's modules,
//   which may patch a built-in as they load (a polyfill,
//   `reflect-metadata`): it works, and is frozen with the rest.
// - Harden (`hardenBuiltIns`, once the run or inspection module's imports
//   have loaded): every built-in SES knows; every value the platform put
//   on the global (workerd's Web APIs, `Intl`, `console`, `crypto`, the
//   timers, what is newer than SES such as `DisposableStack`), as it was
//   before any App module loaded, and the objects one property away from
//   them (`crypto.subtle`); the iterators only a Web API's instance makes
//   (a `Headers`', a stream's) and `Intl.Segmenter`'s; `node:async_hooks`.
//   Not `globalThis` and the platform's classes of it, so the global stays
//   the App's to write, nor what a module put there or replaced there.
//
// What a module does as it loads can't keep any of that from freezing:
// everything the freezing uses is taken before any App module loads, and
// a stack-trace hook it installed doesn't run inside SES. A frozen object
// can't be changed, so a call that changes one fails with a TypeError
// ("Cannot add property sum, object is not extensible") and the next call
// finds it as it was. What crosses calls is release-runner.ts's to say.
// Assigning a method to an instance of a frozen built-in whose prototype
// SES doesn't tame for it (a generator's `return`, a promise's `then`, a
// Web API object's) fails too: SES tames a fixed table of its own, which
// no option extends, so such an instance takes a method of its own
// through `Object.defineProperty` (the guide says so).

// Reflect's functions, as this module loads.
const {
  apply,
  defineProperty,
  get,
  getOwnPropertyDescriptor,
  getPrototypeOf,
  ownKeys,
  set,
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

/** What `method` of `instance` answers, an iterator say, or undefined. */
const madeBy = (instance: unknown, method: PropertyKey): unknown => {
  const make: unknown = isObject(instance) ? get(instance, method) : undefined;
  return typeof make === "function" ? apply(make, instance, []) : undefined;
};

/** What the platform puts on the global, by name: read before any other module loads. */
const platformGlobals = globalScopes().flatMap((scope) => ownKeys(scope));

/** `value`'s prototype, if it is an object. */
const prototypeOf = (value: unknown): unknown =>
  isObject(value) ? getPrototypeOf(value) : undefined;

/** The iterators' prototype, `Iterator.prototype`. */
const iteratorPrototype = prototypeOf(prototypeOf([].values()));

/** The async generators' iterators' prototype, which only an instance reaches. */
const asyncIteratorPrototype = prototypeOf(
  prototypeOf(
    prototypeOf(
      (async function* asyncGenerator() {
        yield;
      })()
    )
  )
);

/**
 * What SES 2.3.0's repair drops of the platform's built-ins that App code
 * may use, put back before anything freezes: each holder by the global
 * that names it (`RegExp`, `Error`, which the repair replaces) or the
 * object, and the key. The rest it drops stays gone: V8's legacy
 * `RegExp` statics (`$1`…`$9`, `lastMatch`), which hold the last match of
 * whichever call ran a regular expression; `RegExp.prototype.compile`,
 * which changes a frozen regular expression's pattern; and
 * `Function.prototype`'s `caller` and `arguments`, which hand sloppy code
 * the function that called it.
 */
const putBack: [holder: unknown, key: PropertyKey][] = [
  ["RegExp", "escape"],
  ["Error", "isError"],
  [iteratorPrototype, "join"],
  [iteratorPrototype, "includes"],
  [iteratorPrototype, Symbol.dispose],
  [asyncIteratorPrototype, Symbol.asyncDispose],
];

/** The object `holder` names: a global's name, or the object itself. */
const holderOf = (holder: unknown): unknown =>
  typeof holder === "string" ? get(globalThis, holder) : holder;

const kept = putBack.map(([holder, key]) => {
  const owner = holderOf(holder);
  return [
    holder,
    key,
    isObject(owner) ? getOwnPropertyDescriptor(owner, key) : undefined,
  ] as const;
});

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

for (const [holder, key, descriptor] of kept) {
  const target = holderOf(holder);
  if (descriptor !== undefined && isObject(target) && !hasOwn(target, key)) {
    defineProperty(target, key, descriptor);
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

/** The `Error` every module sees, and its stack-trace hook as SES left it. */
const errors = Error;
const sesPrepareStackTrace: unknown = get(errors, "prepareStackTrace");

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
  // What only an instance reaches: the Web APIs' iterators, and the
  // segments `Intl.Segmenter` makes.
  const segments = madeBy(new Intl.Segmenter(), "segment");
  for (const made of [
    ...["entries", "keys", "values"].flatMap((method) =>
      [new Headers(), new URLSearchParams(), new FormData()].map((instance) =>
        madeBy(instance, method)
      )
    ),
    madeBy(new ReadableStream(), "values"),
    segments,
    madeBy(segments, Symbol.iterator),
  ]) {
    keep(prototypeOf(made));
  }
  frozen.push(...Object.values(asyncHooks));
  return () => {
    // SES reads an error's stack as it hardens: a hook a module put on
    // `Error.prepareStackTrace` as it loaded doesn't run there, so the
    // isolate starts in live as it did when sealed.
    const moduleHook: unknown = get(errors, "prepareStackTrace");
    set(errors, "prepareStackTrace", sesPrepareStackTrace);
    try {
      hardenIntrinsicsOnce();
    } finally {
      set(errors, "prepareStackTrace", moduleHook);
    }
    // By index, never an iterator a module could have patched as it loaded.
    // oxlint-disable-next-line typescript/prefer-for-of -- see above
    for (let index = 0; index < frozen.length; index += 1) {
      harden(frozen[index]);
    }
  };
};
