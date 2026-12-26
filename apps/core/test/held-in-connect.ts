import type { HeldIn, PendingAction } from "@grasp-os/shared/connect";
import type { Identity } from "@grasp-os/shared/rpc";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { env } from "cloudflare:workers";
import { expect } from "vite-plus/test";

import { personOf } from "../src/connections/connections.ts";
import { decidedNotes, decidedTurnEnded, waitingStep } from "./agent-chat.ts";
import type { chatOf } from "./agent-chat.ts";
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
 * `connect` unable to decline a held call (`declineUnwaited`), as one out
 * of reach is, every other call as it is.
 */
export const declineUnreachable = (connect: Env["CONNECT"]): Env["CONNECT"] =>
  new Proxy(connect, {
    get: (target, name): unknown => {
      if (name === "declineUnwaited") {
        return async (): Promise<never> => {
          await Promise.resolve();
          throw new Error("Connect is out of reach");
        };
      }
      const value: unknown = Reflect.get(target, name);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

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
 * ran (the person left an audience, say), then declines it as it still
 * waits: why its confirmation was refused, and the call, once the turn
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
    held: [held],
  } = await waitingStep(person, chat.chat.id);
  if (held === undefined) {
    throw new Error("Expected a held call");
  }
  await meanwhile();
  const {
    decided: [approved],
  } = await person.api.chats.decide(chat.chat.id, [
    { id: held.id, decision: "approve", inputHash: held.inputHash },
  ]);
  const heard = decidedNotes(chat.provider).length;
  await person.api.chats.decide(chat.chat.id, [
    { id: held.id, decision: "decline" },
  ]);
  await decidedTurnEnded(chat, heard);
  return {
    held,
    refused: approved?.outcome === "refused" ? approved.reason : undefined,
  };
};
