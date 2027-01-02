import type { ChatSheet } from "@grasp-os/shared/chat-task";
import {
  cellName,
  columnLetters,
  isSheetError,
} from "@grasp-os/shared/sheet-formulas";
import type { SheetValue } from "@grasp-os/shared/sheet-formulas";
import { calculateSheet } from "@grasp-os/shared/sheets";
import type { SheetColumn, SheetTab } from "@grasp-os/shared/sheets";
import { strToU8, zipSync } from "fflate";

import { cellText } from "./sheet-text.ts";

// An Excel file of a spreadsheet an agent wrote (ECMA-376 part 1): its
// cells, formulas with what they come to already in them, so a preview
// that works nothing out shows the figures too, and how each column reads.
// Written here, as the packages that write one keep no results or are many
// times its size. It holds no macro, link, query or anything else that
// reaches out of the file, and a text is written as a text cell, whatever
// it begins with.

/** Characters XML 1.0 can't hold, half a character among them. */
const notInXml =
  // oxlint-disable-next-line no-control-regex -- these are what is taken out
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/gu;

const entities: Readonly<Record<string, string>> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
};

const xml = (text: string): string =>
  text
    .replaceAll(notInXml, "")
    .replaceAll(/[&<>"]/gu, (mark) => entities[mark] ?? "");

/** A cell's text: what Excel would read as a character's number stays as written. */
const cellXml = (text: string): string =>
  xml(text.replaceAll(/_(?=x[\dA-Fa-f]{4}_)/gu, "_x005F_"));

const head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const main = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const relations =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const packaged = "http://schemas.openxmlformats.org/package/2006";
const types = "application/vnd.openxmlformats-officedocument.spreadsheetml";

/** How a cell stands: its column's own number format, and whether it is a column's name or a total. */
type Look = "cell" | "head" | "total";

/** The styles the file uses, each once, by what its cells ask for. */
class Styles {
  readonly #formats: string[] = [];
  readonly #cells: string[] = [];

  /** The number of the style for a cell in `look` with number format `format`. */
  of(look: Look, format: string, wraps: boolean, end: boolean): number {
    let at = 0;
    if (format !== "") {
      at = this.#formats.indexOf(format);
      if (at === -1) {
        at = this.#formats.push(format) - 1;
      }
      at += 164;
    }
    const look3 = { cell: 0, head: 1, total: 2 }[look];
    const cell = `<xf numFmtId="${at}" fontId="${look === "cell" ? 0 : 1}" fillId="${look === "head" ? 2 : 0}" borderId="${look3}" xfId="0" applyNumberFormat="1" applyFont="1" applyFill="1" applyBorder="1" applyAlignment="1"><alignment vertical="top"${end ? ' horizontal="right"' : ""}${wraps ? ' wrapText="1"' : ""}/></xf>`;
    const known = this.#cells.indexOf(cell);
    return (known === -1 ? this.#cells.push(cell) - 1 : known) + 1;
  }

  xml(): string {
    const line = '<color rgb="FFB8B8B8"/>';
    const none = "<left/><right/>";
    return `${head}<styleSheet xmlns="${main}">${
      this.#formats.length === 0
        ? ""
        : `<numFmts count="${this.#formats.length}">${this.#formats
            .map(
              (format, at) =>
                `<numFmt numFmtId="${164 + at}" formatCode="${xml(format)}"/>`
            )
            .join("")}</numFmts>`
    }<fonts count="2"><font><sz val="11"/><name val="Calibri"/><family val="2"/></font><font><b/><sz val="11"/><name val="Calibri"/><family val="2"/></font></fonts><fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FFF1F1EF"/><bgColor indexed="64"/></patternFill></fill></fills><borders count="3"><border>${none}<top/><bottom/><diagonal/></border><border>${none}<top/><bottom style="thin">${line}</bottom><diagonal/></border><border>${none}<top style="thin">${line}</top><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${this.#cells.length + 1}"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>${this.#cells.join("")}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`;
  }
}

/** The mark of a currency, as the file's own language writes it. */
const markOf = (currency: string, locale: string): string => {
  try {
    return (
      new Intl.NumberFormat(locale, {
        style: "currency",
        currency,
        currencyDisplay: "narrowSymbol",
      })
        .formatToParts(0)
        .find(({ type }) => type === "currency")?.value ?? currency
    );
  } catch {
    return currency;
  }
};

/** The number format of a column, by what its cells hold. */
const formatOf = (
  { type, currency }: SheetColumn,
  values: readonly SheetValue[],
  locale: string
): string => {
  if (type === "money") {
    const mark =
      currency === undefined
        ? ""
        : `"${markOf(currency, locale).replaceAll('"', "")}"\\ `;
    return `${mark}#,##0.00;-${mark}#,##0.00`;
  }
  if (type === "percent") {
    return values.every(
      (value) =>
        typeof value !== "number" ||
        Math.abs(value * 100 - Math.round(value * 100)) < 1e-9
    )
      ? "0%"
      : "0.0%";
  }
  // The day first or the month, a program shows in its own way otherwise.
  return type === "date" ? "yyyy\\-mm\\-dd" : "";
};

/** Whether `value` is of a formula that reads itself. */
const readsItself = (value: SheetValue): boolean =>
  isSheetError(value) && value.error === "#CIRCULAR!";

/** `value` as Excel says it: it knows no error for a formula that reads itself. */
export const inExcel = (value: SheetValue): SheetValue =>
  readsItself(value) ? { error: "#REF!" } : value;

/**
 * The formula the file keeps beside `value`, if any: one that can't be
 * worked out is none there, as Excel would say the file is broken, or ask
 * about it at every opening.
 */
export const keptFormula = (
  value: SheetValue,
  formula: string | undefined
): string | undefined => (readsItself(value) ? undefined : formula);

const valueXml = (
  place: string,
  style: number,
  worked: SheetValue,
  written?: string
): string => {
  const value = inExcel(worked);
  const formula = keptFormula(worked, written);
  const cell = `<c r="${place}" s="${style}"`;
  if (isSheetError(value)) {
    const kept = formula === undefined ? "" : `<f>${xml(formula)}</f>`;
    return `${cell} t="e">${kept}<v>${value.error}</v></c>`;
  }
  if (formula !== undefined) {
    const element = `<f>${xml(formula)}</f>`;
    if (typeof value === "number") {
      return `${cell}>${element}<v>${value}</v></c>`;
    }
    return typeof value === "boolean"
      ? `${cell} t="b">${element}<v>${value ? 1 : 0}</v></c>`
      : `${cell} t="str">${element}<v>${cellXml(value ?? "")}</v></c>`;
  }
  if (value === null) {
    return `${cell}/>`;
  }
  if (typeof value === "number") {
    return `${cell}><v>${value}</v></c>`;
  }
  return typeof value === "boolean"
    ? `${cell} t="b"><v>${value ? 1 : 0}</v></c>`
    : `${cell} t="inlineStr"><is><t xml:space="preserve">${cellXml(value)}</t></is></c>`;
};

/** The widest a column stands, in characters; past it its text wraps. */
const widest = 60;

/** How the cells of each of `columns` stand, by what they hold. */
export const columnLooks = (
  columns: readonly SheetColumn[],
  values: readonly (readonly SheetValue[])[],
  locale: string
): { format: string; wraps: boolean; width: number; end: boolean }[] =>
  columns.map((column, at) => {
    const held = values.map((row) => row[at] ?? null);
    const lengths = held.map((value) => cellText(value, column, locale).length);
    const longest = Math.max(0, ...lengths);
    return {
      format: formatOf(column, held, locale),
      wraps: longest > widest,
      width: Math.min(widest, Math.max(8, column.name.length, longest) + 2),
      end: column.type !== undefined && column.type !== "text",
    };
  });

const tabXml = (
  { columns, total = false }: SheetTab,
  values: readonly (readonly SheetValue[])[],
  formulas: ReadonlyMap<string, string>,
  styles: Styles,
  locale: string
): string => {
  const shown = columnLooks(columns, values, locale);
  const names = columns
    .map((column, at) =>
      valueXml(
        cellName({ row: 0, column: at }),
        styles.of("head", "", false, shown[at]?.end === true),
        column.name
      )
    )
    .join("");
  const rows = values.map((row, rowAt) => {
    const look = total && rowAt === values.length - 1 ? "total" : "cell";
    const cells = shown.map(({ format, wraps }, column) => {
      const place = cellName({ row: rowAt + 1, column });
      return valueXml(
        place,
        styles.of(look, format, wraps, false),
        row[column] ?? null,
        formulas.get(place)
      );
    });
    return `<row r="${rowAt + 2}">${cells.join("")}</row>`;
  });
  return `${head}<worksheet xmlns="${main}"><sheetPr><pageSetUpPr fitToPage="1"/></sheetPr><dimension ref="A1:${columnLetters(columns.length - 1)}${values.length + 1}"/><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="15"/><cols>${shown
    .map(
      ({ width }, at) =>
        `<col min="${at + 1}" max="${at + 1}" width="${width}" customWidth="1"/>`
    )
    .join(
      ""
    )}</cols><sheetData><row r="1">${names}</row>${rows.join("")}</sheetData><pageSetup paperSize="9" orientation="landscape" fitToWidth="1" fitToHeight="0"/></worksheet>`;
};

/** The Excel file of `sheet`, its numbers shown as `locale` writes them where the file says how. */
export const xlsxOf = (
  { title, tabs }: ChatSheet,
  locale: string
): Uint8Array<ArrayBuffer> => {
  const { values, formulas } = calculateSheet(tabs);
  const styles = new Styles();
  const sheets = tabs.map((tab, at) =>
    tabXml(tab, values[at] ?? [], formulas[at] ?? new Map(), styles, locale)
  );
  const files: Record<string, string> = {
    "[Content_Types].xml": `${head}<Types xmlns="${packaged}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${types}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${types}.styles+xml"/><Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>${sheets
      .map(
        (_, at) =>
          `<Override PartName="/xl/worksheets/sheet${at + 1}.xml" ContentType="${types}.worksheet+xml"/>`
      )
      .join("")}</Types>`,
    "_rels/.rels": `${head}<Relationships xmlns="${packaged}/relationships"><Relationship Id="rId1" Type="${relations}/officeDocument" Target="xl/workbook.xml"/><Relationship Id="rId2" Type="${packaged}/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
    "docProps/core.xml": `${head}<cp:coreProperties xmlns:cp="${packaged}/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${xml(title)}</dc:title></cp:coreProperties>`,
    "xl/workbook.xml": `${head}<workbook xmlns="${main}" xmlns:r="${relations}"><sheets>${tabs
      .map(
        ({ name }, at) =>
          `<sheet name="${xml(name)}" sheetId="${at + 1}" r:id="rId${at + 1}"/>`
      )
      .join(
        ""
      )}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
    "xl/_rels/workbook.xml.rels": `${head}<Relationships xmlns="${packaged}/relationships">${tabs
      .map(
        (_, at) =>
          `<Relationship Id="rId${at + 1}" Type="${relations}/worksheet" Target="worksheets/sheet${at + 1}.xml"/>`
      )
      .join(
        ""
      )}<Relationship Id="rId${tabs.length + 1}" Type="${relations}/styles" Target="styles.xml"/></Relationships>`,
    "xl/styles.xml": styles.xml(),
  };
  for (const [at, sheet] of sheets.entries()) {
    files[`xl/worksheets/sheet${at + 1}.xml`] = sheet;
  }
  return zipSync(
    Object.fromEntries(
      Object.entries(files).map(([name, text]) => [name, strToU8(text)])
    )
  );
};
