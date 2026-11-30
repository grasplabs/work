import type {
  DiagramScope,
  DiagramTask,
  TraceState,
} from "@grasp-os/shared/workflow-diagrams";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  ArrowRightIcon,
  CheckIcon,
  HourglassIcon,
  Icon,
  LoaderIcon,
  PlusIcon,
  XIcon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import {
  FlowLabel,
  FlowMark,
  FlowNode,
  FlowNodeContent,
  FlowNodeHeader,
  FlowPill,
  FlowStop,
} from "./flow-parts.tsx";
import type { FlowNodeState } from "./flow-parts.tsx";
import { addOrder, kindOf, scopeWordOf, stepKinds } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";

// A workflow drawn along one line, left to right (Ruben's first
// reference, 30 November, read across as he asked): where it starts as a
// pill, then its steps along the line, each after a numbered stop, a card
// saying what kind of step it is and, in a sentence, what it does. A step that branches sends its branches off its
// card on rounded lines, each labelled ("If true", "If it fails"), the
// steps of a branch reading left to right too. Its builders add a step
// between two with the + that shows on the line where the pointer is.

/** Where a new step goes: the list (a JSON Pointer) and its place in it. */
export interface FlowInsertAt {
  list: string;
  index: number;
}

const ARROW = "0.875rem";

const styles = stylex.create({
  // The flow, left to right: where it starts, each step, where it ends.
  line: {
    display: "flex",
    alignItems: "flex-start",
    width: "max-content",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  stepAt: { display: "flex", alignItems: "flex-start" },
  // The line into a step, at the height of its card's head.
  lineTo: { gap: space["1"] },
  lineBar: {
    width: space["4"],
    height: size.hairline,
    backgroundColor: colors.border,
  },
  // The spine: one quiet line down through every stop.
  // The stop and its arrow sit level with the card's head.
  atHead: { display: "flex", alignItems: "center", minHeight: "2.5rem" },
  arrow: {
    display: "inline-flex",
    color: colors.subtleForeground,
    [iconVars.size]: ARROW,
  },
  // The room between two stops, where the + shows.
  add: {
    position: "relative",
    zIndex: 1,
    insetInlineStart: "0.125rem",
    opacity: { default: 0, ":hover": 1, ":focus-within": 1 },
    transitionProperty: "opacity",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  addShown: { opacity: 1 },
  // Where it starts: the pill, its spine running down from under it.
  block: { display: "flex", flexDirection: "column", alignItems: "flex-start" },
  // A step's branches, under its card, each off one line down its start.
  branches: {
    display: "flex",
    flexDirection: "column",
    marginInlineStart: space["6"],
  },
  branch: { display: "flex", alignItems: "stretch" },
  elbow: {
    display: "flex",
    flexShrink: 0,
    flexDirection: "column",
    width: space["6"],
  },
  elbowTop: {
    flexBasis: "1.5rem",
    flexShrink: 0,
    borderInlineStartWidth: size.hairline,
    borderBlockEndWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderEndStartRadius: radius.lg,
  },
  elbowRest: {
    flexGrow: 1,
    borderInlineStartWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.border,
    borderBlockWidth: 0,
    borderInlineEndWidth: 0,
  },
  branchBody: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["2"],
    paddingBlockStart: space["4"],
    paddingInlineStart: space["2"],
  },
  // The label sits on the elbow's line, level with the card's head.
  branchLabel: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: "2.5rem",
    marginBlockStart: "-0.75rem",
  },
  chain: { display: "flex", alignItems: "flex-start", gap: space["2"] },
  link: { display: "flex", alignItems: "center", minHeight: "2.5rem" },
});

/** How a run's trace left a task, as the canvas marks it. */
const marks: ReadonlyMap<TraceState, { state: FlowNodeState; icon: IconData }> =
  new Map([
    ["reached", { state: "done", icon: CheckIcon }],
    ["failed", { state: "failed", icon: XIcon }],
    ["waiting", { state: "waiting", icon: HourglassIcon }],
    ["running", { state: "running", icon: LoaderIcon }],
  ]);

/** What a drawing of the flow is given besides its steps. */
export interface FlowSpineProps {
  tasks: readonly DiagramTask[];
  /** What starts it, in words ("When an email arrives at aanvragen@"). */
  starts: ReactNode;
  /** A run laid over it: how its journal left each task. */
  states?: ReadonlyMap<string, TraceState>;
  /** Opens a step: its builders change it there. */
  onStep?: (task: DiagramTask) => void;
  /** Adds a step of `kind` at `at`: for its builders; none for anyone else. */
  onAdd?: (kind: StepKindName, at: FlowInsertAt) => void;
}

