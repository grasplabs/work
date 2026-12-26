import type {
  DiagramTask,
  TraceStep,
  WorkflowCandidateTrace,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import { ghostVars } from "@grasp-os/ui/components/button.stylex";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  CableIcon,
  CalendarIcon,
  CheckIcon,
  ChevronRightIcon,
  CopyIcon,
  EllipsisIcon,
  Icon,
  LinkIcon,
  MailIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  ScanIcon,
  SettingsIcon,
  SparklesIcon,
  TrashIcon,
  TriangleAlertIcon,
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
import { nothing } from "@grasp-os/ui/lib/utils";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { sourceOf } from "@ui-sdk/core";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import {
  createContext,
  use,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useId,
  useRef,
  useState,
} from "react";
import type {
  ComponentProps,
  KeyboardEvent,
  ReactNode,
  RefObject,
} from "react";

import { useAskInChat } from "../../chat/global-chat.tsx";
import { formatList } from "../../format.ts";
import { canvasBar } from "../../frame/canvas-bar.stylex.ts";
import type {
  ActionChoice,
  CallableMember,
  StepListAt,
} from "../workflow-edit.ts";
import { firstPathOf, scopePaths, topSteps } from "../workflow-edit.ts";
import { ActionPicker } from "./action-picker.tsx";
import type { LackOf } from "./action-picker.tsx";
import {
  canvasBehaviour,
  LEAST_OPEN,
  ROOM_BELOW,
  ROOM_SIDES,
} from "./canvas-behaviour.ts";
import type { CardPlace, Edge } from "./canvas-behaviour.ts";
import { createHover, useHovered } from "./canvas-hover.ts";
import type { HoverStore } from "./canvas-hover.ts";
import {
  END_ID,
  endsRun,
  layoutOf,
  PATH_IN,
  PATH_LEAD,
  ruleKey,
  stackedSaves,
  START_ID,
} from "./canvas-layout.ts";
import type {
  Box,
  CanvasLayout,
  InsertAt,
  LayoutOptions,
  PlacedAdd,
  PlacedBranch,
  PlacedCard,
  PlacedGap,
  PlacedGroup,
  PlacedInsert,
  PlacedLine,
  PlacedRule,
  PlacedStage,
} from "./canvas-layout.ts";
import { FindStep } from "./find-step.tsx";
import type { FoundStep } from "./find-step.tsx";
import {
  useKindWords,
  useStepHint,
  useStepLine,
  useWayWords,
} from "./kind-words.ts";
import { stepAppOf } from "./step-app.tsx";
import type { StepAppOf, StepCatalog } from "./step-app.tsx";
import { kindIconOf, Mark, toneOf } from "./step-mark.tsx";
import { isNamed, pathName, stepName } from "./step-words.ts";
import { testPathOf } from "./test-path.ts";
import type { TestPath } from "./test-path.ts";

export { END_ID, START_ID } from "./canvas-layout.ts";
export { kindIconOf, toneOf } from "./step-mark.tsx";
export type { StepTone } from "./step-mark.tsx";
export { stepName, stepTitle } from "./step-words.ts";

/**
 * What a builder does on the canvas: adds a step where a `+` was
 * pressed (`onInsert`), duplicates or deletes one from its card's menu.
 * While `locked` (the draft is being changed elsewhere, or saved), nothing
 * does but a move by hand.
 */
export interface CanvasEditing {
  locked: boolean;
  /** What the workflow may call, for the picker's connected apps. */
  members: readonly CallableMember[];
  /** What the workflow lacks for a step of a kind to pass: the picker says so. */
  lackOf: LackOf;
  onInsert: (at: InsertAt, choice: ActionChoice) => void;
  onDuplicate: (task: DiagramTask) => void;
  onDelete: (task: DiagramTask) => void;
  /** Moves a step to where another of its list is: there while `locked` too, where a move may wait its turn; none while no step may move. */
  onMove?: ((task: DiagramTask, beside: DiagramTask) => void) | undefined;
  /** Adds a path to step `id`, which goes by a rule: before the way none of its paths leads to. */
  onAddPath?: ((id: string) => void) | undefined;
  /** Moves a path of choice `id` from its place in order to another, each from 0. */
  onMovePath?: ((id: string, from: number, to: number) => void) | undefined;
  /** The test's run of the draft as it is drawn, whose way shows on it. */
  trace?: WorkflowCandidateTrace;
}

// A workflow's canvas, read left to right in blocks (canvas-layout.ts):
// what starts it on a block of its own; then its steps, a few to a block,
// each on a card: its kind's mark (or the logo of the app it acts
// in), its name, and under it what it does, in the step's own words where
// the reader may know them (`summaries`). Cards stay plain: the flow
// is one green line from the start to the End, and a step's small mark has
// the colour of the group it is added from (step-tones.styles.ts). A step that branches holds
// its ways on its card, a row each with a port on the block's edge, and one
// curve joins each port to the block it goes on to. It ends at the End, at
// the far right, which every way that goes on joins; a step that always
// stops the run says so, with no line on.
//
// It opens at full size, or a little under, on the dotted ground: where the drawing runs past
// the frame, an arrow on that edge goes on, and pressing a way or a line
// goes where it leads. The canvas's tools stand over its top left corner
// (undo and redo, for its builders), Find a step and its zoom in the middle
// of its foot and Run at the end.
// A step pressed opens its panel under its block where that hides nothing,
// else beside its card, no taller than what it
// holds, and under it where the frame is narrow. The page's way back and its
// actions float over its top (frame/canvas-bar.tsx): what it lays there
// itself stands clear of them. It pans and zooms on the UI SDK
// (canvas-behaviour.ts).
//
// Read only unless it is given `editing`, for a workflow's builders: then
// pointing at a card or a line makes the lines it joins heavier and quiets
// the rest (never the way a test's run went, which stays lit); each block that doesn't branch ends in a row that adds a step, a
// way with no steps has a `+` on its port, and each line and each gap
// between two cards a `+` while it is pointed at; each opens the picker of
// what to add (action-picker.tsx). Each card has a menu that moves,
// duplicates or deletes its step, and drags within its list.
//
// For a screen reader it is a list: the steps in the order the workflow
// reads, a step's ways as lists inside it, each named (a choice's paths as
// one list, in the order they are checked), and each step's card a button that says what it is and where it goes next. The blocks,
// the lines, the ports and the ways' rows are drawn for the eye alone.

const REDUCED = media.reducedMotion;
const FORCED = media.forcedColors;
/** The page's card too narrow for its way back, a word and its actions on one line (frame/item-shell.tsx). */
const NARROW = "@container bar (width < 48rem)";
/** The canvas's foot too narrow for the zoom's figure beside its buttons and Run, whatever Run's word. */
const NARROW_FOOT = "@container canvas-foot (width < 22rem)";
/** Nothing here points without pressing: what shows on hover shows at rest. */
const TOUCH = "@media (hover: none)";
const COARSE = "@media (pointer: coarse)";

/** Room above the drawing, clear of what floats over the canvas's top, in screen pixels. */
const ROOM_ABOVE = 72;
/** The same with two rows of it: the page's way back over Undo and Redo. */
const ROOM_ABOVE_TWO = 120;

/** An open step's panel: how wide it is, its gap to the card (clear of a `+` on the block's edge), and the least room round it. */
const PANEL_W = 360;
const PANEL_GAP = 24;
const PANEL_ROOM = 12;
/** What a panel never covers: what floats over the canvas's top, and the bar at its foot. */
const PANEL_TOP = 64;
const PANEL_FOOT = 72;
/** The least height worth standing it in under its block, and the most it takes. */
const PANEL_LEAST = 320;
const PANEL_MOST = 640;
/** Where it stands under its card: how wide, if the frame is, and how much of the canvas's height it takes at most. */
const PANEL_UNDER_W = 400;
const PANEL_UNDER_SHARE = 0.55;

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
const IN_BLOCK = `calc(${radius["2xl"]} - ${space["2"]})`;
/** What is open on the canvas: a ring of the deeper mint. */
const CHOSEN = `color-mix(in oklab, ${colors.mintDeep} 70%, ${colors.card})`;

/** Where a card's words begin, past its mark: read only, and with room for its grip. */
const WORDS_AT = 46;
const WORDS_AT_GRIP = 52;

/** The longest rule sure to stand whole on one line of its control, in characters: a longer one takes two. */
const RULE_LINE = 24;

/** The least a frame takes across to show a workflow with no steps from its start to its End. */
const BLANK_W = 680;
/** The least it takes to show what starts a workflow beside its first steps. */
const BESIDE_W = 580;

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
  // The frame: it clips the drawing and takes the gestures, on the ground of
  // every builder (frame/blueprint-canvas.tsx), edge to edge in the page's
  // card. The dots' place and size follow the view (canvas-behaviour.ts).
  frame: {
    position: "relative",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    overflow: "clip",
    backgroundColor: colors.muted,
    backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${colors.foreground} 11%, transparent) 0.8px, transparent 1.1px)`,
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
    borderRadius: radius["2xl"],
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
  // that joins it to its step's mark.
  path: { paddingInlineStart: 18, paddingInlineEnd: 8 },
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
  // What it gives back, by what starts it: an action, no step on the way.
  gives: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-start",
    gap: space["1"],
    borderColor: { default: "transparent", [FORCED]: "CanvasText" },
    backgroundColor: { default: "transparent", ":hover": colors.card },
    [iconVars.size]: "14px",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    whiteSpace: "nowrap",
  },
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
  // The canvas's tools over its top left corner.
  corner: {
    position: "absolute",
    zIndex: 5,
    insetBlockStart: space["4"],
    insetInlineStart: space["4"],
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
  },
  // Under the page's way back, where that floats over the same corner.
  cornerUnder: {
    insetBlockStart: {
      default: canvasBar.under,
      [media.maxLg]: canvasBar.underNarrow,
    },
  },
  // What is happening to the draft, over the canvas's top, in the middle:
  // under the page's actions where the two have no room beside each other.
  notice: {
    position: "absolute",
    zIndex: 5,
    insetBlockStart: {
      default: space["4"],
      [NARROW]: {
        default: canvasBar.under,
        [media.maxLg]: canvasBar.underNarrow,
      },
    },
    insetInline: space["16"],
    display: "flex",
    justifyContent: "center",
    pointerEvents: "none",
  },
  // Its zoom in the middle of its foot, and Run at the end, on its own.
  foot: {
    position: "absolute",
    zIndex: 5,
    insetInline: space["4"],
    insetBlockEnd: space["4"],
    containerType: "inline-size",
    containerName: "canvas-foot",
    display: "grid",
    // Run keeps its word whole: the zoom gives up the middle for it.
    gridTemplateColumns: "1fr auto minmax(max-content, 1fr)",
    alignItems: "center",
    gap: space["2"],
    pointerEvents: "none",
  },
  zoomBar: { gridColumn: 2 },
  runBar: { gridColumn: 3, justifySelf: "end" },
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
  whileCropped: { display: { default: "flex", ":is([hidden])": "none" } },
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
  // An open step's panel, beside its card: as tall as what it holds, which
  // scrolls once the canvas has no more room.
  stepPanel: {
    position: "absolute",
    zIndex: 20,
    width: PANEL_W,
    maxWidth: `calc(100% - 2 * ${space["3"]})`,
    maxHeight: `min(40rem, calc(100% - ${String(PANEL_TOP + PANEL_FOOT)}px))`,
    display: "flex",
    flexDirection: "column",
    borderRadius: radius.xl,
    userSelect: "text",
    // Its ring, for the panel in it that takes focus as it opens (`panelIn`).
    outline: {
      default: "none",
      ":has(> :focus-visible)": `${size.ringWidth} solid ${colors.ring}`,
    },
  },
  // Under its card, across the canvas, where the two have no room beside each other.
  stepSheet: {
    width: PANEL_UNDER_W,
    // `PANEL_UNDER_SHARE`.
    maxHeight: `min(55%, calc(100% - ${String(PANEL_TOP + PANEL_FOOT)}px))`,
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
const place = stylex.create({
  down: (y: number) => ({ top: y }),
  at: (x: number, y: number) => ({ left: x, top: y }),
  size: (width: number, height: number) => ({ width, height }),
  most: (height: number) => ({ maxHeight: height }),
});

/** Where each of the frame's arrows stands, clear of what floats there. */
const edges = stylex.create({
  // At their edge's foot: at mid height they would stand on a block's ports.
  left: { insetInlineStart: space["4"], insetBlockEnd: ROOM_ABOVE },
  right: { insetInlineEnd: space["4"], insetBlockEnd: ROOM_ABOVE },
  top: { insetBlockStart: ROOM_ABOVE, insetInline: 0 },
  bottom: { insetBlockEnd: ROOM_ABOVE, insetInline: 0 },
});

/** What starts it, as its stage says: by its first trigger's kind. */
interface StartWords {
  title: string;
  hint?: string;
  icon: IconData;
}

/** What starts it, as its stage says: by its first trigger's kind. */
export const useStartWords = (): ((
  trigger: TriggerKind | null | undefined
) => StartWords) => {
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
        hint: t`Someone starts it, here or by asking Grasp.`,
        icon: PlayIcon,
      };
    }
    const kinds: Record<TriggerKind, StartWords> = {
      schedule: {
        title: t`On a schedule`,
        hint: t`Starts the workflow at set times, in your time zone.`,
        icon: CalendarIcon,
      },
      email: {
        title: t`When an email arrives`,
        hint: t`Mail sent to the workflow's own address starts it.`,
        icon: MailIcon,
      },
      connector: {
        title: t`From a connected app`,
        hint: t`Starts when something happens in a connected account, such as a new email or file.`,
        icon: CableIcon,
      },
      webhook: {
        title: t`From a webhook`,
        hint: t`Another system calls an address an admin made.`,
        icon: LinkIcon,
      },
    };
    return kinds[trigger];
  };
};

