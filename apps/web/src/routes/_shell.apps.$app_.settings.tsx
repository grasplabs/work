import type { ViewedApp } from "@grasp-os/shared/apps";
import { errorCodeOf } from "@grasp-os/shared/errors";
import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { AppWindowIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { buildsApp } from "../apps/app-role.ts";
import { AppManagement, AppSettings } from "../apps/app-settings.tsx";
import { settingsSectionOf } from "../apps/settings-sections.ts";
import type { AppSettingsSection } from "../apps/settings-sections.ts";
import { useChatPage } from "../chat/global-chat.tsx";
import { loadFromCore } from "../core/load-from-core.tsx";
import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { crumbLink } from "../frame/crumb.tsx";
import { PageLoading, PageNotLoaded } from "../frame/page-states.tsx";

// An App's settings (apps/app-settings.tsx), for everyone who opens the
// App, each section as they may see it, from "…" on the App's bar; its
// builders have the same beside the chat in its workspace. The inbox and
// the admin's pages link here for what is decided about an App: its
// versions and its connections. The sidebar keeps its main list here, so
// the way back to the App is always the page's own.

/** The settings of `app`, or what an admin may manage of one they can't open. */
const SettingsOfApp = ({
  app,
  managementOnly,
  identity,
  section,
}: {
  app: ViewedApp;
  managementOnly: boolean;
  identity: Identity;
  section: AppSettingsSection | undefined;
}) => {
  const { t } = useLingui();
  const { id, name } = app;
  // The person's own chat is told which App they have open, if they may
  // open it.
  useChatPage(
    managementOnly || app.archived ? undefined : { kind: "app", id },
    name,
    "reading"
  );
  const back = managementOnly ? t`Back to Apps` : t`Back to ${name}`;
  return (
    <>
      <BackRow>
        <BackPill
          label={back}
          render={(words) =>
            crumbLink(
              managementOnly
                ? { label: t`Apps`, to: "/apps" }
                : { label: name, to: "/apps/$app", params: { app: app.id } },
              { children: words }
            )
          }
          style={calmPageStyles.backPill}
        />
      </BackRow>
      {/* The page's heading, for a screen reader: the tabs show what is open. */}
      <h1 {...stylex.props(visuallyHidden)}>
        <Trans>Settings of {name}</Trans>
      </h1>
      {managementOnly ? (
        <AppManagement app={app} identity={identity} key={app.id} />
      ) : (
        <AppSettings
          app={app}
          identity={identity}
          key={app.id}
          section={section}
          within="page"
        />
      )}
    </>
  );
};

const AppSettingsPage = () => {
  const { page } = Route.useLoaderData();
  const { section } = Route.useSearch();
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
  return <SettingsOfApp {...page.data} identity={identity} section={section} />;
};
export const Route = createFileRoute("/_shell/apps/$app_/settings")({
  pendingComponent: PageLoading,
  component: AppSettingsPage,
  // The section to open; any other value (an old or hand-typed address)
  // opens General. Always set, as the address's own would otherwise pass
  // through unchecked (the root route reads the search raw).
  validateSearch: (
    search: Record<string, unknown>
  ): { section?: AppSettingsSection | undefined } => ({
    section: settingsSectionOf(search.section),
  }),
  // Check access before showing a previously visited section.
  preload: false,
  loader: {
    staleReloadMode: "blocking",
    handler: async ({ context: { core, identity }, params }) => {
      const page = await loadFromCore(core, async (session) => {
        try {
          return {
            app: await session.apps.get(params.app),
            managementOnly: false,
          };
        } catch (error) {
          if (
            errorCodeOf(error) !== "app.unreadable" ||
            !canBuild(identity.role) ||
            identity.guest === true
          ) {
            throw error;
          }
          // The listing carries only metadata. A share as a builder
          // doesn't entitle someone to manage an unreadable App.
          const listed = await session.apps.list();
          const app = listed.find(({ id }) => id === params.app);
          if (
            app === undefined ||
            !buildsApp(app) ||
            (app.owner !== identity.userId && !isAdmin(identity.role))
          ) {
            throw error;
          }
          return { app, managementOnly: true };
        }
      });
      return { page };
    },
  },
});
