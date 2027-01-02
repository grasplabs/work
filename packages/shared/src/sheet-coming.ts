import { z } from "zod";

// A spreadsheet while the agent writes it, as the chat shows it: the tab it
// is at, as a Markdown table with its newest rows alone, so a long sheet
// costs each update no more than a short one. What came in was held to no
// bound yet, so nothing here trusts its shape.

/** The newest rows shown: as many as the room for them holds, with the columns' names. */
const rowsShown = 4;

/** Of a cell, and of a row: more than is seen of either. */
const cellLength = 24;
const columnsShown = 12;

const named = z.object({ name: z.string() });
const tabParts = z
  .object({ columns: z.unknown(), rows: z.unknown() })
  .partial();

const listOf = (value: unknown): readonly unknown[] =>
  Array.isArray(value) ? value : [];

const nameOf = (value: unknown): string =>
  named.safeParse(value).data?.name ?? "";

const columnsOf = (tab: unknown): readonly unknown[] =>
  listOf(tabParts.safeParse(tab).data?.columns);

/** What a cell holds, before its formula is worked out. */
const cellText = (cell: unknown): string => {
  const formula = z.object({ formula: z.string() }).safeParse(cell);
  if (formula.success) {
    return `=${formula.data.formula}`;
  }
  return typeof cell === "string" ||
    typeof cell === "number" ||
    typeof cell === "boolean"
    ? String(cell)
    : "";
};

/** `text` on one line that nothing breaks, for a Markdown table: each of its characters only itself, and cut with "…". */
const plain = (text: string): string => {
  const words = text.trim();
  const shown =
    words.length > cellLength
      ? `${words
          .slice(0, cellLength - 1)
          .replace(/\p{Surrogate}$/u, "")
          .trimEnd()}…`
      : words;
  return shown
    .replaceAll(/[!-/:-@[-`{-~]/gu, String.raw`\$&`)
    .replaceAll(/\s+/gu, "\u{A0}");
};

const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;

/**
 * The newest tab of `tabs` whose columns' names came, as far as it came;
 * nothing before there is one. The last row of one still being written is
 * left out until the next begins: half a number is another number.
 */
export const sheetComing = (tabs: unknown, whole: boolean): string => {
  const all = listOf(tabs);
  const at = all.findLastIndex((tab) => columnsOf(tab).length > 0);
  if (at === -1) {
    return "";
  }
  const tab = all[at];
  const columns = columnsOf(tab).slice(0, columnsShown);
  const name = plain(nameOf(tab));
  const rows = listOf(tabParts.safeParse(tab).data?.rows);
  // One with another after it is written.
  const end =
    whole || at < all.length - 1 ? rows.length : Math.max(0, rows.length - 1);
  return [
    ...(name === "" ? [] : [`**${name}**`, ""]),
    line(columns.map((column) => plain(nameOf(column)))),
    line(columns.map(() => "---")),
    ...rows.slice(Math.max(0, end - rowsShown), end).map((row) => {
      const cells = listOf(row);
      return line(columns.map((_, place) => plain(cellText(cells[place]))));
    }),
  ].join("\n");
};
