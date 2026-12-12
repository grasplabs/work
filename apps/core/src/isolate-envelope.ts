// What crosses the boundary of an isolate core runs untrusted code in, an
// App's functions (release-runner.ts) or a workflow run's
// (workflows/sealed-isolate.ts), crosses as data both ways: a call
// settles into `{ ok, value }` or `{ ok: false, error }`, and a failure
// core settled is rebuilt into an error on the isolate's side. One module
// does it for both, so both read an error the same way: its `code` and
// `details` only where they are its own, never what code planted on
// `Object.prototype`, which every object would show.
//
// Each main module imports it before any module of the App's or the
// workflow's, so the built-ins it keeps (`Error`, `Object.hasOwn`) are
// the runtime's, whatever those modules put in their place as they load:
// in an App's isolate after the call module, which repairs them first
// (call-modules.ts). How each side reads the rest of an error, and how
// core bounds it, stays that side's own: an App's error is its caller's
// contract, a step's goes to the audit log. Everything in the isolate is
// untrusted, this module too: core checks all of it again.

/** The envelope's module, by its flat name. */
export const envelopeModule = "grasp-envelope.js";

/** The envelope module's source. */
export const envelopeSource = `const ErrorOf = Error;
const hasOwn = Object.hasOwn;

/** \`error\`'s \`key\`, only where it is its own. */
export const own = (error, key) =>
  typeof error === "object" && error !== null && hasOwn(error, key)
    ? error[key]
    : undefined;

/** A settled call's value, or the failure it carries, rebuilt and thrown. */
export const rebuilt = (settled) => {
  if (settled.ok) {
    return settled.value;
  }
  const error = new ErrorOf(settled.error.message);
  error.name = settled.error.name;
  const code = own(settled.error, "code");
  if (code !== undefined) {
    error.code = code;
  }
  const details = own(settled.error, "details");
  if (details !== undefined) {
    error.details = details;
  }
  throw error;
};

/** What settles a call into data: its value, or its failure as \`described\` reads it. */
export const settler = (described) => async (run) => {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    return { ok: false, error: described(error) };
  }
};
`;
