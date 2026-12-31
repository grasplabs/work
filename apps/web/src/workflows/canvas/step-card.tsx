import type {
  DiagramTask,
  TraceStep,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { TriangleAlertIcon } from "@grasp-os/ui/lib/icons";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { usePart } from "@ui-sdk/react/primitive";
import type { ComponentProps, ReactNode } from "react";

import { canvasBehaviour } from "./canvas-behaviour.ts";
import { useHovered } from "./canvas-hover.ts";
import type { PlacedCard } from "./canvas-layout.ts";
import { place, styles } from "./canvas.styles.ts";
import type { Drawn } from "./drawn.ts";
import { useStepHint, useStepKindWords, useStepLine } from "./kind-words.ts";
import { dragStep, parentList, placeIn } from "./step-drag.ts";
import { Mark, kindIconOf, toneOf } from "./step-mark.tsx";
import { isNamed, stepName } from "./step-words.ts";

// A step's card on the canvas: its mark, its name and what it does, what it
// lacks, and how a test's run went through it.

const traceTone = {
  reached: "success",
  waiting: "warning",
  running: "info",
  failed: "destructive",
} as const;

/** A card's words beside its mark: its name, and what it does under it: over two lines where it is `tall`, or on one with `under` on the next. */
export const CardWords = ({
  mark,
  title,
  line,
  under,
  tall = false,
  children,
}: {
  mark: ReactNode;
  title: string;
  line?: ReactNode;
  under?: ReactNode;
  tall?: boolean;
  children?: ReactNode;
}) => (
  <span {...stylex.props(styles.head)}>
    {mark}
    <span {...stylex.props(styles.words)}>
      <span
        {...stylex.props(styles.title, line === undefined && styles.titleTall)}
      >
        {title}
      </span>
      {line === undefined ? null : (
        <span
          {...stylex.props(
            styles.subtitle,
            tall && under === undefined && styles.subtitleTall
          )}
        >
          {line}
        </span>
      )}
      {under === undefined || !tall ? null : (
        <span {...stylex.props(styles.subtitle)}>{under}</span>
      )}
      {children}
    </span>
  </span>
);

/** That what was typed in a closed panel isn't in the draft: in its card's line. */
export const NotSaved = ({ id }: { id?: string }) => {
  const { t } = useLingui();
  return (
    <span id={id}>
      <Badge icon={TriangleAlertIcon} size="sm" variant="warning">
        {t`Not saved yet`}
      </Badge>
    </span>
  );
};

/** How the last test of a step that finishes the run went, beside that it does: no line goes on from it, as meant. */
const TestedEnd = ({
  skipped,
  isOutcome,
}: {
  skipped: boolean;
  /** Where it stands says already that it finishes the run. */
  isOutcome: boolean;
}) => {
  const { t } = useLingui();
  const kindOf = useStepKindWords();
  return (
    <span {...stylex.props(styles.testedEnd)}>
      <Badge size="sm" variant={skipped ? "secondary" : traceTone.reached}>
        {skipped ? t`Skipped` : t`Done`}
      </Badge>
      {isOutcome ? null : (
        <>
          {" "}
          <span {...stylex.props(styles.cutName)}>{kindOf("end").line}</span>
        </>
      )}
    </span>
  );
};

/** How a step's last test went, and how long it took; a stop step's, that it `stopped` the run; without a trace, that it is proven to have been skipped. */
const TestedBadge = ({
  tested,
  stopped,
}: {
  tested: TraceStep | undefined;
  stopped: boolean;
}) => {
  const { t, i18n } = useLingui();
  const words = {
    failed: t`Failed`,
    reached: t`Done`,
    waiting: t`Waiting`,
    running: t`Running`,
  };
  if (tested === undefined || stopped) {
    return (
      <Badge size="sm" variant="secondary">
        {stopped ? t`Stopped` : t`Skipped`}
      </Badge>
    );
  }
  const { state, startedAt, endedAt } = tested;
  return (
    <Badge size="sm" variant={traceTone[state]}>
      {words[state]}
      {endedAt === null
        ? null
        : ` · ${new Intl.NumberFormat(i18n.locale, {
            style: "unit",
            unit: "millisecond",
            unitDisplay: "narrow",
          }).format(Date.parse(endedAt) - Date.parse(startedAt))}`}
    </Badge>
  );
};

/** What a step's card says of its last test, under its name. */
const TestedLine = ({
  kind,
  isOutcome,
  ...test
}: ComponentProps<typeof TestedBadge> & {
  kind: string;
  isOutcome: boolean;
}) =>
  kind === "end" &&
  (test.tested === undefined || test.tested.state === "reached") ? (
    <TestedEnd isOutcome={isOutcome} skipped={test.tested === undefined} />
  ) : (
    <TestedBadge {...test} />
  );

/** What stands of a step now, before what it does: that it isn't saved, or how its last test went; nothing where there is neither. */
const statusOf = (
  { path }: Drawn,
  { task, isOutcome }: PlacedCard,
  stopped: boolean,
  isUnsaved: boolean
): ReactNode => {
  if (isUnsaved) {
    return <NotSaved />;
  }
  const tested = path?.steps.get(task.id);
  return tested === undefined && path?.skipped.has(task.id) !== true ? null : (
    <TestedLine
      isOutcome={isOutcome}
      kind={task.kind}
      stopped={stopped}
      tested={tested}
    />
  );
};

/** The mark of a card its builders can drag: only one among others has another place to go. */
const Grip = ({ drawn, task }: { drawn: Drawn; task: DiagramTask }) => {
  const siblings = drawn.siblings.get(task.id);
  return drawn.editing?.onMove === undefined ||
    (siblings?.before ?? siblings?.after) === undefined ? null : (
    <span aria-hidden="true" {...stylex.props(styles.grip)} />
  );
};

/**
 * What a step's card says under its name: its `status` where it has one,
 * else what the step says of itself, or `plain`, what its kind does. A choice
 * says that its paths go in order, as each says its own rule; a branch whose
 * rule is on its Yes, nothing more; an outcome, as any card of its kind.
 */
const wordsOn = (
  { deciders, summaries }: Drawn,
  { task, isOutcome, tall }: PlacedCard,
  status: ReactNode,
  plain: string
): Pick<ComponentProps<typeof CardWords>, "line" | "tall" | "under"> => {
  if (task.kind === "if") {
    const isOnYes = !isNamed(task) && summaries?.has(task.id) === true;
    const line = status ?? (isOnYes ? undefined : plain);
    return { line, tall: tall && typeof line === "string" };
  }
  // An outcome says what it does as any card of its kind does: every
  // Finish card "Finishes the run", wherever it stands.
  const line = status ?? summaries?.get(task.id) ?? plain;
  return {
    line,
    under: isOutcome ? undefined : deciders?.get(task.id),
    tall: tall && typeof line === "string",
  };
};

/**
 * A step's card: a button that opens it, one tab stop among them all,
 * pressed while it is the step open (canvas-behaviour.ts `chosen`).
 */
export const StepCard = ({
  drawn,
  card,
  described,
}: {
  card: PlacedCard;
  drawn: Drawn;
  /** The ID of the words that say what it is and where it goes. */
  described: string;
}) => {
  const { t } = useLingui();
  const lineOf = useStepLine();
  const hintOf = useStepHint();
  const { task, isOutcome } = card;
  const { hover } = drawn;
  const editing = drawn.editing !== undefined;
  const app = drawn.appOf(task);
  const hint = hintOf(task);
  const tested = drawn.path?.steps.get(task.id);
  // It stops the run because the draft says so: no failure.
  const stopped = task.kind === "raise" && tested?.state === "failed";
  const skipped = drawn.path?.skipped.has(task.id) === true;
  const plain = lineOf(task, app);
  const carried = useHovered(hover, (now) => now?.carried === task.id);
  /** The side of it a step carried over it goes to: past it, from where that one stands. */
  const drop = useHovered(hover, (now) => {
    const from = drawn.cards.get(now?.carried ?? "")?.task;
    if (now?.over !== task.id || from === undefined) {
      return null;
    }
    return placeIn(from) < placeIn(task) ? "after" : "before";
  });
  /** One is carried from another list: it can't go here. */
  const outOfReach = useHovered(hover, (now) => {
    const from = drawn.cards.get(now?.carried ?? "")?.task;
    return from !== undefined && parentList(from) !== parentList(task);
  });
  const pointed = { stage: card.stage, step: task.id };
  // Its own row on the card that holds its ways, which shows it open (`Ways`).
  const headOnly = drawn.groups.has(task.id);
  const look = (chosen: boolean) =>
    stylex.props(
      styles.placed,
      styles.card,
      styles.cardPressable,
      editing && styles.cardEditing,
      skipped && styles.cardSkipped,
      headOnly && styles.cardHead,
      tested?.state === "failed" && !stopped && styles.cardFailed,
      tested?.state === "waiting" && styles.cardWaiting,
      chosen && !headOnly && styles.cardChosen,
      carried && styles.cardCarried,
      outOfReach && styles.cardOutOfReach,
      place.at(card.x, card.y),
      place.size(card.width, card.height)
    );
  return usePart(
    canvasBehaviour,
    "step",
    { value: task.id },
    {
      "aria-describedby": described,
      ...dragStep(drawn, task),
      // Whole, where its card cuts it.
      title: isOutcome ? stepName(task) : undefined,
      ...(editing
        ? {
            onPointerEnter: () => {
              hover.set(pointed);
            },
            onPointerLeave: () => {
              hover.leave(pointed);
            },
          }
        : {}),
      className: ({ chosen }: { chosen: boolean }) => look(chosen).className,
      style: ({ chosen }: { chosen: boolean }) => look(chosen).style,
      children: ({ unsaved }) => (
        <>
          <Grip drawn={drawn} task={task} />
          {drop === null ? null : (
            <span
              aria-hidden="true"
              {...stylex.props(
                styles.dropLine,
                // Under its ways too, on a card that holds them.
                place.down(
                  drop === "before"
                    ? -6
                    : (drawn.groups.get(task.id) ?? card.height) + 2
                )
              )}
            />
          )}
          <CardWords
            {...wordsOn(
              drawn,
              card,
              statusOf(drawn, card, stopped, unsaved),
              plain
            )}
            mark={
              <Mark
                app={app}
                hint={hint}
                icon={kindIconOf(task)}
                tone={toneOf(task, app, skipped)}
              />
            }
            title={stepName(task)}
          >
            {task.guarded ? (
              // Said in its description: for the eye here.
              <span aria-hidden="true" {...stylex.props(styles.guard)}>
                <Badge size="sm" variant="secondary">
                  {t`Only if its condition holds`}
                </Badge>
              </span>
            ) : null}
          </CardWords>
        </>
      ),
    },
    "button"
  );
};
