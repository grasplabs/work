// A file's text as a table, when it is one: comma-, semicolon- or
// tab-separated values as RFC 4180 writes them (a field in double quotes
// may hold the separator, a line break or a doubled quote), or a
// Markdown table as GFM writes it. Anything that doesn't read cleanly
// (rows of different widths, a single column) is no table, and the
// viewer shows it as text.

/** A table: its head's names and its rows, each as wide as the head. */
export interface ArtifactTable {
  head: string[];
  rows: string[][];
}

/** The separators a delimited text may use, most usual first. */
const separators = [",", "\t", ";"] as const;

/** The records of `text` split at `separator`, RFC 4180's quoting kept; undefined where a quote never closes. */
export const recordsOf = (
  text: string,
  separator: string
): string[][] | undefined => {
  const records: string[][] = [];
  let record: string[] = [];
  let field = "";
  let quoted = false;
  let at = 0;
  while (at < text.length) {
    const character = text[at];
    if (quoted) {
      if (character === '"' && text[at + 1] === '"') {
        field += '"';
        at += 2;
        continue;
      }
      if (character === '"') {
        quoted = false;
      } else {
        field += character;
      }
      at += 1;
      continue;
    }
    if (character === '"' && field === "") {
      quoted = true;
    } else if (character === separator) {
      record.push(field);
      field = "";
    } else if (character === "\n" || character === "\r") {
      record.push(field);
      records.push(record);
      record = [];
      field = "";
      if (character === "\r" && text[at + 1] === "\n") {
        at += 1;
      }
    } else {
      field += character;
    }
    at += 1;
  }
  if (quoted) {
    return undefined;
  }
  if (field !== "" || record.length > 0) {
    record.push(field);
    records.push(record);
  }
  // Blank lines are no rows.
  return records.filter((each) => each.some((cell) => cell.trim() !== ""));
};

/** The records as a table, when every one is as wide as the first and that is two columns or more. */
const tableOf = (records: string[][]): ArtifactTable | undefined => {
  const [head, ...rows] = records;
  if (head === undefined || head.length < 2 || rows.length === 0) {
    return undefined;
  }
  return rows.every((row) => row.length === head.length)
    ? { head: head.map((cell) => cell.trim()), rows }
    : undefined;
};

/** A GFM table row's cells: between its pipes, `\|` a pipe of the cell's own. */
const cellsOf = (line: string): string[] =>
  line
    .trim()
    .replace(/^\|/u, "")
    .replace(/(?<!\\)\|$/u, "")
    .split(/(?<!\\)\|/u)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));

/** A GFM table's delimiter row: `---`, `:--`, `--:` or `:-:` in each cell. */
const delimiterRow = /^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$/u;

/** A Markdown table, when the text is one and nothing else. */
const markdownTableOf = (text: string): ArtifactTable | undefined => {
  const lines = text
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => line !== "");
  const [head, delimiter, ...rows] = lines;
  if (
    head === undefined ||
    delimiter === undefined ||
    !delimiterRow.test(delimiter) ||
    !lines.every((line) => line.includes("|"))
  ) {
    return undefined;
  }
  return tableOf([cellsOf(head), ...rows.map(cellsOf)]);
};

/** The separator the first line of `text` uses most, of those it uses at all. */
export const separatorOf = (text: string): string | undefined => {
  const firstLine = text.split(/\r?\n/u, 1)[0] ?? "";
  return separators
    .map((each) => ({ each, count: firstLine.split(each).length - 1 }))
    .filter(({ count }) => count > 0)
    .toSorted((a, b) => b.count - a.count)[0]?.each;
};

/** `text` as a table, when it reads cleanly as one; undefined when it doesn't. */
export const parseTable = (text: string): ArtifactTable | undefined => {
  const markdown = markdownTableOf(text);
  if (markdown !== undefined) {
    return markdown;
  }
  const separator = separatorOf(text);
  if (separator === undefined) {
    return undefined;
  }
  const records = recordsOf(text, separator);
  return records === undefined ? undefined : tableOf(records);
};
