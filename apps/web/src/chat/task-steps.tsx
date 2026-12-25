import type { ChatMessage } from "@grasp-os/shared/chat";
import { CircleCheckIcon, CircleIcon, Icon } from "@grasp-os/ui/lib/icons";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { Aside } from "./answer-steps.tsx";

// The steps of work that takes a while (`showSteps`), over the line of
// what Grasp does: one list, which ticks as the agent shows it again. It
// stays once the answer is there, with what a stop left open.

const styles = stylex.create({
  steps: {
    display: "grid",
    rowGap: space["2"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  step: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    columnGap: space["2"],
    overflowWrap: "anywhere",
  },
  now: { color: colors.foreground },
  // Level with the first line of its words.
  mark: {
    [iconVars.size]: size.iconSm,
    [iconVars.stroke]: size.iconStroke,
    display: "inline-flex",
    alignItems: "center",
    height: font.textSmLine,
    color: colors.subtleForeground,
  },
});

/**
 * The steps an answer showed last, among the `results` of its calls, the
 * one it is at (while `live`) in the darker ink. Nothing where it showed
 * none.
 */
export const TaskSteps = ({
  results,
  live,
}: {
  results: readonly Extract<ChatMessage, { role: "result" }>[];
  live: boolean;
}) => {
  const { t } = useLingui();
  const steps = results.findLast((result) => result.steps !== undefined)?.steps;
  if (steps === undefined || steps.length === 0) {
    return null;
  }
  const now = live
    ? steps.findIndex((step) => !step.done && step.waits !== true)
    : -1;
  return (
    <ol aria-label={t`Steps`} {...stylex.props(styles.steps)}>
      {steps.map(({ text, done, waits }, at) => (
        <li
          key={at}
          aria-current={at === now ? "step" : undefined}
          {...stylex.props(styles.step, at === now && styles.now)}
        >
          <span aria-hidden="true" {...stylex.props(styles.mark)}>
            <Icon icon={done ? CircleCheckIcon : CircleIcon} />
          </span>
          <span>
            {text}
            {done ? (
              <span {...stylex.props(visuallyHidden)}>{`, ${t`Done`}`}</span>
            ) : null}
            {!done && waits === true ? (
              <Aside>{t`Waiting for you`}</Aside>
            ) : null}
          </span>
        </li>
      ))}
    </ol>
  );
};
