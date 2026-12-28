import { agentErrors } from "@grasp-os/shared/agent";
import { connectErrors, wasTaken } from "@grasp-os/shared/connect";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { isExpectedError } from "@grasp-os/shared/errors";
import type { HeldCall, PendingAction } from "@grasp-os/shared/held-actions";
import type { ChatRef } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ActionEvent, StateAdapter } from "chat";

import { heldCallOf } from "../chat/assistant/connections.ts";
import { chatAgentId } from "../chat/assistant/scope.ts";
import {
  confirmHeldAppCall,
  declineHeldAppCall,
  ownChat,
  shownAppCalls,
} from "../chat/held/app-calls.ts";
import type { HeldAppCallEnd } from "../chat/held/calls.ts";
import {
  askChatAfter,
  confirmPendingAction,
  declinePendingAction,
} from "../connections/held-actions/pending-actions.ts";
import { memberOf } from "../connections/person.ts";
import { appLocale } from "./answer.ts";
import {
  cancelAction,
  confirmAction,
  confirmableOn,
  heldWritesCard,
  pressOf,
  wholeAlone,
} from "./cards.tsx";
import type {
  HeldWritesCard,
  HeldWriteView,
  Press,
  PressLine,
  PressOutcome,
  WriteState,
} from "./cards.tsx";
import { appViewOf, heldAppCallsIn, inertView, viewOf } from "./held.ts";
import { pressedChanges } from "./stephen-requests.ts";
import { channelThreadFound } from "./threads.ts";
import { say } from "./words.ts";
import type { ChannelLocale } from "./words.ts";

// A press on a card of held writes (cards.tsx `heldWritesCard`), on a chat
// platform (Teams, and Slack the same way): D2, "a verified Teams press
// confirms exactly the held writes on its card, once". The press is the person's yes, for exactly what the
// card showed and nothing else; Cancel is their no.
//
// What could go wrong, and what stops each. Each names the threat model's
// id once it has one (GRA-700: `[GRA-700 P?]` until then).
//
// - [GRA-700 P?] A press anyone could forge or send for someone else. A
//   press comes through the door like a message (webhook.ts): signed by the
//   platform for the client's bot, from the client's tenant, in the
//   sender's own private chat, from a member known by the id the platform
//   verified. `userId` is that member; nothing in the press names who
//   presses.
// - [GRA-700 P?] Another person's card. A held write waits for one person
//   (`onBehalfOf`), and connect finds, and confirms, only that person's own
//   (`pendingAction`, `confirmAction`): another's ids run nothing.
// - [GRA-700 P?] Another conversation's write. A press decides only what
//   was held in the conversation it was pressed in (`stillAsShown`), as a
//   chat's own card in Grasp decides only that chat's.
// - [GRA-700 P?] A press that runs more, or other, than the card showed.
//   The press carries the card's writes' ids and input hashes; every one
//   must still be held, with that very hash, before any runs, and connect
//   checks the hash again as it takes each (`connect.pending_changed`).
//   Nothing outside the press's list runs.
// - [GRA-700 P?] A second press, or the platform sending the press again.
//   The door takes each activity once (its id), and a card is pressed once
//   (`pressed`, by the card's message): a second press, Confirm or Cancel,
//   runs nothing and says so. Connect takes each held write at most once
//   besides.
// - [GRA-700 P?] A write that changed, went or was decided elsewhere since
//   the card showed it (in Grasp's own app, or by a drop). Then nothing on
//   the card runs: the card says it changed, and the person asks again.
// - [GRA-700 P?] A failure part way. The writes run in the card's order and
//   stop at the first that fails, or whose outcome is unknown: the rest
//   are declined, nothing after runs, and the card says so, whether the
//   one that stopped it was a connection's write or an App's. One a
//   connection's pause refused before connect took it still waits, with
//   the rest: the card says so, and a new card, pressed on its own, offers
//   exactly those again, each checked again as it runs. Connect checks the
//   pause again once it has taken one (its credential read); that one
//   failed, as any other. A press its conversation couldn't check before
//   anything on the card was decided leaves the card as it was, to press
//   again, and isn't kept; one after others ran declines it with the rest.
//   So does a Cancel whose decline didn't go through.
// - [GRA-700 P?] A card from before Settings › Chat apps had him only
//   answer here. Each write asks again as it is confirmed
//   (stephen-reach.ts `requireActs`): it and the rest are declined unrun,
//   as the system's decline, so none runs should he be let to do things
//   again, and the card says so.
// - [GRA-700 P?] The platform giving up and resending. The door answers at
//   once; the writes run after, as the request's background work, and the
//   card is edited in place as each ends.
//
// A write to an App held in the chat (chat/held/app-calls.ts, GRA-1929; its
// threat model is on the issue) is on the same card and decided by the
// same press, through the functions Grasp's own chat decides one by: the
// press names its chat, which must be the presser's own, come through this
// platform, and hold it still waiting with the hash the card showed; it is
// decided once, in the chat's object's write that takes it, with its person's
// authority checked again as it runs.
//
// Every decision of the person's on a connection's write is connect's to
// record, by them, `via` the platform; one on a write to an App the
// chat's object's, as in Grasp.

