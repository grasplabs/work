import type { JSONContent } from "@tiptap/core";
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  HeadingLevel,
  HighlightColor,
  LevelFormat,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import type { ParagraphChild } from "docx";

import { documentJsonOf } from "../document-editor/document-json.ts";
import { saveBlob } from "./save-file.ts";

// A document as a Word file (Export › Download Word), written in the page
// with docx and loaded only when chosen (export-menu.tsx imports this
// module when asked). The Markdown is read as the document editor reads
// it (document-json.ts), so what Word shows is what the page shows: its
// title, headings 1 to 4, paragraphs, bold, italic, underlined, struck, code and
// highlighted words and links, bulleted, numbered and check lists (nested
// too), quotes, callouts, collapsible sections (open), code blocks, rules
// and tables. Word's own styles carry the look; no colour of the page's.

/** The numbered lists' definition, a level for each depth. */
const NUMBERS = "grasp-numbers";

/** Twips per indent step: a quarter inch, Word's own. */
const STEP = 360;

/** Each heading level as Word's. */
const headings = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
] as const;

/** A code face Word has everywhere. */
const CODE_FONT = "Consolas";

/** How the blocks being written stand: their list depth, quote depth, and the numbered list they are in. */
interface Context {
  list: number;
  quote: number;
  numbered: number | undefined;
  /** A new numbered list's number, one for each list: each counts from 1. */
  next: { value: number };
}

/** A text node's runs as Word's, its marks as Word's formatting; all bold for a table's head or a section's summary. */
const runsOf = (
  nodes: readonly JSONContent[] | undefined,
  allBold = false
): ParagraphChild[] =>
  (nodes ?? []).flatMap((node): ParagraphChild[] => {
    if (node.type === "hardBreak") {
      return [new TextRun({ break: 1 })];
    }
    if (node.type !== "text" || node.text === undefined) {
      return [];
    }
    const marks = new Set((node.marks ?? []).map(({ type }) => type));
    const code = marks.has("code");
    const run = {
      text: node.text,
      bold: allBold || marks.has("bold"),
      italics: marks.has("italic"),
      ...(marks.has("underline") ? { underline: {} } : {}),
      strike: marks.has("strike"),
      ...(code ? { font: CODE_FONT } : {}),
      ...(marks.has("highlight") ? { highlight: HighlightColor.YELLOW } : {}),
    };
    const link = node.marks?.find(({ type }) => type === "link");
    const href: unknown = link?.attrs?.href;
    if (typeof href === "string" && href !== "") {
      return [
        new ExternalHyperlink({
          link: href,
          children: [new TextRun({ ...run, style: "Hyperlink" })],
        }),
      ];
    }
    return [new TextRun(run)];
  });

/** A paragraph's room on the left, by how deep in quotes it stands. */
const quoted = (context: Context) =>
  context.quote === 0
    ? {}
    : {
        indent: { left: STEP * 2 * context.quote },
        border: {
          left: {
            style: BorderStyle.SINGLE,
            size: 12,
            color: "auto",
            space: 8,
          },
        },
      };

/** A list item's paragraph: its bullet, its number, or its box. */
const itemParagraph = (
  children: ParagraphChild[],
  context: Context,
  kind: "bullet" | "number" | "task",
  checked: boolean
): Paragraph => {
  const level = Math.max(0, context.list - 1);
  if (kind === "number") {
    return new Paragraph({
      children,
      numbering: {
        reference: NUMBERS,
        level,
        instance: context.numbered ?? 0,
      },
    });
  }
  if (kind === "task") {
    return new Paragraph({
      children: [new TextRun({ text: checked ? "☑ " : "☐ " }), ...children],
      indent: { left: STEP * 2 * (level + 1), hanging: STEP },
    });
  }
  return new Paragraph({ children, bullet: { level } });
};

/** A table: its first row the head, bold, each cell's blocks in it. */
const tableOf = (node: JSONContent): Table[] => {
  const rows = (node.content ?? []).map(
    (row) =>
      new TableRow({
        tableHeader: (row.content ?? []).every(
          (cell) => cell.type === "tableHeader"
        ),
        children: (row.content ?? []).map((cell) => {
          const head = cell.type === "tableHeader";
          const inside = (cell.content ?? []).map(
            (block) => new Paragraph({ children: runsOf(block.content, head) })
          );
          return new TableCell({
            children:
              inside.length === 0 ? [new Paragraph({ children: [] })] : inside,
          });
        }),
      })
  );
  return rows.length === 0
    ? []
    : [new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, rows })];
};

/** One block as Word's paragraphs and tables. */
type BlockOf = (node: JSONContent, context: Context) => (Paragraph | Table)[];

/** Every block of `nodes` as Word's paragraphs and tables, each drawn by `block`. */
const eachOf = (
  nodes: readonly JSONContent[] | undefined,
  context: Context,
  block: BlockOf
): (Paragraph | Table)[] =>
  (nodes ?? []).flatMap((node) => block(node, context));

