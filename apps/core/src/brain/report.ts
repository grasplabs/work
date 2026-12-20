import { storeBytesMax } from "@grasp-os/brain/contract";
import type {
  StepFailure,
  WayCounts,
  WorkOverview,
} from "@grasp-os/brain/contract";
import type { AuditDetailValue } from "@grasp-os/shared/audit";
import {
  brainActionPurpose,
  brainActionRequestSchema,
  brainErasureAnswerSchema,
  brainErasureMaxBytes,
  brainErasurePurpose,
  brainErasureRequestSchema,
  brainReportMaxBytes,
  brainReportMaxSkewMs,
  brainReportPurpose,
  brainReportRequestSchema,
  brainReportSchema,
  brainSearchWays,
  brainSteps,
  brainWithoutMeaningReasons,
} from "@grasp-os/shared/brain-report";
import type {
  BrainAction,
  BrainActionAnswer,
  BrainActionOutcome,
  BrainErasureAnswer,
  BrainErasureLookup,
  BrainReport,
  BrainSearchWay,
  BrainStep,
  BrainWithoutMeaningReason,
} from "@grasp-os/shared/brain-report";
import { authErrors, requestErrors } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import { and, eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { appendAuditEvent } from "../audit-outbox.ts";
import { organizationId } from "../auth/auth.ts";
import { adminSigned } from "../console-signed.ts";
import type { ConsoleRefusal } from "../console-signed.ts";
import { personErasureAreas } from "../db/core/schema.ts";
import { errorResponse } from "../errors.ts";
import { brainSpendByPurpose, spendMonth } from "../model-spend.ts";
import { brainErasureAreas } from "../person-erasure-inventory.ts";
import type { ErasureAreaState } from "../person-erasure.ts";
import { brain, ownStoresTotals } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { syncForStaff } from "./sync.ts";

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
      source: overview.erasures.source,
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

// How this client's Brain is doing, for Grasp's staff through the admin
// (GRA-1733; `@grasp-os/shared/brain-report` says what the report holds).
// What it can't let happen, and what stops it here:
//
// - Anyone but the admin reading it or acting: only a request signed for
//   its own purpose (a read's, an action's) with this client's key gets
//   in (console-signed.ts), so a session, a link or the admin's key for
//   anything else, a read's included for an action, opens nothing.
// - A read the company can't see: `admin.brain.read` is written before
//   the overview is even read; a log that can't take it reads nothing.
// - An action the company can't see, or whose entry says otherwise than
//   what happened: `admin.brain.action.asked` is written before it
//   applies (a log that can't take it applies nothing), and
//   `admin.brain.action.answered` with its outcome after, whatever it was
//   (`done`, `nothing`, `unavailable`, or `failed` when the store threw).
//   Should that second write fail too, the log holds the ask alone: an
//   ask with no answer means the outcome is unknown, never that it was
//   done.
// - Content reaching the admin: the report is built field by field from
//   the store's overview (`brainStaffReport`), leaving out
//   what names anything, and parsed here by the schema, which names
//   nothing else. Brain sync's connections come from its sources' rows
//   (brain/sync.ts `syncForStaff`): codes, times and counts, each
//   connection by a hash of its ID, never whose it is or its account.
//
// - A lookup of an erasure (`brainErasureResponse`) the company can't see,
//   or that says more than whether: `admin.brain.erasure.looked_up`, with
//   the kind and the outcome, is written after the store answered and
//   before anything leaves core (a log that can't take it answers an
//   error), or with `failed` when the store threw. Never the key, the id
//   or its hash: an unsalted hash of a guessable key is the key. The
//   answer is the state and, once erased, when: what was never erased
//   answers as what never existed (the store reads its ledger alone).
//
// Not gated by the company's staff access switch (staff-access.ts),
// unlike the snapshot: the report names nobody, and it is how Grasp runs
// the platform it operates.

/** What a refused signed request answers: 401 when unsigned or signed otherwise, else 403. */
const refused = (reason: ConsoleRefusal, requestId: string): Response => {
  log.info("brain.report.refused", { reason });
  return reason === "unsigned" || reason === "bad_signature"
    ? errorResponse(401, authErrors.create("auth.unauthenticated"), requestId)
    : errorResponse(403, requestErrors.create("request.forbidden"), requestId);
};

const notFound = (requestId: string): Response =>
  errorResponse(404, requestErrors.create("request.not_found"), requestId);

const answer = (body: unknown): Response =>
  Response.json(body, { headers: { "cache-control": "no-store" } });

/** Who staff act as, and on what, in the audit log. */
const staffActor = (email: string) =>
  ({ type: "staff", userId: email, via: "console" }) as const;
const organization = { type: "organization", id: organizationId } as const;

/** What an action asked, as its audit entries name it. */
const askedOf = (action: BrainAction): Record<string, AuditDetailValue> =>
  action.type === "requeue"
    ? { type: action.type, item: action.item }
    : { type: action.type };

/**
 * The admin's read of the Brain: 200 with the report once the request is
 * signed, fresh and well formed and the read is in the audit log; 401 or
 * 403 otherwise; anything but a `POST` a path core doesn't serve.
 */
export const brainReportResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return notFound(requestId);
  }
  const asked = await adminSigned(request, env, {
    purpose: brainReportPurpose,
    schema: brainReportRequestSchema,
    maxBytes: brainReportMaxBytes,
    maxSkewMs: brainReportMaxSkewMs,
  });
  if (typeof asked === "string") {
    return refused(asked, requestId);
  }
  // On record before anything is read; a log that can't take it reads
  // nothing. A read audited that then fails to load answers an error.
  await appendAuditEvent(env, {
    actor: staffActor(asked.staff.email),
    action: "admin.brain.read",
    target: organization,
    requestId,
    detail: {},
  });
  // Only what the schema names leaves core, whatever was built.
  const [report, sync] = await Promise.all([
    brainStaffReport(env),
    syncForStaff(env),
  ]);
  return answer(brainReportSchema.parse({ ...report, sync }));
};

