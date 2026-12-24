import {
  wellFormedString,
  identifierSchema,
  namesPerEntityMax,
} from "@grasp-os/shared/brain-contract";
import { identifierMaxLength } from "@grasp-os/shared/identifier";
import { z } from "zod";

import { principalSchema } from "./common.ts";
import type { RecallOverview, EmbedModel } from "./recall.ts";
import { embedModelSchema } from "./recall.ts";
import type { ProposalSources } from "./skills.ts";
import { sourceIdSchema, changeKeySchema } from "./sources.ts";
import type { SourceId } from "./sources.ts";

/** Extraction since this instance started. Reads include retries and
 * fallbacks, never checks. A batch counts once for the whole call. */
export interface ExtractionOverview {
  since: Date;
  full: number;
  /** Incremental reads and deletion-only edits that needed no reader. */
  diffed: number;
  copied: number;
  skippedEmpty: number;
  batched: number;
}

/**
 * Which of the host's models a call asks for: its careful one, or its
 * quick one, cheaper, for a check (the host's model roles).
 */
export const modelRoles = ["careful", "quick"] as const;

/** Most characters of a model call's purpose, `brain.<kind>[.<step>]`: what the host's gateway takes. */
export { modelPurposeMaxLength as purposeMaxLength } from "@grasp-os/shared/models";
export type ModelRole = (typeof modelRoles)[number];

/**
 * A model call the Brain's background work asks its host to make, through
 * the host's model gateway: what the call is for (`brain.<kind of work>`,
 * and `.<step>` for a kind that makes calls of more than one kind), which
 * of its models, its instructions, its one message, and how long it may
 * take: what is left of its item's time, less a moment. The host cancels
 * the call when that is over, and says so (`timed_out`).
 */
export interface ModelRequest {
  /** At most {@link purposeMaxLength} characters. */
  purpose: string;
  role: ModelRole;
  system: string;
  input: string;
  timeoutMs: number;
  /**
   * The work's last word before each provider request is sent, which the
   * host's gateway awaits with nothing awaited after it: it throws to stop
   * the request, which is then never sent. Given for work that reads
   * sources a person may lose meanwhile (a skill's draft, from the runs
   * it is drawn from): their access decided again, and the work not
   * stopped meanwhile.
   */
  reauthorize?: () => Promise<void>;
}

/**
 * The context window, in tokens, of the models the Brain's work asks (the
 * smallest of them): what a piece of a source read at once is cut to
 * (extraction.ts). Null when the host doesn't know it: then a version is
 * read whole, and a model whose window it overflows refuses the call.
 */
export const contextTokensSchema = z.int().positive().nullable();

/** Most milliseconds a model call may be given: an item's longest time. */
export const modelTimeoutMaxMs = 4 * 60_000;

/** Most seconds a host may ask the queue to wait for its model. */
export const modelWaitMaxSeconds = 3600;

/**
 * Why the queue waits for its model: the provider limits calls
 * (`rate_limited`); the AI account needs someone (`account`: no model
 * set up, a key refused or revoked, out of credit); or the way to a model
 * doesn't work now (`unavailable`: the provider down or hanging, connect
 * or the host out of reach).
 */
export const modelTroubles = [
  "rate_limited",
  "account",
  "unavailable",
] as const;
export type ModelTrouble = (typeof modelTroubles)[number];

/**
 * What the host's model answered: its text, and the model that answered
 * (the host's name for it, as its gateway reports it, which an extracted
 * memory records); that it refused the call as it is (`refused`: the request itself) or that the call ran out of its time
 * (`timed_out`), which fail the item; or that the queue must pause, why,
 * and for how many seconds where the provider said, with no item's attempt
 * spent. A call that throws instead is taken for the host out of reach.
 */
export const modelReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("answer"),
    text: z.string(),
    model: z.string().min(1),
  }),
  z.strictObject({ kind: z.literal("refused") }),
  z.strictObject({ kind: z.literal("timed_out") }),
  z.strictObject({
    kind: z.literal("busy"),
    reason: z.enum(modelTroubles),
    /** What the provider asked, when it said. */
    retryAfterSeconds: z
      .number()
      .positive()
      .max(modelWaitMaxSeconds)
      .optional(),
  }),
]);
export type ModelReply = z.infer<typeof modelReplySchema>;

/** The host's model, as the Brain's background work asks it. */
export type AskModel = (request: ModelRequest) => Promise<ModelReply>;

