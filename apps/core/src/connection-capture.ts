import { delegateActorOf } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import type { ConnectResult } from "@grasp-os/shared/connect";
import { errorFields, log } from "@grasp-os/shared/log";
import { redact } from "@grasp-os/shared/redact";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { keepAuditEvent } from "./audit-outbox.ts";
import { addSource } from "./brain/index.ts";
import type { SourceReaders, SourceRef } from "./brain/index.ts";
import { captureGroupOf } from "./brain/origins.ts";
import { captureIdAt, consentOf } from "./capture-generations.ts";
import type { Consent } from "./capture-generations.ts";
import { chatAuthority } from "./chat/assistant/scope.ts";
import type { AgentScope } from "./chat/assistant/scope.ts";
import { captureIdOf, sharedReadHashOf } from "./connection-capture-key.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { nativeItemReads } from "./native-tool-classes.gen.ts";
import { claimSharedRead } from "./shared-reads.ts";
import { classOf } from "./tool-classes.ts";
import type { CallingRun } from "./workflows/resource-authority.ts";
import { markCaptured } from "./workflows/run-evidence.ts";

// Capture (GRA-1730): what a chat's agent reads through its person's own
// connection is kept in the Brain, an item a source, so every connected
// system feeds it with nothing built per connector. Core relays every
// call (chat/assistant/connections.ts) and captures there, after the agent has its
// answer; connect and the Brain never call each other. The threat model
// and the decisions are on GRA-1730; in short:
//
// - Connect decides what may be kept (`ConnectResult.keep`): a read it
//   carried out just now, from a connection whose provider's terms allow
//   copies, and only when its server named the items it read. Only a
//   native connector's server does: a connector's read is never kept.
//   Without its word nothing is kept: a change, a held call, a replay, a
//   refusal. An error answer never reaches capture: the call throws it
//   (`connect.action_failed`).
// - Only the person's own connection. What it keeps is theirs alone
//   (`owner`), as the plan's Owner is "the one whose own connection
//   brought it in". A native tool only when it reaches the person's own
//   things (its manifest's reach `own`, classed `read-own`). A shared
//   connection's reads are the shared Brain's (below). Reads of a native
//   tool that reaches the company's or others' things (a SharePoint list,
//   a shared drive, another mailbox) are kept by nothing yet: a native connection may
//   wait to be signed in again with its captures standing, so a copy
//   could outlive the person's access at the source. They come back with
//   Brain sync, which brings each item's readers.
// - Only a tool that answers one item's content, as its manifest declares
//   (`answersItem`: Gmail's message and attachment reads, OneNote's page
//   read), kept whole as that item's source for the tool, in the person's
//   own store (owner content), credentials redacted (`redact`); never the
//   call's input. What a tool is decides it, never how many items came
//   back: a list or a search is never kept, even with one hit (a snippet
//   beside the full copy is noise in recall, and every changed summary
//   would be a version). Nor is a file's content read as base64 (the
//   default of a tool that answers a file): bytes are no text to find.
//   No cap of its own: the Brain's own limit on a source refuses what is
//   past it, and the item fails. Outside text is content: a captured
//   source is never an instruction file, and the model reads it as
//   evidence, cited as `capture:` (chat/assistant/turn-recall.ts).
// - When it was read is the version's, not its text's: each capture
//   carries when its tool answered (`readAt`), which the Brain keeps per
//   read and gives as the version's latest read time, on the person's
//   Sources page and in the passage the model reads. A read again of the
//   same text adds that read time to its version, and no version.
// - Credentials are redacted over exactly the text kept, so what is kept
//   never holds anything `redact` removes from that same text. A text
//   that is JSON (a tool's structured content) is redacted by its decoded
//   values (`redact`, GRA-1880), so an escaped newline can't hide the
//   next line's credential.
// - Capturing never holds up or fails the call: it runs once the agent
//   has its answer (`waitUntil`). Every call ends in one audit event, of
//   IDs and counts alone (items, kept, failed, skipped, adding up to
//   items): kept, failed, or skipped with the reason (`shared`, `reach`,
//   `list`, `file`, `erased`, `stale`). Captures of one item run
//   independently and may land out of order: each carries when its tool
//   answered (`readAt`), and the Brain, in the transaction that would make
//   it current, writes nothing for a read older than the current version's
//   (`stale`). So a late capture never replaces a newer one. `readAt` is
//   when core received the tool's answer: one clock, so no skew between
//   captures.
//
// Known, and accepted for now:
// - Capturing is one try under `waitUntil`: an isolate evicted before it
//   ends loses the capture and its audit event alike. A lost reply from
//   the Brain is counted as failed even when the add landed.
// - A capture is the item's copy, not the chat's text: deleting the chat
//   it was read in leaves it, and so does deleting the item at its source
//   (nothing tells core). A person removes them by forgetting one
//   (capture-forgetting.ts), by disconnecting the connection, which erases
//   all of its captures (below), or by their own erasure, which removes
//   all of theirs.
//
// Disconnecting (GRA-1827; the threat model and the decisions are on the
// issue): every capture through a connection is added in its group
// (brain/origins.ts `captureGroupOf`), in its owner's own store, the
// only store that ever holds one. A disconnect is never held up by the
// Brain: connect stops the connection first, then core erases the group,
// in one call that closes it (connections.ts `eraseCapturesSoon`). The
// erasure is owed by connect's record of the stop, which stays in its
// audit outbox until core's drain has erased the group and recorded it
// (capture-erasures.ts): so the person's own disconnect, their removal
// and their erasure all erase it, whatever failed on the way. A capture
// landing after the erasure is refused by the store, one under way goes
// with the group, and a restore of an older copy replays the erasure. A
// reconnect is a new connection (connect never revives a disconnected
// one), so a new group: nothing erased comes back. A connection needing
// sign-in again (`needs_reauth`) is not ended: the same connection when
// its person reconnects it.

