import { useHighlightedTokens } from "@grasp-os/ui/components/code-block";
import { syntaxStyles } from "@grasp-os/ui/lib/styles";
import * as stylex from "@stylexjs/stylex";
import { Fragment } from "react";

// A formula's words in the system's code colours, as the field it is typed
// in and a rule that shows it both draw them.

const styles = stylex.create({
  // A comment too, as a field's own words are: a slant may be of other widths.
  upright: { fontStyle: "normal" },
});

/** Code's lines as `useHighlightedTokens` reads them, one under another. */
export const HighlightedLines = ({
  lines,
}: {
  lines: NonNullable<ReturnType<typeof useHighlightedTokens>>;
}) =>
  lines.map((line, index) => (
    <Fragment key={index}>
      {index === 0 ? null : "\n"}
      {line.map(({ text, tone }, run) =>
        tone === null ? (
          text
        ) : (
          <span key={run} {...stylex.props(syntaxStyles[tone], styles.upright)}>
            {text}
          </span>
        )
      )}
    </Fragment>
  ));

/** An expression to read where it stands: plain until its colours load. */
export const HighlightedExpression = ({ source }: { source: string }) => {
  const lines = useHighlightedTokens(source, "js");
  return lines === null ? source : <HighlightedLines lines={lines} />;
};
