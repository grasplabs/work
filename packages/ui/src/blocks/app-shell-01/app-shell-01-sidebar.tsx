// The app shell's sidebar parts, which stand in AppShell's `sidebar` (or AppShellSidebar): the rows
// as data in their groups (AppShellNav), the switch of the main list's views under the head
// (AppShellSwitch), and the person at the foot with their menu (AppShellProfile). Each is drawn with
// Sidebar's parts; a level's head is Sidebar's own SidebarLevelHeader. Their words come from the
// I18nProvider (`appShell`).
//
//   <AppShell sidebar={
//     <>
//       <SidebarLevels value={level}>
//         <SidebarLevel value="main">
//           <AppShellSwitch aria-label="Views" tabs={views} value={view} onValueChange={setView}>
//             <AppShellNav aria-label="Main" groups={groups} />
//           </AppShellSwitch>
//         </SidebarLevel>
//         <SidebarLevel value="settings">
//           <SidebarLevelHeader>
//             <SidebarLevelTrigger value="main" asChild aria-label="Back"><Link to="/" /></SidebarLevelTrigger>
//             <SidebarLevelTitle asChild><Link to="/settings">Settings</Link></SidebarLevelTitle>
//           </SidebarLevelHeader>
//           <AppShellNav aria-label="Settings" groups={settings} />
//         </SidebarLevel>
//       </SidebarLevels>
//       <AppShellProfile name="Anna de Vries" detail="Northwind Finance" entries={menu} />
//     </>
//   } />
"use client";

import * as stylex from "@stylexjs/stylex";
import {
  MenuContent,
  MenuItem,
  MenuItemIcon,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
} from "@ui-sdk/react/menu";
import { renderElement } from "@ui-sdk/react/primitive";
import { useEffect, useEffectEvent, useId, useRef, useState } from "react";
import type {
  FocusEvent,
  RefObject,
  KeyboardEvent,
  MouseEvent,
  ReactElement,
  ReactNode,
  RefCallback,
} from "react";

