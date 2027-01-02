import { webhookTargetOf } from "@grasp-os/shared/app-link-limits";
import {
  appWebhookInputSchema,
  appWebhookLimits,
  signedTextOf,
  webhookErrors,
} from "@grasp-os/shared/app-webhooks";
import type {
  AppWebhook,
  AppWebhookInput,
  AppWebhookPayload,
  AppWebhooksApi,
  WebhookOutcome,
} from "@grasp-os/shared/app-webhooks";
import { actorOf } from "@grasp-os/shared/audit";
import { toHex } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  clockPeriods,
  clockSoonGapMs,
  nextSlotAfter,
} from "@grasp-os/workerflow/clock";
import {
  and,
  asc,
  eq,
  gte,
  isNotNull,
  isNull,
  lt,
  lte,
  max,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  outboxedIfChanged,
  outboxedWhere,
} from "../audit/outbox.ts";
import { actingNow } from "../auth/identity.ts";
import {
  appFormSubmissions,
  apps,
  appWebhookDeliveries,
  appWebhooks,
} from "../db/core/schema.ts";
import { queriesPerInvocationMax } from "../db/d1.ts";
import { insertWhere } from "../db/insert-where.ts";
import { requireStillAdmin, stillAdminSql } from "../organization/admin.ts";
import { hmacOf, macOf } from "../platform/derived-keys.ts";
import {
  backoffMs,
  defaultBudgetMs,
  defaultMaxAttempts,
} from "../platform/outbox-delivery.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { CoreRpcTarget } from "../rpc/target.ts";
import { stillBuiltBy } from "./access.ts";
import {
  appFor,
  editableApp,
  stillBuiltApp,
  stillEditableSql,
} from "./apps.ts";
import { formKeptMs, webhooksTask } from "./webhook-queue.ts";

