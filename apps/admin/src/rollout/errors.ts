/** Why staff's action on a channel or a client's release was refused, as the page words it. */
import "@tanstack/react-start/server-only";

export const rolloutErrorCodes = [
  /** The release isn't imported. */
  "release_not_imported",
  /**
   * The release's bundle left the bucket, before the admin kept every
   * release's (`releases.bundleDeletedAt`): it can't be deployed.
   */
  "bundle_deleted",
  /**
   * Not a move a channel may make: a release goes Edge, then Beta, then
   * Stable, and a channel goes back only to a release it had.
   */
  "promotion_not_allowed",
  /**
   * The release can't read the chats the channel's release stores: it's
   * from before a change in how they're stored, which no client goes back
   * across.
   */
  "channel_behind_chat_storage",
  /**
   * The channel isn't on the release the page showed, or changed as it was
   * set: someone else moved it. Read it again.
   */
  "channel_changed",
  /**
   * The release's rollout on the channel before (Edge for Beta, Beta for
   * Stable) is halted: resume it, or promote a fix, first.
   */
  "previous_channel_halted",
  /** The channel's rollout isn't halted: there's nothing to resume. */
  "not_halted",
  /** No such client. */
  "unknown_client",
  /** The client changed as it was changed, twice: read it again. */
  "client_changed",
  /** The client has no maintenance window: it takes deploys at any time already. */
  "no_window",
  /** The client has no release to take: its channel has none, and it isn't pinned. */
  "no_target",
  /** The client's maintenance window is open: it takes its release in its turn now. */
  "window_open",
  /** The client should run another release now than the one confirmed: look again. */
  "target_changed",
  /** The client runs that release already. */
  "up_to_date",
] as const;
export type RolloutErrorCode = (typeof rolloutErrorCodes)[number];

export class RolloutError extends Error {
  readonly code: RolloutErrorCode;

  constructor(code: RolloutErrorCode, message: string) {
    super(message);
    this.name = "RolloutError";
    this.code = code;
  }
}