import { AgentIndicator } from "../../components/agent-indicator";
import { Avatar, AvatarFallback, AvatarImage } from "../../components/avatar";
import {
  CollapsibleContent,
  CollapsibleTrigger,
} from "../../components/collapsible";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "../../components/context-menu";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/dropdown-menu";
import {
  SidebarCollapsible,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupAction,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuAction,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "../../components/sidebar";
import {
  sidebarMarker,
  sidebarMenuItemMarker,
} from "../../components/sidebar.stylex";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "../../components/tooltip";
import { useI18n } from "../../lib/i18n";
import {
  CheckIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  EllipsisIcon,
  PinFilledIcon,
  PinIcon,
  Icon,
} from "../../lib/icons";
import type { IconData } from "../../lib/icons";
import { focusRingInset, menuStyles, visuallyHidden } from "../../lib/styles";
import {
  colors,
  duration,
  font,
  media,
  radius,
  shadow,
  size,
  space,
} from "../../lib/tokens.stylex";
import { durations, popup } from "../../lib/tokens.values";
import { announce, renamed } from "../../lib/utils";
import { iconVars, motionVars } from "../../lib/vars.stylex";
import { switchMarker } from "./app-shell-01.stylex";

const HOVER = media.hover;
const COARSE = media.pointerCoarse;
const FORCED = media.forcedColors;
// A row whose dots' menu is open.
const HELD_OPEN = ":has([data-slot=sidebar-menu-action][aria-expanded=true])";
const HIGHLIGHTED = ":is([data-highlighted])";
// Folded to its icons, as Sidebar's own parts read it: a function the compiler calls.
const onRail = () =>
  stylex.when.ancestor(
    '[data-state="collapsed"][data-collapsible="icon"]',
    sidebarMarker
  );

/** How far the switch's track stands round its tabs, on all four sides, and between them. */
const INSET = "2px";
/** The track's corner: the system's, as round as a pill at most. */
const TRACK_CORNER = `min(${radius.xl}, calc((${size.sidebarIconButton} + 2 * ${INSET}) / 2))`;
/** A tab's corner, and the thumb's: the track's less the inset, so the two nest. */
const TAB_CORNER = `calc(${TRACK_CORNER} - ${INSET})`;
/** The chosen ground's veil in dark, as a segmented chosen tab has it. */
const VEIL = `linear-gradient(light-dark(transparent, ${colors.accentActive}), light-dark(transparent, ${colors.accentActive}))`;
/** How far the person's menu stands off their row. */
const MENU_GAP = 6;

/** How far a group's action reaches back over its label's hairline, and a space-1 clear of it. */
const ACTION_CLEAR = `calc((${size.sidebarMenuButtonHeight} - ${size.sidebarIconButton}) / 2 + ${size.sidebarIconButton} - ${size.sidebarRowInline} + ${space["1"]})`;
/** The soft end the hairline fades over, before the room its action stands in. */
const ACTION_FADE = space["5"];

const styles = stylex.create({
  // ---- The rows ----
  labelWords: {
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // A hairline from a label's words to its end, the group's own rule.
  labelLine: {
    position: "relative",
    flexGrow: 1,
    minWidth: space["3"],
    height: size.hairline,
    backgroundColor: { default: colors.sidebarBorder, [FORCED]: "CanvasText" },
  },
  // Where the line runs to the label's end under its group's action, the line keeps its full
  // length at rest; while the action shows (the label or the action pointed at or focused, or on
  // a touch screen) its end fades into the sidebar's ground, clearing the action's room, in step
  // with the action coming in.
  labelLineFade: {
    position: "absolute",
    insetBlock: 0,
    insetInlineEnd: 0,
    width: `calc(${ACTION_CLEAR} + ${ACTION_FADE})`,
    backgroundImage: {
      default: `linear-gradient(to right, transparent, ${colors.sidebar} ${ACTION_FADE})`,
      ":dir(rtl)": `linear-gradient(to left, transparent, ${colors.sidebar} ${ACTION_FADE})`,
      [FORCED]: {
        default: `linear-gradient(to right, transparent, Canvas ${ACTION_FADE})`,
        ":dir(rtl)": `linear-gradient(to left, transparent, Canvas ${ACTION_FADE})`,
      },
    },
    opacity: {
      default: 0,
      [stylex.when.ancestor(":hover")]: 1,
      [stylex.when.ancestor(":focus-visible")]: 1,
      [stylex.when.ancestor(
        ':has(+ [data-slot="sidebar-group-action"]:is(:hover, :focus-visible))'
      )]: 1,
      [COARSE]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
  },
  labelCount: { flexShrink: 0, fontVariantNumeric: "tabular-nums" },
  // At the end of a label with a count or a chevron after its line, the room its group's action
  // stands in, so they stand before the action, never under it.
  labelActionRoom: { flexShrink: 0, width: size.sidebarIconButton },
  // Open, it points down; folded, the way of reading.
  chevron: {
    display: "inline-flex",
    flexShrink: 0,
    transform: {
      default: "none",
      ':is([aria-expanded="true"] > *)': "rotate(90deg)",
      ':is([aria-expanded="true"] > *):dir(rtl)': "rotate(-90deg)",
    },
    transitionProperty: "transform",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // The way to all of a group's rows: the rows' weight, in their quieter ink; the full ink while
  // its row is pointed at, so it reads clearly on the hover fill.
  more: {
    color: {
      default: colors.sidebarSecondaryForeground,
      [stylex.when.ancestor(":hover", sidebarMenuItemMarker)]: {
        default: colors.sidebarSecondaryForeground,
        [HOVER]: colors.sidebarForeground,
      },
    },
  },
  name: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: "0%",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  // A one-line name that pans: cut clean, not with an ellipsis, and softened continuously at both
  // edges (`--pan-fade-start` and `--pan-fade-end`, kept by usePan) so the text glides naturally
  // out of the fade zone without popping off when it reaches either end.
  pans: {
    whiteSpace: "nowrap",
    textOverflow: "clip",
    maskImage: {
      default: "none",
      ':is([data-fade="end"], [data-fade="both"], [data-fade="start"])':
        "linear-gradient(to right, transparent 0, black var(--pan-fade-start, 0px), black calc(100% - var(--pan-fade-end, 0px)), transparent 100%)",
      ':is([data-fade="end"], [data-fade="both"], [data-fade="start"]):dir(rtl)':
        "linear-gradient(to left, transparent 0, black var(--pan-fade-start, 0px), black calc(100% - var(--pan-fade-end, 0px)), transparent 100%)",
    },
  },
  // A row with a second line: as tall as its lines.
  words: { display: "flex", flexDirection: "column", minWidth: 0 },
  detail: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    fontWeight: font.weightNormal,
    letterSpacing: "normal",
    color: colors.mutedForeground,
  },
  end: {
    flexShrink: 0,
    marginInlineStart: "auto",
    fontSize: font.textXs,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    letterSpacing: "normal",
    fontVariantNumeric: "tabular-nums",
    color: colors.mutedForeground,
  },
  empty: {
    margin: 0,
    paddingInline: `calc(${space["2"]} + ${size.sidebarRowInline})`,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.sidebarSecondaryForeground,
    textWrap: "pretty",
  },
  // Renaming, the field over the row shows the words: the row's own stand hidden in their place,
  // and what stands at its end (its time, its Working mark) with them.
  renaming: { visibility: "hidden" },
  // A row with its own menu keeps its name in the ink while the pointer is anywhere on it, its
  // dots too, and while their menu is open; the row's link draws its one hover fill (Damsko's
  // SidebarMenuButton finds the dots beside it).
  heldInk: {
    color: {
      default: null,
      [stylex.when.ancestor(":hover", sidebarMenuItemMarker)]: {
        default: null,
        [HOVER]: colors.sidebarForeground,
      },
      [stylex.when.ancestor(HELD_OPEN, sidebarMenuItemMarker)]:
        colors.sidebarForeground,
    },
  },
  // The mark at a row's end (its status, the Working mark, the unread dot, a pin), in an icon's
  // room, never squeezed; folded to the icons it goes, as a row's action and its count do.
  working: {
    display: { default: "inline-flex", [onRail()]: "none" },
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "center",
    marginInlineStart: "auto",
  },
  // A status's mark: still, in an icon's room as the Working mark is, in the quiet ink.
  statusMark: {
    display: "inline-flex",
    color: { default: colors.mutedForeground, [FORCED]: "CanvasText" },
    [iconVars.size]: size.iconSm,
  },
  // The unread dot: small and round, in the primary colour that reads on the page, two of the Working mark's pixels across,
  // so it stands as large as that mark's light.
  unreadDot: {
    width: `calc(${size.agentIndicatorDot} * 2)`,
    height: `calc(${size.agentIndicatorDot} * 2)`,
    borderRadius: radius.full,
    backgroundColor: { default: colors.progressBg, [FORCED]: "CanvasText" },
  },
  // A quiet pin at the row's end for a pinned row with no pin of its own to press.
  pinnedMark: {
    [iconVars.size]: size.badgeIcon,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    color: colors.sidebarTertiaryForeground,
  },
  // On a row with actions, flush at its end where the ⋯ comes: it gives way to the actions while
  // the row is pointed at, holds focus or has its menu open, on the time they come in, so nothing
  // stands three wide; on a touch screen, where the actions always show, before them.
  endSlot: {
    position: { default: "absolute", [COARSE]: "static" },
    insetBlock: 0,
    insetInlineEnd: space["1"],
    width: { default: size.sidebarIconButton, [COARSE]: "auto" },
    opacity: {
      default: 1,
      [stylex.when.ancestor(":hover", sidebarMenuItemMarker)]: {
        default: 1,
        [HOVER]: 0,
      },
      [stylex.when.ancestor(":has(:focus-visible)", sidebarMenuItemMarker)]: 0,
      [stylex.when.ancestor(HELD_OPEN, sidebarMenuItemMarker)]: 0,
      [COARSE]: 1,
    },
    transitionProperty: "opacity",
    transitionDuration: motionVars.hover,
    transitionTimingFunction: duration.ease,
  },
  // A pinned row's mark: before its pin, which stands outermost.
  beforePin: {
    insetInlineEnd: `calc(${space["1"]} + ${size.sidebarIconButton})`,
  },
  // The rename field: the row's own box (its fill's start, end, height and corner) over the row's
  // link, which stays drawn under it, its words hidden; the row's type, so nothing jumps.
  field: {
    position: "absolute",
    inset: 0,
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    margin: 0,
    paddingInlineEnd: size.sidebarRowInline,
    borderWidth: 0,
    borderRadius: radius.sidebarRowRadius,
    cornerShape: radius.shape,
    backgroundColor: "transparent",
    color: colors.sidebarForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    letterSpacing: size.sidebarTracking,
  },
  // A quiet row's field in the regular weight, an unread row's in the semibold, as their words.
  fieldQuiet: { fontWeight: font.weightNormal },
  fieldUnread: { fontWeight: font.weightSemibold },

  // ---- The switch ----
  row: {
    flexShrink: 0,
    paddingInline: space["2"],
    paddingBlockStart: space["1"],
  },
  track: {
    position: "relative",
    display: "flex",
    boxSizing: "border-box",
    width: "100%",
    gap: INSET,
    padding: INSET,
    borderRadius: TRACK_CORNER,
    cornerShape: radius.shape,
    backgroundColor: colors.sidebarHover,
    outline: { default: "none", [FORCED]: "1px solid CanvasText" },
    outlineOffset: "-1px",
  },
  // The chosen ground, one for the switch: it travels from the tab left to the tab chosen, its
  // leading edge first and its trailing edge after. Until it stands (before script) and in forced
  // colours, the chosen tab draws its own ground instead.
  thumb: {
    position: "absolute",
    insetBlock: INSET,
    left: 0,
    width: 0,
    boxSizing: "border-box",
    borderRadius: TAB_CORNER,
    cornerShape: radius.shape,
    backgroundColor: colors.sidebarCard,
    backgroundImage: VEIL,
    boxShadow: shadow.sm,
    pointerEvents: "none",
    display: {
      default: "none",
      [stylex.when.ancestor("[data-thumb]", switchMarker)]: {
        default: "block",
        [FORCED]: "none",
      },
    },
  },
  tab: {
    position: "relative",
    display: "inline-flex",
    flexGrow: 1,
    flexBasis: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: size.sidebarIconGap,
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: size.sidebarIconButton,
    margin: 0,
    paddingBlock: 0,
    paddingInline: `calc(${size.sidebarRowInline} - ${INSET})`,
    borderWidth: 0,
    borderRadius: TAB_CORNER,
    cornerShape: radius.shape,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    letterSpacing: size.sidebarTracking,
    whiteSpace: "nowrap",
    color: {
      default: colors.sidebarSecondaryForeground,
      [HOVER]: {
        default: colors.sidebarSecondaryForeground,
        ":hover": colors.sidebarForeground,
      },
    },
    backgroundColor: "transparent",
    cursor: "pointer",
    WebkitTapHighlightColor: "transparent",
    touchAction: "manipulation",
    transitionProperty: "color, background-color",
    transitionDuration: `${motionVars.ui}, ${motionVars.hover}`,
    transitionTimingFunction: duration.ease,
  },
  // Chosen: its ink, and its own ground only until the thumb stands (and always in forced colours).
  tabChosen: {
    forcedColorAdjust: { default: null, [FORCED]: "none" },
    color: { default: colors.sidebarForeground, [FORCED]: "HighlightText" },
    backgroundColor: {
      default: colors.sidebarCard,
      [stylex.when.ancestor("[data-thumb]", switchMarker)]: {
        default: "transparent",
        [FORCED]: "Highlight",
      },
      [FORCED]: "Highlight",
    },
    backgroundImage: {
      default: VEIL,
      [stylex.when.ancestor("[data-thumb]", switchMarker)]: "none",
      [FORCED]: "none",
    },
    boxShadow: {
      default: shadow.sm,
      [stylex.when.ancestor("[data-thumb]", switchMarker)]: "none",
      [FORCED]: "none",
    },
  },
  // A finger's target, the look unchanged.
  target: {
    position: "absolute",
    insetInline: 0,
    insetBlock: {
      default: 0,
      [COARSE]: `calc((${size.sidebarIconButton} - ${size.tapTarget}) / 2)`,
    },
  },
  hold: { position: "relative", display: "inline-flex", minWidth: 0 },
  tabWords: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // How many wait: a red dot on its icon's corner, raised at the words' end when it has no icon.
  count: {
    position: "absolute",
    insetBlockStart: `calc(${space["2"]} / -2 + ${size.hairline} / 2)`,
    insetInlineStart: `calc(100% - ${space["2"]} / 2 - ${size.hairline})`,
    width: `calc(${space["2"]} - ${size.hairline})`,
    height: `calc(${space["2"]} - ${size.hairline})`,
    borderRadius: radius.full,
    backgroundColor: { default: colors.destructive, [FORCED]: "Highlight" },
    backgroundImage: {
      default: `radial-gradient(circle at 35% 30%, oklch(from ${colors.destructive} calc(l + 0.09) c h), ${colors.destructive} 55%, oklch(from ${colors.destructive} calc(l - 0.05) c h))`,
      [FORCED]: "none",
    },
    boxShadow: {
      default: `0 ${size.hairline} calc(${size.hairline} * 2) ${colors.destructiveShadowColor}`,
      [FORCED]: "none",
    },
  },
  countAtWords: { insetInlineStart: "100%", marginInlineStart: space["1"] },
  panel: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minHeight: 0,
  },
  leaving: {
    position: "absolute",
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    pointerEvents: "none",
  },

  // ---- The person at the foot ----
  // The person's name over one quiet line, cut where the row ends.
  who: { display: "grid", flexGrow: 1, minWidth: 0, textAlign: "start" },
  person: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: font.weightMedium,
    lineHeight: font.sidebarNameLine,
  },
  personDetail: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: colors.sidebarSecondaryForeground,
    fontSize: font.textXs,
    lineHeight: font.sidebarNoteLine,
    fontWeight: font.weightNormal,
    letterSpacing: "normal",
  },
  // The initials in their own spacing, not the row's tighter one.
  face: { display: "contents", letterSpacing: "normal" },
  // The chevrons quieter than the words, as the rows' end marks are.
  chevrons: {
    display: "flex",
    flexShrink: 0,
    color: colors.sidebarTertiaryForeground,
  },
  // The menu: as wide as the person's row, over it, on the sidebar's menu ground, a small corner,
  // its items a row tall in the regular weight.
  menu: {
    width: "var(--anchor-width)",
    minWidth: 0,
    maxWidth: `calc(100vw - 2 * ${space.popupGutter})`,
    backgroundColor: colors.sidebarMenu,
    borderRadius: radius.sidebarMenuRadius,
    cornerShape: radius.shape,
    fontWeight: font.weightNormal,
  },
  // A submenu is as wide as its longest choice.
  subMenu: {
    width: "auto",
    minWidth: 0,
    backgroundColor: colors.sidebarMenu,
    borderRadius: radius.sidebarMenuRadius,
    cornerShape: radius.shape,
    fontWeight: font.weightNormal,
  },
  item: {
    [iconVars.size]: size.sidebarIcon,
    [iconVars.stroke]: size.iconStroke,
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    boxSizing: "border-box",
    minHeight: {
      default: size.sidebarMenuButtonHeight,
      [COARSE]: size.tapTarget,
    },
    paddingBlock: "6px",
    paddingInline: size.sidebarRowInline,
    borderRadius: radius.sm,
    cornerShape: radius.shape,
    color: {
      default: colors.foreground,
      [FORCED]: { default: "CanvasText", [HIGHLIGHTED]: "HighlightText" },
    },
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightNormal,
    textDecoration: "none",
    whiteSpace: "nowrap",
    cursor: "default",
    userSelect: "none",
    outline: "none",
    WebkitTapHighlightColor: "transparent",
    backgroundColor: {
      default: "transparent",
      [HIGHLIGHTED]: { default: colors.accentHighlight, [FORCED]: "Highlight" },
    },
  },
  destructive: {
    color: {
      default: colors.destructive,
      [FORCED]: { default: "CanvasText", [HIGHLIGHTED]: "HighlightText" },
    },
  },
  // A choice keeps room at its end for the tick.
  choice: {
    paddingInlineEnd: `calc(${size.sidebarRowInline} + ${size.sidebarIcon} + ${space["2"]})`,
  },
  itemIcon: { display: "inline-flex", flexShrink: 0, color: "inherit" },
  itemWords: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  itemEnd: { display: "inline-flex", flexShrink: 0, marginInlineStart: "auto" },
  tick: {
    position: "absolute",
    insetInlineEnd: size.sidebarRowInline,
    display: "inline-flex",
  },
  // The theme's row: its words at the start, the segments at the end.
  themeRow: {
    [iconVars.size]: size.sidebarIcon,
    [iconVars.stroke]: size.iconStroke,
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minHeight: {
      default: size.sidebarMenuButtonHeight,
      [COARSE]: size.tapTarget,
    },
    paddingInlineStart: size.sidebarRowInline,
    color: { default: colors.foreground, [FORCED]: "CanvasText" },
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
  },
  themeWords: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    flexGrow: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  // The segments, one per choice, each its icon, on a pill track.
  segments: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    position: "relative",
    display: "inline-grid",
    flexShrink: 0,
    gridAutoFlow: "column",
    gridAutoColumns: "minmax(0, 1fr)",
    padding: space["1"],
    backgroundColor: colors.accent,
    borderRadius: radius.full,
    borderWidth: { default: 0, [FORCED]: 1 },
    borderStyle: "solid",
    borderColor: "CanvasText",
  },
  pill: {
    position: "absolute",
    insetBlock: space["1"],
    insetInlineStart: space["1"],
    boxSizing: "border-box",
    backgroundColor: colors.sidebarMenu,
    borderRadius: radius.full,
    boxShadow: shadow.sm,
    borderWidth: { default: 0, [FORCED]: 2 },
    borderStyle: "solid",
    borderColor: "Highlight",
    transitionProperty: "transform",
    transitionDuration: {
      default: duration.mark,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  segment: {
    position: "relative",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minHeight: { default: space["5"], [COARSE]: size.tapTarget },
    paddingInline: space["1"],
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: "transparent",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    whiteSpace: "nowrap",
    cursor: "pointer",
    outline: "none",
    outlineStyle: {
      default: "none",
      ":is([data-highlighted]):focus-visible": "solid",
    },
    outlineWidth: size.ringWidth,
    outlineColor: colors.ring,
    outlineOffset: `calc(-1 * ${size.ringWidth})`,
    color: {
      default: colors.mutedForeground,
      [HIGHLIGHTED]: colors.foreground,
      [HOVER]: { default: null, ":hover": colors.foreground },
      [FORCED]: "CanvasText",
    },
    transitionProperty: "color",
    transitionDuration: motionVars.hover,
    WebkitTapHighlightColor: "transparent",
  },
  segmentOn: { color: colors.foreground },
  separator: {
    height: size.hairline,
    marginBlock: space["1"],
    marginInline: `calc(-1 * ${space.popupPadding})`,
    backgroundColor: { default: colors.sidebarBorder, [FORCED]: "CanvasText" },
  },
});

// Where the row's name stood when renaming started, so the field's words stand exactly there; and
// where the theme row's pill stands, one choice's width along.
const placed = stylex.create({
  at: (start: string, top: string, bottom: string) => ({
    paddingInlineStart: start,
    paddingBlockStart: top,
    paddingBlockEnd: bottom,
  }),
  pill: (choices: number, chosen: number) => ({
    width: `calc((100% - 2 * ${space["1"]}) / ${String(choices)})`,
    transform: {
      default: `translateX(${String(chosen * 100)}%)`,
      ":dir(rtl)": `translateX(${String(chosen * -100)}%)`,
    },
  }),
});

/** A link drawn from data: the router's element (`render`), else an `<a>` to `href`. */
const linkOf = (
  where: { href?: string; render?: ReactElement<Record<string, unknown>> },
  props: Record<string, unknown>
): ReactElement =>
  renderElement("a", { href: where.href, ...props }, where.render);

/** Whether data leads somewhere: an `href`, or the router's own link. */
const leads = (where: { href?: string; render?: ReactElement }): boolean =>
  where.href !== undefined || where.render !== undefined;

const reduced = () =>
  window.matchMedia("(prefers-reduced-motion: reduce)").matches;

const easeOut = (x: number) => 1 - (1 - x) ** 3;

// ---- The rows ------------------------------------------------------------------------------------

/** One entry of a row's menu: a choice, or a line between choices. */
export type AppShellRowAction =
  | {
      /** What `onAction` hears. */
      value: string;
      /** Its words. */
      label: string;
      icon: IconData;
      /** A choice that removes or destroys, in the danger ink. */
      destructive?: boolean;
      /** It renames the row in place (a row with `onRename`), rather than telling `onAction`. */
      rename?: boolean;
    }
  | "separator";

/** A row under a row: a page within it. */
export interface AppShellNavSubRow {
  /** What it is kept under, one of its own among its neighbours: two rows may share a name. */
  id: string;
  /** Its name. */
  label: string;
  /** Where it leads. */
  href?: string;
  /** The element its link is drawn as, for a router's link (`render: <Link to="/apps" />`). */
  render?: ReactElement<Record<string, unknown>>;
  /** Whether it is the page shown (`aria-current="page"`). */
  current?: boolean;
}

/** How things stand at a row, in the caller's own mark: its icon, and what it is called. */
export interface AppShellRowStatus {
  /** A still mark, drawn in an icon's room. */
  icon: IconData;
  /** What a screen reader hears of it, and what the row's tooltip says of it. */
  label: string;
}

/** One row: a link to a page (or a button), its icon, and what stands at its end. */
export interface AppShellNavRow extends AppShellNavSubRow {
  icon?: IconData;
  /** Runs when the row is pressed; a row without `href` or `render` is a button. */
  onClick?: (event: MouseEvent<HTMLElement>) => void;
  /** Its own rows, under its name. */
  rows?: readonly AppShellNavSubRow[];
  /** A second, quieter line under its name: the row grows to two lines. */
  detail?: string;
  /** Short words at the row's end, quiet, instead of a count ("2d"). */
  end?: string;
  /** What a screen reader hears of `end`. @default `end` */
  endText?: string;
  /** Its name in the regular weight: a thing in a list of them (a chat), not a place. */
  quiet?: boolean;
  /** How many things wait there: a small pill at the row's end. None at 0. */
  count?: number;
  /** What a screen reader hears of the count ("3 waiting"). @default the number */
  countText?: string;
  /**
   * Something works there now: the Working mark at the row's end, said as the I18nProvider's
   * `appShell.working`. A `status` takes its place while it is given.
   */
  working?: boolean;
  /**
   * Something there not seen yet: a small dot at the row's end, where the Working mark stands;
   * the Working mark and a `status` each take its place while they hold. Said as
   * `appShell.unread`. While the dot shows, its name is in the semibold weight. With a pin shown
   * at rest, it stands before the pin; it gives way while the row's actions show.
   */
  unread?: boolean;
  /** A shared face for the working and unread marks. The row supplies their accessible names. */
  renderActivity?: (state: "working" | "unread") => ReactNode;
  /**
   * Pinned to the top of its list. With `pin`, its pin is filled, at the row's end at rest and
   * beside the ⋯ while it shows; without, a quiet pin at its end gives way to the ⋯.
   */
  pinned?: boolean;
  /**
   * A pin beside its ⋯, shown with it: pressed, it pins the row or unpins it (`pinned`), named
   * `label` ("Pin chat", "Unpin chat").
   */
  pin?: { label: string; onToggle: () => void };
  /**
   * How things stand there, in the caller's own mark (`AppShellRowStatus`): its icon at the row's
   * end, where the Working mark and the unread dot stand, which it takes the place of while it is
   * given; said as its `label`, which the row's tooltip shows too, on a pointer's rest or on focus.
   * One whose `label` is blank counts as none.
   */
  status?: AppShellRowStatus;
  /**
   * At its end, after its words: a control of the product's own, such as a SidebarMenuAction that
   * leads elsewhere with its tooltip. Its menu's dots stand after it.
   */
  endAction?: ReactNode;
  /**
   * Its menu: behind three dots at its end (named `appShell.more`), and on a right-click, a long
   * press, the menu key or Shift+F10.
   */
  actions?: readonly AppShellRowAction[];
  /** Runs with the value of the menu's entry chosen, unless it renames. */
  onAction?: (value: string) => void;
  /**
   * Renamed in place: its menu's entry marked `rename`, F2 or a double-click lays a field over its
   * words; runs with the new name, trimmed, when it is not empty and differs.
   */
  onRename?: (name: string) => void;
}

/** The last, quiet row of a group: the way to all of them ("All chats"). */
export interface AppShellNavMore {
  /** Its words. */
  label: string;
  href?: string;
  render?: ReactElement<Record<string, unknown>>;
  onClick?: () => void;
}

/** A small way of a group's own at its label's end ("New chat"): its icon, named by `label`. */
export interface AppShellNavGroupAction {
  /** Its name, said for its icon and shown in its tooltip. */
  label: string;
  icon: IconData;
  href?: string;
  render?: ReactElement<Record<string, unknown>>;
  onClick?: () => void;
}

/** A run of rows, under a small label or none. */
export interface AppShellNavGroup {
  /** What it is kept under, and its fold (`storageKey:id`): one of its own among the groups. */
  id: string;
  /** Its small label above the rows. */
  label?: string;
  rows: readonly AppShellNavRow[];
  /** Its own content in place of the rows: skeletons while they come, a tree. */
  content?: ReactElement;
  /** Its label folds the rows away and opens them again. */
  collapsible?: boolean;
  /** A number beside its label. */
  count?: number;
  /** A last, quiet row: the way to all of them. */
  more?: AppShellNavMore;
  /**
   * At its label's end, outside its fold: a way of its own ("New chat"), shown while the label or
   * it is pointed at or holds focus; on a touch screen, always. Only with a `label`.
   */
  action?: AppShellNavGroupAction;
  /** A landmark of its own, so a screen reader can jump to it ("Organizations"). */
  landmark?: string;
}

/** Every prop an AppShellNav takes. */
export interface AppShellNavProps {
  /** What its rows are, said as a landmark ("Main"). */
  "aria-label": string;
  /** The rows, in their groups. */
  groups: readonly AppShellNavGroup[];
  /** Before the groups: an AppShellNavEmpty when there are none. */
  children?: ReactNode;
}

/** Every prop an AppShellNavEmpty takes. */
export interface AppShellNavEmptyProps {
  /** One quiet sentence where the rows would be ("Nothing waits for you."). */
  children: ReactNode;
}

/** Where the name stands in the row's link: from its start, its top and its bottom, in pixels. */
interface NameAt {
  start: number;
  top: number;
  bottom: number;
}

/** Reads where the row's name stands in its link, as renaming starts. */
const nameIn = (link: HTMLElement | null): NameAt | undefined => {
  const name = link?.querySelector<HTMLElement>("[data-row-name]");
  if (link === null || name === null || name === undefined) {
    return undefined;
  }
  const box = link.getBoundingClientRect();
  const words = name.getBoundingClientRect();
  const rtl = getComputedStyle(link).direction === "rtl";
  return {
    start: rtl ? box.right - words.right : words.left - box.left,
    top: words.top - box.top,
    bottom: box.bottom - words.bottom,
  };
};

/** Whether the row's own name is cut: its words run past their box. */
const isCut = (row: HTMLElement | null) => {
  const name = row?.querySelector<HTMLElement>("[data-row-name]");
  return (
    name !== null && name !== undefined && name.scrollWidth > name.clientWidth
  );
};

/** The rename field: its words chosen as it opens; Enter or leaving it saves, Escape keeps the name. */
const RenameField = ({
  label,
  name,
  at,
  quiet,
  unread,
  onDone,
}: {
  label: string;
  name: string;
  at: NameAt;
  /** The row's weight, which the field takes: regular for a quiet row, semibold for an unread one. */
  quiet: boolean;
  unread: boolean;
  /** With the new name, or none to keep the old one; `byKey` when a key ended it. */
  onDone: (name: string | undefined, byKey: boolean) => void;
}) => {
  const field = useRef<HTMLInputElement>(null);
  const ended = useRef(false);
  useEffect(() => {
    field.current?.focus();
    field.current?.select();
  }, []);
  const end = (next: string | undefined, byKey: boolean): void => {
    if (ended.current) {
      return;
    }
    ended.current = true;
    onDone(next, byKey);
  };
  return (
    <input
      aria-label={label}
      data-row-rename=""
      defaultValue={name}
      onBlur={(event: FocusEvent<HTMLInputElement>) => {
        end(event.currentTarget.value, false);
      }}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.nativeEvent.isComposing) {
          return;
        }
        if (event.key === "Enter") {
          event.preventDefault();
          end(event.currentTarget.value, true);
        } else if (event.key === "Escape") {
          // Escape ends the rename only: it does not also close a sheet round it.
          event.preventDefault();
          event.stopPropagation();
          end(undefined, true);
        }
      }}
      ref={field}
      type="text"
      {...stylex.props(
        styles.field,
        quiet && styles.fieldQuiet,
        unread && styles.fieldUnread,
        placed.at(
          `${String(at.start)}px`,
          `${String(at.top)}px`,
          `${String(at.bottom)}px`
        ),
        focusRingInset
      )}
    />
  );
};

