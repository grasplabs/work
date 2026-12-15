/**
 * What a goal still needs, as a short list: each step to do, with the one
 * way to it beside it. Steps already done aren't listed; the goal's badge
 * says when nothing is left. Settings uses it for personal links and public
 * sign-ups.
 */
import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import { CircleIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

export interface Step {
  id: string;
  /** What to do, in a few words ("Add an interviewer version"). */
  label: string;
  /** One line more, when the label alone doesn't say it. */
  detail?: ReactNode;
  /** The way to it: a link to the part of the page, or the page, that does it. */
  action?: ReactNode;
  /**
   * Not needed for the goal, in the words of its badge ("Optional", "For
   * email invites"): drawn quieter.
   */
  optional?: string;
}

const styles = stylex.create({
  list: {
    display: "grid",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  step: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: space["3"],
    alignItems: "start",
  },
  mark: {
    display: "inline-flex",
    // On the label's first line: the icon centred in the line's height.
    paddingBlockStart: `calc((${font.textSmLine} - ${size.iconSm}) / 2)`,
    color: {
      default: colors.subtleForeground,
      [media.forcedColors]: "CanvasText",
    },
  },
  words: { display: "grid", gap: space["1"], minWidth: 0 },
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["2"],
    rowGap: space["1"],
  },
});

export const Checklist = ({
  steps,
  label,
}: {
  steps: readonly Step[];
  /** What the steps are for, for a screen reader ("Personal links: to do"). */
  label: string;
}) => (
  <ul aria-label={label} {...stylex.props(styles.list)}>
    {steps.map((step) => (
      <li key={step.id} {...stylex.props(styles.step)}>
        <span {...stylex.props(styles.mark)}>
          <Icon icon={CircleIcon} label="To do" />
        </span>
        <div {...stylex.props(styles.words)}>
          <div {...stylex.props(styles.line)}>
            <Text
              as="span"
              size="sm"
              weight="medium"
              color={step.optional === undefined ? "default" : "muted"}
            >
              {step.label}
            </Text>
            {step.optional === undefined ? null : (
              <Badge size="sm" variant="secondary">
                {step.optional}
              </Badge>
            )}
          </div>
          {step.detail === undefined ? null : (
            <Text as="span" size="xs" color="muted">
              {step.detail}
            </Text>
          )}
          {step.action === undefined ? null : (
            <Text as="span" size="xs">
              {step.action}
            </Text>
          )}
        </div>
      </li>
    ))}
  </ul>
);
