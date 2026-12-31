import type { ChatSheet } from "@grasp-os/shared/chat-task";
import { cellName } from "@grasp-os/shared/sheet-formulas";
import type { SheetValue } from "@grasp-os/shared/sheet-formulas";
import { calculateSheet } from "@grasp-os/shared/sheets";
import type { SheetColumn } from "@grasp-os/shared/sheets";
import { parseMarkdown } from "@grasp-os/ui/components/markdown";

import type { MarkdownNode } from "../markdown-words.ts";
import { plainWordsOf } from "../markdown-words.ts";
import { definitionsOf } from "./markdown-runs.ts";
import type { Definitions } from "./markdown-runs.ts";
import { cellText } from "./sheet-text.ts";

// What is different between two versions of what an agent wrote, as a
// person reads it: a document's words without their marks, a spreadsheet's
// cells by name, those a changed cell worked through to as well. Where a
// link leads elsewhere, or a cell comes to the same in another way, that
// is what is said: it shows nowhere else.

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

/** Where a link or a picture leads, and the words that say so. */
interface Lead {
  words: string;
  address: string;
}

const leadsOf = (node: MarkdownNode, definitions: Definitions): Lead[] => {
  const inside =
    "children" in node
      ? node.children.flatMap((child) => leadsOf(child, definitions))
      : [];
  let address: string | undefined;
  if (node.type === "link" || node.type === "image") {
    address = node.url;
  } else if (node.type === "linkReference" || node.type === "imageReference") {
    address = definitions.get(node.identifier);
  }
  return address === undefined
    ? inside
    : [{ words: plainWordsOf(node), address }, ...inside];
};

const readOf = (markdown: string): { words: string; leads: Lead[] } => {
  const root = parseMarkdown(markdown);
  return {
    words: linesOf(root).join("\n"),
    leads: leadsOf(root, definitionsOf(root.children)),
  };
};

const addressesOf = (leads: readonly Lead[]): string =>
  leads.map(({ address }) => address).join("\n");

/** `words`, and under them where each link leads. */
const withLeads = ({ words, leads }: ReturnType<typeof readOf>): string =>
  [
    words,
    ...leads.map((lead) =>
      lead.words === lead.address
        ? lead.address
        : `${lead.words}: ${lead.address}`
    ),
  ].join("\n");

/**
 * The words of two versions, to be told apart: with where their links lead
 * under them, where that isn't the same.
 */
export const comparedLines = (
  before: string,
  after: string
): [before: string, after: string] => {
  const was = readOf(before);
  const is = readOf(after);
  return addressesOf(was.leads) === addressesOf(is.leads)
    ? [was.words, is.words]
    : [withLeads(was), withLeads(is)];
};

/** A cell that shows or holds something else than it did. */
export interface CellChange {
  tab: string;
  cell: string;
  before: string;
  after: string;
}

/** A cell as it shows, and what it holds beneath that. */
interface Shown {
  tab: string;
  cell: string;
  text: string;
  value: SheetValue;
  /** How it is worked out, where it is a formula. */
  formula?: string;
}

/** What each cell of `sheet` shows and holds, by its tab and name. */
const shownIn = (sheet: ChatSheet, locale: string): Map<string, Shown> => {
  const shown = new Map<string, Shown>();
  const { values, formulas } = calculateSheet(sheet.tabs);
  for (const [at, { name: tab, columns, rows }] of sheet.tabs.entries()) {
    const add = (
      row: number,
      column: number,
      more: Omit<Shown, "cell" | "tab">
    ) => {
      const cell = cellName({ row, column });
      shown.set(`${tab.toLowerCase()}!${cell}`, { tab, cell, ...more });
    };
    for (const [column, { name }] of columns.entries()) {
      add(0, column, { text: name, value: name });
    }
    for (const [row, cells] of (values[at] ?? []).entries()) {
      for (const [column, value] of cells.entries()) {
        const of: SheetColumn = columns[column] ?? { name: "" };
        const written = rows[row]?.[column];
        // One that can't be used is in no file, and still what was written.
        const formula =
          formulas[at]?.get(cellName({ row: row + 1, column })) ??
          (typeof written === "object" ? written?.formula : undefined);
        add(row + 1, column, {
          text: cellText(value, of, locale),
          value,
          ...(formula === undefined ? {} : { formula }),
        });
      }
    }
  }
  return shown;
};

/** What a cell is called where its text alone says too little: with its formula, or as the number it really is. */
const inFull = (shown: Shown | undefined, by: "formula" | "value"): string => {
  if (shown === undefined) {
    return "";
  }
  const { text, value, formula } = shown;
  if (by === "value") {
    return typeof value === "number" ? String(value) : text;
  }
  return formula === undefined ? text : `${text} (=${formula})`;
};

/** What a cell was and is, where it shows or holds something else. */
const changeOf = (
  old: Shown | undefined,
  now: Shown | undefined
): Pick<CellChange, "after" | "before"> | undefined => {
  if (old?.formula !== now?.formula) {
    return { before: inFull(old, "formula"), after: inFull(now, "formula") };
  }
  const before = old?.text ?? "";
  const after = now?.text ?? "";
  if (before !== after) {
    return { before, after };
  }
  // The same as far as its column shows it, such as 1.001 and 1.002 euros.
  return typeof old?.value === "number" &&
    typeof now?.value === "number" &&
    old.value !== now.value
    ? { before: inFull(old, "value"), after: inFull(now, "value") }
    : undefined;
};

/** The cells that show or hold something else in `after` than in `before`, tab by tab. */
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
    const change = changeOf(old, now);
    return change === undefined ? [] : [{ tab, cell, ...change }];
  });
};
