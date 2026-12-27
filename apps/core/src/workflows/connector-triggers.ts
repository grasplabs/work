import type { EventListener } from "@grasp-os/shared/connector-events";
import { eventListenerSchema } from "@grasp-os/shared/connector-events";
import { isExpectedError } from "@grasp-os/shared/errors";
import { triggerIdSchema } from "@grasp-os/shared/ids";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { coreStartKeyPrefix } from "@grasp-os/shared/workflow-resources";
import {
  inputMappingSchema,
  mappedInput,
} from "@grasp-os/shared/workflow-triggers";
import type { ArrivalRefusal } from "@grasp-os/shared/workflow-triggers";
import type { ConnectorEvent } from "@grasp-os/shared/workflows";
import { and, asc, eq, gt, isNull, lte, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  drainSoon,
  outboxedIfChanged,
  outboxedWhere,
} from "../audit/outbox.ts";
import { activeMember } from "../auth/membership-sql.ts";
import type { Swept } from "../clock/cleanup.ts";
import {
  connectorTriggerHolds,
  permissions,
  triggerHourSlots,
  triggerResources,
  workflowStartReceipts,
  workflowResourceLifecycles,
} from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import { allowingPermissionSql } from "../permissions/permissions.ts";
import {
  connectorApprovalsReady,
  startsPublished,
} from "../trigger-resources.ts";
import {
  isStaleRefusal,
  refusedForNow,
  startWorkflow,
} from "../workflow-starts.ts";
import type { TriggerCause } from "../workflow-starts.ts";
import { rowsPerAlarm } from "./clock-batch.ts";
import type { StampedRun } from "./mail-stamps.ts";
import { admitInLineage } from "./quotas.ts";
import { runOf } from "./resource-runs.ts";
import { triggeredRunsPerHour } from "./runs.ts";
import type { StartFiles } from "./start-files.ts";

// Starting independent workflows from the events connections report
// (platform specification 15.1, "Connect verified event"; trigger-
// resources.ts), as core takes them from connect (connector-events.ts,
// `pumpConnectorEvents`). Threat model, and how each is closed:
//
// - An event starting a trigger's run twice: a delivery tried again after
//   another start failed, a lost acknowledgement. Each start is keyed by
//   the trigger and a hash of the connection and the source's ID of the
//   event (`startKeyOf`), and a start's receipt is one per trigger, person
//   and key (workflow-starts.ts): the same event delivered again is the
//   same start, its run the same run, a cancelled one too.
// - An event reaching a trigger that didn't ask for it. Only live,
//   enabled connector triggers that name the event's
//   connection, type and part of it (a mailbox, a drive, or none for the
//   account's own) take it; on a personal connection, only those acting
//   for its owner, as connect lets only its owner's calls use it.
// - A trigger hearing a connection it may not. It hears only with an
//   active grant of its own of the event's read action on exactly that
//   connection and part (`allowingPermissionSql`, as an App's calls are
//   checked), which only an admin gives (permissions/permissions.ts); connect
//   listens only where such a grant is (`triggerListeners`), for that action,
//   and only where it is the type's own (connect's events/event-listening.ts).
//   The grant is read again in the statement that admits the start, so one
//   revoked meanwhile starts nothing. A revoked or disconnected connection
//   reports nothing.
// - A trigger acting on authority it lost. Each delivery is a start as any
//   trigger's: the trigger live and enabled, of the workflow's live
//   version, its person still with a role, and its own `start` grant active, read again
//   as the start is admitted.
// - Code in a mapping. The input is built from JSON Pointers into the
//   event (RFC 6901) and literal defaults (`mappedInput`): nothing is
//   evaluated, and a pointer that finds nothing leaves its default. The
//   input is then checked against the live version's schema as any
//   start's is; one it doesn't take is refused for good.
// - A workflow starting itself without end: its own mail reaching a
//   mailbox its trigger watches, or two workflows mailing each other. A
//   workflow's mail is stamped (mail-stamps.ts, `resource_run_mail_calls`),
//   and a stamped event's run joins the stamping run's lineage, one level
//   deeper, admitted
//   against its nesting and descendant limits (quotas.ts, `admitInLineage`),
//   so the lineage's limits end the loop (`workflow.lineage_limit`,
//   refused for good). Its work is charged to its workflow's own account
//   in that lineage (quotas.ts, `triggeredAccountClaimed`), so a busy
//   workflow's runs never use up the stamping run's allowances. A stamped
//   event of a run no longer kept is refused for good, audited
//   (`lineage.unjoinable`), never started as a new root. Besides, a
//   trigger starts at most `triggeredRunsPerHour` runs an hour, counted as
//   each is admitted; past that the event waits in connect's outbox and is
//   delivered again later, and one held back longer than `maxHeldMs` is
//   dropped for the trigger, audited (`workflow.event.dropped`), so the
//   backlog can't grow without end. The residual case, as for email
//   triggers: mail through a connector that puts no stamp on it (one not
//   native, such as one made from a URL) is anyone's mail, a root, so a workflow
//   mailing its own watched mailbox that way goes on at up to the hourly
//   limit; the drop bounds only the backlog.
// - An event a trigger settled taken as new, or one held past its day
//   started after all. Each trigger's turn at an event is a small state
//   machine (`startOnce`): started already (a receipt under
//   its key): settled, nothing asked again; settled for it already (a
//   tombstone: dropped or refused): nothing; held past `maxHeldMs`:
//   dropped, checked before any try; else tried. A drop or a refusal for
//   good leaves a tombstone. Redelivery for another trigger's sake
//   starts and audits nothing more. Holds and tombstones of events that
//   stopped coming (a trigger disabled or its grant revoked, connect
//   giving up) are swept by the clock past `holdsKeptMs`.
// - A held event lost silently. Permanent refusals (lost authority,
//   invalid input, full lineage or a pause) settle the event for this
//   trigger with a refusal audit (`workflow.event.refused`). A refusal
//   that may pass (an approval withdrawn, its person at the limit on
//   unfinished runs) holds the event and is tried again until the hold
//   expires, measured from the first try that held it, never a sender's
//   timestamp. An expired hold is audited as a drop, naming the last such
//   refusal, or the hourly limit when there was none. Of the refused
//   starts of one event held so, only the first is audited. Core's own
//   failures, a check it can't make now (`refusedForNow`) included, hold
//   nothing: the event is tried again for as long as it is delivered.
// - Refusals flooding the audit log, or events all taking the hour's
//   last place. Before trying a start, an event takes a place in the
//   trigger's hourly room (`turnOf`, `trigger_hour_slots`) in one conditional
//   insert: at most `triggeredRunsPerHour` an hour, however many arrive
//   together. During a pause, a new delivery beyond capacity gets only
//   a tombstone: auditing each would let fresh traffic flood the log.
//   A previous hold still earns one refusal audit, or a drop audit if
//   expired, even when the hour is full. Places taken during a pause
//   still count after resume until they age out of the hourly limit.
//   Other events without a place are held back, audited by nothing, and
//   dropped after a day, audited once. A place counts only within its
//   hour: delivered again within it, an event takes no other; after it,
//   it takes a place anew under the limit, so retries never run past it.
//
// Email triggers' messages (inbound-email.ts) and webhook triggers'
// events (source-events.ts) go through the same steps (`startOnce`, each
// trigger a `Taker`), each message or event an event of its own.

