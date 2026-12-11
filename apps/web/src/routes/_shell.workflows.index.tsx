import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@grasp-os/ui/components/empty";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { WorkflowIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import { createFileRoute } from "@tanstack/react-router";

import { CalmPage } from "../frame/calm-page.tsx";
import { LoadingLines, PageNotLoaded } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import { readFindings } from "../make/brain-first.ts";
import { MakeStart } from "../make/make-start.tsx";
import { readOverview } from "../workflows/overview.ts";
import { readActivity } from "../workflows/reads.ts";
import { WorkflowRows } from "../workflows/workflow-rows.tsx";

// Everything that runs on its own, in one place: the week's runs over
// every workflow the person has a role in, those that need the reader
// first (workflows/workflow-rows.tsx). The week's runs are read beside
// the rows; where they can't be, the rows stand alone. Their runs are a
// page of their own (Workflows › Runs), which the week's card opens, so
// the heading stands alone. A new workflow is made in chat; where
// there is none yet, who builds is shown how to start one. What starts
// each workflow comes with the rows, as it decides how each stands: live
// only where something can start it.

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
  const builds = canBuild(identity.role);
  const empty = rows.length === 0;
  return (
    <CalmPage>
      <PageHeader title={t`Workflows`} />
      {empty && builds ? (
        <MakeStart findings={page.findings} kind="workflow" />
      ) : null}
      {empty && !builds ? (
        <Empty size="lg">
          <EmptyHeader>
            <EmptyMedia icon={WorkflowIcon} />
            <EmptyTitle>{t`No workflows yet`}</EmptyTitle>
            <EmptyDescription>
              {t`A workflow does routine work on its own, such as reading the invoices that arrive by email. One shared with you shows here.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : null}
      {empty ? null : (
        <WorkflowRows
          activity={page.activity.state === "ready" ? page.activity.data : null}
          admin={isAdmin(identity.role)}
          builds={builds}
          rows={rows}
        />
      )}
    </CalmPage>
  );
};

/** The workflows before they are read: the heading, and the rows waiting as lines. */
const WorkflowsPending = () => {
  const { t } = useLingui();
  return (
    <CalmPage>
      <PageHeader title={t`Workflows`} />
      <LoadingLines lines={6} />
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/workflows/")({
  pendingComponent: WorkflowsPending,
  loader: async ({ context: { core, identity } }) => {
    const [overview, activity] = await Promise.all([
      readOverview(core, { admin: isAdmin(identity.role) }),
      loadFromCore(core, readActivity),
    ]);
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
      activity,
      findings: found?.state === "ready" ? found.data : [],
    };
  },
  component: Workflows,
});
