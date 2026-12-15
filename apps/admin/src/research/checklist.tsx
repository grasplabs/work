/**
 * What a goal needs, as a short list: each step done or still to do, in
 * words as well as by its mark, with the one way to it beside a step that
 * isn't done, and a question mark where it couldn't be read. Settings uses it
 * to say how ready the lab is for personal links and public sign-ups.
 */
import { Badge } from "@grasp-os/ui/components/badge";
import { Text } from "@grasp-os/ui/components/text";
import {
  CircleCheckIcon,
  CircleHelpIcon,
  CircleIcon,
  Icon,
} from "@grasp-os/ui/lib/icons";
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
  /**
   * Whether it is done couldn't be read: drawn as a question, never as done,
   * so a goal that needs it is never called ready.
   */
  unconfirmed?: boolean;
  /** One line on where it stands, or on what to do. */
  detail?: ReactNode;
  /** The way to it while it isn't done: a link to the part of the page that does it. */
  action?: ReactNode;
  /**
   * Not needed for the goal, in the words of its badge ("Optional", "For
   * email invites"): drawn quieter, and never counted as missing.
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

const markOf = ({ done, unconfirmed }: Check) => {
  if (done) {
    return { icon: CircleCheckIcon, label: "Done" };
  }
  return unconfirmed === true
    ? { icon: CircleHelpIcon, label: "Not confirmed" }
    : { icon: CircleIcon, label: "To do" };
};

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
          <Icon {...markOf(check)} />
        </span>
        <div {...stylex.props(styles.words)}>
          <div {...stylex.props(styles.line)}>
            <Text
              as="span"
              size="sm"
              weight="medium"
              color={
                check.done || check.optional === undefined ? "default" : "muted"
              }
            >
              {check.label}
            </Text>
            {check.optional === undefined ? null : (
              <Badge size="sm" variant="secondary">
                {check.optional}
              </Badge>
            )}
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
  const needed = checks.filter(({ optional }) => optional === undefined);
  return `${needed.filter(({ done }) => done).length} of ${needed.length} done`;
};
