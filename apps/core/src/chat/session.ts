import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditActor } from "@grasp-os/shared/audit";
import { seedTitleOf } from "@grasp-os/shared/chat";
import type {
  ChatMessage,
  ChatMode,
  ChatSearchSnippet,
  ChatRating,
  ChatStop,
  ChatUpdate,
  ChatWaiting,
  ChatWaitingKind,
  ChatWaits,
} from "@grasp-os/shared/chat";
import { isChatPictureType } from "@grasp-os/shared/chat-files";
import type { ChatFile, ChatPictureType } from "@grasp-os/shared/chat-files";
import {
  chatPlanNeedsSchema,
  planNeedsApps,
} from "@grasp-os/shared/chat-plans";
import type {
  ChatPlan,
  ChatPlanApproval,
  ChatPlanNeed,
} from "@grasp-os/shared/chat-plans";
import type { ChatToolEvent } from "@grasp-os/shared/chat-tools";
import type { SealedChatSecret } from "@grasp-os/shared/connections";
import { withinTime } from "@grasp-os/shared/deadline";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ChatAbout } from "@grasp-os/shared/subject";
import { soulProposalSchema, teammateErrors } from "@grasp-os/shared/teammates";
import type { SoulMade, SoulYes } from "@grasp-os/shared/teammates";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { editableApp } from "../apps/apps.ts";
import { heldInGrasp } from "../connections/held-actions/pending-actions.ts";
import { memberOf } from "../connections/person.ts";
import { whyFailed } from "../models/failures.ts";
import type { AdmittedSession } from "../models/models.ts";
import { chatPackageRequests } from "../packages/requests.ts";
import { doublingMs } from "../platform/backoff.ts";
import { ConversationObject } from "../platform/conversation-object.ts";
import { callObject, workspace } from "../platform/durable-objects.ts";
import { personOfWorkspace } from "../platform/personal-workspace.ts";
import { watcherHandlers } from "../rpc/socket-watchers.ts";
import { createProfile } from "../teammates/access.ts";
import type { QuestionBuilt } from "./assistant/agent.ts";
import { AgentConversation } from "./assistant/conversation.ts";
import type { ConversationSurface } from "./assistant/conversation.ts";
import { proposeSoulName } from "./assistant/messages.ts";
import { soulMadeNote } from "./assistant/propose-soul.ts";
import type { AgentScope } from "./assistant/scope.ts";
import { changedSince } from "./assistant/targets.ts";
import { sameSubject } from "./binding.ts";
import type { MadePart } from "./binding.ts";
import { chatRequests, goOnOnceDecided } from "./connections.ts";
import { ownTurnOf, secretAnswerPrefix } from "./entries.ts";
import { ChatFileRecords } from "./file-records.ts";
import type { FileCard } from "./file-records.ts";
import {
  deleteChatFile,
  eraseChatFiles,
  readChatFile,
  storedAs,
} from "./file-store.ts";
import type { AskKind, TurnRequest } from "./harness.ts";
import { shownAppCalls } from "./held/app-calls.ts";
import { heldAppCallsPage } from "./held/calls.ts";
import { heldStartsOf, heldStartsWaiting } from "./held/starts.ts";
import { ChatTakenCalls, takenSchemas } from "./held/taken-calls.ts";
import { withFiles } from "./messages.ts";
import { saidOf, snippetOf } from "./search.ts";
import {
  acceptChatWatcher,
  chatFollowers,
  chatFollowersAt,
  endChatWatches,
  pushChatUpdates,
} from "./sockets.ts";
import { keepSoulMade, soulMadeOf, soulsMadeIn } from "./souls.ts";
import { asksFirst } from "./teammate.ts";
import { frameBytes, shownBytes, turnToldSchema } from "./transcript.ts";
import type {
  ChatListed,
  ChatTranscript,
  SaidPage,
  Shown,
  TurnTold,
} from "./transcript.ts";
import { memberTakingTurn, proposedTitle, stopReason } from "./turn.ts";
import type { AskedQuestion, Question, TurnListed } from "./turn.ts";
import { ChatUpdates } from "./updates.ts";
import type { ChatState } from "./updates.ts";

// One chat's agent: the object that runs its turns on pi-durable
// (harness.ts), named by its Workspace and chat (`chatSession` in
// platform/durable-objects.ts), in the EU. Its storage is the chat's transcript
// as the model reads it, so deleting the chat deletes it whole (`erase`).
// Each chat its own object, as pi-durable's tables take room of their own:
// a Workspace with hundreds of chats isn't made to load them all, and one
// chat's turn never waits on another's. It is the chat's one host
// (`ChatHost`): pi's storage on the object's SQLite, pi's wake on its
// alarm, as pi's README keeps a Durable Object's, and its `waitUntil`.
// What it runs and keeps of its agent is the conversation's
// (chat/assistant/conversation.ts); what is here is how the chat is shown and
// reached: its files, its followers, its list, Build it.

/** How a page's key for an attached file is kept: the file it attached, and when. */
const attachKeyPrefix = "attach:";
const missingSecret = () => agentErrors.create("agent.secret_not_found");
const secretMasks = z.record(z.string(), z.string());
const continuationId = z.strictObject({
  key: z.string(),
  id: z.int(),
});
const continuation = z.union([
  continuationId.extend({
    answer: z.strictObject({ status: z.literal("declined") }),
  }),
  continuationId.extend({
    expiresAt: z.int(),
    answer: z.strictObject({
      status: z.literal("saved"),
      secretRef: z.uuid(),
      masks: secretMasks,
    }),
  }),
]);
type Continuation = z.infer<typeof continuation>;
const pendingSecret = (callId: string) => `secret-pending:${callId}`;
const answeredSecret = (callId: string) => `secret-answer:${callId}`;
const attachedSchema = z.strictObject({ fileId: z.string(), at: z.int() });

/** How long a page's key for a file holds: a repeat comes within seconds. */
const attachKeyMs = 24 * 60 * 60 * 1000;

/**
 * The last message the chat's person's list was told of, what it said
 * with it (`#tellList`): the list's cursor.
 */
const listedKey = "listedThrough";

/** The chat's person's list as the object delivers to it (`DeliveryMarks`). */
const listDestination = "list";

/** What the list was last told of the chat's turn (`#turnTold`), as JSON. */
const turnToldKey = "turnTold";

/**
 * The title a model proposed for the chat (`#nameChat`), with the
 * seed it replaces, until its list is told it (`#tellListNow`).
 */
const titledKey = "titled";

/** The build of a plan its person approved, as the object starts it (`DeliveryMarks`). */
const buildDestination = "approvedBuild";

/**
 * How long after an approval the alarm starts its build, should the object
 * have stopped before the approval itself did.
 */
const buildStartMs = 30_000;

/** The first pause before the list is told again, doubling, and the longest. */
const listRetryMs = 500;
const listRetryMostMs = 5 * 60 * 1000;

/** Where what waits is read again from after a read that failed (`DeliveryMarks`). */
const waitsDestination = "waits";

/**
 * The pause before what waits is read again after reads that failed,
 * `failing`: quick at first, as what failed (connect out of reach) tells
 * core nothing once it is back (1 s, doubling, at most 5 s), for a minute,
 * then a minute each time. What core sees clear marks a change instead.
 */
const waitsPause = ({ since, tries }: { since: number; tries: number }) =>
  Date.now() - since < 60_000 ? doublingMs(1000, tries, 5000) : 60_000;

/**
 * A message's position as a watch names it in its socket's address: a
 * message ID, or none (an empty or missing value).
 */
const watchPositionSchema = z.preprocess(
  (value) => (value === null || value === "" ? null : Number(value)),
  z.int().nonnegative().nullable()
);

/** How long a part of what waits is read before the others go to the page without it: it follows once read. */
const waitsSlowMs = 5000;

/** How long a kind of what waits is read at most: past it that kind counts as failed, and is read again. */
const waitsReadMs = 30_000;

/**
 * Every kind of what waits, in the order a page is sent them, each read on
 * its own. But a step goes with what connect holds of it, or its card would
 * say for as long as connect is slow that its details are withheld.
 */
const waitsParts: readonly (readonly ChatWaitingKind[])[] = [
  ["webSearch"],
  ["routine"],
  ["step", "action"],
  ["appWrite"],
  ["connection"],
  ["packages"],
  ["start"],
];

/** A part of what waits, one read of it at a time (`#waitsNow`). */
interface WaitsPart {
  kinds: readonly ChatWaitingKind[];
  /** The change of what waits it was read after, or is; `null` when that read no longer counts. */
  held: number | null;
  reading: boolean;
  /** Whether its last read took over {@link waitsSlowMs}: the others don't wait for it. */
  slow: boolean;
  /** As read last, and the change that read began after. */
  read?: ChatWaits | undefined;
}

/** How often a chat's followers are sent what changed at most, after the first change goes at once. */
const followFlushMs = 50;

/**
 * The same while a document is being written: nobody reads along word by
 * word, and each update has the page draw it again.
 */
const documentFlushMs = 300;

/** The longest pause before what couldn't be sent is tried again, doubling from {@link followFlushMs}. */
const followRetryMostMs = 5000;

/**
 * Most of a follow's first frame the calls of the chat's code take, in
 * characters of JSON (each a few hundred: no content, chat-tools.ts
 * `ChatToolEvent`): the newest kept, as they go with the steps a page
 * shows first. Past it, a step of the chat's earliest shows no calls.
 */
const toolFrameChars = 1024 * 1024;

/** Of `events`, oldest first, the newest that fit `toolFrameChars`. */
const toolsShown = (events: readonly ChatToolEvent[]): ChatToolEvent[] => {
  const kept: ChatToolEvent[] = [];
  let total = 0;
  for (const event of events.toReversed()) {
    total += JSON.stringify(event).length;
    if (total > toolFrameChars) {
      break;
    }
    kept.push(event);
  }
  return kept.toReversed();
};

/** A frame of a chat's messages as pi's log has them (`ChatTranscript.frameAfter`). */
type Frame = Awaited<ReturnType<ChatTranscript["frameAfter"]>>;

/**
 * A window of the chat (`ChatTranscript.window`), which a follow takes in
 * place of the messages it had, with what its first update says once.
 */
type Window = Awaited<ReturnType<ChatTranscript["window"]>>;

/**
 * What one follower is sent next, as pi's log has it (`#followerRead`):
 * the messages after the last it was sent, a frame of them, with those it
 * has that read otherwise (`replaced`); or, when there are more than that
 * or those don't fit, the newest window in place of all it has. And how
 * far into what read otherwise it went (`ChatUpdates.replacedThrough`).
 */
