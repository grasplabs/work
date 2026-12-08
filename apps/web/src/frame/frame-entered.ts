import type { AiProvidersListing } from "@grasp-os/shared/ai-providers";
import type { OfferedModels } from "@grasp-os/shared/models";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import { chatListFollowed } from "../chat/chat-list.ts";
import { readModels } from "../chat/global-chat.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { hasNotLoaded } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { providersOf } from "./ai-key-banner.tsx";
import { organizationNameOf } from "./organization-name.tsx";

// What the app's frame shows of core's from its first paint, awaited by
// the loader of each route that draws the frame (routes/_shell.tsx,
// routes/decisions.$decision.tsx) beside the page's own reads, so the
// sidebar's chats, the organization's name, the AI providers' banner and
// the chat's models come in the one fade from the empty frame (styles.css)
// and none pops in after it. Read once per person on the tab's connection
// and kept, as a loader ensures an external cache holds its data (TanStack
// Router's external data loading): every later load (an `invalidate`, a
// link read ahead, the frame entered again) gets the same at once. From
// then on each part keeps itself current, from when this was read (`at`).
// Only the chats' first page is waited for on every load: at once while
// the tab follows them. Not the Inbox's dot: its read is up to three round
// trips one after another (inbox/read-waiting.ts), which held the frame
// twice as long on a slow connection.

/** What the frame shows of core's from its first paint, and when it was read. */
export interface FrameEntered {
  /** The AI providers, for the banner (an admin's); none for anyone else. */
  providers: Loaded<AiProvidersListing> | undefined;
  /** The organization's name; none when it has none or core couldn't say. */
  organization: string | undefined;
  /** The models a question may name, for the chat (chat/global-chat.tsx). */
  models: Loaded<OfferedModels>;
  at: number;
}

/** What was read on each connection, for whom. */
const kept = new WeakMap<
  CoreConnection,
  { userId: string; read: Promise<FrameEntered> }
>();

const readFrameEntered = async (
  core: CoreConnection,
  identity: Identity
): Promise<FrameEntered> => {
  const at = Date.now();
  const [providers, organization, models] = await Promise.all([
    isAdmin(identity.role) ? providersOf(core)() : undefined,
    organizationNameOf(core),
    readModels(core),
  ]);
  return { providers, organization, models, at };
};

/**
 * What the frame shows for `identity` from its first paint, read once and
 * then kept; with the first page of their chats in.
 */
export const frameEntered = async (
  core: CoreConnection,
  identity: Identity
): Promise<FrameEntered> => {
  let ours = kept.get(core);
  if (ours?.userId !== identity.userId) {
    ours = { userId: identity.userId, read: readFrameEntered(core, identity) };
    kept.set(core, ours);
  }
  const [entered] = await Promise.all([ours.read, chatListFollowed(core)]);
  // One that didn't load is read again by the next load, not kept.
  if (hasNotLoaded(entered) && kept.get(core) === ours) {
    kept.delete(core);
  }
  return entered;
};
