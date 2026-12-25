import { stillAnswers, stillTakes } from "../common/descriptor-change.ts";
import type { FunctionManifest } from "./app-types.ts";

// Whether a server function a caller is bound to still serves that
// caller as another version declares it: what an App's publish checks of
// each function a workflow calls (core's app-function-bindings.ts). Its
// arguments and its answer are held to the rule every callee is
// (common/descriptor-change.ts): `after` must take every argument
// `before` took and answer what `before` did. What can't be proved is a
// break.

/** Why `after` no longer serves a caller of `before`; undefined when it does. */
export const functionBreak = (
  before: FunctionManifest,
  after: FunctionManifest
): string | undefined => {
  if (after.visibility !== "public") {
    return "is internal now";
  }
  if (after.kind !== before.kind) {
    return `is a ${after.kind} now, not a ${before.kind}`;
  }
  if (!stillTakes(before.args, after.args)) {
    return "no longer takes the arguments it took";
  }
  // A function that declared no `returns` promised nothing to read back.
  if (
    before.returns !== null &&
    (after.returns === null || !stillAnswers(before.returns, after.returns))
  ) {
    return "may answer what it didn't before";
  }
  return undefined;
};
