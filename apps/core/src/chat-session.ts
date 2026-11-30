import type { Message } from "@earendil-works/pi-ai";
import { SessionFailed } from "@earendil-works/pi-durable";
import type { Wake } from "@earendil-works/pi-durable";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { agentErrors } from "@grasp-os/shared/agent";
import type { AgentChangeDraft, AgentDraft } from "@grasp-os/shared/agents";
import type {
  AuditActor,
  AuditDetailValue,
  AuditEntry,
} from "@grasp-os/shared/audit";
import { createAuditEvent, delegateActorOf } from "@grasp-os/shared/audit";
import {
  chatHeldDecisionSchema,
  chatMakeSchema,
  isChatPictureType,
  seedTitleOf,
} from "@grasp-os/shared/chat";
import type {
  ChatChannel,
  ChatFile,
  ChatHeldDecided,
  ChatHeldStep,
  ChatMessage,
  ChatOutput,
  ChatPictureType,
  ChatPlan,
  ChatSearchSnippet,
  ChatProvenance,
  ChatRating,
  ChatStopped,
  ChatToolEvent,
  ChatWork,
} from "@grasp-os/shared/chat";
import { internalErrors } from "@grasp-os/shared/errors";
import type { ChatRef } from "@grasp-os/shared/ids";
import { chatIdSchema, workspaceIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelEfforts } from "@grasp-os/shared/models";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";
import { subjectSchema } from "@grasp-os/shared/subject";
import type { Subject } from "@grasp-os/shared/subject";
import { DurableObject } from "cloudflare:workers";
import { drizzle } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { requireAgentReaches } from "./agent-reach.ts";
import {
  auditAgentCall,
  chatAuthority,
  chatContext,
  revokedSince,
} from "./agent-scope.ts";
import type {
  AgentScope,
  CodeRunAdmission,
  CodeRunCall,
} from "./agent-scope.ts";
import { builtNoteText } from "./agent.ts";
import type { CodeRunEnd, QuestionBuilt, TurnContext } from "./agent.ts";
import { turnAgent } from "./agents.ts";
import { drainObjectOutbox } from "./audit-outbox.ts";
import { memberRole } from "./auth/identity.ts";
import {
  channelText,
  heldWriteRefusal,
  turnCheckOf,
} from "./channels/stephen-rules.ts";
import type { HeldWriteRefusal, TurnCheck } from "./channels/stephen-rules.ts";
import { typedOf } from "./chat-addresses.ts";
import { audienceOf } from "./chat-audiences.ts";
import {
  ChatCodeRuns,
  newOutput,
  outputCheckMs,
  outputOf,
  shownText,
  takeLine,
} from "./chat-code-runs.ts";
import type {
  CodeRunOpening,
  MemoryUsed,
  RunOutput,
} from "./chat-code-runs.ts";
import { ChatFileRecords } from "./chat-file-records.ts";
import type { FileCard } from "./chat-file-records.ts";
import {
  deleteChatFile,
  eraseChatFiles,
  readChatFile,
  storedAs,
} from "./chat-file-store.ts";
import type {
  ChatHarness,
  ChatHost,
  QueuedQuestion,
  TurnEnd,
  TurnRequest,
  TurnWaiting,
} from "./chat-harness.ts";
import {
  ChatHeldCalls,
  heldOutcomes,
  maxHeldFunctionChars,
} from "./chat-held-calls.ts";
import type {
  HeldAppCallInput,
  HeldAppCallRow,
  HeldOutcome,
} from "./chat-held-calls.ts";
import { savedOf, withFiles } from "./chat-messages.ts";
import { ChatReplies } from "./chat-replies.ts";
import type { ChannelReply } from "./chat-replies.ts";
import { saidOf, snippetOf } from "./chat-search.ts";
import {
  acceptChatWatcher,
  chatFollowers,
  chatFollowersAt,
  endChatWatches,
  pushChatUpdates,
} from "./chat-sockets.ts";
import { ChatTakenCalls, takenSchemas } from "./chat-taken-calls.ts";
import type { Taken, TakenTool } from "./chat-taken-calls.ts";
import type { ToolCall } from "./chat-tool-events.ts";
import { ChatTranscript, turnToldSchema } from "./chat-transcript.ts";
import type { ChatFacts, TurnTold } from "./chat-transcript.ts";
import {
  answersAlone,
  answerOf,
  askerOf,
  followUpText,
  liveTurnOf,
  mayTakeTurn,
  proposedTitle,
  questionSchema,
  stopReason,
  turnContext,
  turnModel,
  turnQuestion,
  turnScopeOf,
  turnStopError,
} from "./chat-turn.ts";
import type {
  Answer,
  LiveTurn,
  Question,
  QueuedAs,
  TurnAsker,
  TurnChat,
  TurnListed,
} from "./chat-turn.ts";
import { ChatUpdates } from "./chat-updates.ts";
import type { ChatState } from "./chat-updates.ts";
import { ChatWorkRecord } from "./chat-work.ts";
import { codeLimits, codeRuntime } from "./code-mode.ts";
import type { CodeRunStatus } from "./code-run-statuses.ts";
import migrations from "./db/chat/migrations/migrations.js";
import { auditOutbox, maxToolCallIdChars } from "./db/chat/schema.ts";
import { migrateOnWake } from "./db/migrate.ts";
import { workspace } from "./durable-objects.ts";
import {
  erasedSources,
  readableSources,
  withheldDetail,
} from "./history-access.ts";
import { allInOrder } from "./in-order.ts";
import { chatTurnPurpose } from "./model-spend.ts";
import { models } from "./models.ts";
import type { OutsideTextNote } from "./outside-text.ts";
import { watcherHandlers } from "./socket-watchers.ts";
import { retireUnseen } from "./unseen-memories.ts";

// One chat's agent: the object that runs its turns on pi-durable
// (chat-harness.ts), named by its Workspace and chat (`chatSession` in
// durable-objects.ts), in the EU. Its storage is the chat's transcript as
// the model reads it, so deleting the chat deletes it whole (`erase`).
// Each chat its own object, as pi-durable's tables take room of their own:
// a Workspace with hundreds of chats isn't made to load them all, and one
// chat's turn never waits on another's. It is the chat's one host
// (`ChatHost`): pi's storage on the object's SQLite, pi's wake on its
// alarm, as pi's README keeps a Durable Object's, and its `waitUntil`.
//
// What holds wherever the object stops (an eviction, a deploy, a reset,
// running out of memory):
// - A turn under way always has an alarm: one armed before pi opens, before
//   any call that can start work, after every call, and whenever pi's wake
//   changes. An early alarm, or one that fires twice, only resumes what pi
//   holds, which does nothing twice; a missing one would strand the turn.
// - pi opens inside `blockConcurrencyWhile`, once at a time, so no call
//   sees a chat half open; the turn a restart cut short is set up and
//   resumed after it, before any call reaches pi. One that fails to open
//   isn't kept: the next call or alarm opens it again.
// - pi failed by its storage stays closed (it retries nothing): the object
//   drops it at once and opens another only once it has closed (or resets
//   when that takes past `closeMs`), never two over the same storage; its
//   alarm opens it again at once, so the turn goes on.
// - Every open is counted in storage before it is tried, so a reset (out of
//   memory) counts too; one that works clears the count. The alarm tries
//   one that failed again after 30 s, then 1, 2, 4 and 8 min. After
//   `opensMost` failed in a row, a call's among them, the object stops
//   waking itself and tells its Workspace the chat's turn no longer runs,
//   so it never shows busy for good; a call still tries.
// - An erased object never opens pi again.

/** How long a turn under way may go unwatched before its alarm checks on it. */
const heartbeatMs = 60_000;

/** How soon the alarm first tries an open that failed again, doubling after. */
const reopenMs = 30_000;

/** When the alarm tries again after `failed` opens failed in a row. */
const backoffMs = (failed: number): number =>
  failed === 0 ? heartbeatMs : reopenMs * 2 ** (failed - 1);

/** Opens that fail in a row before the object stops waking itself. */
const opensMost = 6;

/** Most a Harness that failed may take to close before the object resets. */
const closeMs = 30_000;

/**
 * Kept once the object is erased (`erase`), and nothing else: it never
 * opens pi again, so nothing that reaches it later (a note on a decision,
 * a stop) brings back what its chat or person's erasure took.
 */
const erasedKey = "erased";

/** What a chat's turn may send now (`ChatSession.turnGuard`). */
export interface TurnGuard {
  /** Runs whose results it withholds. */
  withheld: string[];
  sources: string[];
  stop?: "person_inactive";
}

/**
 * The sources the chat read found erased so far (`#dropErasedCopies`): a
 * source counted once drops what the chat keeps that may quote it once,
 * never what the chat keeps after.
 */
const erasedSourcesKey = "erasedSources";
const erasedSourcesSchema = z.array(z.string());

/**
 * Kept once the object gave the chat's turn up (`#giveUp`): the next open
 * settles that turn as lost, as its Workspace showed it.
 */
const lostKey = "lost";

/** pi's failure of its storage, in the words a person may read. */
const lostOf = (error: unknown): unknown =>
  error instanceof SessionFailed
    ? agentErrors.create("agent.turn_lost")
    : error;

/** How many times in a row storage failed pi once open (`#onFailed`). */
const storageFailuresKey = "storageFailures";

/**
 * Whether the chat's turn runs as pi last showed it (`ChatHost.show`),
 * kept through a restart: a turn whose step waits on its person sits idle
 * for hours, so its object wakes long before pi is opened again.
 */
const runningKey = "running";

/**
 * Kept once its person's object marked the chat deleted (`markDeleting`),
 * until the erase that follows takes everything.
 */
const deletingKey = "deleting";

/** How a page's key for an attached file is kept: the file it attached, and when. */
const attachKeyPrefix = "attach:";
const attachedSchema = z.strictObject({ fileId: z.string(), at: z.int() });

/** How long a page's key for a file holds: a repeat comes within seconds. */
const attachKeyMs = 24 * 60 * 60 * 1000;

/**
 * The last message the chat's person's list was told of, what it said
 * with it (`#tellList`), when the alarm tells it again, and how many
 * tries failed in a row.
 */
const listedKey = "listedThrough";
const listRetryKey = "listRetryAt";

/** What the list was last told of the chat's turn (`#turnTold`), as JSON. */
const turnToldKey = "turnTold";

/**
 * The title the small model proposed for the chat (`#nameChat`), with the
 * seed it replaces, until its list is told it (`#tellListNow`).
 */
const titledKey = "titled";

/**
 * The agents a question `send` was asked still addresses after the one
 * answering it now (`#sentTurns`): each by its ID and name, with the
 * question's model and effort, and the chat as its list had it, by the
 * ID of the asking (`chain`), so an asking a later question replaced
 * stops rather than ask the later one's agents. Kept through restarts,
 * so a turn whose code step waits on its person, which may be days,
 * still has them asked once it settles (`#askFollowUps`); none once its
 * person stops it (`cancel`).
 */
const followUpKey = "follow-up";

const followUpsSchema = z.object({
  chain: z.string(),
  agents: z.array(z.object({ id: z.string(), name: z.string() })),
  model: z.string(),
  effort: z.enum(modelEfforts).optional(),
  listed: z.object({ title: z.string(), make: chatMakeSchema.nullable() }),
});

type FollowUps = z.infer<typeof followUpsSchema>;
const listTriesKey = "listTries";

/** The first pause before the list is told again, doubling, and the longest. */
const listRetryMs = 500;
const listRetryMostMs = 5 * 60 * 1000;

/** The pause before try `tries` of what failed in a row (the list, a reply). */
const retryPauseOf = (tries: number): number =>
  Math.min(listRetryMs * 2 ** (tries - 1), listRetryMostMs);

/** When the alarm tries the outbox again, and how many tries failed in a row. */
const auditRetryKey = "auditRetryAt";
const auditTriesKey = "auditTries";

/** The first pause before the outbox is tried again, doubling, and the longest. */
const auditRetryMs = 5000;
const auditRetryMostMs = 15 * 60 * 1000;

/**
 * Most the chat's own storage holds (`databaseSize`: pi's tables, ours and
 * its keys) before it takes no more that grows it: a tenth of the 10 GB at
 * which an object's writes fail, far above any chat seen. Files' bytes are
 * in the bucket and bounded by their own limits, so they don't count.
 */
export const chatStoredBytesMax = 200 * 1024 * 1024;

/**
 * A message's position as a watch names it in its socket's address: a
 * message ID, or none (an empty or missing value).
 */
const watchPositionSchema = z.preprocess(
  (value) => (value === null || value === "" ? null : Number(value)),
  z.int().nonnegative().nullable()
);

/** How many opens in a row failed, or are under way: none once one works. */
const failedOpensKey = "failedOpens";

/**
 * pi's code (chat-harness.ts), once this isolate has loaded it: with its
 * first chat's open, not as core starts, and never again. Kept as the
 * class, never as a promise of it: an isolate hosts many chats, and a
 * promise belongs to the object that made it, which then runs or holds
 * whatever another object awaits on it.
 */
let harnessClass: typeof ChatHarness | undefined;

/** How often a chat's followers are sent what changed at most, after the first change goes at once. */
const followFlushMs = 50;

/**
 * How a chat's turn ended (`ChatSession.run`), with what its runs gathered
 * for it, for its asker (chat-code-runs.ts `gathered`): the calls its code
 * made, what it read for its check line, and what its answers rest on now.
 */
export type SessionTurnEnd = (TurnEnd | TurnWaiting) & {
  calls: ToolCall[];
  reads: TurnCheck[];
  provenance: ChatProvenance;
};

/**
 * Most of a follow's first frame the calls of the chat's code take, in
 * characters of JSON (each a few hundred: no content, chat.ts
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

/** A turn of the chat's asker as it ended, and the mark its chat app's text gave the model. */
interface TurnOver {
  end: SessionTurnEnd;
  channel: TurnContext["channel"];
}

/**
 * What the asker of a turn that ended as `end` is handed (`ask`): its
 * answer, labelled, with the calls its code made, as its chat's object
 * kept them for it.
 */
const handedOf = (
  { end, channel }: TurnOver,
  via: ChatChannel
): { answer: Answer; calls: ToolCall[] } => ({
  answer: answerOf(end, via, channel),
  calls: end.calls,
});

export class ChatSession extends DurableObject<Env> {
  readonly #db = drizzle(this.ctx.storage);

  /** The records of the chat's files (chat-file-records.ts). */
  readonly #files = new ChatFileRecords(this.#db);

  /** The App writes held in the chat (chat-held-calls.ts). */
  readonly #held = new ChatHeldCalls(this.#db, () => this.#ref());

