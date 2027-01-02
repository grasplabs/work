import { defineTool } from "@earendil-works/pi-durable";
import { obj, oneOf, str } from "@earendil-works/pi-schema";
import {
  soulProposalSchema,
  teammateErrors,
  trialDays,
} from "@grasp-os/shared/teammates";
import { z } from "zod";

import { rightsOf } from "../../teammates/access.ts";
import { kindsOfWork, playbookGuide } from "../../teammates/playbook.ts";
import { resultLimits } from "./code-mode.ts";
import { proposeSoulName } from "./messages.ts";
import type { AgentScope } from "./scope.ts";

// A new Soul, made by asking for one in a chat of one's own in Grasp. The
// agent only proposes, by a call that ends its turn: the call, kept in the
// chat as any is, shows as a card, and nothing exists before its person
// says yes there. What should be different they say in the chat, and it
// proposes again, whole.
//
// What can go wrong, and what holds it:
// - Something the chat read (a mail, a page) has it make a Soul, or steers
//   how one works. A call makes nothing: only the person's yes does, from
//   their own session (chat/rpc.ts `makeSoul`), and the card shows all of
//   how it works, with no character that doesn't show (`teammateText`).
// - What is made isn't what they said yes to. The yes names the message
//   whose card shows it, and what stands in that message is what is made
//   (chat/session.ts `makeSoul`). An older card's yes is refused once the
//   agent proposed again.
// - Two presses, two tabs or a restart halfway make two. A Soul is made by
//   a key, unique in the database (`createProfile`), and this one's is the
//   chat's and the message's.
// - It is made for somebody who may not make one, or by somebody else. The
//   write itself asks whether who presses may (`createProfile`), and only
//   the chat's own person reaches its cards.
// - The agent has it write outside the company unseen. It can't say: core
//   has a person check it all, as of any new Soul.
// - A Soul makes Souls, or one is proposed where nobody can press. Neither
//   a chat with a Soul, a turn a routine asked or Plan mode, nor a chat app
//   is offered this (chat/teammate.ts `soulsIn`).

const parameters = obj({
  name: str({
    maxLength: 60,
    description: "The name they chose, or a short first name that fits.",
  }),
  role: str({
    maxLength: 120,
    description: "Its job in a few words.",
  }),
  starter: oneOf(["answers", "quotes", "demos"], {
    description: kindsOfWork,
  }),
  playbook: str({
    maxLength: 20_000,
    description: playbookGuide,
  }),
});

/** Proposes its person a Soul of their own, shown as a card with a yes. */
export const proposeSoulTool = (env: Env, scope: Omit<AgentScope, "runId">) =>
  defineTool({
    name: proposeSoulName,
    // The model's own: a script never calls it.
    callers: ["model"],
    outputLimits: resultLimits,
    description: `Proposes a Soul: a colleague of the person's own, who drafts one kind of reply for them to check and whom they can talk with. Use it when they want someone to take such work over. All you need from them is its job: without one that makes sense, ask for it in your own words, with an example. Then look at what is there already: what the company knows of this work, its skill for it, how the person answered such mail where a connected app shows it, only mail from more than ${trialDays} days ago: they can try the Soul on the newer ones. Then propose it, whole: what they said, what you found and how such work is done well, and a blank for what nobody knows. What they skip, joke about or leave unclear makes no rule. Say in a sentence what you filled in yourself: they correct that rather than answer more. It is shown whole, on a card, and Grasp makes it once they say yes there. Call it on its own, as the last thing in your response.`,
    parameters,
    prepareArguments: (args) => {
      const soul = soulProposalSchema.safeParse(args);
      if (!soul.success) {
        throw new Error(
          `proposeSoul refused: ${z.prettifyError(soul.error)}\n\`name\` is one line of at most 60 characters, \`role\` one line of at most 120, \`playbook\` at most 20,000. Propose it again, whole.`
        );
      }
      return soul.data;
    },
    execute: async () => {
      let may = false;
      try {
        ({ canCreate: may } = await rightsOf(env, scope.personId));
      } catch (error) {
        if (teammateErrors.codeOf(error) !== "teammate.forbidden") {
          throw error;
        }
      }
      if (!may) {
        throw new Error(
          "proposeSoul refused: this person may not make Souls here, only an admin may. Say so in a sentence, and that an admin can let everyone make them."
        );
      }
      return {
        output: [
          {
            type: "text" as const,
            text: "Proposed. Nothing is made before the person says yes on the card: if they only agree in the chat, point them to it, and don't ask or propose again. Where they say what should be different, propose it again, whole: that takes the place of what it corrects, and all else they said stays.",
          },
        ],
        // The person answers next: the turn ends here.
        control: { terminate: true },
      };
    },
  });

/** What the agent is told once its person said yes to the Soul it proposed. */
export const soulMadeNote =
  "The person said yes to the Soul you proposed: Grasp made it, and it is theirs. Don't propose it again. Its name, look and way of working change on its own page under Souls, not here. Propose another only when they ask for another. From here on you speak as Stephen, never as that Soul: they talk with it in its own chat.";
