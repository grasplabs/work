import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@grasp-os/ui/components/popover";
import {
  ToggleGroup,
  ToggleGroupItem,
} from "@grasp-os/ui/components/toggle-group";
import {
  CodeIcon,
  Icon,
  PlusIcon,
  RedoIcon,
  TrashIcon,
  UndoIcon,
} from "@grasp-os/ui/lib/icons";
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
import { useEffect, useRef, useState } from "react";
import type { ReactNode, PointerEvent as ReactPointerEvent } from "react";

import { motion } from "../../frame/motion.stylex.ts";
import { AXIS_X, CARD_H, CARD_W, axesOf, layoutOf } from "./build-layout.ts";
import type { Layout, Placed, Port } from "./build-layout.ts";
import {
  MAIN,
  documentOf,
  drop,
  failing,
  findNode,
  fits,
  flawsOf,
  freshDrawing,
  insert,
  loosen,
  move,
  nodeOf,
  runOrder,
  setFails,
  changeNode,
  spotOf,
  triggerOffers,
  without,
} from "./build-model.ts";
import type {
  BuildNode,
  Drawing,
  Fails,
  Flaw,
  Spot,
  WaitKind,
} from "./build-model.ts";
import { CommentLayer } from "./canvas-comments.tsx";
import type { CommentThread } from "./canvas-comments.tsx";
import {
  Chrome,
  CommentsCorner,
  CompactCard,
  Ghost,
  useFlip,
  useKeys,
} from "./canvas-stage.tsx";
import type {
  Carry,
  PaletteProps,
  Run,
  StageStep,
  Tools,
} from "./canvas-stage.tsx";
import { flowVars } from "./canvas.stylex.ts";
import { Ends, flowOf } from "./connectors.tsx";
import type { End } from "./connectors.tsx";
import { NodesPanel, useStepGroups } from "./nodes-panel.tsx";

// The build canvas (concept/workflow-canvas only): one real canvas a person
// builds a workflow on. It starts from a trigger. Steps come from the steps
// panel, by a press (at the end, or where a slot or a port asked for one) or
// by a drag onto a line, a lane or the open canvas. A card is dragged to
// another line, or let go loose beside the flow, its centre snapping to the
// nearest column. A line is drawn from a card's foot to another card's top,
// snapping to the nearest top as it comes close. Cards and lines are chosen
// with a press and deleted with Delete; ⌘Z and ⇧⌘Z undo and redo. The
// drawing is kept as grasp-workflow/2 keeps a workflow (build-model.ts), in
// this browser, so a reload keeps it.

const STORE = "grasp.concept.canvas-build.v1";
// Between a chosen card and its settings.
const SETTINGS_GAP = 16;
// The settings panel's width and height at most, to find the side with room.
const SETTINGS_W = 200;
const SETTINGS_H = 220;
// What the open Steps panel covers of the stage's start: its width and inset.
const PALETTE_ROOM = 288;
// How near a carried card or a line's end must come to snap.
const PULL = 64;
// How far a press must move before it carries the card.
const SLOP = 5;
// Where a lifted step goes: beside the flow, clear of its column.
const ASIDE = CARD_W + 80;
// A carried step over a spot: its slot in the drawing.
const SLOT = "__slot";

// A slot reaching for the step carried over it.
const reaching = stylex.keyframes({
  from: { transform: "scale(0.94)", opacity: 0.6 },
  to: { transform: "scale(1)", opacity: 1 },
});

