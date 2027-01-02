import type { Context } from "@earendil-works/chord/context";
import type { JsonRepresentation } from "@earendil-works/chord/json";
import { defineTool } from "@earendil-works/pi-durable";
import type {
  Cursor,
  EntryRecord,
  Page,
  ToolRegistration,
} from "@earendil-works/pi-durable";
import { unsafe } from "@earendil-works/pi-schema";
import {
  changedWork,
  ChatChangeError,
  chatChangeSchema,
  chatDocumentSchema,
  chatSheetSchema,
  chatWorkSchema,
  chatWorkWrittenSchema,
  isChatSheet,
} from "@grasp-os/shared/chat-task";
import type {
  ChatChange,
  ChatDocument,
  ChatSheet,
  ChatWork,
  ChatWorkWritten,
} from "@grasp-os/shared/chat-task";
import { lazy } from "@grasp-os/shared/lazy";
import {
  cellName,
  dateOfDays,
  formulaFunctions,
  isSheetError,
} from "@grasp-os/shared/sheet-formulas";
import type { SheetValue } from "@grasp-os/shared/sheet-formulas";
import { calculateSheet, SheetTooHeavyError } from "@grasp-os/shared/sheets";
import { slidesOf } from "@grasp-os/shared/slides";
import { webSourceSchema } from "@grasp-os/shared/web-sources";
import type { WebSource } from "@grasp-os/shared/web-sources";
import { z } from "zod";

import { resultLimits } from "./code-mode.ts";
import {
  changeDocumentName,
  readDocumentName,
  withheldKind,
  writeDocumentName,
  writeSheetName,
} from "./messages.ts";
import { jsonSchemaOf, taken } from "./task.ts";

// What the agent writes for its person to keep or pass on: a document,
// slides or a spreadsheet, shown as a card they open in full and
// save as a file (Word, PDF, PowerPoint, Excel). The call itself is the
// document, and a change's result is what it left: neither is kept anywhere
// but in the chat, so what erases the chat takes them with it, and the file
// is made in the person's own browser as they save it. No file is made or
// kept here, none holds a program, and nothing is shared or sent by it.
//
// The ways it can fail, each held to in chat-documents.test.ts: a change
// that alters what it wasn't asked to; a change of another chat's document;
// a change that brings back what the chat may no longer read; a sheet whose
// totals are wrong or hold the chat's object up; words someone else wrote
// that become a formula.

const documentParameters = lazy(() =>
  unsafe<ChatDocument>(jsonSchemaOf(chatDocumentSchema))
);
const sheetParameters = lazy(() =>
  unsafe<ChatSheet>(jsonSchemaOf(chatSheetSchema))
);
const changeParameters = lazy(() =>
  unsafe<ChatChange>(jsonSchemaOf(chatChangeSchema))
);

const readSchema = z.strictObject({
  title: z.string().trim().min(1),
  from: z
    .int()
    .nonnegative()
    .optional()
    .describe("Where to go on, as `next` said"),
});
const readParameters = lazy(() =>
  unsafe<z.infer<typeof readSchema>>(jsonSchemaOf(readSchema))
);

/** Reads the chat's own log, newest first, from `cursor` on. */
export type ReadLog = (
  cursor: Cursor | undefined,
  context: Context
) => Promise<Page<EntryRecord, Cursor>>;

/** What the chat last wrote under a title. */
interface Earlier {
  version: number;
  /** None where the chat may no longer read it. */
  work: ChatWork | undefined;
}

/**
 * How many pages of the log are read back for a title: thousands of
 * messages. One written before that is written anew.
 */
const pagesBack = 60;

const sameTitle = (one: string, two: string): boolean =>
  one.trim().toLowerCase() === two.trim().toLowerCase();

/**
 * What the newest call in `entry` whose result is among `results` wrote
 * under `title`; the results of one response's calls alone, as some
 * providers give the calls of every response the same IDs.
 */
const writtenIn = (
  entry: EntryRecord,
  results: ReadonlyMap<string, ChatWorkWritten>,
  title: string
): { version: number; work: ChatWork } | undefined => {
  const [message] = entry.model ?? [];
  if (message?.role !== "assistant") {
    return undefined;
  }
  for (const part of message.content.toReversed()) {
    const result = part.type === "toolCall" ? results.get(part.id) : undefined;
    if (part.type === "toolCall" && result !== undefined) {
      const work = result.work ?? chatWorkSchema.safeParse(part.arguments).data;
      if (work !== undefined && sameTitle(work.title, title)) {
        return { version: result.version, work };
      }
    }
  }
  return undefined;
};

/**
 * What the chat last wrote under `title`, from its log. The log keeps what
 * the model may no longer read (chat-agent.ts `withhold`), and what was
 * written before a withholding may say it: such a document counts, and is
 * never read or changed again.
 */