/** The + on a line: a short menu of every kind of step, in plain words. */
const AddStep = ({
  at,
  onAdd,
  shown = false,
}: {
  at: FlowInsertAt;
  onAdd: (kind: StepKindName, at: FlowInsertAt) => void;
  shown?: boolean;
}) => {
  const { t, i18n } = useLingui();
  return (
    <span {...stylex.props(styles.add, shown && styles.addShown)}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            aria-label={t`Add a step here`}
            size="icon-xs"
            variant="outline"
          >
            <Icon icon={PlusIcon} />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" side="right">
          <DropdownMenuLabel>{t`Add a step`}</DropdownMenuLabel>
          {addOrder.map((kind) => (
            <DropdownMenuItem
              icon={stepKinds[kind].icon}
              key={kind}
              onSelect={() => {
                onAdd(kind, at);
              }}
            >
              {i18n._(stepKinds[kind].add)}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  );
};

/** A step's card: its kind in a word, what it does in a sentence. */
const StepCard = ({
  task,
  states,
  onStep,
}: {
  task: DiagramTask;
  states: ReadonlyMap<string, TraceState> | undefined;
  onStep: ((task: DiagramTask) => void) | undefined;
}) => {
  const { i18n } = useLingui();
  const kind = kindOf(task);
  const traced = states?.get(task.id);
  const mark = traced === undefined ? undefined : marks.get(traced);
  // A run laid over it, and this step not reached: it stays, quietly.
  const quiet = states !== undefined && mark === undefined;
  const sentence = task.label ?? task.detail ?? task.id;
  return (
    <FlowNode
      label={sentence}
      onSelect={
        onStep === undefined
          ? undefined
          : () => {
              onStep(task);
            }
      }
      quiet={quiet}
      state={mark?.state}
      stateIcon={mark?.icon}
    >
      <FlowNodeHeader mark={<FlowMark icon={kind.icon} tone={kind.tone} />}>
        {i18n._(kind.word)}
      </FlowNodeHeader>
      <FlowNodeContent>{sentence}</FlowNodeContent>
    </FlowNode>
  );
};

/** Where each kind of branch keeps its list, under its step's pointer. */
const scopeKeys: ReadonlyMap<DiagramScope["kind"], string> = new Map([
  ["then", "then"],
  ["else", "else"],
  ["try", "try"],
  ["catch", "catch/do"],
  ["each", "do"],
]);

/** A branch off a step's card: its line, its label, then its steps. */
const Branch = ({
  scope,
  last,
  children,
}: {
  scope: DiagramScope;
  last: boolean;
  /** Its steps, left to right. */
  children: ReactNode;
}) => {
  const { i18n } = useLingui();
  return (
    <div {...stylex.props(styles.branch)}>
      <span aria-hidden="true" {...stylex.props(styles.elbow)}>
        <span {...stylex.props(styles.elbowTop)} />
        {last ? null : <span {...stylex.props(styles.elbowRest)} />}
      </span>
      <div {...stylex.props(styles.branchBody)}>
        <span {...stylex.props(styles.branchLabel)}>
          <FlowLabel>{i18n._(scopeWordOf(scope.kind))}</FlowLabel>
          <span {...stylex.props(styles.arrow)}>
            <Icon icon={ArrowRightIcon} />
          </span>
        </span>
        <div {...stylex.props(styles.chain)}>{children}</div>
      </div>
    </div>
  );
};

/** A step and, under its card, its branches, each step of them drawn the same way. */
const StepBlock = ({
  task,
  onStep,
  onAdd,
  states,
}: Omit<FlowSpineProps, "tasks" | "starts"> & { task: DiagramTask }) => (
  <div {...stylex.props(styles.block)}>
    <StepCard onStep={onStep} states={states} task={task} />
    {task.scopes.length === 0 ? null : (
      <div {...stylex.props(styles.branches)}>
        {task.scopes.map((scope, at) => {
          const list = `${task.pointer}/${scopeKeys.get(scope.kind) ?? "do"}`;
          return (
            <Branch
              key={`${scope.kind}-${String(at)}`}
              last={at === task.scopes.length - 1}
              scope={scope}
            >
              {scope.tasks.map((inner, index) => (
                <div key={inner.id} {...stylex.props(styles.chain)}>
                  {index === 0 ? null : (
                    <span {...stylex.props(styles.link, styles.arrow)}>
                      <Icon icon={ArrowRightIcon} />
                    </span>
                  )}
                  <StepBlock
                    onAdd={onAdd}
                    onStep={onStep}
                    states={states}
                    task={inner}
                  />
                </div>
              ))}
              {onAdd === undefined ? null : (
                <span {...stylex.props(styles.link)}>
                  <AddStep
                    at={{ list, index: scope.tasks.length }}
                    onAdd={onAdd}
                  />
                </span>
              )}
            </Branch>
          );
        })}
      </div>
    )}
  </div>
);

/** The workflow as a spine: where it starts, its numbered steps, where it ends. */
export const FlowSpine = ({
  tasks,
  starts,
  onAdd,
  ...flow
}: FlowSpineProps) => {
  const { t } = useLingui();
  return (
    <ol aria-label={t`Steps`} {...stylex.props(styles.line)}>
      <li {...stylex.props(styles.atHead)}>
        <FlowPill mark={<FlowMark icon={ZapIcon} tone="info" />}>
          {starts}
        </FlowPill>
      </li>
      {tasks.map((task, index) => (
        <li key={task.id} {...stylex.props(styles.stepAt)}>
          {/* The line to it, its number on it; its builders add a step
              before it with the + that shows there. */}
          <span {...stylex.props(styles.atHead, styles.lineTo)}>
            <span aria-hidden="true" {...stylex.props(styles.lineBar)} />
            <FlowStop>{index + 1}</FlowStop>
            {onAdd === undefined ? null : (
              <AddStep at={{ list: "/steps", index }} onAdd={onAdd} />
            )}
            <span aria-hidden="true" {...stylex.props(styles.lineBar)} />
          </span>
          <StepBlock onAdd={onAdd} task={task} {...flow} />
        </li>
      ))}
      <li {...stylex.props(styles.stepAt)}>
        <span {...stylex.props(styles.atHead, styles.lineTo)}>
          <span aria-hidden="true" {...stylex.props(styles.lineBar)} />
          {onAdd === undefined ? null : (
            <AddStep
              at={{ list: "/steps", index: tasks.length }}
              onAdd={onAdd}
            />
          )}
          <span aria-hidden="true" {...stylex.props(styles.lineBar)} />
        </span>
        <span {...stylex.props(styles.atHead)}>
          <FlowPill mark={<FlowMark icon={CheckIcon} tone="success" />}>
            {t({ message: "Done", context: "where a workflow ends" })}
          </FlowPill>
        </span>
      </li>
    </ol>
  );
};