/** How long a card is remembered as pressed: past any write's life. */
export const pressedTtlMs = 30 * 24 * 60 * 60 * 1000;

const secondsInMinute = 60;

/** What marks a card pressed, by its message: one press runs, once. */
export const pressedKey = (
  platform: string,
  { threadId, messageId }: Pick<ActionEvent, "threadId" | "messageId">
): string => `press:${platform}:${threadId}:${messageId}`;

/** A press on a card, as the door hands it on, from a verified member. */
export interface CardPress {
  platform: "teams" | "slack";
  /** The member who pressed, as the door verified them. */
  userId: string;
  event: ActionEvent;
  state: StateAdapter;
}

/** The card as it stands, edited in place. */
const editCard = async (
  event: ActionEvent,
  card: Parameters<typeof heldWritesCard>[0]
): Promise<void> => {
  try {
    await event.adapter.editMessage(
      event.threadId,
      event.messageId,
      heldWritesCard(card)
    );
  } catch (error) {
    log.warn("channel.card_edit_failed", errorFields(error));
  }
};

/** Says one line where the card was pressed. */
export const sayThere = async (
  event: ActionEvent,
  line:
    | "alreadyAnswered"
    | "cardTooLong"
    | "changedSince"
    | "expired"
    | "failed"
    | "heldLater"
    | "removed"
    | "undoFailed",
  locale: ChannelLocale
): Promise<void> => {
  try {
    await event.adapter.postMessage(event.threadId, say(line, locale));
  } catch (error) {
    log.warn("channel.line_failed", errorFields(error));
  }
};

/** A write the card showed, as it is still held: connect's, or one to an App. */
type StillHeld = { view: HeldWriteView; at: number } & (
  | { held: PendingAction }
  | { chatId: string }
);

/**
 * The conversation of `userId`'s a press on `platform` in thread `threadId`
 * was made in, as the door keeps it (threads.ts): that thread's;
 * on Slack, where a card's press names the card's own thread, else the
 * direct message's, which is its channel (slack-webhook.ts `slackThreadOf`).
 */
const pressedIn = async (
  env: Env,
  userId: string,
  platform: CardPress["platform"],
  threadId: string
): Promise<ChatRef | undefined> =>
  (await channelThreadFound(env, { userId, platform, threadId })) ??
  (platform === "slack"
    ? await channelThreadFound(env, {
        userId,
        platform,
        threadId: threadId.replace(/[^:]*$/u, ""),
      })
    : undefined);

/** Whether a connection's write `held` was held in conversation `here`. */
const heldHere = (held: PendingAction, here: ChatRef): boolean =>
  held.context.type === "chat" &&
  held.context.workspaceId === here.workspaceId &&
  held.context.chatId === here.chatId;

/**
 * The card's writes as they are still held for the person in `here`, the
 * conversation the card was pressed in, each with the hash the card
 * showed, in the card's order, as the card shows them on `platform` in
 * `locale`; null when any isn't: gone, decided, lapsed, another's, from
 * another conversation or channel, or changed.
 */
