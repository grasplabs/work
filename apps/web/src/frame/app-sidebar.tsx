import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingItem } from "@grasp-os/shared/waiting";
import { AppShellSidebar } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { AppShellNav } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import type {
  AppShellNavGroup,
  AppShellNavRow,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import {
  BrainIcon,
  CableIcon,
  CubeIcon,
  HouseIcon,
  MessageSquareIcon,
  PlusIcon,
  RepeatIcon,
  SettingsIcon,
} from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { useBrainSection } from "../brain/brain-section.tsx";
import { leaveExpandedChat } from "../chat/chat-layout.ts";
import { offeredModels } from "../chat/global-chat.tsx";
import { useChatsSearch } from "../chat/list/chat-switcher.tsx";
import { usePinnedSouls } from "../chat/list/pinned-souls.tsx";
import { useRecentChats } from "../chat/list/sidebar-chats.tsx";
import { useIntegrationsSection } from "../connections/integrations-sidebar.tsx";
import type { CoreConnection } from "../core/core-connection.ts";
import { useOpenedAt } from "../current-page.ts";
import { countOpenHomeItems, openWaitingItems } from "../home/home-items.ts";
import { useWaitingFeed } from "../home/waiting-feed.tsx";
import { groupedSectionsFor } from "../settings/sections.ts";
import { SoulIcon } from "../souls/soul-icon.ts";
import { workflowsWaitingIn } from "../workflows/nav-item.tsx";
import { useKept } from "./frame-read.ts";
import { HomeMark } from "./home-mark.tsx";
import { PersonMenu } from "./person-menu.tsx";
import { FrameLevels } from "./sidebar.tsx";
import type { SidebarSection } from "./sidebar.tsx";
import { UnmarkedLink } from "./unmarked-link.tsx";
import { useWayOut, WayOut } from "./way-out.tsx";
import type { Outside } from "./way-out.tsx";

// The product's sidebar, as the reference's (#2503's
// grasp/frame/grasp-sidebar.tsx): Home and Chat first, then the
// Workspace sections, the Souls the person pinned and their recent chats;
// while a page of an area with a navigation of its own is open (Settings,
// the Brain, Integrations), that area's level in their place; the
// person at the foot. An App keeps the main list: its workspace's views
// stand in its own bar (apps/studio-views.tsx).

/** What waits, in words, for a screen reader: the badge shows the number alone. */
const thingsWaiting = (waiting: number): string =>
  plural(waiting, { one: "# thing waiting", other: "# things waiting" });

/** The Workflows' count in words, for a screen reader: the badge shows the number alone. */
const workflowsWaitingLabel = (waiting: number): string =>
  plural(waiting, {
    one: "# workflow needs you",
    other: "# workflows need you",
  });

/** The product's sections, Home and Chat first, then Workspace, pinned Souls and recent chats. */
const useGroups = ({
  waiting,
  waitingItems,
  souls,
  chats,
}: {
  waiting: number | undefined;
  waitingItems: readonly WaitingItem[] | undefined;
  souls: AppShellNavRow[];
  chats: Pick<ReturnType<typeof useRecentChats>, "rows" | "more">;
}): AppShellNavGroup[] => {
  const { t } = useLingui();
  const opened = useOpenedAt();
  const workflowsWaiting = workflowsWaitingIn(waitingItems);
  // A pinned Soul's row stands for its page: Souls then doesn't, to a
  // screen reader either (its link is to the first page alone).
  const onPinned = souls.some(({ current }) => current === true);
  const at = (
    to:
      | "/teammates"
      | "/"
      | "/inbox"
      | "/brain"
      | "/apps"
      | "/workflows"
      | "/connectors",
    fuzzy = true
  ) => opened({ to, fuzzy }) !== false;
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
    ],
  };
  // Where the company's work lives, under a label of its own.
  const workspace: AppShellNavGroup = {
    id: "workspace",
    label: t`Workspace`,
    rows: [
      {
        id: "teammates",
        label: t`Souls`,
        icon: SoulIcon,
        render: <Link activeOptions={{ exact: onPinned }} to="/teammates" />,
        current: at("/teammates") && !onPinned,
      },
      {
        id: "apps",
        label: t`Apps`,
        icon: CubeIcon,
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
        id: "integrations",
        label: t`Connectors`,
        icon: CableIcon,
        render: <Link to="/connectors" />,
        current: at("/connectors"),
      },
      {
        id: "brain",
        label: t`Brain`,
        icon: BrainIcon,
        render: <Link to="/brain" />,
        current: at("/brain"),
      },
    ],
  };
  const pinned: AppShellNavGroup[] =
    souls.length === 0 ? [] : [{ id: "pinned", label: t`Pinned`, rows: souls }];
  // The person's recent chats: a group of their own under the workspace,
  // named, and a new chat a press away at its end, Chat's start, which
  // asks in a chat not made yet; the way to every chat after them, the
  // chats window.
  const recent: AppShellNavGroup[] =
    chats.rows.length === 0 && chats.more === undefined
      ? []
      : [
          {
            id: "chats",
            label: t`Chats`,
            rows: chats.rows,
            more: chats.more,
            action: {
              label: t`New chat`,
              icon: PlusIcon,
              // A way to a new chat, never said to be the page: Chat's
              // own row says so.
              render: <UnmarkedLink to="/" />,
            },
          },
        ];
  return [sections, workspace, ...pinned, ...recent];
};

