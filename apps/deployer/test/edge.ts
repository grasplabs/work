import type { Staff } from "@grasp-os/shared/deployer/access-token";
import type { Channel } from "@grasp-os/shared/deployer/channel-ids";
import { compareReleaseIds } from "@grasp-os/shared/release-id";
import { eq } from "drizzle-orm";

import { adminDatabase } from "../src/db/act.ts";
import { clients } from "../src/db/schema.ts";
import {
  pinClient,
  promoteRelease,
  setClientChannel,
  toEdge,
} from "../src/rollout/channels.ts";
import { channelReleases } from "../src/rollout/targets.ts";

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
 * Moves `channel` to `releaseId` as `staff` does from the page that shows
 * the channel's release now (`fromReleaseId`, read just before).
 */
export const promote = async (
  env: Env,
  staff: Staff,
  { channel, releaseId }: { channel: Channel; releaseId: string }
): Promise<void> => {
  const pointing = await channelReleases(adminDatabase(env.DB));
  await promoteRelease(env, staff, {
    channel,
    releaseId,
    fromReleaseId: pointing[channel],
  });
};

/** Client `clientId`'s channel and pin as a page shows them, read now. */
const shownOf = async (env: Env, clientId: string) => {
  const client = await adminDatabase(env.DB)
    .select({ channel: clients.channel, pinned: clients.pinnedReleaseId })
    .from(clients)
    .where(eq(clients.id, clientId))
    .get();
  return {
    fromChannel: client?.channel ?? "stable",
    fromPinnedReleaseId: client?.pinned ?? null,
  };
};

/** Pins `clientId` to `releaseId` (null: unpins it) as `staff` does from a page read just before. */
export const pin = async (
  env: Env,
  staff: Staff,
  { clientId, releaseId }: { clientId: string; releaseId: string | null }
): Promise<void> => {
  await pinClient(env, staff, {
    clientId,
    releaseId,
    ...(await shownOf(env, clientId)),
  });
};

/** Moves `clientId` to `channel` as `staff` does from a page read just before. */
export const moveTo = async (
  env: Env,
  staff: Staff,
  { clientId, channel }: { clientId: string; channel: Channel }
): Promise<void> => {
  await setClientChannel(env, staff, {
    clientId,
    channel,
    ...(await shownOf(env, clientId)),
  });
};
