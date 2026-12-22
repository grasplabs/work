import { SidebarTrigger } from "@grasp-os/ui/components/sidebar";
import {
  colors,
  duration,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useSidebarAway } from "../frame/back-pill.tsx";
import { useOwnSidebarTrigger } from "../frame/header-presence.tsx";
import { sidebarTriggerPlace } from "../frame/sidebar-trigger-place.ts";
import { chatPage, reading } from "./reading.stylex.ts";

// The bar over a chat's page (chat-page.tsx). It floats over the thread,
// which runs up to the page's top edge under it, so a part stands on a pill
// of its own wherever the thread runs under it: the sidebar's button at the
// start, the chat's name in the middle, its menu at the end. Nothing is
// painted behind them, and only they take presses. Where the name fits
// beside the reading column, it stands there as bare words.

// Narrower than this, the column runs under the parts at the bar's ends.
const narrow = "@container chat-page (width < 54rem)";

const PILL = "2.5rem";
// A hairline and a soft, wide lift: a pill floats over the page, with no
// dark edge (Damsko's own shadows bring a strong ring with them).
const EDGE = "0.5px";
const LIFT = `0 1px 2px ${colors.shadowColorFaint}, 0 6px 22px -2px ${colors.shadowColorSoft}, 0 2px 6px ${colors.shadowColorFaint}`;

const styles = stylex.create({
  bar: {
    position: "absolute",
    insetBlockStart: 0,
    insetInline: 0,
    zIndex: 1,
    pointerEvents: "none",
    boxSizing: "border-box",
    height: { default: "3.5rem", [chatPage.wide]: size.appShellBar },
    display: { default: "grid", [chatPage.wide]: "flex" },
    // The name stays in the middle, also when it needs an ellipsis.
    gridTemplateColumns: `minmax(${PILL}, 1fr) minmax(0, auto) minmax(${PILL}, 1fr)`,
    justifyContent: { default: null, [chatPage.wide]: "space-between" },
    alignItems: "center",
    gap: space["3"],
    paddingInlineStart: { default: space["3"], [chatPage.wide]: 0 },
    paddingInlineEnd: { default: space["3"], [chatPage.wide]: space["4"] },
  },
  // A button at an end: bare beside the column, on a round pill over it.
  // Its press reaches past the pill on a touch screen, into the gap.
  end: {
    gridRow: "1",
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    pointerEvents: "auto",
    boxSizing: "border-box",
    width: { default: PILL, [chatPage.wide]: "auto" },
    height: { default: PILL, [chatPage.wide]: "auto" },
    borderRadius: radius.full,
    borderStyle: "solid",
    borderColor: colors.border,
    borderWidth: { default: 0, [narrow]: EDGE },
    backgroundColor: { default: null, [narrow]: colors.card },
    boxShadow: { default: null, [narrow]: LIFT },
    "--tap-room-inline": `calc(${space["3"]} / 2)`,
  },
  // Beside the column, where the frame's own stands on every other page
  // (app-frame.tsx), and as that one crossfading with the sidebar's fold.
  trigger: {
    gridColumn: "1",
    justifySelf: "start",
    position: { default: null, [chatPage.wide]: "absolute" },
    insetBlockStart: {
      default: null,
      [chatPage.wide]: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    },
    insetInlineStart: {
      default: null,
      [chatPage.wide]: `calc(${size.appShellPageInline} + (${size.sidebarIcon} - ${size.sidebarIconButton}) / 2)`,
    },
    "--damsko-sidebar-secondary-foreground": {
      default: null,
      [narrow]: colors.foreground,
    },
    transitionProperty: "opacity, visibility",
    transitionDuration: motionVars.sidebarFold,
    transitionTimingFunction: duration.easeDrawer,
  },
  triggerAway: { opacity: 0, visibility: "hidden" },
  menu: { gridColumn: "3", justifySelf: "end" },
  name: {
    gridColumn: "2",
    gridRow: "1",
    pointerEvents: "auto",
    boxSizing: "border-box",
    minWidth: 0,
    maxWidth: {
      default: "100%",
      [chatPage.wide]: `calc((100cqi - ${reading.width}) / 2)`,
    },
    display: "flex",
    alignItems: "center",
    height: { default: PILL, [chatPage.wide]: "auto" },
    paddingInlineStart: space["4"],
    paddingInlineEnd: { default: space["4"], [chatPage.wide]: 0 },
    borderWidth: { default: EDGE, [chatPage.wide]: 0 },
    borderStyle: "solid",
    borderColor: colors.border,
    borderRadius: { default: radius.full, [chatPage.wide]: 0 },
    backgroundColor: { default: colors.card, [chatPage.wide]: "transparent" },
    boxShadow: { default: LIFT, [chatPage.wide]: "none" },
    color: colors.foreground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
  },
  // Clear of the sidebar's button, which stands there while it is away.
  nameAfterTrigger: {
    paddingInlineStart: {
      default: space["4"],
      [chatPage.wide]: `calc(${size.appShellPageInline} + (${size.sidebarIcon} + ${size.sidebarIconButton}) / 2 + ${space["3"]})`,
    },
  },
});

/** The bar over a chat's page: the chat's name as `children`, and its `menu` once the chat is read. */
export const ChatBar = ({
  menu,
  children,
}: {
  menu: ReactNode;
  children: ReactNode;
}) => {
  useOwnSidebarTrigger();
  const away = useSidebarAway();
  return (
    <header {...stylex.props(styles.bar)}>
      <div
        inert={!away}
        {...stylex.props(
          styles.end,
          styles.trigger,
          !away && styles.triggerAway
        )}
      >
        <span {...stylex.props(sidebarTriggerPlace)}>
          <SidebarTrigger />
        </span>
      </div>
      <div {...stylex.props(styles.name, away && styles.nameAfterTrigger)}>
        {children}
      </div>
      {menu === undefined ? null : (
        <div {...stylex.props(styles.end, styles.menu)}>{menu}</div>
      )}
    </header>
  );
};
