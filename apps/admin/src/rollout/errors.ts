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
  /** The channel's release changed as it was set: read it again. */
  "channel_changed",
  /**
   * The release's rollout on the channel before (Edge for Beta, Beta for
   * Stable) is halted: resume it, or promote a fix, first.
   */
  "previous_channel_halted",
  /**
   * A move of the channel waits for approval already: approve, decline
   * or withdraw it first.
   */
  "approval_pending",
  /** No move of the channel waits for approval. */
  "no_request",
  /**
   * Another move of the channel waits than the one the staff member
   * looked at: withdrawn, and asked again since. Look at it again.
   */
  "request_changed",
  /** Whoever asked for a move of Stable can't approve it: a second staff member must. */
  "own_request",
  /** The move waited longer than a request lasts: ask again. */
  "request_lapsed",
  /** The channel's rollout isn't halted: there's nothing to resume. */
  "not_halted",
  /** No such client. */
  "unknown_client",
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
