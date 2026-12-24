import type { Context } from "@earendil-works/chord/context";
import type { JsonRepresentation } from "@earendil-works/chord/json";
import { defineTool } from "@earendil-works/pi-durable";
import type { Cursor, EntryRecord, HookApi } from "@earendil-works/pi-durable";
import { unsafe } from "@earendil-works/pi-schema";
import { chatDocumentSchema, chatStepsSchema } from "@grasp-os/shared/chat";
import type { ChatDocument, ChatSteps } from "@grasp-os/shared/chat";
import { lazy } from "@grasp-os/shared/lazy";
import { z } from "zod";

import { showStepsName, writeDocumentName } from "./agent-messages.ts";
import { resultLimits } from "./code-mode.ts";

// Work that takes a while, in the chat it was asked in: the steps the agent
// shows as it does them, and the document it ends in. Neither is kept
// anywhere but in the chat, as the calls themselves: what withholds or
// erases an answer takes them with it.

const jsonSchemaOf = (schema: z.ZodType) => {
  const { $schema: _dialect, ...json } = z.toJSONSchema(schema);
  return json;
};

const stepsParameters = lazy(() =>
  unsafe<{ steps: ChatSteps }>(jsonSchemaOf(chatStepsSchema))
);
const documentParameters = lazy(() =>
  unsafe<ChatDocument>(jsonSchemaOf(chatDocumentSchema))
);

/** What `args` hold by `schema`, or why not, told to the model. */
const taken = <T>(name: string, schema: z.ZodType<T>, args: unknown): T => {
  const parsed = schema.safeParse(args);
  if (!parsed.success) {
    throw new Error(
      `${name} refused: ${z.prettifyError(parsed.error)}\nCall it again within its parameters.`
    );
  }
  return parsed.data;
};

/** The steps of work that takes a while, shown to its person as it goes. */
export const showSteps = defineTool({
  name: showStepsName,
  // The model's own: a script never calls it.
  callers: ["model"],
  outputLimits: resultLimits,
  description:
    'Shows the person the steps of long work and which are done. Call it before you start, and with the whole list again whenever one is done or the plan changes. Cover all they asked for, and say in a step how far you are ("Read the offers, 12 of 40"). Tick off only what is done.',
  parameters: stepsParameters(),
  prepareArguments: (args) => taken(showStepsName, chatStepsSchema, args),
  execute: async ({ steps }) => {
    const details: JsonRepresentation<{ steps: ChatSteps }> = { steps };
    return await Promise.resolve({
      output: [{ type: "text" as const, text: "Shown." }],
      details,
    });
  },
});

/** The document work ends in, for its person to keep or pass on: the call itself is the document. */
export const writeDocument = defineTool({
  name: writeDocumentName,
  callers: ["model"],
  outputLimits: resultLimits,
  description:
    "Writes a document the person keeps or passes on (a summary, a comparison, a shortlist with reasons), shown as a card they open and save as a file. It stands on its own: nothing in it is said to them. To change it, call this again with all of it and the same title. Then say in a sentence or two what it comes to and what you couldn't find. For anything short, just answer.",
  parameters: documentParameters(),
  prepareArguments: (args) =>
    taken(writeDocumentName, chatDocumentSchema, args),
  execute: async () =>
    await Promise.resolve({
      output: [
        {
          type: "text" as const,
          text: "Written. The person sees it as a card.",
        },
      ],
    }),
});

/** What the model is told when it answers with steps still open. */
export const stepsOpenText =
  "Your list still has steps open, so the person hasn't got your last response. Do those steps now. What only the person can decide, ask with askQuestions. A step you can't do: tick it off, and say in your answer that you couldn't and why. Then answer again, whole. Grasp tells you this, not the person.";

/** Whether the steps the turn showed last still hold one that isn't done: read back to its question. */
export const stepsOpen = async (
  api: Pick<HookApi, "entries">,
  startsTurn: (entry: EntryRecord) => boolean,
  context: Context
): Promise<boolean> => {
  let cursor: Cursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- newest first, back to the question
    const page = await api.entries(
      { order: "descending" },
      50,
      cursor,
      context
    );
    for (const entry of page.items) {
      if (startsTurn(entry)) {
        return false;
      }
      const [message] = entry.model ?? [];
      if (
        message?.role === "toolResult" &&
        message.toolName === showStepsName &&
        !message.isError
      ) {
        const shown = chatStepsSchema.safeParse(message.details);
        return shown.success && shown.data.steps.some(({ done }) => !done);
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return false;
};
