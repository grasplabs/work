import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useId } from "react";

import { formatList } from "../../format.ts";
import { firstPathOf } from "../workflow-edit.ts";
import { ruleKey } from "./canvas-layout.ts";
import type { PlacedRule } from "./canvas-layout.ts";
import { styles } from "./canvas.styles.ts";
import type { Drawn } from "./drawn.ts";
import { useStepHint, useWayWords } from "./kind-words.ts";
import { PathControl } from "./path-control.tsx";
import { AddPath, AddStep, AddToWays } from "./step-adders.tsx";
import { StepCard } from "./step-card.tsx";
import { CardMenu, PathMenu } from "./step-menus.tsx";
import { isNamed, stepName } from "./step-words.ts";

// The canvas's steps as a list, in the order the workflow reads: a step's
// ways as lists inside it, a choice's paths as one.

/**
 * Steps in the order the workflow reads them, as a list: each step's card,
 * the words that say what it is and where it goes, and its ways as lists
 * inside it.
 */
export const StepList = ({
  tasks,
  label,
  drawn,
}: {
  tasks: readonly DiagramTask[];
  label: string;
  drawn: Drawn;
}) => (
  // `role` again: with its marks gone, Safari's VoiceOver no longer reads it as a list.
  // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- see above
  <ol aria-label={label} role="list" {...stylex.props(styles.list)}>
    {tasks.map((task) => (
      // eslint-disable-next-line no-use-before-define -- steps nest in steps
      <StepItem drawn={drawn} key={task.pointer} task={task} />
    ))}
  </ol>
);

/** A path of a choice or a branch's Yes, where the step has one here: its control and its menu, and in words its rule and where it goes `on` to with no steps. */
const PathItem = ({
  rule,
  on,
  drawn,
}: {
  rule: PlacedRule | undefined;
  on?: string | undefined;
  drawn: Drawn;
}) => {
  const said = useId();
  return rule === undefined ? null : (
    <>
      <PathControl card={rule} described={said} drawn={drawn} />
      <span aria-hidden="true" id={said} {...stylex.props(visuallyHidden)}>
        {[drawn.summaries?.get(rule.task.id), on]
          .filter((words) => words !== undefined)
          .join(". ")}
      </span>
      <PathMenu drawn={drawn} rule={rule} />
    </>
  );
};

/**
 * The paths of the choice `task` in the order a run checks them, each an item
 * with its steps, then the way none of them leads to: as its card's rows
 * stand, though each rule is in the `else` of the one before it. One with no
 * steps says where it goes on.
 */
const ChoicePaths = ({ task, drawn }: { task: DiagramTask; drawn: Drawn }) => {
  const wayOf = useWayWords();
  const next = drawn.ways.get(task.id);
  return (
    // `role` again: as `StepList` has it.
    // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- see above
    <ol aria-label={stepName(task)} role="list" {...stylex.props(styles.list)}>
      {(drawn.branches.get(task.id) ?? []).map((branch) => {
        const { rule, scope } = branch;
        const name = wayOf(task, scope);
        const steps = scope?.tasks ?? [];
        const on = steps.length === 0 ? next : undefined;
        return (
          // By its place: one that moves leaves the focus where it is.
          <li
            aria-label={name}
            data-pointer={rule?.pointer}
            key={rule?.pointer ?? "else"}
          >
            {rule === null ? (
              <span {...stylex.props(visuallyHidden)}>{on}</span>
            ) : (
              <PathItem
                drawn={drawn}
                on={on}
                rule={drawn.rules.get(ruleKey(rule, task.id))}
              />
            )}
            <AddToWays drawn={drawn} task={task} ways={[branch]} />
            {steps.length === 0 ? null : (
              <StepList drawn={drawn} label={name} tasks={steps} />
            )}
          </li>
        );
      })}
    </ol>
  );
};

/**
 * Where a step goes on, in words. The lists inside one that branches say it
 * of their own steps: it says so itself only of a way with none. A choice's
 * paths each say their own (`ChoicePaths`).
 */
const useWaysOn = ({
  branches,
  ways,
}: Drawn): ((task: DiagramTask) => string[]) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  return (task) => {
    const next = ways.get(task.id);
    if (next === undefined || isNamed(task)) {
      return [];
    }
    const own = branches.get(task.id) ?? [];
    const empty = own.filter(
      ({ scope }) => scope === null || scope.tasks.length === 0
    );
    return empty.length === own.length
      ? [next]
      : empty.map(
          ({ scope }) => t`${{ name: wayOf(task, scope) }}: ${{ words: next }}`
        );
  };
};

const StepItem = ({ task, drawn }: { task: DiagramTask; drawn: Drawn }) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  const hintOf = useStepHint();
  const waysOn = useWaysOn(drawn);
  const said = useId();
  const card = drawn.cards.get(task.id);
  const isChoice = isNamed(task);
  const add = drawn.adds.get(task.id);
  const addPath = drawn.addPaths.get(task.id);
  const { editing } = drawn;
  const name = stepName(task);
  const siblings = drawn.siblings.get(task.id);
  const branches = drawn.branches.get(task.id) ?? [];
  // Only what the trace proves (test-path.ts): nothing of a way left open.
  const taken = branches
    .filter(({ id }) => drawn.path?.branches.has(id) === true)
    .map(({ scope }) => wayOf(task, scope));
  const ways = formatList(taken);
  return (
    <li aria-label={name} data-pointer={task.pointer}>
      {card === undefined ? null : (
        <StepCard card={card} described={said} drawn={drawn} />
      )}
      {isChoice ? null : (
        <PathItem drawn={drawn} rule={drawn.rules.get(firstPathOf(task.id))} />
      )}
      <span id={said} {...stylex.props(visuallyHidden)}>
        {[
          // A choice's card says it.
          isChoice ? undefined : hintOf(task),
          task.guarded ? t`Only if its condition holds` : undefined,
          taken.length === 0 ? undefined : t`The test went this way: ${ways}`,
          ...waysOn(task),
        ]
          .filter((words) => words !== undefined)
          // Each its own sentence, said once each.
          .map((words) => words.replace(/\.$/u, ""))
          .join(". ")}
      </span>
      {card === undefined || editing === undefined ? null : (
        <CardMenu
          addAfter={siblings?.addAfter}
          addBefore={siblings?.addBefore}
          after={siblings?.after}
          before={siblings?.before}
          card={card}
          editing={editing}
          hover={drawn.hover}
          name={name}
        />
      )}
      {addPath === undefined || editing === undefined ? null : (
        <AddPath box={addPath} editing={editing} name={name} />
      )}
      {add === undefined || editing === undefined ? null : (
        <AddStep add={add} after={name} editing={editing} />
      )}
      {isChoice ? (
        <ChoicePaths drawn={drawn} task={task} />
      ) : (
        <>
          <AddToWays drawn={drawn} task={task} ways={branches} />
          {task.scopes.map((scope) => (
            <StepList
              drawn={drawn}
              key={`${scope.kind} ${scope.name ?? ""}`}
              label={wayOf(task, scope)}
              tasks={scope.tasks}
            />
          ))}
        </>
      )}
    </li>
  );
};
