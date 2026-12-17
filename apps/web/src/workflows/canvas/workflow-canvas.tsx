import type {
  DiagramScope,
  DiagramTask,
  WorkflowDiagram,
} from "@grasp-os/shared/workflow-diagrams";
import type { TriggerKind } from "@grasp-os/shared/workflow-triggers";
import { Badge } from "@grasp-os/ui/components/badge";
import { Button } from "@grasp-os/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
import {
  CalendarIcon,
  ChevronRightIcon,
  CheckIcon,
  CircleMinusIcon,
  CopyIcon,
  EllipsisIcon,
  HourglassIcon,
  Icon,
  InboxIcon,
  LinkIcon,
  MailIcon,
  PlayIcon,
  PlusIcon,
  RepeatIcon,
  ScanIcon,
  ShieldAlertIcon,
  SparklesIcon,
  SplitIcon,
  TrashIcon,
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
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { usePart, usePrimitive } from "@ui-sdk/react/primitive";
import type { PrimitiveHandle } from "@ui-sdk/react/primitive";
import { useEffect, useId, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";

import { canvasBar } from "../../frame/canvas-bar.stylex.ts";
import type { ActionChoice, CallableMember } from "../workflow-edit.ts";
import { scopePaths } from "../workflow-edit.ts";
import { ActionPicker } from "./action-picker.tsx";
import type { LackOf } from "./action-picker.tsx";
import { canvasBehaviour } from "./canvas-behaviour.ts";
import { createHover, useHovered } from "./canvas-hover.ts";
import type { HoverStore } from "./canvas-hover.ts";
import { END_ID, ROW_H, endsRun, layoutOf } from "./canvas-layout.ts";
import type {
  CanvasLayout,
  InsertAt,
  PlacedAdd,
  PlacedAddBranch,
  PlacedBranch,
  PlacedCard,
  PlacedEnd,
  PlacedGap,
  PlacedHeading,
  PlacedInsert,
  PlacedStage,
} from "./canvas-layout.ts";
import { StepMark, stepAppOf } from "./step-app.tsx";
import type { StepApp, StepAppOf, StepCatalog } from "./step-app.tsx";
import { stepTones } from "./step-tones.styles.ts";

export { END_ID } from "./canvas-layout.ts";

/** The trigger's ID, as the canvas selects it. */
export const START_ID = "__start__";

/**
 * What a builder does on the canvas: adds a step where a `+` was
 * pressed (`onInsert`), duplicates or deletes one from its row's menu.
 * While `locked` (the draft is being changed elsewhere), nothing does.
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
}

// A workflow's canvas, read left to right in stages (canvas-layout.ts):
// what starts it on a stage of its own, its name, what it does and what
// starts it in pills; then each run of steps on a stage of its own, a
// frame round a card of rows, one row a step (its kind's mark on a tile,
// or the logo of the app it acts in, its name, and its kind and what it
// acts on in a quiet line), an Ask AI step on a row a touch taller with
// what it does under it. Rows stay plain: a kind shows only in its tile's
// quiet tint (step-tones.styles.ts), and the flow, its ports and what is
// open in Damsko's evergreen. A step that branches closes its stage with its
// ways, a row each with a port on the stage's edge, and each way's line
// goes on to the stages of its steps; curves join the ports to the stages
// they go on to. On the dotted ground, the canvas's tools over its top left
// corner (undo and redo, for its builders) and its zoom, then
// Run, on a bar at its foot; a step pressed opens its panel, docked at the
// end edge. The page's way back and its actions float over its top
// (frame/canvas-bar.tsx): what it lays there itself stands clear of them. It pans and zooms on the UI SDK (canvas-behaviour.ts).
//
// It ends at the End, at the far right, which every way that goes on
// joins; a stage whose last step always raises ends in a foot that says
// the run stops there, with no line on.
//
// Read only unless it is given `editing`, for a workflow's builders: then
// pointing at a row or a line lights the lines it joins and quiets the
// rest; each line has a `+` half way along (or at each end of a way's own
// part, and where ways meet), each gap between two rows one, each stage
// that doesn't branch a row that adds a step, a way with no steps a port
// that adds one, and a branching step a row that adds the way it may hold
// but doesn't yet; each opens the picker of what to add (action-picker.tsx).
// Each row has a menu that duplicates or deletes its step. The grip on
// each row is drawn for what moves them later; nothing drags yet.
//
// For a screen reader it is a list: the steps in the order the workflow
// reads, a step's ways as lists inside it, each named, and each step's
// row a button that says what it is and where it goes next. The stages,
// the lines, the ports and the ways' rows are drawn for the eye alone.

const REDUCED = media.reducedMotion;
const FORCED = media.forcedColors;
/** The page's card too narrow for its way back, a word and its actions on one line (frame/item-shell.tsx). */
const NARROW = "@container bar (width < 48rem)";

/** Room above the drawing, clear of what floats over the canvas's top, in screen pixels. */
const ROOM_ABOVE = 72;
/** The same with two rows of it: the page's way back over Undo and Redo. */
const ROOM_ABOVE_TWO = 120;

/** The flow's accent, for its lines and ports: a calm pine. */
// Opaque: where lines share a trunk, they read as one.
const FLOW = `color-mix(in oklab, ${colors.pine} 62%, ${colors.muted})`;

/** What is open on the canvas: a ring of the deeper mint, and the faintest wash of it. */
const CHOSEN = `color-mix(in oklab, ${colors.mintDeep} 55%, transparent)`;
const CHOSEN_WASH = `color-mix(in oklab, ${colors.mintDeep} 6%, ${colors.card})`;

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
  // Placed by the layout, in canvas units.
  placed: { position: "absolute", boxSizing: "border-box" },
  // A control placed on the canvas: over the drawing, the control filling it.
  control: { zIndex: 4, display: "flex" },
  fill: { width: "100%", height: "100%" },
  // Under a see-through button on a port: the port doesn't show through.
  plate: {
    borderRadius: `min(${radius.xl}, 11px)`,
    backgroundColor: colors.card,
  },
  // A stage: a recessed frame on the ground, its header over its panel.
  stage: {
    zIndex: 0,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: `color-mix(in oklab, ${colors.border} 80%, transparent)`,
      [FORCED]: "CanvasText",
    },
    borderRadius: radius.xl,
    cornerShape: radius.shape,
    backgroundColor: `color-mix(in oklab, ${colors.muted} 96%, ${colors.foreground})`,
  },
  stageHead: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingInline: space["3"],
    overflow: "hidden",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  stageHeadIcon: { display: "inline-flex", flexShrink: 0, opacity: 0.8 },
  panel: {
    position: "absolute",
    boxSizing: "border-box",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.border, [FORCED]: "CanvasText" },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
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
    strokeWidth: 1.5,
    strokeLinecap: "round",
  },
  arrow: { fill: { default: FLOW, [FORCED]: "CanvasText" } },
  // Where a line leaves a stage: a ring in the flow's tone, a dot in it.
  portOut: {
    position: "absolute",
    zIndex: 3,
    boxSizing: "border-box",
    width: 10,
    height: 10,
    translate: "-50% -50%",
    borderRadius: radius.full,
    backgroundColor: colors.card,
    backgroundImage: `radial-gradient(circle, ${FLOW} 0 2px, transparent 2.5px)`,
    boxShadow: `inset 0 0 0 1.5px ${FLOW}`,
    // Where shadows don't draw, an edge, so a port never hides a line's end.
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: { default: null, [FORCED]: "solid" },
    borderColor: { default: null, [FORCED]: "CanvasText" },
    pointerEvents: "none",
  },
  // Where a line enters a stage: a dot in the flow's tone on its edge.
  portIn: {
    position: "absolute",
    zIndex: 3,
    width: 5,
    height: 5,
    translate: "-50% -50%",
    borderRadius: radius.full,
    backgroundColor: { default: FLOW, [FORCED]: "CanvasText" },
    boxShadow: `0 0 0 1.5px ${colors.card}`,
    pointerEvents: "none",
  },
  // A step's row on its stage's panel.
  card: {
    zIndex: 1,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
    gap: space["2"],
    margin: 0,
    paddingInline: space["2"],
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: { default: null, [FORCED]: "solid" },
    borderColor: { default: null, [FORCED]: "CanvasText" },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in oklab, ${colors.muted} 80%, transparent)`,
    },
    color: colors.foreground,
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: 0,
    transitionProperty: {
      default: "background-color, box-shadow",
      [REDUCED]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // An Ask AI step: room for what it does under its name, and the
  // faintest edge of its tile's lavender; no wash of its own.
  cardAi: {
    paddingBlock: space["2"],
    justifyContent: "flex-start",
    boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${colors.lavender} 12%, ${colors.border})`,
  },
  // Opened: a quiet ring of evergreen, the faintest wash of it.
  cardChosen: {
    backgroundColor: {
      default: CHOSEN_WASH,
      ":hover": `color-mix(in oklab, ${colors.mintDeep} 9%, ${colors.card})`,
    },
    boxShadow: `inset 0 0 0 1.5px ${CHOSEN}`,
    borderWidth: { default: null, [FORCED]: 2 },
    borderColor: { default: null, [FORCED]: "Highlight" },
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  // While its builders edit: the words end before the row's menu (24px,
  // 6px in from the card's end), so a long line never runs under it.
  headMenu: { paddingInlineEnd: space["6"] },
  // Six dots, for the hand that will move the row: drawn, never an icon.
  grip: {
    flexShrink: 0,
    width: 6,
    height: 10,
    marginInlineEnd: -2,
    backgroundImage: `radial-gradient(circle, ${colors.mutedForeground} 0 1px, transparent 1.25px)`,
    backgroundSize: "3px 3.5px",
    opacity: { default: 0.45, [FORCED]: 1 },
  },
  // A step's mark on its tile, tinted by its kind (stepTones), a hairline
  // round it so a white one still stands off its row.
  tile: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: size.avatarSm,
    height: size.avatarSm,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    boxShadow: `inset 0 0 0 1px color-mix(in oklab, ${colors.foreground} 7%, transparent)`,
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: { default: null, [FORCED]: "solid" },
    borderColor: { default: null, [FORCED]: "CanvasText" },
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
  subtitle: {
    maxWidth: "100%",
    overflow: "hidden",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  guard: { display: "inline-flex", marginBlockStart: space["1"] },
  // What an Ask AI step does, under its name: two lines at most.
  summary: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    paddingInlineStart: `calc(6px + ${size.avatarSm} + 2 * ${space["2"]} - 2px)`,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  // The caption over a branching step's ways.
  heading: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingInlineStart: space["1"],
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.mutedForeground,
    pointerEvents: "none",
  },
  // A way's row: on the rail, its name in a pill, its line on to its port.
  branch: {
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    paddingInlineStart: 26,
    pointerEvents: "none",
  },
  rail: {
    position: "absolute",
    insetInlineStart: 10,
    width: 1,
    backgroundColor: { default: colors.border, [FORCED]: "CanvasText" },
  },
  railTo: (top: number, bottom: string) => ({
    insetBlockStart: top,
    insetBlockEnd: bottom,
  }),
  tick: {
    position: "absolute",
    insetBlockStart: "50%",
    insetInlineStart: 10,
    width: 12,
    height: 1,
    backgroundColor: { default: colors.border, [FORCED]: "CanvasText" },
  },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "75%",
    height: 24,
    paddingInlineStart: space["2"],
    paddingInlineEnd: space["1"],
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.border, [FORCED]: "CanvasText" },
    borderRadius: radius.full,
    backgroundColor: colors.card,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
    whiteSpace: "nowrap",
  },
  pillName: {
    overflow: "hidden",
    marginInlineStart: space["1"],
    textOverflow: "ellipsis",
  },
  pillChevron: { display: "inline-flex", color: colors.pine },
  // The way taken when no other is: a quiet word, no pill.
  fallback: {
    paddingInline: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
  },
  lead: {
    flexGrow: 1,
    minWidth: space["4"],
    height: 1,
    marginInlineStart: space["2"],
    backgroundColor: { default: colors.border, [FORCED]: "CanvasText" },
  },
  // What starts it, on its stage's panel.
  start: {
    display: "flex",
    flexDirection: "column",
    gap: space["2"],
    padding: space["3"],
    overflow: "hidden",
  },
  startTitle: {
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
  },
  startHint: {
    display: "-webkit-box",
    WebkitBoxOrient: "vertical",
    WebkitLineClamp: 2,
    overflow: "hidden",
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  startPills: { display: "flex", flexWrap: "wrap", gap: space["1"] },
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
  // A step's panel, docked at the canvas's end edge, under the page's
  // actions there.
  stepPanel: {
    position: "absolute",
    zIndex: 20,
    insetBlockStart: {
      default: canvasBar.under,
      [media.maxLg]: canvasBar.underNarrow,
    },
    insetInlineEnd: space["4"],
    insetBlockEnd: space["4"],
    width: size.sidePanelWidth,
    maxWidth: `calc(100% - 2 * ${space["4"]})`,
    display: "flex",
    flexDirection: "column",
    userSelect: "text",
  },
  // Lines while a builder points: those joined light up, the rest go quiet.
  lineQuiet: { opacity: 0.35 },
  lineLit: { strokeWidth: 2 },
  lineEase: {
    transitionProperty: {
      default: "opacity, stroke, stroke-width",
      [REDUCED]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // A way with no steps, run on past them: dashed and muted, until lit.
  bypass: {
    stroke: {
      default: `color-mix(in oklab, ${colors.mutedForeground} 55%, transparent)`,
      [FORCED]: "CanvasText",
    },
    strokeDasharray: "4 4",
  },
  bypassLit: { stroke: { default: FLOW, [FORCED]: "CanvasText" } },
  arrowQuiet: {
    fill: {
      default: `color-mix(in oklab, ${colors.mutedForeground} 55%, transparent)`,
      [FORCED]: "CanvasText",
    },
  },
  // What a pointer takes on a line: wide, unseen.
  hit: {
    fill: "none",
    stroke: "transparent",
    strokeWidth: 16,
    pointerEvents: "stroke",
  },
  // A line's `+`: shown while its line is pointed at, or it has focus.
  insert: {
    zIndex: 6,
    display: "grid",
    placeItems: "center",
    boxSizing: "border-box",
    width: 20,
    height: 20,
    margin: 0,
    padding: 0,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: FLOW, [FORCED]: "CanvasText" },
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    color: { default: FLOW, [FORCED]: "CanvasText" },
    cursor: "pointer",
    translate: "-50% -50%",
    opacity: { default: 0, ":hover": 1, ":focus-visible": 1 },
    scale: { default: 0.85, ":hover": 1, ":focus-visible": 1 },
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: 2,
    transitionProperty: { default: "opacity, scale", [REDUCED]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  shown: { opacity: 1, scale: 1 },
  // The gap between two rows: an accent hairline and a small `+` pill, shown
  // while pointed at or focused.
  gap: {
    zIndex: 4,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: { default: FLOW, [FORCED]: "CanvasText" },
    cursor: "pointer",
    opacity: { default: 0, ":hover": 1, ":focus-visible": 1 },
    borderRadius: radius.md,
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineColor: { default: null, [FORCED]: "Highlight" },
    outlineOffset: 1,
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
  gapPill: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    width: 28,
    height: 16,
    borderRadius: radius.full,
    backgroundColor: { default: FLOW, [FORCED]: "Highlight" },
    color: { default: colors.card, [FORCED]: "HighlightText" },
    boxShadow: shadow.sm,
  },
  // A row's menu, at its end: shown while its row is pointed at, open or focused.
  rowMenu: {
    opacity: { default: 0, ":focus-within": 1, ":hover": 1 },
    transitionProperty: { default: "opacity", [REDUCED]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  // The foot of a stage that stops the run.
  stop: {
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    paddingInline: space["2"],
    borderTopWidth: 1,
    borderTopStyle: "dashed",
    borderTopColor: { default: colors.border, [FORCED]: "CanvasText" },
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
  },
  stopCode: {
    overflow: "hidden",
    fontFamily: font.mono,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // A try's way when it fails: a warmer edge than the others.
  pillCatch: {
    borderColor: {
      default: `color-mix(in oklab, ${colors.warning} 35%, ${colors.border})`,
      [FORCED]: "CanvasText",
    },
    backgroundColor: `color-mix(in oklab, ${colors.warningSubtle} 40%, ${colors.card})`,
  },
  // Where it ends: a compact card past everything, level with the stages'
  // headers, in the same frame as a stage's panel.
  end: {
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    margin: 0,
    paddingInline: space["3"],
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: { default: colors.border, [FORCED]: "CanvasText" },
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.card,
    boxShadow: shadow.sm,
    color: colors.foreground,
    font: "inherit",
    textAlign: "start",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
    outlineOffset: 2,
    transitionProperty: {
      default: "background-color, box-shadow",
      [REDUCED]: "none",
    },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  endPressable: {
    cursor: "pointer",
    backgroundColor: {
      default: colors.card,
      ":hover": `color-mix(in oklab, ${colors.muted} 60%, ${colors.card})`,
    },
  },
  endChosen: {
    backgroundColor: CHOSEN_WASH,
    boxShadow: `inset 0 0 0 1px ${CHOSEN}, ${shadow.sm}`,
    borderColor: {
      default: CHOSEN,
      [FORCED]: "Highlight",
    },
    borderWidth: { default: 1, [FORCED]: 2 },
  },
  // A solid green disc with a white tick: the run's good end.
  endTile: {
    display: "grid",
    placeItems: "center",
    flexShrink: 0,
    width: 22,
    height: 22,
    borderRadius: radius.full,
    backgroundColor: { default: colors.successFill, [FORCED]: "CanvasText" },
    color: { default: colors.successFillForeground, [FORCED]: "Canvas" },
    [iconVars.size]: "14px",
    [iconVars.stroke]: "2.5",
  },
  // What starts it, as a button for its builders.
  startPress: {
    position: "absolute",
    inset: 0,
    margin: 0,
    borderWidth: 0,
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: {
      default: "transparent",
      ":hover": `color-mix(in oklab, ${colors.muted} 50%, transparent)`,
    },
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `${size.ringWidth} solid ${colors.ring}`,
    },
  },
  // Over what starts it, so a see-through wash.
  startChosen: {
    backgroundColor: `color-mix(in oklab, ${colors.mintDeep} 6%, transparent)`,
    boxShadow: `inset 0 0 0 1.5px ${CHOSEN}`,
    borderWidth: { default: null, [FORCED]: 2 },
    borderStyle: { default: null, [FORCED]: "solid" },
    borderColor: { default: null, [FORCED]: "Highlight" },
  },
});

// The layout's places come in as values: StyleX reads only its own file's constants.
const place = stylex.create({
  at: (x: number, y: number) => ({ left: x, top: y }),
  size: (width: number, height: number) => ({ width, height }),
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
  raise: CircleMinusIcon,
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
      kind: t({ message: "Stop", context: "a workflow step that ends it" }),
      line: t`Stop · Ends the run and says why`,
      hint: t`Ends the run and says why.`,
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

/** A step's name, from its ID and its title: the title, else the ID in words. */
export const stepTitle = (
  id: string,
  title: string | null | undefined
): string =>
  title === null || title === undefined || title.trim() === ""
    ? humanized(id)
    : title;

/** A step's name: its title, else its ID in words. */
export const stepName = (task: DiagramTask): string =>
  stepTitle(task.id, task.label);

/** What a way of a step is called, on its row and as the list inside it. */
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
 * What a way of `task` is called: as `useScopeWords` says, but the way
 * none of its named cases takes reads "Otherwise", not "No".
 */
const useWayWords = (): ((
  task: DiagramTask,
  scope: DiagramScope
) => string) => {
  const { t } = useLingui();
  const scopeOf = useScopeWords();
  return (task, scope) =>
    scope.kind === "else" &&
    task.scopes.some(({ kind, name }) => kind === "then" && name !== null)
      ? t`Otherwise`
      : scopeOf(scope);
};

/** What a step's tile is tinted as (step-tones.styles.ts). */
export type StepTone = keyof typeof stepTones;

/** The tone of a step of `kind`: `app` where its tile shows a mark the product draws, `logo` where a picture. */
export const toneOf = (kind: string, app: StepApp | undefined): StepTone => {
  if (app?.logo !== undefined) {
    return "mark" in app.logo ? "app" : "logo";
  }
  if (kind === "generate") {
    return "ai";
  }
  return kind === "decide" ? "person" : "plain";
};

/**
 * A row's mark on a tile of its kind's tone: the logo of the app it acts
 * in, else its kind's icon; what such a step does under the pointer.
 */
const Mark = ({
  icon,
  hint,
  app,
  tone,
}: {
  icon: IconData;
  hint?: string;
  app?: StepApp;
  tone: StepTone;
}) => (
  // What such a step does shows under the pointer as the browser's own
  // hint; a screen reader hears it with the step (its description). The
  // tile itself is for the eye: no control, no name in the step's name.
  // The app's name is in the quiet line.
  <span
    aria-hidden="true"
    title={hint}
    {...stylex.props(styles.tile, stepTones[tone])}
  >
    <StepMark app={app} icon={icon} tile="sm" />
  </span>
);

/** What starts it, as its stage says: by its first trigger's kind. */
interface StartWords {
  title: string;
  hint?: string;
  icon: IconData;
  /** What starts it, in pills under what it does. */
  pills: { icon: IconData; words: string }[];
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
        pills: [],
      };
    }
    if (trigger === null) {
      return {
        title: t`By hand or from a chat`,
        hint: t`Someone starts it, here or by asking Grasp.`,
        icon: PlayIcon,
        pills: [
          {
            icon: PlayIcon,
            words: t({ message: "By hand", context: "what starts a workflow" }),
          },
        ],
      };
    }
    const kinds: Record<TriggerKind, StartWords> = {
      schedule: {
        title: t`On a schedule`,
        hint: t`Starts the workflow at set times, in your time zone.`,
        icon: CalendarIcon,
        pills: [{ icon: CalendarIcon, words: t`Schedule` }],
      },
      email: {
        title: t`When an email arrives`,
        hint: t`Mail sent to the workflow's own address starts it.`,
        icon: InboxIcon,
        pills: [{ icon: InboxIcon, words: t`Email` }],
      },
      connector: {
        title: t`New mail or a new file`,
        hint: t`Starts when a new message or file arrives in a connected account.`,
        icon: MailIcon,
        // Product names: never translated.
        pills: [
          { icon: MailIcon, words: "Google" },
          { icon: MailIcon, words: "Microsoft 365" },
        ],
      },
      webhook: {
        title: t`From a webhook`,
        hint: t`Another system calls an address an admin made.`,
        icon: LinkIcon,
        pills: [{ icon: LinkIcon, words: t`Webhook` }],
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
 * A step's row: a button that opens it, one tab stop among them all,
 * pressed while it is the step open (canvas-behaviour.ts `chosen`).
 */
const StepCard = ({
  card,
  described,
  app,
  hover,
}: {
  card: PlacedCard;
  /** The ID of the words that say what it is and where it goes. */
  described: string;
  app: StepApp | undefined;
  /** While the canvas edits: where pointing at it is kept. */
  hover?: HoverStore;
}) => {
  const { t } = useLingui();
  const lineOf = useStepLine();
  const kindOf = useKindWords();
  const { task } = card;
  const ai = card.look === "ai";
  const { hint } = kindOf(task.kind);
  const pointed = { stage: card.stage, step: task.id };
  const shut = stylex.props(
    styles.placed,
    styles.card,
    ai && styles.cardAi,
    place.at(card.x, card.y),
    place.size(card.width, card.height)
  );
  const open = stylex.props(
    styles.placed,
    styles.card,
    ai && styles.cardAi,
    styles.cardChosen,
    place.at(card.x, card.y),
    place.size(card.width, card.height)
  );
  return usePart(
    canvasBehaviour,
    "step",
    { value: task.id },
    {
      "aria-describedby": described,
      ...(hover === undefined
        ? {}
        : {
            onPointerEnter: () => {
              hover.set(pointed);
            },
            onPointerLeave: () => {
              hover.leave(pointed);
            },
          }),
      className: ({ chosen }: { chosen: boolean }) =>
        (chosen ? open : shut).className,
      style: ({ chosen }: { chosen: boolean }) => (chosen ? open : shut).style,
      children: (
        <>
          <span
            {...stylex.props(
              styles.head,
              hover !== undefined && styles.headMenu
            )}
          >
            {hover === undefined ? null : (
              // The hand that will move the row: only for its builders.
              <span aria-hidden="true" {...stylex.props(styles.grip)} />
            )}
            <Mark
              app={app}
              hint={hint}
              icon={kindIconOf(task.kind)}
              tone={toneOf(task.kind, app)}
            />
            <span {...stylex.props(styles.words)}>
              <span {...stylex.props(styles.title)}>{stepName(task)}</span>
              <span {...stylex.props(styles.subtitle)}>
                {lineOf(task, app)}
              </span>
              {task.guarded ? (
                // Said in its description: for the eye here.
                <span aria-hidden="true" {...stylex.props(styles.guard)}>
                  <Badge size="sm" variant="secondary">
                    {t`Only if its condition holds`}
                  </Badge>
                </span>
              ) : null}
            </span>
          </span>
          {ai && hint !== undefined ? (
            // Said in its description: for the eye here.
            <span aria-hidden="true" {...stylex.props(styles.summary)}>
              {hint}
            </span>
          ) : null}
        </>
      ),
    },
    "button"
  );
};

/** What the drawing needs to draw a step. */
interface Drawn {
  cards: ReadonlyMap<string, PlacedCard>;
  ways: ThenOf;
  chosen: string | null;
  appOf: StepAppOf;
  /** The rows that add a step after each step, by its ID. */
  adds: ReadonlyMap<string, PlacedAdd>;
  /** The rows that add a way to each branching step, by its ID. */
  addBranches: ReadonlyMap<string, PlacedAddBranch>;
  /** Each branching step's ways, by its ID. */
  branches: ReadonlyMap<string, PlacedBranch[]>;
  editing: CanvasEditing | undefined;
  hover: HoverStore;
}

/** A control at `x`, `y`, `width` by `height` on the canvas. */
const Placed = ({
  x,
  y,
  width,
  height,
  plate = false,
  children,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
  /** Solid under its control, which is see-through. */
  plate?: boolean;
  children: ReactNode;
}) => (
  <span
    {...stylex.props(
      styles.placed,
      styles.control,
      plate && styles.plate,
      place.at(x, y),
      place.size(width, height)
    )}
  >
    {children}
  </span>
);

/** A row that adds a step after the stage's last, while the canvas edits. */
const AddStep = ({
  add,
  after,
  editing,
}: {
  add: PlacedAdd;
  after: string;
  editing: CanvasEditing;
}) => {
  const { t } = useLingui();
  return (
    <Placed height={add.height} width={add.width} x={add.x} y={add.y}>
      <ActionPicker
        lackOf={editing.lackOf}
        locked={editing.locked}
        members={editing.members}
        onPick={(choice) => {
          editing.onInsert(add.at, choice);
        }}
      >
        {() => (
          <Button
            aria-label={t`Add a step after ${after}`}
            disabled={editing.locked}
            size="sm"
            style={styles.fill}
            variant="outline"
          >
            <Icon icon={PlusIcon} />
            {t`Add step`}
          </Button>
        )}
      </ActionPicker>
    </Placed>
  );
};

/** A row's menu, at its end: duplicate or delete its step. */
const RowMenu = ({
  card,
  name,
  editing,
  hover,
  chosen,
}: {
  card: PlacedCard;
  name: string;
  editing: CanvasEditing;
  hover: HoverStore;
  chosen: boolean;
}) => {
  const { t } = useLingui();
  const { task } = card;
  const pointed = useHovered(hover, (now) => now?.step === task.id);
  const [open, setOpen] = useState(false);
  const top = card.y + (Math.min(card.height, ROW_H) - 24) / 2;
  return (
    <Placed height={24} width={24} x={card.x + card.width - 30} y={top}>
      <span
        onPointerEnter={() => {
          hover.set({ stage: card.stage, step: task.id });
        }}
        onPointerLeave={() => {
          hover.leave({ stage: card.stage, step: task.id });
        }}
        {...stylex.props(
          styles.fill,
          styles.rowMenu,
          (pointed || open || chosen) && styles.shown
        )}
      >
        <DropdownMenu onOpenChange={setOpen} open={open && !editing.locked}>
          <DropdownMenuTrigger asChild>
            <Button
              aria-label={t`More for ${name}`}
              disabled={editing.locked}
              focusableWhenDisabled
              size="icon-xs"
              style={styles.fill}
              variant="ghost"
            >
              <Icon icon={EllipsisIcon} />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            <DropdownMenuItem
              icon={CopyIcon}
              onSelect={() => {
                editing.onDuplicate(task);
              }}
            >
              {t`Duplicate`}
            </DropdownMenuItem>
            <DropdownMenuItem
              icon={TrashIcon}
              onSelect={() => {
                editing.onDelete(task);
              }}
              variant="destructive"
            >
              {t`Delete`}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </Placed>
  );
};

/**
 * Steps in the order the workflow reads them, as a list: each step's row,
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
  const wayOf = useWayWords();
  const kindOf = useKindWords();
  const said = useId();
  const card = drawn.cards.get(task.id);
  const add = drawn.adds.get(task.id);
  const addBranch = drawn.addBranches.get(task.id);
  const { editing } = drawn;
  const name = stepName(task);
  const chosen = drawn.chosen === task.id;
  return (
    <li aria-label={name} data-pointer={task.pointer}>
      {card === undefined ? null : (
        <StepCard
          app={drawn.appOf(task)}
          card={card}
          described={said}
          hover={editing === undefined ? undefined : drawn.hover}
        />
      )}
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
      {card === undefined || editing === undefined ? null : (
        <RowMenu
          card={card}
          chosen={chosen}
          editing={editing}
          hover={drawn.hover}
          name={name}
        />
      )}
      {add === undefined || editing === undefined ? null : (
        <AddStep add={add} after={name} editing={editing} />
      )}
      {editing === undefined
        ? null
        : drawn.branches
            .get(task.id)
            ?.filter(({ empty }) => empty)
            .map((branch) => {
              const way = wayOf(task, branch.scope);
              return (
                <Placed
                  height={22}
                  key={branch.id}
                  plate
                  width={22}
                  x={branch.port.x - 11}
                  y={branch.port.y - 11}
                >
                  <ActionPicker
                    lackOf={editing.lackOf}
                    locked={editing.locked}
                    members={editing.members}
                    onPick={(choice) => {
                      editing.onInsert({ ...branch.list, index: 0 }, choice);
                    }}
                    side="right"
                  >
                    {() => (
                      <Button
                        aria-label={t`Add a step to ${way}`}
                        disabled={editing.locked}
                        focusableWhenDisabled
                        size="icon-xs"
                        style={styles.fill}
                        variant="outline"
                      >
                        <Icon icon={PlusIcon} />
                      </Button>
                    )}
                  </ActionPicker>
                </Placed>
              );
            })}
      {addBranch === undefined || editing === undefined ? null : (
        <Placed
          height={addBranch.height - 8}
          width={addBranch.width - 26}
          x={addBranch.x + 26}
          y={addBranch.y + 4}
        >
          <ActionPicker
            lackOf={editing.lackOf}
            locked={editing.locked}
            members={editing.members}
            onPick={(choice) => {
              editing.onInsert(addBranch.at, choice);
            }}
          >
            {() => (
              <Button
                aria-label={t`Add a way to ${name}`}
                disabled={editing.locked}
                size="sm"
                style={styles.fill}
                variant="ghost"
              >
                <Icon icon={PlusIcon} />
                {t`Add branch`}
              </Button>
            )}
          </ActionPicker>
        </Placed>
      )}
      {task.scopes.map((scope) => (
        <StepList
          drawn={drawn}
          key={`${scope.kind} ${scope.name ?? ""}`}
          label={wayOf(task, scope)}
          tasks={scope.tasks}
        />
      ))}
    </li>
  );
};

/** A stage's frame: its header over its panel. For the eye: its rows say what it holds. */
const StageFrame = ({
  stage,
  label,
  icon,
  hidden = true,
  children,
}: {
  stage: PlacedStage;
  label: string;
  icon: IconData;
  hidden?: boolean;
  children?: ReactNode;
}) => (
  <div
    aria-hidden={hidden ? "true" : undefined}
    {...stylex.props(
      styles.placed,
      styles.stage,
      place.at(stage.x, stage.y),
      place.size(stage.width, stage.height)
    )}
  >
    <span
      {...stylex.props(
        styles.stageHead,
        place.size(stage.width, stage.panel.y - stage.y)
      )}
    >
      <span {...stylex.props(styles.stageHeadIcon)}>
        <Icon icon={icon} />
      </span>
      {label}
    </span>
    <div
      {...stylex.props(
        styles.panel,
        place.at(stage.panel.x - stage.x - 1, stage.panel.y - stage.y - 1),
        place.size(stage.panel.width, stage.panel.height)
      )}
    >
      {children}
    </div>
  </div>
);

/** A branching step's ways, as rows on its stage, each on to its port: for the eye alone. */
const Ways = ({
  layout,
  tasks,
}: {
  layout: CanvasLayout;
  tasks: ReadonlyMap<string, DiagramTask>;
}) => {
  const { t } = useLingui();
  const wayOf = useWayWords();
  /** The caption over a branching step's ways, by what branches. */
  const captionOf = (kind: string): { icon: IconData; words: string } => {
    if (kind === "forEach") {
      return { icon: RepeatIcon, words: t`For each item` };
    }
    if (kind === "try") {
      return { icon: ShieldAlertIcon, words: t`Try / On failure` };
    }
    return {
      icon: SplitIcon,
      words: t({
        message: "Branches",
        context: "the ways a workflow step goes on, on its canvas",
      }),
    };
  };
  return (
    <>
      {layout.headings.map((heading: PlacedHeading) => {
        const caption = captionOf(heading.kind);
        return (
          <span
            aria-hidden="true"
            key={heading.step}
            {...stylex.props(
              styles.placed,
              styles.heading,
              place.at(heading.x, heading.y),
              place.size(heading.width, heading.height)
            )}
          >
            <Icon icon={caption.icon} />
            {caption.words}
          </span>
        );
      })}
      {layout.branches.map((branch) => {
        const task = tasks.get(branch.step);
        if (task === undefined) {
          return null;
        }
        const name = wayOf(task, branch.scope);
        return (
          <span
            aria-hidden="true"
            key={branch.id}
            {...stylex.props(
              styles.placed,
              styles.branch,
              place.at(branch.x, branch.y),
              place.size(branch.width, branch.height)
            )}
          >
            <span
              {...stylex.props(
                styles.rail,
                styles.railTo(
                  branch.index === 0 ? -8 : -4,
                  branch.last ? "50%" : "0px"
                )
              )}
            />
            <span {...stylex.props(styles.tick)} />
            {branch.scope.kind === "else" ? (
              <span {...stylex.props(styles.fallback)}>{name}</span>
            ) : (
              <span
                {...stylex.props(
                  styles.pill,
                  branch.scope.kind === "catch" && styles.pillCatch
                )}
              >
                <span {...stylex.props(styles.grip)} />
                <span {...stylex.props(styles.pillName)}>{name}</span>
                <span {...stylex.props(styles.pillChevron)}>
                  <Icon icon={ChevronRightIcon} />
                </span>
              </span>
            )}
            <span {...stylex.props(styles.lead)} />
          </span>
        );
      })}
    </>
  );
};

/** A line's arrowhead, in the flow's tone or quiet. */
const Dart = ({ id, quiet }: { id: string; quiet: boolean }) => (
  <marker
    id={id}
    markerHeight={8}
    markerUnits="userSpaceOnUse"
    markerWidth={8}
    orient="auto"
    refX={3.5}
    refY={4}
    viewBox="0 0 8 8"
  >
    <path
      d="M 0.5 1 L 7.2 4 L 0.5 7 L 2 4 z"
      {...stylex.props(quiet ? styles.arrowQuiet : styles.arrow)}
    />
  </marker>
);

/** Whether `line` joins the stage or is the line pointed at. */
const lights = (
  line: CanvasLayout["lines"][number],
  stage: string | null,
  id: string | null
): boolean => line.id === id || (stage !== null && line.keys.includes(stage));

/** No store: a canvas that doesn't edit never points. */
const noHover = createHover();

/**
 * The lines and the ports they leave and enter by: for the eye alone.
 * While the canvas edits (`hover`), each line takes the pointer on a wide
 * unseen stroke, and pointing lights the lines it joins.
 */
const Lines = ({
  layout,
  hover,
}: {
  layout: CanvasLayout;
  hover?: HoverStore;
}) => {
  const arrow = useId();
  const quiet = useId();
  const store = hover ?? noHover;
  const stage = useHovered(store, (now) => now?.stage ?? null);
  const lineId = useHovered(store, (now) => now?.line ?? null);
  const pointed = useHovered(store, (now) => now !== null);
  const editing = hover !== undefined;
  return (
    <>
      <svg aria-hidden="true" {...stylex.props(styles.lines)}>
        <defs>
          {/*
            A dart, on the line's end (ARROW_STOP short of the stage's
            edge, canvas-layout.ts): its notch covers the line's round cap,
            its tip stops just outside the entry port's halo.
          */}
          <Dart id={arrow} quiet={false} />
          <Dart id={quiet} quiet />
        </defs>
        {layout.lines.map((line) => {
          const lit = editing && lights(line, stage, lineId);
          return (
            <path
              d={line.d}
              key={line.id}
              markerEnd={`url(#${line.bypass && !lit ? quiet : arrow})`}
              {...stylex.props(
                styles.line,
                styles.lineEase,
                line.bypass && styles.bypass,
                line.bypass && lit && styles.bypassLit,
                lit && styles.lineLit,
                editing && pointed && !lit && styles.lineQuiet
              )}
            />
          );
        })}
        {hover === undefined
          ? null
          : layout.lines.map((line) => (
              <path
                d={line.d}
                key={`${line.id}:hit`}
                onPointerEnter={() => {
                  hover.set({ line: line.id });
                }}
                onPointerLeave={() => {
                  hover.leave({ line: line.id });
                }}
                {...stylex.props(styles.hit)}
              />
            ))}
      </svg>
      {layout.ports.map(({ id, x, y, side }) => (
        <span
          aria-hidden="true"
          key={id}
          {...stylex.props(
            side === "out" ? styles.portOut : styles.portIn,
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
  always = false,
}: {
  insert: PlacedInsert;
  label: string;
  editing: CanvasEditing;
  hover: HoverStore;
  /** Shown at rest too: the one place a step can go, in a workflow with none. */
  always?: boolean;
}) => {
  const pointed = useHovered(
    hover,
    (now) => now?.line !== undefined && insert.lines.includes(now.line)
  );
  const [line] = insert.lines;
  return (
    <ActionPicker
      lackOf={editing.lackOf}
      locked={editing.locked}
      members={editing.members}
      onPick={(choice) => {
        editing.onInsert(insert.at, choice);
      }}
      side="bottom"
    >
      {(open) => (
        <button
          aria-label={label}
          disabled={editing.locked}
          onPointerEnter={() => {
            if (line !== undefined) {
              hover.set({ line });
            }
          }}
          onPointerLeave={() => {
            if (line !== undefined) {
              hover.leave({ line });
            }
          }}
          type="button"
          {...stylex.props(
            styles.placed,
            styles.insert,
            (pointed || open || always) && styles.shown,
            place.at(insert.x, insert.y)
          )}
        >
          <Icon icon={PlusIcon} />
        </button>
      )}
    </ActionPicker>
  );
};

/** The gap between two rows: an accent hairline and a `+`, shown while pointed at or focused. */
const Gap = ({
  gap,
  label,
  editing,
}: {
  gap: PlacedGap;
  label: string;
  editing: CanvasEditing;
}) => (
  <ActionPicker
    lackOf={editing.lackOf}
    locked={editing.locked}
    members={editing.members}
    onPick={(choice) => {
      editing.onInsert(gap.at, choice);
    }}
    side="right"
  >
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
        <span aria-hidden="true" {...stylex.props(styles.gapPill)}>
          <Icon icon={PlusIcon} />
        </span>
      </button>
    )}
  </ActionPicker>
);

/** The End as one of the canvas's buttons, among the steps. */
const PressableEnd = ({
  look,
  children,
}: {
  look: ReturnType<typeof stylex.props>;
  children: ReactNode;
}) =>
  usePart(
    canvasBehaviour,
    "step",
    { value: END_ID },
    { ...look, children },
    "button"
  );

/** Where it ends: a capsule past everything, pressed to open what it gives back. */
const End = ({
  end,
  summary,
  chosen,
  pressable,
}: {
  end: PlacedEnd;
  summary: string;
  chosen: boolean;
  pressable: boolean;
}) => {
  const { t } = useLingui();
  const children = (
    <>
      <span aria-hidden="true" {...stylex.props(styles.endTile)}>
        <Icon icon={CheckIcon} />
      </span>
      <span {...stylex.props(styles.words)}>
        <span {...stylex.props(styles.title)}>
          {t({ message: "End", context: "where a workflow's run ends" })}
        </span>
        <span {...stylex.props(styles.subtitle)}>{summary}</span>
      </span>
    </>
  );
  const look = stylex.props(
    styles.placed,
    styles.end,
    pressable && styles.endPressable,
    chosen && styles.endChosen,
    place.at(end.x, end.y),
    place.size(end.width, end.height)
  );
  return pressable ? (
    <PressableEnd look={look}>{children}</PressableEnd>
  ) : (
    <div aria-hidden="true" {...look}>
      {children}
    </div>
  );
};

/** What starts it, as one of the canvas's buttons, over its stage's panel. */
const PressableStart = ({
  chosen,
  label,
}: {
  chosen: boolean;
  label: string;
}) =>
  usePart(
    canvasBehaviour,
    "step",
    { value: START_ID },
    {
      "aria-label": label,
      ...stylex.props(styles.startPress, chosen && styles.startChosen),
    },
    "button"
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

/** The padding round the drawing's box, in canvas units. */
const ROOM = 32;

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
const boxOf = ({
  x,
  y,
  width,
  height,
}: {
  x: number;
  y: number;
  width: number;
  height: number;
}) => ({ left: x, top: y, right: x + width, bottom: y + height });

/** The rects the arrow keys move between: what starts it, each step, its End. */
const rectsOf = (layout: CanvasLayout, start: boolean, end: boolean) =>
  new Map([
    ...(start ? [[START_ID, boxOf(layout.start.panel)] as const] : []),
    ...layout.cards.map(({ task, ...box }) => [task.id, boxOf(box)] as const),
    ...(end ? [[END_ID, boxOf(layout.end)] as const] : []),
  ]);

/** Each stage's foot whose last step stops the run, with its error code. */
const Stops = ({ stops }: { stops: CanvasLayout["stops"] }) => {
  const { t } = useLingui();
  return stops.map((stop) => (
    <span
      aria-hidden="true"
      key={stop.step}
      {...stylex.props(
        styles.placed,
        styles.stop,
        place.at(stop.x, stop.y),
        place.size(stop.width, stop.height)
      )}
    >
      <Badge size="sm" variant="destructive">
        {t`Stops the run`}
      </Badge>
      {stop.code === null ? null : (
        <span {...stylex.props(styles.stopCode)}>{stop.code}</span>
      )}
    </span>
  ));
};

/**
 * `diagram` on the canvas, named `label`. `onStep` opens a step and
 * `chosen` is the one open, whose `panel` stands docked at the canvas's
 * end edge. `trigger` is what starts it, its first trigger's kind (null:
 * by hand), unset where the reader isn't told. `catalog` names the apps steps act
 * in and has their logos (none while it isn't read). `ending` says what
 * the End gives back. With `onTrigger` and `onEnd` what starts it and its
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
  onEnd,
  ending,
  trigger,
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
  onStep: (task: DiagramTask) => void;
  trigger?: TriggerKind | null;
  /** The open step's panel, and how it closes: Escape in it or on its step, or its own close. */
  panel?: { content: ReactNode; onClose: () => void };
  /** Run, which starts the workflow by hand, at the end of the bar at its foot, after its separator. */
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
  const wayOf = useWayWords();
  const starts = startOf(trigger);
  const startTitle = starts.title;
  // oxlint-disable-next-line react/hook-use-state -- one store for the canvas's life, never set
  const [hover] = useState(createHover);
  // Worked out here, not in a hook of its own, so the compiler keeps it
  // while the drawing and the language are the same.
  const ways = thenOf(
    diagram.tasks,
    t`Ends the workflow`,
    (task) => t`Then ${task}`
  );
  const layout = layoutOf(diagram, {
    adding: editing !== undefined,
    start: starts.hint === undefined ? "plain" : "detailed",
  });
  const tasks = tasksById(diagram.tasks);
  const cards = new Map(layout.cards.map((card) => [card.task.id, card]));
  const rects = rectsOf(layout, onTrigger !== undefined, onEnd !== undefined);
  // A step deleted from its row's menu: where focus goes once it is gone.
  const refocus = useRef<{ gone: string; to: string | null } | null>(null);
  const handle = usePrimitive(canvasBehaviour, {
    rects,
    bounds: {
      left: layout.bounds.left - ROOM,
      top: layout.bounds.top,
      right: layout.bounds.right + ROOM,
      bottom: layout.bounds.bottom + ROOM,
    },
    roomAbove: backOver && tools !== undefined ? ROOM_ABOVE_TWO : ROOM_ABOVE,
    chosen,
    onOpen: (id: string) => {
      if (id === START_ID) {
        onTrigger?.();
        return;
      }
      if (id === END_ID) {
        onEnd?.();
        return;
      }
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
  const branches = new Map<string, PlacedBranch[]>();
  for (const branch of layout.branches) {
    branches.set(branch.step, [...(branches.get(branch.step) ?? []), branch]);
  }
  const drawn: Drawn = {
    cards,
    ways,
    chosen,
    appOf: (task) => stepAppOf(task.app, catalog),
    // Each row that adds a step, by the step it adds after (`after:<id>`).
    adds: new Map(
      layout.adds.map((add) => [add.id.slice("after:".length), add])
    ),
    addBranches: new Map(layout.addBranches.map((add) => [add.step, add])),
    branches,
    editing:
      editing === undefined
        ? undefined
        : {
            ...editing,
            onDelete: (task) => {
              refocus.current = {
                gone: task.id,
                to: neighbourOf(diagram.tasks, task.id),
              };
              editing.onDelete(task);
            },
          },
    hover,
  };
  const startable = onTrigger !== undefined;
  // A new drawing: nothing on it is pointed at yet, and a step deleted
  // from its menu hands focus to the one beside it, or what starts it.
  useEffect(() => {
    hover.set(null);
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
  /** What a `+` at `at` says it does: where the step goes. */
  const insertWords = (at: InsertAt): string => {
    const holder =
      at.step === null
        ? undefined
        : [...tasks.values()].find(({ pointer }) => pointer === at.step);
    const scope = holder?.scopes.find(
      ({ kind }) => scopePaths[kind] === at.path
    );
    const list = at.step === null ? diagram.tasks : (scope?.tasks ?? []);
    const before = list[at.index];
    const after = list[at.index - 1];
    if (before !== undefined) {
      const name = stepName(before);
      return t`Add a step before ${name}`;
    }
    if (after !== undefined) {
      const name = stepName(after);
      return t`Add a step after ${name}`;
    }
    if (holder !== undefined && scope !== undefined) {
      const way = wayOf(holder, scope);
      return t`Add a step to ${way}`;
    }
    return t`Add the first step`;
  };
  /** A stage's name on its header: the way it starts, else what it is. */
  const stageName = ({ way }: PlacedStage): string => {
    const task = way === null ? undefined : tasks.get(way.step);
    return way === null || task === undefined
      ? t({
          message: "Workflow action",
          context: "a group of workflow steps on its canvas",
        })
      : wayOf(task, way.scope);
  };
  // The open step's panel is docked, not modal: Escape closes it only when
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
  // the frame. Only focus that was on the canvas or its panel, or that
  // went with the panel: never pulled from elsewhere, as the chat beside
  // it while the person types.
  const opened = useRef<string | null>(null);
  const canvasBox = useRef<HTMLElement>(null);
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
            <StageFrame
              hidden={false}
              icon={ZapIcon}
              label={t({
                message: "Trigger",
                context:
                  "what starts a workflow, the first stage on its canvas",
              })}
              stage={layout.start}
            >
              {onTrigger === undefined ? null : (
                <PressableStart
                  chosen={chosen === START_ID}
                  label={t`What starts it: ${startTitle}`}
                />
              )}
              <div {...stylex.props(styles.start)}>
                <span {...stylex.props(styles.head)}>
                  <Mark icon={starts.icon} tone="start" />
                  <span {...stylex.props(styles.startTitle)}>
                    {starts.title}
                  </span>
                </span>
                {starts.hint === undefined ? null : (
                  <p {...stylex.props(styles.startHint)}>{starts.hint}</p>
                )}
                {starts.pills.length === 0 ? null : (
                  <span {...stylex.props(styles.startPills)}>
                    {starts.pills.map(({ icon, words }) => (
                      <Badge
                        icon={icon}
                        key={words}
                        size="sm"
                        variant="outline"
                      >
                        {words}
                      </Badge>
                    ))}
                  </span>
                )}
              </div>
            </StageFrame>
            {layout.stages.map((stage) => (
              <StageFrame
                icon={stage.way === null ? ZapIcon : SplitIcon}
                key={`${String(stage.x)}:${String(stage.y)}`}
                label={stageName(stage)}
                stage={stage}
              />
            ))}
            <Ways layout={layout} tasks={tasks} />
            <Stops stops={layout.stops} />
            <Lines
              hover={editing === undefined ? undefined : hover}
              layout={layout}
            />
            <End
              chosen={chosen === END_ID}
              end={layout.end}
              pressable={onEnd !== undefined}
              summary={ending ?? t`Workflow finishes`}
            />
            <StepList
              drawn={drawn}
              label={t({
                message: "Steps",
                context: "a workflow's steps, drawn as a flow",
              })}
              tasks={diagram.tasks}
            />
            {editing === undefined ? null : (
              <>
                {layout.inserts.map((insert) => (
                  <Insert
                    always={diagram.tasks.length === 0}
                    editing={editing}
                    hover={hover}
                    insert={insert}
                    key={insert.id}
                    label={insertWords(insert.at)}
                  />
                ))}
                {layout.gaps.map((gap) => (
                  <Gap
                    editing={editing}
                    gap={gap}
                    key={gap.id}
                    label={insertWords(gap.at)}
                  />
                ))}
              </>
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
      ref={canvasBox}
      {...stylex.props(styles.canvas)}
    >
      <p id={help} {...stylex.props(visuallyHidden)}>
        {t`Each step is a button: the arrow keys go to the nearest step that way, and Enter opens it. Plus and minus zoom, 0 goes back to full size. Drag the ground or scroll to move around.`}
      </p>
      {frame}
      {/* Right after the steps, so Tab reaches it before the bar at its foot. */}
      {panel === undefined ? null : (
        <div ref={panelBox} {...stylex.props(styles.stepPanel)}>
          {panel.content}
        </div>
      )}
      {tools === undefined ? null : (
        <div {...stylex.props(styles.corner, backOver && styles.cornerUnder)}>
          {tools}
        </div>
      )}
      {notice === undefined ? null : (
        <div {...stylex.props(styles.notice)}>{notice}</div>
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
