import { z } from "zod";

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
} as const;

/**
 * A document the agent wrote for the person to keep or pass on
 * (`writeDocument`): a title, and the whole of it in Markdown.
 */
export const chatDocumentSchema = z.strictObject({
  title: z.string().trim().min(1).max(chatDocumentLimits.titleLength),
  markdown: z.string().trim().min(1).max(chatDocumentLimits.markdownLength),
});

export type ChatDocument = z.infer<typeof chatDocumentSchema>;

/** A document as the chat shows it: data, never commands. */
export interface ChatDocumentWritten extends ChatDocument {
  /** The call that wrote it: each revision is a call of its own. */
  callId: string;
}
