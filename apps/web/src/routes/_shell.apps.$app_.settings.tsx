import { AppWindowIcon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { Trans, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute } from "@tanstack/react-router";

import { AppSettings } from "../apps/app-settings.tsx";
import { settingsSectionOf } from "../apps/settings-sections.ts";
import type { AppSettingsSection } from "../apps/settings-sections.ts";
import { BackPill } from "../frame/back-pill.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { BackRow } from "../frame/calm-page.tsx";
import { crumbLink } from "../frame/crumb.tsx";
import { PageLoading, PageNotLoaded } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";

// An App's settings (apps/app-settings.tsx), for everyone who opens the
// App, each section as they may see it, from "…" on the App's bar; its
// builders have the same beside the chat in its workspace. The inbox and
// the admin's pages link here for what is decided about an App: its
// versions and its connections. The sidebar keeps its main list here, so
// the way back to the App is always the page's own.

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
  const app = page.data;
  const { name } = app;
  const appName = name;
  return (
    <>
      <BackRow>
        <BackPill
          label={t`Back to ${name}`}
          render={(words) =>
            crumbLink(
              { label: name, to: "/apps/$app", params: { app: app.id } },
              { children: words }
            )
          }
          style={calmPageStyles.backPill}
        />
      </BackRow>
      {/* The page's heading, for a screen reader: the tabs show what is open. */}
      <h1 {...stylex.props(visuallyHidden)}>
        <Trans>Settings of {appName}</Trans>
      </h1>
      <AppSettings
        app={app}
        identity={identity}
        key={app.id}
        section={section}
        within="page"
      />
    </>
  );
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
  loader: async ({ context: { core }, params }) => {
    const page = await loadFromCore(
      core,
      async (session) => await session.apps.get(params.app)
    );
    return { page };
  },
});