/**
 * Why an item's attempt failed, as the queue keeps it: a code it controls,
 * never text from a handler or a provider, which could carry content.
 */
export const workErrors = {
  failed: "Its work failed.",
  timed_out: "It ran out of time.",
  interrupted: "The Brain's store stopped while it ran.",
  unknown_kind: "No work of its kind is defined.",
  invalid_payload: "What it carries isn't what its kind takes.",
  model_refused: "The model gateway refused its call.",
  invalid_request: "Its call to the model couldn't be sent as it was.",
  too_many_calls: "It asked the model more often than one attempt may.",
  unreadable: "What it works on can't be read.",
  erased: "What it works on was erased.",
  embedder_unavailable: "The embedder gave no vectors for it.",
  no_progress: "It asked to go on without having done any of its work.",
  invalid_answer: "The model's answer isn't what its work takes.",
  window_too_small:
    "The model's context window can't hold the work's instructions.",
  restoring:
    "The store is restoring an export, so it adds nothing until that is done: it is tried again.",
} as const;
export type WorkErrorCode = keyof typeof workErrors;

/**
 * Errors an item meets the same way on every attempt while the release
 * and the host's models stay as they are: a call the queue won't send
 * (`invalid_request`: its purpose, step, role or size, fixed by the code
 * and the item's payload), or a window too small for the work
 * (`window_too_small`: the window is the host's models'). Parked at the
 * first, never tried again within minutes; it comes back a day later, as
 * any parked item, when a release or the models may have changed.
 */
export const workErrorsParkedAtOnce: readonly WorkErrorCode[] = [
  "invalid_request",
  "window_too_small",
];

/** Items of one kind waiting in the queue. */
export interface WaitingWork {
  kind: string;
  count: number;
  /** When the one waiting longest was added. */
  oldestAddedAt: Date;
}

/**
 * An item parked after too many failures, and why it last failed. It comes
 * back by itself a day later, until it was parked three times (`final`).
 */
export interface ParkedWork {
  /** The queue's own id for it, never used twice: what a requeue names. */
  id: number;
  kind: string;
  attempts: number;
  error: WorkErrorCode;
  /** The error's fixed wording (`workErrors`). */
  message: string;
  parkedAt: Date;
  /** How many times it was parked. */
  parks: number;
  /** Parked for good: it no longer comes back by itself. */
  final: boolean;
}

/** Most parked items an overview lists. */
export const parkedListed = 100;

/**
 * The queue paused for its model: why, since when (with no answer since),
 * and until when it claims nothing.
 */
export interface WorkPause {
  reason: ModelTrouble;
  since: Date;
  until: Date;
}

/**
 * An item whose handler ran past its time and its grace, settled as timed
 * out, still running on its own: its kind and key wait until it ends, and
 * it holds a slot meanwhile.
 */
export interface OverdueWork {
  kind: string;
}

