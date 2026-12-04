import { workflowLabel } from "@grasp-os/shared/workflow-resources";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  CircleAlertIcon,
  ClockIcon,
  CodeIcon,
  FolderIcon,
  HistoryIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { Link, useMatch } from "@tanstack/react-router";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { workflowSettingsSections } from "./settings-sections.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";
import { sectionLabels } from "./workflow-settings.tsx";

// A workflow's page as the sidebar's section, while one who builds it has it
// open, as an App's workspace is (apps/app-section.tsx): Back to the
// Workflows and its name as one press (the name opens its canvas), then
// Runs, and its settings' sections as rows. They are the page's own
// addresses (`?view=`, `?section=`), so a row is a link the page reads; the
// page's bar keeps only what acts on it. When something stops it from
// starting, a row on top says so and leads to where it is put right.

/** Each settings section's icon, as its row shows it. */
const sectionIcons: Readonly<Record<WorkflowSettingsSection, IconData>> = {
  general: SettingsIcon,
  sharing: UsersIcon,
  triggers: ZapIcon,
  files: FolderIcon,
  parameters: SlidersHorizontalIcon,
  definition: CodeIcon,
  history: ClockIcon,
};

/** The workflow's page, as the sidebar's section; undefined anywhere else. */
export const useWorkflowSection = (): SidebarSection | undefined => {
  const { t, i18n } = useLingui();
  const match = useMatch({
    from: "/_shell/workflows/$workflow",
    shouldThrow: false,
  });
  const page = match?.loaderData;
  const resource =
    page?.resource.state === "ready" ? page.resource.data : undefined;
  if (
    match === undefined ||
    resource === undefined ||
    resource.role !== "builder"
  ) {
    return undefined;
  }
  const { search } = match;
  const held = { project: search.project };
  const name = workflowLabel(resource);
  const section = search.section ?? "general";
  const runs = page?.runs.state === "ready" ? page.runs.data.length : 0;
  const settingsRow = (each: WorkflowSettingsSection): AppShellNavRow => ({
    id: each,
    label: i18n._(sectionLabels[each]),
    icon: sectionIcons[each],
    render: (
      <Link
        params={{ workflow: resource.id }}
        replace
        search={{ ...held, view: "settings", section: each }}
        to="/workflows/$workflow"
      />
    ),
    current: search.view === "settings" && section === each,
  });
  const blocked = page?.blocked ?? null;
  return {
    id: `workflow/${resource.id}`,
    title: name,
    icon: WorkflowIcon,
    navLabel: t`${name}'s page`,
    back: {
      label: t`Workflows`,
      link: <Link to="/workflows" />,
    },
    // Back and its name as one press: the name opens its canvas.
    home: (lead, title) => (
      <Link
        params={{ workflow: resource.id }}
        replace
        search={held}
        to="/workflows/$workflow"
      >
        {lead}
        {title}
      </Link>
    ),
    homeCurrent: search.view === undefined,
    groups: [
      ...(blocked === null
        ? []
        : [
            {
              id: "attention",
              rows: [
                {
                  id: "blocked",
                  label: t`Waiting for its trigger to be allowed`,
                  icon: CircleAlertIcon,
                  render: (
                    <Link
                      params={{ workflow: resource.id }}
                      replace
                      search={{
                        ...held,
                        view: "settings",
                        section: "triggers",
                      }}
                      to="/workflows/$workflow"
                    />
                  ),
                  current: false,
                },
              ],
            },
          ]),
      {
        id: "views",
        rows: [
          {
            id: "runs",
            label: t({ message: "Runs", context: "a workflow's runs" }),
            icon: HistoryIcon,
            ...(runs === 0 ? {} : { end: String(runs) }),
            render: (
              <Link
                params={{ workflow: resource.id }}
                replace
                search={{ ...held, view: "runs" }}
                to="/workflows/$workflow"
              />
            ),
            current: search.view === "runs",
          },
        ],
      },
      {
        id: "settings",
        label: t({ message: "Settings", context: "a workflow's view" }),
        rows: workflowSettingsSections.map(settingsRow),
      },
    ],
  };
};
