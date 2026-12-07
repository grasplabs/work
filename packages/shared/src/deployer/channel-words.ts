import type { Channel } from "./channel-ids.ts";

/** A release channel, as the admin names it (apps/deployer/src/rollout/channels.ts). */
export const channelWords: Readonly<Record<Channel, string>> = {
  edge: "Edge",
  beta: "Beta",
  stable: "Stable",
};
