/**
 * What a goal needs, as a short list: each step done or still to do, in
 * words as well as by its mark, with the one way to it beside a step that
 * isn't done. Settings uses it to say how ready the lab is to invite people
 * and to take public sign-ups.
 */
import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import { CircleCheckIcon, CircleIcon, Icon } from "@grasp-os/ui/lib/icons";
import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

export interface Check {
  id: string;
  /** What the step is, said the same done or not ("Interviewer version added"). */
  label: string;
  done: boolean;
  /** One line on where it stands, or on what to do. */
  detail?: ReactNode;
  /** The way to it while it isn't done: a link to the part of the page that does it. */
  action?: ReactNode;
  /** Not needed for the goal: drawn quieter, and never counted as missing. */
  optional?: boolean;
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
  done: {
    color: { default: colors.success, [media.forcedColors]: "CanvasText" },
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
  checks,
  label,
}: {
  checks: readonly Check[];
  /** What the steps are for, for a screen reader ("Ready for invites"). */
  label: string;
}) => (
  <ul aria-label={label} {...stylex.props(styles.list)}>
    {checks.map((check) => (
      <li key={check.id} {...stylex.props(styles.step)}>
        <span {...stylex.props(styles.mark, check.done && styles.done)}>
          <Icon
            icon={check.done ? CircleCheckIcon : CircleIcon}
            label={check.done ? "Done" : "To do"}
          />
        </span>
        <div {...stylex.props(styles.words)}>
          <div {...stylex.props(styles.line)}>
            <Text
              as="span"
              size="sm"
              weight="medium"
              color={
                check.done || check.optional !== true ? "default" : "muted"
              }
            >
              {check.label}
            </Text>
            {check.optional === true ? (
              <Badge size="sm" variant="secondary">
                Optional
              </Badge>
            ) : null}
          </div>
          {check.detail === undefined ? null : (
            <Text as="span" size="xs" color="muted">
              {check.detail}
            </Text>
          )}
          {check.done || check.action === undefined ? null : (
            <Text as="span" size="xs">
              {check.action}
            </Text>
          )}
        </div>
      </li>
    ))}
  </ul>
);

/** How many of the needed steps are done, for a goal's heading: "2 of 4 done". */
export const doneWords = (checks: readonly Check[]): string => {
  const needed = checks.filter(({ optional }) => optional !== true);
  return `${needed.filter(({ done }) => done).length} of ${needed.length} done`;
};
