import type { Draft } from "@grasp-os/shared/drafts";
import type {
  WorkflowDraft,
  WorkflowResource,
} from "@grasp-os/shared/workflow-resources";

import type { SetUp } from "../frame/setting-up.tsx";
import type { WorkflowView } from "./page-search.ts";

// Where a new workflow stands for its builders, on its page: being set up
// while a chat's agent builds it, not set up once that build ended without
// a draft that passes, as its draft's object keeps the build (core's
// draft-store.ts `build`) and tells its page as it changes (`useDraft`).
// Never from the chat docked beside it: another chat there, the chat
// deleted, or a page opened again tells the same. Runs and tests and
// Settings show as they always do, so a workflow whose set-up failed can
// still be renamed or deleted in General.

/**
 * The revision a test on recent items runs: the draft's, while it passes
 * and has been written (revision 0 is the live version's definition).
 */
export const testableOf = (draft: WorkflowDraft | undefined): number | null =>
  draft !== undefined && draft.revision > 0 && draft.diagram !== null
    ? draft.revision
    : null;

/**
 * What the page of `resource` shows of its set-up on `view`: on its
 * canvas, ready once it has a version or a draft that passes (`latest`);
 * setting up while a chat's agent builds it (`draft.build`); failed once
 * that build ended without one; ready otherwise, a draft not read yet too.
 * Any other view shows itself (`ready`).
 */
export const setUpOf = (
  resource: WorkflowResource,
  latest: WorkflowDraft | undefined,
  draft: Draft | undefined,
  view: WorkflowView | undefined
): SetUp => {
  if (
    view !== undefined ||
    resource.role !== "builder" ||
    resource.currentVersion !== null ||
    testableOf(latest) !== null ||
    draft?.build === undefined
  ) {
    return "ready";
  }
  return draft.build.ended ? "failed" : "setting-up";
};
