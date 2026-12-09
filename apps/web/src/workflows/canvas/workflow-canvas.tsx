import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  CalendarIcon,
  CircleCheckIcon,
  HourglassIcon,
  Icon,
  InboxIcon,
  LinkIcon,
  MailIcon,
  PlayIcon,
  RepeatIcon,
  ScanIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SplitIcon,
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
import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import { useEffect, useId, useRef } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { canvasBehaviour } from "./canvas-behaviour.ts";
import { CARD_H, CARD_W, endsRun, layoutOf } from "./canvas-layout.ts";
import type { CanvasLayout, LaneLabel, PlacedCard } from "./canvas-layout.ts";
import { StepMark, stepAppOf } from "./step-app.tsx";
import type { StepApp, StepAppOf, StepCatalog } from "./step-app.tsx";

// A workflow's canvas, read only, as the concept canvas draws a saved
// workflow: what starts it on a card at the top, then each step a card
// (its kind's mark on a tile, or the logo of the app it acts in, its
// name, its kind and what it does in a quiet line: the app's name) joined by curved lines from port to port, top to bottom; a
// step's ways side by side under it, each named on its line (Yes, No, For
// each item, When it fails); a `try`'s steps when it fails in a lane
// beside it. On the dotted ground, its zoom, then Run, on a bar at its
// foot; a step pressed opens its panel, docked at the end edge.
// It pans and zooms on the UI SDK (canvas-behaviour.ts).
//
// For a screen reader it is a list: the steps in the order the workflow
// reads, a step's ways as lists inside it, each named, and each step's
// card a button that says what it is and where it goes next. The lines,
// the ports and the names on them are drawn for the eye alone.