const earlier = async (
  readLog: ReadLog,
  title: string,
  context: Context
): Promise<Earlier | undefined> => {
  let results = new Map<string, ChatWorkWritten>();
  let withheld = false;
  let cursor: Cursor | undefined;
  for (let page = 0; page < pagesBack; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- newest first, until found
    const { items, next } = await readLog(cursor, context);
    for (const entry of items) {
      withheld ||= entry.kind === withheldKind;
      const [message] = entry.model ?? [];
      if (message?.role === "toolResult" && !message.isError) {
        const wrote = chatWorkWrittenSchema.safeParse(message.details);
        if (wrote.success) {
          results.set(message.toolCallId, wrote.data);
        }
      } else if (message?.role === "assistant") {
        const found = writtenIn(entry, results, title);
        if (found !== undefined) {
          return {
            version: found.version,
            work: withheld ? undefined : found.work,
          };
        }
        results = new Map();
      }
    }
    if (next === undefined) {
      return undefined;
    }
    cursor = next;
  }
  return undefined;
};

const foundSchema = z.object({ webSources: z.array(webSourceSchema) });

/**
 * The web pages `work` cites by the short IDs the chat's searches gave them
 * ("w1"), from its log: they may be of an answer long before, which the
 * page hasn't loaded. No ID is given twice in a chat (web.ts).
 */
const citedIn = async (
  readLog: ReadLog,
  work: ChatWork,
  context: Context
): Promise<WebSource[]> => {
  const sought = new Set(
    isChatSheet(work) ? [] : work.markdown.match(/\bw[1-9]\d*\b/gu)
  );
  const cited: WebSource[] = [];
  let cursor: Cursor | undefined;
  for (let page = 0; page < pagesBack && sought.size > 0; page += 1) {
    // oxlint-disable-next-line no-await-in-loop -- newest first, until found
    const { items, next } = await readLog(cursor, context);
    for (const message of items.flatMap(({ model }) => model ?? [])) {
      const found =
        message.role === "toolResult" &&
        !message.isError &&
        (message.toolName === "webSearch" || message.toolName === "openPage")
          ? foundSchema.safeParse(message.details).data
          : undefined;
      for (const source of found?.webSources ?? []) {
        if (source.id !== undefined && sought.delete(source.id)) {
          cited.push(source);
        }
      }
    }
    if (next === undefined) {
      break;
    }
    cursor = next;
  }
  return cited;
};

/** What was written under `title`, to change or read; throws, in words for the agent, where it can't be. */
const toWorkOn = async (
  readLog: ReadLog,
  title: string,
  context: Context
): Promise<{ version: number; work: ChatWork }> => {
  const found = await earlier(readLog, title, context);
  if (found === undefined) {
    throw new Error(
      `You wrote nothing titled ${JSON.stringify(title)} in this chat. Name it as you wrote it. What the person sent you is no document of yours: write yours from it.`
    );
  }
  const { version, work } = found;
  if (work === undefined) {
    throw new Error(
      "This chat may no longer read all that document was written from, so it can't be read or changed. Write it anew, under the same title, from what you can read now."
    );
  }
  return { version, work };
};

/** How many results and problems of a sheet its result says. */
const saidMost = 40;

/** How much of a text a formula made its result says. */
const textSaid = 200;

const valueSaid = (value: SheetValue): string => {
  if (isSheetError(value)) {
    return value.error;
  }
  return typeof value === "number"
    ? String(Number(value.toPrecision(12)))
    : JSON.stringify(
        typeof value === "string" ? value.slice(0, textSaid) : value
      );
};

const others = (count: number): string[] =>
  count > saidMost ? [`and ${count - saidMost} more`] : [];

/** What a sheet's formulas come to, and what is off about it: so what the agent says of it is what it holds. */
const sheetSaid = (sheet: ChatSheet): string[] => {
  const { values, formulas, problems } = calculateSheet(sheet.tabs);
  const results = sheet.tabs.flatMap(({ name, columns, rows }, tab) =>
    rows.flatMap((_, row) =>
      columns.flatMap(({ type }, column) => {
        const cell = cellName({ row: row + 1, column });
        const value = values[tab]?.[row]?.[column] ?? null;
        if (formulas[tab]?.has(cell) !== true) {
          return [];
        }
        const date =
          type === "date" && typeof value === "number"
            ? dateOfDays(value)?.toISOString().slice(0, 10)
            : undefined;
        return [`${name}!${cell} = ${date ?? valueSaid(value)}`];
      })
    )
  );
  return [
    ...(results.length === 0
      ? []
      : [
          `Its formulas come to: ${[
            // The last ones are the totals.
            ...others(results.length),
            ...results.slice(-saidMost),
          ].join("; ")}.`,
        ]),
    ...(problems.length === 0
      ? []
      : [
          `Mend these with ${changeDocumentName} before you answer, unless meant so: ${[
            ...problems
              .slice(0, saidMost)
              .map(({ tab, cell, problem }) => `${tab}!${cell} ${problem}`),
            ...others(problems.length),
          ].join("; ")}.`,
        ]),
  ];
};

