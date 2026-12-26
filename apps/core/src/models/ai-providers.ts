import {
  aiKeyErrors,
  aiKeyIdSchema,
  aiKeyRevisionSchema,
  aiModelChoiceSchema,
  aiProviderAddSchema,
  aiProviderErrors,
  aiProviders,
  aiProviderUpdateSchema,
  aiSmallModelSchema,
  aiSourceSchema,
  featuredModels,
  graspAi,
  organizationProviderIds,
  platformRouteOf,
  providerTroubles,
} from "@grasp-os/shared/ai-providers";
import type {
  AiModelChoiceNow,
  AiPlatformUse,
  AiProviderAdd,
  AiProviderAdded,
  AiProviderId,
  AiProviderKey,
  AiProviderKeyCheck,
  AiProviderListed,
  AiProviderModel,
  AiProviderRoutes,
  AiProvidersApi,
  AiProviderScope,
  AiProvidersListing,
  AiProviderStatus,
  AiProviderTest,
  AiProviderUpdate,
  AiSource,
  GraspAiListed,
  GraspChatsBlocked,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { errorName, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { isAdmin, requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { drainConnectOutboxSoon } from "../audit-drains.ts";
import {
  auditedBatch,
  keepAuditEvent,
  outboxedIfChanged,
} from "../audit/outbox.ts";
import { orgSettings, providerHealth } from "../db/core/schema.ts";
import { stillAdminSql } from "../organization-admin.ts";
import { platformAi } from "../platform/platform-ai.ts";
import { usualHostsOf } from "../platform/platform-hosts.ts";
import { CoreRpcTarget } from "../rpc/rpc-target.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { wakeAiWaits } from "../workflows/ai-waits.ts";
import type { GraspAiModel } from "./ai-model-choice.ts";
import {
  aiModelsKind,
  aiRoutesOf,
  aiSmallModelKind,
  aiSourceKind,
  automaticSmallModelOf,
  choiceNow,
  choiceOf,
  graspAiAvailable,
  graspAiOf,
  graspSmallModelOf,
  isConnectedModel,
  isUsableSmallModel,
  organizationAiAllowed,
  readAiSettings,
  readStoredChoice,
  routeMatchesRef,
} from "./ai-model-choice.ts";
import { catalogModelsOf, parseModelRef } from "./catalog.ts";
import { canStart, quoteModel } from "./meter.ts";
import { models } from "./models.ts";
import { nanosPerDollar } from "./prices.ts";
import { graspAiMonth, spendMonth } from "./spend.ts";
import { healthKeyOf, keyReplaced, providerHealthOf } from "./usage.ts";
import type { ProviderHealth } from "./usage.ts";

// The organization's own AI providers, for its admins (@grasp-os/shared/
// ai-providers, `AiProvidersApi`): its keys, which live only in connect,
// sealed (connect's ai-provider-keys.ts), and the models its calls use, which
// core's model gateway routes by (models.ts, ai-model-choice.ts). Its
// admins read and change them (a Grasp staff member's every view is
// audited, audit/staff-audit.ts). Threat model, and how
// each is closed:
//
// - A key kept, logged or answered by core: `add` hands it straight to
//   connect and keeps nothing; nothing here logs a request, an error's
//   message or a parse's issues (which would quote it), and what connect
//   answers is only ever a mask (`…a3f2`).
// - A key that reaches somewhere other than its provider: an
//   OpenAI-compatible endpoint's base URL is checked by connect when it is
//   saved (no private, internal or metadata address, HTTPS only) and again
//   on every request, and is sealed with the key, which is only ever sent
//   there.
// - Someone other than the organization's own admins changing whose key
//   pays: every change requires one, checked again
//   against the members table as it is made (a session's role may be a
//   few minutes old), and is audited in their name with the provider and
//   never the key: by connect, in the same write as the key's change, so
//   a key never changes unrecorded.
// - A stale page after staff revoked access: check access in the same
//   statement as each settings write, immediately before sending a key
//   to connect, and on every call through the gateway.
// - A failure that quotes what was written: an error connect didn't name
//   (a database's, which quotes its query's values) is answered as
//   `ai_provider.failed`, never passed on.
// - A test that bypasses the gateway: it is one tiny call through the
//   model gateway like any other, judged by the rules, recorded and
//   audited.

/** The line a provider's test asks: no one's data. */
const testLine = "Reply with the single word OK.";

/** How long a test may take. */
const testTimeoutMs = 30_000;

/** Only the organization's admins change its providers. */
const requireOwnAdmin = (by: Identity): void => {
  if (!isAdmin(by.role)) {
    log.warn("ai_provider.refused", { actor: by.userId });
    throw roleErrors.create("role.forbidden");
  }
};

/** Choosing Grasp AI remains possible when staff have revoked access to shared keys. */
const mayManageProviders = (env: Env, by: Identity, useGrasp = false) =>
  and(
    stillAdminSql(env, by),
    useGrasp ? undefined : organizationAiAllowed(env)
  );

/** Check the current role and access before using connect, even on an open session. */
const requireOwnAdminNow = async (env: Env, by: Identity): Promise<void> => {
  requireOwnAdmin(by);
  const still = await drizzle(env.DB).get<{ admin: number }>(
    sql`SELECT ${mayManageProviders(env, by)} AS admin`
  );
  if (still.admin !== 1) {
    log.warn("ai_provider.refused", { actor: by.userId });
    throw roleErrors.create("role.forbidden");
  }
};

/** The organization scope passed to Connect's unified AI key API. */
const orgScope: AiProviderScope = { scope: "organization" };

/** A provider's status from its recorded health, by the organization's key. */
const statusOf = (
  health: readonly ProviderHealth[],
  key: Pick<AiProviderKey, "id" | "provider">
): AiProviderStatus | null => {
  const healthProvider = healthKeyOf(key.provider, key.id);
  const found = health.find(
    (row) =>
      row.provider === healthProvider && row.credential === "organization"
  );
  return found === undefined
    ? null
    : {
        lastOkAt: found.lastOkAt,
        lastFailedAt: found.lastFailedAt,
        lastFailure: found.lastFailure,
        lastStatus: found.lastStatus,
        failingClass:
          z.enum(providerTroubles).safeParse(found.failingClass).data ?? null,
        failingSince: found.failingSince,
      };
};

/**
 * Shared formatter for a saved key (organization or personal), as settings
 * pages see it. Custom endpoints show their chosen display `label`.
 */
export const listedAiProviderKey = (
  key: AiProviderKey,
  health: readonly ProviderHealth[],
  modelsOf: (
    provider: OrganizationProviderId
  ) => AiProviderModel[] = catalogModelsOf
): AiProviderListed => ({
  ...key,
  label:
    key.provider === "openai-compatible" && key.label !== null
      ? key.label
      : aiProviders[key.provider].label,
  whereItRuns:
    key.baseUrl === null
      ? aiProviders[key.provider].whereItRuns
      : `${aiProviders[key.provider].whereItRuns}: ${new URL(key.baseUrl).hostname}`,
  status: health.length === 0 ? null : statusOf(health, key),
  models: modelsOf(key.provider),
});

/** Every provider an admin or member can add, with where it runs and its catalog models. */
export const offeredAiProviders = (
  modelsOf: (
    provider: OrganizationProviderId
  ) => AiProviderModel[] = catalogModelsOf
): AiProvidersListing["offered"] =>
  organizationProviderIds.map((provider) => ({
    provider,
    label: aiProviders[provider].label,
    whereItRuns: aiProviders[provider].whereItRuns,
    models: modelsOf(provider),
  }));

/** The first featured catalog model of `listedProvider`, or null for custom endpoints. */
export const startingModelFor = (
  listedProvider: Pick<AiProviderListed, "provider" | "models">
): AiProviderModel | null => {
  const { provider, models: offered } = listedProvider;
  const first = featuredModels[provider].find((id) =>
    offered.some(({ model }) => model === id)
  );
  return offered.find(({ model }) => model === first) ?? null;
};

/** Connect's refusal of a key, in the words of this API. */
export const providerKeyRefusal = (error: unknown): Error => {
  const code = aiKeyErrors.codeOf(error);
  if (code === "ai_key.refused") {
    return aiProviderErrors.create("ai_provider.key_refused");
  }
  if (code === "ai_key.check_unavailable") {
    return aiProviderErrors.create("ai_provider.check_unavailable");
  }
  if (code === "ai_key.other_provider") {
    return aiProviderErrors.create("ai_provider.key_other_provider");
  }
  if (code === "ai_key.changed") {
    return aiProviderErrors.create("ai_provider.key_changed");
  }
  if (code === "ai_key.endpoint_refused") {
    return aiProviderErrors.create("ai_provider.endpoint_refused");
  }
  if (code === "ai_key.vault_unavailable") {
    return aiProviderErrors.create("ai_provider.vault_unavailable");
  }
  if (code === "ai_key.invalid") {
    return aiProviderErrors.create("ai_provider.invalid");
  }
  // Anything else, connect's `ai_key.failed` or an error it didn't name,
  // is never passed on: a database error's message quotes its query's
  // values, a sealed key and its mask among them. By its kind alone.
  log.error("ai_provider.write_failed", {
    error: error instanceof Error ? error.name : "unknown",
  });
  return aiProviderErrors.create("ai_provider.failed");
};

/**
 * Shared check-then-save flow for both organization and personal keys:
 * validates the payload, checks the key live with its provider via Connect,
 * re-verifies authorization after the slow check, and commits with CAS on
 * `check.replaces`.
 */
export const checkAndSaveAiProviderKey = async (
  env: Env,
  scope: AiProviderScope,
  actor: AuditActor,
  request: unknown,
  recheckAuth: () => Promise<void>
): Promise<{ saved: AiProviderKey; checked: boolean }> => {
  const parsed = aiProviderAddSchema.safeParse(request);
  if (!parsed.success) {
    throw aiProviderErrors.create(
      parsed.error.issues.some((issue) => issue.path[0] === "key")
        ? "ai_provider.key_refused"
        : "ai_provider.invalid"
    );
  }
  const add = parsed.data;
  let check: AiProviderKeyCheck;
  try {
    check = await env.CONNECT.checkAiProviderKey(scope, add);
  } catch (error) {
    throw providerKeyRefusal(error);
  }
  await recheckAuth();
  let saved: AiProviderKey;
  try {
    saved = await env.CONNECT.saveAiProviderKey(
      scope,
      add,
      actor,
      check.replaces
    );
  } catch (error) {
    throw providerKeyRefusal(error);
  }
  drainConnectOutboxSoon(env);
  return { saved, checked: check.proven };
};

/** Shared metadata update for an OpenAI-compatible endpoint (label / output limit). */
export const updateAiProviderKeyMetadata = async (
  env: Env,
  scope: AiProviderScope,
  actor: AuditActor,
  request: unknown
): Promise<AiProviderKey> => {
  const parsed = aiProviderUpdateSchema.safeParse(request);
  if (!parsed.success) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  let saved: AiProviderKey | null;
  try {
    saved = await env.CONNECT.updateAiProviderKey(scope, parsed.data, actor);
  } catch (error) {
    throw providerKeyRefusal(error);
  }
  if (saved === null) {
    throw aiProviderErrors.create("ai_provider.key_changed");
  }
  drainConnectOutboxSoon(env);
  return saved;
};

/** Shared removal of one key by ID (with optional revision CAS). */
export const removeSavedAiProviderKey = async (
  env: Env,
  scope: AiProviderScope,
  actor: AuditActor,
  keyId: unknown,
  revision: unknown
): Promise<boolean> => {
  const parsedId = aiKeyIdSchema.safeParse(keyId);
  const parsedRev = aiKeyRevisionSchema.optional().safeParse(revision);
  if (!parsedId.success || !parsedRev.success) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  let removed: boolean;
  try {
    removed = await env.CONNECT.removeAiProviderKey(
      scope,
      parsedId.data,
      actor,
      parsedRev.data
    );
  } catch (error) {
    throw providerKeyRefusal(error);
  }
  if (removed) {
    drainConnectOutboxSoon(env);
  }
  return removed;
};

/** The model a test of `key` asks: the one named, or its provider's small model. */
export const testModelForKey = (
  key: Pick<AiProviderKey, "id" | "provider">,
  model: string | undefined
): string => {
  const named = model ?? aiProviders[key.provider].smallModel;
  const ref = named === undefined ? undefined : parseModelRef(named);
  if (named === undefined || ref === undefined || !routeMatchesRef(key, ref)) {
    throw aiProviderErrors.create("ai_provider.model_unavailable");
  }
  return named;
};

/** Shared live test call through the model gateway for one saved key (org or personal). */
export const runAiProviderKeyTest = async (
  env: Env,
  target:
    | { credential: "organization"; keyId: string }
    | { credential: "personal"; userId: string; keyId: string },
  key: Pick<AiProviderKey, "id" | "provider">,
  actor: AuditActor,
  model: string | undefined
): Promise<AiProviderTest> => {
  const asked = testModelForKey(key, model);
  let outcome: AiProviderTest = { ok: true, model: asked };
  try {
    await models(env).providerTest(
      {
        model: asked,
        purpose: "ai_provider.test",
        trigger: actor,
        work: { platform: "provider_test" },
        input: testLine,
        timeoutMs: testTimeoutMs,
        providerRetries: false,
      },
      target
    );
  } catch (error) {
    const code = modelErrors.codeOf(error);
    if (code === undefined) {
      throw error;
    }
    outcome = { ok: false, model: asked, code };
  }
  return outcome;
};

/**
 * `provider` as the listing names it, on Grasp's own key: its name, and
 * where it runs, its EU data residency host where it has one
 * (`platformRouteOf`).
 */
const platformProvider = (
  env: Env,
  provider: AiProviderId
): AiPlatformUse["provider"] => ({
  id: provider,
  label: aiProviders[provider].label,
  whereItRuns:
    platformRouteOf(provider, usualHostsOf(env))?.whereItRuns ??
    aiProviders[provider].whereItRuns,
});

/**
 * Who handles Grasp's own AI features for this deployment (platform/platform-ai.ts),
 * on Grasp's keys whatever the organization connected: its admins can't
 * switch them off here, but they see where that data goes.
 */
const platformUses = (env: Env): AiPlatformUse[] => {
  const { transcription, speech, agent, opportunityMap } = platformAi;
  return [
    {
      feature: "transcription",
      provider: platformProvider(env, transcription.provider),
    },
    { feature: "speech", provider: platformProvider(env, speech.provider) },
    // An interview's live conversation: its audio goes from the browser
    // to the provider directly.
    {
      feature: "conversation",
      provider: platformProvider(env, agent.provider),
    },
    // The opportunity map Grasp's staff ask for, written from what the
    // company reads of its interviews.
    {
      feature: "opportunity_map",
      provider: platformProvider(env, opportunityMap.provider),
    },
  ];
};

/** `model` as the catalog names it: none once it no longer lists it. */
const namedOf = ({ provider, model }: GraspAiModel) =>
  catalogModelsOf(provider).find((each) => each.model === model);

/**
 * Whether a chat on `model` can start is the gateway's own check
 * (`canStart`); its quote against the month only says why one can't.
 */
const chatsBlockedOn = async (
  env: Env,
  model: string,
  { spentUsd, limitUsd }: GraspAiListed["month"]
): Promise<GraspChatsBlocked | null> => {
  const ref = parseModelRef(model);
  if (ref === undefined || (await canStart(env, ref))) {
    return null;
  }
  const chatUsd = quoteModel(ref).reservedNanos / nanosPerDollar;
  if (chatUsd > limitUsd) {
    return "limit";
  }
  return spentUsd + chatUsd > limitUsd ? "spent" : "held";
};

/**
 * The model Grasp's AI runs on (the one Grasp's staff chose, `chosen`,
 * where it runs here); where Grasp has no key for it, the first it would
 * run on, not `available`.
 */
const graspRunsOn = (routes: AiProviderRoutes, chosen: string | null) => {
  const here = graspAiOf(routes, chosen);
  return { available: here !== undefined, grasp: here ?? graspAi.models[0] };
};

/** Why a new chat on Grasp's AI can't start, or null while one can. */
export const graspChatsBlocked = async (
  env: Env,
  chosen: string | null,
  month: GraspAiListed["month"]
): Promise<GraspChatsBlocked | null> => {
  const { grasp } = graspRunsOn(await env.CONNECT.aiProviderRoutes(), chosen);
  return await chatsBlockedOn(env, grasp.model, month);
};

/**
 * Grasp's AI as an organization's admins see it: its one model (the one
 * Grasp's staff chose, `chosen`, where it runs here), the one its small
 * tasks go to, where it runs, and whether it can be chosen here.
 */
const graspListed = async (
  env: Env,
  routes: AiProviderRoutes,
  chosen: string | null,
  month: GraspAiListed["month"]
): Promise<GraspAiListed> => {
  const { available, grasp } = graspRunsOn(routes, chosen);
  const model = namedOf(grasp);
  const small = graspSmallModelOf(routes, grasp);
  return {
    available: model !== undefined && available,
    model: model ?? { model: grasp.model, name: grasp.model },
    small: namedOf(small) ?? { model: small.model, name: small.model },
    whereItRuns:
      platformRouteOf(grasp.provider, usualHostsOf(env))?.whereItRuns ??
      aiProviders[grasp.provider].whereItRuns,
    month,
    chatsBlocked: await chatsBlockedOn(env, grasp.model, month),
  };
};

/** The organization's providers, as its admins see them. */
const listing = async (env: Env): Promise<AiProvidersListing> => {
  const [keys, health, settings, routes, month] = await Promise.all([
    env.CONNECT.aiProviderKeys(orgScope),
    providerHealthOf(env),
    readAiSettings(env),
    env.CONNECT.aiProviderRoutes(),
    graspAiMonth(env, spendMonth(env)),
  ]);
  return {
    access: settings.access,
    source: settings.source,
    grasp: await graspListed(env, routes, settings.grasp, month),
    providers: settings.access.organization
      ? keys.map((key) => listedAiProviderKey(key, health))
      : [],
    offered: settings.access.organization ? offeredAiProviders() : [],
    // As it stands: never a model of a provider or endpoint no longer connected.
    choice: choiceOf(keys, settings.choice),
    small: {
      chosen: settings.small,
      usable:
        settings.small !== null && isUsableSmallModel(routes, settings.small),
      automatic: automaticSmallModelOf(routes, settings.choice) ?? null,
    },
    platform: platformUses(env),
  };
};

/** One tiny call to the connected key through the gateway, audited. */
const testProvider = async (
  env: Env,
  by: Identity,
  keyId: unknown,
  model: unknown
): Promise<AiProviderTest> => {
  await requireOwnAdminNow(env, by);
  const parsedKeyId = aiKeyIdSchema.safeParse(keyId);
  if (
    !parsedKeyId.success ||
    (model !== undefined && typeof model !== "string")
  ) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  const routes = await aiRoutesOf(env);
  const connected = routes.organization.find(
    (route) => route.id === parsedKeyId.data
  );
  if (connected === undefined) {
    throw aiProviderErrors.create("ai_provider.not_connected");
  }
  const outcome = await runAiProviderKeyTest(
    env,
    { credential: "organization", keyId: connected.id },
    connected,
    actorOf(by),
    model
  );
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: actorOf(by),
    action: "ai_provider.tested",
    target: { type: "ai_provider", id: connected.id },
    detail: {
      provider: connected.provider,
      model: outcome.model,
      ok: outcome.ok,
      code: outcome.ok ? null : outcome.code,
    },
  });
  return outcome;
};

/**
 * Keeps `value` as the organization's setting of `kind` while `by` is
 * still one of its admins: the write and its audit event (`event`, in
 * their name) in one batch. Only while `condition` holds, on insert as
 * well as update. Whether it changed.
 */
const writeSetting = async (
  env: Env,
  by: Identity,
  kind: string,
  value: string,
  event: Pick<AuditEntry, "action" | "detail">,
  options?: { condition?: SQL; useGrasp?: boolean }
): Promise<boolean> => {
  const now = Date.now();
  const db = drizzle(env.DB);
  // A row only while they are still an admin; written only while it
  // differs, so the same setting twice records one change.
  const authorized = mayManageProviders(env, by, options?.useGrasp);
  const whileAdmin = db
    .select({
      kind: sql<string>`${kind}`.as("kind"),
      value: sql<string>`${value}`.as("value"),
      updatedAt: sql<Date>`${now}`.as("updated_at"),
    })
    .from(sql`(SELECT 1)`)
    .where(and(authorized, options?.condition));
  const [written] = await auditedBatch(env, db, [
    db
      .insert(orgSettings)
      .select(whileAdmin)
      .onConflictDoUpdate({
        target: orgSettings.kind,
        set: { value, updatedAt: new Date(now) },
        setWhere: sql`${orgSettings.value} <> ${value}`,
      }),
    outboxedIfChanged(db, {
      ...event,
      actor: actorOf(by),
      target: { type: "organization_ai", id: kind },
    }),
  ]);
  if (written.meta.changes > 0) {
    return true;
  }
  const still = await db.get<{ admin: number }>(
    sql`SELECT ${authorized} AS admin`
  );
  if (still.admin !== 1) {
    throw roleErrors.create("role.forbidden");
  }
  return false;
};

// A scalar subquery yields NULL when the row is absent. SQLite's IS
// compares that case too, so two first keys cannot overwrite each other.
const storedChoiceValue = sql`(SELECT ${orgSettings.value} FROM ${orgSettings} WHERE ${orgSettings.kind} = ${aiModelsKind})`;

const writeChoice = async (
  env: Env,
  by: Identity,
  choice: AiModelChoiceNow,
  condition?: SQL
): Promise<boolean> =>
  await writeSetting(
    env,
    by,
    aiModelsKind,
    JSON.stringify(choice),
    {
      action: "ai_provider.models_set",
      detail: {
        defaultModel: choice.defaultModel,
        fallbacks: choice.fallbacks.join(" "),
      },
    },
    { condition }
  );

/** Recompute over the latest choice whenever another admin got there first. */
const choiceAttempts = 5;

const reviseChoice = async (
  env: Env,
  by: Identity,
  revise: (
    choice: AiModelChoiceNow | null,
    routes: AiProviderRoutes
  ) => AiModelChoiceNow | null
): Promise<boolean> => {
  for (let attempt = 0; attempt < choiceAttempts; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- again only after a conflict
    const stored = await readStoredChoice(env);
    // oxlint-disable-next-line no-await-in-loop -- again only after a conflict
    const next = revise(stored?.choice ?? null, await aiRoutesOf(env));
    if (
      next === null ||
      JSON.stringify(next) === JSON.stringify(stored?.choice)
    ) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- again only after a conflict
    const written = await writeChoice(
      env,
      by,
      next,
      sql`${storedChoiceValue} IS ${stored?.value ?? null}`
    );
    if (written) {
      return true;
    }
  }
  log.error("ai_models.choice_conflict", { attempts: choiceAttempts });
  throw aiProviderErrors.create("ai_provider.failed");
};

/** Take out models of providers no longer connected, including a removed default. */
const pruneChoice = async (env: Env, by: Identity): Promise<void> => {
  await reviseChoice(env, by, (choice, routes) => choiceNow(routes, choice));
};

/**
 * The provider's first featured model becomes the default while none is
 * chosen, so chats answer once a key is in; a custom endpoint's models are
 * named by the organization. A chosen default stays, and nothing is added
 * to the fallbacks: where a chat may go is an admin's choice to make.
 */
const addStartingModel = async (
  env: Env,
  by: Identity,
  listedProvider: AiProviderListed
): Promise<AiProviderModel | null> => {
  const starting = startingModelFor(listedProvider);
  if (starting === null) {
    return null;
  }
  const added = await reviseChoice(env, by, (choice, routes) => {
    if (!isConnectedModel(routes, starting.model)) {
      return null;
    }
    const { defaultModel, fallbacks } = choiceNow(routes, choice) ?? {
      defaultModel: null,
      fallbacks: [],
    };
    if (defaultModel !== null) {
      return null;
    }
    return {
      defaultModel: starting.model,
      fallbacks: fallbacks.filter((id) => id !== starting.model),
    };
  });
  if (!added) {
    return null;
  }
  // As for a manual choice, a provider may have gone during the write.
  await pruneChoice(env, by);
  return starting;
};

/** Check before replacing the key. A slow check may outlive admin rights. */
const addProvider = async (
  env: Env,
  by: Identity,
  request: unknown
): Promise<AiProviderAdded> => {
  await requireOwnAdminNow(env, by);
  const { saved, checked } = await checkAndSaveAiProviderKey(
    env,
    orgScope,
    actorOf(by),
    request,
    async () => {
      await requireOwnAdminNow(env, by);
    }
  );
  try {
    await keyReplaced(env, healthKeyOf(saved.provider, saved.id));
    const provider = listedAiProviderKey(saved, await providerHealthOf(env));
    const addedModel = await addStartingModel(env, by, provider);
    return { ...provider, addedModel, checked };
  } catch (error) {
    // Connect already committed its key and audit. Never roll them back.
    // The error's name alone: nothing here quotes the key.
    log.error("ai_provider.model_setup_failed", {
      provider: saved.provider,
      errorName: errorName(error),
    });
    throw aiProviderErrors.create("ai_provider.model_setup_failed");
  } finally {
    await wakeAiWaits(env);
  }
};

/** Updates an OpenAI-compatible endpoint's label or output limit. */
const updateProvider = async (
  env: Env,
  by: Identity,
  request: unknown
): Promise<AiProviderListed> => {
  await requireOwnAdminNow(env, by);
  const saved = await updateAiProviderKeyMetadata(
    env,
    orgScope,
    actorOf(by),
    request
  );
  return listedAiProviderKey(saved, await providerHealthOf(env));
};

/**
 * Sets the organization's models, each one of a provider it connected,
 * while `by` is one of its own admins: the write and its audit event in
 * one batch, recorded only when it changed.
 */
const setModels = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<void> => {
  await requireOwnAdminNow(env, by);
  const parsed = aiModelChoiceSchema.safeParse(input);
  if (!parsed.success) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  const routes = await aiRoutesOf(env);
  const { defaultModel } = parsed.data;
  const fallbacks = [...new Set(parsed.data.fallbacks)].filter(
    (model) => model !== defaultModel
  );
  if (
    ![defaultModel, ...fallbacks].every((model) =>
      isConnectedModel(routes, model)
    )
  ) {
    throw aiProviderErrors.create("ai_provider.model_unavailable");
  }
  await writeChoice(env, by, { defaultModel, fallbacks });
  // A provider removed since the check above leaves none of its models.
  await pruneChoice(env, by);
};

/**
 * Removes one key from connect, which audits it in the same write when it
 * existed, in the admin's name. With `revision`, only while that revision is
 * still current: one another admin updated since is kept.
 */
const removeProvider = async (
  env: Env,
  by: Identity,
  keyId: unknown,
  revision: unknown
): Promise<void> => {
  await requireOwnAdminNow(env, by);
  const removed = await removeSavedAiProviderKey(
    env,
    orgScope,
    actorOf(by),
    keyId,
    revision
  );
  if (removed && typeof keyId === "string") {
    // Drop any per-endpoint health row so a deleted custom endpoint never
    // leaves stale health behind.
    await drizzle(env.DB)
      .delete(providerHealth)
      .where(
        and(
          eq(providerHealth.provider, healthKeyOf("openai-compatible", keyId)),
          eq(providerHealth.credential, "organization")
        )
      );
  }
  // Its models go from the choice too, so none is offered or saved again.
  await pruneChoice(env, by);
};

/**
 * Sets whose key the organization's AI runs on, while `by` is one of its
 * admins. Grasp's AI only where this deployment has Grasp's key for it.
 * The write and its audit event in one batch, recorded only when it
 * changed. Every workflow run held for a working key tries again at once:
 * on the key now chosen.
 */
const setSource = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<void> => {
  requireOwnAdmin(by);
  const parsed = aiSourceSchema.safeParse(input);
  if (!parsed.success) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  const source = parsed.data;
  if (source === "grasp" && !graspAiAvailable(await aiRoutesOf(env))) {
    throw aiProviderErrors.create("ai_provider.grasp_unavailable");
  }
  const changed = await writeSetting(
    env,
    by,
    aiSourceKind,
    JSON.stringify({ source }),
    { action: "ai_provider.source_set", detail: { source } },
    { useGrasp: source === "grasp" }
  );
  if (changed) {
    await wakeAiWaits(env);
  }
};

/**
 * Sets the model for small tasks of core's own (a chat's title), while
 * `by` is one of its own admins: one of a provider it connected and still
 * offered (`isUsableSmallModel`), or none for Automatic. Kept as chosen as
 * providers come and go: while it isn't usable, Automatic's model is used
 * (`smallModelOf`). Audited, recorded only when it changed.
 */
const setSmallModel = async (
  env: Env,
  by: Identity,
  input: unknown
): Promise<void> => {
  await requireOwnAdminNow(env, by);
  const parsed = aiSmallModelSchema.safeParse(input);
  if (!parsed.success) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  const model = parsed.data;
  if (model !== null && !isUsableSmallModel(await aiRoutesOf(env), model)) {
    throw aiProviderErrors.create("ai_provider.model_unavailable");
  }
  await writeSetting(env, by, aiSmallModelKind, JSON.stringify({ model }), {
    action: "ai_provider.small_model_set",
    detail: { model: model ?? "automatic" },
  });
};

/** The organization's AI providers over `/rpc`, for admins. */
export class AiProvidersRpc extends CoreRpcTarget implements AiProvidersApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<AiProvidersListing> {
    return await withPerson(this.#check, async (person) => {
      requireAdmin(person);
      return await listing(this.#env);
    });
  }

  async add(request: AiProviderAdd): Promise<AiProviderAdded> {
    return await withPerson(
      this.#check,
      async (person) => await addProvider(this.#env, person, request)
    );
  }

  async update(request: AiProviderUpdate): Promise<AiProviderListed> {
    return await withPerson(
      this.#check,
      async (person) => await updateProvider(this.#env, person, request)
    );
  }

  async test(keyId: string, model?: string): Promise<AiProviderTest> {
    return await withPerson(
      this.#check,
      async (person) => await testProvider(this.#env, person, keyId, model)
    );
  }

  async setModels(choice: z.input<typeof aiModelChoiceSchema>): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await setModels(this.#env, person, choice);
    });
  }

  async setSmallModel(model: string | null): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await setSmallModel(this.#env, person, model);
    });
  }

  async remove(keyId: string, revision?: string): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await removeProvider(this.#env, person, keyId, revision);
    });
  }

  async setSource(source: AiSource): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await setSource(this.#env, person, source);
    });
  }
}
