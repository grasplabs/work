import { connectErrors } from "@grasp-os/shared/connect";
import { sha256Hex } from "@grasp-os/shared/encoding";
import {
  homePreferencesErrors,
  hasDraft,
} from "@grasp-os/shared/home-preferences";
import type {
  followUpSchema,
  HomePrepared,
  HomeRecipients,
  sendReplySchema,
} from "@grasp-os/shared/home-preferences";
import { hasUnresolvedPlaceholders } from "@grasp-os/shared/home-skills";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { z } from "zod";

import { workspace } from "./durable-objects.ts";
import type { HomeCard, KeptPrepared } from "./home-brief-cache.ts";
import { daysAround } from "./home-brief.ts";
import {
  homeCall,
  homeReachOf,
  latestOf,
  offerStands,
  sendActionOf,
  sendInThread,
} from "./home-calls.ts";
import type { HomeReach, HomeSuite, LatestMessage } from "./home-calls.ts";
import { preparedFor, takenTimesOf } from "./home-drafts.ts";
import { withStandingDrafts } from "./home-knowledge.ts";
import { timingOf } from "./home-mail-facts.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// What a person presses on a mail card of their Home: Send, and a
// follow-up. Each press names the very draft it was made on (`revision`),
// and everything the page said is checked again here: the card is theirs,
// no gap in brackets is left, the times it offers are still free, and,
// last before it goes, the thread's latest message is still the one the
// draft answers, with everyone the reply goes to on it. home-calls.ts says
// what keeps the call itself safe.

/** The card `itemId` of `person`'s brief as they saw it, or `home.thread_moved`. */
const seenCard = async (
  env: Env,
  person: Identity,
  { itemId, revision }: { itemId: string; revision: string }
): Promise<HomeCard & { prepared: KeptPrepared }> => {
  const { userId } = person;
  const [card] = await workspace(env, personalWorkspaceId(userId)).homeCards(
    userId,
    [itemId]
  );
  if (card?.prepared?.revision !== revision) {
    throw homePreferencesErrors.create("home.thread_moved");
  }
  return { ...card, prepared: card.prepared };
};

/** Refuses with `home.thread_moved` once anything the draft of `card` rests on no longer stands. */
const requireStanding = async (
  env: Env,
  personId: string,
  card: HomeCard
): Promise<void> => {
  const [standing] = await withStandingDrafts(env, personId, [card]);
  if (standing?.prepared !== card.prepared) {
    throw homePreferencesErrors.create("home.thread_moved");
  }
};

/** Whether `body` names the times one of the drafts of `prepared` does, which its slots stand for. */
const keepsTimes = (
  { reply, options }: HomePrepared,
  body: string
): boolean => {
  const said = timingOf(body).join(" ");
  return [reply ?? "", ...options.map((option) => option.body)].some(
    (draft) => draft !== "" && timingOf(draft).join(" ") === said
  );
};

/** Refuses unless every one of `slots` is still to come and free in their own calendars. */
const requireFree = async (
  env: Env,
  person: Identity,
  reach: HomeReach,
  slots: HomePrepared["slots"]
): Promise<void> => {
  const now = new Date();
  const stands = await offerStands(slots, now, async (window) => {
    try {
      const { timeZone } = await daysAround(env, now);
      return await takenTimesOf(env, person, reach, window, timeZone);
    } catch (error) {
      log.warn("home.calendar_unread", errorFields(error));
      return null;
    }
  });
  if (stands !== "free") {
    throw homePreferencesErrors.create(
      stands === "taken" ? "home.slot_taken" : "home.calendar_unread"
    );
  }
};

type ConnectErrorCode = NonNullable<
  ReturnType<(typeof connectErrors)["codeOf"]>
>;

/** What connect answers when a call may have gone out: never sent again. */
const maybeSent: ReadonlySet<ConnectErrorCode> = new Set<ConnectErrorCode>([
  "connect.outcome_unknown",
  "connect.call_in_progress",
  "connect.answer_not_kept",
  // The same send with other words, after one whose end nobody knows: one
  // that surely failed has a key of its own (`failedHomeSend`).
  "connect.idempotency_conflict",
]);

/** What connect answers when the company or the person doesn't let Home send. */
const sendingOff: ReadonlySet<ConnectErrorCode> = new Set<ConnectErrorCode>([
  "connect.not_offered",
  "connect.class_off",
  "connect.tool_blocked",
  "connect.tool_off",
  "connect.never",
]);

