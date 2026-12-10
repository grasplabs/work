import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  font,
  radius,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { Plural, useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { isWaiting } from "./brain-atlas.ts";
import type { Note } from "./brain.ts";

// The marks of the brain's dots, as in the prototype (grasplabs/prototype,
// packages/grasp: components/knowledge/region-marks.tsx).

const styles = stylex.create({
  mark: {
    display: "block",
    flexShrink: 0,
    boxSizing: "border-box",
    width: space["2"],
    height: space["2"],
    borderRadius: radius.circle,
  },
  known: { backgroundColor: colors.foreground },
  waiting: {
    borderWidth: size.hairline,
    borderStyle: "solid",
    borderColor: colors.mutedForeground,
  },
  // A question still open is a diamond, not a dot: it counts questions, not notes.
  open: {
    borderRadius: 0,
    backgroundColor: colors.warning,
    transform: "rotate(45deg) scale(0.85)",
  },
  state: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  count: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["1"],
    color: colors.warning,
    fontWeight: font.weightMedium,
    fontVariantNumeric: "tabular-nums",
  },
});

/** The mark a dot of the brain has, drawn the same in the legend and in every list: filled where something is known, hollow where it is still waiting, an amber diamond where a question is still open. */
export const Mark = ({ state }: { state: "known" | "waiting" | "open" }) => (
  <span aria-hidden="true" {...stylex.props(styles.mark, styles[state])} />
);

/** How many questions are still open somewhere: in amber after its diamond, said in full to a screen reader. None is shown as nothing. */
export const OpenCount = ({ count }: { count: number }) =>
  count > 0 ? (
    <span {...stylex.props(styles.count)}>
      <Mark state="open" />
      <span aria-hidden="true">{count}</span>
      <span {...stylex.props(visuallyHidden)}>
        {" "}
        <Plural
          one="# question still open"
          other="# questions still open"
          value={count}
        />
      </span>
    </span>
  ) : null;

/** A note's state in words, beside its mark: Known or Still waiting, from the one place it is read (`isWaiting`). */
export const StateLine = ({ note }: { note: Note }) => {
  const { t } = useLingui();
  const waiting = isWaiting(note);
  return (
    <span {...stylex.props(styles.state)}>
      <Mark state={waiting ? "waiting" : "known"} />
      {waiting ? t`Still waiting` : t`Known`}
    </span>
  );
};
