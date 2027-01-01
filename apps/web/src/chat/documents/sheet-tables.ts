import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { calculateSheet } from "@grasp-os/shared/sheets";

import { escapeMarkdown } from "../../markdown-text.ts";
import { cellText } from "./sheet-text.ts";

// A spreadsheet as Markdown, for a page to read or print: each tab a table
// of what its cells show.

const plain = (text: string): string =>
  escapeMarkdown(text).replaceAll(/\s+/gu, " ").trim();

const line = (cells: readonly string[]): string => `| ${cells.join(" | ")} |`;

/** The tabs of `sheet` as Markdown tables, each under its name where there are more. */
export const tablesOf = ({ tabs }: ChatSheet, locale: string): string => {
  const { values } = calculateSheet(tabs);
  return tabs
    .map(({ name, columns, rows, total = false }, tab) => {
      const table = [
        line(columns.map((column) => plain(column.name))),
        line(
          columns.map(({ type = "text" }) => (type === "text" ? "---" : "---:"))
        ),
        ...(values[tab] ?? []).map((row, at) =>
          line(
            columns.map((column, cell) => {
              const text = plain(cellText(row[cell] ?? null, column, locale));
              return total && at === rows.length - 1 && text !== ""
                ? `**${text}**`
                : text;
            })
          )
        ),
      ].join("\n");
      return tabs.length > 1 ? `### ${plain(name)}\n\n${table}` : table;
    })
    .join("\n\n");
};
