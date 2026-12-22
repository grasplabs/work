import {
  aiKeyErrors,
  aiKeySavedAtSchema,
  aiModelChoiceSchema,
  aiProviderAddSchema,
  aiProviderErrors,
  aiSmallModelSchema,
  aiSourceSchema,
  featuredModels,
  graspAi,
  organizationProviderIdSchema,
  organizationProviderIds,
  aiProviders,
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
  AiProvidersListing,
  AiProviderStatus,
  AiProviderTest,
  AiSource,
  GraspAiListed,
  GraspChatsBlocked,
} from "@grasp-os/shared/ai-providers";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { errorName, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { isAdmin, requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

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
} from "./ai-model-choice.ts";
import { drainConnectOutboxSoon } from "./audit-drains.ts";
import {
  auditedBatch,
  keepAuditEvent,
  outboxedIfChanged,
} from "./audit-outbox.ts";
import { activeMember } from "./auth/auth.ts";
import { orgSettings } from "./db/core/schema.ts";
import { catalogModelsOf, parseModelRef } from "./model-catalog.ts";
import { canStart, quoteModel } from "./model-meter.ts";
import { nanosPerDollar } from "./model-prices.ts";
import { graspAiMonth, spendMonth } from "./model-spend.ts";
import { keyReplaced, providerHealthOf } from "./model-usage.ts";
import type { ProviderHealth } from "./model-usage.ts";
import { models } from "./models.ts";
import { platformAi } from "./platform-ai.ts";
import { usualHostsOf } from "./platform-hosts.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";
import { wakeAiWaits } from "./workflows/ai-waits.ts";

// The organization's own AI providers, for its admins (@grasp-os/shared/
// ai-providers, `AiProvidersApi`): its keys, which live only in connect,
// sealed (connect's ai-providers.ts), and the models its calls use, which
// core's model gateway routes by (models.ts, ai-model-choice.ts). Its
// admins read and change them (a Grasp staff member's every view is
// audited, staff-audit.ts). Threat model, and how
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
    activeMember(env, by.userId, ["admin"]),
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

/** A provider's status from its recorded health, by the organization's key. */
const statusOf = (
  health: readonly ProviderHealth[],
  provider: AiProviderId
): AiProviderStatus | null => {
  const found = health.find(
    (row) => row.provider === provider && row.credential === "organization"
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

/** A key connect keeps, as its admins see it. */
const listed = (
  key: AiProviderKey,
  health: readonly ProviderHealth[]
): AiProviderListed => ({
  ...key,
  label: aiProviders[key.provider].label,
  whereItRuns:
    key.baseUrl === null
      ? aiProviders[key.provider].whereItRuns
      : `${aiProviders[key.provider].whereItRuns}: ${new URL(key.baseUrl).hostname}`,
  status: statusOf(health, key.provider),
  models: catalogModelsOf(key.provider),
});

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
 * Who handles Grasp's own AI features for this deployment (platform-ai.ts),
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
  // Where Grasp has no key for it, the first it would run on, shown as not available.
  const here = graspAiOf(routes, chosen);
  const grasp = here ?? graspAi.models[0];
  const model = namedOf(grasp);
  const small = graspSmallModelOf(routes, grasp);
  return {
    available: model !== undefined && here !== undefined,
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
    env.CONNECT.aiProviderKeys(),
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
      ? keys.map((key) => listed(key, health))
      : [],
    offered: settings.access.organization
      ? organizationProviderIds.map((provider) => ({
          provider,
          label: aiProviders[provider].label,
          whereItRuns: aiProviders[provider].whereItRuns,
          models: catalogModelsOf(provider),
        }))
      : [],
    // As it stands: never a model of a provider no longer connected.
    choice: choiceOf(
      keys.map(({ provider }) => provider),
      settings.choice
    ),
    small: {
      chosen: settings.small,
      usable:
        settings.small !== null && isUsableSmallModel(routes, settings.small),
      automatic: automaticSmallModelOf(routes, settings.choice) ?? null,
    },
    platform: platformUses(env),
  };
};

/** The model a test of `provider` asks: the one named, or its small model. */
const testModelOf = (
  provider: AiProviderId,
  model: string | undefined
): string => {
  const named = model ?? aiProviders[provider].smallModel;
  if (named === undefined || parseModelRef(named)?.provider !== provider) {
    throw aiProviderErrors.create("ai_provider.model_unavailable");
  }
  return named;
};

/** One tiny call to the provider through the gateway, audited. */
const testProvider = async (
  env: Env,
  by: Identity,
  provider: unknown,
  model: unknown
): Promise<AiProviderTest> => {
  await requireOwnAdminNow(env, by);
  const parsedProvider = organizationProviderIdSchema.safeParse(provider);
  if (
    !parsedProvider.success ||
    (model !== undefined && typeof model !== "string")
  ) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  const routes = await aiRoutesOf(env);
  if (
    !routes.organization.some(({ provider: id }) => id === parsedProvider.data)
  ) {
    throw aiProviderErrors.create("ai_provider.not_connected");
  }
  const asked = testModelOf(parsedProvider.data, model);
  let outcome: AiProviderTest = { ok: true, model: asked };
  try {
    await models(env).providerTest(
      {
        model: asked,
        purpose: "ai_provider.test",
        trigger: actorOf(by),
        work: { platform: "provider_test" },
        input: testLine,
        timeoutMs: testTimeoutMs,
        providerRetries: false,
      },
      parsedProvider.data
    );
  } catch (error) {
    const code = modelErrors.codeOf(error);
    if (code === undefined) {
      throw error;
    }
    outcome = { ok: false, model: asked, code };
  }
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: actorOf(by),
    action: "ai_provider.tested",
    target: { type: "ai_provider", id: parsedProvider.data },
    detail: {
      provider: parsedProvider.data,
      model: asked,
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
  const { provider, models: offered } = listedProvider;
  const first = featuredModels[provider].find((id) =>
    offered.some(({ model }) => model === id)
  );
  const starting = offered.find(({ model }) => model === first);
  if (starting === undefined) {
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
    check = await env.CONNECT.checkAiProviderKey(add);
  } catch (error) {
    throw providerKeyRefusal(error);
  }
  await requireOwnAdminNow(env, by);
  let saved: AiProviderKey;
  try {
    // Only over the key the check found: a slow check overwrites nothing.
    saved = await env.CONNECT.saveAiProviderKey(
      add,
      actorOf(by),
      check.replaces
    );
  } catch (error) {
    throw providerKeyRefusal(error);
  }
  drainConnectOutboxSoon(env);
  try {
    await keyReplaced(env, add.provider);
    const provider = listed(saved, await providerHealthOf(env));
    const addedModel = await addStartingModel(env, by, provider);
    return { ...provider, addedModel, checked: check.proven };
  } catch (error) {
    // Connect already committed its key and audit. Never roll them back.
    // The error's name alone: nothing here quotes the key.
    log.error("ai_provider.model_setup_failed", {
      provider: add.provider,
      errorName: errorName(error),
    });
    throw aiProviderErrors.create("ai_provider.model_setup_failed");
  } finally {
    await wakeAiWaits(env);
  }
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
 * Removes the provider's key from connect, which audits it in the same
 * write when it had one, in the admin's name. With `savedAt`, only the
 * key that save wrote: one another admin saved since is kept.
 */
const removeProvider = async (
  env: Env,
  by: Identity,
  provider: unknown,
  savedAt: unknown
): Promise<void> => {
  await requireOwnAdminNow(env, by);
  const parsed = organizationProviderIdSchema.safeParse(provider);
  const saved = aiKeySavedAtSchema.optional().safeParse(savedAt);
  if (!parsed.success || !saved.success) {
    throw aiProviderErrors.create("ai_provider.invalid");
  }
  let removed: boolean;
  try {
    removed = await env.CONNECT.removeAiProviderKey(
      parsed.data,
      actorOf(by),
      saved.data
    );
  } catch (error) {
    throw providerKeyRefusal(error);
  }
  if (removed) {
    drainConnectOutboxSoon(env);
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

  async test(provider: AiProviderId, model?: string): Promise<AiProviderTest> {
    return await withPerson(
      this.#check,
      async (person) => await testProvider(this.#env, person, provider, model)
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

  async remove(provider: AiProviderId, savedAt?: number): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await removeProvider(this.#env, person, provider, savedAt);
    });
  }

  async setSource(source: AiSource): Promise<void> {
    await withPerson(this.#check, async (person) => {
      await setSource(this.#env, person, source);
    });
  }
}