const styles = stylex.create({
  page: {
    boxSizing: "border-box",
    height: "100%",
    padding: space["3"],
  },
  stage: {
    position: "relative",
    width: "100%",
    height: "100%",
    overflow: "hidden",
    borderRadius: `calc(${radius.xl} + ${space["4"]})`,
    cornerShape: radius.shape,
    backgroundColor: flowVars.ground,
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
    touchAction: "none",
    userSelect: "none",
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
  },
  panning: { cursor: "grab" },
  commenting: { cursor: "crosshair" },
  world: {
    position: "absolute",
    top: 0,
    left: "50%",
    transformOrigin: "50% 0",
    transitionProperty: "translate",
    transitionDuration: motion.drawer,
    transitionTimingFunction: motion.easeDrawer,
  },
  svg: {
    position: "absolute",
    inset: 0,
    width: "100%",
    height: "100%",
    overflow: "visible",
    pointerEvents: "none",
  },
  line: {
    fill: "none",
    stroke: flowVars.flow,
    strokeWidth: size.lineStrong,
    strokeLinecap: "round",
  },
  lineChosen: { stroke: colors.primary },
  lineDraft: { strokeDasharray: "4 6" },
  hit: {
    fill: "none",
    stroke: "transparent",
    strokeWidth: 16,
    pointerEvents: "stroke",
    cursor: "pointer",
  },
  join: { fill: flowVars.flow },
  card: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    paddingInline: space["4"],
    borderRadius: `calc(${radius.lg} + ${space["4"]})`,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.foreground,
    boxShadow: shadow.md,
    cursor: "grab",
    outline: "none",
    transitionProperty: "top, left, box-shadow",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  cardChosen: {
    boxShadow: `${shadow.md}, 0 0 0 ${size.ringWidth} ${colors.ring}`,
  },
  cardLive: {
    boxShadow: `${shadow.md}, 0 0 0 ${size.ringWidth} color-mix(in oklab, ${colors.mint} 55%, transparent)`,
  },
  cardLoose: {
    boxShadow: `${shadow.sm}, inset 0 0 0 ${size.hairline} ${colors.border}`,
  },
  slot: {
    position: "absolute",
    zIndex: 0,
    display: "grid",
    placeItems: "center",
    boxSizing: "border-box",
    borderRadius: `calc(${radius.lg} + ${space["4"]})`,
    cornerShape: radius.shape,
    borderWidth: size.lineStrong,
    borderStyle: "dashed",
    borderColor: flowVars.flow,
    backgroundColor: `color-mix(in oklab, ${flowVars.flow} 6%, transparent)`,
    transitionProperty: "top, left",
    transitionDuration: { default: duration.ui, [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  // An empty place for a step: the whole block is the one target.
  slotButton: {
    gap: space["2"],
    fontFamily: "inherit",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    borderColor: {
      default: flowVars.flow,
      ":hover": colors.foreground,
    },
    backgroundColor: {
      default: `color-mix(in oklab, ${flowVars.flow} 6%, transparent)`,
      ":hover": `color-mix(in oklab, ${flowVars.flow} 14%, transparent)`,
    },
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: size.ringOffset,
    transitionProperty: "background-color, border-color, color",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: motion.easeOut,
  },
  slotLine: { display: "flex", alignItems: "center", gap: space["2"] },
  // The place a carried step will land: chosen, reaching for it.
  slotChosen: {
    gap: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.primary,
    borderStyle: "solid",
    borderColor: colors.primary,
    backgroundColor: `color-mix(in oklab, ${colors.primary} 8%, transparent)`,
    animationName: { default: reaching, [media.reducedMotion]: "none" },
    animationDuration: motion.snap,
    animationTimingFunction: motion.easeOut,
  },
  // Where a line may start: the out port's reach, wider than its dot.
  out: {
    position: "absolute",
    zIndex: 4,
    width: space["6"],
    height: space["6"],
    translate: "-50% -50%",
    borderRadius: radius.full,
    cursor: "crosshair",
  },
  flaw: { position: "absolute", insetBlockStart: -10, insetInlineEnd: 12 },
  // A chosen step's settings, beside its card.
  settings: {
    position: "absolute",
    zIndex: 6,
    width: SETTINGS_W,
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    padding: space["3"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
  },
  setting: { display: "flex", flexDirection: "column", gap: space["1"] },
  settingName: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  label: { position: "absolute", zIndex: 2 },
  corner: {
    position: "absolute",
    zIndex: 5,
    insetBlockStart: space["4"],
    insetInlineStart: space["4"],
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    padding: space["1"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.lg,
  },
  cornerBeside: { insetInlineStart: `calc(19rem + ${space["4"]})` },
  palette: {
    position: "absolute",
    zIndex: 20,
    insetBlockStart: space["4"],
    insetInlineStart: space["4"],
    insetBlockEnd: space["4"],
    display: "flex",
    // The panel hugs its steps; past the room, its list scrolls.
    alignItems: "flex-start",
  },
  code: {
    margin: 0,
    maxHeight: "28rem",
    overflow: "auto",
    fontFamily: font.mono,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    whiteSpace: "pre",
  },
  note: {
    margin: 0,
    marginBlockEnd: space["2"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
});

// The layout's geometry comes in as values: StyleX reads only its own files' constants.
const place = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
  // A card's or a slot's box, centred on its x.
  box: (width: number, height: number) => ({
    width,
    height,
    marginInlineStart: -width / 2,
  }),
  world: (zoom: number, x: number, y: number, height: number) => ({
    // Wide enough for many lanes, its axis in the stage's middle.
    width: AXIS_X * 2,
    marginInlineStart: -AXIS_X,
    height,
    transform: `translate(${String(x)}px, ${String(y)}px) scale(${String(zoom)})`,
  }),
  // The drawing moves aside, half the Steps panel's room, while the panel is open.
  aside: (open: boolean) => ({
    translate: `${String(open ? PALETTE_ROOM / 2 : 0)}px 0`,
  }),
});

/** Whether `value` is a step as this page keeps it. */
const isNode = (value: unknown): value is BuildNode =>
  typeof value === "object" &&
  value !== null &&
  "id" in value &&
  typeof value.id === "string" &&
  "offer" in value &&
  typeof value.offer === "string" &&
  (!("lanes" in value) ||
    (Array.isArray(value.lanes) &&
      value.lanes.every(
        (lane: unknown) => Array.isArray(lane) && lane.every(isNode)
      )));

/** Whether `value` is a drawing as this page keeps it. */
const isDrawing = (value: unknown): value is Drawing =>
  typeof value === "object" &&
  value !== null &&
  "trigger" in value &&
  typeof value.trigger === "string" &&
  "next" in value &&
  typeof value.next === "number" &&
  "steps" in value &&
  Array.isArray(value.steps) &&
  value.steps.every(isNode) &&
  "loose" in value &&
  Array.isArray(value.loose) &&
  value.loose.every(
    (chain: unknown) =>
      typeof chain === "object" &&
      chain !== null &&
      "id" in chain &&
      typeof chain.id === "string" &&
      "x" in chain &&
      typeof chain.x === "number" &&
      "y" in chain &&
      typeof chain.y === "number" &&
      "steps" in chain &&
      Array.isArray(chain.steps) &&
      chain.steps.every(isNode)
  );

/** The drawing as this browser kept it, or a fresh one. */
const kept = (): Drawing => {
  try {
    const text = localStorage.getItem(STORE);
    const read: unknown = text === null ? null : JSON.parse(text);
    if (isDrawing(read)) {
      return read;
    }
  } catch {
    // Nothing kept, or not readable: start fresh.
  }
  return freshDrawing();
};

const keep = (drawing: Drawing) => {
  try {
    localStorage.setItem(STORE, JSON.stringify(drawing));
  } catch {
    // Not kept: the drawing holds for this page only.
  }
};

/** The drawing with its history: every change can be undone, and redone. */
const useHistory = () => {
  const [history, setHistory] = useState(() => {
    const none: Drawing[] = [];
    return { past: none, now: kept(), future: none };
  });
  useEffect(() => {
    keep(history.now);
  }, [history.now]);
  return {
    drawing: history.now,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    commit: (next: Drawing) => {
      setHistory((all) =>
        next === all.now
          ? all
          : { past: [...all.past, all.now], now: next, future: [] }
      );
    },
    undo: () => {
      setHistory((all) => {
        const last = all.past.at(-1);
        return last === undefined
          ? all
          : {
              past: all.past.slice(0, -1),
              now: last,
              future: [all.now, ...all.future],
            };
      });
    },
    redo: () => {
      setHistory((all) => {
        const [first, ...rest] = all.future;
        return first === undefined
          ? all
          : { past: [...all.past, all.now], now: first, future: rest };
      });
    },
  };
};

/** Every offer by its ID: the card it draws and the line on what it does. */
const useOffers = () => {
  const groups = useStepGroups();
  const offers = new Map<string, StageStep>();
  for (const group of groups) {
    for (const offer of group.offers) {
      offers.set(offer.step.id, { ...offer.step, hint: offer.line });
    }
  }
  return offers;
};

/** What a lane is called on its line. */
const useLaneNames = () => {
  const { t } = useLingui();
  return (offer: string, lane: number | "fail"): string => {
    if (lane === "fail") {
      return t`When it fails`;
    }
    if (offer === "if") {
      return lane === 0 ? t`Yes` : t`No`;
    }
    return t`For each item`;
  };
};

/** How a choice stands: a card, a line, or nothing. */
type Choice = { card: string } | { line: string } | null;

/** A line being drawn from an out port. */
interface Draft {
  port: Port;
  at: [number, number];
  snap: Port | null;
}

/** A pointer pressed on a card: it carries the card once it moves. */
interface Press {
  id: string;
  x: number;
  y: number;
}

/** The nearest of `places` to `[x, y]` within `reach`, or null. */
const nearest = <T extends { x: number; y: number }>(
  places: T[],
  x: number,
  y: number,
  reach: number
): T | null => {
  let best: T | null = null;
  let distance = reach;
  for (const each of places) {
    const here = Math.hypot(each.x - x, each.y - y);
    if (here < distance) {
      best = each;
      distance = here;
    }
  }
  return best;
};

/** Where a carried step may go in `layout`, with each spot's point. */
const spotsOf = (layout: Layout): { x: number; y: number; spot: Spot }[] => [
  ...layout.lines.flatMap((line) =>
    line.drop === undefined
      ? []
      : [{ x: line.mid[0], y: line.mid[1], spot: line.drop }]
  ),
  ...layout.tails,
  ...layout.slots.map((slot) => ({
    x: slot.x,
    y: slot.y + CARD_H / 2,
    spot: slot.spot,
  })),
];

/** The run's simulation: one step lit after another, along `order`. */
const useRun = (count: number) => {
  const [run, setRun] = useState<Run>(null);
  useEffect(() => {
    if (run === null || run === "done") {
      return () => {
        // Nothing runs.
      };
    }
    const timer = setTimeout(() => {
      setRun(run.at + 1 >= count ? "done" : { at: run.at + 1 });
    }, 900);
    return () => {
      clearTimeout(timer);
    };
  }, [run, count]);
  return [run, setRun] as const;
};

/** The corner's tools: undo, redo, the document, start over. */
const Corner = ({
  history,
  drawing,
  beside,
  onFresh,
}: {
  history: ReturnType<typeof useHistory>;
  drawing: Drawing;
  beside: boolean;
  onFresh: () => void;
}) => {
  const { t } = useLingui();
  return (
    <div
      data-build-corner=""
      {...stylex.props(styles.corner, beside && styles.cornerBeside)}
    >
      <Button
        aria-label={t`Undo`}
        disabled={!history.canUndo}
        onClick={() => {
          history.undo();
        }}
        size="icon-sm"
        tooltip={t`Undo · ⌘Z`}
        variant="ghost"
      >
        <Icon icon={UndoIcon} />
      </Button>
      <Button
        aria-label={t`Redo`}
        disabled={!history.canRedo}
        onClick={() => {
          history.redo();
        }}
        size="icon-sm"
        tooltip={t`Redo · ⇧⌘Z`}
        variant="ghost"
      >
        <Icon icon={RedoIcon} />
      </Button>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            aria-label={t`The workflow as a document`}
            size="icon-sm"
            tooltip={t`The workflow as a document`}
            variant="ghost"
          >
            <Icon icon={CodeIcon} />
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" side="bottom">
          <p {...stylex.props(styles.note)}>
            {t`What this drawing is in grasp-workflow/2. Each step's panel fills in the fields shown as "…". Steps no line leads to are left out.`}
          </p>
          <pre {...stylex.props(styles.code)}>
            {JSON.stringify(documentOf(drawing), null, 2)}
          </pre>
        </PopoverContent>
      </Popover>
      <Button
        aria-label={t`Start over`}
        onClick={onFresh}
        size="icon-sm"
        tooltip={t`Start over`}
        variant="ghost"
      >
        <Icon icon={TrashIcon} />
      </Button>
    </div>
  );
};

/** A line being drawn, from its port to the pointer or the top it snaps to. */
const draftPathOf = (draft: Draft): string => {
  const [x2, y2] =
    draft.snap === null ? draft.at : [draft.snap.x, draft.snap.y];
  const mid = (draft.port.y + y2) / 2;
  return `M ${String(draft.port.x)} ${String(draft.port.y)} C ${String(draft.port.x)} ${String(mid)}, ${String(x2)} ${String(mid)}, ${String(x2)} ${String(y2)}`;
};

/** The lines, each a hit path to choose it by, their joins, and a line being drawn. */
const Lines = ({
  layout,
  chosen,
  draft,
}: {
  layout: Layout;
  chosen: string | null;
  draft: Draft | null;
}) => (
  <svg aria-hidden="true" {...stylex.props(styles.svg)}>
    {layout.lines.map((line) =>
      line.d === "" ? null : (
        <g key={line.id}>
          <path
            d={line.d}
            {...stylex.props(
              styles.line,
              chosen === line.id && styles.lineChosen
            )}
          />
          {line.to === undefined ? null : (
            <path
              d={line.d}
              data-build-line={line.id}
              {...stylex.props(styles.hit)}
            />
          )}
        </g>
      )
    )}
    {layout.joins.map(([x, y]) => (
      <circle
        cx={x}
        cy={y}
        key={`${String(x)}:${String(y)}`}
        r={3}
        {...stylex.props(styles.join)}
      />
    ))}
    {draft === null ? null : (
      <path
        d={draftPathOf(draft)}
        {...stylex.props(styles.line, styles.lineDraft)}
      />
    )}
  </svg>
);

/** A card on the canvas: its step, how it stands, and what the format can't hold of it. */
const Card = ({
  card,
  step,
  chosen,
  live,
  flaw,
  note,
  onChoose,
  onHover,
}: {
  card: Placed;
  step: StageStep;
  chosen: boolean;
  live: boolean;
  flaw: Flaw | undefined;
  /** What it does when it fails, when that isn't a lane of its own. */
  note: string | undefined;
  onChoose: () => void;
  onHover: (id: string | null) => void;
}) => {
  const { t } = useLingui();
  let badge: ReactNode = null;
  if (flaw !== undefined) {
    badge = (
      <Badge size="sm" style={styles.flaw} variant="warning">
        {flaw === "loose" ? t`Not joined` : t`Only at the end`}
      </Badge>
    );
  } else if (note !== undefined) {
    badge = (
      <Badge size="sm" style={styles.flaw} variant="secondary">
        {note}
      </Badge>
    );
  }
  return (
    <button
      aria-pressed={chosen}
      data-build-card={card.id}
      onClick={onChoose}
      onPointerEnter={() => {
        onHover(card.id);
      }}
      onPointerLeave={() => {
        onHover(null);
      }}
      type="button"
      {...stylex.props(
        styles.card,
        place.box(CARD_W, CARD_H),
        card.chain !== undefined && styles.cardLoose,
        live && styles.cardLive,
        chosen && styles.cardChosen,
        place.at(card.x, card.y)
      )}
    >
      <CompactCard step={step} />
      {badge}
    </button>
  );
};

/** What a card says as it stands: a Wait by its kind, an End by where it is, and what it does when it fails. */
const useCardWords = (drawing: Drawing, view: (offer: string) => StageStep) => {
  const { t } = useLingui();
  /** A card's step as it stands: a Wait by its kind, an End by where it is. */
  const viewOf = (card: Placed): StageStep => {
    const step = view(card.offer);
    const node = findNode(drawing, card.id);
    if (node?.offer === "wait" && node.wait === "event") {
      return {
        ...step,
        subtitle: t`Wait · Until something happens, at most 2 days`,
      };
    }
    if (node?.offer === "end" && spotOf(drawing, node.id)?.list !== MAIN) {
      return { ...step, subtitle: t`End · Stops and says why` };
    }
    return step;
  };
  /** What a card does when it fails, said on it, when that isn't a lane. */
  const noteOf = (card: Placed): string | undefined => {
    const fails = findNode(drawing, card.id)?.fails;
    if (fails === "retry") {
      return t`Tries again`;
    }
    return fails === "skip" ? t`Skipped if it fails` : undefined;
  };

  return { viewOf, noteOf };
};

/** A chosen step and where it stands, for its settings; none while a card is carried. */
const settingsOf = (
  layout: Layout,
  drawing: Drawing,
  chosen: string | null,
  carrying: boolean
): { card: Placed; node: BuildNode } | null => {
  const card = carrying
    ? undefined
    : layout.cards.find((each) => each.id === chosen);
  const node = chosen === null ? null : findNode(drawing, chosen);
  return card === undefined || node === null ? null : { card, node };
};

/** Where the settings panel's start stands: right of the card, or left when a card or slot is there. */
const sideOf = (layout: Layout, card: Placed): number => {
  const right = card.x + CARD_W / 2 + SETTINGS_GAP;
  const left = card.x - CARD_W / 2 - SETTINGS_GAP - SETTINGS_W;
  const taken = (start: number) =>
    [...layout.cards, ...layout.slots].some(
      (each) =>
        each !== card &&
        each.x + CARD_W / 2 > start &&
        each.x - CARD_W / 2 < start + SETTINGS_W &&
        each.y + CARD_H > card.y &&
        each.y < card.y + SETTINGS_H
    );
  return taken(right) && !taken(left) ? left : right;
};

/** A chosen step's settings beside its card: a Wait's kind, and what a step does when it fails. */
const Settings = ({
  card,
  layout,
  node,
  onWait,
  onFails,
}: {
  card: Placed;
  layout: Layout;
  node: BuildNode;
  onWait: (wait: WaitKind) => void;
  onFails: (fails: Fails | undefined) => void;
}) => {
  const { t } = useLingui();
  const waits = node.offer === "wait";
  const fails = failing.has(node.offer);
  if (!waits && !fails) {
    return null;
  }
  return (
    <div
      data-build-settings=""
      {...stylex.props(styles.settings, place.at(sideOf(layout, card), card.y))}
    >
      {waits ? (
        <div {...stylex.props(styles.setting)}>
          <span {...stylex.props(styles.settingName)}>{t`Wait`}</span>
          <ToggleGroup
            onValueChange={(value) => {
              onWait(value[0] === "event" ? "event" : "time");
            }}
            orientation="vertical"
            size="sm"
            value={[node.wait ?? "time"]}
          >
            <ToggleGroupItem value="time">{t`For a time`}</ToggleGroupItem>
            <ToggleGroupItem value="event">
              {t`Until something happens`}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      ) : null}
      {fails ? (
        <div {...stylex.props(styles.setting)}>
          <span {...stylex.props(styles.settingName)}>{t`When it fails`}</span>
          <ToggleGroup
            onValueChange={(value) => {
              const [next] = value;
              onFails(
                next === "retry" || next === "skip" || next === "other"
                  ? next
                  : undefined
              );
            }}
            orientation="vertical"
            size="sm"
            value={[node.fails ?? "stop"]}
          >
            <ToggleGroupItem value="stop">{t`Stop`}</ToggleGroupItem>
            <ToggleGroupItem value="retry">{t`Try again`}</ToggleGroupItem>
            <ToggleGroupItem value="skip">{t`Skip it`}</ToggleGroupItem>
            <ToggleGroupItem value="other">
              {t`Do something else`}
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      ) : null}
    </div>
  );
};

/** The build canvas: a trigger, the steps a person adds, and the lines between them. */
export const BuildCanvas = () => {
  const { t } = useLingui();
  const offers = useOffers();
  const laneName = useLaneNames();
  const history = useHistory();
  const { drawing, commit } = history;
  const [choice, setChoice] = useState<Choice>(null);
  const [mode, setMode] = useState("select");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<[number, number]>([0, 0]);
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [openThread, setOpenThread] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [carry, setCarry] = useState<Carry | null>(null);
  // The card a carry lifted from the drawing, if it is one.
  const [lifted, setLifted] = useState<string | null>(null);
  const [target, setTarget] = useState<Spot | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  // Where the next step from the panel goes, when a slot or a port asked.
  const [askedAt, setAskedAt] = useState<Spot | null>(null);
  const [chat, setChat] = useState(false);
  const order = runOrder(drawing);
  const [run, setRun] = useRun(order.length);
  const world = useRef<HTMLDivElement | null>(null);
  const press = useRef<Press | null>(null);
  const grab = useRef<[number, number] | null>(null);
  const [composer, setComposer] = useState<HTMLElement | null>(null);
  const [shelf, setShelf] = useState<HTMLElement | null>(null);
  useFlip(shelf);

  const view = (offer: string): StageStep =>
    offers.get(offer) ?? { id: offer, title: offer, subtitle: "" };
  const { viewOf, noteOf } = useCardWords(drawing, view);
  // What is drawn: the drawing without a lifted card, with the slot a carry is over.
  const base = lifted === null ? drawing : without(drawing, lifted);
  const shown =
    carry !== null && target !== null
      ? insert(base, target, { id: SLOT, offer: SLOT })
      : base;
  const layout = layoutOf(shown);
  const flaws = flawsOf(drawing);
  const live = run === null || run === "done" ? null : (order[run.at] ?? null);

  const inWorld = (x: number, y: number): [number, number] => {
    const box = world.current?.getBoundingClientRect();
    if (box === undefined) {
      return [x, y];
    }
    return [(x - box.left) / zoom, (y - box.top) / zoom];
  };

  /** A new step of `offer` put at `spot`, or the trigger changed. */
  const add = (offer: string, spot: Spot) => {
    if (triggerOffers.has(offer)) {
      commit({ ...drawing, trigger: offer });
      return;
    }
    const [next, node] = nodeOf(drawing, offer);
    commit(insert(next, spot, node));
    setChoice({ card: node.id });
  };

  const tools: Tools = {
    mode,
    setMode,
    zoom,
    zoomBy: (step) => {
      setZoom((now) =>
        Math.min(1.5, Math.max(0.4, Math.round((now + step) * 10) / 10))
      );
    },
    handleFit: () => {
      const box = world.current?.parentElement?.getBoundingClientRect();
      const fit =
        box === undefined
          ? 1
          : Math.min(1, (box.height - 200) / Math.max(1, layout.height - 160));
      setZoom(Math.max(0.4, Math.round(fit * 10) / 10));
      setPan([0, 0]);
    },
    run,
    handlePlay: () => {
      setRun({ at: 0 });
    },
    handleStop: () => {
      setRun(null);
    },
    progress:
      live === null
        ? 0
        : ((order.indexOf(live) + 1) / Math.max(1, order.length)) * 100,
    readOnly: false,
    paletteOpen,
    handleTogglePalette: () => {
      setPaletteOpen((now) => !now);
    },
    handleLayout: () => {
      setPan([0, 0]);
    },
  };
  useKeys(true, tools);

  /** The chosen card or line, deleted: a line lifts the step it led into out, beside the flow. */
  const remove = () => {
    if (choice === null) {
      return;
    }
    if ("card" in choice) {
      if (choice.card !== "trigger") {
        commit(without(drawing, choice.card));
      }
    } else {
      const line = layout.lines.find((each) => each.id === choice.line);
      const card = layout.cards.find((each) => each.id === line?.to);
      if (line?.to !== undefined && card !== undefined) {
        commit(loosen(drawing, line.to, card.x + ASIDE, card.y));
      }
    }
    setChoice(null);
  };

  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (
        event.target instanceof Element &&
        event.target.closest("input, textarea, [contenteditable]") !== null
      ) {
        return;
      }
      const meta = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();
      if (meta && key === "z") {
        event.preventDefault();
        if (event.shiftKey) {
          history.redo();
        } else {
          history.undo();
        }
        return;
      }
      if (meta && key === "y") {
        event.preventDefault();
        history.redo();
        return;
      }
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        remove();
        return;
      }
      if (event.key === "Escape") {
        setChoice(null);
        setDraft(null);
      }
    };
    window.addEventListener("keydown", keys);
    return () => {
      window.removeEventListener("keydown", keys);
    };
  });

  /** Where a carried step would go now: the slot it is over, held while the pointer stays near it. */
  const spotFor = (x: number, y: number): Spot | null => {
    const node = lifted === null ? null : findNode(drawing, lifted);
    const slot = layout.cards.find((card) => card.id === SLOT);
    if (
      target !== null &&
      slot !== undefined &&
      Math.hypot(slot.x - x, slot.y + CARD_H / 2 - y) < PULL * 1.4
    ) {
      return target;
    }
    const spots = spotsOf(layoutOf(base)).filter(
      (each) => node === null || fits(node, each.spot)
    );
    return nearest(spots, x, y, PULL)?.spot ?? null;
  };

  /** The top a line drawn from `port` snaps to near `[x, y]`: a card that may go where the port leads. */
  const snapFor = (port: Port, x: number, y: number): Port | null => {
    const tops = layout.ports.filter((each) => {
      const node = each.side === "top" ? findNode(drawing, each.step) : null;
      return (
        node !== null &&
        node.id !== port.step &&
        port.spot !== undefined &&
        fits(node, port.spot)
      );
    });
    return nearest(tops, x, y, PULL);
  };

  const handleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const [x, y] = inWorld(event.clientX, event.clientY);
    const pressed = press.current;
    if (
      pressed !== null &&
      carry === null &&
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > SLOP
    ) {
      const node = findNode(drawing, pressed.id);
      if (node !== null) {
        setLifted(node.id);
        setCarry({
          step: view(node.offer),
          x: event.clientX,
          y: event.clientY,
          pointer: event.pointerId,
        });
      }
      press.current = null;
      return;
    }
    if (carry !== null) {
      const trigger = triggerOffers.has(carry.step.id);
      const spot = trigger ? null : spotFor(x, y);
      setTarget(spot);
      setCarry({ ...carry, x: event.clientX, y: event.clientY });
      return;
    }
    if (draft !== null) {
      setDraft({ ...draft, at: [x, y], snap: snapFor(draft.port, x, y) });
      return;
    }
    if (grab.current !== null) {
      const [gx, gy] = grab.current;
      setPan(([px, py]) => [px + event.clientX - gx, py + event.clientY - gy]);
      grab.current = [event.clientX, event.clientY];
    }
  };

  const handleUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    press.current = null;
    grab.current = null;
    if (carry !== null) {
      const overPanel =
        event.target instanceof Element &&
        event.target.closest("[data-build-palette]") !== null;
      const [x, y] = inWorld(event.clientX, event.clientY);
      if (!overPanel) {
        if (lifted !== null) {
          if (target === null) {
            const axis = nearest(
              axesOf(layoutOf(base)).map((each) => ({ x: each, y })),
              x,
              y,
              PULL
            );
            commit(
              loosen(
                drawing,
                lifted,
                axis?.x ?? x,
                Math.round((y - CARD_H / 2) / 8) * 8
              )
            );
          } else {
            commit(move(drawing, lifted, target));
          }
        } else if (triggerOffers.has(carry.step.id)) {
          commit({ ...drawing, trigger: carry.step.id });
        } else {
          const [next, node] = nodeOf(drawing, carry.step.id);
          if (target === null) {
            const axis = nearest(
              axesOf(layout).map((each) => ({ x: each, y })),
              x,
              y,
              PULL
            );
            commit(
              drop(
                next,
                node,
                axis?.x ?? x,
                Math.round((y - CARD_H / 2) / 8) * 8
              )
            );
          } else {
            commit(insert(next, target, node));
          }
          setChoice({ card: node.id });
        }
      }
      setCarry(null);
      setLifted(null);
      setTarget(null);
      return;
    }
    if (draft !== null) {
      if (draft.snap !== null && draft.port.spot !== undefined) {
        commit(move(drawing, draft.snap.step, draft.port.spot));
      } else if (draft.port.spot !== undefined) {
        setAskedAt(draft.port.spot);
        setPaletteOpen(true);
      }
      setDraft(null);
    }
  };

  const handleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || mode === "comment") {
      return;
    }
    const out = event.target.closest<HTMLElement>("[data-build-out]");
    if (out !== null && mode === "select") {
      const port = layout.ports.find(
        (each) => each.id === out.dataset.buildOut
      );
      if (port !== undefined) {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft({ port, at: [port.x, port.y], snap: null });
      }
      return;
    }
    const card = event.target.closest<HTMLElement>("[data-build-card]");
    if (card !== null && mode === "select") {
      const id = card.dataset.buildCard ?? "";
      setChoice({ card: id });
      // A chosen step's settings need the room the Steps panel takes.
      setPaletteOpen(false);
      if (id !== "trigger") {
        press.current = { id, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }
      return;
    }
    const line = event.target.closest<SVGElement>("[data-build-line]");
    if (line !== null && mode === "select") {
      setChoice({ line: line.dataset.buildLine ?? "" });
      return;
    }
    const empty =
      event.target === event.currentTarget ||
      event.target === world.current ||
      event.target.closest("svg") !== null;
    if (empty) {
      setChoice(null);
      grab.current = [event.clientX, event.clientY];
      event.currentTarget.setPointerCapture(event.pointerId);
    }
  };

  const showPalette = paletteOpen;
  const paletteActs: PaletteProps = {
    handleClose: () => {
      setPaletteOpen(false);
      setAskedAt(null);
    },
    handleCarry: (next) => {
      setLifted(null);
      setCarry(next);
    },
    handleAdd: (step) => {
      add(step.id, askedAt ?? { list: MAIN, index: drawing.steps.length });
      setAskedAt(null);
    },
    handleAsk: () => {
      composer
        ?.querySelector<HTMLElement>("[contenteditable], textarea")
        ?.focus();
    },
  };

  const chosenLine = choice !== null && "line" in choice ? choice.line : null;
  const chosenCard = choice !== null && "card" in choice ? choice.card : null;
  const settingsFor = settingsOf(layout, drawing, chosenCard, carry !== null);
  const ends: End[] = layout.ports.map((port) => ({
    id: port.id,
    x: port.x,
    y: port.y,
    side: port.side,
    step: port.step,
    dark: false,
    joined: port.joined,
  }));
  return (
    <div {...stylex.props(styles.page)}>
      <div
        data-build-stage=""
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        {...stylex.props(
          styles.stage,
          flowOf("reference"),
          mode === "pan" && styles.panning,
          mode === "comment" && styles.commenting
        )}
      >
        <div
          ref={world}
          {...stylex.props(
            styles.world,
            place.world(zoom, pan[0], pan[1], Math.max(layout.height, 1600)),
            place.aside(showPalette)
          )}
        >
          <Lines chosen={chosenLine} draft={draft} layout={layout} />
          {layout.labels.map((label) => (
            // Placed by a span of its own: a Damsko part takes layout styles only, never a place
            // worked out from the drawing.
            <span
              key={label.id}
              {...stylex.props(
                styles.label,
                place.at(label.x + 12, label.y - 10)
              )}
            >
              <Badge size="sm" variant="secondary">
                {laneName(label.offer, label.lane)}
              </Badge>
            </span>
          ))}
          {layout.slots.map((slot) => (
            <button
              data-build-slot={slot.id}
              key={slot.id}
              onClick={() => {
                setAskedAt(slot.spot);
                setPaletteOpen(true);
              }}
              type="button"
              {...stylex.props(
                styles.slot,
                styles.slotButton,
                place.box(CARD_W, CARD_H),
                place.at(slot.x, slot.y)
              )}
            >
              <span {...stylex.props(styles.slotLine)}>
                <Icon icon={PlusIcon} />
                {t`Add a step`}
              </span>
            </button>
          ))}
          {layout.cards.map((card) => {
            if (card.offer === SLOT) {
              return (
                <span
                  aria-hidden="true"
                  data-build-slot="carry"
                  key={card.id}
                  {...stylex.props(
                    styles.slot,
                    styles.slotChosen,
                    place.box(CARD_W, CARD_H),
                    place.at(card.x, card.y)
                  )}
                />
              );
            }
            return (
              <Card
                card={card}
                chosen={chosenCard === card.id}
                flaw={flaws.get(card.id)}
                key={card.id}
                live={live === card.id}
                note={noteOf(card)}
                onChoose={() => {
                  setChoice({ card: card.id });
                  // A chosen step's settings need the room the Steps panel takes.
                  setPaletteOpen(false);
                }}
                onHover={setHovered}
                step={viewOf(card)}
              />
            );
          })}
          {settingsFor === null ? null : (
            <Settings
              card={settingsFor.card}
              layout={layout}
              node={settingsFor.node}
              onFails={(fails) => {
                commit(setFails(drawing, settingsFor.node.id, fails));
              }}
              onWait={(wait) => {
                commit(
                  changeNode(drawing, settingsFor.node.id, (node) => ({
                    ...node,
                    wait,
                  }))
                );
              }}
            />
          )}
          <Ends
            ends={ends}
            hovered={hovered}
            kind="port"
            snapping={draft?.snap?.id ?? null}
          />
          {layout.ports
            .filter((port) => port.spot !== undefined)
            .map((port) => (
              <span
                aria-hidden="true"
                data-build-out={port.id}
                key={port.id}
                {...stylex.props(styles.out, place.at(port.x, port.y))}
              />
            ))}
          <CommentLayer
            me="Sanne de Wit"
            onOpenChange={setOpenThread}
            onPlaced={() => {
              setMode("select");
            }}
            onThreadsChange={setThreads}
            openId={openThread}
            placing={mode === "comment"}
            threads={threads}
          />
        </div>
        {carry === null ? null : <Ghost carry={carry} />}
        <Corner
          beside={showPalette}
          drawing={drawing}
          history={history}
          onFresh={() => {
            commit(freshDrawing());
            setChoice(null);
          }}
        />
        <CommentsCorner onOpen={setOpenThread} threads={threads} />
        {showPalette ? (
          <div data-build-palette="" {...stylex.props(styles.palette)}>
            <NodesPanel palette={paletteActs} />
          </div>
        ) : null}
        <Chrome
          beside={showPalette}
          chat={chat}
          dock="compact"
          onChat={setChat}
          onComposer={setComposer}
          onShelf={setShelf}
          tools={tools}
        />
      </div>
    </div>
  );
};
