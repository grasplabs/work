import type { AuditEntry } from "@grasp-os/shared/audit";
import { isExpectedError } from "@grasp-os/shared/errors";
import {
  triggerIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { coreStartKeyPrefix } from "@grasp-os/shared/workflow-resources";
import { maxFailedStarts } from "@grasp-os/shared/workflows";
import { and, asc, eq, isNotNull, isNull, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxedIfChanged } from "../audit-outbox.ts";
import {
  permissions,
  triggerResources,
  triggerSchedules,
  workflowResources,
  workflowStartReceipts,
} from "../db/core/schema.ts";
import { stopNoticed } from "../notifications.ts";
import { allowingPermissionSql } from "../permissions.ts";
import { nextOccurrence, startStatusSql } from "../trigger-resources.ts";
import {
  isStaleRefusal,
  refusedForNow,
  startWorkflow,
} from "../workflow-starts.ts";

// Starting the runs of independent schedule triggers (platform
// specification 15.1, 15.2; trigger-resources.ts) from core's clock
// (`startDueScheduleTriggers`): when the earliest schedule is next due,
// which each run tells the clock, and which writing a schedule wakes it
// for once written (trigger-resources.ts), and at least each hour, which
// catches a schedule whose wake never came. Each trigger keeps its next
// occurrence in `trigger_schedules`; a run starts first, then the next
// occurrence is written, only over the one read. Threat model, and how
// each is closed:
//
// - An occurrence starting its run twice: two clock runs at once, a lost
//   answer, a clock killed between the start and writing the next
//   occurrence. Each start is keyed by the concrete occurrence, the
//   instant in UTC, under the trigger alone (`startKeyOf`), whatever
//   version of the workflow is live by then, and
//   a start's receipt is one per trigger, person and key
//   (workflow-starts.ts): the same occurrence started again is the same
//   start, its run the same run, whatever became of it. A run cancelled
//   since stays cancelled.
// - A schedule acting on authority it lost. Each start is a trigger's
//   start as any other (workflow-starts.ts): the trigger live and
//   enabled, of the workflow's live version, its person still with a
//   role, and its own
//   `start` grant active, all read again in the statement that admits it.
//   A start refused for good is audited (`trigger.schedule.refused`) and
//   the schedule goes on from its next occurrence. Only the refusals named
//   in `refusedForGood` are taken as for good; anything else, an error
//   core doesn't know included, is tried again for the same occurrence,
//   so a new kind of failure never drops an occurrence silently.
// - A schedule that keeps failing, spinning. Each failed try of an
//   occurrence waits twice as long as the one before, up to an hour,
//   counted from the last failed try (`triedFrom`), so an occurrence long
//   overdue still waits. Refusals for good and failures in the workflow's own
//   terms (a full run limit, say) count toward stopping it: after
//   `maxFailedStarts` in a row it stops, keeping no next occurrence,
//   audited once (`trigger.schedule.stopped`), and its owner is told
//   (notifications.ts), until they enable it again (whether or not it was
//   disabled): a version published since doesn't start it again, as the
//   failures may not be the workflow's. Core's own failures (its
//   database away, a decision gone stale as it was admitted) never count:
//   an outage of core's stops no schedule, it only delays it.
// - A backlog after an outage. Occurrences missed while the clock didn't
//   run start one run, for the first of them (spec 15.2, `coalesce`), and
//   the schedule goes on from its next occurrence after now.
// - A time that never was, or was twice. A local time the spring change
//   skips starts nothing; one the autumn change repeats starts once, at
//   the first (earlier) instant (`nextOccurrence`). That holds for every
//   expression: a schedule fires once per local wall-clock time it names,
//   so in the repeated hour `*/30` fires at 2:00 and 2:30 once each (in
//   summer time), not four times, and `0 *` fires at 2:00 once.
// - A disabled or deleted trigger starting its old occurrences. Only a
//   live, enabled trigger is read as due; enabling it works out its next
//   occurrence again, from then, so what it missed
//   meanwhile starts nothing. Two clock runs trying one occurrence at once
//   can't count it failed once either has started it: a failure is
//   recorded only while no start of it was admitted (`unadmitted`), and
//   moving on after a start writes over the occurrence whatever its
//   counts (`sameOccurrence`). A start read before such a change and
//   admitted after it is fenced on the occurrence still being the
//   schedule's next (`stillNext`), so it starts nothing either.

/** Most due schedules one clock run starts; the rest start a minute later. */
const schedulesPerRun = 50;

const minuteMs = 60_000;

/**
 * The refusals of a start taken as for good: the schedule goes on from its
 * next occurrence. `start_denied` is a trigger whose person left or lost
 * their role, whose `start` grant was revoked, or whose workflow is gone;
 * `start_invalid` an input the version no longer takes; `paused` a workflow
 * paused (workflow-pause.ts), whose occurrences are skipped and never
 * counted toward stopping. A trigger disabled or deleted meanwhile
 * (`trigger_unavailable`) is read as due no more, so it is let be.
 */
const refusedForGood: ReadonlySet<string> = new Set([
  "workflow.start_denied",
  "workflow.start_invalid",
  "workflow.paused",
]);

/** The most times a failed try's wait doubles: 2^6 minutes, capped at an hour. */
const maxBackoffDoublings = 6;

/** A due schedule trigger, as it keeps its schedule. */
interface DueSchedule {
  triggerId: string;
  ownerId: string;
  nextAt: Date;
  failedStarts: number;
  attempts: number;
  /**
   * Its `start` still waits for an admin, asked for as it was created and
   * neither granted nor refused: its occurrences are skipped, untried.
   */
  awaitingStart: boolean;
  workflowId: string;
  cron: string;
  timeZone: string;
  input: string;
}

/** The start key of `schedule`'s occurrence at its `nextAt`. */
const startKeyOf = (schedule: DueSchedule): string =>
  `${coreStartKeyPrefix}schedule:${schedule.triggerId}:${schedule.nextAt.toISOString()}`;

/** The longest a failed try waits before the next, in minutes. */
const maxBackoffMinutes = 60;

/**
 * When a due schedule may be tried, as SQL: at once (0) when no try of its
 * occurrence has failed, and after `n` failed ones, 2^(n-1) minutes after
 * the last of them failed, up to an hour. From the last failure, never
 * from the occurrence: one long overdue (after an outage) still waits.
 */
const triedFrom = sql<number>`(CASE WHEN ${triggerSchedules.attempts} = 0 OR ${triggerSchedules.lastAttemptAt} IS NULL THEN 0 ELSE ${triggerSchedules.lastAttemptAt} + MIN(1 << MIN(${triggerSchedules.attempts} - 1, ${maxBackoffDoublings}), ${maxBackoffMinutes}) * ${minuteMs} END)`;

/** That `schedule` is still as it was read, as SQL. */
const asRead = (schedule: DueSchedule) =>
  and(
    eq(triggerSchedules.triggerId, schedule.triggerId),
    eq(triggerSchedules.nextAt, schedule.nextAt),
    eq(triggerSchedules.failedStarts, schedule.failedStarts),
    eq(triggerSchedules.attempts, schedule.attempts)
  );

/**
 * That no start of `schedule`'s occurrence was admitted, as SQL: another
 * clock run's try of the same occurrence may have started it while this
 * one's failed, and a started occurrence is never counted as failing.
 */
const unadmitted = (schedule: DueSchedule) =>
  sql`NOT EXISTS (SELECT 1 FROM ${workflowStartReceipts} WHERE ${workflowStartReceipts.invokerType} = 'trigger' AND ${workflowStartReceipts.invokerId} = ${schedule.triggerId} AND ${workflowStartReceipts.idempotencyKey} = ${startKeyOf(schedule)})`;

/**
 * That `schedule`'s occurrence is still the one due, whatever its counts,
 * as SQL: what moving on after its start writes over, so a failed try of
 * it recorded meanwhile can't keep it from moving on.
 */
const sameOccurrence = (schedule: DueSchedule) =>
  and(
    eq(triggerSchedules.triggerId, schedule.triggerId),
    eq(triggerSchedules.nextAt, schedule.nextAt)
  );

/** That `schedule`'s occurrence is still its trigger's next, as SQL. */
const stillNext = (schedule: DueSchedule) =>
  sql`EXISTS (SELECT 1 FROM ${triggerSchedules} WHERE ${triggerSchedules.triggerId} = ${schedule.triggerId} AND ${triggerSchedules.nextAt} = ${schedule.nextAt.getTime()})`;

const systemEntry = (
  schedule: DueSchedule,
  action: string,
  detail: AuditEntry["detail"]
): AuditEntry => ({
  actor: { type: "system" },
  action,
  target: { type: "trigger", id: schedule.triggerId },
  detail,
});

/**
 * What a failed start of an occurrence was: refused for good (with its
 * code), a failure in the workflow's own terms, or core's own.
 */
type Failure =
  | { kind: "refused"; code: string }
  | { kind: "failed" }
  | { kind: "core" };

/**
 * Records a failed start of `schedule`'s occurrence, only over the
 * schedule read, so one try counts once. Refused for good, audited, it
 * goes on from its next occurrence after `now`; otherwise the same
 * occurrence stays due, tried again later. Refusals and the workflow's
 * own failures count: at `maxFailedStarts` it stops, audited once, its
 * owner told. Core's own failures only back off, and a paused workflow's
 * occurrence is skipped without counting: pausing it never stops it.
 */
const recordFailure = async (
  env: Env,
  schedule: DueSchedule,
  now: Date,
  failure: Failure
): Promise<void> => {
  const counts =
    failure.kind === "failed" ||
    (failure.kind === "refused" && failure.code !== "workflow.paused");
  const failedStarts = counts
    ? schedule.failedStarts + 1
    : schedule.failedStarts;
  const stops = counts && failedStarts >= maxFailedStarts;
  let nextAt: Date | null = schedule.nextAt;
  let attempts = schedule.attempts + 1;
  let lastAttemptAt: Date | null = now;
  if (stops) {
    nextAt = null;
  } else if (failure.kind === "refused") {
    nextAt = nextOccurrence(schedule.cron, schedule.timeZone, now) ?? null;
    attempts = 0;
    lastAttemptAt = null;
  }
  const db = drizzle(env.DB);
  // Each entry only if the update changed: `changes()` reads the statement
  // just before, the update or an entry written only after it.
  await auditedBatch(env, db, [
    db
      .update(triggerSchedules)
      .set({ nextAt, failedStarts, attempts, lastAttemptAt })
      .where(and(asRead(schedule), unadmitted(schedule))),
    ...(failure.kind === "refused"
      ? [
          outboxedIfChanged(
            db,
            systemEntry(schedule, "trigger.schedule.refused", {
              scheduledAt: schedule.nextAt.toISOString(),
              code: failure.code,
            })
          ),
        ]
      : []),
    ...(stops
      ? [
          outboxedIfChanged(
            db,
            systemEntry(schedule, "trigger.schedule.stopped", {
              failedStarts,
            })
          ),
          stopNoticed(env, db, {
            triggerId: schedule.triggerId,
            workflowId: schedule.workflowId,
            personId: schedule.ownerId,
            recorded: sql`changes() > 0`,
          }),
        ]
      : []),
  ]);
};

/** What a start that threw was, by its error. */
const failureOf = (error: unknown): Failure | "gone" => {
  // What the workflow keeps couldn't be checked now: core's own failure,
  // backed off, never counted toward stopping.
  if (
    !isExpectedError(error) ||
    isStaleRefusal(error) ||
    refusedForNow(error)
  ) {
    return { kind: "core" };
  }
  if (error.code === "workflow.trigger_unavailable") {
    return "gone";
  }
  return refusedForGood.has(error.code)
    ? { kind: "refused", code: error.code }
    : { kind: "failed" };
};

/** Whether a start of `schedule`'s occurrence was admitted already. */
const admitted = async (env: Env, schedule: DueSchedule): Promise<boolean> => {
  const row = await drizzle(env.DB)
    .select({ id: workflowStartReceipts.id })
    .from(workflowStartReceipts)
    .where(
      and(
        eq(workflowStartReceipts.invokerType, "trigger"),
        eq(workflowStartReceipts.invokerId, schedule.triggerId),
        eq(workflowStartReceipts.idempotencyKey, startKeyOf(schedule))
      )
    )
    .get();
  return row !== undefined;
};

/**
 * Moves `schedule` on from its occurrence, which started: to its next
 * occurrence after `now`, every one missed up to now covered by the one
 * started, its counts cleared. Only over that occurrence, whatever its
 * counts (`sameOccurrence`).
 */
const movedOn = async (
  env: Env,
  schedule: DueSchedule,
  now: Date
): Promise<void> => {
  await drizzle(env.DB)
    .update(triggerSchedules)
    .set({
      nextAt: nextOccurrence(schedule.cron, schedule.timeZone, now) ?? null,
      failedStarts: 0,
      attempts: 0,
      lastAttemptAt: null,
    })
    .where(sameOccurrence(schedule));
};

/**
 * Moves `schedule` on from its occurrence, untried, while its trigger's
 * `start` waits for an admin: to its next occurrence after `now`, its
 * counts as they were, nothing audited. Waiting is no failure, and the
 * trigger's page says it waits, so no refusal is tried, counted toward
 * stopping, or logged for each occurrence. Only over the schedule read,
 * and only while the trigger still holds no active `start`: whether it
 * moved on. One that didn't is tried as any other: granted since, it
 * starts; moved on by another clock run, its start is refused without a
 * record (`stillNext`, `asRead`).
 */
const skipped = async (
  env: Env,
  schedule: DueSchedule,
  now: Date
): Promise<boolean> => {
  const moved = await drizzle(env.DB)
    .update(triggerSchedules)
    .set({
      nextAt: nextOccurrence(schedule.cron, schedule.timeZone, now) ?? null,
      attempts: 0,
      lastAttemptAt: null,
    })
    .where(
      and(
        asRead(schedule),
        sql`NOT EXISTS (SELECT 1 FROM ${permissions} WHERE ${allowingPermissionSql(
          {
            type: "trigger",
            triggerId: triggerIdSchema.parse(schedule.triggerId),
          },
          {
            type: "workflow",
            workflowId: workflowResourceIdSchema.parse(schedule.workflowId),
          },
          "start"
        )})`
      )
    )
    .returning({ triggerId: triggerSchedules.triggerId });
  return moved.length > 0;
};

/**
 * One clock run's turn at `schedule`'s due occurrence, as a small state
 * machine, so whatever stopped an earlier turn (core dying anywhere) and
 * whatever changed since (a grant revoked, the trigger disabled, a
 * version published, the run limit full), it ends in one of three places:
 *
 * 1. Started already (a start of it was admitted, by an earlier turn
 *    that stopped before moving on, or another turn at once): it moves on,
 *    and nothing else is asked. Its run's start, admitted under the
 *    authority it had then, is sent to the engine by the start repair
 *    (resource-runs.ts) if it wasn't; no grant, capacity or permission
 *    read now holds a started occurrence back.
 * 2. Not started: while the trigger's `start` waits for an admin, read
 *    again as it moves on, it is skipped, untried (`skipped`). Otherwise a start is tried, admitted
 *    only while the occurrence is still the schedule's next (`stillNext`)
 *    and, being keyed by the occurrence, once. Admitted, it moves on.
 * 3. The try failed: recorded only while no start of it was admitted
 *    (`unadmitted`); one admitted meanwhile moves on instead.
 */
const startScheduled = async (
  env: Env,
  schedule: DueSchedule,
  now: Date
): Promise<void> => {
  if (await admitted(env, schedule)) {
    await movedOn(env, schedule, now);
    return;
  }
  // Granted since it was read: tried as any other.
  if (schedule.awaitingStart && (await skipped(env, schedule, now))) {
    return;
  }
  try {
    await startWorkflow(
      env,
      { type: "trigger", triggerId: schedule.triggerId },
      schedule.workflowId,
      {
        args: z.json().parse(JSON.parse(schedule.input)),
        key: startKeyOf(schedule),
      },
      // Admitted only while this occurrence is still the schedule's next:
      // disabled and enabled again since it was read, the schedule was
      // worked out again, and this one starts nothing.
      stillNext(schedule),
      { scheduledAt: schedule.nextAt.toISOString() }
    );
  } catch (error) {
    if (await admitted(env, schedule)) {
      // Another turn started it meanwhile: started, so it moves on.
      await movedOn(env, schedule, now);
      return;
    }
    const failure = failureOf(error);
    if (failure === "gone") {
      // Disabled or deleted since it was read: it is read as due no more,
      // so nothing is left to try.
      log.info("trigger.schedule.gone", { trigger: schedule.triggerId });
      return;
    }
    if (failure.kind !== "refused") {
      log.error("trigger.schedule.failed", {
        trigger: schedule.triggerId,
        kind: failure.kind,
        ...errorFields(error),
      });
    }
    await recordFailure(env, schedule, now, failure);
    return;
  }
  await movedOn(env, schedule, now);
};

/**
 * The schedules a clock run reads, as SQL: of live, enabled schedule
 * triggers whose workflow has a live version, with an occurrence and what
 * starting it needs. Their occurrences are the ones it starts.
 */
const startable = and(
  eq(triggerResources.kind, "schedule"),
  eq(triggerResources.enabled, true),
  isNull(triggerResources.deletedAt),
  isNotNull(triggerResources.scheduleCron),
  isNotNull(triggerResources.scheduleTimeZone),
  isNotNull(triggerResources.scheduleInput),
  isNotNull(workflowResources.currentVersion),
  isNotNull(triggerSchedules.nextAt)
);

/**
 * When the clock should next run `startDueScheduleTriggers`, after a run
 * at `now`: when the earliest startable schedule is next due, its
 * occurrence or, after a failed try, the time it may be tried again; a
 * minute on while any is due still (more than one run starts, or one
 * whose start keeps failing as core's own); undefined with none, which
 * leaves the clock's hourly run.
 */
const nextDue = async (env: Env, now: Date): Promise<Date | undefined> => {
  const row = await drizzle(env.DB)
    .select({
      at: sql<
        number | null
      >`MIN(MAX(${triggerSchedules.nextAt}, ${triedFrom}))`,
    })
    .from(triggerSchedules)
    .innerJoin(
      triggerResources,
      eq(triggerResources.id, triggerSchedules.triggerId)
    )
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, triggerResources.workflowResourceId)
    )
    .where(startable)
    .get();
  const at = row?.at ?? null;
  if (at === null) {
    return undefined;
  }
  return new Date(at > now.getTime() ? at : now.getTime() + minuteMs);
};

