import { takeToken } from "@grasp-os/shared/token-bucket";
import type { BucketRate } from "@grasp-os/shared/token-bucket";
import { and, count, eq, min, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/durable-sqlite";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import type { z } from "zod";

import type { BrainBucket } from "./bucket.ts";
import type {
  Vocabulary,
  AskModel,
  EmbedModel,
  EmbedReply,
  Embedders,
  ModelRole,
  HandOverResult,
  HandOvers,
  ModelTrouble,
  OverdueWork,
  ProposalSources,
  SourceId,
  WorkErrorCode,
  WorkOverview,
  WorkPriority,
} from "./contract.ts";
import {
  handOverAnswerSchema,
  modelReplySchema,
  modelRoles,
  purposeMaxLength,
  modelTimeoutMaxMs,
  parkedListed,
  sourceIdMaxLength,
  wellFormedString,
  workErrors,
  workErrorsParkedAtOnce,
  workPriorities,
} from "./contract.ts";
import { workItems, workModelBucket } from "./db/schema.ts";
import { WorkError } from "./work-error.ts";

export { WorkError } from "./work-error.ts";

// The work queue: every piece of the Brain's background work (embedding,
// extracting memories, linking) is an item in one table of the store,
// worked by core's clock: each tick is one `workTick`. Nothing else drives
// it but a person's own store's alarm (store.ts `alarm`).
//
// Items run in order of their class (`workPriorities`), oldest first,
// 4 at once (a kind that runs in pages, a page of it as one: `page`), at
// most 2 of one connection, never two of one kind and key
// (but for an item an erasure stopped, whose handler may still run on:
// `stopWorkOn`); a
// newer item of a kind and key replaces one waiting or parked. An item's
// attempt is counted as it is claimed, before its work starts. Model calls
// take turns, first come first served, from one bucket for the whole queue
// (a burst of 10, then 30 a minute), at most 20 per attempt. The rules:
//
// 1. While the queue is paused, nothing is claimed: a tick ends at once.
// 2. The queue pauses only when the host says so, for something that isn't
//    about one item: the provider limits calls (`rate_limited`), the way to
//    a model fails (`unavailable`: a 5xx, connect or the host out of
//    reach), or the AI account needs someone (`account`: a key refused, no
//    model set up or allowed, out of credit). It pauses 60 s, or as long
//    as the provider asked if longer, at most 30 minutes; for the account,
//    15 minutes, as a person fixes it. An answered call
//    ends it early, except a rate limit's: that one lasts as long as the
//    provider asked, whatever a call already under way answers meanwhile.
//    An item that asks the model during the pause is put back with
//    its attempt given back. Staff see the pause, its reason and since when,
//    so a day-long account problem shows, and parks nothing.
// 3. Anything else is the item's failure and spends its attempt: its
//    handler throwing, the provider refusing its request, too many calls,
//    a request that can't be sent, and running out of time, wherever (in
//    line, waiting for a token, a model call taking all its time, a slow
//    handler). It is due again after 1, 2, 4 and 8 minutes; the fifth
//    failure parks it. Honest contention never times an item out: 4 items
//    of at most 20 calls each ask at most 80, of which the bucket's 10
//    come at once and the other 70 within 2 min 20 s at 30 a minute, well
//    inside an item's 4 minutes. That covers only the line: the model's
//    own time to answer counts against the item's time too (20 calls of
//    10 to 20 s each don't fit in 4 minutes), so a kind is written to
//    finish well inside its limit, with a handful of calls; and a handler
//    that finds what it was to work on gone or replaced by a newer version
//    when it runs is done, not failed.
// 4. When the store stops while items run, the next instance puts them
//    back as it starts, each to run alone until it settles. A first stop
//    gives the attempt back (a deploy as likely as the item); a stop while
//    the item ran alone is its own failure (`interrupted`).
// 5. Parked is not final: a parked item comes back by itself a day after
//    it was parked, its attempts reset, at most twice; parked a third time,
//    it stays. So an hour of a hanging provider parks the items that
//    called it, and they finish the next day with no one acting, and a
//    poisoned item costs at most 3 × 5 attempts.
// 6. A handler that ignores its signal past its time and a grace is
//    settled as timed out and left running, holding its key and its
//    page's place (staff see it as overdue); when such handlers hold every
//    place, or are all that keeps an interrupted item from running alone,
//    the store restarts, which ends them. Their rows were settled before (timed out,
//    the attempt spent, due after the backoff), and the restart waits until
//    that is on disk: it spends no attempt of its own and comes once for
//    each such wait. Until it lands, nothing more is claimed and no tick
//    works. The restart also ends whatever else the store is doing then:
//    an add, a read or a vector put under way fails and its caller
//    retries; a write such a call made after the flush is dropped whole,
//    never half; nothing acknowledged is lost. Errors are kept as the
//    queue's own codes (`workErrors`), never as text a handler or a
//    provider wrote.
// 7. A kind whose work is too much for one attempt does it in pieces: a
//    run that wrote a piece of its work says so and that more is left
//    (`WorkContext.again`, with how much it wrote). It ends well, so the
//    item goes back to the queue due at once, its attempts at 0 and no
//    error, as a new item
//    would (a piece done shows the item isn't the trouble; each piece gets
//    the attempts a whole item gets), and its run-alone mark gone (it
//    settled). It goes to the back of its class, behind every item of the
//    class already waiting, so a large piece of work never starves the
//    rest of its class; the classes keep their order. A newer item of its
//    kind and key, added while it ran, replaces it, as rule 4's put-back
//    does. A run may say more is left only after it wrote some of its work:
//    one that says so having written nothing fails its attempt
//    (`no_progress`), as rule 3's failures do, so no kind can go round for
//    free. The store stopping after a piece was written and before the
//    item went back is rule 4's stop: the next run finds what the piece
//    wrote, as any run must.
//
// Time: the queue's own time is the tick's (`at`, core's clock's time
// now) with the real time since the tick began added. Backoffs, pauses,
// returns from parking and the bucket go by it.

/** Most items under way at once, across every tick. */
export const workAtOnce = 4;

/** Most items of one connection under way at once. */
export const workPerConnection = 2;

/** Attempts an item gets before it is parked (but one, for `workErrorsParkedAtOnce`). */
export const workAttemptsMax = 5;

/** Times an item is parked before it stays parked. */
export const workParksMax = 3;

/** How long a parked item waits before it comes back by itself. */
export const workParkedMs = 24 * 60 * 60_000;

/** The wait after an item's first failure, doubled after each next one: 1, 2, 4 and 8 minutes. */
const backoffFirstMs = 60_000;

/** The queue's pause: at least this, or what the provider asked, at most the most. */
const pauseLeastMs = 60_000;
const pauseMostMs = 30 * 60_000;

/**
 * The queue's pause for the AI account. A person fixes an account (a key,
 * a model to allow, credit), never a minute's wait: pausing a minute would
 * send about 3 calls a tick the gateway refuses and audits, for nothing.
 * A fixed account is picked up within the 15 minutes.
 */
const pauseAccountMs = 15 * 60_000;

/** Most model calls one attempt may make. */
export const workCallsMax = 20;

/** How long one attempt of an item may take: a kind may say less, never more. */
export const workItemTimeMs = modelTimeoutMaxMs;

/**
 * How long past its time an attempt's handler is waited for, once its
 * signal aborted: then its item is settled as timed out, and the handler,
 * which ignored its signal, left running on its own.
 */
const graceOf = (timeLimitMs: number): number => Math.min(30_000, timeLimitMs);

/**
 * How long a tick claims new items for, into whichever slots are free:
 * as items end, and every `tickLookMs` for items added meanwhile. Those
 * under way when it ends are waited for, each at most its time (4 min)
 * and its grace (30 s): so a tick ends within 4 min + 4 min + 30 s = 8 min
 * 30 s, inside the 10 minutes core's clock gives a task before it takes
 * it for dead (`clockLeaseMs`, @grasp-os/workerflow/clock).
 */
const tickClaimMs = 4 * 60_000;

/**
 * Most blocks of vector codes a tick repacks (vectors.ts) before its
 * queue, each its own short transaction of one block's codes (the store's
 * `work`): enough that a tick a minute keeps up with what versions
 * replace, few enough that the queue never waits on it. Measured: about
 * 40 ms per full block at 1,536 dimensions, 432 ms for 16; ours are 384,
 * and it only repeats while there is a backlog.
 */
export const repackPerTick = 16;

/** Finish a claim together, even if its last page takes us past this many items. */
const itemsBeforeYield = 32;

/** How often a tick looks for items added while its slots have room. */
export const tickLookMs = 1000;

/** The queue's model calls: a burst, then a steady pace. A guess to be set by measuring. */
export const workModelRate: BucketRate = { burst: 10, perMinute: 30 };

/**
 * Most characters of a model request's instructions and message together:
 * far below what one call across the Durable Object boundary takes (32 MiB),
 * and above any prompt the Brain's work sends.
 */
export const workRequestMaxLength = 1_000_000;

/** A kind's name: lowercase words joined by dots, so its model calls' purpose is `brain.<kind>`. */
const kindPattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/u;
const kindMaxLength = 48;

/**
 * A model call as a handler asks it: its instructions and its one
 * message; for a kind that makes calls of more than one kind, which step
 * this is (a lowercase word: the call's purpose is `brain.<kind>.<step>`,
 * else `brain.<kind>`); and which of the host's models (careful, unless
 * said).
 */
export interface AskRequest {
  /** Once per call sent to the host, after queue and access checks. */
  onSend?: () => void;
  system: string;
  input: string;
  step?: string;
  role?: ModelRole;
  /** Check every input again after waiting for a turn and at gateway dispatch. */
  reauthorize?: () => void | Promise<void>;
}

/** What the host's model answered a handler: its text, and the model that answered, as the host names it. */
export interface Answered {
  text: string;
  model: string;
}

/** A step's name: one lowercase word. */
const stepPattern = /^[a-z][a-z0-9_]{0,31}$/u;

/** What a handler may use while it runs an item. */
export interface WorkContext {
  builtInSkillPrefix?: string;
  vocabulary: Vocabulary;
  extractionCounts: WorkOverview["extraction"];
  /** The store's storage, to read what the item is about and write what it made. */
  storage: DurableObjectStorage;
  /**
   * Asks the host's model, through its gateway, in its turn within the
   * queue's rate, with what is left of the item's time. Throws a
   * `WorkError` for the item's own failures, and `WorkWaitsError` while the
   * queue is paused: let both through.
   */
  ask: (request: AskRequest) => Promise<Answered>;
  /**
   * The host's embedders: the model they run now (null while none ships),
   * and `embed`, which embeds passages with it in what is left of the
   * item's time. A host that throws answers `unavailable`.
   */
  embedders: {
    model: EmbedModel | null;
    centre: Embedders["centre"];
    embed: (texts: string[]) => Promise<EmbedReply>;
  };
  /** The host's Brain bucket, where the store keeps what it keeps in R2. */
  bucket: BrainBucket;
  /**
   * The context window of the host's models, in tokens; null when the
   * host doesn't know it (contract.ts `contextTokensSchema`).
   */
  contextTokens: number | null;
  /**
   * The host's side of hand-overs (`ItemHandOvers`): the shared store's
   * tick only, as hand-overs are queued there alone.
   */
  handOvers?: ItemHandOvers;
  /**
   * The person whose own store this is, by its name; undefined in the
   * shared store. What an export of it may hold (exports.ts `ExportScope`).
   */
  owner?: string;
  /** Sources whose upstream access the host no longer grants. */
  withheldSources?: (
    sources: Iterable<string>,
    failure?: "deny" | "retry"
  ) => Promise<Set<string>>;
  /**
   * The host's pick of the sources a skill's draft is drawn from, as it
   * runs (contract.ts `ProposalSources`): a person's own store's alarm
   * only.
   */
  proposalSources?: ProposalSources;
  queueProcedures?: () => void;
  withheldForProposal?: (keys: readonly string[]) => Promise<Set<string>>;
  /**
   * Says more is left once this run returns (rule 7), having written
   * `progress` pieces of the work (more than 0, or the attempt fails): the
   * item is put back, due at once with its attempts reset, unless a newer
   * item of its kind and key replaced it meanwhile. Nothing when the run
   * throws.
   */
  again: (progress: number) => void;
  /**
   * Keeps `payload` (its kind's, checked) as what the item carries from
   * now on, on disk before it returns: a later attempt of the item, after
   * a failure or the store stopping, runs with it. For what a run must not
   * do twice: a model's answer it is part-way through writing, say.
   */
  keep: (payload: unknown) => void;
  /** Aborted once the item's time is up: end then, by throwing. */
  signal: AbortSignal;
  /**
   * Stops this attempt on an erasure of any of `keys` too, as an erasure
   * of its own item's key does (`stopWorkOn`): for work that reads sources
   * other than its key's. Its signal aborts, and no model call of it is
   * sent after (`askWithin`). For this attempt alone.
   */
  watch: (keys: readonly string[]) => void;
}

/**
 * The host's side of hand-overs as one item asks it, for its own source:
 * the queue sends the asks of a page's items to the host together
 * (`pageHandOvers`, contract.ts `HandOvers`). Throws for an item to try
 * again.
 */
export interface ItemHandOvers {
  handOver: (source: SourceId) => Promise<HandOverResult>;
}

/**
 * What a tick works with of its host: its model, its embedders, its
 * bucket and its side of hand-overs.
 */
export interface WorkHost {
  builtInSkillPrefix?: string;
  vocabulary: Vocabulary;
  extractionCounts: WorkOverview["extraction"];
  ask: AskModel;
  embedders: Embedders;
  bucket: BrainBucket;
  contextTokens: number | null;
  /** The shared store's tick only (`WorkContext.handOvers`, `pageHandOvers`). */
  handOvers?: HandOvers;
  /** A person's own store's tick only (`WorkContext.owner`). */
  owner?: string;
  withheldSources?: WorkContext["withheldSources"];
  /** A person's own store's alarm only (`WorkContext.proposalSources`). */
  proposalSources?: ProposalSources;
  queueProcedures?: () => void;
  withheldForProposal?: WorkContext["withheldForProposal"];
}

/** A kind of work, and how one item of it is done. */
export interface WorkDefinition<Payload> {
  /** Lowercase words joined by dots, at most 48 characters. */
  kind: string;
  /** What an item carries: checked as it is added, and again as it runs. */
  payload: z.ZodType<Payload>;
  /** How long one attempt may take: `workItemTimeMs`, or less. */
  timeLimitMs?: number;
  /**
   * Most items of this kind claimed together as one page (1, the
   * default: one at a time), for a kind whose items each ask the host for
   * the same few things, which a page asks once: a page takes one of the
   * queue's 4 places until the last of its items ends, or is left running
   * past its time (rule 6) until that one ends. Only items of no
   * connection, and never an interrupted one, which runs alone. Each item
   * of a page is still its own: its own attempt, signal, time and
   * outcome. They start in one turn, so what they ask the host in their
   * first turn goes as one call (`pageHandOvers`).
   */
  page?: number;
  /** Only fresh attempts with the same priority and key may share this handler. */
  batch?: {
    key: (sql: SqlStorage, payload: Payload) => string | undefined;
    start: (size: number) => WorkDefinition<Payload>["run"];
  };
  /**
   * Does one item's work. It must be safe to run twice or more: an
   * attempt the object stopped in the middle of, that ran out of time, or
   * that failed after part of its work, is run again from the start. Write
   * so that a second run finds what the first left and ends the same: keys
   * from content, writes that can be repeated. Throwing fails the attempt;
   * throw a `WorkError` to say why with one of the queue's codes. End when
   * the signal aborts.
   *
   * What it derives follows the access rules: it carries the reader set of
   * what it read over to what it writes, never a wider one. It never
   * writes the queue's own tables (`work_items`, `work_model_bucket`).
   *
   * It makes at most `workCallsMax` model calls (20), each waiting its turn
   * in the queue's rate. The wait for a turn fits in its time (the header's
   * arithmetic); the model's own time to answer is the kind's to budget:
   * 20 calls of 10 to 20 s each don't fit in 4 minutes. Write it to finish
   * well inside its limit, with a handful of calls. When what it was to
   * work on is gone, or replaced by a newer version, it returns: done.
   *
   * A kind whose work is too much for one attempt does a bounded piece
   * and, while more is left, calls `again` before it returns.
   */
  run: (payload: Payload, context: WorkContext) => Promise<void>;
}

/** An item to add. */
export interface NewWork<Payload> {
  /**
   * What it is about, as an ID (a source's, say), never content: staff
   * see it. A newer item of the same kind and key replaces one waiting.
   */
  key: string;
  payload: Payload;
  priority: WorkPriority;
  /** The connection it belongs to, if any. */
  connection?: string;
}

/** Thrown by `WorkContext.ask` while the queue is paused, until `until`. */
export class WorkWaitsError extends Error {
  readonly until: number;

  constructor(until: number) {
    super("The queue is paused for its model");
    this.name = "WorkWaitsError";
    this.until = until;
  }
}

/** A defined kind, its payload's type erased. */
interface Runner {
  timeLimitMs: number;
  page: number;
  batchKey?: (sql: SqlStorage, item: Claimed) => string | undefined;
  start: (
    size: number
  ) => (payload: unknown, context: WorkContext) => Promise<void>;
}

/** Each defined kind, by kind. */
const runners = new Map<string, Runner>();

/**
 * Defines a kind of work, once per kind, as the module that does it loads:
 * items of it are then run with `definition.run`. Returns the definition,
 * to add items of it with (`enqueueWork`).
 */
export const defineWork = <Payload>(
  definition: WorkDefinition<Payload>
): WorkDefinition<Payload> => {
  const { kind, timeLimitMs = workItemTimeMs, page = 1 } = definition;
  if (!kindPattern.test(kind) || kind.length > kindMaxLength) {
    throw new Error(`Not a kind of work: ${kind}`);
  }
  if (timeLimitMs <= 0 || timeLimitMs > workItemTimeMs) {
    throw new Error(`Not a time limit of work: ${timeLimitMs}`);
  }
  if (!Number.isInteger(page) || page < 1) {
    throw new Error(`Not a page of work: ${page}`);
  }
  if (runners.has(kind)) {
    throw new Error(`Work of kind ${kind} is defined already`);
  }
  runners.set(kind, {
    timeLimitMs,
    page,
    batchKey:
      definition.batch === undefined
        ? undefined
        : (database, item): string | undefined => {
            if (item.attempts !== 0 || item.parks !== 0) {
              return undefined;
            }
            let payload: unknown;
            try {
              payload = JSON.parse(item.payload);
            } catch {
              // Let the individual attempt settle the bad payload.
              return undefined;
            }
            const parsed = definition.payload.safeParse(payload);
            const key = parsed.success
              ? definition.batch?.key(database, parsed.data)
              : undefined;
            return key === undefined
              ? undefined
              : JSON.stringify([item.kind, item.priority, key]);
          },
    start: (size) => {
      const run =
        size > 1 && definition.batch
          ? definition.batch.start(size)
          : definition.run;
      return async (payload, context) => {
        const parsed = definition.payload.safeParse(payload);
        if (!parsed.success) {
          throw new WorkError("invalid_payload");
        }
        await run(parsed.data, {
          ...context,
          keep: (next) => {
            context.keep(JSON.stringify(definition.payload.parse(next)));
          },
        });
      };
    },
  });
  return definition;
};

/**
 * An item's key, and a connection's ID: well-formed (`wellFormedString`),
 * so no two that differ are kept as one, and as long as a source's ID.
 */
const workIdSchema = wellFormedString().min(1).max(sourceIdMaxLength);

/**
 * Adds an item of `definition`'s kind to the queue in `storage`, due at
 * once, in place of one of the same kind and key still waiting or parked.
 */
export const enqueueWork = <Payload>(
  storage: DurableObjectStorage,
  definition: Pick<WorkDefinition<Payload>, "payload" | "kind">,
  item: NewWork<Payload>
): void => {
  const key = workIdSchema.parse(item.key);
  const connection =
    item.connection === undefined
      ? undefined
      : workIdSchema.parse(item.connection);
  const { payload, priority } = item;
  const json = JSON.stringify(definition.payload.parse(payload));
  storage.transactionSync(() => {
    // An interrupted item it replaces passes on its mark: the newer one
    // runs alone in its place (rule 4).
    const replaced = storage.sql
      .exec<{ interrupted: number }>(
        `DELETE FROM work_items WHERE kind = ? AND key = ? AND running = 0
        RETURNING interrupted`,
        definition.kind,
        key
      )
      .toArray()
      .at(0);
    drizzle(storage)
      .insert(workItems)
      .values({
        kind: definition.kind,
        key,
        payload: json,
        priority: workPriorities.indexOf(priority),
        connection: connection ?? null,
        addedAt: new Date(),
        notBefore: 0,
        interrupted: replaced?.interrupted === 1,
      })
      .run();
  });
};

/**
 * What one instance of the store keeps of its queue in memory, gone with
 * it: the model's turns, and the handlers left running past their time.
 */
export interface WorkState {
  turns: Promise<unknown>;
  /** By kind and key (`zombieOf`), each with its page (`pages`). */
  zombies: Map<
    string,
    OverdueWork & { connection: string | null; page: number }
  >;
  /**
   * The page of each item this instance claimed, by the item's ID, until
   * its attempt ends: a number of this instance's own (`pagesClaimed`),
   * never a row's ID, which an item put back keeps when it is claimed
   * again (an item claimed alone is a page of its own). The queue's
   * places are its pages (`placesTaken`). Every running row is this
   * instance's: an earlier one's are put back as the object starts
   * (`releaseInterrupted`).
   */
  pages: Map<number, number>;
  /** How many pages this instance claimed: the last page's number. */
  pagesClaimed: number;
  /** The signals of the attempts under way, by their items' keys. */
  underWay: Map<string, Set<AbortController>>;
  /**
   * Restarts the store once what it wrote is on disk: what ends handlers
   * no signal stops. Called through `restartStore` only.
   */
  restart: () => void;
  /** Whether a restart is on its way: nothing more is claimed meanwhile. */
  restarting: boolean;
  /**
   * Whether the store deleted all it holds (a person's own store erased
   * whole, store.ts `#forget`): a handler that ends after settles nothing,
   * as its row, and its table, are gone.
   */
  forgotten: boolean;
}

/** An instance's state of its queue, as it starts; `restart` restarts its store. */
export const newWorkState = (restart: () => void): WorkState => ({
  turns: Promise.resolve(),
  zombies: new Map(),
  pages: new Map(),
  pagesClaimed: 0,
  underWay: new Map(),
  restart,
  restarting: false,
  forgotten: false,
});

/**
 * Stops the attempts under way of items keyed by any of `keys`: their
 * signals abort, with `erased`. For an erasure, which deleted their rows
 * in the same step: what such a handler still writes goes through the
 * store's own checks that what it works on is current, which an erased
 * source no longer is, and nothing of it is settled or run again. Its row
 * gone, a new item of the same key may run beside a handler that ignores
 * its signal: a handler can't assume it is alone on its key. A listener
 * of a signal that throws is passed over, so the erasure goes on.
 */
export const stopWorkOn = (state: WorkState, keys: readonly string[]): void => {
  for (const key of keys) {
    for (const controller of state.underWay.get(key) ?? []) {
      try {
        controller.abort(new WorkError("erased"));
      } catch {
        // A handler's listener threw: its own failure, not the erasure's.
      }
    }
  }
};

/** Restarts the store (rule 6), once however often asked. */
export const restartStore = (state: WorkState): void => {
  if (!state.restarting) {
    state.restarting = true;
    state.restart();
  }
};

/** A kind and key, as `WorkState.zombies` keys them. */
const zombieOf = (item: { kind: string; key: string }): string =>
  JSON.stringify([item.kind, item.key]);

/** An item as a tick claimed it. */
interface Claimed extends Record<string, SqlStorageValue> {
  id: number;
  kind: string;
  key: string;
  payload: string;
  attempts: number;
  parks: number;
  priority: number;
  connection: string | null;
  interrupted: number;
}

const claimedColumns =
  "id, kind, key, payload, attempts, parks, priority, connection, interrupted";

type Db = DrizzleSqliteDODatabase;

/**
 * The row of `item` as this run claimed it: its id, running, at the
 * attempt the claim counted. A row an erasure deleted meanwhile is gone,
 * and whatever was added since is another row, never touched.
 */
const claimedRow = (item: Claimed) =>
  and(
    eq(workItems.id, item.id),
    eq(workItems.running, true),
    eq(workItems.attempts, item.attempts)
  );

/**
 * Takes `item` off the running, with `changes`; or deletes it when a newer
 * item of its kind and key waits meanwhile, which replaces it.
 */
const putBack = (
  storage: DurableObjectStorage,
  item: Claimed,
  changes: Partial<typeof workItems.$inferInsert>
): void => {
  const db = drizzle(storage);
  // Any that waits was added after this one was claimed: a newer one.
  const [newer] = storage.sql
    .exec(
      "SELECT id FROM work_items WHERE kind = ? AND key = ? AND running = 0",
      item.kind,
      item.key
    )
    .toArray();
  if (newer === undefined) {
    db.update(workItems)
      .set({ ...changes, running: false })
      .where(claimedRow(item))
      .run();
  } else {
    db.delete(workItems).where(claimedRow(item)).run();
  }
};

/**
 * Fails `item`'s attempt with `error` at `now`: parked once its attempts
 * are spent (rule 5), otherwise due again after its backoff; or, for a
 * stop of the store (`interrupted`), at once, to run alone.
 */
const fail = (
  storage: DurableObjectStorage,
  item: Claimed,
  error: WorkErrorCode,
  now: number,
  { interrupted }: { interrupted: boolean }
): void => {
  if (
    item.attempts >= workAttemptsMax ||
    workErrorsParkedAtOnce.includes(error)
  ) {
    putBack(storage, item, {
      parkedAt: new Date(now),
      parks: item.parks + 1,
      lastError: error,
      interrupted: false,
    });
    return;
  }
  putBack(storage, item, {
    notBefore: interrupted
      ? 0
      : now + backoffFirstMs * 2 ** (item.attempts - 1),
    lastError: error,
    interrupted,
  });
};

/**
 * Puts back what an earlier instance of the object had under way (rule 4).
 * Run as the object starts, before it handles anything.
 */
export const releaseInterrupted = (storage: DurableObjectStorage): void => {
  storage.transactionSync(() => {
    const interrupted = storage.sql
      .exec<Claimed>(
        `SELECT ${claimedColumns} FROM work_items WHERE running = 1`
      )
      .toArray();
    for (const item of interrupted) {
      if (item.interrupted === 1) {
        fail(storage, item, "interrupted", Date.now(), { interrupted: true });
      } else {
        putBack(storage, item, {
          attempts: item.attempts - 1,
          notBefore: 0,
          interrupted: true,
        });
      }
    }
  });
};

/** No item of a waiting row's kind and key runs. */
const keyIdle = `NOT EXISTS (
  SELECT 1 FROM work_items AS r
  WHERE r.running = 1 AND r.kind = w.kind AND r.key = w.key
)`;

/** An item not running and not parked: waiting, interrupted or not. */
const unclaimedRow = "running = 0 AND parked_at IS NULL";

/** The next interrupted item that is due. */
const nextInterruptedSql = `
SELECT ${claimedColumns} FROM work_items AS w
WHERE ${unclaimedRow} AND interrupted = 1
  AND not_before <= ? AND ${keyIdle}
ORDER BY priority, id
LIMIT 1`;

/** A waiting row the claim may take: the condition of `work_items_waiting_idx`. */
const waitingRow = `${unclaimedRow} AND interrupted = 0`;

/**
 * The connections with items waiting, each found by one lookup of the
 * index (a skip scan): as cheap with 20,000 items of one connection as
 * with one.
 */
const connectionsSql = `
WITH RECURSIVE waiting(connection) AS (
  SELECT min(connection) FROM work_items WHERE ${waitingRow}
  UNION ALL
  SELECT (SELECT min(connection) FROM work_items
          WHERE ${waitingRow} AND connection > waiting.connection)
  FROM waiting WHERE waiting.connection IS NOT NULL
)
SELECT connection FROM waiting WHERE connection IS NOT NULL`;

/**
 * The first `?3` due items of one connection (`?2`), or of none, the
 * first first: read along the index, so the items of a connection at its
 * limit are never walked.
 */
const nextOf = (of: "none" | "one"): string => `
SELECT ${claimedColumns} FROM work_items AS w
WHERE ${waitingRow} AND connection ${of === "none" ? "IS NULL" : "= ?2"}
  AND not_before <= ?1 AND ${keyIdle}
ORDER BY priority, id
LIMIT ?3`;
const nextOfNoneSql = nextOf("none");
const nextOfOneSql = nextOf("one");

/**
 * The first `?3` due items of kind `?2` and no connection, but those the
 * JSON list `?4` names by ID: the rest of a page (`pagesOf`).
 */
const restOfPageSql = `
SELECT ${claimedColumns} FROM work_items AS w
WHERE ${waitingRow} AND connection IS NULL AND kind = ?2
  AND not_before <= ?1 AND ${keyIdle}
  AND id NOT IN (SELECT value FROM json_each(?4))
ORDER BY priority, id
LIMIT ?3`;

/** How many items of `kind` one page holds (`WorkDefinition.page`). */
const pageSizeOf = (kind: string): number => runners.get(kind)?.page ?? 1;

/** The pages of the handlers left running past their time (rule 6). */
const zombiePages = (state: WorkState): Set<number> =>
  new Set([...state.zombies.values()].map(({ page }) => page));

/**
 * The queue's places taken: one for each page under way, whose items
 * still run (`running`) or were left running past their time, however
 * many items it holds and however few of them are left.
 */
const placesTaken = (
  state: WorkState,
  running: readonly RunningRow[]
): number => {
  const pages = zombiePages(state);
  // A running row of no page known here (none: each is claimed with its
  // page) takes a place of its own.
  let alone = 0;
  for (const { id } of running) {
    const page = state.pages.get(id);
    if (page === undefined) {
      alone += 1;
    } else {
      pages.add(page);
    }
  }
  return pages.size + alone;
};

/** A parked item that comes back by itself (rule 5), `?2` the most parks. */
const returnsParked = "parked_at IS NOT NULL AND parks < ?2";

/** Parked items whose day is over (`?1`) come back, attempts reset (rule 5). */
const returnParkedSql = `
UPDATE work_items SET parked_at = NULL, attempts = 0, not_before = 0
WHERE ${returnsParked} AND parked_at <= ?1`;

interface RunningRow extends Record<string, SqlStorageValue> {
  id: number;
  connection: string | null;
  interrupted: number;
}

/** The model bucket's row, as kept. */
const bucketOf = (db: Db) => db.select().from(workModelBucket).get();

/** Whether the queue is paused at `now` (rule 1). */
const pausedAt = (db: Db, now: number): boolean =>
  (bucketOf(db)?.pausedUntil ?? 0) > now;

/**
 * `?1` how long a parked item waits (`workParkedMs`), `?2` how often one
 * may come back (`workParksMax`): when the claim (`claim`) could next take
 * an item. The first not running and not parked, when due (its
 * `not_before`), and the first parked one that comes back by itself
 * (`returnParkedSql`), when its day is over; either once the queue's pause
 * (rule 1) is over. Null when none is left: what is parked for good stays
 * for staff.
 */
const queueDueSql = `
SELECT max(min(at), (SELECT coalesce(max(paused_until), 0)
  FROM work_model_bucket)) AS at
FROM (
  SELECT min(not_before) AS at FROM work_items WHERE ${unclaimedRow}
  UNION ALL SELECT min(parked_at) + ?1 FROM work_items WHERE ${returnsParked}
)
HAVING min(at) IS NOT NULL`;

/**
 * When a tick could next claim an item of the queue in `storage`, in the
 * queue's time (milliseconds), or null when none would ever be (above).
 */
export const queueDueAt = (storage: DurableObjectStorage): number | null =>
  storage.sql
    .exec<{ at: number }>(queueDueSql, workParkedMs, workParksMax)
    .toArray()
    .at(0)?.at ?? null;

/**
 * Up to `free` of the due items, the first first, within each connection's
 * limit: the first few of no connection and of each connection with room,
 * merged, never the backlog of one at its limit.
 */
const pick = (
  storage: DurableObjectStorage,
  state: WorkState,
  now: number,
  free: number,
  running: readonly RunningRow[]
): Claimed[] => {
  if (free <= 0) {
    return [];
  }
  // A handler left running past its time still holds its connection's
  // place, as it holds its slot.
  const perConnection = new Map<string, number>();
  for (const { connection } of [...running, ...state.zombies.values()]) {
    if (connection !== null) {
      perConnection.set(connection, (perConnection.get(connection) ?? 0) + 1);
    }
  }
  // Enough of each to fill the slots past items whose key is held.
  const enough = free + state.zombies.size;
  const candidates = storage.sql
    .exec<Claimed>(nextOfNoneSql, now, null, enough)
    .toArray();
  const connections = storage.sql
    .exec<{ connection: string }>(connectionsSql)
    .toArray();
  for (const { connection } of connections) {
    if ((perConnection.get(connection) ?? 0) < workPerConnection) {
      candidates.push(
        ...storage.sql
          .exec<Claimed>(nextOfOneSql, now, connection, enough)
          .toArray()
      );
    }
  }
  candidates.sort((a, b) => a.priority - b.priority || a.id - b.id);
  const picked: Claimed[] = [];
  for (const row of candidates) {
    const { connection } = row;
    const under =
      connection === null ? 0 : (perConnection.get(connection) ?? 0);
    if (!state.zombies.has(zombieOf(row)) && under < workPerConnection) {
      if (connection !== null) {
        perConnection.set(connection, under + 1);
      }
      picked.push(row);
      if (picked.length >= free) {
        break;
      }
    }
  }
  return picked;
};

/** Items claimed together as one page, by its number (`WorkState.pagesClaimed`). */
interface Page {
  id: number;
  items: Claimed[];
}

/**
 * `heads` as pages: a head of a kind that runs in pages, of no
 * connection, starts one, filled with more of its kind's due items of no
 * connection, or joins the last one of its kind if that has room (when
 * fewer are due than fill a page); any other head is a page alone. Never
 * an item claimed already, nor one whose key a handler left running past
 * its time holds.
 */
const pagesOf = (
  storage: DurableObjectStorage,
  state: WorkState,
  now: number,
  heads: readonly Claimed[]
): Page[] => {
  const taken = new Set(heads.map(({ id }) => id));
  const pages: Page[] = [];
  /** The last page of each kind that runs in pages. */
  const last = new Map<string, Page>();
  const batches = new Map<string, Page>();
  let lookAhead = 0;
  const fillBatches = () => {
    // Only inspect a bounded prefix in queue order. Never scan a backlog
    // looking for a second item of a rare audience. Include room for
    // interleaved work (for example one embed alongside each extract).
    const nearby = storage.sql
      .exec<Claimed>(nextOfNoneSql, now, null, heads.length + 2 * lookAhead)
      .toArray();
    for (const row of nearby) {
      if (taken.has(row.id) || state.zombies.has(zombieOf(row))) {
        continue;
      }
      const key = runners.get(row.kind)?.batchKey?.(storage.sql, row);
      const batch = key === undefined ? undefined : batches.get(key);
      if (batch !== undefined && batch.items.length < pageSizeOf(row.kind)) {
        batch.items.push(row);
      }
    }
  };
  for (const head of heads) {
    const size = pageSizeOf(head.kind);
    const page = last.get(head.kind);
    const keyOf = runners.get(head.kind)?.batchKey;
    if (size === 1 || head.connection !== null) {
      state.pagesClaimed += 1;
      pages.push({ id: state.pagesClaimed, items: [head] });
    } else if (keyOf !== undefined) {
      const key = keyOf(storage.sql, head);
      const open = key === undefined ? undefined : batches.get(key);
      if (open !== undefined && open.items.length < size) {
        open.items.push(head);
        continue;
      }
      state.pagesClaimed += 1;
      const started = { id: state.pagesClaimed, items: [head] };
      pages.push(started);
      if (key !== undefined) {
        batches.set(key, started);
        lookAhead += size;
      }
    } else if (page !== undefined && page.items.length < size) {
      page.items.push(head);
    } else {
      const rest = storage.sql
        .exec<Claimed>(
          restOfPageSql,
          now,
          head.kind,
          size - 1 + state.zombies.size,
          JSON.stringify([...taken])
        )
        .toArray()
        .filter((row) => !state.zombies.has(zombieOf(row)))
        .slice(0, size - 1);
      for (const row of rest) {
        taken.add(row.id);
      }
      state.pagesClaimed += 1;
      const started = { id: state.pagesClaimed, items: [head, ...rest] };
      pages.push(started);
      last.set(head.kind, started);
    }
  }
  if (lookAhead > 0) {
    fillBatches();
  }
  return pages;
};

/**
 * The cost of a claim: one index lookup per connection with items
 * waiting (`connectionsSql`, `pick`), whatever their backlogs. Measured
 * flat for one connection with 20,000 items; hundreds of connections with
 * items waiting at once are unmeasured (GRA-1736, on staging).
 *
 * Claims what may start now within the queue's limits, counting each
 * one's attempt, in one synchronous step: so two ticks never claim one
 * item, and a crash in its work still counts it. Nothing while the queue
 * is paused. An interrupted item runs alone: first, once nothing else
 * runs, and nothing else while it does. When only handlers left running
 * past their time keep it waiting, the store restarts (rule 6). Nothing
 * while a restart is on its way.
 */
const claim = (
  storage: DurableObjectStorage,
  state: WorkState,
  now: number
): Page[] => {
  if (state.forgotten || state.restarting || pausedAt(drizzle(storage), now)) {
    return [];
  }
  storage.sql.exec(returnParkedSql, now - workParkedMs, workParksMax);
  const running = storage.sql
    .exec<RunningRow>(
      "SELECT id, connection, interrupted FROM work_items WHERE running = 1"
    )
    .toArray();
  if (running.some(({ interrupted }) => interrupted === 1)) {
    return [];
  }
  const [alone] = storage.sql.exec<Claimed>(nextInterruptedSql, now).toArray();
  let claimed: Page[] = [];
  if (alone === undefined || state.zombies.has(zombieOf(alone))) {
    // A handler left running past its time still holds its page's place.
    const free = workAtOnce - placesTaken(state, running);
    claimed = pagesOf(
      storage,
      state,
      now,
      pick(storage, state, now, free, running)
    );
  } else if (running.length === 0 && state.zombies.size === 0) {
    // Alone: not even beside a handler left running past its time.
    state.pagesClaimed += 1;
    claimed = [{ id: state.pagesClaimed, items: [alone] }];
  } else if (running.length === 0) {
    // Only handlers past their time stand in its way, and may never end:
    // the store restarts, which ends them, and claims nothing meanwhile.
    // Their rows are settled and on disk before it lands, so the next
    // instance starts with none of them running and runs the item alone.
    restartStore(state);
  }
  for (const page of claimed) {
    for (const item of page.items) {
      item.attempts += 1;
      state.pages.set(item.id, page.id);
      storage.sql.exec(
        "UPDATE work_items SET running = 1, attempts = ? WHERE id = ?",
        item.attempts,
        item.id
      );
    }
  }
  return claimed;
};

/**
 * Pauses the queue at `at` for `reason` (rule 2): 60 s, or what the
 * provider asked if longer, at most 30 minutes; 15 minutes for the
 * account. Returns until when.
 */
const pause = (
  storage: DurableObjectStorage,
  at: number,
  reason: ModelTrouble,
  askedMs = 0
): number => {
  const db = drizzle(storage);
  const kept = bucketOf(db);
  const keptUntil = kept?.pausedUntil ?? 0;
  const least = reason === "account" ? pauseAccountMs : pauseLeastMs;
  const asked = at + Math.min(pauseMostMs, Math.max(least, askedMs));
  // The pause keeps the reason that owns its end, the later one: a 5xx
  // within a longer rate limit never relabels it, nor lets an answer end it.
  const keptReason = kept?.pauseReason ?? null;
  const until = Math.max(keptUntil, asked);
  const paused = {
    pausedUntil: until,
    pausedSince: kept?.pausedSince ?? at,
    pauseReason:
      keptReason !== null && keptUntil >= asked ? keptReason : reason,
  };
  db.insert(workModelBucket)
    .values({ id: 1, tokens: workModelRate.burst, at, ...paused })
    .onConflictDoUpdate({ target: workModelBucket.id, set: paused })
    .run();
  return until;
};

/** An answered call ends the pause, unless it is a rate limit's still running (rule 2). */
const answered = (storage: DurableObjectStorage, at: number): void => {
  // A rate limit holds until the provider's own time, whatever an answer
  // to a call sent before it says.
  storage.sql.exec(
    `UPDATE work_model_bucket SET paused_until = 0, paused_since = NULL, pause_reason = NULL
     WHERE pause_reason IS NOT 'rate_limited' OR paused_until <= ?`,
    at
  );
};

/** Rejects once `signal` aborts, with no timer of its own; `release` drops its listener. */
const abortion = (signal: AbortSignal) => {
  const { promise, reject } = Promise.withResolvers<never>();
  const aborted = () => {
    reject(signal.reason);
  };
  signal.addEventListener("abort", aborted, { once: true });
  if (signal.aborted) {
    aborted();
  }
  return {
    promise,
    release: () => {
      signal.removeEventListener("abort", aborted);
    },
  };
};

/**
 * Waits for the turns before this one, then takes a token for the
 * queue's model, waiting for one if needed: first come, first served, and
 * never past the item's time (`signal`). Throws `WorkWaitsError` once the
 * queue is paused.
 */
const takeTurn = async (
  storage: DurableObjectStorage,
  state: WorkState,
  { now, signal }: Attempt
): Promise<void> => {
  const before = state.turns;
  const { promise: mine, resolve } = Promise.withResolvers<true>();
  state.turns = mine;
  let ours = false;
  try {
    const stop = abortion(signal);
    try {
      await Promise.race([before, stop.promise]);
    } finally {
      stop.release();
    }
    ours = true;
    const db = drizzle(storage);
    for (;;) {
      signal.throwIfAborted();
      const at = now();
      const kept = bucketOf(db);
      if ((kept?.pausedUntil ?? 0) > at) {
        throw new WorkWaitsError(kept?.pausedUntil ?? at);
      }
      // Ticks at different times never move the bucket back.
      const { taken, bucket } = takeToken(
        kept === undefined ? undefined : { tokens: kept.tokens, at: kept.at },
        workModelRate,
        Math.max(at, kept?.at ?? at)
      );
      db.insert(workModelBucket)
        .values({ id: 1, ...bucket, pausedUntil: 0 })
        .onConflictDoUpdate({ target: workModelBucket.id, set: bucket })
        .run();
      if (taken) {
        return;
      }
      const untilToken = Math.ceil(
        ((1 - bucket.tokens) * 60_000) / workModelRate.perMinute
      );
      // oxlint-disable-next-line no-await-in-loop -- the next token, then take it
      await scheduler.wait(untilToken, { signal });
    }
  } finally {
    if (ours) {
      resolve(true);
    } else {
      // Left the line early: the next still waits for the one before.
      void (async () => {
        await before;
        resolve(true);
      })();
    }
  }
};

/** Whether `request` can be sent: text, and within `workRequestMaxLength`. */
const sendable = (request: unknown): boolean => {
  if (typeof request !== "object" || request === null) {
    return false;
  }
  const system: unknown = Reflect.get(request, "system");
  const input: unknown = Reflect.get(request, "input");
  return (
    typeof system === "string" &&
    typeof input === "string" &&
    system.length + input.length <= workRequestMaxLength
  );
};

/** One attempt: the queue's clock, its signal, and its calls so far. */
interface Attempt {
  now: () => number;
  signal: AbortSignal;
  /** When its time is up, in real time. */
  deadline: number;
  calls: number;
}

/** The watched sources became unreadable. Finish the item without retrying. */
export const sourcesWithheld = new Error(
  "The watched sources are no longer readable"
);

/**
 * The work's last word as the gateway sends its request
 * (`ModelRequest.reauthorize`), for an attempt that watches sources
 * (`WorkContext.watch`) in a person's own store, and why it stopped the
 * request, if it did. A draft waits for file reads, its turn and the
 * gateway's own reads after the host picked its runs, and its person can
 * lose them meanwhile: their access is decided again as each request is
 * sent, which is never sent once they lost any, or the attempt stopped (an
 * erasure of one, its time up). Why is kept here, for the attempt: the
 * gateway's failure would read as the model's trouble.
 */
const sendCheck = (
  { withheldForProposal }: WorkHost,
  watched: readonly string[] | undefined,
  signal: AbortSignal,
  validate: AskRequest["reauthorize"]
): {
  reauthorize?: () => Promise<void>;
  stopped: { by?: { error: unknown } };
} => {
  const stopped: { by?: { error: unknown } } = {};
  const watches = watched !== undefined && withheldForProposal !== undefined;
  if (!watches && validate === undefined) {
    return { stopped };
  }
  return {
    stopped,
    reauthorize: async () => {
      try {
        signal.throwIfAborted();
        if (watches) {
          const withheld = await withheldForProposal(watched);
          if (withheld.size > 0) {
            throw sourcesWithheld;
          }
        }
        if (validate) {
          await validate();
        }
        signal.throwIfAborted();
      } catch (error) {
        stopped.by = { error };
        throw error;
      }
    },
  };
};

/**
 * `request` asked of the host's model for an item of `kind` (rules 2 and
 * 3): in its turn, given what is left of the item's time less a moment, so
 * the host can say it timed out before the item's time is up.
 */
const askWithin = async (
  storage: DurableObjectStorage,
  state: WorkState,
  host: WorkHost,
  watched: readonly string[] | undefined,
  kind: string,
  {
    system,
    input,
    step,
    role = "careful",
    reauthorize: validate,
    onSend,
  }: AskRequest,
  attempt: Attempt
): Promise<Answered> => {
  const { now, signal, deadline } = attempt;
  signal.throwIfAborted();
  const purpose =
    step === undefined ? `brain.${kind}` : `brain.${kind}.${step}`;
  if (
    !sendable({ system, input }) ||
    (step !== undefined && !stepPattern.test(step)) ||
    purpose.length > purposeMaxLength ||
    !modelRoles.includes(role)
  ) {
    throw new WorkError("invalid_request");
  }
  if (attempt.calls >= workCallsMax) {
    throw new WorkError("too_many_calls");
  }
  attempt.calls += 1;
  await takeTurn(storage, state, attempt);
  signal.throwIfAborted();
  if (validate) {
    await validate();
    signal.throwIfAborted();
  }
  const { reauthorize, stopped } = sendCheck(host, watched, signal, validate);
  const left = deadline - Date.now();
  let reply: unknown;
  try {
    reply = await host.ask({
      purpose,
      role,
      system,
      input,
      timeoutMs: Math.max(1, left - Math.min(1000, Math.floor(left / 10))),
      ...(reauthorize === undefined ? {} : { reauthorize }),
    });
  } catch {
    if (stopped.by !== undefined) {
      throw stopped.by.error;
    }
    signal.throwIfAborted();
    // The host out of reach: its trouble, not the item's.
    throw new WorkWaitsError(pause(storage, now(), "unavailable"));
  }
  if (stopped.by !== undefined) {
    // Never sent: the item's own end, never the model's trouble.
    throw stopped.by.error;
  }
  onSend?.();
  const parsed = modelReplySchema.safeParse(reply);
  if (!parsed.success || parsed.data.kind === "refused") {
    throw new WorkError("model_refused");
  }
  if (parsed.data.kind === "timed_out") {
    throw new WorkError("timed_out");
  }
  if (parsed.data.kind === "busy") {
    const askedMs = (parsed.data.retryAfterSeconds ?? 0) * 1000;
    throw new WorkWaitsError(
      pause(storage, now(), parsed.data.reason, askedMs)
    );
  }
  answered(storage, now());
  return { text: parsed.data.text, model: parsed.data.model };
};

/**
 * `texts` embedded by the host's embedders in what is left of the item's
 * time: `unavailable` when the host throws, never its error, which could
 * carry a passage.
 */
const embedWithin = async (
  embedders: Embedders,
  texts: string[],
  { signal, deadline }: Attempt
): Promise<EmbedReply> => {
  signal.throwIfAborted();
  const stop = abortion(signal);
  try {
    return await Promise.race([
      (async (): Promise<EmbedReply> => {
        try {
          return await embedders.embed({
            texts,
            timeoutMs: Math.max(1, deadline - Date.now()),
          });
        } catch {
          return { kind: "unavailable" };
        }
      })(),
      stop.promise,
    ]);
  } finally {
    stop.release();
  }
};

/** How an attempt's handler ended: done, or failed with `error`. */
interface Outcome {
  error?: unknown;
  /** Done with a piece, and more is left (`WorkContext.again`): how much it wrote. */
  again?: { progress: number };
  /** Whether its time was up as it ended. */
  timedOut: boolean;
}

/** Settles `item` as its attempt ended at `now`: never throws. */
const settle = (
  storage: DurableObjectStorage,
  item: Claimed,
  { error, timedOut, again }: Outcome,
  now: number,
  done: boolean
): void => {
  if (done && again !== undefined && again.progress <= 0) {
    // More is left, and nothing of it was written (rule 7).
    fail(storage, item, "no_progress", now, { interrupted: false });
    return;
  }
  if (done && again !== undefined) {
    // A piece done (rule 7): the rest is due at once, its attempts its own
    // again, at the back of its class: the row is added again, so the
    // table gives it a new id, past every other (never one used before).
    // One transaction: an insert that fails leaves the row as claimed,
    // never lost.
    storage.transactionSync(() => {
      const db = drizzle(storage);
      const claimed = db.select().from(workItems).where(claimedRow(item)).get();
      if (claimed === undefined) {
        return;
      }
      db.delete(workItems).where(claimedRow(item)).run();
      const [newer] = storage.sql
        .exec(
          "SELECT id FROM work_items WHERE kind = ? AND key = ? AND running = 0",
          item.kind,
          item.key
        )
        .toArray();
      if (newer === undefined) {
        const { id: _id, ...rest } = claimed;
        db.insert(workItems)
          .values({
            ...rest,
            running: false,
            attempts: 0,
            notBefore: 0,
            lastError: null,
            interrupted: false,
          })
          .run();
      }
    });
    return;
  }
  if (done) {
    // Its work is done, in time or not.
    drizzle(storage).delete(workItems).where(claimedRow(item)).run();
    return;
  }
  if (error instanceof WorkWaitsError) {
    // The queue's pause, not the item's failure: its attempt is given back.
    putBack(storage, item, {
      attempts: item.attempts - 1,
      notBefore: error.until,
    });
    return;
  }
  let code: WorkErrorCode = timedOut ? "timed_out" : "failed";
  if (error instanceof WorkError) {
    ({ code } = error);
  }
  fail(storage, item, code, now, { interrupted: false });
};

/** One item's ask of its page (`pageHandOvers`), and how it is answered. */
interface PageAsk {
  source: SourceId;
  resolve: (result: HandOverResult) => void;
  reject: (error: unknown) => void;
}

/**
 * Asks `host` for the hand-overs of `asks` as one call, and answers each:
 * how it ended, or an error for an item the host failed (`failed`), or
 * for every item when the host failed the call whole or answered with
 * what isn't an answer for each: tried again.
 */
const askPage = async (
  host: HandOvers,
  asks: readonly PageAsk[]
): Promise<void> => {
  try {
    const answers = handOverAnswerSchema
      .array()
      .length(asks.length)
      .safeParse(await host.handOver(asks.map(({ source }) => source)));
    if (!answers.success) {
      throw new Error("The host's answers aren't one for each hand-over");
    }
    for (const [at, ask] of asks.entries()) {
      const answer = answers.data[at];
      if (answer === undefined || answer.kind === "failed") {
        ask.reject(new Error("The host failed this hand-over"));
      } else {
        ask.resolve(answer);
      }
    }
  } catch (error) {
    for (const ask of asks) {
      ask.reject(error);
    }
  }
};

/**
 * The host's side of hand-overs for the items of one page, each asking
 * for its own source: what they ask in one turn goes to the host as one
 * call. They start in one turn and ask in their first, so a page makes
 * one call, of at most its size (`handOversPerPage`, the hand-overs'
 * page): the queue's places bound the calls under way.
 */
const pageHandOvers = (host: HandOvers): ItemHandOvers => {
  let asked: PageAsk[] = [];
  const send = () => {
    const asks = asked;
    asked = [];
    void askPage(host, asks);
  };
  return {
    handOver: async (source) => {
      const { promise, resolve, reject } =
        Promise.withResolvers<HandOverResult>();
      if (asked.length === 0) {
        queueMicrotask(send);
      }
      asked.push({ source, resolve, reject });
      return await promise;
    },
  };
};

/**
 * Runs one claimed item's attempt and settles it; never throws. It ends
 * when its handler ends, or once its time and a grace are over (rule 6).
 * Every timer it starts is cleared once its race is decided.
 */
const runItem = async (
  storage: DurableObjectStorage,
  state: WorkState,
  item: Claimed,
  {
    page,
    handOvers,
    run,
  }: {
    page: number;
    handOvers: ItemHandOvers | undefined;
    run: ReturnType<Runner["start"]> | undefined;
  },
  host: WorkHost,
  now: () => number
): Promise<void> => {
  const runner = runners.get(item.kind);
  if (runner === undefined || run === undefined) {
    fail(storage, item, "unknown_kind", now(), { interrupted: false });
    return;
  }
  const controller = new AbortController();
  const { signal } = controller;
  /** Stops `controller` on an erasure of `key` (`stopWorkOn`). */
  const underWayOn = (key: string): Set<AbortController> => {
    const set = state.underWay.get(key) ?? new Set<AbortController>();
    set.add(controller);
    state.underWay.set(key, set);
    return set;
  };
  const ofKey = underWayOn(item.key);
  /** The other keys this attempt is stopped on (`WorkContext.watch`). */
  const watched = new Map<string, Set<AbortController>>();
  const limit = setTimeout(() => {
    controller.abort(new WorkError("timed_out"));
  }, runner.timeLimitMs);
  const attempt: Attempt = {
    now,
    signal,
    deadline: Date.now() + runner.timeLimitMs,
    calls: 0,
  };
  const handled = (async (): Promise<Outcome & { done: boolean }> => {
    try {
      let again: Outcome["again"];
      await run(JSON.parse(item.payload), {
        storage,
        signal,
        bucket: host.bucket,
        builtInSkillPrefix: host.builtInSkillPrefix,
        contextTokens: host.contextTokens,
        vocabulary: host.vocabulary,
        extractionCounts: host.extractionCounts,
        handOvers,
        owner: host.owner,
        withheldSources: host.withheldSources,
        proposalSources: host.proposalSources,
        queueProcedures: host.queueProcedures,
        withheldForProposal: host.withheldForProposal,
        watch: (keys) => {
          for (const key of keys) {
            // Even an item's own key needs the gateway's live send check.
            if (!watched.has(key)) {
              watched.set(key, underWayOn(key));
            }
          }
        },
        again: (progress) => {
          again = { progress };
        },
        // The payload as JSON, from `defineWork`'s check: on this attempt's
        // own row alone, never one an erasure or a newer item replaced.
        keep: (payload) => {
          drizzle(storage)
            .update(workItems)
            .set({ payload: String(payload) })
            .where(claimedRow(item))
            .run();
        },
        ask: async (request) =>
          await askWithin(
            storage,
            state,
            host,
            watched.size > 0 ? [...watched.keys()] : undefined,
            item.kind,
            request,
            attempt
          ),
        embedders: {
          model: host.embedders.model,
          centre: host.embedders.centre,
          embed: async (texts) =>
            await embedWithin(host.embedders, texts, attempt),
        },
      });
      return {
        done: true,
        again,
        timedOut: signal.aborted,
      };
    } catch (error) {
      return {
        done: error === sourcesWithheld,
        error,
        timedOut: signal.aborted,
      };
    } finally {
      clearTimeout(limit);
      for (const [key, set] of [[item.key, ofKey] as const, ...watched]) {
        set.delete(controller);
        if (set.size === 0 && state.underWay.get(key) === set) {
          state.underWay.delete(key);
        }
      }
      // Nothing of it asks the model once it ended: not an `ask` it left behind.
      controller.abort(new WorkError("timed_out"));
    }
  })();
  const { promise: graceOver, resolve: graceEnds } =
    Promise.withResolvers<"grace">();
  const grace = setTimeout(
    () => {
      graceEnds("grace");
    },
    runner.timeLimitMs + graceOf(runner.timeLimitMs)
  );
  const ended = await Promise.race([handled, graceOver]);
  clearTimeout(grace);
  if (ended !== "grace") {
    if (!state.forgotten) {
      settle(storage, item, ended, now(), ended.done);
    }
    return;
  }
  const zombie = zombieOf(item);
  state.zombies.set(zombie, {
    kind: item.kind,
    connection: item.connection,
    page,
  });
  if (!state.forgotten) {
    settle(
      storage,
      item,
      { error: new WorkError("timed_out"), timedOut: true },
      now(),
      false
    );
  }
  void (async () => {
    await handled;
    state.zombies.delete(zombie);
  })();
  if (zombiePages(state).size >= workAtOnce) {
    // Handlers that ignored their signal hold every place. Their rows are
    // settled, and on disk before the restart lands: it ends them and
    // loses nothing.
    restartStore(state);
  }
};

/**
 * Works the queue in `storage` for one tick at `at`: claims what may start
 * as items end and as items are added, until nothing more is due or the
 * tick's claiming time is over, and returns once what it started has
 * settled. Model calls go to `host.ask` and passages to embed to
 * `host.embedders`, which are used only while this runs.
 */
export const workTick = async (
  storage: DurableObjectStorage,
  state: WorkState,
  host: WorkHost,
  at: Date
): Promise<void> => {
  const began = Date.now();
  const now = () => at.getTime() + (Date.now() - began);
  /** This tick's items under way, by ID. */
  const underWay = new Map<number, Promise<void>>();
  let claimed = 0;
  for (;;) {
    // When handlers need no I/O, racing their promises only runs microtasks.
    // Give reads a turn before the next claim, then check time and state anew.
    if (claimed >= itemsBeforeYield) {
      // oxlint-disable-next-line no-await-in-loop -- yield between claims
      await scheduler.wait(0);
      claimed = 0;
    }
    const claiming = Date.now() - began < tickClaimMs;
    if (claiming) {
      for (const page of claim(storage, state, now())) {
        claimed += page.items.length;
        const run = runners
          .get(page.items[0]?.kind ?? "")
          ?.start(page.items.length);
        const handOvers =
          host.handOvers === undefined
            ? undefined
            : pageHandOvers(host.handOvers);
        for (const item of page.items) {
          underWay.set(
            item.id,
            (async () => {
              try {
                await runItem(
                  storage,
                  state,
                  item,
                  { page: page.id, handOvers, run },
                  host,
                  now
                );
              } finally {
                // Unless its row, settled, was claimed again meanwhile.
                if (state.pages.get(item.id) === page.id) {
                  state.pages.delete(item.id);
                }
                underWay.delete(item.id);
              }
            })()
          );
        }
      }
    }
    if (underWay.size === 0) {
      return;
    }
    const { promise: look, resolve: lookAgain } =
      Promise.withResolvers<"look">();
    const timer = claiming
      ? setTimeout(() => {
          lookAgain("look");
        }, tickLookMs)
      : undefined;
    // oxlint-disable-next-line no-await-in-loop -- claims again as each ends, or looks again
    await Promise.race([...underWay.values(), look]);
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
};

const isErrorCode = (code: string): code is WorkErrorCode =>
  Object.hasOwn(workErrors, code);

/** A kept error's code: the queue writes only its own. */
const errorCodeOf = (kept: string | null): WorkErrorCode =>
  kept !== null && isErrorCode(kept) ? kept : "failed";

/** The queue in `storage`, as staff see it. */
export const workOverview = (
  storage: DurableObjectStorage,
  state: WorkState
): Omit<
  WorkOverview,
  | "stepsFailed"
  | "erasing"
  | "sourcesWithoutCurrent"
  | "holding"
  | "ledgerReplay"
  | "embedding"
  | "storeBytes"
  | "words"
  | "erasures"
  | "recall"
  | "extraction"
> => {
  const db = drizzle(storage);
  const waiting = db
    .select({
      kind: workItems.kind,
      count: count(),
      oldestAddedAt: min(workItems.addedAt),
    })
    .from(workItems)
    .where(sql.raw("running = 0 AND parked_at IS NULL"))
    .groupBy(workItems.kind)
    .orderBy(workItems.kind)
    .all();
  const [running] = storage.sql
    .exec<{ count: number }>(
      "SELECT count(*) AS count FROM work_items WHERE running = 1"
    )
    .toArray();
  const parked = storage.sql
    .exec<{
      id: number;
      kind: string;
      attempts: number;
      parks: number;
      last_error: string | null;
      parked_at: number;
    }>(
      `SELECT id, kind, attempts, parks, last_error, parked_at FROM work_items
       WHERE parked_at IS NOT NULL ORDER BY parked_at DESC, id DESC LIMIT ?`,
      parkedListed
    )
    .toArray();
  const [parkedCount] = storage.sql
    .exec<{ count: number }>(
      "SELECT count(*) AS count FROM work_items WHERE parked_at IS NOT NULL"
    )
    .toArray();
  const bucket = bucketOf(db);
  const paused =
    bucket?.pausedSince === null ||
    bucket?.pausedSince === undefined ||
    bucket.pauseReason === null
      ? null
      : {
          reason: bucket.pauseReason,
          since: new Date(bucket.pausedSince),
          until: new Date(bucket.pausedUntil),
        };
  return {
    waiting: waiting.map(({ kind, count: waitingCount, oldestAddedAt }) => ({
      kind,
      count: waitingCount,
      oldestAddedAt: oldestAddedAt ?? new Date(0),
    })),
    running: running?.count ?? 0,
    parked: parked.map((row) => {
      const error = errorCodeOf(row.last_error);
      return {
        id: row.id,
        kind: row.kind,
        attempts: row.attempts,
        error,
        message: workErrors[error],
        parkedAt: new Date(row.parked_at),
        parks: row.parks,
        final: row.parks >= workParksMax,
      };
    }),
    parkedCount: parkedCount?.count ?? 0,
    paused,
    overdue: [...state.zombies.values()].map(({ kind }) => ({ kind })),
  };
};

/**
 * Puts the parked item `id` back in the queue, due at once, its attempts
 * reset as when it comes back by itself (rule 5): false when no item `id`
 * is parked. Its parks are kept, so it is parked for good again should
 * it fail again after its third.
 */
export const requeueWork = (
  storage: DurableObjectStorage,
  id: number
): boolean => {
  const requeued = storage.sql.exec(
    `UPDATE work_items SET parked_at = NULL, attempts = 0, not_before = 0
    WHERE id = ? AND parked_at IS NOT NULL`,
    id
  );
  requeued.toArray();
  return requeued.rowsWritten > 0;
};