const REDUCED = media.reducedMotion;
const FORCED = media.forcedColors;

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
  // ground, edge to edge in the page's card.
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
  },
  // What the browser scrolls for find in page and focus (the viewport's
  // `bindFindable`): it fills the frame, passes presses on empty ground
  // through to it, and shows no bars.
  pane: {
    position: "absolute",
    inset: 0,
    overflow: "scroll",
    scrollbarWidth: "none",
    touchAction: "none",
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
  // A light line in the flow's tone.
  line: {
    fill: "none",
    stroke: {
      default: `color-mix(in oklab, color-mix(in oklab, color-mix(in oklab, ${colors.info} 60%, ${colors.mutedForeground}) 65%, transparent) 45%, transparent)`,
      [FORCED]: "CanvasText",
    },
    strokeWidth: size.lineStrong,
    strokeLinecap: "round",
  },
  // A seated port: the card's surface, a ring round it, a dot in it, joined.
  port: {
    position: "absolute",
    zIndex: 3,
    boxSizing: "border-box",
    width: 10,
    height: 10,
    translate: "-50% -50%",
    borderRadius: radius.full,
    backgroundColor: colors.card,
    backgroundImage: `radial-gradient(circle, color-mix(in oklab, color-mix(in oklab, ${colors.info} 60%, ${colors.mutedForeground}) 65%, transparent) 0 2px, transparent 2.5px)`,
    boxShadow: `inset 0 0 0 ${size.lineStrong} color-mix(in oklab, ${colors.foreground} 22%, transparent)`,
    // Where shadows don't draw, an edge, so a port never hides a line's end.
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: { default: null, [FORCED]: "solid" },
    borderColor: { default: null, [FORCED]: "CanvasText" },
    pointerEvents: "none",
  },
  card: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    paddingInline: space["3"],
    borderWidth: { default: 0, [FORCED]: 1 },
    borderRadius: `calc(${radius.lg} + ${space["3"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.foreground,
    font: "inherit",
    boxShadow: shadow.md,
    // Its edge where shadows don't draw.
    borderStyle: { default: null, [FORCED]: "solid" },
    borderColor: { default: null, [FORCED]: "CanvasText" },
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
    transitionProperty: { default: "box-shadow", [REDUCED]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // Opened: a quiet ring in the brand's tone, the card as it was.
  cardChosen: {
    boxShadow: `${shadow.md}, 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.primary} 55%, transparent)`,
    borderWidth: { default: null, [FORCED]: 2 },
    borderColor: { default: null, [FORCED]: "Highlight" },
  },
  // What starts it: a card of the drawing, not a step.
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
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: { default: null, [FORCED]: "solid" },
    borderColor: { default: null, [FORCED]: "CanvasText" },
  },
  words: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    textAlign: "center",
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
  // Its zoom and Run, on a bar at its foot, in the middle.
  foot: {
    position: "absolute",
    zIndex: 5,
    insetInline: space["4"],
    insetBlockEnd: space["4"],
    display: "flex",
    justifyContent: "center",
    pointerEvents: "none",
  },
  bar: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    padding: space["1"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
    outlineWidth: { default: null, [FORCED]: 1 },
    outlineStyle: { default: null, [FORCED]: "solid" },
    outlineColor: { default: null, [FORCED]: "CanvasText" },
    pointerEvents: "auto",
  },
  // The zoom's own group on the bar, drawing nothing of its own.
  zoomGroup: {
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: space["1"],
  },
  zoom: {
    alignSelf: "center",
    minWidth: space["12"],
    textAlign: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
  },
  // A step's panel, docked at the canvas's end edge.
  panel: {
    position: "absolute",
    zIndex: 20,
    insetBlockStart: space["4"],
    insetInlineEnd: space["4"],
    insetBlockEnd: space["4"],
    width: size.sidePanelWidth,
    maxWidth: `calc(100% - 2 * ${space["4"]})`,
    display: "flex",
    flexDirection: "column",
    userSelect: "text",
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
  waitForEvent: HourglassIcon,
  try: ShieldAlertIcon,
  raise: CircleCheckIcon,
};

/** What a step kind's card says: its kind, and in a line what such a step does. */
interface KindWords {
  /** Its kind, in a word or two. */
  kind: string;
  /** Its quiet line, where the step itself says nothing more. */
  line: string;
  /** What such a step does, under the pointer on its mark. */
  hint?: string;
}

/** A step kind's mark, on its card and its panel. */
export const kindIconOf = (kind: string): IconData =>
  kindIcons[kind] ?? ZapIcon;

/** What each kind of step is, as its card says it. */
export const useKindWords = (): ((kind: string) => KindWords) => {
  const { t } = useLingui();
  const words: Record<string, KindWords> = {
    call: {
      kind: t({
        message: "Do",
        context: "a workflow step that acts in an app",
      }),
      line: t({
        message: "Do",
        context: "a workflow step that acts in an app",
      }),
    },
    generate: {
      kind: t({ message: "Ask AI", context: "a workflow step" }),
      line: t`Ask AI · One answer, in fields`,
      hint: t`Reads what came in and answers in the fields you name.`,
    },
    decide: {
      kind: t({ message: "Ask a person", context: "a workflow step" }),
      line: t`Ask a person · Approve or choose`,
      hint: t`Someone approves, chooses or fills something in before it goes on.`,
    },
    if: {
      kind: t({
        message: "If",
        context: "a workflow step that goes one way or another",
      }),
      line: t`If · Yes or no`,
      hint: t`Goes one way or the other on a rule.`,
    },
    forEach: {
      kind: t({ message: "For each", context: "a workflow step that repeats" }),
      line: t`For each · Every item`,
      hint: t`Does the steps inside once for every item.`,
    },
    wait: {
      kind: t({ message: "Wait", context: "a workflow step" }),
      line: t`Wait · For a time`,
      hint: t`Waits for a time, or until something happens, at most so long.`,
    },
    waitForEvent: {
      kind: t({ message: "Wait", context: "a workflow step" }),
      line: t`Wait · Until something happens`,
      hint: t`Waits for a time, or until something happens, at most so long.`,
    },
    try: {
      kind: t({
        message: "Try",
        context: "a workflow step with a way when it fails",
      }),
      line: t({
        message: "Try",
        context: "a workflow step with a way when it fails",
      }),
    },
    raise: {
      kind: t({ message: "End", context: "a workflow step that ends it" }),
      line: t`End · Stops and says why`,
      hint: t`Ends the workflow: at the end it says what it gives back, in a lane it stops and says why.`,
    },
  };
  return (kind) => words[kind] ?? { kind, line: kind };
};

/**
 * A step's quiet line: its kind and what it acts on, the app (`app`)
 * where it is known, else as the step says it (an app's action), else
 * what such a step does.
 */
export const useStepLine = (): ((
  task: DiagramTask,
  app?: StepApp
) => string) => {
  const { t } = useLingui();
  const kindOf = useKindWords();
  const lineOf = (task: DiagramTask, app?: StepApp): string => {
    const detail = app?.name ?? task.detail;
    if (task.kind !== "call" || detail === null) {
      return kindOf(task.kind).line;
    }
    const { kind } = kindOf(task.kind);
    return t`${kind} · ${detail}`;
  };
  return lineOf;
};

/** "urgentGermanDecision" or "send_reply" read as words: "Urgent German decision", "Send reply". */
const humanized = (id: string): string => {
  const words = id
    .replaceAll(/[_-]+/gu, " ")
    .replaceAll(/(?<lower>[a-z0-9])(?<upper>[A-Z])/gu, "$<lower> $<upper>")
    .replaceAll(/(?<upper>[A-Z])(?<next>[A-Z][a-z])/gu, "$<upper> $<next>")
    .trim()
    .split(/\s+/u)
    .map((word, index) =>
      // Keep a word in capitals (an acronym) as it is.
      index === 0 || /^[A-Z0-9]{2,}$/u.test(word) ? word : word.toLowerCase()
    );
  const text = words.join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
};

/** A step's name: its title, else its ID in words. */
export const stepName = (task: DiagramTask): string =>
  task.label === null || task.label.trim() === ""
    ? humanized(task.id)
    : task.label;

/** What a way of a step is called, on its line and as the list inside it. */
export const useScopeWords = (): ((scope: DiagramScope) => string) => {
  const { t } = useLingui();
  const words = new Map<DiagramScope["kind"], string>([
    ["then", t`Yes`],
    ["else", t`No`],
    [
      "try",
      t({
        message: "Try",
        context: "a workflow step with a way when it fails",
      }),
    ],
    ["catch", t`When it fails`],
    ["each", t`For each item`],
  ]);
  return (scope) =>
    scope.kind === "then" && scope.name !== null
      ? scope.name
      : (words.get(scope.kind) ?? scope.kind);
};

/**
 * A card's mark on a tile: the logo of the app it acts in, else its kind's
 * icon; what such a step does under the pointer.
 */
const Mark = ({
  icon,
  hint,
  app,
}: {
  icon: IconData;
  hint?: string;
  app?: StepApp;
}) => (
  // What such a step does shows under the pointer as the browser's own
  // hint; a screen reader hears it with the step (its description). The
  // tile itself is for the eye: no control, no name in the step's name.
  // The app's name is in the quiet line.
  <span aria-hidden="true" title={hint} {...stylex.props(styles.tile)}>
    <StepMark app={app} icon={icon} tile="sm" />
  </span>
);

/** A card's face: its mark, then its title and its quiet line. */
const Face = ({
  icon,
  hint,
  app,
  title,
  line,
}: {
  icon: IconData;
  hint?: string;
  app?: StepApp;
  title: string;
  line?: string;
}) => (
  <>
    <Mark app={app} hint={hint} icon={icon} />
    <span {...stylex.props(styles.words)}>
      <span {...stylex.props(styles.title)}>{title}</span>
      {line === undefined ? null : (
        <span {...stylex.props(styles.subtitle)}>{line}</span>
      )}
    </span>
  </>
);

/** The pill above a step's card when it runs only if its condition holds. */
const Pills = ({ task }: { task: DiagramTask }) => {
  const { t } = useLingui();
  if (!task.guarded) {
    return null;
  }
  return (
    <span aria-hidden="true" {...stylex.props(styles.pills)}>
      <Badge size="sm" variant="secondary">
        {t`Only if its condition holds`}
      </Badge>
    </span>
  );
};

/** What starts it, as the card at the top says: by its first trigger's kind. */
const useStartWords = (): ((trigger: TriggerKind | null | undefined) => {
  title: string;
  line?: string;
  hint?: string;
  icon: IconData;
}) => {
  const { t } = useLingui();
  return (trigger) => {
    if (trigger === undefined) {
      // Not known to this reader: core tells only those who manage it.
      return {
        title: t({ message: "Starts", context: "where a workflow starts" }),
        icon: PlayIcon,
      };
    }
    if (trigger === null) {
      return {
        title: t`By hand or from a chat`,
        line: t`Start · By hand`,
        hint: t`Someone starts it, here or by asking Grasp.`,
        icon: PlayIcon,
      };
    }
    const kinds: Record<
      TriggerKind,
      { title: string; line: string; hint: string; icon: IconData }
    > = {
      schedule: {
        title: t`On a schedule`,
        line: t`Start · Schedule`,
        hint: t`Starts the workflow at set times, in your time zone.`,
        icon: CalendarIcon,
      },
      email: {
        title: t`When an email arrives`,
        line: t`Start · Its own address`,
        hint: t`Mail sent to the workflow's own address starts it.`,
        icon: InboxIcon,
      },
      connector: {
        title: t`New mail or a new file`,
        line: t`Start · Google or Microsoft 365`,
        hint: t`Starts when a new message or file arrives in a connected account.`,
        icon: MailIcon,
      },
      webhook: {
        title: t`From a webhook`,
        line: t`Start · Webhook`,
        hint: t`Another system calls an address an admin made.`,
        icon: LinkIcon,
      },
    };
    return kinds[trigger];
  };
};