// A workflow run's reads (GRA-1828; the threat model and the decisions
// are on the issue) are kept the same way, by the same code, when the run
// acts for one person (`captureRunRead`): one a person started, or an App
// or an agent for the person it works for, its principal. A run a trigger
// started (a schedule, a webhook, a connector's event, a reply to a run's
// mail) acts as the workflow itself, nobody opening anything there and
// then: it keeps nothing for anyone's own store, only what it reads
// through a shared connection, for its audience (above). Nothing is kept
// of a call that passes a sensitive argument (`sensitive`): the answer
// may carry what the value gave. What a run keeps is not a read of the
// Brain, so nothing of it is pinned with the run (run-evidence.ts), whose
// checks read as the company: the run read the connection, whose
// authority is decided again on each call. The run is marked as one that
// kept something before the Brain is written (`markCaptured`), so it
// hands over only how it ended, never what it returned: a copy of what it
// read that disconnecting the connection wouldn't erase.

// A shared connection's reads (GRA-1831; the threat model and the
// decisions are on the issue) are kept by the same rules, in the shared
// store, for whoever the connection's audience holds at each recall
// (`connection` readers): one record for the whole audience, whoever read
// it, so its key names no person (connection-capture-key.ts
// `sharedReadHashOf`). Each is named first (shared-reads.ts
// `claimSharedRead`), only while the connection has an audience, isn't
// being erased and wasn't disconnected, in the statement that names it:
// so an erasure lists every key it must erase, and one with no audience
// keeps nothing (`no_audience`). A run a trigger started keeps these too:
// who may read them is the audience's, not the reader's. The admin chose
// who may read what agents read through the connection: one account reads
// for everyone, and its own rules per person are not mirrored.

type CaptureEvent =
  | "brain.capture.kept"
  | "brain.capture.skipped"
  | "brain.capture.failed";

