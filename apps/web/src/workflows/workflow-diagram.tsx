import type {
  DiagramNext,
  DiagramScope,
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

// A workflow's diagram as core drew it from a definition that passed the
// profile: every task in order, by its ID, with every case, branch and
// list it declares, and where each goes next. The page draws nothing of
// its own: no task, branch or path that isn't in the diagram core sent.
// A run's trace, when given, marks the tasks that run's journal reached.
// Showing it runs nothing. Steps are named by their titles, so the
// drawing has no parts of its own. Its marks and empty state are
// Damsko's; its cards and lists are laid out here. The Flow draws the
// same diagram on its canvas (canvas/workflow-canvas.tsx).

const styles = stylex.create({
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  muted: { color: colors.mutedForeground },
  name: { fontWeight: font.weightMedium },
  // An ID or a literal from the definition: the quiet mono look, so it reads as an ID.
  code: {
    fontFamily: font.mono,
    fontSize: font.textXs,
    color: colors.mutedForeground,
  },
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

/** Where a task or case goes once done, in words; nothing for "next". */
const NextText = ({ next }: { next: DiagramNext | null }) => {
  const { t } = useLingui();
  if (next === null || next.kind === "continue") {
    return null;
  }
  if (next.kind === "end") {
    return <Badge size="sm">{t`Ends the workflow`}</Badge>;
  }
  if (next.kind === "exit") {
    return <Badge size="sm">{t`Leaves this list`}</Badge>;
  }
  const { task } = next;
  return <Badge size="sm">{t`Then ${task}`}</Badge>;
};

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

/** What a scope is, in words: an `if`'s branches, a `try` and its catch, a loop's steps. */
const ScopeHeading = ({ scope }: { scope: DiagramScope }) => {
  const { t } = useLingui();
  const headings = new Map<DiagramScope["kind"], string>([
    ["then", t`When it holds`],
    ["else", t`Otherwise`],
    ["try", t`Try`],
    ["catch", t`If it fails`],
    ["each", t`For each item`],
  ]);
  const heading = headings.get(scope.kind);
  return (
    <div {...stylex.props(styles.line)}>
      <span {...stylex.props(styles.muted)}>{heading}</span>
      <NextText next={scope.next} />
    </div>
  );
};

/** What a run's journal says of its tasks, by ID. */
interface Marks {
  states: ReadonlyMap<string, TraceState>;
  /** How many attempts each made; a task with one shows none. */
  attempts: ReadonlyMap<string, number>;
}

/** Tasks in order, one under the other. */
const TaskList = ({
  tasks,
  marks,
}: {
  tasks: readonly DiagramTask[];
  marks: Marks;
}) => (
  <ol {...stylex.props(styles.list)}>
    {tasks.map((task) => (
      // eslint-disable-next-line no-use-before-define -- tasks nest in tasks
      <TaskItem key={task.pointer} marks={marks} task={task} />
    ))}
  </ol>
);

/**
 * Its name: its title where the definition gives one, else its ID in the
 * quiet mono look, so an ID reads as one.
 */
const TaskId = ({ task }: { task: DiagramTask }) =>
  task.label === null ? (
    <code {...stylex.props(styles.code)}>{task.id}</code>
  ) : (
    <span {...stylex.props(styles.name)}>{task.label}</span>
  );

const TaskItem = ({ task, marks }: { task: DiagramTask; marks: Marks }) => {
  const { t } = useLingui();
  const state = marks.states.get(task.id);
  const attempts = marks.attempts.get(task.id) ?? 0;
  return (
    <li
      aria-label={task.id}
      data-pointer={task.pointer}
      data-state={state ?? "none"}
    >
      <div {...stylex.props(styles.card)}>
        <div {...stylex.props(styles.line)}>
          <TaskId task={task} />
          <Badge size="sm">{task.kind}</Badge>
          {task.detail === null ? null : (
            <code {...stylex.props(styles.code)}>{task.detail}</code>
          )}
          {task.guarded ? (
            <Badge size="sm">{t`Only if its condition holds`}</Badge>
          ) : null}
          <NextText next={task.next} />
          <StateBadge state={state} />
          {attempts > 1 ? (
            <Badge size="sm">
              {t`${plural(attempts, { one: "# attempt", other: "# attempts" })}`}
            </Badge>
          ) : null}
        </div>
        {task.scopes.length === 0 ? null : (
          <div {...stylex.props(styles.scopes)}>
            {task.scopes.map((scope) => (
              <div
                {...stylex.props(styles.scope)}
                key={`${scope.kind} ${scope.name ?? ""}`}
              >
                <ScopeHeading scope={scope} />
                {scope.tasks.length === 0 ? null : (
                  <TaskList marks={marks} tasks={scope.tasks} />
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
        <TaskList marks={marks} tasks={diagram.tasks} />
      )}
    </section>
  );
};
