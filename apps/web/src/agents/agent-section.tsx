import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { CalendarIcon, LockIcon, StickyNoteIcon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useMatch } from "@tanstack/react-router";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { wakesOn } from "./agent-facts.tsx";
import { AgentFigure } from "./figure/agent-figure.tsx";
import { lookOf } from "./figure/look.ts";
import { agentTabOf } from "./tabs.tsx";
import type { AgentTab } from "./tabs.tsx";

// One agent as a level of the sidebar while its page is open, as the
// reference's (#2503's agents/agent-section.tsx): the agent's figure and
// name, which open its overview, beside Back to the Agents page; then a
// row per other part of its page. The parts are its page's tabs, kept in
// the address (`?tab=`), so a row is a link the page reads. A person's own
// agent has no access or schedule to set, so no row for either. What it
// shows is what the agent's route read: no read of its own.

/** The agent's page, as a level of the sidebar; undefined anywhere else. */
export const useAgentSection = (): SidebarSection | undefined => {
  const { t } = useLingui();
  const match = useMatch({
    from: "/_shell/agents/$agent",
    shouldThrow: false,
  });
  const { pathname } = useLocation();
  // Only while this agent's page is being opened or shows: leaving it, the
  // sidebar's own list marks the page being opened (current-page.ts).
  if (match === undefined || pathname !== match.pathname) {
    return undefined;
  }
  const page = match.loaderData;
  const agent = page?.state === "ready" ? page.data?.agent : undefined;
  // Until the agent is read, and for one that isn't there: the page says so.
  if (agent === undefined) {
    return undefined;
  }
  const { name } = agent;
  const own = agent.ownerId !== null;
  const tab = agentTabOf(match.search.tab);
  const scheduled = wakesOn(agent.wakes).length;
  const row = (
    value: AgentTab,
    label: string,
    icon: IconData
  ): AppShellNavRow => ({
    id: value,
    label,
    icon,
    render: (
      <Link
        params={{ agent: agent.id }}
        replace
        search={{ tab: value }}
        to="/agents/$agent"
      />
    ),
    current: tab === value,
  });
  return {
    id: `agent/${agent.id}`,
    title: name,
    mark: <AgentFigure look={lookOf(agent)} size="icon" />,
    navLabel: t`${name}'s pages`,
    // Its name opens its overview: no Overview row of its own.
    home: (lead, title) => (
      <Link
        activeOptions={{ exact: true }}
        params={{ agent: agent.id }}
        replace
        search={{}}
        to="/agents/$agent"
      >
        {lead}
        {title}
      </Link>
    ),
    // A tab its own agent hasn't is its overview, as its page shows it.
    homeCurrent: tab === "overview" || (own && tab !== "instructions"),
    back: {
      label: t`Back`,
      link: <Link activeOptions={{ exact: true }} to="/agents" />,
    },
    groups: [
      {
        id: "pages",
        rows: [
          row("instructions", t`Instructions`, StickyNoteIcon),
          ...(own
            ? []
            : [
                row("access", t`Access`, LockIcon),
                {
                  ...row("schedule", t`Schedule`, CalendarIcon),
                  ...(scheduled === 0 ? {} : { count: scheduled }),
                },
              ]),
        ],
      },
    ],
  };
};
