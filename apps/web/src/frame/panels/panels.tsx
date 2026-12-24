// The page's card with the shell's panels beside it, at the end side: a docked chat or a second
// page (the product's frame/app-frame.tsx `panels`, and its Panel's resize). The two stand on the
// window's ground as two cards; between them the gutter is the handle that resizes the panels, by
// pointer or with the arrow keys (Shift for a longer step, Home and End to the ends). Its width
// lives with the host (`panelWidth`, `onPanelWidthChange`), in pixels, kept between its least and
// most and never past half the shell, as the product has it.
//
// Two things put the panels over the page instead: `covered` (a panel full screen), and a narrow
// shell, where the panels take the window under the bar's row (F20: the row keeps the Menu button
// and the panels' own button, which sets them aside for the page). The card then spans the shell
// beside the sidebar, the page in it fades out and takes no presses or keys, and the panels stand
// over it, on the card's own ground.
//
// The group is always there, with or without panels: the page's card is the same element before,
// while and after a panel stands beside it, so a page keeps its scroll place, its fields' text and
// its state when a chat opens (the panels' side is simply at no width, with nothing in it).
import { focusRing } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import {
  Resizable,
  ResizableHandle as ResizableHandlePrimitive,
  ResizablePanel as ResizablePanelPrimitive,
} from "@ui-sdk/react/resizable";
import type { ResizableLayoutChangeDetails } from "@ui-sdk/react/resizable";
import {
  createContext,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from "react";
import type { ReactNode, RefObject } from "react";

import { cardLine } from "./card-line.stylex.ts";
import { CardLine } from "./card-line.tsx";
import { PanelPlaceContext, useFloat } from "./float-window.tsx";
import type { PanelPlacement } from "./float-window.tsx";
import { readsBackward } from "./floating.ts";
import type { PanelPosition } from "./floating.ts";
import { FOCUSABLE, firstStop, placeOf } from "./focus-place.ts";
import { useFocusReturn } from "./focus-return.ts";
import { gutterMarker, panelFoot } from "./open-margin.stylex.ts";
import { CARD, PAGE, SHELL } from "./shell.ts";

// A phone: the panels take the window under the bar's row, over the page.
const NARROW = "@media (width < 40rem)";

/** The panels' layer over the page (shell.ts). */
const SHELL_LAYER = 30;
// Before the script has measured the column (on the server, before hydration), the crowded rule is
// guessed in CSS for the default least widths: the page's 366 with its margin and the panels' 340.
// Once measured, the script decides, with the host's own least.
const CROWDED = "@container app-shell-column (width < 706px)";

/** The page card's least width, in pixels: a phone's width less the window's margins, so the
 * product's page stays readable. Where the column cannot hold the page at this width beside the
 * panels at their least, the panels cover the page instead (the shell's crowded rule). */
export const PAGE_MIN = 360;

/** The room the page's card takes beside the panels: its least and the margin at its start (the
 * token `shell-inset`, 6px; beside the panels it has none at its end). */
const PAGE_ROOM = PAGE_MIN + 6;

// The gutter's engraved seam: a shade on the page's side and a catch of light on the panels', so it
// reads as cut into the window's ground in light and in dark; lit in the accent only while the
// gutter is hovered, held or focused, when the grip shows on it.
const SEAM_SHADE =
  "light-dark(oklch(0.173 0.028 169.36 / 0.1), oklch(0 0 0 / 0.5))";
const SEAM_CATCH = "light-dark(oklch(1 0 0 / 0.85), oklch(1 0 0 / 0.07))";
const SEAM_LIT = `color-mix(in oklch, ${colors.mint} 70%, transparent)`;
// The gutter hovered (by the library's word too, as it widens what catches a pointer), held or
// focused: the seam and the grip light up.
const HOT = ":is(:hover, :focus-visible, [data-hovering], [data-dragging])";
// How far the seam and the grip stand from the window's top and foot: the cards' margin and their
// corner, so the seam fades out where the cards begin to round.
const SEAM_INSET = `calc(${size.sidebarCardGap} + 22px)`;
// Everything drawn along the seam fades out toward both its ends: none of it stops at an edge.
const SEAM_FADE =
  "linear-gradient(to bottom, transparent, black 12%, black 88%, transparent)";

/** How far an arrow key resizes the panels, in pixels; with Shift, five times as far. */
const STEP = 24;
const LARGE_STEP = STEP * 5;

/** Continued travel beyond either limit, in pixels, to commit an edge gesture. */
const EDGE_PULL = 64;

const styles = stylex.create({
  // What the cards stand in: the column beside the sidebar. What goes over the page is placed in it.
  column: {
    position: "relative",
    flexGrow: 1,
    containerType: "inline-size",
    containerName: "app-shell-column",
    minWidth: 0,
    minHeight: 0,
    // On a phone the closed panels wait a little lower, out of sight: they add no height to scroll.
    overflow: { default: null, [NARROW]: "clip" },
  },
  // On a phone the panels are placed in the column, past their own side's clip, and closed they wait
  // below their place for their rise (`overAwayNarrow`): cut at the column's foot, so that offset is
  // never room for the page to scroll. Not once open, when the chat clips itself (`openChat`).
  columnAway: { overflowY: { default: null, [NARROW]: "clip" } },
  // The group of the two sides: the column's whole room.
  group: {
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    borderRadius: "inherit",
  },
  // A side of the group: the page's card, or the panels. It never scrolls and never shows a bar: what it holds
  // is clipped while its width moves.
  side: { minWidth: 0, minHeight: 0, overflow: "clip" },
  // While the panels come or go, both sides of the group change width as one movement.
  sideComing: {
    transitionProperty: "flex-basis",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  sideGoing: {
    transitionProperty: "flex-basis",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // The panels' side holds its card at its final width from the first frame: the card is uncovered
  // from the end edge, never laid out again per frame.
  hold: (width: number) => ({
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    height: "100%",
    width: { default: width, [NARROW]: "auto" },
    minHeight: 0,
  }),
  holdFree: { width: "auto" },
  // Closed, the panels stay drawn but out of sight and reach, so opening them again is a change of
  // state, not a first drawing: no long frame as they come, and their scroll and draft are kept.
  closedAway: { visibility: "hidden" },
  // Over the page (crowded, covered, a phone): the card fades in and rises a little.
  over: {
    transitionProperty: "opacity, translate",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  overAway: {
    opacity: 0,
    translate: { default: `0 ${space["3"]}`, [NARROW]: `0 ${space["5"]}` },
    transitionDuration: motionVars.leave,
  },
  // On a phone the panels are always over the page: the same coming and going there.
  overAwayNarrow: {
    opacity: { default: null, [NARROW]: 0 },
    translate: { default: null, [NARROW]: `0 ${space["5"]}` },
    transitionDuration: { default: null, [NARROW]: motionVars.leave },
  },
  gone: { display: "none" },
  handleAway: { visibility: "hidden" },
  // Inside a panel of the group, a box the card fills, margins and all.
  fit: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
  },
  // The panels' own card, on the ground at the end, a hair off the window's edges. A container: while
  // it moves, what is in it is held at its end width (`heldDocking`, `heldCovering`), and a part that
  // keeps to the card's seen end (a head's end button) measures the card itself with `100cqi`
  // (FRESH.md F82d).
  panels: {
    containerType: "inline-size",
    containerName: "app-shell-panels",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateRows: "minmax(0, 1fr)",
    minWidth: 0,
    minHeight: 0,
    marginBlock: size.sidebarCardGap,
    marginInlineEnd: size.sidebarCardGap,
    overflow: "clip",
    borderRadius: radius.md,
    cornerShape: radius.shape,
    backgroundColor: colors.sidebarCard,
    // Its edge a line inside it, round all four corners, as the page's card (app-shell.tsx `card`,
    // FRESH.md F89): drawn outside, a lift was cut by the clip of its side of the group. Drawn over
    // what it holds (card-line.tsx), so a head's ground never covers it; the card is its box.
    position: "relative",
    [cardLine.width]: size.hairline,
    // A box at the panels' foot (the chat's) rounds its corner no deeper
    // than this card's round it, as #2503's (its shell-panel-composer-corner):
    // 22px against the box's own 24px, in every browser. Not the card's
    // corner token, which is 22px only where corner-shape draws a squircle.
    "--damsko-prompt-input-radius": "22px",
  },
  // At rest the chat clips itself. An extra clip on the outer card
  // costs WebKit the last few pixels of the log's wheel target.
  openChat: {
    overflow: { default: "clip", ":has([data-slot='chat-panel'])": "visible" },
  },
  // Docked beside the page at rest, the panels are no card: their words stand on the window's ground,
  // the gutter's seam their only edge. The seam is the page's margin from the page's card (the
  // gutter); the panels stand that margin again past it, so the seam sits in the middle of an open
  // margin as wide as the window's margin is twice. The box at their foot stands as far from the seam
  // as from the window's end and foot (`panelFoot`: its room plus this margin, on every side). Their
  // ground and line come and go on the interface's time as they go full screen and come back.
  docked: {
    marginInlineStart: { default: size.sidebarCardGap, [NARROW]: 0 },
    backgroundColor: "transparent",
    boxShadow: "none",
    [cardLine.width]: "0px",
    [panelFoot.room]: space["4"],
    transitionProperty: "opacity, translate, background-color, box-shadow",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // Before the script has measured, crowded by the CSS's guess: their own card, over the page.
  dockedGuess: {
    marginInlineStart: {
      default: size.sidebarCardGap,
      [CROWDED]: 0,
      [NARROW]: 0,
    },
    backgroundColor: {
      default: "transparent",
      [CROWDED]: colors.sidebarCard,
      [NARROW]: "transparent",
    },
    [cardLine.width]: {
      default: "0px",
      [CROWDED]: size.hairline,
      [NARROW]: "0px",
    },
    [panelFoot.room]: {
      default: space["4"],
      [CROWDED]: size.appShellPageInline,
      [NARROW]: space["4"],
    },
  },
  headLine: {
    position: "absolute",
    insetBlockStart: `calc(${size.appShellBar} - ${size.hairline})`,
    insetInline: { default: size.hairline, [NARROW]: 0 },
    zIndex: `calc(${SHELL_LAYER} + 1)`,
    height: size.hairline,
    backgroundColor: {
      default: colors.sidebarCardBorder,
      [media.forcedColors]: "CanvasText",
    },
    pointerEvents: "none",
  },
  // On a narrow shell the panels take the whole window, over the page, on the card's ground.
  panelsNarrow: {
    position: { default: "relative", [NARROW]: "absolute" },
    inset: { default: null, [NARROW]: 0 },
    zIndex: { default: null, [NARROW]: SHELL_LAYER },
    marginBlock: { default: size.sidebarCardGap, [NARROW]: 0 },
    marginInlineEnd: { default: size.sidebarCardGap, [NARROW]: 0 },
    borderRadius: { default: radius.md, [NARROW]: 0 },
    cornerShape: radius.shape,
    backgroundColor: { default: colors.sidebarCard, [NARROW]: "transparent" },
    [cardLine.width]: { default: size.hairline, [NARROW]: "0px" },
  },
  // Lifted off their side while they go full screen or come back beside the page (F13): over the
  // column, in the box they have beside the page, their start easing to its place as the page's
  // side changes width under them.
  lifted: (shown: number) => ({
    position: { default: "absolute", [NARROW]: "absolute" },
    insetBlock: { default: size.sidebarCardGap, [NARROW]: 0 },
    insetInlineStart: {
      default: `calc(100% - ${shown}px + ${size.sidebarCardGap})`,
      [NARROW]: 0,
    },
    insetInlineEnd: { default: size.sidebarCardGap, [NARROW]: 0 },
    zIndex: SHELL_LAYER,
    marginBlock: 0,
    marginInlineEnd: 0,
  }),
  // Their start moves with the page's side, on its time and its curve.
  shifting: {
    transitionProperty: "opacity, translate, inset-inline-start",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  // Going full screen they keep their own card's look until they lie on the page's card, whole.
  stillCard: {
    borderRadius: { default: radius.md, [NARROW]: 0 },
    cornerShape: radius.shape,
    backgroundColor: { default: colors.sidebarCard, [NARROW]: "transparent" },
    [cardLine.width]: { default: size.hairline, [NARROW]: "0px" },
  },
  // While their box moves (going full screen or docking again), what is in them is held at the width
  // it ends at: its words wrap once, never again every frame (App shell FRESH.md F82), as `hold` does
  // when they come in. It rides with their moving start, so what is read first (the head, the start of
  // the words) is there from the first frame, and what does not fit yet is cut at their end (F82,
  // changed in batch 3: held at the end, the start showed some 200ms of empty card).
  // Docking, the end is their width beside the page, less the margins at their two ends (`heldDocking`,
  // as `lifted` places them); going full screen, the column
  // less the cards' margins, and the reopen button's room while the sidebar is folded, as
  // `panelsCovering` and `panelsAfterReopen` place them (the column is the container `cqi` reads).
  heldDocking: (shown: number) => ({
    gridTemplateColumns: {
      default: `calc(${shown}px - 2 * ${size.sidebarCardGap})`,
      [NARROW]: "minmax(0, 1fr)",
    },
    justifyContent: "start",
  }),
  heldCovering: {
    gridTemplateColumns: {
      default: `calc(100cqi - 2 * ${size.sidebarCardGap})`,
      [NARROW]: "minmax(0, 1fr)",
    },
    justifyContent: "start",
  },
  // While the panels go full screen or come back beside the page, the page's card is held at the width
  // it has beside them (their side's, less the gutter), at its start: the panels' card slides over it
  // or off it, so the page's head and words are laid out once and there from the first frame the card
  // is seen, cut by the panels' edge (FRESH.md F82, batch 4: the page's side changed width every frame
  // and the page faded in only after the move, so its card showed empty while it was uncovered).
  heldPage: (shown: number) => ({
    gridTemplateColumns: {
      default: `calc(100cqi - ${shown}px - ${size.sidebarCardGap})`,
      [NARROW]: "minmax(0, 1fr)",
    },
    justifyContent: "start",
  }),
  // Full screen: over the whole card, which stays as their ground.
  panelsCovering: {
    position: "absolute",
    inset: { default: size.sidebarCardGap, [NARROW]: 0 },
    zIndex: SHELL_LAYER,
    marginBlock: 0,
    marginInlineEnd: 0,
    borderRadius: 0,
    backgroundColor: "transparent",
    boxShadow: "none",
    [cardLine.width]: "0px",
  },
  // The gutter between the page's card and the docked panels is the handle: its engraved seam and
  // grip mark it, at its end edge, in the middle of the open margin (`docked`); the resize cursor and
  // the focus ring for the keyboard (the product's Panel handle). On a narrow shell, or while the
  // panels cover the page, there is nothing to resize.
  handle: {
    position: "relative",
    width: size.sidebarCardGap,
    display: { default: "block", [NARROW]: "none" },
    cursor: "col-resize",
    borderRadius: radius.full,
  },
  handleGone: { display: "none" },
  pullingClosed: (distance: number) => ({
    opacity: 1 - Math.abs(distance) * 0.35,
    translate: { default: `${distance * 20}px`, [media.reducedMotion]: "none" },
    transitionDuration: "0s",
  }),
  dockedGoing: (direction: number) => ({
    opacity: 0,
    translate: {
      default: `${direction * 24}px`,
      [media.reducedMotion]: "none",
    },
    transitionProperty: "opacity, translate",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  }),
  pullingOpen: (distance: number) => ({
    position: "absolute",
    insetBlock: SEAM_INSET,
    insetInlineStart: `calc(100% - ${space["2"]})`,
    width: space["4"],
    backgroundImage: `linear-gradient(to right, transparent, ${colors.mint}, transparent)`,
    maskImage: SEAM_FADE,
    opacity: distance * 0.4,
    pointerEvents: "none",
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
  }),
  // The seam: two pixels astride the gutter's end edge, fading out toward the cards' corners; the
  // shade is its start border, so its colour eases into the accent and back.
  seam: {
    position: "absolute",
    insetBlock: SEAM_INSET,
    insetInlineStart: "calc(100% - 1px)",
    boxSizing: "content-box",
    width: "1px",
    borderInlineStartWidth: "1px",
    borderInlineStartStyle: "solid",
    borderInlineStartColor: {
      default: SEAM_SHADE,
      [stylex.when.ancestor(HOT, gutterMarker)]: SEAM_LIT,
    },
    backgroundColor: SEAM_CATCH,
    transitionProperty: "border-inline-start-color",
    transitionDuration: duration.hover,
    transitionTimingFunction: duration.ease,
    maskImage: SEAM_FADE,
    pointerEvents: "none",
  },
  // The grip: a pill on the seam, out of sight at rest; it fades in, longer and in the accent, only
  // while the gutter is hovered, held or focused.
  grip: {
    position: "absolute",
    insetBlockStart: "50%",
    insetInlineStart: `calc(100% - ${space["1"]} / 2)`,
    width: space["1"],
    height: {
      default: "36px",
      [stylex.when.ancestor(HOT, gutterMarker)]: "52px",
    },
    translate: "0 -50%",
    borderRadius: radius.full,
    backgroundColor: {
      default: `color-mix(in oklch, ${colors.sidebar} 80%, ${colors.foreground})`,
      [stylex.when.ancestor(HOT, gutterMarker)]: colors.mint,
    },
    boxShadow: {
      default: `inset 0 1px 1.5px ${SEAM_SHADE}, 0 1px 0 ${SEAM_CATCH}`,
      [stylex.when.ancestor(HOT, gutterMarker)]: `0 0 0 1px ${SEAM_CATCH}`,
    },
    opacity: { default: 0, [stylex.when.ancestor(HOT, gutterMarker)]: 1 },
    transitionProperty: "opacity, height, background-color, box-shadow",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
    pointerEvents: "none",
  },
  // Crowded, the panels lie over the page as their own card: the ground and lift stay, the page
  // under them has faded out. Narrow, they take the whole window as before.
  panelsCrowded: {
    position: "absolute",
    inset: { default: size.sidebarCardGap, [NARROW]: 0 },
    zIndex: SHELL_LAYER,
    marginBlock: 0,
    marginInlineEnd: 0,
    borderRadius: { default: radius.md, [NARROW]: 0 },
    cornerShape: radius.shape,
    backgroundColor: colors.sidebarCard,
    [cardLine.width]: { default: size.hairline, [NARROW]: "0px" },
  },
  // The guess before measuring: crowded, the panels lie over the page as their own card.
  panelsGuess: {
    position: {
      default: "static",
      [CROWDED]: "absolute",
      [NARROW]: "absolute",
    },
    inset: { default: null, [CROWDED]: size.sidebarCardGap, [NARROW]: 0 },
    zIndex: {
      default: null,
      [CROWDED]: SHELL_LAYER,
      [NARROW]: SHELL_LAYER,
    },
    marginBlock: { default: size.sidebarCardGap, [CROWDED]: 0, [NARROW]: 0 },
    marginInlineEnd: {
      default: size.sidebarCardGap,
      [CROWDED]: 0,
      [NARROW]: 0,
    },
  },
  handleGuess: {
    display: { default: "block", [CROWDED]: "none", [NARROW]: "none" },
  },
  // On a phone the panels leave the bar's row to the shell (its Menu button, their own button):
  // they start under it, whichever of the rules above placed them. One row high (shellBar); a bar
  // whose middle takes a row of its own keeps only its first row over them.
  panelsUnderRow: {
    insetBlockStart: { default: null, [NARROW]: size.appShellBar },
  },
  // Set aside for the page, on a phone only.
  panelsAside: { display: { default: null, [NARROW]: "none" } },
  // Shown on a narrow shell only, so the script can read what the CSS decided.
  probe: {
    position: "absolute",
    display: { default: "none", [NARROW]: "block" },
  },
  // A little more to catch than the gutter, centred on the seam at its end edge, so it spans the open
  // margin past it too; a finger gets 44px.
  reach: {
    position: "absolute",
    insetBlock: 0,
    insetInlineStart: {
      default: `calc(-1 * ${space["1"]})`,
      [media.pointerCoarse]: `calc(${size.sidebarCardGap} - ${size.tapTarget} / 2)`,
    },
    insetInlineEnd: {
      default: `calc(-1 * (${size.sidebarCardGap} + ${space["1"]}))`,
      [media.pointerCoarse]: `calc(-1 * ${size.tapTarget} / 2)`,
    },
  },
});

interface PanelsProps {
  /** The page's card. */
  card: ReactNode;
  /** What stands in the panels; nothing, and the page has the column. */
  panels: ReactNode;
  /** Whether the panels show. Turning it off plays their leaving while `panels` is still given. */
  open: boolean;
  /** Runs when the panels have arrived. */
  onShown?: () => void;
  /** Runs when the panels are gone. */
  onGone?: () => void;
  /** Their width, docked or floating; unset, each placement's first width. */
  width?: number;
  min: number;
  max: number;
  covered: boolean;
  /** Whether the host draws the move in or out of `covered` itself, in a view transition of its
   * own: the panels then take their new place at once, with no steps of their own between. */
  morph?: boolean;
  /** Whether the shell is narrow, as AppShell has read it: no floating window on a phone. */
  narrow: boolean;
  /** Beside the page, or over it as a window (AppShell's `panelPlacement`). */
  placement?: PanelPlacement;
  onPlacementChange?: (placement: PanelPlacement) => void;
  /** The floating window's place, from the shell's end and foot; unset, its first place. */
  position?: PanelPosition;
  onPositionChange?: (position: PanelPosition) => void;
  /** The floating window's height; unset, its first height. */
  height?: number;
  onHeightChange?: (height: number) => void;
  /** On a phone, set aside for the page. */
  aside: boolean;
  /** The handle's name. */
  resizeLabel: string;
  onWidthChange?: (width: number) => void;
  /** Says whether the shell is narrow, as its CSS decided, each time that changes. */
  onNarrowChange: (narrow: boolean) => void;
  /** Closes the panels on Escape while they cover the page for want of room (their host's head
   * has the close button). */
  onClose?: () => void;
  onExpand?: () => void;
  /** Where focus stood in the page's card when it was last taken down (AppShell's). */
  keep: RefObject<number>;
  /** Says whether the column is too crowded for the page beside the panels, each time that changes;
   * undefined until the column is measured. */
  onCrowdedChange: (crowded: boolean | undefined) => void;
  /** A line at the foot of the panels' head row (AppShell's `panelsHeadLine`). */
  headLine?: boolean;
}

/** The panels' first width beside the page, in pixels, before anyone resizes them. */
export const DOCKED_WIDTH = 416;

/** A width kept between its least and most, in whole pixels. */
const clamp = (wanted: number, least: number, most: number): number =>
  Math.round(Math.max(least, Math.min(most, wanted)));

/** Watches the column: the room the two cards share, and whether the shell is narrow. */
const watchColumn = (
  column: HTMLElement,
  onSpace: (shared: number) => void,
  onNarrow: (narrow: boolean) => void
) => {
  const measure = () => {
    const boxes = column.querySelectorAll<HTMLElement>(
      "[data-slot=app-shell-fit]"
    );
    let shared = 0;
    for (const box of boxes) {
      shared += box.getBoundingClientRect().width;
    }
    // Their exact widths added, then rounded: while the two sides move, each one's width rounded
    // on its own could add up a pixel off, and the panels' share would change and restart the move.
    onSpace(Math.round(shared));
    // The CSS decides whether the shell is narrow (its probe shows then); this only reads it.
    const probe = column.querySelector<HTMLElement>(
      "[data-slot=app-shell-probe]"
    );
    onNarrow(probe !== null && getComputedStyle(probe).display !== "none");
  };
  measure();
  const observer = new ResizeObserver(measure);
  // The column has its width before the group lays its panels out: watch the boxes in it too.
  observer.observe(column);
  for (const box of column.querySelectorAll<HTMLElement>(
    "[data-slot=app-shell-fit]"
  )) {
    observer.observe(box);
  }
  return () => {
    observer.disconnect();
  };
};

/** Gives focus back to the page: the same element if it is still there, else the one in its place. */
const giveBack = (
  shell: HTMLElement | null,
  before: HTMLElement | null,
  place: number
) => {
  if (before !== null && before.isConnected && before !== document.body) {
    before.focus();
    return;
  }
  const card = shell?.querySelector<HTMLElement>(CARD);
  card?.querySelectorAll<HTMLElement>(FOCUSABLE)[place]?.focus();
};

/** While the panels cover the page: moves the focus the page held into them, closes them on Escape,
 * and gives the focus back when they stand beside the page again or close. */
const holdFocus = (
  column: HTMLElement,
  onClose: (() => void) | undefined,
  keep: RefObject<number>
) => {
  const panels = column.querySelector<HTMLElement>(
    "[data-slot=app-shell-panels]"
  );
  const card = column.querySelector<HTMLElement>(CARD);
  const shell = column.closest<HTMLElement>(SHELL);
  const before =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
  // Focus in the page now, or where it stood in the card the panels' coming took down.
  const place =
    before !== null && card !== null && card.contains(before)
      ? placeOf(card, before)
      : keep.current;
  keep.current = -1;
  // Focus the host has already put in the panels (a chat's own field) stays where it is.
  if (
    place >= 0 &&
    panels !== null &&
    !panels.contains(document.activeElement)
  ) {
    firstStop(panels)?.focus();
  }
  const escape = (event: KeyboardEvent) => {
    if (
      event.key === "Escape" &&
      !event.defaultPrevented &&
      onClose !== undefined
    ) {
      onClose();
    }
  };
  // Whether the panels held focus or were pressed: only then does closing them hand focus over.
  let held = place >= 0;
  const hold = () => {
    held = true;
  };
  panels?.addEventListener("keydown", escape);
  panels?.addEventListener("focusin", hold);
  panels?.addEventListener("pointerdown", hold);
  return () => {
    panels?.removeEventListener("keydown", escape);
    panels?.removeEventListener("focusin", hold);
    panels?.removeEventListener("pointerdown", hold);
    // After the shell has drawn the page again: back where it was, or, when the panels held focus
    // and nothing in the page had it before (they were open from the start), the page's first stop.
    requestAnimationFrame(() => {
      // Focus the host has put somewhere itself in the meantime (the dock's field) stays there.
      const now = document.activeElement;
      if (
        now instanceof HTMLElement &&
        now !== document.body &&
        now.isConnected &&
        panels?.contains(now) !== true
      ) {
        return;
      }
      if (place >= 0) {
        giveBack(shell, before, place);
      } else if (
        held &&
        (document.activeElement === document.body ||
          document.activeElement === null)
      ) {
        shell
          ?.querySelector<HTMLElement>(PAGE)
          ?.querySelector<HTMLElement>(FOCUSABLE)
          ?.focus();
      }
    });
  };
};

type Phase = "closed" | "start" | "coming" | "open" | "going";

/** How long an element's own transition takes, in milliseconds: 0 with reduced motion. */
const moveTime = (element: HTMLElement | null): number => {
  if (element === null) {
    return 0;
  }
  const time = (
    getComputedStyle(element).transitionDuration.split(",")[0] ?? ""
  ).trim();
  const value = Number(time.replace(/m?s$/u, ""));
  if (Number.isNaN(value)) {
    return 0;
  }
  return time.endsWith("ms") ? value : value * 1000;
};

/** Runs `done` once the start state has been drawn: two frames on. */
const afterPaint = (done: () => void) => {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(done);
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
};

/** Runs `done` when the side's movement has ended. */
const afterMove = (element: HTMLElement | null, done: () => void) => {
  const timer = setTimeout(done, moveTime(element) + 20);
  return () => {
    clearTimeout(timer);
  };
};

/** Where the panels are in their coming and going. */
const usePhase = (
  given: boolean,
  open: boolean,
  side: RefObject<HTMLDivElement | null>,
  onShown?: () => void,
  onGone?: () => void
) => {
  const want = given && open;
  const [phase, setPhase] = useState<Phase>(want ? "open" : "closed");
  const [had, setHad] = useState(given);
  if (had !== given) {
    setHad(given);
  }
  if (want && (phase === "closed" || phase === "going")) {
    // Brought by the host already open, they stand there at once, as they go: the page beside them is laid out once, not again and again as they come in.
    setPhase(had ? "start" : "open");
  }
  if (!want && (phase === "start" || phase === "coming" || phase === "open")) {
    // Taken away by the host, there is nothing left to draw leaving: gone at once.
    setPhase(given ? "going" : "closed");
  }
  if (!given && phase === "going") {
    setPhase("closed");
  }
  // The host's callbacks as they are now, without starting the movement's wait again.
  const told = useRef({ onShown, onGone });
  useEffect(() => {
    told.current = { onShown, onGone };
  });
  useEffect(() => {
    // What each phase waits for before the next; a phase at rest waits for nothing.
    const steps: Partial<Record<Phase, () => () => void>> = {
      start: () =>
        afterPaint(() => {
          setPhase("coming");
        }),
      coming: () =>
        afterMove(side.current, () => {
          setPhase("open");
          told.current.onShown?.();
        }),
      going: () =>
        afterMove(side.current, () => {
          setPhase("closed");
          told.current.onGone?.();
        }),
    };
    return steps[phase]?.();
  }, [phase, side]);
  return phase;
};

/**
 * Where the panels are in going full screen and coming back beside the page (`covered`, F13): beside
 * it; lifted off their side in the box they have there, for one frame; growing over the page as its
 * side takes the column; over it; and easing back to their box beside it as the page's side narrows.
 */
export type Cover = "docked" | "lifting" | "covering" | "covered" | "docking";

/** Where the panels beside the page are in going full screen or coming back, for the page's card in
 * them: it stays shown while they move, and goes at once when they lie over it (F82, batch 4). Only
 * while the panels are out; otherwise "docked". */
export const ShellCoverContext = createContext<Cover>("docked");

/** The step after `cover` toward being over the page (`wanted`) or beside it, or there at once
 * when the host draws the move (`morph`). */
const nextCover = (cover: Cover, wanted: boolean, morph: boolean): Cover => {
  if (wanted) {
    if (morph) {
      return "covered";
    }
    return cover === "docked" ? "lifting" : "covering";
  }
  return morph || cover === "lifting" ? "docked" : "docking";
};

const useCover = (
  wanted: boolean,
  side: RefObject<HTMLDivElement | null>,
  morph: boolean
) => {
  const [cover, setCover] = useState<Cover>(wanted ? "covered" : "docked");
  if (wanted && (cover === "docked" || cover === "docking")) {
    setCover(nextCover(cover, wanted, morph));
  }
  if (
    !wanted &&
    (cover === "lifting" || cover === "covering" || cover === "covered")
  ) {
    setCover(nextCover(cover, wanted, morph));
  }
  useEffect(() => {
    const steps: Partial<Record<Cover, () => () => void>> = {
      lifting: () =>
        afterPaint(() => {
          setCover("covering");
        }),
      covering: () =>
        afterMove(side.current, () => {
          setCover("covered");
        }),
      docking: () =>
        afterMove(side.current, () => {
          setCover("docked");
        }),
    };
    return steps[cover]?.();
  }, [cover, side]);
  return cover;
};

/** How the panels' card stands while they go full screen or come back, by the step they are at. */
const coverLook = (cover: Cover, shown: number) => {
  if (cover === "lifting" || cover === "docking") {
    return [
      styles.lifted(shown),
      cover === "docking" && styles.shifting,
      cover === "docking" && styles.heldDocking(shown),
    ];
  }
  if (cover === "covering") {
    return [
      styles.panelsCovering,
      styles.stillCard,
      styles.shifting,
      styles.heldCovering,
    ];
  }
  return [styles.panelsCovering];
};

/** Where the panels' card stands against the page: beside it, over it, or on its way between. */
const placeLook = ({
  measured,
  covered,
  crowded,
  moving,
  cover,
  shown,
}: {
  measured: boolean;
  covered: boolean;
  crowded: boolean;
  moving: boolean;
  cover: Cover;
  shown: number;
}) => {
  if (moving) {
    return [
      !measured && styles.panelsGuess,
      styles.over,
      ...coverLook(cover, shown),
    ];
  }
  return [
    !measured && styles.panelsGuess,
    covered && !crowded && styles.panelsCovering,
    crowded && styles.panelsCrowded,
    styles.over,
  ];
};

/** The gutter's look: gone where there is nothing to resize, out of sight while the panels move. */
const handleLook = ({
  measured,
  covered,
  cover,
  still,
}: {
  measured: boolean;
  covered: boolean;
  cover: Cover;
  still: boolean;
}) =>
  stylex.props(
    gutterMarker,
    styles.handle,
    !measured && styles.handleGuess,
    covered && cover === "docked" && styles.handleGone,
    !still && styles.handleAway,
    focusRing
  ).className;

/** The panels' share of the column, in percent: none while closed, going or full screen. */
const shareOf = ({
  measured,
  full,
  floating,
  phase,
  shown,
  shared,
}: {
  measured: boolean;
  full: boolean;
  floating: boolean;
  phase: Phase;
  shown: number;
  shared: number;
}) =>
  measured && !full && !floating && (phase === "coming" || phase === "open")
    ? (shown / shared) * 100
    : 0;

/** Whether the panels cover the page for want of room: never while they float over it. */
const crowdedOf = (phase: Phase, tight: boolean, floating: boolean) =>
  phase !== "closed" && tight && !floating;

/** Whether the panels stand at rest beside the page, where the gutter resizes them. */
const stillOf = (
  resting: boolean,
  cover: Cover,
  floating: boolean,
  crowded: boolean,
  narrow: boolean
) => resting && cover === "docked" && !floating && !crowded && !narrow;

/** The room the two cards share, and what the panels get of it. */
const useRoom = ({
  column,
  width = DOCKED_WIDTH,
  min,
  max,
  onNarrowChange,
}: {
  column: RefObject<HTMLDivElement | null>;
  width?: number;
  min: number;
  max: number;
  onNarrowChange: (narrow: boolean) => void;
}) => {
  // The pixels the two cards share, once measured; 0 before (and on a server).
  const [shared, setShared] = useState(0);
  useEffect(() => {
    const element = column.current;
    return element === null || typeof ResizeObserver === "undefined"
      ? undefined
      : watchColumn(element, setShared, onNarrowChange);
  }, [column, onNarrowChange]);
  // Never past half the shell, but never under its least either (the product's Panel).
  // And never so wide the page goes under its least: the panels give way down to their own least
  // first, and only then cover the page.
  const most =
    shared > 0
      ? Math.max(min, Math.min(max, shared / 2, shared - PAGE_ROOM))
      : max;
  const measured = shared > 0;
  return {
    shared,
    most,
    measured,
    shown: clamp(width, min, most),
    tight: measured && shared - min < PAGE_ROOM,
  };
};

interface SideProps {
  closePull: number;
  endDirection: number;
  panels: ReactNode;
  /** The host gives panels, open or not: closed, they stay drawn out of sight. */
  given: boolean;
  phase: Phase;
  shown: number;
  measured: boolean;
  covered: boolean;
  crowded: boolean;
  aside: boolean;
  /** Where they are in going full screen or coming back. */
  cover: Cover;
  headLine: boolean;
  float: ReturnType<typeof useFloat>;
}

/** Whether the panels stand beside the page, at rest or coming and going, as no card of their own:
 * not over the page, not on their way to or from full screen or a window. */
const dockedOf = (over: boolean, cover: Cover, floatMoving: boolean) =>
  !over && cover === "docked" && !floatMoving;

/** The docked panels' open margin (`docked`), with the CSS's guess before the column is measured. */
const openLook = (docked: boolean, measured: boolean) =>
  docked ? [styles.docked, !measured && styles.dockedGuess] : [];

/** Drops outer `overflow: clip` at rest for docked or full-screen chat so WebKit doesn't drop edge wheel events. */
const openChatLook = (
  docked: boolean,
  cover: Cover,
  crowded: boolean,
  floating: boolean,
  phase: Phase
) =>
  phase === "open" && (docked || (cover === "covered" && !crowded && !floating))
    ? styles.openChat
    : null;

/** The docked panels' close gesture: tracks drag 1:1, then glides smoothly out. */
const dockedCloseLook = (
  docked: boolean,
  phase: Phase,
  closePull: number,
  endDirection: number
) => {
  if (!docked) {
    return null;
  }
  if (phase === "going") {
    return styles.dockedGoing(endDirection);
  }
  return closePull === 0 ? null : styles.pullingClosed(closePull);
};

/** What stands in the panels' side: their card, held at its final width while the side moves. */
const PanelsCard = ({
  closePull,
  endDirection,
  panels,
  given,
  phase,
  shown,
  measured,
  covered,
  crowded,
  aside,
  cover,
  headLine,
  float,
}: SideProps) => {
  const out = phase === "coming" || phase === "open";
  // A floating window comes and goes as panels over the page do: it fades in and rises a little.
  const over = covered || crowded || float.on;
  // Full screen by the host's word (not for want of room): their place moves as one movement.
  const moving = !crowded && cover !== "docked";
  const docked = dockedOf(over, cover, float.moving);
  return (
    <div {...stylex.props(styles.hold(shown), over && styles.holdFree)}>
      {given && (
        <div
          data-slot="app-shell-panels"
          data-closed={phase === "closed" ? "" : undefined}
          data-floating={float.on ? "" : undefined}
          inert={phase === "closed" || phase === "going"}
          {...stylex.props(
            styles.panels,
            styles.panelsNarrow,
            ...placeLook({ measured, covered, crowded, moving, cover, shown }),
            ...openLook(docked, measured),
            openChatLook(docked, cover, crowded, float.on, phase),
            dockedCloseLook(docked, phase, closePull, endDirection),
            styles.panelsUnderRow,
            aside && styles.panelsAside,
            // The phone's leaving first, then the wide one: the phone's sets no opacity on a wide
            // shell (null), and after the wide one it took its fade away, so panels over the page
            // (crowded, covered, floating) vanished at the end of their time instead of fading out.
            !out && styles.overAwayNarrow,
            !out && over && styles.overAway,
            phase === "closed" && styles.closedAway,
            ...float.look
          )}
        >
          <PanelPlaceContext value={{ ...float.value, beside: !over }}>
            {panels}
          </PanelPlaceContext>
          <CardLine />
          {headLine && !docked && (
            <span
              aria-hidden="true"
              data-slot="app-shell-panels-head-line"
              {...stylex.props(styles.headLine)}
            />
          )}
          {float.edges}
        </div>
      )}
    </div>
  );
};

/** How the two sides travel while the panels come or go: nothing at rest. */
const travelOf = (phase: Phase) => {
  if (phase === "open" || phase === "closed") {
    return null;
  }
  return phase === "going" ? styles.sideGoing : styles.sideComing;
};

/** How the two sides travel while the panels float off or dock again: as when they come. */
const floatTravelOf = (moving: boolean) => (moving ? styles.sideComing : null);

/** How the two sides travel while the panels go full screen or come back: nothing at rest. */
const coverTravelOf = (cover: Cover) =>
  cover === "covering" || cover === "docking" ? styles.sideComing : null;

/** Ends the resizer's own drag while the button is still down, as a cancelled pointer does: it gives
 * up its capture, its cursor and its hold on text selection. It has no other way to be told. */
const letGo = (grip: HTMLElement, pointerId: number) => {
  grip.dispatchEvent(
    new PointerEvent("pointercancel", { bubbles: true, pointerId })
  );
};

/** The resizer captures the pointer even in its extended hit area. Its layout stops at the
 * limits, so measure the remaining travel from the same press. Far enough past a limit, the panels
 * close or go full screen at once, without waiting for the release. */
const usePanelDrag = ({
  enabled,
  phase,
  cover,
  shown,
  min,
  most,
  onClose,
  onExpand,
  onWidthChange,
}: {
  min: number;
  onClose: PanelsProps["onClose"];
  onExpand: PanelsProps["onExpand"];
  onWidthChange: PanelsProps["onWidthChange"];
  enabled: boolean;
  phase: Phase;
  cover: Cover;
  shown: number;
  most: number;
}) => {
  const handle = useRef<HTMLDivElement>(null);
  const [wanted, setWanted] = useState<number>();
  const [endDirection, setEndDirection] = useState(1);
  // Keep the edge width for the departure, including the first frame of a view transition.
  // The next time the panels dock they take their saved width again.
  if (
    !enabled &&
    phase !== "going" &&
    cover !== "lifting" &&
    cover !== "covering" &&
    wanted !== undefined
  ) {
    setWanted(undefined);
  }
  /** What a pull this far past an edge does, if it does anything. The saved width stays as it is. */
  const pastEdge = useEffectEvent((width: number) => {
    if (width <= min - EDGE_PULL && onClose) {
      return { edge: min, commit: onClose };
    }
    if (width >= most + EDGE_PULL && onExpand) {
      return { edge: most, commit: onExpand };
    }
    return null;
  });
  const resize = useEffectEvent((width: number, start: number) => {
    setWanted(undefined);
    const next = clamp(width, min, most);
    if (next !== start) {
      onWidthChange?.(next);
    }
  });
  const start = useEffectEvent((event: PointerEvent) => {
    const grip = handle.current;
    if (
      !event.isPrimary ||
      event.button !== 0 ||
      grip?.hasPointerCapture(event.pointerId) !== true
    ) {
      return null;
    }
    const towardEnd = readsBackward(grip) ? -1 : 1;
    setEndDirection(towardEnd);
    const at = shown;
    const listeners = new AbortController();
    const { signal } = listeners;
    const cancel = () => {
      listeners.abort();
      setWanted(undefined);
    };
    const follow = (pointer: PointerEvent) => {
      if (event.pointerId !== pointer.pointerId) {
        return;
      }
      const released = pointer.type === "pointerup";
      if (
        pointer.type === "pointercancel" ||
        (!released && pointer.buttons === 0)
      ) {
        cancel();
        return;
      }
      const width = at - (pointer.clientX - event.clientX) * towardEnd;
      const past = pastEdge(width);
      if (past !== null) {
        // The moment the pull is far enough, with the button still down: the drag ends here.
        listeners.abort();
        letGo(grip, event.pointerId);
        setWanted(past.edge);
        past.commit();
      } else if (released) {
        listeners.abort();
        resize(width, at);
      } else {
        setWanted(width);
      }
    };
    window.addEventListener("pointermove", follow, { signal });
    window.addEventListener("pointerup", follow, { signal });
    window.addEventListener("pointercancel", follow, { signal });
    grip.addEventListener(
      "lostpointercapture",
      (lost) => {
        if (lost.pointerId === event.pointerId) {
          cancel();
        }
      },
      { signal }
    );
    // Listen alongside the resizer so it can also release pointer capture on Escape.
    grip.ownerDocument.addEventListener(
      "keydown",
      (key) => {
        if (key.key === "Escape") {
          key.preventDefault();
          key.stopPropagation();
          cancel();
        }
      },
      { capture: true, signal }
    );
    return listeners;
  });
  useEffect(() => {
    let active: AbortController | null = null;
    const down = (event: PointerEvent) => {
      if (!active || active.signal.aborted) {
        active = start(event);
      }
    };
    if (enabled) {
      window.addEventListener("pointerdown", down);
    }
    return () => {
      active?.abort();
      window.removeEventListener("pointerdown", down);
    };
  }, [enabled]);
  const width = wanted === undefined ? shown : clamp(wanted, min, most);
  const extra = (wanted ?? shown) - width;
  const pull = Math.min(
    onExpand ? 1 : 0,
    Math.max(onClose ? -1 : 0, extra / EDGE_PULL)
  );
  return {
    handle,
    width,
    closePull: Math.max(0, -pull) * endDirection,
    endDirection,
    glow: stylex.props(styles.pullingOpen(Math.max(0, pull))),
  };
};

export const Panels = ({
  card,
  panels,
  open,
  onShown,
  onGone,
  width,
  min,
  max,
  covered,
  morph,
  aside,
  resizeLabel,
  onWidthChange,
  onNarrowChange,
  onCrowdedChange,
  onClose,
  onExpand,
  keep,
  headLine = true,
  narrow,
  ...place
}: PanelsProps) => {
  const column = useRef<HTMLDivElement>(null);
  const side = useRef<HTMLDivElement>(null);
  const given = panels !== undefined && panels !== null;
  const phase = usePhase(given, open, side, onShown, onGone);
  // Closed, by their Close, Escape or the host: focus goes back to what opened them, never the body.
  useFocusReturn(given && open, column);
  // Floating, the panels lie over the page as a window and their side of the group has no width: the
  // page has the column, as with no panels. Never on a phone or full screen.
  const {
    shared,
    most,
    measured,
    shown: preferred,
    tight,
  } = useRoom({
    column,
    width,
    min,
    max,
    onNarrowChange,
  });
  const float = useFloat({
    ...place,
    column,
    narrow,
    covered,
    width,
    min,
    max,
    onWidthChange,
    docked: preferred,
    morph: morph === true,
  });
  const crowded = crowdedOf(phase, tight, float.on);
  // Full screen by the host's word: the page's side takes the whole column (its card the panels'
  // ground), and the two move there and back as the panels' coming and going do.
  const cover = useCover(covered && !crowded, side, morph === true);
  const full = cover === "covering" || cover === "covered";
  const resting = phase === "open";
  // At rest beside the page: only then can the gutter resize them.
  const still = stillOf(
    resting,
    cover,
    float.on || float.moving,
    crowded,
    narrow
  );
  const {
    handle,
    width: shown,
    closePull,
    endDirection,
    glow,
  } = usePanelDrag({
    enabled: still,
    phase,
    cover,
    shown: preferred,
    min,
    most,
    onClose,
    onExpand,
    onWidthChange,
  });

  useEffect(() => {
    onCrowdedChange(measured ? crowded : undefined);
  }, [measured, crowded, onCrowdedChange]);

  // While they cover the page, the panels hold the focus the page had, Escape closes them, and once
  // they stand beside it again focus goes back where it was.
  useEffect(() => {
    const element = column.current;
    return crowded && element !== null
      ? holdFocus(element, onClose, keep)
      : undefined;
  }, [crowded, onClose, keep]);
  const percent = shareOf({
    measured,
    full,
    floating: float.on,
    phase,
    shown,
    shared,
  });

  const changed = (layout: number[], details: ResizableLayoutChangeDetails) => {
    // The group laying itself out again as the window resizes is not a person resizing.
    const [, share] = layout;
    if (
      details.reason === "resize" ||
      details.reason === "drag" ||
      !measured ||
      !still ||
      onWidthChange === undefined ||
      share === undefined
    ) {
      return;
    }
    const next = clamp((share / 100) * shared, min, most);
    if (next !== width) {
      onWidthChange(next);
    }
  };
  const travel =
    travelOf(phase) ?? coverTravelOf(cover) ?? floatTravelOf(float.moving);
  // What the page's card is told of the move: only while the panels are out.
  const told: Cover = resting ? cover : "docked";
  const held = told !== "docked" && told !== "covered";
  const group = measured
    ? {
        layout: [100 - percent, percent],
        step: (STEP / shared) * 100,
        largeStep: (LARGE_STEP / shared) * 100,
      }
    : {};

  return (
    <div
      ref={column}
      data-slot="app-shell-column"
      data-crowded={crowded ? "" : undefined}
      data-panels={phase}
      {...stylex.props(styles.column, !resting && styles.columnAway)}
    >
      <span
        aria-hidden="true"
        data-slot="app-shell-probe"
        {...stylex.props(styles.probe)}
      />
      <Resizable
        {...group}
        onLayoutChange={changed}
        {...stylex.props(styles.group)}
      >
        <ResizablePanelPrimitive {...stylex.props(styles.side, travel)}>
          <div
            data-slot="app-shell-fit"
            {...stylex.props(styles.fit, held && styles.heldPage(shown))}
          >
            <ShellCoverContext.Provider value={told}>
              {card}
            </ShellCoverContext.Provider>
          </div>
        </ResizablePanelPrimitive>
        {/* Full screen by the host's word the gutter keeps its room, out of sight, so the page's card
            ends the window's margin from the column's end, as it does beside the panels. */}
        <ResizableHandlePrimitive
          ref={handle}
          aria-label={resizeLabel}
          data-slot="app-shell-panel-handle"
          disabled={covered || !still}
          className={handleLook({ measured, covered, cover, still })}
        >
          {/* Its wider reach for a pointer only while there is something to resize: with no panels
              the gutter is the window's margin, and the reach stood 4px past the window (F80). */}
          {still && <span aria-hidden="true" {...stylex.props(styles.reach)} />}
          <span aria-hidden="true" {...stylex.props(styles.seam)} />
          <span aria-hidden="true" {...glow} />
          <span aria-hidden="true" {...stylex.props(styles.grip)} />
        </ResizableHandlePrimitive>
        <ResizablePanelPrimitive
          ref={side}
          defaultSize={given && open ? `${shown}px` : "0px"}
          minSize={still ? `${min}px` : "0px"}
          maxSize={`${most}px`}
          {...stylex.props(styles.side, travel)}
        >
          <div data-slot="app-shell-fit" {...stylex.props(styles.fit)}>
            <PanelsCard
              closePull={closePull}
              endDirection={endDirection}
              panels={panels}
              given={given}
              phase={phase}
              shown={shown}
              measured={measured}
              covered={covered}
              crowded={crowded}
              aside={aside}
              cover={cover}
              headLine={headLine}
              float={float}
            />
          </div>
        </ResizablePanelPrimitive>
      </Resizable>
      {float.ghost}
    </div>
  );
};
