// Grasp's admin frame: Damsko's AppShell, filled with the admin's places.
// Grasp's mark, the search and the fold; the Home | Inbox switch, Home
// listing the admin's places, every organization and the labs, the Inbox
// what needs Grasp; an organization's sections as a level of the sidebar
// while one of its pages is open, as the product's Settings is; the staff
// member at its foot. Readiness stands across the card's top until set
// aside for the session, as the product's AI-key banner does.

import type { GridRow } from "@grasp-os/shared/deployer/organizations";
import type { Readiness } from "@grasp-os/shared/deployer/platform";
import { AppShell } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import {
  AppShellNav,
  AppShellNavEmpty,
  AppShellProfile,
  AppShellSwitch,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import type {
  AppShellNavGroup,
  AppShellNavRow,
  AppShellTab,
} from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandList,
} from "@grasp-os/ui/components/command";
import type { CommandItems } from "@grasp-os/ui/components/command";
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@grasp-os/ui/components/dialog";
import {
  SidebarLevel,
  SidebarLevelHeader,
  SidebarLevels,
  SidebarLevelTitle,
  SidebarLevelTrigger,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuItem,
  SidebarMenuSkeleton,
  useSidebar,
} from "@grasp-os/ui/components/sidebar";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@grasp-os/ui/components/tooltip";
import {
  BellIcon,
  CircleAlertIcon,
  ClockIcon,
  BuildingIcon,
  ContrastIcon,
  HouseIcon,
  FlaskConicalIcon,
  Icon,
  LogOutIcon,
  MonitorIcon,
  MoonIcon,
  RefreshCwIcon,
  ServerIcon,
  SparklesIcon,
  SunIcon,
  WrenchIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { focusRing } from "@grasp-os/ui/lib/styles";
import { radius } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  Link,
  Outlet,
  useLocation,
  useMatch,
  useMatchRoute,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { Suspense, useEffect, useState, useSyncExternalStore } from "react";
import type { ReactNode } from "react";

import type { ClientSummary } from "../clients/summary.ts";
import { PageLoading, useLoadAgain } from "./failure.tsx";
import { GraspMark } from "./grasp-mark.ts";
import { ListFilters } from "./list-filters.tsx";
import { needsCoverage, needCount, needsOf, summaryNeedsOf } from "./needs.ts";
import type { OrgNeed } from "./needs.ts";
import type { OrgRead } from "./org-reads.ts";
import { platformCounts } from "./platform.ts";
import type { PlatformCounts } from "./platform.ts";
import { ReadinessBanner } from "./readiness-parts.tsx";
import { sectionGroups, sectionTo, sectionWords } from "./sections.ts";
import type { OrgSection } from "./sections.ts";
import { partValue, useSettled } from "./settled.tsx";
import type { Deferred, Part } from "./settled.tsx";
import { organizationOf } from "./views.ts";

/**
 * Where the sidebar keeps, in this browser, whether it is folded and which
 * of its groups are; drawn so before the page wakes (`sidebarStateScript`
 * in the root's head).
 */
export const sidebarKey = "grasp.admin.sidebar";

const styles = stylex.create({
  home: { display: "flex", borderRadius: radius.sm, color: "inherit" },
});

export interface Staff {
  name: string;
}

/** A place with a navigation of its own (an organization), a level of the sidebar while one of its pages is open. */
interface SidebarSection {
  id: string;
  clientId: string;
  title: string;
  /** Its own first page is the page shown. */
  homeCurrent: boolean;
  groups: readonly AppShellNavGroup[];
}

/** A link to one of an organization's sections, drawn as a sidebar row. */
const sectionLink = (
  clientId: string,
  section: OrgSection,
  search?: { tab: "contract" }
) => (
  <Link
    // The overview is only itself; a section holds the pages under it.
    activeOptions={{ exact: section === "overview", includeSearch: false }}
    params={{ clientId }}
    search={search}
    to={sectionTo[section]}
  />
);

/**
 * An organization's mark at its row's end, while its core isn't read: a
 * link to its Setup, which says more, said by its tooltip, folded or open.
 */
const SetupMark = ({
  clientId,
  icon,
  label,
}: {
  clientId: string;
  icon: IconData;
  label: string;
}) => (
  <Tooltip>
    <TooltipTrigger asChild>
      <SidebarMenuAction aria-label={label} asChild>
        <Link params={{ clientId }} to="/organizations/$clientId/setup">
          <Icon icon={icon} />
        </Link>
      </SidebarMenuAction>
    </TooltipTrigger>
    <TooltipContent side="end">{label}</TooltipContent>
  </Tooltip>
);

/** How many apps a company asked Grasp for, as its summary or, from an older core, its snapshot says. */
const askedOf = (entry: ClientSummary): number => {
  if (entry.state === "answered") {
    return entry.summary.asked ?? 0;
  }
  return entry.state === "older" ? entry.admin.snapshot.asked.length : 0;
};

/** How many things need Grasp, as a row's count; none at 0. */
const needsCount = (needs: number): Partial<AppShellNavRow> =>
  needs > 0
    ? {
        count: needs,
        countText: `${needs} ${needs === 1 ? "thing needs" : "things need"} Grasp`,
      }
    : {};

/**
 * What an organization's row says at its end: how many things need Grasp
 * there; or, while its core isn't read, why, as a mark that leads to its
 * Setup, which says more.
 */
const rowEnd = (
  client: GridRow,
  entry: ClientSummary | undefined,
  needs: number
): Partial<AppShellNavRow> => {
  if (
    entry === undefined ||
    entry.state === "answered" ||
    entry.state === "older"
  ) {
    return needsCount(needs);
  }
  const words = entry.state === "not_deployed" ? "not deployed" : "unreachable";
  return {
    endAction: (
      <SetupMark
        clientId={client.id}
        icon={entry.state === "not_deployed" ? ClockIcon : CircleAlertIcon}
        label={`${client.name}: ${words}. Open its Setup`}
      />
    ),
  };
};

/**
 * Try again at the end of the organizations' row while they couldn't be
 * read: reads the frame again (the page beside it reads its own).
 */
const OrganizationsAgain = () => {
  const load = useLoadAgain(false);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <SidebarMenuAction
          aria-label="Try again"
          onClick={() => {
            void load();
          }}
        >
          <Icon icon={RefreshCwIcon} />
        </SidebarMenuAction>
      </TooltipTrigger>
      <TooltipContent side="end">Try again</TooltipContent>
    </Tooltip>
  );
};

