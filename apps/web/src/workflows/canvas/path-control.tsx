import type { DiagramTask } from "@grasp-os/shared/workflow-diagrams";
import { CheckIcon, ChevronRightIcon, Icon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { usePart } from "@ui-sdk/react/primitive";
import type { ReactNode } from "react";

import { canvasBehaviour } from "./canvas-behaviour.ts";
import { useHovered } from "./canvas-hover.ts";
import type { PlacedRule } from "./canvas-layout.ts";
import { place, styles } from "./canvas.styles.ts";
import type { Drawn } from "./drawn.ts";
import { NotSaved } from "./step-card.tsx";
import { dragOn, pathMove } from "./step-drag.ts";
import { pathName, stepName } from "./step-words.ts";

// A path of a choice, on its step's card: what it asks, how a test's run went
// through it, and its grip.

/** What a step on a named path's row goes by: its path, whatever its title was. */
export const ruleName = (task: DiagramTask): string =>
  pathName(task) ?? stepName(task);

/** How a test's run went by the way of a rule, as its row says. */
const testedOn = (
  { branches, path, paths }: Drawn,
  { key, task }: PlacedRule
): WayTested => {
  const id =
    branches
      .get(paths.get(key)?.holder ?? "")
      ?.find(({ rule }) => rule === task)?.id ?? "";
  return {
    taken: path?.branches.has(id) === true,
    passedBy: path?.passedBy.ways.has(id) === true,
  };
};

/** What a path's control says: its name, over its rule. */
const PathWords = ({
  name,
  says,
  covered,
  hasMenu,
  tall,
}: {
  name: string;
  says: ReactNode;
  /** Whether it says that no run takes it. */
  covered: boolean;
  /** Whether its menu stands over its chevron. */
  hasMenu: boolean;
  /** Whether it has room for two lines under its name. */
  tall: boolean;
}) => (
  <span {...stylex.props(styles.head)}>
    <span {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.title, styles.pathName)}>{name}</span>
      <span
        {...stylex.props(
          styles.subtitle,
          tall && [styles.subtitleTall, styles.pathRule],
          covered && styles.pathCovered
        )}
      >
        {/* On two lines, the second never starts with the dot: only as drawn, so a search finds it by plain spaces. */}
        {typeof says === "string" ? says.replaceAll(" · ", "\u00A0· ") : says}
      </span>
    </span>
    <span {...stylex.props(styles.pathGo, hasMenu && styles.pathGoUnder)}>
      <Icon icon={ChevronRightIcon} />
    </span>
  </span>
);

/**
 * A path of a choice: its name and the rule that leads to it, on a control of
 * its own that opens it, as a card opens its step. Its builders carry it to
 * another place in the order. A branch's Yes is one too, alone: it opens the
 * branch, which holds its rule.
 */
export const PathControl = ({
  card,
  described,
  drawn,
}: {
  card: PlacedRule;
  /** The ID of the words that say its rule. */
  described: string;
  drawn: Drawn;
}) => {
  const { t } = useLingui();
  const { hover, paths, summaries } = drawn;
  const { key, task } = card;
  const named = pathName(task);
  const name = named ?? t`Yes`;
  const says = summaries?.get(task.id);
  const at = paths.get(key);
  const move = pathMove(drawn, at);
  const { taken: isTaken, passedBy: isPassed } = testedOn(drawn, card);
  const isSibling = (id: string) => paths.get(id)?.holder === at?.holder;
  const carried = useHovered(hover, (now) => now?.carried === key);
  const drop = useHovered(hover, (now) => {
    const from = paths.get(now?.carried ?? "");
    if (now?.over !== key || from === undefined || at === undefined) {
      return null;
    }
    return from.index < at.index ? "after" : "before";
  });
  const pointed = { stage: card.stage, step: key };
  const look = (chosen: boolean) =>
    stylex.props(
      styles.placed,
      styles.card,
      styles.cardPressable,
      styles.path,
      isPassed && styles.cardSkipped,
      isTaken && styles.cardReached,
      chosen && styles.cardChosen,
      carried && styles.cardCarried,
      place.at(card.x, card.y),
      place.size(card.width, card.height)
    );
  return usePart(
    canvasBehaviour,
    "step",
    { value: key },
    {
      "aria-describedby": described,
      "aria-label": name,
      // Whole, where its control cuts it: a Yes is never cut, its rule may be.
      title: named ?? says ?? name,
      ...dragOn(
        drawn,
        key,
        isSibling,
        move === undefined
          ? undefined
          : (id) => {
              // Only its place is known of what is carried.
              const from = paths.get(id);
              if (from !== undefined && at !== undefined) {
                pathMove(drawn, from)?.(at.index);
              }
            }
      ),
      onPointerEnter: () => {
        hover.set(pointed);
      },
      onPointerLeave: () => {
        hover.leave(pointed);
      },
      className: ({ chosen }: { chosen: boolean }) => look(chosen).className,
      style: ({ chosen }: { chosen: boolean }) => look(chosen).style,
      children: ({ unsaved }) => (
        <>
          {drop === null ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.dropLine,
                place.down(drop === "before" ? -9 : card.height + 5)
              )}
            />
          )}
          {isTaken ? (
            <span aria-hidden="true" {...stylex.props(styles.pathTick)}>
              <Icon icon={CheckIcon} />
            </span>
          ) : null}
          {move === undefined || isTaken ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(styles.grip, styles.pathGrip)}
            />
          )}
          <PathWords
            name={name}
            covered={drawn.covered?.has(task.id) === true}
            hasMenu={move !== undefined}
            says={unsaved ? <NotSaved /> : says}
            tall={card.tall}
          />
        </>
      ),
    },
    "button"
  );
};

/** How a test's run went by a way: along it, or proven not to. */
export interface WayTested {
  taken: boolean;
  passedBy: boolean;
}