/**
 * For whom a read is kept, and where it was read: the one person whose
 * own store keeps it, the chat or the run that read it, and who read it
 * as its audit event names them (asked as the event is kept, so a scope
 * core can't name an agent of fails the event alone).
 */
interface Capturer {
  /**
   * Undefined for a run a trigger started: it acts for nobody, so it
   * keeps reads through a shared connection alone, and records nothing
   * else.
   */
  readonly personId: string | undefined;
  /**
   * Whether the call passed a sensitive argument (a run's binding
   * argument): skipped (`sensitive`), as the answer may carry what the value
   * gave.
   */
  readonly sensitive?: boolean;
  readonly where: { readonly chat: string } | { readonly run: string };
  readonly actor: () => AuditActor;
  /**
   * Asked just before anything is written to the Brain; throws to keep
   * it nowhere. A run's marks it as one whose result copies what it kept.
   */
  readonly beforeKeep?: () => Promise<void>;
}

/** A chat's agent's read, kept for the chat's person. */
const chatCapturer = (scope: AgentScope): Capturer => ({
  personId: scope.personId,
  where: { chat: scope.chatId },
  actor: () => delegateActorOf(chatAuthority(scope), scope.via),
});

/** The audit event a capture ends in, through core's outbox. */
const audited = async (
  env: Env,
  capturer: Capturer,
  connectionId: string,
  action: CaptureEvent,
  detail: Record<string, string | number>
): Promise<void> => {
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: capturer.actor(),
    action,
    target: { type: "connection", id: connectionId },
    detail: { ...detail, ...capturer.where },
  });
};

/** What an item-reading tool answers: its content, or a file's. */
const itemReadSchema = z.enum(["item", "file"]);

/**
 * Whether the native tool `action` of `provider` answers one item's
 * content (`answersItem` in its manifest), and whether that is a file's
 * (`answersFile`), by the release's generated table, checked. Undefined
 * for every other tool: a list or a search.
 */
const itemReadOf = (
  provider: string,
  action: string
): z.infer<typeof itemReadSchema> | undefined => {
  const tools = nativeItemReads[provider];
  const value =
    tools !== undefined && Object.hasOwn(tools, action)
      ? tools[action]
      : undefined;
  return value === undefined ? undefined : itemReadSchema.parse(value);
};

/** Whether a call's input asks for a file as text (`contentAs`'s `as`). */
const asksText = (input: unknown): boolean =>
  typeof input === "object" &&
  input !== null &&
  "as" in input &&
  input.as === "text";

/**
 * Whether capturing a call of `action` with `input` could read `result.output`
 * (an item-reading tool that isn't a base64 file read).
 */
export const keepsOutputOf = (action: string, input: unknown): boolean =>
  Object.values(nativeItemReads).some((tools) => {
    const kind = Object.hasOwn(tools, action) ? tools[action] : undefined;
    return kind !== undefined && !(kind === "file" && !asksText(input));
  });

/**
 * A tool's answer; the consent of its connection seen just before core
 * sent the call (`seen`, `captureConsentOf`): a read of a forgotten item
 * kept again is kept only if the choice that let it be kept came before
 * its call, and the choice its call saw is still core's
 * (capture-generations.ts `captureIdAt`), as what a call under way across
 * that choice, or across a restore of core's database, read may predate
 * it; and when it answered (`readAt`, taken before anything else is
 * awaited): captures of one item run independently and may land in any
 * order, and the Brain keeps the one read last.
 */
export interface Read {
  result: ConnectResult;
  seen: Consent | undefined;
  readAt: Date;
}

/** Whether `action` answers one item's content, of any provider. */
const readsAnItem = (action: string): boolean =>
  Object.values(nativeItemReads).some((tools) => Object.hasOwn(tools, action));

/**
 * The consent of `connectionId` (capture-generations.ts `consentOf`), read
 * just before a call of `action` through it is sent, for its capture
 * (`Read.seen`): only for a tool that answers an item, the one kind a
 * capture keeps, by the release's generated table. Never throws, so the
 * call goes on whatever: undefined when it isn't read, and then its read
 * is kept nowhere.
 */