export const sendFailure = (error: unknown) => {
  const code = connectErrors.codeOf(error);
  if (code === undefined || maybeSent.has(code)) {
    return "unknown";
  }
  return sendingOff.has(code) ? "off" : "refused";
};

/** A signature explicitly shown as added must still be available before
 * sending. A lookup failure hasn't attempted a send or spent its key. */
const signedBody = async (
  env: Env,
  userId: string,
  suite: HomeSuite,
  body: string,
  include: boolean | undefined
): Promise<string> => {
  if (suite.provider !== "google" || include === false) {
    return body;
  }
  const signature = await workspace(env, personalWorkspaceId(userId))
    .homeSignature(userId, suite.connectionId)
    .catch(() => null);
  if (include === true && signature === null) {
    throw homePreferencesErrors.create("home.send_failed");
  }
  return signature === null ? body : `${body}\n\n${signature}`;
};

export const clearReplyFiles = async (
  env: Env,
  userId: string,
  itemId: string,
  revision?: string
) => {
  try {
    await workspace(env, personalWorkspaceId(userId)).removeHomeAttachments(
      userId,
      revision === undefined ? { itemId } : { itemId, revision }
    );
  } catch (error) {
    log.warn("home.attachment_cleanup_failed", errorFields(error));
  }
};

const deliveryOf = (
  reach: HomeReach,
  entry: HomeCard["entry"],
  prepared: HomePrepared
) => {
  if (!reach.connections.has(entry.cites[0]?.connectionId ?? "")) {
    throw homePreferencesErrors.create("home.app_off");
  }
  const suite = reach.suites.find(
    ({ connectionId }) => connectionId === entry.cites[0]?.connectionId
  );
  const { recipients } = prepared;
  if (suite === undefined || recipients === null) {
    throw homePreferencesErrors.create("home.send_failed");
  }
  const sends = sendActionOf(suite);
  if (
    !reach.tools.some(
      ({ connectionId, action }) =>
        connectionId === suite.connectionId && action === sends
    )
  ) {
    throw homePreferencesErrors.create("home.sending_off");
  }
  return { suite, recipients };
};

const inLowerCase = (addresses: readonly string[]): string[] =>
  addresses.map((address) => address.toLowerCase());

/**
 * Who a reply goes to: `wanted`, those the card showed or whom the person
 * left in its fields. Both are only a choice among the people on the
 * message it answers, as the mailbox has them now (`latest`), never the
 * person themself: a forged, mistaken or outdated address gets nothing.
 */
const recipientsFor = (
  wanted: HomeRecipients,
  {
    suite,
    latest,
    own,
    withFiles,
  }: {
    suite: HomeSuite;
    latest: LatestMessage;
    own: ReadonlySet<string>;
    withFiles: boolean;
  }
): HomeRecipients => {
  const recipients = {
    to: inLowerCase(wanted.to),
    cc: inLowerCase(wanted.cc),
    bcc: inLowerCase(wanted.bcc),
  };
  const there = new Set(
    inLowerCase([
      ...(latest.from === null ? [] : [latest.from]),
      ...latest.replyTo,
      ...latest.to,
      ...latest.cc,
    ])
  );
  if (
    [...recipients.to, ...recipients.cc, ...recipients.bcc].some(
      (address) => own.has(address) || !there.has(address)
    )
  ) {
    throw homePreferencesErrors.create("home.recipient_not_allowed");
  }
  if (
    withFiles &&
    suite.provider === "microsoft" &&
    (latest.from === null || !recipients.to.includes(latest.from))
  ) {
    throw homePreferencesErrors.create("home.sender_required");
  }
  return recipients;
};

/** The latest message of `thread` now, or `home.send_failed` when it can't be read. */
const readLatest = async (
  ...[env, personId, suite, thread, own]: Parameters<typeof latestOf>
): Promise<LatestMessage> => {
  try {
    return await latestOf(env, personId, suite, thread, own);
  } catch (error) {
    log.warn("home.thread_unread", errorFields(error));
    throw homePreferencesErrors.create("home.send_failed");
  }
};

/**
 * Sends `person`'s reply on a card, in its thread and to the people the
 * card showed, or those of them they chose. Throws the `home.*` code of what stopped it, with nothing
 * sent, but for `home.send_unknown`, after which it may have been.
 */