/** Every organization the frame has, in the sidebar: none while they couldn't be read (`clients` undefined), which it says. */
const organizationsGroup = (
  clients: readonly GridRow[] | undefined,
  organizations: Map<string, ClientSummary> | null,
  isAt: (to: string, fuzzy?: boolean) => boolean
): AppShellNavGroup => {
  const group = {
    id: "organizations",
    label: "Organizations",
    landmark: "Organizations",
    collapsible: true,
  };
  if (clients === undefined) {
    // One row as the others are, quiet and leading nowhere, and Try again
    // at its end, where a row's own control stands.
    return {
      ...group,
      rows: [
        {
          id: "unread",
          label: "Couldn’t load",
          icon: CircleAlertIcon,
          quiet: true,
          render: <span />,
          endAction: <OrganizationsAgain />,
        },
      ],
    };
  }
  const live = clients.filter(({ status }) => status !== "offboarded");
  return {
    ...group,
    count: live.length,
    rows: live.map((client) => {
      const entry = organizations?.get(client.id);
      const needs = entry === undefined ? 0 : needCount(summaryNeedsOf(entry));
      return {
        id: client.id,
        label: client.name,
        icon: BuildingIcon,
        render: (
          <Link
            params={{ clientId: client.id }}
            to="/organizations/$clientId"
          />
        ),
        current: isAt(`/organizations/${client.id}`),
        ...rowEnd(client, entry, needs),
      };
    }),
  };
};

