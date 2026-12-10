import type { Confidence } from "@grasp-os/shared/work-knowledge";
import { font, space } from "@grasp-os/ui/lib/tokens.stylex";
import type { MessageDescriptor } from "@lingui/core";
import { msg } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { Mark } from "../region-marks.tsx";

// How far the brain knows a note, in one wording everywhere: Known (a
// filled mark) or Still waiting (a ring), as core says it (`known` in
// `brain.read`). The page never works a state out itself.

const styles = stylex.create({
  mark: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    whiteSpace: "nowrap",
  },
  strong: { fontWeight: font.weightMedium },
});

/** What each state is called. Render with `i18n._(...)`. */
export const stateWord: Readonly<Record<Confidence, MessageDescriptor>> = {
  heard: msg({
    message: "Known",
    context: "the brain's state of a note: it has heard enough of it",
  }),
  waiting: msg({
    message: "Still waiting",
    context: "the brain's state of a note: it has not heard enough of it yet",
  }),
};

/** A note's state: its mark and its word. */
export const StateMark = ({
  state,
  strong = false,
}: {
  state: Confidence;
  /** The word in the medium weight, as at the head of a trust line. */
  strong?: boolean;
}) => {
  const { i18n } = useLingui();
  return (
    <span {...stylex.props(styles.mark, strong && styles.strong)}>
      <Mark state={state === "heard" ? "known" : "waiting"} />
      {i18n._(stateWord[state])}
    </span>
  );
};