/** A row's menu entries, as a Dropdown menu's or a Context menu's items. */
const MenuEntries = ({
  actions,
  menu,
  onChoose,
}: {
  actions: readonly AppShellRowAction[];
  menu: "dropdown" | "context";
  onChoose: (action: Exclude<AppShellRowAction, "separator">) => void;
}) => {
  const Item = menu === "dropdown" ? DropdownMenuItem : ContextMenuItem;
  const Separator =
    menu === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator;
  return actions.map((action, index) =>
    action === "separator" ? (
      <Separator key={`separator-${String(index)}`} />
    ) : (
      <Item
        icon={action.icon}
        key={action.value}
        onSelect={() => {
          onChoose(action);
        }}
        variant={action.destructive === true ? "destructive" : "default"}
      >
        {action.label}
      </Item>
    )
  );
};

/** A row's status, when it has a name to say: one whose `label` is blank counts as none. */
const statusOf = (row: AppShellNavRow): AppShellRowStatus | undefined =>
  row.status === undefined || row.status.label.trim() === ""
    ? undefined
    : row.status;

/**
 * Whether a row's unread dot shows: unread, and neither working nor with a status, whose marks
 * take the dot's place.
 */
const dotShows = (row: AppShellNavRow): boolean =>
  row.unread === true && row.working !== true && statusOf(row) === undefined;

