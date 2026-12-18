import { Text } from "@grasp-os/ui/components/text";
import { fadeIn } from "@grasp-os/ui/lib/styles";
import { media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { StephenSpot } from "./stephen-spot.tsx";
import { Title } from "./title.tsx";
import { surface } from "./tray-styles.ts";

// A calm screen of the interview link, as every one but the start and the
// conversation stands: one block in the tray, its column on one centred
// axis, the title and one line of the body's words under it; what there is
// to do stands in the tray's foot (band.tsx).

const short = "@container interview (max-height: 32rem)";

const styles = stylex.create({
  // As tall as what it holds, scrolled in its own room when the window is low.
  page: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    // In a tray taller than what it holds (his thanks), it stands in the middle of it.
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    // A field focused in it comes into view with the button under it (rating.tsx).
    scrollPaddingBlockEnd: "4.5rem",
    paddingInline: { default: space["4"], [media.sm]: space["10"] },
    paddingBlock: {
      default: space["6"],
      [media.sm]: space["10"],
      [short]: space["5"],
    },
  },
  compact: { paddingBlock: space["3"], scrollPaddingBlockEnd: 0 },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    width: "100%",
    maxWidth: "28rem",
    textAlign: "center",
  },
  wide: { maxWidth: "36rem" },
  words: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: space["2"],
  },
  // Stephen over the title; smaller where the window is low.
  stephen: {
    width: { default: "112px", [short]: "72px" },
    height: { default: "112px", [short]: "72px" },
  },
});

/** A screen of its own: one column in one block; `wide` for one that holds a list to read. */
export const Page = ({
  wide = false,
  compact = false,
  children,
}: {
  wide?: boolean;
  compact?: boolean;
  children: ReactNode;
}) => (
  <div
    data-stephen-room=""
    {...stylex.props(surface.block, styles.page, compact && styles.compact)}
  >
    <div {...stylex.props(styles.column, wide && styles.wide, fadeIn)}>
      {children}
    </div>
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
    <Title>{title}</Title>
    {line === undefined ? null : <Text color="muted">{line}</Text>}
  </div>
);