const stillAsShown = async (
  env: Env,
  {
    userId,
    person,
    here,
  }: { userId: string; person: ConnectionPerson; here: ChatRef },
  press: Press,
  { platform, locale }: { platform: string; locale: ChannelLocale }
): Promise<StillHeld[] | null> => {
  const held: StillHeld[] = [];
  for (const { id, inputHash, chatId } of press.writes) {
    if (chatId === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- in the card's order
      const found = await env.CONNECT.pendingAction({ person, id });
      if (found?.inputHash !== inputHash || !heldHere(found, here)) {
        return null;
      }
      held.push({
        held: found,
        view: inertView(platform, viewOf(found, locale)),
        at: Date.parse(found.requestedAt),
      });
      continue;
    }
    if (chatId !== here.chatId) {
      return null;
    }
    // oxlint-disable-next-line no-await-in-loop -- in the card's order
    const calls = await heldAppCallsIn(env, userId, chatId, platform);
    const call = calls.find((each) => each.id === id);
    if (call?.requestHash !== inputHash) {
      return null;
    }
    held.push({
      chatId,
      view: inertView(platform, appViewOf(chatId, call, locale)),
      at: Date.parse(call.heldAt),
    });
  }
  return held;
};

/**
 * The order writes run in, as their card lists them (held.ts
 * `turnHeldWrites`): by when each was held, a connection's write first on
 * a tie, then by id. Among writes to an App that is exactly the order
 * asked (each held later than the one before: `ConversationObject.holdAppCall`);
 * across a connection's write and an App's it is by time.
 */
const inOrderAsked = (one: StillHeld, other: StillHeld): number => {
  if (one.at !== other.at) {
    return one.at - other.at;
  }
  const oneIsApp = "chatId" in one;
  if (oneIsApp !== "chatId" in other) {
    return oneIsApp ? 1 : -1;
  }
  if (one.view.id === other.view.id) {
    return 0;
  }
  return one.view.id < other.view.id ? -1 : 1;
};

/**
 * Why a Confirm on `held` (a press's writes, as held now) can't run, or
 * null when it can. A card to confirm carries the prefix, in the order
 * asked, of its turn's writes that lay out whole together
 * (cards.tsx `heldWritesCards`); a press can't name the turn it is of, so
 * its writes are held to what such a prefix guarantees:
 * - they lay out whole together on one card, measured as a card to
 *   confirm is (`confirmableOn`), else `cardTooLong`;
 * - they are of one chat, and no write to an App of that chat that still
 *   waits, asked before the last of them, is left out, unless no card can
 *   show it whole (it can never be confirmed): else `heldLater`. So no
 *   write runs ahead of a write to an App asked before it that could still
 *   be confirmed. A connection's write is listed only by the turn that
 *   held it, so a later turn's press can't leave one out.
 */
const notConfirmable = async (
  env: Env,
  userId: string,
  held: readonly StillHeld[],
  card: { platform: string; locale: ChannelLocale }
): Promise<"cardTooLong" | "heldLater" | null> => {
  const writes = held.map(({ view }) => view);
  if (!confirmableOn({ ...card, writes })) {
    return "cardTooLong";
  }
  const chats = new Set(
    held.map((write) => {
      if ("chatId" in write) {
        return write.chatId;
      }
      const { context } = write.held;
      return context.type === "chat" ? context.chatId : null;
    })
  );
  const [chatId] = chats;
  if (chats.size !== 1 || chatId === undefined || chatId === null) {
    return "heldLater";
  }
  const last = Math.max(...held.map(({ at }) => at));
  const named = new Set(writes.map(({ id }) => id));
  const waiting = await heldAppCallsIn(env, userId, chatId, card.platform);
  const leftOut = waiting.some(
    (call) =>
      Date.parse(call.heldAt) < last &&
      !named.has(call.id) &&
      wholeAlone(
        card,
        inertView(card.platform, appViewOf(chatId, call, card.locale))
      )
  );
  return leftOut ? "heldLater" : null;
};

/**
 * Why a confirmed write ran nothing, if `error` says it didn't: its day
 * ended as it was pressed, connect declining it unrun (`expired`); it
 * changed or went since the card showed it (`changedSince`); or Stephen
 * only answers here (`answersOnly`).
 */
