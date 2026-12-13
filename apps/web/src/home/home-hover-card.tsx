import {
  HoverCard,
  HoverCardContent,
  HoverCardTrigger,
} from "@grasp-os/ui/components/hover-card";
import { colors, font, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactElement, ReactNode } from "react";

// Home's hover cards, one shape: a mark, then a tight two-line stack (a
// name in medium ink over one muted line). Damsko's HoverCard draws the
// surface, places it with collision handling, and animates it on motion
// tokens; this is only what goes inside, and the control it opens from.

const styles = stylex.create({
  lead: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: space["3"],
    fontWeight: font.weightNormal,
  },
  lines: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
    minWidth: 0,
  },
  name: {
    fontSize: font.textSm,
    lineHeight: font.textXsLine,
    fontWeight: font.weightMedium,
    color: colors.foreground,
    overflowWrap: "anywhere",
  },
  meta: {
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.mutedForeground,
    overflowWrap: "anywhere",
  },
});

/**
 * A compact hover card over `trigger` (one control: a button or a link):
 * `media` (a mark), `name` and one muted line, `meta`.
 */
export const HomeHoverCard = ({
  trigger,
  media,
  name,
  meta,
}: {
  trigger: ReactElement;
  media: ReactNode;
  name: ReactNode;
  meta: ReactNode;
}) => (
  <HoverCard>
    <HoverCardTrigger asChild variant="default">
      {trigger}
    </HoverCardTrigger>
    <HoverCardContent align="start" width="content">
      <div {...stylex.props(styles.lead)}>
        {media}
        <span {...stylex.props(styles.lines)}>
          <span {...stylex.props(styles.name)}>{name}</span>
          <span {...stylex.props(styles.meta)}>{meta}</span>
        </span>
      </div>
    </HoverCardContent>
  </HoverCard>
);
