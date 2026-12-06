import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  CircleCheckIcon,
  HourglassIcon,
  Icon,
  InboxIcon,
  PlayIcon,
  RepeatIcon,
  ScanIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SplitIcon,
  CircleAlertIcon,
  UsersIcon,
  ZapIcon,
  ZoomInIcon,
  ZoomOutIcon,
} from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import { useId } from "react";
import type { ReactNode } from "react";

import { canvasBehaviour } from "./canvas-behaviour.ts";
import { CARD_H, CARD_W, layoutOf } from "./canvas-layout.ts";
import type { CanvasLayout, LaneLabel, PlacedCard } from "./canvas-layout.ts";

// A workflow's canvas, read only: core's diagram drawn as cards joined by
// lines, top to bottom, on a dotted ground that pans and zooms
// (canvas-behaviour.ts). Its look is the concept canvas's: each step a
// card with its kind's mark, its title, and what it is and does in a
// quiet line under it; what is worth knowing at a glance (only if a
// condition holds, where it goes when not next) in pills above it; a
// step's ways side by side under it, each named on its line; a `try`'s
// steps when it fails in a lane beside it.
//
// For a screen reader it is a list: the steps in the order the workflow
// reads, a step's ways as lists inside it, each named, and each step's
// card a button that says what it is and where it goes next. The lines
// and the names on them are drawn for the eye alone.

const REDUCED = media.reducedMotion;

