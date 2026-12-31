import { appShellVars } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01.stylex";
import { SidebarTrigger } from "@grasp-os/ui/components/sidebar";
import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
import {
  colors,
  duration,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars, ringInsetMarker } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useSidebarAway, WayBack } from "./back-pill.tsx";
import type { LinkedCrumb } from "./crumb.tsx";
import { useOwnSidebarTrigger } from "./header-presence.tsx";
import { sidebarTriggerPlace } from "./sidebar-trigger-place.ts";

// The shell's bar container (item-shell.tsx): the 3-column centered grid stays
// active down to 30rem (so 1280-1344px laptops with a docked chat keep true
// centering without a mid-width jump); below 30rem (a phone's bar) centered
// preview controls hide and the bar switches to flex spacing.
const BAR = "@container bar";
const COMPACT_BAR = `${BAR} (width < 56rem)`;
const PHONE_BAR = `${BAR} (width < 30rem)`;
// The smallest phones' bar, whose parts stand closer so its main action keeps
// its word in every language.
const SMALL_PHONE_BAR = `${BAR} (width < 24rem)`;

// The sidebar folded away, read from the sidebar's attributes alone (matches
// Damsko's AppShellHeader).
const FOLDED = ':has([data-slot="sidebar"][data-state="collapsed"])';

// The bar's room at its ends, and what it keeps clear at its end for the
// chat's button (`barEndRoom`): `seamless` sets both anew, for every layout.
const EDGE = "var(--site-header-edge)";
const END_ROOM = "var(--site-header-end-room)";

