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
// Set-up is its first making alone: ready once (a version live, or a
// draft that passed, which the object keeps for good), it shows its canvas
// from then on, whatever a later build leaves; the canvas says itself when
// a draft doesn't pass yet.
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
 * Whether `draft` is a workflow set up: written, passing, and with a step
 * at least (an empty one passes too), as core marks it ready once
 * (workflow-editor.ts).
 */
const setUp = (draft: WorkflowDraft | undefined): boolean =>
  testableOf(draft) !== null && (draft?.diagram?.tasks.length ?? 0) > 0;

/**
 * What the page of `resource` shows of its set-up on `view`: on its
 * canvas, ready once it has a version, a draft set up (`latest`), or
 * had one (`draft.build.ready`); before that, setting up while a chat's
 * agent builds it (`draft.build`), failed once that build ended without
 * one; ready otherwise, a draft not read yet too. Any other view shows
 * itself (`ready`).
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
    setUp(latest) ||
    draft?.build === undefined ||
    draft.build.ready
  ) {
    return "ready";
  }
  return draft.build.ended ? "failed" : "setting-up";
};
