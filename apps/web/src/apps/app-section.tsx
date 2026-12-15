import type { Identity } from "@grasp-os/shared/rpc";
import type { AppShellNavRow } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import {
  AppWindowIcon,
  CableIcon,
  ClockIcon,
  CodeIcon,
  DatabaseIcon,
  LinkIcon,
  SettingsIcon,
  UsersIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { Link, useLocation, useMatch } from "@tanstack/react-router";

import type { SidebarSection } from "../frame/sidebar.tsx";
import { isAppPath } from "../pages/app-address.ts";
import { ProcessGlyph } from "../workflows/business-process.tsx";
import { preloadAppCode } from "./app-code-load.ts";
import { buildsApp } from "./app-role.ts";
import type { WorkspaceView } from "./app-workspace.tsx";
import { sectionLabels, shownSections } from "./settings-sections.ts";
import type { AppSettingsSection } from "./settings-sections.ts";
import { workspaceSearch } from "./workspace-search.ts";

// An App's workspace as the sidebar's section, while one who builds it has
// it open, as an agent's page and Settings are (frame/app-sidebar.tsx): Back to the Apps and the App's mark and name as one press (the name
// opens the App itself), then its views (Code, Data) and its settings'
// sections as rows. They are the workspace's
// own addresses (`?view=`, `?section=`), so a row is a link the page reads.
// It takes the views out of the App's bar, which keeps the preview's own
// controls (preview-controls.tsx) and Share; and the settings' tabs out of
// Settings. Whoever only
// uses the App gets the live App, with no section: the main list stays.

/** Each settings section's icon, as its row shows it. */
const sectionIcons: Readonly<Record<AppSettingsSection, IconData>> = {
  general: SettingsIcon,
  sharing: UsersIcon,
  history: ClockIcon,
  connections: CableIcon,
  webhooks: LinkIcon,
};

/** The App's workspace, as the sidebar's section; undefined anywhere else. */
export const useAppSection = (
  identity: Identity
): SidebarSection | undefined => {
  const { t, i18n } = useLingui();
  const match = useMatch({ from: "/_shell/apps/$app", shouldThrow: false });
  const page = match?.loaderData;
  const app = page?.state === "ready" ? page.data.app : undefined;
  const builds = app !== undefined && buildsApp(app);
  const { pathname } = useLocation();
  // Only while this App's page is being opened or shows, at any of the App's
  // own routes: leaving it, the sidebar's own list marks the page being
  // opened (current-page.ts).
  if (
    match === undefined ||
    !isAppPath(
      { root: match.pathname, sub: `${match.pathname}/pages` },
      pathname
    ) ||
    app === undefined ||
    !builds
  ) {
    return undefined;
  }
  const search = workspaceSearch(match);
  const { name } = app;
  const view: WorkspaceView = search.view ?? "preview";
  const section = search.section ?? "general";
  const held = { env: search.env };
  const viewRow = (
    each: WorkspaceView,
    label: string,
    icon: IconData
  ): AppShellNavRow => ({
    id: each,
    label,
    icon,
    render: (
      <Link
        params={{ app: app.id }}
        replace
        search={{
          ...held,
          view: each === "preview" ? undefined : each,
        }}
        to="/apps/$app"
        // Code's file comes as its row is pointed at, ahead of the click.
        {...(each === "code"
          ? { onFocus: preloadAppCode, onPointerEnter: preloadAppCode }
          : {})}
      />
    ),
    current: view === each,
  });
  const sections = shownSections(app, identity);
  return {
    id: `app/${app.id}`,
    title: name,
    ...(app.process === null
      ? { icon: AppWindowIcon }
      : { mark: <ProcessGlyph process={app.process} /> }),
    navLabel: t`${name}'s workspace`,
    back: {
      label: t`Apps`,
      link: <Link activeOptions={{ exact: true }} to="/apps" />,
    },
    // Back and its name as one press: the name opens the App itself, its preview.
    home: (lead, title) => (
      <Link
        activeOptions={{ exact: true }}
        params={{ app: app.id }}
        replace
        search={held}
        to="/apps/$app"
      >
        {lead}
        {title}
      </Link>
    ),
    homeCurrent: view === "preview",
    groups: [
      {
        id: "views",
        rows: [
          viewRow(
            "code",
            t({ message: "Code", context: "an app's workspace view" }),
            CodeIcon
          ),
          viewRow(
            "data",
            t({ message: "Data", context: "an app's workspace view" }),
            DatabaseIcon
          ),
        ],
      },
      {
        id: "settings",
        label: t({ message: "Settings", context: "an app's workspace view" }),
        rows: sections.map((each) => ({
          id: each,
          label: i18n._(sectionLabels[each]),
          icon: sectionIcons[each],
          render: (
            <Link
              params={{ app: app.id }}
              replace
              search={{ ...held, view: "settings", section: each }}
              to="/apps/$app"
            />
          ),
          current: view === "settings" && section === each,
        })),
      },
    ],
  };
};
