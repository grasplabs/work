import type { Identity } from "@grasp-os/shared/rpc";
import { AppShellSidebar } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { AppShellNav } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import type { AppShellNavGroup } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import {
  BrainIcon,
  CableIcon,
  HouseIcon,
  Icon,
  LayoutDashboardIcon,
  MessageSquareIcon,
  RepeatIcon,
  SettingsIcon,
  UserSparklesIcon,
} from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { radius } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import {
  Link,
  useLocation,
  useMatchRoute,
  useRouter,
} from "@tanstack/react-router";
import { useEffect } from "react";

import { useAgentSection } from "../agents/agent-section.tsx";
import { useAppSection } from "../apps/app-section.tsx";
import { useBrainSection } from "../brain/brain-section.tsx";
import { useChatsSearch } from "../chat/chat-switcher.tsx";
import { useRecentChats } from "../chat/sidebar-chats.tsx";
import { useIntegrationsSection } from "../connections/integrations-sidebar.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { showsDay, useDayOpen } from "../inbox/day/day-lives.ts";
import { useWaitingItems } from "../inbox/sidebar-inbox.tsx";
import { groupedSectionsFor } from "../settings/sections.ts";
import { useWorkflowsWaiting } from "../workflows/nav-item.tsx";
import { GraspMark } from "./grasp-mark.ts";
import { PersonMenu } from "./person-menu.tsx";
import { FrameLevels } from "./sidebar.tsx";
import type { SidebarSection } from "./sidebar.tsx";
import { useWayOut, WayOut } from "./way-out.tsx";
import type { Outside } from "./way-out.tsx";

// The product's sidebar, as the reference's (#2503's
// grasp/frame/grasp-sidebar.tsx): the product's sections, Home first
// with what waits on the person counted, then the person's recent chats;
// while a page of an area with a
// navigation of its own is open (Settings, the Brain, Integrations, one
// App, one agent), that area's level in their place; the person at the
// foot.
//
// Projects has no row: a project's page is the back step of an App or a
// workflow started from it (frame/item-shell.tsx), and its crumb leads to
// the list of projects.

/** What waits, in words, for a screen reader: the badge shows the number alone. */
const thingsWaiting = (waiting: number): string =>
  plural(waiting, { one: "# thing waiting", other: "# things waiting" });

/** The Workflows' count in words, for a screen reader: the badge shows the number alone. */
const workflowsWaitingLabel = (waiting: number): string =>
  plural(waiting, {
    one: "# workflow needs you",
    other: "# workflows need you",
  });

const styles = stylex.create({
  home: {
    display: "flex",
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    color: "inherit",
  },
});

/** The product's sections, Home first, and the recent chats. */
const useGroups = ({
  waiting,
  chats,
}: {
  waiting: number | undefined;
  chats: Pick<ReturnType<typeof useRecentChats>, "rows" | "more">;
}): AppShellNavGroup[] => {
  const { t } = useLingui();
  const matchRoute = useMatchRoute();
  const workflowsWaiting = useWorkflowsWaiting();
  const at = (
    to:
      | "/"
      | "/inbox"
      | "/brain"
      | "/apps"
      | "/workflows"
      | "/agents"
      | "/connectors",
    fuzzy = true
  ) => matchRoute({ to, fuzzy }) !== false;
  const sections: AppShellNavGroup = {
    id: "sections",
    rows: [
      {
        id: "home",
        label: t`Home`,
        icon: HouseIcon,
        render: <Link to="/inbox" />,
        current: at("/inbox"),
        // Its count is what waits on the person, once core has said so.
        ...(waiting === undefined || waiting === 0
          ? {}
          : { count: waiting, countText: thingsWaiting(waiting) }),
      },
      {
        id: "chat",
        label: t`Chat`,
        icon: MessageSquareIcon,
        render: <Link to="/" />,
        current: at("/", false),
      },
      {
        id: "brain",
        label: t`Brain`,
        icon: BrainIcon,
        render: <Link to="/brain" />,
        current: at("/brain"),
      },
      {
        id: "apps",
        label: t`Apps`,
        icon: LayoutDashboardIcon,
        render: <Link to="/apps" />,
        current: at("/apps"),
      },
      {
        id: "workflows",
        label: t`Workflows`,
        icon: RepeatIcon,
        render: <Link to="/workflows" />,
        current: at("/workflows"),
        ...(workflowsWaiting === undefined
          ? {}
          : {
              count: workflowsWaiting,
              countText: workflowsWaitingLabel(workflowsWaiting),
            }),
      },
      {
        id: "agents",
        label: t`Agents`,
        icon: UserSparklesIcon,
        render: <Link to="/agents" />,
        current: at("/agents"),
      },
      {
        id: "integrations",
        label: t`Connectors`,
        icon: CableIcon,
        render: <Link to="/connectors" />,
        current: at("/connectors"),
      },
    ],
  };
  // The person's recent chats: a group of their own under the sections,
  // named, its label folding the list away; the way to every chat after
  // them, the chats window.
  const recent: AppShellNavGroup[] =
    chats.rows.length === 0
      ? []
      : [
          {
            id: "chats",
            label: t`Chats`,
            collapsible: true,
            count: chats.rows.length,
            rows: chats.rows,
            more: chats.more,
          },
        ];
  return [sections, ...recent];
};

