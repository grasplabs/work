import { storeBytesMax } from "@grasp-os/brain/contract";
import type {
  StepFailure,
  WayCounts,
  WorkOverview,
} from "@grasp-os/brain/contract";
import {
  brainReportSchema,
  brainSearchWays,
  brainSteps,
  brainWithoutMeaningReasons,
} from "@grasp-os/shared/brain-report";
import type {
  BrainAction,
  BrainActionOutcome,
  BrainErasureAnswer,
  BrainReport,
  BrainSearchWay,
  BrainStep,
  BrainWithoutMeaningReason,
} from "@grasp-os/shared/brain-report";

import { brainSpendByPurpose, spendMonth } from "../models/spend.ts";
import { brain, ownStoresTotals } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";

/** The Brain's work queue, store and ledger, as staff see it. */
export const brainWorkOverview = async (env: BrainEnv): Promise<WorkOverview> =>
  await brain(env).workOverview();

/**
 * The names the store keys something by, when the report names the same
 * ones: a name either has and the other doesn't makes this `never`, so
 * the report's list fails to compile and none is dropped silently.
 */
type SameNames<Store extends string, Report extends string> = [Store] extends [
  Report,
]
  ? [Report] extends [Store]
    ? readonly Store[]
    : never
  : never;

/** Every step the store names, in the tick's order. */
const reportedSteps = brainSteps satisfies SameNames<
  keyof WorkOverview["stepsFailed"],
  BrainStep
>;

/** Every way of recall the store counts. */
const reportedWays = brainSearchWays satisfies SameNames<
  keyof WorkOverview["recall"]["ways"],
  BrainSearchWay
>;

/** Every reason the store counts a recall without meaning by. */
const reportedReasons = brainWithoutMeaningReasons satisfies SameNames<
  keyof WorkOverview["recall"]["withoutMeaning"],
  BrainWithoutMeaningReason
>;

/** Scalar outcomes are separate from the per-mode and per-way counts. */
type RecallGroups = "since" | "ways" | "withoutMeaning" | "modes";
const reportedOutcomes = brainReportSchema.shape.recall
  .omit({ since: true, ways: true, withoutMeaning: true, modes: true })
  .keyof().options satisfies SameNames<
  Exclude<keyof WorkOverview["recall"], RecallGroups>,
  Exclude<keyof BrainReport["recall"], RecallGroups>
>;

const reportedModes = brainReportSchema.shape.recall.shape.modes.keyof()
  .options satisfies SameNames<
  keyof WorkOverview["recall"]["modes"],
  keyof BrainReport["recall"]["modes"]
>;

const reportedPaths = brainReportSchema.shape.extraction
  .omit({ since: true })
  .keyof().options satisfies SameNames<
  Exclude<keyof WorkOverview["extraction"], "since">,
  Exclude<keyof BrainReport["extraction"], "since">
>;

/** A step's last failure as the staff report says it. */
const failureOf = (
  failure: StepFailure | null
): BrainReport["stepsFailed"]["ledger"] =>
  failure === null
    ? null
    : { at: failure.at.toISOString(), reason: failure.reason };

/** Each of the store's steps' last failure, as the report says it: a code and a time. */
const stepsFailedOf = (
  steps: WorkOverview["stepsFailed"]
): BrainReport["stepsFailed"] =>
  brainReportSchema.shape.stepsFailed.parse(
    Object.fromEntries(
      reportedSteps.map((step) => [step, failureOf(steps[step])])
    )
  );

/** A way's counts as the report says them, field by field. */
const wayOf = ({ recalls, failed }: WayCounts) => ({ recalls, failed });

/** Recall by each way and without meaning, as the report says it: counts. */
const recallOf = (recall: WorkOverview["recall"]): BrainReport["recall"] =>
  brainReportSchema.shape.recall.parse({
    since: recall.since.toISOString(),
    modes: Object.fromEntries(
      reportedModes.map((mode) => [mode, recall.modes[mode]])
    ),
    ...Object.fromEntries(reportedOutcomes.map((key) => [key, recall[key]])),
    ways: Object.fromEntries(
      reportedWays.map((way) => [way, wayOf(recall.ways[way])])
    ),
    withoutMeaning: Object.fromEntries(
      reportedReasons.map((reason) => [reason, recall.withoutMeaning[reason]])
    ),
  });

/**
 * The Brain as Grasp's staff see it: its overview, field
 * by field, operational state only. What names anything is left out: a
 * parked item has only the queue id needed to requeue it.
 * Erasures are counts alone: never which, when, or by what hash. What
 * its model calls spent this month comes from the gateway's records, by
 * purpose alone.
 */
