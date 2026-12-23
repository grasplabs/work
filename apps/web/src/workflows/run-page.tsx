import type { DecisionView } from "@grasp-os/shared/decisions";
import type { WorkflowRunTrace } from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import { Container } from "@grasp-os/ui/components/container";
import { PageHeader } from "@grasp-os/ui/components/page-header";
import { font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "@tanstack/react-router";

import { calmPageStyles } from "../frame/calm-page-styles.ts";
import { PageCrumbs } from "../frame/page-crumbs.tsx";
import type { Names } from "./activity-words.ts";
import { RunBody } from "./run-body.tsx";
import { RunFacts, useFollowedRun, useRunTitle } from "./run-detail.tsx";
import { StopRun } from "./stop-run.tsx";
import { WorkflowDiagramView } from "./workflow-diagram.tsx";

// One run of an independent workflow on a page of its own: named by what
// started it and when, how it stands under that, then what every run shows
// (run-body.tsx). Its page alone also draws, folded away for its builders,
// its version's whole workflow with the steps it reached: the paths it
// didn't take too.

const styles = stylex.create({
  // Match the loading page's insets.
  room: {
    // The text the reference's shell gives a page, which what isn't sized
    // itself inherits (the item shell here sets a smaller one).
    fontSize: font.textBase,
    lineHeight: font.textBaseLine,
    paddingBlockStart: space["7"],
    paddingBlockEnd: size.appShellPageRoomBelow,
    paddingInline: size.appShellPageInline,
  },
  page: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
  },
});

/** Its version's whole workflow, with the steps the run reached marked. */
const RunPath = ({ trace }: { trace: WorkflowRunTrace }) => {
  const { t } = useLingui();
  const { version } = trace;
  return (
    <Collapsible>
      <CollapsibleTrigger>{t`Show the paths it could take`}</CollapsibleTrigger>
      <CollapsibleContent>
        <WorkflowDiagramView
          attempts={
            new Map(trace.tasks.map(({ task, attempts }) => [task, attempts]))
          }
          diagram={trace.diagram}
          label={t`What the run of version ${version} did`}
          states={new Map(trace.tasks.map(({ task, state }) => [task, state]))}
        />
      </CollapsibleContent>
    </Collapsible>
  );
};

/**
 * The page of run `opened` of workflow `workflow` (named `name`), read again
 * until it ends; `decision`, the answer it waits for, where the reader may
 * give it.
 */
export const RunPage = ({
  workflow,
  name,
  opened,
  decision,
  names,
  admin,
}: {
  workflow: string;
  name: string;
  opened: WorkflowResourceRun;
  decision: DecisionView | undefined;
  names: Names;
  /** Whether the reader is one of the organization's admins. */
  admin: boolean;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const followed = useFollowedRun(workflow, opened);
  const { run, trace, builder, stop } = followed;
  const going = run.endedAt === null;
  return (
    <div {...stylex.props(styles.room, calmPageStyles.clearance)}>
      <Container size="lg">
        <div {...stylex.props(styles.page)}>
          <PageHeader
            actions={builder && going ? <StopRun stop={stop} /> : undefined}
            breadcrumb={
              <PageCrumbs
                crumbs={[
                  { label: t`Workflows`, to: "/workflows" },
                  {
                    label: name,
                    to: "/workflows/$workflow",
                    params: { workflow },
                  },
                ]}
              />
            }
            description={
              <RunFacts
                names={names}
                run={run}
                waits={going && decision?.status === "open"}
              />
            }
            title={useRunTitle()(run)}
          />
          <RunBody
            admin={admin}
            decision={decision}
            followed={followed}
            level={2}
            names={names}
            onAnswered={() => {
              void router.invalidate();
            }}
            workflow={workflow}
          >
            {trace === undefined || trace.detailsRemoved ? null : (
              <RunPath trace={trace} />
            )}
          </RunBody>
        </div>
      </Container>
    </div>
  );
};
