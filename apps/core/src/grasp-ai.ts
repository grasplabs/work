import { graspAiErrors } from "@grasp-os/shared/admin-command";
import type { AdminGraspAi } from "@grasp-os/shared/admin-snapshot";
import {
  aiProviders,
  graspAi,
  platformRouteOf,
} from "@grasp-os/shared/ai-providers";
import type { AiProviderRoutes } from "@grasp-os/shared/ai-providers";
import { createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  aiRoutesOf,
  graspAiLimitKind,
  graspAiModelKind,
  graspAiModelsOf,
  graspAiOf,
  graspModelStanding,
  readAiSettings,
} from "./ai-model-choice.ts";
import { auditedBatch, outboxedEventWithDetailWhere } from "./audit-outbox.ts";
import { orgSettings } from "./db/core/schema.ts";
import { graspAiLimit, graspAiSpent, spendMonth } from "./model-spend.ts";
import { usualHostsOf } from "./platform-hosts.ts";
import { wakeAiWaits } from "./workflows/ai-waits.ts";

// Grasp's AI as Grasp's staff set it for this organization, from Grasp's
// admin (`grasp_ai.model` and `grasp_ai.limit`, admin-command.ts): the
// model its own calls on Grasp's key go to, and the most they may come to
// in a month. Each kept once in `org_settings`, changed only by its
// command, and read by every call (`graspAiOf`, `graspAiMonth`). The
// organization's own admins see both (ai-providers.ts, `GraspAiListed`)
// and choose neither. What can go wrong, and what stops it:
//
// - Someone but Grasp's staff changing them: only the admin's command,
//   signed for this company (admin-command.ts), reaches these writes; no
//   route or RPC of the organization's does.
// - A model the deployment can't run or price: core checks the command
//   against its own catalog (`graspModelStanding`), never a list the admin
//   sent, as the admin can be on another release; one whose provider
//   Grasp has no key for here is refused. One chosen that stops running
//   here later (retired from the catalog, or its key gone) leaves the
//   organization on the default rule (`graspAiOf`), and the admin says so.
// - A limit that isn't one: the command's schema takes whole US dollars
//   from 1 to `graspAi.maxMonthlyLimitUsd`, and nothing else.
// - Two changes at once, or one lost from the audit log: each write
//   stores its audit event in the same batch, with what it changed from as
//   SQL reads it in that batch, so whichever lands second records the first
//   one's value as its `from`; a change to what is already kept records
//   nothing.
// - A call in flight as the model changes: it ends on the model it went
//   to, its cost counted; the next call reads the new one.

/** A setting's value as stored, as JSON. */
const modelValue = (model: string): string => JSON.stringify({ model });
const limitValue = (limitUsd: number): string => JSON.stringify({ limitUsd });

/** `path` of the setting `kind` as stored, as SQL: null while none is kept, or what is kept isn't JSON. */
const storedField = (kind: string, path: string): SQL =>
  sql`(SELECT CASE WHEN json_valid(${orgSettings.value}) THEN json_extract(${orgSettings.value}, ${path}) END FROM ${orgSettings} WHERE ${orgSettings.kind} = ${kind})`;

/**
 * Keeps `value` as setting `kind`, by `by`, with its audit event in the
 * same batch: `action`, from what was kept (`from`, as SQL reads it then)
 * to `to`. Nothing is written or recorded when it is kept already. Every
 * workflow run held for its AI tries again once it changed.
 */
const writeSetting = async (
  env: Env,
  by: AuditActor,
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
  model: string
): Promise<void> => {
  const standing = graspModelStanding(await aiRoutesOf(env), model);
  if ("refused" in standing) {
    throw graspAiErrors.create(
      standing.refused === "no_key"
        ? "grasp_ai.no_key"
        : "grasp_ai.model_not_offered"
    );
  }
  await writeSetting(env, by, {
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
  limitUsd: number
): Promise<void> => {
  await writeSetting(env, by, {
    kind: graspAiLimitKind,
    value: limitValue(limitUsd),
    action: "grasp_ai.limit_set",
    // The default while none was set.
    from: sql`coalesce(${storedField(graspAiLimitKind, "$.limitUsd")}, ${graspAi.monthlyLimitUsd})`,
    to: limitUsd,
  });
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
  const [routes, settings, limit, spentUsd] = await Promise.all([
    aiRoutesOf(env),
    readAiSettings(env),
    graspAiLimit(env),
    graspAiSpent(env, spendMonth(env)),
  ]);
  return {
    source: settings.source,
    chosen: settings.grasp,
    model: graspAiOf(routes, settings.grasp)?.model ?? null,
    defaultModel: graspAiOf(routes, null)?.model ?? null,
    limitUsd: limit.limitUsd,
    limitChosen: limit.chosen,
    spentUsd,
    models: offeredOf(env, routes),
  };
};