const unrunAs = (
  error: unknown
): "expired" | "changedSince" | "answersOnly" | undefined => {
  const code = connectErrors.codeOf(error);
  if (code === "connect.pending_expired") {
    return "expired";
  }
  if (agentErrors.codeOf(error) === "agent.answers_only") {
    return "answersOnly";
  }
  return code === "connect.pending_changed" ||
    agentErrors.codeOf(error) === "agent.held_call_not_found"
    ? "changedSince"
    : undefined;
};

/**
 * The line for a confirmed write that failed for a cause it can name, by
 * its code; any other failure says only that one change didn't work
 * (`stopped`).
 */
const stopReasons: Readonly<Record<string, PressLine>> = {
  "connect.action_failed": "stoppedRefused",
  "connect.server_unavailable": "stoppedUnavailable",
  // Refused before anything was sent, its list read again at the next
  // need (connect's mcp/mcp-connectors.ts): trying again can work.
  "connect.server_changed": "stoppedUnavailable",
  "connect.server_unsupported": "stoppedUnsupported",
  "connect.connection_inactive": "stoppedConnection",
  "connect.connection_not_found": "stoppedConnection",
  "connect.not_offered": "stoppedNotAllowed",
  "connect.class_off": "stoppedNotAllowed",
  "connect.class_unknown": "stoppedNotAllowed",
  "connect.tool_blocked": "stoppedNotAllowed",
  "connect.tool_off": "stoppedNotAllowed",
  "connect.tool_not_read_only": "stoppedNotAllowed",
  "connect.tool_paid": "stoppedNotAllowed",
  "connect.never": "stoppedNotAllowed",
  "connect.mailbox_not_pointed": "stoppedNotAllowed",
  "permission.denied": "stoppedNotAllowed",
  "permission.person_inactive": "stoppedNotAllowed",
  "agent.held_call_failed": "stoppedApp",
};

/**
 * `stopReasons`' line for `error`, or `stopped`. A service turned a change
 * down only when it said something (`details.output`): connect's own
 * unexpected failure after it took the call is `connect.action_failed`
 * too, with nothing from any service (`markTaken`).
 */
const stopLineOf = (error: unknown): PressLine => {
  if (!isExpectedError(error) || !Object.hasOwn(stopReasons, error.code)) {
    return "stopped";
  }
  if (
    error.code === "connect.action_failed" &&
    typeof error.details?.output !== "string"
  ) {
    return "stopped";
  }
  return stopReasons[error.code] ?? "stopped";
};

/**
 * How confirmed write `write` that failed ended, as its card shows it. One
 * a connection's pause refused before connect took it
 * (`connect.rate_limited`, not `wasTaken`) still waits, to confirm again
 * in the `minutes` the pause has left, as connect said them. One that
 * lapsed or changed meanwhile ran nothing, which the card says only when
 * no write before it on the card ran (`ranBefore`); else it says the press
 * stopped there, or, where Stephen only answers, that he may not make it.
 */
const failedAs = (
  error: unknown,
  write: StillHeld,
  ranBefore: boolean
):
  | { state: "held"; again: { minutes: number } }
  | { state: Exclude<WriteState, "held">; outcome: PressLine } => {
  const code = connectErrors.codeOf(error);
  if (code === "connect.rate_limited" && !wasTaken(error) && "held" in write) {
    const seconds = isExpectedError(error)
      ? error.details?.retryAfterSeconds
      : undefined;
    return {
      state: "held",
      again: {
        minutes:
          typeof seconds === "number"
            ? Math.max(Math.ceil(seconds / secondsInMinute), 1)
            : 1,
      },
    };
  }
  if (code === "connect.outcome_unknown") {
    return { state: "unknown", outcome: "unknownOutcome" };
  }
  const unrun = unrunAs(error);
  if (unrun !== undefined) {
    const stopped = unrun === "answersOnly" ? "stoppedNotAllowed" : "stopped";
    return { state: "notRun", outcome: ranBefore ? stopped : unrun };
  }
  return { state: "failed", outcome: stopLineOf(error) };
};

/**
 * Confirms, or with `confirm` false declines, one write of the card, as
 * `identity`, `via` `platform`; `unrun`, why one declined was left unrun,
 * which its chat is told (connections/held-actions/pending-actions.ts
 * `Decided`).
 */
