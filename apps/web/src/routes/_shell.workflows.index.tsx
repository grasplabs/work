import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { HistoryIcon, Icon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { createFileRoute, Link } from "@tanstack/react-router";

import { workflowPrompt } from "../chat/home-starters.ts";
import { StarterTip } from "../chat/starter-tip.tsx";
import { useNewChat } from "../chat/use-new-chat.ts";
import { ErrorText } from "../error-text.tsx";
import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { CalmPage } from "../frame/calm-page.tsx";
import { LoadingLines, PageNotLoaded } from "../frame/page-states.tsx";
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
// live only where something can start it.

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

/** The same first question as Automate a process on Chat's start. */
const WorkflowsActions = ({
  start,
}: {
  start: ReturnType<typeof useNewChat>["start"];
}) => {
  const { identity } = Route.useRouteContext();
  const { t, i18n } = useLingui();
  const blocked = start.reason !== undefined;
  return canBuild(identity.role) ? (
    <StarterTip reason={start.reason}>
      <Button
        disabled={blocked}
        focusableWhenDisabled={blocked}
        size="sm"
        variant="outline"
        onClick={() =>
          start.send?.(i18n._(workflowPrompt), { kind: "workflow" })
        }
      >
        <Icon icon={PlusIcon} />
        {t`Make something`}
      </Button>
    </StarterTip>
  ) : null;
};

const Workflows = () => {
  const { t } = useLingui();
  const page = Route.useLoaderData();
  const { start, composer } = useNewChat("page");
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
        style={calmPageStyles.heading}
        actions={<WorkflowsActions start={start} />}
        title={t`Workflows`}
      />
      {composer.failure === undefined ? null : (
        <ErrorText>{composer.failure}</ErrorText>
      )}
      <WorkflowRows
        admin={isAdmin(identity.role)}
        aside={<RunsLink />}
        rows={page.overview.data}
      />
    </CalmPage>
  );
};

/**
 * The workflows before they are read: the heading with its real
 * actions, and the rows waiting as lines.
 */
const WorkflowsPending = () => {
  const { t } = useLingui();
  return (
    <CalmPage>
      <PageHeader
        style={calmPageStyles.heading}
        actions={
          <WorkflowsActions start={{ reason: t`Loading…`, send: undefined }} />
        }
        title={t`Workflows`}
      />
      <div {...stylex.props(styles.aside)}>
        <RunsLink />
      </div>
      <LoadingLines lines={6} />
    </CalmPage>
  );
};

export const Route = createFileRoute("/_shell/workflows/")({
  pendingComponent: WorkflowsPending,
  loader: async ({ context: { core, identity } }) => ({
    overview: await readOverview(core, { admin: isAdmin(identity.role) }),
  }),
  component: Workflows,
});
