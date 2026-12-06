import type { HeldIn, PendingAction } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";
import { expect } from "vite-plus/test";

import { personOf } from "../src/connections.ts";
import { turnEnded, waitingStep } from "./agent-chat.ts";
import type { chatOf } from "./agent-chat.ts";
import { stepIn, waitsOf } from "./chat-follow.ts";
import type { signedInApi } from "./sign-in.ts";

type Person = Awaited<ReturnType<typeof signedInApi>>;
type Chat = Awaited<ReturnType<typeof chatOf>>;

/**
 * The writes connect holds for `person` that were held where `heldIn`
 * says. The Inbox (`inboxHeld`) shows only those held in Grasp, never in a
 * chat app's conversation, whose writes are decided on their card there:
 * what a test of a chat app reads here.
 */
export const heldFor = async (
  person: { api: { whoami: () => Promise<Identity> } },
  heldIn: HeldIn
): Promise<PendingAction[]> =>
  await env.CONNECT.listPendingActions(
    await personOf(env, await person.api.whoami()),
    heldIn
  );

/**
 * The writes held for `person` to decide, as the Inbox shows them
 * (`waiting.list`, its `heldWrite` items), the newest first. Throws when
 * the Inbox couldn't read them, rather than showing none.
 */
export const inboxHeld = async (person: {
  api: { waiting: { list: () => Promise<WaitingFeed> } };
}): Promise<PendingAction[]> => {
  const { items, unread } = await person.api.waiting.list();
  const failed = unread.find(({ part }) => part === "held");
  if (failed !== undefined) {
    throw new Error(`The Inbox couldn't read what is held: ${failed.code}`);
  }
  return items.flatMap((item) =>
    item.kind === "heldWrite" ? [item.action] : []
  );
};

/**
 * Approves the one call the step `asked` in `chat` holds, once `meanwhile`
 * ran (the person left an audience, say), then declines it as it waits
 * again: why its confirmation was refused, and the call, once the turn
 * ended.
 */
export const refusedOnApproval = async (
  person: Person,
  chat: Chat,
  asked: Promise<{ outcome: string }>,
  meanwhile: () => Promise<unknown>
) => {
  const waiting = await asked;
  expect(waiting.outcome).toBe("waiting");
  const {
    step,
    held: [held],
  } = await waitingStep(person, chat.chat.id);
  if (held === undefined) {
    throw new Error("Expected a held call");
  }
  await meanwhile();
  await person.api.chats.decide(chat.chat.id, step.step, [
    { id: held.id, decision: "approve", inputHash: held.inputHash },
  ]);
  const again = stepIn(
    await waitsOf(
      person.api.chats,
      chat.chat.id,
      (now) => typeof stepIn(now)?.calls[0]?.reason === "string"
    )
  );
  await person.api.chats.decide(chat.chat.id, again?.step ?? "", [
    { id: held.id, decision: "decline" },
  ]);
  await turnEnded(chat);
  return { held, refused: again?.calls[0]?.reason };
};
