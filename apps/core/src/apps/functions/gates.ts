import { appErrors } from "@grasp-os/shared/apps";
import type { CodedError } from "@grasp-os/shared/errors";
import { functionErrors } from "@grasp-os/shared/functions";
import type { WriterRoles } from "@grasp-os/shared/stores";

import { hostError, trusted } from "./failures.ts";
import type { Invocation, Run } from "./invocation.ts";

// Whether a call may still go on (host.ts): its caller let in again, not
// cancelled, in time.

/**
 * The admission every protected step of a call runs, and the only one:
 * the call's start, each mutation's commit and each resource request all
 * call this, so what must hold before one of them (the release not
 * revoked, the caller's current roles, what admitted the caller) is the
 * invocation's `authorize` alone and can't differ between them. Its
 * refusal is the host's.
 */
export const admit = async (invocation: Invocation): Promise<WriterRoles> => {
  const roles = await trusted(invocation.authorize);
  return invocation.unrestricted === true
    ? { ...roles, unrestricted: true }
    : roles;
};

/**
 * Refuses, with `function.cancelled`, once `run`'s call is cancelled:
 * checked just before an effect (a mutation's commit, a resource request)
 * so a cancel that lands first stops it for certain.
 */
export const requireNotCancelled = (run: Run): void => {
  if (run.cancelled?.aborted === true) {
    throw hostError(functionErrors.create("function.cancelled"));
  }
};

/**
 * Refuses, once `run`'s call is cancelled or past its deadline, what an
 * action is about to send: asked again after the gate, which takes a while.
 */
export const requireGoing = (run: Run): void => {
  requireNotCancelled(run);
  if (Date.now() >= run.invocation.deadline) {
    throw hostError(functionErrors.create("function.deadline_exceeded"));
  }
};

/**
 * Why `invocation` refuses what core bound nothing for: a permission
 * someone has to give (`permission.unavailable`), or, in an App's preview
 * of its draft, the preview's own limit (`limit`), which no setting lifts:
 * a start or a message it never sends, or what it has no sample data for.
 */
export const unboundRefusal = (
  { preview }: Invocation,
  limit:
    | "app.preview_side_effect"
    | "app.preview_no_sample" = "app.preview_side_effect"
): CodedError =>
  preview === true
    ? appErrors.create(limit)
    : functionErrors.create("permission.unavailable");
