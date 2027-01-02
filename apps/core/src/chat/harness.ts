import { BACKGROUND_CONTEXT } from "@earendil-works/chord/context";
import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  Message,
  Model,
  UserMessage,
} from "@earendil-works/pi-ai";
import { createModels, createProvider } from "@earendil-works/pi-ai/models";
import type { MutableModels } from "@earendil-works/pi-ai/models";
import {
  AssistantEntry,
  CompactionEntry,
  ConversationBusy,
  createRegistry,
  defineDoc,
  defineDocFamily,
  Harness,
  InboxDoc,
  LiveDoc,
  ToolResultEntry,
  UserEntry,
} from "@earendil-works/pi-durable";
import type {
  Conversation,
  ConversationView,
  TaskId,
  Cursor,
  EntryId,
  EntryRecord,
  InboxItem,
  JsonObject,
  LiveState,
  ConversationRetryPolicy,
  Registry,
  SessionEnd,
  SettledSubmissionRecord,
  Storage,
  Submission,
  SubmissionDraft,
  SubmissionId,
  SubmissionRecord,
  TaskGraph,
  Tx,
  Wake,
} from "@earendil-works/pi-durable";
import { agentErrors } from "@grasp-os/shared/agent";
import { auditEventSchema } from "@grasp-os/shared/audit";
import type { AuditEvent } from "@grasp-os/shared/audit";
import type {
  ChatWaitingOf,
  ChatPartial,
  ChatReading,
  ChatQueued,
  ChatStop,
} from "@grasp-os/shared/chat";
import type { ChatFile, ChatPictureType } from "@grasp-os/shared/chat-files";
import type { KeptChatMake } from "@grasp-os/shared/chat-plans";
import { withinTime } from "@grasp-os/shared/deadline";
import { isExpectedError } from "@grasp-os/shared/errors";
import { errorFields, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import type {
  ChatQuestionCredential,
  ModelEffort,
  ModelErrorCode,
  ModelWait,
} from "@grasp-os/shared/models";
import { asksBeside, holdsMail } from "@grasp-os/shared/pasted-mail";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Identity } from "@grasp-os/shared/rpc";
import { chatSkillTitle } from "@grasp-os/shared/skills";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { z } from "zod";

import { memberOf } from "../auth/identity.ts";
import { readThinkingBrain } from "../brain/workspace.ts";
import {
  failurePasses,
  inputTokens,
  modelFailureOf,
  models,
} from "../models/models.ts";
import type { AdmittedSession, AgentModel } from "../models/models.ts";
import {
  modelCredentialSchema,
  sameCredential,
} from "../models/transport-connect.ts";
import type { CodeRunStatus } from "../platform/code-run-statuses.ts";
import { allInOrder } from "../platform/in-order.ts";
import { isChannelWorkspace } from "../platform/personal-workspace.ts";
import { holdsWhole } from "../teammates/knowledge.ts";
import { unquoted } from "./addresses.ts";
import { askSoul, SoulAnswered, waitsForAsk } from "./ask-soul.ts";
import type { Hears } from "./ask-soul.ts";
import { lastWordsOf, teammateNoteText, textOf } from "./assistant/agent.ts";
import type {
  CodeRunEnd,
  CodeTurn,
  QuestionBuilt,
  QuestionMention,
  QuestionSubject,
  TurnContext,
  TurnOutcome,
} from "./assistant/agent.ts";
import { apisFor } from "./assistant/apis.ts";
import { turnCheck } from "./assistant/builds.ts";
import {
  chatAgent,
  guardedStream,
  mailAnswererOf,
  mustWithhold,
  noteKind,
  noticeKind,
  changedConnections,
  deskExtension,
  questionContent,
  questionText,
  relayedStream,
  requestRefusal,
  runPart,
  withhold,
} from "./assistant/chat-agent.ts";
import type { ChatAgent } from "./assistant/chat-agent.ts";
import type {
  ChatCodeRuns,
  CodeRunOpening,
} from "./assistant/chat-code-runs.ts";
import { codeTimeoutMs } from "./assistant/code-mode.ts";
import {
  declineInConnect,
  heldCallOf,
  markIfNotEveryones,
} from "./assistant/connections.ts";
import type { TurnGuard } from "./assistant/conversation.ts";
import { guidesFor } from "./assistant/guides.ts";
import {
  isMessage,
  readAloneName,
  showThinkingName,
} from "./assistant/messages.ts";
import { readAlone } from "./assistant/read-alone.ts";
import { rememberTool } from "./assistant/remember.ts";
import { describeRun } from "./assistant/run-result.ts";
import type { OutsideRead } from "./assistant/run-result.ts";
import type { AgentScope } from "./assistant/scope.ts";
import { showThinking } from "./assistant/thinking.ts";
import { recallForTurn } from "./assistant/turn-recall.ts";
import type { TurnRecall } from "./assistant/turn-recall.ts";
import type { Audience } from "./audiences.ts";
import { sameSubject } from "./binding.ts";
import {
  isAskedKey,
  isRoutineKey,
  isCardAnswer,
  ProfileEntry,
  questionKind,
  ShownDoc,
} from "./entries.ts";
import type { HeldOutcome } from "./held/calls.ts";
import type { PendingWrite, PendingWriteRow } from "./held/pending-write.ts";
import {
  connectionAnswer,
  heldAskAgainMs,
  HeldDecided,
  heldAnswers,
  heldWaits,
  heldWaitsName,
} from "./held/steps.ts";
import type { HeldAnswer, HeldKept, HeldNote } from "./held/steps.ts";
import {
  WebSearchDecided,
  webCheckpoint,
  webDecisionEvent,
} from "./held/web-search.ts";
import { partialOf } from "./messages.ts";
import type { ShownBody, ShownBuilt } from "./messages.ts";
import { reactionsNoteText, sameRating } from "./reactions.ts";
import type { Reaction } from "./reactions.ts";
import { chatRefOf } from "./ref.ts";
import {
  carryOut,
  nothingNew,
  proposeRoutine,
  RoutineDecided,
  routineCheckpoint,
} from "./routine-proposals.ts";
import { byThemselves } from "./routines-rpc.ts";
import {
  builtKind,
  cutAttempt,
  questionDataOf,
  shownIn,
  shownOf,
  stoppedKind,
  turnKinds,
  unansweredKind,
  wentOnIn,
} from "./shown.ts";
import type { ShownRange } from "./shown.ts";
import { viewedSubject } from "./subjects.ts";
import { proposedBy } from "./teammate-name.ts";
import { hasDeskWork } from "./teammate-tools.ts";
import type { TypedBy } from "./teammate-tools.ts";
import { takeWorkFrom } from "./teammate-work.ts";
import type { DecidedWork } from "./teammate-work.ts";
import type { ChatTeammate } from "./teammate.ts";
import {
  answeredAtIn,
  asksPerson,
  messageIdOf,
  typedOf,
} from "./transcript.ts";
import type { ChatTranscript, ShownMessage, Typed } from "./transcript.ts";
import type { ChatTurn } from "./turn-records.ts";
import { turnStopError, turnStopReason } from "./turn.ts";

// A chat's turns on pi-durable (GRA-1529), in the chat's own object
// (session.ts): one Harness on the object's SQLite, its root
// conversation the chat's. Each turn installs the chat agent's extension
// (chat/assistant/chat-agent.ts) with what that turn runs with, behind the
// model gateway: one provider, the turn's admitted model, through which every
// request goes, summaries included, metered and audited as the chat's. pi
// stores the transcript, compacts it, and picks a turn cut short up again.
//
// This object owns the chat's turn, in one record (`TurnDoc`): claimed by
// `run` before anything is awaited, and refused while another is
// unsettled; set up and admitted again from it after a restart; settled
// once (`#settle`), by `run` or, for a turn nothing waits on, by the sync;
// its capture for the Brain delivered once after. One ordered sync
// (`#sync`) keeps what was committed in the chat's transcript
// (`ChatHost.transcript`), shows the answer streaming in, and delivers
// the capture; whether a turn runs its list hears from the chat's object
// (`ChatHost.show`). Once
// the chat holds a result it may no longer read, its context withholds it
// (`withhold` in chat/assistant/chat-agent.ts) before its next turn, and after
// a turn the guard stopped for it.

/**
 * What a chat's Harness needs of where it runs, and nothing else: on
 * Cloudflare its Durable Object (session.ts), the one host there is.
 */
export interface ChatHost {
  /** The chat's own storage for guide placement across pi compactions. */
  kv: DurableObjectStorage["kv"];
  /** Opens the storage pi keeps the chat in, again for each open. */
  storage: () => Promise<Storage>;
  /**
   * Wakes the host when `wake` says, to `resume`: only ever what
   * `ChatHarness.nextWake` says, pi's own wake with the Harness's.
   */
  arm: (wake: Wake) => void;
  /** Keeps the host up until `work` settles: work no call waits on. */
  waitUntil: (work: Promise<unknown>) => void;
  /** Keeps a settled turn's record until core's database has it (turn-records.ts). */
  keepTurnRecord: (record: ChatTurn) => void;
  /**
   * The chat's transcript as its person reads it (transcript.ts),
   * pi's entries, beside which the sync keeps what pi doesn't of them in
   * the transaction of its own cursor (`ShownDoc`).
   */
  transcript: ChatTranscript;
  /**
   * The transcript shows more, committed: what the chat's followers are
   * sent next (sockets.ts).
   */
  kept: () => void;
  /**
   * The turn's messages the transcript just kept, committed: what the
   * turn's asker gathers of them
   * (the memories its agent saved).
   */
  said: (messages: readonly ShownBody[]) => void;
  /**
   * Binds the files question `messageId` carried to it, in the caller's
   * transaction (file-records.ts `carry`).
   */
  carried: (messageId: number, fileIds: readonly string[]) => void;
  /** A ready file's card while its question waits in the inbox. */
  queuedFile?: (id: string) => ChatFile | undefined;
  /**
   * One of the chat's pictures whole, for its turn to show the model;
   * `undefined` for none, and for one larger than `maxBytes`, unread.
   */
  picture: (
    fileId: string,
    maxBytes: number
  ) => Promise<{ type: ChatPictureType; bytes: Uint8Array } | undefined>;
  /**
   * Shows the chat's followers what its turn is doing now, besides its
   * messages (sockets.ts): the answer being written, whether it
   * runs, the questions waiting, what its model request waits on.
   */
  show: (now: Partial<TurnShown>) => void;
  /**
   * The chat now waits on its person's decision on the write its turn's
   * code step `step` held (chat/held/steps.ts), its run parked on it: told once
   * a step, after what it said before it waits is kept.
   */
  parked: (step: string) => void;
  /**
   * A settled turn's capture for the Brain, with when the chat said
   * its answer: delivered at least once, so a retried call or a retire
   * that failed delivers it again. Throws to be delivered again.
   */
  captured: (
    capture: TurnCapture & {
      /** When the chat's own object kept the answer, in ms. */
      answeredAt: number;
    }
  ) => Promise<void>;
  /**
   * How the turn's waiting step stands changed (`ChatHarness.heldStep`):
   * the chat's followers read it again (`ChatWaits.step`).
   */
  heldChanged: () => void;
  /**
   * The chat's agent read what became of write `held` (`#heard`), or
   * won't, its run stopped with it declined: its step still shows as
   * connect decided it, until its person's next question.
   */
  heard: (held: PendingWriteRow) => void;
  /** What the chat keeps of its own beside pi (`ChatOwn`). */
  own: ChatOwn;
}

/**
 * The chat's own turn state, in its object beside pi: its code runs
 * (chat/assistant/chat-code-runs.ts), its turn's check, and the write it waits
 * on (chat/held/pending-write.ts).
 */
export interface ChatOwn {
  keepEvent: (event: AuditEvent) => void;
  webReads: Pick<
    ChatCodeRuns,
    "readAttachment" | "readUntrusted" | "heldSources" | "contextWithheld"
  >;
  /** Opens a code run of turn `turnId` (`ChatCodeRuns.open`): its ID. */
  openRun: (turnId: string, opening: CodeRunOpening) => string;
  /** The run of tool call `toolCallId`, whatever its record says (`ChatCodeRuns.of`). */
  runOf: (toolCallId: string) => string | undefined;
  /** Ends code run `runId` as `status`, with what it hands on. */
  endRun: (runId: string, status: CodeRunStatus) => Promise<CodeRunEnd>;
  /** What the turn of person `personId` may send now. */
  turnGuard: (personId: string) => Promise<TurnGuard>;
  /**
   * The teammate the chat is with, as person `personId` may have it now
   * (teammate.ts); none in any other chat. Refused once they may not
   * chat with it.
   */
  teammate: (personId: string) => Promise<ChatTeammate | undefined>;
  /** Refuses, as no such chat, anyone but the chat's person, and once it is gone. */
  ownedBy: (personId: string) => Promise<void>;
  /**
   * The turn's agent wrote a plan, in call `callId`, over revision `over` of
   * the chat's App's draft (binding.ts).
   */
  planWritten: (callId: string, over: number) => void;
  /** Records runs committed as withheld in pi's context (`WithheldDoc`). */
  contextWithheld: (runs: readonly string[]) => void;
  /** The write the chat waits on (chat/held/pending-write.ts). */
  write: PendingWrite;
  /**
   * Keeps what the held call of write `held` answered as a direct call's
   * answer is kept (`ChatCodeRuns.keepHeldAnswer`): under a run of its own,
   * which rests on all its step's run read too, and what that run hands on
   * as read from outside.
   */
  keepHeldAnswer: (
    held: PendingWriteRow,
    answered: HeldKept
  ) => { runId: string; readFrom: OutsideRead[] };
}

/**
 * The step whose write the chat waits on (`ChatHarness.heldStep`): its
 * calls by ID, how each stands read from connect as the chat's pages are
 * sent it (`ChatHeldStep`).
 */
export interface HeldStepCalls {
  step: string;
  calls: { id: string }[];
}

/** What a chat's turn shows its followers now, besides its messages. */
export interface TurnShown {
  partial: ChatPartial | null;
  running: boolean;
  queued: ChatQueued[];
  waiting: ModelWait | null;
  /** How far its call that reads many files is, if one does. */
  reading: ChatReading | null;
  /** Why the chat's last turn stopped short, if core stopped it (`#settle`). */
  stopped: ChatStop | null;
  /** Whether the chat's last turn ended cut off (`cutOffIn`). */
  cutOff: boolean;
  /**
   * Whether what cut it off passes by itself (models/models.ts
   * `failurePasses`).
   */
  passes: boolean;
}

/** One question of a chat, as its Workspace hands it over. */
export interface TurnRequest {
  /** The turn's ID: the request ID of its input, so a retry finds it. */
  turnId: string;
  /**
   * When its question reached the chat's Workspace, in ms since the epoch:
   * what the turn's record times from (`#recordOf`).
   */
  sentAt: number;
  scope: Omit<AgentScope, "runId">;
  /** Who pays for this turn, including after a restart. No secret material. */
  modelKey: AdmittedSession["key"];
  question: {
    text: string;
    /** Of `text`, what its person typed, where not all of it (`questionSchema`). */
    typed?: string;
    /** `<provider>/<model>`, one the deployment allows. */
    model: string;
    effort?: ModelEffort;
    /** The files it carries: their IDs and types. */
    files: { id: string; type: string }[];
    /** What its chat is about, by name. */
    subject?: QuestionSubject;
    /** What the person picked with `@` in it, each by name. */
    mentions?: QuestionMention[];
    /** What the chat was started to make, if it was, and still makes. */
    make?: KeptChatMake;
    /** Build it, said to the chat's plan: what core made of it (`ChatsApi.build`). */
    built?: QuestionBuilt;
    /**
     * The run its words rest on, where another chat of its person's asked it
     * (chat/assistant/conversation.ts `#takeHanded`).
     */
    handed?: string;
    /** The entry of the message it asks again (`questionDataOf`), where it does. */
    again?: number;
    /**
     * Asked in Plan mode (`ChatQuestion.planMode`): it reads what Plan
     * mode asks with it, and its entry keeps that it was. Its turn's
     * `scope` says so too (`AgentScope.plan`), which its tools go by.
     */
    plan?: true;
    /**
     * The key its page sent it with (`ChatQuestion.key`): kept in its
     * entry's data, never in what the model reads, and shown with it
     * (`ShownMessage.key`), so the page knows its question by it.
     */
    key?: string;
  };
  /**
   * The App or workflow its person had open beside the chat as they asked,
   * which the chat isn't about: told with the question in each request of
   * the turn (chat/assistant/chat-agent.ts `viewingShown`), read again by name,
   * for them, each time the turn is set up (`#setUp`). Kept here alone, for a
   * restart of the turn, until it settles (`#settle`): never in an entry, so no
   * later turn and no summary has it.
   */
  viewing?: ChatSubject;
  /**
   * Set for a continue (`ChatSession.continueTurn`): the turn picks up the
   * chat's last, which was cut off (`cutOffIn`), from what pi kept of it,
   * with pi's own continue, so nothing is asked again and no finished step
   * runs again. `question` is then the one it goes on from: its words and
   * the model and effort it goes on with. `after` is the chat's newest
   * entry as the continue is claimed (`#submit`), which its record reads
   * its entries after (`#factsRead`).
   */
  continues?: {
    after?: EntryId;
  };
  /**
   * What the chat had cost before a turn nobody is there for, in US dollars,
   * as the turn was claimed (`#submit`): what it may cost itself
   * (`unattendedMostUsd`) counts from there.
   */
  spentBefore?: number;
  /** A chat others share, which reads only what they all may. */
  shared: boolean;
  /**
   * Who is in a chat others share, as the turn was admitted for
   * (`chat_audiences`, kept from the platform's roster for the message):
   * with anyone Grasp can't name as a member in it, its recall reads
   * nothing (chat/assistant/turn-recall.ts). None in one's own; a shared chat's
   * turn without it recalls nothing.
   */
  audience?: Audience;
  /**
   * Whether the answer reaches the person alone, so the recall before the
   * question may hold what only they may read (their own store,
   * chat/assistant/turn-recall.ts): their own chat, in Grasp or their direct
   * message on a chat app, in a turn they started (workspace.ts,
   * `answersAlone`).
   */
  personal: boolean;
  context: TurnContext;
}

/**
 * What a turn's capture for the Brain holds, as its ChatSession delivers
 * it: how it ended, and the message it answered with, if any
 * (`Workspace.captureTurn`).
 */
export interface TurnCapture extends JsonObject {
  outcome: TurnOutcome;
  answerId: number | null;
}

/**
 * Why a turn stopped before it answered, when no model said so: one of the
 * chat's own reasons, or the gateway's code when it refused the turn as it
 * was set up again after a restart (its payer, provider or limit changed
 * meanwhile).
 */
export type TurnStop =
  | ModelErrorCode
  | "history_revoked"
  | "history_unchecked"
  | "unchecked"
  | "person_inactive"
  | "teammate_gone"
  | "teammate_paused"
  | "unreadable"
  | "overdue"
  | "spent"
  | "lost"
  | "held_unheard";

/**
 * What the one check of a held write of the chat answers
 * (`ChatHarness.heldChecked`): it may go (`goes`); not yet, nothing
 * declined (`later`); never, declined with its holder (`ended`); or its
 * holder holds it waiting no more, as it was decided (`decided`).
 */
export type HeldCheck = "goes" | "running" | "later" | "ended" | "decided";

/** What the one check of a held write reads besides the chat's own record. */
export interface HeldCheckOf {
  /** The person it waits for. */
  personId: string;
  /** Whether a code run of the chat is open, which may still keep it. */
  runOpen: boolean;
  /** The turn's guard, read only when its run is parked on the write. */
  guard: () => Promise<TurnGuard>;
}

/** How a turn ended, as its Workspace reads it. */
export interface TurnEnd {
  outcome: TurnOutcome;
  /** The model's last words: its answer, or where it stopped. */
  answer: string;
  /** Why it failed, in the gateway's words. */
  error?: string;
  stopped?: TurnStop;
}

/**
 * A question its person sent while the chat's turn ran, as its Workspace
 * hands it over to be queued into that turn (`ChatHarness.queueQuestion`).
 */
export interface QueuedQuestion {
  /** Its own ID, which the Workspace made: its request ID, so a retry finds it. */
  id: string;
  text: string;
  /** The files it carries: their IDs and types. */
  files: { id: string; type: string }[];
  subject?: QuestionSubject;
  mentions?: QuestionMention[];
  built?: QuestionBuilt;
  /** Asked in Plan mode: only into a turn in Plan mode (`queueQuestion`). */
  plan?: true;
  /** What its person has open: only into a turn asked with the same (`queueQuestion`). */
  viewing?: ChatSubject;
  /** The key its page sent it with, kept as its turn's own question's is. */
  key?: string;
  /** Model named by the queued question, used to detect personal-provider switches. */
  model?: string;
  /** Explicit payer chosen for the queued question, so payer changes never join an active turn. */
  credential?: ChatQuestionCredential;
}

const context = BACKGROUND_CONTEXT;

/** The provider every request of the chat goes through: the model gateway. */
const gateway = "grasp";

/**
 * How the request ID of a notice to turn `turnId` begins: pi keeps it with
 * the input, so the turn's last input is found by it (`#lastInputOf`).
 */
const noticeRequestPrefix = (turnId: string): string => `notice:${turnId}:`;

/** What a note's request ID (`note`) is kept under among pi's submissions. */
const noteRequestPrefix = "note:";

/**
 * A note to the chat's agent (`ChatHarness.note`): pi's write of
 * `content`, which no person is shown, taken once by `requestId`.
 */
const noteOf = (
  content: UserMessage["content"],
  requestId: string
): SubmissionDraft => ({
  type: "write",
  requestId: `${noteRequestPrefix}${requestId}`,
  entry: {
    kind: noteKind,
    model: [{ role: "user", content, timestamp: Date.now() }],
  },
});

/**
 * How the request ID of a question queued into turn `turnId` begins
 * (`ChatHarness.queueQuestion`), its own or sent again at once (`sendNow`): it is
 * one of the turn's inputs, found as a notice is (`#lastInputOf`).
 */
const queuedRequestPrefix = (turnId: string): string => `queued:${turnId}:`;

/**
 * Most checks of a turn's drafts (`turnCheck`, chat/assistant/builds.ts): as
 * the agent's instructions stop it once the same error comes back three
 * times, so a turn that can't fix its drafts spends no more on trying.
 */
const maxTurnChecks = 3;

/** What a turn that only showed its thinking is asked, once, before it ends. */
const wordsPlease =
  "You showed your thinking in a card, but wrote no answer. Now write your answer to the person in words.";

/**
 * Where a turn's checks of its drafts stand (`#wrapUp`): the round it is
 * at, and the drafts the last check read.
 */
interface TurnChecks {
  round: number;
  checked?: string;
}

/** Whether a chat's Harness has asked the model anything yet (`retryPolicy`). */
interface Asked {
  since: boolean;
}

/**
 * pi's retry of a turn's request, for one kind of failure only: a request
 * a restart cut off (an eviction, a deploy, a reset), which pi counts as a
 * failed attempt where pi 1.4 sent it again as it opened. It is sent again
 * at once, as before, and at most four times in a row, as before (pi 1.4
 * parked a request the fifth restart cut off). That one may have been
 * billed, as it could before.
 *
 * Every other failure comes from the model gateway, which retries what may
 * be retried (a rate limit, after the wait the provider asked for; never
 * what may have been billed) and says why a request failed in the end: pi
 * retrying that too would multiply the attempts and send again what may
 * have been billed. pi reads one policy for both, so it is on only until
 * the Harness starts a turn's request (the chat agent's `beforeRequest`),
 * or any answer, a summary's too, comes back failed: a restart opens a new
 * Harness, whose first act for a request a restart cut off is to count it
 * (pi's `interrupted`), before that request is sent again; and a summary
 * that answers meanwhile changes nothing. Once off, what the gateway
 * answers is final. Only a summary failing in that window, as a request
 * is cut off, makes the request end at its first cut.
 */
