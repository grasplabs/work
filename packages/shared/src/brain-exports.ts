import { defineErrorFamily } from "./errors.ts";

// Exports of the Brain and their restore, over core's own site (core's
// src/brain-next-exports.ts).

/** Where exports are started, followed and downloaded. */
export const brainExportsPath = "/api/brain/exports";

/** Where a person starts, follows and downloads their own export. */
export const brainOwnExportPath = "/api/brain/own-export";

/** Where an admin restores the company's export. */
export const brainRestorePath = "/api/brain/restore";

/**
 * Why the Brain's exports and restores refused a call (core's
 * src/brain-next.ts and src/brain-next-exports.ts): refusals for the state
 * the Brain is in, which nothing about the request changes, answered as a
 * conflict.
 */
export const brainExportErrors = defineErrorFamily({
  "brain.export_refused":
    "The Brain is being restored from an export. Try again once that's finished.",
  /** It couldn't install Grasp's own skills before the restore. */
  "brain.restore_unprepared":
    "The restore didn't start because Grasp couldn't prepare the Brain. Try again in a few minutes.",
  /** It adds nothing until the restore is done. */
  "brain.restoring":
    "The Brain is being restored and can't take anything new right now. Try again in a few minutes.",
  /**
   * It restores a whole export of this deployment's company only into a
   * Brain that holds nothing, one at a time.
   */
  "brain.restore_refused":
    "This export can't be restored here. A restore needs an empty Brain, an export of this company, and no other restore under way.",
});
