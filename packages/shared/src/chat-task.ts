import { z } from "zod";

import { cellAt } from "./sheet-formulas.ts";
import { sheetCellSchema, sheetLimits, sheetTabsSchema } from "./sheets.ts";
import { slidesOf } from "./slides.ts";
import type { WebSource } from "./web-sources.ts";
import { webSourceSchema } from "./web-sources.ts";

/** The bounds of the steps a turn shows of its work (`showSteps`). */
export const chatStepsLimits = { steps: 12, textLength: 120 } as const;

/**
 * The steps of work that takes a while, as the agent shows them while it
 * does them (`showSteps`): all of them each time, in order, each with
 * whether it is done, or `waits` for the person's yes.
 */
export const chatStepsSchema = z.strictObject({
  steps: z
    .array(
      z.strictObject({
        text: z.string().trim().min(1).max(chatStepsLimits.textLength),
        done: z.boolean(),
        waits: z.boolean().optional(),
      })
    )
    .max(chatStepsLimits.steps),
});

export type ChatSteps = z.infer<typeof chatStepsSchema>["steps"];

/** The bounds of a document the agent writes in a chat (`writeDocument`). */
export const chatDocumentLimits = {
  titleLength: 120,
  markdownLength: 40_000,
  changedLength: 200,
  slides: 60,
  /** Of one change (`changeDocument`). */
  edits: 40,
  cells: 500,
} as const;

/**
 * What a document's file is: a Word document, a PDF, Markdown, or slides
 * (PowerPoint). The one the person asked for comes first where they save
 * it; the others its kind can be stand beside it.
 */
export const chatTextFormats = [
  "word",
  "pdf",
  "markdown",
  "powerpoint",
] as const;

export type ChatTextFormat = (typeof chatTextFormats)[number];

/** What a spreadsheet's file is. */
export const chatSheetFormats = ["excel", "pdf", "csv"] as const;

export type ChatSheetFormat = (typeof chatSheetFormats)[number];

const title = z.string().trim().min(1).max(chatDocumentLimits.titleLength);
const changed = z
  .string()
  .trim()
  .min(1)
  .max(chatDocumentLimits.changedLength)
  .describe("What is different from the version before, in a few words");
const language = z
  .string()
  .regex(/^[a-z]{2,3}(?:-[A-Z]{2})?$/u)
  .describe("The language it is written in, as in nl or en-GB");

/**
 * A document the agent wrote for the person to keep or pass on
 * (`writeDocument`): a title, and the whole of it in Markdown; slides
 * (slides.ts) where its format is PowerPoint's.
 */
export const chatDocumentSchema = z
  .strictObject({
    title,
    // Before its words, as the model writes them in this order: what they
    // become is known while they come.
    format: z.enum(chatTextFormats).optional(),
    markdown: z.string().trim().min(1).max(chatDocumentLimits.markdownLength),
    language: language.optional(),
    changed: changed.optional(),
  })
  .refine(
    ({ format, markdown }) =>
      format !== "powerpoint" ||
      slidesOf(markdown).length <= chatDocumentLimits.slides,
    { error: `More than ${chatDocumentLimits.slides} slides` }
  );

export type ChatDocument = z.infer<typeof chatDocumentSchema>;

/** A spreadsheet the agent wrote for the person (`writeSheet`): a title, and its tabs (sheets.ts). */
export const chatSheetSchema = z.strictObject({
  title,
  tabs: sheetTabsSchema,
  format: z.enum(chatSheetFormats).optional(),
  language: language.optional(),
  changed: changed.optional(),
});

export type ChatSheet = z.infer<typeof chatSheetSchema>;

/** Either, as a change of it leaves it whole. */
export const chatWorkSchema = z.union([chatDocumentSchema, chatSheetSchema]);

export type ChatWork = z.infer<typeof chatWorkSchema>;

/** Whether `work` is a spreadsheet. */
export const isChatSheet = <Work extends object>(
  work: Work
): work is Extract<Work, { tabs: unknown }> => "tabs" in work;

/**
 * A change to what the agent wrote earlier in the chat (`changeDocument`):
 * words found and replaced in a document or slides, or cells of a
 * spreadsheet. All else stays as it is, letter for letter.
 */
export const chatChangeSchema = z
  .strictObject({
    title: title.describe("The title it was written under"),
    changed,
    edits: z
      .array(
        z.strictObject({
          find: z
            .string()
            .min(1)
            .max(chatDocumentLimits.markdownLength)
            .describe("The words as they stand in its Markdown, found once"),
          replace: z.string().max(chatDocumentLimits.markdownLength),
        })
      )
      .min(1)
      .max(chatDocumentLimits.edits)
      .optional()
      .describe("For a document or slides"),
    cells: z
      .array(
        z.strictObject({
          tab: z.string().optional().describe("Left out for the first tab"),
          cell: z.string().refine((name) => cellAt(name) !== undefined, {
            error: "Name one cell, as in B7",
          }),
          value: sheetCellSchema,
        })
      )
      .min(1)
      .max(chatDocumentLimits.cells)
      .optional()
      .describe("For a spreadsheet; past its last row adds rows"),
  })
  .refine(
    ({ edits, cells }) => (edits === undefined) !== (cells === undefined),
    { error: "Give edits or cells, one of the two" }
  );