/** What starts it on one line: the first thing that does and how many more do, or that none of it can. */
const useStartLine = (): ((
  first: string,
  more?: number,
  blocked?: boolean
) => string) => {
  const { t } = useLingui();
  return (first, more = 0, blocked = false) => {
    if (blocked) {
      return t`${first} · Not active yet`;
    }
    return more === 0
      ? first
      : t`${plural(more, { one: `${first} · # more`, other: `${first} · # more` })}`;
  };
};

/** What the reading order needs of each step: where it goes next, in words. */
type ThenOf = ReadonlyMap<string, string>;

/**
 * Each step's way on, in words, in reading order, of `tasks` and the
 * steps in them, into `ways`: the step after it in its list (`then` its
 * name), else what follows the step that holds the list (`after`; the next
 * item, `again`, in a loop), else the end; none for a step that ends the run
 * (its hint says so) or stands past one, as the canvas draws no line on from
 * it (`endsRun`).
 */
const thenOf = (
  tasks: readonly DiagramTask[],
  after: string | undefined,
  then: (task: string) => string,
  again: string,
  ways = new Map<string, string>()
): ThenOf => {
  const end = tasks.findIndex(endsRun);
  for (const [index, current] of tasks.entries()) {
    const following = tasks[index + 1];
    const next = following === undefined ? after : then(stepName(following));
    const on = end !== -1 && index >= end ? undefined : next;
    if (on !== undefined) {
      ways.set(current.id, on);
    }
    for (const { kind, tasks: inner } of current.scopes) {
      thenOf(inner, kind === "each" ? again : on, then, again, ways);
    }
  }
  return ways;
};

const parentList = (step: DiagramTask) =>
  step.pointer.slice(0, step.pointer.lastIndexOf("/"));
/** Where a step stands in its list. */
const placeIn = (step: DiagramTask) =>
  Number(step.pointer.slice(step.pointer.lastIndexOf("/") + 1));
const dragType = "application/x-grasp-workflow-step";
/** What carries `id` to another place among its own, and lets one of those be dropped on it: `takes` says which. */
const dragOn = (
  { hover }: Drawn,
  id: string,
  takes: (carried: string) => boolean,
  onDrop: ((carried: string) => void) | undefined
) => {
  const onDragEnd = () => {
    hover.set(null);
  };
  if (onDrop === undefined) {
    // One already carried is still let go of.
    return { onDragEnd };
  }
  /** What is carried, where it may go beside this one. */
  const carried = (): string | undefined => {
    const from = hover.get()?.carried;
    return from !== undefined && from !== id && takes(from) ? from : undefined;
  };
  return {
    draggable: true,
    onDragStart: (event: React.DragEvent<HTMLButtonElement>) => {
      event.dataTransfer.setData(dragType, id);
      event.dataTransfer.effectAllowed = "move";
      hover.set({ carried: id });
    },
    onDragOver: (event: React.DragEvent<HTMLButtonElement>) => {
      const from = carried();
      if (from !== undefined) {
        event.preventDefault();
        hover.set({ carried: from, over: id });
      }
    },
    onDragLeave: (event: React.DragEvent<HTMLButtonElement>) => {
      // Off the card, not on to its own words: it is still carried.
      const { relatedTarget } = event;
      const within =
        relatedTarget instanceof Node &&
        event.currentTarget.contains(relatedTarget);
      const now = hover.get();
      if (!within && now?.over === id) {
        hover.set({ carried: now.carried });
      }
    },
    onDragEnd,
    onDrop: (event: React.DragEvent<HTMLButtonElement>) => {
      const from = carried();
      hover.set(null);
      if (from !== undefined) {
        event.preventDefault();
        onDrop(from);
      }
    },
  };
};

/** What carries a step's card to another place in its list, and lets one be dropped on it. */
const dragStep = (drawn: Drawn, task: DiagramTask) => {
  const { cards, editing } = drawn;
  if (editing === undefined) {
    return {};
  }
  const { onMove: move } = editing;
  const taskOf = (id: string) => cards.get(id)?.task;
  return dragOn(
    drawn,
    task.id,
    (id) => {
      const from = taskOf(id);
      return from !== undefined && parentList(from) === parentList(task);
    },
    move === undefined
      ? undefined
      : (id) => {
          const from = taskOf(id);
          if (from !== undefined) {
            move(from, task);
          }
        }
  );
};

const traceTone = {
  reached: "success",
  waiting: "warning",
  running: "info",
  failed: "destructive",
} as const;