const styles = stylex.create({
  canvas: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: "24rem",
  },
  // The frame: it clips the drawing and takes the gestures, on the dotted
  // ground the concept canvas stands on.
  frame: {
    position: "relative",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    overflow: "clip",
    backgroundColor: colors.muted,
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
    touchAction: "none",
    userSelect: "none",
    cursor: "grab",
  },
  // What the browser scrolls for find in page and focus (the viewport's
  // `bindFindable`): it fills the frame, passes presses on empty ground
  // through to it, and shows no bars.
  pane: {
    position: "absolute",
    inset: 0,
    overflow: "scroll",
    scrollbarWidth: "none",
    pointerEvents: "none",
  },
  world: {
    position: "absolute",
    top: 0,
    left: 0,
    pointerEvents: "auto",
  },
  // The steps as a list for a screen reader: no room and no marks of its own.
  list: { margin: 0, padding: 0, listStyle: "none" },
  lines: {
    position: "absolute",
    top: 0,
    left: 0,
    width: 1,
    height: 1,
    overflow: "visible",
    pointerEvents: "none",
  },
  line: {
    fill: "none",
    stroke: `color-mix(in oklab, color-mix(in oklab, ${colors.info} 60%, ${colors.mutedForeground}) 30%, transparent)`,
    strokeWidth: size.lineStrong,
    strokeLinecap: "round",
  },
  card: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    paddingInline: space["3"],
    borderWidth: 0,
    borderRadius: `calc(${radius.lg} + ${space["3"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.foreground,
    font: "inherit",
    textAlign: "start",
    boxShadow: shadow.md,
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
    transitionProperty: { default: "box-shadow", [REDUCED]: "none" },
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
  },
  // Opened: a quiet ring in the brand's tone, the card as it was.
  cardChosen: {
    boxShadow: `${shadow.md}, 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.primary} 55%, transparent)`,
  },
  // Where it starts and where it ends: cards of the drawing, not steps.
  cardStill: { cursor: "inherit" },
  tile: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    color: colors.mintDeep,
  },
  words: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  title: {
    overflow: "hidden",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  subtitle: {
    overflow: "hidden",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // A card's pills: above it, flush with its left edge, side by side.
  pills: {
    position: "absolute",
    insetBlockEnd: "100%",
    insetInlineStart: `calc(-1 * ${space["1"]})`,
    display: "flex",
    gap: space["1"],
    maxWidth: "100%",
    padding: space["1"],
    overflow: "hidden",
    whiteSpace: "nowrap",
  },
  // A way's name on its line: the ground behind it, so the line stops at its edge.
  label: {
    position: "absolute",
    zIndex: 2,
    translate: "-50% -50%",
    padding: size.hairline,
    borderRadius: radius.full,
    backgroundColor: colors.muted,
    pointerEvents: "none",
    whiteSpace: "nowrap",
  },
  // The canvas's tools, over its top left corner.
  tools: {
    position: "absolute",
    zIndex: 3,
    insetBlockStart: space["3"],
    insetInlineStart: space["3"],
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    padding: space["1"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
  },
  // What a builder has beside the drawing, over its top right corner.
  corner: {
    position: "absolute",
    zIndex: 3,
    insetBlockStart: space["3"],
    insetInlineEnd: space["3"],
  },
});

// The layout's places come in as values: StyleX reads only its own file's constants.
const place = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
  // A card's box, centred on its x.
  box: (width: number, height: number) => ({
    width,
    height,
    marginInlineStart: -width / 2,
  }),
});

/** A step kind's mark. */
const kindIcons: Record<string, IconData> = {
  call: ZapIcon,
  generate: SparklesIcon,
  decide: UsersIcon,
  if: SplitIcon,
  forEach: RepeatIcon,
  wait: HourglassIcon,
  waitForEvent: InboxIcon,
  try: ShieldAlertIcon,
  raise: CircleAlertIcon,
};

/** What each kind of step is, in a word or two, as its card says it. */
const useKindWords = (): ((kind: string) => string) => {
  const { t } = useLingui();
  const words: Record<string, string> = {
    call: t({ message: "Do", context: "a workflow step that acts in an app" }),
    generate: t({ message: "Ask AI", context: "a workflow step" }),
    decide: t({ message: "Ask a person", context: "a workflow step" }),
    if: t({
      message: "If",
      context: "a workflow step that goes one way or another",
    }),
    forEach: t({
      message: "For each",
      context: "a workflow step that repeats",
    }),
    wait: t({ message: "Wait", context: "a workflow step" }),
    waitForEvent: t({
      message: "Wait for an event",
      context: "a workflow step",
    }),
    try: t({
      message: "Try",
      context: "a workflow step with a way when it fails",
    }),
    raise: t({
      message: "Stop",
      context: "a workflow step that ends it with an error",
    }),
  };
  return (kind) => words[kind] ?? kind;
};

/** A step's name: its title, else its ID. */
export const stepName = (task: DiagramTask): string => task.label ?? task.id;

/** What a list of a step is, as its line and the list inside it are named. */
export const useScopeWords = (): ((scope: DiagramScope) => string) => {
  const { t } = useLingui();
  const words = new Map<DiagramScope["kind"], string>([
    ["then", t`When it holds`],
    ["else", t`Otherwise`],
    ["try", t`Try`],
    ["catch", t`If it fails`],
    ["each", t`For each item`],
  ]);
  return (scope) => words.get(scope.kind) ?? scope.kind;
};

/** Where a step goes once done, in words, where that isn't on to what follows it. */
export const useNextWords = (): ((task: DiagramTask) => string | null) => {
  const { t } = useLingui();
  const ends = t`Ends the workflow`;
  const leaves = t`Leaves this list`;
  const wordsOf = (step: DiagramTask): string | null => {
    const { next } = step;
    if (next.kind === "task") {
      const { task } = next;
      return t`Then ${task}`;
    }
    if (next.kind === "continue") {
      return null;
    }
    return next.kind === "end" ? ends : leaves;
  };
  return wordsOf;
};

/** A step's kind and what it does, as its card's quiet line and a screen reader say it. */
export const useStepLine = (): ((task: DiagramTask) => string) => {
  const kindOf = useKindWords();
  return (task) =>
    task.detail === null
      ? kindOf(task.kind)
      : `${kindOf(task.kind)} · ${task.detail}`;
};

/** A card's face: its mark, then its title and its quiet line. */
const Face = ({
  icon,
  title,
  line,
}: {
  icon: IconData;
  title: string;
  line?: ReactNode;
}) => (
  <>
    <span {...stylex.props(styles.tile)}>
      <Icon icon={icon} />
    </span>
    <span {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.title)}>{title}</span>
      {line === undefined ? null : (
        <span {...stylex.props(styles.subtitle)}>{line}</span>
      )}
    </span>
  </>
);

/** The pills above a step's card: only if its condition holds, and where it goes when not next. */
const Pills = ({ task }: { task: DiagramTask }) => {
  const { t } = useLingui();
  const nextOf = useNextWords();
  const next = nextOf(task);
  if (!task.guarded && next === null) {
    return null;
  }
  return (
    <span aria-hidden="true" {...stylex.props(styles.pills)}>
      {task.guarded ? (
        <Badge size="sm" variant="secondary">
          {t`Only if its condition holds`}
        </Badge>
      ) : null}
      {next === null ? null : (
        <Badge size="sm" variant="secondary">
          {next}
        </Badge>
      )}
    </span>
  );
};

/** What the reading order needs of each step: where it goes next, in words. */
type ThenOf = ReadonlyMap<string, string>;

/**
 * Each step's way on, in words, in reading order: its own `then` where it
 * names one, else the step after it in its list, else what follows the
 * step that holds the list, else the end.
 */
const useThenOf = (diagram: WorkflowDiagram): ThenOf => {
  const { t } = useLingui();
  const nextOf = useNextWords();
  const ways = new Map<string, string>();
  const ends = t`Ends the workflow`;
  const walk = (tasks: readonly DiagramTask[], after: string): void => {
    for (const [index, current] of tasks.entries()) {
      const following = tasks[index + 1];
      const task = following === undefined ? undefined : stepName(following);
      const on = task === undefined ? after : t`Then ${task}`;
      ways.set(current.id, nextOf(current) ?? on);
      for (const scope of current.scopes) {
        walk(scope.tasks, on);
      }
    }
  };
  walk(diagram.tasks, ends);
  return ways;
};

/** A step's card: a button that opens it, one tab stop among them all. */
const StepCard = ({
  card,
  chosen,
  described,
}: {
  card: PlacedCard;
  chosen: boolean;
  /** The ID of the words that say what it is and where it goes. */
  described: string;
}) => {
  const lineOf = useStepLine();
  const { task } = card;
  return usePart(
    canvasBehaviour,
    "step",
    { value: task.id },
    {
      "aria-describedby": described,
      "aria-haspopup": "dialog",
      ...stylex.props(
        styles.card,
        chosen && styles.cardChosen,
        place.box(CARD_W, CARD_H),
        place.at(card.x, card.y)
      ),
      children: (
        <>
          <Face
            icon={kindIcons[task.kind] ?? ZapIcon}
            line={lineOf(task)}
            title={stepName(task)}
          />
          <Pills task={task} />
        </>
      ),
    },
    "button"
  );
};

/** What the drawing needs to draw a step. */
interface Drawn {
  cards: ReadonlyMap<string, PlacedCard>;
  /** The names on each step's ways' lines, by the step's ID. */
  labels: ReadonlyMap<string, LaneLabel[]>;
  ways: ThenOf;
  chosen: string | null;
}

/**
 * Steps in the order the workflow reads them, as a list: each step's card,
 * the words that say what it is and where it goes, and its ways as lists
 * inside it.
 */
const StepList = ({
  tasks,
  label,
  drawn,
}: {
  tasks: readonly DiagramTask[];
  label: string;
  drawn: Drawn;
}) => (
  <ol aria-label={label} {...stylex.props(styles.list)}>
    {tasks.map((task) => (
      // eslint-disable-next-line no-use-before-define -- steps nest in steps
      <StepItem drawn={drawn} key={task.pointer} task={task} />
    ))}
  </ol>
);

const StepItem = ({ task, drawn }: { task: DiagramTask; drawn: Drawn }) => {
  const { t } = useLingui();
  const scopeOf = useScopeWords();
  const lineOf = useStepLine();
  const said = useId();
  const card = drawn.cards.get(task.id);
  return (
    <li aria-label={stepName(task)} data-pointer={task.pointer}>
      {card === undefined ? null : (
        <StepCard
          card={card}
          chosen={drawn.chosen === task.id}
          described={said}
        />
      )}
      {drawn.labels.get(task.id)?.map((label) => (
        // A way's name on its line: for the eye; the list inside says it.
        <span
          aria-hidden="true"
          key={label.id}
          {...stylex.props(styles.label, place.at(label.x, label.y))}
        >
          <Badge size="sm" variant="outline">
            {scopeOf(label.scope)}
          </Badge>
        </span>
      ))}
      <span id={said} {...stylex.props(visuallyHidden)}>
        {[
          lineOf(task),
          task.guarded ? t`Only if its condition holds` : undefined,
          drawn.ways.get(task.id),
        ]
          .filter((words) => words !== undefined)
          .join(". ")}
      </span>
      {task.scopes.map((scope) => (
        <StepList
          drawn={drawn}
          key={`${scope.kind} ${scope.name ?? ""}`}
          label={scopeOf(scope)}
          tasks={scope.tasks}
        />
      ))}
    </li>
  );
};

/** The lines: for the eye alone. */
const Lines = ({ layout }: { layout: CanvasLayout }) => (
  <svg aria-hidden="true" {...stylex.props(styles.lines)}>
    {layout.lines.map(({ id, d }) => (
      <path d={d} key={id} {...stylex.props(styles.line)} />
    ))}
  </svg>
);

/** Everything on the canvas, moved by the viewport's one transform. */
const World = ({ children }: { children: ReactNode }) =>
  usePart(
    canvasBehaviour,
    "world",
    {},
    { ...stylex.props(styles.world), children },
    "div"
  );

/** What the browser scrolls, which the viewport turns into pans. */
const Pane = ({ children }: { children: ReactNode }) =>
  usePart(
    canvasBehaviour,
    "pane",
    {},
    { ...stylex.props(styles.pane), children },
    "div"
  );

/** The padding round the drawing's box, in canvas units: room for the pills and the ways' names. */
const ROOM = 32;

/**
 * `diagram` on the canvas, read only, named `label`. `onStep` opens a
 * step; `chosen` is the one open. `start` goes on the card where it
 * starts (what starts it); `corner` over the canvas's top right.
 */
export const WorkflowCanvas = ({
  diagram,
  label,
  chosen,
  onStep,
  start,
  corner,
}: {
  diagram: WorkflowDiagram;
  label: string;
  chosen: string | null;
  onStep: (task: DiagramTask) => void;
  start?: ReactNode;
  corner?: ReactNode;
}) => {
  const { t } = useLingui();
  const help = useId();
  const layout = layoutOf(diagram);
  const cards = new Map(layout.cards.map((card) => [card.task.id, card]));
  const handle = usePrimitive(canvasBehaviour, {
    rects: new Map(
      layout.cards.map(({ task, x, y }) => [
        task.id,
        {
          left: x - CARD_W / 2,
          top: y,
          right: x + CARD_W / 2,
          bottom: y + CARD_H,
        },
      ])
    ),
    bounds: {
      left: layout.bounds.left - ROOM,
      top: layout.bounds.top - ROOM,
      right: layout.bounds.right + ROOM,
      bottom: layout.bounds.bottom + ROOM,
    },
    onOpen: (id: string) => {
      const card = cards.get(id);
      if (card !== undefined) {
        onStep(card.task);
      }
    },
    zoomWords: (zoom: number) => {
      const percent = Math.round(zoom * 100);
      return t`Zoom ${percent}%`;
    },
  });
  const labels = new Map<string, LaneLabel[]>();
  for (const lane of layout.labels) {
    labels.set(lane.step, [...(labels.get(lane.step) ?? []), lane]);
  }
  const drawn: Drawn = { cards, labels, ways: useThenOf(diagram), chosen };
  const frame = usePart(
    handle,
    "root",
    {},
    {
      ...stylex.props(styles.frame),
      children: (
        <Pane>
          <World>
            <Lines layout={layout} />
            <div
              {...stylex.props(
                styles.card,
                styles.cardStill,
                place.box(CARD_W, CARD_H),
                place.at(layout.start.x, layout.start.y)
              )}
            >
              <Face
                icon={PlayIcon}
                line={start}
                title={t({
                  message: "Starts",
                  context: "where a workflow starts",
                })}
              />
            </div>
            <StepList
              drawn={drawn}
              label={t({
                message: "Steps",
                context: "a workflow's steps, drawn as a flow",
              })}
              tasks={diagram.tasks}
            />
            <div
              {...stylex.props(
                styles.card,
                styles.cardStill,
                place.box(CARD_W, CARD_H),
                place.at(layout.end.x, layout.end.y)
              )}
            >
              <Face
                icon={CircleCheckIcon}
                title={t({ message: "Done", context: "where a workflow ends" })}
              />
            </div>
          </World>
        </Pane>
      ),
    },
    "div"
  );
  return (
    <section
      aria-describedby={help}
      aria-label={label}
      {...stylex.props(styles.canvas)}
    >
      <p id={help} {...stylex.props(visuallyHidden)}>
        {t`Each step is a button: the arrow keys go to the nearest step that way, and Enter opens it. Plus and minus zoom, 0 goes back to full size. Drag the ground or scroll to move around.`}
      </p>
      <div {...stylex.props(styles.tools)}>
        <Button
          aria-label={t`Fit to view`}
          onClick={() => {
            handle.api.fit();
          }}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={ScanIcon} />
        </Button>
        <Button
          aria-label={t`Zoom out`}
          onClick={() => {
            handle.api.zoomBy(0.8);
          }}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={ZoomOutIcon} />
        </Button>
        <Button
          aria-label={t`Zoom in`}
          onClick={() => {
            handle.api.zoomBy(1.25);
          }}
          size="icon-sm"
          variant="ghost"
        >
          <Icon icon={ZoomInIcon} />
        </Button>
      </div>
      {corner === undefined ? null : (
        <div {...stylex.props(styles.corner)}>{corner}</div>
      )}
      {frame}
    </section>
  );
};