// A company's webhooks for an App (GRA-1208): https URLs its builders give
// it, which Grasp POSTs the App's events to (`form_sent`, `published`,
// `changed`). Core keeps them, queues each delivery in its outbox,
// `app_webhook_deliveries`, in the batch of the change it reports where
// it can, signs it, and asks connect to send it (connect's
// network/webhooks.ts); the clock drains it in a moment, or behind a backlog
// in up to about a minute, asked as a delivery is queued
// (webhook-queue.ts, with what can go wrong there), and every minute. Threat
// model, and how each is closed:
//
// - Core reaching the internet itself: it never does. Every delivery is
//   connect's `webhookPost`, which checks the URL again and sends it.
// - A webhook reaching inside a network (SSRF): a URL is taken only when
//   it is one a link could open, under its own origin (`webhookTargetOf`:
//   https only, no userinfo, no IP address, no private network name),
//   checked here as it is added and by connect as each delivery goes; a
//   redirect is a failure, never followed (connect's network/webhooks.ts).
// - A forged delivery: each is signed, HMAC-SHA256 of its timestamp and
//   body (`signedTextOf`) with the webhook's secret. The secret is made
//   from the webhook's ID and a key of core's own (`webhookSecretOf`,
//   platform/derived-keys.ts), so it is never stored: shown once, to the
//   builder who added the webhook, and never again. Rotating the auth secret
//   changes every webhook's secret.
// - A delivery taken twice, or lost: its ID is its idempotency key, the
//   same on every attempt; an event is queued once per webhook (`dedupe`:
//   the audit event of a publish or version change, or the submission),
//   and a drain holds a delivery under a lease while it sends it and
//   settles it only while it still holds it. A failure is tried again,
//   backing off as platform/outbox-delivery.ts does, until
//   `defaultMaxAttempts`; then it is given up, audited.
// - Two forms taken for one, or one told twice: a submission is all of
//   who sent it, to which function, under which key, in which run
//   (webhook-queue.ts): the run is its receipt's, the time the
//   action's invocation or the mutation's receipt started, which every
//   repeat of the run answers with and a fresh run under the same key,
//   once the last one's receipt is gone, gets anew. So two people, two
//   functions or two runs under one key are two, and each is told once.
// - A form that succeeded but is never told: an action's is kept with its
//   receipt in one write and told from there, again on every alarm until
//   it is (apps/functions/action-invocation.ts); a mutation's is an intent of
//   its commit, in its store's outbox, handed over until it is
//   (data-stores/outbox-consumers.ts). Neither depends on anyone reading the
//   answer.
// - An old form reaching a new receiver: a form is told only to the
//   webhooks there as its run started, with its values only for one
//   approved by then; a repeat answered from its receipt finds it told,
//   whatever was added or approved since. A webhook removed as a form is
//   told is skipped, never failing the others' deliveries.
// - A removed App still sending: its removal deletes every delivery
//   still waiting (removal.ts), nothing new is queued or told for it
//   (the migration's triggers), and a drain sends nothing for one.
// - Deliveries piling up: at most `appWebhookLimits.waiting` wait per
//   webhook, and one past it is counted on the webhook (`dropped`), which
//   its settings show, never lost unseen; a delivery settled, and a
//   submission told, are forgotten after `formKeptMs`, once no repeat can
//   come.
// - One receiver holding up every other: webhooks take turns, a delivery
//   each, `webhooksAtOnce` side by side; one that fails gets no more in
//   that drain nor that minute, however often others' events start one,
//   and then it goes after the rest in every place but one.
// - The App's data leaving before anyone said it may (exfiltration): a
//   delivery carries IDs and the event only, until an admin approves the
//   webhook's URL (`approveWebhook`, and only while still an admin as it
//   is written). Only then does a form's delivery carry its values, and
//   only one queued after the approval: values are kept with a delivery
//   only when the webhook was approved as it was queued. A URL is never changed, only removed and added again, so an
//   approval is always of the URL it was given for. A delivery's values
//   are cleared once it settles.
// - Someone who doesn't build the App sending its events elsewhere: only
//   its builders add a webhook (`editableApp`); its
//   builders and the workspace's admins remove one, with every delivery
//   still waiting. At most `appWebhookLimits.perApp` per App, and
//   `appWebhookLimits.waiting` deliveries waiting per webhook.
// - A change nobody can trace: adding, approving and removing a webhook
//   are audited with the change; each delivery connect sends is audited
//   there (`webhook.call`), and one given up here
//   (`app.webhook.undeliverable`). An entry names the URL by its origin
//   only: its path or query may hold the receiver's own secret.

const secretPurpose = "grasp-os app webhook secret";

/** The prefix of a webhook's secret, so it is recognised wherever it is pasted. */
const secretPrefix = "gwhsec_";

/** The secret of the webhook `id`: never stored, made again when needed. */
export const webhookSecretOf = async (
  env: Pick<Env, "BETTER_AUTH_SECRET">,
  id: string
): Promise<string> => `${secretPrefix}${await macOf(env, secretPurpose, id)}`;

/** The signature of a delivery: `v1=`, HMAC-SHA256 with `secret`, in hex. */
export const webhookSignatureOf = async (
  secret: string,
  timestamp: number,
  body: string
): Promise<string> => {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  return `v1=${toHex(await hmacOf(key, signedTextOf(timestamp, body)))}`;
};

type WebhookRow = typeof appWebhooks.$inferSelect;
type DeliveryRow = typeof appWebhookDeliveries.$inferSelect;

/** The origin of a webhook's URL, as audit entries name it. */
const originOf = (url: string): string => new URL(url).origin;

/** A webhook as its settings list it. */
const toWebhook = (row: WebhookRow): AppWebhook => ({
  id: row.id,
  app: appIdSchema.parse(row.appId),
  url: row.url,
  events: row.events,
  approved:
    row.approvedBy === null || row.approvedAt === null
      ? null
      : { by: row.approvedBy, at: row.approvedAt.toISOString() },
  createdBy: row.createdBy,
  createdAt: row.createdAt.toISOString(),
  dropped: row.dropped,
});

