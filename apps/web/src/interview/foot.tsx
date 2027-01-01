import { Button } from "@grasp-os/ui/components/button";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { fits, room } from "./talk.stylex.ts";

// What stands before Stephen in the talk: at the foot, right under him, one
// thing at a time.

const styles = stylex.create({
  foot: {
    position: "absolute",
    insetBlockEnd: {
      default: "26px",
      [fits.narrow]: "14px",
      [fits.low]: "10px",
    },
    insetInlineStart: 0,
    insetInlineEnd: { default: room.paneWide, [fits.narrow]: 0 },
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    paddingInline: { default: space["6"], [fits.narrow]: "14px" },
    pointerEvents: "none",
  },
  step: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
    width: { default: "min(480px, 100%)", [fits.narrow]: "100%" },
    pointerEvents: "auto",
    animationName: {
      default: stylex.keyframes({
        from: { opacity: 0, transform: "translateY(26px) scale(0.97)" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: "700ms",
    animationTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  },
  // The one press there is then, a size up.
  press: {
    display: "grid",
    minWidth: "11rem",
    "--damsko-control-lg": "3.75rem",
    "--damsko-text-sm": "1.0625rem",
    "--damsko-text-sm-line": "1.5rem",
  },
  slim: { "--damsko-control-lg": "3.25rem" },
});

/** What stands before him at the foot: one thing at a time, each coming in anew. */
export const Foot = ({
  name,
  children,
}: {
  /** Which it is: another one takes its place. */
  name: string;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.foot)}>
    <div key={name} {...stylex.props(styles.step)}>
      {children}
    </div>
  </div>
);

/** The one press there is at the foot, large and dark. */
export const FootPress = ({
  busy = false,
  focused = false,
  slim = false,
  onPress,
  children,
}: {
  busy?: boolean;
  /** It takes the place of what was pressed: the keyboard is on it as it comes. */
  focused?: boolean;
  /** There is little room, and something else to press beside it. */
  slim?: boolean;
  onPress: () => void;
  children: ReactNode;
}) => (
  <span {...stylex.props(styles.press, slim && styles.slim)}>
    <Button autoFocus={focused} disabled={busy} onClick={onPress} size="lg">
      {children}
    </Button>
  </span>
);