/**
 * The admin's action on the Brain: 200 with what it did once the request
 * is signed, fresh and well formed and the action is in the audit log;
 * 401 or 403 otherwise; anything but a `POST` a path core doesn't serve.
 */
export const brainActionResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return notFound(requestId);
  }
  const asked = await adminSigned(request, env, {
    purpose: brainActionPurpose,
    schema: brainActionRequestSchema,
    maxBytes: brainReportMaxBytes,
    maxSkewMs: brainReportMaxSkewMs,
  });
  if (typeof asked === "string") {
    return refused(asked, requestId);
  }
  const { action, staff } = asked;
  const entry = (name: string, detail: Record<string, AuditDetailValue>) => ({
    actor: staffActor(staff.email),
    action: name,
    target: organization,
    requestId,
    detail,
  });
  // The ask on record before it applies; a log that can't take it applies
  // nothing.
  await appendAuditEvent(
    env,
    entry("admin.brain.action.asked", askedOf(action))
  );
  let outcome: BrainActionAnswer["outcome"];
  try {
    outcome = await actOnBrainForStaff(env, action);
  } catch (error) {
    // Whether it applied before it threw is unknown: the answer says it
    // failed, and the error goes on as any other.
    await appendAuditEvent(
      env,
      entry("admin.brain.action.answered", {
        ...askedOf(action),
        outcome: "failed",
      })
    );
    throw error;
  }
  await appendAuditEvent(
    env,
    entry("admin.brain.action.answered", { ...askedOf(action), outcome })
  );
  log.info("brain.action", { type: action.type, outcome });
  return answer({ outcome } satisfies BrainActionAnswer);
};

/**
 * Where the erasure of `userId` from the Brain stands, as core records it,
 * across its Brain areas: `brain` (what core holds of them for the
 * Brain: skill shares, gap answers), `brain_sources` (the new
 * Brain: pending until its call returned, which is only once their own
 * store was erased whole, files included) and `brain_shared` (what the new
 * Brain derived about them where others may read it). In the areas' own
 * states (`ErasureAreaState`): `skipped` if any was recorded skipped (no
 * step does today; the schema allows it), else `pending` while any is,
 * else `complete`; null when no erasure of them was asked for. With it,
 * when any area last changed: once `complete`, when the last of them
 * completed. The areas alone, for Grasp's staff asking whether a person
 * was erased: one statement, whoever is named, so a
 * person never erased reads as one who never existed.
 */