const styles = stylex.create({
  // The bar's line stops inside the card's own edge line, as the chat's
  // head line does (panels.tsx `headLine`): run to the card's edge, the two
  // lines cross and the pixel where they meet reads darker. A phone's card
  // has no edge line, so there it runs edge to edge.
  bar: {
    "--site-header-edge": size.appShellPageInline,
    "--site-header-end-room": appShellVars.barEndRoom,
    position: "sticky",
    insetBlockStart: 0,
    zIndex: 20,
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    columnGap: { default: space["2"], [SMALL_PHONE_BAR]: space["1"] },
    boxSizing: "border-box",
    minWidth: 0,
    height: size.appShellBar,
    marginInline: { default: size.hairline, [media.maxSm]: 0 },
    paddingInlineStart: EDGE,
    paddingInlineEnd: `calc(${EDGE} + ${END_ROOM})`,
    backgroundColor: colors.sidebarCard,
    borderBlockEndWidth: size.hairline,
    borderBlockEndStyle: "solid",
    borderBlockEndColor: {
      default: colors.border,
      [media.maxSm]: colors.sidebarCardBorder,
      [media.forcedColors]: "CanvasText",
    },
  },
  // On a studio's own surface (apps/studio-frame.tsx): the surface shows
  // through, and no line parts the bar from the stage under it. The line
  // stays, unseen, so the bar keeps its height. Beside the sidebar the stage
  // is a card, whose edges the bar's first and last controls stand on; the
  // chat's button, inset from the card's end, then takes that inset too, and
  // no room where there is none. On a narrower window the stage runs to the
  // window's edges, and the bar keeps its own room.
  seamless: {
    "--site-header-edge": {
      default: size.appShellPageInline,
      [media.lg]: "0px",
    },
    "--site-header-end-room": {
      default: appShellVars.barEndRoom,
      [media.lg]: `calc(${appShellVars.barEndRoom} + min(${appShellVars.barEndRoom}, ${size.appShellPageInline}))`,
    },
    marginInline: {
      default: size.hairline,
      [media.maxSm]: 0,
      [media.lg]: 0,
    },
    backgroundColor: "transparent",
    borderBlockEndColor: {
      default: "transparent",
      [media.forcedColors]: "CanvasText",
    },
  },
  // With centered controls, a 3-column grid places them at exact geometric
  // center of the bar down to 30rem while equal outer padding keeps the
  // center invariant to a collapsed chat button (`barEndRoom` sits inside the
  // end track). `minmax(min-content, 1fr)` on the end track stays symmetric
  // with `minmax(0, 1fr)` on the start whenever the actions fit half the
  // remaining width, and freezes at its content width before any collision.
  // Below 30rem, where centered controls hide, it falls back to flex spacing.
  centeredBar: {
    display: { default: "grid", [PHONE_BAR]: "flex" },
    gridTemplateColumns: {
      default: "minmax(0, 1fr) auto minmax(min-content, 1fr)",
      [PHONE_BAR]: null,
    },
    justifyContent: { default: null, [PHONE_BAR]: "space-between" },
    paddingInlineEnd: {
      default: EDGE,
      [PHONE_BAR]: `calc(${EDGE} + ${END_ROOM})`,
    },
  },
  // When the sidebar trigger shows in the bar (folded or narrow window), give
  // the start track at least the trigger's own width so the toggle can never
  // collapse into the centered controls while the name still truncates.
  centeredBarWithTrigger: {
    gridTemplateColumns: {
      default: `minmax(${size.sidebarIconButton}, 1fr) auto minmax(min-content, 1fr)`,
      [PHONE_BAR]: null,
    },
  },
  start: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    alignItems: "center",
    columnGap: { default: space["2"], [SMALL_PHONE_BAR]: space["1"] },
    minWidth: 0,
  },
  centeredStart: {
    justifySelf: { default: "stretch", [PHONE_BAR]: null },
    flexGrow: {
      default: 0,
      [PHONE_BAR]: 1,
    },
  },
  centeredStartWithTrigger: {
    minWidth: { default: size.sidebarIconButton, [PHONE_BAR]: 0 },
  },
  where: {
    display: "flex",
    flexGrow: 1,
    alignItems: "center",
    columnGap: space["3"],
    minWidth: 0,
    overflowX: "clip",
    // Room for the way back's focus ring, which the clip would cut.
    paddingInline: space["1"],
    marginInlineStart: `calc(-1 * ${space["1"]})`,
  },
  // The views' own track keeps their focus rings whole: on the smallest
  // phones they take that room, to stay on one row in every language.
  whereViews: {
    paddingInlineEnd: { default: space["1"], [SMALL_PHONE_BAR]: 0 },
  },
  trigger: {
    // It widens into its place from its start, as the sidebar folds.
    justifyContent: { default: "flex-start", [media.pointerCoarse]: "center" },
    width: {
      default: 0,
      [media.maxLg]: size.sidebarIconButton,
      [stylex.when.ancestor(FOLDED, sidebarWrapperMarker)]:
        size.sidebarIconButton,
    },
    opacity: {
      default: 0,
      [media.maxLg]: 1,
      [stylex.when.ancestor(FOLDED, sidebarWrapperMarker)]: 1,
    },
    visibility: {
      default: "hidden",
      [media.maxLg]: "visible",
      [stylex.when.ancestor(FOLDED, sidebarWrapperMarker)]: "visible",
    },
    transitionProperty: "width, margin-inline-start, opacity, visibility",
    transitionDuration: motionVars.sidebarFold,
    transitionTimingFunction: duration.easeDrawer,
    marginInlineStart: `calc((${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
    marginInlineEnd: {
      default: `calc(-1 * ${size.sidebarRowGap})`,
      // A finger's larger button grows past its place, more than the closer
      // parts of the smallest phones' bar leave: the first view, and the
      // little its own target reaches out of its track, starts clear of it.
      [media.pointerCoarse]: {
        default: `calc(-1 * ${size.sidebarRowGap})`,
        [SMALL_PHONE_BAR]: `calc((${size.tapTarget} - ${size.sidebarIconButton}) / 2 - ${space["1"]} - ${space.toggleTrackPadding} + ${size.toggleGap} / 2)`,
      },
    },
    "--damsko-sidebar-secondary-foreground": {
      default: null,
      [media.maxSm]: colors.foreground,
    },
  },
  // Its button's box on the card's edge, as the bar's other controls: folded
  // away beside the open sidebar it still cancels the row's gap.
  seamlessTrigger: {
    marginInlineStart: {
      default: `calc((${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
      [media.lg]: {
        default: `calc((${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
        [stylex.when.ancestor(FOLDED, sidebarWrapperMarker)]: {
          default: 0,
          // A finger's larger button grows past its place on both sides.
          [media.pointerCoarse]: `calc((${size.tapTarget} - ${size.sidebarIconButton}) / 2)`,
        },
      },
    },
  },
  center: {
    display: { default: "flex", [PHONE_BAR]: "none" },
    alignItems: "center",
    justifyContent: "center",
    justifySelf: { default: "center", [PHONE_BAR]: null },
    flexShrink: 0,
    minWidth: 0,
  },
  // Keep the version switch reachable even where a phone's bar leaves out
  // the preview's controls. A narrow studio gives the center its own line,
  // keeping outer padding symmetric so the wrapped row stays centered.
  wrappingBar: {
    display: { default: "grid", [COMPACT_BAR]: "flex" },
    flexWrap: { default: "nowrap", [COMPACT_BAR]: "wrap" },
    height: { default: size.appShellBar, [COMPACT_BAR]: "auto" },
    paddingInlineEnd: EDGE,
  },
  wrappingStart: {
    flexGrow: { default: 0, [COMPACT_BAR]: 1 },
    minHeight: { default: 0, [COMPACT_BAR]: size.appShellBar },
  },
  wrappingCenter: {
    display: "flex",
    columnGap: space[2],
    order: { default: 0, [COMPACT_BAR]: 1 },
    flexBasis: { default: "auto", [COMPACT_BAR]: "100%" },
    paddingBlockEnd: { default: 0, [COMPACT_BAR]: space[2] },
  },
  wrappingEnd: {
    paddingInlineEnd: END_ROOM,
  },
  wrappingEndStatus: {
    flexGrow: { default: 1, [COMPACT_BAR]: 0 },
    flexBasis: { default: 0, [COMPACT_BAR]: "auto" },
    contain: { default: "inline-size", [COMPACT_BAR]: "none" },
  },
  end: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "flex-end",
    minWidth: 0,
    marginInlineStart: "auto",
  },
  centeredEnd: {
    justifySelf: { default: "stretch", [PHONE_BAR]: null },
    marginInlineStart: 0,
    paddingInlineEnd: {
      default: END_ROOM,
      [PHONE_BAR]: 0,
    },
  },
  // An empty end track still balances the 3-column grid and reserves
  // `barEndRoom`, then hides on phone flex bars so there is no phantom gap.
  emptyCenteredEnd: {
    display: { default: "flex", [PHONE_BAR]: "none" },
  },
  // What it is doing takes only the room left over in the end track, never
  // pushing the centered controls or squeezing the name. An idle live region
  // (`:empty` child) takes 0px with no phantom gap; while active it keeps
  // `size.iconSm` (16px) plus an 8px gap so the spinner/icon never clips
  // while long status text still counts for 0px (`contain: "inline-size"`).
  endStatus: {
    display: "flex",
    alignItems: "center",
    justifyContent: "safe flex-end",
    flexGrow: { default: 1, [PHONE_BAR]: 0 },
    flexShrink: 1,
    flexBasis: { default: 0, [PHONE_BAR]: "auto" },
    minWidth: {
      default: 0,
      ":has(> :not(:empty))": size.iconSm,
    },
    overflowX: "clip",
    contain: { default: "inline-size", [PHONE_BAR]: "none" },
  },
  // Reserve an 8px gap before actions only while the status region is non-empty.
  endStatusGap: {
    marginInlineEnd: {
      default: 0,
      ":has(> :not(:empty))": space["2"],
    },
  },
  actions: {
    display: "flex",
    flexShrink: 0,
    alignItems: "center",
    columnGap: { default: space["2"], [SMALL_PHONE_BAR]: space["1"] },
  },
});

/** Its live status in the end track, a gap before the actions where there are any. */
const EndStatus = ({
  children,
  beforeActions,
  wraps,
}: {
  children: ReactNode;
  beforeActions: boolean;
  wraps: boolean;
}) =>
  children === undefined ? null : (
    <div
      {...stylex.props(
        styles.endStatus,
        wraps && styles.wrappingEndStatus,
        beforeActions && styles.endStatusGap
      )}
    >
      {children}
    </div>
  );

/** The end track's own look: grid balancing, wrapped room, and hiding when empty on phones. */
const endProps = ({
  centered,
  wraps,
  empty,
}: {
  centered: boolean;
  wraps: boolean;
  empty: boolean;
}) =>
  stylex.props(
    styles.end,
    centered && styles.centeredEnd,
    wraps && styles.wrappingEnd,
    centered && empty && styles.emptyCenteredEnd
  );

/** The bar's own look: its ground or none, and its grid where it centers controls. */
const barProps = ({
  centered,
  away,
  seamless,
  wraps,
}: {
  centered: boolean;
  away: boolean;
  seamless: boolean;
  wraps: boolean;
}) =>
  stylex.props(
    styles.bar,
    seamless && styles.seamless,
    // Its controls stand on the edge the page is cut at: their focus rings
    // are drawn just inside them, whole.
    seamless && ringInsetMarker,
    centered && styles.centeredBar,
    centered && away && styles.centeredBarWithTrigger,
    wraps && styles.wrappingBar
  );

/**
 * The top bar of an App's page (its viewer and its workspace, also while it
 * is set up): the way back and the page's name where the sidebar shows
 * neither (`WayBack`), where its subject stands after them (`trailing`),
 * optional centered controls (`center`, placed in the middle track of a
 * 3-column grid across wide bars), optional status before the actions
 * (`status`), and at its end the page's actions.
 */
export const SiteHeader = ({
  back,
  title,
  lead,
  actions,
  trailing,
  center,
  status,
  seamless = false,
  wrapCenter = false,
}: {
  back: LinkedCrumb;
  /** The page's name, after the way back. */
  title?: string;
  /** What stands at the bar's start in place of the way back and the name: an App's views. */
  lead?: ReactNode;
  actions?: ReactNode;
  /**
   * Where its subject stands, an item of the row after the way back: one
   * that gives way where the bar is narrow takes no room, nor the gap
   * before it, once it has (`display: none`), so the name keeps it.
   */
  trailing?: ReactNode;
  /** Controls centered horizontally across the bar (such as preview controls). */
  center?: ReactNode;
  /** Move the center below the start and end on narrow bars. */
  wrapCenter?: boolean;
  /** Live status: in the end track beside `actions` when `center` is present, otherwise after `trailing`. */
  status?: ReactNode;
  /** Whether it stands on a studio's surface, with no ground or line of its own. */
  seamless?: boolean;
}) => {
  useOwnSidebarTrigger();
  const away = useSidebarAway();
  const centered = center !== undefined;
  const wraps = centered && wrapCenter;
  const endStatus = centered ? status : undefined;
  const startStatus = centered ? undefined : status;
  const hasEndContent = actions !== undefined || endStatus !== undefined;
  const hasEnd = centered || hasEndContent;

  return (
    <header
      data-slot="app-shell-header"
      {...barProps({ centered, away, seamless, wraps })}
    >
      <div
        data-slot="site-header-start"
        {...stylex.props(
          styles.start,
          centered && styles.centeredStart,
          centered && away && styles.centeredStartWithTrigger,
          wraps && styles.wrappingStart
        )}
      >
        <span
          inert={!away}
          {...stylex.props(
            sidebarTriggerPlace,
            styles.trigger,
            seamless && styles.seamlessTrigger
          )}
        >
          <SidebarTrigger />
        </span>
        <div
          {...stylex.props(
            styles.where,
            lead !== undefined && styles.whereViews
          )}
        >
          {lead ?? <WayBack back={back} title={title} />}
          {trailing}
          {startStatus}
        </div>
      </div>
      {centered ? (
        <div
          data-slot="site-header-center"
          {...stylex.props(styles.center, wraps && styles.wrappingCenter)}
        >
          {center}
        </div>
      ) : null}
      {hasEnd ? (
        <div
          data-slot="site-header-end"
          {...endProps({ centered, wraps, empty: !hasEndContent })}
        >
          <EndStatus beforeActions={actions !== undefined} wraps={wraps}>
            {endStatus}
          </EndStatus>
          {actions === undefined ? null : (
            <div {...stylex.props(styles.actions)}>{actions}</div>
          )}
        </div>
      ) : null}
    </header>
  );
};
