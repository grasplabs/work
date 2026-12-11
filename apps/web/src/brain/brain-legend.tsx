import { Text } from "@grasp-os/ui/components/text";
import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";

import { Mark } from "./region-marks.tsx";

// What the drawing's marks say, drawn as the drawing draws them: one
// line of words, no control. A filled mark is Known, a ring Still
// waiting, an amber diamond a question still open, a tick a source, which
// has no state; and each mark is one note.

const styles = stylex.create({
  legend: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: space["4"],
    rowGap: space["1"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "inline-flex", alignItems: "center", gap: space["2"] },
  // As the drawing draws a source: a short upright stroke, as heavy as a ring's edge reads.
  tick: {
    display: "block",
    flexShrink: 0,
    width: 0,
    height: space["3"],
    borderInlineStartWidth: size.lineStrong,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: colors.mutedForeground,
  },
});

export const DrawingLegend = () => {
  const { t } = useLingui();
  const items = [
    { key: "known", mark: <Mark state="known" />, words: t`Known` },
    { key: "waiting", mark: <Mark state="waiting" />, words: t`Still waiting` },
    {
      key: "open",
      mark: <Mark state="open" />,
      words: t`A question still open`,
    },
    {
      key: "source",
      mark: <span aria-hidden="true" {...stylex.props(styles.tick)} />,
      words: t`A source, which has no state`,
    },
  ];
  return (
    <Text as="div" color="muted" size="xs">
      <ul aria-label={t`What the marks say`} {...stylex.props(styles.legend)}>
        {items.map((item) => (
          <li key={item.key} {...stylex.props(styles.item)}>
            {item.mark}
            {item.words}
          </li>
        ))}
        <li>{t`One mark is one note`}</li>
      </ul>
    </Text>
  );
};
