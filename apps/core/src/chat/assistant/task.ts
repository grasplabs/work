import type { Context } from "@earendil-works/chord/context";
import type { JsonRepresentation } from "@earendil-works/chord/json";
import { defineTool } from "@earendil-works/pi-durable";
import type { Cursor, EntryRecord, HookApi } from "@earendil-works/pi-durable";
import { unsafe } from "@earendil-works/pi-schema";
import {
  chatDocumentSchema,
  chatStepsSchema,
} from "@grasp-os/shared/chat-task";
import type { ChatDocument, ChatSteps } from "@grasp-os/shared/chat-task";
import { lazy } from "@grasp-os/shared/lazy";
import { z } from "zod";

import { resultLimits } from "./code-mode.ts";
import { showStepsName, writeDocumentName } from "./messages.ts";

// Work that takes a while, in the chat it was asked in: the steps the agent
// shows as it does them, and the document it ends in. Neither is kept
// anywhere but in the chat, as the calls themselves: what withholds or
// erases an answer takes them with it.

/** `schema` as a tool's parameters: what the model is told is what core checks. */
export const jsonSchemaOf = (schema: z.ZodType) => {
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
export const taken = <T>(
  name: string,
  schema: z.ZodType<T>,
  args: unknown
): T => {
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
    'Shows the person the steps of long work and which are done. Call it before you start, and with the whole list again whenever one is done or the plan changes. Cover all they asked for, and say in a step how far you are ("Read the offers, 12 of 40"). Tick off only what is done; `waits` marks a step that waits for their yes.',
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

/**
 * What the model is told when it answers with steps still `open`, by their
 * place in its list: never their words, which may say what it read, and
 * would stay here once that is withheld. Without a form to ask on
 * (`onForm`), it asks in its answer, which only a step marked `waits` lets
 * through.
 */
export const stepsOpenText = (
  open: readonly number[],
  onForm: boolean
): string =>
  `Steps of your list are still open (${open.join(", ")}), so the person hasn't got your last response. Do them now. One that waits for their yes: show the list again with \`waits\` on it. ${onForm ? "What only they can decide, ask with askQuestions." : "What only they can decide: first do every step that needs no answer to it, show the list again with `waits` on each step that does, then ask it in the words of your answer."} One you can't do: take it off the list, and say in your answer that you couldn't and why. Then answer again, whole. Grasp tells you this, not the person.`;

/**
 * The steps still open in the list the turn showed last, by their place in
 * it (from 1), read back to its question: neither done nor waiting for the
 * person. None where it showed none.
 */
export const openSteps = async (
  api: Pick<HookApi, "entries">,
  startsTurn: (entry: EntryRecord) => boolean,
  context: Context
): Promise<number[]> => {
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
        return [];
      }
      const [message] = entry.model ?? [];
      if (
        message?.role === "toolResult" &&
        message.toolName === showStepsName &&
        !message.isError
      ) {
        const shown = chatStepsSchema.safeParse(message.details);
        return (shown.data?.steps ?? []).flatMap(({ done, waits }, at) =>
          done || waits === true ? [] : [at + 1]
        );
      }
    }
    cursor = page.next;
  } while (cursor !== undefined);
  return [];
};
