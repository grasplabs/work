import { wellFormedString } from "@grasp-os/shared/brain-contract";

/** Most groups a reader can be in. */
export const readerGroupsMax = 1000;

/** Most characters of a principal's ID. */
export const principalMaxLength = 256;

/** Most versions one check of which a reader may still read names. */
export const readableCheckMax = 500;

export const principalSchema = wellFormedString()
  .min(1)
  .max(principalMaxLength);

/** The classes of work, the first first: an item of a class runs before any of the next. */
export const workPriorities = [
  /** What someone just asked about. */
  "asked",
  /** What people upload on purpose. */
  "upload",
  /** Conversations, meetings and runs. */
  "conversation",
  /** Recent documents. */
  "recent",
  /** Old documents and archives, which may never reach the front. */
  "archive",
] as const;
export type WorkPriority = (typeof workPriorities)[number];

/**
 * What every refusal of the store starts with: a call refused for what it
 * asked, never a fault. A host answers one as such (a conflict), not as an
 * error of its own.
 */
export const refusalPrefix = "The Brain refused it:";
