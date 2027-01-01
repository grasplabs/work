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

import { loadFromCore } from "../core/load-from-core.tsx";
import type { Loaded } from "../core/load-from-core.tsx";
import { useCore } from "../core/use-core.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import type { Names, VersionLabels } from "./activity-words.ts";
import { labelsOf, workflowVersions } from "./reads.ts";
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

/** The run, and whether the reader builds its workflow, as read for the panel. */
type PanelRead = Loaded<{ run: WorkflowResourceRun; builder: boolean }>;

/** The run as the panel shows it, followed until it ends. */
const RunShown = ({
  workflow,
  name,
  opened,
  builder,
  names,
  labels,
  admin,
  walk,
  onAnswered,
}: {
  workflow: string;
  name: string;
  opened: WorkflowResourceRun;
  builder: boolean;
  names: Names;
  labels: VersionLabels;
  admin: boolean;
  walk: ReactNode;
  onAnswered: () => void;
}) => {
  const { t } = useLingui();
  const followed = useFollowedRun(workflow, opened, builder);
  const { run, waits, stop } = followed;
  const title = useRunTitle()(run);
  const going = run.endedAt === null;
  return (
    <>
      <SheetHeader>
        <SheetTitle>{name}</SheetTitle>
        <SheetDescription>
          <RunFacts
            labels={labels}
            names={names}
            run={run}
            title={title}
            waits={waits}
          />
        </SheetDescription>
      </SheetHeader>
      <SheetBody>
        <RunBody
          admin={admin}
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
 * Reads run `opened` and the reader's role on its workflow; the run is
 * followed from there (`useFollowedRun`).
 */
const useRunRead = (opened: OpenedRun): PanelRead | undefined => {
  const core = useCore();
  const [read, setRead] = useState<{ of: OpenedRun; read: PanelRead }>();
  const { workflow, run } = opened;
  useEffect(() => {
    const left = new AbortController();
    const load = async (): Promise<void> => {
      const loaded = await loadFromCore(
        core,
        async (session) => {
          const [shown, { role }] = await Promise.all([
            session.workflowResources.run(workflow, run),
            session.workflowResources.get(workflow),
          ]);
          return { run: shown, builder: role === "builder" };
        },
        left.signal
      );
      if (!left.signal.aborted) {
        setRead({ of: { workflow, run }, read: loaded });
      }
    };
    void load();
    return () => {
      left.abort();
    };
  }, [core, workflow, run]);
  return read?.of.run === run && read.of.workflow === workflow
    ? read.read
    : undefined;
};

/**
 * The labels of `workflow`'s versions, read beside its run, which shows
 * without them meanwhile: its version is named by its number until then,
 * and where they can't be read.
 */
const useVersionLabels = (workflow: string): VersionLabels => {
  const core = useCore();
  const [read, setRead] = useState<{ of: string; labels: VersionLabels }>();
  useEffect(() => {
    const left = new AbortController();
    const load = async (): Promise<void> => {
      const versions = await loadFromCore(
        core,
        async (session) => await workflowVersions(session, workflow),
        left.signal
      );
      if (!left.signal.aborted) {
        setRead({ of: workflow, labels: labelsOf(versions) });
      }
    };
    void load();
    return () => {
      left.abort();
    };
  }, [core, workflow]);
  return read?.of === workflow ? read.labels : undefined;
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
  const read = useRunRead(opened);
  const labels = useVersionLabels(opened.workflow);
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
  } else if (read.state === "ready") {
    body = (
      <RunShown
        // Another run starts from what its own read says.
        key={read.data.run.id}
        admin={admin}
        builder={read.data.builder}
        labels={labels}
        name={name}
        names={names}
        onAnswered={() => {
          // The list says the answered run anew.
          void router.invalidate();
        }}
        opened={read.data.run}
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
            page={read}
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