export type ChatChange = z.infer<typeof chatChangeSchema>;

/** Thrown where a change can't be made, in words for the agent. */
export class ChatChangeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ChatChangeError";
  }
}

/** How often `text` holds `words`, each found past the one before, up to two. */
const foundIn = (text: string, words: string): number => {
  const first = text.indexOf(words);
  if (first === -1) {
    return 0;
  }
  return text.includes(words, first + 1) ? 2 : 1;
};

const withEdits = (
  document: ChatDocument,
  edits: NonNullable<ChatChange["edits"]>
): ChatDocument => {
  let { markdown } = document;
  for (const [index, { find, replace }] of edits.entries()) {
    const found = foundIn(markdown, find);
    if (found !== 1) {
      throw new ChatChangeError(
        `Edit ${index + 1}: its \`find\` stands ${found === 0 ? "nowhere" : "more than once"} in the document${index === 0 ? "" : " as the edits before it leave it"}. ${found === 0 ? "Copy the words exactly, or read it with readDocument." : "Take more of the words around it."}`
      );
    }
    const at = markdown.indexOf(find);
    markdown =
      markdown.slice(0, at) + replace + markdown.slice(at + find.length);
  }
  return { ...document, markdown };
};

const withCells = (
  sheet: ChatSheet,
  cells: NonNullable<ChatChange["cells"]>
): ChatSheet => {
  const tabs = sheet.tabs.map((tab) => ({
    ...tab,
    columns: tab.columns.map((column) => ({ ...column })),
    rows: tab.rows.map((row) => [...row]),
  }));
  for (const { tab: name, cell, value } of cells) {
    const tab =
      name === undefined
        ? tabs[0]
        : tabs.find((each) => each.name.toLowerCase() === name.toLowerCase());
    const at = cellAt(cell);
    if (tab === undefined || at === undefined) {
      throw new ChatChangeError(
        `There is no tab "${name ?? ""}": it has ${tabs.map((each) => `"${each.name}"`).join(", ")}.`
      );
    }
    const column = tab.columns[at.column];
    if (column === undefined || at.row > sheetLimits.rows) {
      throw new ChatChangeError(
        `${cell} is outside "${tab.name}": to add a column, write the spreadsheet again with writeSheet.`
      );
    }
    if (at.row === 0) {
      if (typeof value !== "string") {
        throw new ChatChangeError(`${cell} is a column's name: give it text.`);
      }
      column.name = value;
    } else {
      while (tab.rows.length < at.row) {
        tab.rows.push([]);
      }
      const row = tab.rows[at.row - 1] ?? [];
      while (row.length < at.column) {
        row.push(null);
      }
      row[at.column] = value;
    }
  }
  return { ...sheet, tabs };
};

/**
 * `work` with `change` made to it, and nothing else changed: throws
 * {@link ChatChangeError} where it doesn't fit, or leaves something that
 * is no document.
 */
export const changedWork = (work: ChatWork, change: ChatChange): ChatWork => {
  const { edits, cells, changed: what } = change;
  if (isChatSheet(work) !== (cells !== undefined)) {
    throw new ChatChangeError(
      isChatSheet(work)
        ? "It is a spreadsheet: change it with `cells`."
        : "It is a document: change it with `edits`."
    );
  }
  const next = isChatSheet(work)
    ? withCells(work, cells ?? [])
    : withEdits(work, edits ?? []);
  const parsed = chatWorkSchema.safeParse({ ...next, changed: what });
  if (!parsed.success) {
    throw new ChatChangeError(z.prettifyError(parsed.error));
  }
  return parsed.data;
};

/**
 * Which writing of its title a call was (1 for the first in the chat), the
 * web pages it cites by their short IDs, whenever the chat found them, and,
 * for a change, the whole of what it left: as its result says it.
 */
export const chatWorkWrittenSchema = z.strictObject({
  version: z.int().positive(),
  work: chatWorkSchema.optional(),
  cited: z.array(webSourceSchema).optional(),
});

export type ChatWorkWritten = z.infer<typeof chatWorkWrittenSchema>;

/** What the agent wrote as the chat shows it: data, never commands. */
export type ChatDocumentWritten = ChatWork & {
  /** The call that wrote it: each revision is a call of its own. */
  callId: string;
  /** Known once the call's result is, as is what it cites. */
  version?: number;
  cited?: WebSource[];
};
