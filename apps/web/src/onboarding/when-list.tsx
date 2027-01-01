import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { face } from "../interview/face.stylex.ts";
import { fits } from "../interview/talk.stylex.ts";

// What happens, and when, a line each: under the day as it is picked
// (team-step.tsx), and told back on the last screen (ready-step.tsx).

const styles = stylex.create({
  list: { display: "grid", margin: 0, padding: 0, listStyle: "none" },
  item: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 0.8fr) minmax(0, 1fr)",
      [fits.narrow]: "minmax(0, 1fr)",
    },
    columnGap: space["4"],
    paddingBlock: space["2"],
    borderBlockStartWidth: { default: "1px", ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: "rgb(30 30 110 / 0.1)",
  },
  when: { fontWeight: 500, "::first-letter": { textTransform: "uppercase" } },
  what: { color: face.soft },
});

/** One thing that happens, and when. */
export interface Next {
  when: string;
  what: string;
}

export const WhenList = ({
  label,
  items,
}: {
  label: string;
  items: readonly Next[];
}) => (
  <ol aria-label={label} {...stylex.props(styles.list)}>
    {items.map(({ when, what }) => (
      <li key={`${when} ${what}`} {...stylex.props(styles.item)}>
        <span {...stylex.props(styles.when)}>{when}</span>
        <span {...stylex.props(styles.what)}>{what}</span>
      </li>
    ))}
  </ol>
);