/** The webhook `id` of App `app`, if it has it. */
const webhookOf = async (
  env: Env,
  app: string,
  id: unknown
): Promise<WebhookRow | undefined> =>
  typeof id === "string"
    ? await drizzle(env.DB)
        .select()
        .from(appWebhooks)
        .where(and(eq(appWebhooks.id, id), eq(appWebhooks.appId, app)))
        .get()
    : undefined;

/** App `app`'s webhooks, oldest first, for its builders and admins. */
export const listWebhooks = async (
  env: Env,
  by: Identity,
  app: unknown
): Promise<AppWebhook[]> => {
  const found = await appFor(env, by, app, "builder");
  const rows = await drizzle(env.DB)
    .select()
    .from(appWebhooks)
    .where(eq(appWebhooks.appId, found.id))
    .orderBy(asc(appWebhooks.createdAt), asc(appWebhooks.id));
  return rows.map((row) => toWebhook(row));
};

/**
 * Adds a webhook to App `app`, for one of its builders: the webhook,
 * unapproved, and its secret, this once. Audited as `app.webhook.added`.
 */
export const addWebhook = async (
  env: Env,
  by: Identity,
  app: unknown,
  input: unknown
): Promise<{ webhook: AppWebhook; secret: string }> => {
  const found = await editableApp(env, by, app);
  const { url, events }: AppWebhookInput = webhookErrors.parse(
    "webhook.invalid",
    appWebhookInputSchema,
    input
  );
  const target = webhookTargetOf(url);
  if (!target.ok) {
    throw webhookErrors.create("webhook.invalid_url");
  }
  const id = crypto.randomUUID();
  const now = Date.now();
  const db = drizzle(env.DB);
  const count = sql`(SELECT count(*) FROM ${appWebhooks} WHERE ${appWebhooks.appId} = ${found.id})`;
  const [inserted] = await auditedBatch(env, db, [
    insertWhere(
      db,
      appWebhooks,
      {
        id,
        appId: found.id,
        url: target.url,
        events,
        createdBy: by.userId,
        createdAt: new Date(now),
        approvedBy: null,
        approvedAt: null,
        dropped: 0,
      },
      sql`${count} < ${appWebhookLimits.perApp}
          AND ${stillEditableSql(env, found.id, by)}`
    ).returning(),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "app.webhook.added",
      target: { type: "app", id: found.id },
      detail: { webhook: id, origin: target.origin, events: events.join(",") },
    }),
  ]);
  const [row] = inserted;
  if (row === undefined) {
    // Archived, or their role taken away, since it was read.
    await editableApp(env, await actingNow(env, by), found.id);
    throw webhookErrors.create("webhook.full");
  }
  return { webhook: toWebhook(row), secret: await webhookSecretOf(env, id) };
};

/**
 * Lets App `app`'s data go to its webhook `id`'s URL, for an admin of the
 * workspace, and only while still one as it is written. Approving one approved changes nothing. Audited as
 * `app.webhook.approved`.
 */
export const approveWebhook = async (
  env: Env,
  by: Identity,
  app: unknown,
  id: unknown
): Promise<AppWebhook> => {
  requireAdmin(by);
  const found = await appFor(env, by, app, "builder");
  const row = await webhookOf(env, found.id, id);
  if (row === undefined) {
    throw webhookErrors.create("webhook.not_found");
  }
  if (row.approvedAt !== null) {
    return toWebhook(row);
  }
  const db = drizzle(env.DB);
  const [updated] = await auditedBatch(env, db, [
    db
      .update(appWebhooks)
      .set({ approvedBy: by.userId, approvedAt: new Date() })
      .where(
        and(
          eq(appWebhooks.id, row.id),
          isNull(appWebhooks.approvedAt),
          stillAdminSql(env, by)
        )
      )
      .returning(),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "app.webhook.approved",
      target: { type: "app", id: found.id },
      detail: { webhook: row.id, origin: originOf(row.url) },
    }),
  ]);
  const [approved] = updated;
  if (approved !== undefined) {
    return toWebhook(approved);
  }
  await requireStillAdmin(env, by);
  // Approved by another admin meanwhile, or removed.
  const now = await webhookOf(env, found.id, row.id);
  if (now === undefined) {
    throw webhookErrors.create("webhook.not_found");
  }
  return toWebhook(now);
};

