/**
 * A change to what Stable's organizations run, as staff choose it: Stable moved
 * to a release, an organization on Stable pinned or unpinned, or an
 * organization moved onto or off Stable. The confirmation dialog shows each
 * first (apps/admin/src/admin/change-dialog.tsx), from its preview
 * (apps/deployer/src/rollout/change-preview.ts); then it's made, audited and
 * alerted in one batch (apps/deployer/src/rollout/channels.ts). Plain data, for
 * the pages and the server alike.
 */
import { z } from "zod";

import { releaseIdSchema } from "../release-id.ts";
import { channelIds } from "./channel-ids.ts";

export const changeSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("channel.promote"),
    channel: z.enum(channelIds),
    releaseId: releaseIdSchema,
  }),
  z.object({
    action: z.literal("client.pin"),
    clientId: z.string().min(1),
    /** The release to pin it to; null to unpin it. */
    releaseId: releaseIdSchema.nullable(),
  }),
  z.object({
    action: z.literal("client.channel"),
    clientId: z.string().min(1),
    channel: z.enum(channelIds),
  }),
]);
export type Change = z.infer<typeof changeSchema>;
