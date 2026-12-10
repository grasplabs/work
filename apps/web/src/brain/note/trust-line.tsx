import type { Confidence } from "@grasp-os/shared/work-knowledge";
import { colors, font, radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import { plural } from "@lingui/core/macro";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { Mark } from "../region-marks.tsx";
import { StateMark } from "./state-mark.tsx";

// One line under a note's title that says how far the brain trusts it and
// why: its state where core gives one, the rule or the fact behind it in
// plain words, and how many questions about it are still open. Never how
// many people or conversations told it (work-knowledge.ts).

const styles = stylex.create({
  line: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "baseline",
    columnGap: space["3"],
    rowGap: space["1"],
    marginBlockStart: space["2"],
    paddingBlock: space["3"],
    paddingInline: space["4"],
    borderRadius: radius.base,
    backgroundColor: colors.muted,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.foreground,
  },
  why: {
    flexGrow: 1,
    flexBasis: `calc(4 * ${space["16"]})`,
    minWidth: 0,
    color: colors.mutedForeground,
  },
  open: {
    display: "inline-flex",
    alignItems: "center",
    gap: space["2"],
    marginInlineStart: "auto",
    whiteSpace: "nowrap",
  },
});

/** The trust line: `state` where core gives one, `children` saying why, and the open questions. */
export const TrustLine = ({
  state,
  open,
  children,
}: {
  /** Core's state of the note; none for a note core gives none, such as the vision or a goal. */
  state?: Confidence | undefined;
  /** How many questions about it are still open. */
  open: number;
  /** Why: the rule or the fact behind the state, in plain words. */
  children: ReactNode;
}) => {
  const { t } = useLingui();
  return (
    <p {...stylex.props(styles.line)}>
      {state === undefined ? null : <StateMark state={state} strong />}
      <span {...stylex.props(styles.why)}>{children}</span>
      {open > 0 ? (
        <span {...stylex.props(styles.open)}>
          <Mark state="open" />
          {t({
            message: plural(open, {
              one: "# still open",
              other: "# still open",
            }),
            comment: "How many questions about a note are still open",
          })}
        </span>
      ) : null}
    </p>
  );
};
