import { parseMarkdown } from "@grasp-os/ui/components/markdown";
import {
  AlignmentType,
  BorderStyle,
  Document,
  ExternalHyperlink,
  Footer,
  HeadingLevel,
  LevelFormat,
  Packer,
  PageNumber,
  Paragraph,
  ShadingType,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from "docx";
import type { ILevelsOptions, IParagraphOptions } from "docx";

import type { MarkdownNode } from "../markdown-words.ts";
import { plainWordsOf } from "../markdown-words.ts";
import { clean, definitionsOf, runsOf } from "./markdown-runs.ts";
import type { Definitions, Run } from "./markdown-runs.ts";

// A Word file of a document an agent wrote: its headings are Word's own, so
// its contents list and its outline work, its lists count by themselves,
// its tables repeat their head on a next page, and it says its language,
// for the spelling check. It holds no macro, field that loads or picture.

type Of<Type extends MarkdownNode["type"]> = Extract<
  MarkdownNode,
  { type: Type }
>;

const headings = [
  HeadingLevel.HEADING_1,
  HeadingLevel.HEADING_2,
  HeadingLevel.HEADING_3,
  HeadingLevel.HEADING_4,
  HeadingLevel.HEADING_5,
  HeadingLevel.HEADING_6,
] as const;

const ink = "1A1A1A";
const line = "C9C9C5";
const ground = "F4F4F2";
const mono = "Consolas";
/** The width of the text on an A4 page with Word's margins, in twentieths of a point. */
const pageWidth = 9026;
/** How far in each level of a list stands, in the same. */
const step = 360;
const deepest = 8;

const textRun = ({ text, bold, italic, strike, code, link }: Run): TextRun =>
  text === "\n"
    ? new TextRun({ break: 1 })
    : new TextRun({
        text,
        ...(bold === true ? { bold } : {}),
        ...(italic === true ? { italics: true } : {}),
        ...(strike === true ? { strike } : {}),
        ...(code === true
          ? {
              font: mono,
              shading: { type: ShadingType.CLEAR, fill: ground },
            }
          : {}),
        ...(link === undefined ? {} : { style: "Hyperlink" }),
      });

const wordsOf = (runs: readonly Run[]): (ExternalHyperlink | TextRun)[] =>
  runs.map((run) =>
    run.link === undefined
      ? textRun(run)
      : new ExternalHyperlink({ link: run.link, children: [textRun(run)] })
  );

/** How deep a block stands in lists and quotes, and what the first line of it starts with. */
interface Place {
  depth: number;
  quoted: boolean;
  item?: { reference: string; instance: number } | undefined;
}

/** The box of a task in a list, done or not. */
const checkOf = (done: boolean): Run => ({ text: done ? "☑ " : "☐ " });

/** Where a paragraph stands: in a list by its mark, or under one, or in a quote. */
const standing = ({ depth, quoted, item }: Place): IParagraphOptions => {
  const border: IParagraphOptions = quoted
    ? {
        border: {
          left: { style: BorderStyle.SINGLE, size: 12, space: 8, color: line },
        },
      }
    : {};
  if (item !== undefined) {
    return {
      ...border,
      numbering: { ...item, level: Math.min(depth - 1, deepest) },
      spacing: { after: 60 },
    };
  }
  const steps = depth + (quoted ? 1 : 0);
  return steps > 0 ? { ...border, indent: { left: step * steps } } : border;
};

const paragraph = (
  runs: readonly Run[],
  place: Place,
  more: IParagraphOptions = {}
): Paragraph =>
  new Paragraph({ children: wordsOf(runs), ...standing(place), ...more });

class Writer {
  readonly #definitions: Definitions;
  /** The numbers lists start at: each has a numbering of its own in the file. */
  readonly starts = new Set<number>();
  #lists = 0;

  constructor(definitions: Definitions) {
    this.#definitions = definitions;
  }

  blocks(nodes: readonly MarkdownNode[], place: Place): (Paragraph | Table)[] {
    return nodes.flatMap((node, at) =>
      // Only an item's first line has its mark.
      this.#block(node, at === 0 ? place : { ...place, item: undefined })
    );
  }

  #block(node: MarkdownNode, place: Place): (Paragraph | Table)[] {
    if (node.type === "heading") {
      const heading = headings[node.depth - 1] ?? HeadingLevel.HEADING_6;
      return [
        paragraph(runsOf(node, this.#definitions), place, {
          heading,
          keepNext: true,
        }),
      ];
    }
    if (node.type === "list") {
      return this.#list(node, place);
    }
    if (node.type === "blockquote") {
      return this.blocks(node.children, { ...place, quoted: true });
    }
    if (node.type === "table") {
      // A table on its own would touch what stands under it.
      return [this.#table(node), new Paragraph({ spacing: { after: 60 } })];
    }
    if (node.type === "code" || node.type === "math") {
      const lines = clean(node.value).split("\n");
      return [
        new Paragraph({
          children: lines.map(
            (text, at) =>
              new TextRun({
                text,
                font: mono,
                size: 18,
                ...(at === 0 ? {} : { break: 1 }),
              })
          ),
          shading: { type: ShadingType.CLEAR, fill: ground },
          ...(place.depth > 0 ? { indent: { left: step * place.depth } } : {}),
        }),
      ];
    }
    if (node.type === "thematicBreak") {
      return [
        new Paragraph({
          border: {
            bottom: {
              style: BorderStyle.SINGLE,
              size: 6,
              space: 1,
              color: line,
            },
          },
        }),
      ];
    }
    if (node.type === "footnoteDefinition") {
      const [first, ...others] = this.blocks(node.children, place);
      const label = new Paragraph({
        children: [
          new TextRun({ text: `[${clean(node.label ?? node.identifier)}]` }),
        ],
        keepNext: true,
      });
      return first === undefined ? [] : [label, first, ...others];
    }
    if (node.type === "definition") {
      return [];
    }
    const runs = runsOf(node, this.#definitions);
    return runs.length === 0 && place.item === undefined
      ? []
      : [paragraph(runs, place)];
  }

  #list(
    { ordered, start, children }: Of<"list">,
    place: Place
  ): (Paragraph | Table)[] {
    this.#lists += 1;
    const from = start ?? 1;
    if (ordered === true) {
      this.starts.add(from);
    }
    const item = {
      reference: ordered === true ? `from-${from}` : "bullets",
      instance: this.#lists,
    };
    const depth = place.depth + 1;
    return children.flatMap(({ children: blocks, checked }) => {
      const mark = typeof checked === "boolean" ? [checkOf(checked)] : [];
      const [first, ...others] = blocks;
      return first === undefined ||
        (first.type !== "paragraph" && first.type !== "heading")
        ? [
            paragraph(mark, { ...place, depth, item }),
            ...this.blocks(blocks, { ...place, depth }),
          ]
        : [
            paragraph([...mark, ...runsOf(first, this.#definitions)], {
              ...place,
              depth,
              // A task's box is its mark.
              item: mark.length > 0 ? undefined : item,
            }),
            ...this.blocks(others, { ...place, depth }),
          ];
    });
  }

  #table({ align, children: rows }: Of<"table">): Table {
    const columns = Math.max(1, ...rows.map(({ children }) => children.length));
    const lengths = Array.from({ length: columns }, (_, column) =>
      Math.min(
        60,
        Math.max(
          6,
          ...rows.map(({ children }) => {
            const cell = children[column];
            return cell === undefined ? 0 : plainWordsOf(cell).length;
          })
        )
      )
    );
    let all = 0;
    for (const length of lengths) {
      all += length;
    }
    const widths = lengths.map((length) =>
      Math.floor((length / all) * pageWidth)
    );
    const none = { style: BorderStyle.NONE, size: 0, color: "auto" };
    const edge = { style: BorderStyle.SINGLE, size: 4, color: line };
    return new Table({
      width: { size: pageWidth, type: WidthType.DXA },
      columnWidths: widths,
      borders: {
        top: edge,
        bottom: edge,
        left: none,
        right: none,
        insideHorizontal: edge,
        insideVertical: none,
      },
      rows: rows.map(
        ({ children: cells }, row) =>
          new TableRow({
            cantSplit: true,
            tableHeader: row === 0,
            children: widths.map((width, column) => {
              const cell = cells[column];
              const side = align?.[column];
              return new TableCell({
                width: { size: width, type: WidthType.DXA },
                margins: { top: 60, bottom: 60, left: 80, right: 80 },
                ...(row === 0
                  ? { shading: { type: ShadingType.CLEAR, fill: ground } }
                  : {}),
                children: [
                  new Paragraph({
                    spacing: { after: 0 },
                    ...(side === "right" || side === "center"
                      ? {
                          alignment:
                            AlignmentType[
                              side === "right" ? "RIGHT" : "CENTER"
                            ],
                        }
                      : {}),
                    children: wordsOf(
                      (cell === undefined
                        ? []
                        : runsOf(cell, this.#definitions)
                      ).map((run) => (row === 0 ? { ...run, bold: true } : run))
                    ),
                  }),
                ],
              });
            }),
          })
      ),
    });
  }
}

const levelsOf = (
  at: (level: number) => Pick<ILevelsOptions, "format" | "start" | "text">
): ILevelsOptions[] =>
  Array.from({ length: deepest + 1 }, (_, level) => ({
    level,
    alignment: AlignmentType.LEFT,
    style: {
      paragraph: { indent: { left: step * (level + 1), hanging: step } },
    },
    ...at(level),
  }));

const bullets = ["•", "◦", "▪"] as const;

/** The regions Word's spelling check knows the languages Grasp writes most by. */
const regions: Readonly<Record<string, string>> = {
  de: "de-DE",
  en: "en-GB",
  es: "es-ES",
  fr: "fr-FR",
  nl: "nl-NL",
};

const headingStyle = (size: number, before: number) => ({
  run: { size, bold: true, color: ink, font: "Calibri" },
  paragraph: { spacing: { before, after: 100 } },
});

/** The Word file of `markdown`, titled where `heading` says to put its title over it. */
export const docxOf = async ({
  title,
  heading,
  markdown,
  language,
}: {
  title: string;
  heading: boolean;
  markdown: string;
  language: string;
}): Promise<Blob> => {
  const { children } = parseMarkdown(markdown);
  const writer = new Writer(definitionsOf(children));
  const blocks = writer.blocks(children, { depth: 0, quoted: false });
  return await Packer.toBlob(
    new Document({
      title: clean(title),
      // Whose it is, is for the person to say.
      creator: "",
      lastModifiedBy: "",
      description: "",
      styles: {
        default: {
          document: {
            run: {
              font: "Calibri",
              size: 22,
              color: ink,
              language: { value: regions[language] ?? language },
            },
            paragraph: { spacing: { after: 140, line: 276 } },
          },
          title: headingStyle(44, 0),
          heading1: headingStyle(32, 320),
          heading2: headingStyle(26, 260),
          heading3: headingStyle(23, 200),
          heading4: headingStyle(22, 160),
          heading5: headingStyle(22, 160),
          heading6: headingStyle(22, 160),
        },
      },
      numbering: {
        config: [
          {
            reference: "bullets",
            levels: levelsOf((level) => ({
              format: LevelFormat.BULLET,
              text: bullets[level % bullets.length] ?? "•",
            })),
          },
          ...[...writer.starts].map((from) => ({
            reference: `from-${from}`,
            levels: levelsOf((level) => ({
              format:
                level % 2 === 0
                  ? LevelFormat.DECIMAL
                  : LevelFormat.LOWER_LETTER,
              text: `%${level + 1}.`,
              start: from,
            })),
          })),
        ],
      },
      sections: [
        {
          // A4, as Word sets it.
          properties: { page: { size: { width: 11_906, height: 16_838 } } },
          // A letter has no number under it.
          ...(heading
            ? {
                footers: {
                  default: new Footer({
                    children: [
                      new Paragraph({
                        alignment: AlignmentType.CENTER,
                        children: [
                          new TextRun({
                            children: [PageNumber.CURRENT],
                            color: "767672",
                            size: 18,
                          }),
                        ],
                      }),
                    ],
                  }),
                },
              }
            : {}),
          children: [
            ...(heading
              ? [
                  new Paragraph({
                    heading: HeadingLevel.TITLE,
                    children: [new TextRun({ text: clean(title) })],
                  }),
                ]
              : []),
            ...blocks,
          ],
        },
      ],
    })
  );
};
