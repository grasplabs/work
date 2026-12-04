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
  WorkflowIcon,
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
import {
  TRIGGER,
  addCard,
  cardOf,
  changeCard,
  facing,
  freeOut,
  freshBoard,
  isBoard,
  join,
  moveCard,
  outsOf,
  overSlot,
  removeCard,
  removeLink,
  seat,
  setFails,
  setTrigger,
  slotOf,
  swapWay,
  tailOf,
  tidy,
  treeOf,
} from "./build-graph.ts";
import type { Board, BoardCard, Flaw, Link, Out } from "./build-graph.ts";
import { AXIS_X, CARD_H, CARD_W } from "./build-layout.ts";
import {
  MAIN,
  documentOf,
  failing,
  findNode,
  spotOf,
  triggerOffers,
} from "./build-model.ts";
import type { Drawing, Fails, WaitKind } from "./build-model.ts";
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
import type { End, Side } from "./connectors.tsx";
import { titleOf } from "./document-board.ts";
import type { DocumentStep } from "./document-board.ts";
import { NodesPanel, useStepGroups } from "./nodes-panel.tsx";
import {
  RunLayer,
  RunPill,
  RunSummary,
  fadedOf,
  runStyleOf,
  useRunClock,
} from "./run-motion.tsx";
import { cardAt, focusAt, scriptOf } from "./run-script.ts";
import type { CardState } from "./run-script.ts";
import { SavedStepPanel } from "./saved-step-panel.tsx";
import { panelOf } from "./step-health.ts";

// The build canvas (concept/workflow-canvas only): one free canvas a person
// builds a workflow on. It starts from a trigger. Steps come from the steps
// panel: a press puts one under the end of the flow and joins it, or where a
// line let go on the open canvas asked for one; a drag lets one go wherever
// the pointer is, joined to nothing. A card stays where it is let go. A line
// is drawn from any side of a card to any side of another, snapping to the
// nearest side as it comes close; an If's lines are its Yes and its No, and a
// press on a line's name turns it the other way. "Tidy up" lays the board out
// as the workflow reads. Cards and lines are chosen with a press and deleted
// with Delete; ⌘Z and ⇧⌘Z undo and redo. The board is kept in this browser
// (build-graph.ts), so a reload keeps it; the workflow is read from its lines.

const STORE = "grasp.concept.canvas-build.v2";

/** The farthest out the view zooms: a wide workflow still fits whole. */
const MIN_ZOOM = 0.2;