const decide = async (
  env: Env,
  identity: Identity,
  platform: string,
  write: StillHeld,
  confirm: boolean,
  unrun?: "skipped" | "answersOnly"
): Promise<void> => {
  const { id, inputHash } = write.view;
  if ("chatId" in write) {
    const where = { chatId: write.chatId, via: platform };
    await (confirm
      ? confirmHeldAppCall(env, identity, where, id, inputHash)
      : declineHeldAppCall(env, identity, where, id, unrun));
    return;
  }
  try {
    await (confirm
      ? confirmPendingAction(env, identity, id, inputHash, { via: platform })
      : declinePendingAction(env, identity, id, {
          via: platform,
          ...(unrun === undefined ? {} : { unrun }),
        }));
  } finally {
    // Its chat asks connect after it, as the chat's card in Grasp has it
    // do: connect's word to it may have been lost.
    const { context } = write.held;
    if (context.type === "chat") {
      const { workspaceId, chatId } = context;
      await askChatAfter(env, { workspaceId, chatId }, identity.userId);
    }
  }
};

/**
 * How a write on a card ended elsewhere than on it, as the card shows it,
 * and the foot that says so of a card whose every write ended the same.
 */
interface Ended {
  state: Exclude<WriteState, "held" | "running" | "skipped">;
  line?: "allDone" | "cancelled" | "expired";
}

/**
 * How a connection's write ended, by connect's one record of it: none
 * while it waits or is being sent, nor for a state this card can't say
 * truly, which leaves the card as it was: one of unknown outcome that its
 * person resolved is such, as its record doesn't say what they said.
 */
const connectionEnds: Record<HeldCall["state"], Ended | undefined> = {
  waiting: undefined,
  sending: undefined,
  done: { state: "done", line: "allDone" },
  declined: { state: "notRun", line: "cancelled" },
  expired: { state: "notRun", line: "expired" },
  unknown: { state: "unknown" },
  failed: { state: "failed" },
  resolved: undefined,
};

/**
 * How a write to an App ended, by its chat's record of it. One confirmed
 * ran, but its record keeps nothing of how: where to check is said. One
 * withdrawn as what its chat read was erased keeps no name to show.
 */
const appEnds: Record<HeldAppCallEnd, Ended | undefined> = {
  confirmed: { state: "unknown" },
  declined: { state: "notRun", line: "cancelled" },
  lapsed: { state: "notRun", line: "expired" },
  withdrawn: undefined,
};

/**
 * Write `write` of a card pressed in conversation `here` of `userId` as its
 * own record says it ended, the way the card then shows it, on `platform`
 * in `locale`: by its name and where it goes, without the values no record
 * keeps once it ended. A connection's by connect's one record of it
 * (`heldCallOf`), which only connect's clock ends with its day; one to an
 * App by its chat's. None while it waits or is sent, nor for one that
 * can't be read or shown.
 */
const endedOf = async (
  env: Env,
  {
    userId,
    here,
    platform,
    locale,
  }: { userId: string; here: ChatRef; platform: string; locale: ChannelLocale },
  { id, inputHash, chatId }: Press["writes"][number]
): Promise<{ view: HeldWriteView; end: Ended } | undefined> => {
  try {
    if (chatId === undefined) {
      const scope = { agentId: chatAgentId, personId: userId, ...here };
      const call = await heldCallOf(env, scope, id);
      const end = connectionEnds[call.state];
      if (end === undefined) {
        return undefined;
      }
      const where =
        call.connectionName === null ? {} : { where: call.connectionName };
      const view = {
        id,
        inputHash,
        ...where,
        title: call.title ?? call.action,
      };
      return {
        view: inertView(platform, { ...view, values: [], state: end.state }),
        end,
      };
    }
    if (chatId !== here.chatId) {
      return undefined;
    }
    const ended = await ownChat(env, userId, chatId, platform).heldAppCallEnded(
      userId,
      platform,
      id,
      Date.now()
    );
    const end = ended === undefined ? undefined : appEnds[ended.status];
    if (ended === undefined || end === undefined) {
      return undefined;
    }
    const [call] = await shownAppCalls(env, [ended.row]);
    if (call === undefined) {
      return undefined;
    }
    const view = appViewOf(chatId, call, locale);
    return {
      view: inertView(platform, { ...view, values: [], state: end.state }),
      end,
    };
  } catch (error) {
    log.warn("channel.held_unread", errorFields(error));
    return undefined;
  }
};