const homeGroups = ({
  clients,
  organizations,
  platform,
  isAt,
}: {
  clients: readonly GridRow[] | undefined;
  organizations: Map<string, ClientSummary> | null;
  platform: PlatformCounts;
  isAt: (to: string, fuzzy?: boolean) => boolean;
}): AppShellNavGroup[] => {
  // Each company's apps asked for, added up: one asked for at two counts
  // twice. A company that doesn't share it (it turned Grasp staff access
  // off) isn't counted; one on a core from before the summary is
  // counted from its snapshot.
  const asked = [...(organizations?.values() ?? [])].reduce(
    (sum, entry) => sum + askedOf(entry),
    0
  );
  return [
    {
      id: "places",
      rows: [
        {
          id: "home",
          label: "Home",
          icon: HouseIcon,
          render: <Link to="/" />,
          current: isAt("/", false),
        },
        {
          id: "platform",
          label: "Platform",
          icon: ServerIcon,
          render: <Link to="/platform" />,
          current: isAt("/platform"),
          ...(platform.needLook > 0
            ? {
                count: platform.needLook,
                countText: `${platform.needLook} ${platform.needLook === 1 ? "company needs" : "companies need"} a look`,
              }
            : {}),
        },
        {
          id: "asked",
          label: "Apps asked for",
          icon: WrenchIcon,
          render: <Link to="/connectors" />,
          current: isAt("/connectors"),
          ...(asked > 0
            ? {
                count: asked,
                countText: `${asked} ${asked === 1 ? "app" : "apps"} asked for`,
              }
            : {}),
        },
      ],
    },
    organizationsGroup(clients, organizations, isAt),
    {
      id: "labs",
      label: "Labs",
      collapsible: true,
      rows: [
        {
          id: "research",
          label: "Interviews",
          icon: FlaskConicalIcon,
          render: <Link to="/research" />,
          current: isAt("/research"),
        },
        {
          id: "ask",
          label: "Ask Grasp",
          icon: SparklesIcon,
          render: <Link to="/ask" />,
          current: isAt("/ask"),
        },
      ],
    },
  ];
};

/**
 * The Inbox view: what needs Grasp, by organization, the most pressing
 * first, from the summaries: a row for each kind, with how many of it.
 */
const inboxGroups = (
  organizations: Map<string, ClientSummary> | null
): AppShellNavGroup[] =>
  [...(organizations?.values() ?? [])].flatMap((entry) => {
    const needs = summaryNeedsOf(entry);
    const { id, name } = entry.client;
    return needs.length === 0
      ? []
      : [
          {
            id: `inbox-${id}`,
            label: name,
            count: needCount(needs),
            rows: needs.map((need, at) => ({
              id: `${id}-${String(at)}`,
              label: need.sidebar ?? need.text,
              quiet: true,
              render: sectionLink(id, need.section, need.search),
              ...needsCount(need.count),
            })),
          },
        ];
  });

/**
 * An organization's sections, as a level of the sidebar while one of its
 * pages is open, each with how many of `needs` wait there.
 */
const organizationSection = (
  client: GridRow,
  needs: readonly OrgNeed[],
  pathname: string
): SidebarSection => {
  const waiting = new Map<OrgSection, number>();
  for (const need of needs) {
    waiting.set(need.section, (waiting.get(need.section) ?? 0) + need.count);
  }
  const base = `/organizations/${client.id}`;
  const row = (section: OrgSection): AppShellNavRow => {
    const path = sectionTo[section].replace("/organizations/$clientId", base);
    return {
      id: section,
      label: sectionWords[section].title,
      icon: sectionWords[section].icon,
      render: sectionLink(client.id, section),
      current:
        section === "overview" ? pathname === base : pathname.startsWith(path),
      ...needsCount(waiting.get(section) ?? 0),
    };
  };
  return {
    id: `organization:${client.id}`,
    clientId: client.id,
    title: client.name,
    homeCurrent: pathname === base,
    groups: [
      { id: "overview", rows: [row("overview")] },
      ...sectionGroups.map((group) => ({
        id: group.id,
        label: group.label,
        rows: group.sections.map(row),
      })),
    ],
  };
};

