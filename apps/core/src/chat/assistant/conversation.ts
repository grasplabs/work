import { SessionFailed } from "@earendil-works/pi-durable";
import type { Storage, Wake } from "@earendil-works/pi-durable";
import { CODEMODE_TOOL_NAME } from "@earendil-works/pi-durable/codemode";
import { openDurableObjectSqliteStorage } from "@earendil-works/pi-durable/storage/sqlite/cloudflare";
import { agentErrors } from "@grasp-os/shared/agent";
import type {
  AuditActor,
  AuditDetailValue,
  AuditEntry,
  AuditEvent,
} from "@grasp-os/shared/audit";
import { createAuditEvent, delegateActorOf } from "@grasp-os/shared/audit";
import type { ChatProvenance, ChatStop, ChatWork } from "@grasp-os/shared/chat";
import { withoutFileReferences } from "@grasp-os/shared/chat-files";
import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import type { KeptChatMake } from "@grasp-os/shared/chat-plans";
import type { ChatChannel } from "@grasp-os/shared/chat-platforms";
import type { ChatToolEvent } from "@grasp-os/shared/chat-tools";
import type { ConnectionPerson } from "@grasp-os/shared/connection-person";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { internalErrors, isExpectedError } from "@grasp-os/shared/errors";
import type { ChatRef } from "@grasp-os/shared/ids";
import { chatIdSchema, workspaceIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { ChatSubject, Subject } from "@grasp-os/shared/subject";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import { drainObjectOutbox } from "../../audit/outbox.ts";
import { memberRole } from "../../auth/identity.ts";
import type { Member } from "../../auth/identity.ts";
import { eraseChat } from "../../brain/origins.ts";
import { heldWriteRefusal } from "../../channels/stephen-rules.ts";
import type { HeldWriteRefusal } from "../../channels/stephen-rules.ts";
import migrations from "../../db/chat/migrations/migrations.js";
import { auditOutbox } from "../../db/chat/schema.ts";
import { migrateOnWake } from "../../db/migrate.ts";
import { models } from "../../models/models.ts";
import type { AdmittedSession } from "../../models/models.ts";
import { doublingMs } from "../../platform/backoff.ts";
import type { CodeRunStatus } from "../../platform/code-run-statuses.ts";
import { DeliveryMarks } from "../../platform/delivery-marks.ts";
import { allInOrder } from "../../platform/in-order.ts";
import { soulsOf } from "../../teammates/access.ts";
import { typedOf } from "../addresses.ts";
import { audienceOf } from "../audiences.ts";
import { ChatBindingRecord, sameSubject } from "../binding.ts";
import { revokeChatPermissions } from "../connections.ts";
import {
  connectedNoteOf,
  isAllowedKey,
  isAskedKey,
  isRoutineKey,
  isSecretAnswer,
  ownTurnOf,
  piTablePrefix,
  secretAnswerPrefix,
} from "../entries.ts";
import type { ChatSignIn } from "../entries.ts";
import { isBareGreeting, isBareGreetingTurn } from "../greetings.ts";
import type {
  AskKind,
  ChatHarness,
  ChatHost,
  HeldCheck,
  QueuedQuestion,
  TurnEnd,
  TurnRequest,
  TurnStop,
} from "../harness.ts";
import {
  ChatHeldCalls,
  heldOutcomes,
  maxHeldFunctionChars,
} from "../held/calls.ts";
import type {
  HeldAppCallDecision,
  HeldAppCallInput,
  HeldAppCallRow,
  HeldAppCallEnd,
  HeldOutcome,
} from "../held/calls.ts";
import { PendingWrite } from "../held/pending-write.ts";
import type { PendingWriteRow } from "../held/pending-write.ts";
import { forgettingSettledCalls } from "../held/settled-calls.ts";
import { dropHeldStarts, withdrawHeldStarts } from "../held/starts.ts";
import { heldStateOf } from "../held/steps.ts";
import type { ShownBody } from "../messages.ts";
import { privateReadEntry } from "../private-reads.ts";
import type { openViewer } from "../shown.ts";
import { soulsMadeIn } from "../souls.ts";
import { boundSubject, draftRevisionOf } from "../subjects.ts";
import {
  chatTeammate,
  helpersIn,
  reviewsIn,
  reactsIn,
  routineIn,
  routinesIn,
  soulsIn,
  takesWorkIn,
} from "../teammate.ts";
import type { ChatTeammate } from "../teammate.ts";
import { ChatTranscript, messageIdOf } from "../transcript.ts";
import type { ChatFacts, TranscriptLog } from "../transcript.ts";
import { recordTurn } from "../turn-records.ts";
import type { ChatTurn } from "../turn-records.ts";
import {
  answersAlone,
  liveTurnOf,
  memberTakingTurn,
  questionSchema,
  turnContext,
  turnQuestion,
  bothTargets,
  turnScopeOf,
  turnStopError,
  turnStopReason,
} from "../turn.ts";
import type {
  LiveTurn,
  Question,
  QueuedAs,
  TurnChat,
  TurnListed,
} from "../turn.ts";
import { onlyWritesOn } from "../updates.ts";
import type { ChatState } from "../updates.ts";
import { ChatWorkRecord } from "../work.ts";
import type { CodeRunEnd, QuestionSubject } from "./agent.ts";
import { ChatCodeRuns } from "./chat-code-runs.ts";
import type { CodeRunOpening, Rests } from "./chat-code-runs.ts";
import { codeRuntime } from "./code-mode.ts";
import {
  erasedSources,
  readableSources,
  withheldDetail,
} from "./history-access.ts";
import type { HistoryCache } from "./history-access.ts";
import type { OutsideTextNote } from "./outside-text.ts";
import type { OutsideRead } from "./run-result.ts";
import {
  agentCallEntry,
  chatAgentId,
  chatAuthority,
  chatContext,
  revokedSince,
  runRefusal,
} from "./scope.ts";
import type { AgentScope, CodeRunAdmission, CodeRunCall } from "./scope.ts";
import type { ToolCall } from "./tool-events.ts";

// A chat's agent as its object runs it (chat/session.ts composes it): its
// turns on pi-durable (chat/harness.ts), what its code runs read, the App
// writes it holds, what an erasure took, and its audit outbox. The object
// is its one host (`ChatHost`): pi's storage on the object's SQLite, pi's
// wake on its alarm, as pi's README keeps a Durable Object's, and its
// `waitUntil`. How the chat is shown and reached is the object's
// (`ConversationSurface`).
//
// What holds wherever the object stops (an eviction, a deploy, a reset,
// running out of memory):
// - A turn under way always has an alarm: one armed before pi opens, before
//   any call that can start work, after every call, and whenever pi's wake
//   changes. An early alarm, or one that fires twice, only resumes what pi
//   holds, which does nothing twice; a missing one would strand the turn.
// - A turn under way goes on as the object wakes, whatever woke it (a
//   page, a read, a channel's message): its alarm is for an object nothing
//   wakes, and for opens that failed. A chat with no turn under way stays
//   closed on a read.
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
 * kept through a restart: a run parked on its person's decision shows it
 * doesn't, and sits idle for hours, so its object wakes long before pi is
 * opened again, which a decision does.
 */
const runningKey = "running";

/**
 * Whether its last turn ended cut off as pi last showed it
 * (`ChatHost.show`), kept through a restart as `runningKey` is: the page
 * offers Continue for it before pi is opened again.
 */
const cutOffKey = "cutOff";
/** Whether what cut it off passes by itself (`TurnShown.passes`). */
const passesKey = "passes";

/** Set as its person allows or connects something while a turn runs, until that turn is over (`allowedMeanwhile`). */
const allowedMeanwhileKey = "allowedMeanwhile";

/** The ID of the sign-in by which its person connected what its last turn offered them, until the next turn (`connected`). */
const connectedKey = "connected";

/**
 * Why its last turn stopped short (`ChatHost.show`, `ChatState.stopped`),
 * kept beside `cutOffKey` through a restart so opening the chat later (a
 * routine's, say) still says why; gone when the next turn starts (`run`)
 * and with the chat (`erase`).
 */
const stoppedKey = "stopped";
const stoppedSchema = z.strictObject({
  code: z.string(),
  message: z.string(),
  details: z.strictObject({ requestId: z.string() }).optional(),
});

/** How often what waits changed (`ChatState.held`), kept so it never goes back. */
const heldKey = "held";

/**
 * The write the chat's agent last read the decision of (chat/harness.ts
 * `#heard`), with the turn that held it: its step still shows as connect
 * decided it (`heldStep`) until its person's next question starts, so its
 * card says what was decided, and why one failed, for as long as it shows.
 */
const decidedKey = "decided";

/** What the object keeps of a turn another chat of its person's asked, as `handed:<turn>` (`#handedRun`). */
const handedKeyPrefix = "handed:";
const handedSchema = z.object({ runId: z.string(), after: z.number() });
const decidedSchema = z.strictObject({
  turnId: z.string(),
  step: z.string(),
  id: z.string(),
});

/**
 * Kept once its person's object marked the chat deleted (`markDeleting`),
 * until the erase that follows takes everything.
 */
const deletingKey = "deleting";

/**
 * The audit log, and core's turn records, as the object delivers to them
 * (`DeliveryMarks`): the outbox's events and the turn records it keeps.
 */
const auditDestination = "audit";

/** Where each turn record waits to be written, by its turn's ID (`keepTurnRecord`). */
const turnRecordPrefix = "turnRecord:";

/**
 * How often a turn record is tried before it is given up, once each time
 * the outbox drains: from the alarm alone, backing off as the outbox does
 * (`auditRetryMs`, doubling to `auditRetryMostMs`), about two hours. Each
 * try of the chat's erasure counts as well, so a record that can't be
 * written never keeps a chat from being erased.
 */
const turnRecordTriesMost = 16;

/** The first pause before the outbox is tried again, doubling, and the longest. */
const auditRetryMs = 5000;
const auditRetryMostMs = 15 * 60 * 1000;

/**
 * Most an object's own storage holds (`databaseSize`) before it takes no
 * more that grows it, far below the 10 GB at which its writes fail and far
 * above any chat seen: a chat's (pi's tables, ours and its keys; files'
 * bytes are in the bucket and bounded by their own limits, so they don't
 * count), and its person's (chat/workspace.ts: their chats' rows and the search
 * index of what was said in them). One rule for both (`storageFull`).
 */
export const chatStoredBytesMax = 200 * 1024 * 1024;

/** Whether the storage `sql` belongs to holds its most ({@link chatStoredBytesMax}). */
export const storageFull = (sql: Pick<SqlStorage, "databaseSize">): boolean =>
  sql.databaseSize >= chatStoredBytesMax;

/** How many opens in a row failed, or are under way: none once one works. */
const failedOpensKey = "failedOpens";

/**
 * pi's code (chat/harness.ts), once this isolate has loaded it: with its
 * first chat's open, not as core starts, and never again. Kept as the
 * class, never as a promise of it: an isolate hosts many chats, and a
 * promise belongs to the object that made it, which then runs or holds
 * whatever another object awaits on it.
 */
let harnessClass: typeof ChatHarness | undefined;

/** pi's log open for reading only (`openViewer`), and the pages that hold it. */
interface Viewer {
  opened: ReturnType<typeof openViewer>;
  reads: number;
  /** Let go as pi opened: closed once no page holds it. */
  retired: boolean;
}

/**
 * How a chat's turn ended (`ChatSession.run`), with what its runs gathered
 * for it, for its asker (chat-code-runs.ts `gathered`): the calls its code
 * made, and what its answers rest on now.
 */
export type SessionTurnEnd = TurnEnd & {
  calls: ToolCall[];
};

/** A turn of the chat's asker as it ended. */
export interface TurnOver {
  end: SessionTurnEnd;
}

/**
 * Hears how turn `turnId` ended (`TurnOver`), or what stopped it after pi
 * had it (`ask`, `continueTurn`).
 */
export type TurnEnded = (
  turnId: string,
  end: TurnOver | { stopped: unknown }
) => void;

/**
 * How a turn goes on from the chat's last: it picks it up where it was cut
 * off (`continueTurn`), or asks its question again (`askAgain`).
 */
type GoesOn = "continue" | "again";

/** What a turn may change, and by which approval, as it was admitted. */
type TurnScope = Pick<AgentScope, "targets" | "approved">;

/** What the conversation said after a message of its transcript (`said`), up to message `through`. */
export type Said = Awaited<ReturnType<ChatTranscript["answersAfter"]>>;

/**
 * What a conversation's object adds around its agent (chat/session.ts):
 * how it is shown and reached. The conversation calls each where the
 * object's own code ran before it was taken out of the object, and in the
 * same order; none may throw unless said. An object leaves out what it has
 * nothing to do for.
 */
export interface ConversationSurface {
  /** What its followers are shown changed: they are sent it, less often what only `writes` on at a document. */
  changed: (writes?: boolean) => void;
  /** Its person's list is told where it stands now, after what was told before. */
  tellList?: () => Promise<void>;
  /** The transcript shows more, committed (`ChatHost.kept`). */
  kept?: () => void;
  /** pi's turn shown as `now`, settled or not, after the conversation kept it (`ChatHost.show`). */
  settled?: () => void;
  /** The turn's code step `step` waits on its person (`ChatHost.parked`). */
  parked?: (step: string) => void;
  /**
   * What the conversation is, as the record that holds it says now
   * (`factsOrNone`): its person, where it came through and its thread;
   * `undefined` once it holds it no more. May throw: the caller is
   * refused with why.
   */
  factsOf: (
    ref: ChatRef
  ) => Promise<Omit<ChatFacts, "privateRead"> | undefined>;
  /**
   * A settled turn's capture for the Brain (chat/harness.ts), at least
   * once: noted once by its source, whoever delivers it again. Throws to
   * be delivered again.
   */
  captured: ChatHost["captured"];
  /**
   * The object gave the turn up, as pi couldn't open for a while
   * (`#giveUp`): whoever showed it running is told it doesn't. Throws to
   * be told again.
   */
  turnLost: () => Promise<void>;
  /** The turn's messages the transcript just shows (`ChatHost.said`). */
  said?: (messages: readonly ShownBody[]) => void;
  /** Binds the files question `messageId` carried to it (`ChatHost.carried`). */
  carried?: (messageId: number, fileIds: readonly string[]) => void;
  /** A card for a file on a queued question. */
  queuedFile?: ChatHost["queuedFile"];
  /** One of the conversation's pictures whole (`ChatHost.picture`). */
  picture?: ChatHost["picture"];
  /**
   * Admits a question of `personId`'s before anything of it is kept: the
   * files it carries, or why not (throws).
   */
  admitQuestion?: (
    personId: string,
    fileIds: readonly string[]
  ) => Promise<{ id: string; type: string }[]>;
  /** A call of the conversation's code its followers are sent next. */
  toolShown?: (event: ChatToolEvent) => void;
  /**
   * Messages `ids` read otherwise now: each follower that has them is sent
   * them as they read (chat/session.ts `#flush`).
   */
  replaced?: (ids: readonly number[]) => void;
  /**
   * The turn is under way, its asker told, as it starts, before pi has its
   * question. `text` omits file references. `admitted` identifies whose
   * key pays for the turn and its title.
   */
  turnStarted?: (
    text: string,
    listed: TurnListed,
    scope: Omit<AgentScope, "runId">,
    admitted: AdmittedSession
  ) => Promise<void> | void;
  /** The surface's chores due now, from the alarm. Never rejects. */
  chores: () => Promise<void>;
  /**
   * Before the conversation's storage goes (`erase`), once its outbox is
   * delivered: what lives outside it goes. Throws to refuse the erase.
   */
  erasing: () => Promise<void>;
  /** The conversation is gone: whoever follows it is let go. */
  ended: () => void;
}

const requireActiveQuestion = (
  listed: TurnListed,
  question: Question
): void => {
  if (
    listed.make?.kind === "agent" ||
    question.mentions?.some(({ kind }) => kind === "agent") === true
  ) {
    throw agentErrors.create("agent.invalid_request");
  }
};

/**
 * A conversation that runs the platform's assistant on pi-durable
 * (chat/harness.ts), in the object that hosts it, which composes it: its
 * turns, its code runs and what they read, the App writes it holds, what
 * an erasure took, its audit outbox, and pi's life in the object. It
 * knows nothing of how the conversation is shown or reached
 * (`ConversationSurface`). Not a Durable Object itself, so nothing of it
 * is reachable over RPC but what its object declares.
 */
export class AgentConversation {
  readonly #ctx: DurableObjectState;

  readonly #env: Env;
  readonly #historyCache: HistoryCache = {};

  readonly #surface: ConversationSurface;

  readonly #db: DrizzleSqliteDODatabase;

  /** The App writes held in the chat (chat/held/calls.ts). */
  readonly #held: ChatHeldCalls;

  /** The chat's code runs and what it read (chat-code-runs.ts). */
  readonly runs: ChatCodeRuns;

  /** The write the chat waits on (chat/held/pending-write.ts). */
  readonly write: PendingWrite;

  /**
   * What the object delivers outside it, a mark a destination
   * (platform/delivery-marks.ts): its own audit's, and its surface's (the list,
   * a chat app's posts).
   */
  readonly marks: DeliveryMarks;

  /**
   * What the chat is about, its mode, its plan and what was made in it
   * (chat/binding.ts): read and changed only once its person is checked.
   */
  readonly binding: ChatBindingRecord;

  /** What the chat worked on (chat/work.ts). */
  readonly #worked: ChatWorkRecord;

  /**
   * What its followers are sent of what the chat worked on, and of its
   * provenance, read once and kept until either changes here: an answer
   * streaming in reads neither again (`workedNow`, `provenance`).
   */
  #shownWorked: ChatWork[] | undefined;
  #shownProvenance: ChatProvenance | undefined;

  /** The chat's transcript as its person reads it (chat/transcript.ts). */
  readonly transcript: ChatTranscript;

  readonly #host: ChatHost;

  /**
   * What the chat's followers are shown besides its messages, as its turn
   * and the calls of its code set it, from when the object last woke
   * (chat/updates.ts `ChatState`); whether a turn runs, was cut off and why
   * it stopped from before that too (`runningKey`, `cutOffKey`, `stoppedKey`).
   */
  readonly shown: Omit<
    ChatState,
    "worked" | "binding" | "provenance" | "waits"
  >;

  #opened: Promise<ChatHarness> | undefined;

  /** The Harness `#opened` holds, once open: the one a close drops. */
  #current: ChatHarness | undefined;

  /**
   * pi's log read for reading only (`openViewer`), while pi isn't open,
   * with how many reads hold it now: the transcript's reads go through it,
   * never through an open of pi. Let go as pi opens, which reads from then
   * on, and closed once the last read holding it ends (`#retireViewer`).
   */
  #viewer: Viewer | undefined;

  /** Settles once the last Harness dropped has closed: none opens over it. */
  #lastClosed: Promise<unknown> = Promise.resolve();

  /**
   * Settles once pi's open in its block (`#open`) ends: no viewer opens
   * beside it (`#viewer`), as the two wait on each other until the block
   * resets the object.
   */
  #inBlock: Promise<unknown> = Promise.resolve();

  /** Set as `erase` begins: the object takes nothing from then on. */
  erasing = false;

  /** The erase under way (`erase`), which another ask of it waits for. */
  #erasure: Promise<void> | undefined;

  /** The chat's turn this object takes now, while its asker waits on it (`#turn`). */
  live: LiveTurn | undefined;

  /** The ID of the turn that took the chat last (`#live`), ended or not. */
  lastTurn: string | undefined;

  /**
   * The runs the last full check of what an erasure took couldn't clear
   * (`withholdErased`); `undefined` before one in this object's life
   * (`maskedRuns`).
   */
  unchecked: ReadonlySet<string> | undefined;

  /**
   * The runs a check found resting on a source an erasure took, in this
   * object's life, from the moment it found them, before the erasure is
   * counted (`#withholdErasedNow`): an erasure is never undone.
   */
  readonly #erasedFound = new Set<string>();

  /** A full check asked for by a frame sent before any (`#flush`). */
  checking: Promise<unknown> | undefined;

  /** Whether its own tables are made in this object's life (`#migrate`). */
  #migrated = false;

  constructor(ctx: DurableObjectState, env: Env, surface: ConversationSurface) {
    this.#ctx = ctx;
    this.#env = env;
    this.#surface = surface;
    this.#db = drizzle(ctx.storage);
    this.#held = new ChatHeldCalls(this.#db, () => this.ref());
    this.write = new PendingWrite(this.#db);
    this.runs = new ChatCodeRuns(
      this.#db,
      ctx.storage,
      () => this.ref(),
      this.write,
      surface.changed
    );
    this.marks = new DeliveryMarks(ctx.storage.kv);
    this.binding = new ChatBindingRecord(this.#db, ctx.storage);
    this.#worked = new ChatWorkRecord(this.#db, ctx.storage);
    // Read from pi's own log, through the Harness that keeps it.
    this.transcript = new ChatTranscript(
      this.#db,
      ctx.storage.kv,
      async () => await Promise.resolve(this.#log)
    );
    this.shown = {
      partial: null,
      running: ctx.storage.kv.get(runningKey) === true,
      queued: [],
      waiting: null,
      reading: null,
      stopped:
        stoppedSchema.safeParse(ctx.storage.kv.get(stoppedKey)).data ?? null,
      cutOff: ctx.storage.kv.get(cutOffKey) === true,
      passes: ctx.storage.kv.get(passesKey) === true,
      held: ctx.storage.kv.get<number>(heldKey) ?? 0,
      checking: false,
    };
    this.#host = {
      kv: ctx.storage.kv,
      storage: async () =>
        forgettingSettledCalls(await this.#piStorage(), this.#ctx.storage),
      arm: (wake) => {
        this.#ctx.waitUntil(
          (async () => {
            try {
              await this.#arm(wake);
            } catch {
              // A failed alarm write resets the object; it arms again as it starts.
              this.#ctx.abort("The chat's alarm could not be set.");
            }
          })()
        );
      },
      waitUntil: (work) => {
        this.#ctx.waitUntil(work);
      },
      keepTurnRecord: (record) => {
        this.keepTurnRecord(record);
      },
      transcript: this.transcript,
      kept: () => {
        // The list first: its call is under way before the page is sent
        // what it marks read (`Workspace.markChatRead`).
        this.#surface.kept?.();
      },
      carried: (messageId, fileIds) => {
        this.#surface.carried?.(messageId, fileIds);
      },
      queuedFile: (id) => this.#surface.queuedFile?.(id),
      picture: async (fileId, maxBytes) =>
        await this.#surface.picture?.(fileId, maxBytes),
      show: (now) => {
        // Before `Object.assign`, so `keepStopped` sees whether it changed.
        if (now.stopped !== undefined) {
          this.keepStopped(now.stopped);
        }
        const writes =
          now.partial !== undefined &&
          onlyWritesOn(this.shown.partial, now.partial);
        Object.assign(this.shown, now);
        this.#surface.changed(writes);
        // Whether a turn runs is what its person's list shows too.
        if (now.running !== undefined) {
          this.#keepRunning();
          void this.#surface.tellList?.();
        }
        if (now.cutOff !== undefined) {
          this.#ctx.storage.kv.put(cutOffKey, now.cutOff);
          this.#ctx.storage.kv.put(passesKey, now.passes === true);
          void this.#surface.tellList?.();
        }
        // Settled: what it ended in is the surface's to show.
        if (now.running === false) {
          this.#surface.settled?.();
        }
      },
      parked: (step) => {
        this.#surface.parked?.(step);
      },
      heard: (held) => {
        this.heard(held);
        // It waits on its person no more, which its list shows too: told
        // once the harness cleared it, whether its card was shown or not.
        void this.#surface.tellList?.();
      },
      heldChanged: () => {
        // A parked turn may never show running again: Stop settles it, or it
        // asks the next thing at once.
        this.#keepRunning();
        this.#bump("held");
        // Whether it waits on its person is what its list shows too.
        void this.#surface.tellList?.();
      },
      said: (said) => {
        this.#surface.said?.(said);
      },
      captured: async (capture) => {
        await this.#surface.captured(capture);
      },
      // The chat's own turn: its person is the chat's, so nothing here
      // waits on the facts, as a turn set up while pi opens can't.
      own: {
        keepEvent: (event) => {
          this.keepEvent(event);
        },
        webReads: this.runs,
        openRun: (turnId, opening) => this.#openRun(turnId, opening),
        runOf: (toolCallId) => this.runs.of(toolCallId),
        endRun: async (runId, status) => await this.#endRun(runId, status),
        turnGuard: async (personId) => await this.#guardOf(personId),
        teammate: async (personId) => await this.#teammateFor(personId),
        // Only asked by a call of a turn, by when the facts are kept.
        ownedBy: async (personId) => {
          await this.ownedBy(personId);
        },
        planWritten: (callId, over) => {
          this.planWritten(callId, over);
        },
        write: this.write,
        contextWithheld: (runs) => {
          this.runs.markContextWithheld(runs);
        },
        keepHeldAnswer: (held, answered) =>
          this.#keepHeldAnswer(held, answered),
      },
    };
    // Its own tables beside pi's (db/chat/schema.ts), once it holds a
    // chat (`#factsOrNone`); none for an erased object, which keeps
    // nothing but that it is.
    if (this.transcript.facts !== undefined && !this.erased()) {
      this.#migrate();
      // No run is open as the object wakes: a restart ended each.
      this.runs.closeInterrupted();
    }
    // A turn a restart cut short goes on as the object wakes, whatever
    // woke it: a page, a read, a channel's message, its alarm.
    // Once the object that composes this one is made, so after this
    // constructor. Not while opens keep failing: the alarm tries those
    // again, later each time (`#retry`), and a call still does.
    if (this.shown.running && this.#failedOpens() === 0) {
      queueMicrotask(() => {
        try {
          this.resumeUnderWay();
        } catch (error) {
          log.error("chat.resume_failed", {
            chatSession: this.#ctx.id.name,
            ...errorFields(error),
          });
        }
      });
    }
  }

  /** pi's storage of the chat, as it keeps it in the object's SQLite. */
  async #piStorage(): Promise<Storage> {
    return await openDurableObjectSqliteStorage(this.#ctx.storage, {
      prefix: piTablePrefix,
    });
  }

  /**
   * Makes the object's own tables, once a life: only for a chat its
   * person's object holds, so a chat ID nobody made leaves nothing.
   */
  #migrate(): void {
    if (!this.#migrated) {
      migrateOnWake(this.#ctx, migrations);
      this.#migrated = true;
    }
  }

  /** The chat this object is: its workspace and ID, from its name. */
  ref(): ChatRef {
    const [workspaceId, chatId] = (this.#ctx.id.name ?? "").split("/");
    return {
      workspaceId: workspaceIdSchema.parse(workspaceId),
      chatId: chatIdSchema.parse(chatId),
    };
  }

  /**
   * The files question of `personId`'s carries, as its surface admits them
   * (`admitQuestion`): none in a conversation whose surface takes none,
   * which refuses any. Either way refused once the chat holds its most.
   */
  async #admitted(
    personId: string,
    fileIds: readonly string[]
  ): Promise<{ id: string; type: string }[]> {
    if (this.#surface.admitQuestion !== undefined) {
      return await this.#surface.admitQuestion(personId, fileIds);
    }
    this.requireRoom();
    if (fileIds.length > 0) {
      throw agentErrors.create("agent.file_not_found");
    }
    return [];
  }

  /**
   * Refuses what would grow the chat's storage once it holds its most
   * (`chatStoredBytesMax`): the chat stays as it is, readable, and its
   * person is told to start a new one.
   */
  requireRoom(): void {
    if (storageFull(this.#ctx.storage.sql)) {
      throw agentErrors.create("agent.chat_full");
    }
  }

  /**
   * Whether `personId` may change the chat's files, as its own chat in
   * Grasp: refused as no such chat otherwise, as its Workspace refuses.
   */
  async ownChat(personId: string): Promise<void> {
    await this.ownedBy(personId, "web");
  }

  /**
   * Whether the chat is `personId`'s (and came through `via`, when given):
   * refused as no such chat otherwise, as its Workspace refuses.
   */
  async ownedBy(personId: string, via?: ChatChannel): Promise<void> {
    const facts = await this.factsOrNone();
    if (
      facts === undefined ||
      facts.personId !== personId ||
      (via !== undefined && facts.via !== via)
    ) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /**
   * What `personId` asked in the turn that ended with answer `answerId`,
   * for their own Brain (`ChatTranscript.questionBefore`): skipped as
   * `deleted` for anyone else's, and for a conversation gone.
   */
  async turnForBrain(
    personId: string,
    answerId: number
  ): Promise<
    | { kind: "question"; question: string }
    | { kind: "skipped"; reason: "deleted" | "no_text" }
  > {
    const facts = await this.factsOrNone();
    return facts?.personId === personId
      ? await this.transcript.questionBefore(answerId)
      : { kind: "skipped", reason: "deleted" };
  }

  // Writes to an App held in the chat for its person (chat/held/app-calls.ts,
  // chat/held/calls.ts), each ended at its day's end by the alarm even
  // when nobody reads it again.

  /**
   * Holds a write to an App the chat's agent asked for, for `personId`,
   * whose chat it must be: the same request still waiting is the same hold.
   * Refused while its model may still have what an erasure took
   * (`#erasedUnseen`), and when an erasure found meanwhile withdrew what
   * waited: this too. From a code run (`origin`), in the same transaction
   * as the hold, refused once that run closed or, for one that builds by
   * an approval (`origin.approved`), once that approval was paused or is
   * over, as `admitFromCodeRun` refuses it.
   */
  async holdAppCall(
    personId: string,
    held: HeldAppCallInput,
    now: number,
    origin?: { runId: string; approved?: string }
  ): Promise<HeldAppCallRow> {
    const counted = await this.holdChecked(personId);
    await this.#lapseHeld(now);
    this.stillHere();
    const kept = this.#ctx.storage.transactionSync(() => {
      if (this.#erasedCounted().length !== counted) {
        throw agentErrors.create("agent.erasure_unchecked");
      }
      if (origin) {
        const { call } = this.runs.admit(origin.runId);
        if (call !== "open") {
          throw runRefusal(call);
        }
        if (
          origin.approved !== undefined &&
          this.binding.approval(origin.approved) === undefined
        ) {
          throw runRefusal("paused");
        }
      }
      const row = this.#held.hold(personId, held, now);
      this.runs.pinSources(`app:${row.id}`, this.runs.activeSources());
      return row;
    });
    // Shown to confirm at once, mid-turn too: the page reads it again.
    this.#bump("held");
    await this.armChores();
    return kept;
  }

  /**
   * Refuses holding anything for `personId` (`agent.erasure_unchecked`),
   * whose chat it must be, while its model may still have what an erasure
   * took (`#erasedUnseen`); else how many erasures the chat found so far,
   * which must be the same once the hold is kept: one found meanwhile
   * withdrew what waited, this too. Asked before a held App write is kept
   * (`holdAppCall`), and before and after a workflow start is held
   * (workflows.ts `start`).
   */
  async holdChecked(personId: string): Promise<number> {
    await this.ownedBy(personId);
    const counted = this.#erasedCounted().length;
    await this.#erasedUnseen();
    return counted;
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
    await this.ownedBy(personId, via);
    await this.#lapseHeld(now);
    // Never listed with what an erasure took (`#dropErasedCopies`).
    if (this.#held.nextLapse() !== undefined) {
      await this.#erasureChecked();
    }
    return this.#held.waiting(personId, after);
  }

  /**
   * App write `id` held for `personId` once it no longer waits, and how it
   * ended (`ChatHeldCalls.ended`), lapsed by `now` once its day ended: only
   * where the chat came through `via`, where it was shown and decided.
   */
  async heldAppCallEnded(
    personId: string,
    via: ChatChannel,
    id: string,
    now: number
  ): Promise<{ row: HeldAppCallRow; status: HeldAppCallEnd } | undefined> {
    await this.ownedBy(personId, via);
    await this.#lapseHeld(now);
    return this.#held.ended(personId, id);
  }

  /** How many App writes held for `personId` wait (`heldAppCalls`, every page). */
  heldAppCallsCount(personId: string): number {
    return this.#held.waitingCount(personId);
  }

  /**
   * Decides held App call `id` once (`ChatHeldCalls.decide`), recorded as
   * `person`'s, or as Grasp's own where it refused what they confirmed:
   * anything else answers `agent.held_call_not_found`.
   */
  async decideHeldAppCall(
    person: { userId: string; staff: boolean },
    via: ChatChannel,
    id: string,
    decision: HeldAppCallDecision,
    now: number
  ): Promise<HeldAppCallRow> {
    await this.ownedBy(person.userId, via);
    await this.#lapseHeld(now);
    // Never carried out with what an erasure took (`#dropErasedCopies`),
    // nor once its person's object no longer holds the chat.
    if (decision.confirm) {
      await this.#erasureChecked();
      await this.#stillHeld();
    }
    this.stillHere();
    const decided = this.#ctx.storage.transactionSync(() =>
      this.#held.decide(person, id, decision, (entry) => {
        this.#outboxEntry(entry);
      })
    );
    if (decided === undefined) {
      throw agentErrors.create("agent.held_call_not_found");
    }
    this.deliverAudit();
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
    outcome: Exclude<HeldOutcome, "edited" | "expired" | "unknown">
  ): Promise<void> {
    await this.ownedBy(personId);
    const { id } = z.strictObject({ id: z.uuid() }).parse({ id: held.id });
    z.string().min(1).max(maxHeldFunctionChars).parse(held.function);
    if (outcome === "confirmed" || outcome === "failed") {
      const { workspaceId, chatId } = this.ref();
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
      this.deliverAudit();
    }
    await this.note(
      `The write to an App you asked for (held ID ${id}) was decided. ${heldOutcomes[outcome]}`,
      `decided:${id}`
    );
  }

  /**
   * Ends the holds past their day at `now` (`ChatHeldCalls.lapse`), then
   * tells the agent of each: ended either way should telling it fail.
   */
  async #lapseHeld(now: number): Promise<void> {
    const lapsed = this.#ctx.storage.transactionSync(() =>
      this.#held.lapse(now, (entry) => {
        this.#outboxEntry(entry);
      })
    );
    if (lapsed.length === 0) {
      return;
    }
    this.deliverAudit();
    this.#bump("held");
    for (const { id } of lapsed) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one note each, in order
        await this.note(
          `The write to an App you asked for (held ID ${id}) waited a day without the person confirming it, so it ended and was not carried out. If they still want it, ask for it afresh.`,
          `lapsed:${id}`
        );
      } catch (error) {
        log.warn("chat.held_app_call_lapse_note_failed", errorFields(error));
      }
    }
  }

  /**
   * Keeps what the held call of write `held` answered
   * (`ChatCodeRuns.keepHeldAnswer`), shown to the chat's followers: the
   * answer's run, and what it hands on as read from outside.
   */
  #keepHeldAnswer(
    ...[held, answered]: Parameters<ChatCodeRuns["keepHeldAnswer"]>
  ): { runId: string; readFrom: OutsideRead[] } {
    const { event, ...kept } = this.runs.keepHeldAnswer(held, answered);
    this.#shownProvenance = undefined;
    this.#surface.changed();
    if (event !== undefined) {
      this.#surface.toolShown?.(event);
    }
    return kept;
  }

  /**
   * When the object must wake for its own chores: a delivery due again
   * (`marks`: the outbox, the list, a chat app's posts), a held write's
   * day over. `undefined` for none.
   */
  #choresAt(): number | undefined {
    const times = [this.marks.next(), this.#held.nextLapse()].filter(
      (at) => at !== undefined
    );
    return times.length === 0 ? undefined : Math.min(...times);
  }

  /** Sets the alarm for the chores (`#choresAt`), never later than it was. */
  async armChores(): Promise<void> {
    const at = this.#choresAt();
    if (at === undefined) {
      return;
    }
    const set = await this.#ctx.storage.getAlarm();
    if ((set === null || set > at) && !this.erased()) {
      await this.#ctx.storage.setAlarm(at);
    }
  }

  // The chat's code runs (chat-code-runs.ts): each run's lease, record
  // and calls, and what the chat and its runs read. Asked by core
  // for the chat's agent, with the person it acts for, whose chat it must
  // be: refused as no such chat otherwise.

  /**
   * The chat's agent, acting for its person, as its turns run: from what
   * the chat is, and its name. Refused for a chat it doesn't hold.
   */
  #scope(): Omit<AgentScope, "runId"> {
    const { facts } = this.transcript;
    if (facts === undefined || this.erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return {
      ...this.ref(),
      agentId: chatAgentId,
      personId: facts.personId,
      via: facts.via,
      ...(facts.thread === null ? {} : { shared: true }),
    };
  }

  /**
   * Opens a code run of the chat's turn `turnId`: its lease, and its
   * record, as `running` on this runtime; or, for a tool call whose run a
   * restart cut off, that run again, as pi resumes its script
   * (`ChatCodeRuns.open`). Its ID is random, and the only way its calls
   * reach it.
   */
  async openCodeRun(
    personId: string,
    turnId: string,
    opening: CodeRunOpening
  ): Promise<string> {
    await this.ownedBy(personId);
    return this.#openRun(turnId, opening);
  }

  /** Opens a code run of the chat's own turn (`openCodeRun`). */
  #openRun(turnId: string, opening: CodeRunOpening): string {
    return this.runs.open(turnId, opening, codeRuntime(this.#env));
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
    await this.ownedBy(personId);
    return await this.#endRun(runId, status);
  }

  /**
   * Ends a code run of the chat's own turn (`endTurnRun`). One that ended
   * revoked stops the turn that waits on the write it held
   * (`#heldRevoked`): as revoked, or as unchecked when its revocations
   * couldn't be read; that turn's end declines the write.
   */
  async #endRun(runId: string, status: CodeRunStatus): Promise<CodeRunEnd> {
    const { ended, unchecked } = await this.#endCodeRun(runId, status);
    if (ended === "revoked") {
      await this.#heldRevoked(
        runId,
        unchecked ? "unchecked" : "history_revoked"
      );
    }
    const held = this.runs.held(runId);
    return {
      status: ended,
      readFrom: ended === "revoked" ? [] : this.runs.readFrom(runId),
      ...(held === undefined ? {} : { held }),
      ...(unchecked ? { unchecked } : {}),
    };
  }

  /**
   * Has the chat wait on the call `id`, which connect held for the chat's
   * person, made by its code run `runId` (`ChatCodeRuns.keepHeld`): only
   * while that run is open and the chat waits on no other write, else why
   * not, and the call must not hand its pending reference on.
   */
  async keepHeld(
    personId: string,
    runId: string,
    id: string,
    sources: readonly string[]
  ): Promise<CodeRunAdmission["call"]> {
    await this.ownedBy(personId);
    return this.runs.keepHeld(runId, id, sources);
  }

  /**
   * Ends a code run of the chat's turn. Its lease closes first, at once
   * and whatever follows, so nothing it still does is admitted from here
   * on. A run ended before keeps the end its record holds
   * (`ChatCodeRuns.close`): ended again as a restart takes its step up
   * again, between its end and its result kept. Then revocations since it
   * opened, as its record says, are read once more, so one its code never
   * called after is still noticed, whether it ran to its end or waits on
   * a change it held, and one a restart cut that read short too: the run
   * is recorded as revoked (once), and the turn hands on nothing of it. A
   * read that fails is no revocation, and is never audited as one: the
   * run ends the same way, withheld and its held calls declined (`revoked`
   * is how a run that hands nothing on ends), never trusted unchecked,
   * and its event says it couldn't be checked (`agent.turn_unchecked`).
   */
  async #endCodeRun(
    runId: string,
    status: CodeRunStatus
  ): Promise<{ ended: CodeRunStatus; unchecked: boolean }> {
    const ended = this.runs.close(runId, status);
    const openedAt = this.runs.startedAt(runId);
    if (openedAt === undefined || ended === "revoked") {
      return { ended, unchecked: false };
    }
    const scope = this.#scope();
    const found = await this.#revokedSince(runId, openedAt);
    if (found === "open") {
      return { ended, unchecked: false };
    }
    this.#surface.changed();
    this.runs.markRevoked(runId, ended);
    this.#audited(
      agentCallEntry(
        scope,
        { method: CODEMODE_TOOL_NAME },
        found === "unchecked"
          ? { outcome: "failed", reason: "agent.turn_unchecked" }
          : { outcome: "refused", reason: "agent.run_revoked" }
      )
    );
    return { ended: "revoked", unchecked: found === "unchecked" };
  }

  /**
   * Keeps `entry`'s event in the chat's own outbox and delivers it, so it
   * is kept even while core's database is out of reach.
   */
  #audited(entry: AuditEntry): void {
    this.#ctx.storage.transactionSync(() => {
      this.#outboxEntry(entry);
    });
    this.deliverAudit();
  }

  /**
   * Whether a permission the chat's agent ran run `runId` on was revoked
   * since `openedAt`: `unchecked` when that can't be read now, which is
   * no revocation, and is logged with why.
   */
  async #revokedSince(
    runId: string,
    openedAt: number
  ): Promise<"open" | "revoked" | "unchecked"> {
    try {
      return (await revokedSince(
        this.#env,
        { ...this.ref(), agentId: this.#scope().agentId },
        openedAt
      ))
        ? "revoked"
        : "open";
    } catch (error) {
      log.error("agent.revocation_read_failed", {
        chatSession: this.#ctx.id.name,
        runId,
        ...errorFields(error),
      });
      return "unchecked";
    }
  }

  /**
   * Closes an open code run of the chat because a permission of its agent
   * was revoked after it opened (scope.ts): none of its calls or
   * writes is admitted from then on. `false` when it was closed already.
   */
  async revokeCodeRun(personId: string, runId: string): Promise<boolean> {
    await this.ownedBy(personId);
    return this.runs.revoke(runId);
  }

  /**
   * Stops the turn that waits on the write run `runId`'s step held, as a
   * permission it rests on was revoked, or that couldn't be checked
   * (`ChatHarness.revoked`, for `reason`): its end declines the write.
   */
  async #heldRevoked(runId: string, reason: TurnStop): Promise<void> {
    const { callId } = this.runs.codeRunOf(runId);
    if (callId === null || this.write.get()?.step !== callId) {
      return;
    }
    try {
      await this.work((harness) => {
        harness.revoked(callId, reason);
      });
    } catch (error) {
      log.warn("chat.held_decline_failed", {
        chatSession: this.#ctx.id.name,
        ...errorFields(error),
      });
    }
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
    await this.ownedBy(personId);
    const event = this.runs.recordToolCall(runId, call);
    if (event !== undefined) {
      this.#surface.toolShown?.(event);
    }
  }

  /**
   * Whether a code run of the chat may have a write admitted now, without
   * counting a call: `open` with when it opened, or why not; `paused` for
   * one that builds by `approval`, once that covers nothing more. The check
   * a write makes as it commits, after its call was let in.
   */
  async admitFromCodeRun(
    personId: string,
    runId: string,
    approval?: string
  ): Promise<CodeRunAdmission | { call: "paused" }> {
    await this.ownedBy(personId);
    const admission = this.runs.admit(runId);
    if (admission.call !== "open") {
      return admission;
    }
    if (
      approval !== undefined &&
      this.binding.approval(approval) === undefined
    ) {
      return { call: "paused" };
    }
    return { ...admission, sources: this.runs.activeSources() };
  }

  /**
   * Counts an API call of a code run of the chat: `open` while it has
   * calls left (with when it opened), or why not, once it is spent or
   * ended, or for a run this object doesn't know (one from before a
   * restart). A call after a run closed is logged once per run.
   */
  async callFromCodeRun(personId: string, runId: string): Promise<CodeRunCall> {
    await this.ownedBy(personId);
    return this.runs.call(runId);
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
    await this.ownedBy(personId);
    const { call } = this.runs.admit(runId);
    if (call === "open") {
      this.runs.recordSources(runId, ids, runReads);
      this.#shownProvenance = undefined;
      // What its answers may hold changed: its followers are sent it.
      this.#surface.changed();
    }
    return call;
  }

  /**
   * Records with the run alone what an API call of it read (an App's
   * answer or files, what it read of the Brain), before the call hands it
   * over: never the chat's provenance. The same refusal once the run
   * isn't open.
   */
  async recordRunReads(
    personId: string,
    runId: string,
    ids: readonly string[]
  ): Promise<CodeRunAdmission["call"]> {
    await this.ownedBy(personId);
    const { call } = this.runs.admit(runId);
    if (call === "open") {
      this.runs.recordRunReads(runId, ids);
    }
    return call;
  }

  /**
   * What `personId`'s chat's words rest on, as it hands them to another chat of
   * theirs (chat/ask-soul.ts).
   */
  async restsOn(personId: string): Promise<Rests> {
    await this.ownedBy(personId);
    return this.#restsOn();
  }

  #restsOn(of?: "everything"): Rests {
    return {
      ...this.runs.restsOn(of),
      private: this.transcript.facts?.privateRead === true,
    };
  }

  /**
   * Keeps with run `runId`, before it hands over another chat's words, what
   * those rest on: the same refusal once the run isn't open.
   */
  async takeOver(
    personId: string,
    runId: string,
    rests: Rests
  ): Promise<CodeRunAdmission["call"]> {
    await this.ownedBy(personId);
    if (rests.private) {
      await this.markPrivateRead(privateReadEntry(this.#scope(), "soul"));
    }
    const { call } = this.runs.admit(runId);
    if (call === "open") {
      this.runs.takeOver(runId, rests);
      this.#shownProvenance = undefined;
      this.#surface.changed();
    }
    return call;
  }

  /**
   * The Souls of `chat`'s person, whom a turn there may ask for a part of its
   * work (chat/ask-soul.ts).
   */
  async #soulsFor(chat: TurnChat) {
    return chat.via === "web" && answersAlone(chat)
      ? await soulsOf(this.#env, chat.personId, [])
      : [];
  }

  /**
   * `question` as turn `turnId` asks it: where another chat of `personId`'s
   * asks it, once what it rests on is taken over (`#handedRun`), before
   * anything of the turn is prepared.
   */
  async #takeHanded(
    personId: string,
    turnId: string,
    { rests, ...question }: z.output<typeof questionSchema>
  ) {
    return rests === undefined
      ? question
      : {
          ...question,
          handed: await this.#handedRun(personId, turnId, question.text, rests),
        };
  }

  /**
   * The run that took over what the task of turn `turnId` rests on, which the
   * task is told by, and withheld with: the same one however often it is
   * asked.
   */
  async #handedRun(
    personId: string,
    turnId: string,
    task: string,
    rests: Rests
  ): Promise<string> {
    const kept = this.#handedTo(turnId);
    if (kept !== undefined) {
      return kept.runId;
    }
    const after = await this.transcript.lastId();
    const runId = this.#openRun(turnId, {
      toolCallId: `handed_${turnId}`,
      sourceHash: await sha256Hex(task),
      sourceChars: task.length,
    });
    const call = await this.takeOver(personId, runId, rests);
    const { status } = await this.#endRun(runId, "completed");
    if (call !== "open" || status !== "completed") {
      throw agentErrors.create("agent.history_revoked");
    }
    this.#ctx.storage.kv.put(`${handedKeyPrefix}${turnId}`, { runId, after });
    return runId;
  }

  /** What is kept of asked turn `turnId`: its task's run, and the message it came after. */
  #handedTo(turnId: string): z.infer<typeof handedSchema> | undefined {
    return handedSchema.safeParse(
      this.#ctx.storage.kv.get(`${handedKeyPrefix}${turnId}`)
    ).data;
  }

  /**
   * How turn `turnId` stands, for the chat of `personId`'s that asked it
   * (chat/ask-soul.ts): `works` until it ended, whatever it waits on; then
   * its last words, empty for none, whether it was cut off before it was
   * done, why, where core knows, and whether by what passes by itself; what
   * they rest on, and what the turn cost, in US dollars.
   */
  async answerTo(
    personId: string,
    turnId: string
  ): Promise<
    | "works"
    | {
        text: string;
        cut: boolean;
        why: string | null;
        passes: boolean;
        rests: Rests;
        usd: number;
      }
  > {
    await this.ownedBy(personId);
    const active = await this.activeTurn();
    const waits = await this.work(
      async (harness) => await harness.answeredFirst(turnId)
    );
    if (
      (!waits && (active === turnId || this.live?.id === turnId)) ||
      // Ended, and not all of it shown yet.
      (active === undefined && this.live === undefined && this.shown.running)
    ) {
      return "works";
    }
    const { answers } = await this.said(
      this.#handedTo(turnId)?.after,
      undefined,
      true
    );
    // What the person said there as it worked is part of the turn, and what
    // it said last is its answer.
    const from = answers.findIndex(
      ({ key }) => ownTurnOf(key ?? undefined) === turnId
    );
    const next = answers.findIndex(
      ({ queued }, at) => at > from && queued !== true
    );
    const end = next === -1 ? answers.length : next;
    const answer = from === -1 ? undefined : answers[end - 1];
    // As pi has it: what the chat shows of it comes a moment later.
    const { cutOff, passes, ended } = await this.work(async (harness) => ({
      cutOff: await harness.cutOff(),
      passes: await harness.passes(),
      ended: (await harness.askedEnd(turnId)) ?? { why: null, usd: 0 },
    }));
    const last = answer !== undefined && end === answers.length;
    return {
      text: answer?.text ?? "",
      cut: ended.why !== null || (cutOff && last),
      why: ended.why,
      passes: cutOff && last && passes,
      rests: this.#restsOn("everything"),
      usd: ended.usd,
    };
  }

  /** Has the call that waits for ask `id` look at how it stands, if one still does. */
  async soulAnswered(personId: string, id: string): Promise<void> {
    await this.ownedBy(personId);
    await this.work(async (harness) => {
      await harness.soulAnswered(id);
    });
  }

  /**
   * Keeps what a connection read of a code run of a chat platform's chat
   * returned (`values`), that the chat's later writes are traced to, and
   * whether it read `mail`, which the card of a write the turn holds after
   * warns of (`ChatCodeRuns.heldNow`). Why
   * not, and nothing kept, once the run has ended or a revocation closed
   * it, and while what an erasure found took is not yet kept from the
   * model (`revoked`):
   * a read that may echo it, as a run still under way may, is never kept
   * after the trace was dropped for it (`#dropErasedCopies`).
   */
  async keepRead(
    personId: string,
    runId: string,
    values: readonly string[],
    mail: boolean
  ): Promise<CodeRunAdmission["call"]> {
    await this.ownedBy(personId);
    const { call } = this.runs.admit(runId);
    if (call !== "open") {
      return call;
    }
    if (this.#erasedUnwithheld()) {
      return "revoked";
    }
    this.runs.keepRead(runId, values, mail);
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
    await this.ownedBy(personId);
    const { call } = this.runs.admit(runId);
    if (call !== "open") {
      return call;
    }
    return this.runs.noteOutsideText(runId, told) ? call : "ended";
  }

  /**
   * The turn and code step of the chat's code run `runId`, from the run's
   * own record, for a write of `subject`'s draft the run makes: what the
   * draft's checkpoint names, never what the run's code says. The run's
   * turn's work before the write lands (chat/work.ts `settingOut`), so its
   * check checks it, and listed when it isn't yet, so no write lands as
   * the chat's that its work doesn't list; moved to the latest, what its
   * pages see, once it lands (`draftWritten`).
   * Only while the run is open, as its write is admitted only then: a run
   * its stopped turn left never moves a subject off a later turn that
   * wrote it. Without `subject`, for the draft of what no chat lists as
   * its work (a client connector's), no subject is recorded. Nulls for a run
   * that isn't there.
   */
  async codeRunOf(
    personId: string,
    runId: string,
    subject?: ChatSubject
  ): Promise<{ turnId: string | null; callId: string | null }> {
    await this.ownedBy(personId);
    const run = this.runs.codeRunOf(runId);
    if (this.runs.admit(runId).call !== "open") {
      return run;
    }
    if (subject !== undefined && this.#worked.settingOut(subject, run)) {
      this.#shownWorked = undefined;
      this.#surface.changed();
    }
    return run;
  }

  /**
   * Keeps `subject`, called `name`, which Build it just made from the
   * chat's plan `callId` (chat/rpc.ts), in one step: as made, so no build
   * of that plan makes it again and the chat may change it; as the chat's
   * work, which its page lists at once; and, in a chat started to make one
   * of its kind (`makes`) that is about nothing yet, as what the chat is
   * about from now on. Any other chat stays about what it was.
   */
  async partMade(
    personId: string,
    subject: ChatSubject,
    { name, callId, makes }: { name: string; callId: string; makes: boolean }
  ): Promise<void> {
    await this.ownedBy(personId);
    this.stillHere();
    this.#ctx.storage.transactionSync(() => {
      this.binding.partMade(subject, name);
      this.#worked.keep(subject, { turnId: null, callId });
      if (makes) {
        this.binding.settle(subject);
      }
    });
    this.#shownWorked = undefined;
    this.#surface.changed();
    void this.#surface.tellList?.();
  }

  /** Keeps `subject` as made by the chat's agent itself (targets.ts). */
  async agentMade(personId: string, subject: Subject): Promise<void> {
    await this.ownedBy(personId);
    this.stillHere();
    this.binding.agentMade(subject);
  }

  /** Whether the chat's agent made `subject` itself (`agentMade`). */
  async madeByAgent(personId: string, subject: Subject): Promise<boolean> {
    await this.ownedBy(personId);
    return this.binding.madeByAgent(subject);
  }

  /** Whether approval `approval` still covers what its build changes (`ChatBindingRecord.approval`). */
  async approvalStands(personId: string, approval: string): Promise<boolean> {
    await this.ownedBy(personId);
    return this.binding.approval(approval) !== undefined;
  }

  /**
   * The revision of App `appId`'s draft the next write of the build of
   * `approval` goes over, with the turns whose writes are its own
   * (`ChatBindingRecord.nextWrite`); none once it may write no more.
   */
  async approvedNext(
    personId: string,
    approval: string,
    appId: string
  ): Promise<{ over: number; turns: string[] } | undefined> {
    await this.ownedBy(personId);
    return this.binding.nextWrite(approval, appId);
  }

  /** The build of `approval` took App `appId`'s draft from `over` to `revision`. */
  async approvedWrote(
    personId: string,
    approval: string,
    appId: string,
    written: { over: number; revision: number }
  ): Promise<void> {
    await this.ownedBy(personId);
    this.binding.buildWrote(approval, appId, written);
  }

  /** Someone else changed App `appId`'s draft under the build of `approval` (`ChatBindingRecord.pause`). */
  async pauseApproved(
    personId: string,
    approval: string,
    appId: string,
    now: number,
    changed: readonly string[]
  ): Promise<void> {
    await this.ownedBy(personId);
    this.binding.pause(approval, appId, now, changed);
    this.#surface.changed();
    void this.#surface.tellList?.();
  }

  /**
   * The chat's agent showed its person a plan of a change to the chat's
   * App, in call `callId` of the turn whose plan is over revision `over`
   * of its draft: what they approve from now on.
   */
  planWritten(callId: string, over: number): void {
    const about = this.binding.about();
    if (about?.kind === "app") {
      this.binding.planWritten(callId, about.id, over);
      this.#surface.changed();
    }
  }

  /** What the chat's turn `turnId` worked on (builds.ts `turnCheck`). */
  async turnWorked(personId: string, turnId: string): Promise<ChatSubject[]> {
    await this.ownedBy(personId);
    return this.#worked.ofTurn(turnId);
  }

  /**
   * Whether `personId` may still read every source pinned when `release`
   * was held (live revocation & erasure check on confirm). Returns false
   * if the chat or hold boundary is missing or any source is no longer
   * readable.
   */
  async holdReadable(personId: string, release: string): Promise<boolean> {
    await this.ownedBy(personId);
    const sources = this.runs.sourcesFor(release);
    if (sources === null) {
      return false;
    }
    if (sources.length === 0) {
      return true;
    }
    const { readable } = await readableSources(
      this.#env,
      this.#scope(),
      sources
    );
    return sources.every((source) => readable.has(source));
  }

  /** A workflow run keeps these same pins: active sources for an interactive
   * hold/offer, or all read sources including withheld runs for direct
   * unconfirmed starts. Deleting the chat takes the evidence with it and
   * refuses the start. */
  async heldSourcesOf(
    boundary?:
      | { hold: string }
      | { release: string }
      | { heldAppCallId: string }
  ): Promise<string[] | null> {
    if ((await this.factsOrNone()) === undefined) {
      return null;
    }
    if (boundary && "heldAppCallId" in boundary) {
      return this.runs.sourcesFor(`app:${boundary.heldAppCallId}`);
    }
    if (boundary && "release" in boundary) {
      return this.runs.sourcesFor(`workflow:${boundary.release}`);
    }
    if (boundary) {
      const sources = this.runs.activeSources();
      this.runs.pinSources(`workflow:${boundary.hold}`, sources);
      return sources;
    }
    return this.runs.heldSources();
  }

  /**
   * What the chat's turn may send now, asked before every model request:
   * the runs whose results it withholds (`#withheldRuns`), everything the
   * chat has read from, for the gateway's rules, and why it may not go on,
   * when its person may no longer act.
   */
  async turnGuard(personId: string): Promise<TurnGuard> {
    await this.ownedBy(personId);
    return await this.#guardOf(personId);
  }

  /**
   * The check of the chat's own turn for its person (`turnGuard`): whether
   * they are a member and what the runs read that they may, read at once.
   */
  async #guardOf(personId: string): Promise<TurnGuard> {
    const rows = this.runs.runSourceRows();
    const readable = this.#readableOf(rows);
    const active = await this.#checked(
      "chat.person_unchecked",
      async () => await memberRole(this.#env, personId)
    );
    // A person no longer a member reads nothing: every run that read
    // anything goes unsent, unchecked, and the turn stops for them
    // (`person_inactive`), which withholds nothing for good.
    if (active === undefined) {
      return {
        withheld: [...new Set(rows.map(({ runId }) => runId))],
        sources: this.runs.sources(),
        stop: "person_inactive",
      };
    }
    return {
      withheld: [...(await this.#withheldRuns(rows, await readable))],
      sources: this.runs.sources(),
    };
  }

  /**
   * What `read` answers, a check of the turn's: one that can't be read now
   * is no answer, and is never taken for a "no". Logged with why as
   * `event`, and refused as unchecked (`agent.turn_unchecked`), so the
   * turn stops as that, using nothing it couldn't check.
   */
  async #checked<T>(event: string, read: () => Promise<T>): Promise<T> {
    try {
      return await read();
    } catch (error) {
      log.error(event, {
        chatSession: this.#ctx.id.name,
        ...errorFields(error),
      });
      throw agentErrors.create("agent.turn_unchecked");
    }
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
    await this.ownedBy(personId);
    return heldWriteRefusal(input, inputs, {
      said: await this.transcript.said(),
      read: this.runs.trace(),
      senders,
    });
  }

  /**
   * Of `addresses`, the web addresses of a call of the chat, those its
   * person typed in it (`ChatTranscript.typedAddresses`), as connect is
   * told them (chat/addresses.ts).
   */
  async typedAddresses(
    personId: string,
    addresses: readonly string[]
  ): Promise<string[]> {
    await this.ownedBy(personId);
    return typedOf(await this.transcript.typedAddresses(), addresses);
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
   * nothing. `found` is what was read of `rows` (`#readableOf`).
   */
  async #withheldRuns(
    rows: ReturnType<ChatCodeRuns["runSourceRows"]>,
    found:
      | { value: Awaited<ReturnType<typeof readableSources>> }
      | { error: unknown }
  ): Promise<Set<string>> {
    if (rows.length === 0) {
      return new Set();
    }
    const scope = this.#scope();
    if ("error" in found) {
      log.error("agent.history_check_failed", {
        chatSession: this.#ctx.id.name,
        ...errorFields(found.error),
      });
      throw agentErrors.create("agent.history_unchecked");
    }
    const checked = [...new Set(rows.map(({ sourceId }) => sourceId))];
    const { readable, audience } = found.value;
    const unreadable = checked.filter((source) => !readable.has(source));
    const back = rows.flatMap(({ runId, sourceId, withheldAt }) =>
      withheldAt !== null && readable.has(sourceId)
        ? [{ runId, sourceId, withheldAt }]
        : []
    );
    const actor = delegateActorOf(chatAuthority(scope), scope.via);
    const audited = this.runs.markWithheld(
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
      this.deliverAudit();
    }
    // Whatever is unreadable now, newly or not (narrowed first, erased
    // since; a check that failed before): if erased, what the chat shows
    // of it is withheld too. A repeat withholds nothing more, and nothing
    // is asked of the Brain for a chat whose unreadable sources hold none
    // of its pins.
    if (unreadable.length > 0) {
      await this.withholdErased(unreadable);
    }
    const withheld = new Set(unreadable);
    return new Set(
      rows.flatMap(({ runId, sourceId }) =>
        withheld.has(sourceId) ? [runId] : []
      )
    );
  }

  /** What of the sources `rows` read the agent may read now, or why it couldn't be read. */
  async #readableOf(rows: ReturnType<ChatCodeRuns["runSourceRows"]>) {
    try {
      const sources = [...new Set(rows.map(({ sourceId }) => sourceId))];
      return {
        value: await readableSources(
          this.#env,
          this.#scope(),
          sources,
          this.#historyCache
        ),
      };
    } catch (error) {
      return { error };
    }
  }

  /**
   * Finds each run resting on what an erasure took for good
   * (history-access.ts `erasedSources`), of `sources` (all the chat's runs
   * read when none are given), whose result the chat shows from then on by
   * the line the model gets in its place (`shownWithheld`), so no read of
   * it holds it again (GRA-1807). A run only no longer readable keeps what
   * it showed: its person saw it while they could. Answers the runs the
   * chat may not show as checked: none once found; every run that read
   * anything when the Brain can't be asked, shown withheld in every frame
   * (`maskedRuns`) and sent as they read once a later check clears them
   * (`ConversationSurface.replaced`). Asked
   * again each time: an erasure is never undone, so a repeat finds nothing
   * more. pi's own entries keep the originals at rest, which the model's
   * context no longer holds (chat-agent.ts `withhold`).
   */
  async withholdErased(
    sources?: readonly string[]
  ): Promise<ReadonlySet<string>> {
    const unchecked = await this.#withholdErasedNow(sources);
    // What its followers were sent withheld: none before the first check
    // in this object's life, as no stored message goes before it (`#flush`).
    const sent = this.unchecked ?? new Set<string>();
    // What every frame of the chat shows withheld from now on (`maskedRuns`):
    // a full check sets it; one of a few sources only ever adds to it.
    if (sources === undefined) {
      this.unchecked = unchecked;
    } else if (unchecked.size > 0) {
      this.unchecked = new Set([...this.maskedRuns(), ...unchecked]);
    }
    // Results its followers were shown withheld, readable again: sent as
    // they read. The check cleared: what waits, which a failed check keeps
    // from being listed (`#erasureChecked`), is read again at once.
    const freed = [...sent].filter((run) => !this.maskedRuns().has(run));
    if (freed.length > 0) {
      this.#surface.replaced?.(await this.transcript.resultsOf(freed));
      this.#bump("held");
    }
    return unchecked;
  }

  /**
   * The runs whose results the chat shows withheld (chat/transcript.ts
   * `withheldCopy`): those resting on a source an erasure took, counted
   * (`#erasedCounted`) or found and about to be (`#erasedFound`), and
   * those no check cleared yet (`maskedRuns`).
   */
  shownWithheld(): ReadonlySet<string> {
    return new Set([
      ...this.maskedRuns(),
      ...this.erasedRuns(),
      ...this.#erasedFound,
    ]);
  }

  /** The runs resting on a source an erasure took, as counted (`#erasedCounted`). */
  erasedRuns(): ReadonlySet<string> {
    const erased = new Set(this.#erasedCounted());
    return new Set(
      this.runs
        .runSourceRows()
        .flatMap(({ runId, sourceId }) => (erased.has(sourceId) ? [runId] : []))
    );
  }

  /**
   * The runs whose stored results every frame of the chat shows withheld
   * (`withheldCopy`), as the last check of what an erasure took left them
   * (`withholdErased`): all that read anything until one is made in this
   * object's life, so a frame sent before any check, as after a restart,
   * shows none unchecked.
   */
  maskedRuns(): ReadonlySet<string> {
    return (
      this.unchecked ??
      new Set(this.runs.runSourceRows().map(({ runId }) => runId))
    );
  }

  /** `withholdErased`, without what it keeps of the runs no check cleared. */
  async #withholdErasedNow(
    sources?: readonly string[]
  ): Promise<ReadonlySet<string>> {
    const rows = this.runs.runSourceRows();
    const scope = this.#scope();
    let erased: Set<string>;
    try {
      erased = await erasedSources(
        this.#env,
        scope.personId,
        sources ?? [...new Set(rows.map(({ sourceId }) => sourceId))]
      );
    } catch (error) {
      log.warn("agent.erased_check_failed", {
        chatSession: this.#ctx.id.name,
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
    if (runs.length > 0 && !this.erased()) {
      // The results newly withheld (`shownWithheld`) read first, then the
      // erasure counted and its followers sent them, with no await between:
      // a restart or a failed read before leaves it uncounted, so the next
      // check finds it again and no page keeps the original.
      // Shown withheld from now on, before anything is awaited: no page
      // rendered meanwhile shows them (`shownWithheld`).
      for (const run of runs) {
        this.#erasedFound.add(run);
      }
      const counted = new Set(this.#erasedCounted());
      const fresh = new Set([...erased].filter((id) => !counted.has(id)));
      const freshRuns = [
        ...new Set(
          rows.flatMap(({ runId, sourceId }) =>
            fresh.has(sourceId) ? [runId] : []
          )
        ),
      ];
      const withheldNow =
        freshRuns.length === 0
          ? []
          : await this.transcript.resultsOf(freshRuns);
      // Withdrawn before the erasure is counted, in one batch: one that
      // fails leaves it uncounted, its runs shown withheld as unchecked,
      // as when the Brain can't say, so the next check withdraws them.
      // Only for an erasure still uncounted now, after the read above: a
      // check that counted it meanwhile withdrew what was held then, and a
      // start held since was held with its model kept from it.
      const countedNow = this.#erasedCounted();
      const uncounted = [...erased].some((id) => !countedNow.includes(id));
      let startsWithdrawn: string[] = [];
      try {
        startsWithdrawn = uncounted
          ? await withdrawHeldStarts(this.#env, this.ref())
          : [];
      } catch (error) {
        log.warn("agent.held_starts_unwithdrawn", {
          chatSession: this.#ctx.id.name,
          ...errorFields(error),
        });
        return new Set(rows.map(({ runId }) => runId));
      }
      if (this.erased()) {
        return new Set();
      }
      this.#dropErasedCopies([...erased], startsWithdrawn);
      // What its answers rest on changed: its followers read it again, and
      // are sent each result now withheld, which a page keeps in place of
      // the one it had (`ChatUpdate.replaced`).
      if (withheldNow.length > 0) {
        this.#surface.replaced?.(withheldNow);
        this.#surface.changed();
      }
    }
    return new Set();
  }

  /**
   * Refuses (`agent.erasure_unchecked`) unless what the chat read was just
   * checked against what an erasure took, and what it keeps of that
   * withheld or dropped (`withholdErased`): before a held App write it
   * keeps, which may quote it, is listed or carried out. Asked again once
   * the Brain answers.
   */
  async #erasureChecked(): Promise<void> {
    const unchecked = await this.withholdErased();
    if (unchecked.size > 0) {
      throw agentErrors.create("agent.erasure_unchecked");
    }
  }

  /**
   * `#erasureChecked` for `personId`'s chat: before one of its held
   * workflow starts is listed or started (chat/held/starts.ts
   * `confirmHeldStart`), which the check withdraws if anything it read
   * is gone, as it withdraws its held App writes.
   */
  async erasureChecked(personId: string): Promise<void> {
    await this.ownedBy(personId);
    await this.#erasureChecked();
  }

  /**
   * Refuses (`agent.erasure_unchecked`) holding a write while the chat's
   * model may still have what an erasure took, or while that can't be
   * asked: a run resting on an erased source that `withhold()` has not yet
   * committed as withheld (`contextWithheld`), whose result the request may
   * quote. Held after the next turn commits `withhold()`, as the model no
   * longer has it. A write held before the erasure is withdrawn once it is
   * found (`#dropErasedCopies`).
   */
  async #erasedUnseen(): Promise<void> {
    const withheld = this.runs.contextWithheld();
    const unmarked = [
      ...new Set(
        this.runs
          .runSourceRows()
          .flatMap(({ runId, sourceId }) =>
            withheld.has(runId) ? [] : [sourceId]
          )
      ),
    ];
    let erased: Set<string>;
    try {
      erased = await erasedSources(this.#env, this.#scope().personId, unmarked);
    } catch (error) {
      log.warn("agent.erased_check_failed", {
        chatSession: this.#ctx.id.name,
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
      erasedSourcesSchema.safeParse(this.#ctx.storage.kv.get(erasedSourcesKey))
        .data ?? []
    );
  }

  /**
   * Whether the chat's model may still have what an erasure found since
   * took: a run's read of a source counted erased (`#erasedCounted`) that
   * `withhold()` has not yet committed as withheld (`contextWithheld`).
   */
  #erasedUnwithheld(): boolean {
    const erased = new Set(this.#erasedCounted());
    const withheld = this.runs.contextWithheld();
    return (
      erased.size > 0 &&
      this.runs
        .runSourceRows()
        .some(
          ({ runId, sourceId }) => !withheld.has(runId) && erased.has(sourceId)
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
   *   erased, and a request blanked is not the one they were shown. Its
   *   held workflow starts were withdrawn just before (`startsWithdrawn`,
   *   chat/held/starts.ts `withdrawHeldStarts`), and its agent is told of
   *   those too;
   * - the write to a connection the chat waits on, checked as any yes to
   *   it is (`heldChecked`): ended once the turn that holds it must
   *   withhold a run the erasure took that its context doesn't withhold
   *   yet, the turn stopped as revoked; left waiting when its context
   *   withheld each already, as nothing the write rests on was.
   */
  #dropErasedCopies(
    erased: readonly string[],
    startsWithdrawn: readonly string[]
  ): void {
    const withdrawn = this.#ctx.storage.transactionSync(() => {
      const kept = this.#erasedCounted();
      const fresh = erased.filter((source) => !kept.includes(source));
      if (fresh.length === 0) {
        return null;
      }
      this.#ctx.storage.kv.put(erasedSourcesKey, [...kept, ...fresh]);
      this.runs.dropTrace();
      return this.#held.withdraw((entry) => {
        this.#outboxEntry(entry);
      });
    });
    const held = this.write.get();
    if (withdrawn !== null && held !== undefined) {
      this.#ctx.waitUntil(
        (async () => {
          try {
            await this.heldChecked(this.#scope().personId, held.id);
          } catch {
            // What it refuses, it declined or left for the next check.
          }
        })()
      );
    }
    const appWrites = withdrawn ?? [];
    if (appWrites.length === 0 && startsWithdrawn.length === 0) {
      return;
    }
    this.deliverAudit();
    this.#bump("held");
    // Told after: a check before a turn's model request comes here too,
    // and the turn waits on it then.
    this.#ctx.waitUntil(this.#noteWithdrawn(appWrites, startsWithdrawn));
  }

  /**
   * Tells the chat's agent each held App write `withdrawn` and held
   * workflow start `startsWithdrawn` names was withdrawn, by its ID alone:
   * nothing it named may quote what was erased. Each once, by its ID,
   * however often it is told.
   */
  async #noteWithdrawn(
    withdrawn: readonly string[],
    startsWithdrawn: readonly string[]
  ): Promise<void> {
    const held = [
      ...withdrawn.map((id) => ({ id, what: "write to an App" })),
      ...startsWithdrawn.map((id) => ({ id, what: "workflow start" })),
    ];
    for (const { id, what } of held) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one note each, in order
        await this.note(
          `The ${what} you asked for (held ID ${id}) was withdrawn before the person decided it: this chat can no longer read something it may have come from, so it was not carried out. Tell them, and if they still want it, ask for it afresh.`,
          `withdrawn:${id}`
        );
      } catch (error) {
        // Withdrawn either way: the agent finds it no longer waits.
        log.warn("chat.held_app_call_withdraw_note_failed", errorFields(error));
      }
    }
  }

  // Whether the chat handed over something only its person may read
  // (chat/private-reads.ts): for good once set, kept with what the chat is. A
  // chat its object doesn't have answers `undefined`, and whatever asked
  // is refused.

  /** Whether this object holds its chat, which its turns work in (work-contexts.ts). */
  async holdsChat(): Promise<boolean> {
    return (await this.factsOrNone()) !== undefined;
  }

  /** Whether the chat handed over something only its person may read. */
  async isPrivateRead(): Promise<boolean | undefined> {
    const facts = await this.factsOrNone();
    return facts?.privateRead;
  }

  /**
   * Whether the chat handed over something only its person may read, or
   * what someone else may have written (`ChatCodeRuns.readUntrusted`): what
   * its agent then writes where others read waits for its person
   * (chat/private-reads.ts `mustConfirmForOthers`).
   */
  async mustConfirmForOthers(): Promise<boolean | undefined> {
    const facts = await this.factsOrNone();
    return facts === undefined
      ? undefined
      : facts.privateRead || this.runs.readUntrusted();
  }

  /**
   * Marks the chat, for good, as having handed over something only its
   * person may read, with `entry` in the outbox in the same write the
   * first time: `true` then, `false` when marked already.
   */
  async markPrivateRead(entry: AuditEntry): Promise<boolean | undefined> {
    const facts = await this.factsOrNone();
    if (facts === undefined) {
      return undefined;
    }
    if (facts.privateRead) {
      return false;
    }
    this.#ctx.storage.transactionSync(() => {
      this.#outboxEntry(entry);
      this.transcript.setFacts({ privateRead: true });
    });
    this.deliverAudit();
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
    if ((await this.#surface.factsOf(this.ref())) === undefined) {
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
  async factsOrNone(): Promise<ChatFacts | undefined> {
    if (this.erased()) {
      return undefined;
    }
    const { transcript } = this;
    if (transcript.facts === undefined) {
      const held = await this.#surface.factsOf(this.ref());
      if (held === undefined || this.erased()) {
        return undefined;
      }
      this.#migrate();
      // Skipped as the object woke (the constructor): facts unread then.
      this.runs.closeInterrupted();
      transcript.keepFacts({ ...held, privateRead: false });
    }
    return transcript.facts;
  }

  /** Stores an event of the chat by `by` in its outbox, in the caller's transaction. */
  outbox(
    by: AuditActor,
    action:
      | "chat.file_attached"
      | "chat.file_removed"
      | "chat.answer_rated"
      | "chat.plan_approved",
    detail: Record<string, AuditDetailValue>
  ): void {
    const { workspaceId, chatId } = this.ref();
    this.#outboxEntry({
      actor: by,
      action,
      target: { type: "chat", id: chatId },
      detail: { workspace: workspaceId, ...detail },
    });
  }

  /**
   * Stores `event` in the conversation's outbox once by its ID, however
   * often it is kept (an event whose ID its source gives it), and delivers
   * it.
   */
  keepEvent(event: AuditEvent): void {
    this.#db
      .insert(auditOutbox)
      .values({
        id: event.id,
        event: JSON.stringify(event),
        createdAt: new Date(),
      })
      .onConflictDoNothing({ target: auditOutbox.id })
      .run();
    this.deliverAudit();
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
   * Keeps `record`, a settled turn's (chat/turn-records.ts), in the object's
   * own storage until core's database has it: written with the outbox's
   * events (`deliverAudit`), and again from the alarm while that database
   * is out of reach. A record already kept stays as it was; an erased
   * chat keeps none.
   */
  keepTurnRecord(record: ChatTurn): void {
    if (this.erased()) {
      return;
    }
    const key = `${turnRecordPrefix}${record.id}`;
    if (this.#ctx.storage.kv.get(key) === undefined) {
      this.#ctx.storage.kv.put(key, { record, tries: 0 });
    }
    this.deliverAudit();
  }

  /**
   * Writes the turn records the object keeps; how many are left. One the
   * database refused `turnRecordTriesMost` times is given up, and logged.
   */
  async #writeTurnRecords(): Promise<number> {
    let left = 0;
    const kept = [
      ...this.#ctx.storage.kv.list<{ record: ChatTurn; tries: number }>({
        prefix: turnRecordPrefix,
      }),
    ];
    for (const [key, { record, tries }] of kept) {
      // oxlint-disable-next-line no-await-in-loop -- one write after another
      const written = await recordTurn(this.#env, record);
      // Erased while the write waited: its storage is gone, and stays so.
      if (this.#ctx.storage.kv.get(erasedKey) === true) {
        continue;
      }
      if (written) {
        this.#ctx.storage.kv.delete(key);
      } else if (tries + 1 >= turnRecordTriesMost) {
        log.error("chat.turn_unrecorded", {
          chatSession: this.#ctx.id.name,
          turnId: record.id,
          tries: tries + 1,
        });
        this.#ctx.storage.kv.delete(key);
      } else {
        this.#ctx.storage.kv.put(key, { record, tries: tries + 1 });
        left += 1;
      }
    }
    return left;
  }

  /**
   * Delivers the outbox's events and writes the turn records it keeps,
   * now, in the background; while any are left (the log or core's
   * database out of reach), the alarm tries again, later each time. Due
   * as the change is stored, and the alarm set, so an object that
   * restarts before delivering delivers at its alarm. Not once erased:
   * its erase delivers what is left, and a mark would outlive it.
   */
  deliverAudit(): void {
    if (!this.erased()) {
      this.marks.due(auditDestination, Date.now() + auditRetryMs);
      this.#ctx.waitUntil(this.armChores());
    }
    this.#ctx.waitUntil(this.#drainAudit());
  }

  /** Delivers what the outbox holds, the turn records too; how many are left. */
  async #drainAudit(): Promise<number> {
    // As it was before this drain: a drain beside it that fails keeps its
    // own mark (`DeliveryMarks.done`).
    const seen = this.marks.of(auditDestination);
    const left =
      (await drainObjectOutbox(this.#env, this.#ctx.storage.sql, 0)) +
      (await this.#writeTurnRecords());
    if (this.erased()) {
      return left;
    }
    if (left === 0) {
      this.marks.done(auditDestination, seen);
      return 0;
    }
    this.marks.failed(auditDestination, ({ tries }) =>
      doublingMs(auditRetryMs, tries, auditRetryMostMs)
    );
    await this.armChores();
    return left;
  }

  /**
   * Whether the object is erased, or being erased, or its chat marked
   * deleted (`markDeleting`): its chat is gone.
   */
  erased(): boolean {
    return (
      this.erasing ||
      this.#ctx.storage.kv.get(erasedKey) === true ||
      this.#ctx.storage.kv.get(deletingKey) === true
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
  stillHere(): void {
    if (this.erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
  }

  /**
   * The chat's person's object marked it deleted (chat/workspace.ts
   * `#markDeleting`): from now on it is gone to every caller, as it is
   * once erased (`erase`), which follows.
   */
  markDeleting(): void {
    this.#ctx.storage.kv.put(deletingKey, true);
    this.#surface.ended();
  }

  /** How many opens in a row failed, the one under way included. */
  #failedOpens(): number {
    const failed = this.#ctx.storage.kv.get(failedOpensKey);
    return typeof failed === "number" ? failed : 0;
  }

  /**
   * What the transcript reads pi's log through, a page at a time: the
   * Harness open, or being set up, as `#open` sets it before anything it
   * awaits after pi's own open; else pi's log opened for reading only
   * (`#viewer`), which resumes nothing and reads only the rows it shows.
   * Each page takes the one there is as it is asked for, so a read whose
   * pi opens in full between two pages reads on from it. Never one that
   * waits on an open: a read made while pi opens (the check of what an
   * erasure took as the turn a restart cut short is set up, say) is part
   * of that open, and waiting on it would wait on itself. None once the
   * erase began, nor for a chat this object doesn't hold.
   */
  readonly #log: TranscriptLog = {
    shown: async (range, limit) => {
      if (this.erasing || (await this.factsOrNone()) === undefined) {
        throw agentErrors.create("agent.chat_not_found");
      }
      // Never opened beside pi's own open in its block, which takes no
      // read: after it, pi may be open. Another block can begin while this
      // waits for one, so it waits again until none began meanwhile, and
      // then takes the viewer with nothing awaited in between.
      while (this.#current === undefined && this.#viewer === undefined) {
        const block = this.#inBlock;
        // oxlint-disable-next-line no-await-in-loop -- one block after another
        await block;
        if (this.#inBlock === block) {
          break;
        }
      }
      if (this.#current !== undefined) {
        return await this.#current.shown(range, limit);
      }
      // Held from here, with nothing awaited before: a retire meanwhile
      // waits for this page.
      this.#viewer ??= {
        opened: (async () => {
          const { openViewer: open } = await import("../shown.ts");
          // Read alone: pi runs nothing, so nothing is blanked first
          // (chat/held/settled-calls.ts).
          return await open(await this.#piStorage());
        })(),
        reads: 0,
        retired: false,
      };
      const viewer = this.#viewer;
      viewer.reads += 1;
      try {
        const open = await viewer.opened;
        return await open.shown(range, limit);
      } catch (error) {
        if (this.#viewer === viewer) {
          this.#viewer = undefined;
        }
        throw error;
      } finally {
        viewer.reads -= 1;
        if (viewer.retired && viewer.reads === 0) {
          this.#closeViewer(viewer);
        }
      }
    },
  };

  /**
   * Opens pi in full, never awaited, when the chat's turn runs from before
   * this object woke (`runningKey`), and pi isn't open: a turn a restart cut short goes on
   * as the object wakes (the constructor), and as its page opens it, not
   * at its alarm. A read only shows the transcript (`#log`),
   * so a chat with no turn under way stays closed. One that fails is the
   * alarm's to try again. Never once its erase began: its chat is gone.
   */
  resumeUnderWay(): void {
    if (!this.shown.running || this.#opened !== undefined || this.erased()) {
      return;
    }
    this.#ctx.waitUntil(
      (async () => {
        try {
          await this.#harness();
        } catch {
          // Counted and armed by the open (`#open`): its alarm tries again.
        }
      })()
    );
  }

  /**
   * Lets the read-only viewer of pi's log go (`#viewer`), if one is open:
   * no page takes it from now on, and it closes once the pages that hold
   * it end.
   */
  #retireViewer(): void {
    const viewer = this.#viewer;
    this.#viewer = undefined;
    if (viewer === undefined) {
      return;
    }
    viewer.retired = true;
    if (viewer.reads === 0) {
      this.#closeViewer(viewer);
    }
  }

  /** Closes `viewer`, which no page holds any more. */
  #closeViewer(viewer: Viewer): void {
    this.#ctx.waitUntil(
      (async () => {
        try {
          const open = await viewer.opened;
          await open.close();
        } catch {
          // One that failed to open, or to close, reads nothing more.
        }
      })()
    );
  }

  /**
   * The chat's Harness, opened at the first call that needs it: pi loads
   * with it, as the chat's first turn, not as core starts. Opened, the
   * turn a restart cut short set up again and resumed, before the object
   * serves any call. Never once the object is erased: its chat is gone.
   */
  async #harness(): Promise<ChatHarness> {
    // Never for a chat this object doesn't hold: pi keeps nothing of one;
    // nor once its erase began, which closed pi for good.
    if (this.erasing || (await this.factsOrNone()) === undefined) {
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
   * after the block, as admitting the turn's model reads core's database
   * and the gateway's routes (models/models.ts): slow work the block would hold
   * every call to this object behind, and reset it past 30 s. A failure in the block is handed out of it, never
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
        const { ChatHarness: loaded } = await import("../harness.ts");
        harnessClass = loaded;
      }
    } catch (error) {
      // Taken up in the block, so it counts as an open that failed.
      loadFailure = error;
    }
    if (this.erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    // A viewer a page began opening before (`#viewer`) opens first,
    // outside the block: one beside the open in the block waited with it
    // until the block reset the object. None begins while the block runs
    // (`#inBlock`).
    // Each viewer that began while this waited for the one before, until
    // none began meanwhile; the block then starts with nothing awaited in
    // between.
    for (
      let viewer = this.#viewer, waited: Viewer | undefined;
      viewer !== undefined && viewer !== waited;
      viewer = this.#viewer
    ) {
      waited = viewer;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one viewer after another
        await viewer.opened;
      } catch {
        // A viewer that failed to open holds nothing.
      }
    }
    const block = this.#ctx.blockConcurrencyWhile(
      async (): Promise<{ harness: ChatHarness } | { error: unknown }> => {
        // Erased, or marked deleted, while the viewers before it opened:
        // nothing is opened, counted or armed for a chat that is gone.
        if (this.erased()) {
          return { error: agentErrors.create("agent.chat_not_found") };
        }
        // Counted before it can fail, by a throw or by a reset; and a
        // fallback set first, at the backoff should this open fail too: an
        // object whose open resets it is woken again, later each time.
        const failed = this.#failedOpens() + 1;
        const fallback = Date.now() + backoffMs(failed);
        const current = await this.#ctx.storage.getAlarm();
        if (current === null || current > fallback) {
          await this.#ctx.storage.setAlarm(fallback);
        }
        this.#ctx.storage.kv.put(failedOpensKey, failed);
        let harness: ChatHarness | undefined;
        try {
          if (harnessClass === undefined) {
            throw loadFailure;
          }
          harness = await harnessClass.open(
            this.#host,
            this.#ctx.id.name ?? this.#ctx.id.toString(),
            this.#env
          );
          const opening = harness;
          this.#current = opening;
          // pi reads from here on, its transcript up to date.
          this.#retireViewer();
          opening.onClose(() => {
            this.#drop(opening);
          });
          // Armed before anything runs, as for any call that can start work.
          await this.#arm(opening.nextWake());
        } catch (error) {
          if (harness !== undefined) {
            await this.#closeOpening(harness);
          }
          return { error };
        }
        return { harness };
      }
    );
    this.#inBlock = (async () => {
      try {
        await block;
      } catch {
        // The open's own to answer, below.
      }
    })();
    const opened = await block;
    try {
      if ("error" in opened) {
        throw opened.error;
      }
      const { harness } = opened;
      try {
        // A turn given up on meanwhile (`#giveUp`) is settled as lost: no
        // give-up comes while this open is under way.
        await harness.setUpStored(this.#ctx.storage.kv.get(lostKey) === true);
        if (this.#current !== harness) {
          throw new Error("pi closed as it opened");
        }
        // Erased, or marked deleted, as the turn was set up: nothing of it
        // is resumed.
        if (this.erased()) {
          throw agentErrors.create("agent.chat_not_found");
        }
      } catch (error) {
        await this.#closeOpening(harness);
        throw error;
      }
      // Before pi runs anything: only pi writes this storage meanwhile.
      this.#ctx.storage.kv.delete(failedOpensKey);
      this.#ctx.storage.kv.delete(lostKey);
      harness.resume();
      // Only once open: a failure while it opens is the backoff's.
      void this.#onFailed(harness);
      return harness;
    } catch (error) {
      log.warn("chat.open_failed", {
        chatSession: this.#ctx.id.name,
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

  /**
   * Waits for `work` at most `closeMs`, else resets the object. The wait
   * ends with `work`: no timer is left behind it, which would hold the
   * call that opened pi (a page reading the chat, say) for `closeMs`.
   */
  async #withinOrReset(work: () => Promise<unknown>): Promise<void> {
    const late = Promise.withResolvers<"late">();
    const timer = setTimeout(() => {
      late.resolve("late");
    }, closeMs);
    let waited: "done" | "late";
    try {
      waited = await Promise.race([
        work().then(() => "done" as const),
        late.promise,
      ]);
    } finally {
      clearTimeout(timer);
    }
    if (waited === "late") {
      log.error("chat.close_overdue", { chatSession: this.#ctx.id.name });
      this.#ctx.abort("pi did not close");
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
    this.#ctx.storage.kv.put(storageFailuresKey, failures);
    log.error("chat.storage_failed", {
      chatSession: this.#ctx.id.name,
      failures,
      ...errorFields(end.error),
    });
    if (this.erased()) {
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
    const failures = this.#ctx.storage.kv.get(storageFailuresKey);
    return typeof failures === "number" ? failures : 0;
  }

  /**
   * Keeps the alarm armed while a turn runs (a heartbeat, so a turn a
   * restart cut short goes on), and for the earliest sleep, such as a retry.
   */
  async #arm(wake: Wake): Promise<void> {
    // A call that ends after an erase keeps nothing for the object.
    if (this.erased()) {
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
      ? this.#ctx.storage.deleteAlarm()
      : this.#ctx.storage.setAlarm(next));
  }

  /**
   * Makes `call`, which can start work, on the chat's Harness: armed
   * first, as `onWake` only runs after the call's commit, and armed again
   * from what pi says after, as pi tells no change of a call that started
   * nothing. A pi that failed meanwhile is armed for once it has closed
   * (`#onFailed`).
   */
  async work<T>(call: (harness: ChatHarness) => Promise<T> | T): Promise<T> {
    const harness = await this.#harness();
    await this.#arm({ ...harness.nextWake(), active: true });
    try {
      return await call(harness);
    } finally {
      if (this.#current === harness) {
        await this.#arm(harness.nextWake());
        // No turn left unsettled: whatever failed before is behind it.
        if (harness.activeTurn() === undefined) {
          this.#ctx.storage.kv.delete(storageFailuresKey);
        }
      }
    }
  }

  /**
   * Runs the chat's turn `request` to its end (chat/harness.ts). Should
   * storage fail pi under it, the turn goes on in pi opened again, found
   * by its ID: its caller waits on, rather than see it fail, for as many
   * failures as an open may fail (`opensMost`). Past that, or when pi
   * can't open, the caller hears it in our words, never pi's. `taken` is
   * called once pi has its question (`ChatHarness.run`). `admitted` is
   * the model its asker admitted for it just before (`turn`), which pi's
   * setup of it takes: in this object only, never from another's call
   * (chat/session.ts `run` passes none).
   */
  async run(
    request: TurnRequest,
    taken?: () => void,
    admitted?: AdmittedSession
  ): Promise<SessionTurnEnd> {
    // A turn never starts in a chat its object doesn't hold.
    if ((await this.factsOrNone()) === undefined) {
      throw agentErrors.create("agent.chat_not_found");
    }
    // The next question starts: the step whose decision the last one read
    // is shown no more.
    const decided = this.#decided();
    if (decided !== undefined && decided.turnId !== request.turnId) {
      this.#ctx.storage.kv.delete(decidedKey);
      this.#bump("held");
    }
    let accepted = false;
    const onTaken = (fresh: boolean) => {
      accepted = true;
      // Once pi has a new question, why the last one stopped is shown no
      // more; a retry of one pi already holds keeps its own reason.
      if (fresh && this.shown.stopped !== null) {
        this.keepStopped(null);
        this.#surface.changed();
      }
      taken?.();
    };
    for (let failures = 0; ; failures += 1) {
      let used: ChatHarness | undefined;
      try {
        // oxlint-disable-next-line no-await-in-loop -- again only once pi failed
        const end = await this.work(async (harness) => {
          used = harness;
          return await harness.run(request, onTaken, admitted);
        });
        return {
          ...end,
          ...this.runs.gathered(request.turnId),
        };
      } catch (error) {
        // pi drops a Harness storage failed before the failing call returns.
        const dropped =
          used !== undefined && this.#current !== used && !this.erased();
        if (!dropped || failures + 1 >= opensMost) {
          const stopped = dropped
            ? agentErrors.create("agent.turn_lost")
            : lostOf(error);
          if (accepted && this.lastTurn === request.turnId) {
            this.keepStopped(turnStopReason(request.scope.chatId, stopped));
            this.#surface.changed();
          }
          throw stopped;
        }
        log.warn("chat.turn_reopened", {
          chatSession: this.#ctx.id.name,
          turnId: request.turnId,
        });
      }
    }
  }

  /**
   * Takes `question`, as `as` (its own ID in its turn, and the page's key),
   * into the conversation's turn: queued into the one that runs here
   * (`#queueInto`), or into one a restart or a decision left running in
   * pi with nobody here waiting (`#queueIntoLeft`); else `start`s a turn
   * of its own, as it does once the turn it was meant for takes no more.
   * Nothing is awaited between finding no turn and `start`, which must
   * claim the conversation at once (`turn`), so of two questions at once
   * one starts it and the other queues. Whether it was queued.
   */
  async takeQuestion(
    chat: TurnChat,
    as: QueuedAs,
    question: Question,
    start: () => void
  ): Promise<boolean> {
    // Whether pi was asked for a turn left running there: once.
    let askedLeft = false;
    for (;;) {
      const { live } = this;
      if (live === undefined && !askedLeft) {
        askedLeft = true;
        // oxlint-disable-next-line no-await-in-loop -- once, see above
        if ((await this.#queueIntoLeft(chat, as, question)) !== undefined) {
          return true;
        }
        // A turn may have started here meanwhile: looked for again.
        continue;
      }
      if (live === undefined) {
        start();
        return false;
      }
      if (
        // oxlint-disable-next-line no-await-in-loop -- once more only when that turn ended meanwhile
        await this.#queueInto(
          chat,
          { id: live.id, underWay: live.underWay.promise },
          as,
          question
        )
      ) {
        return true;
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      await live.ended.promise;
    }
  }

  /** A secret card's stable pi request ID and whether pi already took it. */
  async secretTurn(key: string) {
    const turnId = key.slice(secretAnswerPrefix.length);
    return { turnId, accepted: await this.asked(turnId) };
  }

  /**
   * Asks `question` of `chat`'s agent, as `as`: queued into the turn under
   * way (`takeQuestion`), or a turn of its own, whose question pi has kept
   * before this resolves; refused (thrown) when it can't start, or fails
   * before then, a restart included. Build it (`Question.built`) is always
   * a turn of its own (`askOnce`), the same one however often it is asked:
   * a turn under way may change other things than what it made, so it is
   * never queued into one (`agent.busy`). That turn goes on with nobody
   * waiting: `ended` hears how it ended, or what stopped it after pi had
   * its question. How a chat
   * and a chat app conversation both take a question (chat/session.ts
   * `send`, channels/conversation.ts `receive`).
   */
  async ask(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    as: QueuedAs,
    ended?: TurnEnded
  ): Promise<void> {
    requireActiveQuestion(listed, question);
    const started = Promise.withResolvers<boolean>();
    if (as.key !== undefined && isSecretAnswer(as.key)) {
      // Workspace may have lost the acknowledgement. Give this decision
      // its own stable pi request ID, even across a restart. Never queue
      // a replay into a live turn under a different request ID.
      const { turnId } = await this.secretTurn(as.key);
      await this.askOnce(
        chat,
        listed,
        question,
        { turnId, key: as.key },
        ended
      );
      return;
    }
    const turnId = ownTurnOf(as.key);
    if (as.key !== undefined && turnId !== undefined) {
      // Asked again after a restart lost whether it was (chat/routines.ts,
      // chat/ask-soul.ts).
      await this.askOnce(
        chat,
        listed,
        question,
        {
          turnId,
          key: as.key,
          // It may change no more than the turn that asked for what was allowed.
          ...(isAllowedKey(as.key) ? { goesOn: "again" as const } : {}),
        },
        ended
      );
      return;
    }
    if (question.built !== undefined) {
      await this.askOnce(
        chat,
        listed,
        question,
        {
          turnId: await this.#buildTurnOf(question.built.plan),
          ...(as.key === undefined ? {} : { key: as.key }),
        },
        ended
      );
      return;
    }
    const queued = await this.takeQuestion(chat, as, question, () => {
      this.#begin(
        chat,
        listed,
        question,
        {
          ...(as.key === undefined ? {} : { key: as.key }),
          ...(as.planMode === true ? { planMode: true } : {}),
        },
        started,
        ended
      );
    });
    if (!queued) {
      await started.promise;
    }
  }

  /** The turn Build it of the plan in call `callId` asks: this chat's, always the same. */
  async #buildTurnOf(callId: string): Promise<string> {
    const { workspaceId, chatId } = this.ref();
    const hash = await sha256Hex(`build:${workspaceId}:${chatId}:${callId}`);
    return `build-${hash}`;
  }

  /**
   * Asks `question` in a turn of its own, under the ID it is always asked
   * with (`turnId`): nothing once pi has it, however often it is asked, a
   * restart between included; never queued into another turn.
   */
  async askOnce(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    as: { turnId: string; key?: string; goesOn?: "again" },
    ended?: TurnEnded
  ): Promise<void> {
    if (await this.asked(as.turnId)) {
      return;
    }
    const started = Promise.withResolvers<boolean>();
    this.#begin(chat, listed, question, as, started, ended);
    await started.promise;
  }

  /** Whether pi took the question of turn `turnId`. */
  async asked(turnId: string): Promise<boolean> {
    return await this.work(
      async (harness) => (await harness.submissionFor(turnId)) !== undefined
    );
  }

  /**
   * Picks up `chat`'s last turn where it was cut off (chat/harness.ts
   * `cutOffIn`), with `model` at its effort: a turn of its own, as `ask`
   * starts one, that asks nothing new, its person's last question the one
   * it goes on from, and it may change only what that turn might
   * (`#turnScope`). Never queued, as pi never queues a continue: refused
   * while a turn is under way, or when the last wasn't cut off. With a
   * routine's `key` nobody is there, as for its question (`isRoutineKey`).
   */
  async continueTurn(
    chat: TurnChat,
    listed: TurnListed,
    model: Pick<Question, "model" | "effort" | "credential">,
    key?: string,
    ended?: TurnEnded
  ): Promise<void> {
    const last = await this.transcript.lastQuestion();
    if (last === undefined) {
      throw agentErrors.create("agent.nothing_to_continue");
    }
    const started = Promise.withResolvers<boolean>();
    this.#begin(
      chat,
      listed,
      { ...model, text: last.text },
      { goesOn: "continue", key },
      started,
      ended
    );
    await started.promise;
  }

  /**
   * Asks `chat`'s last question again, with `model` at its effort, in a
   * turn of its own that may change only what the first might
   * (`#turnScope`): what Build it made and nothing else, or what the
   * approval it builds by covers, refused once that covers nothing more
   * (`agent.plan_outdated`), as its person approves anew first.
   */
  async askAgain(
    chat: TurnChat,
    listed: TurnListed,
    model: Pick<Question, "model" | "effort" | "credential">,
    ended?: TurnEnded
  ): Promise<void> {
    const last = await this.transcript.lastQuestion();
    if (last === undefined) {
      throw agentErrors.create("agent.nothing_to_continue");
    }
    const started = Promise.withResolvers<boolean>();
    this.#begin(
      chat,
      listed,
      { ...model, ...last },
      { goesOn: "again" },
      started,
      ended
    );
    await started.promise;
  }

  /**
   * Starts a turn of `chat`'s own (`turn`), claimed at once, which goes on
   * with nobody waiting: `started` settles once pi has it, or with why it
   * couldn't start, a restart included; `ended` hears how it ended, or
   * what stopped it after pi had it.
   */
  #begin(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    {
      turnId = crypto.randomUUID(),
      ...options
    }: {
      turnId?: string;
      key?: string;
      goesOn?: GoesOn;
      planMode?: true;
    },
    started: PromiseWithResolvers<boolean>,
    ended?: TurnEnded
  ): void {
    let underWay = false;
    this.#ctx.waitUntil(
      (async () => {
        try {
          const over = await this.turn(chat, listed, question, {
            turnId,
            started: () => {
              underWay = true;
              started.resolve(true);
            },
            ...options,
          });
          // Never left unsettled, should the turn end before pi had it.
          started.resolve(false);
          ended?.(turnId, over);
        } catch (error) {
          if (underWay) {
            ended?.(turnId, { stopped: error });
          } else {
            started.reject(error);
          }
        }
      })()
    );
  }

  /**
   * How the conversation's turn stands, as pi has it: `parked` while it
   * only waits on its person (`ChatHarness.waitsOnPerson`), its run
   * parked on their decision; `running` while one is prepared here or
   * works; `settled` once none is under way and the transcript shows how
   * it ended (pi says it no longer runs only after the chat shows it,
   * `#sync`). Opens pi, which, opening, says again how its turn stands.
   */
  async settled(): Promise<"running" | "parked" | "settled"> {
    const pi = await this.work((harness) => ({
      active: harness.activeTurn(),
      waits: harness.waitsOnPerson(),
    }));
    if (pi.waits) {
      return "parked";
    }
    return this.live === undefined &&
      pi.active === undefined &&
      !this.shown.running
      ? "settled"
      : "running";
  }

  /**
   * The last message ID the transcript may show now (chat/transcript.ts
   * `messageIdOf`), as pi open shows it: 0 for none, or while pi isn't
   * open. Read with no await after how the turn stands (`settled`), so a
   * turn that starts after is never read as part of it.
   */
  shownUpTo(): number {
    const through = this.#current?.shownThrough() ?? null;
    return through === null ? 0 : messageIdOf(through + 1, 0) - 1;
  }

  /**
   * What the conversation said for its person after message `after` of
   * its transcript (none for its start), up to message `upTo` when given,
   * else all it holds: its last question's answer whole once its turn is
   * `ended` (`ChatTranscript.answersAfter`).
   */
  async said(
    after: number | undefined,
    upTo: number | undefined,
    ended: boolean
  ): Promise<Said> {
    const from = after ?? 0;
    return await this.transcript.answersAfter(
      from,
      Math.max(from, upTo ?? (await this.transcript.lastId())),
      ended
    );
  }

  /**
   * Queues `question`, its person's sent while turn `live` runs, into that
   * turn (`ChatHarness.queueQuestion`), as Claude Code, Codex and T3 Code
   * take a message sent while their agent works: shown queued until the
   * agent takes it as its current step ends, then answered in order, in
   * the same turn, by the same model; one sent while its run waits on its
   * person's decision is answered once they decided. Checked as a
   * question of a turn of its own
   * is, for what still holds of it (its person, the chat's room, its
   * files). pi refuses one sent while a turn nobody asked for runs, which
   * only reads, so never answers in the person's own scope, nor one that
   * another account would pay for on its own (`agent.payer_changed`).
   * False when the turn takes no more.
   */
  async #queueInto(
    chat: TurnChat,
    live: Pick<LiveTurn, "id"> & { underWay: Promise<boolean> },
    { id, key, planMode }: QueuedAs,
    question: Question
  ): Promise<boolean> {
    const parsed = questionSchema.safeParse(question);
    if (!parsed.success) {
      throw agentErrors.create("agent.invalid_question");
    }
    const {
      text,
      model,
      credential,
      files = [],
      viewing,
      mentions,
    } = parsed.data;
    if (!(await live.underWay)) {
      return false;
    }
    // Being deleted: its erasure is under way, and it takes no more.
    if (this.erasing || this.erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    const member = await memberTakingTurn(this.#env, chat.personId);
    const carried = await this.#admitted(chat.personId, files);
    await this.#teammateFor(chat.personId);
    const subject = await this.#aboutFor(member);
    // As the chat's next turn would be asked, and only into one asked so
    // (`ChatHarness.queueQuestion`).
    const plan = planMode === true || this.binding.mode() === "plan";
    const queued = await this.queueQuestion(live.id, {
      id,
      ...(key === undefined ? {} : { key }),
      ...(model === undefined ? {} : { model }),
      ...(credential === undefined ? {} : { credential }),
      text,
      files: carried,
      ...(subject === undefined ? {} : { subject }),
      ...(mentions === undefined ? {} : { mentions }),
      ...(plan ? { plan: true as const } : {}),
      ...this.#besides(viewing),
    });
    if (queued && planMode === true) {
      this.#entersPlanMode();
    }
    return queued;
  }

  /**
   * pi has the question that puts the chat in Plan mode
   * (`ChatQuestion.planMode`): it is from now on, never for one refused
   * before.
   */
  #entersPlanMode(): void {
    if (this.binding.setMode("plan")) {
      this.#surface.changed();
      void this.#surface.tellList?.();
    }
  }

  /**
   * The App or workflow the chat is about, for a turn or a question of it,
   * as `member`, its person, may change it now: none for a chat about
   * nothing or with a teammate (`#teammateFor`), and once they may not or
   * it is gone (chat/subjects.ts `boundSubject`).
   */
  async #aboutFor(member: Member): Promise<QuestionSubject | undefined> {
    const about = this.binding.about() ?? undefined;
    return about === undefined || about.kind === "teammate"
      ? undefined
      : await boundSubject(this.#env, member, about);
  }

  /**
   * The teammate the chat is with, as `personId`, its person, may have it
   * now (chat/teammate.ts); none in any other chat. Refused once they may
   * not chat with it: a chat with nobody left to answer in it never goes
   * on as the assistant's. What was said in it stays theirs to read.
   */
  async #teammateFor(personId: string): Promise<ChatTeammate | undefined> {
    const about = this.binding.about();
    if (about?.kind !== "teammate") {
      return undefined;
    }
    const found = await this.#checked("chat.teammate_unchecked", async () => {
      try {
        const teammate = await chatTeammate(this.#env, personId, about.id);
        return {
          teammate: { ...teammate, askedFirst: this.binding.askedFirst() },
        };
      } catch (error) {
        if (isExpectedError(error)) {
          return { refused: error };
        }
        throw error;
      }
    });
    if (found.refused !== undefined) {
      throw found.refused;
    }
    return found.teammate;
  }

  /**
   * What turn `turnId` of `chat`, as `member`, its person, is about, and
   * its scope: what it may change, settled here, as the turn is admitted,
   * whatever mode the chat is put in after. In Plan mode, the chat's or
   * the question's own (`planMode`), nothing (`AgentScope.plan`), its plan
   * over the draft as it is now; else what the chat's binding allows, with
   * what Build it made (`built`), and, in the build of an approved plan
   * (`approval`), only as that allows: the approved build itself is never
   * asked in Plan mode, which its approval left. A continue may change no
   * more than the turn it goes on with (`before`) might, however the chat
   * is bound.
   */
  async #turnScope(
    chat: TurnChat,
    member: Member,
    built: Question["built"],
    {
      turnId,
      approval,
      before,
      planMode,
      key,
    }: {
      turnId: string;
      approval: string | undefined;
      before: TurnScope | undefined;
      planMode: boolean;
      key: string | undefined;
    }
  ) {
    const about = await this.#aboutFor(member);
    const bound = this.binding.about();
    const plan =
      approval !== turnId && (planMode || this.binding.mode() === "plan");
    const over =
      plan && about?.kind === "app"
        ? await draftRevisionOf(this.#env, about.id)
        : undefined;
    const made: ChatSubject[] = [
      ...(built?.app === undefined
        ? []
        : [{ kind: "app" as const, id: built.app.id }]),
      ...(built?.workflow === undefined
        ? []
        : [{ kind: "workflow" as const, id: built.workflow.id }]),
    ];
    return {
      about,
      plan,
      scope: {
        // Its person's own skills steer only a turn in their own chat
        // (`AgentScope.ownChat`): never a thread others share.
        ...turnScopeOf(chat, {
          plan,
          targets: bothTargets(before?.targets, this.binding.targets(made)),
          approved: approval,
          // One its person continues or asks again has no key: they are there.
          // One a routine continues has the routine's.
          unattended: ownTurnOf(key) !== undefined,
        }),
        ...(over === undefined ? {} : { planOver: over }),
        ...(bound?.kind === "teammate" ? { teammate: bound.id } : {}),
      },
    };
  }

  /**
   * The approval turn `turnId` builds by, if any: its own, as an approved
   * build's first turn; as one that continues the last (`before`, its
   * scope), that turn's, which refuses its changes once it covers nothing
   * more; and as one that asks the last question again, the one that
   * stands, else refused where it was that question's
   * (`agent.plan_outdated`).
   */
  #approvalOf(
    turnId: string,
    goesOn: GoesOn | undefined,
    before: TurnScope | undefined
  ): string | undefined {
    if (goesOn === undefined) {
      return this.binding.approval(turnId);
    }
    if (goesOn === "continue") {
      return before?.approved;
    }
    const stands = this.binding.approval();
    if (before?.approved !== undefined && before.approved !== stands) {
      throw agentErrors.create("agent.plan_outdated");
    }
    return stands;
  }

  /** What its person has open, as a turn keeps it: but for what the chat is about, which that is told already. */
  #besides(viewing: ChatSubject | undefined): { viewing?: ChatSubject } {
    const about = this.binding.about() ?? undefined;
    return viewing === undefined ||
      (about !== undefined && sameSubject(viewing, about))
      ? {}
      : { viewing };
  }

  /**
   * What the chat still has to make, of what its person's list says it was
   * started for: an App or a workflow no more once the chat is about one,
   * had one made or worked on one, and a Soul no more once it made one, so
   * its agent isn't told to make one again.
   */
  #stillMakes(make: KeptChatMake | null): KeptChatMake | null {
    if (make?.kind === "soul") {
      return soulsMadeIn(this.#ctx.storage.kv).size === 0 ? make : null;
    }
    return make === null ||
      (this.binding.about()?.kind !== make.kind &&
        !this.workedNow().some(({ kind }) => kind === make.kind))
      ? make
      : null;
  }

  /**
   * Queues `question` into the turn that runs in pi though this object
   * holds none (`live`), as `#queueInto` does. That turn's ID; `undefined`
   * when there is none, or it takes no more.
   */
  async #queueIntoLeft(
    chat: TurnChat,
    as: QueuedAs,
    question: Question
  ): Promise<string | undefined> {
    const turnId = await this.activeTurn();
    if (turnId === undefined || this.live !== undefined) {
      return undefined;
    }
    const queued = await this.#queueInto(
      chat,
      { id: turnId, underWay: Promise.resolve(true) },
      as,
      question
    );
    return queued ? turnId : undefined;
  }

  /**
   * Queues `question` into the chat's turn `turnId`, which runs
   * (`ChatHarness.queueQuestion`): false when that turn takes no more.
   */
  async queueQuestion(
    turnId: string,
    question: QueuedQuestion
  ): Promise<boolean> {
    return await this.work(
      async (harness) => await harness.queueQuestion(turnId, question)
    );
  }

  /**
   * Tells the chat's agent `text` for its turn under way or its next, once
   * by `requestId` however often it is sent (`ChatHarness.note`).
   */
  async note(text: string, requestId: string): Promise<void> {
    await this.work(async (harness) => {
      await harness.note(text, requestId);
    });
  }

  /**
   * The change of what waits for `personId` in their own chat from which a
   * read shows it now (`ChatWaits.at`), once the chat asked after the
   * write it waits on (`ChatHarness.askAfterHeld`): what a decision on its
   * card answers with, made with its holder as the Inbox makes one
   * (chat/rpc.ts `decide`), whose word to the chat may have been lost.
   */
  async heldAt(personId: string): Promise<number> {
    await this.ownChat(personId);
    await this.work(async (harness) => {
      await harness.askAfterHeld();
    });
    return this.shown.held;
  }

  /**
   * Tells `personId`'s chat what became of the held write `id`, as its
   * holder decided it outside the chat's object (`outcome`): its card,
   * the Inbox, a Teams card, its day's end (`ChatHarness.heldDecided`).
   * As no such chat while it is being erased.
   */
  async heldDecided(
    personId: string,
    id: string,
    outcome: HeldOutcome
  ): Promise<void> {
    await this.ownedBy(personId);
    if (this.erasing || this.erased()) {
      throw agentErrors.create("agent.chat_not_found");
    }
    await this.work(async (harness) => {
      await harness.heldDecided(id, outcome);
    });
    this.#bump("held");
  }

  /**
   * The code step of `personId`'s own chat that waits on its held calls
   * (`ChatHarness.heldStep`), else the one whose decision its agent read
   * last, until the next question (`decidedKey`), each as connect's record
   * of it says it stands now, with what that names it by (`heldStateOf`):
   * what waits reads it (`ChatWaits.step`).
   */
  async heldStep(personId: string): Promise<ChatHeldStep | null> {
    await this.ownChat(personId);
    // Nothing waits: read from the chat's own record, pi left closed.
    const waits =
      this.write.get() === undefined
        ? null
        : await this.work((harness) => harness.heldStep());
    const decided = this.#decided();
    const held =
      waits ??
      (decided === undefined
        ? null
        : { step: decided.step, calls: [{ id: decided.id }] });
    if (held === null) {
      return null;
    }
    const scope = this.#scope();
    const calls = await Promise.all(
      held.calls.map(async ({ id }) => ({
        id,
        ...(await heldStateOf(this.#env, scope, id)),
      }))
    );
    // Connect ended the write it waits on, but no word of it came (a
    // disconnect dropped it, or the word was lost): the chat asks after it
    // (`ChatHarness.askAfterHeld`), so the run parked on it hears it.
    if (
      waits !== null &&
      calls.some(({ state }) => state !== "waiting" && state !== "sending")
    ) {
      await this.work(async (harness) => {
        await harness.askAfterHeld();
      });
    }
    return { step: held.step, calls };
  }

  /**
   * The chat's agent read what became of write `held`, or won't
   * (chat/harness.ts `#heard`): its step shows as decided until the next
   * question (`decidedKey`).
   */
  heard({ turnId, step, id }: PendingWriteRow): void {
    this.#ctx.storage.kv.put(decidedKey, { turnId, step, id });
  }

  /** The write whose decision the chat's agent last read, while it shows (`decidedKey`). */
  #decided(): z.infer<typeof decidedSchema> | undefined {
    return decidedSchema.safeParse(this.#ctx.storage.kv.get(decidedKey)).data;
  }

  /**
   * Asks after the write `personId`'s conversation waits on, wherever it
   * was decided (`ChatHarness.askAfterHeld`), should its holder's word of
   * it have been lost: after its person pressed a card in a chat app, as
   * `heldAt` does after a press in Grasp. Nothing when it waits on none.
   */
  async askAfterHeld(personId: string): Promise<void> {
    await this.ownedBy(personId);
    if (this.write.get() === undefined) {
      return;
    }
    await this.work(async (harness) => {
      await harness.askAfterHeld();
    });
    this.#bump("held");
  }

  /**
   * The one check of `personId`'s held write `id` of the chat before it
   * is listed, shown, approved or sent (`ChatHarness.heldChecked`): it
   * goes only while the chat's turn is parked on exactly it and the turn's
   * guard (`#guardOf`) is clean. Refused as busy (`agent.busy`) while
   * its turn may still park on it, and as unchecked
   * (`agent.erasure_unchecked`) while what it reads can't be read,
   * nothing declined either way; refused
   * (`permission.denied`) once it was declined with connect for anything
   * else. One connect holds waiting no more goes on, as connect answers
   * for a decided one (already answered).
   */
  async heldChecked(personId: string, id: string): Promise<void> {
    await this.ownedBy(personId);
    const runOpen = this.runs.anyOpen();
    let check: HeldCheck;
    try {
      check = await this.work(
        async (harness) =>
          await harness.heldChecked(id, {
            personId,
            runOpen,
            guard: async () => await this.#guardOf(personId),
          })
      );
    } catch (error) {
      log.warn("chat.held_unchecked", {
        chatSession: this.#ctx.id.name,
        ...errorFields(error),
      });
      check = "later";
    }
    if (check === "running") {
      throw agentErrors.create("agent.busy");
    }
    if (check === "later") {
      throw agentErrors.create("agent.erasure_unchecked");
    }
    if (check === "ended") {
      throw permissionErrors.create("permission.denied");
    }
  }

  /**
   * The chat as `personId`'s turn reads it (chat/turn.ts `TurnChat`):
   * refused as no such chat for anyone else, and for one erased or being
   * erased.
   */
  async turnChat(personId: string): Promise<TurnChat> {
    await this.ownedBy(personId);
    const { facts } = this.transcript;
    if (facts === undefined || this.erasing) {
      throw agentErrors.create("agent.chat_not_found");
    }
    return {
      ref: this.ref(),
      personId,
      via: facts.via,
      thread: facts.thread,
    };
  }

  /**
   * One turn of `chat`'s agent (`ask`), asked by its person there and
   * then, or one that goes on from the last (`goesOn`): picks it up where
   * it was cut off (`continueTurn`), or asks its question again
   * (`askAgain`). `started` is called once pi has its
   * question, kept: a failure before that is its asker's to hear (`ask`).
   * `calls` gets each call its code makes, as it ends; `remembered` each
   * memory its agent saved, as it is kept.
   */
  async turn(
    chat: TurnChat,
    listed: TurnListed,
    question: Question,
    {
      turnId = crypto.randomUUID(),
      started,
      key,
      goesOn,
      planMode = false,
    }: {
      /** Its ID: the request ID of its question, so a retry finds it. */
      turnId?: string;
      started?: () => void;
      /** The page's key for the question, kept with it in its turn. */
      key?: string;
      /** It goes on from the last turn (`TurnRequest.continues`). */
      goesOn?: GoesOn;
      /** It is asked in Plan mode, and leaves the chat there (`ChatQuestion.planMode`). */
      planMode?: boolean;
    } = {}
  ): Promise<TurnOver> {
    requireActiveQuestion(listed, question);
    const continues = goesOn === "continue";
    // What the turn's record times from (chat/turn-records.ts).
    const sentAt = Date.now();
    const parsed = questionSchema.safeParse(question);
    if (!parsed.success) {
      throw agentErrors.create("agent.invalid_question");
    }
    // The agent acts for the chat's own person, as its facts hold it,
    // never for whoever asks, and only while they are still a member.
    const { personId } = chat;
    // Taken before the first await, so a second question waits its turn.
    const live = this.#claimTurn(turnId);
    try {
      // The checks before anything is prepared, each only a read, at once
      // and refused in this order, as one after another would be.
      const [before, member, teammate, souls] = await allInOrder([
        this.#goesOnFrom(personId, goesOn),
        memberTakingTurn(this.#env, personId),
        this.#teammateFor(personId),
        isAskedKey(key) ? [] : this.#soulsFor(chat),
      ]);
      // Before anything is kept: a chat that holds all it may, or a file
      // the question names that the chat hasn't or another question
      // carried, refuses it.
      const files = await this.#admitted(personId, parsed.data.files ?? []);
      const approval = this.#approvalOf(turnId, goesOn, before);
      const { about, plan, scope } = await this.#turnScope(
        chat,
        member,
        parsed.data.built,
        { turnId, approval, before, planMode, key }
      );
      const make = this.#stillMakes(listed.make);
      const asks = await this.#takeHanded(personId, turnId, parsed.data);
      // The platform's assistant, acting for the chat's person, in this
      // chat: the audit log's actor, and the rules' context.
      const authority = chatAuthority(scope);
      const work = chatContext(scope);
      // A chat others share reads for all of them, as they were last
      // kept: one whose audience isn't kept reads nothing, so takes no turn.
      const shared = scope.shared === true;
      const audience = shared ? await audienceOf(this.#env, work) : undefined;
      if (shared && audience === undefined) {
        throw permissionErrors.create("permission.context_invalid");
      }
      // Whether the turn's answer reaches its person alone: the one gate
      // for their own content, whatever reads it (`answersAlone`).
      const personal = answersAlone(chat);
      // How hard the model thinks: as its person chose, else, for a chat's
      // first question that only greets, the least (`greetingEffort`).
      const effort =
        parsed.data.effort ??
        (isBareGreetingTurn(parsed.data.text, {
          continues,
          files,
          subject: about,
          mentions: parsed.data.mentions ?? [],
          built: parsed.data.built,
          planMode: plan,
          make,
        })
          ? await this.#greetingEffort(parsed.data.text)
          : undefined);
      // What the model reads besides the question, and the model admitted,
      // at once: neither reads the other. A refusal of the context's is
      // said first, as before.
      // Refuses a model the deployment or its rules don't allow before
      // anything is kept or shown as started. pi's setup of the turn takes
      // this admission (`run`); it admits on its own only a turn it sets
      // up with nobody here to admit it, as after a restart; and every
      // request by the rules then. A question that names none (a chat
      // app's) has the default admitted first: with no AI provider,
      // nothing of its context is read.
      const admitting = models(this.#env).admitChat(
        scope,
        {
          model: parsed.data.model,
          effort,
          credential: parsed.data.credential,
        },
        this.runs.sources(),
        member
      );
      if (parsed.data.model === undefined) {
        await admitting;
      }
      const [context, asked] = await allInOrder([
        turnContext(
          this.#env,
          chat,
          scope,
          authority,
          { shared, personal, about, teammate: teammate !== undefined },
          member
        ),
        admitting,
      ]);
      // Under way: its list is told it runs, in the background, as it is
      // told all else (chat/session.ts `#tellList`): one call after the
      // other, so the tell of its end always comes after this one. Its
      // question waits on none of it: what it waits on is pi's setup and
      // recall, far longer than one call to the list.
      live.started = true;
      live.underWay.resolve(true);
      // It reads the notes of what its person allowed or connected before
      // it, so the chat goes on by none of that any more.
      this.#ctx.storage.kv.delete(allowedMeanwhileKey);
      this.#ctx.storage.kv.delete(connectedKey);
      // Kept before any of it runs: what it writes is its approval's.
      this.binding.continued(approval, turnId);
      void this.#surface.tellList?.();
      await this.#surface.turnStarted?.(
        withoutFileReferences(parsed.data.text, files.length),
        listed,
        scope,
        asked
      );
      const end = await this.run(
        {
          turnId: live.id,
          sentAt,
          scope,
          modelKey: asked.key,
          question: turnQuestion(
            {
              ...asks,
              model: asked.name,
              ...(effort === undefined ? {} : { effort }),
            },
            files,
            {
              subject: about,
              make,
              plan,
              key,
            }
          ),
          ...this.#besides(parsed.data.viewing),
          ...(continues ? { continues: {} } : {}),
          shared,
          audience,
          personal,
          // What its prompt holds of the docs goes by it (guides.ts).
          context: {
            ...context,
            worked: this.workedNow().length > 0,
            ...soulsIn(teammate, personal, scope),
            ...reviewsIn(teammate, personal),
            ...routinesIn(teammate, personal, scope, member),
            ...reactsIn(teammate, personal, scope, {
              key,
              continues,
              question: asks,
            }),
            ...routineIn(personal, scope, key),
            ...takesWorkIn(teammate, personal, scope, isAskedKey(key)),
            ...helpersIn(
              souls,
              teammate,
              personal,
              scope,
              member,
              isAskedKey(key)
            ),
          },
        },
        () => {
          // What its person approved covers nothing more, unless this
          // builds it; and the chat is in Plan mode if this put it there.
          this.binding.turnTaken(turnId, approval);
          if (planMode) {
            this.#entersPlanMode();
          }
          started?.();
        },
        asked
      );
      if (end.stopped !== undefined) {
        throw turnStopError(end.stopped);
      }
      return { end };
    } finally {
      await this.endLive(live);
    }
  }

  /**
   * Claims the chat for turn `turnId`: one asker at a time, whose question
   * this object prepares and whose turn's messages it gathers (`LiveTurn`).
   * Whether the chat may take a turn at all is pi's to say too
   * (`ChatHarness.run`). An approved build yet to start goes first: no
   * other turn slips in between, under an approval or a mode that isn't its
   * own.
   */
  #claimTurn(turnId: string): LiveTurn {
    const owed = this.binding.owedBuild();
    if (
      this.live !== undefined ||
      (owed !== undefined && owed.turnId !== turnId)
    ) {
      throw agentErrors.create("agent.busy");
    }
    const live = liveTurnOf(turnId);
    this.live = live;
    this.lastTurn = turnId;
    return live;
  }

  /**
   * Checks the chat may take a turn now, one that goes on from its last
   * (`goesOn`) or not, as pi has it: refused while pi has a turn under way,
   * one a restart left there, which pi refuses again as it claims the turn;
   * and a continue only of a turn cut off, which pi checks again as it
   * claims it. What the turn it goes on from might change, however the chat
   * is bound since; none for one that asks anew.
   */
  async #goesOnFrom(
    personId: string,
    goesOn: GoesOn | undefined
  ): Promise<TurnScope | undefined> {
    if ((await this.activeTurn()) !== undefined) {
      throw agentErrors.create("agent.busy");
    }
    // A change a turn that ended held is declined first (the one
    // check, `heldChecked`), or heard of once decided: refused while
    // it can't be.
    const held = this.write.get();
    const continues = goesOn === "continue";
    if (!continues && held !== undefined) {
      try {
        await this.heldChecked(personId, held.id);
      } catch {
        // Declined, or left for the next check, as said below.
      }
      if (this.write.get() !== undefined) {
        throw agentErrors.create("agent.change_waiting");
      }
    }
    if (
      continues &&
      !(await this.work(async (harness) => await harness.cutOff()))
    ) {
      throw agentErrors.create("agent.nothing_to_continue");
    }
    // The turn it goes on from, by its own record: what that might
    // change, however the chat is bound.
    if (goesOn === undefined) {
      return undefined;
    }
    const last = await this.work(async (harness) => await harness.lastTaken());
    return last?.scope;
  }

  /**
   * Keeps that `personId` connected an app by `signIn`, for their own chat to
   * go on by (`goesOnWith`), where its last turn, over or under way, offered
   * them that app on a card that signs them in, and they said nothing since.
   * Whether it did: a sign-in in a chat that asked for something else, or for
   * this one before, is none of its agent's.
   */
  async connected(
    personId: string,
    { id, provider }: ChatSignIn
  ): Promise<boolean> {
    await this.ownChat(personId);
    const asked = await this.work(async (harness) => await harness.lastAsked());
    if (
      asked === undefined ||
      !(await this.transcript.offersSignIn(provider, asked.entry)) ||
      // Read last, with the write: a question may have come in meanwhile.
      (this.live !== undefined && this.live.id !== asked.turnId)
    ) {
      return false;
    }
    this.#ctx.storage.kv.put(connectedKey, id);
    return true;
  }

  /**
   * How `personId`'s own chat goes on by itself once they connected what its
   * agent offered (`connected`), by the sign-in named then, or allowed what
   * it asked for, as the note sent as `allowed` tells it: on the model,
   * effort and payer of its last turn. None where a turn read that note or
   * was stopped or cut off, where it waits on them for something else (a
   * change it held, a question it asked back), and in a chat a routine or
   * another Soul asked in, whose turn had limits this one wouldn't. None
   * either while a turn runs: its end asks again (`allowedMeanwhile`), as
   * it may be past reading the note.
   */
  async goesOnWith(
    personId: string,
    allowed?: string
  ): Promise<
    | (Pick<Question, "model" | "effort" | "credential" | "viewing"> & {
        signIn?: string;
      })
    | undefined
  > {
    await this.ownChat(personId);
    const { kv } = this.#ctx.storage;
    const signIn = kv.get<string>(connectedKey);
    if (signIn === undefined && allowed === undefined) {
      return undefined;
    }
    if ((await this.settled()) === "running") {
      kv.put(allowedMeanwhileKey, true);
      return undefined;
    }
    const last = await this.work(async (harness) => await harness.lastTaken());
    if (
      last === undefined ||
      isRoutineKey(last.question.key) ||
      isAskedKey(last.question.key) ||
      this.write.get() !== undefined
    ) {
      return undefined;
    }
    const connected =
      signIn !== undefined &&
      (await this.#restsBefore(connectedNoteOf(signIn)));
    if (
      !connected &&
      (allowed === undefined || !(await this.#restsBefore(allowed)))
    ) {
      return undefined;
    }
    const { question, modelKey, viewing } = last;
    return {
      model: question.model,
      ...(question.effort === undefined ? {} : { effort: question.effort }),
      ...(viewing === undefined ? {} : { viewing }),
      credential:
        modelKey.credential === "personal" ? "personal" : "organization",
      ...(connected ? { signIn } : {}),
    };
  }

  /** Whether the chat rests since before the note sent as `noteId`, which no turn read then (`ChatTranscript.restsBefore`). */
  async #restsBefore(noteId: string): Promise<boolean> {
    const note = await this.work(
      async (harness) => await harness.noteAt(noteId)
    );
    return note !== undefined && (await this.transcript.restsBefore(note));
  }

  /** Whether its person allowed or connected something while the turn that just ended ran (`goesOnWith`): once each time, after that turn is over. */
  async allowedMeanwhile(): Promise<boolean> {
    await this.live?.ended.promise;
    return this.#ctx.storage.kv.delete(allowedMeanwhileKey);
  }

  /**
   * The effort for a question that names none: the least (`low`) for the
   * chat's first question, when it only greets (`isBareGreeting`), so a
   * "hi" is answered at once; else none, the model's own default. Never a
   * later question, whatever it says.
   */
  async #greetingEffort(text: string): Promise<"low" | undefined> {
    if (!isBareGreeting(text)) {
      return undefined;
    }
    return (await this.transcript.lastId()) === 0 ? "low" : undefined;
  }

  /**
   * Ends what the object holds of `live`, the chat's turn, however it
   * ended: its partial answer dropped while the chat is still its own,
   * so it never clears a next turn's, and its list told it runs
   * no more, before its asker hears it ended. What it used, the cache's
   * share included, is in its record (chat/turn-records.ts).
   */
  async endLive(live: LiveTurn): Promise<void> {
    Object.assign(this.shown, { partial: null, waiting: null });
    this.#surface.changed();
    live.underWay.resolve(false);
    live.ended.resolve();
    this.live = undefined;
    if (live.started) {
      await this.#surface.tellList?.();
    }
  }

  /**
   * After a restart a resumed turn has no live caller. Pi can clear the
   * held write before its next sync shows the turn running again, so the
   * list counts the active turn as soon as it stops waiting. Keep showing
   * it running until the sync has shown the last message.
   */
  runningForList(): boolean {
    return (
      this.shown.running ||
      ((this.live?.started === true ||
        this.#current?.activeTurn() !== undefined) &&
        this.#current?.waitsOnPerson() !== true)
    );
  }

  /** Sets why the last turn stopped (`shown.stopped`), kept beside `cutOffKey`. */
  keepStopped(stopped: ChatStop | null): void {
    if (this.erased() || (stopped === null && this.shown.stopped === null)) {
      return;
    }
    this.shown.stopped = stopped;
    if (stopped === null) {
      this.#ctx.storage.kv.delete(stoppedKey);
    } else {
      this.#ctx.storage.kv.put(stoppedKey, stopped);
    }
  }

  /** Keeps whether the turn runs and, while it doesn't, what it asks its person now (`asks`). */
  #keepRunning(): void {
    this.#ctx.storage.kv.put(
      runningKey,
      this.shown.running || (this.#current?.asks() ?? false)
    );
  }

  // The same display state that restores the spinner tells an idle chat
  // whether to reopen pi to read what it asks (`AskKind`), a search or a
  // routine. Only pi decides the call.
  asks(): AskKind | undefined {
    if (this.#current !== undefined) {
      return this.#current.asks();
    }
    const kept = this.#ctx.storage.kv.get<boolean | AskKind>(runningKey);
    return typeof kept === "string" ? kept : undefined;
  }

  /** The chat's turn not yet settled, if there is one (`ChatHarness.run`). */
  async activeTurn(): Promise<string | undefined> {
    return await this.work((harness) => harness.activeTurn());
  }

  /**
   * Whether a turn of the chat works now: one this object prepares or
   * runs, or pi's. A run parked on its person's decision works on nothing
   * (`ChatHarness.waitsOnPerson`), so it never keeps its chat from being
   * deleted or its person from being erased, which stop it and decline
   * what still waits, and wait for a write being sent (`erase`). What its
   * person's object asks before it
   * refuses for a chat its list shows running (chat/workspace.ts
   * `#healRunning`), as a restart just as a turn began leaves the list
   * told so with nothing under way; its list is told again too. None for
   * a chat this object doesn't hold.
   */
  async turnUnderWay(): Promise<boolean> {
    if ((await this.factsOrNone()) === undefined) {
      return false;
    }
    const { works, waits } = await this.work((harness) => ({
      works: harness.activeTurn() !== undefined,
      waits: harness.waitsOnPerson(),
    }));
    const underWay = (this.live !== undefined || works) && !waits;
    if (!underWay) {
      void this.#surface.tellList?.();
    }
    return underWay;
  }

  /**
   * Stops the turn under way, if there is one, or turn `turnId` as it
   * starts (`ChatHarness.abort`).
   */
  async abort(turnId?: string): Promise<void> {
    await this.work(async (harness) => {
      await harness.abort(turnId);
    });
  }

  /**
   * Deletes everything the chat's agent kept: the chat is being deleted,
   * or its person erased. Kept erased (`erasedKey`), so no call after
   * opens pi again. Asked while it runs, it waits for that erase and
   * answers as it does: it is marked erased only as it ends, so two at
   * once would both get through, each telling its surface (`erasing`).
   * Asking again after it failed erases again.
   */
  async erase(): Promise<void> {
    this.#erasure ??= (async () => {
      try {
        await this.#eraseOnce();
      } finally {
        this.#erasure = undefined;
      }
    })();
    await this.#erasure;
  }

  /** One erase (`erase`). */
  async #eraseOnce(): Promise<void> {
    // Erased already: its tables went with it, and nothing is left to do.
    if (this.#ctx.storage.kv.get(erasedKey) === true) {
      return;
    }
    // Its outbox is read below, made first for one that never held its chat.
    this.#migrate();
    this.erasing = true;
    this.#retireViewer();
    const opened = this.#opened;
    this.#opened = undefined;
    this.#current = undefined;
    if (opened !== undefined) {
      try {
        const harness = await opened;
        // At most `closeMs`, as a tool call that never answers holds both:
        // the object then resets, and the erase is asked again.
        await this.#withinOrReset(async () => {
          // What the chat waits on is declined with the rest the deletion
          // declines (`deleteOutside`), if its turn's end didn't.
          // Every turn, not one named: the chat is being erased.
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
    // Every event of the chat is in the log before its outbox goes, its
    // turns' records in core's database, as what they spent outlives the
    // chat, and its files' bytes go before their records: refused while one
    // can't, for its deletion to try again.
    const left =
      (await drainObjectOutbox(this.#env, this.#ctx.storage.sql, 0)) +
      (await this.#writeTurnRecords());
    if (left > 0) {
      throw internalErrors.create("internal.unexpected");
    }
    await this.#surface.erasing();
    await this.#ctx.storage.deleteAlarm();
    await this.#ctx.storage.deleteAll();
    this.#ctx.storage.kv.put(erasedKey, true);
    this.#surface.ended();
  }

  /**
   * What the chat's answers may hold: sent when it changed. As last read,
   * unless `fresh`: read from storage again, as a follow that begins reads
   * it.
   */
  provenance(fresh = false): ChatProvenance {
    if (fresh || this.#shownProvenance === undefined) {
      this.#shownProvenance = { sources: this.runs.sources() };
    }
    return this.#shownProvenance;
  }

  /**
   * What the chat worked on, the most recently first, as its followers
   * are sent it: as last read, unless `fresh` (`provenance`).
   */
  workedNow(fresh = false): ChatWork[] {
    if (fresh || this.#shownWorked === undefined) {
      this.#shownWorked = this.#worked.list();
    }
    return this.#shownWorked;
  }

  /** Counts a change of what waits, which its followers read again, and tells them. */
  #bump(count: "held"): void {
    this.shown[count] += 1;
    this.#ctx.storage.kv.put(heldKey, this.shown[count]);
    this.#surface.changed();
  }

  /**
   * Something of the chat waits for its person, or no longer does: a held
   * write, a connection or packages its agent asked for. Its followers
   * read them again.
   */
  async heldChanged(personId: string): Promise<void> {
    await this.ownedBy(personId);
    this.#bump("held");
  }

  /**
   * The chat's agent wrote `subject`'s draft in its code run `runId`, and
   * the write landed: it is the latest the chat worked on from now, in
   * that run's turn and step, while the run is open (as `codeRunOf`), and
   * its followers are sent what it worked on, which reads its draft
   * again: once a write, as it lands.
   */
  async draftWritten(
    personId: string,
    runId: string,
    subject: ChatSubject,
    /**
     * The build of an approved plan's: its next write goes over this one
     * (targets.ts).
     */
    built?: { approval: string; over: number; revision: number }
  ): Promise<void> {
    await this.ownedBy(personId);
    if (subject.kind === "app" && built !== undefined) {
      this.binding.buildWrote(built.approval, subject.id, built);
    }
    if (this.runs.admit(runId).call === "open") {
      this.#worked.keep(subject, this.runs.codeRunOf(runId));
      this.#shownWorked = undefined;
      this.#surface.changed();
    }
  }

  /** Whether the chat's turn checks the drafts it wrote now, past its answer. */
  async turnChecking(personId: string, checking: boolean): Promise<void> {
    await this.ownedBy(personId);
    this.shown.checking = checking;
    this.#surface.changed();
  }

  /**
   * Goes on with a turn a restart cut short, and with what sleeps till
   * now. An open that fails is tried again later (`#retry`), never by the
   * platform's own few retries of an alarm that throws.
   */
  async alarm(): Promise<void> {
    if (this.erased()) {
      return;
    }
    if (this.marks.dueNow(auditDestination) !== undefined) {
      await this.#drainAudit();
    }
    await this.#surface.chores();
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
      await this.work((harness) => {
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
    if (this.erased()) {
      return;
    }
    const failed = this.#failedOpens();
    if (failed < opensMost) {
      await this.#ctx.storage.setAlarm(Date.now() + backoffMs(failed));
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
    await this.#ctx.blockConcurrencyWhile(async () => {
      if (
        this.#current !== undefined ||
        this.#opened !== undefined ||
        this.erased()
      ) {
        return;
      }
      const name = this.#ctx.id.name ?? "";
      const running = this.#ctx.storage.kv.get(runningKey);
      // Kept first: the next open settles the turn as the Workspace shows it.
      this.#ctx.storage.kv.put(lostKey, true);
      this.#ctx.storage.kv.put(runningKey, false);
      this.shown.running = false;
      if (running === true || typeof running === "string") {
        this.keepStopped(
          turnStopReason(
            this.ref().chatId,
            agentErrors.create("agent.turn_lost")
          )
        );
      }
      this.#surface.changed();
      log.error("chat.gave_up", {
        chatSession: name,
        failedOpens: this.#failedOpens(),
      });
      // A fallback first: a notice that fails, or resets the object, leaves
      // an alarm that tells it again. One attempt, inside the block, with
      // no retry that could land after a later open said the turn runs.
      await this.#ctx.storage.setAlarm(Date.now() + backoffMs(opensMost));
      try {
        await this.#surface.turnLost();
      } catch (error) {
        log.error("chat.gave_up_untold", {
          chatSession: name,
          ...errorFields(error),
        });
        return;
      }
      await this.#ctx.storage.deleteAlarm();
    });
  }
}

/**
 * What lives outside a conversation of `person`'s being deleted, as `by`
 * asked, each step safe to repeat: its turns erased from their own Brain
 * (`eraseChat`, under `producer`), which also closes it there, so no turn
 * is handed over after; every write its agent holds declined at connect,
 * each recorded there, `declined` hearing how many as it goes, so a
 * repeat counts only what is left; every connection granted or asked for
 * in it revoked, so none outlives it; and every workflow start its agent
 * asked them to confirm dropped. What it kept itself is its object's to
 * erase after.
 */
export const deleteOutside = async (
  env: Env,
  {
    ref,
    person,
    by,
    producer,
  }: {
    ref: ChatRef;
    person: ConnectionPerson;
    by: AuditActor;
    producer: "chat" | "channel";
  },
  declined: (count: number) => void = () => {
    // Nobody counts them.
  }
): Promise<void> => {
  await eraseChat(env, person.userId, ref.chatId, producer);
  declined(await env.CONNECT.declineChatActions({ person, ...ref }));
  await revokeChatPermissions(
    env,
    { chat: ref },
    { userId: person.userId, actor: by },
    "chat_deleted"
  );
  await dropHeldStarts(env, { chat: ref });
};