/**
 * Settings as a level of the sidebar while a Settings page is open: its
 * name, which opens Settings' first page, beside Back to the page the
 * person came from (Chat, when they landed on Settings), then the sections
 * they may see, in their groups (settings/sections.ts).
 */
const useSettingsSection = (
  core: CoreConnection,
  identity: Identity,
  outside: Outside | undefined
): SidebarSection | undefined => {
  const { t, i18n } = useLingui();
  const { pathname } = useLocation();
  const models = useKept(core, offeredModels);
  if (pathname !== "/settings" && !pathname.startsWith("/settings/")) {
    return undefined;
  }
  return {
    id: "settings",
    title: t`Settings`,
    icon: SettingsIcon,
    home: (lead, title) => (
      <Link activeOptions={{ exact: true }} to="/settings">
        {lead}
        {title}
      </Link>
    ),
    back: { label: t`Back`, link: <WayOut outside={outside} /> },
    groups: groupedSectionsFor({
      role: identity.role,
      personalAvailable:
        models?.state === "ready" && models.data.personalAvailable === true,
    }).map(({ group, sections }) => ({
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
  // What waits on the person: the Home row's count, read as Home reads it
  // (`countOpenHomeItems`), so the two never disagree.
  const feed = useWaitingFeed(identity);
  const waiting = feed === undefined ? undefined : countOpenHomeItems(feed);
  const waitingItems = feed === undefined ? undefined : openWaitingItems(feed);
  const chats = useRecentChats(identity.userId);
  const pinned = usePinnedSouls(identity.userId);
  const groups = useGroups({
    waiting,
    waitingItems,
    souls: pinned.rows,
    chats,
  });
  // Kept here, where it stays as the levels come and go.
  const outside = useWayOut();
  // Each area says whether one of its pages is open; at most one is.
  const settingsSection = useSettingsSection(core, identity, outside);
  const brainSection = useBrainSection(identity, outside);
  const integrationsSection = useIntegrationsSection(outside);
  const section = settingsSection ?? brainSection ?? integrationsSection;
  // On a phone the sidebar is a sheet over the page, and a full-screen chat
  // covers the page too: going anywhere from it closes both so the destination
  // page is in view.
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", () => {
        setOpenMobile(false);
        leaveExpandedChat();
      }),
    [router, setOpenMobile]
  );
  return (
    <>
      <AppShellSidebar
        mark={<HomeMark />}
        // The chats window: the search and its keys open it, and the keys
        // close it again (chat/list/chat-switcher.tsx).
        {...chatsSearch}
      >
        <FrameLevels section={section}>
          <AppShellNav aria-label={t`Main`} groups={groups} />
        </FrameLevels>
        <PersonMenu core={core} identity={identity} />
      </AppShellSidebar>
      {pinned.reads}
      {chats.dialog}
    </>
  );
};