/**
 * Why a press on writes that no longer all wait as its card showed them
 * (`stillAsShown`) in conversation `here` of `userId` runs nothing, as each
 * write's own record says (`endedOf`): `expired` once every one ended
 * with its day; else `changedSince`, as for one decided, changed or gone,
 * or that ran or may have. With the card as it ended, once every write on
 * it did: each as it ended, its foot said only when true of every write,
 * else each saying how it ended itself; one of unknown outcome always
 * says to check it, and where when it is the only one.
 */
const goneAs = async (
  env: Env,
  card: {
    userId: string;
    here: ChatRef;
    platform: string;
    locale: ChannelLocale;
  },
  press: Press
): Promise<{ why: "expired" | "changedSince"; ended?: HeldWritesCard }> => {
  const ends = await Promise.all(
    press.writes.map(async (write) => await endedOf(env, card, write))
  );
  // Expired only when every write on it did: else one ran, or may have.
  const why = ends.every((each) => each?.end.line === "expired")
    ? "expired"
    : "changedSince";
  const writes = ends.flatMap((each) =>
    each === undefined ? [] : [each.view]
  );
  if (writes.length !== ends.length) {
    return { why };
  }
  const lines = new Set(ends.map((each) => each?.end.line));
  const [line] = lines;
  let outcome: PressLine | undefined = lines.size === 1 ? line : undefined;
  if (writes.some(({ state }) => state === "unknown")) {
    outcome = "unknownOutcome";
  }
  return {
    why,
    ended: {
      locale: card.locale,
      platform: card.platform,
      writes,
      ...(outcome === undefined ? {} : { outcome }),
    },
  };
};

/**
 * Declines each of `held`, one at a time, each marked on its card as not
 * run: `skipped` as an earlier write on it failed, or `answersOnly` as
 * Stephen only answers here. False when any decline failed.
 */
const declineEach = async (
  env: Env,
  identity: Identity,
  platform: string,
  held: readonly StillHeld[],
  unrun?: "skipped" | "answersOnly"
): Promise<boolean> => {
  let declined = true;
  for (const write of held) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, each recorded
      await decide(env, identity, platform, write, false, unrun);
    } catch (error) {
      declined = false;
      log.warn("channel.decline_failed", errorFields(error));
    }
    write.view.state = unrun === "skipped" ? "skipped" : "notRun";
  }
  return declined;
};

/**
 * Offers `waiting`, the writes a connection's pause left waiting on a
 * pressed card, on a new card with a press of its own, warning of what the
 * pressed one did (`check`, which its press carries): whether it could be
 * posted. Where it couldn't, no card can confirm them, so they are
 * declined: asking again holds them once, never twice.
 */
const offerAgain = async (
  env: Env,
  {
    identity,
    platform,
    locale,
    event,
  }: {
    identity: Identity;
    platform: string;
    locale: ChannelLocale;
    event: ActionEvent;
  },
  waiting: readonly StillHeld[],
  check: Press["check"]
): Promise<boolean> => {
  try {
    await event.adapter.postMessage(
      event.threadId,
      heldWritesCard({
        locale,
        platform,
        writes: waiting.map(({ view }) => view),
        ...(check === undefined ? {} : { check }),
      })
    );
    return true;
  } catch (error) {
    log.warn("channel.card_post_failed", errorFields(error));
  }
  for (const write of waiting) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one at a time, each recorded
      await decide(env, identity, platform, write, false);
    } catch (error) {
      log.warn("channel.decline_failed", errorFields(error));
    }
  }
  return false;
};

