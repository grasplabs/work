import {
  fitsSourceText,
  handOversMax,
  isSourceText,
} from "@grasp-os/brain/contract";
import type {
  HandOverAnswer,
  HandOverPriority,
  HandOverRequest,
  HandOverResult,
  HandOvers,
  MemoryAttribute,
  MemoryType,
  NewEntity,
  SourceId,
} from "@grasp-os/brain/contract";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { and, asc, eq, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { brainHandOvers, personErasures } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { eraseSource } from "./erasure.ts";
import type { TakenHandOver, HandOverIntent } from "./handover-notes.ts";
import { accessOf, sourceReadersSchema } from "./readers.ts";
import type { SourceReaders } from "./readers.ts";
import { sourceKeyOf, sourceRefOf, sourceRefSchema } from "./source-keys.ts";
import type { SourceRef } from "./source-keys.ts";
import { addSource } from "./sources.ts";
import { brain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

/** The hand-overs noted longest ago and not yet relayed, at most `limit`. */
export const pendingHandOvers = async (
  env: Pick<Env, "DB">,
  limit: number
): Promise<TakenHandOver[]> =>
  await drizzle(env.DB)
    .select({
      producer: brainHandOvers.producer,
      sourceId: brainHandOvers.sourceId,
      noting: brainHandOvers.noting,
    })
    .from(brainHandOvers)
    .where(isNull(brainHandOvers.relayedAt))
    .orderBy(asc(brainHandOvers.notedAt))
    .limit(limit);

/** `taken`'s row, only while it is still as noted when it was taken. */
const stillNoted = ({ producer, sourceId, noting }: TakenHandOver): SQL =>
  sql`${brainHandOvers.producer} = ${producer} AND ${brainHandOvers.sourceId} = ${sourceId} AND ${brainHandOvers.noting} = ${noting}`;

/**
 * Marks `relayed` as on the Brain's queue, and removes `dropped`, which
 * never will be (a producer core no longer registers, an id the Brain
 * can't key): each only while it is still as noted when it was taken, so
 * one noted anew since is relayed again.
 */
export const settleRelay = async (
  env: Pick<Env, "DB">,
  relayed: readonly TakenHandOver[],
  dropped: readonly TakenHandOver[]
): Promise<void> => {
  const db = drizzle(env.DB);
  const relayedAt = new Date();
  const [first, ...rest] = [
    ...relayed.map((taken) =>
      db.update(brainHandOvers).set({ relayedAt }).where(stillNoted(taken))
    ),
    ...dropped.map((taken) =>
      db.delete(brainHandOvers).where(stillNoted(taken))
    ),
  ];
  if (first !== undefined) {
    await db.batch([first, ...rest]);
  }
};

/**
 * The notings of `intents` whose hand-overs are open, each the ID of the
 * event that noted it, by producer and then source ID: one statement
 * however many, each producer's IDs bound as one value. An intent whose
 * hand-over ended has none.
 */
export const openNotings = async (
  env: Pick<Env, "DB">,
  intents: readonly HandOverIntent[]
): Promise<Map<string, Map<string, string>>> => {
  const byProducer = new Map<string, string[]>();
  for (const { producer, sourceId } of intents) {
    byProducer.set(producer, [...(byProducer.get(producer) ?? []), sourceId]);
  }
  const open = new Map<string, Map<string, string>>();
  if (byProducer.size === 0) {
    return open;
  }
  const rows = await drizzle(env.DB)
    .select({
      producer: brainHandOvers.producer,
      sourceId: brainHandOvers.sourceId,
      noting: brainHandOvers.noting,
    })
    .from(brainHandOvers)
    .where(
      or(
        ...[...byProducer].map(([producer, ids]) =>
          and(
            eq(brainHandOvers.producer, producer),
            inList(brainHandOvers.sourceId, ids)
          )
        )
      )
    );
  for (const { producer, sourceId, noting } of rows) {
    const ofProducer = open.get(producer) ?? new Map<string, string>();
    ofProducer.set(sourceId, noting);
    open.set(producer, ofProducer);
  }
  return open;
};

/** That `taken`'s hand-over is still open, as noted then, as SQL. */
export const stillOpen = (taken: TakenHandOver): SQL =>
  sql`EXISTS (SELECT 1 FROM ${brainHandOvers} WHERE ${stillNoted(taken)})`;

/** The statement that ends `taken`'s hand-over, if it is still open as noted then. */
export const endedHandOver = (db: DrizzleD1Database, taken: TakenHandOver) =>
  db.delete(brainHandOvers).where(stillNoted(taken));

/**
 * Of `personIds`, those whose erasure core's records say has begun: one
 * statement however many, the list bound as one value.
 */
export const erasuresBegun = async (
  env: Pick<Env, "DB">,
  personIds: readonly string[]
): Promise<Set<string>> => {
  if (personIds.length === 0) {
    return new Set();
  }
  const rows = await drizzle(env.DB)
    .select({ userId: personErasures.userId })
    .from(personErasures)
    .where(inList(personErasures.userId, [...new Set(personIds)]));
  return new Set(rows.map(({ userId }) => userId));
};

/** Whether core's records say `personId`'s erasure has begun. */
export const erasureBegun = async (
  env: Pick<Env, "DB">,
  personId: string
): Promise<boolean> => {
  const erasure = await drizzle(env.DB)
    .select({ userId: personErasures.userId })
    .from(personErasures)
    .where(eq(personErasures.userId, personId))
    .get();
  return erasure !== undefined;
};

// Hand-overs: what core produces reaches the Brain through its work
// queue (the contract's `handOver`). Core notes what to hand over from the
// audit events of its changes (brain/handover-notes.ts), and the clock relays
// it to the queue by key alone (brain/source-producers.ts `relayHandOvers`, through
// `queueHandOvers`); the queue's item asks core's producers for the source
// as their records hold it when it runs (brain/source-producers.ts `producersOf`,
// given to `workBrain`), and every way it ends is recorded here, the same
// for every producer: added, refused or skipped, with why. The readers are
// checked here as an add's (`sourceReadersSchema`): a producer that names
// none is refused, and nothing is added.

/**
 * A source as its producer holds it now: its change, text and readers,
 * and the text to keep instead when `text` is past a source's bound
 * (`whenTooLarge`: what it is, saying plainly that the rest was too large
 * to keep, never a cut part of it); or nothing to hand over (`gone`), and
 * why; or nothing, as the erasure of its one reader (`readers`, the store
 * that may hold it) has begun, when the Brain closes its key, as an add of
 * it may have landed after that erasure.
 */
export type Handed =
  | { kind: "gone"; skipped: HandOverSkip }
  | { kind: "erased"; readers: SourceReaders }
  | {
      kind: "source";
      change: string;
      text: string;
      whenTooLarge: string;
      evidenceWeek?: string | null;
      readers: SourceReaders;
      /** The group it is added in (`addSource`): none for most. */
      group?: SourceRef;
      /**
       * What its producer's own code files on the version as it is added
       * (`fileOnVersion`), quoting `text`: only for a text always within a
       * source's bound, as `whenTooLarge` says none of it. None for most.
       */
      filed?: Filed;
    };

/**
 * Memories a producer's own code draws from a source's text, never a
 * model's: the entities they name, and each memory with the words of the
 * text it quotes. The system's word, as the producer wrote them.
 */
export interface Filed {
  entities: NewEntity[];
  memories: {
    about: string;
    attribute?: MemoryAttribute;
    object?: string;
    value?: string;
    type: MemoryType;
    statement: string;
    quote: string;
  }[];
}

/**
 * Files `filed` on version `version` of `source`, which `readers` may
 * read: memories of the shared store resting on that version, readable by
 * no more than its readers (the store holds them to the version's), under
 * one change of that version, so filing it again adds nothing twice. It
 * marks the version as drawn from, so what was filed on an earlier version
 * of the source ends, and stays as history. Refused by the Brain for a
 * version erased or removed meanwhile, or a quote the version doesn't say.
 * Never for what one person alone may read: that is drawn in their own
 * store.
 */
const fileOnVersion = async (
  env: BrainEnv,
  {
    source,
    version,
    readers,
    filed,
  }: {
    source: SourceRef;
    version: number;
    readers: SourceReaders;
    filed: Filed;
  }
): Promise<void> => {
  if (readers.kind === "owner") {
    throw new Error(
      "Refused: what one person alone may read is filed in their own store"
    );
  }
  const key = sourceKeyOf(source);
  await brain(env).addMemories({
    // A source's key may take the whole length a change may: its hash.
    change: `filed:${version}:${await sha256Hex(key)}`,
    access: accessOf(readers),
    entities: filed.entities,
    memories: filed.memories.map(({ quote, ...memory }) => ({
      ...memory,
      speaker: { kind: "system" },
      basis: { kind: "source", source: key, version, quote },
    })),
    extracted: { source: key, version },
  });
};

/**
 * Why a noted source is not handed over after all, one of a fixed set:
 * its record deleted or gone, its details past their
 * retention, its reader no longer a member, its reader no longer holding
 * the role it was read under (a run's person, its workflow), or nothing of
 * it to keep (a question of no words).
 */
export type HandOverSkip =
  | "deleted"
  | "past_retention"
  | "not_a_member"
  | "no_role"
  | "no_text";

/** How a hand-over that did something ended: added, or refused for good. */
export type HandOverEnd = Exclude<HandOverResult, { kind: "nothing" }>;

/** How a hand-over ended: added, refused for good, or skipped with why. */
export type HandOverOutcome =
  | HandOverEnd
  | { kind: "skipped"; reason: HandOverSkip };

/**
 * A page of attempts at hand-overs, as core's producers answer it: each
 * source as its records hold it now, and the records of the noted
 * hand-overs this page may end, read before the sources were.
 */
export interface HandOverPage {
  /**
   * Each source's attempt, in the page's order: its source as its
   * producer reads it now, or why that read failed, and it is tried again.
   */
  handed: readonly PromiseSettledResult<Handed>[];
  /**
   * Records, in one write, that the texts of the sources at `at` (their
   * places in the page) leave core now, each only if its noted hand-over
   * is still open as this page read it; answers whether each was, in that
   * order. Nothing may leave of one that was not (an earlier attempt ended
   * it, its answer lost; or it was noted anew, which a later item hands
   * over).
   */
  started: (at: readonly number[]) => Promise<boolean[]>;
  /**
   * Records, in one write, how each of `ends` ended and ends its noted
   * hand-over, both or neither for each: nothing for one not open as this
   * page read it, so a noted hand-over ends in exactly one outcome.
   * Throws when it can't, so each is tried again.
   */
  ended: (ends: readonly PageEnd[]) => Promise<void>;
}

/** How the source at `at` (its place in its page) ended. */
export interface PageEnd {
  at: number;
  outcome: HandOverOutcome;
}

/** Core's producers, as the Brain's hand-overs reach them (brain/source-producers.ts). */
export interface Producers {
  /** Begins the attempts at handing each of `sources` over: a page, no source twice. */
  attempt: (sources: readonly SourceRef[]) => Promise<HandOverPage>;
}

/** The class of the Brain's work every hand-over takes. */
const handOverPriority: HandOverPriority = "conversation";

/**
 * Closes `source`'s key for good, as the erasure of its one reader
 * (`readers`) has begun: the Brain's `eraseSource`, from the store
 * `readers` say holds it.
 */
const closeKey = async (
  env: BrainEnv,
  source: SourceRef,
  readers: SourceReaders
): Promise<void> => {
  await eraseSource(env, {
    source,
    readers: checked(sourceReadersSchema, readers),
    reason: "person_erased",
  });
};

/**
 * How a hand-over is refused for good when its add was refused for a
 * closed key (`addSource`): `erased` when an erasure closed it, `removed`
 * when a removal did (`removeSource`); undefined for any other error.
 */
const closedRefusalOf = (error: unknown): "erased" | "removed" | undefined => {
  const code = brainSourceErrors.codeOf(error);
  if (code === "brain.source_erased") {
    return "erased";
  }
  return code === "brain.source_removed" ? "removed" : undefined;
};

/**
 * What a page does with a source as its producer answered it, before any
 * is added: ends it (skipped with its producer's reason, or refused for
 * good, and when its one reader's erasure began, its key closed after),
 * or adds its text, or its `whenTooLarge` when the text is past a
 * source's bound as given or as indexed (`fitsSourceText`).
 */
type Decided =
  | { kind: "end"; outcome: HandOverOutcome; closing?: SourceReaders }
  | {
      kind: "add";
      handed: Handed & { kind: "source" };
      text: string;
      readers: SourceReaders;
    };

/** Refused for good for `reason`, its key closed after when `closing`. */
const refusedFor = (
  reason: (HandOverEnd & { kind: "refused" })["reason"],
  closing?: SourceReaders
): Decided & { kind: "end" } => ({
  kind: "end",
  outcome: { kind: "refused", reason },
  ...(closing === undefined ? {} : { closing }),
});

/** What a page does with `handed` (`Decided`). */
const decidedOf = (handed: Handed): Decided => {
  if (handed.kind === "gone") {
    return {
      kind: "end",
      outcome: { kind: "skipped", reason: handed.skipped },
    };
  }
  if (handed.kind === "erased") {
    return refusedFor("erased", handed.readers);
  }
  const readers = sourceReadersSchema.safeParse(handed.readers);
  // The store's own rule for a text (`isSourceText`): a text of
  // whitespace alone, which an empty or image-only file gives, is refused
  // as `invalid` here, never tried until it is parked.
  const texts = [handed.text, handed.whenTooLarge].filter((text) =>
    isSourceText(text)
  );
  if (!readers.success || texts.length < 2) {
    return refusedFor("invalid");
  }
  const text = texts.find((each) => fitsSourceText(each));
  if (text === undefined) {
    return refusedFor("too_large");
  }
  return { kind: "add", handed, text, readers: readers.data };
};

/** What the Brain is told of a hand-over that ended as `outcome`. */
const answerOf = (outcome: HandOverOutcome): HandOverResult =>
  outcome.kind === "skipped" ? { kind: "nothing" } : outcome;

/**
 * Hands a page of sources over (`keys`), each as its producer's records
 * hold it now, through `addSource`, which takes it to the store its
 * readers belong in, and says how each ended (`HandOverAnswer`), which
 * settles its item as done:
 *
 * - nothing, when the producer has nothing to hand over: skipped, with
 *   its producer's reason;
 * - refused as `invalid`, when the producer's answer can't be added (no
 *   readers, a text that isn't one): never tried again;
 * - its text, or its `whenTooLarge` (`Decided`); refused as `too_large`
 *   when neither fits;
 * - refused as `erased` when what it adds was erased, and as `removed`
 *   when it was removed (`removeSource`): final.
 *
 * What a page reads and records it does once for all its sources: their
 * noted hand-overs and sources (`Producers`), the starts of those whose
 * texts leave core, in one write before any does, their readers'
 * erasures after every add, and every outcome, each ending its noted
 * hand-over, in one write. Each is still recorded only while its own
 * noted hand-over is open as the page read it, once
 * (`HandOverPage`). One at a time, the adds are never more at once than
 * the queue's items were.
 *
 * A source for one person alone whose erasure has begun is erased (its key
 * closed, after its refusal is recorded), never left: when the producer
 * says so (`erased`), as an add of it may have landed after the Brain's
 * erasure (began before it, the add's erasure failed or never ran), and
 * when it was added while that erasure began (core's record of it is
 * written before the Brain's erasure, and the producer checked it before
 * the add). A source fails alone, and is tried again, when its key names
 * no source, its read (a stored row of its own that can't be read
 * included), its add or its filing failed, or its close; the whole page,
 * only when a read or write of the page's failed: a store out of reach,
 * an audit write.
 */
const handOverPage = async (
  env: Env,
  producers: Producers,
  keys: readonly SourceId[]
): Promise<HandOverAnswer[]> => {
  // A key that names no source answers `failed` alone (below): tried
  // again by the queue's rules, and parked, as its item alone.
  const named = [...new Set(keys)].flatMap((key) => {
    try {
      return [{ key, source: sourceRefOf(key) }];
    } catch {
      return [];
    }
  });
  const unique = named.map(({ key }) => key);
  const sources = named.map(({ source }) => source);
  const page = await producers.attempt(sources);
  const ends: (PageEnd & { source: SourceRef; closing?: SourceReaders })[] = [];
  /** How the sources at those places ended with nothing to record. */
  const unrecorded = new Map<number, HandOverResult>();
  /** What is added, of the sources at those places. */
  interface Add {
    at: number;
    source: SourceRef;
    decided: Decided & { kind: "add" };
  }
  const adds: Add[] = [];
  for (const [at, source] of sources.entries()) {
    const read = page.handed[at];
    if (read?.status === "fulfilled") {
      const decided = decidedOf(read.value);
      if (decided.kind === "end") {
        ends.push({ at, source, ...decided });
      } else {
        adds.push({ at, source, decided });
      }
    }
  }
  const open =
    adds.length === 0 ? [] : await page.started(adds.map(({ at }) => at));
  const added: (Add & { version: number })[] = [];
  for (const [index, add] of adds.entries()) {
    const { at, source, decided } = add;
    if (open[index] === true) {
      const { handed, text, readers } = decided;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one add at a time (above)
        const { version } = await addSource(env, {
          source,
          change: handed.change,
          evidenceWeek: handed.evidenceWeek,
          text,
          readers,
          ...(handed.group === undefined ? {} : { group: handed.group }),
        });
        added.push({ ...add, version });
      } catch (error) {
        const closed = closedRefusalOf(error);
        // Any other failure leaves it unanswered: tried again.
        if (closed !== undefined) {
          ends.push({ at, source, ...refusedFor(closed) });
        }
      }
    } else {
      unrecorded.set(at, { kind: "nothing" });
    }
  }
  const erased = await erasuresBegun(
    env,
    added.flatMap(({ decided: { readers } }) =>
      readers.kind === "owner" ? [readers.personId] : []
    )
  );
  for (const { at, source, decided, version } of added) {
    const { handed, readers } = decided;
    if (readers.kind === "owner" && erased.has(readers.personId)) {
      ends.push({ at, source, ...refusedFor("erased", readers) });
    } else {
      try {
        if (handed.filed !== undefined) {
          // oxlint-disable-next-line no-await-in-loop -- one at a time, as the adds
          await fileOnVersion(env, {
            source,
            version,
            readers,
            filed: handed.filed,
          });
        }
        ends.push({ at, source, outcome: { kind: "added", version } });
      } catch {
        // Unanswered: tried again, and filed then.
      }
    }
  }
  if (ends.length > 0) {
    await page.ended(ends.map(({ at, outcome }) => ({ at, outcome })));
  }
  const answers = new Map(unrecorded);
  for (const { at, source, outcome, closing } of ends) {
    if (closing === undefined) {
      answers.set(at, answerOf(outcome));
    } else {
      // After its refusal is recorded: closing the key takes its item off
      // the queue with every other of its key, so a refusal recorded after
      // could, failing, never be tried again. A close that fails leaves it
      // unanswered: tried again, it finds nothing open, and closes it then.
      try {
        // oxlint-disable-next-line no-await-in-loop -- one at a time, as the adds
        await closeKey(env, source, closing);
        answers.set(at, answerOf(outcome));
      } catch {
        // Unanswered: tried again.
      }
    }
  }
  return keys.map(
    (key) => answers.get(unique.indexOf(key)) ?? { kind: "failed" }
  );
};

/** Core's producers as the Brain's work reaches them, by its keys, a page at a time. */
export const handOversOf = (env: Env, producers: Producers): HandOvers => ({
  handOver: async (keys) => await handOverPage(env, producers, keys),
});

/**
 * Puts `sources` on the shared store's work queue to be handed over, each
 * in place of one of its hand-overs still waiting or parked: their keys
 * alone, as what is added is what its producer answers when the item runs
 * (`workBrain`). One the Brain can't key (too long, a control character)
 * never will be: left out and counted in the log, never named, as an id
 * can echo what a person typed. Returns those it left out, as given. Sent
 * `handOversMax` at a time, one call after the other: a call that fails
 * leaves those after it unsent.
 */
export const queueHandOvers = async (
  env: BrainEnv,
  sources: readonly SourceRef[]
): Promise<SourceRef[]> => {
  const items: HandOverRequest["items"] = [];
  const unkeyable: SourceRef[] = [];
  for (const each of sources) {
    const source = sourceRefSchema.safeParse(each);
    if (source.success) {
      items.push({
        source: sourceKeyOf(source.data),
        priority: handOverPriority,
      });
    } else {
      unkeyable.push(each);
    }
  }
  if (unkeyable.length > 0) {
    log.warn("brain.hand_over.unkeyed", { count: unkeyable.length });
  }
  for (let at = 0; at < items.length; at += handOversMax) {
    // oxlint-disable-next-line no-await-in-loop -- one call after the other
    await brain(env).handOver({ items: items.slice(at, at + handOversMax) });
  }
  return unkeyable;
};