/** A trigger that takes an event or a message, as it keeps its configuration. */
export interface Taker {
  id: string;
  /**
   * The person its starts act for (`principal_binding`): its receipts'
   * principal.
   */
  principal: string;
  workflowId: string;
  inputMapping: string | null;
}

/** The refusals of a trigger's start taken as for good. */
export const refusedForGood: ReadonlySet<string> = new Set([
  "workflow.start_denied",
  "workflow.start_invalid",
  "workflow.lineage_limit",
  "workflow.paused",
  // An input holding files where nothing hands the run any, or more than a
  // start hands it: the same input is refused so again.
  "file.start_files",
  // A message's attachments past the workflow's run-file bytes: dropped,
  // audited, rather than failing every delivery until its sender gives up
  // unheard. Anyone may mail a trigger, so its runs' files can fill the
  // workflow's room; the hourly limit bounds how fast.
  "file.workflow_quota",
]);

/** What a refusal's `code` tells whoever may see the trigger (`arrivalRefusals`). */
const refusalReasons: Readonly<Record<string, ArrivalRefusal>> = {
  auto_submitted: "automatic",
  own_inbox: "own_inbox",
  "workflow.lineage_limit": "loop",
  "lineage.unjoinable": "loop",
  "workflow.paused": "paused",
  "workflow.start_invalid": "input",
  "file.start_files": "attachments",
  "workflow.start_denied": "not_allowed",
  "permission.revoked": "not_allowed",
  "file.workflow_quota": "attachments",
};

const hourMs = 60 * 60 * 1000;

/** How long an event a trigger holds back waits before it is dropped. */
export const maxHeldMs = 24 * 60 * 60 * 1000;

/** What a connector trigger's start key starts with: then its ID, `:` and the event's key. */
const connectorKeyPrefix = `${coreStartKeyPrefix}connector:`;

/** That trigger `id` may hear `event`, as SQL on `permissions`. */
const hearsSql = (id: string, event: ConnectorEvent): SQL =>
  sql`EXISTS (SELECT 1 FROM ${permissions} WHERE ${allowingPermissionSql(
    { type: "trigger", triggerId: triggerIdSchema.parse(id) },
    {
      type: "connection",
      connectionId: event.connection,
      ...(event.resource === undefined ? {} : { resource: event.resource }),
    },
    event.action
  )} AND ${
    event.resource === undefined
      ? isNull(permissions.resource)
      : eq(permissions.resource, event.resource)
  })`;

/**
 * One event (or message) for one trigger: what it is, what its start
 * takes, and how its refusals are audited and its failures logged.
 */
