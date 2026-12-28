import { catalogGroups } from "@grasp-os/shared/connect-names";
import type { CatalogGroup } from "@grasp-os/shared/connect-names";
import {
  AppWindowIcon,
  CableIcon,
  CircleHelpIcon,
  ClipboardListIcon,
  CodeIcon,
  CoinsIcon,
  DatabaseIcon,
  FileIcon,
  ImageIcon,
  ListChecksIcon,
  MailIcon,
  MessageCircleIcon,
  PencilIcon,
  SparklesIcon,
  TagIcon,
  TrendingUpIcon,
  UserSparklesIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useMatch } from "@tanstack/react-router";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { WayOut } from "../frame/way-out.tsx";
import type { Outside } from "../frame/way-out.tsx";
import { connectorsOf } from "./connectors.ts";
import { groupLabel } from "./groups.ts";

// Connectors as the sidebar's section while the person is in it, as
// Settings and the Brain are (frame/app-sidebar.tsx): its name
// opens the overview, Back returns to the page they came from, and each
// kind of app is a row that opens that kind whole on the overview
// (`?group=`).

/** Each kind of app's icon, as its row shows it. */
const kindIcons: Readonly<Record<CatalogGroup, IconData>> = {
  "Email and calendar": MailIcon,
  "Files and documents": FileIcon,
  Chat: MessageCircleIcon,
  CRM: UsersIcon,
  "Finance and accounting": CoinsIcon,
  HR: UserSparklesIcon,
  Signing: PencilIcon,
  Marketing: TrendingUpIcon,
  Support: CircleHelpIcon,
  "Projects and tasks": ClipboardListIcon,
  "Forms and surveys": ListChecksIcon,
  "Data and analytics": DatabaseIcon,
  AI: SparklesIcon,
  Commerce: TagIcon,
  "Design and media": ImageIcon,
  "Developer tools": CodeIcon,
  Other: AppWindowIcon,
};

/**
 * Which kinds hold an app, by the same rule as the kind's own page: every
 * app of that kind, connected or not, so a kind stays listed once all its
 * apps are connected.
 */
const availableKinds = (
  entries: Parameters<typeof connectorsOf>[0],
  connections: Parameters<typeof connectorsOf>[1]
): Set<CatalogGroup> => {
  const kinds = new Set<CatalogGroup>();
  for (const connector of connectorsOf(entries, connections)) {
    kinds.add(connector.group);
  }
  return kinds;
};

/** Connectors' kinds of app, as the sidebar's section; undefined outside Connectors. */
export const useConnectorsSection = (
  outside: Outside | undefined
): SidebarSection | undefined => {
  const { t, i18n } = useLingui();
  // The page being opened, from the click on: its kind in the address.
  const { pathname, search } = useLocation();
  const overview = useMatch({
    from: "/_shell/connectors/",
    shouldThrow: false,
  });
  // An app's page reads the same catalog and connections, so its kinds match the overview's.
  const app = useMatch({
    from: "/_shell/connectors/$connector",
    shouldThrow: false,
  });
  const inConnectors =
    pathname === "/connectors" || pathname.startsWith("/connectors/");
  if (!inConnectors) {
    return undefined;
  }
  const read = overview?.loaderData ?? app?.loaderData;
  const catalog = read?.catalog;
  const connections = read?.connections;
  const entries = catalog?.state === "ready" ? catalog.data.entries : [];
  const chosen = catalogGroups.find((group) => group === search.group);
  const available = availableKinds(
    entries,
    connections?.state === "ready" ? connections.data : []
  );
  const kinds =
    entries.length === 0
      ? catalogGroups
      : catalogGroups.filter((group) => available.has(group));
  return {
    id: "connectors",
    title: t`Connectors`,
    icon: CableIcon,
    // Its name opens the overview: no Overview row of its own.
    home: (lead, title) => (
      <Link activeOptions={{ exact: true }} to="/connectors">
        {lead}
        {title}
      </Link>
    ),
    homeCurrent: pathname === "/connectors" && chosen === undefined,
    back: {
      label: t`Back`,
      link: <WayOut outside={outside} />,
    },
    groups: [
      {
        id: "kinds",
        label: t`Kinds of app`,
        rows: kinds.map((group) => ({
          id: group,
          label: i18n._(groupLabel[group]),
          icon: kindIcons[group],
          render: <Link search={{ group }} to="/connectors" />,
          current: chosen === group,
        })),
      },
    ],
    navLabel: t`Kinds of app`,
  };
};
