import type { DecisionView } from "@grasp-os/shared/decisions";
import type {
  DiagramTask,
  TraceState,
  TraceStep,
  WorkflowRunTrace,
} from "@grasp-os/shared/workflow-diagrams";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
import { Button } from "@grasp-os/ui/components/button";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@grasp-os/ui/components/collapsible";
import {
  Sheet,
  SheetBody,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
} from "@grasp-os/ui/components/sheet";
import { Text } from "@grasp-os/ui/components/text";
import { ChevronDownIcon, ChevronUpIcon, Icon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { i18n as linguiI18n } from "@lingui/core";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Link, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { RunResultBookmark } from "../brain/run-bookmark.tsx";
import { codeText } from "../error-words.ts";
import { formatSince } from "../format.ts";
import { LoadingLines, NotLoadedState } from "../frame/page-states.tsx";
import { DecisionCard } from "../inbox/decision-card.tsx";
import { loadFromCore } from "../load-from-core.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { useCore } from "../use-core.ts";
import type { Names } from "./activity-words.ts";
import { titledDecision } from "./reads.ts";
import {
  RunReadFailed,
  RunResultView,
  StartedWithout,
  useFollowedRun,
  useStartedBy,
} from "./run-detail.tsx";
import { RunFiles } from "./run-page.tsx";
import { durationWords } from "./runs-view.ts";
import { WaitingForAiProvider } from "./runs.tsx";
import { StopRun } from "./stop-run.tsx";

// One run, over Workflow runs, in Damsko's Sheet: it slides in from the
// end above the list, which keeps its width and place, over the shade the
// sheet draws; Escape, a press on the shade or its close closes it, and
// focus goes back to the run's row (the sheet's own). The address names
// the run (and its workflow), so a reload or a shared link opens it again.
// It says what a person asks of a run, once each: under its title, in one
// plain sentence, how it stands (why it stopped, where it failed), then
// who started it and when. A run waiting for the reader's answer leads
// with it. Then its steps, for its builders (core reads them to builders
// alone), one quiet line each with how long it took where it took a
// second or more, the step it failed at marked (why is said once, under the title).
// One way on, at its foot: its workflow; beside it, the runs before and
// after it in the list.

const styles = stylex.create({
  body: { display: "grid", rowGap: space["6"], minWidth: 0 },
  meta: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  section: { display: "grid", rowGap: space["2"], minWidth: 0 },
  label: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
  },
  // The steps: one line each, a hairline down their marks.
  rail: { margin: 0, padding: 0, listStyle: "none" },
  step: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    columnGap: space["3"],
    alignItems: "center",
    paddingBlock: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    "::before": {
      content: "''",
      position: "absolute",
      insetInlineStart: `calc(${size.severityDot} / 2 - ${size.hairline} / 2)`,
      insetBlockStart: `calc(${space["2"]} + ${font.textSmLine} / 2)`,
      insetBlockEnd: `calc(-1 * (${space["2"]} + ${font.textSmLine} / 2))`,
      borderInlineStartWidth: size.hairline,
      borderInlineStartStyle: "solid",
      borderInlineStartColor: colors.border,
    },
  },
  // The rail ends at the last mark.
  last: { "::before": { display: "none" } },
  mark: {
    position: "relative",
    display: "block",
    boxSizing: "border-box",
    width: size.severityDot,
    height: size.severityDot,
    borderRadius: "50%",
    borderStyle: "solid",
    borderWidth: size.hairline,
    forcedColorAdjust: "none",
  },
  reached: {
    backgroundColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
    borderColor: {
      default: colors.subtleForeground,
      [media.forcedColors]: "GrayText",
    },
  },
  failed: {
    backgroundColor: {
      default: colors.destructive,
      [media.forcedColors]: "CanvasText",
    },
    borderColor: {
      default: colors.destructive,
      [media.forcedColors]: "CanvasText",
    },
  },
  waiting: {
    backgroundColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
    borderColor: {
      default: colors.warning,
      [media.forcedColors]: "CanvasText",
    },
  },
  running: {
    backgroundColor: {
      default: colors.background,
      [media.forcedColors]: "Canvas",
    },
    borderColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
  },
  took: {
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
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

/** A step's kind, in plain words, for a step its builder gave no title. */
const kindWords: Readonly<Record<string, MessageDescriptor>> = {
  call: msg`Uses an app`,
  generate: msg`Writes with AI`,
  decide: msg`Decides`,
  waitForEvent: msg`Waits for something to happen`,
  wait: msg`Waits`,
  forEach: msg`Goes through each item`,
  if: msg`Checks a condition`,
  try: msg`Tries a step`,
  raise: msg`Stops the run`,
};

/** Every task of a diagram, nested ones too, by ID. */
const tasksOf = (
  tasks: readonly DiagramTask[],
  into = new Map<string, DiagramTask>()
): Map<string, DiagramTask> => {
  for (const task of tasks) {
    into.set(task.id, task);
    for (const scope of task.scopes) {
      tasksOf(scope.tasks, into);
    }
  }
  return into;
};

/** A step's words: its title, else what kind of step it is. */
const stepWords = (task: DiagramTask | undefined): string => {
  if (task === undefined) {
    return linguiI18n._(msg`A step`);
  }
  if (task.label !== null) {
    return task.label;
  }
  return linguiI18n._(kindWords[task.kind] ?? msg`A step`);
};

/** Each state's mark on the rail. */
const stepMarks: Readonly<
  Record<TraceState, "reached" | "failed" | "waiting" | "running">
> = {
  reached: "reached",
  failed: "failed",
  waiting: "waiting",
  running: "running",
};

/** How long a step took, where it took a second or more. */
const stepTook = (step: TraceStep, locale: string): string => {
  if (step.endedAt === null) {
    return "";
  }
  const ms = Date.parse(step.endedAt) - Date.parse(step.startedAt);
  return ms < 1000 ? "" : durationWords(ms, locale);
};

/** One line of the rail: a step, or a task the run reached. */
interface Row {
  key: string;
  task: string;
  state: TraceState;
  took: string;
}

/** The run's steps as a quiet rail, the one it failed at marked: why is said under the title. */
const StepRail = ({
  trace,
  failed,
}: {
  trace: WorkflowRunTrace;
  /** Whether the run failed. */
  failed: boolean;
}) => {
  const { t, i18n } = useLingui();
  if (trace.detailsRemoved) {
    return (
      <Text color="muted" size="sm">
        {t`The details of this run were removed when its retention ended.`}
      </Text>
    );
  }
  const tasks = tasksOf(trace.diagram.tasks);
  // The diagram's own order, nested steps in their place.
  const order = [...tasks.keys()];
  // Its steps as the journal recorded them, with their times; where it
  // recorded none, the tasks the run reached, as the trace lays them out.
  const rows: Row[] =
    trace.steps.length > 0
      ? trace.steps.map((step) => ({
          key: String(step.ordinal),
          task: step.task,
          state: step.state,
          took: stepTook(step, i18n.locale),
        }))
      : trace.tasks
          .map(({ task, state }) => ({ key: task, task, state, took: "" }))
          .toSorted(
            (one, other) => order.indexOf(one.task) - order.indexOf(other.task)
          );
  if (rows.length === 0) {
    return (
      <Text color="muted" size="sm">
        {failed
          ? t`It stopped before its first step.`
          : t`No steps were recorded for this run.`}
      </Text>
    );
  }
  return (
    <ol aria-label={t`Steps`} {...stylex.props(styles.rail)}>
      {rows.map((row, at) => (
        <li
          key={row.key}
          {...stylex.props(styles.step, at === rows.length - 1 && styles.last)}
        >
          <span
            aria-hidden="true"
            {...stylex.props(styles.mark, styles[stepMarks[row.state]])}
          />
          <span>
            {stepWords(tasks.get(row.task))}
            {row.state === "failed" ? (
              <span {...stylex.props(visuallyHidden)}>
                {t({ message: ", it failed here", context: "a step of a run" })}
              </span>
            ) : null}
          </span>
          <span {...stylex.props(styles.took)}>{row.took}</span>
        </li>
      ))}
    </ol>
  );
};

/**
 * How the run stands, in one plain sentence: why it stopped where it
 * failed, how long it took where it finished, what it waits for.
 */
const Standing = ({
  run,
  asks,
}: {
  run: WorkflowResourceRun;
  /** Whether it waits for the reader's answer. */
  asks: boolean;
}) => {
  const { t, i18n } = useLingui();
  if (asks) {
    return t`It waits for your answer.`;
  }
  switch (run.status) {
    case "failed": {
      return run.error === undefined
        ? t`It stopped before it finished.`
        : codeText(run.error.code, run.error.message);
    }
    case "completed": {
      const ms =
        run.endedAt === null
          ? 0
          : Date.parse(run.endedAt) - Date.parse(run.createdAt);
      const took = durationWords(ms, i18n.locale);
      return ms < 1000
        ? t`It finished right away.`
        : t`It finished in ${took}.`;
    }
    case "cancelled": {
      return t`It was stopped before it finished.`;
    }
    case "paused": {
      return t`It waits for someone or something before it goes on.`;
    }
    case "starting":
    case "running": {
      return run.aiProvider === undefined ? (
        t`It is running now.`
      ) : (
        <WaitingForAiProvider wait={run.aiProvider} />
      );
    }
    default: {
      return run.status satisfies never;
    }
  }
};

/** Its steps, for its builders: read as the panel opens, then as the run goes on. */
const Steps = ({
  trace,
  failure,
  retry,
  failed,
}: {
  trace: WorkflowRunTrace | undefined;
  failure: string | undefined;
  retry: (() => void) | undefined;
  failed: boolean;
}) => {
  const { t } = useLingui();
  return (
    <section {...stylex.props(styles.section)}>
      <h3 {...stylex.props(styles.label)}>
        {t({ message: "Steps", context: "the steps of one run" })}
      </h3>
      <RunReadFailed failure={failure} retry={retry} />
      {trace === undefined && failure === undefined ? (
        <LoadingLines lines={3} />
      ) : null}
      {trace === undefined ? null : <StepRail failed={failed} trace={trace} />}
      {trace?.truncated === true ? (
        <Text color="muted" size="sm">
          {t`Showing the first part of this run`}
        </Text>
      ) : null}
    </section>
  );
};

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
  const {
    run,
    trace,
    stepsFailure,
    failure,
    retry,
    retrySteps,
    builder,
    stop,
  } = useFollowedRun(workflow, opened, { steps: true });
  const startedBy = useStartedBy(names);
  const going = run.endedAt === null;
  const asks = going && decision?.status === "open";
  const seesResult = run.principal === names.me || admin;
  const started = formatSince(run.createdAt);
  const who = startedBy(run.principal);
  const failed = run.status === "failed";
  const fix = failed && builder;
  return (
    <>
      <SheetHeader>
        <SheetTitle>{name}</SheetTitle>
        <SheetDescription>
          <Standing asks={asks} run={run} />
        </SheetDescription>
      </SheetHeader>
      <SheetBody>
        <div {...stylex.props(styles.body)}>
          <span {...stylex.props(styles.meta)}>
            {t({
              message: `Started ${started} by ${who}`,
              context: "when a workflow run started, and who started it",
            })}
          </span>
          <RunReadFailed failure={failure} retry={retry} />
          {decision === undefined || !going ? null : (
            <DecisionCard
              decision={decision}
              level={3}
              onAnswered={onAnswered}
            />
          )}
          {run.resultWithheld ||
          (failed && run.error === undefined && !seesResult) ? (
            <RunResultView run={run} seesResult={seesResult} />
          ) : null}
          {builder ? (
            <Steps
              failed={failed}
              failure={stepsFailure}
              retry={retrySteps}
              trace={trace}
            />
          ) : null}
          {failed && !builder ? (
            <Text color="muted" size="sm">
              {t`Let whoever builds this workflow know: they can see where it stopped and change it.`}
            </Text>
          ) : null}
          <StartedWithout run={run} />
          <RunFiles run={run} workflow={workflow} />
          <RunResultBookmark run={run} person={names.me} />
          {run.result === undefined ? null : (
            <Collapsible>
              <CollapsibleTrigger>{t`What it returned`}</CollapsibleTrigger>
              <CollapsibleContent>
                <RunResultView
                  builder={builder}
                  run={run}
                  seesResult={seesResult}
                />
              </CollapsibleContent>
            </Collapsible>
          )}
        </div>
      </SheetBody>
      <SheetFooter>
        <span {...stylex.props(styles.foot)}>
          <Button asChild size="sm" variant={fix ? "default" : "outline"}>
            <Link params={{ workflow }} to="/workflows/$workflow">
              {fix ? t`Fix it in the workflow` : t`Open workflow`}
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