/**
 * The one mark at a row's end, and what a screen reader hears of it: its status, which the caller
 * gives while it is what to tell, else its Working mark, else its unread dot, else a quiet pin on a
 * pinned row with no pin of its own to press (said by nothing: the row's place at the top of its
 * list says it).
 */
const endMarkOf = (
  row: AppShellNavRow,
  /** Its unread dot shows (`dotShows`). */
  unread: boolean,
  words: { working: string; unread: string }
): { slot: string; mark: ReactNode; said: string | undefined } | undefined => {
  const status = statusOf(row);
  if (status !== undefined) {
    return {
      slot: "sidebar-row-status",
      mark: (
        <span {...stylex.props(styles.statusMark)}>
          <Icon icon={status.icon} />
        </span>
      ),
      said: status.label,
    };
  }
  if (row.working === true) {
    return {
      slot: "sidebar-row-working",
      mark: row.renderActivity?.("working") ?? <AgentIndicator />,
      said: words.working,
    };
  }
  if (unread) {
    return {
      slot: "sidebar-row-unread",
      mark: row.renderActivity?.("unread") ?? (
        <span {...stylex.props(styles.unreadDot)} />
      ),
      said: words.unread,
    };
  }
  return row.pinned === true && row.pin === undefined
    ? {
        slot: "sidebar-row-pinned",
        mark: (
          <span {...stylex.props(styles.pinnedMark)}>
            <Icon icon={PinIcon} />
          </span>
        ),
        said: undefined,
      }
    : undefined;
};

/** A mark at the row's end, where the actions come on a row that has them. */
const EndMark = ({
  slot,
  renaming,
  dots,
  beforePin,
  children,
}: {
  slot: string;
  renaming: boolean;
  dots: boolean;
  /** It stands before the row's pin, shown at rest at its end. */
  beforePin: boolean;
  children: ReactNode;
}) => (
  <span
    aria-hidden="true"
    data-slot={slot}
    {...stylex.props(
      styles.working,
      dots && styles.endSlot,
      dots && beforePin && styles.beforePin,
      renaming && styles.renaming
    )}
  >
    {children}
  </span>
);

/**
 * A row's own words and what stands with them: its icon, its name, a second line, its end, its
 * status, Working mark or unread dot, and what a screen reader hears of them. The row always draws
 * its name itself, marked `data-row-name`, so the rename field stands where it does, the row's own
 * tooltip reads whether it is cut, and the row keeps one shape whatever its status. Renaming, the
 * name and what stands at the end are hidden in their places under the field.
 */
const rowWords = (
  row: AppShellNavRow,
  renaming: boolean,
  dots: boolean,
  /** Its unread dot shows (`dotShows`). */
  unread: boolean,
  words: { working: string; unread: string }
): ReactNode[] => {
  const counted = row.count !== undefined && row.count > 0;
  const end = endMarkOf(row, unread, words);
  return [
    row.icon === undefined ? null : <Icon icon={row.icon} key="icon" />,
    row.detail === undefined ? (
      <span
        data-row-name=""
        key="name"
        {...stylex.props(
          styles.name,
          styles.pans,
          dots && styles.heldInk,
          renaming && styles.renaming
        )}
      >
        {row.label}
      </span>
    ) : null,
    row.detail === undefined ? null : (
      <span
        key="words"
        data-sidebar-lines=""
        {...stylex.props(styles.words, renaming && styles.renaming)}
      >
        <span data-row-name="" {...stylex.props(styles.name)}>
          {row.label}
        </span>
        <span {...stylex.props(styles.detail)}>{row.detail}</span>
      </span>
    ),
    row.end === undefined ? null : (
      <span
        key="end"
        {...stylex.props(styles.end, renaming && styles.renaming)}
      >
        <span aria-hidden="true">{row.end}</span>
        <span {...stylex.props(visuallyHidden)}>{row.endText ?? row.end}</span>
      </span>
    ),
    end === undefined ? null : (
      <EndMark
        beforePin={row.pinned === true && row.pin !== undefined}
        dots={dots}
        key="mark"
        renaming={renaming}
        slot={end.slot}
      >
        {end.mark}
      </EndMark>
    ),
    ...[
      counted ? (row.countText ?? String(row.count)) : undefined,
      end?.said,
    ].map((said, at) =>
      said === undefined ? null : (
        <span key={`said-${String(at)}`} {...stylex.props(visuallyHidden)}>
          {said}
        </span>
      )
    ),
  ];
};

/**
 * What a row's tooltip gives its trigger, less the description: the tooltip repeats the row's own
 * name and its status, which its link says already.
 */
const RowTrigger = ({
  draw,
  "aria-describedby": _repeats,
  ...trigger
}: {
  draw: (trigger: Record<string, unknown>) => ReactElement;
  "aria-describedby"?: string;
} & Record<string, unknown>) => draw(trigger);

/**
 * What a row's open tooltip says, decided once as it opens: the name and status it opened for, and
 * whether the name was cut then. Kept as it closes, so its words stay while it fades.
 */
interface TipShown {
  open: boolean;
  label: string;
  status: string | undefined;
  nameCut: boolean;
}

/**
 * The row's tooltip: at the row's end, on a pointer's rest or on focus, never on a phone. Its whole
 * name while it is cut, and its status while it has one; it opens only with one of the two to say.
 * A name that pans (usePan) shows itself whole under the pointer, so for it only focus opens the
 * tooltip, unless motion is reduced or there is a status to say.
 * What it says is measured as it opens. Should the row's name or status change while it is open, or
 * the sidebar turn into a phone's sheet, it closes, and the next rest or focus measures afresh:
 * nothing it said goes stale, and nothing opens it again by itself. A row never opened holds none:
 * the tooltip is left to itself until its first opening, so a long list's rows stay asleep.
 */
const RowTip = ({
  label,
  status,
  pans,
  draw,
}: {
  label: string;
  status: string | undefined;
  pans: boolean;
  draw: (trigger: Record<string, unknown>) => ReactElement;
}) => {
  const { isMobile } = useSidebar();
  const node = useRef<HTMLElement | null>(null);
  const [tip, setTip] = useState<TipShown>();
  if (
    tip?.open === true &&
    (tip.label !== label || tip.status !== status || isMobile)
  ) {
    setTip({ ...tip, open: false });
  }
  return (
    <Tooltip
      disabled={isMobile}
      open={tip?.open}
      onOpenChange={(open, details) => {
        if (!open) {
          setTip((now) => (now === undefined ? now : { ...now, open: false }));
          return;
        }
        // A name that pans shows itself whole under the pointer: only focus, or reduced motion,
        // has the tooltip say it.
        const panned = pans && details.reason === "trigger-hover" && !reduced();
        const nameCut = !panned && isCut(node.current);
        if (!nameCut && status === undefined) {
          details.cancel();
          return;
        }
        setTip({ open: true, label, status, nameCut });
      }}
    >
      <TooltipTrigger
        asChild
        ref={(element: HTMLElement | null) => {
          node.current = element;
        }}
      >
        <RowTrigger draw={draw} />
      </TooltipTrigger>
      {tip === undefined ? null : (
        <TooltipContent side="end">
          {tip.nameCut ? tip.label : null}
          {tip.nameCut && tip.status !== undefined ? <br /> : null}
          {tip.status}
        </TooltipContent>
      )}
    </Tooltip>
  );
};

/** Whether an event came from the row's link, not its dots or its field. */
const fromLink = (event: Event): boolean =>
  event.target instanceof Element &&
  event.target.closest("[data-slot=sidebar-menu-button]") !== null;

