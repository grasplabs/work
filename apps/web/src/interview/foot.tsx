import { Text } from "@grasp-os/ui/components/text";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { face } from "./face.stylex.ts";
import { fits, room } from "./talk.stylex.ts";

// What stands before Stephen in the talk: at the foot, right under him, one
// thing at a time. Words there stand on a ground of their own, never on him.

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
    justifyContent: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minHeight: "60px",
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
  // As the pill to answer in, in its place: the same height, the button as far from every edge.
  bar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: space["3"],
    boxSizing: "border-box",
    width: "100%",
    minHeight: "60px",
    paddingBlock: { default: "12px", [fits.narrow]: "8px" },
    paddingInline: {
      default: `${space["6"]} 12px`,
      [fits.narrow]: "20px 8px",
    },
    borderRadius: "30px",
    backgroundColor: { default: "#fff", [media.forcedColors]: "Canvas" },
    boxShadow: "0 20px 50px -30px rgb(30 30 120 / 0.7)",
    color: face.ink,
  },
  alone: { justifyContent: "center", paddingInline: space["6"] },
  says: { minWidth: 0, lineHeight: "1.375rem", textWrap: "balance" },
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

/** Something said at the foot, where the pill to answer in stands, with the one thing there is to do at its end. */
export const FootBar = ({
  says,
  children,
}: {
  says: string;
  children?: ReactNode;
}) => (
  <div {...stylex.props(styles.bar, children === undefined && styles.alone)}>
    <span aria-live="polite" {...stylex.props(styles.says)}>
      <Text as="span">{says}</Text>
    </span>
    {children}
  </div>
);
