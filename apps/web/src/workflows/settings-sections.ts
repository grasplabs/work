import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";

// A workflow's settings sections on their own: the address that names one
// (the route's validateSearch) and the workflow's sidebar section come with
// the app, the settings page (workflow-settings.tsx) doesn't.

/** The sections, in the order the list shows them. */
export const workflowSettingsSections = [
  "general",
  "sharing",
  "triggers",
  "files",
  "parameters",
  "history",
] as const;

export type WorkflowSettingsSection = (typeof workflowSettingsSections)[number];

/** A section named in an address, or none for anything else. */
export const workflowSettingsSectionOf = (
  value: unknown
): WorkflowSettingsSection | undefined =>
  workflowSettingsSections.find((section) => section === value);

/** What each section is called, in its list and its sidebar row. */
export const sectionLabels: Record<WorkflowSettingsSection, MessageDescriptor> =
  {
    general: msg({
      message: "General",
      context: "a workflow's settings section",
    }),
    sharing: msg({
      message: "Sharing",
      context: "a workflow's settings section",
    }),
    triggers: msg({
      message: "Triggers",
      context: "a workflow's settings section",
    }),
    files: msg({
      message: "Files and apps",
      context: "a workflow's settings section",
    }),
    parameters: msg({
      message: "Parameters",
      context: "a workflow's settings section",
    }),
    history: msg({
      message: "History",
      context: "a workflow's settings section",
    }),
  };
