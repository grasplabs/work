import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { cellName } from "@grasp-os/shared/sheet-formulas";
import { calculateSheet } from "@grasp-os/shared/sheets";
import type { SheetColumn } from "@grasp-os/shared/sheets";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";

import type { MarkdownNode } from "../markdown-words.ts";
import { plainWordsOf } from "../markdown-words.ts";
import { cellText } from "./sheet-text.ts";

// What is different between two versions of what an agent wrote, as a
// person reads it: a document's words without their marks, a spreadsheet's
// cells by name, those a changed cell worked through to as well.

const linesOf = (node: MarkdownNode): string[] => {
  if (
    node.type === "root" ||
    node.type === "blockquote" ||
    node.type === "list" ||
    node.type === "footnoteDefinition"
  ) {
    return node.children.flatMap(linesOf);
  }
  if (node.type === "listItem") {
    const [first = "", ...others] = node.children.flatMap(linesOf);
    return [`• ${first}`, ...others];
  }
  if (node.type === "table") {
    return node.children.map(({ children }) =>
      children.map((cell) => plainWordsOf(cell)).join(" | ")
    );
  }
  if (node.type === "code") {
    return node.value.split("\n");
  }
  const words = plainWordsOf(node, { literalHtml: true });
  return words === "" ? [] : [words];
};

/** The words of `markdown`, a line for each of its paragraphs, items and rows. */
export const plainLines = (markdown: string): string =>
  linesOf(parseMarkdown(markdown)).join("\n");

/** A cell that shows something else than it did. */
export interface CellChange {
  tab: string;
  cell: string;
  before: string;
  after: string;
}

/** What each cell of `sheet` shows, by its tab and name. */
const shownIn = (sheet: ChatSheet | undefined, locale: string) => {
  const shown = new Map<
    string,
    Omit<CellChange, "after" | "before"> & { text: string }
  >();
  if (sheet === undefined) {
    return shown;
  }
  const { values } = calculateSheet(sheet.tabs);
  for (const [at, { name: tab, columns }] of sheet.tabs.entries()) {
    const add = (row: number, column: number, text: string) => {
      const cell = cellName({ row, column });
      shown.set(`${tab.toLowerCase()}!${cell}`, { tab, cell, text });
    };
    for (const [column, { name }] of columns.entries()) {
      add(0, column, name);
    }
    for (const [row, cells] of (values[at] ?? []).entries()) {
      for (const [column, value] of cells.entries()) {
        const of: SheetColumn = columns[column] ?? { name: "" };
        add(row + 1, column, cellText(value, of, locale));
      }
    }
  }
  return shown;
};

/** The cells that show something else in `after` than in `before`, tab by tab. */
export const cellChanges = (
  before: ChatSheet,
  after: ChatSheet,
  locale: string
): CellChange[] => {
  const was = shownIn(before, locale);
  const is = shownIn(after, locale);
  return [...new Set([...is.keys(), ...was.keys()])].flatMap((key) => {
    const old = was.get(key);
    const now = is.get(key);
    const { tab = "", cell = "" } = now ?? old ?? {};
    const change = {
      tab,
      cell,
      before: old?.text ?? "",
      after: now?.text ?? "",
    };
    return change.before === change.after ? [] : [change];
  });
};