const retryPolicy = (asked: boolean): Partial<ConversationRetryPolicy> =>
  asked ? { enabled: false } : { enabled: true, maxRetries: 4, baseDelayMs: 0 };
// A summary a restart cut off alongside the request is sent again as it
// was (pi doesn't count it): it asks the model only after the request,
// which pi reserves first and which reads this policy at once.

/** How soon the object wakes to sync again after a sync failed (`nextWakeOf`). */
const syncRetryMs = 15_000;

/**
 * When a chat's object next wakes: when pi does (`wake`, `Harness.wake`),
 * and soon while its transcript is behind (`behind`). The one wake the
 * object is ever armed with (`ChatHarness.nextWake`).
 */
const nextWakeOf = (wake: Wake, behind: boolean): Wake => {
  if (!behind) {
    return wake;
  }
  const soon = Date.now() + syncRetryMs;
  return { ...wake, at: Math.min(wake.at ?? soon, soon) };
};

/**
 * The request ID of the note of what became of write `id`: told once,
 * by the task that waited on it or, with none, by the chat itself
 * (`ChatHarness.#react`).
 */
const decidedNoteOf = (id: string): string => `decided:${id}`;

/**
 * Whether `items`, pi's queue as commit `tx` reads it, still holds the
 * note of how its person decided a change (`decidedNoteOf`), which the
 * run has yet to read and answer.
 */
const decisionQueued = async (
  tx: Tx,
  items: readonly InboxItem[]
): Promise<boolean> => {
  const notes = items.filter(({ mode }) => mode === "write");
  const queued = await Promise.all(
    notes.map(async ({ id }) => await tx.submission(id))
  );
  return queued.some(
    (note) =>
      note?.requestId?.startsWith(
        `${noteRequestPrefix}${decidedNoteOf("")}`
      ) === true
  );
};

/**
 * Most a turn pi runs may go without pi committing anything (a word, a
 * step, a result), or a tool of it asking a model for more, before it is
 * stopped as overdue (`#watchdog`): past the
 * gateway's 15 minutes for one request, which streams as it goes, and any
 * code run's limit. A turn that keeps going is never stopped for it.
 */
const turnIdleMs = 20 * 60_000;

/** Most a turn may run however it goes: a turn calling tools without end. */
const turnMostMs = 4 * 60 * 60_000;

/**
 * Most a turn nobody is there for (`AgentScope.unattended`) may cost, in
 * US dollars at list prices: it stops before its next request, for its
 * person to continue. That turn is theirs, so it has no such end.
 */
const unattendedMostUsd = 5;

/** Most reading who pays for a queued question may take (`queueQuestion`). */
const payerReadMs = 10_000;

/**
 * `turnIdleMs`, or less where tests set `CHAT_TURN_IDLE_MS`; never set in
 * wrangler.jsonc.
 */
const turnIdleOf = (env: Pick<Env, "CHAT_TURN_IDLE_MS">): number => {
  const set = Number(env.CHAT_TURN_IDLE_MS);
  return Number.isInteger(set) && set > 0 ? set : turnIdleMs;
};

/**
 * The chat's turn: the one record of it, under way or the last. Written
 * as the turn is claimed (`#take`), before anything else of it, so a turn
 * this object holds no record of never ran; settled once (`#settle`), its
 * request then kept without what it read (its memory), which only a turn
 * under way needs. `answerId` is the message it answered with, as the
 * chat's own transcript keeps it. `captureOwed` while the settled turn's capture
 * (`CaptureDoc`) waits to be delivered: a sync that shows it after the turn
 * settled names its answer there, in the same commit.
 */
interface TurnRecord extends JsonObject {
  request: string;
  ended: boolean;
  answerId: number | null;
  captureOwed: boolean;
  /** When the turn was claimed: 0 while the record holds none. */
  startedAt: number;
  /**
   * How long its run waited on its person's decision on a write its code
   * held (chat/held/steps.ts `heldWaits`), in ms: no time it worked.
   */
  waitedMs: number;
  /**
   * The last accepted turn's record (JSON, without `previous`), kept across
   * claiming a new turn until pi accepts or settles it, so a failure or
   * restart before submission restores the prior turn and its scope.
   */
  previous: string | null;
}

/**
 * What the chat's object saw of its turn under way as it went, for the
 * turn's record (`#recordOf`): when its first model request went out,
 * its first token came, and its first text reached the chat's
 * Workspace; what each request used as the gateway charged it, its
 * summaries' too, cancelled ones included (models/models.ts `chargedAnswer`);
 * and what the gateway told it of fallbacks and rate limits
 * (`ModelWait`). Only in memory: after a restart, only what came since.
 */
interface Pace {
  turnId: string;
  /** Whether a restart cut the turn short, so its times are unknown. */
  resumed: boolean;
  firstRequestAt?: number;
  firstTokenAt?: number;
  firstTextAt?: number;
  /** Prompt tokens with the cache's, as the gateway counts them. */
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** US dollars at list prices. */
  cost: number;
  fallbacks: number;
  rateLimitWaits: number;
  rateLimitWaitMs: number;
  /** When the rate limit waited out now began. */
  waitingSince?: number;
}

const paceOf = (turnId: string, resumed: boolean): Pace => ({
  turnId,
  resumed,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  cost: 0,
  fallbacks: 0,
  rateLimitWaits: 0,
  rateLimitWaitMs: 0,
});

/**
 * `events`, one request's to `model`, passed on as they come
 * (`relayedStream`): `first` told as the first token comes (the first
 * delta of text, thinking or a tool call), and `last` given the response
 * it ended with, answered or failed.
 */
const tapped = (
  model: Model<Api>,
  events: AssistantMessageEventStream,
  first: () => void,
  last: (response: AssistantMessage) => void
): AssistantMessageEventStream =>
  relayedStream(model, async (push) => {
    let seen = false;
    for await (const event of events) {
      if (!seen && event.type.endsWith("_delta")) {
        seen = true;
        first();
      }
      if (event.type === "done") {
        last(event.message);
      } else if (event.type === "error") {
        last(event.error);
      }
      push(event);
    }
  });

/**
 * The end of the turn that settles as failed because restarts cut it off
 * too often (`#endOf`), told apart in its record.
 */
const cutOffTooOften = "Restarts cut the turn off too often for it to go on.";

/** Why a settled turn stopped short, as its person reads it; null when it didn't. */
const settledStop = (
  chatId: TurnRequest["scope"]["chatId"],
  end: TurnEnd | undefined
): ChatStop | null =>
  end?.stopped === undefined
    ? null
    : turnStopReason(chatId, turnStopError(end.stopped));

/**
 * Why a turn that ended as `end` failed, for its record: what stopped it
 * (`TurnStop`), restarts, or the gateway's code for its failure
 * (models/models.ts `modelFailureOf`). None for a turn that answered or was
 * cancelled.
 */
const failureCodeOf = (end: TurnEnd): string | null => {
  if (end.stopped !== undefined) {
    return end.stopped;
  }
  if (end.outcome !== "failed") {
    return null;
  }
  return end.error === cutOffTooOften
    ? "chat.cut_off"
    : modelFailureOf(end.error);
};

/** A turn just settled with its end, what its record holds (`#record`). */
interface SettledTurn {
  request: TurnRequest;
  end: TurnEnd;
  /** The chat's newest entry as it settled: the last its facts read. */
  upTo: EntryId | undefined;
  /** What this object saw of it, if it is the turn it saw. */
  pace: Pace | undefined;
  /** How long it waited on its person (`TurnRecord.waitedMs`). */
  waitedMs: number;
}

/** What the turn's committed entries say of it, for its record. */
interface TurnFacts {
  tools: Record<string, { calls: number; ms: number }>;
  retries: number;
  stopReason: string | null;
  compacted: boolean;
  /** Questions queued into it (`queueQuestion`) that pi placed. */
  queued: number;
}

const TurnDoc = defineDoc<TurnRecord>({
  kind: "grasp.turn",
  version: 1,
  scope: "session",
  initial: () => ({
    request: "",
    ended: true,
    answerId: null,
    captureOwed: false,
    startedAt: 0,
    waitedMs: 0,
    previous: null,
  }),
  checkpointWhen: () => true,
});

/**
 * A settled turn's capture for the Brain, owed until it is delivered
 * (`#deliver`), by its turn's ID: a later turn never takes its place.
 */
const CaptureDoc = defineDocFamily<TurnCapture, TurnCapture>({
  kind: "grasp.capture",
  version: 1,
  scope: "session",
  family: true,
  initial: (owed) => owed,
  checkpointWhen: () => true,
});

/**
 * What a turn another chat of its person's asked came to, for that chat
 * (ask-soul.ts).
 */
interface AskedEnd extends JsonObject {
  /** What it cost, in US dollars. */
  usd: number;
  /** Why it stopped short, in core's own words; null when it didn't. */
  why: string | null;
}

/**
 * Kept as such a turn settles (`#settle`), by its turn's ID: who asked may
 * look only once its person has said something else there, whose turn takes
 * its place in `TurnDoc`.
 */
const AskedEndDoc = defineDocFamily<AskedEnd, AskedEnd>({
  kind: "grasp.asked-end",
  version: 1,
  scope: "session",
  family: true,
  initial: (end) => end,
  checkpointWhen: () => true,
});

/** Why a turn that ended as `end` stopped short, for the chat that asked it. */
const whyShort = (end: TurnEnd | undefined): string | null => {
  if (end?.stopped !== undefined) {
    return turnStopError(end.stopped).message;
  }
  return end?.outcome === "cancelled" ? "The person stopped it there." : null;
};

/**
 * What a sequential tool of the turn's may ask its person, by the signal it
 * sleeps on. pi sleeps the tool itself, so its ordinary result (a search's
 * citation IDs and provenance) survives the answer.
 */
const askKinds: Readonly<Record<string, AskKind | undefined>> = {
  [WebSearchDecided.name]: "webSearch",
  [RoutineDecided.name]: "routine",
};
export type AskKind = "webSearch" | "routine";
type HeldAsk = ChatWaitingOf<"webSearch"> | ChatWaitingOf<"routine">;

// Keep each decision with its signal. A restart before the chat's outbox
// takes it repeats delivery with the same event ID.
const WebDecisionsDoc = defineDoc<{ events: string[] }>({
  kind: "grasp.web-decisions",
  version: 1,
  scope: "session",
  initial: () => ({ events: [] }),
  checkpointWhen: () => true,
});

/**
 * The turn its person stopped last, by its ID: a stop that came before
 * the turn submitted its question stops it once it has, through a restart
 * too. pi withdraws only a queued submission, and a turn's question is
 * never queued (`whenBusy: "reject"`).
 */
const StoppedDoc = defineDoc<{ turnId: string }>({
  kind: "grasp.stopped",
  version: 1,
  scope: "session",
  initial: () => ({ turnId: "" }),
  checkpointWhen: () => true,
});

/**
 * What was decided on their messages as work for the Soul the chat is with
 * (`takeWork`): which was decided last not to be kept as that, and which gave
 * it work last, kept or not. Each by its entry, or by that of the message it
 * asks again (`questionDataOf`), and no word of it. Decided once: a restart, a
 * continue and a message asked again go by it, as the next answer could be
 * another and they said nothing new. One that is to be kept is only in
 * `closed`: it is judged again where its role couldn't be written. Nothing is
 * kept of one nobody could judge. The Soul's desk goes by it too
 * (`#sinceWork`).
 */
const WorkAskedDoc = defineDoc<{
  settled: number | null;
  closed: number | null;
}>({
  kind: "grasp.work-asked",
  version: 1,
  scope: "session",
  initial: () => ({ settled: null, closed: null }),
  checkpointWhen: () => true,
});

/** What a Build it shows of what core made (`QuestionBuilt`), with no part left undefined. */
const shownBuilt = ({ plan, app, workflow }: QuestionBuilt): ShownBuilt => ({
  plan,
  ...(app === undefined ? {} : { app }),
  ...(workflow === undefined ? {} : { workflow }),
});

const isAgentSetup = (request: TurnRequest) =>
  request.question.make?.kind === "agent" ||
  request.context.make?.kind === "agent";

/**
 * What the turn's prompt and tools go by: its context, with what the chat
 * was started to make and the guides it needs (chat/assistant/guides.ts), going
 * by `history`, the chat's context as the turn starts.
 */
const contextOf = (
  { context: turn, question }: TurnRequest,
  history: readonly Message[],
  kv: ChatHost["kv"]
): TurnContext => {
  const { make } = question;
  const going: TurnContext = {
    ...turn,
    ...(make === undefined ? {} : { make }),
  };
  return { ...going, guides: guidesFor(question, going, history, kv) };
};

/**
 * A question as pi takes it: its content for the model (`questionContent`)
 * and the entry the chat shows it by, with what that keeps besides
 * (`questionDataOf`).
 */
const questionInput = (
  question: Pick<
    TurnRequest["question"],
    | "text"
    | "typed"
    | "files"
    | "subject"
    | "mentions"
    | "make"
    | "built"
    | "plan"
    | "handed"
    | "again"
    | "key"
  >,
  reactions: readonly Reaction[],
  recall?: TurnRecall,
  connected?: string
) => ({
  type: "input" as const,
  content: questionContent(
    question.text,
    question.files,
    recall,
    {
      subject: question.subject,
      mentions: question.mentions,
      make: question.make,
      built: question.built,
      plan: question.plan,
      routine: isRoutineKey(question.key),
      asked: isAskedKey(question.key),
    },
    connected,
    reactions.length === 0 ? undefined : reactionsNoteText(reactions),
    question.handed
  ),
  entry: {
    kind: questionKind,
    data: {
      files: question.files.map(({ id }) => id),
      // Keep only the presentation, never a member's role or teams.
      ...(question.mentions !== undefined && question.mentions.length > 0
        ? {
            mentions: question.mentions.map((mention) => ({
              kind: mention.kind,
              id: mention.id,
              label:
                mention.kind === "skill"
                  ? chatSkillTitle(mention.name, mention.provider)
                  : mention.name,
              ...("provider" in mention && mention.provider !== undefined
                ? { provider: mention.provider }
                : {}),
              ...(mention.kind === "agent" && mention.face !== undefined
                ? { face: mention.face }
                : {}),
              ...(mention.kind === "connector" && mention.hasLogo
                ? { hasLogo: true }
                : {}),
            })),
          }
        : {}),
      // Its page's key: with the question, never in its content.
      ...(question.key === undefined ? {} : { key: question.key }),
      ...(question.typed === undefined ? {} : { typed: question.typed }),
      // Whose words they are: the run they rest on, of another chat.
      ...(question.handed === undefined ? {} : { handed: question.handed }),
      // In the commit that places it, so what goes by the message it asks
      // again is never without it.
      ...(question.again === undefined ? {} : { again: question.again }),
      // Shown with the question, as asked in Plan mode.
      ...(question.plan === undefined ? {} : { plan: true }),
      // Shown with the person's Build it, as what it built.
      ...(question.built === undefined
        ? {}
        : { built: shownBuilt(question.built) }),
      // Known to the model once this question is in the chat (`#keep`).
      ...(reactions.length === 0
        ? {}
        : {
            reactions: reactions.map(({ messageId, rating }) => ({
              messageId,
              rating: rating === null ? null : { ...rating },
            })),
          }),
      ...(recall === undefined
        ? {}
        : {
            recall: {
              runId: recall.runId,
              callId: recall.callId,
              query: recall.query,
              status: recall.status,
            },
          }),
    },
  },
});

/**
 * What of a question its person says themselves: nothing they quote, nor any of
 * a routine's task they didn't type whole (routines.ts `typedInTask`).
 */
const ownWordsOf = (
  message: Parameters<typeof questionText>[0],
  { typed }: ReturnType<typeof questionDataOf>
): string => {
  const text = questionText(message);
  return typed === undefined || typed === text ? unquoted(text).trim() : "";
};

/** A turn's request, as `TurnDoc` keeps it: our own JSON, checked as an object. */
const turnRequestSchema = z.custom<TurnRequest>(
  (value) => typeof value === "object" && value !== null
);

/** A saved prior `TurnRecord` held in `TurnRecord.previous`. */
const turnRecordSchema = z.custom<TurnRecord>(
  (value) =>
    typeof value === "object" &&
    value !== null &&
    "request" in value &&
    typeof value.request === "string"
);

/** Whether two questions were asked with the same open beside the chat, or with nothing. */
const sameViewing = (
  a: ChatSubject | undefined,
  b: ChatSubject | undefined
): boolean =>
  a === undefined || b === undefined ? a === b : sameSubject(a, b);

/** The request a turn's record holds, if it holds one. */
const requestOf = (
  turn: Readonly<Pick<TurnRecord, "request">>
): TurnRequest | undefined =>
  turn.request === ""
    ? undefined
    : turnRequestSchema.parse(JSON.parse(turn.request));

/** The prior accepted turn record saved on `turn`, if any. */
const previousOf = (turn: Readonly<TurnRecord>): TurnRecord | undefined =>
  typeof turn.previous === "string" && turn.previous !== ""
    ? turnRecordSchema.parse(JSON.parse(turn.previous))
    : undefined;

/**
 * The chat's last turn, by its record's ID, and its last input pi keeps
 * (`ChatHarness.#lastInputOf`): what `cutOffIn` reads.
 */
interface LastInput {
  turnId: string;
  input: SubmissionId;
}

/**
 * Whether the chat's last turn, as its record (`turn`) holds it, ended cut
 * off: settled, its last input (`last`) among those of pi's last run, which
 * ended short of an answer (`live`, pi's `runFailure`: what pi's continue
 * picks up), neither because a continue found nothing to answer nor by its
 * person's stop (`stopped`). A model that failed, a restart, a check that
 * stopped the turn all count. Not a run that failed before a question
 * queued into the turn was answered in a run of its own: pi keeps the
 * failure through a run it starts as the failed one ends. What a continue
 * needs (`#submit`), and what the page offers Continue for.
 */
const cutOffIn = (
  turn: Readonly<TurnRecord> | undefined,
  stopped: Readonly<{ turnId: string }> | undefined,
  live: Readonly<LiveState> | undefined,
  last: LastInput | undefined
): boolean => {
  const turnId = turn === undefined ? undefined : requestOf(turn)?.turnId;
  return (
    turnId !== undefined &&
    turn?.ended === true &&
    last?.turnId === turnId &&
    live?.run === undefined &&
    live?.runFailure !== undefined &&
    live.runFailure.reason !== "nothing_to_answer" &&
    live.runFailure.inputs.includes(last.input) &&
    stopped?.turnId !== turnId
  );
};

/**
 * Whether a turn whose last input settled as `settled` asked the model
 * nothing: a continue that found nothing to answer (pi's
 * `nothing_to_answer`). It settles with no end, so it keeps no record and
 * owes no capture.
 */
const askedNothing = (settled: SettledSubmissionRecord): boolean =>
  settled.status === "unanswered" && settled.reason === "nothing_to_answer";

/**
 * What the chat reads of `pi.live`: pi's run, present exactly while the
 * agent is at work; and the partial answer, if there is one.
 */
const liveSchema = z.object({
  run: z.object({}).optional(),
  tools: z
    .array(
      z.object({
        callId: z.string(),
        name: z.string(),
        status: z.string(),
        taskId: z
          .custom<TaskId>((value) => typeof value === "number")
          .optional(),
        details: z.unknown().optional(),
      })
    )
    .optional(),
  generation: z
    .object({
      message: z
        .custom<AssistantMessage>(
          (value) =>
            typeof value === "object" &&
            value !== null &&
            isMessage(value) &&
            value.role === "assistant"
        )
        .optional(),
    })
    .optional(),
});

/**
 * What a call of `readAlone` tells as it runs (chat/assistant/read-alone.ts).
 */
const readingSchema = z.object({ read: z.number(), of: z.number() });

/** How far the call that reads many files now is, by `live`; `null` while none says. */
const readingOf = (live: z.infer<typeof liveSchema>): ChatReading | null => {
  for (const { callId, name, status, details } of live.tools ?? []) {
    const told = readingSchema.safeParse(details);
    if (name === readAloneName && status === "running" && told.success) {
      return { callId, ...told.data };
    }
  }
  return null;
};

/**
 * What the chat reads of `pi.inbox`: the inputs pi holds for the next
 * boundary, oldest first. A queued question (`ChatHarness.queueQuestion`) is one
 * placed as a question's entry, its content as `questionContent` made it:
 * text alone.
 */
const inboxItemSchema = z.object({
  id: z.custom<SubmissionId>((value) => typeof value === "number"),
  mode: z.string(),
  content: z
    .union([
      z.string(),
      z.array(z.object({ type: z.literal("text"), text: z.string() })),
    ])
    .optional(),
  entry: z.object({ kind: z.string(), data: z.json().optional() }).optional(),
});

/** A question pi holds queued for the turn, as `pi.inbox` has it. */
interface InboxQuestion {
  id: SubmissionId;
  content: string | { type: "text"; text: string }[];
  data: z.infer<ReturnType<typeof z.json>> | undefined;
}

/** The questions queued in `inbox` (`pi.inbox`), oldest first. */
const inboxQuestionsOf = (inbox: unknown): InboxQuestion[] => {
  const items: unknown =
    typeof inbox === "object" && inbox !== null
      ? Reflect.get(inbox, "items")
      : undefined;
  // Each on its own: an item of another shape hides none of the rest.
  const each: readonly unknown[] = Array.isArray(items) ? items : [];
  return each.flatMap((item) => {
    const parsed = inboxItemSchema.safeParse(item);
    if (!parsed.success) {
      return [];
    }
    const { id, mode, content, entry } = parsed.data;
    return mode !== "write" &&
      content !== undefined &&
      entry?.kind === questionKind
      ? [{ id, content, data: entry.data }]
      : [];
  });
};

const inboxText = ({ content }: InboxQuestion): string =>
  questionText({ role: "user", content, timestamp: 0 });

/** Look up the cards only when the queue changes, never on every streamed token. */
const queuedOf = (question: InboxQuestion, host: ChatHost): ChatQueued => {
  const { files: ids, mentions, key } = questionDataOf(question.data);
  const files = ids.flatMap((id) => host.queuedFile?.(id) ?? []);
  return {
    id: String(question.id),
    text: inboxText(question),
    ...(key === undefined ? {} : { key }),
    ...(files.length === 0 ? {} : { files }),
    ...(mentions === undefined ? {} : { mentions }),
  };
};

/**
 * Times the thinking of the response streaming in, from its partial as
 * pi's live state has it at each commit: from when its last part is a
 * thought to when it writes or calls, or ends, the parts' times added up.
 * To the grain of pi's commits of the stream: a thought that came and went
 * between two of them took no time. A response a restart cut short has none:
 * one under way already as the clock starts isn't timed.
 */
