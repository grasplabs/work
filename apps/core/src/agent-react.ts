import { defineTool } from "@earendil-works/pi-durable";
import { bool, obj, str } from "@earendil-works/pi-schema";
import { isOneEmoji } from "@grasp-os/shared/chat";

import { reactName } from "./agent-messages.ts";
import { resultLimits } from "./code-mode.ts";

/**
 * The tool by which a Soul puts one emoji on what the person just wrote, in
 * their own chat with it. The call is all that is kept of it, in the chat's
 * own log: the chat shows it on the question it answers (chat-messages.ts
 * `reactedOf`). Alone it can be the whole answer to a "thanks": only the
 * model knows whether words are still to come, so it says so (`last`).
 */
export const react = defineTool({
  name: reactName,
  // The model's own: a script never calls it.
  callers: ["model"],
  outputLimits: resultLimits,
  description:
    "Puts one emoji on the person's last message, as a colleague would in a chat: a thumbs-up on their thanks, a laugh at their joke, a party popper at good news. Use it rarely, never on one message after the other, and never in place of an answer, a question or work they need. Don't mention it in words.",
  parameters: obj({
    emoji: str({ description: "Exactly one emoji." }),
    last: bool({
      description:
        "Whether your answer ends here: true when their message needs no words, or your words stand in this same response; false when you still have something to say or do.",
    }),
  }),
  execute: async ({ emoji, last }) => {
    if (!isOneEmoji(emoji)) {
      throw new Error("react refused: give exactly one emoji.");
    }
    return await Promise.resolve({
      output: [
        {
          type: "text" as const,
          text: last
            ? "Shown on their message."
            : "Shown on their message. Go on with your answer.",
        },
      ],
      control: { terminate: last },
    });
  },
});
