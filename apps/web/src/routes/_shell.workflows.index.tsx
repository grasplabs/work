import { isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { HistoryIcon, Icon, LinkIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link } from "@tanstack/react-router";

import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { LoadingLines, PageNotLoaded } from "../frame/page-states.tsx";
import { readOverview } from "../workflows/overview.ts";
import { WorkflowRows } from "../workflows/workflow-rows.tsx";

// Everything that runs on its own, in one place: every workflow the
// person has a role in, those that need the reader first
// (workflows/workflow-rows.tsx). Their runs are a page of their own
// (Workflow runs), and so are the webhooks that start them, for admins:
// quiet actions at the end of the first heading's line, over its card's
// end, whichever heading comes first, and on a line of their own where
// there are no workflows; nowhere else on the page. What starts
// each workflow comes with the rows, as it decides how each stands: live
// only where something can start it.

const styles = stylex.create({
  // While the rows are read, the links at the end of their own line.
  aside: { display: "flex", justifyContent: "flex-end" },
});

/**
 * The ways to every run and, for an admin, to the webhooks. They need no
 * data, so the pending page stands them too.
 */
const PageLinks = () => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  return (
    <>
      <Button asChild size="xs" variant="ghost">
        <Link to="/workflows/runs">
          <Icon icon={HistoryIcon} />
          {t`Runs`}
        </Link>
      </Button>
      {isAdmin(identity.role) ? (
        <Button asChild size="xs" variant="ghost">
          <Link to="/workflows/webhooks">
            <Icon icon={LinkIcon} />
            {t`Webhooks`}
          </Link>
        </Button>
      ) : null}
    </>
  );
};

const Workflows = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { identity } = Route.useRouteContext();
  // Without the rows the failure takes the whole page.
  if (page.overview.state !== "ready") {
    return (
      <PageNotLoaded crumbs={[{ label: t`Workflows` }]} page={page.overview} />
    );
  }
  return (
    <CalmPage>
      <PageHeader
        actions={<PageLinks />}
        style={calmPageStyles.heading}
        title={t`Workflows`}
      />
      <WorkflowRows admin={isAdmin(identity.role)} rows={page.overview.data} />
    </CalmPage>
  );
};

/**
 * The workflows before they are read: the heading, the links beside it,
 * and the rows waiting as lines.
 */
const WorkflowsPending = () => {
  const { t } = useLingui();
  return (
    <CalmPage>
      <PageHeader style={calmPageStyles.heading} title={t`Workflows`} />
      <div {...stylex.props(styles.aside)}>
        <PageLinks />
      </div>
      <LoadingLines lines={6} />
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/workflows/")({
  codeSplitGroupings: [["loader", "component"]],
  pendingComponent: WorkflowsPending,
  loader: async ({ context: { core } }) => ({
    overview: await readOverview(core),
  }),
  component: Workflows,
});