/**
 * Renaming a row in place: where its name stood as it started, the way to start it, and how it
 * ends. A double-click on the row's link, or F2 on it, starts it; listened to on the item round the
 * link, so the link stays as the caller drew it. Ending by a key puts focus back on the link, once
 * it is drawn again.
 */
const useRename = (row: AppShellNavRow) => {
  const itemRef = useRef<HTMLLIElement>(null);
  const [renaming, setRenaming] = useState(false);
  const [at, setAt] = useState<NameAt>();
  const renames = row.onRename !== undefined;
  const linkOfRow = () =>
    itemRef.current?.querySelector<HTMLElement>(
      "[data-slot=sidebar-menu-button]"
    ) ?? null;
  const start = (): void => {
    const where = nameIn(linkOfRow());
    if (renames && where !== undefined) {
      setAt(where);
      setRenaming(true);
    }
  };
  const onDoubleClick = useEffectEvent((event: Event) => {
    if (fromLink(event)) {
      start();
    }
  });
  const onKey = useEffectEvent((event: globalThis.KeyboardEvent) => {
    if (event.key === "F2" && fromLink(event)) {
      event.preventDefault();
      start();
    }
  });
  useEffect(() => {
    const box = itemRef.current;
    const listening = box !== null && renames && !renaming;
    if (listening) {
      box.addEventListener("dblclick", onDoubleClick);
      box.addEventListener("keydown", onKey);
    }
    return () => {
      if (listening) {
        box.removeEventListener("dblclick", onDoubleClick);
        box.removeEventListener("keydown", onKey);
      }
    };
  }, [renames, renaming]);
  const done = (next: string | undefined, byKey: boolean): void => {
    setRenaming(false);
    const name = next === undefined ? undefined : renamed(next, row.label);
    if (name !== undefined) {
      row.onRename?.(name);
    }
    if (byKey) {
      // Back to the row once it is drawn again, only where the focus was lost with the field: never
      // over a place the person has moved on to meanwhile (another row, its own rename).
      requestAnimationFrame(() => {
        const now = document.activeElement;
        if (now === null || now === document.body) {
          linkOfRow()?.focus();
        }
      });
    }
  };
  return {
    itemRef,
    renames,
    renaming,
    at: renaming ? at : undefined,
    start,
    onDone: done,
    linkOf: linkOfRow,
  };
};

/** The row's link, or its button: its words, and what the rename gives it. */
const RowButton = ({
  row,
  words,
  unread,
  trigger,
  describedBy,
  inert,
}: {
  row: AppShellNavRow;
  words: ReactNode[];
  /** Its unread dot shows (`dotShows`): its name stands out too. */
  unread: boolean;
  /** The props of the row's tooltip trigger (RowTip), which every row has. */
  trigger: Record<string, unknown>;
  describedBy: string | undefined;
  inert: boolean;
}) => {
  const own = {
    ...trigger,
    "aria-describedby": describedBy,
    // While it is renamed: drawn under the field, out of reach.
    inert: inert || undefined,
    variant: row.quiet === true ? ("quiet" as const) : undefined,
    unread,
    isActive: row.current === true,
  };
  const { isMobile, setOpenMobile } = useSidebar();
  return leads(row) ? (
    <SidebarMenuButton {...own} asChild>
      {linkOf(row, { onClick: row.onClick, children: words })}
    </SidebarMenuButton>
  ) : (
    <SidebarMenuButton
      {...own}
      onClick={(event) => {
        // The tooltip's own first, as the link's merged props call it: a press closes it, and keeps
        // one not yet open from opening.
        const tipClick: unknown = trigger.onClick;
        if (typeof tipClick === "function") {
          Reflect.apply(tipClick, undefined, [event]);
        }
        row.onClick?.(event);
        // In the sheet a row that acts closes it, as a link followed does.
        if (isMobile) {
          setOpenMobile(false);
        }
      }}
    >
      {words}
    </SidebarMenuButton>
  );
};

/** A row's sub rows: the pages within it. */
const SubRows = ({
  rows,
}: {
  rows: readonly AppShellNavSubRow[] | undefined;
}) =>
  rows === undefined || rows.length === 0 ? null : (
    <SidebarMenuSub>
      {rows.map((sub) => (
        <SidebarMenuSubItem key={sub.id}>
          <SidebarMenuSubButton asChild isActive={sub.current === true}>
            {linkOf(sub, { children: sub.label })}
          </SidebarMenuSubButton>
        </SidebarMenuSubItem>
      ))}
    </SidebarMenuSub>
  );

/** How a one-line name stands in its box: all of it in view, or cut at its end, its start or both. */
type Fade = "none" | "end" | "both" | "start";

/** Under half a pixel from an edge counts as at it: a scroll position lands on device pixels. */
const EDGE = 0.5;
/** How long the pointer rests on a row before its name sets off: a pass over it moves nothing. */
const PAN_INTENT = 140;
/** How fast a name pans, in pixels a second: a calm, unhurried reading pace. */
const PAN_SPEED = 24;
/** The shortest pan, in milliseconds, so a name a few pixels too long still glides smoothly. */
const PAN_LEAST = 800;

const easeInOut = (x: number) =>
  x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;

const fadeAt = (along: number, max: number): Fade => {
  if (max < 1) {
    return "none";
  }
  if (along <= EDGE) {
    return "end";
  }
  return along >= max - EDGE ? "start" : "both";
};

/** Maximum fade widths (px) at the start and end edges of a panning row name. */
const FADE_START_PX = 14;
const FADE_END_REST_PX = 18;
const FADE_END_PAN_PX = 20;

/** Marks how far the name stands along (`data-fade` + smooth edge fade vars), and says how far it can go. */
const markFade = (name: HTMLElement): number => {
  const max = name.scrollWidth - name.clientWidth;
  const along = Math.abs(name.scrollLeft);
  const fade = fadeAt(along, max);
  name.dataset.fade = fade;
  if (fade === "none") {
    name.style.removeProperty("--pan-fade-start");
    name.style.removeProperty("--pan-fade-end");
  } else {
    const startPx = Math.min(FADE_START_PX, Math.max(0, along));
    const endCap = along <= EDGE ? FADE_END_REST_PX : FADE_END_PAN_PX;
    const endPx = Math.min(endCap, Math.max(0, max - along));
    name.style.setProperty("--pan-fade-start", `${String(startPx)}px`);
    name.style.setProperty("--pan-fade-end", `${String(endPx)}px`);
  }
  return max;
};

/** Where a pan to the name's end goes, however long the name's box is when it gets there. */
const PAN_END = Number.POSITIVE_INFINITY;

/** A name's pan under way: its frame, the rest before it sets off, and whether a menu holds it. */
interface Pan {
  frame: number;
  wait: number | undefined;
  menuOpen: boolean;
}

const stopPan = (pan: Pan): void => {
  cancelAnimationFrame(pan.frame);
  pan.frame = 0;
  window.clearTimeout(pan.wait);
  pan.wait = undefined;
};

/** Glides the name to `to` pixels along from its start, its fade following. */
const glidePan = (
  pan: Pan,
  name: HTMLElement,
  to: number,
  ms: number,
  ease: (x: number) => number
): void => {
  stopPan(pan);
  const way = getComputedStyle(name).direction === "rtl" ? -1 : 1;
  const from = Math.abs(name.scrollLeft);
  let began: number | undefined;
  const step = (now: number): void => {
    began ??= now;
    const done = Math.min(1, (now - began) / ms);
    // Its end measured as it goes: the room for a row's actions may still be opening.
    const goal = to === PAN_END ? name.scrollWidth - name.clientWidth : to;
    name.scrollLeft = way * (from + (goal - from) * ease(done));
    markFade(name);
    pan.frame = done < 1 ? requestAnimationFrame(step) : 0;
  };
  pan.frame = requestAnimationFrame(step);
};

/** Back to the name's start, quickly. */
const panBack = (pan: Pan, name: HTMLElement): void => {
  if (Math.abs(name.scrollLeft) <= EDGE) {
    stopPan(pan);
    markFade(name);
    return;
  }
  glidePan(pan, name, 0, durations.close, easeOut);
};

const rowName = (item: HTMLElement | null): HTMLElement | null =>
  item?.querySelector<HTMLElement>("[data-row-name]") ?? null;