const brainErasureStateOf = async (
  env: Env,
  userId: string
): Promise<{ state: ErasureAreaState; at: Date } | null> => {
  const areas = await drizzle(env.DB)
    .select({
      state: personErasureAreas.state,
      at: personErasureAreas.updatedAt,
    })
    .from(personErasureAreas)
    .where(
      and(
        eq(personErasureAreas.userId, userId),
        inArray(personErasureAreas.area, [
          brainErasureAreas.core,
          brainErasureAreas.sources,
          brainErasureAreas.shared,
        ])
      )
    );
  const states = new Set(areas.map(({ state }) => state));
  if (states.size === 0) {
    return null;
  }
  const at = new Date(Math.max(...areas.map((area) => area.at.getTime())));
  if (states.has("skipped")) {
    return { state: "skipped", at };
  }
  return { state: states.has("pending") ? "pending" : "complete", at };
};

/**
 * A person's erasure as staff read it: core's own record of their erasure
 * across all three Brain areas (`brainErasureStateOf`). Their content lived
 * only in their own store, which a staff path never addresses (GRA-1762), and core marks its areas
 * complete only once the Brain's erasure of them returned, which is only
 * once their own store was erased whole, files included; the store's own
 * record of that, written first, keeps a restore of it from bringing
 * anything back. The shared ledger holds no entry of a person.
 *
 * - `not_erased` when core holds no erasure of them, alike whether they
 *   ever existed: one statement either way;
 * - `erasing` while any area is pending;
 * - `skipped` when core recorded any skipped: not done, not tried again;
 * - `erased` once all are complete, at the last completion.
 */
const personFound = async (
  env: Env,
  personId: string
): Promise<BrainErasureAnswer> => {
  const core = await brainErasureStateOf(env, personId);
  if (core === null) {
    return { state: "not_erased" };
  }
  switch (core.state) {
    case "pending": {
      return { state: "erasing" };
    }
    case "skipped": {
      return { state: "skipped" };
    }
    case "complete": {
      return { state: "erased", at: core.at.toISOString() };
    }
    default: {
      const unhandled: never = core.state;
      throw new Error(`No such erasure state (${typeof unhandled})`);
    }
  }
};

/** What staff named, looked up: a source in the shared store's ledger, a person as `personFound` says. */
const erasureFound = async (
  env: Env,
  lookup: BrainErasureLookup
): Promise<BrainErasureAnswer> =>
  lookup.kind === "source"
    ? await brainErasureForStaff(env, lookup.key)
    : await personFound(env, lookup.id);

/**
 * The admin's lookup of an erasure: 200 with whether the source or person
 * staff named was erased, once the request is signed, fresh and well
 * formed and the lookup is in the audit log; 401 or 403 otherwise;
 * anything but a `POST` a path core doesn't serve.
 */
export const brainErasureResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return notFound(requestId);
  }
  const asked = await adminSigned(request, env, {
    purpose: brainErasurePurpose,
    schema: brainErasureRequestSchema,
    maxBytes: brainErasureMaxBytes,
    maxSkewMs: brainReportMaxSkewMs,
  });
  if (typeof asked === "string") {
    return refused(asked, requestId);
  }
  const { lookup, staff } = asked;
  const lookedUp = async (outcome: BrainErasureAnswer["state"] | "failed") => {
    await appendAuditEvent(env, {
      actor: staffActor(staff.email),
      action: "admin.brain.erasure.looked_up",
      target: organization,
      requestId,
      detail: { kind: lookup.kind, outcome },
    });
  };
  let found: BrainErasureAnswer;
  try {
    found = brainErasureAnswerSchema.parse(await erasureFound(env, lookup));
  } catch (error) {
    await lookedUp("failed");
    throw error;
  }
  // On record before it is answered; a log that can't take it answers an
  // error, and nothing of what was found.
  await lookedUp(found.state);
  return answer(found);
};
