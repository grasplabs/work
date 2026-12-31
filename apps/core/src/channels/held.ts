import { agentErrors } from "@grasp-os/shared/agent";
import type { HeldAppCall } from "@grasp-os/shared/chat-held";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import { visitedHosts } from "@grasp-os/shared/held-actions";
import type { PendingAction } from "@grasp-os/shared/held-actions";
import { sameChat } from "@grasp-os/shared/ids";
import type { ChatRef } from "@grasp-os/shared/ids";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { shownVisibly } from "@grasp-os/shared/visible-text";

import { ownChat, waitingAppCalls } from "../chat/held/app-calls.ts";
import { memberOf } from "../connections/person.ts";
import type { HeldWriteView } from "./cards.tsx";
import { inertOn } from "./inert-text.ts";
import { say } from "./words.ts";
import type { ChannelLocale } from "./words.ts";

// A turn's held writes, as its chat platform's card shows them (cards.tsx
// `heldWritesCard`): the writes the chat's agent had held in this chat
// during the turn, in the order it asked for them, each with its exact
// values. Connect keeps a connection's (its src/calls/pending.ts), with their
// input hashes; the chat's own object keeps a write to an App it held
// once it used something only its person can read (chat/held/app-calls.ts,
// GRA-1929), with its exact request's hash. The card carries the hashes,
// so a press confirms exactly these.

/** One value as the card shows it: text as it is, a list joined, else JSON. */
const shownValue = (value: unknown): string => {
  if (typeof value === "string") {
    return value;
  }
  if (Array.isArray(value) && value.every((each) => typeof each === "string")) {
    return value.join(", ");
  }
  return JSON.stringify(value, null, 2);
};

/**
 * A held write as the card shows it, in `locale`: in its tool's own words,
 * its values as the tool describes them. One whose tool describes none, or
 * describes only part of its input, shows every property of its exact
 * input instead, so nothing that runs is left off the card. A held visit
 * says so, by the hosts it would send to, above its exact input, and a
 * call of a paid tool says it costs money.
 */
export const viewOf = (
  held: PendingAction,
  locale: ChannelLocale
): HeldWriteView => {
  const { description, input: exact } = held;
  const where =
    held.connectionName === null ? {} : { where: held.connectionName };
  const paid = held.paid === true ? { paid: true as const } : {};
  if (description?.complete === true) {
    return {
      id: held.id,
      inputHash: held.inputHash,
      ...where,
      ...paid,
      title: description.title,
      values: description.fields.map(({ label, value }) => ({
        label,
        value: shownValue(value),
      })),
      state: "held",
    };
  }
  let input: unknown;
  try {
    input = JSON.parse(exact);
  } catch {
    input = exact;
  }
  const values =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? Object.entries(input).map(([label, value]) => ({
          label,
          value: shownValue(value),
        }))
      : [{ label: held.action, value: shownValue(input) }];
  return {
    id: held.id,
    inputHash: held.inputHash,
    ...where,
    ...paid,
    title:
      held.visits === undefined
        ? (description?.title ?? held.action)
        : say("heldVisit", locale, {
            connection: held.connectionName ?? held.connectionId,
            hosts: visitedHosts(held.visits).join(", "),
          }),
    values,
    state: "held",
  };
};

/**
 * A write to an App held in chat `chatId` as the card shows it, in
 * `locale`: what it calls in which App (by its ID once removed), and the
 * exact request it would send, the text its hash is of, as it is.
 */
export const appViewOf = (
  chatId: string,
  call: HeldAppCall,
  locale: ChannelLocale
): HeldWriteView => ({
  id: call.id,
  inputHash: call.requestHash,
  chatId,
  ...(call.appName === null ? {} : { where: call.appName }),
  title: say("heldAppWrite", locale, {
    function: call.function,
    app: call.appName ?? call.appId,
  }),
  values: [{ label: say("heldAppRequest", locale), value: call.request }],
  state: "held",
});

/**
 * The writes to an App held for `userId` in their chat `chatId`, which
 * came through `via`, that still wait, oldest first, every page; none for
 * a chat that isn't theirs through `via`.
 */