/** The work queue, as staff see it: what waits, what runs, what is parked. */
export interface WorkOverview {
  waiting: WaitingWork[];
  running: number;
  /** The latest parked first, at most `parkedListed`. */
  parked: ParkedWork[];
  /** How many items are parked in all. */
  parkedCount: number;
  /** Null while the model answers. */
  paused: WorkPause | null;
  /** Handlers still running past their time, holding their key and a slot. */
  overdue: OverdueWork[];
  /**
   * How many erasures are recorded and hidden but not yet erased to the
   * last row: the tick finishes them a batch at a time. A count of
   * erasures, never of what they hold.
   */
  erasing: number;
  /**
   * How many sources keep versions but have no current version, so no one
   * can read them: what a replay of the ledger after a restore can leave
   * when the older copy's current version was an erased person's own
   * (erasure.ts). A count, never which.
   */
  sourcesWithoutCurrent: number;
  /**
   * Whether the store keeps anything at all: a version of a source, or a
   * memory. False once erasures took all it held (their history included).
   */
  holding: boolean;
  /**
   * Whether the store answers: `through` once it has read its erasure
   * ledger through; otherwise it answers nothing but this overview, each
   * call refused with why, while a replay after a restore is under way
   * (`replaying`: each call applies one more step) or while the ledger
   * can't be read (`unreadable`: read again at most every 30 s). A store
   * that failed its check as it opened (open-check.ts) is `unreadable`
   * too, read again by no call, and its calls fail with
   * `storeUnsupported`.
   */
  ledgerReplay: "through" | "replaying" | "unreadable";
  /**
   * The tick's own steps before its queue, each with its last failure
   * since the store started: the writing of erasures' ledger entries,
   * cleared once a tick wrote every one (reading the ledger is
   * `ledgerReplay`'s); the erasure of what erasures
   * still hold, set when a version failed to delete, which goes behind the
   * others and is tried again, cleared once a batch deletes all it takes;
   * the sweep
   * of leftover files, cleared once a
   * later sweep reached R2 and had its answer (one with nothing due
   * clears nothing; sweeping waits a quarter of an hour after a failure),
   * the repack of vector codes, cleared once a later tick's repack
   * finishes (tried again next tick), and the rebuild of the word indexes
   * after their rules changed, cleared once a later batch finishes.
   */
  stepsFailed: {
    ledger: StepFailure | null;
    erase: StepFailure | null;
    sweep: StepFailure | null;
    repack: StepFailure | null;
    reindex: StepFailure | null;
    /**
     * The catch-up of quotes (catch-up.ts): judging the sources the adds
     * left unjudged. Cleared once a later tick's step runs through.
     */
    quotes: StepFailure | null;
    /**
     * The tick's step of embedding (embedding.ts): the walk onto the
     * queue, and removing a replaced build's codes. Cleared once a later
     * tick's step runs through.
     */
    embedding: StepFailure | null;
  };
  /** How far the host's embedding model has come over the current chunks. */
  embedding: EmbeddingOverview;
  /**
   * How many bytes the store's SQLite takes, from its page count, never a
   * scan: what `storeBytesMax` holds it to.
   */
  storeBytes: number;
  /**
   * Whether every chunk's words are indexed by the current rules, or a
   * rebuild is under way (`rebuildWords`, or new rules).
   */
  words: "current" | "rebuilding";
  /** The erasures the store applied, as its ledger keeps them. */
  erasures: ErasuresOverview;
  /** Recall by each way, since the store started. */
  recall: RecallOverview;
  extraction: ExtractionOverview;
}

/**
 * The most bytes one Durable Object stores: 10 GB, read as 10^9 bytes a
 * GB, the lower reading. A store full to it fails every write.
 */
export const storeBytesMax = 10 * 1000 ** 3;

/**
 * What a staff action did: `done`; `nothing`, when there was nothing to do
 * (no item of that id parked, or a rebuild under way); `unavailable`, when
 * the store answers nothing yet, as it reads its erasure ledger, and so
 * applied nothing.
 */
export type StaffActionOutcome = "done" | "nothing" | "unavailable";

/** How many erasures are in the ledger, and how many not yet. */
export interface ErasureCount {
  written: number;
  unwritten: number;
}

/**
 * The erasures the store applied, of sources, writers and people, as
 * counts only: written to the ledger or not yet, and by reason. Never
 * which, when, or the SHA-256 the ledger names one by: an unsalted hash
 * of an id confirms to anyone holding the id that it was erased.
 */
export interface ErasuresOverview {
  source: ErasureCount;
  writer: ErasureCount;
  person: ErasureCount;
  byReason: Record<ErasureReason, number>;
}

/**
 * The embedding of the current versions' chunks, by the host's model as
 * the store last saw it at a tick: counts only, never a passage.
 *
 * A replaced build goes in the background once the rebuild's walk is
 * over, up to 16 blocks and 1,024 unpacked codes a tick. Recall never
 * searches the replaced build.
 */
export interface EmbeddingOverview {
  /** The model and its build (`vectorModelNameOf`); null while the host runs none, so nothing is embedded. */
  model: string | null;
  /** Chunks of current versions. */
  chunks: number;
  /** Of those, the ones with vectors of `model`. */
  embedded: number;
  /**
   * Of those, the ones `model` can't embed: the embedder's own answer for
   * the text (its module failed on it twice, it is too long, or not text).
   * Passed over until a re-embed or another build.
   */
  unembeddable: number;
  /** Items of embedding parked after too many failures. */
  parked: number;
  /**
   * Whether the rebuild for `model` is done: since the model last changed
   * or staff last asked for a re-embed, every current version was put on
   * the queue, and every item that put there has settled, none parked.
   * Then every chunk current when the rebuild began, and not replaced
   * since, has vectors of `model` or is counted in `unembeddable`; what
   * was added since may still wait, as `embedded` and `chunks` show. False
   * while the host runs no model. What recall may rely on (GRA-1769).
   */
  rebuilt: boolean;
}

