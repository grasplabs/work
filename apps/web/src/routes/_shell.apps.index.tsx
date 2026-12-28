import { PageHeader } from "@grasp-os/ui/components/page-header";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { AppsOverview } from "../apps/apps-overview.tsx";
import { loadFromCore } from "../core/load-from-core.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { LoadingLines, PageNotLoaded } from "../frame/page-states.tsx";
import { noneIfRefused } from "../workflows/reads.ts";

// The Apps page (apps/apps-overview.tsx): the Apps the person can open,
// one read (`apps.overview`) that has each App with what its current
// version holds and how the person reaches it, for its tab.

const AppsPage = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  if (page.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Apps` }]} page={page} />;
  }
  return <AppsOverview listed={page.data} viewer={identity} />;
};

/** The Apps while they are read: the title, and their rows waiting as lines. */
const AppsPending = () => {
  const { t } = useLingui();
  return (
    <CalmPage>
      <PageHeader style={calmPageStyles.heading} title={t`Apps`} />
      <LoadingLines lines={6} />
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/apps/")({
  pendingComponent: AppsPending,
  component: AppsPage,
  loader: async ({ context: { core } }) =>
    await loadFromCore(
      core,
      async (session) => await noneIfRefused(session.apps.overview())
    ),
});
