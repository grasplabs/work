import { graspAiErrors } from "@grasp-os/shared/admin-command";
import type {
  AdminCommandEnvelope,
  AdminCommandType,
} from "@grasp-os/shared/admin-command";
import type { AdminGraspAi } from "@grasp-os/shared/admin-snapshot";
import { aiProviders, platformRouteOf } from "@grasp-os/shared/ai-providers";
import type { AiProviderRoutes } from "@grasp-os/shared/ai-providers";
import { createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { and, eq, gt, inArray, isNotNull, isNull, lt, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import type { BatchItem } from "drizzle-orm/batch";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";

import {
  aiAccessKind,
  aiAccessValue,
  aiRoutesOf,
  graspAiLimitKind,
  graspAiModelKind,
  graspAiModelsOf,
  graspAiOf,
  graspModelStanding,
  readAiSettings,
} from "./ai-model-choice.ts";
import {
  auditedBatch,
  outboxedEventWithDetailWhere,
  storedEvent,
} from "./audit-outbox.ts";
import {
  adminCommands,
  graspAiRequests,
  modelUsage,
  orgSettings,
} from "./db/core/schema.ts";
import { parseModelRef } from "./model-catalog.ts";
import { quoteModel } from "./model-meter.ts";
import { frozenListNanos, nanosPerDollar } from "./model-prices.ts";
import {
  graspAiLimit,
  graspAiSpent,
  graspAiMeter,
  reviewAfterMs,
  spendMonth,
} from "./model-spend.ts";
import { usualHostsOf } from "./platform-hosts.ts";
import { wakeAiWaits } from "./workflows/ai-waits.ts";

// Grasp's AI as Grasp's staff set it for this organization, from Grasp's
// admin (admin-command.ts): who can connect their own keys, the
// model its own calls on Grasp's key go to, and the most they may come to
// in a month. Each kept once in `org_settings`, changed only by its
// command, and read by every call (`graspAiOf`, `graspAiMonth`). The
// organization's own admins see both (ai-providers.ts, `GraspAiListed`)
// and choose neither. What can go wrong, and what stops it:
//
// - Someone but Grasp's staff changing them: only the admin's command,
//   signed for this company (admin-command.ts), reaches these writes; no
//   route or RPC of the organization's does.
// - One switch overwriting another staff member's change: each is its
//   own command and row. Turning one off revokes access without changing
//   a saved source or sending a request to a different payer.
// - A model the deployment can't run or price: core checks the command
//   against its own catalog (`graspModelStanding`), never a list the admin
//   sent, as the admin can be on another release; one whose provider
//   Grasp has no key for here is refused. One chosen that stops running
//   here later (retired from the catalog, or its key gone) leaves the
//   organization on the default rule (`graspAiOf`), and the admin says so.
// - A limit that isn't one: the command's schema takes whole US dollars
//   from 1 to `graspAi.maxMonthlyLimitUsd`, and nothing else.
// - Two changes at once, or one lost from the audit log: each write
//   stores its audit event and its command's mark in the same batch, with
//   what it changed from as
//   SQL reads it in that batch, so whichever lands second records the first
//   one's value as its `from`; a change to what is already kept records
//   nothing.
// - A hold given back that the provider did bill, or one still out: staff
//   confirm one exact request after reading the provider's records, and
//   core takes it only while nothing here says otherwise
//   (`releaseGraspAiHold`). One settled at another request's counts, twice
//   or for more than was reserved: both IDs must be its own, and its cost is
//   core's, at its own prices (`settleGraspAiHold`).
// - A call in flight as the model changes: it ends on the model it went
//   to, its cost counted; the next call reads the new one.

/** A setting's value as stored, as JSON. */
const modelValue = (model: string): string => JSON.stringify({ model });
const limitValue = (limitUsd: number): string => JSON.stringify({ limitUsd });

/** `path` of the setting `kind` as stored, as SQL: null while none is kept, or what is kept isn't JSON. */
const storedField = (kind: string, path: string): SQL =>
  sql`(SELECT CASE WHEN json_valid(${orgSettings.value}) THEN json_extract(${orgSettings.value}, ${path}) END FROM ${orgSettings} WHERE ${orgSettings.kind} = ${kind})`;

/** A staff command of one type: its own ID, and what it carries. */
interface GivenCommand<Type extends AdminCommandType> {
  id: string;
  payload: Extract<AdminCommandEnvelope, { type: Type }>["payload"];
}

/**
 * Marks the command `id` applied, in the batch of its change: a delivery
 * whose answer was lost is then found applied when it comes again. Marked
 * after the change instead, it would be let go and apply a second time,
 * over whatever staff changed since, such as access they took back.
 */
const markApplied = (db: DrizzleD1Database, id: string, at: Date, only?: SQL) =>
  db
    .update(adminCommands)
    .set({ appliedAt: at })
    .where(
      and(eq(adminCommands.id, id), isNull(adminCommands.appliedAt), only)
    );

/**
 * Keeps `value` as setting `kind`, by `by`, with its audit event and the
 * mark of its command `commandId` in the same batch: `action`, from what
 * was kept (`from`, as SQL reads it then) to `to`. Nothing is written or
 * recorded when it is kept already, but its command has applied. Every
 * workflow run held for its AI tries again once it changed.
 */
const writeSetting = async (
  env: Env,
  by: AuditActor,
  commandId: string,
  {
    kind,
    value,
    action,
    from,
    to,
  }: {
    kind: string;
    value: string;
    action: string;
    from: SQL;
    to: string | number;
  }
): Promise<void> => {
  const db = drizzle(env.DB);
  const kept = sql`(SELECT ${orgSettings.value} FROM ${orgSettings} WHERE ${orgSettings.kind} = ${kind})`;
  const event = createAuditEvent(
    {
      actor: by,
      action,
      target: { type: "organization_ai", id: kind },
      detail: { to },
    },
    "core"
  );
  const now = new Date();
  const [recorded] = await auditedBatch(env, db, [
    // First, while what was kept still is: its `from`, and whether it changes.
    outboxedEventWithDetailWhere(
      db,
      event,
      { from },
      sql`coalesce(${kept}, '') <> ${value}`
    ),
    db
      .insert(orgSettings)
      .values({ kind, value, updatedAt: now })
      .onConflictDoUpdate({
        target: orgSettings.kind,
        set: { value, updatedAt: now },
        setWhere: sql`${orgSettings.value} <> ${value}`,
      }),
    markApplied(db, commandId, now),
  ]);
  if (recorded.meta.changes > 0) {
    await wakeAiWaits(env);
  }
};

/**
 * Sets the model Grasp's AI runs on for the organization, as Grasp's
 * staff member `by`: one its catalog offers for Grasp's AI whose provider
 * Grasp has a key for here, else refused with why.
 */
export const setGraspAiModel = async (
  env: Env,
  by: AuditActor,
  { id, payload }: GivenCommand<"grasp_ai.model">
): Promise<void> => {
  const standing = graspModelStanding(await aiRoutesOf(env), payload.model);
  if ("refused" in standing) {
    throw graspAiErrors.create(
      standing.refused === "no_key"
        ? "grasp_ai.no_key"
        : "grasp_ai.model_not_offered"
    );
  }
  await writeSetting(env, by, id, {
    kind: graspAiModelKind,
    value: modelValue(standing.runs.model),
    action: "grasp_ai.model_set",
    // None while nobody chose: the default rule.
    from: storedField(graspAiModelKind, "$.model"),
    to: standing.runs.model,
  });
};

/**
 * Sets the organization's monthly limit for Grasp's AI, in whole US
 * dollars (the command's schema checked it), as Grasp's staff member
 * `by`. Lowered under what this month's use came to, its calls on
 * Grasp's AI are refused until the next month.
 */
export const setGraspAiLimit = async (
  env: Env,
  by: AuditActor,
  { id, payload: { limitUsd } }: GivenCommand<"grasp_ai.limit">
): Promise<void> => {
  await writeSetting(env, by, id, {
    kind: graspAiLimitKind,
    value: limitValue(limitUsd),
    action: "grasp_ai.limit_set",
    // None while nobody set one, as for the model: the default.
    from: storedField(graspAiLimitKind, "$.limitUsd"),
    to: limitUsd,
  });
};

/** Grant or revoke one permission without changing any saved key or billing choice. */
export const setAiAccess = async (
  env: Env,
  by: AuditActor,
  { id, payload: { scope, allowed } }: GivenCommand<"grasp_ai.access">
): Promise<void> => {
  const kind = aiAccessKind(scope);
  await writeSetting(env, by, id, {
    kind,
    value: aiAccessValue(allowed),
    action: "grasp_ai.access_set",
    from: storedField(kind, "$.allowed"),
    to: Number(allowed),
  });
};

/**
 * Ends what one request holds of this month's limit, by `by`: only one of
 * this month, sent over an hour ago, in one of `states` and as `only` says,
 * as its row stands in that write. Its audit event, which says what it
 * was, comes first and only for such a request; everything after it
 * happens where that event did: the command's own mark (`markApplied`), the
 * request's end (`set`), and what else goes with it (`also`).
 * Whether it ended; where not, nothing changed.
 */
const endHold = async (
  env: Env,
  by: AuditActor,
  { id: commandId, payload: { id } }: { id: string; payload: { id: string } },
  {
    action,
    detail,
    states,
    only,
    set,
    also,
  }: {
    action: string;
    detail: Record<string, boolean | number>;
    states: (typeof graspAiRequests.$inferSelect)["state"][];
    only: SQL | undefined;
    set: Partial<typeof graspAiRequests.$inferInsert>;
    also?: (db: DrizzleD1Database, ended: SQL) => BatchItem<"sqlite">;
  }
): Promise<boolean> => {
  const db = drizzle(env.DB);
  const now = new Date();
  const endable = and(
    eq(graspAiRequests.id, id),
    eq(graspAiRequests.period, spendMonth(env, now)),
    inArray(graspAiRequests.state, states),
    gt(graspAiRequests.heldNanos, 0),
    lt(graspAiRequests.createdAt, new Date(now.getTime() - reviewAfterMs)),
    only
  );
  const kept = (column: SQLiteColumn): SQL =>
    sql`(SELECT ${column} FROM ${graspAiRequests} WHERE ${graspAiRequests.id} = ${id})`;
  const event = createAuditEvent(
    {
      actor: by,
      action,
      target: { type: "grasp_ai_request", id },
      requestId: commandId,
      detail,
    },
    "core"
  );
  const ended = storedEvent(event.id);
  const [recorded] = await auditedBatch(env, db, [
    outboxedEventWithDetailWhere(
      db,
      event,
      {
        from: kept(graspAiRequests.state),
        model: kept(graspAiRequests.model),
        heldNanos: kept(graspAiRequests.heldNanos),
        providerRequestId: kept(graspAiRequests.providerRequestId),
      },
      sql`EXISTS (SELECT 1 FROM ${graspAiRequests} WHERE ${endable})`
    ),
    markApplied(db, commandId, now, ended),
    db
      .update(graspAiRequests)
      .set({
        ...set,
        heldNanos: 0,
        endedAt: sql`coalesce(${graspAiRequests.endedAt}, ${now.getTime()})`,
      })
      .where(and(eq(graspAiRequests.id, id), ended)),
    ...(also === undefined ? [] : [also(db, ended)]),
  ]);
  if (recorded.meta.changes === 0) {
    return false;
  }
  // The limit has room again for the runs it held.
  await wakeAiWaits(env);
  return true;
};

/**
 * Gives back what a request holds, as Grasp's staff member `by` found it
 * unbilled in the provider's records. Only one of which nothing used was
 * ever recorded: an answer that broke off was begun, and so is not
 * unbilled (`settleGraspAiHold`). It ends as one the provider refused,
 * with everything else it kept as it was.
 */
export const releaseGraspAiHold = async (
  env: Env,
  by: AuditActor,
  command: GivenCommand<"grasp_ai.release">
): Promise<void> => {
  const released = await endHold(env, by, command, {
    action: "grasp_ai.hold_released",
    detail: { confirmedUnbilled: true },
    states: ["pending", "review"],
    only: sql`NOT EXISTS (SELECT 1 FROM ${modelUsage} WHERE ${modelUsage.id} = ${graspAiRequests.id})`,
    set: { state: "refused" },
  });
  if (!released) {
    throw graspAiErrors.create("grasp_ai.hold_not_releasable");
  }
};

/**
 * Counts a request whose answer broke off at what Grasp's staff member
 * `by` read in the provider's records, at the prices it was reserved at,
 * in place of its estimate and its hold. Only one under review with an
 * estimated usage of its own model and month, and whose provider ID is the
 * one named and no other request's. Counts that would cost more than was
 * reserved for it can't be its own, so they are refused. The month's spend
 * grows by its cost with the usage itself (`grasp_ai_settled`, migration
 * 0365).
 */
export const settleGraspAiHold = async (
  env: Env,
  by: AuditActor,
  command: GivenCommand<"grasp_ai.settle">
): Promise<void> => {
  const { id, providerRequestId, providerUsage } = command.payload;
  const { cacheWriteHourTokens, ...counts } = providerUsage;
  // Its model and prices never change once it is made.
  const [request] = await drizzle(env.DB)
    .select()
    .from(graspAiRequests)
    .where(eq(graspAiRequests.id, id));
  const ref = request === undefined ? undefined : parseModelRef(request.model);
  const costNanos =
    request === undefined || ref === undefined
      ? null
      : frozenListNanos(ref.catalog, request.prices, providerUsage);
  const estimate = and(
    eq(modelUsage.id, id),
    eq(modelUsage.estimated, true),
    eq(modelUsage.credential, "platform"),
    eq(modelUsage.feature, "organization"),
    isNotNull(modelUsage.costNanos)
  );
  const settled =
    request !== undefined &&
    costNanos !== null &&
    costNanos <= request.reservedNanos &&
    (await endHold(env, by, command, {
      action: "grasp_ai.usage_settled",
      detail: { confirmedUsage: true, costNanos, ...providerUsage },
      states: ["review"],
      only: and(
        eq(graspAiRequests.providerRequestId, providerRequestId),
        sql`(SELECT count(*) FROM grasp_ai_requests AS same WHERE same.provider_request_id = ${providerRequestId}) = 1`,
        sql`EXISTS (SELECT 1 FROM ${modelUsage} WHERE ${estimate} AND ${modelUsage.model} = ${graspAiRequests.model} AND ${modelUsage.period} = ${graspAiRequests.period})`
      ),
      set: { state: "reported", cacheWriteHourTokens },
      also: (db, ended) =>
        db
          .update(modelUsage)
          .set({
            ...counts,
            costNanos,
            cost: costNanos / nanosPerDollar,
            estimated: false,
          })
          .where(and(estimate, ended)),
    }));
  if (!settled) {
    throw graspAiErrors.create("grasp_ai.hold_not_settleable");
  }
};

/** Each model staff can choose, with whether Grasp has a key here for its provider and where it runs. */
const offeredOf = (
  env: Env,
  routes: AiProviderRoutes
): AdminGraspAi["models"] =>
  graspAiModelsOf().map((each) => ({
    ...each,
    keyed: routes.platform.includes(each.provider),
    whereItRuns:
      platformRouteOf(each.provider, usualHostsOf(env))?.whereItRuns ??
      aiProviders[each.provider].whereItRuns,
  }));

/** Grasp's AI for the admin's snapshot: as staff set it, as it runs now, and what they can choose. */
export const graspAiForAdmin = async (env: Env): Promise<AdminGraspAi> => {
  const month = spendMonth(env);
  const [routes, settings, limit, spentUsd, meter] = await Promise.all([
    aiRoutesOf(env),
    readAiSettings(env),
    graspAiLimit(env),
    graspAiSpent(env, month),
    graspAiMeter(env, month),
  ]);
  const model = graspAiOf(routes, settings.grasp)?.model ?? null;
  const ref = model === null ? undefined : parseModelRef(model);
  return {
    access: settings.access,
    source: settings.source,
    chosen: settings.grasp,
    model,
    defaultModel: graspAiOf(routes, null)?.model ?? null,
    limitUsd: limit.limitUsd,
    limitChosen: limit.chosen,
    spentUsd,
    // As the gateway quotes it for a chat (`canStart`).
    ...(ref === undefined
      ? {}
      : { chatHoldUsd: quoteModel(ref).reservedNanos / nanosPerDollar }),
    meter,
    models: offeredOf(env, routes),
  };
};