type FollowerRead = { replacedThrough: number | undefined } & (
  | { frame: Frame; replaced: Shown[] }
  | { window: Window; replaced?: undefined }
);

const permanentAgentBuildRefusals: ReadonlySet<
  Parameters<typeof agentErrors.create>[0]
> = new Set([
  "agent.change_waiting",
  "agent.chat_full",
  "agent.chat_not_found",
  "agent.file_not_found",
  "agent.history_revoked",
  "agent.invalid_question",
  "agent.invalid_request",
  "agent.plan_draft_moved",
  "agent.plan_needs_connection",
  "agent.plan_not_found",
  "agent.plan_outdated",
  "agent.plan_paused",
]);

/**
 * Whether `error`, as an approved build's turn couldn't start, refuses that
 * build for good: an explicit permanent refusal (the chat, its person's
 * rights, the plan, or a model that cannot answer), never a transient guard,
 * storage, provider, or busy failure (`agent.busy`, `agent.turn_unchecked`,
 * `agent.history_unchecked`, `agent.erasure_unchecked`, `agent.turn_lost`),
 * which leaves the build owed to start again.
 */
const refusesBuild = (error: unknown): boolean => {
  if (permissionErrors.codeOf(error) !== undefined) {
    return true;
  }
  const agentCode = agentErrors.codeOf(error);
  if (agentCode !== undefined) {
    return permanentAgentBuildRefusals.has(agentCode);
  }
  const why = whyFailed(error)?.kind;
  return why === "account" || why === "refused";
};

/**
 * The updates a follower is sent from `read` on: those it had (`had`), but
 * a new start for a window, which sends what the chat shows whole and says
 * once what goes with it (`first` and `older`).
 */
const updatesFor = (
  read: FollowerRead,
  first: { seenUpTo?: number | null },
  had?: ChatUpdates
): ChatUpdates => {
  if (!("window" in read)) {
    const updates = had ?? new ChatUpdates();
    updates.replacedThrough = read.replacedThrough;
    return updates;
  }
  return new ChatUpdates(
    { ...first, older: read.window.older },
    read.replacedThrough
  );
};

export class ChatSession extends ConversationObject {
  readonly #db = drizzle(this.ctx.storage);

  /** The records of the chat's files (file-records.ts). */
  readonly #files = new ChatFileRecords(this.#db);

  /** How the chat is shown and reached, around its agent (`ConversationSurface`). */
  readonly #surface: ConversationSurface = {
    changed: (writes) => {
      this.#watchChanged(writes);
    },
    tellList: async () => {
      this.#tellList();
      await this.#listing;
    },
    kept: () => {
      this.#tellList();
      this.#watchChanged();
    },
    // A settled turn, a step that waits and what a turn said are shown
    // from the transcript and the step, as the page reads them.
    factsOf: async (ref) =>
      await workspace(this.ownEnv, ref.workspaceId).chatFacts(ref),
    captured: async (capture) => {
      const { workspaceId, chatId } = this.conversation.ref();
      await callObject(async () => {
        await workspace(this.ownEnv, workspaceId).captureTurn(chatId, capture);
      });
      // Not waited for: the turn it may start waits for this to be done.
      this.ctx.waitUntil(this.#goOnOnceEnded());
    },
    turnLost: async () => {
      const { workspaceId, chatId } = this.conversation.ref();
      await workspace(this.ownEnv, workspaceId).turnLost(chatId);
      // What its list holds now, neither running nor waiting: a later
      // telling of the same turn is told again (`#tellListOf`).
      if (!this.conversation.erased()) {
        const told: TurnTold = { running: false, waiting: false };
        this.ctx.storage.kv.put(turnToldKey, JSON.stringify(told));
      }
    },
    carried: (messageId, fileIds) => {
      this.#files.carry(messageId, fileIds);
    },
    queuedFile: (id) => this.#files.card(id),
    picture: async (fileId, maxBytes) => await this.#picture(fileId, maxBytes),
    admitQuestion: async (personId, fileIds) =>
      await this.#admitQuestion(personId, fileIds),
    toolShown: (event) => {
      this.#toolShown(event);
    },
    replaced: (ids) => {
      for (const id of ids) {
        this.#replacedSeq += 1;
        this.#replaced.set(id, this.#replacedSeq);
      }
    },
    turnStarted: async (text, listed, scope, admitted) => {
      await this.#nameChat(text, listed.title, scope, admitted);
    },
    chores: async () => {
      const { marks } = this.conversation;
      if (marks.dueNow(buildDestination) !== undefined) {
        await this.#goOnWithBuild();
      }
      if (this.conversation.marks.dueNow(waitsDestination) !== undefined) {
        this.#waitsDue();
      }
      // In the list's one chain, never beside a tell under way.
      if (this.conversation.marks.dueNow(listDestination) !== undefined) {
        this.#tellList();
        await this.#listing;
      }
    },
    erasing: async () => {
      await eraseChatFiles(this.ownEnv, this.conversation.ref());
    },
    ended: () => {
      endChatWatches(this.ctx);
    },
  };

  /** The chat's agent and what it keeps (chat/assistant/conversation.ts). */
  protected readonly conversation = new AgentConversation(
    this.ctx,
    this.ownEnv,
    this.#surface
  );

  /**
   * Each follower's next update, by its socket, as far as this object
   * followed it since it woke: one it lost track of is sent whole again.
   */
  readonly #follows = new WeakMap<WebSocket, ChatUpdates>();

  /** While set, what changed waits for it, then goes at once (`#watchChanged`). */
  #flushTimer: ReturnType<typeof setTimeout> | undefined;

  /** The flush under way (`#flush`): one at a time. */
  #flushing: Promise<void> | undefined;

  /** Whether something changed while the flush timer ran, or a flush, or one failed. */
  #flushAgain = false;

  /** Whether more changed since the last flush than the words of a document being written. */
  #flushSoon = false;

  /** When the followers were last sent more of a document being written; none once that went otherwise. */
  #documentSentAt: number | undefined;

  /** Flushes in a row that failed. */
  #flushesFailed = 0;