  /** The chat's code runs and what it read (chat-code-runs.ts). */
  readonly #runs = new ChatCodeRuns(this.#db, this.ctx.storage, () =>
    this.#ref()
  );

  /** What the chat worked on (chat-work.ts). */
  readonly #worked = new ChatWorkRecord(this.#db, this.ctx.storage);

  #opened: Promise<ChatHarness> | undefined;

  /** The Harness `#opened` holds, once open: the one a close drops. */
  #current: ChatHarness | undefined;

  /** Settles once the last Harness dropped has closed: none opens over it. */
  #lastClosed: Promise<unknown> = Promise.resolve();

  /** Set as `erase` begins: the object takes nothing from then on. */
  #erasing = false;

  /** The chat's turn this object takes now, while its asker waits on it (`#turn`). */
  #live: LiveTurn | undefined;

  /** The ID of the turn that took the chat last (`#live`), ended or not. */
  #lastTurn: string | undefined;

  /** Each `ask` this object answers now, by its turn's ID (`ask`). */
  readonly #asking = new Map<
    string,
    Promise<{ answer: Answer; calls: ToolCall[] }>
  >();

  /**
   * How many askings of the agents a question still addresses this
   * object makes now (`followUpKey`), each from the first agent's turn to
   * the last's: while any does, no other asks them, and its person's list
   * shows the chat running.
   */
  #followingUps = 0;

  readonly #host: ChatHost = {
    storage: async () =>
      await openDurableObjectSqliteStorage(this.ctx.storage, {
        prefix: "pi_",
      }),
    arm: (wake) => {
      this.ctx.waitUntil(
        (async () => {
          try {
            await this.#arm(wake);
          } catch {
            // A failed alarm write resets the object; it arms again as it starts.
            this.ctx.abort("The chat's alarm could not be set.");
          }
        })()
      );
    },
    waitUntil: (work) => {
      this.ctx.waitUntil(work);
    },
    transcript: new ChatTranscript(this.#db, this.ctx.storage.kv),
    kept: (runIds) => {
      for (const runId of runIds) {
        this.#runs.dropOutput(runId);
      }
      // The list first: its call is under way before the page is sent
      // what it marks read (`Workspace.markChatRead`).
      this.#tellList();
      this.#watchChanged();
    },
    carried: (messageId, fileIds) => {
      this.#files.carry(messageId, fileIds);
    },
    picture: async (fileId, maxBytes) => await this.#picture(fileId, maxBytes),
    show: (now) => {
      Object.assign(this.#shown, now);
      this.#watchChanged();
      if (now.partial !== undefined && now.partial !== null) {
        this.#live?.onText?.(now.partial.text);
      }
      // Whether a turn runs is what its person's list shows too.
      if (now.running !== undefined) {
        this.ctx.storage.kv.put(runningKey, now.running);
        this.#tellList();
      }
      // Settled: what a chat app's turn ended in is posted where its reply
      // is kept, and the agents its question still addresses are asked.
      if (now.running === false) {
        this.#postReply();
        this.#askFollowUps();
      }
    },
    parked: (step) => {
      this.#parked(step);
    },
    heldChanged: () => {
      this.#bump("held");
    },
    said: (said) => {
      for (const message of said) {
        this.#saved(message);
      }
    },
    // The chat's own turn: its person is the chat's, so nothing here
    // waits on the facts, as a turn set up while pi opens can't.
    own: {
      openCodeRun: async (_personId, turnId, opening) =>
        await Promise.resolve(this.#openRun(turnId, opening)),
      endTurnRun: async (_personId, runId, status) =>
        await this.#endRun(runId, status),
      codeRunOutput: async (_personId, runId, callId, line) => {
        this.#logLine(runId, callId, line);
        await Promise.resolve();
      },
      turnGuard: async (personId) => await this.#guardOf(personId),
    },
  };

  /**
   * What the chat's followers are shown besides its messages and its
   * step's output, as its turn and the calls of its code set it, from
   * when the object last woke (chat-updates.ts `ChatState`); whether a turn
   * runs from before that too (`runningKey`).
   */
  readonly #shown: Omit<ChatState, "output"> = {
    partial: null,
    running: this.ctx.storage.kv.get(runningKey) === true,
    queued: [],
    waiting: null,
    stopped: null,
    held: 0,
    worked: 0,
    provenanceVersion: 0,
    checking: false,
  };

  /**
   * Each follower's next update, by its socket, as far as this object
   * followed it since it woke: one it lost track of is sent whole again.
   */
  readonly #follows = new WeakMap<WebSocket, ChatUpdates>();

  /** While set, what changed waits for it, then goes at once (`#watchChanged`). */
  #flushTimer: ReturnType<typeof setTimeout> | undefined;

  /** Whether something changed while the flush timer ran. */
  #flushAgain = false;

  /** The list's last call (`#tellList`), which the next waits for. */
  #listing: Promise<void> | undefined;

  /** The calls a press took: Build it, Make it, Change it (chat-taken-calls.ts). */
  readonly #taken = new ChatTakenCalls(
    this.ctx.storage.kv,
    this.#host.transcript
  );

  /** Where a chat app's turn that waited posts what it says (chat-replies.ts). */
  readonly #replies = new ChatReplies(
    this.ctx.storage.kv,
    this.#host.transcript
  );

  /**
   * The runs the last full check of what an erasure took couldn't clear
   * (`#replaceErased`); `undefined` before one in this object's life
   * (`#maskedRuns`).
   */
  #unchecked: ReadonlySet<string> | undefined;

  /** A full check asked for by a frame sent before any (`#flush`). */
  #checking: Promise<unknown> | undefined;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    // Its own tables beside pi's (db/chat/schema.ts), once it holds a
    // chat (`#factsOrNone`); none for an erased object, which keeps
    // nothing but that it is.
    if (this.#host.transcript.facts !== undefined && !this.#erased()) {
      this.#migrate();
      // No run is open as the object wakes: a restart ended each.
      this.#runs.closeInterrupted();
    }
  }

  /** Whether its own tables are made in this object's life (`#migrate`). */
  #migrated = false;

  /**
   * Makes the object's own tables, once a life: only for a chat its
   * person's object holds, so a chat ID nobody made leaves nothing.
   */
  #migrate(): void {
    if (!this.#migrated) {
      migrateOnWake(this.ctx, migrations);
      this.#migrated = true;
    }
  }

  /** The chat this object is: its workspace and ID, from its name. */
  #ref(): ChatRef {
    const [workspaceId, chatId] = (this.ctx.id.name ?? "").split("/");
    return {
      workspaceId: workspaceIdSchema.parse(workspaceId),
      chatId: chatIdSchema.parse(chatId),
    };
  }

  /**
   * Refuses what would grow the chat's storage once it holds its most
   * (`chatStoredBytesMax`): the chat stays as it is, readable, and its
   * person is told to start a new one.
   */
  #requireRoom(): void {
    if (this.ctx.storage.sql.databaseSize >= chatStoredBytesMax) {
      throw agentErrors.create("agent.chat_full");
    }
  }

  /**
   * Whether `personId` may change the chat's files, as its own chat in
   * Grasp: refused as no such chat otherwise, as its Workspace refuses.
   */
  async #ownChat(personId: string): Promise<void> {
    await this.#ownedBy(personId, "web");
  }

  /**
   * Whether the chat is `personId`'s (and came through `via`, when given):
   * refused as no such chat otherwise, as its Workspace refuses.
   */
  async #ownedBy(personId: string, via?: ChatChannel): Promise<void> {
    const facts = await this.#factsOrNone();
    if (
      facts === undefined ||
      facts.personId !== personId ||
      (via !== undefined && facts.via !== via)
    ) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /**
   * Begins attaching a file to `personId`'s own chat: a pending record of
   * `card`, by a new ID, which its bytes are stored under next
   * (chat-file-store.ts), then `fileStored`. With the page's `key`, a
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
    await this.#ownChat(personId);
    const now = Date.now();
    const stale = this.#files.sweepable(now);
    for (const id of stale) {
      // oxlint-disable-next-line no-await-in-loop -- few, and rare
      await deleteChatFile(this.env, this.#ref(), id);
    }
    this.#stillHere();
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
    this.#requireRoom();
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
   * asked before its bytes are read again (chats-rpc.ts).
   */
  async attachedWith(
    personId: string,
    key: string
  ): Promise<ChatFile | undefined> {
    await this.#ownChat(personId);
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
    this.#requireRoom();
    if (fileIds.length === 0) {
      return [];
    }
    await this.#ownChat(personId);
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
    await this.#ownChat(personId);
    const kept = this.#files.get(fileId);
    if (kept === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    // Checked again for one ready already: its bytes are answered only as
    // its record names them.
    if (
      !(await storedAs(this.env, this.#ref(), fileId, {
        bytes: kept.storedBytes,
        sha256: kept.sha256,
      }))
    ) {
      throw agentErrors.create("agent.file_not_found");
    }
    this.#stillHere();
    // Audited only by the call that made it ready: one removed meanwhile
    // was never attached, and one a call made ready meanwhile is that
    // call's.
    const { card, attached } = this.ctx.storage.transactionSync(() => {
      const ready = this.#files.ready(fileId);
      if (ready === undefined) {
        return { card: this.#files.card(fileId), attached: false };
      }
      this.#outbox(by, "chat.file_attached", {
        file: fileId,
        type: kept.type,
        bytes: kept.bytes,
      });
      return { card: ready, attached: true };
    });
    if (attached) {
      this.#deliverAudit();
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
    await this.#ownChat(personId);
    // pi's turn, or a question being prepared that may carry it, which
    // holds the turn from before its first await (`#turn`).
    if ((await this.activeTurn()) !== undefined || this.#live !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    this.#stillHere();
    const removed = this.ctx.storage.transactionSync(() => {
      const marked = this.#files.remove(fileId);
      if (marked === true) {
        this.#outbox(by, "chat.file_removed", { file: fileId });
      }
      return marked;
    });
    if (removed === undefined) {
      throw agentErrors.create("agent.file_not_found");
    }
    if (removed) {
      this.#deliverAudit();
    }
    await deleteChatFile(this.env, this.#ref(), fileId);
    this.#files.drop([fileId]);
  }

  /**
   * Where search `query` was said in message `messageId`, as a short
   * stretch around it (chat-search.ts `snippetOf`); null when it isn't,
   * or none is named. Its person's object asks, for its own search.
   */
  async saidAround(
    messageId: number | null,
    query: string
  ): Promise<ChatSearchSnippet | null> {
    if ((await this.#factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const message =
      messageId === null ? undefined : this.#host.transcript.message(messageId);
    return message === undefined ? null : snippetOf(saidOf(message), query);
  }

  // Writes to an App held in the chat for its person (held-app-calls.ts,
  // chat-held-calls.ts), each ended at its day's end by the alarm even
  // when nobody reads it again.

  /**
   * Holds a write to an App the chat's agent asked for, for `personId`,
   * whose chat it must be: the same request still waiting is the same hold.
   * Refused while its model may still have what an erasure took
   * (`#erasedUnseen`), and when an erasure found meanwhile withdrew what
   * waited: this too.
   */
  async holdAppCall(
    personId: string,
    held: HeldAppCallInput,
    now: number
  ): Promise<HeldAppCallRow> {
    await this.#ownedBy(personId);
    await this.#lapseHeld(now);
    const counted = this.#erasedCounted().length;
    await this.#erasedUnseen();
    this.#stillHere();
    const kept = this.ctx.storage.transactionSync(() => {
      if (this.#erasedCounted().length !== counted) {
        throw agentErrors.create("agent.erasure_unchecked");
      }
      return this.#held.hold(personId, held, now);
    });
    // Shown to confirm at once, mid-turn too: the page reads it again.
    this.#bump("held");
    await this.#armChores();
    return kept;
  }

  /**
   * The App writes held for `personId` that still wait, oldest first, a
   * page after hold `after`: only where the chat came through `via`, where
   * they are shown and decided.
   */
  async heldAppCalls(
    personId: string,
    via: ChatChannel,
    now: number,
    after?: string
  ): Promise<HeldAppCallRow[]> {
    await this.#ownedBy(personId, via);
    await this.#lapseHeld(now);
    // Never listed with what an erasure took (`#dropErasedCopies`).
    if (this.#held.nextLapse() !== undefined) {
      await this.#erasureChecked();
    }
    return this.#held.waiting(personId, after);
  }

  /**
   * Decides held App call `id` once (`ChatHeldCalls.decide`), recorded as
   * `personId`'s: anything else answers `agent.held_call_not_found`.
   */
  async decideHeldAppCall(
    personId: string,
    via: ChatChannel,
    id: string,
    decision: { confirm: true; requestHash: string } | { confirm: false },
    now: number
  ): Promise<HeldAppCallRow> {
    await this.#ownedBy(personId, via);
    await this.#lapseHeld(now);
    // Never carried out with what an erasure took (`#dropErasedCopies`),
    // nor once its person's object no longer holds the chat.
    if (decision.confirm) {
      await this.#erasureChecked();
      await this.#stillHeld();
    }
    this.#stillHere();
    const decided = this.ctx.storage.transactionSync(() =>
      this.#held.decide(personId, id, decision, (entry) => {
        this.#outboxEntry(entry);
      })
    );
    if (decided === undefined) {
      throw agentErrors.create("agent.held_call_not_found");
    }
    this.#deliverAudit();
    this.#bump("held");
    return decided;
  }

  /**
   * Tells the chat's agent how a write it had held for `personId` ended,
   * a confirmed one's outcome recorded first (`chat.app_call.ended`), so
   * a confirmation never stands alone for a write that was not done.
   */
  async heldAppCallDecided(
    personId: string,
    held: { id: string; function: string; appId: string; agentId: string },
    outcome: Exclude<HeldOutcome, "expired" | "unknown">
  ): Promise<void> {
    await this.#ownedBy(personId);
    const { id } = z.strictObject({ id: z.uuid() }).parse({ id: held.id });
    const name = z
      .string()
      .min(1)
      .max(maxHeldFunctionChars)
      .parse(held.function);
    if (outcome !== "declined") {
      const { workspaceId, chatId } = this.#ref();
      this.#outboxEntry({
        actor: delegateActorOf(
          chatAuthority({ agentId: held.agentId, personId })
        ),
        action: "chat.app_call.ended",
        target: { type: "app", id: held.appId },
        detail: {
          workspace: workspaceId,
          chat: chatId,
          held: id,
          outcome: outcome === "confirmed" ? "ok" : "failed",
        },
      });
      this.#deliverAudit();
    }
    await this.note(
      `The write to an App you asked for, "${name}" (held ID ${id}), was decided. ${heldOutcomes[outcome]}`,
      `decided:${id}`
    );
  }

  /**
   * Ends the holds past their day at `now` (`ChatHeldCalls.lapse`), then
   * tells the agent of each: ended either way should telling it fail.
   */
  async #lapseHeld(now: number): Promise<void> {
    const lapsed = this.ctx.storage.transactionSync(() =>
      this.#held.lapse(now, (entry) => {
        this.#outboxEntry(entry);
      })
    );
    if (lapsed.length === 0) {
      return;
    }
    this.#deliverAudit();
    this.#bump("held");
    for (const { id, function: name } of lapsed) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one note each, in order
        await this.note(
          `The write to an App you asked for, "${name}" (held ID ${id}), waited a day without the person confirming it, so it ended and was not carried out. If they still want it, ask for it afresh.`,
          `lapsed:${id}`
        );
      } catch (error) {
        log.warn("chat.held_app_call_lapse_note_failed", errorFields(error));
      }
    }
  }

  /**
   * When the object must wake for its own chores: the outbox tried again,
   * the list told again, a held write's day over. `undefined` for none.
   */
  #choresAt(): number | undefined {
    const times = [
      this.#auditRetryAt(),
      this.#listRetryAt(),
      this.#replies.nextRetry(),
      this.#held.nextLapse(),
    ].filter((at) => at !== undefined);
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /** Sets the alarm for the chores (`#choresAt`), never later than it was. */
  async #armChores(): Promise<void> {
    const at = this.#choresAt();
    if (at === undefined) {
      return;
    }
    const set = await this.ctx.storage.getAlarm();
    if ((set === null || set > at) && !this.#erased()) {
      await this.ctx.storage.setAlarm(at);
    }
  }

  // The chat's code runs (chat-code-runs.ts): each run's lease, record,
  // calls and output, and what the chat and its runs read. Asked by core
  // for the chat's agent, with the person it acts for, whose chat it must
  // be: refused as no such chat otherwise.

  /**
   * The chat's agent, acting for its person, as its turns run: from what
   * the chat is, and its name. Refused for a chat it doesn't hold.
   */
  #scope(): Omit<AgentScope, "runId"> {
    const { facts } = this.#host.transcript;
    if (facts === undefined || this.#erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return {
      ...this.#ref(),
      agentId: facts.agentId,
      personId: facts.personId,
      via: facts.via,
      ...(facts.thread === null ? {} : { shared: true }),
    };
  }

  /**
   * Opens a code run of the chat's turn `turnId`: its lease, and its
   * record, as `running` on this runtime. Its ID is random, and the only
   * way its stubs reach it.
   */
  async openCodeRun(
    personId: string,
    turnId: string,
    opening: CodeRunOpening
  ): Promise<string> {
    await this.#ownedBy(personId);
    return this.#openRun(turnId, opening);
  }

  /** Opens a code run of the chat's own turn (`openCodeRun`). */
  #openRun(turnId: string, opening: CodeRunOpening): string {
    return this.#runs.open(turnId, opening, codeRuntime(this.env));
  }

  /**
   * Closes a code run of the chat as it ended (`status`), unless a
   * revocation closed it first: how it ended.
   */
  async closeCodeRun(
    personId: string,
    runId: string,
    status: CodeRunStatus
  ): Promise<CodeRunStatus> {
    await this.#ownedBy(personId);
    return this.#runs.close(runId, status);
  }

  /**
   * Ends a code run of the chat's turn (`#endCodeRun`), and what it hands
   * on as read from outside: read once it is closed, when none of its
   * calls can record a read any more. A revoked run hands nothing on.
   */
  async endTurnRun(
    personId: string,
    runId: string,
    status: CodeRunStatus
  ): Promise<CodeRunEnd> {
    await this.#ownedBy(personId);
    return await this.#endRun(runId, status);
  }

  /** Ends a code run of the chat's own turn (`endTurnRun`). */
  async #endRun(runId: string, status: CodeRunStatus): Promise<CodeRunEnd> {
    const ended = await this.#endCodeRun(runId, status);
    return {
      status: ended,
      readFrom: ended === "revoked" ? [] : this.#runs.readFrom(runId),
      held: this.#runs.held(runId),
    };
  }

  /**
   * Keeps the call `id`, which connect held for the chat's person, with
   * the chat's code run `runId` that made it, for the run's step to wait
   * on (`ChatCodeRuns.keepHeld`): only while that run is open, else why
   * not, and the call must not hand its pending reference on.
   */
  async keepHeld(
    personId: string,
    runId: string,
    id: string
  ): Promise<CodeRunAdmission["call"]> {
    await this.#ownedBy(personId);
    return this.#runs.keepHeld(runId, id);
  }

  /**
   * Ends a code run of the chat's turn. Its lease closes first, at once
   * and whatever follows, so nothing it still does is admitted from here
   * on. Then revocations since it opened are read once more, so one its
   * code never called after is still noticed: the run is recorded as
   * revoked (once), and the turn hands on nothing of it. A read that
   * fails counts as a revocation: the run's result is withheld rather
   * than trusted unchecked.
   */
  async #endCodeRun(
    runId: string,
    status: CodeRunStatus
  ): Promise<CodeRunStatus> {
    // What the run logged before it ended is checked before it closes, as
    // its lines come before its end (chat-harness.ts): a revocation is
    // noticed where the run's own order puts it, however the calls raced.
    const { output } = this.#runs;
    if (
      output?.runId === runId &&
      (output.timer !== undefined || output.check !== undefined)
    ) {
      output.closing = true;
      await this.#checkNow(output);
    }
    const admission = this.#runs.admit(runId);
    const ended = this.#runs.close(runId, status);
    if (admission.call !== "open" || ended === "revoked") {
      return ended;
    }
    const scope = this.#scope();
    const found = await this.#revokedSince(runId, admission.openedAt);
    if (!found.revoked) {
      return ended;
    }
    this.#runs.dropOutput(runId);
    this.#watchChanged();
    this.#runs.markRevoked(runId, ended);
    // Recorded through the outbox, which never fails the turn.
    await auditAgentCall(
      this.env,
      scope,
      { method: "executeCode" },
      { outcome: "refused", reason: found.reason }
    );
    return "revoked";
  }

  /**
   * Whether a permission the chat's agent ran run `runId` on was revoked
   * since `openedAt`, and why it counts as revoked: a read that fails does.
   */
  async #revokedSince(
    runId: string,
    openedAt: number,
    agentId = this.#scope().agentId
  ): Promise<{ revoked: boolean; reason: string }> {
    try {
      return {
        revoked: await revokedSince(
          this.env,
          { ...this.#ref(), agentId },
          openedAt
        ),
        reason: "agent.run_revoked",
      };
    } catch (error) {
      log.error("agent.revocation_read_failed", {
        chatSession: this.ctx.id.name,
        runId,
        ...errorFields(error),
      });
      return { revoked: true, reason: "agent.revocation_read_failed" };
    }
  }

  /**
   * Takes a line a code run of the chat logged, as the code step
   * `callId`'s output: counted and bounded here, whatever the isolate
   * claims (`takeLine`), and shown only once a read of revocations begun
   * after it arrived finds none (`#checkOutput`, at most once a second a
   * run). Dropped once the run has closed, so a line that arrives late
   * reopens nothing and reaches no other step or turn.
   */
  async codeRunOutput(
    personId: string,
    runId: string,
    callId: string,
    line: string
  ): Promise<void> {
    await this.#ownedBy(personId);
    this.#logLine(runId, callId, line);
  }

  /** Keeps a line a code run of the chat's own turn logged (`codeRunOutput`). */
  #logLine(runId: string, callId: string, line: string): void {
    if (this.#runs.admit(runId).call !== "open") {
      return;
    }
    const before = this.#runs.output;
    const output =
      before?.runId === runId
        ? before
        : newOutput(runId, callId, this.#scope().agentId);
    if (!takeLine(output, line)) {
      return;
    }
    this.#runs.output = output;
    this.#scheduleOutputCheck(output);
  }

  /** The code step running now's output as its person sees it; none between steps. */
  async runOutput(personId: string): Promise<ChatOutput | null> {
    await this.#ownedBy(personId);
    return outputOf(this.#runs.output);
  }

  /** Reads revocations for `output` soon: at most once a second a run. */
  #scheduleOutputCheck(output: RunOutput): void {
    if (output.checking || output.timer !== undefined || output.ended) {
      return;
    }
    const wait = Math.max(0, output.checkedAt + outputCheckMs - Date.now());
    output.timer = setTimeout(() => {
      void this.#checkNow(output);
    }, wait);
  }

  /**
   * Reads revocations for the run's output now, its timer cleared, or
   * joins the read under way.
   */
  async #checkNow(output: RunOutput): Promise<void> {
    clearTimeout(output.timer);
    output.timer = undefined;
    output.check ??= (async () => {
      try {
        await this.#checkOutput(output);
      } finally {
        output.check = undefined;
      }
    })();
    await output.check;
  }

  /**
   * Reads revocations since the run opened, then shows the lines that had
   * arrived before the read began. One found (or a read that fails) closes
   * the run's lease as revoked and shows nothing more of it.
   */
  async #checkOutput(output: RunOutput): Promise<void> {
    const admission = this.#runs.admit(output.runId);
    if (this.#runs.output !== output || admission.call !== "open") {
      return;
    }
    output.checking = true;
    output.checkedAt = Date.now();
    const arrived = output.lines.length;
    let found: { revoked: boolean; reason: string };
    try {
      found = await this.#revokedSince(
        output.runId,
        admission.openedAt,
        output.agentId
      );
    } finally {
      output.checking = false;
    }
    if (this.#runs.output !== output || output.ended) {
      return;
    }
    if (found.revoked) {
      this.#runs.dropOutput(output.runId);
      this.#watchChanged();
      if (this.#runs.revoke(output.runId)) {
        await auditAgentCall(
          this.env,
          this.#scope(),
          { method: "output" },
          { outcome: "refused", reason: found.reason }
        );
      }
      return;
    }
    // A run closing shows its lines with its result, never just before.
    if (output.closing) {
      return;
    }
    output.shown = arrived;
    output.text = shownText(
      output.lines.slice(0, arrived),
      output.cutAt !== undefined && arrived >= output.cutAt
    );
    this.#watchChanged();
    if (output.lines.length > output.shown) {
      this.#scheduleOutputCheck(output);
    }
  }

  /**
   * Closes an open code run of the chat because a permission of its agent
   * was revoked after it opened (agent-scope.ts): none of its calls or
   * writes is admitted from then on. `false` when it was closed already.
   */
  async revokeCodeRun(personId: string, runId: string): Promise<boolean> {
    await this.#ownedBy(personId);
    return this.#runs.revoke(runId);
  }

  /**
   * Keeps one call of the chat's code run `runId` as the chat shows it,
   * under the code step that made it, from the run's own record
   * (`ChatCodeRuns.recordToolCall`). Never refuses the call it describes.
   */
  async recordToolCall(
    personId: string,
    runId: string,
    call: unknown
  ): Promise<void> {
    await this.#ownedBy(personId);
    const event = this.#runs.recordToolCall(runId, call);
    if (event !== undefined) {
      this.#toolShown(event);
    }
  }

  /**
   * Whether a code run of the chat may have a write admitted now, without
   * counting a call: `open` with when it opened, or why not. The check a
   * write makes as it commits, after its call was let in.
   */
  async admitFromCodeRun(
    personId: string,
    runId: string
  ): Promise<CodeRunAdmission> {
    await this.#ownedBy(personId);
    return this.#runs.admit(runId);
  }

  /**
   * Counts an API call of a code run of the chat: `open` while it has
   * calls left (with when it opened), or why not, once it is spent or
   * ended, or for a run this object doesn't know (one from before a
   * restart). A call after a run closed is logged once per run.
   */
  async callFromCodeRun(personId: string, runId: string): Promise<CodeRunCall> {
    await this.#ownedBy(personId);
    return this.#runs.call(runId);
  }

  /**
   * Records what an API call of a code run of the chat read from, before
   * the call hands over what it read (`ChatCodeRuns.recordSources`): why
   * not, and nothing recorded, once the run has ended or a revocation
   * closed it (`open` when recorded).
   */
  async recordSources(
    personId: string,
    runId: string,
    ids: readonly string[],
    /** What the run's result rests on, if not `ids` (a connection call's grant). */
    runReads?: readonly string[]
  ): Promise<CodeRunAdmission["call"]> {
    await this.#ownedBy(personId);
    const { call } = this.#runs.admit(runId);
    if (call === "open") {
      const used = this.#runs.recordSources(runId, ids, runReads);
      this.#bump("provenanceVersion");
      await this.#memoriesUsed(used);
    }
    return call;
  }

  /**
   * Records with the run alone what an API call of it read (an App's
   * answer or files, the Knowledge catalog), before the call hands it
   * over: never the chat's provenance. The same refusal once the run
   * isn't open.
   */
  async recordRunReads(
    personId: string,
    runId: string,
    ids: readonly string[]
  ): Promise<CodeRunAdmission["call"]> {
    await this.#ownedBy(personId);
    const { call } = this.#runs.admit(runId);
    if (call === "open") {
      await this.#memoriesUsed(this.#runs.recordRunReads(runId, ids));
    }
    return call;
  }

  /**
   * Tells the chat's Workspace the memories a recall as its person handed
   * over in a run, which their own recall ranks by (`memory_uses`, kept
   * per person there). Never fails the read it came with: a use not told
   * only ranks a memory lower.
   */
  async #memoriesUsed(used: readonly MemoryUsed[]): Promise<void> {
    if (used.length === 0) {
      return;
    }
    try {
      await workspace(this.env, this.#ref().workspaceId).noteMemoryUses(used);
    } catch (error) {
      log.warn("chat.memory_uses_untold", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
    }
  }

  /**
   * Keeps what a connection read of a code run of a chat platform's chat
   * returned (`values`), that the chat's later writes are traced to, and
   * what it read for its turn's check line (`check`). Why not, and nothing
   * kept, once the run has ended or a revocation closed it, and while
   * what an erasure found took is not yet kept from the model (`revoked`):
   * a read that may echo it, as a run still under way may, is never kept
   * after the trace was dropped for it (`#dropErasedCopies`).
   */
  async keepRead(
    personId: string,
    runId: string,
    values: readonly string[],
    check: TurnCheck
  ): Promise<CodeRunAdmission["call"]> {
    await this.#ownedBy(personId);
    const { call } = this.#runs.admit(runId);
    if (call !== "open") {
      return call;
    }
    if (this.#erasedUnwithheld()) {
      return "revoked";
    }
    this.#runs.keepRead(runId, values, check);
    this.#replies.read(check);
    return call;
  }

  /**
   * Notes with a code run of the chat the connections whose own words an
   * API call of it hands over without calling them (`told`), before the
   * call hands them over: what the run's result is marked with as text
   * from outside. The same refusal once the run isn't open, or its record
   * is gone.
   */
  async noteOutsideText(
    personId: string,
    runId: string,
    told: readonly OutsideTextNote[]
  ): Promise<CodeRunAdmission["call"]> {
    await this.#ownedBy(personId);
    const { call } = this.#runs.admit(runId);
    if (call !== "open") {
      return call;
    }
    return this.#runs.noteOutsideText(runId, told) ? call : "ended";
  }

  /**
   * The turn and code step of the chat's code run `runId`, from the run's
   * own record, for a write of `subject`'s draft the run makes: what the
   * draft's checkpoint names, never what the run's code says. Kept as the
   * chat's work in the same step, before it answers (chat-work.ts), so no
   * write lands as the chat's that its work doesn't list; only while the
   * run is open, as its write is admitted only then: a run its stopped
   * turn left never moves a subject off a later turn that wrote it. Nulls
   * for a run that isn't there.
   */
  async codeRunOf(
    personId: string,
    runId: string,
    subject: Subject
  ): Promise<{ turnId: string | null; callId: string | null }> {
    // Refused as no request, not thrown at, when a release before names none.
    const named = agentErrors.parse(
      "agent.invalid_request",
      subjectSchema,
      subject
    );
    await this.#ownedBy(personId);
    const run = this.#runs.codeRunOf(runId);
    if (this.#runs.admit(runId).call === "open") {
      this.#worked.keep(named, run);
    }
    return run;
  }

  /**
   * Keeps `subject`, which Build it just made from the chat's plan
   * `callId` (chats-rpc.ts), as the chat's work, before its agent writes
   * a thing: so the chat lists it the moment it is made.
   */
  async keepMade(
    personId: string,
    subject: Subject,
    callId: string
  ): Promise<void> {
    await this.#ownedBy(personId);
    this.#worked.keep(subject, { turnId: null, callId });
  }

  /** What the chat worked on, the latest first (`ChatsApi.worked`). */
  async worked(personId: string): Promise<ChatWork[]> {
    await this.#ownedBy(personId);
    return this.#worked.list();
  }

  /** What the chat's turn `turnId` worked on (agent-builds.ts `turnCheck`). */
  async turnWorked(personId: string, turnId: string): Promise<Subject[]> {
    await this.#ownedBy(personId);
    return this.#worked.ofTurn(turnId);
  }

  /**
   * What the chat has read: each source of its code runs, once, withheld
   * ones too, for a start its agent asks for to be held to (GRA-1093,
   * workflow-starts.ts). `null` for a chat this object doesn't hold, or
   * holds no more: its sources are gone with it, and the caller refuses
   * the start.
   */
  async heldSourcesOf(): Promise<string[] | null> {
    return (await this.#factsOrNone()) === undefined
      ? null
      : this.#runs.heldSources();
  }

  /**
   * How many leases and outputs the object holds (`ChatCodeRuns.retention`):
   * none open once every run ended.
   */
  codeRunRetention(): { open: number; closed: number; outputs: number } {
    return this.#runs.retention();
  }

  /**
   * What the chat's turn may send now, asked before every model request:
   * the runs whose results it withholds (`#withheldRuns`), everything the
   * chat has read from, for the gateway's rules, and why it may not go on,
   * when its person may no longer act.
   */
  async turnGuard(personId: string): Promise<TurnGuard> {
    await this.#ownedBy(personId);
    return await this.#guardOf(personId);
  }

  /** The check of the chat's own turn for its person (`turnGuard`). */
  async #guardOf(personId: string): Promise<TurnGuard> {
    const active = await memberRole(this.env.DB, personId);
    // A person no longer a member reads nothing: every run that read
    // anything goes unsent, unchecked, and the turn stops for them
    // (`person_inactive`), which withholds nothing for good.
    if (active === undefined) {
      return {
        withheld: [
          ...new Set(this.#runs.runSourceRows().map(({ runId }) => runId)),
        ],
        sources: this.#runs.sources(),
        stop: "person_inactive",
      };
    }
    return {
      withheld: [...(await this.#withheldRuns())],
      sources: this.#runs.sources(),
    };
  }

  /**
   * Why a write of a chat platform's chat can't be held, or `undefined`
   * when it can (channels/stephen-rules.ts): `input`, against the fields
   * its action takes (`inputs`), traced to what the chat's person said in
   * it (its transcript's questions) and what it read (`keepRead`).
   */
  async heldWriteRefusal(
    personId: string,
    input: unknown,
    inputs: readonly string[] | null,
    senders: readonly string[] = []
  ): Promise<HeldWriteRefusal | undefined> {
    await this.#ownedBy(personId);
    return heldWriteRefusal(input, inputs, {
      said: this.#host.transcript.said(),
      read: this.#runs.trace(),
      senders,
    });
  }

  /**
   * Of `addresses`, the web addresses of a call of the chat, those its
   * person typed in it (`ChatTranscript.said`), as connect is told them
   * (chat-addresses.ts).
   */
  async typedAddresses(
    personId: string,
    addresses: readonly string[]
  ): Promise<string[]> {
    await this.#ownedBy(personId);
    return typedOf(this.#host.transcript.said(), addresses);
  }

  /**
   * The code runs of the chat whose results may not reach the model now:
   * its agent may no longer read, for its person, something one of them
   * read (`readableSources`). The sources newly found unreadable are
   * marked and audited in one transaction, as one event by the agent
   * acting for the person, with how many runs it newly withheld and
   * sources of each kind, never which or what was read, and why the
   * chat's audience cut what a recall as the company handed over, if it
   * did (`withheldDetail`). One this check read as withheld and readable
   * again is unmarked, so a later revocation is audited again. A check
   * that fails refuses (`agent.history_unchecked`): nothing is sent, and
   * nothing is withheld for good for an outage, so the person asks again
   * once it is over. Nothing is read from core for a chat whose runs read
   * nothing.
   */
  async #withheldRuns(): Promise<Set<string>> {
    const rows = this.#runs.runSourceRows();
    if (rows.length === 0) {
      return new Set();
    }
    const scope = this.#scope();
    const checked = [...new Set(rows.map(({ sourceId }) => sourceId))];
    let found: Awaited<ReturnType<typeof readableSources>>;
    try {
      found = await readableSources(this.env, scope, checked);
    } catch (error) {
      log.warn("agent.history_check_failed", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      throw agentErrors.create("agent.history_unchecked");
    }
    const { readable, audience } = found;
    const unreadable = checked.filter((source) => !readable.has(source));
    const back = rows.flatMap(({ runId, sourceId, withheldAt }) =>
      withheldAt !== null && readable.has(sourceId)
        ? [{ runId, sourceId, withheldAt }]
        : []
    );
    const actor = delegateActorOf(chatAuthority(scope), scope.via);
    const audited = this.#runs.markWithheld(
      back,
      unreadable,
      (runs, sources) => {
        this.#outboxEntry({
          actor,
          action: "chat.history_withheld",
          target: { type: "chat", id: scope.chatId },
          detail: {
            workspace: scope.workspaceId,
            ...withheldDetail({ runs, sources, audience }),
          },
        });
      }
    );
    if (audited) {
      this.#deliverAudit();
    }
    // Whatever is unreadable now, newly or not (narrowed first, erased
    // since; a check that failed before): if erased, what the chat shows of
    // it goes too. A repeat replaces nothing more, and nothing is asked of
    // the Brain for a chat whose unreadable sources hold none of its pins.
    if (unreadable.length > 0) {
      await this.#replaceErased(unreadable);
    }
    const withheld = new Set(unreadable);
    return new Set(
      rows.flatMap(({ runId, sourceId }) =>
        withheld.has(sourceId) ? [runId] : []
      )
    );
  }

  /**
   * Replaces what the chat shows of each run resting on what an erasure
   * took for good (history-access.ts `erasedSources`), of `sources` (all
   * the chat's runs read when none are given): its result, in the chat's
   * transcript, by the line the model gets in its place, so no read of it
   * holds it again (GRA-1807). A run only no longer readable keeps what it
   * showed: its person saw it while they could. Answers the runs the chat
   * may not show as stored: none once replaced; every run that read
   * anything when the Brain can't be asked, shown withheld in every frame
   * (`#maskedRuns`) and sent again once a later check clears them. Asked
   * again each time: an erasure is never undone, so a repeat replaces
   * nothing more. pi's own entries keep the originals at rest, which the
   * model's context no longer holds (chat-agent.ts `withhold`).
   */
  async #replaceErased(
    sources?: readonly string[]
  ): Promise<ReadonlySet<string>> {
    const unchecked = await this.#replaceErasedNow(sources);
    // What its followers were sent withheld: none before the first check
    // in this object's life, as no stored message goes before it (`#flush`).
    const sent = this.#unchecked ?? new Set<string>();
    // What every frame of the chat shows withheld from now on (`#masked`):
    // a full check sets it; one of a few sources only ever adds to it.
    if (sources === undefined) {
      this.#unchecked = unchecked;
    } else if (unchecked.size > 0) {
      this.#unchecked = new Set([...this.#maskedRuns(), ...unchecked]);
    }
    // Results its followers were shown withheld, readable again: sent again.
    const freed = [...sent].filter((run) => !this.#maskedRuns().has(run));
    if (freed.length > 0) {
      this.#resendReplaced(this.#host.transcript.resultsOf(freed));
      this.#watchChanged();
    }
    return unchecked;
  }

  /**
   * The runs whose stored results every frame of the chat shows withheld
   * (`withheldCopy`), as the last check of what an erasure took left them
   * (`#replaceErased`): all that read anything until one is made in this
   * object's life, so a frame sent before any check, as after a restart,
   * shows none unchecked.
   */
  #maskedRuns(): ReadonlySet<string> {
    return (
      this.#unchecked ??
      new Set(this.#runs.runSourceRows().map(({ runId }) => runId))
    );
  }

  /** `#replaceErased`, without what it keeps of the result for every frame. */
  async #replaceErasedNow(
    sources?: readonly string[]
  ): Promise<ReadonlySet<string>> {
    const rows = this.#runs.runSourceRows();
    const scope = this.#scope();
    let erased: Set<string>;
    try {
      erased = await erasedSources(
        this.env,
        scope.personId,
        sources ?? [...new Set(rows.map(({ sourceId }) => sourceId))]
      );
    } catch (error) {
      log.warn("agent.erased_check_failed", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      return new Set(rows.map(({ runId }) => runId));
    }
    const runs = [
      ...new Set(
        rows.flatMap(({ runId, sourceId }) =>
          erased.has(sourceId) ? [runId] : []
        )
      ),
    ];
    if (runs.length > 0 && !this.#erased()) {
      const replaced = this.#host.transcript.replaceResults(runs);
      this.#dropErasedCopies([...erased]);
      // What its answers rest on changed: its followers read it again, and
      // are sent each result replaced, which a page keeps in place of the
      // one it had (follow-chat.ts `applyUpdate`).
      if (replaced.length > 0) {
        this.#resendReplaced(replaced);
        this.#bump("provenanceVersion");
      }
    }
    return new Set();
  }

  /**
   * Refuses (`agent.erasure_unchecked`) unless what the chat read was just
   * checked against what an erasure took, and what it keeps of that
   * replaced or dropped (`#replaceErased`): before a held App write it
   * keeps, which may quote it, is listed or carried out. Asked again once
   * the Brain answers.
   */
  async #erasureChecked(): Promise<void> {
    const unchecked = await this.#replaceErased();
    if (unchecked.size > 0) {
      throw agentErrors.create("agent.erasure_unchecked");
    }
  }

  /**
   * Refuses (`agent.erasure_unchecked`) holding a write while the chat's
   * model may still have what an erasure took, or while that can't be
   * asked: a run resting on an erased source that no check before a model
   * request withheld yet (`#withheldRuns` marks it, as an erased source is
   * never readable again), whose result the request may quote. Held after
   * the next request, as the model no longer has it. A write held before
   * the erasure is withdrawn once it is found (`#dropErasedCopies`).
   */
  async #erasedUnseen(): Promise<void> {
    const unmarked = [
      ...new Set(
        this.#runs
          .runSourceRows()
          .flatMap(({ sourceId, withheldAt }) =>
            withheldAt === null ? [sourceId] : []
          )
      ),
    ];
    let erased: Set<string>;
    try {
      erased = await erasedSources(this.env, this.#scope().personId, unmarked);
    } catch (error) {
      log.warn("agent.erased_check_failed", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      throw agentErrors.create("agent.erasure_unchecked");
    }
    if (erased.size > 0) {
      throw agentErrors.create("agent.erasure_unchecked");
    }
  }

  /** The sources the chat read found erased so far (`erasedSourcesKey`). */
  #erasedCounted(): string[] {
    return (
      erasedSourcesSchema.safeParse(this.ctx.storage.kv.get(erasedSourcesKey))
        .data ?? []
    );
  }

  /**
   * Whether the chat's model may still have what an erasure found since
   * took: a run's read of a source counted erased (`#erasedCounted`) that
   * no check before a model request withheld yet (`#withheldRuns`).
   */
  #erasedUnwithheld(): boolean {
    const erased = new Set(this.#erasedCounted());
    return (
      erased.size > 0 &&
      this.#runs
        .runSourceRows()
        .some(
          ({ sourceId, withheldAt }) =>
            withheldAt === null && erased.has(sourceId)
        )
    );
  }

  /**
   * Drops what else the chat keeps that may quote sources `erased` it
   * read, the first time any of them is found erased (`erasedSourcesKey`):
   * a later erasure drops again, a repeat nothing, so what the chat keeps
   * after it is never dropped for it. Neither names the run it came from,
   * so all of it goes:
   * - what its connections' reads returned that its writes are traced to
   *   (`ChatCodeRuns.dropTrace`): holding less only refuses more of its
   *   writes (channels/stephen-rules.ts) until it reads again;
   * - every App write still held for its person, withdrawn unrun, its
   *   request and function's name emptied and its end recorded
   *   (`chat.app_call.withdrawn`) in the same write, then its agent told
   *   to ask afresh: no rule finds what of a request quotes what was
   *   erased, and a request blanked is not the one they were shown.
   */
  #dropErasedCopies(erased: readonly string[]): void {
    const withdrawn = this.ctx.storage.transactionSync(() => {
      const kept = this.#erasedCounted();
      const fresh = erased.filter((source) => !kept.includes(source));
      if (fresh.length === 0) {
        return [];
      }
      this.ctx.storage.kv.put(erasedSourcesKey, [...kept, ...fresh]);
      this.#runs.dropTrace();
      return this.#held.withdraw((entry) => {
        this.#outboxEntry(entry);
      });
    });
    if (withdrawn.length === 0) {
      return;
    }
    this.#deliverAudit();
    this.#bump("held");
    // Told after: a check before a turn's model request comes here too,
    // and the turn waits on it then.
    this.ctx.waitUntil(this.#noteWithdrawn(withdrawn));
  }

  /**
   * Tells the chat's agent each held App write `withdrawn` names was
   * withdrawn, by its ID alone: nothing it named may quote what was
   * erased. Each once, by its ID, however often it is told.
   */
  async #noteWithdrawn(withdrawn: readonly string[]): Promise<void> {
    for (const id of withdrawn) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one note each, in order
        await this.note(
          `The write to an App you asked for (held ID ${id}) was withdrawn before the person decided it: this chat can no longer read something it may have come from, so it was not carried out. Tell them, and if they still want it, ask for it afresh.`,
          `withdrawn:${id}`
        );
      } catch (error) {
        // Withdrawn either way: the agent finds it no longer waits.
        log.warn("chat.held_app_call_withdraw_note_failed", errorFields(error));
      }
    }
  }

  // Build it, Make it and Change it (chats-rpc.ts): each takes a call of
  // the chat's agent once, for its person in their own chat in Grasp,
  // never while its agent works, as its question would be refused; given
  // back when nothing was made of it. What the chat was started to make is
  // its person's list's (`ChatSummary.make`).

  /**
   * The plan the call `callId` proposed (`proposePlan`), taken for Build
   * it: `agent.plan_not_found` for a call the chat doesn't hold, one the
   * tool refused, or a plan taken already; `agent.busy` while the chat's
   * agent works.
   */
  async takePlan(personId: string, callId: unknown): Promise<ChatPlan> {
    const { args } = await this.#take(
      personId,
      "proposePlan",
      callId,
      "agent.plan_not_found"
    );
    return takenSchemas.proposePlan.parse(args);
  }

  /**
   * The agent the call `callId` drafted (`draftAgent`), taken for Make it,
   * with the agent an earlier Make it made of it without its instructions
   * (`made`): refused as `takePlan` refuses, as `agent.draft_not_found`.
   */
  async takeAgentDraft(
    personId: string,
    callId: unknown
  ): Promise<{ draft: AgentDraft; made: string | null }> {
    const { args } = await this.#take(
      personId,
      "draftAgent",
      callId,
      "agent.draft_not_found"
    );
    // `#take` took a string call alone.
    return {
      draft: takenSchemas.draftAgent.parse(args),
      made: this.#taken.draftMade(String(callId)),
    };
  }

  /**
   * The change to an agent the call `callId` drafted (`draftAgentChange`),
   * taken for Change it, and when it was drafted (`at`): refused as
   * `takeAgentDraft` refuses.
   */
  async takeAgentChange(
    personId: string,
    callId: unknown
  ): Promise<{ change: AgentChangeDraft; at: Date }> {
    const { args, at } = await this.#take(
      personId,
      "draftAgentChange",
      callId,
      "agent.draft_not_found"
    );
    return { change: takenSchemas.draftAgentChange.parse(args), at };
  }

  /** Gives back the call `callId` to `tool` a press took, of which nothing was made. */
  async releaseCall(
    personId: string,
    tool: TakenTool,
    callId: string
  ): Promise<void> {
    await this.#ownChat(personId);
    this.#taken.release(tool, callId);
  }

  /**
   * Gives back the draft `callId` Make it took, of which it made the agent
   * `agentId` but couldn't save its instructions: taken again, it names
   * that agent, so Make it saves them to it and makes no second. In one
   * step, so it is never given back without it.
   */
  async keepAgentDraftMade(
    personId: string,
    callId: string,
    agentId: string
  ): Promise<void> {
    await this.#ownChat(personId);
    this.ctx.storage.transactionSync(() => {
      this.#taken.keepDraftMade(callId, agentId);
    });
  }

  /**
   * Takes the call `callId` to `tool` for `personId`'s press
   * (`ChatTakenCalls.take`), never while the chat's agent works.
   */
  async #take(
    personId: string,
    tool: TakenTool,
    callId: unknown,
    notFound: "agent.plan_not_found" | "agent.draft_not_found"
  ): Promise<Taken> {
    await this.#ownChat(personId);
    if (this.#live !== undefined || (await this.activeTurn()) !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    return this.#taken.take(tool, callId, notFound);
  }

  // Whether the chat handed over something only its person may read
  // (private-reads.ts): for good once set, kept with what the chat is. A
  // chat its object doesn't have answers `undefined`, and whatever asked
  // is refused.

  /** The agent that works in the chat, which only it works in (work-contexts.ts). */
  async chatState(): Promise<{ agentId: string } | undefined> {
    const facts = await this.#factsOrNone();
    return facts === undefined ? undefined : { agentId: facts.agentId };
  }

  /**
   * What `personId` asked in the turn of their chat that ended with
   * answer `answerId`, for their own Brain (`ChatTranscript.questionBefore`),
   * as their Workspace hands it over once it found the chat still one
   * whose turns go there (workspace.ts `turnForBrain`): skipped as
   * `deleted` for a chat gone or someone else's.
   */
  async turnForBrain(
    personId: string,
    answerId: number
  ): Promise<
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
  > {
    const facts = await this.#factsOrNone();
    if (facts?.personId !== personId) {
      return { kind: "skipped", reason: "deleted" };
    }
    return this.#host.transcript.questionBefore(answerId);
  }

  /** Whether the chat handed over something only its person may read. */
  async isPrivateRead(): Promise<boolean | undefined> {
    const facts = await this.#factsOrNone();
    return facts?.privateRead;
  }

  /**
   * Marks the chat, for good, as having handed over something only its
   * person may read, with `entry` in the outbox in the same write the
   * first time: `true` then, `false` when marked already.
   */
  async markPrivateRead(entry: AuditEntry): Promise<boolean | undefined> {
    const facts = await this.#factsOrNone();
    if (facts === undefined) {
      return undefined;
    }
    if (facts.privateRead) {
      return false;
    }
    this.ctx.storage.transactionSync(() => {
      this.#outboxEntry(entry);
      this.#host.transcript.setFacts({ privateRead: true });
    });
    this.#deliverAudit();
    return true;
  }

  /**
   * Refuses, as no such chat, once its person's object no longer holds it
   * (being deleted, its person being erased), asked again now: before
   * anything of the chat is carried out, as that object's word that it is
   * going (`markDeleting`) may not have reached this one yet. Marked so
   * from then on.
   */
  async #stillHeld(): Promise<void> {
    const ref = this.#ref();
    if (
      (await workspace(this.env, ref.workspaceId).chatFacts(ref)) === undefined
    ) {
      this.markDeleting();
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /**
   * What the chat is; `undefined` for a chat gone, or one its person's
   * object doesn't hold. Asked of that object once, as the object first
   * serves the chat (`Workspace.chatFacts`), and kept: a call that can't
   * reach it is refused with why, so a check that reads the chat (the
   * gateway's `chatState`, an owner check) says "try again later", never
   * that there is no such chat.
   */
  async #factsOrNone(): Promise<ChatFacts | undefined> {
    if (this.#erased()) {
      return undefined;
    }
    const { transcript } = this.#host;
    if (transcript.facts === undefined) {
      const ref = this.#ref();
      const held = await workspace(this.env, ref.workspaceId).chatFacts(ref);
      if (held === undefined || this.#erased()) {
        return undefined;
      }
      this.#migrate();
      transcript.keepFacts({ ...held, privateRead: false });
    }
    return transcript.facts;
  }

  /**
   * The files of `personId`'s chat, as its agent lists them
   * (`env.chat.files()`): never what they hold.
   */
  async files(
    personId: string
  ): Promise<(ChatFile & { question: number | null })[]> {
    await this.#ownedBy(personId);
    return this.#files.list();
  }

  /**
   * One of the files of `personId`'s chat with its text, for its agent
   * (`env.chat.readFile`); `undefined` for none the chat has.
   */
  async file(
    personId: string,
    fileId: string
  ): Promise<(ChatFile & { text: string }) | undefined> {
    await this.#ownedBy(personId);
    const card = this.#files.card(fileId);
    if (card === undefined || isChatPictureType(card.type)) {
      return card === undefined ? undefined : { ...card, text: "" };
    }
    const bytes = await readChatFile(this.env, this.#ref(), fileId);
    return bytes === null
      ? undefined
      : { ...card, text: new TextDecoder().decode(bytes) };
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
    const bytes = await readChatFile(this.env, this.#ref(), fileId);
    return bytes === null ? undefined : { type, bytes };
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
      await this.#ownChat(personId);
    } catch {
      return undefined;
    }
    return this.#files.picture(fileId);
  }

  /**
   * Keeps what `personId` thought of answer `messageId` of their own chat
   * (`null`: none), audited as `by`'s: anything but an answer of the chat
   * is refused.
   */
  async rate(
    personId: string,
    messageId: number,
    rating: ChatRating | null,
    by: AuditActor
  ): Promise<void> {
    await this.#ownChat(personId);
    const rated = this.ctx.storage.transactionSync(() => {
      if (!this.#host.transcript.rate(messageId, rating)) {
        return false;
      }
      this.#outbox(by, "chat.answer_rated", {});
      return true;
    });
    if (!rated) {
      throw agentErrors.create("agent.invalid_request");
    }
    this.#deliverAudit();
  }

  /** Stores an event of the chat by `by` in its outbox, in the caller's transaction. */
  #outbox(
    by: AuditActor,
    action: "chat.file_attached" | "chat.file_removed" | "chat.answer_rated",
    detail: Record<string, AuditDetailValue>
  ): void {
    const { workspaceId, chatId } = this.#ref();
    this.#outboxEntry({
      actor: by,
      action,
      target: { type: "chat", id: chatId },
      detail: { workspace: workspaceId, ...detail },
    });
  }

  /** Stores `entry`'s event in the chat's outbox, in the caller's transaction. */
  #outboxEntry(entry: AuditEntry): void {
    const event = createAuditEvent(entry, "core");
    this.#db
      .insert(auditOutbox)
      .values({
        id: event.id,
        event: JSON.stringify(event),
        createdAt: new Date(),
      })
      .run();
  }

  /**
   * Delivers the outbox's events now, in the background; while any are
   * left (the log out of reach), the alarm tries again, later each time.
   */
  #deliverAudit(): void {
    this.ctx.waitUntil(this.#drainAudit());
  }

  /**
   * A memory the chat's agent saved (`message`, a call of `remember`), for
   * the asker of the live turn who shows its notice; or, in a chat app's
   * turn that went on after its step waited, for its notice after what
   * the turn ends in (`#postReply`). In a chat app's conversation with
   * nobody to post it (the turn was cut short, or its result came after
   * the turn ended), nobody ever will: retired (unseen-memories.ts).
   * Grasp's own chat shows it from the message.
   */
  #saved(message: Message): void {
    const saved = message.role === "toolResult" ? savedOf(message) : undefined;
    const { facts } = this.#host.transcript;
    if (saved === undefined || facts === undefined) {
      return;
    }
    const live = this.#live;
    if (live?.remembers === true) {
      // To its asker through its person's object as it is now, never back
      // through the asker's own call, which a restart of that object
      // leaves running a moment with nobody to return to: retired as
      // nobody's once no ask there waits on this turn.
      const { workspaceId } = this.#ref();
      const told = (async () => {
        let taken = false;
        try {
          taken = await workspace(this.env, workspaceId).memorySaved(
            live.id,
            saved
          );
        } catch (error) {
          log.warn("chat.memory_untold", {
            chatSession: this.ctx.id.name,
            ...errorFields(error),
          });
        }
        if (!taken) {
          await retireUnseen(this.env, facts.personId, "no_asker", [
            saved.memory,
          ]);
        }
      })();
      live.saving.push(told);
      this.ctx.waitUntil(told);
    } else if (this.#replies.remember(saved)) {
      // Its notice follows what the turn that waited ends in (`#postReply`).
    } else if (facts.via !== "web") {
      this.ctx.waitUntil(
        retireUnseen(this.env, facts.personId, "no_asker", [saved.memory])
      );
    }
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
    const { transcript } = this.#host;
    const listed = transcript.listed();
    const told = z.int().safeParse(this.ctx.storage.kv.get(listedKey));
    let through = told.success ? told.data : 0;
    const turn = this.#turnTold();
    const turnNow = JSON.stringify(turn);
    const titled = turnToldSchema.shape.title.safeParse(
      this.ctx.storage.kv.get(titledKey)
    ).data;
    const newer = listed !== undefined && listed.lastMessageId > through;
    if (
      !newer &&
      titled === undefined &&
      (turn === undefined || this.ctx.storage.kv.get(turnToldKey) === turnNow)
    ) {
      return;
    }
    const turnNowTold =
      titled === undefined ? turn : { ...turn, title: titled };
    try {
      const ref = this.#ref();
      const person = workspace(this.env, ref.workspaceId);
      for (;;) {
        const page = newer
          ? transcript.saidAfter(through)
          : { said: [], through };
        // oxlint-disable-next-line no-await-in-loop -- a page after the other
        await person.chatChanged(ref, listed ?? null, page.said, turnNowTold);
        // Erased meanwhile: refused into the catch, which keeps nothing.
        this.#stillHere();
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
      this.ctx.storage.kv.delete(listRetryKey);
      this.ctx.storage.kv.delete(listTriesKey);
    } catch (error) {
      log.warn("chat.changed_failed", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      await this.#tellListLater();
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
    if (this.#erased()) {
      return;
    }
    const kept = z.int().safeParse(this.ctx.storage.kv.get(listTriesKey));
    const tries = (kept.success ? kept.data : 0) + 1;
    this.ctx.storage.kv.put(listTriesKey, tries);
    this.ctx.storage.kv.put(listRetryKey, Date.now() + retryPauseOf(tries));
    try {
      await this.#armChores();
    } catch {
      // Told again with the next message kept.
    }
  }

  /**
   * The chat's turn as its person's list shows it: whether one runs, from
   * under way (`#turn`) to its end in pi, and the agent the chat answers
   * as. None before the chat knows what it is (`#factsOrNone`).
   */
  #turnTold(): TurnTold | undefined {
    const { facts } = this.#host.transcript;
    return facts === undefined
      ? undefined
      : {
          running:
            this.#live?.started === true ||
            this.#shown.running ||
            this.#followingUps > 0,
          agentId: facts.agentId,
        };
  }

  /** When the alarm tells the list again; `undefined` while it is told. */
  #listRetryAt(): number | undefined {
    const kept = z.int().safeParse(this.ctx.storage.kv.get(listRetryKey));
    return kept.success ? kept.data : undefined;
  }

  /** When the alarm tries the outbox again; `undefined` while none waits. */
  #auditRetryAt(): number | undefined {
    const kept = z.int().safeParse(this.ctx.storage.kv.get(auditRetryKey));
    return kept.success ? kept.data : undefined;
  }

  /** Delivers what the outbox holds; how many are left. */
  async #drainAudit(): Promise<number> {
    const left = await drainObjectOutbox(this.env, this.ctx.storage.sql, 0);
    if (this.#erased()) {
      return left;
    }
    if (left === 0) {
      this.ctx.storage.kv.delete(auditRetryKey);
      this.ctx.storage.kv.delete(auditTriesKey);
      return 0;
    }
    const kept = z.int().safeParse(this.ctx.storage.kv.get(auditTriesKey));
    const tries = (kept.success ? kept.data : 0) + 1;
    this.ctx.storage.kv.put(auditTriesKey, tries);
    const at =
      Date.now() + Math.min(auditRetryMs * 2 ** (tries - 1), auditRetryMostMs);
    this.ctx.storage.kv.put(auditRetryKey, at);
    await this.#armChores();
    return left;
  }

  /**
   * The newest page of `personId`'s own chat as they open it (or, with
   * `readUpTo` behind it, from the first message they haven't seen), and
   * whether there is more before it.
   */
  async firstPage(
    personId: string,
    readUpTo: number | null
  ): Promise<{ messages: ChatMessage[]; older: boolean }> {
    await this.#ownChat(personId);
    // What an erasure took is replaced before anything of the chat is shown.
    await this.#replaceErased();
    // Its list shows its turn as it is now: one a restart ended too.
    this.#tellList();
    const { transcript } = this.#host;
    const { after, older } = transcript.firstPage(readUpTo);
    return { messages: this.#frameAfter(after).messages, older };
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
    await this.#ownChat(personId);
    await this.#replaceErased();
    const { transcript } = this.#host;
    const { after, older } = transcript.pageBefore(upTo.data);
    return { messages: this.#shownAfter(after, upTo.data), older };
  }

  /**
   * A full check of what an erasure took, asked for by a flush before any
   * in this object's life (`#flush`), then that flush: never rejects. One
   * that fails leaves every result of the chat withheld (`#maskedRuns`).
   */
  async #checkForFollowers(): Promise<void> {
    try {
      await this.#replaceErased();
    } catch (error) {
      log.warn("chat.follow_unchecked", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
      this.#unchecked ??= this.#maskedRuns();
    } finally {
      this.#checking = undefined;
    }
    this.#watchChanged();
  }

  /**
   * Has each follower sent again those of `ids`, messages that read
   * otherwise now (an erasure replaced them, or a result shown withheld
   * is readable again), that it was sent already: never one it hasn't
   * reached, which its catch-up sends as it reads now, so none moves how
   * far it got (chat-sockets.ts `chatFollowersAt`). By ID: each is read
   * as it goes, as every frame is (`#shownAfter`), never as it read now.
   */
  #resendReplaced(ids: readonly number[]): void {
    for (const { socket, after } of chatFollowersAt(this.ctx)) {
      this.#followOf(socket).sendAgain(ids.filter((id) => id <= after));
    }
  }

  /** Messages `ids` as every frame shows them now (`#shownAfter`). */
  readonly #shownAgain = (ids: readonly number[]): ChatMessage[] =>
    ids.length === 0 ? [] : this.#shownAfter(0, undefined, ids);

  /**
   * The messages after the one with ID `after` that fit one frame
   * (`ChatTranscript.frameEnd`), as `#shownAfter` shows them; the last
   * message it went through, and whether more follow.
   */
  #frameAfter(after: number): {
    messages: ChatMessage[];
    through: number;
    more: boolean;
  } {
    const end = this.#host.transcript.frameEnd(after);
    return {
      messages: this.#shownAfter(after, end),
      through: end === undefined ? after : end - 1,
      more: end !== undefined,
    };
  }

  /**
   * The messages after the one with ID `after` (and before `before`; only
   * `only` of them, when given) as the person is shown them, each question
   * with the files it carried, and each result the last check of what an
   * erasure took couldn't clear withheld (`#maskedRuns`): every frame of
   * the chat's is made here, so none shows one unchecked.
   */
  #shownAfter(
    after: number,
    before?: number,
    only?: readonly number[]
  ): ChatMessage[] {
    const carried = this.#files.carriedAfter(after, before);
    return this.#host.transcript
      .shownAfter(after, before, this.#maskedRuns(), only)
      .flatMap((message) => {
        const shown = withFiles(message, carried);
        return shown === undefined ? [] : [shown];
      });
  }

  /**
   * Whether the object is erased, or being erased, or its chat marked
   * deleted (`markDeleting`): its chat is gone.
   */
  #erased(): boolean {
    return (
      this.#erasing ||
      this.ctx.storage.kv.get(erasedKey) === true ||
      this.ctx.storage.kv.get(deletingKey) === true
    );
  }

  /**
   * Refuses, as no such chat, once the chat is erased or being erased
   * (`#erased`). What the object writes after waiting on anything passes
   * this (or checks `#erased` where it never rejects) right before it,
   * with no await between: its tables go with `erase`'s `deleteAll`, so
   * a later write to them fails, but its key-value store and its bucket
   * prefix would take one, and keep it for good.
   */
  #stillHere(): void {
    if (this.#erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /**
   * The chat's person's object marked it deleted (workspace.ts
   * `#markDeleting`): from now on it is gone to every caller, as it is
   * once erased (`erase`), which follows.
   */
  markDeleting(): void {
    this.ctx.storage.kv.put(deletingKey, true);
    endChatWatches(this.ctx);
  }

  /** How many opens in a row failed, the one under way included. */
  #failedOpens(): number {
    const failed = this.ctx.storage.kv.get(failedOpensKey);
    return typeof failed === "number" ? failed : 0;
  }

  /**
   * The chat's Harness, opened at the first call that needs it: pi loads
   * with it, as the chat's first turn, not as core starts. Opened, the
   * turn a restart cut short set up again and resumed, before the object
   * serves any call. Never once the object is erased: its chat is gone.
   */
  async #harness(): Promise<ChatHarness> {
    // Never for a chat this object doesn't hold: pi keeps nothing of one.
    if ((await this.#factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    this.#opened ??= this.#open();
    try {
      return await this.#opened;
    } catch (error) {
      this.#opened = undefined;
      throw error;
    }
  }

  /**
   * Opens pi inside `blockConcurrencyWhile`, so no call sees it half open,
   * then sets up the turn a restart cut short and resumes it, before any
   * call reaches pi (each waits on this open, `#harness`). The setup is
   * after the block, as admitting the turn's model has the gateway read
   * the chat's state from this object (work-contexts.ts), which the block
   * would hold back. A failure in the block is handed out of it, never
   * thrown in it, which would reset the object and lose what it wrote: the
   * count of failed opens, which the alarm backs off by (`#retry`), and
   * which only an open that resumed clears.
   */
  async #open(): Promise<ChatHarness> {
    // Never two over one storage: pi writes its last as it closes. Waited
    // for outside the block, and at most `closeMs`: a tool call that never
    // answers holds pi's close, and the object then resets, which ends it.
    await this.#closedOrReset();
    // pi's code loads before the block, not in it: loading is the isolate's,
    // once for every chat it hosts, and can take long (a cold isolate, one
    // starved of CPU, the tests' runtime fetching each module), while the
    // block resets the object past 30 s. Calls meanwhile still wait on this
    // open (`#harness`); the block holds only what is this object's.
    let loadFailure: unknown;
    try {
      if (harnessClass === undefined) {
        const { ChatHarness: loaded } = await import("./chat-harness.ts");
        harnessClass = loaded;
      }
    } catch (error) {
      // Taken up in the block, so it counts as an open that failed.
      loadFailure = error;
    }
    if (this.#erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const opened = await this.ctx.blockConcurrencyWhile(
      async (): Promise<{ harness: ChatHarness } | { error: unknown }> => {
        // Counted before it can fail, by a throw or by a reset; and a
        // fallback set first, at the backoff should this open fail too: an
        // object whose open resets it is woken again, later each time.
        const failed = this.#failedOpens() + 1;
        const fallback = Date.now() + backoffMs(failed);
        const current = await this.ctx.storage.getAlarm();
        if (current === null || current > fallback) {
          await this.ctx.storage.setAlarm(fallback);
        }
        this.ctx.storage.kv.put(failedOpensKey, failed);
        let harness: ChatHarness | undefined;
        try {
          if (harnessClass === undefined) {
            throw loadFailure;
          }
          harness = await harnessClass.open(
            this.#host,
            this.ctx.id.name ?? this.ctx.id.toString(),
            this.env
          );
          const opening = harness;
          this.#current = opening;
          opening.onClose(() => {
            this.#drop(opening);
          });
          // Armed before anything runs, as for any call that can start work.
          await this.#arm(opening.wake());
        } catch (error) {
          if (harness !== undefined) {
            await this.#closeOpening(harness);
          }
          return { error };
        }
        return { harness };
      }
    );
    try {
      if ("error" in opened) {
        throw opened.error;
      }
      const { harness } = opened;
      try {
        // A turn given up on meanwhile (`#giveUp`) is settled as lost: no
        // give-up comes while this open is under way.
        await harness.setUpStored(this.ctx.storage.kv.get(lostKey) === true);
        if (this.#current !== harness) {
          throw new Error("pi closed as it opened");
        }
      } catch (error) {
        await this.#closeOpening(harness);
        throw error;
      }
      // Before pi runs anything: only pi writes this storage meanwhile.
      this.ctx.storage.kv.delete(failedOpensKey);
      this.ctx.storage.kv.delete(lostKey);
      harness.resume();
      // Only once open: a failure while it opens is the backoff's.
      void this.#onFailed(harness);
      return harness;
    } catch (error) {
      log.warn("chat.open_failed", {
        chatSession: this.ctx.id.name,
        failedOpens: this.#failedOpens(),
        ...errorFields(error),
      });
      throw error;
    }
  }

  /** Closes `harness`, which failed to open, so the next open is the only pi over this storage. */
  async #closeOpening(harness: ChatHarness): Promise<void> {
    this.#drop(harness);
    try {
      await harness.close();
    } catch {
      // Closed by its failure already.
    }
  }

  /**
   * Waits until the last Harness dropped has closed, or resets the object
   * once that takes past `closeMs`: either way no other pi is left over
   * this storage.
   */
  async #closedOrReset(): Promise<void> {
    await this.#withinOrReset(async () => await this.#lastClosed);
  }

  /** Waits for `work` at most `closeMs`, else resets the object. */
  async #withinOrReset(work: () => Promise<unknown>): Promise<void> {
    const waited = await Promise.race([
      work().then(() => "done" as const),
      scheduler.wait(closeMs).then(() => "late" as const),
    ]);
    if (waited === "late") {
      log.error("chat.close_overdue", { chatSession: this.ctx.id.name });
      this.ctx.abort("pi did not close");
    }
  }

  /**
   * Lets `harness` go as it begins to close, if it is the one open: the
   * next call opens pi again, once it has closed.
   */
  #drop(harness: ChatHarness): void {
    if (this.#current !== harness) {
      return;
    }
    this.#current = undefined;
    this.#opened = undefined;
    this.#lastClosed = harness.closed;
  }

  /**
   * Once storage failed `harness`, and it has closed: logged, and the
   * alarm armed for now, which opens pi again, so a turn under way goes
   * on with no call to start it.
   */
  async #onFailed(harness: ChatHarness): Promise<void> {
    const end = await harness.closed;
    if (end.kind !== "failed") {
      return;
    }
    // Counted, so storage that fails again after each open that works
    // (say, every time a turn's answer is stored) stops: the turn's paid
    // requests aren't sent again without end.
    const failures = this.#storageFailures() + 1;
    this.ctx.storage.kv.put(storageFailuresKey, failures);
    log.error("chat.storage_failed", {
      chatSession: this.ctx.id.name,
      failures,
      ...errorFields(end.error),
    });
    if (this.#erased()) {
      return;
    }
    if (failures >= opensMost) {
      await this.#giveUp();
      return;
    }
    // At once the first time, then later each time.
    this.#host.arm({
      active: false,
      at: Date.now() + (failures === 1 ? 0 : backoffMs(failures - 1)),
    });
  }

  /** How many times in a row storage failed pi once open. */
  #storageFailures(): number {
    const failures = this.ctx.storage.kv.get(storageFailuresKey);
    return typeof failures === "number" ? failures : 0;
  }

  /**
   * Keeps the alarm armed while a turn runs (a heartbeat, so a turn a
   * restart cut short goes on), and for the earliest sleep, such as a retry.
   */
  async #arm(wake: Wake): Promise<void> {
    // A call that ends after an erase keeps nothing for the object.
    if (this.#erased()) {
      return;
    }
    const heartbeat = wake.active ? Date.now() + heartbeatMs : undefined;
    const at =
      heartbeat === undefined || wake.at === undefined
        ? (heartbeat ?? wake.at)
        : Math.min(heartbeat, wake.at);
    // Its own chores too (`#choresAt`).
    const chores = this.#choresAt();
    const next =
      at === undefined || chores === undefined
        ? (at ?? chores)
        : Math.min(at, chores);
    await (next === undefined
      ? this.ctx.storage.deleteAlarm()
      : this.ctx.storage.setAlarm(next));
  }

  /**
   * Makes `call`, which can start work, on the chat's Harness: armed
   * first, as `onWake` only runs after the call's commit, and armed again
   * from what pi says after, as pi tells no change of a call that started
   * nothing. A pi that failed meanwhile is armed for once it has closed
   * (`#onFailed`).
   */
  async #work<T>(call: (harness: ChatHarness) => Promise<T> | T): Promise<T> {
    const harness = await this.#harness();
    await this.#arm({ ...harness.wake(), active: true });
    try {
      return await call(harness);
    } finally {
      if (this.#current === harness) {
        await this.#arm(harness.wake());
        // No turn left unsettled: whatever failed before is behind it.
        if (harness.activeTurn() === undefined) {
          this.ctx.storage.kv.delete(storageFailuresKey);
        }
      }
    }
  }

  /**
   * Runs the chat's turn `request` to its end (chat-harness.ts). Should
   * storage fail pi under it, the turn goes on in pi opened again, found
   * by its ID: its caller waits on, rather than see it fail, for as many
   * failures as an open may fail (`opensMost`). Past that, or when pi
   * can't open, the caller hears it in our words, never pi's.
   */
  async run(request: TurnRequest): Promise<SessionTurnEnd> {
    // A turn never starts in a chat its object doesn't hold.
    if ((await this.#factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    // The next question starts: why the last one stopped is shown no more.
    this.#shown.stopped = null;
    this.#watchChanged();
    for (let failures = 0; ; failures += 1) {
      let used: ChatHarness | undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop -- again only once pi failed
        const end = await this.#work(async (harness) => {
          used = harness;
          return await harness.run(request);
        });
        return {
          ...end,
          ...this.#runs.gathered(request.turnId),
          provenance: this.#provenance(),
        };
      } catch (error) {
        // pi drops a Harness storage failed before the failing call returns.
        const dropped =
          used !== undefined && this.#current !== used && !this.#erased();
        if (!dropped || failures + 1 >= opensMost) {
          throw dropped ? agentErrors.create("agent.turn_lost") : lostOf(error);
        }
        log.warn("chat.turn_reopened", {
          chatSession: this.ctx.id.name,
          turnId: request.turnId,
        });
      }
    }
  }

  /**
   * Queues `question` into the chat's turn `turnId`, which runs
   * (`ChatHarness.queueQuestion`): false when that turn takes no more.
   */
  async queueQuestion(
    turnId: string,
    question: QueuedQuestion
  ): Promise<boolean> {
    return await this.#work(
      async (harness) => await harness.queueQuestion(turnId, question)
    );
  }

  /**
   * Tells the chat's agent `text` for its turn under way or its next, once
   * by `requestId` however often it is sent (`ChatHarness.note`).
   */
  async note(text: string, requestId: string): Promise<void> {
    await this.#work(async (harness) => {
      await harness.note(text, requestId);
    });
  }

  /**
   * `personId`'s decisions on the calls their own chat's code step `step`
   * waits on (`ChatHarness.decide`): each taken at once, and carried out
   * by the step once every call is decided.
   */
  async decide(
    personId: string,
    step: unknown,
    decisions: unknown
  ): Promise<ChatHeldDecided[]> {
    await this.#ownChat(personId);
    const parsed = z
      .object({
        step: z.string().min(1).max(maxToolCallIdChars),
        // At most as many as one run's calls can hold.
        decisions: z
          .array(chatHeldDecisionSchema)
          .min(1)
          .max(codeLimits.subRequests),
      })
      .safeParse({ step, decisions });
    if (!parsed.success) {
      throw agentErrors.create("agent.invalid_request");
    }
    // Nothing approved is carried out once the chat is going.
    if (parsed.data.decisions.some(({ decision }) => decision === "approve")) {
      await this.#stillHeld();
    }
    const decided = await this.#work(
      async (harness) =>
        await harness.decide(personId, parsed.data.step, parsed.data.decisions)
    );
    // Every tab of the chat reads its held calls again as the step's
    // state changes, told by the harness's sync (`ChatHost.heldChanged`).
    return decided;
  }

  /**
   * Tells the step of `personId`'s chat that waits on the held call `id`
   * that connect decided it outside the chat (`ChatHarness.heldDecided`):
   * a Teams card, the Inbox. As no such
   * chat while it is being erased.
   */
  async heldDecided(
    personId: string,
    id: string,
    expired: boolean
  ): Promise<void> {
    await this.#ownedBy(personId);
    if (this.#erasing || this.#erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    await this.#work(async (harness) => {
      await harness.heldDecided(id, expired);
    });
  }

  /** The code step of `personId`'s own chat that waits on its held calls (`ChatHarness.heldStep`). */
  async heldStep(personId: string): Promise<ChatHeldStep | null> {
    await this.#ownChat(personId);
    return await this.#work((harness) => harness.heldStep());
  }

  /**
   * Keeps Build it on `personId`'s own chat when what it made can't go on
   * in a turn (chats-rpc.ts): their `text` with what was made (`built`),
   * shown as a question is, so the plan waits no more; the chat stopped
   * for `stopped`, to try again; and its agent told what was made.
   */
  async keepBuilt(
    personId: string,
    {
      text,
      built,
      stopped,
    }: { text: string; built: QuestionBuilt; stopped: string }
  ): Promise<void> {
    await this.#ownChat(personId);
    const { plan, app, workflow } = built;
    this.#host.transcript.keepAlone(
      { role: "user", content: text, timestamp: Date.now() },
      {
        plan,
        ...(app === undefined ? {} : { app }),
        ...(workflow === undefined ? {} : { workflow }),
      }
    );
    this.#shown.stopped = stopped;
    this.#tellList();
    this.#watchChanged();
    try {
      await this.note(builtNoteText(built), crypto.randomUUID());
    } catch (error) {
      // Kept and shown all the same.
      log.warn("agent.built_untold", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
    }
  }

  /**
   * Asks the chat's agent `question` for `personId`, the chat's person,
   * and waits for its answer and the calls its code made: what its
   * Workspace hands over (workspace.ts `ask`, `askThrough`), with what its
   * list keeps of the chat (`listed`), as turn `turnId`. `unattended` when
   * nobody asked for it there and then: it only reads
   * (`AgentScope.unattended`). Its `asker` hears the answer's text so far,
   * at most every `textEveryMs`, and each memory saved for the person.
   * Asked again with the same `turnId`, as its Workspace asks when the
   * way here broke (a restart of this object included), it waits for that
   * turn's end rather than ask again (`ChatHarness.rejoin`). Answers
   * `waiting` once the turn's code step waits on its person: with
   * `replyTo`, a chat app's conversation, what the turn says from then on
   * is posted there (`#keepReply`), and a question asked there while it
   * waits is queued into it (`#queuedIntoWaiting`).
   */
  async ask(
    personId: string,
    listed: TurnListed,
    question: Question,
    {
      unattended,
      turnId,
      replyTo,
      ...asker
    }: TurnAsker & {
      unattended: boolean;
      turnId: string;
      replyTo?: ChannelReply;
    }
  ): Promise<{ answer: Answer; calls: ToolCall[] }> {
    const chat = await this.#turnChat(personId);
    // Asked again while this object still has it, being prepared or under
    // way: this asker waits for that turn's end, and hears it from now on.
    const asking = this.#asking.get(turnId);
    if (asking !== undefined) {
      if (this.#live?.id === turnId) {
        Object.assign(this.#live, askerOf(asker));
      }
      return await asking;
    }
    const turn = (async () => {
      const rejoined = await this.#rejoined(chat, turnId, asker, replyTo);
      if (rejoined !== undefined) {
        return handedOf(rejoined, chat.via);
      }
      const queued =
        replyTo === undefined
          ? undefined
          : await this.#queuedIntoWaiting(chat, turnId, question, replyTo);
      return (
        queued ??
        handedOf(
          await this.#turn(chat, listed, question, unattended, {
            turnId,
            ...asker,
            ...(replyTo === undefined ? {} : { replyTo }),
          }),
          chat.via
        )
      );
    })();
    this.#asking.set(turnId, turn);
    try {
      return await turn;
    } finally {
      if (this.#asking.get(turnId) === turn) {
        this.#asking.delete(turnId);
      }
    }
  }

  /**
   * Turn `turnId` to its end, when the chat holds it already: its asker
   * asked again as the way here broke. Told what the turn does as it goes
   * on, as the first ask was. None when the chat holds no such turn, or
   * takes another one here now (which `#turn` refuses).
   */
  async #rejoined(
    chat: TurnChat,
    turnId: string,
    asker: TurnAsker,
    replyTo: ChannelReply | undefined
  ): Promise<TurnOver | undefined> {
    if (!(await this.#work(async (harness) => await harness.holds(turnId)))) {
      return undefined;
    }
    const taking = this.#live;
    if (taking !== undefined && taking.id !== turnId) {
      return undefined;
    }
    // The first ask's record went with a restart: this asker hears it now.
    const live =
      taking ?? liveTurnOf(turnId, chat.agentId, false, askerOf(asker));
    this.#live = live;
    this.#lastTurn = turnId;
    try {
      const end = await this.#work(
        async (harness) => await harness.rejoin(turnId)
      );
      if (end === undefined) {
        return undefined;
      }
      // Where what it says is posted from now on.
      if (end.outcome === "waiting" && replyTo !== undefined) {
        this.#keepReply(turnId, replyTo, {
          step: end.step,
          check: turnCheckOf(this.#runs.gathered(turnId).reads),
        });
      }
      if (end.outcome !== "waiting" && end.stopped !== undefined) {
        throw turnStopError(end.stopped);
      }
      return {
        end: {
          ...end,
          ...this.#runs.gathered(turnId),
          provenance: this.#provenance(),
        },
        channel: chat.via === "web" ? undefined : await channelText(),
      };
    } finally {
      if (taking === undefined) {
        await this.#endLive(live);
      }
    }
  }

  /**
   * `question`, asked in a chat app's conversation `replyTo` while the
   * chat's turn there goes on with nobody waiting on it (its code step
   * waited on its person): queued into that turn as its own ID `turnId`,
   * which declines what still waits with it and answers it, posting what
   * it says there (`#keepReply`). None when no such turn takes it.
   */
  async #queuedIntoWaiting(
    chat: TurnChat,
    turnId: string,
    question: Question,
    replyTo: ChannelReply
  ): Promise<{ answer: Answer; calls: ToolCall[] } | undefined> {
    if (this.#live !== undefined) {
      return undefined;
    }
    const waiting = await this.#queueIntoLeft(
      chat,
      { id: turnId, key: undefined },
      question
    );
    if (waiting === undefined) {
      return undefined;
    }
    // The reply of the turn it was queued into, which answers it.
    this.#keepReply(waiting, replyTo, {});
    return {
      answer: {
        outcome: "waiting",
        answer: "",
        provenance: this.#provenance(),
        check: null,
        channelText: null,
      },
      calls: [],
    };
  }

  /**
   * Keeps where the chat app's turn `turnId`, whose code step waits on
   * its person, posts what it says from then on (`ChatReplies.keep`),
   * with `step`, the step whose card was posted, and `check`, what the
   * turn read so far: posted now should the turn have ended meanwhile.
   */
  #keepReply(
    turnId: string,
    reply: ChannelReply,
    waited: { step?: string; check?: TurnCheck | null }
  ): void {
    if (this.#erased()) {
      return;
    }
    this.#replies.keep(turnId, reply, waited);
    if (!this.#shown.running) {
      this.#postReply();
    }
  }

  /**
   * The turn's code step `step` waits on its person (`ChatHost.parked`):
   * in a chat app's chat whose turn nobody here waits on (it went on after
   * an earlier step waited), what it said since and the card of the
   * writes it held go to their conversation, once a step. A step its
   * asker waits on is theirs to post (channels/answer.ts `answerOne`).
   */
  #parked(step: string): void {
    const turnId =
      this.#live !== undefined || this.#erasing || this.#erased()
        ? undefined
        : this.#replies.owes(step);
    if (turnId !== undefined) {
      this.ctx.waitUntil(this.#post({ turnId, step }));
    }
  }

  /**
   * Posts what the chat app's turn that waited ended in where its reply
   * is kept (`ChatReplies.take`), at most once.
   */
  #postReply(): void {
    const turnId = this.#replies.ended();
    if (turnId !== undefined) {
      this.ctx.waitUntil(this.#post({ turnId }));
    }
  }

  /**
   * Posts in the conversation where turn `turnId`'s reply is kept: what
   * the turn ended in once it ended (`postReply`), with what the agent
   * said since it last posted there up to that end, else with `step`,
   * that step's card and what the agent said before it (`postParked`),
   * which the alarm posts again should Teams not take it
   * (`ChatReplies.later`), later each time. A turn's reply is its own: a
   * post for one that is gone, posted already, posts nothing; nor does
   * any for a chat being erased. Never rejects.
   */
  async #post(sent: { turnId: string; step?: string }): Promise<void> {
    const { turnId, step } = sent;
    const { facts } = this.#host.transcript;
    if (facts === undefined || this.#erased()) {
      return;
    }
    const posting = {
      platform: facts.via,
      userId: facts.personId,
      chat: this.#ref(),
    };
    try {
      const { postParked, postReply } = await import("./channels/answer.ts");
      if (this.#erased()) {
        return;
      }
      const ended = this.#replies.take(turnId);
      if (ended !== undefined) {
        await postReply(this.env, {
          ...ended,
          ...posting,
          text: this.#host.transcript.saidSince(ended.after, ended.upTo),
        });
        return;
      }
      if (step === undefined) {
        return;
      }
      const parked = this.#replies.parked(turnId, step);
      if (parked === undefined) {
        return;
      }
      const through = this.#host.transcript.lastId;
      const posted = await postParked(this.env, {
        ...parked,
        ...posting,
        text: this.#host.transcript.saidSince(parked.after),
      });
      if (this.#erased()) {
        return;
      }
      // Marked posted only once its card went up: the alarm posts one
      // Teams didn't take again, so its person can still decide there.
      if (posted) {
        this.#replies.cardPosted(turnId, step, through);
        return;
      }
      this.#replies.saidThrough(turnId, through);
      this.#replies.later(turnId, step, Date.now(), retryPauseOf);
      await this.#armChores();
    } catch (error) {
      log.warn("chat.reply_unposted", {
        chatSession: this.ctx.id.name,
        ...errorFields(error),
      });
    }
  }

  /**
   * Asks `personId`'s own chat's agent `question` (`ask`), and resolves
   * once the turn is under way; refused as `ask` refuses one that can't
   * start. The turn goes on with nobody waiting: its messages go to the
   * chat's followers as they come, and why it stopped, if it stopped
   * short of an answer (`ChatUpdate.stopped`). With the page's `key`,
   * the question's ID in its turn (workspace.ts `send` keeps the key).
   */
  async send(
    personId: string,
    listed: TurnListed,
    question: Question,
    key?: string
  ): Promise<void> {
    await this.#ownChat(personId);
    const chat = await this.#turnChat(personId);
    const started = Promise.withResolvers<boolean>();
    void this.#takeQuestion(chat, listed, question, started, key);
    await started.promise;
  }

  /**
   * As `ask` unattended, but resolves once the turn is under way, as
   * `send` does: what wakes an agent doesn't wait for its answer.
   */
  async sendUnattended(
    personId: string,
    listed: TurnListed,
    question: Question
  ): Promise<void> {
    const chat = await this.#turnChat(personId);
    const started = Promise.withResolvers<boolean>();
    this.ctx.waitUntil(this.#sentTurn(chat, listed, question, started, true));
    await started.promise;
  }

  /**
   * Whether the question `personId`'s chat took at `at` (ms) is still
   * there: its turn under way, or something of it kept. A key outlives a
   * restart, and a turn that had only just started may not: its question
   * was kept nowhere yet, so a repeat asks it again rather than answer for
   * it (workspace.ts `sentBefore`).
   */
  async questionStands(personId: string, at: number): Promise<boolean> {
    await this.#ownChat(personId);
    if (this.#live !== undefined) {
      return true;
    }
    const listed = this.#host.transcript.listed();
    return (
      (listed !== undefined && listed.lastAt >= at) ||
      (await this.activeTurn()) !== undefined
    );
  }

  /**
   * Stops `personId`'s own chat's running turn, if there is one: the model
   * request or code run in flight ends, and the turn answers `cancelled`;
   * the questions queued into it are dropped (pi withdraws them), as Codex
   * hands queued messages back on an interrupt rather than send them. The
   * page puts them back in its box. Answered once pi has the stop, kept
   * (`abort`): a stop that can't reach it fails, for its person to try
   * again.
   */
  async cancel(personId: string): Promise<ChatStopped | false> {
    await this.#ownChat(personId);
    // pi's turn; or the question being prepared, whose stop is kept for it
    // as it is claimed.
    const turnId = (await this.activeTurn()) ?? this.#live?.id;
    if (turnId === undefined) {
      return false;
    }
    // Nor do the agents its question addressed after it answer: dropped
    // before the stop, which settles the turn that would ask them.
    this.ctx.storage.kv.delete(followUpKey);
    return { dropped: await this.abort(turnId) };
  }

  /**
   * Has `personId`'s own chat's running turn take the questions queued
   * into it now (`ChatHarness.sendNow`), stopping the answer being
   * written; nothing when no turn runs, or none is queued.
   */
  async sendNow(personId: string): Promise<void> {
    await this.#ownChat(personId);
    const turnId = await this.activeTurn();
    if (turnId === undefined) {
      return;
    }
    await this.#work(async (harness) => {
      await harness.sendNow(turnId);
    });
  }

  /**
   * The chat as `personId`'s turn reads it (chat-turn.ts `TurnChat`),
   * under its agent now: refused as no such chat for anyone else, and for
   * one erased or being erased.
   */
  async #turnChat(personId: string): Promise<TurnChat> {
    await this.#ownedBy(personId);
    const { facts } = this.#host.transcript;
    if (facts === undefined || this.#erasing) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return {
      ref: this.#ref(),
      personId,
      agentId: facts.agentId,
      via: facts.via,
      thread: facts.thread,
    };
  }

  /**
   * One turn of `chat`'s agent (`ask`), `unattended` when nobody asked for
   * it there and then: every entry point says which, as what the turn may
   * read depends on it (`answersAlone`). `started` is called once the turn
   * is under way: the model admitted, and nothing kept yet. `calls` gets
   * each call its code makes, as it ends; `remembered` each memory its
   * agent saved, as it is kept.
   */
  async #turn(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    unattended: boolean,
    {
      turnId = crypto.randomUUID(),
      started,
      key,
      replyTo,
      ...asker
    }: TurnAsker & {
      /** Its ID: the request ID of its question, so a retry finds it. */
      turnId?: string;
      started?: () => void;
      /** The page's key for the question, kept with it in its turn. */
      key?: string;
      /**
       * Where a chat app's turn posts what it says, should its step wait
       * on its person (`#keepReply`).
       */
      replyTo?: ChannelReply;
    } = {}
  ): Promise<TurnOver> {
    // What the turn's record times from (turn-records.ts).
    const sentAt = Date.now();
    const parsed = questionSchema.safeParse(question);
    if (!parsed.success) {
      throw agentErrors.create("agent.invalid_question");
    }
    // The agent acts for the chat's own person, as its facts hold it,
    // never for whoever asks, and only while they are still a member.
    const { personId, via } = chat;
    // One asker at a time, whose question this object prepares and whose
    // turn's messages it gathers (`LiveTurn`). Whether the chat may take a
    // turn at all is pi's to say too (`ChatHarness.run`).
    if (this.#live !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    // Taken before the first await, so a second question waits its turn.
    const live = liveTurnOf(turnId, chat.agentId, unattended, askerOf(asker));
    this.#live = live;
    this.#lastTurn = turnId;
    try {
      // The checks before anything is prepared, each only a read, at once
      // and refused in this order, as one after another would be.
      const [, role, agent] = await allInOrder([
        // Refused while pi has a turn under way: one a restart left there,
        // which pi refuses again as it claims the turn.
        (async () => {
          if ((await this.activeTurn()) !== undefined) {
            throw agentErrors.create("agent.busy");
          }
        })(),
        mayTakeTurn(this.env, personId),
        // The chat's agent as the company has it now: a paused one takes
        // no turn, nor one an admin deleted, and nothing is read for
        // either. Refused before its reach, so each for what it is.
        turnAgent(this.env, chat.agentId),
        // Another of the company's agents answers only those an admin let
        // it answer, and in a chat app only where it works (agent-reach.ts).
        requireAgentReaches(this.env, chat.agentId, personId, via),
      ]);
      // The agent this turn runs as becomes the chat's, before anything is
      // read for the turn: the chat is the context its reads and code work
      // in (work-contexts.ts), which is its agent's alone. A next question
      // that addresses none then goes to it, and a turn a restart cut
      // short keeps its answers under it. After the checks above, so no
      // turn under way loses its chat to another agent. Put back if the
      // turn is refused before it starts (`#endLive`).
      const { transcript } = this.#host;
      const was = transcript.facts?.agentId ?? chat.agentId;
      live.unstarted = () => {
        transcript.setFacts({ agentId: was });
      };
      transcript.setFacts({ agentId: chat.agentId });
      // Before anything is kept: a chat that holds all it may, or a file
      // the question names that the chat hasn't or another question
      // carried, refuses it.
      const files = await this.#admitQuestion(
        personId,
        parsed.data.files ?? []
      );
      // A turn nobody was there for says so in its scope, which every API
      // of its code reads: it only reads (agent-scope.ts, `unattended`).
      // Its person's own skills steer only a turn they asked for in their
      // own chat (`AgentScope.ownChat`): never a thread others share, nor
      // a turn nobody was there for.
      const scope = turnScopeOf(chat, unattended);
      // The organization's agent, acting for the chat's person, in this chat:
      // the audit log's actor, and the rules' context.
      const authority = chatAuthority(scope);
      const work = chatContext(scope);
      // A chat others share reads for all of them, as they were last
      // kept: one whose audience isn't kept reads nothing, so takes no turn.
      const shared = scope.shared === true;
      const audience = shared ? await audienceOf(this.env, work) : undefined;
      if (shared && audience === undefined) {
        throw permissionErrors.create("permission.context_invalid");
      }
      // Whether the turn's answer reaches its person alone: the one gate
      // for their own content, whatever reads it (`answersAlone`).
      const personal = answersAlone(chat, unattended);
      // What the model reads besides the question, and the model admitted,
      // at once: neither reads the other. A refusal of the context's is
      // said first, as before.
      const [context, asked] = await allInOrder([
        turnContext(
          this.env,
          chat,
          scope,
          authority,
          { shared, personal, unattended },
          agent,
          role
        ),
        // Refuses a model the deployment or its rules don't allow before
        // anything is kept or shown as started. pi admits it again for its
        // turn, as it sets up a turn a restart cut short on its own, with
        // nobody here to admit it; and every request by the rules then.
        // The agent's own model, where an admin gave it one the
        // organization still has: else the one the question names.
        this.#admitModel(
          await turnModel(
            this.env,
            agent?.model ?? undefined,
            parsed.data.model
          ),
          parsed.data.effort,
          authority,
          work,
          via
        ),
      ]);
      // Under way: the chat keeps the agent it answers as, and its list
      // shows it running before its asker hears it started.
      delete live.unstarted;
      live.started = true;
      live.underWay.resolve(true);
      // A chat app's turn before it ended, though its end was never told
      // (`ChatHost.show`): what it ended in is what the chat holds now.
      this.#postReply();
      this.#tellList();
      await this.#listing;
      started?.();
      if (via === "web" && !unattended) {
        this.#nameChat(parsed.data.text, listed.title, scope);
      }
      const end = await this.run({
        turnId: live.id,
        sentAt,
        scope,
        question: turnQuestion(
          { ...parsed.data, model: asked },
          files,
          listed.make,
          key
        ),
        shared,
        audience,
        personal,
        context,
        capture: { attended: !unattended },
      });
      if (end.outcome === "waiting") {
        if (replyTo !== undefined) {
          this.#keepReply(live.id, replyTo, {
            step: end.step,
            check: turnCheckOf(end.reads),
          });
        }
      } else if (end.stopped !== undefined) {
        throw turnStopError(end.stopped);
      }
      return { end, channel: context.channel };
    } finally {
      await this.#endLive(live);
    }
  }

  /**
   * Admits `model` for a turn of the chat as `authority`, in `work`, by the
   * deployment's and its rules' say, with what the chat read so far
   * (`ChatCodeRuns.sources`); the model, once admitted.
   */
  async #admitModel(
    model: string,
    effort: Question["effort"],
    authority: Authority,
    work: WorkContext,
    via: ChatChannel
  ): Promise<string> {
    await models(this.env).agent(
      {
        model,
        effort,
        purpose: chatTurnPurpose,
        trigger: delegateActorOf(authority, via),
        provenance: this.#runs.sources(),
        work: { authority, context: work },
      },
      () => this.#runs.sources()
    );
    return model;
  }

  /**
   * Ends what the object holds of `live`, the chat's turn, however it
   * ended: its partial answer and output dropped while the chat is still
   * its own, so they never clear a next turn's, and its list told it runs
   * no more, before its asker hears it ended. What it used, the cache's
   * share included, is in its record (turn-records.ts).
   */
  async #endLive(live: LiveTurn): Promise<void> {
    // A turn that stopped short of a step's result shows no output on.
    const { output } = this.#runs;
    if (output !== undefined) {
      this.#runs.dropOutput(output.runId);
    }
    Object.assign(this.#shown, { partial: null, waiting: null });
    this.#watchChanged();
    // Refused before it started: the chat stays with the agent it had.
    live.unstarted?.();
    live.underWay.resolve(false);
    live.ended.resolve();
    this.#live = undefined;
    // Its asker has each memory saved for it, or it was retired, first.
    await Promise.allSettled(live.saving);
    if (live.started) {
      this.#tellList();
      await this.#listing;
    }
  }

  /**
   * Names the chat from `question` in the background, as its first turn
   * begins: asked once, when nothing was said in it yet and it is still
   * called after that question (`seedTitleOf`), never for a later
   * question, whether this one's title came or not. Nothing waits on it:
   * the title lands once the small model answers (chat-titles.ts), and
   * its list keeps it only if the chat is still called so then
   * (`Workspace.chatChanged`), so a rename or a plan's name that came
   * first stays. Never rejects.
   */
  #nameChat(
    question: string,
    title: string,
    scope: Omit<AgentScope, "runId">
  ): void {
    if (
      this.#host.transcript.listed() !== undefined ||
      title !== seedTitleOf(question)
    ) {
      return;
    }
    this.ctx.waitUntil(
      (async () => {
        try {
          const proposed = await proposedTitle(this.env, scope, question);
          if (proposed === undefined) {
            return;
          }
          // Told as the rest of the list is, again until it is.
          if (this.#erased()) {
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
   * Takes the question `send` was asked, and tells `started` once it is
   * taken, or why it wasn't: queued into the chat's turn while one runs
   * here (`#queueInto`), or into the one a restart left running in pi
   * (`#queueIntoLeft`), else asked in a turn of its own (`#sentTurns`), as
   * it is once the turn it was meant for takes no more. Whether a turn
   * runs is decided with nothing awaited before the new one claims the
   * chat, so of two questions at once one starts it and the other queues.
   */
  async #takeQuestion(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    started: PromiseWithResolvers<boolean>,
    /** The page's key for it (`send`): its ID in the turn too, where given. */
    key: string | undefined
  ): Promise<void> {
    // The question's own ID in its turn: the same however often it is sent
    // there, as the page's key is.
    const id = key ?? crypto.randomUUID();
    // Whether pi was asked for a turn a restart left running there: once.
    let askedLeft = false;
    try {
      for (;;) {
        const live = this.#live;
        if (live === undefined && !askedLeft) {
          askedLeft = true;
          // oxlint-disable-next-line no-await-in-loop -- once, see above
          const left = await this.#queueIntoLeft(chat, { id, key }, question);
          if (left !== undefined) {
            started.resolve(true);
            return;
          }
          // A turn may have started here meanwhile: looked for again.
          continue;
        }
        if (live === undefined) {
          this.ctx.waitUntil(
            this.#sentTurns(chat, listed, question, started, key)
          );
          return;
        }
        if (
          // oxlint-disable-next-line no-await-in-loop -- once more only when that turn ended meanwhile
          await this.#queueInto(
            chat,
            {
              id: live.id,
              agentId: live.agentId,
              underWay: live.underWay.promise,
            },
            { id, key },
            question
          )
        ) {
          started.resolve(true);
          return;
        }
        // oxlint-disable-next-line no-await-in-loop -- see above
        await live.ended.promise;
      }
    } catch (error) {
      started.reject(error);
    }
  }

  /**
   * Queues `question`, a person's question to their chat's agent sent
   * while its turn `live` runs, into that turn (`ChatHarness.queueQuestion`),
   * as Claude Code, Codex and T3 Code take a message sent while their
   * agent works: shown queued until the agent takes it as its current step
   * ends, then answered in order, in the same turn, by the same model.
   * Checked as a question of a turn of its own is, for what still holds of
   * it (its person, the chat's room, its files). One that addresses
   * another agent, which answers in a turn of its own, is refused as
   * before (`agent.busy`), as pi refuses one sent while a turn nobody
   * asked for runs (a wake), which only reads, so never answers in the
   * person's own scope. False when the turn takes no more.
   */
  async #queueInto(
    chat: TurnChat,
    live: Pick<LiveTurn, "id" | "agentId"> & { underWay: Promise<boolean> },
    /** Its own ID in the turn, and the page's key, which goes with it. */
    { id, key }: QueuedAs,
    question: Question
  ): Promise<boolean> {
    const parsed = questionSchema.safeParse(question);
    if (!parsed.success) {
      throw agentErrors.create("agent.invalid_question");
    }
    const {
      text,
      files = [],
      subject,
      mentions,
      built,
      followUp,
    } = parsed.data;
    if (
      followUp === true ||
      mentions?.some(({ kind }) => kind === "agent") === true
    ) {
      throw agentErrors.create("agent.busy");
    }
    if (!(await live.underWay)) {
      return false;
    }
    // Being deleted: its erasure is under way, and it takes no more.
    if (this.#erasing || this.#erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    // Its person still a member, and the turn's agent not paused or
    // deleted since it started: checked as a turn's are; the chat with
    // room as it admits the question (`#admitQuestion`).
    await allInOrder([
      mayTakeTurn(this.env, chat.personId),
      turnAgent(this.env, live.agentId),
    ]);
    const carried = await this.#admitQuestion(chat.personId, files);
    const queued: QueuedQuestion = {
      id,
      ...(key === undefined ? {} : { key }),
      text,
      files: carried,
      ...(subject === undefined ? {} : { subject }),
      ...(mentions === undefined ? {} : { mentions }),
      ...(built === undefined ? {} : { built }),
    };
    return await this.queueQuestion(live.id, queued);
  }

  /**
   * Queues `question` into the chat's turn that runs in pi though this
   * object holds none (`#live`): one a restart left there, which goes on
   * answering. As `#queueInto` does, the turn under way and running as
   * the chat's agent, which it became as the turn began. That turn's ID;
   * `undefined` when there is none, or it takes no more: the question is
   * then asked in a turn of its own, refused while that one settles
   * (`agent.busy`), as before.
   */
  async #queueIntoLeft(
    chat: TurnChat,
    as: QueuedAs,
    question: Question
  ): Promise<string | undefined> {
    const turnId = await this.activeTurn();
    if (turnId === undefined || this.#live !== undefined) {
      return undefined;
    }
    const queued = await this.#queueInto(
      chat,
      {
        id: turnId,
        agentId: this.#host.transcript.facts?.agentId ?? chat.agentId,
        underWay: Promise.resolve(true),
      },
      as,
      question
    );
    return queued ? turnId : undefined;
  }

  /**
   * The turns of a question `send` was asked: one for each agent the
   * person addressed in it (an agent `mentions` names, as core found each
   * one they may ask, chats-rpc.ts), in the order they named them, each
   * answering as itself, with its own reach, classes and documents; else
   * one for the chat's agent. The first takes the question; each next one
   * takes it again, after the answers before it, which the person doesn't
   * see twice. The chat's agent becomes each in turn as its turn starts,
   * so a next question that addresses none goes to the last that answered.
   * The agents after the first are kept (`followUpKey`) and asked as
   * `#followUps` says.
   */
  async #sentTurns(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    started: PromiseWithResolvers<boolean>,
    /** The page's key for the question, which the first turn keeps with it. */
    key: string | undefined
  ): Promise<void> {
    const addressed = (question.mentions ?? []).flatMap((mention) =>
      mention.kind === "agent" ? [mention] : []
    );
    const [first, ...rest] = addressed;
    if (rest.length === 0) {
      await this.#sentTurn(
        first === undefined ? chat : { ...chat, agentId: first.id },
        listed,
        question,
        started,
        false,
        key
      );
      return;
    }
    // Erased since it was taken: its asker hears so, as `send` waits on it.
    if (this.#erased()) {
      started.reject(agentErrors.create("agent.chat_not_found"));
      return;
    }
    const chain = crypto.randomUUID();
    this.ctx.storage.kv.put(followUpKey, {
      chain,
      agents: rest.map(({ id, name }) => ({ id, name })),
      model: question.model,
      ...(question.effort === undefined ? {} : { effort: question.effort }),
      listed,
    } satisfies FollowUps);
    await this.#following(async () => {
      const ended = await this.#sentTurn(
        { ...chat, agentId: first?.id ?? chat.agentId },
        listed,
        question,
        started,
        false,
        key
      );
      await this.#followUps(chat, ended, chain);
    });
  }

  /**
   * Runs `asking`, which asks the agents a question still addresses, as
   * one that does (`#followingUps`): the list shows the chat running
   * until it is done, and is told once it is.
   */
  async #following(asking: () => Promise<void>): Promise<void> {
    this.#followingUps += 1;
    try {
      await asking();
    } finally {
      this.#followingUps -= 1;
      // A turn that waited and settled meanwhile asks those it left now.
      if (!this.#shown.running) {
        this.#askFollowUps();
      }
      this.#tellList();
      await this.#listing;
    }
  }

  /**
   * Asks each agent the chat's question still addresses (`followUpKey`)
   * in asking `chain`, in its own turn, after the turn before it ended as
   * `ended`: only after one that answered, as one that failed or stopped
   * says why on the chat, and the rest are dropped. Once one's code step
   * waits on its person, those after it stay kept, and are asked once its
   * turn settles (`#askFollowUps`), however long that takes and whatever
   * restarts meanwhile. Stops, leaving them, once a later question's
   * asking replaced them.
   */
  async #followUps(
    chat: TurnChat,
    ended: Answer["outcome"],
    chain: string
  ): Promise<void> {
    let before = ended;
    while (before !== "waiting") {
      const kept = followUpsSchema.safeParse(
        this.ctx.storage.kv.get(followUpKey)
      ).data;
      if (kept?.chain !== chain || this.#erased()) {
        return;
      }
      const [agent, ...rest] = kept.agents;
      if (agent === undefined || before !== "answered") {
        this.ctx.storage.kv.delete(followUpKey);
        return;
      }
      if (rest.length === 0) {
        this.ctx.storage.kv.delete(followUpKey);
      } else {
        this.ctx.storage.kv.put(followUpKey, {
          ...kept,
          agents: rest,
        } satisfies FollowUps);
      }
      // Nobody waits on a next turn's start: one refused before it
      // starts (an agent paused meanwhile) says why on the chat, as one
      // stopped short does (`#sentTurn`, with no `started`).
      // oxlint-disable-next-line no-await-in-loop -- each agent answers after the one before it
      before = await this.#sentTurn(
        { ...chat, agentId: agent.id },
        kept.listed,
        {
          text: followUpText(agent.name),
          model: kept.model,
          ...(kept.effort === undefined ? {} : { effort: kept.effort }),
          followUp: true,
        },
        undefined,
        false
      );
    }
  }

  /**
   * Asks the agents kept to answer after the chat's turn that waited
   * (`#followUps`), in the background, once that turn settled and while
   * nothing else asks them or takes a turn here. Whether it began to.
   */
  #askFollowUps(): boolean {
    const { facts } = this.#host.transcript;
    if (
      this.#followingUps > 0 ||
      this.#live !== undefined ||
      facts === undefined ||
      this.#erasing ||
      this.#erased()
    ) {
      return false;
    }
    const kept = followUpsSchema.safeParse(
      this.ctx.storage.kv.get(followUpKey)
    ).data;
    if (kept === undefined) {
      return false;
    }
    this.ctx.waitUntil(
      this.#following(async () => {
        try {
          await this.#followUps(
            await this.#turnChat(facts.personId),
            "answered",
            kept.chain
          );
        } catch (error) {
          // The chat taken from its person meanwhile: nobody to answer.
          if (
            followUpsSchema.safeParse(this.ctx.storage.kv.get(followUpKey)).data
              ?.chain === kept.chain
          ) {
            this.ctx.storage.kv.delete(followUpKey);
          }
          log.warn("chat.follow_ups_unasked", {
            chatSession: this.ctx.id.name,
            ...errorFields(error),
          });
        }
      })
    );
    return true;
  }

  /**
   * The turn `send` started: `started` resolves once it is under way, or
   * rejects with why it couldn't start. Why one under way stopped short
   * goes to the chat's followers.
   */
  async #sentTurn(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    /**
     * Told once the turn is under way, or why it couldn't start; none for
     * a turn nobody waits on, whose reason goes on the chat instead.
     */
    started: PromiseWithResolvers<boolean> | undefined,
    unattended: boolean,
    /** The page's key for the question (`send`). */
    key?: string
  ): Promise<Answer["outcome"]> {
    let underWay = false;
    const turnId = crypto.randomUUID();
    try {
      const { end } = await this.#turn(chat, listed, question, unattended, {
        turnId,
        started: () => {
          underWay = true;
          started?.resolve(true);
        },
        ...(key === undefined ? {} : { key }),
      });
      return end.outcome;
    } catch (error) {
      if (!underWay && started !== undefined) {
        started.reject(error);
        return "failed";
      }
      // Shown only while no later turn took the chat, as one may have as
      // this one ended (`#endLive`): that one's stop is the chat's now.
      if (this.#lastTurn === turnId) {
        this.#shown.stopped = stopReason(chat.ref.chatId, error);
        this.#watchChanged();
      }
      return "failed";
    }
  }

  /** The chat's turn not yet settled, if there is one (`ChatHarness.run`). */
  async activeTurn(): Promise<string | undefined> {
    return await this.#work((harness) => harness.activeTurn());
  }

  /**
   * Whether a turn of the chat works now: one this object prepares or
   * runs, a next agent's still to come (`#followingUps`, or kept to ask
   * now, `#askFollowUps`), or pi's, unless pi's only waits on its person
   * (`ChatHarness.waitsOnPerson`): that one never keeps its chat from
   * being deleted or its person from being erased, which stop it and
   * decline what still waits. What its person's object asks before it
   * refuses for a chat its list shows running (workspace.ts
   * `#healRunning`), as a restart just as a turn began leaves the list
   * told so with nothing under way; its list is told again too. None for
   * a chat this object doesn't hold.
   */
  async turnUnderWay(): Promise<boolean> {
    if ((await this.#factsOrNone()) === undefined) {
      return false;
    }
    const turn = await this.#work((harness) => {
      if (harness.activeTurn() === undefined) {
        return "none";
      }
      return harness.waitsOnPerson() ? "waits" : "works";
    });
    const underWay =
      this.#live !== undefined ||
      this.#followingUps > 0 ||
      turn === "works" ||
      (turn === "none" && this.#askFollowUps());
    if (!underWay) {
      this.#tellList();
    }
    return underWay;
  }

  /**
   * Stops the turn under way, if there is one, or turn `turnId` as it
   * starts: the words of the questions queued into it that it dropped.
   */
  async abort(turnId?: string): Promise<string[]> {
    return await this.#work(async (harness) => await harness.abort(turnId));
  }

  /**
   * Deletes everything the chat's agent kept: the chat is being deleted,
   * or its person erased. Kept erased (`erasedKey`), so no call after
   * opens pi again. Asking again erases again.
   */
  async erase(): Promise<void> {
    // Erased already: its tables went with it, and nothing is left to do.
    if (this.ctx.storage.kv.get(erasedKey) === true) {
      return;
    }
    // Its outbox is read below, made first for one that never held its chat.
    this.#migrate();
    this.#erasing = true;
    const opened = this.#opened;
    this.#opened = undefined;
    this.#current = undefined;
    if (opened !== undefined) {
      try {
        const harness = await opened;
        // At most `closeMs`, as a tool call that never answers holds both:
        // the object then resets, and the erase is asked again.
        await this.#withinOrReset(async () => {
          await harness.abort();
          await harness.close();
        });
      } catch {
        // One that failed to open, or to stop, goes with the storage below.
      }
    }
    // Nothing of a pi that failed writes after the storage is gone; one
    // that never closes resets the object, and the erase is asked again.
    await this.#closedOrReset();
    // Every event of the chat is in the log before its outbox goes, and
    // its files' bytes go before their records: refused while either
    // can't, for its deletion to try again.
    if ((await drainObjectOutbox(this.env, this.ctx.storage.sql, 0)) > 0) {
      throw internalErrors.create("internal.unexpected");
    }
    // The memories a chat app's turn saved after its step waited, kept for
    // notices nobody will post now (`#saved`): retired, as unseen.
    const { facts } = this.#host.transcript;
    if (facts !== undefined) {
      await retireUnseen(
        this.env,
        facts.personId,
        "no_asker",
        this.#replies.remembered().map(({ memory }) => memory)
      );
    }
    await eraseChatFiles(this.env, this.#ref());
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    this.ctx.storage.kv.put(erasedKey, true);
    endChatWatches(this.ctx);
  }

  /**
   * A page of `person`'s follows the chat (chat-sockets.ts): core's
   * Worker's socket, which names the person its connection's session is,
   * and the last message the page has (`after`; none to follow from the
   * start, where it opens at what they hadn't read by `seen`). Refused as
   * no such chat (404, which ends the watch) for anyone but its person in
   * Grasp, and for a chat erased. What an erasure took is replaced first.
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
      await this.#ownChat(personId);
    } catch (error) {
      if (agentErrors.codeOf(error) === "agent.chat_not_found") {
        return new Response(null, { status: 404 });
      }
      throw error;
    }
    await this.#replaceErased();
    if (this.#erased()) {
      return new Response(null, { status: 404 });
    }
    // Its list shows its turn as it is now: one a restart ended too.
    this.#tellList();
    // Read with no await after the accept below: a message kept meanwhile
    // is in this read or pushed after it.
    const { transcript } = this.#host;
    const page =
      after.data === null ? transcript.firstPage(seen.data) : undefined;
    const from = page?.after ?? after.data ?? 0;
    const updates = new ChatUpdates(
      page === undefined
        ? {}
        : {
            older: page.older,
            seenUpTo: seen.data,
            answeredBuilds: transcript.answeredBuilds(),
          }
    );
    // A frame at a time: what doesn't fit follows in the next ones.
    const frame = this.#frameAfter(from);
    updates.add(frame.messages, toolsShown(this.#runs.toolEvents()));
    const { socket, response } = acceptChatWatcher(
      this.ctx,
      personId,
      frame.through,
      updates.next(
        this.#watchState(),
        () => this.#provenance(),
        this.#shownAgain
      )
    );
    this.#follows.set(socket, updates);
    if (frame.more) {
      this.#watchChanged();
    }
    return response;
  }

  /** The chat as its followers see it now, besides its messages. */
  #watchState(): ChatState {
    return { ...this.#shown, output: outputOf(this.#runs.output) };
  }

  /** What the chat's answers may hold: sent when it changed. */
  #provenance(): ChatProvenance {
    return { sources: this.#runs.sources() };
  }

  /**
   * Sends the chat's followers what changed: at once, then at most every
   * {@link followFlushMs} while it goes on changing, so an answer
   * streaming in costs a few frames a second, its last change never held
   * back.
   */
  #watchChanged(): void {
    if (chatFollowers(this.ctx).length === 0) {
      return;
    }
    if (this.#flushTimer !== undefined) {
      this.#flushAgain = true;
      return;
    }
    this.#flush();
    this.#flushTimer = setTimeout(() => {
      this.#flushTimer = undefined;
      if (this.#flushAgain) {
        this.#flushAgain = false;
        this.#watchChanged();
      }
    }, followFlushMs);
  }

  /**
   * Sends each follower its next update, with the messages kept after the
   * last it was sent, a frame of them (`#frameAfter`): one with more to
   * come gets them in the next flush.
   */
  #flush(): void {
    // Before any check in this object's life (its followers outlived a
    // restart) none is sent stored messages, only what the turn shows now:
    // one is made first, and the flush after it sends them as it left them
    // (`#maskedRuns`).
    const checked = this.#unchecked !== undefined;
    if (!checked && this.#checking === undefined) {
      this.#checking = this.#checkForFollowers();
      this.ctx.waitUntil(this.#checking);
    }
    const state = this.#watchState();
    pushChatUpdates(this.ctx, (socket, after) => {
      const updates = this.#followOf(socket);
      const frame = checked
        ? this.#frameAfter(after)
        : { messages: [], through: after, more: false };
      updates.add(frame.messages);
      const update = updates.next(
        state,
        () => this.#provenance(),
        this.#shownAgain
      );
      if (frame.more || updates.againLeft) {
        this.#flushAgain = true;
      }
      return { update, through: frame.through };
    });
  }

  /** Socket `socket`'s next update, begun anew for one this object lost track of. */
  #followOf(socket: WebSocket): ChatUpdates {
    const known = this.#follows.get(socket);
    if (known !== undefined) {
      return known;
    }
    const updates = new ChatUpdates();
    this.#follows.set(socket, updates);
    return updates;
  }

  /** Has every follower sent the call of the chat's code `event` next. */
  #toolShown(event: ChatToolEvent): void {
    for (const socket of chatFollowers(this.ctx)) {
      this.#followOf(socket).add([], [event]);
    }
    this.#watchChanged();
  }

  /** Bumps one of the counts a page reads something again on, and tells the followers. */
  #bump(count: "held" | "worked" | "provenanceVersion"): void {
    this.#shown[count] += 1;
    this.#watchChanged();
  }

  /**
   * Something of the chat waits for its person, or no longer does: a held
   * write, a connection or packages its agent asked for. Its followers
   * read them again.
   */
  async heldChanged(personId: string): Promise<void> {
    await this.#ownedBy(personId);
    this.#bump("held");
  }

  /** The chat's agent wrote an App's draft: its followers read what it worked on again. */
  async draftWritten(personId: string): Promise<void> {
    await this.#ownedBy(personId);
    this.#bump("worked");
  }

  /** Whether the chat's turn checks the drafts it wrote now, past its answer. */
  async turnChecking(personId: string, checking: boolean): Promise<void> {
    await this.#ownedBy(personId);
    this.#shown.checking = checking;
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

  /**
   * Goes on with a turn a restart cut short, and with what sleeps till
   * now. An open that fails is tried again later (`#retry`), never by the
   * platform's own few retries of an alarm that throws.
   */
  override async alarm(): Promise<void> {
    if (this.#erased()) {
      return;
    }
    const retry = this.#auditRetryAt();
    if (retry !== undefined && retry <= Date.now()) {
      await this.#drainAudit();
    }
    const listRetry = this.#listRetryAt();
    if (listRetry !== undefined && listRetry <= Date.now()) {
      await this.#tellListNow();
    }
    for (const { turnId, step } of this.#replies.due(Date.now())) {
      // oxlint-disable-next-line no-await-in-loop -- one post after another
      await this.#post({ turnId, step });
    }
    const lapse = this.#held.nextLapse();
    if (lapse !== undefined && lapse <= Date.now()) {
      await this.#lapseHeld(Date.now());
    }
    // Opens that keep failing, by a throw or by a reset, stop here: only a
    // call opens pi again.
    if (this.#current === undefined && this.#failedOpens() >= opensMost) {
      await this.#giveUp();
      return;
    }
    try {
      await this.#work((harness) => {
        harness.resume();
      });
    } catch {
      await this.#retry();
    }
  }

  /**
   * After an alarm whose open failed: woken again after the backoff, or,
   * after `opensMost` in a row, no more, the chat's Workspace told its
   * turn no longer runs. A pi that failed after it opened is opened again
   * at the heartbeat.
   */
  async #retry(): Promise<void> {
    if (this.#erased()) {
      return;
    }
    const failed = this.#failedOpens();
    if (failed < opensMost) {
      await this.ctx.storage.setAlarm(Date.now() + backoffMs(failed));
      return;
    }
    await this.#giveUp();
  }

  /**
   * Stops waking the object for opens that keep failing, once its
   * Workspace is told the chat's turn no longer runs: until it is, the
   * alarm tells it again later, never opening pi meanwhile.
   */
  async #giveUp(): Promise<void> {
    // Inside the block, so no call opens pi meanwhile: one that comes waits,
    // and opens it after; one that came first keeps it, and its wake.
    await this.ctx.blockConcurrencyWhile(async () => {
      if (
        this.#current !== undefined ||
        this.#opened !== undefined ||
        this.#erased()
      ) {
        return;
      }
      const name = this.ctx.id.name ?? "";
      // Kept first: the next open settles the turn as the Workspace shows it.
      this.ctx.storage.kv.put(lostKey, true);
      this.ctx.storage.kv.put(runningKey, false);
      Object.assign(this.#shown, {
        running: false,
        stopped: agentErrors.create("agent.turn_lost").message,
      });
      this.#watchChanged();
      log.error("chat.gave_up", {
        chatSession: name,
        failedOpens: this.#failedOpens(),
      });
      // A fallback first: a notice that fails, or resets the object, leaves
      // an alarm that tells it again. One attempt, inside the block, with
      // no retry that could land after a later open said the turn runs.
      await this.ctx.storage.setAlarm(Date.now() + backoffMs(opensMost));
      const [workspaceId, chatId] = name.split("/");
      try {
        await workspace(
          this.env,
          workspaceIdSchema.parse(workspaceId)
        ).turnLost(chatIdSchema.parse(chatId));
      } catch (error) {
        log.error("chat.gave_up_untold", {
          chatSession: name,
          ...errorFields(error),
        });
        return;
      }
      await this.ctx.storage.deleteAlarm();
    });
  }
}
