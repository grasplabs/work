import type { ViewedApp } from "@grasp-os/shared/apps";
import { AppWindowIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { OpenedApp } from "../apps/app-page.tsx";
import { buildsApp } from "../apps/app-role.ts";
import type { ReadOnlyShown, WorkspaceView } from "../apps/app-workspace.tsx";
import type { PreviewWidth } from "../apps/preview-controls.tsx";
import { settingsSectionOf } from "../apps/settings-sections.ts";
import type { AppSettingsSection } from "../apps/settings-sections.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import type { CoreConnection } from "../core-connection.ts";
import { PageLoading, PageNotLoaded } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { openPreviewEarly } from "../pages/preview-opens.ts";

// An App, at one address for everyone (apps/app-page.tsx): its workspace
// for who builds it, the live App for anyone else. The live App's own
// routes past its `/` sit under `pages/` (_shell.apps.$app.pages.$.tsx,
// which draws nothing of its own, so moving between the App's routes
// keeps this page and its frame).

/** What the address asks of the workspace, as `validateSearch` read it. */
type AppSearch = ReturnType<typeof validateSearch>;

/** What the workspace reads under `pages/`: nothing. */
const noSearch: AppSearch = {};

/**
 * What the address asks of the workspace: only at the App's own
 * `/apps/<id>`. `validateSearch` reads the search under `pages/` too (its
 * splat is among the match's params there), but that search is the
 * App's (pages/app-address.ts), so a link into the App never opens
 * the workspace in another view, version or chat.
 */
const workspaceSearch = ({
  params,
  search,
}: {
  params: { app: string };
  search: AppSearch;
}): AppSearch => ("_splat" in params ? noSearch : search);

/** What the preview shows read-only, as the address names it: a point first. */
const shownOf = ({ point, version }: AppSearch): ReadOnlyShown | undefined => {
  if (point !== undefined) {
    return { point };
  }
  return version === undefined ? undefined : { version };
};

const AppRoute = () => {
  const page = Route.useLoaderData();
  const search = Route.useMatch({ select: workspaceSearch });
  const { identity } = Route.useRouteContext();
  const { t } = useLingui();
  if (page.state !== "ready") {
    return (
      <PageNotLoaded
        crumbs={[{ label: t`Apps`, to: "/apps" }, { label: t`App` }]}
        icon={AppWindowIcon}
        notFound={t`App not found`}
        page={page}
      />
    );
  }
  const { app, contents, workspace } = page.data;
  return (
    <OpenedApp
      app={app}
      back={{ label: t`Apps`, to: "/apps" }}
      env={search.env ?? "draft"}
      handedOver={search.chat}
      identity={identity}
      // Another App starts afresh: nothing the last one said stays.
      key={app.id}
      pages={contents.pages}
      section={search.section}
      shown={shownOf(search)}
      view={search.view ?? "preview"}
      workspace={workspace}
    />
  );
};

/** A view other than the preview named in an address; anything else is the preview. */
const viewOf = (
  value: unknown
): Exclude<WorkspaceView, "preview"> | undefined =>
  value === "code" || value === "data" || value === "settings"
    ? value
    : undefined;

/** A whole number from an address: a checkpoint's or a version's. */
const whole = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0
    ? value
    : undefined;

/**
 * What the workspace reads from the address; any other value (an old or
 * hand-typed address) shows the preview, or General. The search and hash
 * under `pages/` are the App's (pages/app-address.ts), read raw, and none
 * of the workspace's (`workspaceSearch`).
 */
const validateSearch = (
  search: Record<string, unknown>
): {
  view?: Exclude<WorkspaceView, "preview"> | undefined;
  section?: AppSettingsSection | undefined;
  chat?: string | undefined;
  env?: "live" | undefined;
  point?: number | undefined;
  version?: number | undefined;
  width?: Exclude<PreviewWidth, "desktop"> | undefined;
} => ({
  view: viewOf(search.view),
  section: settingsSectionOf(search.section),
  // The chat the person came from, building the App in Grasp's chat: the
  // workspace makes it the App's. Core checks it is theirs on each read.
  chat: typeof search.chat === "string" ? search.chat : undefined,
  // The live App rather than the draft, in Preview, Code and Data.
  env: search.env === "live" ? "live" : undefined,
  // A checkpoint of the draft, or a version, the preview shows read-only
  // (History's Preview).
  point: whole(search.point),
  version: whole(search.version),
  // How wide the preview is drawn (preview-controls.tsx): a desktop's
  // unless it names another.
  width:
    search.width === "tablet" || search.width === "phone"
      ? search.width
      : undefined,
});

/** What the workspace's preview opens on, of the route's match. */
interface WorkspaceMatch {
  context: { core: CoreConnection };
  loaderData?: Loaded<{ app: ViewedApp }> | undefined;
  params: { app: string };
  search: AppSearch;
}

/**
 * Coming to the workspace of an App the person builds, its preview opens
 * now, beside the first render and the reads the frame waits for
 * (pages/preview-opens.ts), unless it shows what the team sees. Only a
 * visit opens, never the card's preload as it is pointed at. A workspace
 * that stays (`stays`: another view, or straight from another App's
 * workspace, which the router counts as staying) opens again only for
 * another App or another state of it.
 */
const openWorkspacePreview = (match: WorkspaceMatch, stays: boolean): void => {
  const {
    context: { core },
    loaderData,
  } = match;
  const search = workspaceSearch(match);
  if (
    loaderData?.state === "ready" &&
    buildsApp(loaderData.data.app) &&
    !loaderData.data.app.archived &&
    search.env === undefined
  ) {
    openPreviewEarly(
      core,
      { app: loaderData.data.app.id, ...shownOf(search) },
      { unlessLast: stays }
    );
  }
};

/** The workspace entered: its preview opens (`openWorkspacePreview`). */
const enterWorkspace = (match: WorkspaceMatch): void => {
  openWorkspacePreview(match, false);
};

/** The workspace stays: its preview opens for another App or state alone. */
const stayInWorkspace = (match: WorkspaceMatch): void => {
  openWorkspacePreview(match, true);
};

export const Route = createFileRoute("/_shell/apps/$app")({
  // Grasp's chat is no part of the live App; for its builders, the App's
  // chat docks beside the workspace, about it (chat/chat-subject.ts).
  staticData: { chat: chatPresence.hidden },
  pendingComponent: PageLoading,
  component: AppRoute,
  validateSearch,
  // Moving between the App's own routes (`pages/`), or the workspace's
  // views, reads nothing again: the frame routes them. Coming to it reads
  // again, but for what was read a moment ago (its card preloads it as it
  // is pointed at, fresh for the router's half a minute); loading the App
  // again (`invalidate`) always does.
  shouldReload: ({ cause }) => (cause === "enter" ? undefined : false),
  onEnter: enterWorkspace,
  onStay: stayInWorkspace,
  loader: async ({ context: { core, appWorkspace }, params }) => {
    const loaded = await loadFromCore(core, async (session) => {
      const [app, contents] = await Promise.all([
        session.apps.get(params.app),
        session.apps.contents(params.app),
      ]);
      return { app, contents };
    });
    if (loaded.state !== "ready") {
      return loaded;
    }
    // The workspace's file with the App, for one who builds it, its
    // component handed to the page, which draws it in the route's first
    // render: the page's fade lands on the workspace, never on a loading
    // view. One who only uses the App loads none of it. A file that didn't
    // come fails the page, which says so with Try again, and is never kept
    // as a page read ahead.
    if (!buildsApp(loaded.data.app)) {
      return { ...loaded, data: { ...loaded.data, workspace: undefined } };
    }
    const { AppWorkspace: workspace } = await appWorkspace();
    return { ...loaded, data: { ...loaded.data, workspace } };
  },
});