/**
 * Most passages one embed request names: one batch of an item
 * (embedding.ts `embedBatch`), one call of the embedder.
 */
export const embedTextsMax = 16;

/**
 * Passages to embed, and how long the host may take for all of them:
 * what is left of the item's time.
 */
export interface EmbedRequest {
  texts: string[];
  timeoutMs: number;
}

/**
 * What the host's embedders answered, per passage, in order:
 * - its vector;
 * - `unembeddable`: the embedder's own answer that it can't embed that
 *   text (its module failed on it twice, or it is too long, or not text);
 * - null: not embedded this time (its call broke, or the time was up),
 *   which says nothing about the passage.
 * With the model and build that answered, vectors and verdicts alike
 * (null when none came): a verdict of another build than the host's is
 * not its own, and is kept no more than its vectors.
 * Or that the embedders gave nothing at all (`unavailable`), which fails
 * the item: they are the host's own objects, not a provider, so nothing
 * pauses.
 */
export const embedReplySchema = z.discriminatedUnion("kind", [
  z.strictObject({
    kind: z.literal("vectors"),
    model: embedModelSchema.nullable(),
    results: z
      .array(
        z.union([z.array(z.number()), z.literal("unembeddable"), z.null()])
      )
      .max(embedTextsMax),
  }),
  z.strictObject({ kind: z.literal("unavailable") }),
]);
export type EmbedReply = z.infer<typeof embedReplySchema>;

/**
 * The host's embedders, as the Brain's work uses them: the model they run
 * now (null while none ships: nothing is embedded, and the overview says
 * so), and a way to embed passages with it.
 */
export interface Embedders {
  /** The build's fixed corpus mean, when measured. Otherwise use the origin. */
  centre?: number[] | undefined;
  model: EmbedModel | null;
  embed: (request: EmbedRequest) => Promise<EmbedReply>;
}

// Hand-overs: what the host produces (a workflow run, say) reaches the
// Brain through its work queue, never in a call that adds it at once. The
// host puts a source's key on the queue (`handOver`); the item, as it
// runs, asks the host to hand that source over (`HandOvers.handOver`): the
// host reads it from its records then and adds it, through its own way
// of adding, which picks the store its readers belong in. A hand-over
// that fails is retried and, after too many failures, parked where staff
// see it.

/** The classes of work a hand-over may take (`workPriorities`). */
export const handOverPriorities = ["conversation"] as const;
export type HandOverPriority = (typeof handOverPriorities)[number];

/** Most sources one `handOver` puts on the queue. */
export const handOversMax = 100;

/** Sources to put on the queue, each with its class of work. */
export const handOverRequestSchema = z.strictObject({
  items: z
    .array(
      z.strictObject({
        source: sourceIdSchema,
        priority: z.enum(handOverPriorities),
      })
    )
    .min(1)
    .max(handOversMax),
});
export type HandOverRequest = z.infer<typeof handOverRequestSchema>;

/**
 * Why a hand-over was refused for good: what it adds was erased (its key
 * is closed, or its one reader's erasure began), or removed (its key is
 * closed, its history kept: `Brain.removeSources`), the host's answer can't
 * be added (no readers, a text that isn't one), or its text is past a
 * source's bound with nothing smaller to keep.
 */
export const handOverRefusals = [
  "erased",
  "removed",
  "invalid",
  "too_large",
] as const;
export type HandOverRefusal = (typeof handOverRefusals)[number];

/**
 * How a hand-over ended, as the host says it: added as `version`, nothing
 * to add (the source is gone), or refused for good. Each settles the item
 * as done; only a throw tries it again.
 */
export const handOverResultSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("added"), version: z.int().positive() }),
  z.strictObject({ kind: z.literal("nothing") }),
  z.strictObject({
    kind: z.literal("refused"),
    reason: z.enum(handOverRefusals),
  }),
]);
export type HandOverResult = z.infer<typeof handOverResultSchema>;

/**
 * Most hand-overs the host is asked for at once (`HandOvers.handOver`): a
 * page of the queue's items, claimed together, so the host reads and
 * writes what they need once a page rather than once each.
 */
export const handOversPerPage = 25;

/**
 * How the host answers for one source of a page: how it ended
 * (`HandOverResult`), or `failed`, worth trying again (a store out of
 * reach, an audit write that failed, the store restoring an export),
 * which tries that item alone again.
 */
