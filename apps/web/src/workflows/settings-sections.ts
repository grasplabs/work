import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// A workflow's settings sections on their own: the address that names one
// (the route's validateSearch) comes with the app, the settings page
// (workflow-settings.tsx) doesn't. Settings is one column; each section but
// General is a row of it that opens in a dialog, and `?section=` names the
// dialog open, so every address a section had still opens it.

/** The sections, in the order the column shows them. */
export const workflowSettingsSections = [
  "general",
  "triggers",
  "parameters",
  "files",
  "sharing",
  "history",
] as const;

export type WorkflowSettingsSection = (typeof workflowSettingsSections)[number];

/** A section that opens in a dialog over the column: all but General. */
export type WorkflowSettingsDialog = Exclude<
  WorkflowSettingsSection,
  "general"
>;

/** A section named in an address, or none for anything else. */
export const workflowSettingsSectionOf = (
  value: unknown
): WorkflowSettingsSection | undefined =>
  workflowSettingsSections.find((section) => section === value);

/** What each dialog's row, and the dialog, is called. */
export const sectionLabels: Record<WorkflowSettingsDialog, MessageDescriptor> =
  {
    triggers: msg({
      message: "When it runs",
      context: "a workflow's settings row: its triggers",
    }),
    parameters: msg({
      message: "What it asks for",
      context: "a workflow's settings row: its inputs and parameters",
    }),
    files: msg({
      message: "What it may use",
      context: "a workflow's settings row: its apps, connections and files",
    }),
    sharing: msg({
      message: "Who can use it",
      context: "a workflow's settings row: its sharing",
    }),
    history: msg({
      message: "History",
      context: "a workflow's settings row: its versions",
    }),
  };