/**
 * Removes App `app`'s webhook `id`, with every delivery still waiting, for
 * the App's builders and the workspace's admins.
 * Audited as `app.webhook.removed`.
 */
export const removeWebhook = async (
  env: Env,
  by: Identity,
  app: unknown,
  id: unknown
): Promise<void> => {
  const found = await appFor(env, by, app, "builder");
  const row = await webhookOf(env, found.id, id);
  if (row === undefined) {
    throw webhookErrors.create("webhook.not_found");
  }
  const db = drizzle(env.DB);
  const builds = stillBuiltBy(env, by, found.id);
  const [, removed] = await auditedBatch(env, db, [
    db
      .delete(appWebhookDeliveries)
      .where(and(eq(appWebhookDeliveries.webhookId, row.id), builds)),
    db
      .delete(appWebhooks)
      .where(and(eq(appWebhooks.id, row.id), builds))
      .returning({ id: appWebhooks.id }),
    outboxedIfChanged(db, {
      actor: actorOf(by),
      action: "app.webhook.removed",
      target: { type: "app", id: found.id },
      detail: { webhook: row.id, origin: originOf(row.url) },
    }),
  ]);
  if (removed.length === 0) {
    await stillBuiltApp(env, by, found.id);
  }
};

/** The body of `delivery`, for `webhook`: IDs, and values only if approved. */
const payloadOf = (
  delivery: DeliveryRow,
  webhook: WebhookRow
): AppWebhookPayload => {
  const payload: AppWebhookPayload = {
    id: delivery.id,
    event: delivery.event,
    app: appIdSchema.parse(delivery.appId),
    occurredAt: delivery.occurredAt.toISOString(),
  };
  if (delivery.version !== null) {
    payload.version = delivery.version;
  }
  if (delivery.submission !== null) {
    payload.submission = delivery.submission;
  }
  if (webhook.approvedAt === null) {
    return payload;
  }
  if (delivery.function !== null) {
    payload.function = delivery.function;
  }
  if (delivery.values !== null) {
    payload.values = delivery.values;
  }
  if (delivery.valuesLeftOut) {
    payload.valuesLeftOut = true;
  }
  return payload;
};

/**
 * How many deliveries one drain sends, at most: one takes three queries
 * (claim, webhook, settle), so three tenths of those one invocation may
 * make (`queriesPerInvocationMax`), which every task of the clock's shares.
 */
const deliveriesPerDrain = queriesPerInvocationMax / 10;

/**
 * How long each outbound attempt counts against `deliveriesPerDrain` for the
 * drains after it (`sendDueWebhooks`), the minute's own too.
 */
const deliveryPaceMs = clockPeriods.minute;

/** How many webhooks a drain sends to at once, one delivery each. */
const webhooksAtOnce = 5;

/** How long a drain holds a delivery it sends before another may take it. */
const deliveryLeaseMs = 60_000;

/** That a delivery isn't settled, nor held or backing off now, as SQL. */
const isDue = () =>
  and(
    isNull(appWebhookDeliveries.deliveredAt),
    or(
      isNull(appWebhookDeliveries.deliveryAt),
      lte(appWebhookDeliveries.deliveryAt, new Date())
    )
  );

/**
 * Webhook `webhook`'s next due delivery, claimed under a lease until
 * `lease`: the least tried, then the oldest, so one its receiver keeps
 * refusing never holds up those it would take.
 */
