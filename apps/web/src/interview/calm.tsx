import { Heading } from "@grasp-os/ui/components/heading";
import { Text } from "@grasp-os/ui/components/text";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { StephenSpot } from "./stephen-spot.tsx";

// A calm screen of the interview link, as every one but the start and the
// conversation stands: one column in the middle of the sheet, on one
// centred axis, the serif title and one line of the body's words under it;
// what there is to do stands in the band (band.tsx).

const short = "@container interview (max-height: 32rem)";

const styles = stylex.create({
  // A screen of its own, its column in the middle of its room, scrolled in its own room when the window is low.
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    boxSizing: "border-box",
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
    paddingBlockStart: space["6"],
    // As much again under it as the header takes above it, so its middle is the sheet's middle.
    paddingBlockEnd: {
      default: `calc(3.5rem + ${space["6"]})`,
      [media.sm]: `calc(4.5rem + ${space["6"]})`,
    },
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: { default: space["6"], [media.sm]: space["8"] },
    width: "100%",
    maxWidth: "28rem",
    textAlign: "center",
  },
  wide: { maxWidth: "36rem" },
  words: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["3"],
  },
  // Stephen over the title; smaller where the window is low.
  stephen: {
    width: { default: "112px", [short]: "72px" },
    height: { default: "112px", [short]: "72px" },
  },
});

/** A screen of its own: one column in the middle of its room; `wide` for one that holds a list to read. */
export const Page = ({
  wide = false,
  children,
}: {
  wide?: boolean;
  children: ReactNode;
}) => (
  <div {...stylex.props(styles.page)}>
    <div {...stylex.props(styles.column, wide && styles.wide)}>{children}</div>
  </div>
);

/** A screen's title, and a line under it, with Stephen over them. */
export const Words = ({
  title,
  line,
  live = false,
}: {
  title: string;
  line?: ReactNode;
  /** Said to a screen reader as it changes: the screen answers something just done. */
  live?: boolean;
}) => (
  <div aria-live={live ? "polite" : undefined} {...stylex.props(styles.words)}>
    <StephenSpot id="words" step="words" style={styles.stephen} />
    <Heading level={1} size="xl">
      {title}
    </Heading>
    {line === undefined ? null : <Text size="lg">{line}</Text>}
  </div>
);
