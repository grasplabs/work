import { SidebarTrigger } from "@grasp-os/ui/components/sidebar";
import {
  colors,
  duration,
  font,
  media,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { useSidebarAway } from "../frame/back-pill.tsx";
import { useOwnSidebarTrigger } from "../frame/header-presence.tsx";
import {
  sidebarTriggerAway,
  sidebarTriggerFade,
  sidebarTriggerPlace,
} from "../frame/sidebar-trigger-place.ts";
import { ownSide } from "./chat-soul.stylex.ts";
import { useChatEdge, useChatToggles } from "./global-chat.tsx";
import { chatPage, reading } from "./reading.stylex.ts";

// The bar over a chat's page (chat-page.tsx). It floats over the thread,
// which runs up to the page's top edge under it, so a part stands on a pill
// of its own wherever the thread runs under it: the sidebar's button at the
// start, the chat's name in the middle, its menu at the end. Nothing is
// painted behind them, and only they take presses. Where the name fits
// beside the reading column, it stands there as bare words. In a chat with a
// Soul the middle is the Soul's own pill (soul-bar.tsx) at every width, and
// the way back to its page stands at the start.

// Narrower than this, the column runs under the parts at the bar's ends.
const narrow = "@container chat-page (width < 58rem)";

const PILL = "2.5rem";
const LED_BAR = "3.5rem";
const SIDE = `calc((${LED_BAR} - ${PILL}) / 2)`;
// How far a small button reaches to fill its pill.
const TO_PILL = `calc((${size.controlXs} - ${PILL}) / 2)`;
// The sidebar's button as Damsko has it, and as large as its pill on one;
// a finger's either way.
const TRIGGER = {
  default: size.sidebarIconButton,
  [media.pointerCoarse]: size.tapTarget,
  [narrow]: { default: PILL, [media.pointerCoarse]: size.tapTarget },
};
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
  // Its press takes the whole pill, and on a touch screen reaches past it:
  // the pill's own room round the button, then half the gap beside it.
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
    transitionProperty: "background-color, box-shadow",
    transitionDuration: duration.ui,
    "--tap-room-inline": space["3"],
    "--tap-rest-inline": { default: null, [narrow]: TO_PILL },
    "--tap-rest-block": { default: null, [narrow]: TO_PILL },
  },
  // Beside the column, where the frame's own stands on every other page
  // (app-frame.tsx).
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
  },
  triggerButton: { width: TRIGGER, height: TRIGGER, minHeight: TRIGGER },
  menu: { gridColumn: "3", justifySelf: "end" },
  // Round the button the frame lays over the card's corner (app-frame.tsx).
  corner: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${PILL}) / 2)`,
    insetInlineEnd: `calc(${size.appShellPageInline} + (${size.sidebarIcon} - ${PILL}) / 2)`,
    width: PILL,
    height: PILL,
    pointerEvents: "none",
  },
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
  // With a way back: the middle stays in the middle at every width.
  led: {
    "--chat-bar-side": PILL,
    display: "grid",
    height: LED_BAR,
    gridTemplateColumns:
      "minmax(var(--chat-bar-side), 1fr) minmax(0, auto) minmax(var(--chat-bar-side), 1fr)",
    justifyContent: null,
    gap: space["2"],
    // As far from the side as from the top, so a button is in the middle of
    // its corner. Each side by its own name, as the bar's own sides are.
    paddingInlineStart: SIDE,
    paddingInlineEnd: SIDE,
  },
  ledByTwo: { "--chat-bar-side": `calc(2 * ${PILL})` },
  // One pill under both, each in the middle of its own round.
  lead: { gridColumn: "1", justifySelf: "start", width: "auto" },
  round: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    width: PILL,
    height: PILL,
  },
  middle: {
    gridColumn: "2",
    gridRow: "1",
    minWidth: 0,
    pointerEvents: "auto",
  },
  // Clear of the sidebar's button, which stands there while it is away.
  nameAfterTrigger: {
    paddingInlineStart: {
      default: space["4"],
      [chatPage.wide]: `calc(${size.appShellPageInline} + (${size.sidebarIcon} + ${size.sidebarIconButton}) / 2 + ${space["3"]})`,
    },
  },
});

/**
 * The pill over a chat with a Soul: a flat, soft tone of that Soul's colour,
 * with no edge and no lift.
 */
export const chatPill = stylex.create({
  pill: {
    display: "flex",
    alignItems: "center",
    gap: "0.375rem",
    boxSizing: "border-box",
    maxWidth: "100%",
    height: PILL,
    margin: 0,
    paddingInlineStart: "0.375rem",
    paddingInlineEnd: space["4"],
    borderWidth: 0,
    borderRadius: radius.full,
    backgroundColor: {
      default: ownSide.pill,
      ":hover": { default: null, [media.hover]: ownSide.pillHover },
    },
    color: ownSide.pillInk,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    cursor: "pointer",
  },
}).pill;

/** What the frame's own button stands on, in a chat with no menu in its place. */
const CornerGround = () => {
  const toggles = useChatToggles();
  const { mode: edge } = useChatEdge();
  return toggles && !edge ? (
    <span {...stylex.props(styles.end, styles.corner)} />
  ) : null;
};

/**
 * The bar over a chat's page: the chat's name as `children`, and its `menu`
 * once the chat is read; or, with a way `back`, a pill of its own there.
 */
export const ChatBar = ({
  back,
  menu,
  children,
}: {
  back?: ReactNode;
  menu: ReactNode;
  children: ReactNode;
}) => {
  useOwnSidebarTrigger();
  const away = useSidebarAway();
  if (back !== undefined) {
    return (
      <header
        {...stylex.props(styles.bar, styles.led, away && styles.ledByTwo)}
      >
        <div {...stylex.props(styles.end, styles.lead)}>
          {away ? (
            <span {...stylex.props(styles.round)}>
              <span {...stylex.props(sidebarTriggerPlace)}>
                <SidebarTrigger />
              </span>
            </span>
          ) : null}
          <span {...stylex.props(styles.round)}>{back}</span>
        </div>
        <div {...stylex.props(styles.middle)}>{children}</div>
        {menu === undefined ? (
          <CornerGround />
        ) : (
          <div {...stylex.props(styles.end, styles.menu, styles.round)}>
            {menu}
          </div>
        )}
      </header>
    );
  }
  return (
    <header {...stylex.props(styles.bar)}>
      <div
        inert={!away}
        {...stylex.props(
          styles.end,
          styles.trigger,
          sidebarTriggerFade,
          !away && sidebarTriggerAway
        )}
      >
        <span {...stylex.props(sidebarTriggerPlace)}>
          <SidebarTrigger style={styles.triggerButton} />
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
