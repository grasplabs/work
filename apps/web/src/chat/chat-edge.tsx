import { sidebarWrapperMarker } from "@grasp-os/ui/components/sidebar.stylex";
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
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { frameVars } from "../frame/frame-vars.stylex.ts";
import { shortcutLabel } from "../shortcuts.ts";
import { useOpenChat } from "./chat-presence.ts";
import { chatKey } from "./global-chat.tsx";

const active = ":is(:hover, :focus-visible)";
/** A studio's page (frame/studio-frame.tsx), whose bar ends on its card's edge. */
const STUDIO = ":has([data-own-card])";
const cardInnerRadius = `max(0px, calc(${radius.md} - ${size.hairline}))`;
const cardEdgeOffset = {
  default: size.sidebarCardGap,
  [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline})`,
};
const mistEdgeTone = `light-dark(color-mix(in oklch, ${colors.foreground} 4%, transparent), color-mix(in oklch, ${colors.foreground} 6%, transparent))`;
const mistMidTone = `light-dark(color-mix(in oklch, ${colors.foreground} 1.4%, transparent), color-mix(in oklch, ${colors.foreground} 2.2%, transparent))`;
const gripTone = `light-dark(color-mix(in oklch, ${colors.foreground} 14%, transparent), color-mix(in oklch, ${colors.foreground} 20%, transparent))`;

// Rendered inside SidebarProvider's isolated stacking context (outside AppShellCard
// and Panels' overflow: clip containers) so the clickable edge strip extends cleanly
// across the outer end shell gutter all the way to the window edge while remaining
// strictly below dialogs, sheets, popovers, and toasts.
const styles = stylex.create({
  trigger: {
    position: "fixed",
    // Beside a studio's stage alone, from its top edge, never over the end
    // of the bar above it, where Publish stands, however tall that bar is.
    insetBlockStart: {
      default: 0,
      [media.lg]: {
        default: 0,
        [stylex.when.ancestor(STUDIO, sidebarWrapperMarker)]:
          frameVars.stageTop,
      },
    },
    insetBlockEnd: 0,
    insetInlineEnd: 0,
    // 6px inside the card + card border (lg+) + outer end shell gutter (13px at lg+,
    // 12px below lg): keeps the window's outer edge clickable while clearing 8px-inset
    // panel controls (SidePanelHeader Close, CodeTabBar Download) and scrollbars.
    width: {
      default: `calc(6px + ${size.sidebarCardGap})`,
      [media.lg]: `calc(6px + ${size.sidebarCardGap} + ${size.hairline})`,
    },
    zIndex: 25,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    cursor: "pointer",
    color: colors.foreground,
    outlineWidth: 0,
  },
  reveal: {
    position: "absolute",
    pointerEvents: "none",
    opacity: { default: 0, [stylex.when.ancestor(active)]: 1 },
    transitionProperty: "opacity, transform",
    transitionDuration: motionVars.popup,
    transitionTimingFunction: duration.ease,
  },
  // Feather-soft curved-edge paper-mist gradient flush with the card's inner end edge.
  mist: {
    // On a studio's stage it starts just inside the stage's own line.
    insetBlockStart: {
      default: 0,
      [media.lg]: {
        default: `calc(${size.sidebarCardGap} + ${size.hairline})`,
        [stylex.when.ancestor(STUDIO, sidebarWrapperMarker)]: size.hairline,
      },
    },
    insetBlockEnd: {
      default: 0,
      [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline})`,
    },
    insetInlineEnd: cardEdgeOffset,
    width: "28px",
    borderStartEndRadius: { default: 0, [media.lg]: cardInnerRadius },
    borderEndEndRadius: { default: 0, [media.lg]: cardInnerRadius },
    cornerShape: radius.shape,
    backgroundImage: {
      default: `linear-gradient(to left, ${mistEdgeTone}, ${mistMidTone} 54%, transparent)`,
      ":dir(rtl)": `linear-gradient(to right, ${mistEdgeTone}, ${mistMidTone} 54%, transparent)`,
    },
  },
  // Fine centered 2px x 32px soft rounded grip pill inside the card's end edge.
  grip: {
    insetBlockStart: "50%",
    insetInlineEnd: {
      default: `calc(${size.sidebarCardGap} + 6px)`,
      [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline} + 6px)`,
    },
    width: "2px",
    height: "32px",
    borderRadius: radius.full,
    backgroundColor: {
      default: gripTone,
      [media.forcedColors]: "CanvasText",
    },
    transform: {
      default: "translate(2px, -50%) scaleY(0.84)",
      [stylex.when.ancestor(active)]: "translate(0, -50%) scaleY(1)",
      [media.reducedMotion]: "translate(0, -50%)",
    },
  },
  // A Damsko pill on the cards' own hairline: the one its shadow draws, with no border beside it.
  label: {
    pointerEvents: {
      default: "none",
      [stylex.when.ancestor(active)]: "auto",
    },
    insetBlockStart: "50%",
    insetInlineEnd: {
      default: `calc(${size.sidebarCardGap} + 18px)`,
      [media.lg]: `calc(${size.sidebarCardGap} + ${size.hairline} + 18px)`,
    },
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    boxSizing: "border-box",
    height: space["8"],
    paddingInline: "13px",
    gap: space["2"],
    borderRadius: radius.full,
    cornerShape: "round",
    // Windows high contrast drops shadows: only there the edge is a border.
    borderWidth: { default: 0, [media.forcedColors]: size.hairline },
    borderStyle: "solid",
    borderColor: "CanvasText",
    backgroundColor: {
      default: colors.card,
      ":hover": colors.controlHover,
    },
    boxShadow: shadow.sm,
    outlineWidth: {
      default: 0,
      [stylex.when.ancestor(":focus-visible")]: {
        default: size.ringWidth,
        [media.forcedColors]: `calc(2 * ${size.lineStrong})`,
      },
    },
    outlineStyle: {
      default: "none",
      [stylex.when.ancestor(":focus-visible")]: "solid",
    },
    outlineColor: {
      default: "transparent",
      [stylex.when.ancestor(":focus-visible")]: {
        default: colors.ring,
        [media.forcedColors]: "Highlight",
      },
    },
    outlineOffset: {
      default: size.ringOffset,
      [media.forcedColors]: size.ringOffsetMark,
    },
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    fontWeight: font.weightMedium,
    letterSpacing: "normal",
    color: colors.foreground,
    whiteSpace: "nowrap",
    transform: {
      default: "translate(5px, -50%) scale(0.97)",
      [stylex.when.ancestor(active)]: "translate(0, -50%) scale(1)",
      [media.reducedMotion]: "translate(0, -50%)",
    },
    transitionProperty: "opacity, transform, background-color",
    transitionDuration: `${motionVars.popup}, ${motionVars.popup}, ${duration.hover}`,
    // Bridge the 12px gap between the pill (18px inset) and the 6px inner hit zone
    // with generous overlap so gliding from the edge onto the pill stays hovered.
    "::before": {
      content: '""',
      position: "absolute",
      insetBlock: "-6px",
      insetInlineStart: "100%",
      width: "20px",
    },
  },
  // Soft muted shortcut typography inside the pill (no boxy keycap rectangle).
  key: {
    fontFamily: font.sans,
    fontSize: font.textXs,
    lineHeight: 1,
    fontWeight: font.weightNormal,
    letterSpacing: font.trackingUi,
    color: colors.mutedForeground,
  },
});

/**
 * Right-edge chat opener for desktop viewports with a fine pointer:
 * reveals a soft curved-edge paper mist, grip, and Damsko `Chat` pill on hover
 * or keyboard focus, and opens the docked chat when clicking anywhere along the
 * window's end edge (including the outer shell gutter) or on the revealed pill.
 */
export const ChatEdge = () => {
  const { t } = useLingui();
  const openHere = useOpenChat();
  const key = chatKey.toUpperCase();
  return (
    <button
      aria-expanded={false}
      aria-keyshortcuts={`Control+${key} Meta+${key}`}
      aria-label={t`Show or hide the chat`}
      data-chat-edge=""
      data-slot="chat-toggle"
      onClick={() => {
        openHere("docked");
      }}
      type="button"
      {...stylex.props(stylex.defaultMarker(), styles.trigger)}
    >
      <span
        aria-hidden="true"
        data-slot="chat-edge-mist"
        {...stylex.props(styles.reveal, styles.mist)}
      />
      <span
        aria-hidden="true"
        data-slot="chat-edge-grip"
        {...stylex.props(styles.reveal, styles.grip)}
      />
      <span
        aria-hidden="true"
        data-slot="chat-edge-pill"
        {...stylex.props(styles.reveal, styles.label)}
      >
        {t`Chat`}
        <kbd {...stylex.props(styles.key)}>{shortcutLabel(chatKey)}</kbd>
      </span>
    </button>
  );
};
