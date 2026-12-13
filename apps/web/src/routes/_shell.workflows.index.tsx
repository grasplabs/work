import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import { AppShellPage } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { HistoryIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link } from "@tanstack/react-router";

import { LoadingLines, PageNotLoaded } from "../frame/page-states.tsx";
import { SiteHeader } from "../frame/site-header.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { readFindings } from "../make/brain-first.ts";
import { MakeSomethingLink } from "../make/make-link.tsx";
import { MakeStart } from "../make/make-start.tsx";
import { readOverview } from "../workflows/overview.ts";
import { WorkflowRows } from "../workflows/workflow-rows.tsx";

// Everything that runs on its own, in one place: every workflow the
// person has a role in, those that need the reader first
// (workflows/workflow-rows.tsx). Their runs are a page of their own
// (Workflow runs), one quiet action at the end of the first heading's line,
// over its card's end, whichever heading comes first, and on a line of its
// own where there are no workflows; nowhere else on the page. For who
// builds, Make something stays the page's own action, in its heading. What
// starts each workflow comes with the rows, as it decides how each stands:
// live only where something can start it. With none yet, who builds starts
// from what the Brain found for an admin (make/brain-first.ts), or from a
// few ideas (make/make-start.tsx); the heading then leaves the way in to
// that start.

const styles = stylex.create({
  // While the rows are read, every run at the end of its own line.
  aside: { display: "flex", justifyContent: "flex-end" },
});

/** The way to every run. It needs no data, so the pending page stands it too. */
const RunsLink = () => {
  const { t } = useLingui();
  return (
    <Button asChild size="xs" variant="ghost">
      <Link to="/workflows/runs">
        <Icon icon={HistoryIcon} />
        {t`Runs`}
      </Link>
    </Button>
  );
};

/**
 * The heading's action: a new workflow, for who builds, unless the empty
 * page's start holds that (`starts`).
 */
const WorkflowsActions = ({ starts = false }: { starts?: boolean }) => {
  const { identity } = Route.useRouteContext();
  return canBuild(identity.role) && !starts ? (
    <MakeSomethingLink kind="workflow" size="sm" variant="outline" />
  ) : null;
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
  const rows = page.overview.data;
  const starts = rows.length === 0 && canBuild(identity.role);
  return (
    <>
      <SiteHeader crumbs={[{ label: t`Workflows` }]} />
      <AppShellPage>
        <PageHeader
          actions={<WorkflowsActions starts={starts} />}
          title={t`Workflows`}
        />
        {starts ? (
          <>
            <div {...stylex.props(styles.aside)}>
              <RunsLink />
            </div>
            <MakeStart findings={page.findings} kind="workflow" />
          </>
        ) : (
          <WorkflowRows
            admin={isAdmin(identity.role)}
            aside={<RunsLink />}
            rows={rows}
          />
        )}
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
        <div {...stylex.props(styles.aside)}>
          <RunsLink />
        </div>
        <LoadingLines lines={6} />
      </AppShellPage>
    </>
  );
};

export const Route = createFileRoute("/_shell/workflows/")({
  pendingComponent: WorkflowsPending,
  loader: async ({ context: { core, identity } }) => {
    const overview = await readOverview(core, {
      admin: isAdmin(identity.role),
    });
    // The Brain's routines to make a workflow of, only for an empty page
    // of who builds; none where the read fails.
    const found =
      overview.state === "ready" &&
      overview.data.length === 0 &&
      canBuild(identity.role)
        ? await loadFromCore(
            core,
            async (session) =>
              await readFindings(session, identity.role, "workflow")
          )
        : undefined;
    return {
      overview,
      findings: found?.state === "ready" ? found.data : [],
    };
  },
  component: Workflows,
});
