// The first sheet of an Excel workbook as rows of cells, read in the
// browser: a staff list. A workbook is a zip file (read with fflate) of XML.
// From the prototype's `lib/docx.ts` (`xlsxRows`).

import { onboardingPeopleMax } from "@grasp-os/shared/onboarding";

/** Why a workbook can't be read: not one this reads, or larger than a staff list can be. */
export class XlsxError extends Error {
  readonly reason: "unreadable" | "large";

  constructor(reason: "unreadable" | "large" = "unreadable") {
    super(
      reason === "large"
        ? "This workbook is larger than a staff list Grasp reads."
        : "This is not an Excel workbook Grasp can read."
    );
    this.name = "XlsxError";
    this.reason = reason;
  }
}

/**
 * How large a staff list's workbook may be: as a file, any one part of it
 * once unpacked, and in rows with something in them. The rows are the most
 * people an onboarding takes, with room for a title and headings: a list
 * longer than that could not be kept anyway, and reading it would hold the
 * browser up.
 */
export const xlsxMost = {
  bytes: 10 * 1024 * 1024,
  unpacked: 40 * 1024 * 1024,
  rows: onboardingPeopleMax + 50,
} as const;

const decoder = new TextDecoder();

/**
 * The parts of `workbook` named, as text, by name: one it doesn't have is
 * left out. A small file can unpack to a very large one, so a part larger
 * than `xlsxMost.unpacked` is refused by the size the zip gives for it,
 * past which nothing is unpacked: one that gives too small a size is cut
 * short.
 */
const partsOf = async (
  workbook: Uint8Array,
  names: readonly string[]
): Promise<Partial<Record<string, string>>> => {
  // Fetched once a workbook is read: most lists come from a directory or a CSV file.
  const { unzipSync } = await import("fflate");
  try {
    const parts = unzipSync(workbook, {
      filter: ({ name, originalSize }) => {
        if (!names.includes(name)) {
          return false;
        }
        if (originalSize > xlsxMost.unpacked) {
          throw new XlsxError("large");
        }
        return true;
      },
    });
    return Object.fromEntries(
      Object.entries(parts).map(([name, part]) => [name, decoder.decode(part)])
    );
  } catch (error) {
    throw error instanceof XlsxError ? error : new XlsxError();
  }
};

const entities: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
const namedEntity = /&(?<name>amp|lt|gt|quot|apos);/gu;
const numberedEntity = /&#(?<code>\d+);/gu;

/** Characters XML writes as entities, back as themselves. */
const unescaped = (text: string): string =>
  text
    .replaceAll(namedEntity, (_, name: string) => entities[name] ?? "")
    .replaceAll(numberedEntity, (_, code: string) =>
      String.fromCodePoint(Number(code))
    );

/** A column's number from its letters: A is 0, Z is 25, AA is 26. */
const columnOf = (letters: string): number => {
  let number = 0;
  for (const letter of letters) {
    number = number * 26 + ((letter.codePointAt(0) ?? 65) - 64);
  }
  return number - 1;
};

const bookPart = "xl/workbook.xml";
const relationsPart = "xl/_rels/workbook.xml.rels";
const wordsPart = "xl/sharedStrings.xml";
const sheetElement = /<sheet\b[^>]*>/u;
const relationId = /\br:id="(?<id>[^"]+)"/u;
const relationship = /<Relationship\b[^>]*>/gu;
const relationshipId = /\bId="(?<value>[^"]*)"/u;
const relationshipTarget = /\bTarget="(?<value>[^"]*)"/u;
const leadingSlash = /^\//u;

/**
 * Where the workbook's first sheet is: the first one `xl/workbook.xml`
 * lists, found through its relationships, since a sheet keeps its file
 * when the sheets are reordered or one is deleted. `sheet1.xml` when the
 * workbook says nothing of it.
 */