export const captureConsentOf = async (
  env: Pick<Env, "DB">,
  connectionId: string,
  action: string
): Promise<Consent | undefined> => {
  if (!readsAnItem(action)) {
    return undefined;
  }
  try {
    return await consentOf(env, connectionId);
  } catch (error) {
    log.warn("connection_capture.consent_unread", {
      connectionId,
      ...errorFields(error),
    });
    return undefined;
  }
};

/** What a call's capture ended in: its event and the event's detail. */
type Ended = [CaptureEvent, Record<string, string | number>];

/** A call skipped for `reason`: each of its `items` skipped. */
const skippedAll = (reason: string, items: number): Ended => [
  "brain.capture.skipped",
  { reason, items, kept: 0, failed: 0, skipped: items },
];

/**
 * Whose a read is: the capturer's own, through their own connection, or
 * the connection's audience's, through a shared one.
 */
type Lane = { kind: "own"; personId: string } | { kind: "shared" };

/** Where a read is kept: its source, who reads it, and the group it is erased with. */
interface Place {
  source: SourceRef;
  readers: SourceReaders;
  group?: SourceRef;
}

/**
 * Where the item `itemId` read by `action` through `connectionId` is kept:
 * for the capturer alone, in their own store, erased with the connection's
 * group, under its generation's key (`captureIdAt`); or, through a shared
 * connection, in the shared store for its audience, named first
 * (`claimSharedRead`). Nowhere, with why, while a shared connection has no
 * audience (`no_audience`), or while its person has the item forgotten, or
 * for a read whose call crossed the choice to keep its item again, or a
 * restore of core's database that lost the choice it saw (`erased`).
 */
const placeOf = async (
  env: Env,
  lane: Lane,
  connectionId: string,
  action: string,
  itemId: string,
  { seen, readAt }: { seen: Consent | undefined; readAt: Date }
): Promise<Place | "no_audience" | "erased"> => {
  if (lane.kind === "shared") {
    const source = await claimSharedRead(
      env,
      connectionId,
      await sharedReadHashOf(action, itemId),
      readAt
    );
    return source === undefined
      ? "no_audience"
      : { source, readers: { kind: "connection", connectionId } };
  }
  const { personId } = lane;
  const id = await captureIdAt(
    env,
    {
      connectionId,
      first: await captureIdOf(connectionId, personId, action, itemId),
    },
    seen
  );
  if (id === undefined) {
    return "erased";
  }
  return {
    source: { producer: "capture", id },
    readers: { kind: "owner", personId },
    // Erased with it when the connection is disconnected, and refused
    // from then on.
    group: captureGroupOf(connectionId),
  };
};

/**
 * Keeps `text` (redacted), what `action` answered of the item `itemId`
 * through `connectionId` at `readAt`, where its lane keeps it (`placeOf`):
 * what it ended in, kept, or skipped as `no_audience`, `stale` or
 * `erased` (its key closed, its item forgotten, or its call under way
 * across its item's choice or a restore: `placeOf`). Throws when the Brain
 * refused it otherwise (a text past its limit) or couldn't be reached.
 */
const keptAs = async (
  env: Env,
  capturer: Capturer,
  { connectionId, lane }: { connectionId: string; lane: Lane },
  action: string,
  itemId: string,
  {
    text,
    seen,
    readAt,
  }: { text: string; seen: Consent | undefined; readAt: Date }
): Promise<Ended> => {
  const place = await placeOf(env, lane, connectionId, action, itemId, {
    seen,
    readAt,
  });
  if (typeof place === "string") {
    return skippedAll(place, 1);
  }
  await capturer.beforeKeep?.();
  try {
    // Core's Brain module keeps one person's alone in their own store,
    // and an audience's in the shared one.
    const added = await addSource(env, {
      ...place,
      // A change of its own each time: the same text again is the current
      // version (the Brain's rule), so reading an unchanged item adds no
      // version, only its read time, and an item that changed back is a
      // version again.
      change: crypto.randomUUID(),
      text,
      readAt,
    });
    // A later read of it was kept first: this older one is not.
    if (added.newer === true) {
      return skippedAll("stale", 1);
    }
  } catch (error) {
    if (brainSourceErrors.codeOf(error) === "brain.source_erased") {
      // Its key closed by an erasure, or the person's store erased: final.
      return skippedAll("erased", 1);
    }
    throw error;
  }
  return ["brain.capture.kept", { items: 1, kept: 1, failed: 0, skipped: 0 }];
};