// The admin's look follows the system unless staff chose one here; kept in
// this browser, read by public/theme.js before the first paint.
const themeKey = "grasp.admin.theme";
const themeListeners = new Set<() => void>();
// The choice made in this page, which stands even where storage refuses it.
let chosenTheme: string | null = null;
const readTheme = (): string => {
  if (chosenTheme !== null) {
    return chosenTheme;
  }
  try {
    return localStorage.getItem(themeKey) ?? "system";
  } catch {
    return "system";
  }
};
const chooseTheme = (mode: string) => {
  chosenTheme = mode;
  try {
    localStorage.setItem(themeKey, mode);
  } catch {
    // Kept for this page only.
  }
  const dark =
    mode === "dark" ||
    (mode === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
  document.documentElement.dataset.mode = mode;
  for (const listener of themeListeners) {
    listener();
  }
};
const onTheme = (listener: () => void) => {
  themeListeners.add(listener);
  return () => {
    themeListeners.delete(listener);
  };
};

/** Staff at the sidebar's foot: their name, or, when it couldn't be read, who they are. */
const StaffMenu = ({ staff }: { staff: Staff | undefined }) => {
  const theme = useSyncExternalStore(onTheme, readTheme, () => "system");
  return (
    <AppShellProfile
      detail={staff === undefined ? undefined : "Grasp staff"}
      entries={[
        {
          theme: {
            label: "Appearance",
            icon: ContrastIcon,
            value: theme,
            choices: [
              { label: "Light", value: "light", icon: SunIcon },
              { label: "Dark", value: "dark", icon: MoonIcon },
              { label: "System", value: "system", icon: MonitorIcon },
            ],
            onValueChange: chooseTheme,
          },
        },
        "separator",
        {
          action: {
            label: "Sign out",
            icon: LogOutIcon,
            destructive: true,
            href: "/cdn-cgi/access/logout",
          },
        },
      ]}
      name={staff?.name ?? "Grasp staff"}
    />
  );
};

/** Find an organization or a place by name: the sidebar's search, and ⌘K. */
const Search = ({
  open,
  onOpenChange,
  clients,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Undefined when they couldn't be read, which a search that finds nothing says. */
  clients: readonly GridRow[] | undefined;
}) => {
  const navigate = useNavigate();
  const items: CommandItems = [
    {
      type: "group",
      label: "Organizations",
      items: (clients ?? [])
        .filter(({ status }) => status !== "offboarded")
        .map((client) => ({
          value: `org:${client.id}`,
          label: client.name,
          icon: BuildingIcon,
        })),
    },
    {
      type: "group",
      label: "Places",
      items: [
        { value: "/", label: "Home", icon: HouseIcon },
        { value: "/inbox", label: "Inbox", icon: BellIcon },
        { value: "/ask", label: "Ask Grasp", icon: SparklesIcon },
        {
          value: "/platform/maintenance",
          label: "Maintenance",
          icon: WrenchIcon,
        },
        {
          value: "/platform/offboarded",
          label: "Offboarded organizations",
          icon: BuildingIcon,
        },
        { value: "/platform", label: "Platform", icon: ServerIcon },
        { value: "/platform/releases", label: "Releases", icon: ServerIcon },
        { value: "/research", label: "Interviews", icon: FlaskConicalIcon },
        { value: "/connectors", label: "Apps asked for", icon: WrenchIcon },
        {
          value: "/new-organization",
          label: "New organization",
          icon: BuildingIcon,
        },
      ],
    },
  ];
  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogContent>
        <DialogTitle>Search</DialogTitle>
        <Command
          items={items}
          onAction={async (value) => {
            onOpenChange(false);
            await (value.startsWith("org:")
              ? navigate({
                  to: "/organizations/$clientId",
                  params: { clientId: value.slice(4) },
                })
              : navigate({ to: value }));
          }}
        >
          <CommandInput placeholder="Find an organization or a place" />
          <CommandEmpty>
            {clients === undefined
              ? "Couldn’t load the organizations."
              : "Nothing by that name."}
          </CommandEmpty>
          <CommandList />
        </Command>
      </DialogContent>
    </Dialog>
  );
};

/**
 * What waits in the open organization's sections: in full from its page's
 * own read of its core once that is in, so the level follows the page as
 * it is read again; from its summary until then.
 */
const levelNeeds = (
  entry: ClientSummary | undefined,
  openRead: OrgRead | undefined
): OrgNeed[] => {
  if (openRead !== undefined) {
    return needsOf(organizationOf(openRead.admin));
  }
  return entry === undefined ? [] : summaryNeedsOf(entry);
};

type View = "home" | "inbox";

/** The sidebar's two views: Home, and the Inbox of what needs Grasp, its count as the bell's dot. */
const viewTabs = (waiting: number): AppShellTab[] => [
  { value: "home", label: "Browse", icon: HouseIcon },
  {
    value: "inbox",
    label: "Inbox",
    icon: BellIcon,
    count: waiting,
    countText: `${waiting} ${waiting === 1 ? "thing needs" : "things need"} Grasp`,
  },
];

/** A place's level: Back and its name as one row, then its rows. */
const SectionLevel = ({ section }: { section: SidebarSection }) => (
  <SidebarLevel value={section.id}>
    <SidebarLevelHeader>
      <SidebarLevelTrigger asChild value="main">
        <Link to="/" />
      </SidebarLevelTrigger>
      <SidebarLevelTitle asChild isActive={section.homeCurrent}>
        <Link
          activeOptions={{ exact: true, includeSearch: false }}
          params={{ clientId: section.clientId }}
          to="/organizations/$clientId"
        >
          <Icon icon={BuildingIcon} />
          {section.title}
        </Link>
      </SidebarLevelTitle>
    </SidebarLevelHeader>
    <AppShellNav aria-label={section.title} groups={section.groups} />
  </SidebarLevel>
);

