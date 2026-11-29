import { compareReleaseIds } from "@grasp-os/shared/release-id";

import { adminDatabase } from "../src/db/act.ts";
import {
  approvePromotion,
  pendingMoves,
  promoteRelease,
  toEdge,
} from "../src/rollout/channels.ts";
import { approver, staff } from "./hosting.ts";

/**
 * Takes Edge to the newest of `imported`, releases the admin has, as the
 * import does in the batch that saves each (`toEdge`): for a release a
 * test put in the database itself.
 */
export const releaseToEdge = async (
  env: Env,
  imported: readonly string[]
): Promise<void> => {
  const [newest] = imported.toSorted((a, b) => compareReleaseIds(b, a));
  if (newest === undefined) {
    return;
  }
  const db = adminDatabase(env.DB);
  await db.batch(toEdge(db, newest));
};

/**
 * The move of Stable that waits, as a staff member deciding it names it:
 * its rollout and release; a made-up one while none waits.
 */
export const stableRequest = async (
  env: Env
): Promise<{ channel: "stable"; rolloutId: string; releaseId: string }> => {
  const moves = await pendingMoves(adminDatabase(env.DB));
  const waiting = moves.get("stable");
  return {
    channel: "stable",
    rolloutId: waiting?.rolloutId ?? "none-waits",
    releaseId: waiting?.releaseId ?? "26.01.1",
  };
};

/**
 * Takes Stable to `releaseId` as two staff members do: `staff` asks, and
 * `approver` approves it.
 */
export const promoteToStable = async (
  env: Env,
  releaseId: string
): Promise<void> => {
  await promoteRelease(env, staff, { channel: "stable", releaseId });
  await approvePromotion(env, approver, await stableRequest(env));
};