/**
 * The writes `press` names, as they still wait for the member who pressed,
 * in the order asked (`inOrderAsked`), when it is theirs to run, and who
 * they are; else nothing, with why said where it was pressed. Pressed
 * before by its person, nothing more runs. A press is marked only once it
 * is known to be its person's on what still waits for them, and, to
 * `confirm`, what a card to confirm could carry (`notConfirmable`): so
 * nobody else's press locks them out, nor a press refused or that
 * couldn't be checked (it throws then, marking nothing); of two at once,
 * the second stops.
 */
const theirsToRun = async (
  env: Env,
  { platform, userId, event, state }: CardPress,
  {
    press,
    locale,
    confirm,
  }: { press: Press; locale: ChannelLocale; confirm: boolean }
): Promise<{ identity: Identity; held: StillHeld[] } | undefined> => {
  const pressed = pressedKey(platform, event);
  if ((await state.get(pressed)) !== null) {
    await sayThere(event, "alreadyAnswered", locale);
    return undefined;
  }
  const member = await memberOf(env, userId);
  if (member === null) {
    await sayThere(event, "removed", locale);
    return undefined;
  }
  const { identity, person } = member;
  // The conversation it was pressed in, whose writes alone it decides.
  const here = await pressedIn(env, userId, platform, event.threadId);
  const named =
    here === undefined
      ? null
      : await stillAsShown(env, { userId, person, here }, press, {
          platform,
          locale,
        });
  if (here === undefined || named === null) {
    // Gone: lapsed and declined by connect's clock, or decided or changed;
    // or not theirs to press. Its conversation asks connect after what it
    // waits on, should it have heard nothing of it (a drop, a word lost).
    let why: "expired" | "changedSince" = "changedSince";
    if (here !== undefined) {
      const gone = await goneAs(env, { userId, here, platform, locale }, press);
      ({ why } = gone);
      await askChatAfter(env, here, userId);
      // Pressed meanwhile by a press that ran it: its edits stand.
      if ((await state.get(pressed)) !== null) {
        await sayThere(event, "alreadyAnswered", locale);
        return undefined;
      }
      if (gone.ended !== undefined) {
        // Every write on it ended: the card shows how, nothing left to press.
        await editCard(event, gone.ended);
      }
    }
    log.info("channel.press_refused", { platform, reason: why });
    await sayThere(event, why, locale);
    return undefined;
  }
  // As their card lists them, whatever order the press names them in.
  const held = named.toSorted(inOrderAsked);
  // Confirm only what a card to confirm could carry: a press sent with a
  // card's writes that has Cancel alone runs nothing.
  const refused = confirm
    ? await notConfirmable(env, userId, held, { platform, locale })
    : null;
  if (refused !== null) {
    log.info("channel.press_refused", { platform, reason: refused });
    await sayThere(event, refused, locale);
    return undefined;
  }
  if (!(await state.setIfNotExists(pressed, true, pressedTtlMs))) {
    await sayThere(event, "alreadyAnswered", locale);
    return undefined;
  }
  return { identity, held };
};

/**
 * Runs a press on a card of held writes: Confirm runs exactly the card's
 * writes, in order, once, stopping at the first that fails, connect
 * refusing one whose day ended by its own clock (`unrunAs`); Cancel
 * declines them. Anything else, or a card pressed before, runs nothing.
 */
