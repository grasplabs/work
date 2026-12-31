import type { ViewedApp } from "@grasp-os/shared/apps";
import { AppWindowIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, Navigate } from "@tanstack/react-router";

import { OpenedApp } from "../apps/app-page.tsx";
import { buildsApp } from "../apps/app-role.ts";
import type { ReadOnlyShown, WorkspaceEnv } from "../apps/app-workspace.tsx";
import {
  validateWorkspaceSearch,
  workspaceSearch,
} from "../apps/workspace-search.ts";
import type { AppSearch } from "../apps/workspace-search.ts";
import { chatPresence } from "../chat/chat-presence.ts";
import type { CoreConnection } from "../core/core-connection.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { hasChanges } from "../drafts/use-draft.ts";
import { PageLoading, PageNotLoaded } from "../frame/page-states.tsx";
import { openPreviewEarly } from "../pages/preview-opens.ts";

// An App, at one address for everyone (apps/app-page.tsx): its workspace
// for who builds it, the live App for anyone else. The live App's own
// routes past its `/` sit under `pages/` (_shell.apps.$app.pages.$.tsx,
// which draws nothing of its own, so moving between the App's routes
// keeps this page and its frame).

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
  const { app, contents, opensOn, workspace } = page.data;
  // Nothing is live yet: the address is the draft's, so publishing it never
  // turns the page under the person.
  if (
    search.env === "live" &&
    workspace !== undefined &&
    app.currentVersion === null
  ) {
    return (
      <Navigate
        params={{ app: app.id }}
        replace
        search={{ ...search, env: undefined }}
        to="/apps/$app"
      />
    );
  }
  return (
    <OpenedApp
      app={app}
      back={{ label: t`Apps`, to: "/apps" }}
      env={search.env}
      handedOver={search.chat}
      identity={identity}
      // Another App starts afresh: nothing the last one said stays.
      key={app.id}
      opensOn={opensOn}
      pages={contents.pages}
      section={search.section}
      shown={shownOf(search)}
      view={search.view ?? "preview"}
      workspace={workspace}
    />
  );
};

/**
 * Which version of `app` its workspace opens on: the live App, unless its
 * draft has changes, or there is nothing live. A draft that couldn't be read
 * opens on the draft, whose own read says why.
 */
const opensOnOf = async (
  core: CoreConnection,
  { id, currentVersion, archived }: ViewedApp
): Promise<WorkspaceEnv> => {
  if (currentVersion === null || archived) {
    return "draft";
  }
  const draft = await loadFromCore(
    core,
    async (session) => await session.drafts.get({ kind: "app", id })
  );
  return draft.state === "ready" && !hasChanges(draft.data) ? "live" : "draft";
};

/** What the workspace's preview opens on, of the route's match. */
interface WorkspaceMatch {
  context: { core: CoreConnection };
  loaderData?: Loaded<{ app: ViewedApp; opensOn: WorkspaceEnv }> | undefined;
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
    (shownOf(search) !== undefined ||
      (search.env ?? loaderData.data.opensOn) === "draft")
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
  // Grasp's chat has no place until the page says which App is open
  // (chat/chat-subject.ts): the App's own docks beside its workspace, the
  // person's beside the live App; none beside one archived or not found.
  staticData: { chat: chatPresence.hidden },
  pendingComponent: PageLoading,
  component: AppRoute,
  validateSearch: validateWorkspaceSearch,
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
      const opensOn: WorkspaceEnv = "live";
      return {
        ...loaded,
        data: { ...loaded.data, opensOn, workspace: undefined },
      };
    }
    const [{ AppWorkspace: workspace }, opensOn] = await Promise.all([
      appWorkspace(),
      opensOnOf(core, loaded.data.app),
    ]);
    return { ...loaded, data: { ...loaded.data, opensOn, workspace } };
  },
});
