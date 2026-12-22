import { canBuild, isAdmin } from "@grasp-os/shared/roles";
import { Button } from "@grasp-os/ui/components/button";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { HistoryIcon, Icon, LinkIcon, PlusIcon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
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
// (workflows/workflow-rows.tsx). Every workflow's runs are a page of their
// own (Workflow runs), and so are the webhooks that start them, for admins:
// both are of the whole workspace, so their links stand on the page title's
// line whatever the rows show, before New workflow. What starts
// each workflow comes with the rows, as it decides how each stands: live
// only where something can start it.

// The header's end under 40rem of it, as the Apps page's: a line of its own.
const PHONE = "@container page-header (width < 40rem)";

const styles = stylex.create({
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    width: { default: "auto", [PHONE]: "100cqi" },
  },
  // On a phone the links' words start on the page's edge, their unseen rim
  // hanging out past it, and New workflow keeps the line's end.
  links: {
    display: "flex",
    alignItems: "center",
    marginInlineStart: { default: 0, [PHONE]: `calc(-1 * ${space["4"]})` },
    marginInlineEnd: { default: 0, [PHONE]: "auto" },
  },
  // Their words alone on a phone, so the three fit one line.
  mark: { display: { default: "contents", [PHONE]: "none" } },
});

/** The way to a new workflow, for who may make one. */
const NewWorkflow = () => {
  const { t } = useLingui();
  return (
    <Button asChild>
      <Link to="/workflows/new">
        <Icon icon={PlusIcon} />
        {t`New workflow`}
      </Link>
    </Button>
  );
};

/**
 * The page's title and, on its line, the ways to every run, for an admin to
 * the webhooks, and with `create` to a new workflow. They need no data, so
 * the pending page has them in the same place.
 */
const Header = ({ create }: { create: boolean }) => {
  const { t } = useLingui();
  const { identity } = Route.useRouteContext();
  return (
    <PageHeader
      actions={
        <div {...stylex.props(styles.actions)}>
          <div {...stylex.props(styles.links)}>
            <Button asChild variant="ghost">
              <Link to="/workflows/runs">
                <span {...stylex.props(styles.mark)}>
                  <Icon icon={HistoryIcon} />
                </span>
                {t`Runs`}
              </Link>
            </Button>
            {isAdmin(identity.role) ? (
              <Button asChild variant="ghost">
                <Link to="/workflows/webhooks">
                  <span {...stylex.props(styles.mark)}>
                    <Icon icon={LinkIcon} />
                  </span>
                  {t`Webhooks`}
                </Link>
              </Button>
            ) : null}
          </div>
          {create ? <NewWorkflow /> : null}
        </div>
      }
      style={calmPageStyles.heading}
      title={t`Workflows`}
    />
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
  const builds = canBuild(identity.role);
  // With none yet, the way to a first one stands where the rows would.
  const none = page.overview.data.length === 0;
  return (
    <CalmPage>
      <Header create={builds && !none} />
      <WorkflowRows
        admin={isAdmin(identity.role)}
        create={builds ? <NewWorkflow /> : undefined}
        rows={page.overview.data}
      />
    </CalmPage>
  );
};

/** The workflows before they are read: the heading and its links, and the rows waiting as lines. */
const WorkflowsPending = () => {
  const { identity } = Route.useRouteContext();
  return (
    <CalmPage>
      <Header create={canBuild(identity.role)} />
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
