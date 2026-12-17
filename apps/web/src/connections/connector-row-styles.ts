import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The boxes a run of connectors stands in (connector-row.tsx), shared with
// the runs that wait for them (integrations-skeleton.tsx) so nothing moves
// as they load: a module of its own, as the waiting page comes with the app
// and the rows don't.

// How many rows stand to a line, by the page's room (not the window: the sidebar and a docked chat
// take from it): two airy columns on desktop, one as it narrows.
const columns = (count: number) => `repeat(${count}, minmax(0, 1fr))`;

export const runStyles = stylex.create({
  room: { containerType: "inline-size", width: "100%", minWidth: 0 },
  // The rows' insides stand on the titles' start: the grid reaches past the column by their padding.
  grid: {
    display: "grid",
    gridTemplateColumns: {
      default: columns(1),
      "@container (width >= 44rem)": columns(2),
    },
    columnGap: space["12"],
    rowGap: space["2"],
    margin: 0,
    marginInline: `calc(-1 * ${space["3"]})`,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "grid", minWidth: 0 },
  // The mark and the words, the whole row but its end.
  open: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    flexGrow: 1,
    minWidth: 0,
    paddingBlock: space["2"],
    paddingInlineStart: space["3"],
  },
  openFull: { paddingInlineEnd: space["3"] },
  words: { display: "grid", flexGrow: 1, minWidth: 0 },
  // A section: its title, maybe its line, then its rows.
  section: { display: "grid", gap: space["3"], minWidth: 0 },
  head: { display: "grid", gap: space["1"], minWidth: 0 },
});