const firstSheetPath = async (workbook: Uint8Array): Promise<string> => {
  const fallback = "xl/worksheets/sheet1.xml";
  const { [bookPart]: book, [relationsPart]: relations } = await partsOf(
    workbook,
    [bookPart, relationsPart]
  );
  const sheet = book === undefined ? undefined : sheetElement.exec(book)?.[0];
  const id =
    sheet === undefined ? undefined : relationId.exec(sheet)?.groups?.id;
  if (id === undefined || relations === undefined) {
    return fallback;
  }
  for (const [element] of relations.matchAll(relationship)) {
    const target = relationshipTarget.exec(element)?.groups?.value;
    if (
      relationshipId.exec(element)?.groups?.value === id &&
      target !== undefined
    ) {
      // A target is relative to xl/, or from the package's root when it starts with a slash.
      return target.startsWith("/")
        ? target.replace(leadingSlash, "")
        : `xl/${target}`;
    }
  }
  return fallback;
};

const textRun = /<t(?:\s[^>]*)?>(?<text>[^<]*)<\/t>/gu;
const sharedWord = /<si>(?<word>[\s\S]*?)<\/si>/gu;
const rowElement = /<row\b[^>]*?(?:\/>|>(?<cells>[\s\S]*?)<\/row>)/gu;
const cellElement =
  /<c\b(?<attributes>[^>]*?)(?:\/>|>(?<inner>[\s\S]*?)<\/c>)/gu;
const cellPlace = /\br="(?<column>[A-Z]+)\d+"/u;
const cellKind = /\bt="(?<kind>[^"]+)"/u;
const cellValue = /<v>(?<value>[^<]*)<\/v>/u;

/** A cell's words, with the runs of words written in more than one style joined as they are. */
const runs = (xml: string): string =>
  [...xml.matchAll(textRun)]
    .map((found) => unescaped(found.groups?.text ?? ""))
    .join("");

/** One cell's text: a shared word, words written in the cell, or a number as written. */
const cellText = (
  attributes: string,
  inner: string,
  shared: string[]
): string => {
  const kind = cellKind.exec(attributes)?.groups?.kind;
  const value = cellValue.exec(inner)?.groups?.value ?? "";
  if (kind === "s") {
    return shared[Number(value)] ?? "";
  }
  return kind === "inlineStr" ? runs(inner) : unescaped(value);
};

/**
 * The first sheet of an Excel workbook as rows of cells, as text: a staff
 * list, say. Words come from the workbook's shared words, numbers as
 * written; an empty cell is an empty string. A workbook larger than
 * `xlsxMost` is refused.
 */
export const xlsxRows = async (bytes: ArrayBuffer): Promise<string[][]> => {
  if (bytes.byteLength > xlsxMost.bytes) {
    throw new XlsxError("large");
  }
  const workbook = new Uint8Array(bytes);
  const sheetPart = await firstSheetPath(workbook);
  const { [sheetPart]: sheet, [wordsPart]: words = "" } = await partsOf(
    workbook,
    [sheetPart, wordsPart]
  );
  if (sheet === undefined) {
    throw new XlsxError();
  }
  const shared = [...words.matchAll(sharedWord)].map((found) =>
    runs(found.groups?.word ?? "")
  );
  const rows: string[][] = [];
  let filled = 0;
  for (const row of sheet.matchAll(rowElement)) {
    const cells: string[] = [];
    for (const cell of (row.groups?.cells ?? "").matchAll(cellElement)) {
      const attributes = cell.groups?.attributes ?? "";
      const at = cellPlace.exec(attributes)?.groups?.column;
      const text = cellText(attributes, cell.groups?.inner ?? "", shared);
      const index = at === undefined ? cells.length : columnOf(at);
      while (cells.length < index) {
        cells.push("");
      }
      cells[index] = text.trim();
    }
    rows.push(cells);
    if (cells.some((each) => each !== "")) {
      filled += 1;
      if (filled > xlsxMost.rows) {
        throw new XlsxError("large");
      }
    }
  }
  return rows;
};