/** The sidebar's view: kept by the frame, so it stays as the organizations come in. */
interface SidebarState {
  view: View;
  setView: (view: View) => void;
}

interface SidebarProps {
  /** Undefined when they couldn't be read. */
  clients: readonly GridRow[] | undefined;
  summaries: readonly ClientSummary[] | null;
  platform: PlatformCounts;
  /** Undefined when they couldn't be read. */
  staff: Staff | undefined;
  state: SidebarState;
}

/** The main list, and while one of its pages is open an organization's level in its place. */
const Levels = ({
  section,
  children,
}: {
  section: SidebarSection | undefined;
  children: ReactNode;
}) => {
  // The last level stays (unseen) after staff leave it, so the main list
  // comes back in from the way they went.
  const [last, setLast] = useState(section);
  if (section !== undefined && section !== last) {
    setLast(section);
  }
  const shown = section ?? last;
  return (
    <SidebarLevels value={section?.id ?? "main"}>
      <SidebarLevel value="main">{children}</SidebarLevel>
      {shown === undefined ? null : (
        <SectionLevel key={shown.id} section={shown} />
      )}
    </SidebarLevels>
  );
};

const InboxStatus = ({
  summaries,
  waiting,
}: {
  summaries: readonly ClientSummary[] | null;
  waiting: number;
}) => {
  if (summaries === null) {
    return <AppShellNavEmpty>Inbox unavailable</AppShellNavEmpty>;
  }
  const { partial, note } = needsCoverage(summaries);
  if (!partial && waiting === 0) {
    return <AppShellNavEmpty>No items need attention.</AppShellNavEmpty>;
  }
  return partial ? <AppShellNavEmpty>{note}</AppShellNavEmpty> : null;
};

const SidebarBody = ({
  clients,
  summaries,
  platform,
  staff,
  state: { view, setView },
  openRead,
}: SidebarProps & { openRead: OrgRead | undefined }) => {
  const router = useRouter();
  const matchRoute = useMatchRoute();
  const { pathname } = useLocation();
  const { setOpenMobile } = useSidebar();
  useEffect(
    () =>
      router.subscribe("onBeforeNavigate", () => {
        setOpenMobile(false);
      }),
    [router, setOpenMobile]
  );
  const organizations =
    summaries === null
      ? null
      : new Map(summaries.map((entry) => [entry.client.id, entry]));
  const isAt = (to: string, fuzzy = true) =>
    matchRoute({ to, fuzzy }) !== false;
  const inbox = inboxGroups(organizations);
  const waiting = inbox.reduce((sum, group) => sum + (group.count ?? 0), 0);
  const open = useMatch({
    from: "/organizations/$clientId",
    shouldThrow: false,
  })?.loaderData;
  const shown = open?.state === "open" ? open.client : undefined;
  const groups =
    view === "inbox"
      ? [
          {
            id: "inbox-overview",
            rows: [
              {
                id: "inbox",
                label: "Open inbox",
                icon: BellIcon,
                render: <Link to="/inbox" />,
                current: isAt("/inbox"),
              },
            ],
          },
          ...inbox,
        ]
      : homeGroups({ clients, organizations, platform, isAt });
  return (
    <>
      <Levels
        section={
          shown === undefined
            ? undefined
            : organizationSection(
                shown,
                levelNeeds(organizations?.get(shown.id), openRead),
                pathname
              )
        }
      >
        <AppShellSwitch
          aria-label="Views"
          onValueChange={(next) => {
            if (next === "home" || next === "inbox") {
              setView(next);
            }
          }}
          tabs={viewTabs(waiting)}
          value={view}
        >
          <AppShellNav
            aria-label={view === "inbox" ? "Inbox" : "Main"}
            groups={groups}
          >
            {view === "inbox" ? (
              <InboxStatus summaries={summaries} waiting={waiting} />
            ) : null}
          </AppShellNav>
        </AppShellSwitch>
      </Levels>
      <StaffMenu staff={staff} />
    </>
  );
};

/** The sidebar once the open organization's page has read its core. */
const SettledOpen = ({
  read,
  ...props
}: SidebarProps & { read: Deferred<OrgRead> }) => (
  <SidebarBody {...props} openRead={useSettled(read)} />
);

/**
 * The sidebar, and while an organization's page is open, its level drawn
 * from that page's own read of its core (`read`), so what waits where
 * follows the page as it is read again; from its summary until it
 * is in.
 */