/**
 * What capturing `result` of `action` ended in: nothing to record for a
 * run a trigger started, through a connection that isn't shared.
 */
const captured = async (
  env: Env,
  capturer: Capturer,
  connectionId: string,
  action: string,
  input: unknown,
  { result, seen, readAt }: Read
): Promise<Ended | undefined> => {
  const [owner] = await connectionOwnersOf(env, [connectionId]);
  const named = new Set(result.provenance).size;
  let lane: Lane;
  if (owner?.ownerUserId === null) {
    lane = { kind: "shared" };
  } else if (capturer.personId === undefined) {
    return undefined;
  } else if (owner?.ownerUserId === capturer.personId) {
    lane = { kind: "own", personId: capturer.personId };
  } else {
    // Connect doesn't know it, or it is someone else's (a call connect
    // refuses: `connect.not_owner`).
    return skippedAll("shared", named);
  }
  // Decided after whose the connection is: a trigger's run records
  // nothing of a call through anything but a shared one, this included.
  if (capturer.sensitive === true) {
    return skippedAll("sensitive", Math.max(1, named));
  }
  if (classOf(owner, action) !== "read-own") {
    return skippedAll("reach", named);
  }
  const itemRead = itemReadOf(owner.provider, action);
  const [itemId] = result.provenance;
  if (itemRead === undefined || named !== 1 || itemId === undefined) {
    return skippedAll("list", named);
  }
  // A file read as base64 (the default): bytes are no text to find.
  if (itemRead === "file" && !asksText(input)) {
    return skippedAll("file", 1);
  }
  return await keptAs(env, capturer, { connectionId, lane }, action, itemId, {
    text: redact(result.output),
    seen,
    readAt,
  });
};

/** Keeps the audit event `ended` names; a failure to is logged. */
const endedAudited = async (
  env: Env,
  capturer: Capturer,
  connectionId: string,
  ended: Ended
): Promise<void> => {
  try {
    await audited(env, capturer, connectionId, ...ended);
  } catch (error) {
    log.error("connection_capture.unaudited", {
      connectionId,
      ...capturer.where,
      ...errorFields(error),
    });
  }
};

/**
 * Keeps what was read with the tool `action` through `connectionId`
 * (`read`) for `capturer`, as `captureRead` says. Never throws.
 */
const capturedFor = async (
  env: Env,
  capturer: Capturer,
  connectionId: string,
  action: string,
  input: unknown,
  read: Read
): Promise<void> => {
  const { result } = read;
  if (result.keep !== true) {
    return;
  }
  let ended: Ended | undefined;
  try {
    ended = await captured(env, capturer, connectionId, action, input, read);
  } catch (error) {
    // Connect unreachable, or the Brain refused the item (a text past its
    // limit) or couldn't be reached: each item failed.
    log.warn("connection_capture.failed", {
      connectionId,
      ...capturer.where,
      ...errorFields(error),
    });
    const items = Math.max(1, new Set(result.provenance).size);
    ended = [
      "brain.capture.failed",
      { items, kept: 0, failed: items, skipped: 0 },
    ];
  }
  if (ended !== undefined) {
    await endedAudited(env, capturer, connectionId, ended);
  }
};

