import type { AiProvidersListing } from "@grasp-os/shared/ai-providers";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";

import { chatListFollowed } from "../chat/chat-list.ts";
import type { CoreConnection } from "../core-connection.ts";
import type { Loaded } from "../load-from-core.tsx";
import { providersOf } from "./ai-key-banner.tsx";
import { organizationNameOf } from "./organization-name.tsx";

// What the app's frame shows of core's from its first paint, read as it
// is entered: by the shell's loader (routes/_shell.tsx) and a decision's
// page (routes/decisions.$decision.tsx), beside the page's own reads, and
// waited for. So the sidebar's chats, the organization's name and the AI
// providers' banner come with the page, in the one fade from the empty
// frame (styles.css), and none pops in after it: each is one round trip,
// beside the page's own. Each is read once here: after that each keeps
// itself current as it did (the chats as core pushes them, the banner
// read again), and none is read again at once as the frame mounts. Not
// what waits on the person (the Inbox's dot): its read takes up to three
// round trips one after another (inbox/read-waiting.ts), and waiting for
// it held the frame twice as long on a slow connection; it comes as read.

/** What the frame shows of core's from its first paint. */
export interface FrameEntered {
  /** The AI providers, for the banner (an admin's); none for anyone else. */
  providers: Loaded<AiProvidersListing> | undefined;
  /** The organization's name; none when it has none or core couldn't say. */
  organization: string | undefined;
}

/**
 * Reads what the frame shows for `identity` from its first paint, and
 * starts following their chats, with their first page in.
 */
export const readFrameEntered = async (
  core: CoreConnection,
  identity: Identity
): Promise<FrameEntered> => {
  const [providers, organization] = await Promise.all([
    isAdmin(identity.role) ? providersOf(core)() : undefined,
    organizationNameOf(core),
    chatListFollowed(core),
  ]);
  return { providers, organization };
};
