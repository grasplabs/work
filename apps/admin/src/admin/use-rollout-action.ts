import type { RolloutErrorCode } from "@grasp-os/shared/deployer/rollout";
import type { ManifestRefusal } from "@grasp-os/shared/deployer/stop-codes";
import { manifestWords } from "@grasp-os/shared/deployer/stop-reasons";

import { useAction } from "../use-action.ts";

/** What staff read when the admin refuses a channel or release action, by its code. */
const refusals: Readonly<Record<RolloutErrorCode | ManifestRefusal, string>> = {
  ...manifestWords,
  release_not_imported: "That release isn't imported.",
  promotion_not_allowed:
    "A release goes Edge, then Beta, then Stable, and a channel goes back only to a release it had.",
  channel_behind_chat_storage:
    "The channel's release changed how chats are stored, and that release can't read them: release a fix instead.",
  channel_behind_database:
    "The channel's release changed a database, and nothing confirms that release can read it: release a fix instead.",
  channel_changed:
    "Someone moved the channel just now: look at it again before you move it.",
  previous_channel_halted:
    "That release's rollout halted on the channel before: resume it there, or promote a fix, first.",
  not_halted: "The channel's rollout isn't halted: there's nothing to resume.",
  unknown_client: "There's no such organization.",
  client_changed:
    "The organization changed just now: look at it again before you change it.",
  no_window:
    "That organization has no maintenance window: it takes each release in its turn already.",
  window_open:
    "Its maintenance window is open: it takes the release in its turn now.",
  target_changed:
    "That organization should run another release now: look at it again before deploying.",
  up_to_date: "That organization runs that release already.",
  no_target:
    "That organization has no release to take yet: its channel has none, and it isn't pinned.",
};

/** A staff action on a channel or a client's release (`useAction`), its refusals worded. */
export const useRolloutAction = () => useAction(refusals);