const AdminSidebar = (props: SidebarProps) => {
  const open = useMatch({
    from: "/organizations/$clientId",
    shouldThrow: false,
  })?.loaderData;
  const read = open?.state === "open" ? open.read : undefined;
  if (read === undefined) {
    return <SidebarBody {...props} openRead={undefined} />;
  }
  return (
    <Suspense fallback={<SidebarBody {...props} openRead={undefined} />}>
      <SettledOpen {...props} read={read} />
    </Suspense>
  );
};

const SettledSidebar = ({
  summaries,
  ...rest
}: Omit<SidebarProps, "summaries"> & {
  summaries: Deferred<ClientSummary[] | null>;
}) => <AdminSidebar {...rest} summaries={useSettled(summaries)} />;

// Readiness set aside for this session: a standing item staff know of
// needn't stand over every page, as the product's AI-key banner across
// the card's top never pushes a page down.
const readinessKey = "grasp.admin.readiness-aside";
const asideNow = (): boolean => {
  try {
    return sessionStorage.getItem(readinessKey) !== null;
  } catch {
    return false;
  }
};

/** What stops an organization being onboarded, across the top of the frame, until set aside. */
const ReadinessAcross = ({
  readiness,
}: {
  readiness: Deferred<Readiness | null>;
}) => {
  const read = useSettled(readiness);
  const [aside, setAside] = useState(asideNow);
  if (aside || read === null) {
    return null;
  }
  return (
    <ReadinessBanner
      onClose={() => {
        try {
          sessionStorage.setItem(readinessKey, "1");
        } catch {
          // Set aside for this page only.
        }
        setAside(true);
      }}
      readiness={read}
    />
  );
};

/**
 * The admin's frame around its pages, whatever of its own reads failed:
 * organizations that couldn't be read say so in the sidebar, and staff
 * that couldn't be read leave the profile its default name.
 */
export const AdminFrame = ({
  clients,
  summaries,
  staff,
  readiness,
}: {
  clients: Part<GridRow[]>;
  summaries: Deferred<ClientSummary[] | null>;
  staff: Part<Staff>;
  readiness: Deferred<Readiness | null>;
}) => {
  const atInbox = useLocation({
    select: (location) => location.pathname === "/inbox",
  });
  const [lastInbox, setLastInbox] = useState(atInbox);
  const [view, setView] = useState<View>(atInbox ? "inbox" : "home");
  // Follow navigation into and out of Inbox. Staff can still browse either
  // sidebar tab without leaving the page they are working on.
  if (lastInbox !== atInbox) {
    setLastInbox(atInbox);
    setView(atInbox ? "inbox" : "home");
  }
  const [searching, setSearching] = useState(false);
  const sidebar = {
    clients: partValue(clients),
    platform: platformCounts(partValue(clients) ?? []),
    staff: partValue(staff),
    state: { view, setView },
  };
  return (
    <AppShell
      banner={
        <Suspense fallback={null}>
          <ReadinessAcross readiness={readiness} />
        </Suspense>
      }
      mark={
        <Link
          onClick={() => {
            setView("home");
          }}
          to="/"
          {...stylex.props(styles.home, focusRing)}
        >
          <Icon icon={GraspMark} label="Grasp admin" />
        </Link>
      }
      onSearchOpenChange={setSearching}
      searchOpen={searching}
      sidebar={
        <Suspense fallback={<AdminSidebar {...sidebar} summaries={null} />}>
          <SettledSidebar {...sidebar} summaries={summaries} />
        </Suspense>
      }
      storageKey={sidebarKey}
    >
      <ListFilters>
        <Outlet />
      </ListFilters>
      <Search
        clients={sidebar.clients}
        onOpenChange={setSearching}
        open={searching}
      />
    </AppShell>
  );
};

/** How many organizations the sidebar's skeleton stands in for. */
const loadingEntries = 6;

/** The frame while the admin's own records come, before the first page shows. */
export const FrameLoading = () => (
  <AppShell
    mark={<Icon icon={GraspMark} label="Grasp admin" />}
    onSearchOpenChange={() => {
      // Nothing to search while the admin's records come.
    }}
    sidebar={
      <AppShellNav
        aria-label="Main"
        groups={[
          {
            id: "loading",
            rows: [],
            content: (
              <SidebarMenu aria-busy>
                {Array.from({ length: loadingEntries }, (_, entry) => (
                  <SidebarMenuItem key={entry}>
                    <SidebarMenuSkeleton showIcon />
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            ),
          },
        ]}
      />
    }
    storageKey={sidebarKey}
  >
    <PageLoading />
  </AppShell>
);
