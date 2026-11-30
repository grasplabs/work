import type {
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
import { CheckIcon, Icon, PlusIcon, ZapIcon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  duration,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";
import type { ReactNode } from "react";

import { FlowLabel } from "./flow-parts.tsx";
import type { FlowInsertAt } from "./flow-spine.tsx";
import { StepItem } from "./step-item.tsx";
import { addOrder, kindOf, scopeWordOf, stepKinds } from "./step-kinds.ts";
import type { StepKindName } from "./step-kinds.ts";

// A workflow drawn as a tree, left to right (Ruben's third reference,
// 30 November, read across as he asked: "left to right building"): each
// step a card with its mark, a small line saying which step and what kind
// it is, and its title; a step that branches splits into rows, each
// labelled, that join again after it. Between any two steps, on the line,
// a + adds one.

const CARD = "18rem";

const styles = stylex.create({
  tree: { display: "flex", alignItems: "center", width: "max-content" },
  list: { display: "flex", alignItems: "center" },
  card: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    width: CARD,
    paddingInline: space["3"],
    paddingBlock: space["3"],
    backgroundColor: colors.card,
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    boxShadow: `${shadow.sm}, 0 0 0 ${size.hairline} ${colors.border}`,
    fontFamily: font.sans,
    transitionProperty: "opacity",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // The end of the flow: drawn with an ink edge, as the reference's last node.
  cardEnd: { boxShadow: `${shadow.sm}, 0 0 0 1.5px ${colors.foreground}` },
  quiet: { opacity: 0.45 },
  tile: {
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: "2.25rem",
    height: "2.25rem",
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    [iconVars.size]: "1.125rem",
  },
  words: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  over: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  title: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    textWrap: "pretty",
  },
  // A line between two cards, a + halfway along it.
  link: {
    position: "relative",
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: space["12"],
    alignSelf: "stretch",
  },
  line: {
    position: "absolute",
    insetInline: 0,
    insetBlockStart: "50%",
    height: size.hairline,
    backgroundColor: colors.borderStrongColor,
  },
  add: { position: "relative", zIndex: 1 },
  // A step's branches: one under the other, joined to it before and after.
  split: { display: "flex", flexDirection: "column", alignItems: "stretch" },
  row: { display: "flex", alignItems: "center" },
  // A branch's own steps, with room above and below inside its row, so the
  // bar joining the rows runs on unbroken.
  rowSteps: { paddingBlock: space["3"] },
  // The bar that joins the rows: each row draws its half of it.
  join: {
    display: "flex",
    flexDirection: "column",
    alignSelf: "stretch",
    width: size.hairline,
  },
  half: { flexGrow: 1, flexBasis: 0 },
  halfLine: { backgroundColor: colors.borderStrongColor },
  labelled: {
    position: "relative",
    display: "grid",
    flexShrink: 0,
    placeItems: "center",
    width: "7rem",
    alignSelf: "stretch",
  },
  grow: {
    position: "relative",
    flexGrow: 1,
    minWidth: space["6"],
    alignSelf: "stretch",
  },
  stateDot: {
    position: "absolute",
    insetBlockStart: `calc(-1 * ${space["2"]})`,
    insetInlineEnd: `calc(-1 * ${space["2"]})`,
    display: "grid",
    placeItems: "center",
    width: "1.125rem",
    height: "1.125rem",
    borderRadius: radius.circle,
    backgroundColor: colors.successFill,
    color: colors.successFillForeground,
    boxShadow: `0 0 0 2px ${colors.card}`,
    [iconVars.size]: "0.75rem",
  },
});

/** What the tree is given besides its steps. */
export interface FlowTreeProps {
  tasks: readonly DiagramTask[];
  /** What starts it, in words. */
  starts: ReactNode;
  states?: ReadonlyMap<string, TraceState>;
  onAdd?: (kind: StepKindName, at: FlowInsertAt) => void;
}

/** The line between two cards, and the + on it that adds a step there. */
const Link = ({
  at,
  onAdd,
}: {
  at: FlowInsertAt;
  onAdd: FlowTreeProps["onAdd"];
}) => {
  const { t, i18n } = useLingui();
  return (
    <div {...stylex.props(styles.link)}>
      <span aria-hidden="true" {...stylex.props(styles.line)} />
      {onAdd === undefined ? null : (
        <span {...stylex.props(styles.add)}>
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
            <DropdownMenuContent align="center" side="right">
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
      )}
    </div>
  );
};

/** One half of the bar that joins a row to its neighbours. */
const Join = ({ first, last }: { first: boolean; last: boolean }) => (
  <span aria-hidden="true" {...stylex.props(styles.join)}>
    <span {...stylex.props(styles.half, !first && styles.halfLine)} />
    <span {...stylex.props(styles.half, !last && styles.halfLine)} />
  </span>
);

/** A list of steps, top to bottom, a line and its + between each two. */
const Steps = ({
  tasks,
  list,
  numbered,
  onAdd,
}: Omit<FlowTreeProps, "tasks" | "starts" | "states"> & {
  tasks: readonly DiagramTask[];
  list: string;
  /** Whether its steps are the workflow's own, numbered. */
  numbered: boolean;
}) => {
  const { t, i18n } = useLingui();
  return (
    <div {...stylex.props(styles.list)}>
      {tasks.map((task, index) => {
        const kind = kindOf(task);
        const word = i18n._(kind.word);
        const step = index + 1;
        return (
          <Fragment key={task.id}>
            {index === 0 ? null : <Link at={{ list, index }} onAdd={onAdd} />}
            <StepItem
              icon={kind.icon}
              line={numbered ? t`Step ${step} · ${word}` : word}
              more={t`More for this step`}
              title={task.label ?? task.detail ?? task.id}
            />
            {task.scopes.length === 0 ? null : (
              <>
                <div {...stylex.props(styles.link)}>
                  <span aria-hidden="true" {...stylex.props(styles.line)} />
                </div>
                <div {...stylex.props(styles.split)}>
                  {task.scopes.map((scope, at) => (
                    <div
                      key={`${scope.kind}-${String(at)}`}
                      {...stylex.props(styles.row)}
                    >
                      <Join
                        first={at === 0}
                        last={at === task.scopes.length - 1}
                      />
                      <div {...stylex.props(styles.labelled)}>
                        <span
                          aria-hidden="true"
                          {...stylex.props(styles.line)}
                        />
                        <span {...stylex.props(styles.add)}>
                          <FlowLabel>
                            {i18n._(scopeWordOf(scope.kind))}
                          </FlowLabel>
                        </span>
                      </div>
                      <div {...stylex.props(styles.rowSteps)}>
                        <Steps
                          list={`${task.pointer}/${scope.kind === "each" ? "do" : scope.kind}`}
                          numbered={false}
                          onAdd={onAdd}
                          tasks={scope.tasks}
                        />
                      </div>
                      <div {...stylex.props(styles.grow)}>
                        <span
                          aria-hidden="true"
                          {...stylex.props(styles.line)}
                        />
                      </div>
                      <Join
                        first={at === 0}
                        last={at === task.scopes.length - 1}
                      />
                    </div>
                  ))}
                </div>
              </>
            )}
          </Fragment>
        );
      })}
    </div>
  );
};

/** The workflow as a tree: where it starts, its steps and branches, where it ends. */
export const FlowTree = ({ tasks, starts, onAdd }: FlowTreeProps) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.tree)}>
      <StepItem
        icon={ZapIcon}
        line={t({ message: "Starts", context: "where a workflow starts" })}
        title={starts}
      />
      <Link at={{ list: "/steps", index: 0 }} onAdd={onAdd} />
      <Steps list="/steps" numbered onAdd={onAdd} tasks={tasks} />
      <Link at={{ list: "/steps", index: tasks.length }} onAdd={onAdd} />
      <StepItem
        icon={CheckIcon}
        line={t({ message: "End", context: "where a workflow ends" })}
        title={t`Done`}
      />
    </div>
  );
};