/** One list's items, each item's blocks drawn by `block`. */
const listOf = (
  node: JSONContent,
  context: Context,
  kind: "bullet" | "number" | "task",
  block: BlockOf
): (Paragraph | Table)[] => {
  const numbered = kind === "number" ? context.next.value : context.numbered;
  if (kind === "number") {
    context.next.value += 1;
  }
  const inner: Context = { ...context, list: context.list + 1, numbered };
  return (node.content ?? []).flatMap((item) => {
    const [first, ...rest] = item.content ?? [];
    const checked = item.attrs?.checked === true;
    // An item opens on its first paragraph; else on an empty line, its first block under it.
    if (first?.type === "paragraph") {
      return [
        itemParagraph(runsOf(first.content), inner, kind, checked),
        ...eachOf(rest, inner, block),
      ];
    }
    return [
      itemParagraph([], inner, kind, checked),
      ...eachOf(item.content, inner, block),
    ];
  });
};

/** One block as Word's. */
const blockOf: BlockOf = (node, context) => {
  switch (node.type ?? "") {
    case "heading": {
      const level: unknown = node.attrs?.level;
      const heading =
        headings[
          Math.min(4, Math.max(1, typeof level === "number" ? level : 1)) - 1
        ];
      return [new Paragraph({ heading, children: runsOf(node.content) })];
    }
    case "paragraph": {
      return [
        new Paragraph({ children: runsOf(node.content), ...quoted(context) }),
      ];
    }
    case "bulletList": {
      return listOf(node, context, "bullet", blockOf);
    }
    case "orderedList": {
      return listOf(node, context, "number", blockOf);
    }
    case "taskList": {
      return listOf(node, context, "task", blockOf);
    }
    case "blockquote": {
      return eachOf(
        node.content,
        { ...context, quote: context.quote + 1 },
        blockOf
      );
    }
    case "callout": {
      return eachOf(
        node.content,
        { ...context, quote: context.quote + 1 },
        blockOf
      );
    }
    case "details": {
      const [summary, body] = node.content ?? [];
      return [
        new Paragraph({
          children: runsOf(summary?.content, true),
          ...quoted(context),
        }),
        ...eachOf(body?.content, context, blockOf),
      ];
    }
    case "codeBlock": {
      const code = (node.content ?? []).map(({ text }) => text ?? "").join("");
      return code.split("\n").map(
        (line) =>
          new Paragraph({
            children: [new TextRun({ text: line, font: CODE_FONT })],
            indent: { left: STEP * 2 * (context.quote + 1) },
            spacing: { before: 0, after: 0 },
          })
      );
    }
    case "horizontalRule": {
      return [
        new Paragraph({
          children: [],
          border: {
            bottom: {
              style: BorderStyle.SINGLE,
              size: 6,
              color: "auto",
              space: 1,
            },
          },
        }),
      ];
    }
    case "table": {
      return tableOf(node);
    }
    default: {
      return node.content === undefined
        ? []
        : eachOf(node.content, context, blockOf);
    }
  }
};

/** The numbered lists' levels: 1., then a., then i., and again, each a step further in. */
const numberLevels = Array.from({ length: 9 }, (_, level) => ({
  level,
  format: [
    LevelFormat.DECIMAL,
    LevelFormat.LOWER_LETTER,
    LevelFormat.LOWER_ROMAN,
  ][level % 3],
  text: `%${String(level + 1)}.`,
  alignment: AlignmentType.START,
  style: {
    paragraph: { indent: { left: STEP * 2 * (level + 1), hanging: STEP } },
  },
}));

/**
 * The Word file of a document titled `title`, its body `markdown`: the
 * bytes of a `.docx` (a zip, Word's Open XML).
 */
export const exportMarkdownToDocx = async (
  title: string,
  markdown: string
): Promise<Uint8Array<ArrayBuffer>> => {
  const tree = documentJsonOf(markdown);
  const body = eachOf(
    tree.content,
    { list: 0, quote: 0, numbered: undefined, next: { value: 0 } },
    blockOf
  );
  const document = new Document({
    title,
    creator: "Grasp",
    styles: {
      default: {
        document: { run: { font: "Calibri", size: 22 } },
        title: { run: { font: "Georgia", size: 48 } },
        heading1: { run: { font: "Georgia", size: 36 } },
        heading2: { run: { font: "Georgia", size: 30 } },
      },
    },
    numbering: { config: [{ reference: NUMBERS, levels: numberLevels }] },
    sections: [
      {
        children: [
          ...(title.trim() === ""
            ? []
            : [new Paragraph({ heading: HeadingLevel.TITLE, text: title })]),
          ...body,
        ],
      },
    ],
  });
  return new Uint8Array(await Packer.toArrayBuffer(document));
};

/** A Word file's name for a document titled `title`. */
export const docxNameOf = (title: string): string =>
  `${title.replaceAll(/[\\/:*?"<>|]/gu, " ").trim() || "Document"}.docx`;

/** Saves the document as a Word file. */
export const downloadDocx = async (
  title: string,
  markdown: string
): Promise<void> => {
  const bytes = await exportMarkdownToDocx(title, markdown);
  saveBlob(
    docxNameOf(title),
    new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    })
  );
};
