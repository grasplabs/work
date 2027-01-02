import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { face } from "../interview/face.stylex.ts";

// What happens, and when, a line each: under the day as it is picked
// (team-step.tsx), and told back on the last screen (ready-step.tsx).

// Every line is made alike, whatever its words: when over what; or, on a
// wide card, the two beside each other, when as wide as the longest of them.

/** Room for when and what beside each other, each on one line. */
const roomy = "@container interview (width >= 1180px)";

const styles = stylex.create({
  list: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  beside: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [roomy]: "max-content minmax(0, 1fr)",
    },
    columnGap: space["6"],
  },
  item: {
    display: "grid",
    gridColumn: "1 / -1",
    gridTemplateColumns: "subgrid",
    rowGap: "2px",
    paddingBlock: "10px",
    borderBlockStartWidth: { default: "1px", ":first-child": 0 },
    borderBlockStartStyle: "solid",
    borderBlockStartColor: "rgb(30 30 110 / 0.1)",
  },
  when: {
    gridColumnStart: 1,
    fontWeight: 500,
    "::first-letter": { textTransform: "uppercase" },
  },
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
  wide = false,
}: {
  label: string;
  /** It stands over the whole of a wide card. */
  wide?: boolean;
  items: readonly Next[];
}) => (
  <ol aria-label={label} {...stylex.props(styles.list, wide && styles.beside)}>
    {items.map(({ when, what }) => (
      <li key={`${when} ${what}`} {...stylex.props(styles.item)}>
        <span {...stylex.props(styles.when)}>{when}</span>
        <span {...stylex.props(styles.what)}>{what}</span>
      </li>
    ))}
  </ol>
);