const claimedNext = async (
  env: Env,
  webhook: string,
  lease: number
): Promise<DeliveryRow | undefined> => {
  const db = drizzle(env.DB);
  const [row] = await db
    .update(appWebhookDeliveries)
    .set({ deliveryAt: new Date(lease) })
    .where(
      eq(
        appWebhookDeliveries.id,
        db
          .select({ id: appWebhookDeliveries.id })
          .from(appWebhookDeliveries)
          .where(and(eq(appWebhookDeliveries.webhookId, webhook), isDue()))
          .orderBy(
            asc(appWebhookDeliveries.attempts),
            asc(appWebhookDeliveries.occurredAt)
          )
          .limit(1)
      )
    )
    .returning();
  return row;
};

/** That `delivery` is still held under `lease`, unsettled, as SQL. */
const stillHeld = (delivery: DeliveryRow, lease: number) =>
  and(
    eq(appWebhookDeliveries.id, delivery.id),
    isNull(appWebhookDeliveries.deliveredAt),
    eq(appWebhookDeliveries.deliveryAt, new Date(lease))
  );

/**
 * Settles `delivery` for good with `outcome`, while held, its values
 * cleared; one given up is audited and logged.
 */
const settle = async (
  env: Env,
  delivery: DeliveryRow,
  lease: number,
  { outcome, attempts }: { outcome: string; attempts: number }
): Promise<void> => {
  const at = Date.now();
  const db = drizzle(env.DB);
  const settled = db
    .update(appWebhookDeliveries)
    .set({
      attempts,
      deliveredAt: new Date(at),
      outcome,
      values: null,
    })
    .where(stillHeld(delivery, lease));
  if (outcome === "delivered") {
    await settled;
    return;
  }
  log.error("app.webhook.undeliverable", {
    delivery: delivery.id,
    attempts,
    outcome,
  });
  await auditedBatch(env, db, [
    settled,
    outboxedWhere(
      db,
      {
        actor: { type: "system" },
        action: "app.webhook.undeliverable",
        target: { type: "app", id: delivery.appId },
        detail: {
          webhook: delivery.webhookId,
          delivery: delivery.id,
          event: delivery.event,
          attempts,
          outcome,
        },
      },
      sql`EXISTS (SELECT 1 FROM ${appWebhookDeliveries}
        WHERE ${appWebhookDeliveries.id} = ${delivery.id}
          AND ${appWebhookDeliveries.deliveredAt} = ${at})`
    ),
  ]);
};

/**
 * Signs `delivery` for `webhook` and has connect send it, reserving a pace
 * place synchronously right before handoff when `reserveSend` is given.
 * Returns `undefined` if no place remained at handoff.
 */
const send = async (
  env: Env,
  delivery: DeliveryRow,
  webhook: WebhookRow,
  reserveSend?: (at: number) => boolean
): Promise<WebhookOutcome | undefined> => {
  const body = JSON.stringify(payloadOf(delivery, webhook));
  const timestamp = Math.floor(Date.now() / 1000);
  const secret = await webhookSecretOf(env, webhook.id);
  const signature = await webhookSignatureOf(secret, timestamp, body);
  if (reserveSend !== undefined && !reserveSend(Date.now())) {
    return undefined;
  }
  return await env.CONNECT.webhookPost({
    url: webhook.url,
    app: delivery.appId,
    webhook: webhook.id,
    delivery: delivery.id,
    event: delivery.event,
    timestamp,
    signature,
    body,
  });
};

/**
 * Forgets the deliveries settled, and the forms' submissions told, more
 * than `formKeptMs` ago: past it, no receipt answers one again.
 * Never throws: what is due is sent all the same.
 */
const forgetSettled = async (env: Env): Promise<void> => {
  const db = drizzle(env.DB);
  const before = new Date(Date.now() - formKeptMs);
  try {
    await db.batch([
      db
        .delete(appWebhookDeliveries)
        .where(
          and(
            isNotNull(appWebhookDeliveries.deliveredAt),
            lt(appWebhookDeliveries.deliveredAt, before)
          )
        ),
      db
        .delete(appFormSubmissions)
        .where(lt(appFormSubmissions.toldAt, before)),
    ]);
  } catch (error) {
    log.error("app.webhook.forget_failed", errorFields(error));
  }
};