/**
 * Starts the runs of the schedule triggers due by `now`, oldest first, of
 * live, enabled triggers, each on its workflow's live version, and says
 * when the clock should run it next (`nextDue`).
 */
export const startDueScheduleTriggers = async (
  env: Env,
  now = new Date()
): Promise<Date | undefined> => {
  const due = await drizzle(env.DB)
    .select({
      triggerId: triggerSchedules.triggerId,
      ownerId: triggerResources.ownerId,
      nextAt: triggerSchedules.nextAt,
      failedStarts: triggerSchedules.failedStarts,
      attempts: triggerSchedules.attempts,
      awaitingStart: sql`${startStatusSql} = 'requested'`.mapWith(Boolean),
      workflowId: workflowResources.id,
      cron: triggerResources.scheduleCron,
      timeZone: triggerResources.scheduleTimeZone,
      input: triggerResources.scheduleInput,
    })
    .from(triggerSchedules)
    .innerJoin(
      triggerResources,
      eq(triggerResources.id, triggerSchedules.triggerId)
    )
    .innerJoin(
      workflowResources,
      eq(workflowResources.id, triggerResources.workflowResourceId)
    )
    .where(
      and(
        startable,
        lte(triggerSchedules.nextAt, now),
        lte(triedFrom, now.getTime())
      )
    )
    .orderBy(asc(triggerSchedules.nextAt))
    .limit(schedulesPerRun);
  await Promise.all(
    // Each null is `startable`'s to leave out; the checks tell the types.
    due.flatMap(({ nextAt, cron, timeZone, input, ...schedule }) =>
      nextAt === null || cron === null || timeZone === null || input === null
        ? []
        : [
            startScheduled(
              env,
              { ...schedule, nextAt, cron, timeZone, input },
              now
            ),
          ]
    )
  );
  return await nextDue(env, now);
};