export const sendReply = async (
  env: Env,
  person: Identity,
  {
    itemId,
    revision,
    body,
    declines,
    anyway,
    includeSignature,
    attachmentIds = [],
    recipients: chosen,
  }: z.output<typeof sendReplySchema>
): Promise<void> => {
  const { userId } = person;
  const own = workspace(env, personalWorkspaceId(userId));
  const card = await seenCard(env, person, { itemId, revision });
  const { entry, prepared, attempt } = card;
  if (!hasDraft(prepared)) {
    throw homePreferencesErrors.create("home.invalid_reply");
  }
  if (hasUnresolvedPlaceholders(body)) {
    throw homePreferencesErrors.create("home.placeholder_left");
  }
  const reach = await homeReachOf(env, person);
  const { suite, recipients: shown } = deliveryOf(reach, entry, prepared);
  if (!declines && !anyway && prepared.slots.length > 0) {
    if (!keepsTimes(prepared, body)) {
      throw homePreferencesErrors.create("home.times_changed");
    }
    await requireFree(env, person, reach, prepared.slots);
  }
  const message = await signedBody(env, userId, suite, body, includeSignature);
  // A missing file fails before any write, so it never consumes an attempt.
  const files =
    attachmentIds.length === 0
      ? undefined
      : await own.homeAttachments(userId, card, revision, attachmentIds);
  // Read last, after all that takes time: nothing but the send itself
  // comes between this look at the conversation, and at what the reply
  // rests on, and the reply.
  const [latest] = await Promise.all([
    readLatest(env, userId, suite, entry.thread, reach.own),
    requireStanding(env, userId, card),
  ]);
  if (!(await preparedFor(prepared, latest))) {
    await own.dropHomeCard(userId, entry.key, revision);
    throw homePreferencesErrors.create("home.thread_moved");
  }
  const recipients = recipientsFor(chosen ?? shown, {
    suite,
    latest,
    own: reach.own,
    withFiles: attachmentIds.length > 0,
  });
  try {
    await sendInThread(env, userId, suite, {
      thread: entry.thread,
      latest,
      recipients,
      body: message,
      files,
      attempt,
    });
  } catch (error) {
    const code = connectErrors.codeOf(error);
    log.warn("home.send_failed", { code: code ?? "unexpected" });
    const failure = sendFailure(error);
    if (failure === "unknown") {
      throw homePreferencesErrors.create("home.send_unknown");
    }
    await own.failedHomeSend(userId, entry.key, attempt);
    throw homePreferencesErrors.create(
      failure === "off" ? "home.sending_off" : "home.send_failed"
    );
  }
  // An uncertain outcome must keep the original files for the same key.
  // Once sent, cleanup failure cannot turn success into another send.
  await clearReplyFiles(env, userId, itemId, revision);
};

/** Carries out the follow-up `person` pressed on a card, exactly as it was shown, once. */
export const runFollowUp = async (
  env: Env,
  person: Identity,
  { itemId, revision, index }: z.output<typeof followUpSchema>
): Promise<void> => {
  const card = await seenCard(env, person, { itemId, revision });
  const { entry, state, prepared } = card;
  const action = prepared.followUps[index];
  if (action === undefined) {
    throw homePreferencesErrors.create("home.thread_moved");
  }
  if (action.done) {
    return;
  }
  // As it is now, not as it was when the draft was made: an app switched
  // off since, or a tool turned off, does nothing more.
  const { connections, tools } = await homeReachOf(env, person);
  if (
    !connections.has(action.connectionId) ||
    !connections.has(entry.cites[0]?.connectionId ?? "") ||
    !tools.some(
      ({ connectionId, action: tool }) =>
        connectionId === action.connectionId && tool === action.tool
    )
  ) {
    throw homePreferencesErrors.create("home.app_off");
  }
  await requireStanding(env, person.userId, card);
  try {
    await homeCall(env, {
      personId: person.userId,
      connectionId: action.connectionId,
      action: action.tool,
      input: z.record(z.string(), z.unknown()).parse(JSON.parse(action.input)),
      press: `home-follow-up:${await sha256Hex(
        JSON.stringify([person.userId, entry.key, revision, index])
      )}`,
    });
  } catch (error) {
    log.warn("home.follow_up_failed", {
      code: connectErrors.codeOf(error) ?? "unexpected",
    });
    throw homePreferencesErrors.create("home.follow_up_failed");
  }
  await workspace(env, personalWorkspaceId(person.userId)).finishHomeFollowUp(
    person.userId,
    { key: entry.key, state, revision, index }
  );
};