/** What the reading order needs of each step: where it goes next, in words. */
type ThenOf = ReadonlyMap<string, string>;

/**
 * Each step's way on, in words, in reading order, of `tasks` and the
 * steps in them, into `ways`: the step after it in its list (`then` its
 * name), else what follows the step that holds the list (`after`), else
 * the end; none for a step that ends the run (its hint says so), as the
 * canvas draws no line on from it (`endsRun`).
 */
const thenOf = (
  tasks: readonly DiagramTask[],
  after: string,
  then: (task: string) => string,
  ways = new Map<string, string>()
): ThenOf => {
  for (const [index, current] of tasks.entries()) {
    const following = tasks[index + 1];
    const on = following === undefined ? after : then(stepName(following));
    if (!endsRun(current)) {
      ways.set(current.id, on);
    }
    for (const scope of current.scopes) {
      thenOf(scope.tasks, on, then, ways);
    }
  }
  return ways;
};

/**
 * A step's card: a button that opens it, one tab stop among them all,
 * pressed while it is the step open (canvas-behaviour.ts `chosen`).
 */
const StepCard = ({
  card,
  described,
  app,
}: {
  card: PlacedCard;
  /** The ID of the words that say what it is and where it goes. */
  described: string;
  app: StepApp | undefined;
}) => {
  const lineOf = useStepLine();
  const kindOf = useKindWords();
  const { task } = card;
  const shut = stylex.props(
    styles.card,
    place.box(CARD_W, CARD_H),
    place.at(card.x, card.y)
  );
  const open = stylex.props(
    styles.card,
    styles.cardChosen,
    place.box(CARD_W, CARD_H),
    place.at(card.x, card.y)
  );
  return usePart(
    canvasBehaviour,
    "step",
    { value: task.id },
    {
      "aria-describedby": described,
      className: ({ chosen }: { chosen: boolean }) =>
        (chosen ? open : shut).className,
      style: ({ chosen }: { chosen: boolean }) => (chosen ? open : shut).style,
      children: (
        <>
          <Face
            app={app}
            hint={kindOf(task.kind).hint}
            icon={kindIconOf(task.kind)}
            line={lineOf(task, app)}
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
  appOf: StepAppOf;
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
  // `role` again: with its marks gone, Safari's VoiceOver no longer reads it as a list.
  // oxlint-disable-next-line jsx-a11y/no-redundant-roles -- see above
  <ol aria-label={label} role="list" {...stylex.props(styles.list)}>
    {tasks.map((task) => (
      // eslint-disable-next-line no-use-before-define -- steps nest in steps
      <StepItem drawn={drawn} key={task.pointer} task={task} />
    ))}
  </ol>
);

const StepItem = ({ task, drawn }: { task: DiagramTask; drawn: Drawn }) => {
  const { t } = useLingui();
  const scopeOf = useScopeWords();
  const kindOf = useKindWords();
  const said = useId();
  const card = drawn.cards.get(task.id);
  return (
    <li aria-label={stepName(task)} data-pointer={task.pointer}>
      {card === undefined ? null : (
        <StepCard app={drawn.appOf(task)} card={card} described={said} />
      )}
      {drawn.labels.get(task.id)?.map((label) => (
        // A way's name on its line: for the eye; the list inside says it.
        <span
          aria-hidden="true"
          key={label.id}
          {...stylex.props(styles.label, place.at(label.x, label.y))}
        >
          <Badge size="sm" variant="secondary">
            {scopeOf(label.scope)}
          </Badge>
        </span>
      ))}
      <span id={said} {...stylex.props(visuallyHidden)}>
        {[
          kindOf(task.kind).hint,
          task.guarded ? t`Only if its condition holds` : undefined,
          drawn.ways.get(task.id),
        ]
          .filter((words) => words !== undefined)
          // Each its own sentence, said once each.
          .map((words) => words.replace(/\.$/u, ""))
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

/** The lines and the ports they meet the cards at: for the eye alone. */
const Lines = ({ layout }: { layout: CanvasLayout }) => (
  <>
    <svg aria-hidden="true" {...stylex.props(styles.lines)}>
      {layout.lines.map(({ id, d }) => (
        <path d={d} key={id} {...stylex.props(styles.line)} />
      ))}
    </svg>
    {layout.ports.map(({ id, x, y }) => (
      <span
        aria-hidden="true"
        key={id}
        {...stylex.props(styles.port, place.at(x, y))}
      />
    ))}
  </>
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

/** The zoom as a figure, between its buttons: said as it changes. */
const ZoomFigure = ({
  canvas,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
}) => {
  const { i18n } = useLingui();
  return usePart(
    canvas,
    "zoom",
    {},
    {
      ...stylex.props(styles.zoom),
      children: ({ zoom }: { zoom: number }) =>
        new Intl.NumberFormat(i18n.locale, { style: "percent" }).format(zoom),
    },
    "span"
  );
};

/** The padding round the drawing's box, in canvas units: room for the pills and the ways' names. */
const ROOM = 32;

/**
 * `diagram` laid out, with what the canvas reads of it: each step's card
 * and its box by its ID, the names on its ways' lines, and the box the
 * whole drawing stands in, with room round it. Of the diagram alone, so
 * the canvas works it out once for each drawing, not on each render.
 */
const drawingOf = (diagram: WorkflowDiagram) => {
  const layout = layoutOf(diagram);
  const labels = new Map<string, LaneLabel[]>();
  for (const lane of layout.labels) {
    labels.set(lane.step, [...(labels.get(lane.step) ?? []), lane]);
  }
  return {
    layout,
    cards: new Map(layout.cards.map((card) => [card.task.id, card])),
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
      top: layout.bounds.top,
      right: layout.bounds.right + ROOM,
      bottom: layout.bounds.bottom + ROOM,
    },
    labels,
  };
};

/** Step `id` of `tasks`, at any depth. */
const stepOf = (
  tasks: readonly DiagramTask[],
  id: string
): DiagramTask | undefined => {
  for (const task of tasks) {
    const found =
      task.id === id
        ? task
        : stepOf(
            task.scopes.flatMap((scope) => scope.tasks),
            id
          );
    if (found !== undefined) {
      return found;
    }
  }
  return undefined;
};

/**
 * `diagram` on the canvas, read only, named `label`. `onStep` opens a
 * step and `chosen` is the one open, whose `panel` stands docked at the
 * canvas's end edge. `trigger` is what starts it, its first trigger's kind
 * (null: by hand), unset where the reader isn't told. `catalog` names the
 * apps steps act in and has their logos (none while it isn't read).
 */
export const WorkflowCanvas = ({
  diagram,
  label,
  chosen,
  onStep,
  trigger,
  panel,
  run,
  catalog,
}: {
  diagram: WorkflowDiagram;
  label: string;
  catalog: StepCatalog;
  chosen: string | null;
  onStep: (task: DiagramTask) => void;
  trigger?: TriggerKind | null;
  /** The open step's panel, and how it closes: Escape in it or on its step, or its own close. */
  panel?: { content: ReactNode; onClose: () => void };
  /** Run, which starts the workflow by hand, at the end of the bar at its foot, after its separator. */
  run?: ReactNode;
}) => {
  const { t } = useLingui();
  const help = useId();
  const startOf = useStartWords();
  const starts = startOf(trigger);
  // Worked out here, not in a hook of its own, so the compiler keeps it
  // while the drawing and the language are the same.
  const ways = thenOf(
    diagram.tasks,
    t`Ends the workflow`,
    (task) => t`Then ${task}`
  );
  const drawing = drawingOf(diagram);
  const { layout } = drawing;
  const handle = usePrimitive(canvasBehaviour, {
    rects: drawing.rects,
    bounds: drawing.bounds,
    chosen,
    onOpen: (id: string) => {
      const task = stepOf(diagram.tasks, id);
      if (task !== undefined) {
        onStep(task);
      }
    },
    zoomWords: (zoom: number) => {
      const percent = Math.round(zoom * 100);
      return t`Zoom ${percent}%`;
    },
  });
  // The same while the drawing is: opening a step renders its card and
  // the one it leaves (canvas-behaviour.ts), not every step.
  const drawn: Drawn = {
    cards: drawing.cards,
    labels: drawing.labels,
    ways,
    appOf: (task) => stepAppOf(task.app, catalog),
  };
  // The open step's panel is docked, not modal: Escape closes it only when
  // pressed in the panel or on the open step's card, and only once nothing
  // in there has taken the key. Anywhere else, Escape stays the page's.
  const panelBox = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    const { target } = event;
    if (
      panel === undefined ||
      event.key !== "Escape" ||
      event.defaultPrevented ||
      !(target instanceof HTMLElement)
    ) {
      return;
    }
    const onOpenStep =
      target.dataset.slot === "workflow-canvas-step" &&
      target.getAttribute("aria-pressed") === "true";
    if (onOpenStep || panelBox.current?.contains(target) === true) {
      event.preventDefault();
      panel.onClose();
    }
  };
  // Once its panel closes, focus goes back to the step it was opened from;
  // when that step is gone (Grasp took it out), to the first step left, or
  // the frame. Only focus that was on the canvas or its panel, or that
  // went with the panel: never pulled from elsewhere, as the chat beside
  // it while the person types.
  const opened = useRef<string | null>(null);
  const canvasBox = useRef<HTMLElement>(null);
  const { rects } = drawing;
  useEffect(() => {
    if (chosen !== null) {
      opened.current = chosen;
      return;
    }
    const last = opened.current;
    opened.current = null;
    const at = document.activeElement;
    if (
      last === null ||
      (at !== null &&
        at !== document.body &&
        canvasBox.current?.contains(at) !== true)
    ) {
      return;
    }
    if (rects.has(last)) {
      handle.api.roving.focus(last);
      return;
    }
    handle.api.focusFirst();
  }, [chosen, handle, rects]);
  const frame = usePart(
    handle,
    "root",
    {},
    {
      // With no step to take focus, the frame takes it, for the zoom keys.
      ...(diagram.tasks.length === 0 ? { tabIndex: 0 } : {}),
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
                hint={starts.hint}
                icon={starts.icon}
                line={starts.line}
                title={starts.title}
              />
              {starts.hint === undefined ? null : (
                <span {...stylex.props(visuallyHidden)}>{starts.hint}</span>
              )}
            </div>
            <StepList
              drawn={drawn}
              label={t({
                message: "Steps",
                context: "a workflow's steps, drawn as a flow",
              })}
              tasks={diagram.tasks}
            />
          </World>
        </Pane>
      ),
    },
    "div"
  );
  return (
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions -- its steps and panel take the keys; Escape bubbles here
    <section
      aria-describedby={help}
      aria-label={label}
      onKeyDown={onKeyDown}
      ref={canvasBox}
      {...stylex.props(styles.canvas)}
    >
      <p id={help} {...stylex.props(visuallyHidden)}>
        {t`Each step is a button: the arrow keys go to the nearest step that way, and Enter opens it. Plus and minus zoom, 0 goes back to full size. Drag the ground or scroll to move around.`}
      </p>
      {frame}
      {/* Right after the steps, so Tab reaches it before the bar at its foot. */}
      {panel === undefined ? null : (
        <div ref={panelBox} {...stylex.props(styles.panel)}>
          {panel.content}
        </div>
      )}
      <div {...stylex.props(styles.foot)}>
        <div {...stylex.props(styles.bar)}>
          <fieldset {...stylex.props(styles.zoomGroup)}>
            <legend {...stylex.props(visuallyHidden)}>{t`Zoom`}</legend>
            <Button
              aria-label={t`Fit to the screen`}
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
                handle.api.zoomStep(-1);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={ZoomOutIcon} />
            </Button>
            <ZoomFigure canvas={handle} />
            <Button
              aria-label={t`Zoom in`}
              onClick={() => {
                handle.api.zoomStep(1);
              }}
              size="icon-sm"
              variant="ghost"
            >
              <Icon icon={ZoomInIcon} />
            </Button>
          </fieldset>
          {/* After a separator of its own, drawn with its button. */}
          {run}
        </div>
      </div>
    </section>
  );
};