export interface Arrival {
  /** The key of the event for the trigger: its holds and tombstones are by it. */
  same: string;
  /** The start's idempotency key. */
  key: string;
  /** What a stamped event's place in its lineage is admitted once by. */
  admission: string;
  input: Json;
  /** The run whose own mail it is, if any. */
  stamped: StampedRun | undefined;
  /** What admitting its start requires besides room (a grant to hear). */
  also?: SQL;
  /** The files its start may hand its run: a message's attachments. */
  files?: StartFiles;
  /** Noted with its start. */
  noted: Readonly<Record<string, string>>;
  /**
   * The audit actions of a refusal and a drop, and the detail of both. An
   * arrival `answered` is never held back, so never dropped: it has none.
   */
  audited: {
    refused: string;
    dropped?: string;
    detail: Readonly<Record<string, string | number>>;
  };
  /** What its log lines say of it. */
  logged: Readonly<Record<string, string>>;
  /** Refused for good, as this, without a try (mail that may loop). */
  refusedAs?: string;
  /**
   * Its sender is answered at once and tries again on its own (a webhook
   * trigger's delivery): without a place in the hour's room it is told to
   * try again, holding nothing back; and when what `also` requires no
   * longer holds as it is admitted, it is told so (`stale`), settling
   * nothing, so the same arrival sent again as `also` now requires starts.
   */
  answered?: true;
}

/**
 * What became of one trigger's turn at an event: `stale` only for an
 * arrival `answered`, whose `also` no longer held as it was admitted.
 */
export type Outcome = "started" | "gone" | "retry" | "unavailable" | "stale";

/** Where `taker`'s row for the event of key `same` is, as SQL. */
const holdOf = (taker: Taker, same: string) =>
  and(
    eq(connectorTriggerHolds.triggerId, taker.id),
    eq(connectorTriggerHolds.eventKey, same)
  );

/** `taker`'s receipt of the start under `key`, as SQL. */
const receiptOf = (taker: Taker, key: string) =>
  and(
    eq(workflowStartReceipts.invokerType, "trigger"),
    eq(workflowStartReceipts.invokerId, taker.id),
    eq(workflowStartReceipts.principalId, taker.principal),
    eq(workflowStartReceipts.idempotencyKey, key)
  );

/** A receipt and a terminal disposition exclude each other in both writes. */
const unsettled = (taker: Taker, same: string) =>
  sql`NOT EXISTS (SELECT 1 FROM ${connectorTriggerHolds}
    WHERE ${holdOf(taker, same)} AND ${connectorTriggerHolds.settled} IS NOT NULL)`;

const settlement = (
  db: ReturnType<typeof drizzle>,
  taker: Taker,
  arrival: Arrival,
  settled: "dropped" | "refused",
  settledReason: ArrivalRefusal | null,
  condition: SQL
) => {
  const at = new Date();
  return insertWhere(
    db,
    connectorTriggerHolds,
    {
      triggerId: taker.id,
      eventKey: arrival.same,
      heldSince: at,
      heldFor: null,
      settled,
      settledReason,
      settledAt: at,
    },
    sql`NOT EXISTS (SELECT 1 FROM ${workflowStartReceipts}
    WHERE ${receiptOf(taker, arrival.key)}) AND ${condition}`
  ).onConflictDoUpdate({
    target: [connectorTriggerHolds.triggerId, connectorTriggerHolds.eventKey],
    set: { settled, settledReason, settledAt: at },
    setWhere: isNull(connectorTriggerHolds.settled),
  });
};

/** Where `taker`'s turn at the event of key `same` stands. */
interface Turn {
  /** Started already: a receipt under its key. */
  admitted: boolean;
  /** Its hold or tombstone, if any. */
  state:
    | { heldSince: Date; heldFor: string | null; settled: string | null }
    | undefined;
  /** Whether it has a place in the trigger's hourly room now. */
  placed: boolean;
}

/**
 * Where `taker`'s turn at the event of key `same`, its start keyed `key`,
 * stands, in one batch, one query of the invocation's: takes a place in
 * the trigger's hourly room for it, if it has none in the last hour, then
 * reads its receipt, its hold and its place. The place is taken in one
 * conditional insert, only while fewer than `triggeredRunsPerHour` were
 * taken in the last hour, so of events arriving at once no more than the
 * room take one, and only while the event is neither started (a receipt)
 * nor settled (a tombstone) nor held past `maxHeldMs`: what would end its
 * turn before any try takes no place. A place counts only within its hour:
 * an event delivered again after its place left the hour takes a new one,
 * under the same limit, never alongside a full hour. A pause settles new
 * arrivals without a place by tombstone alone. Held arrivals are audited
 * once, with expired holds left for the usual drop in `startOnce`.
 */