/**
 * Settings as a level of the sidebar while a Settings page is open: its
 * name, which opens Settings' first page, beside Back to the page the
 * person came from (Chat, when they landed on Settings), then the sections
 * they may see, in their groups (settings/sections.ts).
 */
const useSettingsSection = (
  identity: Identity,
  outside: Outside | undefined
): SidebarSection | undefined => {
  const { t, i18n } = useLingui();
  const { pathname } = useLocation();
  if (pathname !== "/settings" && !pathname.startsWith("/settings/")) {
    return undefined;
  }
  return {
    id: "settings",
    title: t`Settings`,
    icon: SettingsIcon,
    home: (lead, title) => (
      <Link to="/settings">
        {lead}
        {title}
      </Link>
    ),
    back: { label: t`Back`, link: <WayOut outside={outside} /> },
    groups: groupedSectionsFor(identity).map(({ group, sections }) => ({
      id: group.id,
      label: i18n._(group.title),
      rows: sections.map(({ label, href, icon }) => ({
        id: href,
        label: i18n._(label),
        icon,
        render: <Link to={href} />,
        current: pathname.startsWith(href),
      })),
    })),
  };
};

/** The sidebar: Grasp's mark, the search and the fold, the sections or a level, and the person. */
export const AppSidebar = ({
  core,
  identity,
}: {
  core: CoreConnection;
  identity: Identity;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const { setOpenMobile } = useSidebar();
  const chatsSearch = useChatsSearch();
  // What waits on the person: the Home row's count. Where Home shows the
  // day, what the day has open, as its intro says.
  const waitingItems = useWaitingItems(identity)?.length;
  const dayOpen = useDayOpen();
  const waiting = showsDay(identity) ? dayOpen : waitingItems;
  const chats = useRecentChats();
  const groups = useGroups({
    waiting,
    chats,
  });
  // Kept here, where it stays as the levels come and go.
  const outside = useWayOut();
  // Each area says whether one of its pages is open; at most one is.
  const settingsSection = useSettingsSection(identity, outside);
  const agentSection = useAgentSection();
  const brainSection = useBrainSection(identity, outside);
  const appSection = useAppSection(identity);
  const integrationsSection = useIntegrationsSection(outside);
  const section =
    settingsSection ??
    agentSection ??
    brainSection ??
    appSection ??
    integrationsSection;
  // On a phone the sidebar is a sheet over the page: going anywhere from it
  // closes it, so the page it went to is in view.
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", () => {
        setOpenMobile(false);
      }),
    [router, setOpenMobile]
  );
  return (
    <>
      <AppShellSidebar
        mark={
          // The mark is the way home: the day's cards (Home, /inbox).
          <Link to="/inbox" {...stylex.props(styles.home, focusRing)}>
            <Icon icon={GraspMark} label="Grasp" />
          </Link>
        }
        // The chats window: the search and its keys open it, and the keys
        // close it again (chat/chat-switcher.tsx).
        {...chatsSearch}
      >
        <FrameLevels section={section}>
          <AppShellNav aria-label={t`Main`} groups={groups} />
        </FrameLevels>
        <PersonMenu core={core} identity={identity} />
      </AppShellSidebar>
      {chats.dialog}
    </>
  );
};