/** Room left beside a board fitted to the stage's width. */
const FIT_MARGIN = 96;
// Between a chosen card and its settings.
const SETTINGS_GAP = 16;
// The settings panel's width and height at most, to find the side with room.
const SETTINGS_W = 200;
const SETTINGS_H = 220;
// What the open Steps panel covers of the stage's start: its width and inset.
const PALETTE_ROOM = 288;
// How near a line's end must come to a side to snap to it.
const PULL = 48;
// How far a press must move before it carries the card.
const SLOP = 5;
// A card's place snaps to this grid.
const GRID = 8;
// Between a card and the slot or the step put under it.
const GAP = 56;
// Two ways out on one side stand this far apart: along a long side, along a short one.
const SPREAD_LONG = 64;
const SPREAD_SHORT = 20;
// What the toolbar and composer island cover of the stage's foot: cards stay above it.
const ISLAND_ROOM = 260;
// Kept between a card's pills and the first line or port at its top.
const PILL_CLEAR = 16;
// A line's name sits on the line, this far along it from its start.
const NAME_AT = 48;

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
    // Inside the page card, at the page's room from its edge: the card's corner less that room.
    borderRadius: `calc(${radius.md} - ${space["3"]})`,
    cornerShape: radius.shape,
    backgroundColor: flowVars.ground,
    backgroundImage: `radial-gradient(${colors.border} ${size.textureDot}, transparent ${size.textureDot})`,
    backgroundSize: `${size.texturePitch} ${size.texturePitch}`,
    touchAction: "none",
    userSelect: "none",
    boxShadow: `inset 0 0 0 ${size.hairline} ${colors.border}`,
  },
  // A saved workflow's canvas fills its page card under the bar: no room,
  // no frame, its foot's corners the card's own.
  pageBleed: { padding: 0 },
  stageBleed: {
    borderRadius: `0 0 ${radius.md} ${radius.md}`,
    boxShadow: "none",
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
    // A light line, the same before, during and after a run: only the run's
    // light passing through it says where it went.
    stroke: `color-mix(in oklab, ${flowVars.flow} 45%, transparent)`,
    strokeWidth: size.lineStrong,
    strokeLinecap: "round",
    transitionProperty: "opacity",
    transitionDuration: { default: "400ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
  lineChosen: { stroke: colors.primary },
  lineDraft: { strokeDasharray: "4 6" },
  // A line a run skipped or has not reached yet.
  lineFaded: { opacity: 0.2 },
  hit: {
    fill: "none",
    stroke: "transparent",
    strokeWidth: 16,
    pointerEvents: "stroke",
    cursor: "pointer",
  },
  card: {
    position: "absolute",
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    paddingInline: space["3"],
    borderRadius: `calc(${radius.lg} + ${space["3"]})`,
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
  // Chosen: a quiet ring in the brand's tone, the card as it was.
  cardChosen: {
    boxShadow: `${shadow.md}, 0 0 0 ${size.hairline} color-mix(in oklab, ${colors.primary} 55%, transparent)`,
  },
  // Carried: it follows the pointer at once, lifted.
  cardCarried: {
    zIndex: 7,
    boxShadow: shadow.lg,
    cursor: "grabbing",
    transitionProperty: "box-shadow",
  },
  // Not joined: flatter, as if not yet set down.
  cardLoose: {
    boxShadow: `${shadow.sm}, inset 0 0 0 ${size.hairline} ${colors.border}`,
    opacity: 0.85,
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
    transitionProperty: "background-color, border-color, color, scale",
    transitionDuration: {
      default: duration.hover,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: motion.easeOut,
  },
  // A carried card over the slot: the slot answers that it will take it.
  slotCatching: {
    borderColor: colors.foreground,
    color: colors.foreground,
    backgroundColor: `color-mix(in oklab, ${flowVars.flow} 18%, transparent)`,
    scale: 1.03,
  },
  slotLine: { display: "flex", alignItems: "center", gap: space["2"] },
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
  // A card's pills: above it, flush with its left edge, side by side.
  // Its room round the pills, taken back by where it sits, is what lets a
  // pill's edge and shadow show whole while a long row is still cut short.
  pills: {
    position: "absolute",
    insetBlockEnd: "100%",
    insetInlineStart: `calc(-1 * ${space["1"]})`,
    display: "flex",
    gap: space["1"],
    padding: space["1"],
    whiteSpace: "nowrap",
    overflow: "hidden",
  },
  // The view, gliding after the step that runs.
  worldFollowing: {
    transitionProperty: "translate, transform",
    transitionDuration: { default: "900ms", [media.reducedMotion]: "0s" },
    transitionTimingFunction: motion.easeOut,
  },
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
  // On the line: the canvas's own ground behind it, so the line stops at its edge.
  label: {
    position: "absolute",
    zIndex: 2,
    translate: "-50% -50%",
    padding: size.hairline,
    borderRadius: radius.full,
    backgroundColor: flowVars.ground,
    pointerEvents: "none",
  },
  // An If's way: a press turns it the other way.
  labelSwap: { pointerEvents: "auto", cursor: "pointer" },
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
  // A chosen step's panel, docked at the canvas's end edge as the studio draws it.
  stepPanel: {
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
  // As wide as a card's top is free of lines and ports.
  upTo: (width: number) => ({ maxWidth: width }),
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

/** The board as this browser kept it, or a fresh one. */
const kept = (): Board => {
  try {
    const text = localStorage.getItem(STORE);
    const read: unknown = text === null ? null : JSON.parse(text);
    if (isBoard(read)) {
      return read;
    }
  } catch {
    // Nothing kept, or not readable: start fresh.
  }
  return freshBoard();
};

const keep = (board: Board) => {
  try {
    localStorage.setItem(STORE, JSON.stringify(board));
  } catch {
    // Not kept: the board holds for this page only.
  }
};

/** The board with its history: every change can be undone, and redone. */
const useHistory = (initial?: Board) => {
  const [history, setHistory] = useState(() => {
    const none: Board[] = [];
    return { past: none, now: initial ?? kept(), future: none };
  });
  useEffect(() => {
    // A saved workflow's board is drawn from its draft, never kept here.
    if (initial === undefined) {
      keep(history.now);
    }
  }, [history.now, initial]);
  return {
    board: history.now,
    canUndo: history.past.length > 0,
    canRedo: history.future.length > 0,
    commit: (next: Board) => {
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

/** What a line is called by the way it leaves its card, when it has a name. */
const useWayNames = () => {
  const { t } = useLingui();
  return (out: Out): string | null => {
    const names: Record<Out, string | null> = {
      yes: t`Yes`,
      no: t`No`,
      each: t`For each item`,
      fail: t`When it fails`,
      next: null,
    };
    return names[out];
  };
};

/** How a choice stands: a card, a line, or nothing. */
type Choice = { card: string } | { line: string } | null;

type Point = [number, number];

/** A side's point on a card, `along` from its middle. */
const sidePoint = (card: BoardCard, side: Side, along = 0): Point => {
  const middle = card.y + CARD_H / 2;
  const points: Record<Side, Point> = {
    top: [card.x + along, card.y],
    bottom: [card.x + along, card.y + CARD_H],
    left: [card.x - CARD_W / 2, middle + along],
    right: [card.x + CARD_W / 2, middle + along],
  };
  return points[side];
};

/** The way out from a side, as a unit step. */
const normals: Record<Side, Point> = {
  top: [0, -1],
  bottom: [0, 1],
  left: [-1, 0],
  right: [1, 0],
};

/** A line from one side to another: out of the first side, into the second, curving between. */
const curveOf = (
  a: Point,
  from: Side,
  b: Point,
  to: Side | null
): [Point, Point, Point, Point] => {
  const pull = Math.max(40, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2.5);
  const [ax, ay] = normals[from];
  const [bx, by] = to === null ? [0, 0] : normals[to];
  return [
    a,
    [a[0] + ax * pull, a[1] + ay * pull],
    [b[0] + bx * pull, b[1] + by * pull],
    b,
  ];
};

/** A curve as a path. */
const pathOf = (a: Point, from: Side, b: Point, to: Side | null): string => {
  const [, c1, c2] = curveOf(a, from, b, to);
  return `M ${String(a[0])} ${String(a[1])} C ${String(c1[0])} ${String(c1[1])}, ${String(c2[0])} ${String(c2[1])}, ${String(b[0])} ${String(b[1])}`;
};

/** The point `reach` along a curve from its start, or its middle on a short one. */
const pointAlong = (
  [p0, p1, p2, p3]: [Point, Point, Point, Point],
  reach: number
): Point => {
  const at = (t: number): Point => {
    const u = 1 - t;
    const mix = (k: 0 | 1) =>
      u * u * u * p0[k] +
      3 * u * u * t * p1[k] +
      3 * u * t * t * p2[k] +
      t * t * t * p3[k];
    return [mix(0), mix(1)];
  };
  let last = p0;
  let gone = 0;
  for (let step = 1; step <= 50; step += 1) {
    const here = at(step / 100);
    gone += Math.hypot(here[0] - last[0], here[1] - last[1]);
    if (gone >= reach) {
      return here;
    }
    last = here;
  }
  return at(0.5);
};

/** Where each line leaves its card: lines that leave by one side stand apart along it. */
const startsOf = (board: Board): Map<string, number> => {
  const starts = new Map<string, number>();
  for (const card of board.cards) {
    const outs = outsOf(card);
    const leaving = board.links
      .filter((link) => link.from === card.id)
      .toSorted(
        (one, other) => outs.indexOf(one.out) - outs.indexOf(other.out)
      );
    for (const side of ["top", "right", "bottom", "left"] as const) {
      const here = leaving.filter((link) => link.fromSide === side);
      const spread =
        side === "top" || side === "bottom" ? SPREAD_LONG : SPREAD_SHORT;
      for (const [index, link] of here.entries()) {
        starts.set(link.id, (index - (here.length - 1) / 2) * spread);
      }
    }
  }
  return starts;
};

/** A line drawn on the board: its path and where it begins, for its name. */
interface Drawn {
  link: Link;
  d: string;
  /** Where its name sits, on the line near its start. */
  name: Point;
}

/** Every line's path on `board`. */
const drawnOf = (board: Board): Drawn[] => {
  const starts = startsOf(board);
  return board.links.flatMap((link) => {
    const from = cardOf(board, link.from);
    const to = cardOf(board, link.to);
    if (from === undefined || to === undefined) {
      return [];
    }
    const along = starts.get(link.id) ?? 0;
    const start = sidePoint(from, link.fromSide, along);
    const end = sidePoint(to, link.toSide);
    return [
      {
        link,
        d: pathOf(start, link.fromSide, end, link.toSide),
        name: pointAlong(
          curveOf(start, link.fromSide, end, link.toSide),
          NAME_AT
        ),
      },
    ];
  });
};

/** A line being drawn from a card's side, to the pointer or the side it snaps to. */
interface Draft {
  from: string;
  out: Out;
  side: Side;
  start: Point;
  at: Point;
  snap: { card: string; side: Side } | null;
}

/** A card being carried: its id and where the pointer holds it, from its centre and top. */
interface Hold {
  id: string;
  dx: number;
  dy: number;
  at: Point | null;
}

/** A pointer pressed on a card: it carries the card once it moves. */
interface Press {
  id: string;
  x: number;
  y: number;
}

/** Where the next step from the panel goes, when a line let go on the canvas asked for one. */
interface Asked {
  from: string;
  out: Out;
  side: Side;
  x: number;
  y: number;
}

/** The corner's tools: undo, redo, tidy up, the document, start over. */
const Corner = ({
  history,
  drawing,
  beside,
  onTidy,
  onFresh,
  source,
}: {
  history: ReturnType<typeof useHistory>;
  drawing: Drawing;
  beside: boolean;
  onTidy: () => void;
  onFresh: () => void;
  /** A saved workflow's document as its draft holds it: shown as it is, and never started over. */
  source: string | undefined;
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
      <Button
        aria-label={t`Tidy up`}
        onClick={onTidy}
        size="icon-sm"
        tooltip={t`Tidy up`}
        variant="ghost"
      >
        <Icon icon={WorkflowIcon} />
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
          {source === undefined ? (
            <p {...stylex.props(styles.note)}>
              {t`What this drawing is in grasp-workflow/2. Each step's panel fills in the fields shown as "…". Steps no line leads to are left out.`}
            </p>
          ) : null}
          <pre {...stylex.props(styles.code)}>
            {source ?? JSON.stringify(documentOf(drawing), null, 2)}
          </pre>
        </PopoverContent>
      </Popover>
      {source === undefined ? (
        <Button
          aria-label={t`Start over`}
          onClick={onFresh}
          size="icon-sm"
          tooltip={t`Start over`}
          variant="ghost"
        >
          <Icon icon={TrashIcon} />
        </Button>
      ) : null}
    </div>
  );
};

/** The lines, each a hit path to choose it by, and a line being drawn. */
const Lines = ({
  drawn,
  chosen,
  draft,
  board,
  faded,
}: {
  drawn: Drawn[];
  chosen: string | null;
  draft: Draft | null;
  board: Board;
  /** Lines a run fades back. */
  faded: Set<string>;
}) => {
  let draftPath: string | null = null;
  if (draft !== null) {
    const snapped =
      draft.snap === null ? undefined : cardOf(board, draft.snap.card);
    draftPath =
      draft.snap === null || snapped === undefined
        ? pathOf(draft.start, draft.side, draft.at, null)
        : pathOf(
            draft.start,
            draft.side,
            sidePoint(snapped, draft.snap.side),
            draft.snap.side
          );
  }
  return (
    <svg aria-hidden="true" {...stylex.props(styles.svg)}>
      {drawn.map(({ link, d }) => (
        <g key={link.id}>
          <path
            d={d}
            {...stylex.props(
              styles.line,
              chosen === link.id && styles.lineChosen,
              faded.has(link.id) && styles.lineFaded
            )}
          />
          <path d={d} data-build-line={link.id} {...stylex.props(styles.hit)} />
        </g>
      ))}
      {draftPath === null ? null : (
        <path d={draftPath} {...stylex.props(styles.line, styles.lineDraft)} />
      )}
    </svg>
  );
};

/** A card's pills, flush left above it, cut short before any line or port at its top; the full words show on hover. */
const Pills = ({
  room,
  words,
  children,
}: {
  room: number;
  words: string;
  children: ReactNode;
}) => (
  <span
    title={words}
    {...stylex.props(styles.pills, place.upTo(Math.max(0, room - PILL_CLEAR)))}
  >
    {children}
  </span>
);

/** How far from each card's left edge its top is free: lines come in at its middle, and leave it spread. */
const roomsOf = (board: Board): Map<string, number> => {
  const starts = startsOf(board);
  const rooms = new Map<string, number>();
  for (const link of board.links) {
    if (link.fromSide === "top") {
      const along = CARD_W / 2 + (starts.get(link.id) ?? 0);
      rooms.set(link.from, Math.min(rooms.get(link.from) ?? CARD_W / 2, along));
    }
  }
  return rooms;
};

/** A card on the canvas: its step, how it stands, and why the workflow leaves it out. */
const Card = ({
  card,
  step,
  chosen,
  carried,
  runState,
  flaw,
  note,
  room,
  onHover,
}: {
  card: BoardCard;
  step: StageStep;
  chosen: boolean;
  carried: boolean;
  /** How it stands in a run, while one shows. */
  runState: CardState | null;
  flaw: Flaw | undefined;
  /** What it does when it fails, when that isn't a line of its own. */
  note: string | undefined;
  /** How far from its left edge its top is free of lines and ports. */
  room: number;
  onHover: (id: string | null) => void;
}) => {
  const { t } = useLingui();
  const flawWords: Record<Flaw, string> = {
    loose: t`Not joined`,
    merge: t`Two lines lead in`,
    loop: t`Loops back`,
  };
  const pills: ReactNode[] = [];
  if (runState !== null) {
    // A run shows how the card stands in it, in place of what it says at
    // rest: a card it has not reached yet says nothing.
    if (runState.kind !== "waiting") {
      pills.push(<RunPill key="run" state={runState} />);
    }
  } else if (flaw !== undefined) {
    pills.push(
      <Badge
        key="flaw"
        size="sm"
        variant={flaw === "loose" ? "secondary" : "warning"}
      >
        {flawWords[flaw]}
      </Badge>
    );
  }
  if (note !== undefined && runState === null && pills.length === 0) {
    pills.push(
      <Badge key="note" size="sm" variant="secondary">
        {note}
      </Badge>
    );
  }
  return (
    <button
      aria-pressed={chosen}
      data-build-card={card.id}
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
        flaw === "loose" && styles.cardLoose,
        runState !== null && runStyleOf(runState),
        chosen && styles.cardChosen,
        carried && styles.cardCarried,
        place.at(card.x, card.y)
      )}
    >
      <CompactCard step={step} />
      {pills.length === 0 ? null : (
        <Pills
          room={room}
          words={[flaw === undefined ? undefined : flawWords[flaw], note]
            .filter((word) => word !== undefined)
            .join(" · ")}
        >
          {pills}
        </Pills>
      )}
    </button>
  );
};

/** What a card says as it stands: a Wait by its kind, an End by where it is, and what it does when it fails. */
const useCardWords = (
  drawing: Drawing,
  board: Board,
  view: (offer: string) => StageStep
) => {
  const { t } = useLingui();
  /** A card's step as it stands: a Wait by its kind, an End by where it is. */
  const viewOf = (card: BoardCard): StageStep => {
    const step = view(card.offer);
    if (card.offer === "wait" && card.wait === "event") {
      return {
        ...step,
        subtitle: t`Wait · Until something happens, at most 2 days`,
      };
    }
    if (
      card.offer === "end" &&
      findNode(drawing, card.id) !== null &&
      spotOf(drawing, card.id)?.list !== MAIN
    ) {
      return { ...step, subtitle: t`End · Stops and says why` };
    }
    return step;
  };
  /** What a card does when it fails, said on it, when that isn't a line. */
  const noteOf = (card: BoardCard): string | undefined => {
    const fails = cardOf(board, card.id)?.fails;
    if (fails === "retry") {
      return t`Retries`;
    }
    return fails === "skip" ? t`Skips` : undefined;
  };

  return { viewOf, noteOf };
};

const stepOf = (
  steps: Map<string, DocumentStep> | undefined,
  card: BoardCard
): DocumentStep | undefined => steps?.get(card.id);

/** A card of a saved workflow says its step's own title. */
const titledBy =
  (
    viewOf: (card: BoardCard) => StageStep,
    steps: Map<string, DocumentStep> | undefined
  ) =>
  (card: BoardCard): StageStep => {
    const shown = viewOf(card);
    const step = steps?.get(card.id);
    return step === undefined ? shown : { ...shown, title: titleOf(step) };
  };

/** Where the settings panel's start stands: right of the card, or left when another card is there. */
const sideOf = (cards: BoardCard[], card: BoardCard): number => {
  const right = card.x + CARD_W / 2 + SETTINGS_GAP;
  const left = card.x - CARD_W / 2 - SETTINGS_GAP - SETTINGS_W;
  const taken = (start: number) =>
    cards.some(
      (each) =>
        each.id !== card.id &&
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
  cards,
  onWait,
  onFails,
}: {
  card: BoardCard;
  cards: BoardCard[];
  onWait: (wait: WaitKind) => void;
  onFails: (fails: Fails | undefined) => void;
}) => {
  const { t } = useLingui();
  const waits = card.offer === "wait";
  const fails = failing.has(card.offer);
  if (!waits && !fails) {
    return null;
  }
  return (
    <div
      data-build-settings=""
      {...stylex.props(styles.settings, place.at(sideOf(cards, card), card.y))}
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
            value={[card.wait ?? "time"]}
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
            value={[card.fails ?? "stop"]}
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

/** A chosen step's panel, docked at the canvas's end edge, for a step the studio draws one for. */
const StepPanel = ({
  card,
  step,
  onClose,
}: {
  card: BoardCard;
  step: DocumentStep | undefined;
  onClose: () => void;
}) => {
  if (step !== undefined) {
    return (
      <div
        data-build-panel=""
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
        {...stylex.props(styles.stepPanel)}
      >
        <SavedStepPanel card={card} onClose={onClose} step={step} />
      </div>
    );
  }
  const panel = panelOf(card.offer, card.wait);
  if (panel === undefined) {
    return null;
  }
  return (
    <div
      data-build-panel=""
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      {...stylex.props(styles.stepPanel)}
    >
      {panel({ onClose })}
    </div>
  );
};

const sides: Side[] = ["top", "right", "bottom", "left"];

/** The side of a card nearest `[x, y]`, for a line let go near or on it, or null. */
const snapFor = (
  board: Board,
  from: string,
  x: number,
  y: number
): { card: string; side: Side } | null => {
  let best: { card: string; side: Side } | null = null;
  let distance = Number.POSITIVE_INFINITY;
  for (const card of board.cards) {
    if (card.id === from || card.id === TRIGGER) {
      continue;
    }
    const inside =
      Math.abs(x - card.x) <= CARD_W / 2 && y >= card.y && y <= card.y + CARD_H;
    for (const side of sides) {
      const [px, py] = sidePoint(card, side);
      const here = Math.hypot(px - x, py - y);
      if ((inside || here < PULL) && here < distance) {
        best = { card: card.id, side };
        distance = here;
      }
    }
  }
  return best;
};

/** A value snapped to the grid. */
const snapped = (value: number) => Math.round(value / GRID) * GRID;

/** The board as drawn: a carried card where the pointer holds it. */
const shownOf = (board: Board, hold: Hold | null): Board =>
  hold === null || hold.at === null
    ? board
    : moveCard(
        board,
        hold.id,
        snapped(hold.at[0] - hold.dx),
        snapped(hold.at[1] - hold.dy)
      );

/** The ports on the cards' sides: where each line leaves and meets a card, and every side's
 * middle of the card `near` (hovered) or, while a line is drawn (`near` "*"), of every card. */
const endsOf = (board: Board, near: string | null): End[] => {
  const starts = startsOf(board);
  const ends = new Map<string, End>();
  const put = (card: BoardCard, side: Side, along: number, joined: boolean) => {
    const [x, y] = sidePoint(card, side, along);
    const id = `${card.id}:${side}:${String(along)}`;
    if (ends.get(id)?.joined !== true) {
      ends.set(id, { id, x, y, side, step: card.id, dark: false, joined });
    }
  };
  for (const link of board.links) {
    const from = cardOf(board, link.from);
    const to = cardOf(board, link.to);
    if (from !== undefined && to !== undefined) {
      put(from, link.fromSide, starts.get(link.id) ?? 0, true);
      put(to, link.toSide, 0, true);
    }
  }
  for (const card of board.cards) {
    if (near === "*" || near === card.id) {
      for (const side of sides) {
        put(card, side, 0, false);
      }
    }
  }
  return [...ends.values()];
};

/** A line drawn from the grip `grip` names ("card:side"), by the card's first free way, or null. */
const draftFrom = (board: Board, grip: string): Draft | null => {
  const [id = "", side = ""] = grip.split(":");
  const card = cardOf(board, id);
  const out = card === undefined ? null : freeOut(board, card);
  const way = sides.find((each) => each === side);
  if (card === undefined || out === null || way === undefined) {
    return null;
  }
  const start = sidePoint(card, way);
  return { from: id, out, side: way, start, at: start, snap: null };
};

/** Each line's name by its start: an If's Yes and No (a press turns them), a For each's items, when it fails. */
const WayNames = ({ drawn }: { drawn: Drawn[] }) => {
  const wayName = useWayNames();
  return drawn.map(({ link, name: [x, y] }) => {
    const name = wayName(link.out);
    if (name === null) {
      return null;
    }
    const swaps = link.out === "yes" || link.out === "no";
    // Placed by a span of its own: a Damsko part takes layout styles only, never a place
    // worked out from the drawing.
    return (
      <span
        data-build-swap={swaps ? link.id : undefined}
        key={link.id}
        {...stylex.props(
          styles.label,
          swaps && styles.labelSwap,
          place.at(x, y)
        )}
      >
        <Badge size="sm" variant="secondary">
          {name}
        </Badge>
      </span>
    );
  });
};

/** Where a line may start: a grip on each side of each card with a way out. */
const Grips = ({
  board,
  onHover,
}: {
  board: Board;
  onHover: (id: string) => void;
}) =>
  board.cards
    .filter((card) => outsOf(card).length > 0)
    .flatMap((card) =>
      sides.map((side) => {
        const [x, y] = sidePoint(card, side);
        return (
          <span
            aria-hidden="true"
            data-build-grip={`${card.id}:${side}`}
            key={`${card.id}:${side}`}
            onPointerEnter={() => {
              onHover(card.id);
            }}
            {...stylex.props(styles.out, place.at(x, y))}
          />
        );
      })
    );

/** The chosen line and the chosen card, by their IDs. */
const chosenOf = (choice: Choice) => ({
  chosenLine: choice !== null && "line" in choice ? choice.line : null,
  chosenCard: choice !== null && "card" in choice ? choice.card : null,
});

/** The port a line being drawn snaps to, by its ID. */
const snappingOf = (draft: Draft | null): string | null =>
  draft?.snap === undefined || draft.snap === null
    ? null
    : `${draft.snap.card}:${draft.snap.side}`;

/** Whether a card covers the slot at `slot`, so the slot would show through behind it. */
const covers = (cards: BoardCard[], slot: { x: number; y: number }) =>
  cards.some(
    (card) =>
      Math.abs(card.x - slot.x) < CARD_W && Math.abs(card.y - slot.y) < CARD_H
  );

/** The slot as drawn: never under a card, so one left over it hides it until it moves away. */
const shownSlot = (board: Board, holding: boolean) => {
  const free = slotOf(board);
  return free === null || (!holding && covers(board.cards, free)) ? null : free;
};

/**
 * The pan that keeps `card` above the island. The view moves only when the
 * step that runs would fall behind it, and only up and down: a camera that
 * swings to every lane, or moves on a board that fits, is busy.
 */
const cameraOn = (
  card: BoardCard | undefined,
  zoom: number,
  pan: [number, number]
): [number, number] => {
  if (card === undefined) {
    return pan;
  }
  const line = window.innerHeight - ISLAND_ROOM - CARD_H * zoom;
  return [pan[0], Math.min(pan[1], line - card.y * zoom)];
};

/** The run as the canvas shows it: its script and clock, the step it is on, and the toolbar's view of it. */
const useRunView = (board: Board, zoom: number, pan: [number, number]) => {
  const script = scriptOf(board);
  const clock = useRunClock(script.end);
  const focus = clock.time === null ? null : focusAt(script, clock.time);
  let run: Run = null;
  if (clock.time !== null) {
    run =
      clock.time >= script.end
        ? "done"
        : { at: Math.max(0, script.order.indexOf(focus ?? "")) };
  }
  // The view follows the step that runs, and once the run is done goes
  // back to where the person had it, to show the whole path lit.
  const following = focus !== null;
  const eye =
    following && run !== "done"
      ? cameraOn(cardOf(board, focus), zoom, pan)
      : pan;
  return { script, clock, run, eye, following };
};

/** The build canvas: a trigger, the steps a person adds, and the lines between them. */
/**
 * The flaws a card shows: none on a saved workflow, whose board is drawn
 * from a document core checked, so a join the board can't read as a tree
 * (an inner If's lane meeting its outer one) is no fault of the person's.
 */
const flawsShown = <T,>(saved: boolean, flaws: Map<string, T>) =>
  saved ? new Map<string, T>() : flaws;

/**
 * Where a saved workflow's board opens, at 100%: its cards' span centred
 * across the stage, so a lane out to one side isn't cut off while the other
 * side stands empty; the playground's board opens on its axis.
 */
const centredOn = (board: Board | undefined): [number, number] => {
  if (board === undefined || board.cards.length === 0) {
    return [0, 0];
  }
  const left = Math.min(...board.cards.map((card) => card.x)) - CARD_W / 2;
  const right = Math.max(...board.cards.map((card) => card.x)) + CARD_W / 2;
  return [-((left + right) / 2 - AXIS_X), 0];
};

/** A saved workflow's canvas fills its page card; the playground's stays framed. */
const bleedOf = (saved: boolean) =>
  saved
    ? { page: styles.pageBleed, stage: styles.stageBleed }
    : { page: null, stage: null };

/** Puts the cursor where "Or ask Grasp" types: a saved workflow's page's one chat, beside the canvas, or the canvas's composer. */
const focusAsk = (saved: boolean, composer: HTMLElement | null): void => {
  const box = saved
    ? document.querySelector<HTMLElement>(
        '[data-slot="app-shell-panels"] [role="textbox"]'
      )
    : composer?.querySelector<HTMLElement>("[contenteditable], textarea");
  box?.focus();
};

/**
 * Run in the toolbar: a saved workflow's own, real one, where no sample
 * plays on its board (`handlePlay` does nothing); the sample run anywhere else.
 */
const ownRun = (
  document: string | undefined,
  runControl: ReactNode
): Pick<Tools, "runControl"> =>
  document === undefined ? {} : { runControl: runControl ?? null };

export const BuildCanvas = ({
  initial,
  steps,
  source: document,
  run: runControl,
}: {
  /** A saved workflow's Run, in the toolbar's place of the sample run. */
  run?: ReactNode;
  /** A saved workflow's board, drawn from its draft; unset, the board this browser kept. */
  initial?: Board;
  /** The step behind each card of a saved workflow. */
  steps?: Map<string, DocumentStep>;
  /** A saved workflow's document, for the code view. */
  source?: string;
}) => {
  const { t } = useLingui();
  const saved = document !== undefined;
  const bleed = bleedOf(saved);
  const offers = useOffers();
  const history = useHistory(initial);
  const { board, commit } = history;
  const [choice, setChoice] = useState<Choice>(null);
  const [mode, setMode] = useState("select");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState<[number, number]>(() => centredOn(initial));
  const [threads, setThreads] = useState<CommentThread[]>([]);
  const [openThread, setOpenThread] = useState<string | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [carry, setCarry] = useState<Carry | null>(null);
  const [hold, setHold] = useState<Hold | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [hovered, setHovered] = useState<string | null>(null);
  const [askedAt, setAskedAt] = useState<Asked | null>(null);
  // A loose card or a step from the panel carried over the slot, which will take it.
  const [catching, setCatching] = useState(false);
  const [chat, setChat] = useState(false);
  const { drawing, flaws: treeFlaws } = treeOf(board);
  const flaws = flawsShown(saved, treeFlaws);
  const { script, clock, run, eye, following } = useRunView(board, zoom, pan);
  const world = useRef<HTMLDivElement | null>(null);
  const press = useRef<Press | null>(null);
  const grab = useRef<[number, number] | null>(null);
  const [composer, setComposer] = useState<HTMLElement | null>(null);
  const [shelf, setShelf] = useState<HTMLElement | null>(null);
  useFlip(shelf);

  const view = (offer: string): StageStep =>
    offers.get(offer) ?? { id: offer, title: offer, subtitle: "" };
  const words = useCardWords(drawing, board, view);
  const { noteOf } = words;
  const viewOf = titledBy(words.viewOf, steps);
  // What is drawn: the board with a carried card where the pointer holds it.
  const shown = shownOf(board, hold);
  const drawn = drawnOf(shown);
  const rooms = roomsOf(shown);
  const bottom = Math.max(...shown.cards.map((card) => card.y + CARD_H));
  const tail = tailOf(board);

  const inWorld = (x: number, y: number): Point => {
    const box = world.current?.getBoundingClientRect();
    if (box === undefined) {
      return [x, y];
    }
    return [(x - box.left) / zoom, (y - box.top) / zoom];
  };

  /** The view panned up when `foot` (a place on the board) would sit under the island. */
  const keepAbove = (foot: number) => {
    const box = world.current?.getBoundingClientRect();
    const stage = world.current?.parentElement?.getBoundingClientRect();
    if (box === undefined || stage === undefined) {
      return;
    }
    const over = box.top + foot * zoom - (stage.bottom - ISLAND_ROOM);
    if (over > 0) {
      setPan(([px, py]) => [px, py - over]);
    }
  };

  /** The view zoomed out so a board whose foot is at `foot` stands above the island. */
  const fitTo = (foot: number) => {
    const stage = world.current?.parentElement?.getBoundingClientRect();
    const placed = world.current?.getBoundingClientRect();
    // The board starts below the stage's top by the world's own offset,
    // which the pan does not include.
    const room =
      stage === undefined || placed === undefined
        ? undefined
        : stage.bottom - ISLAND_ROOM - (placed.top - pan[1]);
    // The board's whole width counts too: an If's lanes stand side by side.
    const left = Math.min(...board.cards.map((card) => card.x)) - CARD_W / 2;
    const right = Math.max(...board.cards.map((card) => card.x)) + CARD_W / 2;
    const wide =
      stage === undefined
        ? 1
        : (stage.width - FIT_MARGIN) / Math.max(1, right - left);
    const tall = room === undefined ? 1 : room / Math.max(1, foot);
    const fit = Math.max(0.4, Math.floor(Math.min(1, tall, wide) * 20) / 20);
    setZoom(fit);
    setPan([-((left + right) / 2 - AXIS_X) * fit, 0]);
  };

  /** A new card of `offer` at `[x, y]`, joined from `from` when a way asked for it. */
  const add = (offer: string, x: number, y: number, from: Asked | null) => {
    if (triggerOffers.has(offer)) {
      commit(setTrigger(board, offer));
      return;
    }
    const [next, card] = addCard(board, offer, snapped(x), snapped(y));
    const source = from === null ? undefined : cardOf(next, from.from);
    commit(
      from === null || source === undefined
        ? next
        : join(
            next,
            from.from,
            from.out,
            from.side,
            card.id,
            facing(source, card)
          )
    );
    setChoice({ card: card.id });
    keepAbove(card.y + CARD_H);
  };

  const tools: Tools = {
    mode,
    setMode,
    zoom,
    zoomBy: (step) => {
      setZoom((now) =>
        Math.min(1.5, Math.max(MIN_ZOOM, Math.round((now + step) * 10) / 10))
      );
    },
    handleFit: () => {
      fitTo(bottom);
    },
    run,
    ...ownRun(document, runControl),
    handlePlay: () => {
      if (saved) {
        return;
      }
      // A run ends on the whole board above the island, where its summary
      // has room, so it sets out from there too.
      fitTo(bottom);
      clock.start();
    },
    handleStop: () => {
      clock.stop();
    },
    progress:
      clock.time === null
        ? 0
        : Math.min(100, (clock.time / Math.max(1, script.end)) * 100),
    readOnly: false,
    paletteOpen,
    handleTogglePalette: () => {
      setPaletteOpen((now) => !now);
    },
    handleLayout: () => {
      const tidied = tidy(board);
      commit(tidied);
      fitTo(Math.max(...tidied.cards.map((card) => card.y + CARD_H)));
    },
  };
  useKeys(true, tools);
  /** The chosen card or line, deleted. */
  const remove = () => {
    if (choice === null) {
      return;
    }
    commit(
      "card" in choice
        ? removeCard(board, choice.card)
        : removeLink(board, choice.line)
    );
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

  const handleMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const [x, y] = inWorld(event.clientX, event.clientY);
    const pressed = press.current;
    if (
      pressed !== null &&
      hold === null &&
      Math.hypot(event.clientX - pressed.x, event.clientY - pressed.y) > SLOP
    ) {
      const card = cardOf(board, pressed.id);
      if (card !== undefined) {
        const [px, py] = inWorld(pressed.x, pressed.y);
        setHold({ id: card.id, dx: px - card.x, dy: py - card.y, at: [x, y] });
      }
      press.current = null;
      return;
    }
    if (hold !== null) {
      setHold({ ...hold, at: [x, y] });
      setCatching(flaws.get(hold.id) === "loose" && overSlot(board, x, y));
      return;
    }
    if (carry !== null) {
      setCarry({ ...carry, x: event.clientX, y: event.clientY });
      setCatching(overSlot(board, x, y));
      return;
    }
    if (draft !== null) {
      setDraft({
        ...draft,
        at: [x, y],
        snap: snapFor(board, draft.from, x, y),
      });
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
    setCatching(false);
    if (hold !== null) {
      // A loose card let go over the slot takes its place; any other stays where it is let go.
      if (catching) {
        commit(seat(board, hold.id));
      } else if (shown !== board) {
        commit(shown);
      }
      setHold(null);
      return;
    }
    if (carry !== null) {
      const overPanel =
        event.target instanceof Element &&
        event.target.closest("[data-build-palette]") !== null;
      const [x, y] = inWorld(event.clientX, event.clientY);
      if (catching && !triggerOffers.has(carry.step.id)) {
        // Let go over the slot: the step takes its place, joined on.
        const [next, card] = addCard(board, carry.step.id, x, y);
        commit(seat(next, card.id));
        setChoice({ card: card.id });
      } else if (!overPanel) {
        // Let go on the canvas, joined to nothing.
        add(carry.step.id, x, y - CARD_H / 2, null);
      }
      setCarry(null);
      return;
    }
    if (draft !== null) {
      const [x, y] = draft.at;
      if (draft.snap === null) {
        // Let go on the open canvas: the panel offers the step to put there.
        setAskedAt({
          from: draft.from,
          out: draft.out,
          side: draft.side,
          x,
          y,
        });
        setPaletteOpen(true);
      } else {
        commit(
          join(
            board,
            draft.from,
            draft.out,
            draft.side,
            draft.snap.card,
            draft.snap.side
          )
        );
      }
      setDraft(null);
    }
  };

  const handleDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || mode === "comment") {
      return;
    }
    const swap = event.target.closest<HTMLElement>("[data-build-swap]");
    if (swap !== null && mode === "select") {
      commit(swapWay(board, swap.dataset.buildSwap ?? ""));
      return;
    }
    const grip = event.target.closest<HTMLElement>("[data-build-grip]");
    if (grip !== null && mode === "select") {
      const next = draftFrom(board, grip.dataset.buildGrip ?? "");
      if (next !== null) {
        event.currentTarget.setPointerCapture(event.pointerId);
        setDraft(next);
      }
      return;
    }
    const card = event.target.closest<HTMLElement>("[data-build-card]");
    if (card !== null && mode === "select") {
      const id = card.dataset.buildCard ?? "";
      setChoice({ card: id });
      // A chosen step's settings need the room the Steps panel takes.
      setPaletteOpen(false);
      press.current = { id, x: event.clientX, y: event.clientY };
      event.currentTarget.setPointerCapture(event.pointerId);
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

  /** Where a pressed step goes: where a line asked, under the flow's end, or under everything. */
  const pressedAt = (): [number, number, Asked | null] => {
    if (askedAt !== null) {
      return [askedAt.x, askedAt.y, askedAt];
    }
    if (tail !== null) {
      const { x } = tail.card;
      const y = tail.card.y + CARD_H + GAP;
      return [
        x,
        y,
        { from: tail.card.id, out: tail.out, side: "bottom", x, y },
      ];
    }
    return [AXIS_X, bottom + GAP, null];
  };

  const showPalette = paletteOpen;
  const paletteActs: PaletteProps = {
    handleClose: () => {
      setPaletteOpen(false);
      setAskedAt(null);
    },
    handleCarry: (next) => {
      setCarry(next);
    },
    handleAdd: (step) => {
      const [x, y, from] = pressedAt();
      add(step.id, x, y, from);
      setAskedAt(null);
    },
    handleAsk: () => {
      focusAsk(saved, composer);
    },
  };

  const { chosenLine, chosenCard } = chosenOf(choice);
  const settingsFor =
    hold === null && chosenCard !== null
      ? cardOf(board, chosenCard)
      : undefined;
  const snapping = snappingOf(draft);
  const slot = shownSlot(board, hold !== null);
  return (
    <div {...stylex.props(styles.page, bleed.page)}>
      <div
        data-build-stage=""
        onPointerDown={handleDown}
        onPointerMove={handleMove}
        onPointerUp={handleUp}
        {...stylex.props(
          styles.stage,
          bleed.stage,
          flowOf("reference"),
          mode === "pan" && styles.panning,
          mode === "comment" && styles.commenting
        )}
      >
        <div
          ref={world}
          {...stylex.props(
            styles.world,
            place.world(zoom, eye[0], eye[1], Math.max(bottom + 400, 1600)),
            place.aside(showPalette),
            following && styles.worldFollowing
          )}
        >
          <Lines
            board={shown}
            chosen={chosenLine}
            draft={draft}
            drawn={drawn}
            faded={fadedOf(shown.links, script, clock.time)}
          />
          {clock.time === null ? null : (
            <RunLayer drawn={drawn} script={script} time={clock.time} />
          )}
          <WayNames drawn={drawn} />
          {slot === null ? null : (
            <button
              data-build-slot="tail"
              onClick={() => {
                setAskedAt(null);
                setPaletteOpen(true);
              }}
              type="button"
              {...stylex.props(
                styles.slot,
                styles.slotButton,
                catching && styles.slotCatching,
                place.box(CARD_W, CARD_H),
                place.at(slot.x, slot.y)
              )}
            >
              <span {...stylex.props(styles.slotLine)}>
                <Icon icon={PlusIcon} />
                {t`Add a step`}
              </span>
            </button>
          )}
          {shown.cards.map((card) => (
            <Card
              card={card}
              carried={hold?.id === card.id}
              chosen={chosenCard === card.id}
              flaw={flaws.get(card.id)}
              key={card.id}
              runState={
                clock.time === null ? null : cardAt(script, card.id, clock.time)
              }
              note={noteOf(card)}
              onHover={setHovered}
              room={rooms.get(card.id) ?? CARD_W / 2}
              step={viewOf(card)}
            />
          ))}
          {settingsFor === undefined ? null : (
            <Settings
              card={settingsFor}
              cards={board.cards}
              onFails={(fails) => {
                commit(setFails(board, settingsFor.id, fails));
              }}
              onWait={(wait) => {
                commit(
                  changeCard(board, settingsFor.id, (card) => ({
                    ...card,
                    wait,
                  }))
                );
              }}
            />
          )}
          <Ends
            ends={endsOf(shown, draft === null ? hovered : "*")}
            hovered={draft === null ? hovered : null}
            kind="port"
            snapping={snapping === null ? null : `${snapping}:0`}
          />
          {hold === null && draft === null ? (
            <Grips board={shown} onHover={setHovered} />
          ) : null}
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
        {run === "done" ? <RunSummary script={script} /> : null}
        <Corner
          beside={showPalette}
          drawing={drawing}
          history={history}
          onFresh={() => {
            commit(freshBoard());
            setChoice(null);
          }}
          onTidy={tools.handleLayout}
          source={document}
        />
        <CommentsCorner onOpen={setOpenThread} threads={threads} />
        {settingsFor === undefined ? null : (
          <StepPanel
            card={settingsFor}
            step={stepOf(steps, settingsFor)}
            onClose={() => {
              setChoice(null);
            }}
          />
        )}
        {showPalette ? (
          <div data-build-palette="" {...stylex.props(styles.palette)}>
            <NodesPanel palette={paletteActs} real={saved} />
          </div>
        ) : null}
        <Chrome
          // A saved workflow's page has its one chat beside the canvas.
          ask={!saved}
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
