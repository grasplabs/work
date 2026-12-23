import type {
  DiagramTask,
  TraceState,
  TraceStep,
  WorkflowDiagram,
  WorkflowRunTrace,
} from "@grasp-os/shared/workflow-diagrams";
import { Text } from "@grasp-os/ui/components/text";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { LoadingLines } from "../frame/page-states.tsx";
import { diagramApart, stepName, stepTitle } from "./canvas/step-words.ts";
import { failureOf, RunReadFailed } from "./run-detail.tsx";
import { durationWords } from "./runs-view.ts";

// What a run did, step by step, for its workflow's builders (core reads
// steps to them alone): one quiet line each, by the name its card has on
// the canvas, with its loop item, its tries, how long it took where that
// was a second or more, and why it failed where it did.

const styles = stylex.create({
  // One line each, a hairline down their marks.
  rail: { margin: 0, padding: 0, listStyle: "none" },
  step: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    columnGap: space["3"],
    alignItems: "start",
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
    // On the middle of the name's first line.
    marginBlockStart: `calc((${font.textSmLine} - ${size.severityDot}) / 2)`,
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
  words: { display: "grid", minWidth: 0, overflowWrap: "anywhere" },
  took: {
    color: colors.mutedForeground,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
});

/** Every task of a diagram, nested ones too, by ID, in the diagram's order. */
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

/** The name of each step of `diagram`, by its ID, as its card has it on the canvas. */
const namesOf = (diagram: WorkflowDiagram) => {
  const tasks = tasksOf(diagramApart(diagram).tasks);
  return {
    order: [...tasks.keys()],
    raises: (id: string): boolean => tasks.get(id)?.kind === "raise",
    nameOf: (id: string): string => {
      const task = tasks.get(id);
      return task === undefined ? stepTitle(id, null) : stepName(task);
    },
  };
};

/**
 * The step a run that failed with `code` stopped at: the step
 * that raises it, else its last one, if that failed, else the last that
 * failed with that very code, as a failure a catch took reads as failed
 * too. None where that doesn't say, its steps aren't read, or only their
 * first part is.
 */
export const failedStepOf = (
  trace: WorkflowRunTrace | undefined,
  code: string | null | undefined
): { id: string; name: string } | undefined => {
  if (trace === undefined || trace.truncated || trace.detailsRemoved) {
    return undefined;
  }
  const { nameOf, raises } = namesOf(trace.diagram);
  const last = trace.steps.at(-1);
  const failed =
    trace.tasks.find(({ task, state }) => state === "failed" && raises(task)) ??
    (last?.state === "failed"
      ? last
      : trace.steps.findLast(
          ({ errorCode }) => errorCode !== null && errorCode === code
        ));
  return failed === undefined
    ? undefined
    : { id: failed.task, name: nameOf(failed.task) };
};

/** How long a step took, where it took a second or more. */
const stepTook = (step: TraceStep, locale: string): string => {
  if (step.endedAt === null) {
    return "";
  }
  const ms = Date.parse(step.endedAt) - Date.parse(step.startedAt);
  return ms < 1000 ? "" : durationWords(ms, locale);
};

/** One line: a step, or a task the run reached. */
interface Row {
  key: string;
  task: string;
  state: TraceState;
  item: string | null;
  attempts: number;
  errorCode: string | null;
  took: string;
}

/** The run's steps in order, the one it failed at marked, with why. */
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
  const { order, nameOf, raises } = namesOf(trace.diagram);
  // Its steps as the journal recorded them, with their times, and the step
  // that stopped it on purpose, which records none; where it recorded
  // nothing, the tasks the run reached, in the diagram's order.
  const recorded = trace.steps.length > 0;
  const rows: Row[] = [
    ...trace.steps.map((step) => ({
      ...step,
      key: String(step.ordinal),
      took: stepTook(step, i18n.locale),
    })),
    ...trace.tasks
      .filter(
        ({ task, state }) => !recorded || (state === "failed" && raises(task))
      )
      .toSorted(
        (one, other) => order.indexOf(one.task) - order.indexOf(other.task)
      )
      .map((task) => ({
        ...task,
        key: task.task,
        item: null,
        errorCode: null,
        took: "",
      })),
  ];
  if (rows.length === 0) {
    return (
      <Text color="muted" size="sm">
        {failed
          ? t`It stopped before its first step.`
          : t`No steps were recorded for this run.`}
      </Text>
    );
  }
  const states: Readonly<Record<TraceState, string | undefined>> = {
    reached: undefined,
    running: t({ message: "Running", context: "a step of a run" }),
    waiting: t({ message: "Waiting", context: "a step of a run" }),
    failed: t({ message: "Failed", context: "a step of a run" }),
  };
  return (
    <ol aria-label={t`Steps`} {...stylex.props(styles.rail)}>
      {rows.map(({ key, task, state, item, attempts, errorCode, took }, at) => {
        const notes = [
          ...(item === null ? [] : [t`Item ${item}`]),
          ...(attempts > 1
            ? [
                t`${plural(attempts, {
                  one: "# attempt",
                  other: "# attempts",
                })}`,
              ]
            : []),
          ...(errorCode === null ? [] : [failureOf(errorCode)]),
        ].join(" · ");
        const said = states[state];
        return (
          <li
            key={key}
            {...stylex.props(
              styles.step,
              at === rows.length - 1 && styles.last
            )}
          >
            <span
              aria-hidden="true"
              {...stylex.props(styles.mark, styles[state])}
            />
            <span {...stylex.props(styles.words)}>
              <span>
                {nameOf(task)}
                {said === undefined ? null : (
                  <span {...stylex.props(visuallyHidden)}>{`, ${said}`}</span>
                )}
              </span>
              {notes === "" ? null : (
                <Text as="span" color="muted" size="xs">
                  {notes}
                </Text>
              )}
            </span>
            <span {...stylex.props(styles.took)}>{took}</span>
          </li>
        );
      })}
    </ol>
  );
};

/** Its steps as last read, and why they can't be read or be read again. */
export const RunSteps = ({
  trace,
  failure,
  retry,
  failed,
}: {
  trace: WorkflowRunTrace | undefined;
  failure: string | undefined;
  retry: (() => void) | undefined;
  /** Whether the run failed. */
  failed: boolean;
}) => {
  const { t } = useLingui();
  return (
    <>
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
    </>
  );
};