/** How a drain goes. */
export interface WebhookDrainOptions {
  /** How long it goes on sending: checked before each delivery. */
  budgetMs?: number;
  /** How many turns it takes, at most. */
  turns?: number;
  /** How many failed attempts give a delivery up. */
  maxAttempts?: number;
  /**
   * Called synchronously right before each `webhookPost` handoff; returning
   * `false` defers the delivery without sending it.
   */
  reserveSend?: (at: number) => boolean;
}

/**
 * Sends `delivery`, held under `lease`, and settles it: how it went,
 * `"deferred"` if no pace place remained at handoff, or undefined for one
 * whose webhook or App is gone, which goes unsent. One that fails is tried
 * again later, backing off; one connect refuses, or that failed `maxAttempts`
 * times, is given up, audited.
 */
const deliver = async (
  env: Env,
  delivery: DeliveryRow,
  lease: number,
  maxAttempts: number,
  reserveSend?: (at: number) => boolean
): Promise<WebhookOutcome | "deferred" | undefined> => {
  const db = drizzle(env.DB);
  // Its webhook, while its App isn't removed.
  const live = await db
    .select({ webhook: appWebhooks })
    .from(appWebhooks)
    .innerJoin(apps, eq(apps.id, appWebhooks.appId))
    .where(and(eq(appWebhooks.id, delivery.webhookId), isNull(apps.removedAt)))
    .get();
  if (live === undefined) {
    await db
      .delete(appWebhookDeliveries)
      .where(eq(appWebhookDeliveries.id, delivery.id));
    return undefined;
  }
  const attempts = delivery.attempts + 1;
  let outcome: WebhookOutcome | undefined;
  try {
    outcome = await send(env, delivery, live.webhook, reserveSend);
  } catch (error) {
    log.warn("app.webhook.send_failed", errorFields(error));
    outcome = { outcome: "failed", reason: "network" };
  }
  if (outcome === undefined) {
    // No place remained right before handoff (e.g. a stale task resumed
    // late): release the lease if still held without altering attempts.
    await db
      .update(appWebhookDeliveries)
      .set({
        deliveryAt: delivery.attempts === 0 ? null : new Date(0),
      })
      .where(stillHeld(delivery, lease));
    return "deferred";
  }
  if (outcome.outcome === "delivered") {
    await settle(env, delivery, lease, { outcome: "delivered", attempts });
  } else if (outcome.outcome === "refused" || attempts >= maxAttempts) {
    await settle(env, delivery, lease, {
      outcome: `${outcome.outcome}:${outcome.reason}`,
      attempts,
    });
  } else {
    await db
      .update(appWebhookDeliveries)
      .set({
        attempts,
        deliveryAt: new Date(Date.now() + backoffMs(attempts)),
      })
      .where(stillHeld(delivery, lease));
  }
  return outcome;
};

/**
 * When a delivery that failed and waits last did, as SQL: its backoff
 * (`backoffMs`) before it is due again. Null for one never tried.
 */
const failedAt = sql`CASE WHEN ${appWebhookDeliveries.attempts} > 0
  THEN ${appWebhookDeliveries.deliveryAt} - min(${backoffMs(Infinity)}, ${backoffMs(1)} * (1 << min(${appWebhookDeliveries.attempts} - 1, 20))) END`;

/**
 * The webhooks with a delivery due, those with a failed attempt waiting
 * apart, each at random, so none is always the last. One that failed in
 * this minute, or had a delivery given up in it, is left out until the
 * next: its receiver is tried once a minute, however many drains others'
 * events start in it.
 */
