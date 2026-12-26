/**
 * Provisioning that heals itself: every five minutes the deployer's cron
 * (src/index.ts) looks at each client still being provisioned and, when
 * it isn't getting anywhere, resumes it as the system, backing off, so
 * staff never have to click to get a client through something passing.
 * It owns every state a client being provisioned can be in: none is left
 * for nobody to move on or end.
 *
 * A client isn't getting anywhere when nothing keeps it from starting
 * and it has no operation, when its operation's attempt ended or is gone
 * before it was done, when its attempt still runs but nothing of its
 * operation changed for `staleAfterMs` (the attempt is ended, and it's
 * resumed), or when its operation stopped. Why it stopped
 * (`failureKind`, src/failure-kind.ts) decides what happens:
 *
 * - something passing (`passes`: the platform's, or transient): resumed, after 0, 5, 15 and 60 minutes,
 *   then every 4 hours; once it hasn't been set up `attentionAfterMs`
 *   since staff last acted on it, it needs a person's look too, and is
 *   still resumed;
 * - the release (`release`): resumed once another release is promoted
 *   to its channel, as resuming takes its target; until then it needs a
 *   person;
 * - anything a person must look at first (`person`): nothing is resumed,
 *   and it needs a person.
 *
 * One that hasn't started for what keeps it (`notStartedOf`: no
 * destination, no release, or a release that can't start it closed, or
 * at all: `targetRefusalOf`) is listed on Platform as a need, and starts
 * by itself once that's fixed: nothing is claimed or recorded for it
 * meanwhile.
 *
 * Needing a person is recorded once an episode, as the audit event
 * `provision.needs_attention` (src/hosting/attention.ts), in one
 * conditional statement; Setup's "What needs a look" and the Platform
 * grid show it, with Retry now. An episode starts when a staff member
 * last added, placed, started or resumed the client (Retry now among
 * them), which clears it. Resuming is what staff do
 * (`placeAndProvision`): it claims the client in one conditional write,
 * so two runs at once start one attempt, and every step of the operation
 * finds what an earlier one did. How many times it resumed, and when, is
 * read from its own audit events (`provision.auto_resume`): no state of
 * its own to drift.
 */
import { log } from "@grasp-os/shared/log";
import { and, eq, sql } from "drizzle-orm";

import { alertStatements } from "../alerts/alert.ts";
import { switchedOn } from "../alerts/channels.ts";
import { adminDatabase, audit } from "../db/act.ts";
import type { Actor, AdminDatabase } from "../db/act.ts";
import { clientProvisions, clients } from "../db/schema.ts";
import { errorCode } from "../deploy/errors.ts";
import { isManifestRefusal } from "../deploy/release.ts";
import { failureKind, passes } from "../failure-kind.ts";
import { ProvisionError } from "../provision/errors.ts";
import { getProvisioning } from "../provision/queries.ts";
import { targetReleaseOf } from "../rollout/targets.ts";
import { currentRun, hasEnded, stillHolds } from "../runners.ts";
import {
  autoResumeAction,
  episodeOf,
  markNeedsAttention,
  stillProvisioning,
} from "./attention.ts";
import type { Episode } from "./attention.ts";
import { InventoryError } from "./inventory.ts";
import {
  ProvisionOperationError,
  provisionOf,
  stepReached,
} from "./operation/state.ts";
import { clientHostingOf } from "./organization.ts";
import { PlacementError, placeAndProvision } from "./placement.ts";

const minute = 60 * 1000;

/**
 * How long after its last automatic resume a client is resumed again, by
 * how many it had: at once the first time, then longer, then every 4
 * hours for as long as it keeps stopping.
 */
export const resumeDelaysMs = [
  0,
  5 * minute,
  15 * minute,
  60 * minute,
  240 * minute,
];

/**
 * How long a client may go without being set up, since staff last acted
 * on it, before a person is asked to look, once: setting it up takes a
 * few minutes, and in half an hour it's resumed three times. An attempt
 * found stuck (`staleAfterMs`) is past it already: a person hears at once.
 */
export const attentionAfterMs = 30 * minute;

/**
 * How long an operation may go unchanged while its attempt still runs,
 * waits or is paused before it counts as stuck: past the longest a run
 * that's going goes without recording anything, a try's 14-minute step
 * and the wait before the next try, five minutes at most
 * (src/workflow-steps.ts, `deployStepConfig`).
 */
export const staleAfterMs = 30 * minute;

/** What a resume after ending a stuck attempt is audited after. */
const staleCode = "run_stale";

/** Whether `episode`'s next automatic resume is due at `now`. */
const isDue = ({ attempts, lastAttemptAt }: Episode, now: Date): boolean => {
  if (lastAttemptAt === null) {
    return true;
  }
  const delay =
    resumeDelaysMs[Math.min(attempts, resumeDelaysMs.length - 1)] ?? 0;
  return now.getTime() - lastAttemptAt.getTime() >= delay;
};

