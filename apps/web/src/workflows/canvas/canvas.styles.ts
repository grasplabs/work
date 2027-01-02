import { ghostVars } from "@grasp-os/ui/components/button.stylex";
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
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

import { canvasBar } from "../../frame/canvas-bar.stylex.ts";
import { corners } from "../corners.stylex.ts";
import { canvasDock, canvasVars, dockMarker } from "./canvas-dock.stylex.ts";

// How a workflow's canvas looks (workflow-canvas.tsx): one set of styles, as
// its cards, lines and controls share most of them.

const REDUCED = media.reducedMotion;
const FORCED = media.forcedColors;
/** The page's card too narrow for its way back, a word and its actions on one line (frame/item-shell.tsx). */
const NARROW = "@container bar (width < 48rem)";
/** The canvas's foot too narrow for the zoom's figure beside its buttons, Undo and Redo: a small phone's. */
const NARROW_FOOT = "@container canvas-foot (width < 20rem)";
/** Nothing here points without pressing: what shows on hover shows at rest. */
const TOUCH = "@media (hover: none)";
const COARSE = "@media (pointer: coarse)";

/** A step's panel or a tool's window is open on the canvas (canvas-dock.stylex.ts). */
const DOCK_OPEN = ":not(:empty)";
/** A picker of a step to add is open on the canvas (action-picker.tsx's `data-step-picker`). */
const PICKING = ":has([data-step-picker][aria-expanded='true'])";

// Opaque, each: where lines meet, they read as one.
/** The flow, its lines, ports and what adds a step to it: Grasp's green, one line from the start to the End. */
const FLOW = colors.mintDeep;
/** The same where nothing goes now: a way with no steps, or one a test's run didn't take. */
const FLOW_QUIET = `color-mix(in oklab, ${colors.pine} 66%, ${colors.muted})`;
/** The same where a test's run is proven not to have gone: grey, no part of the flow. */
const FLOW_SKIPPED = `color-mix(in oklab, ${colors.foreground} 40%, ${colors.muted})`;
/** A block's ground: a shade under the canvas's, so the cards on it stand out without a shadow. */
const WELL = `light-dark(color-mix(in oklab, ${colors.muted} 96%, ${colors.foreground}), color-mix(in oklab, ${colors.muted} 50%, ${colors.background}))`;
/** The edge of what can be pressed, pointed at. */
const EDGE_HOVER = `color-mix(in oklab, ${colors.foreground} 30%, ${colors.border})`;

/** The corner of what stands in a block, round the block's own middle: its radius less the gap round its cards (canvas-layout.ts `STAGE_PAD`). */
const IN_BLOCK = corners.card;
/** What is open on the canvas: a ring of the deeper mint. */
const CHOSEN = `color-mix(in oklab, ${colors.mintDeep} 70%, ${colors.card})`;

