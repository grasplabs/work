import type { DecisionView } from "@grasp-os/shared/decisions";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { ChevronDownIcon, ChevronUpIcon, Icon } from "@grasp-os/ui/lib/icons";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import type { Names } from "./activity-words.ts";
import { titledDecision } from "./reads.ts";
import { RunBody } from "./run-body.tsx";
import { RunFacts, useFollowedRun, useRunTitle } from "./run-detail.tsx";
import { StopRun } from "./stop-run.tsx";

// One run, over Workflow runs, in Damsko's Sheet: it slides in from the
// end above the list, which keeps its width and place, over the shade the
// sheet draws; Escape, a press on the shade or its close closes it, and
// focus goes back to the run's row (the sheet's own). The address names
// the run (and its workflow), so a reload or a shared link opens it again.
// Under its workflow's name, what started it and how it stands; then what
// every run shows (run-body.tsx). At its foot, its workflow; beside it,
// the runs before and after it in the list.

const styles = stylex.create({
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    width: "100%",
  },
  // The runs before and after it, at the foot's end.
  walk: { display: "flex", gap: space["1"], marginInlineStart: "auto" },
});

/** Which run the panel shows, as the address names it. */
export interface OpenedRun {
  workflow: string;
  run: string;
}

/** The run and the answer it waits for, as read for the panel. */
interface PanelRead {
  run: Loaded<WorkflowResourceRun>;
  decision: DecisionView | undefined;
}

/** The run as the panel shows it, followed until it ends. */
const RunShown = ({
  workflow,
  name,
  opened,
  decision,
  names,
  admin,
  walk,
  onAnswered,
}: {
  workflow: string;
  name: string;
  opened: WorkflowResourceRun;
  decision: DecisionView | undefined;
  names: Names;
  admin: boolean;
  walk: ReactNode;
  onAnswered: () => void;
}) => {
  const { t } = useLingui();
  const followed = useFollowedRun(workflow, opened);
  const { run, builder, stop } = followed;
  const title = useRunTitle()(run);
  const going = run.endedAt === null;
  return (
    <>
      <SheetHeader>
        <SheetTitle>{name}</SheetTitle>
        <SheetDescription>
          <RunFacts
            names={names}
            run={run}
            title={title}
            waits={going && decision?.status === "open"}
          />
        </SheetDescription>
      </SheetHeader>
      <SheetBody>
        <RunBody
          admin={admin}
          decision={decision}
          followed={followed}
          level={3}
          names={names}
          onAnswered={onAnswered}
          workflow={workflow}
        />
      </SheetBody>
      <SheetFooter>
        <span {...stylex.props(styles.foot)}>
          <Button asChild size="sm" variant="outline">
            <Link params={{ workflow }} to="/workflows/$workflow">
              {t`Open workflow`}
            </Link>
          </Button>
          {builder && going ? <StopRun stop={stop} /> : null}
          {walk}
        </span>
      </SheetFooter>
    </>
  );
};

/**
 * Reads run `opened` and the answer it waits for; the run is followed from
 * there (`useFollowedRun`), and an answer given shows on its card.
 */
const useRunRead = (
  opened: OpenedRun,
  titles: ReadonlyMap<string, string>
): PanelRead | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{ of: OpenedRun; read: PanelRead }>();
  const { workflow, run } = opened;
  useEffect(() => {
    const left = new AbortController();
    const load = async (): Promise<void> => {
      const [shown, waiting] = await Promise.all([
        loadFromCore(
          core,
          async (session) => await session.workflowResources.run(workflow, run),
          left.signal
        ),
        loadFromCore(
          core,
          async (session) => await session.decisions.waiting(workflow),
          left.signal
        ),
      ]);
      if (left.signal.aborted) {
        return;
      }
      const asked =
        waiting.state === "ready"
          ? waiting.data.find((decision) => decision.run === run)
          : undefined;
      setRead({
        of: { workflow, run },
        read: {
          run: shown,
          decision:
            asked === undefined ? undefined : titledDecision(asked, titles),
        },
      });
    };
    void load();
    return () => {
      left.abort();
    };
  }, [core, workflow, run, titles]);
  return read?.of.run === run && read.of.workflow === workflow
    ? read.read
    : undefined;
};

/** The runs before and after it in the list, each opened in its place. */
const Walk = ({
  previous,
  next,
  onOpen,
}: {
  previous: OpenedRun | undefined;
  next: OpenedRun | undefined;
  onOpen: (run: OpenedRun) => void;
}) => {
  const { t } = useLingui();
  return (
    <span {...stylex.props(styles.walk)}>
      <Button
        aria-label={t`Previous run`}
        disabled={previous === undefined}
        onClick={() => {
          if (previous !== undefined) {
            onOpen(previous);
          }
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ChevronUpIcon} />
      </Button>
      <Button
        aria-label={t`Next run`}
        disabled={next === undefined}
        onClick={() => {
          if (next !== undefined) {
            onOpen(next);
          }
        }}
        size="icon-sm"
        variant="ghost"
      >
        <Icon icon={ChevronDownIcon} />
      </Button>
    </span>
  );
};

/**
 * Run `opened` over the runs; `onClose` closes it, `onOpen` opens another
 * (`previous`, `next`: those beside it in the list). `workflows` names the
 * workflows by ID.
 */
export const RunPanel = ({
  opened,
  previous,
  next,
  workflows,
  names,
  admin,
  onOpen,
  onClose,
}: {
  opened: OpenedRun;
  previous: OpenedRun | undefined;
  next: OpenedRun | undefined;
  workflows: ReadonlyMap<string, string>;
  names: Names;
  admin: boolean;
  onOpen: (run: OpenedRun) => void;
  onClose: () => void;
}) => {
  const { t } = useLingui();
  const router = useRouter();
  const read = useRunRead(opened, workflows);
  const label = t({
    message: "Run",
    context: "one workflow run, beside the list",
  });
  const name = workflows.get(opened.workflow) ?? label;
  const walk = <Walk next={next} onOpen={onOpen} previous={previous} />;
  let body: ReactNode;
  if (read === undefined) {
    body = (
      <>
        <SheetHeader>
          <SheetTitle>{name}</SheetTitle>
        </SheetHeader>
        <SheetBody>
          <LoadingLines lines={4} />
        </SheetBody>
      </>
    );
  } else if (read.run.state === "ready") {
    body = (
      <RunShown
        // Another run starts from what its own read says.
        key={read.run.data.id}
        admin={admin}
        decision={read.decision}
        name={name}
        names={names}
        onAnswered={() => {
          // The list says the answered run anew.
          void router.invalidate();
        }}
        opened={read.run.data}
        walk={walk}
        workflow={opened.workflow}
      />
    );
  } else {
    body = (
      <>
        <SheetHeader>
          <SheetTitle>{name}</SheetTitle>
        </SheetHeader>
        <SheetBody>
          <NotLoadedState
            heading="h3"
            notFound={t`Run not found`}
            page={read.run}
          />
        </SheetBody>
        <SheetFooter>
          <span {...stylex.props(styles.foot)}>{walk}</span>
        </SheetFooter>
      </>
    );
  }
  return (
    <Sheet
      onOpenChange={(open) => {
        if (!open) {
          onClose();
        }
      }}
      open
    >
      <SheetContent aria-label={label} side="end">
        {body}
      </SheetContent>
    </Sheet>
  );
};