/**
 * Whether client `clientId`'s target (src/rollout/desired.ts) is another
 * release than its operation's: a release promoted since, that resuming
 * would take.
 */
const targetMoved = async (
  db: AdminDatabase,
  clientId: string
): Promise<boolean> => {
  const operation = await provisionOf(db, clientId);
  const target = await targetReleaseOf(db, clientId);
  return (
    operation !== undefined &&
    target?.releaseId !== undefined &&
    target.releaseId !== null &&
    target.releaseId !== operation.releaseId
  );
};

/**
 * Resumes client `clientId`'s provisioning as `actor`, as staff resume it
 * from Setup: where it is placed or in its stage's destination, on the
 * release it should run (src/rollout/desired.ts).
 * Returns the attempt's id;
 * refused as `placeAndProvision` refuses, `already_running` while an
 * attempt is still going.
 */
export const resumeProvisioning = async (
  env: Env,
  actor: Actor,
  clientId: string
): Promise<string> => await placeAndProvision(env, actor, { clientId });

/**
 * Refusals of a resume that mean another run has the client, or got there
 * first, so waiting for it is right; every other refusal (a release behind
 * a migration, a destination it can't use) lasts until a person acts.
 */
const competingCodes: ReadonlySet<string> = new Set([
  "already_running",
  "other_run_held",
  "runner_replaced",
  "operation_running",
]);

/** What the reconciler did with one client. */
export type Reconciled =
  /** Live, or its attempt is still going. */
  | "progressing"
  /** On its own premises, or not started for a reason Setup names (no destination, no release). */
  | "waiting"
  /** Resumed by the system. */
  | "resumed"
  /** Stopped for something passing, and its next resume isn't due yet. */
  | "backing_off"
  /** Stopped for something a person must look at, or a release no promotion replaced yet. */
  | "needs_staff"
  /** Resuming was refused: something else got there first. */
  | "refused";

/** What client `clientId`'s stop needs, a release cause becoming a retry once its target moved on. */
const causeOf = async (
  db: AdminDatabase,
  clientId: string,
  code: string | null
): Promise<"passes" | "release" | "person"> => {
  if (code === null || passes(code)) {
    return "passes";
  }
  if (failureKind(code) === "person") {
    return "person";
  }
  return (await targetMoved(db, clientId)) ? "passes" : "release";
};

/**
 * Ends client `clientId`'s provisioning attempt when it still runs, waits
 * or is paused at `now` but its operation, running or failed and being
 * retried, hasn't changed for `staleAfterMs`: stuck where nothing moves
 * it. Each try of the attempt's step records its first step as it starts,
 * so one that's going changes its operation at least every 20 minutes.
 * Whether it ended one.
 */
const endedIfStale = async (
  env: Env,
  db: AdminDatabase,
  clientId: string,
  now: Date
): Promise<boolean> => {
  const operation = await provisionOf(db, clientId);
  if (
    operation === undefined ||
    operation.status === "done" ||
    now.getTime() - operation.updatedAt.getTime() < staleAfterMs
  ) {
    return false;
  }
  const run = await currentRun(env, clientId);
  // Its own run only: one staff started since has another id.
  if (
    run?.kind !== "provision_placed" ||
    run.runId !== operation.runId ||
    run.instance === null ||
    hasEnded(run.status)
  ) {
    return false;
  }
  try {
    await run.instance.terminate();
  } catch (error) {
    // Ended by itself in between: the next tick reads how.
    log.info("provision.attempt_ended", {
      clientId,
      error: errorCode(error),
    });
    return false;
  }
  // Recorded as what it was, for Setup and the next tick to read while
  // its resume waits: never over a run that took the client since.
  await db
    .update(clientProvisions)
    .set({
      status: "failed",
      error: staleCode,
      errorDetail: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(clientProvisions.id, operation.id),
        eq(clientProvisions.runId, run.runId),
        stillHolds({ clientId, runId: run.runId })
      )
    );
  log.warn("provision.attempt_stale", {
    clientId,
    run: run.runId,
    step: stepReached(operation.step),
  });
  return true;
};

/**
 * Resumes client `clientId`, stopped with `code` for something passing,
 * once its next resume is due at `now` in `episode`: refused for another
 * run, it waits; for something lasting, a person looks. Past its half
 * hour (`attentionAfterMs`), a person looks too, once, while it's still
 * resumed.
 */