  /** What waits as followers are sent it (`#waitsNow`), each part as read, and failed reads in a row. */
  readonly #waits: {
    parts: readonly WaitsPart[];
    value?: ChatWaits;
    /** The request ID an unplanned failure of the reads failing now was logged with. */
    logged?: string;
  } = {
    parts: waitsParts.map((kinds) => ({
      kinds,
      held: null,
      reading: false,
      slow: false,
    })),
  };

  /**
   * The messages that read otherwise since this object started (an
   * erasure withheld them, or a result shown withheld is readable again),
   * each by the count it last changed at (`#replacedSeq`): each follower
   * is sent those it has, as they read as it goes, and keeps the count it
   * got to (`ChatUpdates.replacedThrough`). Never cleared, so no follower
   * misses one another's flush sent; one message is in it once.
   */
  readonly #replaced = new Map<number, number>();

  #cardsThrough: number | undefined;
  #cards = new Map<number, string>();
  #warned = false;

  /** How many times a message read otherwise in this object's life (`#replaced`). */
  #replacedSeq = 0;

  /**
   * How many times what the chat's followers are shown changed in this
   * object's life: what a follow beginning reads its first update against
   * (`fetch`), as it reads it from pi's log with awaits between.
   */
  #changes = 0;

  /** The list's last call (`#tellList`), which the next waits for. */
  #listing: Promise<void> | undefined;

  /**
   * The calls a press took: Build it, Make it, Change it
   * (chat/held/taken-calls.ts).
   */
  readonly #taken = new ChatTakenCalls(this.ctx.storage.kv);

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // An approved build a restart kept from starting goes on as the object
    // wakes, whatever woke it.
    queueMicrotask(() => {
      this.#resumeBuild();
    });
  }

  /**
   * Begins attaching a file to `personId`'s own chat: a pending record of
   * `card`, by a new ID, which its bytes are stored under next
   * (file-store.ts), then `fileStored`. With the page's `key`, a
   * repeat within a day answers the same file: `ready` when it was
   * finished. A repeat whose file isn't that one (another name, type,
   * size or checksum) is refused (`agent.invalid_request`), so its bytes
   * never land under that file. Refused past the chat's most files, and
   * once its storage holds its most (`#requireRoom`). A pending file
   * past its day goes first, its bytes with it.
   */
  async beginFile(
    personId: string,
    card: FileCard,
    key?: string
  ): Promise<{ id: string; ready?: ChatFile }> {
    await this.conversation.ownChat(personId);
    const now = Date.now();
    const stale = this.#files.sweepable(now);
    for (const id of stale) {
      // oxlint-disable-next-line no-await-in-loop -- few, and rare
      await deleteChatFile(this.ownEnv, this.conversation.ref(), id);
    }
    this.conversation.stillHere();
    this.#files.drop(stale);
    // No await from here on: of two calls with one key, one begins the file.
    const kept = key === undefined ? undefined : this.#attachedWith(key, now);
    if (kept !== undefined) {
      const record = this.#files.get(kept);
      if (
        record === undefined ||
        record.name !== card.name ||
        record.type !== card.type ||
        record.bytes !== card.bytes ||
        record.storedBytes !== card.storedBytes ||
        record.sha256 !== card.sha256
      ) {
        throw agentErrors.create("agent.invalid_request");
      }
      const ready = this.#files.card(kept);
      return ready === undefined ? { id: kept } : { id: kept, ready };
    }
    this.conversation.requireRoom();
    return this.ctx.storage.transactionSync(() => {
      const id = this.#files.begin(card, now);
      if (id === undefined) {
        throw agentErrors.create("agent.too_many_files");
      }
      if (key !== undefined) {
        this.ctx.storage.kv.put(`${attachKeyPrefix}${key}`, {
          fileId: id,
          at: now,
        });
      }
      return { id };
    });
  }

  /**
   * The file `personId`'s chat began attaching with the page's `key`
   * within a day, once it is ready: what a repeat of the attach answers,
   * asked before its bytes are read again (rpc.ts).
   */
  async attachedWith(
    personId: string,
    key: string
  ): Promise<ChatFile | undefined> {
    await this.conversation.ownChat(personId);
    const kept = this.#attachedWith(key, Date.now());
    return kept === undefined ? undefined : this.#files.card(kept);
  }

  /** The ID of the file begun with `key` within a day, if the chat still has it. */
  #attachedWith(key: string, now: number): string | undefined {
    const before = attachedSchema.safeParse(
      this.ctx.storage.kv.get(`${attachKeyPrefix}${key}`)
    );
    return before.success &&
      now - before.data.at < attachKeyMs &&
      (this.#files.get(before.data.fileId)?.state ?? "removed") !== "removed"
      ? before.data.fileId
      : undefined;
  }

  /**
   * Admits a question of `personId`'s chat before anything of it is kept:
   * refused once the chat holds its most (`#requireRoom`); else the files
   * it names, as it carries them, each ready and carried by no question
   * yet in their own chat in Grasp, else refused with
   * `agent.file_not_found`.
   */
  async #admitQuestion(
    personId: string,
    fileIds: readonly string[]
  ): Promise<{ id: string; type: string }[]> {
    this.conversation.requireRoom();
    if (fileIds.length === 0) {
      return [];
    }
    await this.conversation.ownChat(personId);
    return this.#files.unsent(fileIds);
  }

  /**
   * Finishes attaching file `fileId` once its bytes are stored: checked
   * against its record, then ready, audited as `by`'s with its ID, type
   * and size, never its name or what it holds. Its card.
   */
  async fileStored(
    personId: string,
    fileId: string,
    by: AuditActor
  ): Promise<ChatFile> {
    await this.conversation.ownChat(personId);
    const kept = this.#files.get(fileId);
    if (kept === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    // Checked again for one ready already: its bytes are answered only as
    // its record names them.
    if (
      !(await storedAs(this.ownEnv, this.conversation.ref(), fileId, {
        bytes: kept.storedBytes,
        sha256: kept.sha256,
      }))
    ) {
      throw agentErrors.create("agent.file_not_found");
    }
    this.conversation.stillHere();
    // Audited only by the call that made it ready: one removed meanwhile
    // was never attached, and one a call made ready meanwhile is that
    // call's.
    const { card, attached } = this.ctx.storage.transactionSync(() => {
      const ready = this.#files.ready(fileId);
      if (ready === undefined) {
        return { card: this.#files.card(fileId), attached: false };
      }
      this.conversation.outbox(by, "chat.file_attached", {
        file: fileId,
        type: kept.type,
        bytes: kept.bytes,
      });
      return { card: ready, attached: true };
    });
    if (attached) {
      this.conversation.deliverAudit();
    }
    if (card === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    return card;
  }

  /**
   * Removes a file `personId` attached that no question carried yet,
   * audited as `by`'s with its ID: marked removed first, so nothing shows
   * or carries it, then its bytes, then its record, so a removal that
   * failed on the way is finished by the next (or by the next attach's
   * sweep, `ChatFileRecords.sweepable`), audited once. One a question
   * carried stays with it (`agent.file_not_found`), and none goes while
   * the chat has a turn (`agent.busy`).
   */
  async removeFile(
    personId: string,
    fileId: string,
    by: AuditActor
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    // pi's turn, or a question being prepared that may carry it, which
    // holds the turn from before its first await (`#turn`).
    if (
      (await this.conversation.activeTurn()) !== undefined ||
      this.conversation.live !== undefined
    ) {
      throw agentErrors.create("agent.busy");
    }
    this.conversation.stillHere();
    const removed = this.ctx.storage.transactionSync(() => {
      const marked = this.#files.remove(fileId);
      if (marked === true) {
        this.conversation.outbox(by, "chat.file_removed", { file: fileId });
      }
      return marked;
    });
    if (removed === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    if (removed) {
      this.conversation.deliverAudit();
    }
    await deleteChatFile(this.ownEnv, this.conversation.ref(), fileId);
    this.#files.drop([fileId]);
  }

  /**
   * What the chat's messages after message `after` said, a page of them
   * (transcript.ts `saidAfter`), up to its last message, told to its
   * list or not yet, and the last message the page went through: its
   * person's object reads it to index what it couldn't as it was said
   * (workspace.ts `#catchUpSearch`). Reading past what the list was told
   * is harmless, as each message is indexed once.
   */
  async saidAfter(after: number): Promise<SaidPage> {
    if ((await this.conversation.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const { transcript } = this.conversation;
    return await transcript.saidAfter(after, await transcript.lastId());
  }

  /**
   * Where search `query` was said in message `messageId`, as a short
   * stretch around it (search.ts `snippetOf`); null when it isn't,
   * or none is named. Its person's object asks, for its own search.
   */
  async saidAround(
    messageId: number | null,
    query: string
  ): Promise<ChatSearchSnippet | null> {
    if ((await this.conversation.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const message =
      messageId === null
        ? undefined
        : await this.conversation.transcript.message(messageId);
    return message === undefined ? null : snippetOf(saidOf(message), query);
  }

  // A credential request (rpc.ts): a press takes the call once, for
  // the chat's person in their own chat in Grasp, never while its agent
  // works, as its question would be refused.

  // The card stays pending until Workspace accepts its continuation.
  // Retries use the same send key, even if the first acknowledgement was lost.
  async takeSecretRequest(
    personId: string,
    callId: string,
    target: string,
    action: "saved" | "declined"
  ) {
    await this.conversation.ownChat(personId);
    const call = await this.conversation.transcript.call(
      "requestSecret",
      callId
    );
    const parsed = takenSchemas.requestSecret.safeParse(call?.args);
    const active = await this.conversation.activeTurn();
    if (
      !call ||
      !parsed.success ||
      this.conversation.transcript.secretMessageId(callId) !== call.id ||
      parsed.data.target !== target ||
      this.ctx.storage.kv.get(answeredSecret(callId)) !== undefined
    ) {
      throw missingSecret();
    }
    const { id } = call;
    const pending = this.#pending(callId);
    if (pending && !(await this.#expiredBeforeAcceptance(pending))) {
      if (pending.id !== id || pending.answer.status !== action) {
        throw missingSecret();
      }
      return { pending };
    }
    if (this.conversation.live !== undefined || active !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    if (pending) {
      this.#discardExpired(callId, pending);
    } else if (this.#taken.taken("requestSecret", callId)) {
      if (action !== "saved") {
        throw missingSecret();
      }
      let saved;
      try {
        saved = await this.ownEnv.CONNECT.sealedChatSecret({
          userId: personId,
          chatId: this.conversation.ref().chatId,
          callId,
          target,
        });
      } catch {
        throw agentErrors.create("agent.secret_failed");
      }
      if (!saved) {
        // A crash before sealing or an expired receipt leaves just the
        // reservation. Retry under it. Connect serializes competing seals.
        this.#requireReservation(callId, id);
        if (this.#pending(callId)) {
          throw missingSecret();
        }
        return { id, fields: parsed.data.fields };
      }
      return { pending: this.#stage(callId, id, saved) };
    } else {
      this.#taken.take("requestSecret", callId, call, "agent.secret_not_found");
    }
    if (action === "declined") {
      return { pending: this.#stage(callId, id, "declined") };
    }
    return { id, fields: parsed.data.fields };
  }

  async #expiredBeforeAcceptance(pending: Continuation): Promise<boolean> {
    if (!("expiresAt" in pending) || Date.now() < pending.expiresAt) {
      return false;
    }
    // A lost acknowledgement must still settle the original turn.
    const { accepted } = await this.conversation.secretTurn(pending.key);
    return !accepted;
  }

  #discardExpired(callId: string, pending: Continuation): void {
    // Recheck after consulting pi. Keep the reservation for the new decision.
    this.#requireReservation(callId, pending.id);
    if (this.#pending(callId)?.key !== pending.key) {
      throw missingSecret();
    }
    this.ctx.storage.kv.delete(pendingSecret(callId));
  }

  #pending(callId: string): Continuation | undefined {
    const value = this.ctx.storage.kv.get(pendingSecret(callId));
    return value === undefined ? undefined : continuation.parse(value);
  }

  #requireReservation(callId: string, id: number): void {
    if (
      this.conversation.transcript.secretMessageId(callId) !== id ||
      !this.#taken.taken("requestSecret", callId) ||
      this.ctx.storage.kv.get(answeredSecret(callId)) !== undefined
    ) {
      throw missingSecret();
    }
  }

  #stage(
    callId: string,
    id: number,
    receipt: SealedChatSecret | "declined"
  ): Continuation {
    this.#requireReservation(callId, id);
    const prior = this.#pending(callId);
    if (prior) {
      return prior;
    }
    const key = secretAnswerPrefix + crypto.randomUUID();
    const pending: Continuation =
      receipt === "declined"
        ? { key, id, answer: { status: "declined" } }
        : {
            key,
            id,
            expiresAt: receipt.expiresAt,
            answer: {
              status: "saved",
              secretRef: receipt.secretRef,
              masks: receipt.masks,
            },
          };
    this.ctx.storage.kv.put(pendingSecret(callId), pending);
    return pending;
  }

  async stageSecret(
    personId: string,
    callId: string,
    id: number,
    receipt: SealedChatSecret
  ) {
    await this.conversation.ownChat(personId);
    return this.#stage(callId, id, receipt);
  }

  async settleSecret(
    personId: string,
    callId: string,
    key: string
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    const pending = this.#pending(callId);
    if (pending?.key !== key) {
      throw agentErrors.create("agent.secret_not_found");
    }
    const { answer, id } = pending;
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.kv.put(
        answeredSecret(callId),
        JSON.stringify(answer.status === "saved" ? answer.masks : null)
      );
      this.ctx.storage.kv.delete(pendingSecret(callId));
    });
    this.#replacedSeq += 1;
    this.#replaced.set(id, this.#replacedSeq);
    this.#watchChanged();
  }

  /**
   * The plan the call `callId` proposed (`proposePlan`), for Build it, with
   * the apps it needs connected, as kept with the call's result, and the
   * parts it makes, each with the ID it is made with and whether it was
   * before: the same ones however often it is asked, so one that stopped
   * partway goes on with what it made, and two at once make the same.
   * `agent.plan_not_found` for a call the chat doesn't hold, one the tool
   * refused or kept no needs with though it names some, or a plan built
   * already (`planBuilt`); `agent.busy` while the chat's agent works.
   */
  async takePlan(
    personId: string,
    callId: string
  ): Promise<{ plan: ChatPlan; needs: ChatPlanNeed[]; parts: MadePart[] }> {
    await this.conversation.ownChat(personId);
    const call = await this.conversation.transcript.call("proposePlan", callId);
    const active = await this.conversation.activeTurn();
    const { args } = this.#taken.open(
      "proposePlan",
      callId,
      call,
      "agent.plan_not_found"
    );
    if (this.conversation.live !== undefined || active !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    this.conversation.stillHere();
    const plan = takenSchemas.proposePlan.parse(args);
    const needs = planNeedsApps(plan)
      ? chatPlanNeedsSchema.min(1).safeParse(call?.details).data
      : [];
    if (needs === undefined) {
      throw agentErrors.create("agent.plan_not_found");
    }
    return {
      plan,
      needs,
      parts: this.conversation.binding.parts(
        callId,
        plan.parts.map(({ kind }) => kind)
      ),
    };
  }

  /** The chat's agent has Build it of plan `callId`, all it lists made: it is built once. */
  async planBuilt(personId: string, callId: string): Promise<void> {
    await this.conversation.ownChat(personId);
    this.conversation.stillHere();
    this.#taken.mark("proposePlan", callId);
  }

  /**
   * Makes the Soul message `messageId` proposed, as `by` said yes to it
   * with the look they picked (`ChatsApi.makeSoul`): exactly what its card
   * shows, and theirs. The key it is made by is this chat's and that
   * message's, so however many presses, tabs or restarts come between, one
   * is made, and the look of the first stands. `agent.busy` while the
   * chat's agent works, for one not made yet. Its agent is told once before
   * it is kept with the message, so its card says so only once both have
   * happened; what is kept already answers as it is.
   */
  async makeSoul(
    by: Identity,
    { messageId, ...look }: SoulYes
  ): Promise<SoulMade> {
    await this.conversation.ownChat(by.userId);
    const { kv } = this.ctx.storage;
    const kept = soulMadeOf(kv, messageId);
    if (kept !== undefined) {
      return kept;
    }
    const call = await this.conversation.transcript.latestCall(proposeSoulName);
    const active = await this.conversation.activeTurn();
    const soul = soulProposalSchema.safeParse(call?.args);
    if (call?.id !== messageId || !soul.success) {
      throw teammateErrors.create("teammate.conflict");
    }
    if (this.conversation.live !== undefined || active !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    this.conversation.stillHere();
    const { teammateId, hue, shape } = await createProfile(
      this.ownEnv,
      by,
      {
        ...soul.data,
        ...look,
        // Of the shapes drawn by hand (chat/cards/soul-card.tsx `lookFrom`).
        variant: null,
        outsideMail: "review",
        key: `chat:${this.ctx.id.toString()}:${messageId}`,
      },
      true
    );
    const made: SoulMade = { teammateId, hue, shape };
    // Its chat deleted meanwhile: the Soul stands, with no card to say so.
    if (this.conversation.erased()) {
      return made;
    }
    try {
      await this.conversation.note(soulMadeNote, `soul:${messageId}`);
    } catch (error) {
      if (this.conversation.erased()) {
        return made;
      }
      throw error;
    }
    if (this.conversation.erased()) {
      return made;
    }
    keepSoulMade(kv, messageId, made);
    this.#replacedSeq += 1;
    this.#replaced.set(messageId, this.#replacedSeq);
    this.#watchChanged();
    return made;
  }

  /** Gives back the credential request `callId` a press took, of which nothing was kept. */
  async releaseSecret(personId: string, callId: string): Promise<void> {
    await this.conversation.ownChat(personId);
    if (
      this.#pending(callId) ||
      this.ctx.storage.kv.get(answeredSecret(callId)) !== undefined
    ) {
      return;
    }
    this.#taken.release("requestSecret", callId);
  }

  // What the chat is about, its mode and its plan (binding.ts).

  /**
   * Settles what the chat is about with its first question, for good:
   * `about`, else nothing in particular. One that came to make something
   * (`listed.make`) and has no subject is settled as Build it makes it
   * (`AgentConversation.partMade`); but for a Soul, which its chat is
   * never about: it makes one, and doesn't become it. One that has made
   * something, with nothing settled, is about nothing. A question about something else is refused
   * (`agent.chat_about_other`). `asker`: whose own words it is asked in, for
   * whether a Soul asked them something first; none for one core asks.
   */
  async #bind(
    about: ChatAbout | undefined,
    { make }: TurnListed,
    asker: string | undefined
  ): Promise<void> {
    const { binding, transcript } = this.conversation;
    if (binding.about() === undefined) {
      const asked = (await transcript.lastId()) > 0;
      const askedFirst =
        !asked &&
        asker !== undefined &&
        about?.kind === "teammate" &&
        (await asksFirst(this.ownEnv, asker, about.id));
      this.conversation.stillHere();
      // One that came to make something, and may still.
      const makes =
        make !== null &&
        make.kind !== "soul" &&
        (asked
          ? this.conversation.workedNow().length === 0
          : about === undefined);
      if (!makes) {
        binding.settle(asked ? null : (about ?? null), askedFirst);
        // Its list finds it by its subject from now on.
        this.#tellList();
        this.#watchChanged();
      }
    }
    const bound = binding.about() ?? null;
    if (about !== undefined && (bound === null || !sameSubject(bound, about))) {
      throw agentErrors.create("agent.chat_about_other");
    }
  }

  /**
   * Puts `personId`'s own chat in `mode` (`ChatBindingRecord.setMode`), as
   * its list and followers are told: once an approved build has started,
   * which the mode set after it says nothing of.
   */
  async setMode(personId: string, mode: ChatMode): Promise<void> {
    await this.conversation.ownChat(personId);
    await this.#startBuildFirst();
    this.conversation.stillHere();
    if (this.conversation.binding.setMode(mode)) {
      this.#tellList();
      this.#watchChanged();
    }
  }

  /**
   * Approves the plan of `personId`'s own chat (`ChatsApi.approvePlan`), as
   * `by`: their rights on the App and its draft's revision read now, then
   * in one step, with nothing awaited, the chat idle, the plan its latest
   * and waiting, and the draft where they saw it (`ChatBindingRecord.approve`),
   * with its audit event. The build it starts is kept with it, and when the
   * alarm starts it, so a restart before pi has it starts it again, by the
   * same ID, once. The same
   * approval again only makes sure of that.
   */
  async approvePlan(
    personId: string,
    { plan: callId, revision, ...question }: ChatPlanApproval,
    by: AuditActor
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    const { binding } = this.conversation;
    const repeated = () => binding.approvedBefore(callId, revision);
    if (!repeated()) {
      const planned = binding.approvable(callId);
      const active = await this.conversation.activeTurn();
      const person = await memberTakingTurn(this.ownEnv, personId);
      const app = await editableApp(this.ownEnv, person, planned.appId);
      const { revision: now, paths: changed } = await changedSince(
        this.ownEnv,
        app.id,
        planned.revision
      );
      // No await from here until it is kept. Pressed twice: the first stands.
      if (repeated()) {
        await this.#startBuild();
        return;
      }
      if (this.conversation.live !== undefined || active !== undefined) {
        throw agentErrors.create("agent.busy");
      }
      this.conversation.stillHere();
      try {
        binding.approve({ callId, revision, now, changed, question }, () => {
          this.conversation.outbox(by, "chat.plan_approved", {
            app: app.id,
            plan: callId,
            revision,
          });
          this.conversation.marks.due(
            buildDestination,
            Date.now() + buildStartMs
          );
        });
      } finally {
        // Approved, or shown what changed, to approve again.
        this.#tellList();
        this.#watchChanged();
      }
      this.conversation.deliverAudit();
      await this.conversation.armChores();
    }
    await this.#startBuild();
  }

  /** The start of the approved build under way (`#startBuild`). */
  #building: Promise<void> | undefined;

  /**
   * Has the chat's agent build the plan its person approved, once, whoever
   * asks and however often: resolves once pi has it, at once when it has it
   * already or none is owed. A build refused leaves its plan waiting for
   * approval again, with why (thrown); one that failed short of a refusal
   * stays owed, to start again (`refusesBuild`).
   */
  async #startBuild(): Promise<void> {
    this.#building ??= (async () => {
      try {
        await this.#startOwedBuild();
      } finally {
        this.#building = undefined;
      }
    })();
    await this.#building;
  }

  /**
   * Starts an approved build that has yet to, before anything else of the
   * chat: one that can't start leaves its plan to approve again, as the
   * chat shows, and what came goes on.
   */
  async #startBuildFirst(): Promise<void> {
    try {
      await this.#startBuild();
    } catch {
      // Its plan waits to be approved again.
    }
  }

  /**
   * Goes on with an approved build a restart kept from starting: as the
   * object wakes, whatever woke it, as a page follows the chat, or by its
   * alarm. One that can't start leaves its plan to approve again; one pi
   * couldn't be asked of is tried again, later each time.
   */
  async #goOnWithBuild(): Promise<void> {
    const { binding, marks } = this.conversation;
    const due = marks.of(buildDestination);
    try {
      await this.#startBuild();
    } catch (error) {
      log.warn("chat.approved_build_refused", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
    }
    if (binding.owedBuild() === undefined) {
      marks.done(buildDestination, due);
      return;
    }
    marks.failed(buildDestination, ({ tries }) =>
      doublingMs(listRetryMs, tries, listRetryMostMs)
    );
    await this.conversation.armChores();
  }

  /**
   * Goes on with an approved build yet to start, in the background
   * (`#goOnWithBuild`); one that failed before is left to its alarm.
   */
  #resumeBuild(): void {
    const { binding, marks, transcript } = this.conversation;
    if (
      transcript.facts !== undefined &&
      !this.conversation.erased() &&
      binding.owedBuild() !== undefined &&
      marks.of(buildDestination)?.failing === undefined
    ) {
      this.ctx.waitUntil(this.#goOnWithBuild());
    }
  }

  async #startOwedBuild(): Promise<void> {
    const { binding, marks } = this.conversation;
    const owed = binding.owedBuild();
    const facts = await this.conversation.factsOrNone();
    if (owed === undefined || facts === undefined) {
      return;
    }
    const { turnId, question } = owed;
    const due = marks.of(buildDestination);
    try {
      const chat = await this.conversation.turnChat(facts.personId);
      await this.conversation.askOnce(
        chat,
        // Named by now, as it was asked for the plan.
        { title: "", make: null },
        question,
        { turnId }
      );
    } catch (error) {
      // A failure that came after pi had it lost only its answer.
      if (!(await this.conversation.asked(turnId))) {
        // A refusal that says why (the plan, the draft, the person's
        // rights, the chat) leaves its plan to approve again. One that says
        // nothing of the build (a store or a call away, a turn under way
        // that never takes it) leaves it owed, as its mark still is, to
        // start again (`#goOnWithBuild`).
        if (refusesBuild(error)) {
          binding.buildRefused(turnId);
          this.#tellList();
          this.#watchChanged();
        }
        throw error;
      }
    }
    binding.buildTaken(turnId);
    marks.done(buildDestination, due);
  }

  /**
   * The files of `personId`'s chat, as its agent lists them
   * (`tools.chatFiles()`): never what they hold.
   */
  async files(
    personId: string
  ): Promise<(ChatFile & { question: number | null })[]> {
    await this.conversation.ownedBy(personId);
    const files = this.#files.list();
    if (files.length > 0) {
      this.conversation.runs.noteAttachmentRead();
    }
    return files;
  }

  /**
   * One of the files of `personId`'s chat with its text, for its agent
   * (`tools.chatReadFile`); `undefined` for none the chat has.
   */
  async file(
    personId: string,
    fileId: string
  ): Promise<(ChatFile & { text: string }) | undefined> {
    await this.conversation.ownedBy(personId);
    const card = this.#files.card(fileId);
    if (card === undefined) {
      return undefined;
    }
    let text = "";
    if (!isChatPictureType(card.type)) {
      const bytes = await readChatFile(
        this.ownEnv,
        this.conversation.ref(),
        fileId
      );
      if (bytes === null) {
        return undefined;
      }
      text = new TextDecoder().decode(bytes);
    }
    this.conversation.stillHere();
    this.conversation.runs.noteAttachmentRead();
    return { ...card, text };
  }

  /**
   * One of the chat's pictures whole, for its turn to show the model;
   * `undefined` for none, and for one larger than `maxBytes`, unread.
   */
  async #picture(
    fileId: string,
    maxBytes: number
  ): Promise<{ type: ChatPictureType; bytes: Uint8Array } | undefined> {
    const type = this.#files.picture(fileId);
    const kept = this.#files.get(fileId);
    if (
      type === undefined ||
      kept === undefined ||
      kept.storedBytes > maxBytes
    ) {
      return undefined;
    }
    const bytes = await readChatFile(
      this.ownEnv,
      this.conversation.ref(),
      fileId
    );
    if (bytes === null || this.conversation.erased()) {
      return undefined;
    }
    this.conversation.runs.noteAttachmentRead();
    return { type, bytes };
  }

  /**
   * The type of `personId`'s own picture `fileId`, for its page to show
   * it again, streamed by the caller from the bucket; `undefined` for any
   * other chat's, a file that isn't a picture, and one the chat lacks.
   */
  async ownPicture(
    personId: string,
    fileId: string
  ): Promise<ChatPictureType | undefined> {
    try {
      await this.conversation.ownChat(personId);
    } catch {
      return undefined;
    }
    return this.#files.picture(fileId);
  }

  /**
   * Keeps how `personId` reacted to answer `messageId` of their own chat
   * (`null`: not), audited as `by`'s: anything but an answer of the chat
   * is refused. No turn starts for it: the model is told with their next
   * question (reactions.ts).
   */
  async rate(
    personId: string,
    messageId: number,
    rating: ChatRating | null,
    by: AuditActor
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    if (!(await this.conversation.transcript.isAnswer(messageId))) {
      throw agentErrors.create("agent.invalid_request");
    }
    this.conversation.stillHere();
    this.ctx.storage.transactionSync(() => {
      this.conversation.transcript.rate(messageId, rating);
      this.conversation.outbox(by, "chat.answer_rated", {});
    });
    this.conversation.deliverAudit();
  }

  /**
   * Tells the chat's person's object where the chat stands now
   * (`Workspace.chatChanged`), after anything kept: one call after the
   * other, each of the latest, in the background.
   */
  #tellList(): void {
    const before = this.#listing;
    const told = (async () => {
      await before;
      await this.#tellListNow();
    })();
    this.#listing = told;
    this.ctx.waitUntil(told);
  }

  /**
   * Tells the list where the chat stands, with what its messages said
   * since it was last told, a page a call: never rejects. A call that
   * fails is made again by the alarm, later each time, so the list lags
   * and is never lost; a chat its person's object no longer holds tells
   * it nothing more. With each, its turn as it is now (`#turnTold`), told also when only
   * that changed.
   */
  async #tellListNow(): Promise<void> {
    // As it was before this tell: one asked for, or failed, meanwhile is
    // still due after it (`DeliveryMarks.done`).
    const seen = this.conversation.marks.of(listDestination);
    try {
      await this.#tellListOf(
        this.conversation.transcript.facts === undefined
          ? undefined
          : await this.conversation.transcript.listed()
      );
      this.conversation.stillHere();
      this.conversation.marks.done(listDestination, seen);
    } catch (error) {
      log.warn("chat.changed_failed", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      await this.#tellListLater();
    }
  }

  /** Tells the list (`#tellListNow`) that the chat stands as `listed`: throws when it can't. */
  async #tellListOf(listed: ChatListed | undefined): Promise<void> {
    const { transcript } = this.conversation;
    const told = z.int().safeParse(this.ctx.storage.kv.get(listedKey));
    let through = told.success ? told.data : 0;
    const turn = this.#turnTold();
    const turnNow = JSON.stringify(turn);
    const titled = turnToldSchema.shape.title.safeParse(
      this.ctx.storage.kv.get(titledKey)
    ).data;
    const newer = listed !== undefined && listed.lastMessageId > through;
    // Told it all already: nothing due either (`#tellListNow`).
    if (
      !newer &&
      titled === undefined &&
      (turn === undefined || this.ctx.storage.kv.get(turnToldKey) === turnNow)
    ) {
      return;
    }
    const turnNowTold =
      titled === undefined ? turn : { ...turn, title: titled };
    const ref = this.conversation.ref();
    const person = workspace(this.ownEnv, ref.workspaceId);
    for (;;) {
      // Up to the message `listed` names: what was shown since it was read
      // goes with the next telling, which finds it newer.
      const page = newer
        ? // oxlint-disable-next-line no-await-in-loop -- a page after the other
          await transcript.saidAfter(through, listed.lastMessageId)
        : { said: [], through };
      // oxlint-disable-next-line no-await-in-loop -- a page after the other
      await person.chatChanged(ref, listed ?? null, page.said, turnNowTold);
      // Erased meanwhile: refused into the catch, which keeps nothing.
      this.conversation.stillHere();
      this.ctx.storage.kv.put(turnToldKey, turnNow);
      if (
        listed === undefined ||
        page.through <= through ||
        page.through >= listed.lastMessageId
      ) {
        if (page.through > through) {
          this.ctx.storage.kv.put(listedKey, page.through);
        }
        break;
      }
      ({ through } = page);
      this.ctx.storage.kv.put(listedKey, through);
    }
    if (listed?.named !== undefined) {
      transcript.namedTold(listed.named);
    }
    if (titled !== undefined) {
      this.#titleTold(titled);
    }
  }

  /** Notes the list was told title `titled` (`titledKey`), unless another came since. */
  #titleTold(titled: NonNullable<TurnTold["title"]>): void {
    if (
      JSON.stringify(this.ctx.storage.kv.get(titledKey)) ===
      JSON.stringify(titled)
    ) {
      this.ctx.storage.kv.delete(titledKey);
    }
  }

  /** Has the alarm tell the list again, later each time a tell fails in a row. */
  async #tellListLater(): Promise<void> {
    if (this.conversation.erased()) {
      return;
    }
    this.conversation.marks.failed(listDestination, ({ tries }) =>
      doublingMs(listRetryMs, tries, listRetryMostMs)
    );
    try {
      await this.conversation.armChores();
    } catch {
      // Told again with the next message kept.
    }
  }

  /**
   * The chat's turn as its person's list shows it: whether one runs, from
   * under way (`#turn`) to its end in pi, but for while its run only waits
   * on its person's decision (`AgentConversation.runningForList`); and,
   * while none runs, whether the chat holds a change that waits on its
   * person (`conversation.write`), as the Inbox lists it. Its page's card
   * also needs the run that waits on it, so the mark can outlast the card
   * where a Stop's decline couldn't be told to connect, until it is.
   * None before the chat knows what it is (`#factsOrNone`). And what the
   * chat is about and its mode, the copy its list finds it by.
   */
  #turnTold(): TurnTold | undefined {
    const { conversation } = this;
    if (conversation.transcript.facts === undefined) {
      return undefined;
    }
    const running = conversation.runningForList();
    const holds = conversation.write.get() !== undefined;
    const asks = conversation.asks() !== undefined;
    const about = conversation.binding.about();
    return {
      running,
      waiting: !running && (holds || asks),
      asks: !running && !holds && asks,
      cutOff: conversation.shown.cutOff,
      passes: conversation.shown.passes,
      ...(about === undefined ? {} : { about }),
      planMode: conversation.binding.mode() === "plan",
    };
  }

  /**
   * The page of `personId`'s own chat before the message with ID `before`,
   * as its follow shows messages: refused as no such chat for anyone else.
   */
  async history(
    personId: string,
    before: unknown
  ): Promise<{ messages: ChatMessage[]; older: boolean }> {
    const upTo = z.int().positive().safeParse(before);
    if (!upTo.success) {
      throw agentErrors.create("agent.invalid_request");
    }
    await this.conversation.ownChat(personId);
    await this.conversation.withholdErased();
    const { transcript } = this.conversation;
    const { after, older } = await transcript.pageBefore(upTo.data);
    const shown = await transcript.between(after, upTo.data);
    return { messages: this.#render(shown), older };
  }

  /**
   * A full check of what an erasure took, asked for by a flush before any
   * in this object's life (`#flush`), then that flush: never rejects. One
   * that fails leaves every result of the chat withheld (`maskedRuns`).
   */
  async #checkForFollowers(): Promise<void> {
    try {
      await this.conversation.withholdErased();
    } catch (error) {
      log.warn("chat.follow_unchecked", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      this.conversation.unchecked ??= this.conversation.maskedRuns();
    } finally {
      this.conversation.checking = undefined;
    }
    this.#watchChanged();
  }

  /**
   * `shown`, read from pi's log, as the person is shown it: rendered as
   * the chat withholds now (`AgentConversation.shownWithheld`), each
   * question with the files it carried. Synchronous: every page and frame
   * goes out with no await after this, so none is rendered as an older
   * erasure count stood.
   */
  #render(shown: readonly Shown[]): ChatMessage[] {
    return this.#withCarried(
      this.conversation.transcript.render(
        shown,
        this.conversation.shownWithheld(),
        {
          accepted: (callId) =>
            this.conversation.transcript.secretMessageId(callId),
          readOutside: this.conversation.runs.readOutside(),
          answer: (id) => {
            const stored = this.ctx.storage.kv.get(answeredSecret(id));
            return typeof stored === "string"
              ? secretMasks.nullable().parse(JSON.parse(stored))
              : undefined;
          },
          soulMade: (id) => soulMadeOf(this.ctx.storage.kv, id),
        }
      )
    );
  }

  // A returning socket may hold any previous rendering of a card.
  // Re-read the durable index on wake, a new entry or the first outside read.
  #syncCards(): void {
    const through = this.conversation.shownUpTo();
    const outside = this.conversation.runs.readOutside();
    if (this.#cardsThrough === through && this.#warned === outside) {
      return;
    }
    this.#cardsThrough = through;
    const cards = this.conversation.transcript.secretCards();
    for (const [id, { teammateId }] of soulsMadeIn(this.ctx.storage.kv)) {
      cards.set(id, `${cards.get(id) ?? ""}${teammateId}`);
    }
    for (const [id, state] of cards) {
      if (
        this.#cards.get(id) !== state ||
        (state !== "" && this.#warned !== outside)
      ) {
        this.#replacedSeq += 1;
        this.#replaced.set(id, this.#replacedSeq);
      }
    }
    this.#cards = cards;
    this.#warned = outside;
  }

  /** `messages`, oldest first, each question with the files it carried. */
  #withCarried(messages: readonly ChatMessage[]): ChatMessage[] {
    const [first] = messages;
    const last = messages.at(-1);
    if (first === undefined || last === undefined) {
      return [];
    }
    const carried = this.#files.carriedAfter(first.id - 1, last.id + 1);
    return messages.flatMap((message) => {
      const shown = withFiles(message, carried);
      return shown === undefined ? [] : [shown];
    });
  }

  /**
   * Keeps Build it on `personId`'s own chat when what it made can't go on
   * in a turn (rpc.ts): their `text` with what was made (`built`),
   * shown as a question is, so the plan waits no more; and the chat
   * stopped for `stopped`, to try again. Its agent is told nothing: what
   * was made, and to build it, goes only with the same Build it asked
   * again (`ChatsApi.build`), in its own turn, held to what it made, never
   * as a note any other turn, under way or next, would read. Refused while
   * the agent works (`agent.busy`): the plan stays to build, with what was
   * made of it.
   */
  async keepBuilt(
    personId: string,
    {
      text,
      built,
      stopped,
    }: { text: string; built: QuestionBuilt; stopped: ChatStop }
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    // Never told to a turn under way, which may change other things.
    const active = await this.conversation.activeTurn();
    if (this.conversation.live !== undefined || active !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    const { plan, app, workflow } = built;
    await this.conversation.work(async (harness) => {
      await harness.keepBuilt(text, {
        plan,
        ...(app === undefined ? {} : { app }),
        ...(workflow === undefined ? {} : { workflow }),
      });
    });
    this.#showStopped(stopped);
  }

  /** Shows why `personId`'s own chat didn't go on by itself (`Workspace.goOn`). */
  async notGoneOn(personId: string, stopped: ChatStop): Promise<void> {
    await this.conversation.ownChat(personId);
    this.#showStopped(stopped);
  }

  /** Has the agent go on by itself with what was allowed or connected while its turn, over now, still ran (`goOnOnceDecided`). */
  async #goOnOnceEnded(): Promise<void> {
    if (!(await this.conversation.allowedMeanwhile())) {
      return;
    }
    const facts = await this.conversation.factsOrNone();
    if (facts !== undefined) {
      await goOnOnceDecided(
        this.ownEnv,
        facts.personId,
        this.conversation.ref()
      );
    }
  }

  #showStopped(stopped: ChatStop): void {
    this.conversation.keepStopped(stopped);
    this.#tellList();
    this.#watchChanged();
  }

  /**
   * Asks `personId`'s own chat's agent `question`, and resolves once pi
   * has it (`ask`); refused when it can't start or fails before then. The turn goes on with nobody waiting: its messages go to the
   * chat's followers as they come, and why it stopped, if it stopped
   * short of an answer (`ChatUpdate.stopped`). With the page's `key`,
   * the question's ID in its turn (workspace.ts `send` keeps the key). Its
   * first question settles what the chat is about (`#bind`); one that puts
   * the chat in Plan mode leaves it there once pi has it, and never
   * otherwise.
   */
  async send(
    personId: string,
    listed: TurnListed,
    { about, planMode, ...question }: AskedQuestion,
    key?: string
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    const chat = await this.conversation.turnChat(personId);
    await this.#startBuildFirst();
    if (
      planMode === true &&
      (this.conversation.binding.about() ?? about)?.kind !== "app"
    ) {
      // Refused before it settles what the chat is about.
      throw agentErrors.create("agent.invalid_question");
    }
    await this.#bind(
      about,
      listed,
      ownTurnOf(key) === undefined ? personId : undefined
    );
    // Its own ID in its turn: the same however often it is sent there, as
    // the page's key is.
    const as = {
      id: key ?? crypto.randomUUID(),
      key,
      ...(planMode === true ? { planMode } : {}),
    };
    await this.conversation.ask(chat, listed, question, as);
  }

  /**
   * Picks up `personId`'s own chat's last turn where it was cut off, with
   * `model` at its effort (`AgentConversation.continueTurn`): resolves
   * once pi has it, as `send` does, and goes on as a question's turn does.
   * With a routine's `key` nobody is there.
   */
  async continueTurn(
    personId: string,
    listed: TurnListed,
    model: Pick<Question, "model" | "effort" | "credential">,
    key?: string
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    const chat = await this.conversation.turnChat(personId);
    await this.#startBuildFirst();
    await this.conversation.continueTurn(chat, listed, model, key);
  }

  /**
   * Asks `personId`'s own chat's last question again, with `model` at its
   * effort, in a turn that may change only what the first might
   * (`AgentConversation.askAgain`): resolves once pi has it, as `send` does.
   */
  async askAgain(
    personId: string,
    listed: TurnListed,
    model: Pick<Question, "model" | "effort" | "credential">
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    const chat = await this.conversation.turnChat(personId);
    await this.#startBuildFirst();
    await this.conversation.askAgain(chat, listed, model);
  }

  /**
   * Whether the question `personId`'s chat took at `at` (ms) is still
   * there: its turn under way, or something of it kept. A key outlives a
   * restart, and a turn that had only just started may not: its question
   * was kept nowhere yet, so a repeat asks it again rather than answer for
   * it (workspace.ts `sentBefore`).
   */
  async questionStands(personId: string, at: number): Promise<boolean> {
    await this.conversation.ownChat(personId);
    if (this.conversation.live !== undefined) {
      return true;
    }
    const listed = await this.conversation.transcript.listed();
    return (
      (listed !== undefined && listed.lastAt >= at) ||
      (await this.conversation.activeTurn()) !== undefined
    );
  }

  /**
   * Stops `personId`'s own chat's running turn, if there is one: the model
   * request or code run in flight ends, and the turn answers `cancelled`;
   * the questions queued into it stay in the chat, not answered, never
   * asked (`ChatHarness.abort`). Answered once pi has the stop, kept
   * (`abort`): a stop that can't reach it fails, for its person to try
   * again. Whether there was a turn to stop.
   */
  async cancel(personId: string): Promise<boolean> {
    await this.conversation.ownChat(personId);
    // pi's turn; or the question being prepared, whose stop is kept for it
    // as it is claimed.
    const turnId =
      (await this.conversation.activeTurn()) ?? this.conversation.live?.id;
    if (turnId === undefined) {
      return false;
    }
    await this.abort(turnId);
    return true;
  }

  /**
   * Has `personId`'s own chat's running turn take the questions queued
   * into it now (`ChatHarness.sendNow`), stopping the answer being
   * written; nothing when no turn runs, or none is queued.
   */
  async sendNow(personId: string): Promise<void> {
    await this.conversation.ownChat(personId);
    const turnId = await this.conversation.activeTurn();
    if (turnId === undefined) {
      return;
    }
    await this.conversation.work(async (harness) => {
      await harness.sendNow(turnId);
    });
  }

  /**
   * Names the chat from `question` in the background, as its first turn
   * (`turn`, as admitted, whose key pays) begins: asked once, when nothing
   * was said in it yet and it is still called after that question
   * (`seedTitleOf`), never for a later question, whether this one's title
   * came or not. Nothing waits on it: the title lands once the model
   * answers (titles.ts), and its list keeps it only if the chat is
   * still called so then (`Workspace.chatChanged`), so a rename or a plan's
   * name that came first stays. Never rejects.
   */
  async #nameChat(
    question: string,
    title: string,
    scope: Omit<AgentScope, "runId">,
    turn: AdmittedSession
  ): Promise<void> {
    if (title !== seedTitleOf(question)) {
      return;
    }
    try {
      if ((await this.conversation.transcript.lastId()) > 0) {
        return;
      }
    } catch (error) {
      // Unread: the chat keeps its seed, and its turn goes on.
      log.warn("chat.title_unasked", errorFields(error));
      return;
    }
    this.ctx.waitUntil(
      (async () => {
        try {
          const proposed = await proposedTitle(
            this.ownEnv,
            scope,
            question,
            turn
          );
          if (proposed === undefined) {
            return;
          }
          // Told as the rest of the list is, again until it is.
          if (this.conversation.erased()) {
            return;
          }
          this.ctx.storage.kv.put(titledKey, proposed);
          this.#tellList();
        } catch (error) {
          // Never expected: the chat keeps its seed.
          log.error("chat.title_unsaved", errorFields(error));
        }
      })()
    );
  }

  /**
   * A page of `person`'s follows the chat (sockets.ts): core's
   * Worker's socket, which names the person its connection's session is,
   * and the last message the page has (`after`; none to follow from the
   * start, where it opens at what they hadn't read by `seen`). Refused as
   * no such chat (404, which ends the watch) for anyone but its person in
   * Grasp, and for a chat erased. What an erasure took is withheld first.
   */
  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    const personId = url.searchParams.get("person") ?? "";
    const after = watchPositionSchema.safeParse(url.searchParams.get("after"));
    const seen = watchPositionSchema.safeParse(url.searchParams.get("seen"));
    if (
      request.headers.get("Upgrade")?.toLowerCase() !== "websocket" ||
      url.pathname !== "/watch" ||
      personId === "" ||
      !after.success ||
      !seen.success
    ) {
      return new Response(null, { status: 400 });
    }
    try {
      await this.conversation.ownChat(personId);
    } catch (error) {
      if (agentErrors.codeOf(error) === "agent.chat_not_found") {
        return new Response(null, { status: 404 });
      }
      throw error;
    }
    await this.conversation.withholdErased();
    if (this.conversation.erased()) {
      return new Response(null, { status: 404 });
    }
    // Its list shows its turn as it is now: one a restart ended too.
    this.#tellList();
    // A turn under way goes on as its chat opens, beside the reads below,
    // and so does an approved build yet to start.
    this.conversation.resumeUnderWay();
    this.#resumeBuild();
    // Read from pi's log, with awaits: whatever the chat shows meanwhile
    // goes in a flush after the accept below (`#changes`).
    const changes = this.#changes;
    let first: FollowerRead;
    try {
      first = await this.#readNow(async () => {
        if (after.data !== null) {
          // Back from where it got to: what it has that reads otherwise
          // now goes with what came since.
          return await this.#followerRead(
            after.data,
            undefined,
            async () => await this.conversation.transcript.window()
          );
        }
        const replacedThrough = this.#replacedSeq;
        return {
          window: await this.conversation.transcript.window(),
          replacedThrough,
        };
      });
    } catch (error) {
      // Erased meanwhile, the reads refused.
      if (agentErrors.codeOf(error) === "agent.chat_not_found") {
        return new Response(null, { status: 404 });
      }
      throw error;
    }
    // Erased meanwhile.
    if (this.conversation.erased()) {
      return new Response(null, { status: 404 });
    }
    // From here on no await: rendered as the chat withholds now, and sent.
    const updates = updatesFor(
      first,
      after.data === null ? { seenUpTo: seen.data } : {}
    );
    // Every call the chat keeps: the page merges them by ID.
    updates.addTools(toolsShown(this.conversation.runs.toolEvents()));
    const shown = "window" in first ? first.window : first.frame;
    const { socket, response } = acceptChatWatcher(
      this.ctx,
      personId,
      shown.through,
      updates.next(
        // What waits as last read, read afresh for it: sent once read.
        this.#watchState(this.#waitsNow(true), true),
        this.#render(shown.shown),
        this.#render(first.replaced ?? []),
        shown.more
      )
    );
    this.#follows.set(socket, updates);
    if (shown.more || this.#changes !== changes) {
      this.#watchChanged();
    }
    return response;
  }

  /**
   * What `read` reads from pi's log, read again should the chat show more
   * meanwhile: what the turn shows with it (`#watchState`, its answer
   * being written) is taken as it is sent, and must not have moved past it.
   */
  async #readNow<T>(read: () => Promise<T>): Promise<T> {
    let upTo: number;
    let value: T;
    do {
      upTo = this.conversation.shownUpTo();
      this.#syncCards();
      // oxlint-disable-next-line no-await-in-loop -- again only when the chat showed more
      value = await read();
    } while (this.conversation.shownUpTo() !== upTo);
    return value;
  }

  /**
   * What a follower that got to message `after` is sent next
   * (`FollowerRead`): the frame after it, with the messages it has that
   * read otherwise since the count it got to, `from` (`#replaced`). One
   * with none yet (`from` undefined: new, or one the object lost track of)
   * is sent every result the chat shows withheld now, and every message
   * that read otherwise since the object started: what it has may predate
   * either. When more follow than a frame, the window `window` reads
   * instead. What reads otherwise that doesn't fit beside the frame waits
   * for the next flush, the frame going alone; when it doesn't fit alone,
   * the window goes instead. A single message larger than a frame goes as
   * a frame of its own.
   */
  async #followerRead(
    after: number,
    from: number | undefined,
    window: () => Promise<Window>
  ): Promise<FollowerRead> {
    const { transcript } = this.conversation;
    const replacedThrough = this.#replacedSeq;
    const withheld =
      from === undefined
        ? await transcript.resultsOf([...this.conversation.shownWithheld()])
        : [];
    const changed = [...this.#replaced].flatMap(([id, seq]) =>
      seq > (from ?? 0) && seq <= replacedThrough ? [id] : []
    );
    const ids = new Set([...withheld, ...changed].filter((id) => id <= after));
    const frame = await transcript.frameAfter(after);
    if (frame.more) {
      return { window: await window(), replacedThrough };
    }
    const replaced = await transcript.only([...ids]);
    // As they read in full: a result withheld now may read again before
    // it goes out (a check that clears it), so the frame never passes
    // what one update carries.
    const fits = shownBytes(frame.shown) + shownBytes(replaced) <= frameBytes;
    if (replaced.length === 0 || fits) {
      return { frame, replaced, replacedThrough };
    }
    // The frame alone, what reads otherwise in the next flush; the window
    // when that doesn't fit alone.
    return frame.shown.length > 0
      ? { frame: { ...frame, more: true }, replaced: [], replacedThrough: from }
      : { window: await window(), replacedThrough };
  }

  /**
   * The chat as its followers see it now, besides its messages: what it
   * worked on and its provenance as last read (`AgentConversation.workedNow`),
   * or read from storage again for a follow that begins (`fresh`); `waits`.
   */
  #watchState(waits: ChatWaits | undefined, fresh = false): ChatState {
    return {
      ...this.conversation.shown,
      worked: this.conversation.workedNow(fresh),
      binding: this.conversation.binding.shown(),
      provenance: this.conversation.provenance(fresh),
      waits,
    };
  }

  /**
   * What waits for the chat's person (`ChatWaits`), as read last, for an
   * update to go with at once: never awaited, so no message or answer
   * streaming in waits on core's database, the chat's step or connect.
   * Each part is read again in the background once what waits changed
   * (`ChatState.held`), for a follow that begins (`fresh`: nothing read
   * before it counts, as what a read holds back, an erasure say, is no
   * change of what waits), or a while after it failed but by a permission
   * (later each time); once read, its followers are sent it.
   */
  #waitsNow(fresh = false): ChatWaits | undefined {
    const waits = this.#waits;
    const { held } = this.conversation.shown;
    if (fresh) {
      waits.value = undefined;
      for (const part of waits.parts) {
        Object.assign(part, { held: null, read: undefined });
      }
    }
    const due = waits.parts.filter(
      (part) => !part.reading && part.held !== held
    );
    if (due.length > 0 && !this.#waitsAwaited()) {
      this.ctx.waitUntil(this.#waitsRead(due, held));
    }
    return waits.value;
  }

  /** Whether a part of what waits is being read that the others go with: any but a slow one. */
  #waitsAwaited(): boolean {
    return this.#waits.parts.some(({ reading, slow }) => reading && !slow);
  }

  /** Has the followers sent what waits as read by now, once only slow parts are still being read. */
  async #waitsSent(): Promise<void> {
    if (this.#waitsAwaited()) {
      return;
    }
    const waits = this.#waits;
    const { parts } = waits;
    if (parts.every(({ slow, read }) => slow || read !== undefined)) {
      const refused = parts.flatMap(
        ({ kinds, read }) =>
          read?.refused ?? kinds.map((kind) => ({ kind, stop: null }))
      );
      waits.value = {
        at: parts.find(({ kinds }) => kinds.includes("step"))?.read?.at ?? 0,
        waiting: parts.flatMap(({ read }) => read?.waiting ?? []),
        more: Object.fromEntries(
          parts.flatMap(({ read }) => Object.entries(read?.more ?? {}))
        ),
        refused,
      };
      const failed = refused.some(
        ({ stop }) => stop?.code.startsWith("permission.") === false
      );
      const { marks } = this.conversation;
      const due = marks.of(waitsDestination);
      if (!failed) {
        marks.done(waitsDestination, due);
        waits.logged = undefined;
      } else if (due === undefined) {
        // Read again from the alarm (`#waitsDue`), later each time.
        marks.failed(waitsDestination, waitsPause);
        await this.conversation.armChores();
      }
    }
    this.#watchChanged();
  }

  /** What waits is due again after failed reads (`waitsPause`): read for followers; with none, no more. */
  #waitsDue(): void {
    const { marks } = this.conversation;
    if (chatFollowers(this.ctx).length === 0) {
      marks.done(waitsDestination, marks.of(waitsDestination));
      return;
    }
    marks.failed(waitsDestination, waitsPause);
    for (const part of this.#waits.parts) {
      if (!part.reading && part.read?.refused.length !== 0) {
        part.held = null;
      }
    }
    this.#watchChanged();
  }

  /**
   * Reads `due` of what waits after change `at`, each part on its own; what
   * is connect's only for a member. One read of a part at a time, so what is
   * sent of it never goes back, however late its answer.
   */
  async #waitsRead(due: readonly WaitsPart[], at: number): Promise<void> {
    const { ownEnv: env, conversation } = this;
    const ref = conversation.ref();
    const userId = personOfWorkspace(ref.workspaceId) ?? "";
    const identity = async () => {
      const member = await memberOf(env, userId);
      if (member === null) {
        throw permissionErrors.create("permission.person_inactive");
      }
      return member.identity;
    };
    let step: ReturnType<typeof conversation.heldStep> | undefined;
    const heldStep = async () => {
      step ??= conversation.heldStep(userId);
      return await step;
    };
    // Of a kind with no bound, its first page is sent, and how many more wait.
    const more: ChatWaits["more"] = {};
    const asked = async (kind: AskKind) => {
      if (conversation.asks() !== kind) {
        return [];
      }
      const ask = await conversation.work(
        async (harness) => await harness.heldAsk(userId)
      );
      return ask?.kind === kind ? [ask] : [];
    };
    const readers: Record<ChatWaitingKind, () => Promise<ChatWaiting[]>> = {
      webSearch: async () => await asked("webSearch"),
      routine: async () => await asked("routine"),
      step: async () => {
        const held = await heldStep();
        return held === null ? [] : [{ kind: "step", item: held }];
      },
      action: async () => {
        const held = await heldStep();
        const ids = new Set(held?.calls.map(({ id }) => id));
        if (ids.size === 0) {
          return [];
        }
        // Never listed with what the run that held it may no longer
        // read: declined then, and refused unchecked. One decided already
        // shows as its step says, unchecked.
        for (const call of held?.calls ?? []) {
          if (call.state === "waiting") {
            // oxlint-disable-next-line no-await-in-loop -- one write waits
            await conversation.heldChecked(userId, call.id);
          }
        }
        const actions = await heldInGrasp(env, await identity());
        return actions.flatMap((action) =>
          ids.has(action.id) ? [{ kind: "action", item: action }] : []
        );
      },
      appWrite: async () => {
        const rows = await conversation.heldAppCalls(userId, "web", Date.now());
        more.appWrite = conversation.heldAppCallsCount(userId) - rows.length;
        const calls = await shownAppCalls(env, rows);
        return calls.map((item) => ({ kind: "appWrite", item }));
      },
      connection: async () => {
        const requests = await chatRequests(env, await identity(), ref);
        return requests.map((item) => ({ kind: "connection", item }));
      },
      packages: async () => {
        const requests = await chatPackageRequests(env, ref);
        return requests.map((item) => ({ kind: "packages", item }));
      },
      start: async () => {
        const person = await identity();
        // Never listed with what an erasure took, as held App writes
        // aren't: checked first while any waits, which withdraws them.
        if ((await heldStartsWaiting(env, person, ref)) > 0) {
          await conversation.erasureChecked(userId);
        }
        // A page, as of held App writes.
        const starts = await heldStartsOf(env, person, ref, heldAppCallsPage);
        more.start =
          (await heldStartsWaiting(env, person, ref)) - starts.length;
        return starts.map((item) => ({ kind: "start", item }));
      },
    };
    const waits = this.#waits;
    await Promise.all(
      due.map(async (part) => {
        Object.assign(part, { held: at, reading: true });
        let slow = false;
        const slowly = setTimeout(() => {
          slow = true;
          part.slow = true;
          this.ctx.waitUntil(this.#waitsSent());
        }, waitsSlowMs);
        const read = await Promise.all(
          part.kinds.map(
            async (kind) =>
              await withinTime(readers[kind], waitsReadMs)
                .then((waiting) => ({ waiting, refused: [] }))
                .catch((error: unknown) => {
                  // An unplanned failure logged once while reads go on failing.
                  const stop = stopReason(ref.chatId, error, waits.logged);
                  waits.logged ??= stop.details?.requestId;
                  return { waiting: [], refused: [{ kind, stop }] };
                })
          )
        );
        clearTimeout(slowly);
        Object.assign(part, { reading: false, slow });
        if (part.held !== null) {
          part.read = {
            at,
            waiting: read.flatMap(({ waiting }) => waiting),
            more: Object.fromEntries(
              part.kinds.flatMap((kind) => {
                const count = more[kind] ?? 0;
                return count > 0 ? [[kind, count]] : [];
              })
            ),
            refused: read.flatMap(({ refused }) => refused),
          };
        }
        await this.#waitsSent();
      })
    );
  }

  /**
   * Sends the chat's followers what changed: at once, then at most every
   * {@link followFlushMs} while it goes on changing
   * ({@link documentFlushMs} where it only `writes` on at a document), one
   * flush at a time, so an answer streaming in costs a few frames a second, its last
   * change never held back.
   */
  #watchChanged(writes = false): void {
    this.#changes += 1;
    this.#flushSoon ||= !writes;
    if (chatFollowers(this.ctx).length === 0) {
      return;
    }
    if (this.#flushTimer !== undefined || this.#flushing !== undefined) {
      this.#flushAgain = true;
      return;
    }
    const flushing = (async () => {
      try {
        await this.#flush();
        this.#flushesFailed = 0;
      } catch (error) {
        // Tried again, as nothing may change after it (a chat that waits for
        // its person): each follower goes on from where it got.
        this.#flushesFailed += 1;
        this.#flushAgain = true;
        this.#flushSoon = true;
        log.warn("chat.follow_unsent", {
          chatSession: this.ctx.id.name,
          ...errorFields(error),
        });
      } finally {
        this.#flushing = undefined;
        this.#restFlush();
      }
    })();
    this.#flushing = flushing;
    this.ctx.waitUntil(flushing);
  }

  /** Lets {@link followFlushMs} go by before the next flush, and again until a document being written is due. */
  #restFlush(): void {
    this.#flushTimer = setTimeout(
      () => {
        this.#flushTimer = undefined;
        if (
          !this.#flushSoon &&
          this.#documentSentAt !== undefined &&
          Date.now() - this.#documentSentAt < documentFlushMs
        ) {
          this.#restFlush();
        } else if (this.#flushAgain) {
          this.#flushAgain = false;
          this.#watchChanged();
        }
      },
      doublingMs(
        followFlushMs,
        Math.max(this.#flushesFailed, 1),
        followRetryMostMs
      )
    );
  }

  /**
   * Sends each follower its next update (`#followerRead`): the messages the
   * chat shows after the last it was sent, a frame of them, with those it
   * has that read otherwise since (`#replaced`), or the newest window in
   * place of all it has. One with more to come gets them in the next flush.
   */
  async #flush(): Promise<void> {
    // Before any check in this object's life (its followers outlived a
    // restart) none is sent stored messages, only what the turn shows now:
    // one is made first, and the flush after it sends them as it left them
    // (`maskedRuns`).
    const checked = this.conversation.unchecked !== undefined;
    if (!checked && this.conversation.checking === undefined) {
      this.conversation.checking = this.#checkForFollowers();
      this.ctx.waitUntil(this.conversation.checking);
    }
    const followers = chatFollowersAt(this.ctx).map((follower) => ({
      ...follower,
      had: this.#follows.get(follower.socket),
    }));
    // Each follower's next update, read first from pi's log: one read for
    // followers that got as far, one window for all that take it.
    const reads = await this.#readNow(async () => {
      let window: Promise<Window> | undefined;
      const readOnce = async () => {
        window ??= this.conversation.transcript.window();
        return await window;
      };
      const shared = new Map<string, Promise<FollowerRead>>();
      return await Promise.all(
        followers.map(async ({ after, had }) => {
          const from = had?.replacedThrough;
          if (!checked) {
            return {
              frame: { shown: [], through: after, more: false },
              replaced: [],
              replacedThrough: from,
            };
          }
          const key = `${after}:${from ?? "none"}`;
          let read = shared.get(key);
          if (read === undefined) {
            read = this.#followerRead(after, from, readOnce);
            shared.set(key, read);
          }
          return await read;
        })
      );
    });
    // From here on no await: each rendered as the chat withholds now, and
    // sent with the turn as it is now, so no follower gets a result an
    // erasure counted meanwhile, nor an answer's end without its message.
    const state = this.#watchState(this.#waitsNow());
    this.#flushSoon = false;
    this.#documentSentAt =
      state.partial?.documents === undefined ? undefined : Date.now();
    const updates = new Map<
      WebSocket,
      { update: ChatUpdate; through: number }
    >();
    for (const [at, { socket, had }] of followers.entries()) {
      const read = reads[at];
      if (read === undefined) {
        continue;
      }
      // As it is now: a call of the chat's code shown meanwhile is in it
      // (`#toolShown`), for one it had none of as the flush began too.
      const follow = updatesFor(read, {}, this.#follows.get(socket) ?? had);
      this.#follows.set(socket, follow);
      if ("window" in read) {
        // A new start: every call the chat keeps.
        follow.addTools(toolsShown(this.conversation.runs.toolEvents()));
      }
      const shown = "window" in read ? read.window : read.frame;
      const update = follow.next(
        state,
        this.#render(shown.shown),
        this.#render(read.replaced ?? []),
        shown.more
      );
      if (shown.more) {
        this.#flushAgain = true;
        this.#flushSoon = true;
      }
      updates.set(socket, { update, through: shown.through });
    }
    pushChatUpdates(this.ctx, updates);
  }

  /** Has every follower sent the call of the chat's code `event` next. */
  #toolShown(event: ChatToolEvent): void {
    for (const socket of chatFollowers(this.ctx)) {
      const follow = this.#follows.get(socket) ?? new ChatUpdates();
      this.#follows.set(socket, follow);
      follow.addTools([event]);
    }
    this.#watchChanged();
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketMessage(socket: WebSocket): void {
    watcherHandlers.message(socket);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketClose(socket: WebSocket, code: number): void {
    watcherHandlers.close(socket, code);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketError(socket: WebSocket): void {
    watcherHandlers.error(socket);
  }

  // What the chat's agent and core ask of it (chat/assistant/conversation.ts),
  // each the conversation's own, as this object declares it: what is reachable
  // over RPC is what this class declares, never the conversation's other
  // members.

  async openCodeRun(...args: Parameters<AgentConversation["openCodeRun"]>) {
    return await this.conversation.openCodeRun(...args);
  }

  async endTurnRun(...args: Parameters<AgentConversation["endTurnRun"]>) {
    return await this.conversation.endTurnRun(...args);
  }

  async partMade(...args: Parameters<AgentConversation["partMade"]>) {
    await this.conversation.partMade(...args);
  }

  async turnGuard(...args: Parameters<AgentConversation["turnGuard"]>) {
    return await this.conversation.turnGuard(...args);
  }

  markDeleting(...args: Parameters<AgentConversation["markDeleting"]>) {
    this.conversation.markDeleting(...args);
  }

  // Without an admitted model: one is taken only from a turn this object
  // starts itself (chat/assistant/conversation.ts `turn`), never from a caller.
  async run(request: TurnRequest, taken?: () => void) {
    return await this.conversation.run(request, taken);
  }

  async note(...args: Parameters<AgentConversation["note"]>) {
    await this.conversation.note(...args);
  }

  async decideWebSearch(
    personId: string,
    id: string,
    approve: boolean
  ): Promise<void> {
    await this.conversation.ownChat(personId);
    await this.conversation.work(async (harness) => {
      await harness.decideWebSearch(personId, id, approve);
    });
  }

  async decideRoutine(
    by: Identity,
    id: string,
    approve: boolean,
    timeZone: string
  ): Promise<void> {
    await this.conversation.ownChat(by.userId);
    await this.conversation.work(async (harness) => {
      await harness.decideRoutine(by, id, approve, timeZone);
    });
  }

  async connected(...args: Parameters<AgentConversation["connected"]>) {
    return await this.conversation.connected(...args);
  }

  async goesOnWith(...args: Parameters<AgentConversation["goesOnWith"]>) {
    return await this.conversation.goesOnWith(...args);
  }

  async heldAt(...args: Parameters<AgentConversation["heldAt"]>) {
    return await this.conversation.heldAt(...args);
  }

  async turnUnderWay(...args: Parameters<AgentConversation["turnUnderWay"]>) {
    return await this.conversation.turnUnderWay(...args);
  }

  async abort(...args: Parameters<AgentConversation["abort"]>) {
    await this.conversation.abort(...args);
  }

  async erase(...args: Parameters<AgentConversation["erase"]>) {
    await this.conversation.erase(...args);
  }

  async erasureChecked(
    ...args: Parameters<AgentConversation["erasureChecked"]>
  ) {
    await this.conversation.erasureChecked(...args);
  }

  async holdChecked(...args: Parameters<AgentConversation["holdChecked"]>) {
    return await this.conversation.holdChecked(...args);
  }

  async heldChanged(...args: Parameters<AgentConversation["heldChanged"]>) {
    await this.conversation.heldChanged(...args);
  }

  override async alarm(): Promise<void> {
    await this.conversation.alarm();
  }
}
