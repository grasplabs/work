import { canBuild } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { AppsOverview } from "../apps/apps-overview.tsx";
import { PageLoading, PageNotLoaded } from "../frame/page-states.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { readFindings } from "../make/brain-first.ts";
import { noneIfRefused } from "../workflows/reads.ts";

// The Apps page (apps/apps-overview.tsx): the Apps the person can open,
// one read (`apps.overview`) that has each App with what its current
// version holds and how the person reaches it, for its tab. With none, for
// who builds, the Brain's routines to make an App of, which only an admin
// reads (make/brain-first.ts): none where that read fails.

const AppsPage = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  if (page.state !== "ready") {
    return <PageNotLoaded crumbs={[{ label: t`Apps` }]} page={page} />;
  }
  return (
    <>
      <SiteHeader crumbs={[{ label: t`Apps` }]} />
      <AppsOverview
        findings={page.data.findings}
        listed={page.data.listed}
        viewer={identity}
      />
    </>
  );
};

export const Route = createFileRoute("/_shell/apps/")({
  pendingComponent: PageLoading,
  component: AppsPage,
  loader: async ({ context: { core, identity } }) =>
    await loadFromCore(core, async (session) => {
      const listed = await noneIfRefused(session.apps.overview());
      return {
        listed,
        findings:
          listed.length === 0 && canBuild(identity.role)
            ? await readFindings(session, identity.role, "app")
            : [],
      };
    }),
});