const thinkingClock = () => {
  let started = false;
  let ms: number | undefined;
  let since: number | undefined;
  const stop = (): void => {
    if (since !== undefined) {
      ms = (ms ?? 0) + Date.now() - since;
      since = undefined;
    }
  };
  return {
    see: (partial: AssistantMessage): void => {
      if (!started) {
        return;
      }
      if (partial.content.some(({ type }) => type === "thinking")) {
        ms ??= 0;
      }
      const part = partial.content.at(-1)?.type;
      if (part === "thinking") {
        since ??= Date.now();
      } else if (part !== undefined) {
        stop();
      }
    },
    /** The response's thinking time so far: none if it hasn't thought. */
    soFar: (): number | undefined =>
      since === undefined ? ms : (ms ?? 0) + Date.now() - since,
    /** No response is under way: the next is seen from its start. */
    start: (): void => {
      started = true;
    },
    /** The response's thinking time, now it ended: none if it didn't think. */
    take: (): number | undefined => {
      stop();
      const taken = ms;
      ms = undefined;
      return taken;
    },
  };
};

/**
 * pi's `restartLimit`: its own, or fewer where tests set
 * `CHAT_RESTART_LIMIT`; never set in wrangler.jsonc.
 */
const restartLimitOf = (
  env: Pick<Env, "CHAT_RESTART_LIMIT">
): { restartLimit?: number } => {
  const set = Number(env.CHAT_RESTART_LIMIT);
  return Number.isInteger(set) && set > 0 ? { restartLimit: set } : {};
};

/** The brain as `personId` may read it now: what a step of thinking may name. */
const brainOf = async (env: Env, personId: string) => {
  const person = await memberOf(env, personId);
  if (person === undefined) {
    throw permissionErrors.create("permission.person_inactive");
  }
  return await readThinkingBrain(env, person);
};

/** pi's record of a task, as `Harness.getTask` reads it. */
type TaskRecordOf = NonNullable<Awaited<ReturnType<Harness["getTask"]>>>;

/** Whether pi's record of `task` is the task that waits on held write `id`. */
const isWaitFor = (task: TaskRecordOf, id: string): boolean => {
  const { input } = task;
  return (
    task.kind === heldWaitsName &&
    typeof input === "object" &&
    input !== null &&
    !Array.isArray(input) &&
    input.id === id
  );
};

/**
 * Whether pi's record of `task` is the task that waits on held write `id`
 * (chat/held/steps.ts `heldWaits`), still waiting: its input this write, not
 * abort-marked, and asleep on `HeldDecided`, or pending or running as it
 * asks connect after the write.
 */
const waitsOn = (task: TaskRecordOf, id: string): boolean => {
  const { state } = task;
  if (!isWaitFor(task, id) || task.abortRequested) {
    return false;
  }
  // Asking connect after it: pending or running. Waiting on a child, or
  // ending, it waits no more.
  if (state.status === "pending" || state.status === "running") {
    return true;
  }
  return (
    state.status === "sleeping" &&
    (state.signals ?? []).some(({ signal }) => signal === HeldDecided.name)
  );
};

/**
 * The `HeldDecided` key that wakes the waiting task `task`, as pi's record
 * of it says: the one it sleeps on, or, asking connect, the one it sleeps
 * on next (its checkpoint's), which pi keeps for that sleep. None once it
 * neither sleeps nor asks.
 */
const wakeKeyOf = (task: TaskRecordOf): string | undefined => {
  const { state } = task;
  if (state.status === "sleeping") {
    return state.signals?.find(({ signal }) => signal === HeldDecided.name)
      ?.key;
  }
  if (state.status !== "pending" && state.status !== "running") {
    return undefined;
  }
  const { checkpoint } = state;
  return typeof checkpoint === "object" &&
    checkpoint !== null &&
    !Array.isArray(checkpoint) &&
    typeof checkpoint.key === "number"
    ? String(checkpoint.key)
    : undefined;
};

/** Why `error` stopped a turn, as the hook or the turn's setup said it. */
const stopOf = (error: unknown): TurnStop => {
  if (!isExpectedError(error)) {
    return "unreadable";
  }
  const refused = modelErrors.codeOf(error);
  if (refused !== undefined) {
    return refused;
  }
  switch (error.code) {
    case "agent.history_revoked": {
      return "history_revoked";
    }
    case "agent.history_unchecked": {
      return "history_unchecked";
    }
    case "agent.turn_unchecked":
    case "agent.erasure_unchecked": {
      return "unchecked";
    }
    case "permission.person_inactive": {
      return "person_inactive";
    }
    case "teammate.not_found": {
      return "teammate_gone";
    }
    case "teammate.paused": {
      return "teammate_paused";
    }
    case "agent.held_unheard": {
      return "held_unheard";
    }
    case "agent.turn_spent": {
      return "spent";
    }
    case "agent.turn_lost": {
      return "lost";
    }
    default: {
      return "unreadable";
    }
  }
};

/**
 * Turn `request`'s record (turn-records.ts), as it was done at `doneAt`:
 * its times from when its question reached the Workspace (`sentAt`), as
 * its object saw them (`Pace`), none for one a restart cut short, and
 * none of the time it waited on its person (`waitedMs`); what its
 * requests used, as the gateway charged them; and what its entries say.
 */
const recordOf = (
  {
    request,
    end,
    pace,
    waitedMs,
  }: { request: TurnRequest; end: TurnEnd; pace: Pace; waitedMs: number },
  sentAt: number,
  doneAt: number,
  facts: TurnFacts | undefined
): ChatTurn => {
  const { scope, question } = request;
  // The Workspace's clock and the object's: Cloudflare's, kept in step to
  // well under the times measured, never below none.
  const since = (at: number | undefined): number | null =>
    pace.resumed || at === undefined ? null : Math.max(0, at - sentAt);
  return {
    id: request.turnId,
    ...chatRefOf(scope),
    surface: scope.via ?? "web",
    model: question.model,
    effort: question.effort ?? null,
    sentAt: new Date(sentAt),
    firstRequestMs: since(pace.firstRequestAt),
    firstTokenMs: since(pace.firstTokenAt),
    firstTextMs: since(pace.firstTextAt),
    doneMs: Math.max(0, doneAt - sentAt - waitedMs),
    inputTokens: pace.inputTokens,
    outputTokens: pace.outputTokens,
    cacheReadTokens: pace.cacheReadTokens,
    cacheWriteTokens: pace.cacheWriteTokens,
    cost: pace.cost,
    tools: facts?.tools ?? {},
    retries: facts?.retries ?? 0,
    fallbacks: pace.fallbacks,
    rateLimitWaits: pace.rateLimitWaits,
    rateLimitWaitMs: pace.rateLimitWaitMs,
    stopReason: facts?.stopReason ?? null,
    outcome: end.outcome,
    code: failureCodeOf(end),
    compacted: facts?.compacted ?? false,
    queued: facts?.queued ?? 0,
    resumed: pace.resumed,
  };
};

/** How the note of a decided write begins (`decidedNote`). */
const decidedLead =
  "The person decided the changes your code asked their OK for. How each went, as data:";

/**
 * What the chat's agent is told once it is known what became of the
 * write its code step held (`ChatHarness.#react`): its answer, as data,
 * in the shape a step's result gives held calls (chat/assistant/run-result.ts
 * `describeRun`), redacted. An answer that rests on a read is a run of
 * its own (`ran`, chat/assistant/chat-agent.ts `runPart`), which rests on all
 * its step's run read too, with what it read from outside: withheld from the
 * model once the chat can no longer read anything either read, by a revocation
 * or an erasure alike. One that rests on none (declined, its day over, of
 * unknown outcome) is told as it is.
 */
const decidedNote = (
  held: HeldAnswer,
  ran?: { runId: string; readFrom: readonly OutsideRead[] }
): UserMessage["content"] =>
  ran === undefined
    ? `<decided>\n${decidedLead}\n${describeRun({ status: "completed" }, [], [held])}\n</decided>`
    : [
        { type: "text", text: decidedLead },
        runPart(
          "decided",
          ran.runId,
          describeRun({ status: "completed" }, ran.readFrom, [held])
        ),
      ];

