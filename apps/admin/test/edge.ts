import { compareReleaseIds } from "@grasp-os/shared/release-id";

import { adminDatabase } from "../src/db/act.ts";
import { subjectOf, waitingRequests } from "../src/rollout/approvals.ts";
import {
  approveRequest,
  pinClient,
  promoteRelease,
  setClientChannel,
  toEdge,
} from "../src/rollout/channels.ts";
import type { ChannelInput, PinInput } from "../src/rollout/channels.ts";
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
 * The request that waits for `subject` (`channel:stable`, `client:<id>`),
 * as a staff member deciding it names it; a made-up one while none waits.
 */
export const waitingRequest = async (
  env: Env,
  subject = "channel:stable"
): Promise<{ requestId: string; subject: string }> => {
  const waiting = await waitingRequests(adminDatabase(env.DB));
  const request = waiting.find(({ asked }) => subjectOf(asked) === subject);
  return { requestId: request?.id ?? "none-waits", subject };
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
  await approveRequest(env, approver, await waitingRequest(env));
};

/** Approves, as `approver`, the request that waits for `subject`, if one does. */
const approveIfWaiting = async (env: Env, subject: string): Promise<void> => {
  const waiting = await waitingRequest(env, subject);
  if (waiting.requestId !== "none-waits") {
    await approveRequest(env, approver, waiting);
  }
};

/**
 * Pins a client as staff do, two of them when it follows Stable: `staff`
 * asks, and `approver` approves (src/rollout/approvals.ts).
 */
export const pinAsTwo = async (env: Env, input: PinInput): Promise<void> => {
  await pinClient(env, staff, input);
  await approveIfWaiting(env, `client:${input.clientId}`);
};

/** Moves a client to a channel as staff do, two of them onto or off Stable. */
export const moveAsTwo = async (
  env: Env,
  input: ChannelInput
): Promise<void> => {
  await setClientChannel(env, staff, input);
  await approveIfWaiting(env, `client:${input.clientId}`);
};