export const brainStaffReport = async (
  env: BrainEnv & Pick<Env, "DB" | "SPEND_MONTH">
): Promise<Omit<BrainReport, "sync">> => {
  const [overview, own, modelSpend] = await Promise.all([
    brain(env).workOverview(),
    ownStoresTotals(env),
    brainSpendByPurpose(env, spendMonth(env)),
  ]);
  return {
    now: new Date().toISOString(),
    queue: {
      waiting: overview.waiting.map(({ kind, count, oldestAddedAt }) => ({
        kind,
        count,
        oldestAddedAt: oldestAddedAt.toISOString(),
      })),
      running: overview.running,
      overdue: overview.overdue.length,
      paused:
        overview.paused === null
          ? null
          : {
              reason: overview.paused.reason,
              since: overview.paused.since.toISOString(),
              until: overview.paused.until.toISOString(),
            },
      parked: overview.parked.map((parked) => ({
        item: parked.id,
        kind: parked.kind,
        attempts: parked.attempts,
        parks: parked.parks,
        final: parked.final,
        error: parked.error,
        message: parked.message,
        parkedAt: parked.parkedAt.toISOString(),
      })),
      parkedCount: overview.parkedCount,
    },
    store: { bytes: overview.storeBytes, limitBytes: storeBytesMax },
    words: overview.words,
    embedding: {
      model: overview.embedding.model,
      chunks: overview.embedding.chunks,
      embedded: overview.embedding.embedded,
      passedOver: overview.embedding.unembeddable,
      rebuilding:
        overview.embedding.model !== null && !overview.embedding.rebuilt,
    },
    ledger: {
      replay: overview.ledgerReplay,
      erasing: overview.erasing,
      sourcesWithoutCurrent: overview.sourcesWithoutCurrent,
      source: {
        written: overview.erasures.source.written,
        unwritten:
          overview.erasures.source.unwritten +
          overview.erasures.writer.unwritten +
          overview.erasures.person.unwritten,
      },
      byReason: overview.erasures.byReason,
    },
    stepsFailed: stepsFailedOf(overview.stepsFailed),
    recall: recallOf(overview.recall),
    extraction: brainReportSchema.shape.extraction.parse({
      since: overview.extraction.since.toISOString(),
      ...Object.fromEntries(
        reportedPaths.map((path) => [path, overview.extraction[path]])
      ),
    }),
    ownStores: {
      ...own,
      oldestWaitingAt: own.oldestWaitingAt?.toISOString() ?? null,
    },
    modelSpend,
  };
};

/**
 * What Grasp's staff asked of the Brain, done: a parked
 * item put back in the queue, a rebuild of the word indexes started, or
 * the embedding's rebuild started again (a re-embed).
 * `nothing` when no item of that id is parked or a rebuild is under way;
 * `unavailable` while the store reads its erasure ledger: the store's own
 * gate refuses it, applying nothing.
 */
export const actOnBrainForStaff = async (
  env: BrainEnv,
  action: BrainAction
): Promise<BrainActionOutcome> => {
  switch (action.type) {
    case "requeue": {
      return await brain(env).requeueWork(action.item);
    }
    case "rebuild_words": {
      return await brain(env).rebuildWords();
    }
    case "reembed": {
      return await brain(env).reembed();
    }
    default: {
      // A new kind of action fails to compile until it is handled here;
      // what came anyway is never echoed.
      const unhandled: never = action;
      throw new Error(`No such action (${typeof unhandled})`);
    }
  }
};

/**
 * Whether the source Grasp's staff named, by the
 * Brain's key for it, is erased, as the Brain's shared store's record of
 * its ledger says, hashed by the store as its ledger names it. The answer
 * is the store's alone, field by field: a state, and for `erased` when.
 * Never a person's own store: a staff path addresses no personal object
 * (GRA-1762), and a person's erasure is read from core's own record of it
 * alone. The answer is that the key was closed there. `eraseSource`
 * closes a source its owner keeps in their own store there first, hidden
 * and recorded in that store's ledger, and in the shared store only once
 * that returned, so the shared ledger never says erased while a copy can
 * still be read or come back after a restore. That store's hidden rows
 * are deleted by its own next tick, which this answer doesn't wait for:
 * staff name a source by its key alone, and no staff path addresses a
 * person's own store to ask.
 */
export const brainErasureForStaff = async (
  env: BrainEnv,
  source: string
): Promise<BrainErasureAnswer> => {
  const status = await brain(env).erasureStatus({ source });
  return status.state === "erased"
    ? { state: "erased", at: status.at.toISOString() }
    : { state: status.state };
};
