import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed, WaitingItem } from "@grasp-os/shared/waiting";
import { AppShellSidebar } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { AppShellNav } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import type { AppShellNavGroup } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { useSidebar } from "@grasp-os/ui/components/sidebar";
import {
  BrainIcon,
  CableIcon,
  CubeIcon,
  HouseIcon,
  InboxIcon,
  MessageSquareIcon,
  PlusIcon,
  RepeatIcon,
  UsersIcon,
  BuildingIcon,
  SettingsIcon,
  filledMark,
} from "@grasp-os/ui/lib/icons";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useMatch, useRouter } from "@tanstack/react-router";
import { useEffect } from "react";

import { useBrainSection } from "../brain/brain-section.tsx";
import { leaveExpandedChat } from "../chat/chat-layout.ts";
import { useChatsSearch } from "../chat/chat-switcher.tsx";
import { offeredModels } from "../chat/global-chat.tsx";
import { useRecentChats } from "../chat/sidebar-chats.tsx";
import { useIntegrationsSection } from "../connections/integrations-sidebar.tsx";
import type { CoreConnection } from "../core-connection.ts";
import { useOpenedAt } from "../current-page.ts";
import { countOpenHomeItems, openWaitingItems } from "../home/home-items.ts";
import { useWaitingFeed } from "../inbox/sidebar-inbox.tsx";
import { groupedSectionsFor } from "../settings/sections.ts";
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
// Workspace sections and the person's recent chats; while a page of an
// area with a navigation of its own is open (Settings, the Brain,
// Integrations), that area's level in their place; the
// person at the foot. An App keeps the main list: its workspace's views
// stand in its own bar (apps/studio-views.tsx).

/** Something of a teammate's waits: a small dot at its row's end. */
const dot = filledMark([
  [
    "circle",
    { cx: "12", cy: "12", r: "4.5", fill: "currentColor", key: "dot" },
  ],
]);

/** What waits, in words, for a screen reader: the badge shows the number alone. */
const thingsWaiting = (waiting: number): string =>
  plural(waiting, { one: "# thing waiting", other: "# things waiting" });

/** The Workflows' count in words, for a screen reader: the badge shows the number alone. */
const workflowsWaitingLabel = (waiting: number): string =>
  plural(waiting, {
    one: "# workflow needs you",
    other: "# workflows need you",
  });

/** The product's sections, Home and Chat first, then Workspace and recent chats. */
const useGroups = ({
  waiting,
  waitingItems,
  chats,
}: {
  waiting: number | undefined;
  waitingItems: readonly WaitingItem[] | undefined;
  chats: Pick<ReturnType<typeof useRecentChats>, "rows" | "more">;
}): AppShellNavGroup[] => {
  const { t } = useLingui();
  const opened = useOpenedAt();
  const workflowsWaiting = workflowsWaitingIn(waitingItems);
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
        label: t`Teammates`,
        icon: UsersIcon,
        render: <Link to="/teammates" />,
        current: at("/teammates"),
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
  return [sections, workspace, ...recent];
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

const useTeammateSection = (
  outside: Outside | undefined,
  feed: WaitingFeed | undefined
): SidebarSection | undefined => {
  const match = useMatch({ from: "/_shell/teammates", shouldThrow: false });
  const { t } = useLingui();
  if (!match) {
    return undefined;
  }
  const read = match.loaderData;
  const data = read?.state === "ready" ? read.data : undefined;
  const { search } = match;
  const own = data?.mine.items ?? [];
  const toCheck = (feed === undefined ? [] : openWaitingItems(feed)).flatMap(
    (entry) =>
      entry.kind === "teammateDraft" && entry.draft.state === "review"
        ? [entry.draft]
        : []
  );
  // All that wait, where core counted more than it lists.
  const count = Math.max(toCheck.length, feed?.teammateDrafts?.toCheck ?? 0);
  return {
    id: "teammates",
    title: t`Teammates`,
    icon: UsersIcon,
    home: (lead, title) => (
      <Link to="/teammates">
        {lead}
        {title}
      </Link>
    ),
    back: { label: t`Back`, link: <WayOut outside={outside} /> },
    groups: [
      {
        id: "mine",
        label: t`Your teammates`,
        rows: [
          ...(own.length === 0 && data?.mine.unread !== true
            ? []
            : [
                {
                  id: "to-check",
                  label: t`To check`,
                  icon: InboxIcon,
                  current:
                    search.item === undefined && search.view === undefined,
                  render: <Link to="/teammates" />,
                  ...(count === 0
                    ? {}
                    : {
                        count,
                        countText: plural(count, {
                          one: "# to check",
                          other: "# to check",
                        }),
                      }),
                },
              ]),
          {
            id: "stephen",
            label: t`Stephen`,
            detail: t`Chief of Staff`,
            icon: read?.icons.stephen ?? MessageSquareIcon,
            current: false,
            render: <Link to="/" />,
          },
          ...own.map((item) => ({
            id: item.teammateId,
            label: item.name,
            icon: read?.icons.of(item, item.state === "paused") ?? UsersIcon,
            current: search.item === item.teammateId,
            render: <Link search={{ item: item.teammateId }} to="/teammates" />,
            ...(toCheck.some(({ teammateId }) => teammateId === item.teammateId)
              ? { status: { icon: dot, label: t`Has something to check` } }
              : {}),
          })),
        ],
      },
      {
        id: "browse",
        rows: [
          {
            id: "company",
            label: t`Company`,
            icon: BuildingIcon,
            current: search.view === "company",
            render: <Link search={{ view: "company" }} to="/teammates" />,
          },
          {
            id: "directory",
            label: t`Directory`,
            icon: UsersIcon,
            current: search.view === "directory",
            render: <Link search={{ view: "directory" }} to="/teammates" />,
          },
          ...(data?.canCreate === true
            ? [
                {
                  id: "new",
                  label: t`New teammate`,
                  icon: PlusIcon,
                  current: search.view === "new",
                  render: <Link search={{ view: "new" }} to="/teammates" />,
                },
              ]
            : []),
        ],
      },
    ],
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
  const groups = useGroups({
    waiting,
    waitingItems,
    chats,
  });
  // Kept here, where it stays as the levels come and go.
  const outside = useWayOut();
  // Each area says whether one of its pages is open; at most one is.
  const teammateSection = useTeammateSection(outside, feed);
  const settingsSection = useSettingsSection(core, identity, outside);
  const brainSection = useBrainSection(identity, outside);
  const integrationsSection = useIntegrationsSection(outside);
  const section =
    teammateSection ?? settingsSection ?? brainSection ?? integrationsSection;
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
