import {
  workflowLabel,
  workflowRunsListed,
} from "@grasp-os/shared/workflow-resources";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { HistoryIcon, SettingsIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import type { MessageDescriptor } from "@lingui/core";
import { msg, plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useMatch } from "@tanstack/react-router";

import { formatNumber } from "../format.ts";
import type { SidebarSection } from "../frame/sidebar.tsx";

// A workflow's page as the sidebar's section, while one who builds it has
// it open, as an App's workspace is (apps/app-section.tsx): Back to the
// Workflows and its name as one press (the name opens its canvas), then
// Runs, with how many there are, and Settings, one column whose rows open
// what each holds (workflow-settings.tsx). They are the page's own
// addresses (`?view=`), so a row is a link the page reads; the page’s bar
// explains any trigger that needs attention. Readers keep the main list,
// as for an App.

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
  /** A row that opens one of the page's views. */
  const row = (
    id: string,
    label: string,
    icon: IconData,
    to: { view: "runs" | "settings" },
    current: boolean,
    end?: { shown: string; said: MessageDescriptor }
  ): AppShellNavRow => ({
    id,
    label,
    quiet: true,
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
  const count = page?.runs.state === "ready" ? page.runs.data.length : 0;
  return {
    id: `workflow/${resource.id}`,
    title: name,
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
          row(
            "settings",
            t({ message: "Settings", context: "a workflow's view" }),
            SettingsIcon,
            { view: "settings" },
            search.view === "settings"
          ),
        ],
      },
    ],
  };
};