const webhooksDue = async (
  env: Env
): Promise<{ healthy: string[]; failing: string[] }> => {
  const minute = nextSlotAfter("minute", Date.now()) - clockPeriods.minute;
  const db = drizzle(env.DB);
  const givenUp = db
    .select({ webhook: appWebhookDeliveries.webhookId })
    .from(appWebhookDeliveries)
    .where(
      and(
        gte(appWebhookDeliveries.deliveredAt, new Date(minute)),
        ne(appWebhookDeliveries.outcome, "delivered")
      )
    );
  const rows = await db
    .select({
      webhook: appWebhookDeliveries.webhookId,
      attempts: max(appWebhookDeliveries.attempts),
    })
    .from(appWebhookDeliveries)
    .where(
      and(
        isNull(appWebhookDeliveries.deliveredAt),
        notInArray(appWebhookDeliveries.webhookId, givenUp)
      )
    )
    .groupBy(appWebhookDeliveries.webhookId)
    .having(sql`max(${isDue()}) AND coalesce(max(${failedAt}), 0) < ${minute}`)
    .orderBy(sql`random()`);
  const named = (which: typeof rows) => which.map(({ webhook }) => webhook);
  return {
    healthy: named(rows.filter(({ attempts }) => attempts === 0)),
    failing: named(rows.filter(({ attempts }) => attempts !== 0)),
  };
};

/**
 * Sends the webhook deliveries that are due (`claimedNext`) until none
 * are, the budget is spent or `turns` were taken: how many were
 * delivered. Webhooks take turns in `webhooksAtOnce` places: one has
 * a delivery sent, then waits for its next turn behind the others, or, if
 * it failed, for the next drain. One place serves those that failed
 * before first, the others only when nothing else waits: so receivers
 * that are down take little of the healthy ones' time, and one that is
 * back is found.
 */
export const drainWebhookDeliveries = async (
  env: Env,
  {
    budgetMs = defaultBudgetMs,
    maxAttempts = defaultMaxAttempts,
    turns = deliveriesPerDrain,
    reserveSend,
  }: WebhookDrainOptions = {}
): Promise<number> => {
  const ends = Date.now() + budgetMs;
  await forgetSettled(env);
  const { healthy, failing } = await webhooksDue(env);
  let taken = 0;
  let delivered = 0;
  const takeTurns = async (first: string[], then: string[]): Promise<void> => {
    while (Date.now() < ends && taken < turns) {
      const webhook = first.shift() ?? then.shift();
      if (webhook === undefined) {
        return;
      }
      taken += 1;
      const lease = Date.now() + deliveryLeaseMs;
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      const delivery = await claimedNext(env, webhook, lease);
      if (delivery === undefined) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- as above
      const outcome = await deliver(
        env,
        delivery,
        lease,
        maxAttempts,
        reserveSend
      );
      if (outcome === "deferred") {
        taken = turns;
        return;
      }
      if (outcome?.outcome === "delivered") {
        delivered += 1;
      }
      if (outcome === undefined || outcome.outcome === "delivered") {
        healthy.push(webhook);
      }
    }
  };
  await Promise.all(
    Array.from({ length: webhooksAtOnce }, async (_, place) => {
      await (place === 0
        ? takeTurns(failing, healthy)
        : takeTurns(healthy, failing));
    })
  );
  return delivered;
};

/**
 * Key-value store `sendDueWebhooks` keeps recent send times in: the clock
 * object's own durable `kv`.
 */
export interface WebhookPaceStore {
  get: (key: string) => unknown;
  put: (key: string, value: unknown) => void;
  delete: (key: string) => boolean;
}

/** Where the clock's `kv` keeps outbound attempt timestamps within `deliveryPaceMs`. */
const sentPaceKey = `${webhooksTask}.sent`;