/**
 * Keeps what the chat's agent read with the tool `action` through
 * `connectionId` (`result`) as a source its person alone may read, if
 * connect said it may be kept, the connection is that person's own and
 * the tool reaches their own things: the one item it answers, when it
 * answers one item's content (not a file's bytes). For `waitUntil`: never
 * throws.
 */
export const captureRead = async (
  env: Env,
  scope: AgentScope,
  connectionId: string,
  action: string,
  input: unknown,
  read: Read
): Promise<void> => {
  await capturedFor(
    env,
    chatCapturer(scope),
    connectionId,
    action,
    input,
    read
  );
};

/** A workflow run's call, as its capture needs to know it. */
export interface RunRead {
  /** The run, and whom it acts for (its principal). */
  readonly run: Pick<CallingRun, "runId" | "principal" | "invoker">;
  /** Whether the call passed a sensitive argument (a binding argument). */
  readonly sensitive: boolean;
  /**
   * When the step's attempt ends (resource-calls.ts `Effect.deadline`), in
   * milliseconds since the epoch: the step waits for its capture, which
   * may take no more than half of what is left of it.
   */
  readonly deadline: number;
}

/**
 * Whether `capture` ended within `ms`; never rejects (`capture` doesn't).
 * One it outlasted goes on by itself.
 */
const endedWithin = async (
  capture: Promise<void>,
  ms: number
): Promise<boolean> =>
  await Promise.race([
    capture.then(() => true as const),
    scheduler.wait(ms).then(() => false as const),
  ]);

/**
 * Keeps what workflow run `run` read with the tool `action` through
 * `connectionId` (`read`) for the one person it acts for, by
 * `captureRead`'s rules, when it acts for one (the header), and what it
 * read through a shared connection for its audience. A run a trigger
 * started acts for nobody: only its reads through a shared connection are
 * kept, and nothing else of its calls is recorded. A call that passed a
 * sensitive argument is skipped (`sensitive`). Never throws.
 */
export const captureRunRead = async (
  env: Env,
  { run, sensitive, deadline }: RunRead,
  connectionId: string,
  action: string,
  input: unknown,
  read: Read
): Promise<void> => {
  if (read.result.keep !== true) {
    return;
  }
  const capturer: Capturer = {
    personId: run.invoker.type === "trigger" ? undefined : run.principal,
    sensitive,
    where: { run: run.runId },
    // As the run's call receipts name it (call-receipts.ts): the
    // workflow, as a run, is the system's.
    actor: () => ({ type: "system" }),
    // Marked before the Brain is written, so a run whose read may be kept
    // hands over only how it ended, never a copy of it in what it returned
    // that disconnecting wouldn't erase (brain/source-producers.ts). Unmarked, the
    // read is kept nowhere: the item fails.
    beforeKeep: async () => {
      await markCaptured(env, run.runId);
    },
  };
  // The step waits for its capture (a run host has no `waitUntil`), and a
  // capture is best effort: it never costs the run its answer, which the
  // host takes only while the step's attempt holds its lease. So it may
  // take half of what the attempt has left as the answer came, the other
  // half left for the step's own code; with nothing left, it is skipped.
  // One that takes longer is given up: the step goes on, and the capture
  // with it, by itself. It still lands whole or not at all, never half:
  // the run was marked before anything is written, so a mark with no
  // capture only makes the run hand over how it ended, the safe side; and
  // once the run has ended, its row takes no mark, so nothing is kept.
  const left = deadline - Date.now();
  const budget = Math.floor(left / 2);
  // Counted as the items it named, and at least one, as a failure is.
  const items = Math.max(1, new Set(read.result.provenance).size);
  if (budget <= 0) {
    log.warn("connection_capture.skipped_late", {
      connectionId,
      ...capturer.where,
      items,
      leftMs: left,
    });
    return;
  }
  const capture = capturedFor(env, capturer, connectionId, action, input, read);
  if (!(await endedWithin(capture, budget))) {
    log.warn("connection_capture.given_up", {
      connectionId,
      ...capturer.where,
      items,
      waitedMs: budget,
    });
  }
};
