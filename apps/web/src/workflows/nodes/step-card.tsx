import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemFooter,
  ItemMedia,
  ItemTitle,
} from "@grasp-os/ui/components/item";
import { Text } from "@grasp-os/ui/components/text";
import { Icon } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { Pill } from "../canvas/card-pill.tsx";
import type { PillTone } from "../canvas/card-pill.tsx";

// A step's card for the node studio (concept/workflow-nodes only), drawn
// as the canvas's FlowCard draws one (canvas/flow-card.tsx), for kinds the
// canvas does not know yet: a tile, the name on two lines at most, a quiet
// line with one status beside it, and what it holds in a quiet inset
// panel. Three text styles, all Damsko's: the name, the words, the pills.
// Also the end pill, for a step that ends the run.

const styles = stylex.create({
  card: {
    position: "relative",
    display: "flex",
    width: "100%",
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
  ringFailed: {
    boxShadow: `0 0 0 ${size.ringWidth} ${colors.destructiveBorder}`,
  },
  ringSelected: { boxShadow: `0 0 0 ${size.ringWidth} ${colors.ring}` },
  title: {
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  keep: { flexShrink: 0 },
  pills: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["1"],
    minWidth: 0,
  },
  holds: {
    display: "grid",
    gridAutoRows: "max-content",
    gap: space["2"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
    color: colors.foreground,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    padding: space["3"],
    borderRadius: radius.lg,
    cornerShape: radius.shape,
    backgroundColor: colors.muted,
  },
  // The end: a pill on the line.
  endSlot: { display: "flex", justifyContent: "center", width: "100%" },
  pill: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    maxWidth: "100%",
    paddingBlock: space["2"],
    paddingInline: space["3"],
    borderRadius: radius.full,
    backgroundColor: colors.card,
    boxShadow: size.borderStrong,
    color: colors.foreground,
  },
});

const fill = stylex.create({ it: { width: "100%" } });

/** The one status beside the quiet line. */
export interface CardStatus {
  word: string;
  tone: PillTone;
}

/** A step's card: tile, name, quiet line and status, then what it holds. */
export const StepCard = ({
  tile,
  title,
  subtitle,
  status,
  ring,
  action,
  children,
  foot,
}: {
  tile: ReactNode;
  title: string;
  subtitle: string;
  status?: CardStatus;
  /** A ring round the card: failed, or picked. */
  ring?: "failed" | "selected";
  /** One action at the end of the head (a retry). */
  action?: ReactNode;
  /** What it holds, in the quiet inset panel; nothing, a short card. */
  children?: ReactNode;
  /** A foot of its own under that, drawn by the kind (a condition's ways). */
  foot?: ReactNode;
}) => (
  <span
    {...stylex.props(
      styles.card,
      ring === "failed" && styles.ringFailed,
      ring === "selected" && styles.ringSelected
    )}
  >
    <Item style={fill.it} variant="outline">
      <ItemMedia align="center">{tile}</ItemMedia>
      <ItemContent>
        <ItemTitle>
          <span {...stylex.props(styles.title)}>{title}</span>
        </ItemTitle>
        <ItemDescription>
          <span {...stylex.props(styles.row)}>
            <Text color="muted" size="sm" truncate>
              {subtitle}
            </Text>
            {status === undefined ? null : (
              <span {...stylex.props(styles.keep)}>
                <Pill tone={status.tone}>{status.word}</Pill>
              </span>
            )}
          </span>
        </ItemDescription>
      </ItemContent>
      {action === undefined ? null : <ItemActions>{action}</ItemActions>}
      {children === undefined ? null : (
        <ItemFooter>
          <span {...stylex.props(styles.holds)}>{children}</span>
        </ItemFooter>
      )}
      {foot === undefined ? null : <ItemFooter>{foot}</ItemFooter>}
    </Item>
  </span>
);

/** Pills in a row that wraps, for what a card holds. */
export const PillRow = ({ children }: { children: ReactNode }) => (
  <span {...stylex.props(styles.pills)}>{children}</span>
);

/** Where a run ends: a small pill on the line, its icon and its words. */
export const EndPill = ({
  icon,
  children,
}: {
  icon: IconData;
  children: ReactNode;
}) => (
  <span {...stylex.props(styles.endSlot)}>
    <span {...stylex.props(styles.pill)}>
      <Icon icon={icon} />
      <Text size="sm" truncate weight="medium">
        {children}
      </Text>
    </span>
  </span>
);
