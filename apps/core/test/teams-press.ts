import { expect, vi } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { confirmAction } from "../src/channels/cards.tsx";
import { codeStep, says } from "./agent-chat.ts";
import { requestGranted } from "./apps.ts";
import { heldFor } from "./held-in-connect.ts";
import type { Idp } from "./idp.ts";
import type { mailConnection } from "./mail-connection.ts";
import { appConnection } from "./mail-connection.ts";
import type { MailAnswer } from "./mail-server.ts";
import { signedInApi, unique } from "./sign-in.ts";
import { member, messageFrom, post, reached } from "./teams-door.ts";

// A Teams turn that held writes, its card, and presses on it, as Teams
// sends them, for the press's tests (channels-press.test.ts).

/**
 * What the model answers once a card's writes are decided: the turn goes
 * on then, and posts this after the card (`carriedOn`).
 */
export const carriedOnWith = "Both mails are decided.";

/**
 * The first message posted in `conversation` after the card `cardId`
 * that holds `text`, once there is one: what a turn that held writes
 * ends in once they are decided, which it posts when it goes on in the
 * chat's own object, with nothing waiting on it (answer.ts `postReply`).
 */
export const carriedOn = async (
  conversation: string,
  cardId: string,
  text: string
): Promise<string> =>
  await vi.waitFor(
    async () => {
      const { sent } = await reached(conversation);
      const at = sent.findIndex(({ id }) => id === cardId);
      const posted = sent
        .slice(at + 1)
        .filter(({ editOf }) => editOf === undefined)
        .map(({ activity }) => JSON.stringify(activity))
        .find((json) => json.includes(text));
      expect(at !== -1 && posted !== undefined).toBe(true);
      return posted ?? "";
    },
    { timeout: 20_000, interval: 50 }
  );

/**
 * A member whose Teams turn's script held a mail to Ben and then asked
 * for one to Cleo, with `subjects`, which is refused, as one change of a
 * turn waits at most; on a mail server that answers as `plan` says; and
 * the card that turn sent, of Ben's mail. Through a connector added by
 * its URL, or a Composio toolkit's connection for a test of Composio's
 * own (`connected`: `mailConnection`), which goes with Composio.
 */
export const heldTurn = async (
  idp: Idp,
  plan: MailAnswer[] = [],
  subjects: readonly [string, string] = ["Invoice INV-7", "Reminder"],
  connected: typeof appConnection | typeof mailConnection = appConnection
) => {
  const admin = await signedInApi(idp, "admin");
  // A send whose fields its server lists, so core can check a chat app's
  // write against them (channels/stephen-rules.ts).
  const mail = await connected(plan, ["MAIL_SEND"], {
    audience: "everyone",
  });
  const binding = `MAIL${unique()}`.toUpperCase();
  await requestGranted(idp, admin, {
    subject: { type: "agent", agentId: chatAgentId },
    object: { type: "connection", connectionId: mail.id },
    actions: ["MAIL_SEND"],
    binding,
  });
  const send = (to: string, subject: string) =>
    `await tools.connectionsCall({ connection: ${JSON.stringify(binding)}, action: "MAIL_SEND", input: ${JSON.stringify({ to, subject })} });`;
  const person = await member(
    idp,
    codeStep(
      `${send("ben@acme.test", subjects[0])} ${send("cleo@acme.test", subjects[1])} return "held";`
    ),
    says(carriedOnWith)
  );
  await post(
    messageFrom(person.teams, {
      text: "Mail ben@acme.test the invoice and remind cleo@acme.test.",
    })
  );
  const { sent } = await reached(person.teams.conversation);
  const card = sent.findLast(
    ({ id, activity }) =>
      id !== undefined && JSON.stringify(activity).includes(confirmAction)
  );
  if (card?.id === undefined) {
    throw new Error("Expected a card of held writes");
  }
  const writes = await heldFor(person, "chat_app");
  // The card's order: the order they were asked for.
  const ordered = writes.toSorted(
    (a, b) => Date.parse(a.requestedAt) - Date.parse(b.requestedAt)
  );
  const press = ordered.map(({ id, inputHash }) => ({ id, inputHash }));
  return { person, mail, cardId: card.id, press };
};

export type Turn = Awaited<ReturnType<typeof heldTurn>>;

/** A press on the card as Teams sends it: an Action.Submit on the card's message. */
export const pressOn = (
  from: Turn["person"]["teams"],
  { cardId, press }: Pick<Turn, "cardId" | "press">,
  actionId: string = confirmAction,
  changes: Record<string, unknown> = {}
) => ({
  ...messageFrom(from, { text: undefined, ...changes }),
  replyToId: cardId,
  value: { actionId, value: JSON.stringify({ writes: press }) },
});

/** How many calls reached the mail server, and to whom it sent. */
export const mailOf = async (mail: Turn["mail"]) => {
  const did = await mail.did();
  return { calls: did.calls, to: did.sent.map(({ to }) => to) };
};

/** The held writes still waiting for `person`, by id. */
export const waitingOf = async (person: Turn["person"]): Promise<string[]> => {
  const waiting = await heldFor(person, "chat_app");
  return waiting.map(({ id }) => id);
};

/** The card's edits in the person's chat, each as JSON, in order. */
export const editsOf = async (turn: Turn): Promise<string[]> => {
  const { sent } = await reached(turn.person.teams.conversation);
  return sent
    .filter(({ editOf }) => editOf === turn.cardId)
    .map(({ activity }) => JSON.stringify(activity));
};

/**
 * Lines said in the person's chat after the card, as text: not a card of
 * an answer, which says nothing as text.
 */
export const linesAfterCard = async (turn: Turn): Promise<string[]> => {
  const { sent } = await reached(turn.person.teams.conversation);
  const at = sent.findIndex(({ id }) => id === turn.cardId);
  return (
    sent
      .slice(at + 1)
      .filter(({ editOf }) => editOf === undefined)
      // Not the card offering their own Microsoft 365 (connect-own.ts).
      .filter(
        ({ activity }) =>
          !JSON.stringify(activity).includes("/connect-microsoft")
      )
      .flatMap(({ activity }) =>
        activity.text === undefined || activity.text === ""
          ? []
          : [activity.text]
      )
  );
};