export const styles = stylex.create({
  // Full-bleed dotted canvas frame; the open step's panel or a tool's window
  // floats over it (`dock`) rather than splitting it into a separate column.
  canvas: {
    containerType: "inline-size",
    containerName: "workflow-canvas",
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: "24rem",
    overscrollBehavior: "none",
    [canvasVars.notice]: { default: "flex", [PICKING]: "none" },
  },
  // The frame: it clips the drawing and takes the gestures, on the ground of
  // every builder (frame/blueprint-canvas.tsx), edge to edge in the page's
  // card. The dots live on their own GPU-translated layer (`dots`).
  frame: {
    position: "relative",
    gridArea: "1 / 1",
    minWidth: 0,
    minHeight: 0,
    overflow: "clip",
    backgroundColor: colors.muted,
    overscrollBehavior: "none",
    touchAction: "none",
    userSelect: "none",
  },
  // Bled past the frame so `translate3d(x % step, y % step, 0)` pans the dot
  // grid on the compositor with zero CPU repaint per wheel event (canvas-behaviour.ts `DOTS_BLEED`).
  dots: {
    position: "absolute",
    inset: -40,
    pointerEvents: "none",
    backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${colors.foreground} 11%, transparent) 0.8px, transparent 1.1px)`,
    willChange: "transform",
  },
  // What the browser scrolls for find in page and focus (the viewport's
  // `bindFindable`): it fills the frame, passes presses on empty ground
  // through to it, and shows no bars.
  pane: {
    position: "absolute",
    inset: 0,
    overflow: "scroll",
    scrollbarWidth: "none",
    overscrollBehavior: "none",
    touchAction: "none",
    pointerEvents: "none",
  },
  world: {
    position: "absolute",
    top: 0,
    left: 0,
    pointerEvents: "auto",
    willChange: "transform",
  },
  // The steps as a list for a screen reader: no room and no marks of its own.
  list: { margin: 0, padding: 0, listStyle: "none" },
  // Placed by the layout, in canvas units.
  placed: { position: "absolute", boxSizing: "border-box" },
  // A button as wide as the cards over it, and as round.
  fill: {
    "--damsko-radius-full": IN_BLOCK,
    [ghostVars.ink]: FLOW,
    width: "100%",
    height: "100%",
  },
  // A block: a well in the ground, its header over its cards. Its shade alone
  // sets it off: only its cards have an edge.
  stage: {
    zIndex: 0,
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: "solid",
    borderColor: { default: null, [FORCED]: "CanvasText" },
    borderRadius: corners.panel,
    cornerShape: radius.shape,
    backgroundColor: WELL,
  },
  stageHead: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    // The layout's own (canvas-layout.ts `STAGE_HEAD`).
    height: 36,
    paddingInline: space["4"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    whiteSpace: "nowrap",
  },
  stageName: {
    flexShrink: 0,
    maxWidth: "60%",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // The step whose way it is, after the way's own name.
  stageOf: {
    minWidth: 0,
    overflow: "hidden",
    fontWeight: font.weightNormal,
    color: colors.mutedForeground,
    textOverflow: "ellipsis",
  },
  lines: {
    position: "absolute",
    top: 0,
    left: 0,
    zIndex: 2,
    width: 1,
    height: 1,
    overflow: "visible",
    pointerEvents: "none",
  },
  line: {
    fill: "none",
    stroke: { default: FLOW, [FORCED]: "CanvasText" },
    strokeWidth: 1.75,
    transitionProperty: {
      default: "opacity, stroke",
      [REDUCED]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // From a way with no steps: quieter.
  lineBypass: { stroke: { default: FLOW_QUIET, [FORCED]: "CanvasText" } },
  // The way a test's run went: by far the heaviest, heavier than one pointed at.
  lineLit: {
    stroke: { default: FLOW, [FORCED]: "Highlight" },
    strokeWidth: 3.5,
  },
  // Where it is proven not to have gone: grey, and thinner.
  lineSkipped: {
    stroke: { default: FLOW_SKIPPED, [FORCED]: "GrayText" },
    strokeWidth: 1.25,
  },
  // Pointed at, or joining the card that is: heavier, in its own tone.
  lineJoins: { strokeWidth: 2.5 },
  lineDim: { opacity: 0.55 },
  arrow: {
    fill: { default: FLOW, [FORCED]: "CanvasText" },
    stroke: { default: FLOW, [FORCED]: "CanvasText" },
    strokeWidth: 1.5,
    strokeLinejoin: "round",
  },
  arrowBypass: {
    fill: { default: FLOW_QUIET, [FORCED]: "CanvasText" },
    stroke: { default: FLOW_QUIET, [FORCED]: "CanvasText" },
  },
  arrowSkipped: {
    fill: { default: FLOW_SKIPPED, [FORCED]: "GrayText" },
    stroke: { default: FLOW_SKIPPED, [FORCED]: "GrayText" },
  },
  arrowLit: {
    fill: { default: FLOW, [FORCED]: "Highlight" },
    stroke: { default: FLOW, [FORCED]: "Highlight" },
  },
  // What a pointer takes on a line: wide, unseen.
  hit: {
    fill: "none",
    stroke: "transparent",
    strokeWidth: 16,
    pointerEvents: "stroke",
    cursor: "pointer",
  },
  // Where a line leaves a block: a dot on its edge, in the flow's tone.
  port: {
    position: "absolute",
    zIndex: 3,
    width: 7,
    height: 7,
    translate: "-50% -50%",
    borderRadius: radius.circle,
    backgroundColor: { default: FLOW, [FORCED]: "CanvasText" },
    pointerEvents: "none",
  },
  portBypass: {
    backgroundColor: { default: FLOW_QUIET, [FORCED]: "CanvasText" },
  },
  portSkipped: {
    backgroundColor: { default: FLOW_SKIPPED, [FORCED]: "GrayText" },
  },
  // A card on its block: what starts it, a step, the End. One hairline is its
  // whole edge.
  card: {
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    margin: 0,
    paddingInlineStart: 9,
    paddingInlineEnd: space["3"],
    paddingBlock: 0,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.border, [FORCED]: "CanvasText" },
    borderRadius: IN_BLOCK,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    color: colors.foreground,
    font: "inherit",
    textAlign: "start",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: 1,
    transitionProperty: {
      default: "background-color, border-color, box-shadow, opacity",
      [REDUCED]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  cardPressable: {
    cursor: "pointer",
    borderColor: {
      default: colors.border,
      ":hover": EDGE_HOVER,
      [FORCED]: "CanvasText",
    },
  },
  // While its builders edit: room for its grip, and for its menu at its end.
  cardEditing: { paddingInlineStart: 15, paddingInlineEnd: 38 },
  // Opened: a ring of evergreen round it.
  cardChosen: {
    borderColor: { default: CHOSEN, [FORCED]: "Highlight" },
    boxShadow: `0 0 0 1px ${CHOSEN}`,
  },
  cardFailed: { borderColor: colors.destructive },
  cardWaiting: { borderColor: colors.warning },
  // A test's run reached it, or is proven to have gone another way.
  cardReached: { borderColor: { default: CHOSEN, [FORCED]: "Highlight" } },
  cardSkipped: {
    backgroundColor: `color-mix(in oklab, ${colors.muted} 70%, ${colors.card})`,
    color: colors.mutedForeground,
  },
  cardCarried: { opacity: 0.5 },
  // A step is carried that can't go beside it: quiet, so the list it moves in stands out.
  cardOutOfReach: { opacity: 0.35 },
  // Where one carried goes: a line in the gap on that side of the card.
  dropLine: {
    position: "absolute",
    insetInline: space["2"],
    height: 2,
    borderRadius: radius.full,
    backgroundColor: { default: colors.mintDeep, [FORCED]: "Highlight" },
    pointerEvents: "none",
  },
  // A branching step's own row, on the card that holds its ways too.
  cardHead: {
    borderColor: "transparent",
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in oklab, ${colors.muted} 60%, transparent)`,
    },
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  // Six dots mark a card its builders can drag.
  grip: {
    position: "absolute",
    insetInlineStart: 4,
    insetBlockStart: "50%",
    width: 6,
    height: 10,
    translate: "0 -50%",
    backgroundImage: `radial-gradient(circle, ${colors.mutedForeground} 0 1px, transparent 1.25px)`,
    backgroundSize: "3px 3.5px",
    opacity: { default: 0.45, [FORCED]: 1 },
  },
  words: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    flexGrow: 1,
    minWidth: 0,
  },
  title: {
    maxWidth: "100%",
    overflow: "hidden",
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // On two lines at most, where nothing stands under it.
  titleTall: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflowWrap: "anywhere",
    whiteSpace: "normal",
  },
  subtitle: {
    maxWidth: "100%",
    overflow: "hidden",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // Two lines at most, on a card with room for them.
  subtitleTall: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    whiteSpace: "normal",
  },
  guard: { display: "inline-flex", marginBlockStart: space["1"] },
  // A way's row on its step's card: its name under the step's own, and its
  // line on to its port.
  way: {
    zIndex: 2,
    display: "flex",
    alignItems: "center",
    pointerEvents: "none",
  },
  wayFrom: (words: number) => ({ paddingInlineStart: words }),
  // Plain words. Its box, for a pointer and its hover, reaches past them.
  wayName: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "75%",
    height: 24,
    margin: 0,
    marginInline: -6,
    paddingBlock: 0,
    paddingInline: 6,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    font: "inherit",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    whiteSpace: "nowrap",
  },
  // A path of a choice, or a branch's Yes: a control on its step's card, set in from the line
  // that joins it to its step's mark. It stands 8px inside its card, so its
  // corner is the card's less that room (`corners`).
  path: {
    // Where its words start, inside its 1px border (canvas-layout.ts
    // `PATH_WORDS`): Otherwise's start there too.
    paddingInlineStart: 18,
    paddingInlineEnd: 8,
    borderRadius: corners.field,
  },
  pathGrip: { insetInlineStart: 6 },
  pathName: { fontSize: font.textXs, lineHeight: font.textXsLine },
  // A path no run takes.
  pathCovered: { color: colors.warning },
  // A rule on two lines, neither a lone word.
  pathRule: { textWrap: "balance" },
  pathGo: {
    display: "grid",
    flexShrink: 0,
    [iconVars.size]: "14px",
    color: colors.mutedForeground,
  },
  // With a menu over it, wider than it is: its words end clear of the ring of that too.
  pathGoUnder: { marginInlineStart: 10 },
  // Where its grip stands: its rule keeps all of its room.
  pathTick: {
    position: "absolute",
    insetInlineStart: 2,
    insetBlock: 0,
    display: "grid",
    placeItems: "center",
    [iconVars.size]: "14px",
    color: { default: colors.mintDeep, [FORCED]: "CanvasText" },
  },
  // Its menu stands over its chevron: where nothing points, only on the path
  // that is open, as a press on any other opens that.
  pathMenu: {
    backgroundColor: colors.card,
    borderRadius: radius.md,
    opacity: { default: 0, ":focus-within": 1, ":hover": 1 },
    pointerEvents: { default: "auto", [TOUCH]: "none" },
  },
  pathMenuOpen: { pointerEvents: "auto" },
  // From a branch's mark down to each of its paths, under their controls.
  tree: { zIndex: 1 },
  treeLine: {
    fill: "none",
    stroke: { default: colors.border, [FORCED]: "CanvasText" },
    strokeWidth: 1.5,
  },
  treeTaken: { stroke: { default: FLOW, [FORCED]: "CanvasText" } },
  pathLead: { marginInlineStart: 0, minWidth: 0 },
  // A way with steps: pressing it goes to them.
  wayLeads: {
    cursor: "pointer",
    pointerEvents: "auto",
    backgroundColor: { default: "transparent", ":hover": colors.muted },
  },
  wayEmpty: { color: colors.mutedForeground },
  // The way a test's run took, said in its step's description too.
  wayTaken: { position: "relative", color: colors.foreground },
  // Its tick, before its name, which stays put.
  wayTick: {
    position: "absolute",
    insetInlineStart: -16,
    insetBlockStart: "50%",
    display: "grid",
    placeItems: "center",
    width: 14,
    height: 14,
    translate: "0 -50%",
    [iconVars.size]: "14px",
    color: { default: colors.mintDeep, [FORCED]: "CanvasText" },
  },
  // Where a loop's steps end.
  loop: {
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: space["1"],
    paddingInline: space["2"],
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: "solid",
    borderColor: { default: null, [FORCED]: "CanvasText" },
    borderRadius: radius.full,
    backgroundColor: WELL,
    [iconVars.size]: "14px",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  cutName: { overflow: "hidden", textOverflow: "ellipsis" },
  // How a finishing step's test went, and that it finishes the run.
  testedEnd: { display: "flex", alignItems: "center", gap: space["1"] },
  // Drawn as the line it runs on into is, so the two read as one.
  lead: {
    display: "block",
    flexGrow: 1,
    width: 0,
    minWidth: space["4"],
    height: 4,
    marginInlineStart: space["2"],
  },
  // What floats over the canvas's top, in the middle of what is clear of an
  // open right overlay: what is happening to the draft.
  top: {
    position: "absolute",
    zIndex: 5,
    insetBlockStart: space["4"],
    insetInlineStart: space["4"],
    insetInlineEnd: {
      default: space["4"],
      [canvasDock.docked]: {
        default: space["4"],
        [stylex.when.siblingBefore(DOCK_OPEN, dockMarker)]: canvasDock.clear,
      },
    },
    display: "flex",
    justifyContent: "center",
    pointerEvents: "none",
  },
  // What is happening to the draft: gone while it says nothing, and while
  // the picker of a step to add is open over it (action-picker.tsx).
  notice: {
    display: {
      default: canvasVars.notice,
      ":empty": "none",
    },
    minWidth: 0,
    pointerEvents: "auto",
  },
  // Its tools, on one bar in the middle of its foot, clear of an open right
  // overlay.
  foot: {
    position: "absolute",
    zIndex: 5,
    insetInlineStart: space["4"],
    insetInlineEnd: {
      default: space["4"],
      [canvasDock.docked]: {
        default: space["4"],
        [stylex.when.siblingBefore(DOCK_OPEN, dockMarker)]: canvasDock.clear,
      },
    },
    insetBlockEnd: space["4"],
    containerType: "inline-size",
    containerName: "canvas-foot",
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
    // A capsule round its round buttons (frame/canvas-bar.tsx's `floating`).
    borderRadius: radius.full,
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
  // Between Undo and Redo, Find a step and the zoom, the bar's gap round it.
  divider: { alignSelf: "center", height: space["5"] },
  // What it holds stands on the bar as the bar's own.
  whileCropped: {
    display: { default: "flex", ":is([hidden])": "none" },
    alignItems: "center",
    gap: space["1"],
  },
  zoom: {
    display: { default: null, [NARROW_FOOT]: "none" },
    alignSelf: "center",
    minWidth: space["12"],
    textAlign: "center",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
  },
  // The way on past an edge of the frame.
  beyond: {
    position: "absolute",
    zIndex: 4,
    display: { default: "grid", ":is([hidden])": "none" },
    placeItems: "center",
    boxSizing: "border-box",
    width: size.controlDefault,
    height: size.controlDefault,
    margin: "auto",
    padding: 0,
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: "solid",
    borderColor: "currentColor",
    borderRadius: radius.circle,
    [iconVars.size]: size.iconSm,
    backgroundColor: {
      default: colors.card,
      ":hover": `color-mix(in oklab, ${colors.muted} 70%, ${colors.card})`,
    },
    boxShadow: shadow.lg,
    color: colors.foreground,
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: 2,
  },
  // The way the drawing reads, in a word too where little of it shows.
  beyondNamed: {
    gridAutoFlow: "column",
    columnGap: space["1"],
    width: { default: size.controlDefault, [NARROW]: "auto" },
    paddingInline: { default: 0, [NARROW]: space["3"] },
    borderRadius: { default: radius.circle, [NARROW]: radius.full },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
  },
  beyondName: { display: { default: "none", [NARROW]: "inline" } },
  // Where the open step's panel, or a tool's window, floats over the canvas:
  // on a wide canvas (`canvasDock.docked`) a card floating a little in from
  // the top, right and bottom edges over the full-bleed dotted ground; on a
  // narrow canvas a sheet over its foot, clear of a phone's home bar, as
  // tall as what it holds up to `sheetMost`. Nothing in it: no room kept.
  // What it holds scrolls inside it (panel-frame.tsx).
  dock: {
    position: "absolute",
    zIndex: 20,
    insetInlineStart: {
      default: canvasDock.sheetRoom,
      [canvasDock.docked]: "auto",
    },
    insetInlineEnd: {
      default: canvasDock.sheetRoom,
      [canvasDock.docked]: canvasDock.room,
    },
    insetBlockStart: { default: "auto", [canvasDock.docked]: canvasDock.room },
    insetBlockEnd: {
      default: `max(${canvasDock.sheetRoom}, env(safe-area-inset-bottom))`,
      [canvasDock.docked]: canvasDock.room,
    },
    boxSizing: "border-box",
    width: { default: "auto", [canvasDock.docked]: canvasDock.width },
    maxHeight: { default: canvasDock.sheetMost, [canvasDock.docked]: "none" },
    minHeight: 0,
    display: { default: "flex", ":empty": "none" },
    flexDirection: "column",
  },
  // Under the page's own bar, where that floats over the canvas's top.
  dockUnder: {
    insetBlockStart: {
      default: "auto",
      [canvasDock.docked]: {
        default: canvasBar.under,
        [media.maxLg]: canvasBar.underNarrow,
      },
    },
  },
  // The open step's panel in it, its whole height where it docks.
  stepPanel: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
    minHeight: 0,
    borderRadius: corners.panel,
    userSelect: "text",
    // Its ring, for the panel in it that takes focus as it opens (`panelIn`).
    outline: {
      default: "none",
      ":has(> :focus-visible)": `${size.ringWidth} solid ${colors.ring}`,
    },
  },
  // A round `+`: on a way's port, a line, or the gap between two cards.
  add: {
    zIndex: 6,
    display: "grid",
    placeItems: "center",
    boxSizing: "border-box",
    flexShrink: 0,
    width: 24,
    height: 24,
    margin: 0,
    padding: 0,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: FLOW, [FORCED]: "CanvasText" },
    borderRadius: radius.circle,
    [iconVars.size]: "14px",
    backgroundColor: {
      default: colors.card,
      ":hover": FLOW,
      ":is(button:hover > *)": FLOW,
    },
    // A finger's room round it, short of the way above and below.
    "::before": {
      content: { default: null, [COARSE]: '""' },
      position: "absolute",
      insetInline: -10,
      insetBlock: -4,
    },
    color: {
      default: FLOW,
      ":hover": colors.card,
      ":is(button:hover > *)": colors.card,
      [FORCED]: "CanvasText",
    },
    cursor: { default: "pointer", ":disabled": "default" },
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: 2,
    transitionProperty: {
      default: "opacity, scale, background-color, color",
      [REDUCED]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // On a way a test's run didn't take: grey as its line is, until pointed at.
  addPassedBy: {
    borderColor: {
      default: colors.mutedForeground,
      ":hover": FLOW,
      [FORCED]: "CanvasText",
    },
    color: {
      default: colors.mutedForeground,
      ":hover": colors.card,
      [FORCED]: "CanvasText",
    },
  },
  // Its middle where the layout places it.
  centred: { translate: "-50% -50%" },
  // Shown only while its place is pointed at, or it has focus.
  onPoint: {
    opacity: { default: 0, ":hover": 1, ":focus-visible": 1 },
    scale: { default: 0.8, ":hover": 1, ":focus-visible": 1 },
  },
  shown: { opacity: 1, scale: 1 },
  // The gap between two cards: its `+` and a line through it, shown while
  // pointed at or focused.
  gap: {
    zIndex: 4,
    display: "grid",
    // No taller than the gap: grown to its `+`, it would set that under the line.
    gridTemplateRows: "100%",
    placeItems: "center",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    cursor: "pointer",
    opacity: { default: 0, ":hover": 1, ":focus-visible": 1 },
    borderRadius: radius.sm,
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    transitionProperty: { default: "opacity", [REDUCED]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  gapLine: {
    position: "absolute",
    insetInline: space["2"],
    insetBlockStart: "50%",
    height: 1.5,
    translate: "0 -50%",
    borderRadius: radius.full,
    backgroundColor: { default: FLOW, [FORCED]: "CanvasText" },
  },
  // On the line between what starts it and its End, clear of both.
  first: { width: "max-content", maxWidth: 200 },
  // Over the drawing, a control filling it.
  control: { zIndex: 4, display: "flex" },
  // What a menu opens a list by: never seen, nor pressed by hand.
  unseen: { opacity: 0, pointerEvents: "none" },
  // Its row stays the card's but for its button.
  addPath: { alignItems: "center" },
  // A card's menu, at its end: shown while its card is pointed at, open or
  // focused, and always where nothing points.
  cardMenu: {
    opacity: {
      default: 0,
      ":focus-within": 1,
      ":hover": 1,
      [TOUCH]: 1,
    },
    transitionProperty: { default: "opacity", [REDUCED]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
});

// The layout's places come in as values: StyleX reads only its own file's constants.
export const place = stylex.create({
  down: (y: number) => ({ top: y }),
  at: (x: number, y: number) => ({ left: x, top: y }),
  size: (width: number, height: number) => ({ width, height }),
});