/** Send timestamps in `pace` still within `deliveryPaceMs` of `now`, oldest first. */
const recentSent = (
  pace: WebhookPaceStore,
  now: number
): { recent: number[]; expired: boolean } => {
  const kept = pace.get(sentPaceKey);
  if (!Array.isArray(kept)) {
    return { recent: [], expired: kept !== undefined };
  }
  const since = now - deliveryPaceMs;
  const recent = kept
    .filter(
      (at): at is number =>
        typeof at === "number" && Number.isFinite(at) && at > since
    )
    .toSorted((a, b) => a - b);
  return { recent, expired: recent.length !== kept.length };
};

/** Writes `recent` back to `pace`, removing the key once empty. */
const writeSent = (pace: WebhookPaceStore, recent: readonly number[]): void => {
  if (recent.length === 0) {
    pace.delete(sentPaceKey);
  } else {
    pace.put(sentPaceKey, recent);
  }
};

/**
 * Reserves one outbound place at `at` in `pace`, pruning older entries: returns
 * `false` when `deliveriesPerDrain` attempts already fall within `deliveryPaceMs`.
 */
const tryReserveSend = (pace: WebhookPaceStore, at: number): boolean => {
  const { recent } = recentSent(pace, at);
  if (recent.length >= deliveriesPerDrain) {
    return false;
  }
  recent.push(at);
  pace.put(sentPaceKey, recent);
  return true;
};

/**
 * The clock's task: a drain of what may still be sent, and when the next one
 * comes, where that is before the next minute: while any webhook that may
 * be tried in this minute (`webhooksDue`) has more waiting.
 *
 * All webhooks together are sent at most `deliveriesPerDrain` attempts in any
 * `deliveryPaceMs`, by every drain, the minute's own too: no faster than by
 * the minute alone, so a receiver's own limit is met no sooner. Kept on the
 * clock's own durable `kv`, reserved synchronously right before `webhookPost`,
 * so a retried delivery overwriting its row, a removed webhook deleting its
 * rows, a stale task resuming late, or an eviction of the clock never exceeds
 * the allowance. When no place is left, the drain is skipped and the next wake
 * waits until the oldest counted attempt ages out instead of polling every few
 * seconds.
 */
export const sendDueWebhooks = async (
  env: Env,
  pace: WebhookPaceStore
): Promise<Date | undefined> => {
  const before = recentSent(pace, Date.now());
  if (before.expired) {
    writeSent(pace, before.recent);
  }
  const turns = deliveriesPerDrain - before.recent.length;
  if (turns > 0) {
    await drainWebhookDeliveries(env, {
      turns,
      reserveSend: (at) => tryReserveSend(pace, at),
    });
  }
  const { healthy, failing } = await webhooksDue(env);
  if (healthy.length + failing.length === 0) {
    return undefined;
  }
  const now = Date.now();
  const { recent } = recentSent(pace, now);
  const soonest = now + clockSoonGapMs;
  if (recent.length >= deliveriesPerDrain) {
    const oldest = recent[recent.length - deliveriesPerDrain];
    if (oldest !== undefined) {
      return new Date(Math.max(soonest, oldest + deliveryPaceMs));
    }
  }
  return new Date(soonest);
};

/** A signed-in person's `apps.webhooks`. */
export class AppWebhooksRpc extends CoreRpcTarget implements AppWebhooksApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(app: string): Promise<AppWebhook[]> {
    return await withPerson(
      this.#check,
      async (by) => await listWebhooks(this.#env, by, app)
    );
  }

  async add(
    app: string,
    webhook: AppWebhookInput
  ): Promise<{ webhook: AppWebhook; secret: string }> {
    return await withPerson(
      this.#check,
      async (by) => await addWebhook(this.#env, by, app, webhook)
    );
  }

  async approve(app: string, webhook: string): Promise<AppWebhook> {
    return await withPerson(
      this.#check,
      async (by) => await approveWebhook(this.#env, by, app, webhook)
    );
  }

  async remove(app: string, webhook: string): Promise<void> {
    await withPerson(this.#check, async (by) => {
      await removeWebhook(this.#env, by, app, webhook);
    });
  }
}