const resumeIfDue = async (
  env: Env,
  db: AdminDatabase,
  clientId: string,
  { episode, code, now }: { episode: Episode; code: string | null; now: Date }
): Promise<Reconciled> => {
  // After a refusal that says more, which asks first. Never for a start
  // from nothing (no stop), which starts an episode of its own.
  const overdue = async (): Promise<void> => {
    if (
      code !== null &&
      now.getTime() - episode.startedAt.getTime() >= attentionAfterMs
    ) {
      await markNeedsAttention(db, clientId, episode, {
        reason: "stuck",
        code,
      });
    }
  };
  if (!isDue(episode, now)) {
    await overdue();
    return "backing_off";
  }
  let runId: string;
  try {
    runId = await resumeProvisioning(env, "system", clientId);
  } catch (error) {
    if (
      error instanceof ProvisionError ||
      error instanceof PlacementError ||
      error instanceof ProvisionOperationError ||
      error instanceof InventoryError ||
      isManifestRefusal(error)
    ) {
      log.info("provision.auto_resume_refused", { clientId, code: error.code });
      // Another run got there first, or something passing: wait for it.
      if (competingCodes.has(error.code)) {
        await overdue();
        return "refused";
      }
      // Something that won't pass by waiting: a person looks.
      await markNeedsAttention(db, clientId, episode, {
        reason: "needs_person",
        code: error.code,
      });
      return "needs_staff";
    }
    throw error;
  }
  await overdue();
  await audit(db, "system", {
    action: autoResumeAction,
    clientId,
    target: runId,
    detail: {
      attempt: episode.attempts + 1,
      ...(code === null ? {} : { after: code }),
    },
  });
  return "resumed";
};

/** Looks at client `clientId` once at `now`, and resumes it or tells staff as it needs. */
export const reconcileClient = async (
  env: Env,
  clientId: string,
  now = new Date()
): Promise<Reconciled> => {
  const db = adminDatabase(env.DB);
  const view = await getProvisioning(env, clientId);
  if (view === null || view.phase === "active") {
    return "progressing";
  }
  // On its own premises: Grasp's cloud never provisions it, so nothing is
  // resumed and nobody is told.
  const { hosting } = await clientHostingOf(db, clientId);
  if (hosting !== "grasp_cloud") {
    return "waiting";
  }
  const stale =
    (view.phase === "provisioning" || view.phase === "failed") &&
    (await endedIfStale(env, db, clientId, now));
  if (view.phase === "provisioning" && !stale) {
    return "progressing";
  }
  const episode = await episodeOf(db, clientId);
  // Nothing to resume until what keeps it is fixed, which Platform lists
  // as a need: started by itself once it is. Past its half hour, Discord
  // is told once (`alert`, src/alerts/alert.ts).
  if (view.phase === "placing" && view.notStarted !== null) {
    if (now.getTime() - episode.startedAt.getTime() >= attentionAfterMs) {
      // Only while it's still not started: never once it started since.
      await db.batch(
        alertStatements(
          db,
          {
            kind: "setup_needs_person",
            clientId,
            reason: "not_started",
            code: view.notStarted,
            since: episode.startedAt.getTime(),
          },
          {
            channels: await switchedOn(db),
            now,
            when: sql`${stillProvisioning(clientId)} AND NOT EXISTS (SELECT 1 FROM ${clientProvisions} WHERE ${clientProvisions.clientId} = ${clientId})`,
          }
        )
      );
    }
    return "waiting";
  }
  const code = stale ? staleCode : (view.stopped?.error ?? null);
  const cause = await causeOf(db, clientId, code);
  if (cause !== "passes") {
    await markNeedsAttention(
      db,
      clientId,
      episode,
      { reason: "needs_person", code },
      cause === "release" ? "release" : "needs_person"
    );
    return "needs_staff";
  }
  return await resumeIfDue(env, db, clientId, { episode, code, now });
};

/**
 * Looks at every client still being provisioned, at `now`
 * (`reconcileClient`), one at a time: what one of them throws is logged,
 * by its code, and the rest go on. Never throws: a list that can't be
 * read is logged, and the cron's next tick looks again, its alerts still
 * told (src/index.ts).
 */
export const reconcileProvisioning = async (
  env: Env,
  now = new Date()
): Promise<Record<string, Reconciled>> => {
  const db = adminDatabase(env.DB);
  let provisioning: { id: string }[];
  try {
    provisioning = await db
      .select({ id: clients.id })
      .from(clients)
      .where(eq(clients.status, "provisioning"));
  } catch (error) {
    log.error("provision.reconcile_failed", { error: errorCode(error) });
    return {};
  }
  const done: Record<string, Reconciled> = {};
  for (const { id } of provisioning) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one client at a time
      done[id] = await reconcileClient(env, id, now);
    } catch (error) {
      log.error("provision.reconcile_failed", {
        clientId: id,
        error: errorCode(error),
      });
    }
  }
  return done;
};