/** The result of writing `work`: `whole` for a change, whose call doesn't hold it. */
const wrote = (
  work: ChatWork,
  { version, cited }: { version: number; cited: WebSource[] },
  whole: boolean
) => {
  const details: JsonRepresentation<ChatWorkWritten> = {
    version,
    ...(whole ? { work } : {}),
    ...(cited.length === 0 ? {} : { cited }),
  };
  let holds: string[] = [];
  try {
    if (isChatSheet(work)) {
      holds = sheetSaid(work);
    } else if (work.format === "powerpoint") {
      holds = [`It has ${slidesOf(work.markdown).length} slides.`];
    }
  } catch (error) {
    if (error instanceof SheetTooHeavyError) {
      throw new TypeError(error.message, { cause: error });
    }
    throw error;
  }
  return {
    output: [
      {
        type: "text" as const,
        text: [
          `Written: version ${version}. The person sees it as a card, opens it in full and saves it as a file.`,
          ...holds,
        ].join("\n"),
      },
    ],
    details,
  };
};

/** How much of a document one read gives. */
const readChars = 20_000;

/** The tools that write, change and read again what the agent writes in the chat whose log `readLog` reads. */
export const documentTools = (readLog: ReadLog): ToolRegistration[] => {
  /** Which version `work`, written whole, is, and what it cites. */
  const placed = async (work: ChatWork, context: Context) => {
    const before = await earlier(readLog, work.title, context);
    return {
      version: (before?.version ?? 0) + 1,
      cited: await citedIn(readLog, work, context),
    };
  };
  return [
    defineTool({
      name: writeDocumentName,
      // The model's own, as the others: a script never calls it.
      callers: ["model"],
      outputLimits: resultLimits,
      description:
        "Writes a document the person keeps or passes on (a report, a proposal, a letter, a plan) or slides, shown as a card they open and save as a file. `format` is the file they asked for, else what suits it: `word` for what they will edit or send, `pdf` for what is final, `powerpoint` for slides. It stands on its own: nothing in it is said to them. For slides, put a line of `---` with an empty line around it between two; each opens with a `#` title that says its point, has a few short lines or one table, and ends, if its speaker says more, with a line `Notes:` and what to say. To change one later, use changeDocument; only for a new set-up write it whole again under the same title. For numbers to work with, use writeSheet. For anything short, just answer. A message is no document, however long.",
      parameters: documentParameters(),
      prepareArguments: (args) =>
        taken(writeDocumentName, chatDocumentSchema, args),
      execute: async (document, _api, context) =>
        wrote(document, await placed(document, context), false),
    }),
    defineTool({
      name: writeSheetName,
      callers: ["model"],
      outputLimits: resultLimits,
      description: `Writes a spreadsheet the person works on with (a budget, a planning, a list with sums), shown as a card they open and save as an Excel file, a PDF or CSV. Row 1 of each tab is its columns' names, so the first of \`rows\` is row 2. Numbers are plain numbers, 12% is 0.12, a date is "2027-03-31". Whatever can be computed from other cells is a formula, never a figure you worked out: { "formula": "SUM(B2:B9)" }, in English, with commas. It may use ${formulaFunctions.join(", ")}, and another tab as 'Tab name'!B2. Put what may change, such as a rate, in a cell of its own. Its result says what the formulas come to: tell the person those figures.`,
      parameters: sheetParameters(),
      prepareArguments: (args) => taken(writeSheetName, chatSheetSchema, args),
      execute: async (sheet, _api, context) =>
        wrote(sheet, await placed(sheet, context), false),
    }),
    defineTool({
      name: changeDocumentName,
      callers: ["model"],
      outputLimits: resultLimits,
      description:
        "Changes a document, slides or a spreadsheet you wrote in this chat, as its next version: only what you name changes, the rest stays letter for letter. Change what they asked for and nothing else; what else you would change, say. Then tell them what changed, in a sentence.",
      parameters: changeParameters(),
      prepareArguments: (args) =>
        taken(changeDocumentName, chatChangeSchema, args),
      execute: async (change, _api, context) => {
        const { version, work } = await toWorkOn(
          readLog,
          change.title,
          context
        );
        try {
          const changed = changedWork(work, change);
          const cited = await citedIn(readLog, changed, context);
          return wrote(changed, { version: version + 1, cited }, true);
        } catch (error) {
          if (error instanceof ChatChangeError) {
            throw new TypeError(`Nothing was changed. ${error.message}`, {
              cause: error,
            });
          }
          throw error;
        }
      },
    }),
    defineTool({
      name: readDocumentName,
      callers: ["model"],
      outputLimits: resultLimits,
      description:
        "Reads again what you wrote in this chat with writeDocument or writeSheet, as its newest version stands. Only when you no longer have its words.",
      parameters: readParameters(),
      prepareArguments: (args) => taken(readDocumentName, readSchema, args),
      execute: async ({ title, from = 0 }, _api, context) => {
        const { version, work } = await toWorkOn(readLog, title, context);
        const whole = isChatSheet(work)
          ? JSON.stringify(work.tabs)
          : work.markdown;
        const next = from + readChars;
        return {
          output: [
            {
              type: "text",
              text: JSON.stringify({
                title: work.title,
                version,
                text: whole.slice(from, next),
                ...(next < whole.length ? { next } : {}),
              }),
            },
          ],
        };
      },
    }),
  ];
};