export const handOverAnswerSchema = z.discriminatedUnion("kind", [
  ...handOverResultSchema.options,
  z.strictObject({ kind: z.literal("failed") }),
]);
export type HandOverAnswer = z.infer<typeof handOverAnswerSchema>;

/** The host's side of hand-overs, as the shared store's work uses it. */
export interface HandOvers {
  /**
   * Hands each of `sources` (a page: at most `handOversPerPage`, no key
   * twice) over as the host's records hold it now, and answers for each,
   * in their order (`HandOverAnswer`): how it ended, or `failed`. Never
   * refused for a restore, which would settle it. Throws only for a
   * failure of the whole page, which tries each of its items again. Safe
   * to repeat.
   */
  handOver: (sources: SourceId[]) => Promise<HandOverAnswer[]>;
}

/**
 * One tick of a store (`Brain.work`): its time, the host's model calls and
 * embedders, and the host's side of hand-overs. Hand-overs are the shared
 * store's alone: the shared store's tick hands them over with these, and
 * a person's own store, which never queues one (`handOver` refuses), has
 * none to hand over whatever it is given.
 */
export interface WorkRequest {
  ask: AskModel;
  at: Date;
  embedders: Embedders;
  handOvers: HandOvers;
  /**
   * The context window of the models `ask` asks, in tokens (the smallest
   * of them): what extraction cuts a source's text to, a piece at a time
   * (`contextTokensSchema`). Null when the host doesn't know it.
   */
  contextTokens: number | null;
  /**
   * The host's pick of the sources a skill's draft is drawn from, as it
   * runs (`ProposalSources`): for a person's own store's tick; a store
   * given none drafts nothing.
   */
  proposalSources?: ProposalSources;
}

/**
 * A step of the tick that didn't finish: when, and why, as a code of the
 * store's own (R2 didn't answer in time, or the step failed), never an
 * error's text.
 */
export interface StepFailure {
  at: Date;
  reason: "timed_out" | "failed";
}

/**
 * Why something is erased, as the ledger keeps it: deleted for good by a
 * person or an admin (`deleted`), its retention over (`retention`), the
 * person erased by an admin (`person_erased`), or the person withdrew
 * (`withdrawn`, an interview, say).
 */
export const erasureReasons = [
  "deleted",
  "retention",
  "person_erased",
  "withdrawn",
] as const;
export type ErasureReason = (typeof erasureReasons)[number];

/**
 * What a person's own store answers an erasure of a source
 * (`Brain.eraseSource`): how many sources it covered, its key's and each
 * added in it as a group, that held a version as it was applied; a repeat
 * answers the same. None once the store was erased whole.
 */
export interface SourceErased {
  sources: number;
}

/** A source to erase, every version of it, and why. */
export const sourceErasureSchema = z.strictObject({
  source: sourceIdSchema,
  reason: z.enum(erasureReasons),
  /**
   * That the key is a group's (`NewSource.group`), though no add may have
   * named it yet: so it is erased as one, and keys under it are refused
   * from then on, named in the group or not. A key an add named as a
   * group is erased as one whether this is given or not. A person's own
   * store's alone: the shared store, which holds no group, ignores it.
   */
  asGroup: z.literal(true).optional(),
});
export type SourceErasure = z.infer<typeof sourceErasureSchema>;

/**
 * The most sources one removal takes (`Brain.removeSources`): its keys
 * are removed in one transaction, each a few indexed statements, so one
 * call's work stays small whatever a caller has to remove; a caller with
 * more sends a page after the other.
 */
export const removalsMax = 100;

/** Sources to take out of use, keeping their history (`Brain.removeSources`). */
export const sourceRemovalSchema = z.strictObject({
  sources: z.array(sourceIdSchema).min(1).max(removalsMax),
});
export type SourceRemoval = z.infer<typeof sourceRemovalSchema>;

/**
 * How long the Brain keeps an event, from when it happened: 90 days, long
 * enough to see a monthly routine three times. What is drawn from events
 * (a routine's figures) stays; the events themselves go (`expireEvents`).
 */
export const eventsKeptMs = 90 * 24 * 60 * 60 * 1000;

/** Most events one add takes (`Brain.addEvents`); a host with more sends a page after the other. */
export const eventsPerAddMax = 500;

/** One page of retired groups, well within one SQLite JSON binding even at six bytes per code unit. */
export const retiredTeamsPerPage = 100;