export class ChatHarness {
  readonly #host: ChatHost;
  /** Its host's name for it, in what it logs. */
  readonly #name: string;
  readonly #env: Env;
  readonly #storage: Storage;
  readonly #harness: Harness;
  readonly #conversation: Conversation;
  readonly #registry: Registry;
  readonly #models: MutableModels;
  /** What the chat has read from, as of the last request's guard. */
  #sources: string[] = [];
  /** Why the turn under way was stopped, if it was. */
  #stopped: TurnStop | undefined;
  /**
   * The runs the turn's guard last found withheld (`#guard`): what a turn
   * it stopped for them withholds once it ended. A check that failed
   * leaves it as it was, so nothing is withheld for good for an outage.
   */
  #withheldSeen: readonly string[] = [];
  /** Whether this Harness has asked the model anything (`retryPolicy`). */
  readonly #asked: Asked;
  /** The routine whose answer is being taken, or was last (`decideRoutine`). */
  #answering: string | undefined;
  /**
   * The turn a `run` takes now, from its first step: the one question the
   * object takes at a time. A call for the same turn waits on its end.
   */
  #taking: { turnId: string; end: Promise<TurnEnd> } | undefined;
  /**
   * The chat's turn not yet settled, as its record holds it (`TurnDoc`),
   * claimed in memory at once by `run`: the chat takes no other meanwhile.
   */
  #active: string | undefined;
  /** Whether pi runs the agent now (`pi.live.run`). */
  #running = false;
  /**
   * The turn set up again as pi opened (`setUpStored`), for `resume` to
   * take up at once.
   */
  #setUpAgain: TurnRequest | undefined;
  /**
   * Whether this Harness took up what the chat owes as it opened
   * (`#opened`): once, on its first `resume`, never on an alarm's.
   */
  #resumed = false;
  /**
   * When the turn under way last began to run here, should that be after
   * it was claimed: as its step woke from waiting on its person, or as
   * this object took it up after a restart. What `turnMostMs` counts
   * from, so a wait of days is no running time (`#watchdog`).
   */
  #runningSince: number | undefined;
  /**
   * The turn questions may be queued into now (`queueQuestion`): from once its own
   * question is in pi until it is about to settle.
   */
  #open: string | undefined;
  /**
   * The turn a `run` takes, and whether it opens (`#open`) or ends first:
   * what a question queued meanwhile waits on.
   */
  #opening:
    | { turnId: string; opened: PromiseWithResolvers<boolean> }
    | undefined;
  /**
   * Queued questions on their way into pi (`queueQuestion`, `sendNow`): the turn
   * waits for them, and for the runs they start, before it settles.
   */
  readonly #joining = new Set<Promise<unknown>>();
  /** Where the calls that asked a Soul hear that it may be done, by the ask's ID: lost with a restart, after which those asleep are found (`#soulWaits`). */
  readonly #hears = new Map<string, Hears>();
  /** The questions pi holds queued now (`pi.inbox`), oldest first. */
  #inbox: InboxQuestion[] = [];
  /** What this object saw of the turn under way, for its record. */
  #pace: Pace | undefined;
  /** A turn done whose sync failed: recorded once a sync goes through. */
  #unrecorded: SettledTurn | undefined;
  /** When pi last committed anything: what `#watchdog` measures from. */
  #progressAt = Date.now();
  /** The answer streaming in, as `pi.live` has it now. */
  #partial: AssistantMessage | null = null;
  /** What the turn's model request waits on now, as the gateway says. */
  #waiting: ModelWait | null = null;
  /** How far its call that reads many files is, as `pi.live` has it now. */
  #reading: ChatReading | null = null;
  /** Where the response streaming in began: the chat's newest entry then. */
  #streamedAfter: EntryId | null | undefined;
  /** pi's task graph (`Harness.observeTaskGraph`), as pi last adopted it. */
  #tasks: TaskGraph = { tasks: {} };
  /** The thinking of the response streaming in, as `thinkingClock` times it. */
  readonly #thinking = thinkingClock();
  /** Each response's thinking time, by its entry, until it is shown. */
  readonly #thought = new Map<EntryId, number>();
  /** The last entry the chat shows (`ShownDoc`), as the last sync left it. */
  #shownThrough: EntryId | null = null;
  /**
   * What the chat's object was shown last (`ChatHost.show`): the partial,
   * what the model waits on, and whether a turn runs. What the model waits on is unknown as the
   * object opens (`undefined`): a wait an earlier run of the object told
   * is cleared by its first sync.
   */
  readonly #told: {
    partial: AssistantMessage | null;
    waiting?: ModelWait | null;
    /** How far a call that reads many files is, as JSON. */
    reading: string;
    running?: boolean;
    queued?: string;
    /** The code step it was last told waits on its person (`ChatHost.parked`). */
    parked?: string | null;
    /** Whether the last turn ended cut off (`cutOffIn`). */
    cutOff?: boolean;
    /**
     * How that step stood when the chat's pages were last told
     * (`ChatHost.heldChanged`): none as the object opens, as a page
     * reads the step as it opens.
     */
    held: string;
  } = {
    partial: null,
    reading: JSON.stringify(null),
    held: JSON.stringify(null),
  };
  /** The turn synced last, by its record's request as kept (`#turnIdOf`). */
  #syncedTurn: { request: string; turnId: string | undefined } | undefined;
  /** The chat's transcript and object brought up to date (`#sync`), once at a time. */
  #syncing: Promise<void> | undefined;
  /** Whether something changed since the sync under way began. */
  #stale = false;
  /**
   * Whether the last sync failed: the chat may still show busy, so the
   * object's alarm wakes it to sync again (`wake`).
   */
  #behind = false;

  constructor(
    host: ChatHost,
    name: string,
    env: Env,
    storage: Storage,
    harness: Harness,
    conversation: Conversation,
    registry: Registry,
    pi: MutableModels,
    asked: Asked
  ) {
    this.#asked = asked;
    this.#host = host;
    this.#name = name;
    this.#env = env;
    this.#storage = storage;
    this.#harness = harness;
    this.#conversation = conversation;
    this.#registry = registry;
    this.#models = pi;
  }

  /**
   * Opens the chat's Harness on its host's storage (`ChatHost`), `name`
   * its host's name for it. Nothing runs yet: the host sets up the turn
   * under way, if any (`setUpStored`), then resumes it (`resume`).
   */
  static async open(
    host: ChatHost,
    name: string,
    env: Env
  ): Promise<ChatHarness> {
    const storage = await host.storage();
    const registry = createRegistry();
    const pi = createModels();
    const asked: Asked = { since: false };
    // Set once open: whether its transcript is behind, for its wake.
    const current: { harness?: ChatHarness } = {};
    const harness = await Harness.open(
      storage,
      {
        models: pi,
        registry,
        // Read at each use: tests lower the restart limit as they go, and
        // pi's retry is on only until this Harness asks the model anything.
        settings: () => ({
          // A round of reads alone runs them together; any other call
          // makes its round one call at a time (chat/assistant/chat-agent.ts
          // `roundTools`).
          toolExecution: "parallel",
          // A question queued into a turn (`queueQuestion`) is answered after a
          // run that failed before it, as after one that answered: the
          // turn waits for it either way, and it is never left queued
          // with nothing to place it (pi keeps it by default).
          afterFailedRun: "continue",
          retry: retryPolicy(asked.since),
          ...restartLimitOf(env),
        }),
        identity: { attribution: null },
        // pi's own wake, and soon while the transcript is behind
        // (`nextWakeOf`).
        onWake: (wake) => {
          const behind =
            current.harness !== undefined && current.harness.#behind;
          host.arm(nextWakeOf(wake, behind));
        },
        // What crashes ended: a turn's run, its request or a step, cut off
        // too often; the turn then ends with why (`#endOf`).
        onReport: (report) => {
          if (report.kind === "task_interrupted") {
            log.warn("chat.task_interrupted", {
              chatSession: name,
              task: report.task.kind,
              reason: report.reason,
              restarts: report.restarts,
            });
          }
        },
      },
      context
    );
    const conversation = await harness.root(context);
    const opened = new ChatHarness(
      host,
      name,
      env,
      storage,
      harness,
      conversation,
      registry,
      pi,
      asked
    );
    current.harness = opened;
    // Before pi is watched: only the sync that watch starts moves it.
    const shown = await harness.snapshot(ShownDoc, context);
    opened.#shownThrough = shown?.after ?? null;
    // pi closed or failed: its host opens it again. An observer that threw
    // no longer sees the chat: pi is closed, so it opens again.
    const end = (ended: { kind: string; error?: unknown }): void => {
      if (ended.kind === "listener_error") {
        log.error("chat.observer_failed", {
          chatSession: name,
          ...errorFields(ended.error),
        });
        void harness.close(context);
      }
    };
    // pi's own record of where its run waits (chat/held/steps.ts `heldWaits`),
    // first, so the chat is never read without it.
    let moved = false;
    const tasks = await harness.observeTaskGraph(
      {
        advance: (call) => {
          if (call.kind === "value") {
            moved = true;
            opened.#tasksChanged(call.value);
          }
        },
        end,
      },
      context
    );
    // Its value as it attached, unless a commit came first.
    if (!moved) {
      opened.#tasks = tasks.value;
    }
    // The watch of the chat's conversation, an observer too, so it sees
    // each commit as pi adopts it, partial answers included, as the
    // object's state must (`#running`). Whatever the chat's object was
    // last shown, and whatever a restart kept from being shown, it is
    // brought up to date.
    let advanced = false;
    const { value } = await harness.observeConversation(
      conversation.id,
      {
        advance: (call) => {
          if (call.kind === "value") {
            advanced = true;
            opened.#see(call.value);
          }
        },
        end,
      },
      context
    );
    // Its value as it attached, unless a commit came first.
    if (!advanced) {
      opened.#see(value);
    }
    return opened;
  }

  /**
   * Takes in the chat as pi's view has it now: whether pi runs the agent
   * (`pi.live.run`, whatever started the run and however it ended), the
   * answer streaming in and its thinking. Then brings the chat's transcript
   * and object up to date with it, in order.
   */
  #see(value: ConversationView): void {
    this.#progressAt = Date.now();
    const live = liveSchema.safeParse(value.docs["pi.live"] ?? {});
    const partial = live.success
      ? (live.data.generation?.message ?? null)
      : null;
    const running = live.success && live.data.run !== undefined;
    this.#running = running;
    this.#partial = partial;
    this.#reading = live.success ? readingOf(live.data) : null;
    this.#inbox = inboxQuestionsOf(value.docs["pi.inbox"]);
    if (partial !== null) {
      this.#streamedAfter ??= value.entries.at(-1)?.id ?? null;
      this.#thinking.see(partial);
    } else if (this.#streamedAfter !== undefined) {
      // The response ended: kept as the newest response since it began, or
      // not at all.
      const after = this.#streamedAfter;
      this.#streamedAfter = undefined;
      const ms = this.#thinking.take();
      const kept = value.entries.findLast(
        ({ id, kind }) =>
          kind === "pi.assistant" && (after === null || id > after)
      );
      if (ms !== undefined && kept !== undefined) {
        this.#thought.set(kept.id, ms);
      }
    }
    if (partial === null) {
      this.#thinking.start();
    }
    // After pi's commit: an observer only records it.
    queueMicrotask(() => {
      this.#syncSoon();
    });
  }

  /** The last entry the chat shows (`ShownDoc`); `null` while it shows none. */
  shownThrough(): EntryId | null {
    return this.#shownThrough;
  }

  /** What the chat shows of its entries (`shownIn`), up to the last it shows (`shownThrough`). */
  async shown(range: ShownRange, limit: number): Promise<ShownMessage[][]> {
    return await shownIn(this.#conversation, this.#shownThrough, range, limit);
  }

  /**
   * Shows the person's Build it whose turn couldn't start (`builtKind`):
   * their `text` with what it built, appended at once, as pi appends a
   * write of nothing the model sees, even mid-run.
   */
  async keepBuilt(text: string, built: ShownBuilt): Promise<void> {
    const written = await this.#conversation.submit(
      {
        type: "write",
        entry: { kind: builtKind, data: { text, built, at: Date.now() } },
      },
      context
    );
    await written.wait(context);
    await this.#synced();
  }

  /**
   * When the object next needs to wake (`nextWakeOf`): when the Harness
   * does, and soon while its transcript is behind (`#behind`), so a chat
   * never stays shown busy.
   */
  nextWake(): Wake {
    return nextWakeOf(this.#harness.wake(), this.#behind);
  }

  /**
   * Runs `request`'s turn (`#follow`) and answers with its end: one turn
   * at a time, a call for another turn refused (`agent.busy`) while one is
   * unsettled, here or as a restart left it, before anything is touched;
   * one for the same turn, as its Workspace makes when a call breaks,
   * answers as the first does. A turn whose code held a change for its
   * person ends only once they decided it and its agent went on
   * (chat/held/steps.ts `heldWaits`). `taken` is called once pi has its
   * question (`#take`). `admitted`, the model its asker admitted for it
   * (chat/assistant/conversation.ts `turn`), is passed through this turn's
   * setup only.
   */
  async run(
    request: TurnRequest,
    taken?: (fresh: boolean) => void,
    admitted?: AdmittedSession
  ): Promise<TurnEnd> {
    if (isAgentSetup(request)) {
      throw agentErrors.create("agent.invalid_request");
    }
    return await this.#follow(request, taken, admitted);
  }

  /** The write the chat waits on (chat/held/pending-write.ts). */
  get #write(): PendingWrite {
    return this.#host.own.write;
  }

  /**
   * Takes `request`'s turn (`#take`), or the one under way for it: one
   * turn at a time, a call for another turn refused (`agent.busy`) while
   * one is unsettled, here or as a restart left it, before anything is
   * touched. Claimed before anything is awaited. The object holds it, not
   * the caller: it goes on, and settles, with nobody waiting on it, and a
   * restart takes it up again (`resume`).
   */
  async #follow(
    request: TurnRequest,
    taken?: (fresh: boolean) => void,
    admitted?: AdmittedSession
  ): Promise<TurnEnd> {
    const taking = this.#taking;
    if (taking !== undefined) {
      if (taking.turnId !== request.turnId) {
        throw agentErrors.create("agent.busy");
      }
      return await taking.end;
    }
    if (this.#active !== undefined && this.#active !== request.turnId) {
      throw agentErrors.create("agent.busy");
    }
    // A turn claimed afresh: no stop of one before it marks it.
    if (this.#active === undefined) {
      this.#stopped = undefined;
    }
    this.#active = request.turnId;
    const opened = Promise.withResolvers<boolean>();
    this.#opening = { turnId: request.turnId, opened };
    const end = (async () => {
      try {
        return await this.#take(request, taken, admitted);
      } finally {
        this.#taking = undefined;
        // However it ended: a question queued meanwhile is asked on its own.
        opened.resolve(false);
        this.#opening = undefined;
        this.#close(request.turnId);
        // A turn whose run failed after its question is settled as its runs
        // end, by the sync this asks for.
        this.#syncSoon();
      }
    })();
    this.#taking = { turnId: request.turnId, end };
    this.#host.waitUntil(
      (async () => {
        try {
          await end;
        } catch (error) {
          // A caller that still waits hears it; one told the turn waits
          // on its person sees it in the chat.
          if (!isExpectedError(error)) {
            log.warn("chat.turn_failed", {
              chatSession: this.#name,
              turnId: request.turnId,
              ...errorFields(error),
            });
          }
        }
      })()
    );
    return await end;
  }

  /**
   * A turn `turnId` stopped before the model said anything (`newest`, the
   * chat's newest entry, is no answer) ends in the chat as cancelled all
   * the same: pi keeps no response of it, so the object writes its end
   * (`stoppedKind`), once however often it is asked.
   */
  async #keepStop(
    turnId: string,
    newest: EntryRecord | undefined
  ): Promise<void> {
    // The newest said: past the questions the stop kept after it.
    let said = newest;
    let cursor: Cursor | undefined;
    while (said?.kind === unansweredKind) {
      // oxlint-disable-next-line no-await-in-loop -- page after page, back
      const page = await this.#conversation.entries(
        { order: "descending" },
        100,
        cursor,
        context
      );
      said =
        page.items.find(({ kind }) => kind !== unansweredKind) ??
        page.items.at(-1);
      cursor = page.next;
      if (cursor === undefined) {
        break;
      }
    }
    if (said?.kind === "pi.assistant") {
      return;
    }
    const written = await this.#conversation.submit(
      {
        type: "write",
        requestId: `stopped:${turnId}`,
        entry: { kind: stoppedKind, data: { at: Date.now() } },
      },
      context
    );
    await written.wait(context);
  }

  /**
   * Takes `request`'s turn: its question once (a retry with the same turn
   * finds it and only waits), then waits until its runs end (`#ended`),
   * settles it (`#settle`), and keeps everything in the chat's transcript.
   * `taken` is called once its question is in pi, kept.
   */
  async #take(
    request: TurnRequest,
    taken?: (fresh: boolean) => void,
    admitted?: AdmittedSession
  ): Promise<TurnEnd> {
    const { submission, fresh } = await this.#question(request, admitted);
    taken?.(fresh);
    // After the submit: a stop that came before it was kept, and one that
    // comes after it stops the run itself. A stopped turn takes no question
    // queued into it: one sent meanwhile is asked on its own.
    const stopped = await this.#harness.snapshot(StoppedDoc, context);
    if (stopped?.turnId === request.turnId) {
      await this.#conversation.abort(context);
    } else {
      // Its question is in pi: one sent meanwhile is queued into it
      // (`queueQuestion`).
      this.#open = request.turnId;
      this.#opening?.opened.resolve(true);
    }
    let { settled, newest } = await this.#ended(request.turnId, submission);
    const checks: TurnChecks = { round: 1 };
    for (;;) {
      // oxlint-disable-next-line no-await-in-loop -- once more only after a queued question
      ({ settled, newest } = await this.#wrapUp(
        request,
        submission,
        { settled, newest },
        checks
      ));
      // A question queued as the turn wrapped up (its checks, its words)
      // started a run of its own in it: the turn waits for that too, and
      // checks what it wrote then. Then it takes no more, decided with
      // nothing awaited between, so none slips in after.
      if (!this.#busy()) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      ({ settled, newest } = await this.#ended(request.turnId, submission));
    }
    this.#close(request.turnId);
    const end = await this.#endOf(settled);
    if (end.stopped === "history_revoked") {
      try {
        await this.#withholdNow(this.#withheldSeen);
      } catch (error) {
        // The turn settles all the same: the guard holds every request
        // meanwhile, and the next turn withholds again (`#submit`).
        log.warn("chat.withhold_failed", {
          chatSession: this.#name,
          turnId: request.turnId,
          ...errorFields(error),
        });
      }
    }
    if (end.outcome === "cancelled") {
      await this.#keepStop(request.turnId, newest);
    }
    const done = await this.#settle(
      request.turnId,
      askedNothing(settled) ? undefined : end
    );
    // Everything shown, and told it ended, before the turn returns. Its
    // answer stands should that fail: the alarm the failed sync arms makes
    // it good.
    try {
      await this.#synced();
    } catch {
      // Logged, and tried again, by the sync itself (`#syncSoon`).
    }
    // Done once its transcript has its end, as its person sees it: should
    // that sync have failed, once a later sync went through.
    if (done !== undefined) {
      if (this.#behind) {
        this.#unrecorded = done;
      } else {
        this.#record(done);
      }
    }
    return end;
  }

  /**
   * Wraps turn `request` up from `ended`, how its runs ended so far: its
   * check of the drafts it wrote, each time it would answer having written
   * since the last (chat/assistant/builds.ts): what fails goes back to it, to
   * fix in this turn, until they pass or it answers without writing again, and
   * at most `maxTurnChecks` times in all (`checks`, kept across a question
   * queued into it): the third that fails ends the turn, its problems left
   * in the chat as they are. A stopped or failed run ends it, as it ends
   * the turn. Then its words, should it have shown only its thinking.
   */
  async #wrapUp(
    request: TurnRequest,
    submission: Submission,
    ended: { settled: SettledSubmissionRecord; newest?: EntryRecord },
    checks: TurnChecks
  ): Promise<{ settled: SettledSubmissionRecord; newest?: EntryRecord }> {
    let { settled, newest } = ended;
    for (; checks.round <= maxTurnChecks; checks.round += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one round after another
      const answered = await this.#endOf(settled);
      const check =
        answered.outcome === "answered"
          ? // oxlint-disable-next-line no-await-in-loop -- see above
            await turnCheck(
              this.#env,
              request.scope,
              request.turnId,
              checks.checked
            )
          : undefined;
      if (check?.notice === undefined || checks.round === maxTurnChecks) {
        break;
      }
      checks.checked = check.drafts;
      const { notice } = check;
      // oxlint-disable-next-line no-await-in-loop -- see above
      const told = await this.#admitUnlessStopped(request.turnId, () => ({
        type: "input",
        content: notice,
        // Once a round, however often the turn is asked.
        requestId: `${noticeRequestPrefix(request.turnId)}check:${checks.round}`,
        whenBusy: "steer",
        entry: { kind: noticeKind },
      }));
      if (!told) {
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- see above
      ({ settled, newest } = await this.#ended(request.turnId, submission));
    }
    if (
      (await this.#wantsWords(newest)) &&
      // Once a turn, by its request ID, however often it is asked.
      (await this.#admitUnlessStopped(request.turnId, () => ({
        type: "input",
        content: wordsPlease,
        requestId: `${noticeRequestPrefix(request.turnId)}words`,
        whenBusy: "steer",
        entry: { kind: noticeKind },
      })))
    ) {
      ({ settled, newest } = await this.#ended(request.turnId, submission));
    }
    return newest === undefined ? { settled } : { settled, newest };
  }

  /**
   * Puts what `draft` makes into pi for turn `turnId`, unless the turn was
   * stopped, by its person or the chat: read in the same commit, as a stop
   * that finds pi idle has no run to end, and an input would start one
   * after it. Whether it was put in.
   */
  async #admitUnlessStopped(
    turnId: string,
    draft: (tx: Tx) => SubmissionDraft | Promise<SubmissionDraft>
  ): Promise<boolean> {
    return await this.#conversation.commit(async (tx) => {
      const stop = await tx.doc(StoppedDoc);
      if (this.#stopped !== undefined || stop.turnId === turnId) {
        return false;
      }
      await this.#conversation.admit(tx, await draft(tx));
      return true;
    }, context);
  }

  /** A question pi already accepted, even if its caller lost the reply. */
  async submissionFor(
    requestId: string
  ): Promise<SubmissionRecord | undefined> {
    return await this.#conversation.commit(
      async (tx) =>
        await tx.submissionByRequest(this.#conversation.id, requestId),
      context
    );
  }

  /**
   * Turn `request`'s question in pi: submitted once (`#submit`), and found
   * by the turn's ID when it is asked again. A turn refused before its
   * question is settled with no end: nothing ran.
   */
  async #question(
    request: TurnRequest,
    admitted?: AdmittedSession
  ): Promise<{ submission: Submission; fresh: boolean }> {
    const placed = await this.submissionFor(request.turnId);
    try {
      const id = placed?.id ?? (await this.#submit(request, admitted));
      const submission = await this.#harness.submission(id, context);
      if (submission === undefined) {
        throw new Error(`Turn ${request.turnId} has no submission`);
      }
      return { submission, fresh: placed === undefined };
    } catch (error) {
      await this.#settle(request.turnId);
      throw error;
    }
  }

  /**
   * Settles turn `turnId`'s record, once: ended, with `end` (none for a
   * turn that never submitted its question), its request kept without
   * what it read, and its capture owed (`CaptureDoc`) for a turn that
   * settled with an outcome its guard didn't stop, whoever pays for it.
   * Settled by the sync as one nothing waits on (`unwaited`) only while no
   * `run` takes it. The chat then takes its next turn; the sync this asks
   * for keeps its end and delivers the capture. A turn that ran and settled here
   * with its end is recorded (`#record`): at once when nothing waits on it,
   * else by its `run` once it returns, with what that needs. A write its
   * code held that still waits as it ended, whatever ended it, is declined
   * with its holder then (`#decline`); one decided there already is heard
   * (`#react`).
   */
  async #settle(
    turnId: string,
    end?: TurnEnd,
    unwaited = false
  ): Promise<SettledTurn | undefined> {
    // Before the commit, while every entry is the turn's: what its facts
    // read up to, later, in the background (`#record`).
    const newest = end === undefined ? undefined : await this.#newest();
    const upTo = newest?.id;
    const asked = await this.#askedEndOf(turnId, end);
    const settled = await this.#conversation.commit(async (tx) => {
      const turn = await tx.doc(TurnDoc);
      const settling = requestOf(turn);
      if (
        turn.ended ||
        settling?.turnId !== turnId ||
        (unwaited && this.#taking?.turnId === turnId)
      ) {
        return null;
      }
      turn.ended = true;
      const { viewing: _over, ...kept } = settling;
      turn.request = JSON.stringify({ ...kept, context: { skills: [] } });
      turn.previous = null;
      if (end !== undefined && end.stopped === undefined) {
        const owed: TurnCapture = {
          outcome: end.outcome,
          answerId: turn.answerId,
        };
        await tx.doc(CaptureDoc, turnId, owed);
        turn.captureOwed = true;
      }
      if (asked !== undefined) {
        await tx.doc(AskedEndDoc, turnId, asked);
      }
      return { request: settling, waitedMs: turn.waitedMs };
    }, context);
    const request = settled?.request ?? null;
    if (request !== null) {
      this.#host.show({ stopped: settledStop(request.scope.chatId, end) });
    }
    // A `run` frees its claim however its record stood; the sync only the
    // turn it settled. After a restart, clearing a held write can tell the
    // list the turn runs before a sync sees it. Tell it again on release.
    if (this.#active === turnId && (request !== null || !unwaited)) {
      this.#active = undefined;
      this.#told.running = undefined;
    }
    this.#syncSoon();
    // Its turn over, however it ended, nothing waits on a write it held:
    // declined with its holder now, or what became of it heard, when it was
    // decided before (`#decline`). One its holder can't be reached for
    // waits, refused by the one check (`heldChecked`), which declines it
    // again.
    const held = this.#write.get();
    if (request !== null && held?.turnId === turnId) {
      try {
        await this.#decline(held);
      } catch {
        // Logged as it failed (`#declined`).
      }
    }
    if (request === null || end === undefined) {
      return undefined;
    }
    const done = {
      request,
      end,
      upTo,
      pace: this.#paceOf(turnId),
      waitedMs: settled?.waitedMs ?? 0,
    };
    // Nothing waits on a turn the sync settles: done now.
    if (unwaited) {
      this.#record(done);
      return undefined;
    }
    return done;
  }

  /**
   * Keeps the record of turn `settled`, done now, once, in the background,
   * for the host to write (turn-records.ts): its times from when its question reached the
   * Workspace (`sentAt`), as this object saw them (`Pace`), none for one a
   * restart cut short; what its requests used, as the gateway charged
   * them; and what its entries say (`#factsOf`).
   */
  #record({ request, end, upTo, pace: seen, waitedMs }: SettledTurn): void {
    const { turnId, sentAt } = request;
    const doneAt = Date.now();
    this.#host.waitUntil(
      (async () => {
        const facts = await this.#factsOf(request, upTo);
        this.#host.keepTurnRecord(
          recordOf(
            { request, end, pace: seen ?? paceOf(turnId, true), waitedMs },
            sentAt,
            doneAt,
            facts
          )
        );
      })()
    );
  }

  /**
   * What turn `request`'s entries, from its question on (a continue's
   * after the entry it was claimed after), say of it: each tool's calls
   * and their time, the requests pi sent again after a restart cut them
   * off (`cutAttempt`), the last response's stop reason, and whether pi
   * compacted the chat meanwhile. None for a turn whose question isn't in
   * the transcript.
   */
  async #factsOf(
    request: TurnRequest,
    upTo: EntryId | undefined
  ): Promise<TurnFacts | undefined> {
    try {
      return await this.#factsRead(request, upTo);
    } catch (error) {
      // A record may go without them; the turn still settles.
      log.warn("chat.turn_facts_unread", {
        chatSession: this.#name,
        turnId: request.turnId,
        ...errorFields(error),
      });
      return undefined;
    }
  }

  /** `#factsOf`, read: throws as pi's reads do. */
  async #factsRead(
    { turnId, continues }: TurnRequest,
    upTo: EntryId | undefined
  ): Promise<TurnFacts | undefined> {
    const placed = await this.#conversation.commit(
      async (tx) => await tx.submissionByRequest(this.#conversation.id, turnId),
      context
    );
    const question = placed?.type === "input" ? placed.entry : continues?.after;
    if (question === undefined) {
      return undefined;
    }
    const tools = new Map<string, { calls: number; ms: number }>();
    const facts: TurnFacts = {
      tools: {},
      retries: 0,
      stopReason: null,
      compacted: false,
      queued: 0,
    };
    // The turn's newest entry of `turnKinds` so far, until the next says
    // whether it was cut off: a long turn's entries, its tools' output among them, are
    // never all held at once.
    let last: EntryRecord | undefined;
    const count = (entry: EntryRecord) => {
      if (turnKinds.has(entry.kind)) {
        if (last !== undefined && cutAttempt(last, [entry], false) === true) {
          facts.retries += 1;
        }
        last = entry;
      }
      const [message] = entry.model ?? [];
      if (ToolResultEntry.is(entry) && message?.role === "toolResult") {
        const tool = tools.get(message.toolName) ?? { calls: 0, ms: 0 };
        tool.calls += 1;
        tool.ms += message.durationMs ?? 0;
        tools.set(message.toolName, tool);
      } else if (CompactionEntry.is(entry)) {
        facts.compacted = true;
      } else if (entry.kind === stoppedKind) {
        // Stopped before the model said anything: the chat shows it as a
        // response stopped (`cancelledMessage`).
        facts.stopReason = "aborted";
      } else if (AssistantEntry.is(entry) && message?.role === "assistant") {
        facts.stopReason = message.stopReason;
      } else if (
        entry.kind === questionKind &&
        questionDataOf(entry.data).queued === true
      ) {
        facts.queued += 1;
      }
    };
    let cursor: Cursor | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- page after page
      const page = await this.#conversation.entries(
        {
          order: "ascending",
          minEntryId: question,
          ...(upTo === undefined ? {} : { maxEntryId: upTo }),
        },
        100,
        cursor,
        context
      );
      for (const entry of page.items) {
        // A continue's own begin after the entry it was claimed after.
        if (continues === undefined || entry.id !== question) {
          count(entry);
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return { ...facts, tools: Object.fromEntries(tools) };
  }

  /**
   * Waits until pi's runs of turn `turnId` end: its question's, and those
   * that answer the notices that came meanwhile. How the turn ended is how
   * the last of its inputs settled, as pi keeps it; and the chat's newest
   * entry by then.
   */
  async #ended(
    turnId: string,
    asked: Submission
  ): Promise<{ settled: SettledSubmissionRecord; newest?: EntryRecord }> {
    await asked.wait(context);
    await this.#conversation.waitForIdle(context);
    let newest = await this.#newest();
    // And until the questions queued into it are in pi (`#joining`), and
    // placed (`#placeHeld`).
    while (this.#busy()) {
      // oxlint-disable-next-line no-await-in-loop -- until pi is idle
      await Promise.allSettled(this.#joining);
      // oxlint-disable-next-line no-await-in-loop -- until pi is idle
      await this.#placeHeld(turnId);
      // oxlint-disable-next-line no-await-in-loop -- until pi is idle
      await this.#conversation.waitForIdle(context);
      // oxlint-disable-next-line no-await-in-loop -- until pi is idle
      newest = await this.#newest();
    }
    const last = await this.#lastInputOf(turnId);
    const settled = await (last ?? asked).wait(context);
    return newest === undefined ? { settled } : { settled, newest };
  }

  /**
   * Whether the turn ended with `newest`, a response of no words, after it
   * showed its thinking in a card: it is asked once for its answer
   * (`wordsPlease`), as a turn ends with what the person reads.
   */
  async #wantsWords(newest: EntryRecord | undefined): Promise<boolean> {
    const [last] = newest?.model ?? [];
    if (
      newest?.kind !== "pi.assistant" ||
      last?.role !== "assistant" ||
      last.stopReason !== "stop" ||
      textOf(last).trim() !== ""
    ) {
      return false;
    }
    let cursor: Cursor | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- newest first, back to the question
      const page = await this.#conversation.entries(
        { order: "descending" },
        50,
        cursor,
        context
      );
      for (const entry of page.items) {
        if (entry.kind === questionKind) {
          return false;
        }
        const [message] = entry.model ?? [];
        if (
          message?.role === "toolResult" &&
          message.toolName === showThinkingName &&
          !message.isError
        ) {
          return true;
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return false;
  }

  /**
   * The last input of turn `turnId` pi keeps: its question (or its
   * continue), a notice it took after (`noticeRequestPrefix`), or a
   * question queued into it (`queuedRequestPrefix`), found by their
   * request IDs.
   */
  async #lastInputOf(turnId: string): Promise<Submission | undefined> {
    let cursor: Cursor | undefined;
    let last: SubmissionRecord | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- page after page, newest first
      const page = await this.#storage.scanSubmissions(
        { conversationId: this.#conversation.id, order: "descending" },
        20,
        cursor,
        context
      );
      last = page.items.find(
        (record) =>
          (record.type === "continue" && record.requestId === turnId) ||
          (record.type === "input" &&
            (record.requestId === turnId ||
              record.requestId?.startsWith(noticeRequestPrefix(turnId)) ===
                true ||
              record.requestId?.startsWith(queuedRequestPrefix(turnId)) ===
                true))
      );
      cursor = page.next;
    } while (last === undefined && cursor !== undefined);
    return last === undefined
      ? undefined
      : await this.#harness.submission(last.id, context);
  }

  /**
   * Submits `request`'s question, refused while pi runs: the turn kept
   * (`TurnDoc`), its guard asked once, its model admitted, then the turn
   * set up and the brain recalled at once, as neither reads the other. The
   * recall is most of what the first request waits for, and its analysis
   * goes to the payer admitted. Its asker admitted the same model by the
   * same rules just before (chat/assistant/conversation.ts `turn`), which is
   * taken in place of admitting it again. A context that must withhold more
   * does so first (`withhold`), before the recall reads it.
   */
  async #submit(
    request: TurnRequest,
    admitted?: AdmittedSession
  ): Promise<SubmissionId> {
    if (this.#running) {
      throw agentErrors.create("agent.busy");
    }
    this.#stopped = undefined;
    const continues = request.continues !== undefined;
    // Where a continue's own entries begin: after the chat's newest now.
    const newest = continues ? await this.#newest() : undefined;
    const last = continues ? await this.#lastTurnInput() : undefined;
    // Keep the prior accepted turn durably on `TurnDoc.previous` while this
    // turn is claimed and not yet submitted to pi, so a failure or restart
    // before submission restores what a continue or ask-again is held to.
    const before = await this.#harness.snapshot(TurnDoc, context);
    const prior = before === undefined ? undefined : requestOf(before);
    const beforeId = prior?.turnId;
    // A continue counts on from where the turn it picks up began.
    const counted: TurnRequest = {
      ...request,
      ...(request.scope.unattended === true
        ? { spentBefore: continues ? prior?.spentBefore : await this.#spent() }
        : {}),
    };
    const kept: TurnRequest = continues
      ? { ...counted, continues: { ...counted.continues, after: newest?.id } }
      : counted;
    const beforeAccepted =
      beforeId !== undefined &&
      (await this.submissionFor(beforeId)) !== undefined;
    await this.#conversation.commit(async (tx) => {
      // The turn's record, before anything else of it: a fresh one.
      const turn = await tx.doc(TurnDoc);
      const was = requestOf(turn);
      const prevId = was?.turnId;
      // A continue only of a turn cut off, checked in the commit that
      // claims the turn after it; one a restart cut off before its submit
      // holds the record already, claimed as that check allowed. With nobody
      // there (a routine's) only of one nobody was there for either: what its
      // person asked is theirs to go on with, whatever their object kept of it.
      if (
        continues &&
        prevId !== request.turnId &&
        ((request.scope.unattended === true &&
          was?.scope.unattended !== true) ||
          !cutOffIn(
            turn,
            await tx.doc(StoppedDoc),
            await tx.doc(LiveDoc, this.#conversation.id),
            last
          ))
      ) {
        throw agentErrors.create("agent.nothing_to_continue");
      }
      if (prevId !== request.turnId) {
        if (prevId === undefined) {
          turn.previous = null;
        } else if (prevId === beforeId ? beforeAccepted : turn.ended) {
          turn.previous = JSON.stringify({ ...turn, previous: null });
        }
      }
      turn.request = JSON.stringify(kept);
      turn.ended = false;
      turn.answerId = null;
      turn.captureOwed = false;
      turn.startedAt = Date.now();
      turn.waitedMs = 0;
    }, context);
    try {
      return await this.#setUpAndSubmit(counted, admitted);
    } catch (error) {
      // A turn that never reached pi gives the one before it its record
      // back: a continue leaves the chat as cut off as it was, for the
      // next; and any other leaves what the last question pi took may
      // change as it was, for asking it again, never this turn's.
      if ((await this.submissionFor(request.turnId)) === undefined) {
        await this.#restore(request.turnId);
      }
      throw error;
    }
  }

  /**
   * Restores the prior accepted turn record from `TurnDoc.previous` in place
   * of unsubmitted turn `turnId` (`#submit`, `#sync`, `setUpStored`): unless
   * another took it since, or (when `unwaited`) a `run` here is taking it.
   */
  async #restore(turnId: string, unwaited = false): Promise<boolean> {
    const outcome = await this.#conversation.commit(async (tx) => {
      const turn = await tx.doc(TurnDoc);
      if (
        requestOf(turn)?.turnId !== turnId ||
        (unwaited && this.#taking?.turnId === turnId)
      ) {
        return "skipped" as const;
      }
      const prior = previousOf(turn);
      Object.assign(
        turn,
        prior ?? {
          request: "",
          ended: true,
          answerId: null,
          captureOwed: false,
          startedAt: 0,
          waitedMs: 0,
          previous: null,
        }
      );
      turn.previous = null;
      return prior === undefined ? ("empty" as const) : ("prior" as const);
    }, context);
    const restored = outcome !== "skipped";
    if (this.#active === turnId && (restored || !unwaited)) {
      this.#active = undefined;
      this.#told.running = undefined;
    }
    if (outcome === "empty" && this.#told.running !== false) {
      this.#host.show({ running: false });
      this.#told.running = false;
    }
    if (outcome === "prior") {
      this.#syncSoon();
    }
    return restored;
  }

  /**
   * Sets turn `request` up, its record claimed (`#submit`), and submits
   * its question, or its continue, to pi.
   */
  async #setUpAndSubmit(
    request: TurnRequest,
    admitted?: AdmittedSession
  ): Promise<SubmissionId> {
    const continues = request.continues !== undefined;
    this.#pace = paceOf(request.turnId, false);
    this.#runningSince = undefined;
    // One guard for the turn's setup and what it withholds: every request
    // asks it again (`withheld`).
    const { withheld } = await this.#setUpGuard(request.scope);
    await this.#withholdNow(withheld);
    // What another chat handed over (ask-soul.ts) is never put in again,
    // nor for the first time, once what it rests on may no longer be read.
    const { handed } = request.question;
    if (!continues && handed !== undefined && withheld.includes(handed)) {
      throw agentErrors.create("agent.history_revoked");
    }
    const turn = this.#codeTurn(request);
    const { messages, entries, contributions } =
      await this.#conversation.context(context);
    // A compaction summary can repeat tool output as a user message.
    // Keep the retained exchanges after it in the edited context.
    const compacted = entries.findLastIndex((entry) =>
      CompactionEntry.is(entry)
    );
    // Refused, nothing is recalled: no payer is known to analyse it.
    const session = admitted ?? (await this.#admit(request));
    const settingUp = this.#setUp(request, turn, messages, session);
    // At least once: should the object reset before the submit below, the
    // turn asked again sets up and recalls again, a second recall run
    // audited as the first was. Who reads the answer decides what it may
    // hand over (chat/assistant/turn-recall.ts). A refusal of the setup's is
    // said first. A continue asks nothing new: its question's recall is in the
    // context. Nor is anything recalled for a mail pasted to a teammate, unless
    // something else is asked beside it: whoever writes its reply looks up
    // what it needs itself (teammates/writing.ts).
    const [, recall] = await allInOrder([
      settingUp,
      continues ||
      isCardAnswer(request.question.key) ||
      (mailAnswererOf(request.context) !== undefined &&
        holdsMail(request.question.text) &&
        !asksBeside(request.question.text))
        ? undefined
        : this.#recall(
            turn,
            request,
            session,
            // Host notes and credential receipts aren't the person's words.
            // Filter while the entry keys still accompany the edited context.
            entries.flatMap(({ kind, data }, index) =>
              index <= compacted ||
              kind === noteKind ||
              kind === noticeKind ||
              kind === UserEntry.kind ||
              (kind === questionKind && isCardAnswer(questionDataOf(data).key))
                ? []
                : (contributions[index] ?? [])
            )
          ),
    ]);
    const reactions = continues
      ? []
      : await this.#reactionsWith(request.question);
    try {
      // A continue is pi's own: a run on the context as it is, answering
      // the tool results or the question the cut-off turn left.
      const draft = async (tx: Tx): Promise<SubmissionDraft> =>
        continues
          ? { type: "continue", requestId: request.turnId }
          : {
              ...questionInput(
                request.question,
                await this.#stillUntold(tx, reactions),
                recall,
                changedConnections(messages, request.context.connected)
              ),
              requestId: request.turnId,
              whenBusy: "reject",
            };
      // A continue can read a fresh profile without adding a question.
      // Keep exactly what this turn received beside either submission, so
      // web search still checks it after the profile changes or disappears.
      return await this.#conversation.commit(async (tx) => {
        const id = await this.#conversation.admit(tx, await draft(tx));
        const { profile } = request.context;
        if (profile !== undefined) {
          await tx.appendEntry(ProfileEntry, this.#conversation.id, {
            data: [...profile.statements],
          });
        }
        return id;
      }, context);
    } catch (error) {
      if (error instanceof ConversationBusy) {
        throw agentErrors.create("agent.busy");
      }
      throw error;
    }
  }

  /**
   * The reactions `question` has to tell the model of (reactions.ts):
   * none with a card's answer, which nobody wrote as a question.
   */
  async #reactionsWith({
    key,
  }: Pick<TurnRequest["question"], "key">): Promise<Reaction[]> {
    return isCardAnswer(key)
      ? []
      : await this.#host.transcript.reactionsToTell();
  }

  /**
   * Those of `reactions` no question pi has already tells, as `tx` finds
   * them: one queued, one placed that the chat doesn't show yet, or one it
   * showed since they were read. So each is told once, however many
   * questions are sent at once.
   */
  async #stillUntold(
    tx: Tx,
    reactions: readonly Reaction[]
  ): Promise<Reaction[]> {
    if (reactions.length === 0) {
      return [];
    }
    const told = new Set<number>();
    const tells = (kind: unknown, data: unknown): void => {
      if (kind === questionKind) {
        for (const { messageId } of questionDataOf(data).reactions ?? []) {
          told.add(messageId);
        }
      }
    };
    const { items } = await tx.doc(InboxDoc, this.#conversation.id);
    for (const { entry } of items) {
      tells(entry?.kind, entry?.data);
    }
    const { after } = await tx.doc(ShownDoc);
    let cursor: Cursor | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- page after page
      const page = await tx.scanEntries(
        {
          conversationId: this.#conversation.id,
          order: "ascending",
          ...(after === null ? {} : { minEntryId: after }),
        },
        100,
        cursor
      );
      for (const { id, kind, data } of page.items) {
        // The chat shows it, so its ratings are kept as told already.
        if (id !== after) {
          tells(kind, data);
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    const untold = this.#host.transcript.untold();
    return reactions.filter(({ messageId, before }) => {
      const known = untold.get(messageId);
      return (
        !told.has(messageId) && known !== undefined && sameRating(known, before)
      );
    });
  }

  /**
   * The recall before `question` uses the turn's admitted payer and the
   * same edited history the model sees, with revoked content withheld.
   */
  async #recall(
    turn: CodeTurn,
    request: TurnRequest,
    session: AdmittedSession,
    history: readonly Message[]
  ) {
    const { question, shared, audience } = request;
    return await recallForTurn(
      {
        env: this.#env,
        turn,
        conversation: shared
          ? { outsiders: audience?.outsiders ?? null }
          : "own",
        session,
        history,
        provenance: this.#sources,
      },
      question.text
    );
  }

  /**
   * Withholds `withheld`'s results from the chat's context (`withhold`)
   * when it doesn't yet: only while idle, and only once a write a turn
   * held is declined (`#decline`), which its turn's end tried already.
   * Refused (`agent.held_not_cancelled`) while it can't be: nothing is
   * recorded, so the next check finds it again.
   */
  async #withholdNow(withheld: readonly string[]): Promise<void> {
    if (!(await this.#withholds(withheld))) {
      this.#host.own.contextWithheld(withheld);
      return;
    }
    // Whatever write is still held, whichever turn held it: none may wait
    // on what the context is about to stop reading.
    const held = this.#write.get();
    if (held !== undefined) {
      await this.#decline(held);
    }
    await withhold(
      this.#harness,
      this.#conversation,
      new Set(withheld),
      context
    );
    this.#host.own.contextWithheld(withheld);
  }

  /**
   * Whether the chat's context must withhold more (chat/assistant/chat-agent.ts
   * `mustWithhold`): `withheld`'s results, for a revocation or an
   * erasure, whichever run read them.
   */
  async #withholds(withheld: readonly string[]): Promise<boolean> {
    return await mustWithhold(this.#conversation, new Set(withheld), context);
  }

  /**
   * The one check of the chat's held write `id` before it is listed,
   * shown, approved or sent (chat/assistant/conversation.ts `heldChecked`): it
   * goes only while its turn's run is parked on exactly it, as pi's own record
   * of the task that waits says (`#standing`), and the turn's guard
   * (`check.guard`) is clean.
   * - `running`: its turn still runs and may yet park on it (a code run
   *   of it open, `check.runOpen`, or its round before its task sleeps):
   *   nothing is declined.
   * - `later`: what this reads can't be read now: nothing is declined.
   * - `ended`: anything else (its turn ended or stopped, for any reason;
   *   pi holds no live task that waits on it; its guard isn't clean):
   *   declined with its holder, awaited, the turn stopped when its guard
   *   says so; `later` while its holder can't be reached.
   * - `decided`: its holder held it waiting no more: decided already, and
   *   its holder answers for it.
   */
  async heldChecked(id: string, check: HeldCheckOf): Promise<HeldCheck> {
    let standing: "parked" | "running" | "ended";
    try {
      standing = await this.#standing(id, check.runOpen);
    } catch {
      return "later";
    }
    if (standing === "running") {
      return "running";
    }
    if (standing === "parked") {
      let stop: TurnStop | undefined;
      try {
        const guard = await check.guard();
        stop =
          guard.stop ??
          ((await this.#withholds(guard.withheld))
            ? "history_revoked"
            : undefined);
      } catch {
        return "later";
      }
      if (stop === undefined) {
        // Read again: a stop may have come while the guard was read.
        try {
          standing = await this.#standing(id, check.runOpen);
        } catch {
          return "later";
        }
        if (standing !== "ended") {
          return standing === "parked" ? "goes" : "running";
        }
      } else {
        const turnId = this.#turnOf(id);
        if (turnId !== undefined) {
          this.#stop(turnId, stop);
        }
      }
    }
    let declined: boolean;
    try {
      declined = await declineInConnect(this.#env, check.personId, id);
    } catch (error) {
      log.warn("chat.held_decline_failed", {
        chatSession: this.#name,
        ...errorFields(error),
      });
      return "later";
    }
    if (!declined) {
      // What became of it its agent reads next, once connect says.
      await this.#askAfter(() => id);
      return "decided";
    }
    if (this.#write.get()?.id === id) {
      this.#heard(id);
    }
    return "ended";
  }

  /**
   * Where the chat's turn stands on its held write `id`: `parked` while
   * its run waits for its person's decision on exactly it, as pi's own
   * record of the task that waits says (chat/held/steps.ts `heldWaits`: that
   * task, its input this write, not abort-marked, asleep on `HeldDecided`
   * or asking connect after it); `running` while
   * the turn runs and may yet park on it: its round still runs, before pi
   * holds a task that waits on it, or a code run of it is open (`runOpen`)
   * with no write kept yet; `ended` otherwise, a turn stopped (its
   * person's stop kept, `StoppedDoc`, though pi hasn't stopped its run
   * yet) or settled included, and one whose task pi holds ended.
   */
  async #standing(
    id: string,
    runOpen: boolean
  ): Promise<"parked" | "running" | "ended"> {
    // pi's record first: what this object holds is read after, with no
    // await between it and the answer, so a stop meanwhile is seen.
    const task = await this.#waitTask();
    const stopped = await this.#harness.snapshot(StoppedDoc, context);
    const held = this.#write.get();
    const live =
      this.#active !== undefined &&
      this.#stopped === undefined &&
      stopped?.turnId !== this.#active &&
      (held === undefined || held.turnId === this.#active);
    if (!live || (held !== undefined && held.id !== id)) {
      return "ended";
    }
    if (held === undefined) {
      return runOpen ? "running" : "ended";
    }
    if (task === undefined) {
      return this.#running ? "running" : "ended";
    }
    return waitsOn(task, id) ? "parked" : "ended";
  }

  /**
   * pi's record of the task that waits on a held write in the chat's
   * conversation (chat/held/steps.ts `heldWaits`), as its task graph names it
   * live now (`#waitTaskId`): none while none lives.
   */
  async #waitTask(): Promise<TaskRecordOf | undefined> {
    const taskId = this.#waitTaskId();
    return taskId === undefined
      ? undefined
      : await this.#harness.getTask(taskId, context);
  }

  /**
   * The task that waits on a held write in the chat's conversation, as
   * pi's task graph has it live now (chat/held/steps.ts `heldWaits`): from the
   * commit that creates it to the one that ends it.
   */
  #waitTaskId(): TaskId | undefined {
    return Object.values(this.#tasks.tasks).find(
      (node) =>
        node.kind === heldWaitsName &&
        node.conversationId === this.#conversation.id
    )?.id;
  }

  /**
   * Sets the turn a restart cut short up again, as its request was: its
   * request admitted again first, so nothing runs for a person who left.
   * The object does this as it opens the Harness, before any call reaches
   * it, and resumes after, so it only admits and aborts here: a turn
   * whose context holds what the chat may no longer read, or one that
   * can't be set up, is aborted, and ends with why (`#endOf`), then
   * withholds what it must (`#take`), the guard holding every request
   * meanwhile. A turn restarts cut off too often pi ends itself (`#endOf`).
   * With `lost`, the host gave the turn up while pi couldn't open, and its
   * Workspace showed it failed: it is stopped and settled here, so the
   * next question is taken. A turn its person stopped (`StoppedDoc`) is
   * stopped here, and set up no more. A run parked on its person's
   * decision (chat/held/steps.ts `heldWaits`) is set up as any under way, so
   * the task it waits on goes on under the code installed now. First, a
   * write whose note a restart kept the chat from clearing waits no more
   * (`#heard`), before the run that read it goes on.
   */
  async setUpStored(lost = false): Promise<void> {
    const turn = await this.#harness.snapshot(TurnDoc, context);
    await this.#heardBefore(turn);
    const request = turn === undefined ? undefined : requestOf(turn);
    if (lost && turn?.ended === false && request !== undefined) {
      await this.#abandonLost(request.turnId);
      return;
    }
    // The turn its record holds unsettled: the chat takes no other first.
    if (turn?.ended === false) {
      this.#active = request?.turnId;
    }
    // Set up while pi runs it, or holds questions queued into it that a
    // restart kept from being placed (`#placeHeld`).
    const held = this.#inbox.length > 0 && turn?.ended === false;
    if (!(this.#running || held) || request === undefined) {
      return;
    }
    // Its person stopped it, and a restart came before the stop reached
    // pi: it stops now, before pi resumes anything of it, nothing of it set
    // up, and settles as a stop ends it (`#take`): cancelled.
    const stopped = await this.#harness.snapshot(StoppedDoc, context);
    // Older deployments could leave a setup turn running. Stop through pi
    // before resume so queued questions stay in history and pending writes
    // are declined by settlement, preserving any decision already made.
    if (stopped?.turnId === request.turnId || isAgentSetup(request)) {
      this.#close(request.turnId);
      await this.#halt();
      await this.#keepStop(request.turnId, await this.#newest());
      await this.#settle(
        request.turnId,
        { outcome: "cancelled", answer: "" },
        true
      );
      return;
    }
    this.#pace = paceOf(request.turnId, true);
    this.#runningSince = Date.now();
    try {
      const { withheld } = await this.#setUpGuard(request.scope);
      const { messages } = await this.#conversation.context(context);
      await this.#setUp(
        request,
        this.#codeTurn(request),
        messages,
        await this.#admit(request)
      );
      this.#setUpAgain = request;
      // Stopped as revoked: its end declines its write (`#settle`), and
      // withholds nothing for good until it is (`#withholdNow`).
      if (await this.#withholds(withheld)) {
        this.#stopped = "history_revoked";
        await this.#halt();
      }
    } catch (error) {
      this.#stopped = stopOf(error);
      await this.#halt();
    }
  }

  /**
   * Ends an active turn whose storage was lost (`setUpStored(true)`): restores
   * the prior record if pi never accepted it, otherwise settles it as lost.
   */
  async #abandonLost(turnId: string): Promise<void> {
    this.#stopped = "lost";
    if (this.#running) {
      await this.#conversation.abort(context);
    }
    this.#active = turnId;
    if ((await this.submissionFor(turnId)) === undefined) {
      await this.#restore(turnId);
      this.#host.show({ stopped: null });
      return;
    }
    await this.#settle(turnId, {
      outcome: "failed",
      answer: "",
      stopped: "lost",
    });
  }

  /** The chat's turn not yet settled, if there is one: what a stop ends. */
  activeTurn(): string | undefined {
    return this.#active;
  }

  /**
   * Whether the chat's last turn ended cut off (`cutOffIn`), with none
   * claimed since: what a continue picks up. Not while a change its code
   * held still waits for its person: nothing goes on before their decision
   * (chat/assistant/chat-agent.ts `requestRefusal`), so their way on is its
   * card; once decided, a continue reads the decision first.
   */
  async cutOff(): Promise<boolean> {
    if (this.#active !== undefined || this.#write.get() !== undefined) {
      return false;
    }
    const [turn, stopped, live, last] = await Promise.all([
      this.#harness.snapshot(TurnDoc, context),
      this.#harness.snapshot(StoppedDoc, context),
      this.#harness.snapshot(LiveDoc, this.#conversation.id, context),
      this.#lastTurnInput(),
    ]);
    return cutOffIn(turn, stopped, live, last);
  }

  /**
   * The chat's last accepted turn, as it was admitted: its record's own
   * request, or the saved prior accepted turn's while a claimed turn has
   * not yet reached pi.
   */
  async lastTaken(): Promise<TurnRequest | undefined> {
    const turn = await this.#harness.snapshot(TurnDoc, context);
    if (turn === undefined) {
      return undefined;
    }
    const current = requestOf(turn);
    if (
      current !== undefined &&
      (await this.submissionFor(current.turnId)) !== undefined
    ) {
      return current;
    }
    const prior = previousOf(turn);
    return prior === undefined ? undefined : requestOf(prior);
  }

  /**
   * The chat's last turn, and the entry its question is: 0 for one that goes
   * on from the last one's (a continue), which asks nothing anew. None while
   * pi hasn't placed it.
   */
  async lastAsked(): Promise<{ turnId: string; entry: number } | undefined> {
    const turn = await this.#harness.snapshot(TurnDoc, context);
    const turnId = turn === undefined ? undefined : requestOf(turn)?.turnId;
    const asked =
      turnId === undefined ? undefined : await this.submissionFor(turnId);
    const entry = asked?.type === "continue" ? 0 : asked?.entry;
    return turnId === undefined || entry === undefined
      ? undefined
      : { turnId, entry };
  }

  /** The chat's last turn, as its record names it, and its last input (`LastInput`). */
  async #lastTurnInput(): Promise<LastInput | undefined> {
    const turn = await this.#harness.snapshot(TurnDoc, context);
    const turnId = turn === undefined ? undefined : requestOf(turn)?.turnId;
    const last =
      turnId === undefined ? undefined : await this.#lastInputOf(turnId);
    return turnId === undefined || last === undefined
      ? undefined
      : { turnId, input: last.id };
  }

  /**
   * Whether the turn under way has more to wait for before it settles: pi
   * runs, a question queued into it is on its way to pi (`#joining`), or
   * pi holds one to place (`#placeHeld`).
   */
  #busy(): boolean {
    return this.#running || this.#joining.size > 0 || this.#inbox.length > 0;
  }

  /** The tool's task that sleeps until its person answers (`askKinds`), if one does. */
  #askTask(): { taskId: TaskId; id: string; kind: AskKind } | undefined {
    for (const node of Object.values(this.#tasks.tasks)) {
      if (
        node.conversationId !== this.#conversation.id ||
        node.abortRequested ||
        node.state.status !== "sleeping"
      ) {
        continue;
      }
      for (const { signal, key } of node.state.signals ?? []) {
        const kind = askKinds[signal];
        if (kind !== undefined) {
          return { taskId: node.id, id: key, kind };
        }
      }
    }
    return undefined;
  }

  /** What the turn's tool asks its person now, if it sleeps on their answer. */
  asks(): AskKind | undefined {
    return this.#askTask()?.kind;
  }

  /**
   * The calls that sleep until a Soul they asked may be done (ask-soul.ts),
   * each with the key it sleeps on.
   */
  #soulWaits(): { taskId: TaskId; key: string }[] {
    return Object.values(this.#tasks.tasks).flatMap((node) =>
      node.conversationId === this.#conversation.id &&
      !node.abortRequested &&
      node.state.status === "sleeping"
        ? (node.state.signals ?? []).flatMap(({ signal, key }) =>
            signal === SoulAnswered.name ? [{ taskId: node.id, key }] : []
          )
        : []
    );
  }

  /** Has the call that waits for ask `id` look at how it stands, at once or as soon as it sleeps. */
  async soulAnswered(id: string): Promise<void> {
    const wait =
      this.#hears.get(id) ??
      this.#soulWaits().find(({ key }) => waitsForAsk(key, id));
    if (wait !== undefined) {
      await this.#harness.signal(
        wait.taskId,
        SoulAnswered,
        wait.key,
        {},
        context
      );
    }
  }

  async heldAsk(personId: string): Promise<HeldAsk | undefined> {
    const held = this.#askTask();
    if (!held) {
      return undefined;
    }
    const task = await this.#harness.getTask(held.taskId, context);
    if (task?.state.status !== "sleeping") {
      return undefined;
    }
    const { checkpoint } = z
      .object({ checkpoint: z.unknown() })
      .parse(task.state.checkpoint);
    const ask: HeldAsk =
      held.kind === "webSearch"
        ? { kind: held.kind, item: webCheckpoint.parse(checkpoint).search }
        : { kind: held.kind, item: routineCheckpoint.parse(checkpoint).ask };
    const guard = await this.#host.own.turnGuard(personId);
    const stop =
      guard.stop ??
      ((await this.#withholds(guard.withheld)) ? "history_revoked" : undefined);
    if (stop && this.#active !== undefined && this.#askTask()?.id === held.id) {
      this.#stop(this.#active, stop);
    }
    return !stop &&
      this.#stopped === undefined &&
      this.#askTask()?.id === ask.item.id
      ? ask
      : undefined;
  }

  async decideWebSearch(personId: string, id: string, approve: boolean) {
    const ask = await this.heldAsk(personId);
    const held = this.#askTask();
    if (ask?.kind !== "webSearch" || ask.item.id !== id || held?.id !== id) {
      throw agentErrors.create("agent.held_call_not_found");
    }
    await this.#conversation.commit(async (tx) => {
      const request = requestOf(await tx.doc(TurnDoc));
      const pending = await tx.doc(WebDecisionsDoc);
      if (
        request?.scope.personId !== personId ||
        (await tx.signal(held.taskId, WebSearchDecided, id, { approve })) !==
          "delivered"
      ) {
        throw agentErrors.create("agent.held_call_not_found");
      }
      const event = webDecisionEvent(
        request.scope,
        ask.item.queries.length,
        approve
      );
      pending.events.push(JSON.stringify(event));
    }, context);
    this.#syncSoon();
  }

  /**
   * Answers the routine `id` its person was shown. A yes does it first, as
   * them (routine-proposals.ts `carryOut`), so what refuses it is said on the
   * card, which goes on waiting; and the Soul then says no more than is so.
   * A no takes back what a yes did whose answer was lost before it was told.
   * One answer at a time: a second, from another tab, finds it answered.
   */
  async decideRoutine(
    by: Identity,
    id: string,
    approve: boolean,
    timeZone: string
  ): Promise<void> {
    const ask = await this.heldAsk(by.userId);
    const held = this.#askTask();
    if (
      ask?.kind !== "routine" ||
      ask.item.id !== id ||
      held?.id !== id ||
      this.#answering === id
    ) {
      throw agentErrors.create("agent.held_call_not_found");
    }
    this.#answering = id;
    try {
      await this.#synced();
      const said = await this.#host.transcript.said();
      await carryOut(this.#env, byThemselves(by), ask.item, {
        approve,
        timeZone,
        said,
      });
      await this.#conversation.commit(async (tx) => {
        const told = await tx.signal(held.taskId, RoutineDecided, id, {
          approve,
        });
        // Stopped meanwhile, the call takes no answer: a yes was done all the same.
        if (!approve && told !== "delivered") {
          throw agentErrors.create("agent.held_call_not_found");
        }
      }, context);
    } catch (error) {
      this.#answering = undefined;
      throw error;
    }
    this.#syncSoon();
  }

  async #deliverWebDecisions(): Promise<void> {
    const pending = await this.#harness.snapshot(WebDecisionsDoc, context);
    if (pending && pending.events.length > 0) {
      for (const event of pending.events) {
        this.#host.own.keepEvent(auditEventSchema.parse(JSON.parse(event)));
      }
      await this.#conversation.commit(async (tx) => {
        const decisions = await tx.doc(WebDecisionsDoc);
        decisions.events.splice(0, pending.events.length);
      }, context);
    }
  }

  /**
   * A run waits for one decision at a time. A search or a routine sleeps in
   * its own tool task, a connector write in its round's waiting task.
   */
  #parked(): boolean {
    return (
      this.asks() !== undefined ||
      (this.#write.get() !== undefined && this.#waitTaskId() !== undefined)
    );
  }

  /**
   * Whether the chat only waits on its person: it waits on a write
   * (chat/held/pending-write.ts), and its run is parked on it, or none runs
   * (one that ended before it parked). Neither the model nor code works for it
   * then: its turn's watchdog lets it wait (`#watchdog`), its page and list
   * read it as waiting, not working, and deleting the chat or erasing its
   * person declines it (chat/assistant/conversation.ts `deleteOutside`).
   */
  waitsOnPerson(): boolean {
    const held = this.#write.get();
    return this.#parked() || (held !== undefined && this.#active === undefined);
  }

  /**
   * Whether the chat's turn `turnId` gave its whole answer already and only
   * waits on its person: a routine's, parked on a held change
   * (held-steps.ts `answersFirst`).
   */
  async answeredFirst(turnId: string): Promise<boolean> {
    const request = await this.#requestNow();
    return (
      this.#write.get() !== undefined &&
      this.#waitTaskId() !== undefined &&
      request?.turnId === turnId &&
      isRoutineKey(request.question.key)
    );
  }

  /**
   * Queues `question`, sent while turn `turnId` runs, into that turn, in
   * pi's own queue (`pi.inbox`, a steer): pi places it as a question once
   * the run's current step ends, and the run goes on to answer it; sent as
   * the run answers, it starts the turn's next run. In the order sent; the
   * turn's model and setup answer it, without a recall of its own (the
   * agent searches the brain itself). Once, by its ID, however often it is
   * sent. Waits while the turn is still on its way to pi. False when the
   * turn takes no more (it ended, or settles now): its Workspace asks it
   * as a turn of its own. While the run waits on its person's decision on
   * a change its code held (chat/held/steps.ts `heldWaits`), or while the note
   * of how they decided waits in pi's queue, it is a follow-up instead, as
   * is every question sent after one: pi places it once the run has
   * answered, so the run answers the decision first, then each follow-up
   * in turn, in the order sent; the chat asks connect after the change
   * first.
   */
  async queueQuestion(
    turnId: string,
    question: QueuedQuestion
  ): Promise<boolean> {
    const requestId = `${queuedRequestPrefix(turnId)}${question.id}`;
    // Sent again, as a call that broke on its way back is: taken once.
    // Whether it follows a decision is read as it is sent: by the time its
    // payer is known, the run may have begun to answer the decision, which
    // it must not cut into.
    const sent = await this.#conversation.commit(
      async (tx) => ({
        known: await tx.submissionByRequest(this.#conversation.id, requestId),
        follows: await this.#followsDecision(tx),
      }),
      context
    );
    if (sent.known !== undefined) {
      return true;
    }
    const opening = this.#opening;
    if (opening?.turnId === turnId) {
      await opening.opened.promise;
    }
    if (this.#open !== turnId) {
      return false;
    }
    // Joined at once, with nothing awaited since the turn was found open:
    // the turn's end and its stop wait for what is on its way. After those
    // sent before it, however long each takes to check.
    const before = [...this.#joining];
    const queued = this.#admitQueued(
      { turnId, requestId, follows: sent.follows },
      question,
      before
    );
    this.#join(queued);
    if (!(await queued)) {
      return false;
    }
    // Its person writes while the run waits on them: the chat asks connect
    // after the write it waits on (`#react`), should no word of what became
    // of it have come (a disconnect dropped it, the word was lost).
    if (this.#parked()) {
      await this.#askAfter(() => this.#write.get()?.id);
    }
    return true;
  }

  /**
   * Whether a question queued as commit `tx` runs follows a decision of
   * its person's, one they have yet to make or whose note the run has yet
   * to answer, or a question that does (`queueQuestion`).
   */
  async #followsDecision(tx: Tx): Promise<boolean> {
    const { items } = await tx.doc(InboxDoc, this.#conversation.id);
    return (
      this.#write.get() !== undefined ||
      this.asks() !== undefined ||
      items.some(({ mode }) => mode === "followUp") ||
      (await decisionQueued(tx, items))
    );
  }

  /**
   * Checks `question` against turn `turnId` and puts it in pi's queue,
   * once those `before` it are in or refused: false when the turn is over.
   */
  async #admitQueued(
    {
      turnId,
      requestId,
      follows,
    }: { turnId: string; requestId: string; follows: boolean },
    question: QueuedQuestion,
    before: readonly Promise<unknown>[]
  ): Promise<boolean> {
    // Only into a turn of its own mode: a question asked in Plan mode is
    // never answered by a turn that may change things, nor the other way
    // round. And only into one asked with the same open beside the chat,
    // which every request of the turn is told. Refused as the chat is busy,
    // for its person to send it once the turn ended.
    const open = await this.#requestNow();
    if (
      open?.turnId !== turnId ||
      (open.scope.plan === true) !== (question.plan === true) ||
      !sameViewing(open.viewing, question.viewing)
    ) {
      throw agentErrors.create("agent.busy");
    }
    // And only where the turn's payer would pay for it on its own too: the
    // turn's model answers it, so a question meant for the person's own
    // key would otherwise reach the organization's provider, even for the
    // same model. Within a time, as the turn's end waits for it.
    const payer = await withinTime(
      async () =>
        await models(this.#env).chatPayer(
          open.scope,
          question.model ?? open.question.model,
          question.credential
        ),
      payerReadMs
    );
    if (payer !== undefined && !sameCredential(payer, open.modelKey)) {
      throw agentErrors.create("agent.payer_changed");
    }
    await Promise.allSettled(before);
    const deskWork = await this.#hasDeskWork(open, question);
    const reactions = await this.#reactionsWith(question);
    // A failure may have settled the turn meanwhile.
    if (this.#active !== turnId) {
      return false;
    }
    // A turn that began with no mail takes one all the same: pi offers what
    // is installed as it puts each request together. With nothing awaited
    // since the turn was found open, so it is never another's.
    if (deskWork) {
      this.#registry.install(
        deskExtension(
          {
            ...this.#codeTurn(open),
            context: open.context,
            typedBy: this.#typedBy,
          },
          true
        )
      );
    }
    // Its mode is decided in the commit that queues it too, on the queue as
    // that commit finds it, so two sent at once are each decided on the
    // other's place in it.
    const taken = await this.#admitUnlessStopped(turnId, async (tx) => {
      const input = questionInput(
        question,
        await this.#stillUntold(tx, reactions)
      );
      return {
        ...input,
        // Shown as a question like any other; its answer's capture owes
        // the one before it (`#showNew`).
        entry: {
          ...input.entry,
          data: { ...input.entry.data, queued: true },
        },
        requestId,
        whenBusy:
          follows || (await this.#followsDecision(tx)) ? "followUp" : "steer",
        // Kept through Send now's stop, which then places it (`sendNow`);
        // every other stop withdraws it (`#halt`).
        onAbort: "keep",
      };
    });
    if (!taken) {
      // After those pi held queued, which were sent before it.
      await this.#keepUnanswered();
      // Not told to the model, so it tells no reactions either.
      await this.#keepAsUnanswered(
        requestId,
        question.text,
        questionInput(question, []).entry.data
      );
    }
    return true;
  }

  /**
   * Has turn `turnId` take the questions queued into it now, rather than
   * once its current step ends, as Claude Code's Send now does: the run
   * stops as a stop stops it (the answer being written kept as it is),
   * pi keeps the queued questions through it (`onAbort: "keep"`), and a
   * continue places them, in order, and answers them in the same turn: a
   * follow-up (`queueQuestion`) as the continue starts, each next one once
   * the run answered the one before. A
   * restart between the two leaves them held, and the turn places them as
   * it goes on (`#placeHeld`). Nothing while a change its code held waits
   * for the person (chat/held/pending-write.ts): its stop would stop the run
   * that waits on the decision (chat/held/steps.ts `heldWaits`), which answers
   * them once the person decided.
   */
  async sendNow(turnId: string): Promise<void> {
    // The chat's turn, whether a `run` waits on it or a restart left it to
    // go on with nobody waiting (`setUpStored`): its queue is pi's either
    // way.
    if (
      this.#active !== turnId ||
      this.#stopped !== undefined ||
      this.#inbox.length === 0 ||
      this.asks() !== undefined ||
      this.#write.get() !== undefined
    ) {
      return;
    }
    const sending = (async () => {
      await this.#conversation.abort(context);
      await this.#placeHeld(turnId);
    })();
    this.#join(sending);
    await sending;
  }

  /**
   * Places the questions pi holds queued while nothing runs, with a
   * continue: those Send now kept through its stop. A turn stopped, by
   * its person or by the chat, keeps them in the chat, not answered,
   * instead (`#keepUnanswered`), should a restart have cut that stop off
   * before it did.
   */
  async #placeHeld(turnId: string): Promise<void> {
    if (this.#running || this.#inbox.length === 0) {
      return;
    }
    const stopped = await this.#harness.snapshot(StoppedDoc, context);
    if (stopped?.turnId === turnId || this.#stopped !== undefined) {
      await this.#keepUnanswered();
      return;
    }
    try {
      await this.#conversation.submit({ type: "continue" }, context);
    } catch (error) {
      // A run started meanwhile, and places them itself.
      if (!(error instanceof ConversationBusy)) {
        throw error;
      }
    }
  }

  /**
   * Stops the chat's run, as its person stops a turn or the chat does, and
   * keeps the questions queued into it in the chat, not answered
   * (`#keepUnanswered`): pi keeps them through a stop (`onAbort: "keep"`),
   * for Send now alone.
   */
  async #halt(): Promise<void> {
    await this.#conversation.abort(context);
    await this.#keepUnanswered();
  }

  /**
   * Keeps each question pi holds queued in the chat as its person's, not
   * answered (`unansweredKind`), in the order sent: shown, never read by
   * the model; then withdraws it. Its entry is kept first, under a
   * request ID of its own that pi takes once, so none is lost to a
   * restart between the two, and a stop asked again keeps none twice.
   * The same for every stop, so two at once keep each question once,
   * whichever comes first: pi takes each request ID once, and withdraws
   * each question once.
   */
  async #keepUnanswered(): Promise<void> {
    for (const question of this.#inbox) {
      // oxlint-disable-next-line no-await-in-loop -- in the order sent
      await this.#keepAsUnanswered(
        `unanswered:${question.id}`,
        inboxText(question),
        question.data
      );
      // oxlint-disable-next-line no-await-in-loop -- see above
      await this.#harness.abortSubmission(
        question.id,
        context,
        this.#conversation.id
      );
    }
  }

  /**
   * Keeps a question of `text`, with what its entry's `data` says of it, in
   * the chat as not answered, once by `requestId`.
   */
  async #keepAsUnanswered(
    requestId: string,
    text: string,
    data: unknown
  ): Promise<void> {
    const { files, key, mentions } = questionDataOf(data);
    const kept = await this.#conversation.submit(
      {
        type: "write",
        requestId,
        entry: {
          kind: unansweredKind,
          data: {
            text,
            ...(mentions === undefined ? {} : { mentions }),
            files,
            // Its page's key, so the page knows it by it.
            ...(key === undefined ? {} : { key }),
            at: Date.now(),
          },
        },
      },
      context
    );
    await kept.wait(context);
  }

  /**
   * Withdraws every question pi holds queued: settled unanswered, never
   * asked, and kept nowhere, as the chat is being erased.
   */
  async #withdraw(): Promise<void> {
    for (const question of this.#inbox) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await this.#harness.abortSubmission(
        question.id,
        context,
        this.#conversation.id
      );
    }
  }

  /** Makes `work` one the turn waits for before it settles (`#joining`). */
  #join(work: Promise<unknown>): void {
    this.#joining.add(work);
    void (async () => {
      try {
        await work;
      } catch {
        // Its caller hears how it failed.
      } finally {
        this.#joining.delete(work);
      }
    })();
  }

  /** Turn `turnId` takes no more questions queued into it (`queueQuestion`). */
  #close(turnId: string): void {
    if (this.#open === turnId) {
      this.#open = undefined;
    }
  }

  /**
   * Goes on with what pi left pending, and with what sleeps till now; and
   * stops the turn under way if it is overdue (`#watchdog`), which the
   * alarm's heartbeat checks while a turn runs.
   */
  resume(): void {
    this.#harness.resume();
    // What a restart kept from being placed, for a turn nothing waits on.
    const active = this.#active;
    if (active !== undefined && this.#taking === undefined) {
      this.#host.waitUntil(
        (async () => {
          try {
            await this.#placeHeld(active);
          } catch {
            // pi closed: placed as it opens again.
          }
        })()
      );
    }
    // A turn pi still runs, or whose run waits on its person, that no
    // `run` takes since a restart: taken up again, so it is checked, and
    // wrapped up and settled, as when its caller waited (`#follow`). One
    // set up as pi opened (`setUpStored`) is claimed at once, so a question
    // sent as the object wakes finds it to queue into (`queueQuestion`).
    const setUp = this.#setUpAgain;
    this.#setUpAgain = undefined;
    if (active !== undefined && this.#taking === undefined && this.#running) {
      this.#host.waitUntil(this.#takeUp(active, setUp));
    }
    // An alarm armed for a sync that failed (`wake`) tries it again.
    if (this.#behind) {
      this.#syncSoon();
    }
    // As it opens, never on an alarm: what the chat owes since before.
    if (!this.#resumed) {
      this.#resumed = true;
      this.#host.waitUntil(this.#opened());
    }
    this.#host.waitUntil(this.#watchdog());
  }

  /**
   * Takes turn `active` up again (`resume`): `setUp`, as pi opened, at
   * once, or as its record holds it, while unsettled.
   */
  async #takeUp(active: string, setUp: TurnRequest | undefined): Promise<void> {
    try {
      if (setUp?.turnId === active) {
        await this.#follow(setUp);
        return;
      }
      const turn = await this.#harness.snapshot(TurnDoc, context);
      const request = turn === undefined ? undefined : requestOf(turn);
      if (
        turn?.ended === false &&
        request?.turnId === active &&
        this.#active === active
      ) {
        await this.#follow(request);
      }
    } catch {
      // pi closed: taken up as it opens again; or the turn failed, which
      // its chat shows, or a `run` took another meanwhile.
    }
  }

  /**
   * What the chat owes as it opens, after a restart or a lost word: the
   * write it waits on asked after, should its holder's word of what became
   * of it have been lost (`#react`). A failure leaves it for the next
   * open, or the next word of the write.
   */
  async #opened(): Promise<void> {
    await this.#askAfter(() => this.#write.get()?.id);
  }

  /**
   * Asks after the write `id` names (`#react`), if any, in the background:
   * a failure logged.
   */
  async #askAfter(id: () => string | undefined): Promise<void> {
    try {
      const held = id();
      if (held !== undefined) {
        await this.#react(held);
      }
    } catch (error) {
      log.warn("chat.held_unhealed", {
        chatSession: this.#name,
        ...errorFields(error),
      });
    }
  }

  /**
   * The chat waits no more on a write whose note a restart kept it from
   * clearing (`#heard`): before the run that read it goes on. A chat that
   * never took a turn (`turn`) holds no write.
   */
  async #heardBefore(turn: TurnRecord | undefined): Promise<void> {
    if (turn === undefined) {
      return;
    }
    const held = this.#write.get();
    if (held !== undefined && (await this.#noted(held.id))) {
      this.#heard(held.id);
    }
  }

  /**
   * Stops the turn under way once it has made no progress for
   * `turnIdleMs`, or it has run `turnMostMs`: it ends as overdue, as a
   * turn its guard stopped ends, rather than keeping its chat busy without
   * end. A run parked on its person's decision (`#parked`) or asleep until
   * a Soul it asked is done (`#soulWaits`), whose own turn ends by itself,
   * isn't one: nothing works for it while it waits, however long, and its
   * time runs again from when it goes on (`#runningSince`).
   */
  async #watchdog(): Promise<void> {
    try {
      const turn = await this.#harness.snapshot(TurnDoc, context);
      const turnId = turn === undefined ? undefined : requestOf(turn)?.turnId;
      // Only while pi runs it: a turn that answered and waits only for the
      // chat to show it is never stopped.
      if (
        turn === undefined ||
        turnId === undefined ||
        turn.ended ||
        !this.#running ||
        this.#parked() ||
        this.#soulWaits().length > 0 ||
        turnId !== this.#active
      ) {
        return;
      }
      const since = Math.max(turn.startedAt, this.#runningSince ?? 0);
      if (
        Date.now() - this.#progressAt < turnIdleOf(this.#env) &&
        Date.now() - since < turnMostMs
      ) {
        return;
      }
      log.warn("chat.turn_overdue", {
        chatSession: this.#name,
        turnId,
        ms: Date.now() - since,
        idleMs: Date.now() - this.#progressAt,
      });
      this.#stop(turnId, "overdue");
    } catch {
      // pi closed: the turn is checked again as it opens.
    }
  }

  /**
   * Tells the chat's agent `text`, never shown as the person's and starting
   * no turn: pi's write, which the turn under way reads before its next
   * request, and otherwise the next turn does. Taken once by `requestId`,
   * however often it is sent, as a call that broke on its way back is sent
   * again (`callObject`).
   */
  async note(text: string, requestId: string): Promise<void> {
    await this.#conversation.submit(noteOf(text, requestId), context);
  }

  /** Where the note sent as `requestId` stands among the chat's messages, by the ID one there would have; none before pi placed it. */
  async noteAt(requestId: string): Promise<number | undefined> {
    const note = await this.#conversation.commit(
      async (tx) =>
        await tx.submissionByRequest(
          this.#conversation.id,
          `${noteRequestPrefix}${requestId}`
        ),
      context
    );
    return note?.type === "write" && note.entry !== undefined
      ? messageIdOf(note.entry, 0)
      : undefined;
  }

  /**
   * Its holder says what became of write `id` (`outcome`), decided outside
   * the chat's object (its card, the Inbox, a Teams card: connect, or the
   * chat's held App calls) or ended with its day: the chat reacts once
   * (`#react`). Nothing when the chat doesn't wait on it.
   */
  async heldDecided(id: string, outcome: HeldOutcome): Promise<void> {
    await this.#react(id, outcome);
  }

  /**
   * Asks the holder of the write the chat waits on what became of it, as
   * a word of it may have been lost (`#react`): after its person decided
   * it on the chat's card. Nothing when the chat waits on none.
   */
  async askAfterHeld(): Promise<void> {
    const held = this.#write.get();
    if (held !== undefined) {
      await this.#react(held.id);
    }
  }

  /**
   * The step whose write the chat waits on, as its card shows it, once it
   * waits on its person (`waitsOnPerson`): not while the round that held
   * it still runs.
   */
  heldStep(): HeldStepCalls | null {
    const held = this.#write.get();
    if (held === undefined || !this.waitsOnPerson()) {
      return null;
    }
    return { step: held.step, calls: [{ id: held.id }] };
  }

  /**
   * pi adopted a commit that changed its task graph (`graph`): once the
   * task that waits on a held write ends, the run's time runs again from
   * when it goes on (`#runningSince`); and whenever it starts or ends, the
   * chat's pages and list read it as waiting, or working again (`#sync`).
   * Its time runs again too once a Soul it asked may be done, while the
   * chat goes on showing it as working. Within pi's commit: it only
   * records it.
   */
  #tasksChanged(graph: TaskGraph): void {
    const parked = this.#parked();
    const asleep = this.#soulWaits().length > 0;
    this.#tasks = graph;
    if (asleep && this.#soulWaits().length === 0) {
      this.#runningSince = Date.now();
      this.#progressAt = Date.now();
    }
    if (parked === this.#parked()) {
      return;
    }
    if (parked) {
      this.#runningSince = Date.now();
      this.#progressAt = Date.now();
    }
    queueMicrotask(() => {
      this.#syncSoon();
    });
  }

  /**
   * The one place the chat reacts to what became of the write it waits
   * on, `id`, however it heard (`told` by its holder, or asked after): for
   * a card, the Inbox, a Teams card and a write's day ending alike.
   * - Its note is in pi already (`#noted`): it waits on it no more.
   * - Its run is parked on it: the task that waits wakes (`HeldDecided`),
   *   asks connect what became of it, and has the agent read it in the
   *   same run (chat/held/steps.ts `heldWaits`). Under the key pi's record of
   *   it names (`wakeKeyOf`): the one it sleeps on, or, as it asks
   *   connect, the one it sleeps on next, which pi keeps for that sleep.
   * - The round that held it still runs: nothing yet, as the task it ends
   *   on asks connect as it begins.
   * - Its run ended without waiting on it (stopped, failed; or pi ended
   *   the task that waited, cut off too often, and the turn's guard
   *   stopped the run, chat/assistant/chat-agent.ts `requestRefusal`): what
   *   became of it, once connect says, is a note its agent reads next.
   * Exactly once, by the note's request ID (`decidedNoteOf`); connect
   * keeps what became of the write itself.
   */
  async #react(id: string, told?: HeldOutcome): Promise<void> {
    const held = this.#write.get();
    if (held?.id !== id) {
      return;
    }
    if (await this.#noted(id)) {
      this.#heard(id);
      return;
    }
    // One pi ended itself, cut off too often, waits no more.
    const task = await this.#waitTask();
    if (
      task !== undefined &&
      isWaitFor(task, id) &&
      task.state.status !== "terminal"
    ) {
      const key = wakeKeyOf(task);
      if (key !== undefined) {
        await this.#harness.signal(
          task.id,
          HeldDecided,
          key,
          told === undefined ? {} : { told },
          context
        );
      }
      return;
    }
    if (this.#running && this.#active === held.turnId) {
      return;
    }
    const heard = await this.#hear(held, told);
    if ("waits" in heard) {
      return;
    }
    await this.#conversation.submit(heard.note, context);
    this.#heard(id);
  }

  /**
   * The chat waits on write `id` no more: its agent read what became of
   * it. Its step shows as decided until the next question (`heard`).
   */
  #heard(id: string): void {
    const held = this.#write.get();
    if (held?.id === id) {
      this.#host.heard(held);
    }
    this.#write.clear(id);
    this.#showParked();
    // A turn cut off while it waited can be continued now (`cutOff`).
    this.#syncSoon();
  }

  /** Whether the note of what became of write `id` is in pi (`decidedNoteOf`). */
  async #noted(id: string): Promise<boolean> {
    const note = await this.#conversation.commit(
      async (tx) =>
        await tx.submissionByRequest(
          this.#conversation.id,
          `${noteRequestPrefix}${decidedNoteOf(id)}`
        ),
      context
    );
    return note !== undefined;
  }

  /**
   * What the chat's agent reads of write `held`, as its holder says now,
   * `told` what it told the chat (`connectionAnswer`): a note of it, as a
   * write for pi, taken once (`decidedNoteOf`); or that it still waits,
   * until `until` at most. One the chat can't ask after now (connect, or
   * the turn's record, out of reach) waits, to be asked again later.
   */
  async #hear(
    held: PendingWriteRow,
    told: HeldOutcome | undefined
  ): Promise<HeldNote> {
    const now = Date.now();
    try {
      const request = await this.#requestNow();
      const scope = request?.scope;
      if (scope === undefined) {
        return { waits: { until: now + heldAskAgainMs } };
      }
      const heard = await connectionAnswer(
        this.#env,
        scope,
        held.id,
        told,
        now
      );
      if ("waits" in heard) {
        return heard;
      }
      if (heard.kept === undefined) {
        return {
          note: noteOf(decidedNote(heard.answer), decidedNoteOf(held.id)),
        };
      }
      // The chat marked first, as nothing that holds the answer runs
      // unmarked; kept with the step that held it, as a direct call's.
      await markIfNotEveryones(this.#env, scope, heard.kept.connectionId);
      return {
        note: noteOf(
          decidedNote(
            heard.answer,
            this.#host.own.keepHeldAnswer(held, heard.kept)
          ),
          decidedNoteOf(held.id)
        ),
      };
    } catch (error) {
      log.warn("chat.held_unheard", {
        chatSession: this.#name,
        ...errorFields(error),
      });
      return { waits: { until: now + heldAskAgainMs } };
    }
  }

  /**
   * Declines the write the chat waits on (`held`) with its holder, as its
   * person stopped, or a permission it rests on was revoked: the agent is
   * told nothing of a write declined so, or already dropped unsent or
   * expired there. Decided by its person already, or being sent: the chat
   * reacts to what became of it (`#react`). Throws
   * `agent.held_not_cancelled` while its holder can't be reached: the chat
   * waits on it as before.
   */
  async #decline(held: PendingWriteRow): Promise<void> {
    const request = await this.#requestNow();
    if (
      !(await this.#declined(held, request)) &&
      !(await this.#droppedUnsent(held, request))
    ) {
      await this.#react(held.id);
      return;
    }
    this.#heard(held.id);
  }

  /**
   * Whether write `held` already ended in connect without going out or
   * being decided by its person (expired, or dropped unsent as its
   * permission or connection went): nothing for the agent to hear when a
   * turn ends or is revoked (`#decline`).
   */
  async #droppedUnsent(
    held: PendingWriteRow,
    request: TurnRequest | undefined
  ): Promise<boolean> {
    if (request === undefined) {
      return false;
    }
    try {
      const call = await heldCallOf(this.#env, request.scope, held.id);
      return (
        call.state === "expired" ||
        (call.state === "failed" &&
          call.reason !== undefined &&
          call.reason !== "connect.action_failed")
      );
    } catch {
      return false;
    }
  }

  /**
   * Whether this declined write `held` with its holder, false once it no
   * longer waited there (chat/assistant/connections.ts `declineInConnect`).
   * Throws `agent.held_not_cancelled` while its holder can't be reached.
   */
  async #declined(
    held: PendingWriteRow,
    request: TurnRequest | undefined
  ): Promise<boolean> {
    try {
      return (
        request !== undefined &&
        (await declineInConnect(this.#env, request.scope.personId, held.id))
      );
    } catch (error) {
      log.warn("chat.held_decline_failed", {
        chatSession: this.#name,
        ...errorFields(error),
      });
      throw agentErrors.create("agent.held_not_cancelled");
    }
  }

  /**
   * Stops the turn whose code step `step` held the write the chat waits
   * on, as a permission it rests on was revoked, or what it read can't be
   * checked (`reason`): the run that held it answers nothing more, and its
   * end declines the write (`#settle`).
   */
  revoked(step: string, reason: TurnStop): void {
    const held = this.#write.get();
    if (held?.step === step) {
      this.#stop(held.turnId, reason);
    }
  }

  /** The chat's last turn's request, as its record keeps it. */
  async #requestNow(): Promise<TurnRequest | undefined> {
    const turn = await this.#harness.snapshot(TurnDoc, context);
    return turn === undefined ? undefined : requestOf(turn);
  }

  /**
   * Stops the turn under way, if any: its request or tool call in flight
   * ends. With `turnId`, only that turn: kept while it is the chat's turn
   * (under way, or its record's), so it is stopped too if it hasn't
   * submitted its question yet, as it does; and pi's run stopped
   * only while that turn is the chat's, so a stop that comes late, or is
   * sent again, never stops the question after it: a run parked on its
   * person's decision too, the task that waits aborted with it
   * (chat/held/steps.ts `heldWaits`). Its end declines the write it held
   * (`#settle`). The questions queued into it stay in the chat, not
   * answered (`#halt`). Without `turnId`, as the chat is erased: they are
   * withdrawn, kept nowhere.
   */
  async abort(turnId?: string): Promise<void> {
    if (turnId === undefined) {
      await this.#conversation.abort(context);
      await this.#withdraw();
      return;
    }
    await this.#conversation.commit(async (tx) => {
      // Only the chat's turn, under way or the last its record holds: a
      // stop that comes late, or is sent again, never takes a later
      // turn's stop back.
      if (
        this.#active !== turnId &&
        requestOf(await tx.doc(TurnDoc))?.turnId !== turnId
      ) {
        return;
      }
      const stopped = await tx.doc(StoppedDoc);
      stopped.turnId = turnId;
    }, context);
    // After the commit: the turn the chat holds now.
    await this.#haltTurn(turnId);
  }

  /**
   * Stops turn `turnId` at once, while it is the chat's: it takes no more
   * questions. Those still on their way see it stopped and keep
   * themselves as not answered (`#admitQueued`), so its run never goes on
   * while they are checked. Then once more, should what was on its way (a
   * Send now) have started a run as the stop came.
   */
  async #haltTurn(turnId: string): Promise<void> {
    if (this.#active !== turnId) {
      return;
    }
    this.#close(turnId);
    await this.#halt();
    await Promise.allSettled(this.#joining);
    if (this.#active === turnId) {
      await this.#halt();
    }
  }

  async close(): Promise<void> {
    await this.#harness.close(context);
  }

  /**
   * Settles once pi has closed, its storage included: after `close`, or
   * after its first failed storage call, which fails it for good. pi
   * retries nothing: the host opens it again.
   */
  get closed(): Promise<SessionEnd> {
    return this.#harness.closed;
  }

  /**
   * Calls `listener` at once as pi begins to close, by `close` or by a
   * failed storage call: no call should reach it from then on.
   */
  onClose(listener: () => void): void {
    this.#harness.subscribeClose(listener);
  }

  /** The chat's newest entry, read on pi's line. */
  async #newest(): Promise<EntryRecord | undefined> {
    const page = await this.#conversation.entries(
      { order: "descending" },
      1,
      undefined,
      context
    );
    return page.items[0];
  }

  /** What the chat's turn may send now (`ChatSession.turnGuard`). */
  async #guard(scope: TurnRequest["scope"]) {
    return await this.#host.own.turnGuard(scope.personId);
  }

  /**
   * Stops turn `turnId` for `reason`, only while it is the chat's turn:
   * nothing for one that ended, or any turn after it.
   */
  #stop(turnId: string, reason: TurnStop): void {
    if (this.#active !== turnId) {
      return;
    }
    this.#stopped ??= reason;
    this.#host.waitUntil(this.#haltTurn(turnId));
  }

  /** The turn that held write `id`, while the chat still waits on it. */
  #turnOf(id: string): string | undefined {
    const held = this.#write.get();
    return held?.id === id ? held.turnId : undefined;
  }

  /**
   * The turn guard as a turn is set up: refused once its person is no
   * longer a member; what the chat has read from kept, which every
   * request carries, as of it.
   */
  async #setUpGuard(scope: TurnRequest["scope"]) {
    const guard = await this.#guard(scope);
    if (guard.stop !== undefined) {
      throw permissionErrors.create("permission.person_inactive");
    }
    this.#sources = guard.sources;
    this.#withheldSeen = guard.withheld;
    return guard;
  }

  /**
   * What the chat cost so far, in US dollars, as pi keeps it with each answer
   * and result, through a restart too: its own model requests, those of a
   * tool that asked a model itself (chat/assistant/read-alone.ts), and the
   * chats it asked for a part of its work (ask-soul.ts).
   */
  async #spent(): Promise<number> {
    const { models: own, tools } = await this.#harness.usage(context);
    return [...Object.values(own), ...Object.values(tools)].reduce(
      (sum, { cost }) => sum + cost.total,
      0
    );
  }

  /** What turn `turnId` comes to as it settles with `end`, where another chat asked it. */
  async #askedEndOf(
    turnId: string,
    end: TurnEnd | undefined
  ): Promise<AskedEnd | undefined> {
    const request = await this.#requestNow();
    return isAskedKey(request?.question.key)
      ? { usd: await this.spentIn(turnId), why: whyShort(end) }
      : undefined;
  }

  /** What the settled turn `turnId`, which another chat asked, came to (`AskedEndDoc`): none for one pi never had. */
  async askedEnd(turnId: string): Promise<Readonly<AskedEnd> | undefined> {
    return await this.#harness.snapshot(AskedEndDoc, turnId, context);
  }

  /**
   * What turn `turnId`, which nobody is there for, cost so far, in US dollars:
   * nothing once another took its place in the chat's record.
   */
  async spentIn(turnId: string): Promise<number> {
    const request = await this.#requestNow();
    return request?.turnId === turnId
      ? (await this.#spent()) - (request.spentBefore ?? 0)
      : 0;
  }

  /** What the turn's scripts and the model's own calls run with. */
  #codeTurn(request: TurnRequest): CodeTurn {
    const env = this.#env;
    const { own } = this.#host;
    return {
      env,
      apis: apisFor({
        shared: request.shared,
        builds: request.context.builds === true,
        channel: isChannelWorkspace(request.scope.workspaceId),
        plan: request.scope.plan === true,
      }),
      scope: request.scope,
      runs: {
        open: async (opening) =>
          await Promise.resolve(own.openRun(request.turnId, opening)),
        of: async (toolCallId) => await Promise.resolve(own.runOf(toolCallId)),
        close: async (runId, status) => await own.endRun(runId, status),
      },
      codeTimeoutMs: codeTimeoutMs(env),
    };
  }

  /**
   * What the chat's person typed of each question pi has in it, the latest
   * last (`ChatTranscript.typed`): one just placed too, as the transcript is
   * brought up to date first. Fails where that does, rather than answer
   * without one.
   */
  async #typed(): Promise<Typed[]> {
    await this.#synced();
    return await this.#host.transcript.typed();
  }

  /**
   * What the desk of the chat's Soul may go by of what was typed, for its offer
   * and its calls alike: nothing up to the message that gave the Soul work last
   * (`WorkAskedDoc`), nor that one asked again. What it is for is no mail and no
   * word on a draft, and no older mail is answered in its place.
   */
  async #sinceWork(): Promise<(typed: readonly Typed[]) => Typed[]> {
    const asked = await this.#harness.snapshot(WorkAskedDoc, context);
    const closed = asked?.closed ?? 0;
    return (typed) => typed.filter(({ wrote }) => wrote > closed);
  }

  /**
   * What was typed for a call of the turn's desk, as what `personId` typed:
   * whether the chat is still theirs is asked last, right before the read. Fails
   * once this pi closes, which waits for the call: it never waits for another pi.
   */
  readonly #typedBy: TypedBy = async (personId) => {
    await this.#synced();
    const sinceWork = await this.#sinceWork();
    await this.#host.own.ownedBy(personId);
    return sinceWork(await this.#host.transcript.typed());
  };

  /**
   * Whether the desk of the teammate `request`'s chat is with has work in what
   * its person typed there (`hasDeskWork`), up to the last question on its
   * way: the turn's own, which the chat has already where a restart sets
   * the turn up again, those pi holds queued, and `next`. None where the
   * chat can't tell what was typed: the turn goes on without the desk.
   */
  async #hasDeskWork(
    { context: asks, continues, question, scope, turnId }: TurnRequest,
    next?: QueuedQuestion
  ): Promise<boolean> {
    const answerer = mailAnswererOf(asks);
    if (answerer === undefined) {
      return false;
    }
    const own = await this.#conversation.commit(
      async (tx) => await tx.submissionByRequest(this.#conversation.id, turnId),
      context
    );
    const isPlaced =
      continues !== undefined ||
      (own?.type === "input" && own.entry !== undefined);
    let queued: readonly InboxQuestion[];
    let placed: Typed[];
    try {
      // Again where pi placed one meanwhile, so each is in one of the two.
      do {
        queued = this.#inbox;
        // oxlint-disable-next-line no-await-in-loop -- until both are of one moment
        placed = await this.#typed();
      } while (
        queued.map(({ id }) => id).join(",") !==
        this.#inbox.map(({ id }) => id).join(",")
      );
    } catch {
      // Logged, and tried again, by the sync itself (`#syncSoon`).
      return false;
    }
    const sinceWork = await this.#sinceWork();
    return await hasDeskWork(
      this.#env,
      scope.personId,
      answerer,
      sinceWork([
        ...placed,
        // Newer than any entry, unless it asks one of them again.
        ...(isPlaced
          ? []
          : [
              {
                question: 0,
                wrote: question.again ?? Infinity,
                text: typedOf(question, question.text),
              },
            ]),
        ...[
          ...queued.map((each) =>
            typedOf(questionDataOf(each.data), inboxText(each))
          ),
          ...(next === undefined ? [] : [typedOf(next, next.text)]),
        ].map((text) => ({ question: 0, wrote: Infinity, text })),
      ]),
      asks.reviews !== undefined
    );
  }

  /**
   * What the person had open as they asked `request`, by name, as they may
   * open it now: none for what they may not, or when it can't be read, as
   * the question stands without it.
   */
  async #viewedBy({
    scope: { personId },
    viewing,
  }: TurnRequest): Promise<QuestionSubject | undefined> {
    if (viewing === undefined) {
      return undefined;
    }
    try {
      const member = await memberOf(this.#env, personId);
      return member === undefined
        ? undefined
        : await viewedSubject(this.#env, member, viewing);
    } catch (error) {
      log.warn("chat.viewing_unread", {
        chatSession: this.#name,
        ...errorFields(error),
      });
      return undefined;
    }
  }

  /**
   * Admits the turn's model through the gateway, on the key its record
   * says pays, for a turn whose asker's admission isn't at hand: a restart
   * lost it. After the turn's guard (`#setUpGuard`).
   */
  async #admit({
    scope,
    question,
    modelKey,
  }: TurnRequest): Promise<AdmittedSession> {
    // An older parked turn may not say who pays. Refuse only the attempt
    // to run it. The transcript of a settled turn remains readable.
    if (!modelCredentialSchema.safeParse(modelKey).success) {
      throw agentErrors.create("agent.turn_lost");
    }
    return await models(this.#env).admitChat(scope, question, this.#sources, {
      key: modelKey,
    });
  }

  /** What ends a routine's own turn without an answer; none in any other. */
  #quietEnd({
    routine,
  }: TurnRequest["context"]): Pick<ChatAgent, "nothingNew"> {
    return routine === true
      ? {
          nothingNew: nothingNew(async () => {
            await this.#synced();
            return await this.#host.transcript.mayEndQuiet();
          }),
        }
      : {};
  }

  /**
   * Installs the chat's extension with what the turn runs with: `turn`,
   * `history`, the transcript as the turn starts, and `asked`, its model
   * as admitted for this turn alone, refused before anything runs. After
   * the turn's guard (`#setUpGuard`).
   */
  async #setUp(
    request: TurnRequest,
    turn: CodeTurn,
    history: readonly Message[],
    asked: AdmittedSession
  ): Promise<void> {
    const env = this.#env;
    const { scope } = request;
    const viewing = await this.#viewedBy(request);
    // Shown in the chat as it goes (`#sync`): a rate limit waited out,
    // another model answering instead. Counted in the turn's record.
    const onWait = (waiting: ModelWait | null) => {
      this.#paceWait(request.turnId, waiting);
      if (waiting !== this.#waiting) {
        this.#waiting = waiting;
        this.#syncSoon();
      }
    };
    // Each request is admitted again, by the rules as they stand then
    // (models/models.ts `relay`), and carries everything the chat has read
    // from, as of its guard: the rules judge it by all of it.
    const admitted = models(env).loopOf(asked, () => this.#sources, onWait);
    // The write the turn's code held, while it waits on its person.
    // A turn stopped waits on nothing: it ends, and its end declines.
    const waiting = () => {
      const held = this.#write.get();
      return held?.turnId === request.turnId && this.#stopped === undefined
        ? held
        : undefined;
    };
    const answersFirst = isRoutineKey(request.question.key);
    // Whom the chat is with, read as each request is put together, so none
    // goes by an earlier read. Why it couldn't be read is the guard's to
    // say, which is asked next: a hook can refuse nothing itself.
    let teammateRefused: Error | undefined;
    const { takesWork } = request.context;
    // Their last message, where it gave the Soul work (`takeWork`).
    let gave: string | undefined;
    const teammate = async (): Promise<ChatTeammate | undefined> => {
      try {
        const now = await this.#host.own.teammate(scope.personId);
        teammateRefused = undefined;
        return now;
      } catch (error) {
        teammateRefused =
          error instanceof Error ? error : new Error(String(error));
        return undefined;
      }
    };
    // What a turn nobody is there for may cost, `usd` under way with it.
    const affords = async (usd: number) => {
      if (
        scope.unattended === true &&
        (await this.spentIn(request.turnId)) + usd >= unattendedMostUsd
      ) {
        throw agentErrors.create("agent.turn_spent");
      }
    };
    // The turn's guard: no request while the write it held waits, and what
    // the chat may read now, asked before each request and each summary.
    // One that stops the turn is its answer, as one that can't be read is:
    // no request goes (`guardedStream`), and no summary is made
    // (`beforeCompact`).
    const guard = {
      // A routine's run goes on to its answer past the write it held.
      holds: () => !answersFirst && waiting() !== undefined,
      withheld: async () => {
        const checked = await this.#guard(scope);
        this.#sources = checked.sources;
        if (checked.stop !== undefined) {
          throw permissionErrors.create("permission.person_inactive");
        }
        if (teammateRefused !== undefined) {
          throw teammateRefused;
        }
        await affords(0);
        this.#withheldSeen = checked.withheld;
        return new Set(checked.withheld);
      },
      stop: (reason: Error) => {
        this.#stop(request.turnId, stopOf(reason));
      },
    };
    // Each request, a summary's too, sent only as the turn's guard lets it
    // (`guardedStream`): one that fails turns pi's retry off
    // (`retryPolicy`), seen before pi classifies it, as the first to wait
    // on its result. Each counted in the turn's record: the first's time
    // and its first token's, and what each used as the gateway charged it.
    const sending: AgentModel["stream"] = (model, sent, options) => {
      const pace = this.#paceOf(request.turnId);
      const events = admitted.stream(model, sent, options);
      void (async () => {
        const answer = await events.result();
        if (answer.stopReason === "error") {
          this.#asked.since = true;
        }
      })();
      if (pace === undefined) {
        return events;
      }
      pace.firstRequestAt ??= Date.now();
      return tapped(
        model,
        events,
        () => {
          pace.firstTokenAt ??= Date.now();
        },
        ({ usage }) => {
          pace.inputTokens += inputTokens(usage);
          pace.outputTokens += usage.output;
          pace.cacheReadTokens += usage.cacheRead;
          pace.cacheWriteTokens += usage.cacheWrite;
          pace.cost += usage.cost.total;
        }
      );
    };
    const reader = () => ({
      reader: this.#harness,
      conversationId: this.#conversation.id,
    });
    // The same guard for what else of the turn asks a model: one that stops
    // the turn has it ask nothing.
    const admit = async () => {
      const stop = await requestRefusal(guard, reader(), context);
      if (stop !== undefined) {
        guard.stop(stop);
        throw stop;
      }
      // pi sees nothing of a tool at work, and one that goes on to its next
      // request isn't overdue (`#watchdog`).
      this.#progressAt = Date.now();
    };
    // For a tool, whom the chat is with is read here, as no request of the
    // turn's own does while it is at work.
    const mayAsk = async () => {
      await teammate();
      await admit();
    };
    // What its owner wants `now`, a Soul without work, for, kept before the
    // model reads what they said, whichever request is the first to: one they
    // sent while the turn ran too, where it is still theirs by then. What
    // fails here leaves it without, and its request goes. Whether it asked:
    // the Soul may be another since.
    const takeWork = async (
      now: ChatTeammate | undefined,
      signal: AbortSignal | undefined
    ): Promise<boolean> => {
      if (takesWork === undefined) {
        return false;
      }
      let asks = false;
      try {
        const unanswered = await this.#unanswered();
        if (unanswered === undefined) {
          return false;
        }
        const { id: message, said } = unanswered;
        gave = undefined;
        if (said === "" || now?.theirs !== true || now.role !== "") {
          return false;
        }
        const before = await this.#harness.snapshot(WorkAskedDoc, context);
        if (before?.settled !== message) {
          await admit();
          asks = true;
          await takeWorkFrom(
            env,
            {
              scope,
              session: asked,
              provenance: this.#sources,
              signal,
              decided: async (work) => {
                await this.#keepDecided(message, work);
              },
            },
            now,
            said
          );
          this.#progressAt = Date.now();
        }
        const after = await this.#harness.snapshot(WorkAskedDoc, context);
        gave = after?.closed === message ? said : undefined;
        return asks;
      } catch (error) {
        log.warn("chat.work_undecided", errorFields(error));
        return asks;
      }
    };
    const asking = guardedStream(guard, reader, context, sending);
    this.#models.setProvider(
      createProvider({
        id: gateway,
        auth: {
          apiKey: {
            name: "Grasp's model gateway",
            resolve: async () => await Promise.resolve({ auth: {} }),
          },
        },
        models: [{ ...admitted.model, provider: gateway }],
        api: { stream: asking, streamSimple: asking },
      })
    );
    const waited = async (tx: Tx, ms: number) => {
      const record = await tx.doc(TurnDoc);
      if (requestOf(record)?.turnId === request.turnId) {
        record.waitedMs += ms;
      }
    };
    const waits = heldWaits({
      answersFirst,
      waiting,
      hear: async (held, told) => await this.#hear(held, told),
      waited,
      heard: (id) => {
        this.#heard(id);
      },
    });
    /** What the person typed in the chat, up to what runs now. */
    const typedHere = async () => {
      await this.#synced();
      return await this.#host.transcript.said();
    };
    // As the routine's, only where its card is.
    const proposed =
      request.context.reviews === undefined ||
      scope.via !== "web" ||
      scope.plan === true ||
      scope.unattended === true ||
      request.context.asked === true
        ? {}
        : proposedBy(
            env,
            scope.personId,
            request.context.reviews,
            {
              renames: request.context.renames === true,
              // One with no set work keeps its rules with that.
              notes: takesWork === undefined,
            },
            async () => await this.#recentQuestions()
          );
    const extensions = [
      // First: its gate decides before any other opens a run for a call.
      answersFirst ? heldAnswers({ waiting }) : waits,
      ...chatAgent({
        // A turn's request starts: from now, pi retries nothing (`retryPolicy`).
        asking: () => {
          this.#asked.since = true;
        },
        ...turn,
        web:
          env.RUNTIME_PROFILE === "cloudflare"
            ? await import("./assistant/web.ts").then(
                async ({ webFor }) =>
                  await webFor(
                    turn,
                    request,
                    this.#conversation,
                    this.#host.own.webReads,
                    waited,
                    async () => {
                      await this.#synced();
                      return {
                        said: await this.#host.transcript.latestSaid(),
                        typed: await this.#host.transcript.latestTyped(),
                      };
                    }
                  )
              )
            : undefined,
        context: contextOf(request, history, this.#host.kv),
        assets: env.ASSETS,
        history,
        deskWork: await this.#hasDeskWork(request),
        typedBy: this.#typedBy,
        readLog: async (cursor, reading) =>
          await this.#conversation.entries(
            { order: "descending" },
            50,
            cursor,
            reading
          ),
        canRequestSecret: (callId) =>
          this.#host.transcript.canRequestSecret(callId),
        planWritten: (callId) => {
          if (scope.planOver === undefined) {
            throw new Error(
              "There is no App here the person may change now, so there is nothing to plan: tell them so."
            );
          }
          this.#host.own.planWritten(callId, scope.planOver);
        },
        ...(viewing === undefined
          ? {}
          : { viewing: { question: request.question.text, subject: viewing } }),
        teammate: async (signal) => {
          const before = await teammate();
          const now = (await takeWork(before, signal))
            ? await teammate()
            : before;
          // It may be another's since it took on its work, which is told to
          // its owner alone. Whether that is kept goes by what it holds now.
          return now === undefined
            ? undefined
            : teammateNoteText(
                now,
                now.theirs &&
                  gave !== undefined &&
                  holdsWhole(now.playbook ?? "", gave)
              );
        },
        // What they said is read only where the Soul is theirs.
        ownSoul: async () => {
          const now = await this.#host.own.teammate(scope.personId);
          return now?.theirs === true
            ? {
                playbook: now.playbook ?? "",
                ...(await this.#recentQuestions()),
              }
            : undefined;
        },
        ...(request.context.routines === undefined
          ? {}
          : {
              routine: proposeRoutine(
                env,
                scope,
                request.context.routines,
                request.context,
                {
                  waited,
                  said: typedHere,
                  readOthers: async () => {
                    await this.#synced();
                    return (
                      this.#host.own.webReads.readUntrusted() ||
                      (await this.#host.transcript.holdsOthersWords())
                    );
                  },
                  hides: async (brief, shown) => {
                    const [{ hidesRead }, typed] = await Promise.all([
                      import("./assistant/web.ts"),
                      typedHere(),
                    ]);
                    return (
                      // No word of a picture can be looked up.
                      this.#host.own.webReads.readAttachment() ||
                      (await hidesRead(
                        this.#conversation,
                        request,
                        brief,
                        `${typed}\n${shown}`
                      ))
                    );
                  },
                }
              ),
            }),
        ...this.#quietEnd(request.context),
        ...proposed,
        ...(request.context.helpers === undefined
          ? {}
          : {
              askSoul: askSoul(
                turn,
                request.context.helpers,
                {
                  model: request.question.model,
                  ...(request.question.effort === undefined
                    ? {}
                    : { effort: request.question.effort }),
                  // The deployment's own is what a question that names none has.
                  ...(request.modelKey.credential === "platform"
                    ? {}
                    : { credential: request.modelKey.credential }),
                },
                request.turnId,
                this.#hears
              ),
            }),
        // Only where the answer reaches the person alone, in a turn they
        // started (`personal`, workspace.ts `answersAlone`): their own chat
        // in Grasp's app, or their direct message on a chat app (GRA-1920),
        // each of which shows a notice of every memory with its Undo
        // (chat/assistant/remember.ts; channels/undo.ts). What they said there
        // is the only word of theirs it may keep. Never a chat others share,
        // nor a question a routine asked while they are away.
        ...(request.personal && scope.unattended !== true
          ? {
              remember: rememberTool(
                env,
                scope,
                async () => await this.#recentQuestions(),
                mayAsk,
                asked
              ),
            }
          : {}),
        // A chat app's conversation carries no files.
        ...(isChannelWorkspace(scope.workspaceId)
          ? { toolHooks: [] }
          : readAlone({
              turn,
              session: asked,
              admitted: mayAsk,
              affords,
              provenance: () => this.#sources,
            })),
        // Only in a person's own chat.
        ...(request.shared
          ? {}
          : {
              thinking: showThinking(
                async () => await brainOf(env, scope.personId)
              ),
            }),
        // The pictures its questions carry, shown to a model that takes
        // pictures; to any other, their questions' words alone.
        ...(admitted.model.input.includes("image")
          ? {
              picture: async (fileId: string, maxBytes: number) =>
                await this.#host.picture(fileId, maxBytes),
            }
          : {}),
        ...guard,
      }),
      // Last: an answer its run goes on from by itself isn't its whole one.
      ...(answersFirst ? [waits] : []),
    ];
    for (const extension of extensions) {
      this.#registry.install(extension);
    }
    await this.#conversation.configure(
      {
        model: { provider: gateway, modelId: admitted.model.id },
        extensions,
      },
      context
    );
  }

  /**
   * Only placed questions count, including queued ones. A user role alone
   * can be a host note or a summary. Even for a question only the first
   * part is theirs: files, connection notes and recall follow it. Of that,
   * nothing they quote (`unquoted`), and none of what others wrote with
   * them: an answer to the agent's own questions (`asksPerson`), or a
   * routine's task they didn't type whole, whose `typed` holds only words
   * to find addresses by (routines.ts `typedInTask`). Of the last three,
   * whatever is left of them: never an older one in place of one left out,
   * which may correct it.
   */
  async #recentQuestions() {
    let left = 3;
    const messages: string[] = [];
    let latest: EntryId | undefined;
    // A question, until what came before it says whether it only answers.
    let asked: { id: EntryId; words: string } | undefined;
    const take = () => {
      if (asked !== undefined && asked.words !== "") {
        latest ??= asked.id;
        messages.unshift(asked.words);
      }
      asked = undefined;
    };
    let cursor: Cursor | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- newest first, until three questions
      const page = await this.#conversation.entries(
        { order: "descending" },
        50,
        cursor,
        context
      );
      for (const { id, kind, data, model } of page.items) {
        const [message] = model ?? [];
        if (message?.role === "assistant") {
          if (asksPerson(message)) {
            asked = undefined;
          }
          take();
        } else if (
          kind === questionKind &&
          message?.role === "user" &&
          !isCardAnswer(questionDataOf(data).key)
        ) {
          take();
          if (left > 0) {
            left -= 1;
            asked = { id, words: ownWordsOf(message, questionDataOf(data)) };
          }
        }
        if (left === 0 && asked === undefined) {
          break;
        }
      }
      cursor = page.next;
    } while (cursor !== undefined && (left > 0 || asked !== undefined));
    take();
    return {
      messages,
      answering:
        latest === undefined ? undefined : await this.#answeringBefore(latest),
    };
  }

  /** Keeps what was decided on `message` as work (`WorkAskedDoc`): a later one that gave none leaves which gave some. */
  async #keepDecided(
    message: number,
    { gave, settled }: DecidedWork
  ): Promise<void> {
    await this.#conversation.commit(async (tx) => {
      const asked = await tx.doc(WorkAskedDoc);
      if (settled) {
        asked.settled = message;
      }
      if (gave) {
        asked.closed = Math.max(asked.closed ?? message, message);
      }
    }, context);
  }

  /**
   * The person's own words in the newest question, and its entry, or that of
   * the message it asks again, while the agent has answered nothing to it: what
   * a failed or cut-off request left is no answer. "" where it holds none, as a
   * card's answer: never an older one's.
   */
  async #unanswered(): Promise<{ id: number; said: string } | undefined> {
    let cursor: Cursor | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- newest first, until either
      const page = await this.#conversation.entries(
        { order: "descending" },
        10,
        cursor,
        context
      );
      for (const { id, kind, data, model } of page.items) {
        const [message] = model ?? [];
        if (kind === questionKind && message?.role === "user") {
          const question = questionDataOf(data);
          return {
            id: question.again ?? id,
            said: isCardAnswer(question.key)
              ? ""
              : ownWordsOf(message, question),
          };
        }
        if (
          message?.role === "assistant" &&
          message.stopReason !== "error" &&
          message.stopReason !== "aborted"
        ) {
          return undefined;
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return undefined;
  }

  /**
   * The agent's last words before entry `id`, as the chat's context gives
   * them the model: what it withholds left out (`withhold`), never pi's
   * stored entries, which keep them as written. None once a summary took
   * that entry in.
   */
  async #answeringBefore(id: EntryId): Promise<string | undefined> {
    const view = await this.#conversation.context(context);
    const at = view.entries.findIndex((entry) => entry.id === id);
    return at === -1
      ? undefined
      : lastWordsOf(view.contributions.slice(0, at).flat());
  }

  /** What this object saw of turn `turnId`, if it is the one under way. */
  #paceOf(turnId: string): Pace | undefined {
    return this.#pace?.turnId === turnId ? this.#pace : undefined;
  }

  /** Counts what the gateway said turn `turnId`'s request waits on now. */
  #paceWait(turnId: string, waiting: ModelWait | null): void {
    const pace = this.#paceOf(turnId);
    if (pace === undefined) {
      return;
    }
    const now = Date.now();
    if (pace.waitingSince !== undefined) {
      pace.rateLimitWaitMs += now - pace.waitingSince;
      pace.waitingSince = undefined;
    }
    if (waiting?.kind === "rate_limited") {
      pace.rateLimitWaits += 1;
      pace.waitingSince = now;
    } else if (waiting?.kind === "fallback") {
      pace.fallbacks += 1;
    }
  }

  /** How the turn whose input settled as `settled` ended. */
  async #endOf(settled: SettledSubmissionRecord): Promise<TurnEnd> {
    const stopped = this.#stopped;
    if (stopped !== undefined) {
      return { outcome: "failed", answer: "", stopped };
    }
    if (settled.type === "write") {
      return { outcome: "failed", answer: "" };
    }
    if (settled.status === "done") {
      const page = await this.#conversation.entries(
        { minEntryId: settled.answer, maxEntryId: settled.answer },
        1,
        undefined,
        context
      );
      const [message] = page.items[0]?.model ?? [];
      return {
        outcome: "answered",
        answer: message?.role === "assistant" ? textOf(message) : "",
      };
    }
    if (settled.reason === "aborted") {
      return { outcome: "cancelled", answer: "" };
    }
    // Restarts cut its request or a step off more often than pi tries
    // again (`retryPolicy`, `restartLimit`).
    if (
      settled.reason === "interrupted" ||
      settled.reason === "restart_limit"
    ) {
      return { outcome: "failed", answer: "", error: cutOffTooOften };
    }
    return {
      outcome: "failed",
      answer: "",
      error:
        typeof settled.detail === "string" ? settled.detail : settled.reason,
    };
  }

  /**
   * Brings the chat's transcript and followers up to date soon (`#sync`): once at a time,
   * and again once more if anything changed meanwhile. One that failed is
   * made good by the next change, or the object's next open.
   */
  #syncSoon(): void {
    this.#stale = true;
    if (this.#syncing !== undefined) {
      return;
    }
    const syncing = (async () => {
      try {
        while (this.#stale) {
          this.#stale = false;
          // oxlint-disable-next-line no-await-in-loop -- one sync at a time
          await this.#sync();
        }
      } finally {
        this.#syncing = undefined;
      }
    })();
    this.#syncing = syncing;
    this.#host.waitUntil(
      (async () => {
        try {
          await syncing;
          this.#behind = false;
          const unrecorded = this.#unrecorded;
          this.#unrecorded = undefined;
          if (unrecorded !== undefined) {
            this.#record(unrecorded);
          }
        } catch (error) {
          log.warn("chat.sync_failed", {
            chatSession: this.#name,
            turnId: this.#active,
            ...errorFields(error),
          });
          // Woken soon to sync again, even with nothing else to do.
          this.#behind = true;
          try {
            this.#host.arm(this.nextWake());
          } catch {
            // pi failed: its host opens it again, which syncs as it opens.
          }
        }
      })()
    );
  }

  /** Brings the chat's transcript and followers up to date with everything up to now. */
  async #synced(): Promise<void> {
    this.#syncSoon();
    await this.#syncing;
  }

  /**
   * Brings the chat's transcript and followers up to date from the turn's
   * record, in this order: what was committed since the last sync
   * (`#showNew`), the answer
   * streaming in, what its model waits on, whether a turn runs, and, once
   * the turn is settled, its capture for the Brain. A turn whose runs
   * ended with no `run` waiting on it (a restart left it) is settled here.
   * Each the latest, never an older one after it; each told again until
   * it is through.
   */
  async #sync(): Promise<void> {
    await this.#deliverWebDecisions();
    const before = await this.#harness.snapshot(TurnDoc, context);
    const turnId = before === undefined ? undefined : this.#turnIdOf(before);
    if (before === undefined || turnId === undefined) {
      return;
    }
    // What holds of the turn is decided before what is new is shown: a turn settled
    // already, or one nothing waits on whose runs are over, has every
    // entry committed, so what is shown below holds its answer before the
    // chat's object is told it ended or the capture goes. One that settles
    // during this sync is told by the next, which its settling asks for.
    const left =
      !before.ended && !this.#busy() && this.#taking?.turnId !== turnId;
    // A turn owes its capture once it settled: never looked for with each
    // bit of an answer streaming in, whose end syncs again.
    const owed = this.#partial === null ? await this.#owed() : [];
    if (await this.#showNew()) {
      this.#sawText(turnId);
    }
    this.#showPartial(turnId);
    // After what is new: a question pi just placed shows as asked before it
    // leaves the queue.
    const queuedNow = JSON.stringify(this.#inbox.map(({ id }) => id));
    if (queuedNow !== this.#told.queued) {
      this.#host.show({
        queued: this.#inbox
          .filter(({ data }) => !isCardAnswer(questionDataOf(data).key))
          .map((question) => queuedOf(question, this.#host)),
      });
      this.#told.queued = queuedNow;
    }
    const waiting = this.#waiting;
    if (waiting !== this.#told.waiting) {
      this.#host.show({ waiting });
      this.#told.waiting = waiting;
    }
    this.#showReading();
    if (left) {
      const settled = await this.#endOfTurn(turnId);
      if (settled !== undefined) {
        await (settled.unsubmitted
          ? this.#restore(turnId, true)
          : this.#settle(turnId, settled.end, true));
        return;
      }
    }
    const turn = (await this.#harness.snapshot(TurnDoc, context)) ?? before;
    // A run parked on its person's decision works on nothing: its page and
    // list read it as waiting for them (`#showParked`), not working.
    const running =
      !(before.ended && turn.ended && this.#turnIdOf(turn) === turnId) &&
      !this.#parked();
    // Its person's list is told by the chat's object (`ChatHost.show`).
    if (running !== this.#told.running) {
      this.#host.show({ running });
      this.#told.running = running;
    }
    await this.#showCutOff(running);
    for (const key of owed) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await this.#deliver(key);
    }
    // After what is new, so what it said before it waits is shown first.
    this.#showParked();
  }

  /**
   * Tells the chat's object whether its last turn ended cut off (`cutOff`),
   * once that changed: read only while no turn runs (`running`), as none
   * is cut off while one does.
   */
  async #showCutOff(running: boolean): Promise<void> {
    const cutOff = !running && (await this.cutOff());
    if (cutOff !== this.#told.cutOff) {
      this.#host.show({ cutOff, passes: cutOff && (await this.passes()) });
      this.#told.cutOff = cutOff;
    }
  }

  /**
   * Whether what cut the last turn off passes by itself (models/models.ts
   * `failurePasses`).
   */
  async passes(): Promise<boolean> {
    const live = await this.#harness.snapshot(
      LiveDoc,
      this.#conversation.id,
      context
    );
    const failed = live?.runFailure;
    return failed?.reason === "model_error" && failurePasses(failed.detail);
  }

  /**
   * Tells the chat's object that a code step's changes now wait on its
   * person's decision, its run parked on it, once a step
   * (`ChatHost.parked`).
   */
  #showParked(): void {
    const parked = this.waitsOnPerson()
      ? (this.#write.get()?.step ?? null)
      : null;
    if (parked !== null && parked !== this.#told.parked) {
      this.#host.parked(parked);
    }
    this.#told.parked = parked;
    // The chat's pages read the step again (`ChatWaits.step`) whenever
    // it changes: it waits, or no longer does, whoever decided it (in the
    // chat, on a Teams card, in the Inbox, by Stop or a message instead).
    // Once a change.
    const held = JSON.stringify(this.#askTask()?.id ?? this.heldStep());
    if (held !== this.#told.held) {
      this.#host.heldChanged();
      this.#told.held = held;
    }
  }

  /**
   * Shows the chat's followers the answer streaming in now, if it changed
   * since they were shown it: turn `turnId`'s.
   */
  #showPartial(turnId: string): void {
    const partial = this.#partial;
    if (partial === this.#told.partial) {
      return;
    }
    this.#host.show({
      partial:
        partial === null ? null : partialOf(partial, this.#thinking.soFar()),
    });
    this.#told.partial = partial;
    if (partial !== null && textOf(partial) !== "") {
      this.#sawText(turnId);
    }
  }

  /** Shows the chat's followers how far its call that reads many files is, once that changed. */
  #showReading(): void {
    const reading = this.#reading;
    const now = JSON.stringify(reading);
    if (now !== this.#told.reading) {
      this.#host.show({ reading });
      this.#told.reading = now;
    }
  }

  /**
   * Notes that turn `turnId`'s first text reached the chat's followers:
   * the first the person could read.
   */
  #sawText(turnId: string): void {
    const pace = this.#paceOf(turnId);
    if (pace !== undefined) {
      pace.firstTextAt ??= Date.now();
    }
  }

  /**
   * The ID of the turn `turn` records: its request, which holds all the
   * turn runs with, is parsed once, not at each sync of its answer.
   */
  #turnIdOf({ request }: Readonly<TurnRecord>): string | undefined {
    if (this.#syncedTurn?.request !== request) {
      this.#syncedTurn = { request, turnId: requestOf({ request })?.turnId };
    }
    return this.#syncedTurn.turnId;
  }

  /** The captures settled turns owe, by their turn IDs (`CaptureDoc`). */
  async #owed(): Promise<string[]> {
    const keys: string[] = [];
    let cursor: Cursor | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- page after page
      const page = await this.#storage.scanDocuments(
        {
          scope: { kind: "session" },
          at: "current",
          kind: CaptureDoc.definition.kind,
        },
        20,
        cursor,
        context
      );
      for (const { key } of page.items) {
        if (key !== undefined) {
          keys.push(key);
        }
      }
      cursor = page.next;
    } while (cursor !== undefined);
    return keys;
  }

  /**
   * Delivers the capture turn `key` owes (`captureTurn`), naming its
   * answer as the transcript shows it (`#keep`), and when, then retires
   * it: at least once, as a call retried or a retire that failed delivers
   * it again. The Workspace notes it once whatever: one event, by an ID
   * the turn's source gives it (`Workspace.captureTurn`).
   */
  async #deliver(key: string): Promise<void> {
    const owed = await this.#harness.snapshot(CaptureDoc, key, context);
    if (owed === undefined) {
      return;
    }
    const answeredAt =
      owed.answerId === null
        ? undefined
        : await answeredAtIn(this, owed.answerId);
    if (answeredAt !== undefined) {
      await this.#host.captured({ ...owed, answeredAt });
    }
    await this.#conversation.commit(async (tx) => {
      await tx.retireDoc(CaptureDoc, key);
      const turn = await tx.doc(TurnDoc);
      if (requestOf(turn)?.turnId === key) {
        turn.captureOwed = false;
      }
    }, context);
  }

  /**
   * How turn `turnId` ended, as pi settled its last input (`#endOf`): marked
   * `unsubmitted` when it never reached pi, with no end when it asked the
   * model nothing (`askedNothing`); none while that is in flight.
   */
  async #endOfTurn(
    turnId: string
  ): Promise<{ end?: TurnEnd; unsubmitted?: true } | undefined> {
    const last = await this.#lastInputOf(turnId);
    if (last === undefined) {
      return { unsubmitted: true };
    }
    const { status } = await last.status(context);
    if (status !== "done" && status !== "unanswered") {
      return undefined;
    }
    const settled = await last.wait(context);
    return askedNothing(settled) ? {} : { end: await this.#endOf(settled) };
  }

  /**
   * Shows the entries through `through` (`ShownDoc`), whose messages are
   * `shown`, keeping in the same transaction what pi doesn't of them
   * (`ChatTranscript.keep`), and the turn's answer, by its message's ID,
   * for its capture: in the capture it owes too once it settled, before
   * the next question can replace this record. `shown` that begins with a
   * question queued into the turn owes the capture of the answer before
   * it now, as that question's turn would have: by its own key.
   */
  async #keep(
    shown: readonly ShownMessage[],
    through: EntryId | null
  ): Promise<void> {
    await this.#conversation.commit(async (tx) => {
      // The last answer kept now, as the transcript names it, for the
      // turn's capture.
      let answerId: number | undefined;
      const doc = await tx.doc(ShownDoc);
      doc.after = through;
      this.#host.transcript.keep(shown);
      for (const { entryId, files, message } of shown) {
        // A response or a question is the first message its entry shows.
        const id = messageIdOf(entryId, 0);
        if (message.role === "assistant") {
          answerId = id;
        }
        // Each question's files are its own from now on: never carried again.
        if (files !== undefined) {
          this.#host.carried(id, files);
        }
      }
      const turn = await tx.doc(TurnDoc);
      const request = requestOf(turn);
      if (
        shown[0]?.queued === true &&
        turn.answerId !== null &&
        request !== undefined
      ) {
        await tx.doc(CaptureDoc, `${request.turnId}:${turn.answerId}`, {
          outcome: "answered",
          answerId: turn.answerId,
        });
        turn.answerId = null;
      }
      if (answerId === undefined) {
        return;
      }
      turn.answerId = answerId;
      if (turn.ended && turn.captureOwed && request !== undefined) {
        // Owed, so there: the seed is never used.
        const owed = await tx.doc(CaptureDoc, request.turnId, {
          outcome: "answered",
          answerId,
        });
        owed.answerId = answerId;
      }
    }, context);
    this.#shownThrough = through;
    if (shown.length > 0) {
      this.#host.said(shown.map(({ message }) => message));
      this.#host.kept();
    }
  }

  /**
   * Shows the entries committed since the last sync, each once it is
   * known whether pi went on after it (`#keep`). Whether it showed a
   * response with words.
   */
  async #showNew(): Promise<boolean> {
    // Before the entries are read: pi may end its run meanwhile, and an
    // entry read before then is judged as of then.
    const running = this.#running;
    const last = await this.#harness.snapshot(ShownDoc, context);
    const after = last?.after ?? null;
    const entries: EntryRecord[] = [];
    let cursor;
    do {
      // oxlint-disable-next-line no-await-in-loop -- page after page
      const page = await this.#conversation.entries(
        {
          order: "ascending",
          ...(after === null ? {} : { minEntryId: after }),
        },
        100,
        cursor,
        context
      );
      entries.push(...page.items.filter(({ id }) => id !== after));
      cursor = page.next;
    } while (cursor !== undefined);
    // Kept a question queued into the turn at a time (`queueQuestion`):
    // the answer kept before one is the answer to the question before it,
    // whose capture is owed then (`#keep`).
    const parts: { shown: ShownMessage[]; through: EntryId | null }[] = [
      { shown: [], through: after },
    ];
    const seen: EntryId[] = [];
    for (const [index, entry] of entries.entries()) {
      const cut = cutAttempt(entry, entries.slice(index + 1), running);
      // Shown only once it is known whether pi went on after it.
      if (cut === undefined) {
        break;
      }
      seen.push(entry.id);
      const thinkingMs = this.#thought.get(entry.id);
      const messages = cut
        ? []
        : shownOf(entry, wentOnIn(entries.slice(index + 1)) === true).map(
            (message) =>
              thinkingMs === undefined ? message : { ...message, thinkingMs }
          );
      if (messages[0]?.queued === true) {
        parts.push({ shown: [], through: entry.id });
      }
      const part = parts.at(-1);
      if (part !== undefined) {
        part.shown.push(...messages);
        part.through = entry.id;
      }
    }
    if (seen.length === 0) {
      return false;
    }
    for (const part of parts) {
      // A part that begins with a queued question has nothing before it.
      if (part.shown.length > 0 || part.through !== after) {
        // oxlint-disable-next-line no-await-in-loop -- in order
        await this.#keep(part.shown, part.through);
      }
    }
    const shown = parts.flatMap((part) => part.shown);
    for (const id of seen) {
      this.#thought.delete(id);
    }
    return shown.some(
      ({ message }) => message.role === "assistant" && textOf(message) !== ""
    );
  }
}
