import { compareReleaseIds } from "@grasp-os/shared/release-id";

import type { Staff } from "../src/access.ts";
import { adminDatabase } from "../src/db/act.ts";
import type { Channel } from "../src/rollout/channel-ids.ts";
import { promoteRelease, toEdge } from "../src/rollout/channels.ts";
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
