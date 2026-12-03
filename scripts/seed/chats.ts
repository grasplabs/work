/**
 * A few chats with the organization's agent. A question sent through the
 * API is answered by a model, which the local stack has none of, so the
 * seed creates each chat through the API and writes its transcript into
 * the chat's own object, as core keeps one: pi's log, written through
 * pi's own storage (its Node adapter over the object's file), with the
 * chat's own kinds and cursor (apps/core/src/chat-entries.ts), the
 * answers marked as no model's.
 */
import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import { createModels } from "@earendil-works/pi-ai/models";
import {
  AssistantEntry,
  createRegistry,
  Harness,
} from "@earendil-works/pi-durable";
import type { EntryId } from "@earendil-works/pi-durable";
import { openNodeSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/node";

import {
  piTablePrefix,
  questionKind,
  ShownDoc,
} from "../../apps/core/src/chat-entries.ts";
import type { PersonKey } from "./company.ts";

export interface ChatSeed {
  by: PersonKey;
  title: string;
  /** How long ago it started, in hours. */
  hoursAgo: number;
  /** Questions and answers, in turn. */
  turns: {
    question: string;
    answer: string;
    /**
     * The Brain upload, by its name, that the answer names
     * (scripts/seed/brain.ts): the seed writes the chat only once recall,
     * as its person, finds it for the question.
     */
    answeredBy?: string;
  }[];
}

export const chats: ChatSeed[] = [
  {
    by: "eva",
    title: "Invoices waiting longest",
    hoursAgo: 26,
    turns: [
      {
        question:
          "Which supplier invoices have waited longest for an approval?",
        answer:
          "Three invoices above €2,500 are waiting for finance to approve them in Supplier invoices. The oldest is from Kantoorhuis Utrecht (office rent), waiting since yesterday morning. You can answer each one from its run in Workflows.",
      },
      {
        question:
          "And how many failed this month because the invoice had no VAT number?",
        answer:
          "Three runs of Supplier invoices failed in the last 30 days, each on an invoice without a VAT number. Coding supplier invoices.docx says to send those back to the supplier, never to book them.",
        answeredBy: "Coding supplier invoices.docx",
      },
    ],
  },
  {
    by: "lisa",
    title: "Complaint deadlines",
    hoursAgo: 50,
    turns: [
      {
        question: "How long do we have to acknowledge a complaint?",
        answer:
          "Two working days, in writing, according to Complaints procedure.docx. Complaints sets that deadline when it registers a complaint, and asks compliance before offering compensation above €250.",
        answeredBy: "Complaints procedure.docx",
      },
    ],
  },
  {
    by: "nina",
    title: "Files without a payslip",
    hoursAgo: 75,
    turns: [
      {
        question:
          "How many applications came in without a payslip in the last two weeks?",
        answer:
          "Of the applications Client onboarding checked in the last two weeks, about two in five still had documents to chase, most often the payslip or the employer statement. Required documents.docx says to chase them by email the same day.",
        answeredBy: "Required documents.docx",
      },
      {
        question: "Draft a reminder I can send for a missing payslip.",
        answer:
          "Dear client,\n\nThank you for your application. To open your file we still need your most recent payslip, no older than three months. You can reply to this email with a photo or a PDF.\n\nKind regards,\nClient onboarding",
      },
    ],
  },
  {
    by: "sanne",
    title: "This week for the board",
    hoursAgo: 4,
    turns: [
      {
        question: "What should I tell the board about this week?",
        answer:
          "Runs held up well: most completed, a handful failed on bad input (empty emails, invoices without a VAT number, applications without an identity document), and a few wait on decisions, the oldest a file handover to mortgage advice. Compliance cleared every politically exposed client this month after enhanced due diligence.",
      },
    ],
  },
  {
    by: "mark",
    title: "Lender requirements",
    hoursAgo: 98,
    turns: [
      {
        question:
          "Which lender wants a valuation report no older than six months?",
        answer:
          "Lender A, according to Lender requirements.docx, which Mortgage advice keeps in the Brain.",
        answeredBy: "Lender requirements.docx",
      },
    ],
  },
  {
    by: "jeroen",
    title: "Booking a new laptop",
    hoursAgo: 30,
    turns: [
      {
        question: "Which ledger account do I book a new laptop on?",
        answer:
          "On 4300 Software and data. Coding supplier invoices.docx, which Finance keeps in the Brain, books software, data, laptops and phones there. If the invoice has no VAT number, send it back to the supplier instead of booking it.",
        answeredBy: "Coding supplier invoices.docx",
      },
    ],
  },
  {
    by: "lisa",
    title: "Compensation for a complaint",
    hoursAgo: 8,
    turns: [
      {
        question: "Who approves a compensation above €250 for a complaint?",
        answer:
          "Compliance approves it first. Complaints procedure.docx says customer service offers compensation up to €250 itself; anything above that goes to compliance before you offer it.",
        answeredBy: "Complaints procedure.docx",
      },
    ],
  },
];

/** Core's own mark on an answer no model wrote: it names none, and cost nothing. */
const noModel = {
  api: "grasp",
  provider: "grasp",
  model: "grasp",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
} as const;

/** How long the agent takes to answer, in the transcript. */
const answerMs = 40_000;
/** How long the person takes to ask again. */
const nextQuestionMs = 6 * 60_000;

/**
 * Writes the chat's transcript into pi's log in `file`, the chat's own
 * object, from `start`, when it started: each question and its answer as
 * the chat's turn keeps them, all shown (`ShownDoc`), and none in what the
 * agent is told, as no model was asked for them. Written before anything
 * opens the object's own pi, which then reads them as it opens.
 */
export const writeTranscript = async (
  file: string,
  chat: ChatSeed,
  start: number
): Promise<void> => {
  const harness = await Harness.open(
    await openNodeSqliteStorage(file, { prefix: piTablePrefix }),
    { models: createModels(), registry: createRegistry() },
    BACKGROUND_CONTEXT
  );
  try {
    const root = await harness.root(BACKGROUND_CONTEXT);
    await root.commit(async (tx) => {
      const entries: EntryId[] = [];
      for (const [index, { question, answer }] of chat.turns.entries()) {
        const asked = start + index * nextQuestionMs;
        // oxlint-disable-next-line no-await-in-loop -- in order
        const questionEntry = await tx.appendEntry(root.id, {
          kind: questionKind,
          model: [
            {
              role: "user",
              content: [{ type: "text", text: question }],
              timestamp: asked,
            },
          ],
          data: { files: [] },
        });
        // oxlint-disable-next-line no-await-in-loop -- in order
        const answerEntry = await tx.appendEntry(root.id, {
          kind: AssistantEntry.kind,
          model: [
            {
              role: "assistant",
              content: [{ type: "text", text: answer }],
              ...noModel,
              timestamp: asked + answerMs,
            },
          ],
        });
        entries.push(questionEntry.id, answerEntry.id);
      }
      const unasked = await tx.appendEntry(root.id, {
        kind: "seed.unasked",
        edits: entries.map((target) => ({ target, action: "omit" })),
      });
      const shown = await tx.doc(ShownDoc);
      shown.after = unasked.id;
    }, BACKGROUND_CONTEXT);
  } finally {
    await harness.close(BACKGROUND_CONTEXT);
  }
};
