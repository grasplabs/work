import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { HistoryIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute, Link } from "@tanstack/react-router";

import { LoadingLines, PageNotLoaded } from "../frame/page-states.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { MakeSomethingLink } from "../make/make-link.tsx";
import { readOverview } from "../workflows/overview.ts";
import { WorkflowRows } from "../workflows/workflow-rows.tsx";

// Everything that runs on its own, in one place: every workflow the
// person has a role in, those that need the reader first
// (workflows/workflow-rows.tsx). Their runs are a page of their own
// (Workflows › Runs), one quiet action in the heading, in the same place
// whether there are workflows or not, and nowhere else on the page; beside
// it, for who builds, Make something. What starts each workflow comes with the rows,
// as it decides how each stands: live only where something can start it.

/**
 * The heading's actions: every run, and a new workflow for who builds.
 * They need no data, so the pending page stands them too.
 */
const WorkflowsActions = () => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  return (
    <>
      <Button asChild size="sm" variant="ghost">
        <Link to="/workflows/runs">
          <Icon icon={HistoryIcon} />
          {t`Runs`}
        </Link>
      </Button>
      {canBuild(identity.role) ? (
        <MakeSomethingLink kind="workflow" size="sm" variant="outline" />
      ) : null}
    </>
  );
};

const Workflows = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  // The rows are the page: without them the failure stands for all of it,
  // under the bar, not as a box under a heading with nothing to head.
  if (page.overview.state !== "ready") {
    return (
      <PageNotLoaded crumbs={[{ label: t`Workflows` }]} page={page.overview} />
    );
  }
  return (
    <>
      <SiteHeader crumbs={[{ label: t`Workflows` }]} />
      <AppShellPage>
        <PageHeader actions={<WorkflowsActions />} title={t`Workflows`} />
        <WorkflowRows
          admin={isAdmin(identity.role)}
          builds={canBuild(identity.role)}
          rows={page.overview.data}
        />
      </AppShellPage>
    </>
  );
};

/**
 * The workflows before they are read: the bar, the heading with its real
 * actions, and the rows waiting as lines.
 */
const WorkflowsPending = () => {
  const { t } = useLingui();
  return (
    <>
      <SiteHeader crumbs={[{ label: t`Workflows` }]} />
      <AppShellPage>
        <PageHeader actions={<WorkflowsActions />} title={t`Workflows`} />
        <LoadingLines lines={6} />
      </AppShellPage>
    </>
  );
};

export const Route = createFileRoute("/_shell/workflows/")({
  pendingComponent: WorkflowsPending,
  loader: async ({ context: { core, identity } }) => ({
    overview: await readOverview(core, { admin: isAdmin(identity.role) }),
  }),
  component: Workflows,
});
