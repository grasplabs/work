import * as asyncHooks from "node:async_hooks";

import type { Harden, HardenIntrinsics, RepairIntrinsics } from "ses";
import "ses/lockdown-shim.js";

// JavaScript's built-in objects in an App's server isolate, frozen once the
// App's modules have loaded, so nothing a call does changes them for a
// later call: not App code that deep-merges a person's input
// (`{"__proto__": {…}}`, `{"constructor": {"prototype": {…}}}`), nor a
// package that patches one as it runs. Core's isolates load this module
// before any other (core's call-modules.ts), in the order Hardened
// JavaScript (Endo's SES) documents for code that extends built-ins
// before they freeze: repair, load, harden.
//
// - Repair, as this module loads, with the settings MetaMask runs SES
//   with: SES readies the built-ins to be frozen, replacing `Error` and
//   `RegExp` with constructors that lack V8's legacy statics (so no call
//   reads what another's regular expression matched). Freezing changes
//   nothing else of how App code runs: data whose keys a built-in has too
//   (`valueOf`, `constructor`) is assigned as before (`overrideTaming:
//   "severe"`, the override mistake), errors keep their stacks, and
//   formatting stays locale-aware.
// - Load: the call runtime, the SDK, every package and the App's modules,
//   which may patch a built-in as they load (a polyfill,
//   `reflect-metadata`): it works, and is frozen with the rest.
// - Harden (`hardenBuiltIns`, once the run or inspection module's imports
//   have loaded): every built-in SES knows, every value the platform put
//   on the global before any module loaded (workerd's Web APIs, `Intl`,
//   `console`, `crypto`, and what is newer than SES, `DisposableStack`
//   say), and `node:async_hooks`. Not what a module put on the global
//   since (a library's singleton), nor `globalThis` and the platform's
//   classes of it, so the global stays the App's to write.
//
// From then on, a call that changes a built-in fails with a TypeError
// ("Cannot add property sum, object is not extensible") and the next call
// finds it as it was: a frozen object can't be thawed, so no input turns
// this off. What still crosses calls is the App's own: its module state,
// its classes (the SDK's sealed with it too), what it writes to
// `globalThis`; and stack traces' settings, which SES keeps assignable for
// the packages that read stack frames (`Error.prepareStackTrace`, a
// function, and `Error.stackTraceLimit`, a number).

/**
 * The statics newer than SES (ES2025's `RegExp.escape`, ES2026's
 * `Error.isError`), which its repair drops with the constructors it
 * replaces: put back on them before they freeze.
 */
const newerStatics = [
  ["RegExp", "escape"],
  ["Error", "isError"],
] as const;

/** `globalThis` and the prototypes it inherits from, `Object.prototype` aside. */
const globalScopes = (): object[] => {
  const scopes: object[] = [];
  for (
    let scope: object | null = globalThis;
    scope !== null && scope !== Object.prototype;
    scope = Reflect.getPrototypeOf(scope)
  ) {
    scopes.push(scope);
  }
  return scopes;
};

/** What the platform puts on the global, by name: read before any other module loads. */
const platformGlobals = new Set(globalScopes().flatMap(Reflect.ownKeys));

/** The value of every name in `names` on `owner`, as it is now. */
const valuesOf = (owner: object, names: Iterable<PropertyKey>): unknown[] =>
  Array.from(names, (name): unknown => Reflect.get(owner, name));

/** The platform's own `Error`, which SES hides as it repairs. */
const platformError = Error;

const newer = newerStatics.map(
  ([owner, name]) =>
    [
      owner,
      name,
      Reflect.getOwnPropertyDescriptor(globalThis[owner], name),
    ] as const
);

declare const repairIntrinsics: RepairIntrinsics;
declare const hardenIntrinsics: HardenIntrinsics;
declare const harden: Harden;

repairIntrinsics({
  overrideTaming: "severe",
  errorTaming: "unsafe",
  stackFiltering: "verbose",
  localeTaming: "unsafe",
  consoleTaming: "unsafe",
  reporting: "none",
});

for (const [owner, name, descriptor] of newer) {
  if (descriptor !== undefined) {
    Reflect.defineProperty(globalThis[owner], name, descriptor);
  }
}

// The error classes SES doesn't know (ES2026's `SuppressedError`,
// WebAssembly's) still inherit the platform's own `Error`: given the one
// SES gives those it knows (`TypeError`'s), as it does, so freezing them
// doesn't freeze the platform's, whose stack-trace settings SES keeps
// assignable.
const sharedError = Reflect.getPrototypeOf(TypeError);
for (const value of [
  ...valuesOf(globalThis, platformGlobals),
  ...valuesOf(WebAssembly, Reflect.ownKeys(WebAssembly)),
]) {
  if (
    typeof value === "function" &&
    Reflect.getPrototypeOf(value) === platformError
  ) {
    Reflect.setPrototypeOf(value, sharedError);
  }
}

/** SES's own, taken as it repaired: no module that loads later can replace it. */
const hardenIntrinsicsOnce = hardenIntrinsics;

/**
 * Freezes the built-ins (see the header): once, after every module of the
 * App has loaded and before any call runs.
 */
export const hardenBuiltIns = (): void => {
  hardenIntrinsicsOnce();
  const scopes = globalScopes();
  for (const value of valuesOf(globalThis, platformGlobals)) {
    const instances: unknown =
      typeof value === "function" ? Reflect.get(value, "prototype") : undefined;
    if (!scopes.some((scope) => scope === value || scope === instances)) {
      harden(value);
    }
  }
  for (const value of Object.values(asyncHooks)) {
    harden(value);
  }
};
