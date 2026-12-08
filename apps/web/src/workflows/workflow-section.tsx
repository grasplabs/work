import {
  workflowLabel,
  workflowRunsListed,
} from "@grasp-os/shared/workflow-resources";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  CircleAlertIcon,
  ClockIcon,
  FolderIcon,
  HistoryIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  UsersIcon,
  WorkflowIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useMatch } from "@tanstack/react-router";

import { formatNumber } from "../format.ts";
import type { SidebarSection } from "../frame/sidebar.tsx";
import {
  sectionLabels,
  workflowSettingsSections,
} from "./settings-sections.ts";
import type { WorkflowSettingsSection } from "./settings-sections.ts";

// A workflow's page as the sidebar's section, while one who builds it has
// it open, as an App's workspace is (apps/app-section.tsx): Back to the
// Workflows and its name as one press (the name opens its canvas), then
// Runs, with how many there are, and its settings' sections as rows. They are the page's own
// addresses (`?view=`, `?section=`), so a row is a link the page reads;
// the page's bar keeps only Publish. While its triggers can't start it, a
// row on top says so and leads to them. Whoever only uses it keeps the
// main list, as for an App.

/** Each settings section's icon, as its row shows it. */
const sectionIcons: Readonly<Record<WorkflowSettingsSection, IconData>> = {
  general: SettingsIcon,
  sharing: UsersIcon,
  triggers: ZapIcon,
  files: FolderIcon,
  parameters: SlidersHorizontalIcon,
  history: ClockIcon,
};

/**
 * How many runs it has, at its row's end, and in words for a screen
 * reader. Core answers the newest only, up to a cap: at the cap there may
 * be more, so it says "50+".
 */
const runsCounted = (
  count: number
): { shown: string; said: MessageDescriptor } => {
  const shown = formatNumber(count);
  if (count >= workflowRunsListed) {
    return { shown: `${shown}+`, said: msg`${shown} runs or more` };
  }
  return {
    shown,
    said: msg`${plural(count, { one: "# run", other: "# runs" })}`,
  };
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
  const { pathname } = useLocation();
  // Only while this workflow's page is being opened or shows: leaving it,
  // the sidebar's own list marks the page being opened (current-page.ts).
  if (
    match === undefined ||
    pathname !== match.pathname ||
    resource === undefined ||
    resource.role !== "builder"
  ) {
    return undefined;
  }
  const { search } = match;
  const name = workflowLabel(resource);
  const section = search.section ?? "general";
  /** A row that opens one of the page's views. */
  const row = (
    id: string,
    label: string,
    icon: IconData,
    to:
      | { view: "runs" }
      | { view: "settings"; section: WorkflowSettingsSection },
    current: boolean,
    end?: { shown: string; said: MessageDescriptor }
  ): AppShellNavRow => ({
    id,
    label,
    icon,
    ...(end === undefined ? {} : { end: end.shown, endText: i18n._(end.said) }),
    render: (
      <Link
        params={{ workflow: resource.id }}
        replace
        search={to}
        to="/workflows/$workflow"
      />
    ),
    current,
  });
  // As the bar and its status say it: only once a version is live, which
  // its triggers would start.
  const blocked =
    resource.currentVersion === null ? null : (page?.blocked ?? null);
  const count = page?.runs.state === "ready" ? page.runs.data.length : 0;
  return {
    id: `workflow/${resource.id}`,
    title: name,
    icon: WorkflowIcon,
    navLabel: t`${name}'s page`,
    back: {
      label: t`Workflows`,
      link: <Link activeOptions={{ exact: true }} to="/workflows" />,
    },
    // Back and its name as one press: the name opens its canvas.
    home: (lead, title) => (
      <Link
        activeOptions={{ exact: true }}
        params={{ workflow: resource.id }}
        replace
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
                row(
                  "blocked",
                  // Only an admin allows a trigger: the row says what
                  // stands in the way, not what to do.
                  blocked.why === "waiting"
                    ? t`Trigger waits for an admin`
                    : t`Trigger can't start it`,
                  CircleAlertIcon,
                  { view: "settings", section: "triggers" },
                  false
                ),
              ],
            },
          ]),
      {
        id: "views",
        rows: [
          row(
            "runs",
            t({ message: "Runs", context: "a workflow's runs" }),
            HistoryIcon,
            { view: "runs" },
            search.view === "runs",
            count === 0 ? undefined : runsCounted(count)
          ),
        ],
      },
      {
        id: "settings",
        label: t({ message: "Settings", context: "a workflow's view" }),
        rows: workflowSettingsSections.map((each) =>
          row(
            each,
            i18n._(sectionLabels[each]),
            sectionIcons[each],
            { view: "settings", section: each },
            search.view === "settings" && section === each
          )
        ),
      },
    ],
  };
};