/** Follows the row's pointer, and the name's size and words; returns how to stop. */
const followPointer = (pan: Pan, box: HTMLElement, name: HTMLElement) => {
  markFade(name);
  const measure = (): void => {
    if (pan.frame === 0) {
      markFade(name);
    }
  };
  const resized = new ResizeObserver(measure);
  resized.observe(name);
  // A new name (a rename, one pushed from elsewhere) is as long as it is.
  const reworded = new MutationObserver(measure);
  reworded.observe(name, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  const enter = (event: PointerEvent): void => {
    stopPan(pan);
    markFade(name);
    if (event.pointerType === "touch" || reduced()) {
      return;
    }
    pan.wait = window.setTimeout(() => {
      pan.wait = undefined;
      // Re-measure after hover layout settles (e.g. room opened for the ⋯ action).
      const max = markFade(name);
      if (max <= 1) {
        return;
      }
      const left = max - Math.abs(name.scrollLeft);
      glidePan(
        pan,
        name,
        PAN_END,
        Math.max(PAN_LEAST, (left / PAN_SPEED) * 1000),
        easeInOut
      );
    }, PAN_INTENT);
  };
  const leave = (): void => {
    if (!pan.menuOpen) {
      panBack(pan, name);
    }
  };
  box.addEventListener("pointerenter", enter);
  box.addEventListener("pointerleave", leave);
  return () => {
    stopPan(pan);
    resized.disconnect();
    reworded.disconnect();
    box.removeEventListener("pointerenter", enter);
    box.removeEventListener("pointerleave", leave);
  };
};

/**
 * A one-line name too long for its row pans to its end while the row is pointed at: after a short
 * rest it glides along at a reading pace, slows and stops at its end, never looping; leaving the
 * row (its menu closed) glides it back to its start. Its fade (`data-fade`) follows where it
 * stands, from the first paint on. Renaming puts it back at once; with reduced motion it stays,
 * and its tooltip shows it whole instead. Returns what the row's menus tell it of their opening,
 * so an open menu keeps the name where it is.
 */
const usePan = (
  item: RefObject<HTMLLIElement | null>,
  pans: boolean,
  renaming: boolean
) => {
  const state = useRef<Pan>({ frame: 0, wait: undefined, menuOpen: false });
  useEffect(() => {
    const pan = state.current;
    const box = item.current;
    const name = pans ? rowName(box) : null;
    let unfollow: (() => void) | undefined;
    if (box !== null && name !== null && renaming) {
      stopPan(pan);
      name.scrollLeft = 0;
      markFade(name);
    } else if (box !== null && name !== null) {
      unfollow = followPointer(pan, box, name);
    }
    return () => {
      unfollow?.();
    };
  }, [item, pans, renaming]);
  const held = (open: boolean): void => {
    state.current.menuOpen = open;
    const box = item.current;
    const name = pans ? rowName(box) : null;
    // Its menu closed with the pointer gone from the row: back to the start, as on leaving it.
    if (!open && name !== null && box?.matches(":hover") !== true) {
      panBack(state.current, name);
    }
  };
  return { held };
};

/** A row's three dots at its end, shown while the row is pointed at, holds focus or has its menu open. */
const RowDots = ({
  row,
  actions,
  onChoose,
  onOpenChange,
}: {
  row: AppShellNavRow;
  actions: readonly AppShellRowAction[];
  onChoose: (action: Exclude<AppShellRowAction, "separator">) => void;
  onOpenChange: (open: boolean) => void;
}) => {
  const { more } = useI18n().appShell;
  return (
    <DropdownMenu onOpenChange={onOpenChange}>
      <DropdownMenuTrigger asChild>
        <SidebarMenuAction aria-label={more(row.label)} showOnHover>
          <Icon icon={EllipsisIcon} />
        </SidebarMenuAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <MenuEntries actions={actions} menu="dropdown" onChoose={onChoose} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
};

/**
 * A row's pin beside its ⋯: an outline to pin it, filled while it is pinned, when it stands at the
 * row's end at rest and moves beside the ⋯ as it comes in.
 */
const RowPin = ({
  pin,
  pinned,
}: {
  pin: NonNullable<AppShellNavRow["pin"]>;
  pinned: boolean;
}) => {
  const button = useRef<HTMLButtonElement>(null);
  return (
    <SidebarMenuAction
      aria-label={pin.label}
      beside
      heldAtEnd={pinned}
      onClick={() => {
        // Pressed from the keys, focus stays on it as its row moves to its place in the list.
        const kept = button.current?.matches(":focus-visible") === true;
        pin.onToggle();
        if (kept) {
          requestAnimationFrame(() => {
            if (document.activeElement !== button.current) {
              button.current?.focus();
            }
          });
        }
      }}
      ref={button}
      showOnHover
    >
      <Icon icon={pinned ? PinFilledIcon : PinIcon} />
    </SidebarMenuAction>
  );
};

const Row = ({ row }: { row: AppShellNavRow }) => {
  const hint = useId();
  const {
    itemRef,
    renames,
    renaming,
    at,
    start,
    onDone,
    linkOf: link,
  } = useRename(row);
  const said = useI18n().appShell;
  const actions = row.actions ?? [];
  const hasActions = actions.length > 0;
  const choose = (action: Exclude<AppShellRowAction, "separator">): void => {
    if (action.rename === true && renames) {
      start();
      return;
    }
    row.onAction?.(action.value);
  };
  const unread = dotShows(row);
  const pans = row.detail === undefined;
  const { held: menuHeld } = usePan(itemRef, pans, renaming);
  const words = rowWords(row, renaming, hasActions, unread, said);
  const describedBy = renames && !renaming ? hint : undefined;
  const button = (trigger: Record<string, unknown>) => (
    <RowButton
      describedBy={describedBy}
      inert={renaming}
      row={row}
      trigger={trigger}
      unread={unread}
      words={words}
    />
  );
  const held = (
    <>
      <RowTip
        draw={button}
        label={row.label}
        pans={pans}
        status={statusOf(row)?.label}
      />
      {at === undefined ? null : (
        <RenameField
          at={at}
          label={said.renameRow(row.label)}
          name={row.label}
          onDone={onDone}
          quiet={row.quiet === true}
          unread={unread}
        />
      )}
      {/* Read only as the link's description, never as words after the row. */}
      {describedBy === undefined ? null : (
        <span id={hint} hidden>
          {said.renameHint}
        </span>
      )}
      {row.count !== undefined && row.count > 0 && !renaming ? (
        <SidebarMenuBadge>
          <span aria-hidden="true">{row.count}</span>
        </SidebarMenuBadge>
      ) : null}
      {renaming ? null : row.endAction}
      {row.pin === undefined || renaming ? null : (
        <RowPin pin={row.pin} pinned={row.pinned === true} />
      )}
      {hasActions && !renaming ? (
        <RowDots
          actions={actions}
          onChoose={choose}
          onOpenChange={menuHeld}
          row={row}
        />
      ) : null}
    </>
  );
  return (
    <SidebarMenuItem ref={itemRef}>
      {/* The row's link is what the keys reach, so the area takes no tab stop; the menu gives focus back to the link, or to nobody when its choice starts renaming (the field takes it). */}
      {hasActions ? (
        <ContextMenu onOpenChange={menuHeld}>
          <ContextMenuTrigger aria-label={row.label} tabStop={false}>
            {held}
          </ContextMenuTrigger>
          <ContextMenuContent finalFocus={renaming ? "none" : link}>
            <MenuEntries actions={actions} menu="context" onChoose={choose} />
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        held
      )}
      <SubRows rows={row.rows} />
    </SidebarMenuItem>
  );
};

const MoreRow = ({ more }: { more: AppShellNavMore }) => {
  const { isMobile, setOpenMobile } = useSidebar();
  const words = (
    <span {...stylex.props(styles.name, styles.more)}>{more.label}</span>
  );
  return (
    <SidebarMenuItem>
      {leads(more) ? (
        <SidebarMenuButton asChild>
          {linkOf(more, { onClick: more.onClick, children: words })}
        </SidebarMenuButton>
      ) : (
        <SidebarMenuButton
          onClick={() => {
            more.onClick?.();
            if (isMobile) {
              setOpenMobile(false);
            }
          }}
        >
          {words}
        </SidebarMenuButton>
      )}
    </SidebarMenuItem>
  );
};

const Rows = ({
  group,
  labelledBy,
}: {
  group: AppShellNavGroup;
  labelledBy?: string;
}) =>
  group.content ?? (
    <SidebarMenu aria-labelledby={labelledBy}>
      {group.rows.map((row) => (
        <Row key={row.id} row={row} />
      ))}
      {group.more === undefined ? null : <MoreRow more={group.more} />}
    </SidebarMenu>
  );

/** A group's own way at its label's end, after the label, so pointing at the label shows it. */
const GroupAction = ({ action }: { action: AppShellNavGroupAction }) => {
  const { isMobile, setOpenMobile } = useSidebar();
  const onClick = () => {
    action.onClick?.();
    // On a phone the sidebar is a sheet over the page: going anywhere from it closes it.
    if (isMobile) {
      setOpenMobile(false);
    }
  };
  const icon = <Icon icon={action.icon} />;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        {leads(action) ? (
          <SidebarGroupAction aria-label={action.label} asChild showOnHover>
            {linkOf(action, { onClick, children: icon })}
          </SidebarGroupAction>
        ) : (
          <SidebarGroupAction
            aria-label={action.label}
            onClick={onClick}
            showOnHover
          >
            {icon}
          </SidebarGroupAction>
        )}
      </TooltipTrigger>
      <TooltipContent>{action.label}</TooltipContent>
    </Tooltip>
  );
};

const GroupBody = ({ group }: { group: AppShellNavGroup }) => {
  const labelId = useId();
  const { label, action } = group;
  if (label === undefined) {
    return (
      <SidebarGroup>
        <Rows group={group} />
      </SidebarGroup>
    );
  }
  // The line runs to the label's end when nothing stands after it: there it fades under the
  // action rather than giving it room.
  const lineToEnd = group.count === undefined && group.collapsible !== true;
  const words = (
    <>
      <span {...stylex.props(styles.labelWords)}>{label}</span>
      <span aria-hidden="true" {...stylex.props(styles.labelLine)}>
        {action === undefined || !lineToEnd ? null : (
          <span {...stylex.props(styles.labelLineFade)} />
        )}
      </span>
      {group.count === undefined ? null : (
        <span {...stylex.props(styles.labelCount)}>{group.count}</span>
      )}
    </>
  );
  const actionRoom =
    action === undefined || lineToEnd ? null : (
      <span aria-hidden="true" {...stylex.props(styles.labelActionRoom)} />
    );
  const way = action === undefined ? null : <GroupAction action={action} />;
  if (group.collapsible !== true) {
    return (
      <SidebarGroup>
        <SidebarGroupLabel id={labelId}>
          {words}
          {actionRoom}
        </SidebarGroupLabel>
        {way}
        <Rows group={group} labelledBy={labelId} />
      </SidebarGroup>
    );
  }
  return (
    <SidebarCollapsible name={group.id}>
      <SidebarGroup>
        <CollapsibleTrigger asChild>
          <SidebarGroupLabel asChild>
            <button id={labelId} type="button">
              {words}
              <span aria-hidden="true" {...stylex.props(styles.chevron)}>
                <Icon icon={ChevronRightIcon} />
              </span>
              {actionRoom}
            </button>
          </SidebarGroupLabel>
        </CollapsibleTrigger>
        {/* Beside the fold's trigger, not in it: pressing it never folds the group. */}
        {way}
        {/* The panel alone, without the room above and below a panel's words: the rows follow their label at the rows' own gap. */}
        <CollapsibleContent asChild>
          <div>
            <Rows group={group} labelledBy={labelId} />
          </div>
        </CollapsibleContent>
      </SidebarGroup>
    </SidebarCollapsible>
  );
};

const Group = ({ group }: { group: AppShellNavGroup }) =>
  group.landmark === undefined ? (
    <GroupBody group={group} />
  ) : (
    <nav aria-label={group.landmark}>
      <GroupBody group={group} />
    </nav>
  );

/**
 * The sidebar's rows as data, in their groups: each row a link or a button with its icon, and at
 * its end a count, short words, a status the caller gives, the Working mark or an unread dot; a
 * second line under its name;
 * its menu behind three dots and on a right-click; renamed in place. A group has a small label, its
 * count, folds away (kept under the shell's `storageKey`), may have a way of its own at its label's
 * end, and may end in a quiet way to all of them.
 */
export const AppShellNav = ({
  "aria-label": label,
  groups,
  children,
}: AppShellNavProps) => (
  <SidebarContent aria-label={label}>
    {children}
    {groups.map((group) => (
      <Group group={group} key={group.id} />
    ))}
  </SidebarContent>
);

/** One quiet sentence where the rows would be, when there are none. */
export const AppShellNavEmpty = ({ children }: AppShellNavEmptyProps) => (
  <p data-slot="app-shell-nav-empty" {...stylex.props(styles.empty)}>
    {children}
  </p>
);

// ---- The switch ----------------------------------------------------------------------------------

/** One tab of the switch. */
export interface AppShellTab {
  /** What the switch calls it ("home"). */
  value: string;
  /** Its words ("Home"); its name alone when only its icon shows. */
  label: string;
  icon?: IconData;
  /** How many things wait there: a red dot on its icon, the number said (`countText`). None at 0. */
  count?: number;
  /** What a screen reader hears of the count. @default the number */
  countText?: string;
}

/** Every prop an AppShellSwitch takes. */
export interface AppShellSwitchProps {
  /** What the tabs choose between ("Views"). */
  "aria-label": string;
  tabs: readonly AppShellTab[];
  /** The tab chosen. */
  value: string;
  /** Runs with the tab chosen: a press, or ←, →, Home and End. */
  onValueChange: (value: string) => void;
  /**
   * The rows the tabs switch, in a tab panel under them, which fade from one list to the next.
   * Leave it out for views of the page (a level's), which switch no rows.
   */
  children?: ReactNode;
}

const still = () =>
  reduced() || window.matchMedia("(forced-colors: active)").matches;

interface Span {
  x: number;
  w: number;
}

const spanOf = (item: HTMLElement): Span => ({
  x: item.offsetLeft,
  w: item.offsetWidth,
});

const px = (value: string) => Number(value.replace("px", "")) || 0;

const clamp = (x: number) => Math.min(1, Math.max(0, x));

/**
 * The thumb's way from one tab to the next: its leading edge sets off first and its trailing edge
 * after, so it stretches toward the new tab and settles.
 */
const framesOf = (from: Span, to: Span): Keyframe[] => {
  const right = to.x + to.w >= from.x + from.w;
  const steps = 16;
  return Array.from({ length: steps + 1 }, (_, step) => {
    const at = step / steps;
    const lead = easeOut(clamp(at / 0.7));
    const trail = easeOut(clamp((at - 0.2) / 0.8));
    const start = from.x + (to.x - from.x) * (right ? trail : lead);
    const end =
      from.x +
      from.w +
      (to.x + to.w - from.x - from.w) * (right ? lead : trail);
    return {
      left: `${start}px`,
      width: `${Math.max(0, end - start)}px`,
      offset: at,
    };
  });
};

const glide = (thumb: HTMLElement, to: Span) => {
  const style = getComputedStyle(thumb);
  const from = { x: px(style.left), w: px(style.width) };
  for (const running of thumb.getAnimations()) {
    running.cancel();
  }
  thumb.style.setProperty("left", `${to.x}px`);
  thumb.style.setProperty("width", `${to.w}px`);
  if (still() || from.w === 0 || (from.x === to.x && from.w === to.w)) {
    return;
  }
  thumb.animate(framesOf(from, to), {
    duration: durations.ui,
    easing: "linear",
  });
};

const chosenTab = (row: HTMLElement) =>
  row.querySelector<HTMLElement>(':scope > [role=tab][aria-selected="true"]');

const putThumb = (row: HTMLElement, thumb: HTMLElement) => {
  const tab = chosenTab(row);
  if (tab !== null) {
    const span = spanOf(tab);
    thumb.style.setProperty("left", `${span.x}px`);
    thumb.style.setProperty("width", `${span.w}px`);
  }
};

/** The thumb stands on the chosen tab and follows it, however it is chosen. */
const followChoice = (row: HTMLElement, thumb: HTMLElement) => {
  putThumb(row, thumb);
  row.dataset.thumb = "";
  let at = chosenTab(row);
  const chosen = new MutationObserver(() => {
    const next = chosenTab(row);
    if (next !== null && next !== at) {
      at = next;
      glide(thumb, spanOf(next));
    }
  });
  chosen.observe(row, {
    subtree: true,
    attributes: true,
    attributeFilter: ["aria-selected"],
  });
  // The sidebar's width changes the tabs': at rest the thumb follows at once.
  const sized = new ResizeObserver(() => {
    if (thumb.getAnimations().length === 0) {
      putThumb(row, thumb);
    }
  });
  sized.observe(row);
  return () => {
    chosen.disconnect();
    sized.disconnect();
    delete row.dataset.thumb;
  };
};

/** What a ref leaves when it watched nothing. */
const nothingWatched = () => {
  // Nothing was watched.
};

/** The switch's watcher, as a ref callback. */
const watchThumb: RefCallback<HTMLDivElement> = (row) => {
  const thumb =
    row?.querySelector<HTMLElement>(
      ":scope > [data-slot=app-shell-switch-thumb]"
    ) ?? null;
  return row === null || thumb === null
    ? nothingWatched
    : followChoice(row, thumb);
};

/** Each scroller in the copy where the original's stood. */
const keepScroll = (from: Element, to: Element) => {
  const copies = [...to.querySelectorAll("*")];
  for (const [index, element] of [...from.querySelectorAll("*")].entries()) {
    const copy = copies[index];
    if (copy !== undefined && element.scrollTop !== 0) {
      copy.scrollTop = element.scrollTop;
    }
  }
};

/**
 * The lists' crossfade as the switch turns: a still copy of the list leaving is laid over the panel
 * and fades out as the thumb sets off, then the new list fades in; the panel's box never moves.
 * Under reduced motion the new list is simply there.
 */
const crossfade = (panel: HTMLElement | null) => {
  const area = panel?.parentElement ?? null;
  if (panel === null || area === null || reduced()) {
    return;
  }
  for (const running of panel.getAnimations()) {
    running.cancel();
  }
  for (const old of area.querySelectorAll(
    ":scope > [data-slot=app-shell-switch-leaving]"
  )) {
    old.remove();
  }
  const leaving = document.createElement("div");
  leaving.setAttribute("aria-hidden", "true");
  leaving.inert = true;
  leaving.dataset.slot = "app-shell-switch-leaving";
  leaving.className = stylex.props(styles.leaving).className ?? "";
  for (const child of panel.children) {
    leaving.append(child.cloneNode(true));
  }
  for (const named of leaving.querySelectorAll("[id]")) {
    named.removeAttribute("id");
  }
  leaving.style.setProperty("top", `${panel.offsetTop}px`);
  leaving.style.setProperty("left", `${panel.offsetLeft}px`);
  leaving.style.setProperty("width", `${panel.offsetWidth}px`);
  leaving.style.setProperty("height", `${panel.offsetHeight}px`);
  area.append(leaving);
  keepScroll(panel, leaving);
  // One list, then the other, never both.
  const out = durations.leave - durations.stagger;
  leaving.animate([{ opacity: 1 }, { opacity: 0 }], {
    duration: out,
    easing: "ease",
    fill: "forwards",
  }).onfinish = () => {
    leaving.remove();
  };
  panel.animate([{ opacity: 0 }, { opacity: 1 }], {
    delay: out,
    duration: durations.stagger,
    easing: "ease",
    fill: "backwards",
  });
};

/** Says each tab's count again when it changes, never on first paint. */
const useCountVoice = (tabs: readonly AppShellTab[]) => {
  const heard = useRef<Map<string, number> | null>(null);
  useEffect(() => {
    const before = heard.current;
    heard.current = new Map(tabs.map((tab) => [tab.value, tab.count ?? 0]));
    if (before === null) {
      return;
    }
    for (const tab of tabs) {
      const was = before.get(tab.value);
      const now = tab.count ?? 0;
      if (was !== undefined && was !== now) {
        announce(tab.countText ?? String(now));
      }
    }
  });
};

/** The tab ←/→, Home or End lead to; null for any other key. */
const tabFor = (
  event: KeyboardEvent<HTMLButtonElement>
): HTMLElement | null => {
  const row = event.currentTarget.closest<HTMLElement>("[role=tablist]");
  const all =
    row === null ? [] : [...row.querySelectorAll<HTMLElement>("[role=tab]")];
  const at = all.indexOf(event.currentTarget);
  if (row === null || at === -1) {
    return null;
  }
  const rtl = getComputedStyle(row).direction === "rtl";
  const last = all.length - 1;
  const forward = rtl ? "ArrowLeft" : "ArrowRight";
  const backward = rtl ? "ArrowRight" : "ArrowLeft";
  const steps: Record<string, number> = {
    [forward]: Math.min(at + 1, last),
    [backward]: Math.max(at - 1, 0),
    Home: 0,
    End: last,
  };
  const next = steps[event.key];
  return next === undefined ? null : (all[next] ?? null);
};

const tabId = (id: string, value: string) => `${id}-tab-${value}`;
const tabPanelId = (id: string) => `${id}-tabpanel`;

/** A tab's count: a red dot on its icon's corner, or raised at its words' end with no icon. */
const TabCount = ({ atWords = false }: { atWords?: boolean }) => (
  <span
    aria-hidden="true"
    data-slot="app-shell-switch-count"
    {...stylex.props(styles.count, atWords && styles.countAtWords)}
  />
);

const Tab = ({
  id,
  tab,
  chosen,
  stop,
  panel,
  iconOnly,
  onChoose,
}: {
  id: string;
  tab: AppShellTab;
  chosen: boolean;
  /** The switch's one tab stop: the chosen tab, or the first when `value` names none. */
  stop: boolean;
  panel: boolean;
  iconOnly: boolean;
  onChoose: (value: string) => void;
}) => {
  const counted = tab.count !== undefined && tab.count > 0;
  return (
    <button
      aria-controls={panel ? tabPanelId(id) : undefined}
      // Its words are its name when only its icon shows.
      aria-label={iconOnly ? tab.label : undefined}
      aria-selected={chosen}
      id={tabId(id, tab.value)}
      onClick={() => {
        onChoose(tab.value);
      }}
      onKeyDown={(event) => {
        const next = tabFor(event);
        if (next !== null) {
          event.preventDefault();
          next.click();
          next.focus();
        }
      }}
      role="tab"
      tabIndex={stop ? 0 : -1}
      title={iconOnly ? tab.label : undefined}
      type="button"
      {...stylex.props(styles.tab, chosen && styles.tabChosen, focusRingInset)}
    >
      <span aria-hidden="true" {...stylex.props(styles.target)} />
      {tab.icon === undefined ? null : (
        <span {...stylex.props(styles.hold)}>
          <Icon icon={tab.icon} />
          {counted ? <TabCount /> : null}
        </span>
      )}
      {iconOnly ? null : (
        <span {...stylex.props(styles.hold)}>
          <span {...stylex.props(styles.tabWords)}>{tab.label}</span>
          {counted && tab.icon === undefined ? <TabCount atWords /> : null}
        </span>
      )}
      {counted ? (
        <span {...stylex.props(visuallyHidden)}>
          {` ${tab.countText ?? String(tab.count)}`}
        </span>
      ) : null}
    </button>
  );
};

/**
 * The switch under the sidebar's head (Home | Inbox), or a level's views under its name: a track on
 * the sidebar's hover fill, its tabs sharing its width, the chosen one raised on a thumb that glides
 * from tab to tab; a count is a red dot on its tab's icon. One tab stop; ←, →, Home and End move and
 * choose. From three tabs that all have an icon, each shows its icon alone.
 */
export const AppShellSwitch = ({
  "aria-label": label,
  tabs,
  value,
  onValueChange,
  children,
}: AppShellSwitchProps) => {
  const id = useId();
  const panel = children !== undefined;
  useCountVoice(tabs);
  const iconOnly =
    tabs.length > 2 && tabs.every((tab) => tab.icon !== undefined);
  // Whether `value` names one of the tabs; if not, the first takes the tab stop.
  const named = tabs.some((tab) => tab.value === value);
  return (
    <>
      <div data-slot="app-shell-switch" {...stylex.props(styles.row)}>
        <div
          aria-label={label}
          ref={watchThumb}
          role="tablist"
          {...stylex.props(switchMarker, styles.track)}
        >
          <span
            aria-hidden="true"
            data-slot="app-shell-switch-thumb"
            {...stylex.props(styles.thumb)}
          />
          {tabs.map((tab, at) => (
            <Tab
              chosen={tab.value === value}
              stop={tab.value === value || (!named && at === 0)}
              iconOnly={iconOnly}
              id={id}
              key={tab.value}
              onChoose={(next) => {
                if (panel && next !== value) {
                  crossfade(
                    document.querySelector<HTMLElement>(
                      `#${CSS.escape(tabPanelId(id))}`
                    )
                  );
                }
                onValueChange(next);
              }}
              panel={panel}
              tab={tab}
            />
          ))}
        </div>
      </div>
      {panel && (
        <div
          aria-labelledby={tabId(id, value)}
          id={tabPanelId(id)}
          role="tabpanel"
          {...stylex.props(styles.panel)}
        >
          {children}
        </div>
      )}
    </>
  );
};

// ---- The person at the foot ----------------------------------------------------------------------

/** A press of the person's menu: Settings, Support, Sign out. */
export interface AppShellProfileAction {
  label: string;
  icon: IconData;
  /** Where it leads. */
  href?: string;
  /** The element the item is drawn as, for a router's link (`<Link to="/settings/profile" />`). */
  render?: ReactElement<Record<string, unknown>>;
  /** Runs when it is chosen. */
  onSelect?: () => void;
  /** It ends something (Sign out): in the danger ink. */
  destructive?: boolean;
}

/** One choice of a submenu or of the theme's row. */
export interface AppShellProfileChoice {
  label: string;
  value: string;
  /** Its icon: the theme row's segment shows it alone. */
  icon?: IconData;
  /** Its initials before its name, as a team's or an organisation's. */
  avatar?: boolean;
}

/** A submenu of choices, one of them chosen (Switch organisation). */
export interface AppShellProfileChoices {
  label: string;
  icon: IconData;
  choices: readonly AppShellProfileChoice[];
  value: string;
  onValueChange?: (value: string) => void;
}

/** The theme's row: its name, and its choices as icon segments at its end (Light, Dark, System). */
export interface AppShellProfileTheme {
  label: string;
  icon: IconData;
  choices: readonly AppShellProfileChoice[];
  value: string;
  onValueChange: (value: string) => void;
}

/** One entry of the person's menu: a press, a submenu, the theme's row, or a line. */
export type AppShellProfileEntry =
  | { action: AppShellProfileAction }
  | { choices: AppShellProfileChoices }
  | { theme: AppShellProfileTheme }
  | "separator";

/** Every prop an AppShellProfile takes. */
export interface AppShellProfileProps {
  /** Who is signed in. It names the row and its menu, and gives the initials. */
  name: string;
  /** One quiet line under the name: their organisation, or their role. */
  detail?: ReactNode;
  /** Their picture, over the initials once it has loaded. */
  src?: string;
  /** Their menu, top to bottom. */
  entries: readonly AppShellProfileEntry[];
}

const itemClass = (destructive = false) =>
  stylex.props(styles.item, destructive && styles.destructive, focusRingInset)
    .className;

const ProfileAction = ({ action }: { action: AppShellProfileAction }) => (
  <MenuItem
    className={itemClass(action.destructive)}
    destructive={action.destructive}
    label={action.label}
    onSelect={() => action.onSelect?.()}
    render={
      action.render ??
      (action.href === undefined ? undefined : (
        <a aria-label={action.label} href={action.href} />
      ))
    }
  >
    <MenuItemIcon {...stylex.props(styles.itemIcon)}>
      <Icon icon={action.icon} />
    </MenuItemIcon>
    <span {...stylex.props(styles.itemWords)}>{action.label}</span>
  </MenuItem>
);

const ProfileChoices = ({ entry }: { entry: AppShellProfileChoices }) => (
  <MenuSub>
    <MenuSubTrigger className={itemClass()}>
      <MenuItemIcon {...stylex.props(styles.itemIcon)}>
        <Icon icon={entry.icon} />
      </MenuItemIcon>
      <span {...stylex.props(styles.itemWords)}>{entry.label}</span>
      <span aria-hidden="true" {...stylex.props(styles.itemEnd)}>
        <Icon icon={ChevronRightIcon} />
      </span>
    </MenuSubTrigger>
    <MenuSubContent
      alignOffset={-popup.gap}
      collisionPadding={popup.gutter}
      sideOffset={popup.gap}
      {...stylex.props(menuStyles.panel, menuStyles.motion, styles.subMenu)}
    >
      <MenuRadioGroup
        onValueChange={(value: string) => entry.onValueChange?.(value)}
        value={entry.value}
      >
        {entry.choices.map((choice) => (
          <MenuRadioItem
            className={
              stylex.props(styles.item, styles.choice, focusRingInset).className
            }
            key={choice.value}
            label={choice.label}
            value={choice.value}
          >
            {choice.avatar === true ? (
              <Avatar decorative name={choice.label} size="xs">
                <AvatarFallback />
              </Avatar>
            ) : null}
            <span {...stylex.props(styles.itemWords)}>{choice.label}</span>
            <MenuItemIndicator {...stylex.props(styles.tick)}>
              <Icon icon={CheckIcon} />
            </MenuItemIndicator>
          </MenuRadioItem>
        ))}
      </MenuRadioGroup>
    </MenuSubContent>
  </MenuSub>
);

/** ←/→ move along the theme's segments and choose; ↑/↓ stay the menu's. */
const alongRow = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
    return;
  }
  const row = event.currentTarget.closest("[role=group]");
  const all =
    row === null
      ? []
      : [...row.querySelectorAll<HTMLElement>("[role=menuitemradio]")];
  const at = all.indexOf(event.currentTarget);
  const rtl = getComputedStyle(event.currentTarget).direction === "rtl";
  const step = (event.key === "ArrowRight") === rtl ? -1 : 1;
  const next = all[at + step];
  if (at === -1 || next === undefined) {
    return;
  }
  event.preventDefault();
  next.focus();
  next.click();
};