const turnOf = async (
  env: Env,
  taker: Taker,
  arrival: Arrival
): Promise<Turn> => {
  const { same, key } = arrival;
  const db = drizzle(env.DB);
  const now = Date.now();
  const hourStart = new Date(now - hourMs);
  const place = and(
    eq(triggerHourSlots.triggerId, taker.id),
    eq(triggerHourSlots.eventKey, same),
    gt(triggerHourSlots.takenAt, hourStart)
  );
  const eligible = sql`NOT EXISTS (SELECT 1 FROM ${connectorTriggerHolds}
      WHERE ${holdOf(taker, same)}
        AND (${connectorTriggerHolds.settled} IS NOT NULL
          OR ${connectorTriggerHolds.heldSince} <= ${now - maxHeldMs}))`;
  // Read the hold before the upsert so a capacity hold earns one audit
  // even without a slot. Fresh traffic beyond the limit earns none.
  const paused = sql`EXISTS (
    SELECT 1 FROM ${workflowResourceLifecycles}
    WHERE ${workflowResourceLifecycles.workflowResourceId} = ${taker.workflowId}
      AND ${workflowResourceLifecycles.pausedAt} IS NOT NULL)
    AND ${arrival.also ?? sql`1`}
    AND ${eligible}`;
  const [, receipts, audited, , holds, places] = await db.batch([
    insertWhere(
      db,
      triggerHourSlots,
      { triggerId: taker.id, eventKey: same, takenAt: new Date(now) },
      sql`(SELECT COUNT(*) FROM ${triggerHourSlots}
            WHERE ${triggerHourSlots.triggerId} = ${taker.id}
              AND ${triggerHourSlots.takenAt} > ${hourStart.getTime()}) < ${triggeredRunsPerHour}
            AND NOT EXISTS (SELECT 1 FROM ${workflowStartReceipts}
              WHERE ${receiptOf(taker, key)})
            AND ${eligible}`
    ).onConflictDoUpdate({
      target: [triggerHourSlots.triggerId, triggerHourSlots.eventKey],
      set: { takenAt: new Date(now) },
      // Only a place that left the hour is taken anew.
      setWhere: lte(triggerHourSlots.takenAt, hourStart),
    }),
    db
      .select({ id: workflowStartReceipts.id })
      .from(workflowStartReceipts)
      .where(receiptOf(taker, key))
      .limit(1),
    outboxedWhere(
      db,
      {
        actor: { type: "system" },
        action: arrival.audited.refused,
        target: { type: "trigger", id: taker.id },
        detail: { ...arrival.audited.detail, code: "workflow.paused" },
      },
      sql`${paused} AND NOT EXISTS (SELECT 1 FROM ${workflowStartReceipts}
        WHERE ${receiptOf(taker, key)})
        AND (EXISTS (SELECT 1 FROM ${triggerHourSlots} WHERE ${place})
          OR EXISTS (SELECT 1 FROM ${connectorTriggerHolds} WHERE ${holdOf(taker, same)}))`
    ),
    settlement(db, taker, arrival, "refused", "paused", paused),
    db
      .select({
        heldSince: connectorTriggerHolds.heldSince,
        heldFor: connectorTriggerHolds.heldFor,
        settled: connectorTriggerHolds.settled,
      })
      .from(connectorTriggerHolds)
      .where(holdOf(taker, same)),
    db
      .select({ takenAt: triggerHourSlots.takenAt })
      .from(triggerHourSlots)
      .where(place),
  ]);
  if (audited.meta.changes > 0) {
    drainSoon(env);
  }
  return {
    admitted: receipts.length > 0,
    state: holds[0],
    placed: places.length > 0,
  };
};

/**
 * No start receipt for this trigger and event, as SQL: a connector
 * trigger's event or an email trigger's message, whose start is keyed by
 * the trigger's kind and ID, then the event's key (`connectorKeyPrefix`,
 * email-addresses.ts `emailKeyPrefix`).
 */
