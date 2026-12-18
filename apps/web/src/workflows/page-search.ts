import { runFilterStatuses } from "@grasp-os/shared/run-filter";
import type { RunFilterStatus } from "@grasp-os/shared/run-filter";

import { workflowSettingsSectionOf } from "./settings-sections.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";

// What the workflows pages' addresses may ask of them, read as far as it
// is valid (the routes' validateSearch). Every key a page reads is named
// in what is returned, undefined where the address's value is not one:
// the router keeps an address's raw value under any key left out, so a
// bad `?status=` or `?view=` would reach the page as it was typed.

/** A workflow page's views. */
export type WorkflowView = "runs" | "settings";

/** What a link to a workflow's page may ask of it. */
export interface WorkflowSearch {
  /** The view it opens on: Runs and tests for its builders, Settings for anyone; none for its canvas. */
  view?: WorkflowView;
  /** In Settings, the section whose dialog is open; none for the column. */
  section?: WorkflowSettingsSection;
  /**
   * A chat to carry on beside it: the workflow's own only where core says
   * it is about the workflow (chat/chat-subject.ts `useHandedOver`).
   */
  chat?: string;
}

/** A view named in an address, or none for anything else. */
const viewOf = (value: unknown): WorkflowView | undefined =>
  value === "runs" || value === "settings" ? value : undefined;

/** What the address asks of a workflow's page, as far as it is valid. */
export const workflowSearchOf = (
  search: Record<string, unknown>
): WorkflowSearch => ({
  view: viewOf(search.view),
  section: workflowSettingsSectionOf(search.section),
  chat: typeof search.chat === "string" ? search.chat : undefined,
});

/** What Workflows › Runs' address filters its log by. */
export interface RunsSearch {
  status?: RunFilterStatus;
  /** The run open beside the list, and the workflow it is a run of: both or neither. */
  run?: string;
  of?: string;
}

/** A status the runs log filters by. */
export const isRunFilterStatus = (value: unknown): value is RunFilterStatus =>
  runFilterStatuses.some((status) => status === value);

/** What Workflows › Runs' address asks for, as far as it is valid. */
export const runsSearchOf = (search: Record<string, unknown>): RunsSearch => {
  const { run, of } = search;
  const opened = typeof run === "string" && typeof of === "string";
  return {
    status: isRunFilterStatus(search.status) ? search.status : undefined,
    run: opened ? run : undefined,
    of: opened ? of : undefined,
  };
};
