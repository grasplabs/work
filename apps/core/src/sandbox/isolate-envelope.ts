// What crosses the boundary of an isolate core runs untrusted code in, an
// App's functions (apps/functions/release-runner.ts) or a workflow run's
// (workflows/sealed-isolate.ts), crosses as data both ways: a call
// settles into `{ ok, value }` or `{ ok: false, error }`, and a failure
// core settled is rebuilt into an error on the isolate's side. One module
// does it for both, so both read an error the same way: its `code` and
// `details` only where they are its own, never what code planted on
// `Object.prototype`, which every object would show.
//
// Each main module imports it before any module of the App's or the
// workflow's, so the built-ins it keeps (`Error`, `Object.hasOwn`,
// `Object.defineProperty`, `String`) are the runtime's, whatever those
// modules put in their place as they load: in an App's isolate after the
// call module, which repairs them first (apps/functions/call-modules.ts). How
// each side reads the rest of an error, and how core bounds it, stays that
// side's own: an App's error is its caller's contract, a step's goes to the
// audit log. Everything in the isolate is untrusted, this module too: core
// checks all of it again.

/** The envelope's module, by its flat name. */
export const envelopeModule = "grasp-envelope.js";

/** The envelope module's source. */
export const envelopeSource = `const ErrorOf = Error;
const hasOwn = Object.hasOwn;
const defineProperty = Object.defineProperty;
const StringOf = String;

/** \`error\`'s \`key\`, only where it is its own. */
export const own = (error, key) =>
  typeof error === "object" && error !== null && hasOwn(error, key)
    ? error[key]
    : undefined;

/** Defines \`key\` directly on \`target\`, bypassing any setter on \`Object.prototype\`. */
export const setOwn = (target, key, value) => {
  defineProperty(target, key, {
    __proto__: null,
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
};

const noThen = { __proto__: null, value: undefined };

/**
 * Shields a plain RPC return object from \`Object.prototype.then\` while
 * keeping \`Object.prototype\` (which workerd RPC requires for serialization):
 * an own non-enumerable \`then: undefined\` shadows any prototype trap without
 * appearing in serialized keys.
 */
const nonThenable = (value) => {
  defineProperty(value, "then", noThen);
  return value;
};

/** Converts \`value\` to text with the runtime's \`String\`, falling back if conversion throws. */
export const textOf = (value, fallback = "") => {
  if (typeof value === "string") {
    return value;
  }
  try {
    return StringOf(value);
  } catch {
    return fallback;
  }
};

/** A settled call's value, or the failure it carries, rebuilt and thrown. */
export const rebuilt = (settled) => {
  if (settled.ok) {
    return settled.value;
  }
  const error = new ErrorOf(settled.error.message);
  setOwn(error, "name", settled.error.name);
  const code = own(settled.error, "code");
  if (code !== undefined) {
    setOwn(error, "code", code);
  }
  const details = own(settled.error, "details");
  if (details !== undefined) {
    setOwn(error, "details", details);
  }
  throw error;
};

/**
 * What settles a call into data: its value, or its failure as \`described\`
 * reads it. Guards \`described\` so a throwing getter or Proxy trap never
 * rejects across RPC, and shields the returned envelope from
 * \`Object.prototype.then\`.
 */
export const settler = (described) => async (run) => {
  try {
    return nonThenable({ ok: true, value: await run() });
  } catch (error) {
    try {
      return nonThenable({ ok: false, error: described(error) });
    } catch {
      return nonThenable({
        ok: false,
        error: { name: "Error", message: "" },
      });
    }
  }
};
`;