/** A card's words beside its mark: its name, and what it does under it: over two lines where it is `tall`, or on one with `under` on the next. */
const CardWords = ({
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
const NotSaved = ({ id }: { id?: string }) => {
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
  const kindOf = useKindWords();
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
 * rule is on its Yes, nothing more; an outcome, only
 * what it gives back, as where it stands says the rest.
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
  const line =
    status ?? summaries?.get(task.id) ?? (isOutcome ? undefined : plain);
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
const StepCard = ({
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

/** What a step on a named path's row goes by: its path, whatever its title was. */
const ruleName = (task: DiagramTask): string =>
  pathName(task) ?? stepName(task);

/** Where a path of a choice stands among those of `holder`, from 0, of `count`. */
interface PathPlace {
  holder: string;
  index: number;
  count: number;
}

/** What moves a path from `from` in its choice's order to another place; none while it can't. */
const pathMove = (
  { editing }: Drawn,
  from: PathPlace | undefined
): ((to: number) => void) | undefined => {
  const move = editing?.onMovePath;
  return move === undefined || from === undefined || from.count < 2
    ? undefined
    : (to) => {
        move(from.holder, from.index, to);
      };
};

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
const PathControl = ({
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

/** What the drawing needs to draw a step. */
interface Drawn {
  siblings: Map<
    string,
    {
      before: DiagramTask | undefined;
      after: DiagramTask | undefined;
      /** Where a step goes right before it and right after it, where one may. */
      addBefore: InsertAt | undefined;
      addAfter: InsertAt | undefined;
    }
  >;
  cards: ReadonlyMap<string, PlacedCard>;
  /** The rules on the rows of their ways, by what opens them. */
  rules: ReadonlyMap<string, PlacedRule>;
  /** Where each of those stands in its choice's order. */
  paths: ReadonlyMap<string, PathPlace>;
  ways: ThenOf;
  appOf: StepAppOf;
  /** What each step says of itself, by its ID, where the reader may know it. */
  summaries: ReadonlyMap<string, string> | undefined;
  /** The paths no run takes, by their step's ID: what they say is a warning. */
  covered: ReadonlySet<string> | undefined;
  /** Who decides each step that asks for approval, by its ID, where the draft says. */
  deciders: ReadonlyMap<string, string> | undefined;
  /** How tall the card stands of each step that holds its ways too, by its ID. */
  groups: ReadonlyMap<string, number>;
  /** The rows that add a step after each step, by its ID. */
  adds: ReadonlyMap<string, PlacedAdd>;
  /** The rows that add a path, by the step they add it to. */
  addPaths: ReadonlyMap<string, PlacedGroup>;
  /** Each branching step's ways, by its ID. */
  branches: ReadonlyMap<string, PlacedBranch[]>;
  editing: Adding | undefined;
  /** What a test's run of it did, if one ran. */
  path: TestPath | undefined;
  hover: HoverStore;
}

/** What a builder does, and how Grasp is asked for a step at a place; none where its chat isn't there. */
interface Adding extends CanvasEditing {
  /** The apps' names and logos, for the actions it lists. */
  catalog: StepCatalog;
  askFor: ((at: InsertAt) => void) | undefined;
}

/** What a builder adds at `at`, picked from the list its button (`children`) opens. */
const AddAt = ({
  at,
  editing,
  side,
  children,
}: {
  at: InsertAt;
  editing: Adding;
  side?: ComponentProps<typeof ActionPicker>["side"];
  children: ComponentProps<typeof ActionPicker>["children"];
}) => (
  <ActionPicker
    catalog={editing.catalog}
    lackOf={editing.lackOf}
    locked={editing.locked}
    members={editing.members}
    onAsk={
      editing.askFor === undefined
        ? undefined
        : () => {
            editing.askFor?.(at);
          }
    }
    onPick={(choice) => {
      editing.onInsert(at, choice);
    }}
    side={side}
  >
    {children}
  </ActionPicker>
);

/** A row that adds a step after its block's last, while the canvas edits. */
const AddStep = ({
  add,
  after,
  editing,
}: {
  add: PlacedAdd;
  after: string;
  editing: Adding;
}) => {
  const { t } = useLingui();
  return (
    <span
      {...stylex.props(
        styles.placed,
        styles.control,
        place.at(add.x, add.y),
        place.size(add.width, add.height)
      )}
    >
      <AddAt at={add.at} editing={editing}>
        {() => (
          <Button
            aria-label={t`Add a step after ${after}`}
            disabled={editing.locked}
            size="sm"
            style={styles.fill}
            variant="ghost"
          >
            <Icon icon={PlusIcon} />
            {t`Add step`}
          </Button>
        )}
      </AddAt>
    </span>
  );
};

/** The size of a card's menu button, and its room to the card's end. */
const MENU = 28;
const MENU_END = 6;

/** The menu of a card or a path at `box`, at its end: there while that is pointed at, open or focused. */
const MenuAt = ({
  box,
  step,
  name,
  editing,
  hover,
  style,
  chosenStyle,
  button,
  isHandedOn = false,
  onOpen,
  children,
}: {
  box: PlacedCard;
  /** What it is pointed at by. */
  step: string;
  name: string;
  editing: Adding;
  hover: HoverStore;
  style?: stylex.StyleXStyles;
  /** Over that while its step is open. */
  chosenStyle?: stylex.StyleXStyles;
  button?: RefObject<HTMLButtonElement | null>;
  /** What was picked opens something that takes the focus as this closes. */
  isHandedOn?: boolean;
  onOpen?: () => void;
  children: ReactNode;
}) => {
  const { t } = useLingui();
  const pointed = useHovered(hover, (now) => now?.step === step);
  const [open, setOpen] = useState(false);
  const pointedAt = { stage: box.stage, step };
  const look = (chosen: boolean) =>
    stylex.props(
      styles.placed,
      styles.control,
      styles.cardMenu,
      style,
      chosen && chosenStyle,
      (pointed || open || chosen) && styles.shown,
      place.at(
        box.x + box.width - MENU - MENU_END,
        box.y + (box.height - MENU) / 2
      ),
      place.size(MENU, MENU)
    );
  return usePart(
    canvasBehaviour,
    "menu",
    { value: step },
    {
      onPointerEnter: () => {
        hover.set(pointedAt);
      },
      onPointerLeave: () => {
        hover.leave(pointedAt);
      },
      className: ({ chosen }) => look(chosen).className,
      style: ({ chosen }) => look(chosen).style,
      children: (
        <DropdownMenu
          onOpenChange={(next) => {
            setOpen(next);
            if (next) {
              onOpen?.();
            }
          }}
          open={open && !editing.locked}
        >
          <DropdownMenuTrigger asChild>
            <Button
              ref={button}
              aria-label={t`More for ${name}`}
              disabled={editing.locked}
              focusableWhenDisabled
              size="icon-xs"
              // Its name would hang over the flow as the view moves.
              tooltip={false}
              variant="ghost"
            >
              <Icon icon={EllipsisIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            finalFocus={isHandedOn ? "none" : "trigger"}
          >
            {children}
          </DropdownMenuContent>
        </DropdownMenu>
      ),
    },
    "span"
  );
};

/**
 * The list of what to add at `at`, opened at once by a card's menu, where that
 * stands: the way to it where nothing points, so no `+` shows on a line.
 */
const AddFromMenu = ({
  at,
  card,
  label,
  editing,
  onLeave,
}: {
  at: InsertAt;
  card: PlacedCard;
  label: string;
  editing: Adding;
  /** Gives the focus back as the list closes. */
  onLeave: () => void;
}) => {
  const opener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    opener.current?.click();
  }, []);
  return (
    <AddAt at={at} editing={editing}>
      {() => (
        <button
          aria-label={label}
          onFocus={onLeave}
          ref={opener}
          tabIndex={-1}
          type="button"
          {...stylex.props(
            styles.placed,
            styles.unseen,
            place.at(
              card.x + card.width - MENU - MENU_END,
              card.y + (card.height - MENU) / 2
            ),
            place.size(MENU, MENU)
          )}
        />
      )}
    </AddAt>
  );
};

/** A card's menu, at its end: ask Grasp about its step, add one before or after it, move, duplicate or delete it. */
const CardMenu = ({
  before,
  after,
  addBefore,
  addAfter,
  card,
  name,
  editing,
  hover,
}: {
  card: PlacedCard;
  name: string;
  editing: Adding;
  hover: HoverStore;
  before?: DiagramTask;
  after?: DiagramTask;
  /** Where a step goes right before it and right after it; none where none can. */
  addBefore: InsertAt | undefined;
  addAfter: InsertAt | undefined;
}) => {
  const { t } = useLingui();
  const { task } = card;
  const ask = useAskInChat();
  const button = useRef<HTMLButtonElement>(null);
  // Where a step is being added from here, and what that says.
  const [adding, setAdding] = useState<{ at: InsertAt; label: string }>();
  return (
    <>
      {adding === undefined ? null : (
        <AddFromMenu
          at={adding.at}
          card={card}
          editing={editing}
          label={adding.label}
          onLeave={() => {
            button.current?.focus();
          }}
        />
      )}
      <MenuAt
        box={card}
        button={button}
        isHandedOn={adding !== undefined}
        onOpen={() => {
          setAdding(undefined);
        }}
        editing={editing}
        hover={hover}
        name={name}
        step={task.id}
      >
        {ask ? (
          <DropdownMenuItem
            icon={SparklesIcon}
            onSelect={() => {
              const { id } = task;
              ask(t`Change the step “${name}” (${id}) so that `, name);
            }}
          >{t`Ask Grasp`}</DropdownMenuItem>
        ) : null}
        {addBefore === undefined ? null : (
          <DropdownMenuItem
            icon={PlusIcon}
            onSelect={() => {
              setAdding({ at: addBefore, label: t`Add a step before ${name}` });
            }}
          >{t`Add step before`}</DropdownMenuItem>
        )}
        {addAfter === undefined ? null : (
          <DropdownMenuItem
            icon={PlusIcon}
            onSelect={() => {
              setAdding({ at: addAfter, label: t`Add a step after ${name}` });
            }}
          >{t`Add step after`}</DropdownMenuItem>
        )}
        {before && editing.onMove ? (
          <DropdownMenuItem
            icon={ArrowUpIcon}
            onSelect={() => editing.onMove?.(task, before)}
          >{t`Move up`}</DropdownMenuItem>
        ) : null}
        {after && editing.onMove ? (
          <DropdownMenuItem
            icon={ArrowDownIcon}
            onSelect={() => editing.onMove?.(task, after)}
          >{t`Move down`}</DropdownMenuItem>
        ) : null}
        <DropdownMenuItem
          icon={CopyIcon}
          onSelect={() => {
            editing.onDuplicate(task);
          }}
        >
          {isNamed(task) ? t`Duplicate the whole choice` : t`Duplicate`}
        </DropdownMenuItem>
        <DropdownMenuItem
          icon={TrashIcon}
          onSelect={() => {
            editing.onDelete(task);
          }}
          variant="destructive"
        >
          {isNamed(task) ? t`Delete the whole choice` : t`Delete`}
        </DropdownMenuItem>
      </MenuAt>
    </>
  );
};

/** A path's menu: its places in the order for who doesn't carry it there. */
const PathMenu = ({ rule, drawn }: { rule: PlacedRule; drawn: Drawn }) => {
  const { t } = useLingui();
  const at = drawn.paths.get(rule.key);
  const move = pathMove(drawn, at);
  if (move === undefined || at === undefined || drawn.editing === undefined) {
    return null;
  }
  return (
    <MenuAt
      box={rule}
      editing={drawn.editing}
      hover={drawn.hover}
      name={ruleName(rule.task)}
      step={rule.key}
      chosenStyle={styles.pathMenuOpen}
      style={styles.pathMenu}
    >
      <DropdownMenuItem
        disabled={at.index === 0}
        icon={ArrowUpIcon}
        onSelect={() => {
          move(at.index - 1);
        }}
      >{t`Move up`}</DropdownMenuItem>
      <DropdownMenuItem
        disabled={at.index === at.count - 1}
        icon={ArrowDownIcon}
        onSelect={() => {
          move(at.index + 1);
        }}
      >{t`Move down`}</DropdownMenuItem>
    </MenuAt>
  );
};

/** The row that adds a path to a step that goes by a rule. */
const AddPath = ({
  box,
  name,
  editing,
}: {
  box: PlacedGroup;
  name: string;
  editing: Adding;
}) => {
  const { t } = useLingui();
  return editing.onAddPath === undefined ? null : (
    <span
      {...stylex.props(
        styles.placed,
        styles.control,
        styles.addPath,
        place.at(box.x, box.y),
        place.size(box.width, box.height)
      )}
    >
      <Button
        aria-label={t`Add a path to ${name}`}
        disabled={editing.locked}
        onClick={() => {
          editing.onAddPath?.(box.step);
        }}
        size="xs"
        variant="outline"
      >
        <Icon icon={PlusIcon} />
        {t`Add path`}
      </Button>
    </span>
  );
};

/** A way with no steps: the `+` on its port that gives it its first. */
const AddToWay = ({
  branch,
  way,
  at,
  editing,
  passedBy,
}: {
  branch: PlacedBranch;
  way: string;
  at: InsertAt;
  editing: Adding;
  /** Whether a test's run is proven not to have gone this way. */
  passedBy: boolean;
}) => {
  const { t } = useLingui();
  return (
    <AddAt at={at} editing={editing} side="right">
      {() => (
        <button
          aria-label={t`Add a step to ${way}`}
          disabled={editing.locked}
          type="button"
          {...stylex.props(
            styles.placed,
            styles.add,
            passedBy && styles.addPassedBy,
            styles.centred,
            place.at(branch.port.x, branch.port.y)
          )}
        >
          <Icon icon={PlusIcon} />
        </button>
      )}
    </AddAt>
  );
};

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

/** The `+` of each of `ways` of `task` with no steps. */
const AddToWays = ({
  task,
  ways,
  drawn: { editing, path },
}: {
  task: DiagramTask;
  ways: readonly PlacedBranch[];
  drawn: Drawn;
}) => {
  const wayOf = useWayWords();
  return editing === undefined
    ? null
    : ways.map((branch) =>
        branch.add === null ? null : (
          <AddToWay
            at={branch.add}
            branch={branch}
            editing={editing}
            key={branch.id}
            passedBy={path?.passedBy.ways.has(branch.id) === true}
            way={wayOf(task, branch.scope)}
          />
        )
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

/** A block's frame, and its header: its name, and whose way it is on. For the eye: its cards say what it holds. */
const StageFrame = ({
  stage,
  label,
  of,
}: {
  stage: PlacedStage;
  label: string;
  of?: string | undefined;
}) => (
  <div
    aria-hidden="true"
    {...stylex.props(
      styles.placed,
      styles.stage,
      place.at(stage.x, stage.y),
      place.size(stage.width, stage.height)
    )}
  >
    <span {...stylex.props(styles.stageHead)}>
      <span {...stylex.props(styles.stageName)}>{label}</span>
      {of === undefined ? null : (
        <span {...stylex.props(styles.stageOf)}>{of}</span>
      )}
    </span>
  </div>
);

/** Every block of steps: a way's first named by the way. */
const Stages = ({
  stages,
  tasks,
}: {
  stages: readonly PlacedStage[];
  tasks: ReadonlyMap<string, DiagramTask>;
}) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  const framed = stages.filter(({ isBare }) => !isBare);
  return framed.map((stage) => {
    const { way, before } = stage;
    const task = way === null ? undefined : tasks.get(way.step);
    if (before !== null) {
      return (
        <StageFrame
          key={stage.id}
          label={t({
            message: "Then",
            context: "the next group of a workflow's steps on its canvas",
          })}
          stage={stage}
        />
      );
    }
    return way === null || task === undefined ? (
      <StageFrame
        key={stage.id}
        label={t({
          message: "Steps",
          context: "a workflow's steps, drawn as a flow",
        })}
        stage={stage}
      />
    ) : (
      <StageFrame
        key={stage.id}
        label={wayOf(task, way.scope)}
        // A named path says enough by its own name.
        of={isNamed(task) ? undefined : stepName(task)}
        stage={stage}
      />
    );
  });
};

/** Where a loop's steps end, each time: on to the next item. */
const Loops = ({ loops }: { loops: CanvasLayout["loops"] }) => {
  const { t } = useLingui();
  return loops.map((loop) => (
    <span
      aria-hidden="true"
      key={loop.id}
      {...stylex.props(
        styles.placed,
        styles.loop,
        place.at(loop.x, loop.y),
        place.size(loop.width, loop.height)
      )}
    >
      <Icon icon={RepeatIcon} />
      <span {...stylex.props(styles.cutName)}>{t`Next item`}</span>
    </span>
  ));
};

/** That a test's run took a way, before its name. */
const TakenTick = () => (
  <span {...stylex.props(styles.wayTick)}>
    <Icon icon={CheckIcon} />
  </span>
);

/** How a test's run went by a way: along it, or proven not to. */
interface WayTested {
  taken: boolean;
  passedBy: boolean;
}

/** A way's name on its row, pressed to go `to` its steps where it has any. */
const WayName = ({
  name,
  quiet,
  tested: { taken, passedBy },
  onGo,
}: {
  name: string;
  /** The way no rule of a branch leads to: said under them, less than they are. */
  quiet: boolean;
  tested: WayTested;
  onGo: (() => void) | undefined;
}) => {
  const words = (
    <>
      {taken ? <TakenTick /> : null}
      <span {...stylex.props(styles.cutName)}>{name}</span>
    </>
  );
  const look = [
    styles.wayName,
    (quiet || onGo === undefined || passedBy) && styles.wayEmpty,
    taken && styles.wayTaken,
  ];
  return onGo === undefined ? (
    <span {...stylex.props(look)}>{words}</span>
  ) : (
    <button
      onClick={onGo}
      // The arrow keys go there from the step itself.
      tabIndex={-1}
      type="button"
      {...stylex.props(look, styles.wayLeads)}
    >
      {words}
    </button>
  );
};

/** How round the lines from a choice's mark to its paths turn. */
const TREE_TURN = 8;

/** The lines from each branch's mark down to its paths, each to its control's edge, and to the way none of them leads to: the one a test's run took over the others. */
const PathTree = ({
  layout: { addPaths, branches, cards },
  editing,
  path,
}: {
  layout: CanvasLayout;
  editing: boolean;
  path: TestPath | undefined;
}) => {
  /** On from the mark of step `step` to `end`, level with its middle. */
  const lineTo = (step: string, end: number, level: number) => {
    const card = cards.find(({ task }) => task.id === step);
    if (card?.task.kind !== "if") {
      return [];
    }
    // The middle of a mark 28 wide, 8 before the words.
    const x = card.x + (editing ? WORDS_AT_GRIP : WORDS_AT) - 22;
    return [
      [
        `M ${String(x)} ${String(card.y + card.height / 2 + 18)}`,
        `V ${String(level - TREE_TURN)}`,
        `Q ${String(x)} ${String(level)} ${String(x + TREE_TURN)} ${String(level)}`,
        `H ${String(end)}`,
      ].join(" "),
    ];
  };
  const lines = [
    ...addPaths.flatMap(({ step, x, y, height }) =>
      lineTo(step, x, y + height / 2).map((d) => ({ d, isTaken: false }))
    ),
    ...branches.flatMap(({ id, step, x, port }) =>
      lineTo(step, x + PATH_IN, port.y).map((d) => ({
        d,
        isTaken: path?.branches.has(id) === true,
      }))
    ),
  ];
  /** One shape of them all: where they share their way down, no darker. */
  const shapeOf = (taken: boolean): string =>
    lines
      .filter(({ isTaken }) => isTaken === taken)
      .map(({ d }) => d)
      .join(" ");
  return (
    <svg aria-hidden="true" {...stylex.props(styles.lines, styles.tree)}>
      <path d={shapeOf(false)} {...stylex.props(styles.treeLine)} />
      <path
        d={shapeOf(true)}
        {...stylex.props(styles.treeLine, styles.treeTaken)}
      />
    </svg>
  );
};

/** The cards that hold a branching step's ways, each way a row on to its port: for the eye, and a pointer's way to their steps, or on from its rule. */
const Ways = ({
  layout,
  tasks,
  chosen,
  editing,
  path,
  onOpen,
  onShow,
}: {
  layout: CanvasLayout;
  tasks: ReadonlyMap<string, DiagramTask>;
  chosen: string | null;
  path: TestPath | undefined;
  editing: boolean;
  onOpen: (task: DiagramTask) => void;
  onShow: (box: Box) => void;
}) => {
  const wayOf = useWayWords();
  /** The first block on `branch`'s way. */
  const stageOn = (branch: PlacedBranch) =>
    layout.stages.find(
      ({ way, before }) =>
        before === null &&
        way?.step === branch.step &&
        way.scope === branch.scope
    );
  return (
    <>
      {layout.groups.map((group) => (
        <span
          aria-hidden="true"
          key={group.step}
          {...stylex.props(
            styles.placed,
            styles.card,
            chosen === group.step && styles.cardChosen,
            place.at(group.x, group.y),
            place.size(group.width, group.height)
          )}
        />
      ))}
      <PathTree editing={editing} layout={layout} path={path} />
      {layout.branches.map((branch) => {
        const task = tasks.get(branch.step);
        if (task === undefined) {
          return null;
        }
        const { rule, scope } = branch;
        const to = stageOn(branch);
        // The one step a path leads to that is its outcome opens as it is
        // gone to: it stands right there.
        const outcome = to?.isBare === true ? tasks.get(to.id) : undefined;
        const tested: WayTested = {
          taken: path?.branches.has(branch.id) === true,
          passedBy: path?.passedBy.ways.has(branch.id) === true,
        };
        const go = () => {
          if (outcome !== undefined) {
            onOpen(outcome);
          } else if (to !== undefined) {
            onShow(to);
          }
        };
        const isPath = task.kind === "if";
        // A rule's control is its own (`PathControl`): here only its line on.
        const from = rule === null ? branch.x : branch.port.x - PATH_LEAD;
        const words = editing ? WORDS_AT_GRIP : WORDS_AT;
        return (
          <span
            aria-hidden="true"
            key={branch.id}
            {...stylex.props(
              styles.placed,
              styles.way,
              rule === null && styles.wayFrom(isPath ? PATH_IN + 8 : words),
              place.at(from, branch.y),
              place.size(branch.port.x - from, branch.height)
            )}
          >
            {rule === null ? (
              <WayName
                name={wayOf(task, scope)}
                onGo={to === undefined ? undefined : go}
                quiet={isPath}
                tested={tested}
              />
            ) : null}
            <svg
              {...stylex.props(styles.lead, rule !== null && styles.pathLead)}
            >
              <line
                x1="0"
                x2="100%"
                y1="2"
                y2="2"
                {...stylex.props(
                  styles.line,
                  (to === undefined || path !== undefined) && styles.lineBypass,
                  tested.taken && styles.lineLit,
                  tested.passedBy && styles.lineSkipped
                )}
              />
            </svg>
          </span>
        );
      })}
    </>
  );
};

/** How a line is drawn. */
type LineLook = "skipped" | "bypass" | "plain" | "lit";
/** Each, the quietest first: where lines meet, it lies under the others. */
const lineLooks: readonly LineLook[] = ["skipped", "bypass", "plain", "lit"];

/** A line's arrowhead, in the line's own tone. */
const Arrow = ({ id, look }: { id: string; look: LineLook }) => (
  <marker
    id={id}
    markerHeight={10}
    markerUnits="userSpaceOnUse"
    markerWidth={8}
    orient="auto"
    refX={1}
    refY={5}
    viewBox="0 0 8 10"
  >
    <path
      d="M 1.25 2 L 6 5 L 1.25 8 z"
      {...stylex.props(
        styles.arrow,
        look === "bypass" && styles.arrowBypass,
        look === "skipped" && styles.arrowSkipped,
        look === "lit" && styles.arrowLit
      )}
    />
  </marker>
);

/** No store: a canvas that doesn't edit never points. */
const noHover = createHover();

/**
 * The lines and the ports they leave by: for the eye alone. Pressing a
 * line goes where it leads (`onGo`). While the canvas edits (`hover`),
 * pointing makes the lines it joins heavier. A test lights those its run
 * went along and quiets the others: those it is proven not to have gone
 * along are grey, and what its trace leaves open keeps the flow's tone
 * (`path`).
 */
const Lines = ({
  layout,
  hover,
  path,
  onGo,
}: {
  layout: CanvasLayout;
  hover?: HoverStore;
  path: TestPath | undefined;
  onGo: (line: PlacedLine) => void;
}) => {
  const id = useId();
  const store = hover ?? noHover;
  const stage = useHovered(store, (now) => now?.stage ?? null);
  const lineId = useHovered(store, (now) => now?.line ?? null);
  const pointed = stage !== null || lineId !== null;
  const drawn = layout.lines.map((line) => {
    const lit = path?.lines.has(line.id) === true;
    const joins =
      pointed &&
      (line.id === lineId || line.from === stage || line.to === stage);
    let look: LineLook = line.bypass || path !== undefined ? "bypass" : "plain";
    if (lit) {
      look = "lit";
    } else if (path?.passedBy.lines.has(line.id) === true) {
      look = "skipped";
    }
    // Pointing never makes less of a test's way, nor quiets the rest of it.
    return {
      line,
      look,
      joins: joins && !lit,
      quiet: path === undefined && pointed && !joins,
    };
  });
  return (
    <>
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        <defs>
          {lineLooks.map((look) => (
            <Arrow id={`${id}${look}`} key={look} look={look} />
          ))}
        </defs>
        {lineLooks.map((layer) =>
          drawn.map(({ line, look, joins, quiet }) =>
            look === layer ? (
              <path
                d={line.d}
                key={line.id}
                markerEnd={`url(#${id}${look})`}
                {...stylex.props(
                  styles.line,
                  look === "bypass" && styles.lineBypass,
                  look === "lit" && styles.lineLit,
                  look === "skipped" && styles.lineSkipped,
                  joins && styles.lineJoins,
                  quiet && styles.lineDim
                )}
              />
            ) : null
          )
        )}
        {layout.lines.map((line) => (
          <path
            d={line.d}
            key={line.id}
            onClick={() => {
              onGo(line);
            }}
            onPointerEnter={() => {
              hover?.set({ line: line.id });
            }}
            onPointerLeave={() => {
              hover?.leave({ line: line.id });
            }}
            {...stylex.props(styles.hit)}
          />
        ))}
      </svg>
      {layout.ports.map(({ id: line, x, y }, index) => (
        <span
          aria-hidden="true"
          key={line}
          {...stylex.props(
            styles.port,
            drawn[index]?.look === "bypass" && styles.portBypass,
            drawn[index]?.look === "skipped" && styles.portSkipped,
            place.at(x, y)
          )}
        />
      ))}
    </>
  );
};

/** A line's `+`: shown while its line is pointed at, or it has focus. */
const Insert = ({
  insert,
  label,
  editing,
  hover,
}: {
  insert: PlacedInsert;
  label: string;
  editing: Adding;
  hover: HoverStore;
}) => {
  const pointed = useHovered(
    hover,
    (now) => now?.line !== undefined && insert.lines.includes(now.line)
  );
  const [line] = insert.lines;
  return (
    <AddAt at={insert.at} editing={editing}>
      {(open) => (
        <button
          aria-label={label}
          disabled={editing.locked}
          onPointerEnter={() => {
            hover.set({ line });
          }}
          onPointerLeave={() => {
            hover.leave({ line });
          }}
          type="button"
          {...stylex.props(
            styles.placed,
            styles.add,
            styles.centred,
            styles.onPoint,
            (pointed || open) && styles.shown,
            place.at(insert.x, insert.y)
          )}
        >
          <Icon icon={PlusIcon} />
        </button>
      )}
    </AddAt>
  );
};

/** Where a workflow with no steps yet gets its first. */
const AddFirst = ({
  insert,
  label,
  editing,
}: {
  insert: PlacedInsert;
  label: string;
  editing: Adding;
}) => (
  <span
    {...stylex.props(
      styles.placed,
      styles.control,
      styles.centred,
      styles.first,
      place.at(insert.x, insert.y)
    )}
  >
    <AddAt at={insert.at} editing={editing}>
      {() => (
        <Button disabled={editing.locked}>
          <Icon icon={PlusIcon} />
          {label}
        </Button>
      )}
    </AddAt>
  </span>
);

/** The gap between two cards: a line and a `+`, shown while pointed at or focused. */
const Gap = ({
  gap,
  label,
  editing,
}: {
  gap: PlacedGap;
  label: string;
  editing: Adding;
}) => (
  <AddAt at={gap.at} editing={editing} side="right">
    {(open) => (
      <button
        aria-label={label}
        disabled={editing.locked}
        type="button"
        {...stylex.props(
          styles.placed,
          styles.gap,
          open && styles.shown,
          place.at(gap.x, gap.y),
          place.size(gap.width, gap.height)
        )}
      >
        <span aria-hidden="true" {...stylex.props(styles.gapLine)} />
        <span aria-hidden="true" {...stylex.props(styles.add)}>
          <Icon icon={PlusIcon} />
        </span>
      </button>
    )}
  </AddAt>
);

/** Every place on the lines and between the cards where a step can go. */
const Adders = ({
  layout,
  blank,
  adding,
  hover,
  wordsOf,
}: {
  layout: CanvasLayout;
  /** With no steps yet: the one place, said in words. */
  blank: boolean;
  adding: Adding;
  hover: HoverStore;
  wordsOf: (at: InsertAt) => string;
}) => (
  <>
    {layout.inserts.map((insert) =>
      blank ? (
        <AddFirst
          editing={adding}
          insert={insert}
          key={insert.id}
          label={wordsOf(insert.at)}
        />
      ) : (
        <Insert
          editing={adding}
          hover={hover}
          insert={insert}
          key={insert.id}
          label={wordsOf(insert.at)}
        />
      )
    )}
    {layout.gaps.map((gap) => (
      <Gap editing={adding} gap={gap} key={gap.id} label={wordsOf(gap.at)} />
    ))}
  </>
);

/** A card that is one of the canvas's buttons beside its steps: `id`'s. */
const PressableEdge = ({
  id,
  label,
  described,
  look,
  children,
}: {
  id: string;
  label?: string;
  described?: string | undefined;
  look: ReturnType<typeof stylex.props>;
  children: ReactNode;
}) =>
  usePart(
    canvasBehaviour,
    "step",
    { value: id },
    { "aria-label": label, "aria-describedby": described, ...look, children },
    "button"
  );

/** What starts it, or its End: a card as a step's, pressed to open it where its reader may (`pressable`). */
const EdgeCard = ({
  id,
  box,
  label,
  chosen,
  pressable,
  reached = false,
  unsaved,
  ...words
}: {
  id: string;
  box: Box;
  /** Whether a test's run came to it. */
  reached?: boolean;
  /** What it is called, where its words alone don't say. */
  label?: string;
  chosen: boolean;
  pressable: boolean;
  unsaved: readonly string[] | undefined;
} & Pick<ComponentProps<typeof CardWords>, "line" | "mark" | "title">) => {
  const said = useId();
  const look = stylex.props(
    styles.placed,
    styles.card,
    pressable && styles.cardPressable,
    reached && styles.cardReached,
    chosen && styles.cardChosen,
    place.at(box.x, box.y),
    place.size(box.width, box.height)
  );
  const isUnsaved = unsaved?.includes(id) === true;
  const card = isUnsaved ? (
    <CardWords {...words} line={<NotSaved id={said} />} />
  ) : (
    <CardWords {...words} />
  );
  return pressable ? (
    <PressableEdge
      // Its label leaves its words out.
      described={isUnsaved ? said : undefined}
      id={id}
      label={label}
      look={look}
    >
      {card}
    </PressableEdge>
  ) : (
    <div {...look}>{card}</div>
  );
};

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

/** What floats over the canvas's top: its builders' tools, and what is happening to the draft. */
const Top = ({
  tools,
  notice,
  backOver,
}: {
  tools: ReactNode;
  notice: ReactNode;
  /** The page's way back floats over the tools' corner: they stand under it. */
  backOver: boolean;
}) => (
  <>
    {tools === undefined ? null : (
      <div {...stylex.props(styles.corner, backOver && styles.cornerUnder)}>
        {tools}
      </div>
    )}
    {notice === undefined ? null : (
      <div {...stylex.props(styles.notice)}>{notice}</div>
    )}
  </>
);

/** The fewest steps worth a list to find one in: fewer where some are out of sight. */
const FIND_FROM = 4;
const FIND_FROM_CROPPED = 2;

/** `children`, only where the frame can't show the whole drawing at a size that reads. */
const WhileCropped = ({
  canvas,
  children,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  children: ReactNode;
}) =>
  usePart(
    canvas,
    "cropped",
    {},
    { ...stylex.props(styles.whileCropped), children },
    "span"
  );

/** What stands at the canvas's foot: Find a step, its zoom, and Run. */
const Foot = ({
  canvas,
  run,
  onFit,
  find,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  run: ReactNode;
  find: ComponentProps<typeof FindStep>;
  /** Before it fits: what stands over the drawing goes. */
  onFit: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <div {...stylex.props(styles.foot)}>
      <div {...stylex.props(styles.bar, styles.zoomBar)}>
        <fieldset {...stylex.props(styles.zoomGroup)}>
          <legend {...stylex.props(visuallyHidden)}>{t`Zoom`}</legend>
          {find.steps.length >= FIND_FROM ? <FindStep {...find} /> : null}
          {find.steps.length >= FIND_FROM_CROPPED &&
          find.steps.length < FIND_FROM ? (
            <WhileCropped canvas={canvas}>
              <FindStep {...find} />
            </WhileCropped>
          ) : null}
          <Button
            aria-label={t`Fit to the screen`}
            onClick={() => {
              onFit?.();
              canvas.api.fit();
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ScanIcon} />
          </Button>
          <Button
            aria-label={t`Zoom out`}
            onClick={() => {
              canvas.api.zoomStep(-1);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ZoomOutIcon} />
          </Button>
          <ZoomFigure canvas={canvas} />
          <Button
            aria-label={t`Zoom in`}
            onClick={() => {
              canvas.api.zoomStep(1);
            }}
            size="icon-sm"
            variant="ghost"
          >
            <Icon icon={ZoomInIcon} />
          </Button>
        </fieldset>
      </div>
      {run === undefined ? null : (
        <div {...stylex.props(styles.bar, styles.runBar)}>{run}</div>
      )}
    </div>
  );
};

/**
 * The way on past `edge` of the frame, while the drawing runs past it: an
 * arrow, and a short word where the frame is narrow for the way it reads.
 * What is there may be steps or its End, so it says neither.
 */
const Beyond = ({
  canvas,
  edge,
}: {
  canvas: PrimitiveHandle<typeof canvasBehaviour>;
  edge: Edge;
}) => {
  const { t } = useLingui();
  const { icon, label } = {
    left: { icon: ArrowLeftIcon, label: t`More to the left` },
    right: { icon: ArrowRightIcon, label: t`More to the right` },
    top: { icon: ArrowUpIcon, label: t`More above` },
    bottom: { icon: ArrowDownIcon, label: t`More below` },
  }[edge];
  return usePart(
    canvas,
    "beyond",
    { value: edge },
    {
      type: "button",
      "aria-label": label,
      ...stylex.props(
        styles.beyond,
        edge === "right" && styles.beyondNamed,
        edges[edge]
      ),
      children: (
        <>
          {edge === "right" ? (
            <span {...stylex.props(styles.beyondName)}>{t`More`}</span>
          ) : null}
          <Icon icon={icon} />
        </>
      ),
    },
    "button"
  );
};

/** The padding round the drawing's box, in canvas units. */
const ROOM = 28;

/** Every step of `tasks`, nested ones too, by its ID. */
const tasksById = (
  tasks: readonly DiagramTask[],
  into = new Map<string, DiagramTask>()
): Map<string, DiagramTask> => {
  for (const task of tasks) {
    into.set(task.id, task);
    for (const scope of task.scopes) {
      tasksById(scope.tasks, into);
    }
  }
  return into;
};

/**
 * The step beside `id` in its list (the one before it, else after it),
 * else the step that holds it: where focus goes once it is deleted. Null
 * when it stood alone in the workflow's own steps.
 */
const neighbourOf = (
  list: readonly DiagramTask[],
  id: string,
  holder: string | null = null
): string | null => {
  const index = list.findIndex((task) => task.id === id);
  if (index !== -1) {
    return list[index - 1]?.id ?? list[index + 1]?.id ?? holder;
  }
  for (const task of list) {
    for (const scope of task.scopes) {
      const found = neighbourOf(scope.tasks, id, task.id);
      if (found !== null || scope.tasks.some((each) => each.id === id)) {
        return found;
      }
    }
  }
  return null;
};

/** A placed box as the canvas behaviour's rect. */
const boxOf = ({ x, y, width, height }: Box) => ({
  left: x,
  top: y,
  right: x + width,
  bottom: y + height,
});

/** What takes two lines for its own words: the card of a step that asks an AI or a person, and a branch's Yes with a long rule or a path no run takes, by what opens it. */
const tallOf = (
  tasks: ReadonlyMap<string, DiagramTask>,
  { summaries, covered }: Pick<Drawn, "summaries" | "covered">
): ReadonlySet<string> =>
  new Set(
    [...tasks.values()].flatMap((task) => {
      const said = summaries?.get(task.id);
      if (said === undefined) {
        return [];
      }
      if (task.kind === "if") {
        if (said.length <= RULE_LINE) {
          return [];
        }
        if (covered?.has(task.id) === true) {
          // Never a choice's first: its own ID opens it.
          return [task.id];
        }
        return isNamed(task) ? [] : [firstPathOf(task.id)];
      }
      return ["generate", "decide"].includes(task.kind) ? [task.id] : [];
    })
  );

/** Whether a test's run is proven to have come to the End. */
const endReached = (
  { lines }: CanvasLayout,
  path: TestPath | undefined
): boolean =>
  path?.finished === true &&
  lines.some(({ id, to }) => to === END_ID && path.lines.has(id));

/**
 * The End. One no way comes to is no place in the flow, only what the workflow
 * gives back: named so, and there only for who may set it.
 */
const EndCard = ({
  layout,
  ending,
  path,
  ...card
}: {
  layout: CanvasLayout;
  ending: string | undefined;
  path: TestPath | undefined;
} & Pick<
  ComponentProps<typeof EdgeCard>,
  "chosen" | "pressable" | "unsaved"
>) => {
  const { t } = useLingui();
  const said = useId();
  const { apart: isApart, ...box } = layout.end;
  const line = ending ?? t`Workflow finishes`;
  if (!isApart) {
    return (
      <EdgeCard
        {...card}
        box={box}
        id={END_ID}
        line={line}
        mark={<Mark icon={CheckIcon} tone="end" />}
        reached={endReached(layout, path)}
        title={t({
          message: "End",
          context: "where a workflow's run ends",
        })}
      />
    );
  }
  return card.pressable ? (
    <PressableEdge
      described={said}
      id={END_ID}
      label={t`What it gives back`}
      look={stylex.props(
        styles.placed,
        styles.card,
        styles.gives,
        card.chosen && styles.cardChosen,
        place.at(box.x, box.y),
        place.size(box.width, box.height)
      )}
    >
      {card.unsaved?.includes(END_ID) === true ? (
        <NotSaved />
      ) : (
        <>
          <Icon icon={SettingsIcon} />
          <span {...stylex.props(styles.cutName)}>{t`What it gives back`}</span>
        </>
      )}
      <span id={said} {...stylex.props(visuallyHidden)}>
        {line}
      </span>
    </PressableEdge>
  ) : null;
};

/** A place in the steps, to tell it from another. */
const placeKey = ({ step, path, index }: InsertAt): string =>
  JSON.stringify([step, path, index]);

/** Whether a step may go at a place: as the drawing has a `+` there, which it hasn't past what ends the run. */
const addable = ({
  adds,
  gaps,
  inserts,
}: CanvasLayout): ((at: InsertAt) => InsertAt | undefined) => {
  const places = new Set(
    [...adds, ...gaps, ...inserts].map(({ at }) => placeKey(at))
  );
  return (at) => (places.has(placeKey(at)) ? at : undefined);
};

/** Where each path of a choice stands in its order, by what opens it. */
const pathPlaces = ({ branches }: CanvasLayout): Drawn["paths"] => {
  const orders = new Map<string, string[]>();
  for (const { rule, step } of branches) {
    if (rule !== null) {
      orders.set(step, [...(orders.get(step) ?? []), ruleKey(rule, step)]);
    }
  }
  return new Map(
    [...orders].flatMap(([holder, keys]) =>
      keys.map((key, index) => [key, { holder, index, count: keys.length }])
    )
  );
};

/**
 * The rects the arrow keys move between: what starts it, each step, one that
 * branches with its ways (a choice without its paths, each its own), its End.
 */
const rectsOf = (layout: CanvasLayout, start: boolean, end: boolean) =>
  new Map([
    ...(start ? [[START_ID, boxOf(layout.start)] as const] : []),
    ...layout.cards.map(({ task, ...box }) => [task.id, boxOf(box)] as const),
    ...layout.groups.map(({ step, ...box }) => {
      const first = layout.branches.find(
        ({ step: holder, rule }) => holder === step && rule !== null
      );
      return [
        step,
        { ...boxOf(box), ...(first === undefined ? {} : { bottom: first.y }) },
      ] as const;
    }),
    ...layout.rules.map((rule) => [rule.key, boxOf(rule)] as const),
    ...(end ? [[END_ID, boxOf(layout.end)] as const] : []),
  ]);

/**
 * Where what starts a workflow stands: before its first steps (`beside`), or
 * over them: as the frame is too narrow for both (`under`), or as all of the
 * drawing then shows where it wouldn't otherwise, up to the frame's sides
 * (`snug`).
 */
type Framing = "beside" | "under" | "snug";

/** How `frame` shows a drawing best as it opens, at a size that reads. `across` and `down` are what it takes with its start beside its steps, `blank` with none yet. */
const framingIn = (
  frame: { width: number; height: number },
  drawing: {
    across: number;
    down: number;
    blank: boolean;
    above: number;
  }
): Framing => {
  const { across, down, blank, above } = drawing;
  if (frame.width === 0) {
    return "beside";
  }
  if (frame.width < (blank ? BLANK_W : BESIDE_W)) {
    return "under";
  }
  const shows = (width: number) =>
    width * LEAST_OPEN + 2 * ROOM_SIDES <= frame.width;
  const isWhole =
    shows(across - stackedSaves.across) &&
    (down - stackedSaves.down) * LEAST_OPEN + above + ROOM_BELOW <=
      frame.height;
  return !blank && isWhole && !shows(across + 2 * ROOM) ? "snug" : "beside";
};

/**
 * `diagram` laid out for the frame it opens in (`box`), and its room at each
 * side. Framed as it opens, gets its first steps and as `box` changes its
 * size: never as its steps change otherwise, so what starts it doesn't move
 * while someone works on them. `above` is the room over it.
 */
const useFramedLayout = (
  box: RefObject<HTMLElement | null>,
  diagram: WorkflowDiagram,
  options: Omit<LayoutOptions, "stacked">,
  above: number
): { layout: CanvasLayout; sides: number } => {
  const [framing, setFraming] = useState<Framing>("beside");
  const isStacked = framing !== "beside";
  const layout = layoutOf(diagram, { ...options, stacked: isStacked });
  const isBlank = diagram.tasks.length === 0;
  const onSize = useEffectEvent((frame: DOMRect, blank: boolean) => {
    // The same whichever way it is laid out now: only its start moves.
    setFraming(
      framingIn(frame, {
        across: layout.bounds.right + (isStacked ? stackedSaves.across : 0),
        down: layout.bounds.bottom + (isStacked ? stackedSaves.down : 0),
        blank,
        above,
      })
    );
  });
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null) {
      return nothing;
    }
    const read = () => {
      onSize(element.getBoundingClientRect(), isBlank);
    };
    read();
    const sizes = new ResizeObserver(read);
    sizes.observe(element);
    return () => {
      sizes.disconnect();
    };
  }, [box, isBlank]);
  return { layout, sides: framing === "snug" ? 0 : ROOM };
};

/** Whether the frame has no room for a panel beside `card`, wherever that stands. */
const tooNarrow = ({ left, right, frame }: CardPlace): boolean =>
  frame.width < right - left + PANEL_W + PANEL_GAP + 2 * PANEL_ROOM;

/** The open panel in `box`, to take focus itself: said by its name, its first control the next Tab. */
const panelIn = (box: HTMLElement | null): HTMLElement | null => {
  const panel = box?.firstElementChild;
  if (!(panel instanceof HTMLElement)) {
    return null;
  }
  panel.tabIndex = -1;
  return panel;
};

/** The lowest that anything drawn reaches between `left` and `right`: a block, a card of its own or a line. */
const footBetween = (
  { start, end, stages, loops, lines }: CanvasLayout,
  left: number,
  right: number
): number => {
  // A line only runs level, up or down between the ends of its stretches.
  const stretches = lines.flatMap(({ d }) => {
    const ends = [
      ...d.matchAll(/(?<x>-?[\d.]+) (?<y>-?[\d.]+)(?= [A-Z]|$)/gu),
    ].map(({ groups }) => ({ x: Number(groups?.x), y: Number(groups?.y) }));
    return ends.slice(1).map((to, index) => {
      const from = ends[index] ?? to;
      return { left: from.x, right: to.x, bottom: Math.max(from.y, to.y) };
    });
  });
  return Math.max(
    ...[...[start, end, ...stages, ...loops].map(boxOf), ...stretches]
      .filter((each) => each.left < right && each.right > left)
      .map(({ bottom }) => bottom)
  );
};

/**
 * Where the panel of step `id` stands under its block, clear of all that is
 * drawn there, with its card at `card` in the frame and `at` on the drawing;
 * and how tall it can be with its whole block still in view over it, which
 * is the same wherever the view stands.
 */
const belowBlock = (
  layout: CanvasLayout,
  id: string,
  at: ReturnType<typeof boxOf>,
  card: CardPlace
): { x: number; y: number; room: number } => {
  const { width, height } = card.frame;
  const wide = card.right - card.left;
  const zoom = wide / (at.right - at.left);
  // In the middle under its card, which the view brings whole into the frame.
  const left = Math.max(
    PANEL_ROOM,
    Math.min(width - PANEL_ROOM - wide, card.left)
  );
  const x = Math.max(
    PANEL_ROOM,
    Math.min(width - PANEL_ROOM - PANEL_W, left + (wide - PANEL_W) / 2)
  );
  const from = at.left + (x - left) / zoom;
  const foot = footBetween(layout, from, from + PANEL_W / zoom);
  const on = (
    layout.rules.find(({ key }) => key === id) ??
    layout.cards.find(({ task }) => task.id === id)
  )?.stage;
  const top = layout.stages.find((stage) => stage.id === on)?.y ?? at.top;
  return {
    x,
    y: card.top + (foot - at.top) * zoom + PANEL_GAP,
    room: height - ROOM_ABOVE - (foot - top) * zoom - PANEL_GAP - PANEL_FOOT,
  };
};

/** How far down past `at`, a choice's own card or a path's row on it, the rest of the choice goes on; nothing for any other step. */
const pathsBelow = (
  { branches, groups, rules }: CanvasLayout,
  id: string,
  at: ReturnType<typeof boxOf>
): number => {
  const row = rules.find(({ key }) => key === id);
  const holder =
    row === undefined
      ? id
      : branches.find(({ rule }) => rule === row.task)?.step;
  const group = groups.find(({ step }) => step === holder);
  return group === undefined
    ? 0
    : Math.max(0, group.y + group.height - at.bottom);
};

/** How tall `panel` is with all it holds, not as where the last one stood let it be. */
const wholeHeight = (panel: HTMLElement): number => {
  panel.style.maxHeight = "none";
  const { offsetHeight } = panel;
  panel.style.maxHeight = "";
  return offsetHeight;
};

/** Where an open step's panel stands: beside its card, across a narrow frame under it (`under`), or under its block, as tall as `most`. */
interface PanelPlace {
  under: boolean;
  x: number;
  y: number;
  most?: number;
}

/** An open step's panel where it stands. */
const panelLook = ({ under, x, y, most }: PanelPlace) => [
  under && styles.stepSheet,
  place.at(x, y),
  most !== undefined && place.most(most),
];

/**
 * Keeps the open step's panel (`panel`) by its card in the frame
 * (`canvas`), at the page's own size whatever the zoom: under its block
 * where there is room for it below all that is drawn there, so it hides
 * nothing; else beside its card, at its end or its start; or under its card
 * across a frame too narrow for the two. Which, and the view making room for
 * it, is settled once, as it opens; then the panel follows its card. Under
 * its block it grows down from where it stands, then scrolls: what opens in
 * it never moves it.
 */
const usePanelPlace = (
  handle: PrimitiveHandle<typeof canvasBehaviour>,
  chosen: string | null,
  layout: CanvasLayout,
  rects: ReturnType<typeof rectsOf>,
  canvas: RefObject<HTMLElement | null>,
  panel: RefObject<HTMLDivElement | null>
): PanelPlace => {
  const [placed, setPlaced] = useState<PanelPlace>({
    under: false,
    x: PANEL_ROOM,
    y: PANEL_TOP,
  });
  // The step the view last made room for, and whether under its block: once
  // each time one opens, so saving a change to it moves nothing.
  const madeFor = useRef<{ id: string; below: boolean } | null>(null);
  // Where it stands on the drawing: another place as steps come and go.
  const at = chosen === null ? undefined : rects.get(chosen);
  useLayoutEffect(() => {
    if (chosen === null) {
      madeFor.current = null;
    }
    const frame = canvas.current;
    const editor = panel.current;
    if (
      frame === null ||
      editor === null ||
      chosen === null ||
      at === undefined
    ) {
      return nothing;
    }
    const { api } = handle;
    // Under a choice or a path of it, clear of all its paths.
    const rest = pathsBelow(layout, chosen, at);
    const restIn = ({ left, right }: CardPlace) =>
      (rest * (right - left)) / (at.right - at.left);
    const position = () => {
      const card = api.placeOf(chosen);
      if (card === undefined) {
        return;
      }
      const { width, height } = card.frame;
      const { offsetHeight } = editor;
      const under = tooNarrow(card);
      if (!under && madeFor.current?.below === true) {
        const { x, y } = belowBlock(layout, chosen, at, card);
        const top = Math.max(
          PANEL_TOP,
          Math.min(y, height - PANEL_FOOT - PANEL_LEAST)
        );
        const most = Math.min(PANEL_MOST, height - PANEL_FOOT - top);
        setPlaced((now) =>
          now.x === x && now.y === top && now.most === most
            ? now
            : { under, x, y: top, most }
        );
        return;
      }
      const wide = under ? PANEL_UNDER_W : PANEL_W;
      const end = card.right + PANEL_GAP;
      const start = card.left - PANEL_GAP - PANEL_W;
      const most = width - wide - PANEL_ROOM;
      // To the pixel: the view was moved for it to just fit.
      const beside = end > most + 1 && start >= PANEL_ROOM ? start : end;
      const middle = (card.left + card.right - wide) / 2;
      const next: PanelPlace = {
        under,
        x: Math.max(PANEL_ROOM, Math.min(most, under ? middle : beside)),
        y: Math.max(
          PANEL_TOP,
          Math.min(
            height - offsetHeight - PANEL_FOOT,
            under ? card.bottom + restIn(card) + PANEL_ROOM : card.top
          )
        ),
      };
      setPlaced((now) =>
        now.under === next.under &&
        now.x === next.x &&
        now.y === next.y &&
        now.most === undefined
          ? now
          : next
      );
    };
    const opens = madeFor.current?.id !== chosen;
    if (opens) {
      api.makeReadable(chosen);
    }
    const card = api.placeOf(chosen);
    if (card !== undefined && opens) {
      const narrow = tooNarrow(card);
      const { y, room } = belowBlock(layout, chosen, at, card);
      const below = !narrow && room >= PANEL_LEAST;
      madeFor.current = { id: chosen, below };
      // Opened with a key: on into it. Escape gives focus back to its card.
      if (sourceOf() === "keyboard") {
        panelIn(editor)?.focus({ preventScroll: true });
      }
      const tall = wholeHeight(editor);
      if (below) {
        const height = Math.min(room, PANEL_MOST, Math.max(tall, PANEL_LEAST));
        api.makeRoom(chosen, {
          width: 0,
          height: y - card.bottom + height + PANEL_FOOT,
        });
      } else {
        api.makeRoom(
          chosen,
          narrow
            ? {
                width: 0,
                height:
                  Math.min(tall, card.frame.height * PANEL_UNDER_SHARE) +
                  restIn(card) +
                  PANEL_ROOM +
                  PANEL_FOOT,
              }
            : { width: PANEL_W + PANEL_GAP + PANEL_ROOM, height: 0 }
        );
      }
    }
    position();
    // As the frame's or the panel's own size changes, and as the view moves.
    const sizes = new ResizeObserver(position);
    sizes.observe(frame);
    sizes.observe(editor);
    const moves = new MutationObserver(position);
    const world = frame.querySelector('[data-slot="workflow-canvas-world"]');
    if (world !== null) {
      moves.observe(world, { attributes: true, attributeFilter: ["style"] });
    }
    return () => {
      moves.disconnect();
      sizes.disconnect();
    };
  }, [at, canvas, chosen, handle, layout, panel]);
  return placed;
};

/** The canvas a tool stands on, for a window the tool opens (`useUnderFlow`). */
const CanvasContext = createContext<{
  api: PrimitiveHandle<typeof canvasBehaviour>["api"];
  box: RefObject<HTMLElement | null>;
  layout: CanvasLayout;
} | null>(null);

/**
 * Where a window that a tool on the canvas (`button`) opens stands under the
 * whole drawing, and how tall it may be there, so the two show together: the
 * view makes room for it once, as it opens. Undefined where there is no such
 * room, or on a phone: it then stands at its button. `tall` is how tall it is
 * with all it holds, where that is to show whole: undefined until that is
 * known, when nothing moves yet, and 0 where it may scroll.
 */
export const useUnderFlow = (
  button: RefObject<HTMLElement | null>,
  open: boolean,
  tall: number | undefined
): { x: number; y: number; most: number } | undefined => {
  const canvas = use(CanvasContext);
  // Kept as it closes, so it leaves from where it stood.
  const [placed, setPlaced] = useState<{
    x: number;
    y: number;
    most: number;
  }>();
  useLayoutEffect(() => {
    const frame = canvas?.box.current ?? null;
    if (!open || tall === undefined || canvas === null || frame === null) {
      return nothing;
    }
    const stand = () => {
      const { top, width, height } = frame.getBoundingClientRect();
      const clear = PANEL_FOOT + PANEL_ROOM;
      const tallest = Math.max(PANEL_MOST, tall);
      const foot =
        width < BESIDE_W
          ? undefined
          : canvas.api.makeRoomUnder({
              least: Math.max(PANEL_LEAST, tall),
              most: tallest,
              clear,
            });
      const x = button.current?.getBoundingClientRect().left;
      if (foot === undefined || x === undefined) {
        setPlaced(undefined);
        return;
      }
      const y = top + foot;
      const most = Math.min(tallest, height - clear - foot);
      setPlaced((now) =>
        now?.x === x && now.y === y && now.most === most ? now : { x, y, most }
      );
    };
    stand();
    // As the frame changes its size, and once it first has one.
    const sizes = new ResizeObserver(stand);
    sizes.observe(frame);
    return () => {
      sizes.disconnect();
    };
  }, [button, canvas, open, tall]);
  return placed;
};

/** The card of a found step in the canvas `box`. */
const cardIn = (
  box: HTMLElement | null,
  { id, task }: FoundStep
): HTMLElement | null =>
  [
    ...(box?.querySelectorAll<HTMLElement>(
      `[data-pointer="${CSS.escape(task.pointer)}"] > [data-slot="workflow-canvas-step"]`
    ) ?? []),
    // A choice's first path is on a row after its card.
  ].at(id === task.id ? 0 : -1) ?? null;

/** Every step drawn, as Find a step lists it: by its name, with the way it is on or else what it does. */
const useFoundSteps = (
  tasks: ReadonlyMap<string, DiagramTask>,
  { summaries, appOf }: Pick<Drawn, "summaries" | "appOf">
): ((layout: CanvasLayout) => FoundStep[]) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  const lineOf = useStepLine();
  const onWay = (kind: string, detail: string) => t`${kind} · ${detail}`;
  return ({ cards, rules, stages }) => {
    const ways = new Map(stages.map(({ id, way }) => [id, way]));
    const found = [
      ...cards.map((card) => ({
        ...card,
        id: card.task.id,
        name: stepName(card.task),
      })),
      // A branch's Yes is no step to find beside the branch itself.
      ...rules
        .filter(({ task }) => isNamed(task))
        .map((rule) => ({
          ...rule,
          id: rule.key,
          name: ruleName(rule.task),
        })),
    ];
    return found.map(({ id, name, task, stage }) => {
      const way = ways.get(stage) ?? null;
      const holder = way === null ? undefined : tasks.get(way.step);
      const line = summaries?.get(task.id) ?? lineOf(task, appOf(task));
      return {
        task,
        id,
        name,
        icon: kindIconOf(task),
        where:
          way === null || holder === undefined
            ? line
            : onWay(wayOf(holder, way.scope), stepName(holder)),
        line,
      };
    });
  };
};

/** Brings the block a test's run last came to into view where it stopped short: once, and again if that is known only later. */
const useStoppedView = (
  { api }: PrimitiveHandle<typeof canvasBehaviour>,
  { cards, stages }: CanvasLayout,
  trace: WorkflowCandidateTrace | undefined
): void => {
  const last = trace?.steps.at(-1)?.task;
  const on = cards.find(({ task }) => task.id === last)?.stage;
  const block = stages.find(({ id }) => id === on);
  const end =
    trace?.status === "failed" || trace?.status === "cancelled"
      ? `${trace.runId} ${on ?? ""}`
      : null;
  const shown = useRef<string | null>(null);
  useEffect(() => {
    if (end === null || block === undefined || end === shown.current) {
      return;
    }
    shown.current = end;
    api.show(boxOf(block));
  }, [api, block, end]);
};

/**
 * `editing` for the cards, which stays the same while what they show of it
 * does: what it does is asked of the latest, so a page that draws again, as a
 * step opens, draws no card again for new functions of the same meaning.
 * `onInsert` stays the one the cards were drawn with: an app's action is
 * described by core before it is added, and its place is one of that drawing,
 * not of a later draft's.
 */
const useSteadyEditing = (
  editing: CanvasEditing | undefined
): CanvasEditing | undefined => {
  const latest = useRef(editing);
  useLayoutEffect(() => {
    latest.current = editing;
  });
  const { locked = false, members, lackOf, onInsert, trace } = editing ?? {};
  const moves = editing?.onMove !== undefined;
  const addsPaths = editing?.onAddPath !== undefined;
  const movesPaths = editing?.onMovePath !== undefined;
  if (members === undefined || lackOf === undefined || onInsert === undefined) {
    return undefined;
  }
  return {
    locked,
    members,
    lackOf,
    ...(trace === undefined ? {} : { trace }),
    onInsert,
    onDuplicate: (task) => {
      latest.current?.onDuplicate(task);
    },
    onDelete: (task) => {
      latest.current?.onDelete(task);
    },
    onMove: moves
      ? (task, beside) => {
          latest.current?.onMove?.(task, beside);
        }
      : undefined,
    onAddPath: addsPaths
      ? (id) => {
          latest.current?.onAddPath?.(id);
        }
      : undefined,
    onMovePath: movesPaths
      ? (id, from, to) => {
          latest.current?.onMovePath?.(id, from, to);
        }
      : undefined,
  };
};

/** What a `+` says it does where it stands, and a question to Grasp for a step there. */
const useInsertWords = (
  diagram: WorkflowDiagram,
  tasks: ReadonlyMap<string, DiagramTask>,
  layout: CanvasLayout
) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  const ask = useAskInChat();
  /** Where `at` stands: the step it goes before or after, else the way it starts. */
  const placeAt = (at: InsertAt) => {
    const holder =
      at.step === null
        ? undefined
        : [...tasks.values()].find(({ pointer }) => pointer === at.step);
    const scope = holder?.scopes.find(
      ({ kind }) => scopePaths[kind] === at.path
    );
    const list = at.step === null ? diagram.tasks : (scope?.tasks ?? []);
    return {
      before: list[at.index],
      after: list[at.index - 1],
      way:
        holder === undefined
          ? undefined
          : wayOf(
              holder,
              layout.branches.find(
                ({ add }) => add?.step === at.step && add?.path === at.path
              )?.scope ??
                scope ??
                null
            ),
      holder,
    };
  };
  /** What a `+` at `at` says it does: where the step goes. */
  const insertWords = (at: InsertAt): string => {
    const { before, after, way } = placeAt(at);
    if (before !== undefined) {
      const name = stepName(before);
      return t`Add a step before ${name}`;
    }
    if (after !== undefined) {
      const name = stepName(after);
      return t`Add a step after ${name}`;
    }
    return way === undefined ? t`Add the first step` : t`Add a step to ${way}`;
  };
  /** Starts a question to Grasp for a step at `at`, for its builder to finish and send. */
  const askFor = (at: InsertAt) => {
    if (ask === undefined) {
      return;
    }
    const { before, after, way, holder } = placeAt(at);
    const words = insertWords(at);
    if (before !== undefined) {
      const { id } = before;
      const name = stepName(before);
      ask(t`Add a step before “${name}” (${id}) that `, words);
    } else if (after !== undefined) {
      const { id } = after;
      const name = stepName(after);
      ask(t`Add a step after “${name}” (${id}) that `, words);
    } else if (way !== undefined && holder !== undefined) {
      const { id } = holder;
      const name = stepName(holder);
      ask(t`Add a step to “${way}” of “${name}” (${id}) that `, words);
    } else {
      ask(t`Add a first step that `, words);
    }
  };
  return { insertWords, askFor: ask === undefined ? undefined : askFor };
};

/**
 * `diagram` on the canvas, named `label`. `onStep` opens a step and
 * `chosen` is the one open, whose `panel` stands beside its card.
 * `trigger` is what starts it, its first trigger's kind (null: by hand),
 * unset where the reader isn't told. `catalog` names the apps steps act in
 * and has their logos (none while it isn't read). `ending` says what the
 * End gives back. With `onTrigger` and `onEnd` what starts it and its
 * End open too, chosen as `START_ID` and `END_ID`. With `editing`, for its
 * builders, it offers to add a step wherever one can go and to duplicate
 * or delete each; without, it is read only.
 */
export const WorkflowCanvas = ({
  diagram,
  label,
  catalog,
  chosen,
  onStep,
  onTrigger,
  moreTriggers,
  startsBlocked,
  onEnd,
  ending,
  trigger,
  summaries,
  covered,
  deciders,
  unsaved,
  panel,
  run,
  editing,
  tools,
  notice,
  backOver = false,
}: {
  diagram: WorkflowDiagram;
  label: string;
  catalog: StepCatalog;
  chosen: string | null;
  /** Opens a step, by `id`: its own, or a choice's first path (`firstPathOf`). */
  onStep: (task: DiagramTask, id: string) => void;
  trigger?: TriggerKind | null;
  /** How many other triggers start it too. */
  moreTriggers?: number;
  /** Whether it is published and none of its triggers can start it. */
  startsBlocked?: boolean;
  /** What each step says of itself, by its ID (step-summaries.ts): for its builders, who may read the draft. */
  summaries?: ReadonlyMap<string, string>;
  /** The paths no run takes, whose summaries warn of it, by their step's ID (step-summaries.ts). */
  covered?: ReadonlySet<string>;
  /** Who decides each step that asks for approval, and for how long, by its ID (step-summaries.ts): under its question, where `summaries` has that. */
  deciders?: ReadonlyMap<string, string>;
  /** What holds something typed that isn't saved, its panel closed: steps by their ID, `START_ID` and `END_ID`. */
  unsaved?: readonly string[];
  /** The open step's panel, and how it closes: Escape in it or on its step, or its own close. */
  panel?: { content: ReactNode; onClose: () => void };
  /** Run, which starts the live workflow by hand, on its own at the end of its foot. */
  run?: ReactNode;
  /** Opens what starts it. */
  onTrigger?: () => void;
  /** Opens what it gives back, at its End. */
  onEnd?: () => void;
  /** What the End says it gives back. */
  ending?: string;
  /** For its builders: what adding, duplicating and deleting a step do. */
  editing?: CanvasEditing;
  /** More of its builders' tools, over its top left corner: Undo and Redo. */
  tools?: ReactNode;
  /** A word over its top, in the middle: what is happening to the draft. */
  notice?: ReactNode;
  /** Whether the page's way back floats over its top left corner, its tools then under it. */
  backOver?: boolean;
}) => {
  const { t } = useLingui();
  const help = useId();
  const startOf = useStartWords();
  const lineOf = useStartLine();
  const starts = startOf(trigger);
  const startTitle = lineOf(starts.title, moreTriggers, startsBlocked);
  // oxlint-disable-next-line react/hook-use-state -- one store for the canvas's life, never set
  const [hover] = useState(createHover);
  // Worked out here, not in a hook of its own, so the compiler keeps it
  // while the drawing and the language are the same.
  const ways = thenOf(
    diagram.tasks,
    t`Ends the workflow`,
    (task) => t`Then ${task}`,
    t`Next item`
  );
  const tasks = tasksById(diagram.tasks);
  // What is asked of an AI or a person takes a sentence, and a rule may.
  // Before the next hook: across one, the compiler keeps neither, and every
  // render would lay the drawing out anew.
  const tall = tallOf(tasks, { summaries, covered });
  const canvasBox = useRef<HTMLElement>(null);
  const roomAbove =
    backOver && tools !== undefined ? ROOM_ABOVE_TWO : ROOM_ABOVE;
  const { layout, sides } = useFramedLayout(
    canvasBox,
    diagram,
    {
      adding: editing !== undefined,
      pathing: editing?.onAddPath !== undefined,
      tall,
    },
    roomAbove
  );
  const path = testPathOf(layout, editing?.trace);
  const cards = new Map(layout.cards.map((card) => [card.task.id, card]));
  const rules = new Map(layout.rules.map((rule) => [rule.key, rule]));
  const rects = rectsOf(layout, onTrigger !== undefined, onEnd !== undefined);
  // A step deleted from its row's menu: where focus goes once it is gone.
  const refocus = useRef<{ gone: string; to: string | null } | null>(null);
  const handle = usePrimitive(canvasBehaviour, {
    rects,
    bounds: {
      left: layout.bounds.left - sides,
      top: layout.bounds.top,
      right: layout.bounds.right + sides,
      bottom: layout.bounds.bottom + ROOM,
    },
    roomAbove,
    chosen,
    unsaved,
    onOpen: (id: string) => {
      if (id === START_ID) {
        onTrigger?.();
        return;
      }
      if (id === END_ID) {
        onEnd?.();
        return;
      }
      const card = cards.get(id) ?? rules.get(id);
      if (card !== undefined) {
        // Only a named path opens apart from its step.
        onStep(card.task, isNamed(card.task) ? id : card.task.id);
      }
    },
    zoomWords: (zoom: number) => {
      const percent = Math.round(zoom * 100);
      return t`Zoom ${percent}%`;
    },
  });
  const branches = new Map<string, PlacedBranch[]>();
  for (const branch of layout.branches) {
    branches.set(branch.step, [...(branches.get(branch.step) ?? []), branch]);
  }
  const siblings: Drawn["siblings"] = new Map();
  const mayAdd = addable(layout);
  const collect = (list: DiagramTask[], owner: StepListAt) => {
    for (const [index, task] of list.entries()) {
      siblings.set(task.id, {
        before: list[index - 1],
        after: list[index + 1],
        addBefore: mayAdd({ ...owner, index }),
        addAfter: mayAdd({ ...owner, index: index + 1 }),
      });
      for (const { kind, tasks: inner } of task.scopes) {
        collect(inner, { step: task.pointer, path: scopePaths[kind] });
      }
    }
  };
  collect(diagram.tasks, topSteps);
  const { insertWords, askFor } = useInsertWords(diagram, tasks, layout);
  const changes = useSteadyEditing(editing);
  const adding: Adding | undefined =
    changes === undefined
      ? undefined
      : {
          ...changes,
          askFor,
          catalog,
        };
  const drawn: Drawn = {
    siblings,
    cards,
    rules,
    ways,
    appOf: (task) => stepAppOf(task.app, catalog),
    summaries,
    covered,
    deciders,
    groups: new Map(layout.groups.map(({ step, height }) => [step, height])),
    adds: new Map(layout.adds.map((add) => [add.after, add])),
    addPaths: new Map(layout.addPaths.map((add) => [add.step, add])),
    paths: pathPlaces(layout),
    branches,
    editing:
      adding === undefined
        ? undefined
        : {
            ...adding,
            onDelete: (task) => {
              refocus.current = {
                gone: task.id,
                to: neighbourOf(diagram.tasks, task.id),
              };
              adding.onDelete(task);
            },
          },
    path,
    hover,
  };
  const startable = onTrigger !== undefined;
  // A new drawing: nothing on it is pointed at yet, though a step being
  // carried still is, as when the move before it lands; and a step deleted
  // from its menu hands focus to the one beside it, or what starts it.
  useEffect(() => {
    const carried = hover.get()?.carried;
    hover.set(
      carried !== undefined && tasksById(diagram.tasks).has(carried)
        ? { carried }
        : null
    );
    const held = refocus.current;
    refocus.current = null;
    if (held === null) {
      return;
    }
    const ids = new Set(tasksById(diagram.tasks).keys());
    if (ids.has(held.gone)) {
      // Not deleted: asked first, or refused.
      return;
    }
    const to = held.to !== null && ids.has(held.to) ? held.to : undefined;
    if (to !== undefined) {
      handle.api.roving.focus(to);
    } else if (startable) {
      handle.api.roving.focus(START_ID);
    }
  }, [diagram, hover, handle, startable, refocus]);
  useStoppedView(handle, layout, editing?.trace);
  const foundIn = useFoundSteps(tasks, drawn);
  /** What `id` names, as a line does: a block, a loop's end, or the End. */
  const blockOf = (id: string): Box =>
    [layout.start, ...layout.stages, ...layout.loops].find(
      (box) => box.id === id
    ) ?? layout.end;
  const show = (box: Box) => handle.api.show(boxOf(box));
  // The open step's panel is beside it, not modal: Escape closes it only when
  // pressed in the panel or on the open step's row, and only once nothing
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
  // the frame. Only focus that went with the panel or its step: never
  // pulled from elsewhere, as Fit, which closed it, or the chat beside it
  // while the person types.
  const opened = useRef<string | null>(null);
  const panelPlace = usePanelPlace(
    handle,
    panel === undefined ? null : chosen,
    layout,
    rects,
    canvasBox,
    panelBox
  );
  useEffect(() => {
    if (chosen !== null) {
      opened.current = chosen;
      return;
    }
    const last = opened.current;
    opened.current = null;
    const at = document.activeElement;
    if (last === null || (at !== null && at !== document.body)) {
      return;
    }
    if (rects.has(last)) {
      handle.api.roving.focus(last);
      return;
    }
    handle.api.focusFirst();
  }, [chosen, handle, rects, opened]);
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
            <Stages stages={layout.stages} tasks={tasks} />
            <Ways
              chosen={chosen}
              editing={editing !== undefined}
              layout={layout}
              path={path}
              onOpen={(task) => {
                onStep(task, task.id);
              }}
              onShow={(box) => {
                show(box);
              }}
              tasks={tasks}
            />
            <Loops loops={layout.loops} />
            <Lines
              hover={editing === undefined ? undefined : hover}
              layout={layout}
              onGo={({ from, to }) => {
                // Where it leads, or back where it comes from.
                if (!show(blockOf(to))) {
                  show(blockOf(from));
                }
              }}
              path={path}
            />
            <EdgeCard
              box={layout.start}
              chosen={chosen === START_ID}
              id={START_ID}
              label={t`What starts it: ${startTitle}`}
              // Its panel says more; nothing where this reader isn't told how.
              line={trigger === undefined ? undefined : startTitle}
              mark={<Mark hint={starts.hint} icon={starts.icon} tone="start" />}
              pressable={startable}
              title={t({
                message: "Start",
                context: "where a workflow's run starts",
              })}
              unsaved={unsaved}
            />
            <EndCard
              chosen={chosen === END_ID}
              ending={ending}
              layout={layout}
              path={path}
              pressable={onEnd !== undefined}
              unsaved={unsaved}
            />
            <StepList
              drawn={drawn}
              label={t({
                message: "Steps",
                context: "a workflow's steps, drawn as a flow",
              })}
              tasks={diagram.tasks}
            />
            {adding === undefined ? null : (
              <Adders
                adding={adding}
                blank={diagram.tasks.length === 0}
                hover={hover}
                layout={layout}
                wordsOf={insertWords}
              />
            )}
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
      onPointerMove={() => {
        // No pointer moves while a step is carried: one carried still was
        // let go of after its card was drawn anew, which hears no end.
        if (hover.get()?.carried !== undefined) {
          hover.set(null);
        }
      }}
      ref={canvasBox}
      {...stylex.props(styles.canvas)}
    >
      <p id={help} {...stylex.props(visuallyHidden)}>
        {t`Each step is a button: the arrow keys go to the nearest step that way, and Enter opens it. Plus and minus zoom, 0 goes back to full size. Drag the ground or scroll to move around.`}
      </p>
      {frame}
      {/* Right after the steps, so Tab reaches it before the bar at its foot. */}
      {panel === undefined ? null : (
        <div
          ref={panelBox}
          {...stylex.props(styles.stepPanel, panelLook(panelPlace))}
        >
          {panel.content}
        </div>
      )}
      {/* A panel has the frame's room while a step is open. */}
      {panel === undefined
        ? (["left", "right", "top", "bottom"] as const).map((edge) => (
            <Beyond canvas={handle} edge={edge} key={edge} />
          ))
        : null}
      {/* oxlint-disable-next-line react/jsx-no-constructed-context-values -- compiled */}
      <CanvasContext value={{ api: handle.api, box: canvasBox, layout }}>
        <Top backOver={backOver} notice={notice} tools={tools} />
      </CanvasContext>
      {/* The whole drawing, nothing over it: the open step closes, as by its own Close. */}
      <Foot
        canvas={handle}
        find={{
          steps: foundIn(layout),
          onStep,
          focusOn: (found) =>
            // As pressing its card does: on into its panel from the keyboard.
            sourceOf() === "keyboard"
              ? panelIn(panelBox.current)
              : cardIn(canvasBox.current, found),
        }}
        onFit={panel?.onClose}
        run={run}
      />
    </section>
  );
};