const ThemeRow = ({ theme }: { theme: AppShellProfileTheme }) => {
  const chosen = theme.choices.findIndex(({ value }) => value === theme.value);
  return (
    <MenuRadioGroup
      aria-label={theme.label}
      data-slot="app-shell-theme-row"
      onValueChange={(value: string) => {
        theme.onValueChange(value);
      }}
      value={theme.value}
      {...stylex.props(styles.themeRow)}
    >
      <span aria-hidden="true" {...stylex.props(styles.themeWords)}>
        <Icon icon={theme.icon} />
        {theme.label}
      </span>
      <span {...stylex.props(styles.segments)}>
        {chosen === -1 ? null : (
          <span
            aria-hidden="true"
            {...stylex.props(
              styles.pill,
              placed.pill(theme.choices.length, chosen)
            )}
          />
        )}
        {theme.choices.map((choice) => (
          <MenuRadioItem
            aria-label={choice.label}
            className={
              stylex.props(
                styles.segment,
                choice.value === theme.value && styles.segmentOn
              ).className
            }
            key={choice.value}
            label={choice.label}
            onKeyDown={alongRow}
            title={choice.label}
            value={choice.value}
          >
            {choice.icon === undefined ? (
              choice.label
            ) : (
              <Icon icon={choice.icon} />
            )}
          </MenuRadioItem>
        ))}
      </span>
    </MenuRadioGroup>
  );
};

