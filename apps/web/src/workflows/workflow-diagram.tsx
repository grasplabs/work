import type {
  DiagramTask,
  TraceState,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@grasp-os/ui/components/empty";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { useStepLine, useWayWords } from "./canvas/kind-words.ts";
import { diagramApart, stepName } from "./canvas/step-words.ts";

// A workflow's diagram as core drew it from a definition that passed the
// profile: every task in order, with every case, branch and list it
// declares. The page draws nothing of its own: no task, branch or path that
// isn't in the diagram core sent. A run's trace, when given, marks the tasks
// that run's journal reached. Showing it runs nothing. Each step, what it
// does and each of its ways go by the words the Flow's canvas has for them
// (canvas/kind-words.ts), as in the run's own steps (run-steps.tsx);
// `data-pointer` says where a step stands in the definition. Its marks and
// empty state are Damsko's; its cards and lists are laid out here.

const styles = stylex.create({
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  muted: { fontSize: font.textSm, color: colors.mutedForeground },
  name: { fontWeight: font.weightMedium },
  list: { display: "flex", flexDirection: "column", gap: space["2"] },
  // A card: an edge round a task and the lists it holds.
  card: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    padding: space["3"],
    backgroundColor: colors.card,
    borderRadius: radius.base,
    cornerShape: radius.shape,
    boxShadow: size.borderStrong,
  },
  scopes: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  scope: { display: "flex", flexDirection: "column", gap: space["2"] },
  view: { display: "flex", flexDirection: "column", gap: space["2"] },
});

/** How a run's journal left a task, in words. */
const StateBadge = ({ state }: { state: TraceState | undefined }) => {
  const { t } = useLingui();
  if (state === undefined) {
    return null;
  }
  const label = {
    reached: t({ message: "Done", context: "a step of a run that is done" }),
    running: t({ message: "Running", context: "an attempt of a step" }),
    waiting: t`Waiting`,
    failed: t`Failed`,
  }[state];
  return (
    <Badge size="sm" variant={state === "failed" ? "warning" : "default"}>
      {label}
    </Badge>
  );
};

/** What a run's journal says of its tasks, by ID. */
interface Marks {
  states: ReadonlyMap<string, TraceState>;
  /** How many attempts each made; a task with one shows none. */
  attempts: ReadonlyMap<string, number>;
}

/** Tasks in order, one under the other: a way's, by its name (`label`). */
const TaskList = ({
  tasks,
  marks,
  label,
}: {
  tasks: readonly DiagramTask[];
  marks: Marks;
  label?: string;
}) => (
  <ol aria-label={label} {...stylex.props(styles.list)}>
    {tasks.map((task) => (
      // eslint-disable-next-line no-use-before-define -- tasks nest in tasks
      <TaskItem key={task.pointer} marks={marks} task={task} />
    ))}
  </ol>
);

const TaskItem = ({ task, marks }: { task: DiagramTask; marks: Marks }) => {
  const { t } = useLingui();
  const lineOf = useStepLine();
  const wayOf = useWayWords();
  const name = stepName(task);
  const state = marks.states.get(task.id);
  const attempts = marks.attempts.get(task.id) ?? 0;
  return (
    <li
      aria-label={name}
      data-pointer={task.pointer}
      data-state={state ?? "none"}
    >
      <div {...stylex.props(styles.card)}>
        <div {...stylex.props(styles.line)}>
          <span {...stylex.props(styles.name)}>{name}</span>
          {task.guarded ? (
            <Badge size="sm">{t`Only if its condition holds`}</Badge>
          ) : null}
          {/* One that holds others is reached once any of them is, done or not: theirs say how it went. */}
          {task.scopes.length === 0 ? <StateBadge state={state} /> : null}
          {attempts > 1 ? (
            <Badge size="sm">
              {t`${plural(attempts, { one: "# attempt", other: "# attempts" })}`}
            </Badge>
          ) : null}
        </div>
        <span {...stylex.props(styles.muted)}>{lineOf(task)}</span>
        {task.scopes.length === 0 ? null : (
          <div {...stylex.props(styles.scopes)}>
            {task.scopes.map((scope) => (
              <div
                {...stylex.props(styles.scope)}
                key={`${scope.kind} ${scope.name ?? ""}`}
              >
                <span {...stylex.props(styles.muted)}>
                  {wayOf(task, scope)}
                </span>
                {scope.tasks.length === 0 ? null : (
                  <TaskList
                    label={wayOf(task, scope)}
                    marks={marks}
                    tasks={scope.tasks}
                  />
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </li>
  );
};

/** No run shown: no task marked. */
const noStates: ReadonlyMap<string, TraceState> = new Map();
const noAttempts: ReadonlyMap<string, number> = new Map();

/**
 * `diagram`, with the tasks a run reached marked as `states` says, and
 * the attempts each made: none when no run is shown.
 */
export const WorkflowDiagramView = ({
  diagram,
  states = noStates,
  attempts = noAttempts,
  label,
}: {
  diagram: WorkflowDiagram;
  states?: ReadonlyMap<string, TraceState>;
  attempts?: ReadonlyMap<string, number>;
  label: string;
}) => {
  const { t } = useLingui();
  const marks: Marks = { states, attempts };
  return (
    <section aria-label={label} {...stylex.props(styles.view)}>
      {diagram.tasks.length === 0 ? (
        <Empty size="sm">
          <EmptyHeader>
            <EmptyDescription>
              {t`No steps to draw: it works out its result in one go.`}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <TaskList marks={marks} tasks={diagramApart(diagram).tasks} />
      )}
    </section>
  );
};