/** A MAC the host makes under a key of its own (HMAC-SHA256), in hex. */
const macSchema = z.string().regex(/^[0-9a-f]{64}$/u);

/**
 * One thing that happened (`Brain.addEvents`): which team's (a group, as
 * the host names it, never a person), what kind of step, on which item,
 * who took it, and when. The item is a MAC of the host's ID for it, so
 * the Brain keeps nothing readable of it; null when the step was on none.
 * `who` is a MAC of the person and the team, by the host's key: one
 * person's steps in one team share it, and their steps in two teams
 * don't. Without the host's key no tag can be computed or matched to a
 * person; but one call makes one event in each of its person's teams,
 * with the same step and hour, so with raw access to the store their
 * tags in two teams can be lined up by co-occurring. Nothing answers it back; it
 * is there so the host can erase a person's events (`erasePersonShared`'s
 * `events`) and count distinct people. A routine requires at least
 * `minPeople` distinct `who` values (five by default). The host sets
 * that threshold on the read. `key` is the host's for the event and
 * its team, the same on every retry: one event a key and team. `at` is
 * kept to the hour, rounded down (events.ts), so no stored time pins one
 * call. A host may further restrict the step identifier.
 */
export const newEventSchema = z.strictObject({
  key: changeKeySchema,
  team: principalSchema,
  step: wellFormedString().min(1).max(identifierMaxLength),
  /** The connector for this step, as the host's catalog names it. */
  system: wellFormedString().min(1).max(identifierMaxLength),
  /** Whether the step changed something in its system. */
  writes: z.boolean(),
  /** A non-writing event with an item is a passive sync observation. */
  item: macSchema.nullable(),
  who: macSchema,
  at: z.iso.datetime(),
});
export type NewEvent = z.infer<typeof newEventSchema>;

/** Events to keep (`Brain.addEvents`). */
export const newEventsSchema = z.strictObject({
  /**
   * Which of the host's keys made the events' keys and tags: an id of it,
   * never the key. A call under another id than the store last saw first
   * deletes every event and closed person tag (events.ts `underKey`).
   */
  keyId: macSchema,
  events: z.array(newEventSchema).min(1).max(eventsPerAddMax),
});
export type NewEvents = z.infer<typeof newEventsSchema>;

export const observedRoutinesRequestSchema = z.strictObject({
  minPeople: z.int().min(1).optional(),
});
export type ObservedRoutinesRequest = z.infer<
  typeof observedRoutinesRequestSchema
>;

/** One step of a routine seen in activity (`Brain.observedRoutines`). */
export interface ObservedRoutineStep {
  /** The system it is in, as the event names it. */
  system: string;
  /** What kind of step, as the event names it. */
  step: string;
  /** Whether the action may have side effects, including charges for a read. */
  writes: boolean;
  /**
   * How many hours after the step before it comes: the middle of each
   * person's own middle, so no one person sets it. Null on the first.
   * Events are kept to the hour before taking either median.
   */
  hoursAfter: number | null;
  /** A step flagged for possible side effects in a different system than the previous step. */
  possibleCrossSystemEffect: boolean;
}

/** A step some take instead of the routine's next one: a variant. */
export interface ObservedVariant {
  /** The routine's step it follows instead of the next one (from 0). */
  after: number;
  system: string;
  step: string;
}

/**
 * At least `minPeople` distinct teammates completed this whole sequence.
 * For each variant the same floor applies from the start through that choice.
 */
export interface ObservedRoutine {
  /** At least minPeople teammates completed the full path in two or more episodes each. */
  repeated: boolean;
  /** The team's group, as the host named it on its events. */
  team: string;
  steps: ObservedRoutineStep[];
  variants: ObservedVariant[];
}

/**
 * A person's events to erase with them (`SharedPersonErasure.events`):
 * their tag in each team, under the host's key `keyId` (as
 * `NewEvents.keyId`). As many as the company has teams: an erasure is
 * never refused for its size. The store writes them a slice at a time
 * (events.ts `tagsPerStatement`); the only bound is the transport's, a
 * Workers RPC message (32 MiB, some 400,000 tags).
 */
export const personEventsSchema = z.strictObject({
  keyId: macSchema,
  who: z.array(macSchema).min(1),
});
export type PersonEvents = z.infer<typeof personEventsSchema>;

/**
 * Whether `source` may be in `group`: its key is the group's, "/" and
 * more, so no source joins a group its key isn't under.
 */
