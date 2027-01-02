import { defineTool } from "@earendil-works/pi-durable";
import { unsafe } from "@earendil-works/pi-schema";
import { lazy } from "@grasp-os/shared/lazy";
import { reactionSchema } from "@grasp-os/shared/visible-text";
import { z } from "zod";

import { resultLimits } from "./code-mode.ts";
import { reactName } from "./messages.ts";
import { jsonSchemaOf, taken } from "./task.ts";

// A Soul's reaction to what its person wrote: one emoji on their message, as
// people give each other in a chat app. The call is its only record, kept in
// the chat as any is: the page reads it there and draws it on the question
// before it. A person's reaction to an answer is another thing, and kept
// elsewhere (`ChatsApi.rate`).
//
// What can go wrong, and what holds it:
// - Words, a link or characters nobody sees stand on a person's message as if
//   they were the page's own. Anything but one standard emoji is refused, never
//   trimmed (`reactionSchema`).
// - Their question ends with an emoji for an answer, or what they just allowed
//   isn't gone on with. It is offered only where they wrote the question
//   themselves (chat/teammate.ts `reactsIn`), and the chat's instructions keep
//   it from taking an answer's place.
// - It approves something, or is taken for it. It does nothing but show.

const argsSchema = z.strictObject({
  emoji: reactionSchema.describe("One emoji, such as 👍 or ❤️."),
});

/** `argsSchema` as JSON Schema: what the model is told is what core checks. */
const parameters = lazy(() =>
  unsafe<z.infer<typeof argsSchema>>(jsonSchemaOf(argsSchema))
);

/**
 * Puts an emoji on the person's message. It ends the turn, as there may be
 * nothing more to say; beside another call the turn goes on with what that gives.
 */
export const reactTool = defineTool({
  name: reactName,
  // The model's own: a script never calls it.
  callers: ["model"],
  outputLimits: resultLimits,
  description:
    "Puts one emoji on the person's last message, as a reaction to it. Call it without a word where the emoji is your whole answer: they see it on their message, and nothing else. Where you have something to say too, write that first, in the same response. It ends your turn, unless you call another tool beside it: say nothing of it, and leave nothing for after it. Called again, the new emoji takes the place of the one before.",
  parameters: parameters(),
  prepareArguments: (args) => taken(reactName, argsSchema, args),
  execute: async ({ emoji }) =>
    await Promise.resolve({
      output: [{ type: "text" as const, text: "It is on their message." }],
      details: { emoji },
      control: { terminate: true },
    }),
});