/**
 * The person at the sidebar's foot: their face, their name and one quiet line, and
 * their menu over the row, as wide as it: presses, a submenu of choices with a tick, the theme as
 * icon segments at the end of its row, and lines between.
 */
export const AppShellProfile = ({
  name,
  detail,
  src,
  entries,
}: AppShellProfileProps) => (
  <SidebarFooter>
    <div data-slot="app-shell-profile">
      <SidebarMenu>
        <SidebarMenuItem>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton size={detail === undefined ? "default" : "lg"}>
                <span {...stylex.props(styles.face)}>
                  <Avatar
                    decorative
                    name={name}
                    size={detail === undefined ? "xs" : "sm"}
                  >
                    {src === undefined ? null : <AvatarImage src={src} />}
                    <AvatarFallback />
                  </Avatar>
                </span>
                <span {...stylex.props(styles.who)}>
                  <span {...stylex.props(styles.person)}>{name}</span>
                  {detail === undefined ? null : (
                    <span {...stylex.props(styles.personDetail)}>{detail}</span>
                  )}
                </span>
                <span aria-hidden="true" {...stylex.props(styles.chevrons)}>
                  <Icon icon={ChevronsUpDownIcon} />
                </span>
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <MenuContent
              align="start"
              collisionPadding={popup.gutter}
              side="top"
              sideOffset={MENU_GAP}
              {...stylex.props(
                menuStyles.panel,
                menuStyles.motion,
                styles.menu
              )}
            >
              {entries.map((entry, index) => {
                if (entry === "separator") {
                  return (
                    <MenuSeparator
                      key={`separator-${String(index)}`}
                      {...stylex.props(styles.separator)}
                    />
                  );
                }
                if ("action" in entry) {
                  return (
                    <ProfileAction
                      action={entry.action}
                      key={entry.action.label}
                    />
                  );
                }
                if ("choices" in entry) {
                  return (
                    <ProfileChoices
                      entry={entry.choices}
                      key={entry.choices.label}
                    />
                  );
                }
                return <ThemeRow key={entry.theme.label} theme={entry.theme} />;
              })}
            </MenuContent>
          </DropdownMenu>
        </SidebarMenuItem>
      </SidebarMenu>
    </div>
  </SidebarFooter>
);
