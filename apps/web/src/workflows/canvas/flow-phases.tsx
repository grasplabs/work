import type {
  DiagramTask,
  TraceState,
} from "@grasp-os/shared/workflow-diagrams";
import {
  ArrowRightIcon,
  ChevronDownIcon,
  Icon,
  ZapIcon,
} from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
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
} from "./flow-parts.tsx";
import { kindOf, scopeWordOf } from "./step-kinds.ts";

// A workflow drawn in phases (Ruben's second reference, 30 November):
// where it starts, then each phase a quiet column with its name and how
// many steps it holds, its steps down it, the next phase to its right.
// A step's branches sit under it, indented, each labelled.

const styles = stylex.create({
  flow: { display: "flex", alignItems: "flex-start", gap: space["3"] },
  link: {
    display: "flex",
    alignItems: "center",
    minHeight: "3.5rem",
    color: colors.subtleForeground,
    [iconVars.size]: "0.875rem",
  },
  phase: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    boxSizing: "border-box",
    width: "19rem",
    padding: space["3"],
    backgroundColor: `color-mix(in oklab, ${colors.card} 60%, transparent)`,
    borderRadius: radius["2xl"],
    cornerShape: radius.shape,
    boxShadow: `0 0 0 ${size.hairline} ${colors.border}`,
  },
  phaseHead: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingInline: space["1"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    [iconVars.size]: "0.875rem",
  },
  phaseName: { fontWeight: font.weightMedium },
  phaseCount: { flexGrow: 1, color: colors.mutedForeground },
  chevron: { display: "inline-flex", color: colors.mutedForeground },
  steps: { display: "flex", flexDirection: "column", gap: space["3"] },
  branch: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: space["2"],
    marginInlineStart: space["4"],
    paddingInlineStart: space["3"],
    borderInlineStartWidth: size.hairline,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.border,
  },
  start: { display: "flex", alignItems: "center", minHeight: "3.5rem" },
});

/** A phase: its name and its steps' ids, in order. */
export interface FlowPhase {
  id: string;
  title: string;
  steps: readonly string[];
}

/** A step in a phase, and its branches under it. */
const PhaseStep = ({
  task,
  states,
}: {
  task: DiagramTask;
  states: ReadonlyMap<string, TraceState> | undefined;
}) => {
  const { i18n } = useLingui();
  const kind = kindOf(task);
  const traced = states?.get(task.id);
  return (
    <>
      <FlowNode
        quiet={states !== undefined && traced === undefined}
        state={traced === "reached" ? "done" : undefined}
      >
        <FlowNodeHeader mark={<FlowMark icon={kind.icon} tone={kind.tone} />}>
          {i18n._(kind.word)}
        </FlowNodeHeader>
        <FlowNodeContent>
          {task.label ?? task.detail ?? task.id}
        </FlowNodeContent>
      </FlowNode>
      {task.scopes.map((scope, at) => (
        <div
          key={`${scope.kind}-${String(at)}`}
          {...stylex.props(styles.branch)}
        >
          <FlowLabel>{i18n._(scopeWordOf(scope.kind))}</FlowLabel>
          {scope.tasks.map((inner) => (
            <PhaseStep key={inner.id} states={states} task={inner} />
          ))}
        </div>
      ))}
    </>
  );
};

/** The workflow in phases, left to right, after where it starts. */
export const FlowPhases = ({
  tasks,
  phases,
  starts,
  states,
}: {
  tasks: readonly DiagramTask[];
  phases: readonly FlowPhase[];
  starts: ReactNode;
  states?: ReadonlyMap<string, TraceState>;
}) => {
  const { t } = useLingui();
  const byId = new Map(tasks.map((task) => [task.id, task]));
  return (
    <div {...stylex.props(styles.flow)}>
      <span {...stylex.props(styles.start)}>
        <FlowPill mark={<FlowMark icon={ZapIcon} tone="info" />}>
          {starts}
        </FlowPill>
      </span>
      {phases.map((phase) => {
        const count = phase.steps.length;
        return (
          <div key={phase.id} {...stylex.props(styles.flow)}>
            <span aria-hidden="true" {...stylex.props(styles.link)}>
              <Icon icon={ArrowRightIcon} />
            </span>
            <section aria-label={phase.title} {...stylex.props(styles.phase)}>
              <span {...stylex.props(styles.phaseHead)}>
                <span {...stylex.props(styles.phaseName)}>{phase.title}</span>
                <span {...stylex.props(styles.phaseCount)}>
                  {t`${plural(count, { one: "# step", other: "# steps" })}`}
                </span>
                <span aria-hidden="true" {...stylex.props(styles.chevron)}>
                  <Icon icon={ChevronDownIcon} />
                </span>
              </span>
              <div {...stylex.props(styles.steps)}>
                {phase.steps.map((id) => {
                  const task = byId.get(id);
                  return task === undefined ? null : (
                    <PhaseStep key={id} states={states} task={task} />
                  );
                })}
              </div>
            </section>
          </div>
        );
      })}
    </div>
  );
};