export const heldAppCallsIn = async (
  env: Env,
  userId: string,
  chatId: string,
  via: ChatChannel
): Promise<HeldAppCall[]> => {
  try {
    return await waitingAppCalls(
      env,
      ownChat(env, userId, chatId, via),
      userId,
      via
    );
  } catch (error) {
    if (agentErrors.codeOf(error) === "agent.chat_not_found") {
      return [];
    }
    throw error;
  }
};

/**
 * The writes for the card of a turn of chat `chat`, which came through
 * `platform`, for `userId`, oldest first (exactly as asked among writes to
 * an App; by time across kinds, a connection's first on a tie), in
 * `locale`: those connect held
 * since `since` (milliseconds since the epoch), and every write to an App
 * still waiting in the chat, whenever it was held. A call the agent makes
 * again while the same request waits is that same hold, held before this
 * turn (`ConversationObject.holdAppCall`), so it is on this card too, never left
 * without one; a hold on two cards is decided once, by its id and hash,
 * and the card pressed after says it changed. None for someone no longer a
 * member, whose writes connect drops, and whose App writes could no longer
 * run. A connection's write is checked against what its turn read first
 * (`ConversationObject.heldChecked`): left out once declined, and refused
 * while that can't be checked. One a card of the turn showed already
 * (`shown`) is listed as connect holds it, unchecked.
 */
export const turnHeldWrites = async (
  env: Env,
  {
    chat,
    userId,
    platform,
    locale,
  }: {
    chat: ChatRef;
    userId: string;
    platform: ChatChannel;
    locale: ChannelLocale;
  },
  since: number,
  shown: readonly string[]
): Promise<HeldWriteView[]> => {
  const member = await memberOf(env, userId);
  if (member === null) {
    return [];
  }
  const waiting = await env.CONNECT.listPendingActions(
    member.person,
    "chat_app"
  );
  const own = ownChat(env, userId, chat.chatId, platform);
  const checked = await Promise.all(
    waiting
      .filter(
        ({ context, requestedAt }) =>
          context.type === "chat" &&
          sameChat(context, chat) &&
          Date.parse(requestedAt) >= since
      )
      .map(async (held) => {
        // Shown only once its turn waits on it: left out while its turn
        // still runs, as the turn's park delivers again, and once the chat
        // declined it; while that can't be checked, the cards wait for the
        // delivery's next try, as when connect can't list it.
        try {
          if (!shown.includes(held.id)) {
            await own.heldChecked(userId, held.id);
          }
        } catch (error) {
          if (
            permissionErrors.codeOf(error) !== "permission.denied" &&
            agentErrors.codeOf(error) !== "agent.busy"
          ) {
            throw error;
          }
          return [];
        }
        return [
          { at: Date.parse(held.requestedAt), view: viewOf(held, locale) },
        ];
      })
  );
  const writes = checked.flat();
  let calls: HeldAppCall[] = [];
  try {
    calls = await heldAppCallsIn(env, userId, chat.chatId, platform);
  } catch (error) {
    // Not listed while what the chat read can't be checked against what
    // was erased (`ConversationObject.heldAppCalls`): on a later turn's card then,
    // and connect's writes on this one now.
    if (agentErrors.codeOf(error) !== "agent.erasure_unchecked") {
      throw error;
    }
  }
  const toApps = calls.map((call) => ({
    at: Date.parse(call.heldAt),
    view: appViewOf(chat.chatId, call, locale),
  }));
  return [...writes, ...toApps]
    .toSorted((a, b) => a.at - b.at)
    .map(({ view }) => view);
};

/**
 * `view` as a card on `platform` shows it: its title, labels and values,
 * which the model wrote, as they will be sent, nothing cut, every
 * character nobody sees shown as an escape (`shownVisibly`), and the
 * platform's own link and mention syntax made inert (`inertOn`: on Teams
 * a space after a `]` a link would go on from), so the card shows where a
 * value leads, and no value leads anywhere from the card. What the card
 * measures to show whole is this, escapes and all.
 */
export const inertView = (
  platform: string,
  view: HeldWriteView
): HeldWriteView => {
  const inert = (text: string) => inertOn(platform)(shownVisibly(text));
  return {
    ...view,
    title: inert(view.title),
    ...(view.where === undefined ? {} : { where: inert(view.where) }),
    values: view.values.map(({ label, value }) => ({
      label: inert(label),
      value: inert(value),
    })),
  };
};
