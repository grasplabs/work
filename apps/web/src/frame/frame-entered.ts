import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import { chatListFollowed } from "../chat/list/chat-list.ts";
import { backdropRead } from "../chat/own-backdrop.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { providersRead } from "./ai-key-banner.tsx";
import { organizationRead } from "./organization-name.tsx";

// What the app's frame shows of core's from its first paint, awaited by
// the loader of each route that draws the frame (routes/_shell.tsx,
// routes/decisions.$decision.tsx) beside the page's own reads, so the
// sidebar's chats, the organization's name, the AI providers' banner and
// the person's chat background (chat/own-backdrop.ts) come in the one
// fade from the empty frame (styles.css), and none pops
// in after it. Each is kept where every part that shows it reads it
// (frame/frame-read.ts, chat/list/chat-list.ts): a loader reads only what isn't
// kept, or is old or didn't load, so a later load waits for nothing. Not
// the Inbox's dot: its read is up to three round trips one after another
// (home/read-waiting.ts), which held the frame twice as long on a slow
// connection.

/** Reads what the frame shows for `identity` from its first paint, unless kept. */
export const frameReadsIn = async (
  core: CoreConnection,
  identity: Identity
): Promise<void> => {
  await Promise.all([
    organizationRead(core),
    isAdmin(identity.role) ? providersRead(core) : undefined,
    chatListFollowed(core),
    backdropRead(core),
  ]);
};