const unstartedEvent = (key: SQL): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${workflowStartReceipts}
    WHERE ${workflowStartReceipts.invokerType} = 'trigger'
      AND ${workflowStartReceipts.invokerId} = ${triggerResources.id}
      AND ${workflowStartReceipts.principalId} = ${triggerResources.principalBinding}
      AND ${workflowStartReceipts.idempotencyKey} =
        ${coreStartKeyPrefix} || ${triggerResources.kind} || ':'
          || ${triggerResources.id} || ':' || ${key})`;

/** Part `path` of the event `connectorTakers` reads, as SQL. */
const part = (path: string): SQL => sql`json_extract(asked.value, ${path})`;

/** An event a minute's delivery starts triggers for, under its key. */
export interface HeardEvent {
  event: ConnectorEvent;
  /** A hash of its connection and source ID: its key for triggers. */
  same: string;
}

/**
 * For each of `heard`, the live, enabled connector triggers that take it
 * and may hear it, except those it started already or was settled for.
 * While a new version awaits connector review, skip fresh arrivals but
 * keep existing holds so `startOnce` can retry or audit their expiry.
 * One statement reads every trigger's grant to hear by the rule
 * `hearsSql` follows (active, the trigger's own, held everywhere rather
 * than in a chat, on its connection and part, listing the event's read
 * action). A filter only: each start reads its receipt
 * and tombstone again in the statement that takes its place (`turnOf`),
 * and is admitted only while it still hears (`also`). Leaving out the
 * started is what lets an event left over part-way (connector-events.ts,
 * its minute's share spent) go on the next minute where it stopped, its
 * started triggers costing nothing again. The events go in as one bound
 * parameter, so no number of them passes D1's limit on those.
 */
export const connectorTakers = async (
  env: Env,
  heard: readonly HeardEvent[]
): Promise<Taker[][]> => {
  if (heard.length === 0) {
    return [];
  }
  const asked = JSON.stringify(
    heard.map(({ event, same }) => [
      event.connection,
      event.type,
      event.resource ?? null,
      event.owner,
      same,
      event.action,
    ])
  );
  const rows = await drizzle(env.DB).all<{
    place: number;
    id: string;
    principal: string;
    workflowId: string;
    inputMapping: string | null;
  }>(
    sql`SELECT asked.key AS place, ${triggerResources.id} AS id,
        ${triggerResources.principalBinding} AS principal,
        ${triggerResources.workflowResourceId} AS workflowId,
        ${triggerResources.inputMapping} AS inputMapping
      FROM json_each(${asked}) AS asked
      JOIN ${triggerResources}
        ON ${triggerResources.kind} = 'connector'
          AND ${triggerResources.enabled} = 1
          AND ${triggerResources.deletedAt} IS NULL
          AND ${triggerResources.connectionId} = ${part("$[0]")}
          AND ${triggerResources.eventType} = ${part("$[1]")}
          AND ${triggerResources.connectionResource} IS ${part("$[2]")}
          AND (${part("$[3]")} IS NULL
            OR ${triggerResources.principalBinding} = ${part("$[3]")})
      LEFT JOIN ${connectorTriggerHolds}
        ON ${connectorTriggerHolds.triggerId} = ${triggerResources.id}
          AND ${connectorTriggerHolds.eventKey} = ${part("$[4]")}
      WHERE ${connectorTriggerHolds.settled} IS NULL
        AND ${startsPublished()}
        AND (${connectorTriggerHolds.triggerId} IS NOT NULL OR ${connectorApprovalsReady()})
        AND EXISTS (SELECT 1 FROM ${permissions}
          WHERE ${permissions.subjectType} = 'trigger'
            AND ${permissions.subjectId} = ${triggerResources.id}
            AND ${permissions.status} = 'active'
            AND ${permissions.objectType} = 'connection'
            AND ${permissions.objectId} = ${part("$[0]")}
            AND ${permissions.resource} IS ${part("$[2]")}
            AND ${permissions.chatId} IS NULL
            AND EXISTS (SELECT 1 FROM json_each(${permissions.actions})
              WHERE value = ${part("$[5]")}))
        AND ${unstartedEvent(part("$[4]"))}
      ORDER BY asked.key, ${triggerResources.id}`
  );
  const takers: Taker[][] = heard.map(() => []);
  for (const { place, ...taker } of rows) {
    takers[place]?.push(taker);
  }
  return takers;
};

/**
 * `arrival` held back for `taker` since its first such try, to be delivered
 * again: for the refusal `heldFor`, the last one kept, or at the trigger's
 * hourly limit without one. Whether it is dropped is decided before its
 * next try (`startOnce`).
 */
const heldBack = async (
  env: Env,
  taker: Taker,
  arrival: Arrival,
  heldFor?: string
): Promise<"retry"> => {
  const held = drizzle(env.DB).insert(connectorTriggerHolds).values({
    triggerId: taker.id,
    eventKey: arrival.same,
    heldSince: new Date(),
    heldFor,
  });
  await (heldFor === undefined
    ? held.onConflictDoNothing()
    : held.onConflictDoUpdate({
        target: [
          connectorTriggerHolds.triggerId,
          connectorTriggerHolds.eventKey,
        ],
        set: { heldFor },
        setWhere: isNull(connectorTriggerHolds.settled),
      }));
  return "retry";
};

/** The audit detail of dropping an event held since `heldSince` for `heldFor`. */
const dropOf = (heldSince: Date, heldFor: string | null) => ({
  reason: heldFor ?? "hourly_limit",
  heldSince: heldSince.toISOString(),
});

/**
 * Settles `arrival` for `taker` for good, as `settled`: a tombstone
 * (`connectorTriggerHolds`), so a delivery of it again starts nothing
 * here, and audited once, only by the write that settled it.
 */
const settle = async (
  env: Env,
  taker: Taker,
  arrival: Arrival,
  settled: "dropped" | "refused",
  detail: Readonly<Record<string, string | number>>
): Promise<"gone" | "stale"> => {
  const db = drizzle(env.DB);
  // Only an answered delivery can be signed again after rotation.
  const valid = arrival.answered === true ? arrival.also : undefined;
  const [written] = await auditedBatch(env, db, [
    settlement(
      db,
      taker,
      arrival,
      settled,
      settled === "refused"
        ? (refusalReasons[String(detail.code)] ?? null)
        : null,
      valid ?? sql`1`
    ),
    outboxedIfChanged(db, {
      actor: { type: "system" },
      action:
        settled === "dropped"
          ? (arrival.audited.dropped ?? arrival.audited.refused)
          : arrival.audited.refused,
      target: { type: "trigger", id: taker.id },
      detail: { ...arrival.audited.detail, ...detail },
    }),
  ]);
  if (valid !== undefined && written.meta.changes === 0) {
    const current = await db.get<{ valid: number }>(
      sql`SELECT ${valid} AS valid`
    );
    if (current.valid === 0) {
      return "stale";
    }
  }
  return "gone";
};

/** Whether trigger `taker` is disabled or deleted now, read live. */
const isGone = async (env: Env, taker: Taker): Promise<boolean> => {
  const live = await drizzle(env.DB)
    .select({ id: triggerResources.id })
    .from(triggerResources)
    .where(
      and(
        eq(triggerResources.id, taker.id),
        eq(triggerResources.enabled, true),
        isNull(triggerResources.deletedAt)
      )
    )
    .get();
  return live === undefined;
};

/**
 * What became of `taker`'s start of `arrival` that threw `error`: gone
 * (refused for good, audited, or held back too long, dropped, audited:
 * settled), unavailable (the trigger disabled or deleted meanwhile), or to
 * try again: core's own failure (`refusedForNow` too), a decision gone
 * stale (such as a version published as it was decided: tried again on the
 * new one), or a refusal that may pass, held back for it unless it is
 * `answered`.
 */
const refusalOf = async (
  env: Env,
  taker: Taker,
  arrival: Arrival,
  error: unknown
): Promise<Outcome> => {
  if (!isExpectedError(error)) {
    log.error("workflow.trigger_failed", {
      ...arrival.logged,
      ...errorFields(error),
    });
    return "retry";
  }
  if (
    error.code === "workflow.trigger_unavailable" ||
    (await isGone(env, taker))
  ) {
    return "unavailable";
  }
  let { code } = error;
  if (isStaleRefusal(error)) {
    // What the admitting statement required besides, its grant to hear,
    // revoked for good; or what it was decided on changed meanwhile, to be
    // decided again.
    const now = await drizzle(env.DB).get<{ hears: number; pending: number }>(
      sql`SELECT ${arrival.also ?? sql`1`} AS hears,
        ${unsettled(taker, arrival.same)} AS pending`
    );
    if (now.pending === 0) {
      return "gone";
    }
    if (now.hears === 1) {
      return "retry";
    }
    if (arrival.answered === true) {
      return "stale";
    }
    code = "permission.revoked";
  } else if (!refusedForGood.has(code)) {
    return arrival.answered === true || refusedForNow(error)
      ? "retry"
      : await heldBack(env, taker, arrival, code);
  }
  return await settle(env, taker, arrival, "refused", { code });
};

/**
 * The lineage a trigger's run of a stamped event or message joins: the
 * stamping independent run's, one level deeper, admitted once per `admission`
 * (the event or message and the trigger; quotas.ts, `admitInLineage`, which
 * throws `workflow.lineage_limit` past its limits); none for one no run
 * stamped; `unjoinable` for a run no longer kept.
 */
const causeOf = async (
  env: Env,
  admission: string,
  stamped: StampedRun | undefined
): Promise<TriggerCause | "unjoinable" | undefined> => {
  if (stamped === undefined) {
    return undefined;
  }
  const run = await runOf(env, stamped.runId);
  if (run === undefined) {
    return "unjoinable";
  }
  const place = await admitInLineage(
    env,
    { id: run.id, rootRunId: run.rootRunId, depth: run.depth },
    admission
  );
  return { runId: run.id, place };
};

/**
 * `taker`'s turn at `arrival`, a small state machine: started already (a
 * receipt under its key): settled, nothing asked again; settled for it
 * already (a tombstone: dropped or refused): gone; held past `maxHeldMs`:
 * dropped, checked before any try; paused: settled by `turnOf` with
 * the bounded audit described above; otherwise without an hourly place
 * (`turnOf`): held back, nothing audited; refused without a try
 * (`refusedAs`): settled; else tried, admitted only while `also` holds,
 * and held back when refused for what may pass, audited the first time.
 * Where its turn stands is read in one query (`turnOf`); a hold is
 * removed only where one was read.
 */
export const startOnce = async (
  env: Env,
  taker: Taker,
  arrival: Arrival
): Promise<Outcome> => {
  const { same, key } = arrival;
  const db = drizzle(env.DB);
  const { admitted, state, placed } = await turnOf(env, taker, arrival);
  /** Its hold removed once it started, if it had one; never a tombstone. */
  const unheld = async (): Promise<void> => {
    if (state !== undefined && state.settled === null) {
      await db
        .delete(connectorTriggerHolds)
        .where(and(holdOf(taker, same), isNull(connectorTriggerHolds.settled)));
    }
  };
  if (admitted) {
    await unheld();
    return "started";
  }
  if (state?.settled !== undefined && state.settled !== null) {
    return "gone";
  }
  if (
    state !== undefined &&
    Date.now() - state.heldSince.getTime() >= maxHeldMs
  ) {
    return await settle(
      env,
      taker,
      arrival,
      "dropped",
      dropOf(state.heldSince, state.heldFor)
    );
  }
  if (!placed) {
    log.warn("workflow.trigger_rate_limited", arrival.logged);
    return arrival.answered === true || state !== undefined
      ? "retry"
      : await heldBack(env, taker, arrival);
  }
  if (arrival.refusedAs !== undefined) {
    return await settle(env, taker, arrival, "refused", {
      code: arrival.refusedAs,
    });
  }
  try {
    const cause = await causeOf(env, arrival.admission, arrival.stamped);
    if (cause === "unjoinable") {
      // Never a new root: that is how a loop would go on.
      return await settle(env, taker, arrival, "refused", {
        code: "lineage.unjoinable",
        ...(arrival.stamped === undefined
          ? {}
          : { emittingRun: arrival.stamped.runId }),
      });
    }
    // The version live as it is admitted: a publish between its decision
    // and its admission refuses it as stale, and it is tried again on the
    // new one.
    await startWorkflow(
      env,
      {
        type: "trigger",
        triggerId: triggerIdSchema.parse(taker.id),
        pending: unsettled(taker, same),
        ...(cause === undefined ? {} : { cause }),
      },
      taker.workflowId,
      { args: arrival.input, key },
      {
        requires: arrival.also,
        noted: {
          ...arrival.noted,
          ...(cause === undefined ? {} : { emittingRun: cause.runId }),
        },
        files: arrival.files,
        refusalAudit: typeof state?.heldFor === "string" ? "held" : "start",
      }
    );
    await unheld();
    return "started";
  } catch (error) {
    return await refusalOf(env, taker, arrival, error);
  }
};

/**
 * Starts the run of connector trigger `taker` (`connectorTakers`) of
 * `event`, keyed by `same` (a hash of its connection and source ID), in
 * the lineage of the run whose mail it is (`stamped`), if any: what its
 * turn came to. Refusals follow the audit limits in `turnOf`. Retry when it may
 * go another time (at its hourly limit, refused for what may pass, a
 * failure of core's), so the event
 * is delivered again and starts only what didn't start.
 */
export const startConnectorTrigger = async (
  env: Env,
  taker: Taker,
  { event, same }: HeardEvent,
  stamped: StampedRun | undefined
): Promise<Outcome> => {
  const mapping = inputMappingSchema.parse(
    JSON.parse(taker.inputMapping ?? "{}")
  );
  return await startOnce(env, taker, {
    same,
    key: `${connectorKeyPrefix}${taker.id}:${same}`,
    admission: `connector:${same}:${taker.id}`,
    input: mappedInput(mapping, event),
    stamped,
    also: hearsSql(taker.id, event),
    noted: { event: same, connection: event.connection },
    audited: {
      refused: "workflow.event.refused",
      dropped: "workflow.event.dropped",
      detail: { event: event.type },
    },
    logged: { type: "connector", trigger: taker.id },
  });
};

/** `triggerListeners`' rows, each once, in no order. */
const triggerListenerRows = (env: Env, without: readonly string[] = []) =>
  drizzle(env.DB)
    .selectDistinct({
      type: triggerResources.eventType,
      connection: triggerResources.connectionId,
      resource: triggerResources.connectionResource,
      owner: triggerResources.principalBinding,
      action: triggerResources.eventAction,
    })
    .from(permissions)
    .innerJoin(
      triggerResources,
      and(
        eq(permissions.subjectType, "trigger"),
        eq(permissions.subjectId, triggerResources.id)
      )
    )
    .where(
      and(
        eq(triggerResources.kind, "connector"),
        eq(triggerResources.enabled, true),
        startsPublished(),
        connectorApprovalsReady(),
        isNull(triggerResources.deletedAt),
        eq(permissions.status, "active"),
        eq(permissions.objectType, "connection"),
        eq(permissions.objectId, triggerResources.connectionId),
        sql`${triggerResources.connectionId} NOT IN (SELECT value FROM json_each(${JSON.stringify(without)}))`,
        sql`${permissions.resource} IS ${triggerResources.connectionResource}`,
        // Only while its person may act, as each start checks: connect
        // stops reading for a suspended or departed person's triggers,
        // whose runs would be refused, and reads again once it lifts
        // (GRA-2143).
        activeMember(env, triggerResources.principalBinding),
        sql`EXISTS (SELECT 1 FROM json_each(${permissions.actions}) WHERE value = ${triggerResources.eventAction})`
      )
    )
    .$dynamic();

/**
 * Where connect listens for connector triggers: each active grant of a
 * live, enabled connector trigger to hear its connection, for its event
 * type and part and the read action it keeps for its event, acting for
 * the person it binds. A grant the trigger can't use (another part, or an
 * action its event doesn't carry) listens nowhere. Each listener once, in
 * a stable order, at most `limit`: many triggers listening at one place
 * take one of them, never the places of others. None on the connections
 * `without`.
 */
export const triggerListeners = async (
  env: Env,
  limit: number,
  without: readonly string[] = []
): Promise<EventListener[]> => {
  const rows = await triggerListenerRows(env, without)
    .orderBy(
      asc(triggerResources.connectionId),
      asc(triggerResources.eventType),
      asc(triggerResources.connectionResource),
      asc(triggerResources.principalBinding),
      asc(triggerResources.eventAction)
    )
    .limit(limit);
  return rows.flatMap((row) => {
    const listener = eventListenerSchema.safeParse(row);
    return listener.success ? [listener.data] : [];
  });
};

/** How many listeners `triggerListeners` has, each once. */
export const triggerListenerCount = async (env: Env): Promise<number> => {
  const [row] = await drizzle(env.DB)
    .select({ count: sql<number>`COUNT(*)` })
    .from(triggerListenerRows(env).as("listeners"));
  return row?.count ?? 0;
};

/**
 * How long a hold or a tombstone is kept: past connect's two days of
 * deliveries of an event (connect's events/event-outbox.ts,
 * `maxDeliveryAttempts`), so every delivery of it finds its tombstone, and long
 * past a hold's day.
 */
export const holdsKeptMs = 7 * 24 * 60 * 60 * 1000;

/** Most rows one statement of a sweep removes. */
export const sweptPerStatement = 500;

/** How long one sweep goes on deleting before it leaves the rest to the next. */
const sweepBudgetMs = 5000;

/**
 * A declared source loses its queued events when its last listener stops
 * (including while a published version awaits review), and a mail server
 * may stop sending a held message again. No delivery may then
 * come back to `startOnce` to drop an expired hold. Settle those holds
 * from their keys alone, without keeping the source listening or storing
 * payloads here. Recheck the hold and receipt in each write so a start
 * or a drop racing this sweep wins exactly once.
 */
const dropExpiredHolds = async (env: Env, now: Date): Promise<number> => {
  const db = drizzle(env.DB);
  const holds = connectorTriggerHolds;
  const pending = sql`${triggerResources.id} = ${holds.triggerId}
    AND ${triggerResources.kind} IN ('connector', 'email')
    AND ${triggerResources.enabled} = 1 AND ${triggerResources.deletedAt} IS NULL
    AND ${unstartedEvent(sql`${holds.eventKey}`)}`;
  const expired = await db
    .select({
      trigger: holds.triggerId,
      key: holds.eventKey,
      since: holds.heldSince,
      heldFor: holds.heldFor,
      kind: triggerResources.kind,
      event: triggerResources.eventType,
    })
    .from(holds)
    .innerJoin(triggerResources, pending)
    .where(sql`${holds.settled} IS NULL
      AND coalesce(${holds.settledAt}, ${holds.heldSince}) <= ${now.getTime() - maxHeldMs}`)
    .limit(rowsPerAlarm);
  const [first, ...rest] = expired.flatMap(
    ({ trigger, key, since, heldFor, kind, event }) => [
      db
        .update(holds)
        .set({ settled: "dropped", settledAt: now })
        .where(
          and(
            eq(holds.triggerId, trigger),
            eq(holds.eventKey, key),
            eq(holds.heldSince, since),
            isNull(holds.settled),
            sql`EXISTS (SELECT 1 FROM ${triggerResources} WHERE ${pending})`
          )
        ),
      outboxedIfChanged(db, {
        actor: { type: "system" },
        action:
          kind === "email"
            ? "workflow.email.dropped"
            : "workflow.event.dropped",
        target: { type: "trigger", id: trigger },
        // A message's own ID isn't kept with its hold, only its key.
        detail: {
          ...(kind === "email" ? {} : { event }),
          ...dropOf(since, heldFor),
        },
      }),
    ]
  );
  if (first !== undefined) {
    await auditedBatch(env, db, [first, ...rest]);
  }
  return expired.length;
};

/**
 * Drops expired holds, a page per run. Then removes holds and
 * tombstones older than {@link holdsKeptMs} and places past their hour,
 * {@link sweptPerStatement} rows of each at a time until none are left
 * or `budgetMs` has passed. The next clock run resumes where this left off.
 */
export const sweepConnectorTriggerHolds = async (
  env: Env,
  now: Date,
  budgetMs = sweepBudgetMs
): Promise<Swept> => {
  const holdsBefore = now.getTime() - holdsKeptMs;
  const placesBefore = now.getTime() - hourMs;
  const ends = Date.now() + budgetMs;
  let done = await dropExpiredHolds(env, now);
  if (done === rowsPerAlarm) {
    // Resume next minute before deleting any more holds past retention.
    return { done, full: true };
  }
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one bounded batch after another
    const [holds, places] = await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM connector_trigger_holds WHERE rowid IN (SELECT rowid FROM connector_trigger_holds WHERE coalesce(settled_at, held_since) < ? LIMIT ?)"
      ).bind(holdsBefore, sweptPerStatement),
      env.DB.prepare(
        "DELETE FROM trigger_hour_slots WHERE rowid IN (SELECT rowid FROM trigger_hour_slots WHERE taken_at <= ? LIMIT ?)"
      ).bind(placesBefore, sweptPerStatement),
    ]);
    const deleted = (holds?.meta.changes ?? 0) + (places?.meta.changes ?? 0);
    done += deleted;
    const full =
      (holds?.meta.changes ?? 0) === sweptPerStatement ||
      (places?.meta.changes ?? 0) === sweptPerStatement;
    if (!full || Date.now() >= ends) {
      return { done, full };
    }
  }
};
