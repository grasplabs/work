import { colors, media, radius } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { SoulHead } from "./soul-head.tsx";

// Stephen in an icon's place, at a chat's row or a step of an answer: what a
// chat does, by the head and the dot at its corner. Decoration: the row or the
// step says it in words.

const styles = stylex.create({
  box: { position: "relative", display: "inline-flex", flexShrink: 0 },
  dot: {
    position: "absolute",
    insetBlockStart: -1,
    insetInlineEnd: -1,
    boxSizing: "border-box",
    width: 7,
    height: 7,
    borderRadius: radius.full,
    borderWidth: 1.5,
    borderStyle: "solid",
    borderColor: { default: colors.background, [media.forcedColors]: "Canvas" },
    forcedColorAdjust: "none",
  },
  unread: {
    backgroundColor: {
      default: colors.progressBg,
      [media.forcedColors]: "CanvasText",
    },
  },
  waiting: {
    backgroundColor: {
      // Amber on light and dark alike: the warning token is brown on light.
      default: "#efb146",
      [media.forcedColors]: "Canvas",
    },
    // With the system's own colours a ring, so it isn't taken for the unread dot.
    borderColor: {
      default: colors.background,
      [media.forcedColors]: "CanvasText",
    },
  },
});

/** `working`: Stephen moves; `waiting`: for the person's OK; `unread`: an answer is there. */
export const StephenMark = ({
  state,
}: {
  state: "unread" | "waiting" | "working";
}) => (
  <span {...stylex.props(styles.box)}>
    <SoulHead
      look="stephen"
      mood={state === "working" ? "working" : "watching"}
      // A row's actions take its place as the row is pointed at.
      pointable={false}
      size="2xs"
    />
    {state === "working" ? null : (
      <span {...stylex.props(styles.dot, styles[state])} />
    )}
  </span>
);