export const pressCard = async (
  env: Env,
  { platform, userId, event, state }: CardPress
): Promise<void> => {
  const confirming = event.actionId === confirmAction;
  if (!confirming && event.actionId !== cancelAction) {
    return;
  }
  const locale = appLocale(event.raw);
  // Not what this release's cards carry (`pressOf`): a card of an older
  // release, or none of ours. Nothing runs, and the person asks again.
  const press = pressOf(event.value);
  if (press === null) {
    log.info("channel.press_refused", { platform, reason: "unreadable" });
    await sayThere(event, "changedSince", locale);
    return;
  }
  let pressed: Awaited<ReturnType<typeof theirsToRun>>;
  try {
    pressed = await theirsToRun(
      env,
      { platform, userId, event, state },
      { press, locale, confirm: confirming }
    );
  } catch (error) {
    // Not checked, so nothing was decided: the card stays to press again.
    log.warn("channel.press_unchecked", { platform, ...errorFields(error) });
    await sayThere(event, "failed", locale);
    return;
  }
  if (pressed === undefined) {
    return;
  }
  const { identity, held } = pressed;
  // As the card showed them, what the model wrote inert (held.ts).
  const writes: HeldWriteView[] = held.map(({ view }) => view);
  const shown = (outcome?: PressOutcome) => ({
    locale,
    platform,
    writes,
    ...(outcome === undefined ? {} : { outcome }),
  });
  if (!confirming) {
    if (!(await declineEach(env, identity, platform, held))) {
      // Not declined: the card stays as it was, to press again, and the
      // press isn't kept, as for a Confirm that couldn't be checked.
      await state.delete(pressedKey(platform, event));
      await sayThere(event, "failed", locale);
      return;
    }
    await editCard(event, shown("cancelled"));
    return;
  }
  for (const [index, write] of writes.entries()) {
    const still = held[index];
    if (still === undefined) {
      break;
    }
    write.state = "running";
    // oxlint-disable-next-line no-await-in-loop -- the card ticks as each runs
    await editCard(event, shown());
    try {
      // oxlint-disable-next-line no-await-in-loop -- in order, stopping at a failure
      await decide(env, identity, platform, still, true);
      write.state = "done";
    } catch (error) {
      // Its conversation couldn't check it (`agent.erasure_unchecked`), or
      // its turn hasn't come to wait on it yet (`agent.busy`), so nothing
      // of it was taken.
      const code = agentErrors.codeOf(error);
      const unchecked =
        code === "agent.erasure_unchecked" || code === "agent.busy";
      if (unchecked && index === 0) {
        // Nothing on the card was decided: it shows what it showed, to
        // press again, and the press isn't kept.
        write.state = "held";
        log.info("channel.press_unchecked", {
          platform,
          ...errorFields(error),
        });
        // oxlint-disable-next-line no-await-in-loop -- once, then out
        await state.delete(pressedKey(platform, event));
        // oxlint-disable-next-line no-await-in-loop -- once, then out
        await editCard(event, {
          ...shown(),
          ...(press.check === undefined ? {} : { check: press.check }),
        });
        // oxlint-disable-next-line no-await-in-loop -- once, then out
        await sayThere(event, "failed", locale);
        return;
      }
      const ended = failedAs(error, still, index > 0);
      write.state = ended.state;
      if (ended.state === "held") {
        // Nothing of it was taken: it and the rest still wait, offered
        // again (`offerAgain`), as this card then says.
        const waiting = held.slice(index);
        log.info("channel.press_paused", {
          platform,
          waiting: waiting.length,
          ...errorFields(error),
        });
        // oxlint-disable-next-line no-await-in-loop -- once, then out
        const newCard = await offerAgain(
          env,
          { identity, platform, locale, event },
          waiting,
          press.check
        );
        // oxlint-disable-next-line no-await-in-loop -- once, then out
        await editCard(
          event,
          shown({ waiting: waiting.length, newCard, ...ended.again })
        );
        return;
      }
      const { outcome } = ended;
      // The rest ran nothing, as the card says: declined, so none of them
      // waits on behind a card that ended, whether a connection's or an
      // App's comes first; and so is one that couldn't be checked after
      // others on the card ran, and one refused as Stephen only answers
      // here: neither was taken.
      const answersOnly = code === "agent.answers_only";
      // oxlint-disable-next-line no-await-in-loop -- once, then out
      await declineEach(
        env,
        identity,
        platform,
        held.slice(unchecked || answersOnly ? index : index + 1),
        answersOnly ? "answersOnly" : "skipped"
      );
      write.state = ended.state;
      log.warn("channel.press_stopped", {
        platform,
        outcome,
        ...errorFields(error),
      });
      // The request the card is for keeps that its change didn't work: one
      // request with the answer that showed it, never a second. A
      // connection's change, which its tools name by action; a write to an
      // App is counted as the App's look-up (stephen-requests.ts).
      if ("held" in still) {
        // oxlint-disable-next-line no-await-in-loop -- once, then out
        await pressedChanges(env, {
          userId,
          writeId: write.id,
          action: still.held.action,
        });
      }
      // oxlint-disable-next-line no-await-in-loop -- once, then out
      await editCard(event, shown(outcome));
      return;
    }
  }
  await editCard(event, shown("allDone"));
};