export const isInGroup = (source: string, group: string): boolean =>
  source.length > group.length + 1 && source.startsWith(`${group}/`);

/** A person whose own store to erase whole, and why. */
export const personErasureSchema = z.strictObject({
  person: principalSchema,
  reason: z.enum(erasureReasons),
});
export type PersonErasure = z.infer<typeof personErasureSchema>;

/**
 * A writer whose memories to erase (`Brain.eraseWriter`): the host's code
 * as the App it runs (`app:<id>`), as an add names it, and why.
 */
export const writerErasureSchema = z.strictObject({
  writer: principalSchema,
  reason: z.enum(erasureReasons),
  /**
   * The caller's key for this erasure, the same on each of its retries
   * (one per store deletion, one per data reset): the same change answers
   * the erasure it made, and erases nothing more; another is another.
   */
  change: changeKeySchema,
});
export type WriterErasure = z.infer<typeof writerErasureSchema>;

/**
 * What an erasure of a writer's memories answers: when it was recorded,
 * and how many memories it covered then; the same on every repeat of its
 * change (`Brain.eraseWriter`).
 */
export interface WriterErased {
  erasedAt: Date;
  memories: number;
}

/**
 * What staff look up in the store's record of its erasure ledger: a
 * source, by its key, as it was erased. A person's erasure is no entry of
 * it: their own store is erased whole, and core keeps the record of that.
 */
export const erasureLookupSchema = z.strictObject({ source: sourceIdSchema });
export type ErasureLookup = z.infer<typeof erasureLookupSchema>;

/**
 * Whether what staff looked up was erased, and nothing else (no reason,
 * no count, no hash): `erased`, with when the ledger recorded the latest
 * erasure of it, once every erasure of it is written to the ledger and
 * this store's tick has deleted the versions it hid: hidden for good,
 * nothing can read it and a restore can't bring it back. Its files leave
 * the bucket in the background, after a 15-minute grace (files.ts), and
 * a person's own store deletes what it hid on its own tick: neither is
 * waited for. `erasing` until then; `not_erased` when the record holds no
 * erasure of it, alike whether it ever existed; `unavailable` while the
 * store reads its erasure ledger, or while it fails its check as it opens
 * (`storeUnsupported`).
 */
export type ErasureStatus =
  | { state: "erased"; at: Date }
  | { state: "erasing" | "not_erased" | "unavailable" };

/**
 * A person to erase from the shared store (`Brain.erasePersonShared`):
 * the host's id for them, as it names them whose word a memory is or who
 * confirmed one, and the exact identifiers the host verified as theirs
 * (their sign-in email). A name is never one: only exact evidence says
 * which entity is theirs. With it, their events (`events`): those under
 * their tags are deleted and the tags closed, so no later add keeps one
 * under them while an event could still arrive (events.ts), recorded in
 * the erasure's ledger entry, so a replay after a restore of the store's
 * storage erases them again.
 */
export const sharedPersonErasureSchema = z.strictObject({
  person: principalSchema,
  identifiers: z.array(identifierSchema).max(namesPerEntityMax),
  reason: z.literal("person_erased"),
  events: personEventsSchema.optional(),
});
export type SharedPersonErasure = z.infer<typeof sharedPersonErasureSchema>;

/**
 * How long an add may take between noting a file and recording its
 * version (files.ts), and the grace a whole-store erasure waits from its
 * record's moment before it is done (store.ts `#eraseWhole`).
 */
export const fileGraceMs = 15 * 60 * 1000;

/**
 * How long a person's own store may answer that it is still deleting
 * before its host counts the erasure as stuck: two graces (the second after
 * it moved its moment for a write that never answered) and an item's time
 * of the queue (`modelTimeoutMaxMs`, work.ts `workItemTimeMs`) more.
 */
export const stillDeletingAtMostMs = 2 * fileGraceMs + modelTimeoutMaxMs;

/**
 * What erasing a person's own store whole answers while it is still
 * deleting: its record written and its storage gone, its files waiting
 * out the time an add under way has to write one. The expected answer
 * for a while after every such erasure, not a failure: the host keeps the
 * erasure pending and calls again (`isStillDeleting`).
 */
export const stillDeleting =
  "The Brain erased this store and is still deleting its files: erase it again";

/** Whether `error` is the answer `stillDeleting`, as it crosses RPC. */
export const isStillDeleting = (error: unknown): boolean =>
  error instanceof Error && error.message === stillDeleting;
