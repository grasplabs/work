import type {
  WorkflowDraft,
  WorkflowResource,
} from "@grasp-os/shared/workflow-resources";
import { useState } from "react";

import type { SetUp } from "../frame/setting-up.tsx";
import type { WorkflowView } from "./page-search.ts";

// Where a new workflow Build it made stands, for its builders, on its
// page: being set up while Grasp's agent draws its first draft in the chat
// docked beside its canvas, until a draft passes; not set up once the
// agent's turn ended without one. The chat docks on the canvas alone, so
// only what it says while it is docked and current counts: a chat that
// merely isn't shown (Runs and tests, or Settings, open) says nothing, and
// the canvas finds the set-up where it last stood. Runs and tests and
// Settings show as they always do, so a workflow whose set-up failed can
// still be renamed or deleted in General.

/** What Grasp's chat about the workflow says, as the page has it (`useChatAbout`). */
export interface SetUpChat {
  /** Whether it is the workflow's, docked here, and its view is current. */
  heard: boolean;
  /** Whether its agent is at work on it, or checking it. */
  busy: boolean;
  /** Whether its agent answered after the Build it that made the workflow. */
  built: boolean;
}

/**
 * The revision a test on recent items runs: the draft's, while it passes
 * and has been written (revision 0 is the live version's definition).
 */
export const testableOf = (draft: WorkflowDraft | undefined): number | null =>
  draft !== undefined && draft.revision > 0 && draft.diagram !== null
    ? draft.revision
    : null;

/**
 * Where the set-up stands as the chat, heard, says: being set up while its
 * agent works; failed once its turn ended (`worked`: seen at work here).
 */
const heardSays = (chat: SetUpChat, worked: boolean): SetUp => {
  if (chat.busy) {
    return "setting-up";
  }
  return chat.built || worked ? "failed" : "ready";
};

/**
 * What the page shows of where the workflow's set-up stands on `view`:
 * on its canvas, setting up while the agent works on its first draft,
 * failed once its turn ended without one (seen ending here, or answered
 * after the Build it that made it, so a reload lands there too); on any
 * other view the view itself (`ready`). Any other workflow, one with a
 * version or a draft that passed, is ready, and stays so while the page
 * is open.
 */
export const useSetUp = (
  resource: WorkflowResource,
  latest: WorkflowDraft | undefined,
  chat: SetUpChat,
  view: WorkflowView | undefined
): SetUp => {
  // The workflow whose agent was seen at work on this page.
  const [worked, setWorked] = useState<string>();
  // The workflow whose draft was seen passing on this page.
  const [passed, setPassed] = useState<string>();
  // Where it stood when its chat was last heard.
  const [stood, setStood] = useState<{ workflow: string; setUp: SetUp }>();
  if (chat.heard && chat.busy && worked !== resource.id) {
    setWorked(resource.id);
  }
  if (testableOf(latest) !== null && passed !== resource.id) {
    setPassed(resource.id);
  }
  if (
    resource.role !== "builder" ||
    resource.currentVersion !== null ||
    passed === resource.id ||
    testableOf(latest) !== null
  ) {
    return "ready";
  }
  const kept = stood?.workflow === resource.id ? stood.setUp : "ready";
  const now = chat.heard ? heardSays(chat, worked === resource.id) : kept;
  if (chat.heard && (stood?.workflow !== resource.id || stood.setUp !== now)) {
    setStood({ workflow: resource.id, setUp: now });
  }
  return view === undefined ? now : "ready";
};
