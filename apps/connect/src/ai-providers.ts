import {
  agentConfigPath,
  agentConversationPath,
  agentSignedUrlQuery,
  agentTokenQuery,
  aiCredentialPlaceholder,
  aiGrantHeader,
  aiKeyErrors,
  aiKeyIdSchema,
  aiKeyRevisionSchema,
  aiProviderHost,
  aiProviderIds,
  aiProviderKeySaveSchema,
  aiProviders,
  aiProviderScopeSchema,
  aiProviderUpdateSchema,
  aiRefusedHeader,
  decisionModelId,
  decisionRouteOf,
  organizationProviderIdSchema,
  organizationProviderIds,
  platformHostOf,
  usualHostProviders,
} from "@grasp-os/shared/ai-providers";
import type {
  AiProviderId,
  AiProviderKey,
  AiProviderKeyCheck,
  AiProviderRoutes,
  AiProviderScope,
  AiRefusal,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { auditActorSchema, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { verifyModelGrant } from "@grasp-os/shared/capability";
import type { ModelGrantClaims } from "@grasp-os/shared/capability";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { boundedText } from "@grasp-os/shared/request-body";
import { and, eq, isNull, like, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { checkEndpoint } from "./ai-endpoint-guard.ts";
import type { EndpointPolicy } from "./ai-endpoint-guard.ts";
import { recordEventIf } from "./audit.ts";
import { aiProviderKeys, auditOutbox } from "./db/schema.ts";
import { decisionToken, forgetDecisionToken } from "./decision-token.ts";
import { erasureBegan } from "./erased-people.ts";
import { resealBatchSize, vaultFor } from "./vault.ts";

type ProviderClaims = Exclude<
  ModelGrantClaims,
  { provider: "vertex-decisions" }
>;

// The AI providers' credentials, and the one place a model request leaves
// for a provider with one. Core's model gateway decides each call, audits
// it and records what it used (core's models.ts); it runs pi's adapter for the provider's API with a fetch that
// hands each request here (`modelFetch`), with a grant it signed for that
// request (@grasp-os/shared/capability, `signModelGrant`). Connect adds the
// key and sends it. Core never holds a key.
//
// Three sources: the organization's own key per provider, a person's
// own key (both sealed here, src/vault.ts), and Grasp's own keys for
// platform features, as connect Worker secrets (`OPENAI_API_KEY` and the
// like, @grasp-os/shared/ai-providers). Threat model, and how each is
// closed:
//
// - A key leaks to core, the logs or the database: a key is sealed as soon
//   as it arrives, bound to its provider and, for a custom endpoint, its
//   base URL (a key moved to another row or another base URL doesn't
//   open), and never answered back: listings carry only a mask of its
//   last four characters (`…a3f2`). Nothing here logs a header, a body, a
//   URL's query, or an error's message (a database error's quotes its
//   query's values: the sealed key, its mask), only identifiers, statuses
//   and timings; a save or removal that fails is `ai_key.failed`, which
//   carries nothing of it.
// - A personal key used by another person or after a switch: core names
//   the authenticated person. Only a personal grant naming that owner,
//   provider and current enabled revision may use it. The vault binds all
//   three so swapping sealed rows never works. Organization listings and
//   routes read a different table, and audit events omit key metadata.
// - A key changed with no trace: a save or removal and its audit event
//   are one write (connect's audit outbox, which core drains), so one is
//   never kept without the other.
// - A wrong or dead key replacing a working one: a pasted key is asked
//   about first (`checkAiProviderKey`), by one read with no prompt, on the
//   route a saved key takes, redirects refused. The provider's body is read
//   only to tell why it refused and is never passed back, stored or logged;
//   the log keeps the provider, the outcome and the status. A key that
//   starts as only another provider's do is refused before it is sent.
//   Where the answer can't prove a key (a custom endpoint, whose list may
//   be public, missing or closed, or a key without permission to list
//   models) it is saved, and said to be saved without a check. A save that
//   follows a check writes only over the key the check found (`replaces`),
//   so a slow check never overwrites a newer key or brings back a removed one.
// - A key sent somewhere else: only to its provider's own host, or the
//   organization's registered base URL for a custom endpoint (checked by
//   src/ai-endpoint-guard.ts when it is saved and again on every request),
//   over HTTPS, and only to the provider's model paths, with no query but
//   one it names, never its files, fine-tuning or account endpoints. The
//   grant names the host too, so a request core didn't decide for that
//   host is refused. Redirects are never followed (one would take the key
//   along).
// - The key in more than one place, or core's own: the request must carry
//   `aiCredentialPlaceholder` exactly where the key goes, or it is refused
//   before anything is sent; nothing else of core's headers goes on but
//   what the API needs (content type, the Messages API's version and
//   betas), and the key goes in that one header.
// - A request core's gateway didn't decide: each needs a grant, made with
//   the capability key only core and connect hold, for a few seconds, for
//   that credential, provider, host and body (its hash); a grant never
//   passes for a connector capability, nor one for a grant.
// - One client's conversation kept by a provider on Grasp's key, where
//   anything else holding that key could read it back: a request on
//   Grasp's key to OpenAI goes with `store: false`, set here whatever core
//   sent, and one that names a stored response or conversation to build
//   on is refused.
// - A request left running, and billing, after core gave up on it: core
//   tells connect to stop it (`modelFetch`'s `stop`) as soon as its caller
//   cancels, even before the provider answered, and connect stops any at
//   the call's deadline (and a few seconds) whatever core does.
// - A provider's answer read as connect's: connect's own refusals carry
//   `aiRefusedHeader`, which is never passed back from a provider, nor any
//   other header but the content type, the request's ID and a rate
//   limit's wait.
// - A request that streams forever: the grant names the call's deadline,
//   which cuts the provider's request off here too.
// - A realtime socket (`modelSocket`, Grasp's live listening): the same
//   grant, placeholder, host and credential checks as a request, only to
//   the provider's realtime paths with their one query, and only on
//   Grasp's own key (an organization's key never opens one). Connect holds
//   both ends and passes each message on as it comes, keeping and logging
//   none; when either end closes, so does the other, and both close at the
//   grant's deadline.
// - An agent's conversation token (`agentTokens`, ElevenLabs's agents for
//   Grasp's interviews), or a typed conversation's signed address
//   (`agentSignedUrls`): a GET its grant names, at that one path with the
//   agent's ID as its one query (and, for the address, that the
//   conversation's ID comes with it), and only on Grasp's own key. The
//   browser joins the conversation with the token or address alone. Once
//   it ended, core reads that one conversation (`agentConversationPath`),
//   a GET with no query, for how long it ran.
// - A relay that sends the keys somewhere else (`AI_PROVIDER_ORIGIN`, where
//   an on-prem deployment's fixed-provider requests go instead of the
//   provider's own host): taken only on-prem, only at a private host the
//   deployment's own config names (`AI_PRIVATE_HOSTS`), and only as an
//   origin. Set anywhere it can't be taken, every fixed-provider request
//   is refused rather than sent to the provider it was meant to avoid.

type KeyRow = typeof aiProviderKeys.$inferSelect;

type KeyContextFields = Pick<
  KeyRow,
  | "id"
  | "scope"
  | "ownerUserId"
  | "revision"
  | "provider"
  | "baseUrl"
  | "maxOutputTokens"
>;

/**
 * The vault context a key is sealed under: its ID, scope, owner, revision,
 * provider, destination, and output limit. JSON tuple encoding prevents any
 * ambiguity even with opaque user IDs or URLs; swapping rows across scopes,
 * owners, endpoints, revisions, or destinations fails to open.
 */
const contextOf = ({
  id,
  scope,
  ownerUserId,
  revision,
  provider,
  baseUrl,
  maxOutputTokens,
}: KeyContextFields): string =>
  `ai-provider-key\n${JSON.stringify([
    id,
    scope,
    ownerUserId,
    revision,
    provider,
    baseUrl,
    maxOutputTokens,
  ])}`;

const parseScope = (scope: unknown): AiProviderScope =>
  aiKeyErrors.parse("ai_key.invalid", aiProviderScopeSchema, scope);

const inScope = (scope: AiProviderScope): SQL =>
  scope.scope === "personal"
    ? sql`${aiProviderKeys.scope} = 'personal' AND ${eq(aiProviderKeys.ownerUserId, scope.userId)}`
    : sql`${aiProviderKeys.scope} = 'organization' AND ${isNull(aiProviderKeys.ownerUserId)}`;

/** The shortest key whose end a mask shows. */
const maskedFrom = 12;

/**
 * A key's last four characters, or nothing of a short one: never its
 * start, which with the end would give away much of a short custom key.
 */
const maskOf = (key: string): string =>
  key.length < maskedFrom ? "…" : `…${key.slice(-4)}`;

/** Where a custom endpoint may point, for this deployment. */
const policyOf = (env: Env): EndpointPolicy => ({
  onPrem: env.RUNTIME_PROFILE === "workerd",
  privateHosts: (env.AI_PRIVATE_HOSTS ?? "")
    .split(",")
    .map((host) => host.trim().toLowerCase())
    .filter((host) => host !== ""),
});

/**
 * Where a fixed provider's requests go instead of its own host
 * (`AI_PROVIDER_ORIGIN`): none when unset; `refused` when set where it
 * can't be taken, off-prem, at a host the deployment doesn't name, or as
 * more than an origin. On-prem, an egress proxy of the deployment's own;
 * in the e2e stack, its fake providers (e2e/model-fake.ts), so no request
 * of a test reaches a provider.
 */
const relayOf = (
  env: Env,
  policy: EndpointPolicy
): URL | "refused" | undefined => {
  const value = env.AI_PROVIDER_ORIGIN?.trim() ?? "";
  if (value === "") {
    return undefined;
  }
  const checked = checkEndpoint(value, policy);
  if (
    "refused" in checked ||
    !checked.privateHost ||
    checked.url.pathname !== "/" ||
    checked.url.search !== "" ||
    checked.url.hash !== ""
  ) {
    return "refused";
  }
  return checked.url;
};

/**
 * Where a request for `url` is sent: `url` itself, or, through a relay,
 * the same path and query at the relay's origin, with the provider's host
 * in `x-forwarded-host`. A custom endpoint is never relayed: its base URL
 * is the organization's own. `refused` when a relay is set but can't be
 * taken.
 */
const sendingOf = (
  env: Env,
  url: URL,
  provider: AiProviderId
): { to: URL; forwardedHost?: string } | "refused" => {
  if (provider === "openai-compatible") {
    return { to: url };
  }
  const relay = relayOf(env, policyOf(env));
  if (relay === "refused") {
    log.warn("ai.relay_refused", { provider });
    return "refused";
  }
  if (relay === undefined) {
    return { to: url };
  }
  return {
    to: new URL(`${url.pathname}${url.search}`, relay),
    forwardedHost: url.host,
  };
};

/**
 * The way out to AI endpoints. On-prem, the AI endpoints' own workerd
 * network (`AI_NETWORK`), the one opened to the addresses
 * `AI_PRIVATE_HOSTS` names, so connect's other calls, which go out
 * through its public-only network, never reach them. Hosted, connect's
 * own fetch, whose egress is Cloudflare's.
 */
export const aiRoute = (env: Env): Pick<Fetcher, "fetch"> =>
  env.AI_NETWORK ?? { fetch: async (input, init) => await fetch(input, init) };

/**
 * A custom endpoint's base URL as kept: checked by the endpoint guard,
 * without a query, fragment or trailing slash; or why it is refused.
 */
const baseUrlOf = (
  value: string,
  policy: EndpointPolicy
): string | undefined => {
  const checked = checkEndpoint(value, policy);
  if (
    "refused" in checked ||
    checked.url.search !== "" ||
    checked.url.hash !== ""
  ) {
    return undefined;
  }
  return `${checked.url.origin}${checked.url.pathname.replace(/\/+$/u, "")}`;
};

/** Only an OpenAI-compatible endpoint has a base URL, label, and optional output limit. */
const checkedBaseUrl = (
  env: Env,
  request: z.output<typeof aiProviderKeySaveSchema>
): string | null => {
  if (request.provider !== "openai-compatible") {
    return null;
  }
  const checked = baseUrlOf(request.baseUrl, policyOf(env));
  if (checked === undefined) {
    log.warn("ai.key_refused", {
      provider: request.provider,
      reason: "endpoint",
    });
    throw aiKeyErrors.create("ai_key.endpoint_refused");
  }
  return checked;
};

/** A row as core may see it: never the key. */
const keyOf = (row: KeyRow): AiProviderKey => ({
  id: row.id,
  provider: organizationProviderIdSchema.parse(row.provider),
  label: row.label,
  revision: row.revision,
  mask: row.mask,
  baseUrl: row.baseUrl,
  ...(row.maxOutputTokens !== null && {
    maxOutputTokens: row.maxOutputTokens,
  }),
  addedAt: row.createdAt.getTime(),
  updatedAt: row.updatedAt.getTime(),
});

/**
 * Who changes a key, as core names them: for organization keys, an admin or
 * Grasp staff; for personal keys, only that owner themselves. Never code.
 */
const changerOf = (scope: AiProviderScope, by: unknown): AuditActor => {
  const parsed = auditActorSchema.safeParse(by);
  if (!parsed.success) {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  if (scope.scope === "personal") {
    if (parsed.data.type !== "person" || parsed.data.userId !== scope.userId) {
      throw aiKeyErrors.create("ai_key.invalid");
    }
    return parsed.data;
  }
  if (parsed.data.type !== "person" && parsed.data.type !== "staff") {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  return parsed.data;
};

const auditEntryOf = (
  scope: AiProviderScope,
  actor: AuditActor,
  verb: "added" | "replaced" | "updated" | "removed",
  meta: { id: string; provider?: AiProviderId; baseUrl?: string | null }
): AuditEntry => {
  if (scope.scope === "personal") {
    return {
      actor,
      action: `personal_ai.${verb}`,
      target: { type: "person", id: scope.userId },
    };
  }
  return {
    actor,
    action: `ai_provider.${verb}`,
    target: { type: "ai_provider", id: meta.id },
    detail: {
      ...(meta.provider === undefined ? {} : { provider: meta.provider }),
      ...(verb === "removed"
        ? {}
        : {
            endpointHost:
              meta.baseUrl === null || meta.baseUrl === undefined
                ? null
                : new URL(meta.baseUrl).hostname,
          }),
    },
  };
};

/**
 * Runs a key's write, and turns any failure but connect's own refusals
 * into `ai_key.failed`, logged by its kind alone: a database error's
 * message quotes its query's values, the sealed key and its mask among
 * them, and must reach neither the logs nor core.
 */
const writing = async <T>(
  provider: AiProviderId | undefined,
  write: () => Promise<T>
): Promise<T> => {
  try {
    return await write();
  } catch (error) {
    if (aiKeyErrors.codeOf(error) !== undefined) {
      throw error;
    }
    log.error("ai.key_write_failed", {
      provider,
      error: error instanceof Error ? error.name : "unknown",
    });
    throw aiKeyErrors.create("ai_key.failed");
  }
};

/**
 * Stores `entry`'s event in the audit outbox only if `condition` holds
 * when it runs, in the batch it runs in, before the batch's later writes.
 */
const outboxedWhere = (
  db: DrizzleD1Database,
  entry: AuditEntry,
  condition: SQL
) => {
  const event = createAuditEvent(entry, "connect");
  return db
    .insert(auditOutbox)
    .select(
      sql`SELECT ${event.id}, ${JSON.stringify(event)}, ${Date.now()} WHERE ${condition}`
    );
};

/** A check and a save must agree on exactly where this key can go. */
const candidateOf = (env: Env, request: unknown) => {
  const parsed = aiProviderKeySaveSchema.safeParse(request);
  if (!parsed.success) {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  const { data } = parsed;
  const baseUrl = checkedBaseUrl(env, data);
  return {
    provider: data.provider,
    id: data.provider === "openai-compatible" ? data.id : undefined,
    expectedRevision:
      data.provider === "openai-compatible" ? data.revision : undefined,
    label: data.provider === "openai-compatible" ? data.label : null,
    key: data.key,
    baseUrl,
    maxOutputTokens:
      data.provider === "openai-compatible"
        ? (data.maxOutputTokens ?? null)
        : null,
  };
};

const currentRevisionCondition = (id: string, revision: string): SQL =>
  sql`EXISTS (SELECT 1 FROM ${aiProviderKeys} WHERE ${eq(aiProviderKeys.id, id)} AND ${eq(aiProviderKeys.revision, revision)})`;

/**
 * Seals and keeps a key for `scope` (organization or personal), replacing the
 * matching first-party provider or matching custom endpoint `id` (or inserting
 * a new custom endpoint when `id` is omitted). Audited in `by`'s name in the
 * same batch. With `replaces`, writes only over that revision (or over none
 * when null); otherwise fails with `ai_key.changed`.
 */
export const saveAiProviderKey = async (
  env: Env,
  rawScope: unknown,
  request: unknown,
  by: unknown,
  replaces?: unknown
): Promise<AiProviderKey> => {
  const scope = parseScope(rawScope);
  const found = aiKeyRevisionSchema.nullable().optional().safeParse(replaces);
  if (!found.success) {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  const actor = changerOf(scope, by);
  const candidate = candidateOf(env, request);
  const { provider, label, key, baseUrl, maxOutputTokens } = candidate;
  const ownerUserId = scope.scope === "personal" ? scope.userId : null;
  if (
    provider === "openai-compatible" &&
    candidate.id === undefined &&
    found.data !== undefined &&
    found.data !== null
  ) {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  if (
    provider === "openai-compatible" &&
    candidate.id !== undefined &&
    found.data === null
  ) {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  const vault = await vaultFor(env);
  if (vault === undefined) {
    throw aiKeyErrors.create("ai_key.vault_unavailable");
  }
  const db = drizzle(env.DB);
  const now = new Date();
  const mask = maskOf(key);
  const newRevision = crypto.randomUUID();

  const insertNew = async (id: string): Promise<KeyRow | undefined> => {
    const sealed = await vault.seal(
      key,
      contextOf({
        id,
        scope: scope.scope,
        ownerUserId,
        revision: newRevision,
        provider,
        baseUrl,
        maxOutputTokens,
      })
    );
    const nowMs = now.getTime();
    const write =
      scope.scope === "personal"
        ? db
            .insert(aiProviderKeys)
            .select(
              sql`SELECT ${id}, ${scope.scope}, ${ownerUserId}, ${provider}, ${label}, ${newRevision}, ${sealed}, ${mask}, ${baseUrl}, ${maxOutputTokens}, ${nowMs}, ${nowMs} WHERE NOT ${erasureBegan(scope.userId)}`
            )
            .onConflictDoNothing()
            .returning()
        : db
            .insert(aiProviderKeys)
            .values({
              id,
              scope: scope.scope,
              ownerUserId,
              provider,
              label,
              revision: newRevision,
              sealed,
              mask,
              baseUrl,
              maxOutputTokens,
              createdAt: now,
              updatedAt: now,
            })
            .onConflictDoNothing()
            .returning();
    const [[written]] = await db.batch([
      write,
      outboxedWhere(
        db,
        auditEntryOf(scope, actor, "added", { id, provider, baseUrl }),
        currentRevisionCondition(id, newRevision)
      ),
    ]);
    return written;
  };

  const replaceExisting = async (
    id: string,
    expectedRevision: string | undefined
  ): Promise<KeyRow | undefined> => {
    const sealed = await vault.seal(
      key,
      contextOf({
        id,
        scope: scope.scope,
        ownerUserId,
        revision: newRevision,
        provider,
        baseUrl,
        maxOutputTokens,
      })
    );
    const where =
      expectedRevision === undefined
        ? and(
            inScope(scope),
            eq(aiProviderKeys.id, id),
            eq(aiProviderKeys.provider, provider)
          )
        : and(
            inScope(scope),
            eq(aiProviderKeys.id, id),
            eq(aiProviderKeys.provider, provider),
            eq(aiProviderKeys.revision, expectedRevision)
          );
    const [[written]] = await db.batch([
      db
        .update(aiProviderKeys)
        .set({
          label,
          revision: newRevision,
          sealed,
          mask,
          baseUrl,
          maxOutputTokens,
          updatedAt: now,
        })
        .where(where)
        .returning(),
      outboxedWhere(
        db,
        auditEntryOf(scope, actor, "replaced", { id, provider, baseUrl }),
        currentRevisionCondition(id, newRevision)
      ),
    ]);
    return written;
  };

  const row = await writing(provider, async () => {
    // New OpenAI-compatible endpoint: always inserts a distinct row.
    if (provider === "openai-compatible" && candidate.id === undefined) {
      const written = await insertNew(crypto.randomUUID());
      if (written === undefined) {
        throw aiKeyErrors.create("ai_key.failed");
      }
      return written;
    }
    // Replacing a specific OpenAI-compatible endpoint by ID.
    if (provider === "openai-compatible" && candidate.id !== undefined) {
      const written = await replaceExisting(
        candidate.id,
        found.data ?? undefined
      );
      if (written === undefined) {
        throw aiKeyErrors.create("ai_key.changed");
      }
      return written;
    }
    // First-party provider: at most one per scope/owner.
    if (found.data === null) {
      const written = await insertNew(crypto.randomUUID());
      if (written === undefined) {
        const exists = await db
          .select({ id: aiProviderKeys.id })
          .from(aiProviderKeys)
          .where(and(inScope(scope), eq(aiProviderKeys.provider, provider)))
          .get();
        throw aiKeyErrors.create(
          exists === undefined ? "ai_key.failed" : "ai_key.changed"
        );
      }
      return written;
    }
    if (found.data !== undefined) {
      const current = await db
        .select({ id: aiProviderKeys.id })
        .from(aiProviderKeys)
        .where(
          and(
            inScope(scope),
            eq(aiProviderKeys.provider, provider),
            eq(aiProviderKeys.revision, found.data)
          )
        )
        .get();
      if (current === undefined) {
        throw aiKeyErrors.create("ai_key.changed");
      }
      const written = await replaceExisting(current.id, found.data);
      if (written === undefined) {
        throw aiKeyErrors.create("ai_key.changed");
      }
      return written;
    }
    // Unconditional save for a first-party provider: replace if present, else insert.
    const current = await db
      .select({ id: aiProviderKeys.id, revision: aiProviderKeys.revision })
      .from(aiProviderKeys)
      .where(and(inScope(scope), eq(aiProviderKeys.provider, provider)))
      .get();
    if (current !== undefined) {
      const written = await replaceExisting(current.id, current.revision);
      if (written === undefined) {
        throw aiKeyErrors.create("ai_key.changed");
      }
      return written;
    }
    const written = await insertNew(crypto.randomUUID());
    if (written === undefined) {
      throw aiKeyErrors.create("ai_key.failed");
    }
    return written;
  });
  log.info("ai.key_saved", { provider, scope: scope.scope });
  return keyOf(row);
};

/**
 * Updates an OpenAI-compatible endpoint's label or output token limit without
 * sending the key back through core. Re-seals the key under a fresh revision
 * so grants bound to the previous revision or output limit expire immediately.
 */
export const updateAiProviderKey = async (
  env: Env,
  rawScope: unknown,
  rawUpdate: unknown,
  by: unknown
): Promise<AiProviderKey | null> => {
  const scope = parseScope(rawScope);
  const actor = changerOf(scope, by);
  const update = aiKeyErrors.parse(
    "ai_key.invalid",
    aiProviderUpdateSchema,
    rawUpdate
  );
  if (update.label === undefined && update.maxOutputTokens === undefined) {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  return await writing(undefined, async () => {
    const db = drizzle(env.DB);
    const row = await db
      .select()
      .from(aiProviderKeys)
      .where(
        and(
          inScope(scope),
          eq(aiProviderKeys.id, update.id),
          eq(aiProviderKeys.revision, update.revision)
        )
      )
      .get();
    if (row === undefined) {
      return null;
    }
    if (row.provider !== "openai-compatible") {
      throw aiKeyErrors.create("ai_key.invalid");
    }
    const vault = await vaultFor(env);
    if (vault === undefined) {
      throw aiKeyErrors.create("ai_key.vault_unavailable");
    }
    const key = await vault.open(row.sealed, contextOf(row));
    const nextLabel = update.label ?? row.label;
    const nextMaxOutputTokens =
      update.maxOutputTokens === undefined
        ? row.maxOutputTokens
        : update.maxOutputTokens;
    const newRevision = crypto.randomUUID();
    const sealed = await vault.seal(
      key,
      contextOf({
        id: row.id,
        scope: row.scope,
        ownerUserId: row.ownerUserId,
        revision: newRevision,
        provider: row.provider,
        baseUrl: row.baseUrl,
        maxOutputTokens: nextMaxOutputTokens,
      })
    );
    const [[written]] = await db.batch([
      db
        .update(aiProviderKeys)
        .set({
          label: nextLabel,
          maxOutputTokens: nextMaxOutputTokens,
          revision: newRevision,
          sealed,
          updatedAt: new Date(),
        })
        .where(
          and(
            inScope(scope),
            eq(aiProviderKeys.id, row.id),
            eq(aiProviderKeys.revision, update.revision)
          )
        )
        .returning(),
      outboxedWhere(
        db,
        auditEntryOf(scope, actor, "updated", {
          id: row.id,
          provider: "openai-compatible",
          baseUrl: row.baseUrl,
        }),
        currentRevisionCondition(row.id, newRevision)
      ),
    ]);
    return written === undefined ? null : keyOf(written);
  });
};

/**
 * Deletes one key of `scope` by ID, recorded in `by`'s name in the same batch
 * when it existed. With `revision`, only while that revision is still current.
 */
export const removeAiProviderKey = async (
  env: Env,
  rawScope: unknown,
  rawId: unknown,
  by: unknown,
  rawRevision?: unknown
): Promise<boolean> => {
  const scope = parseScope(rawScope);
  const id = aiKeyErrors.parse("ai_key.invalid", aiKeyIdSchema, rawId);
  const revision = aiKeyErrors.parse(
    "ai_key.invalid",
    aiKeyRevisionSchema.optional(),
    rawRevision
  );
  const actor = changerOf(scope, by);
  const db = drizzle(env.DB);
  const existing = await db
    .select({ provider: aiProviderKeys.provider })
    .from(aiProviderKeys)
    .where(and(inScope(scope), eq(aiProviderKeys.id, id)))
    .get();
  const provider = existing
    ? organizationProviderIdSchema.safeParse(existing.provider).data
    : undefined;
  const where =
    revision === undefined
      ? and(inScope(scope), eq(aiProviderKeys.id, id))
      : and(
          inScope(scope),
          eq(aiProviderKeys.id, id),
          eq(aiProviderKeys.revision, revision)
        );
  if (where === undefined) {
    return false;
  }
  const removed = await writing(
    provider,
    async () =>
      await recordEventIf(
        env,
        auditEntryOf(scope, actor, "removed", {
          id,
          ...(provider === undefined ? {} : { provider }),
        }),
        { from: aiProviderKeys, where },
        [db.delete(aiProviderKeys).where(where)]
      )
  );
  log.info("ai.key_removed", {
    provider,
    scope: scope.scope,
    removed: removed ? 1 : 0,
  });
  return removed;
};

/** The keys of `scope`, as masks, in provider order (then creation order for custom endpoints). */
export const listAiProviderKeys = async (
  env: Env,
  rawScope: unknown
): Promise<AiProviderKey[]> => {
  const scope = parseScope(rawScope);
  const rows = await drizzle(env.DB)
    .select()
    .from(aiProviderKeys)
    .where(inScope(scope));
  return rows
    .filter(
      (row) => organizationProviderIdSchema.safeParse(row.provider).success
    )
    .map(keyOf)
    .toSorted((one, other) => {
      const byProvider =
        organizationProviderIds.indexOf(one.provider) -
        organizationProviderIds.indexOf(other.provider);
      return byProvider === 0
        ? one.addedAt - other.addedAt || one.id.localeCompare(other.id)
        : byProvider;
    });
};

/** Grasp's own key for `provider`, if this deployment has one. */
const platformKeyOf = (
  env: Env,
  provider: AiProviderId
): string | undefined => {
  const name = aiProviders[provider].platformSecret;
  const key = name === undefined ? undefined : env[name];
  return typeof key === "string" && key.trim() !== "" ? key.trim() : undefined;
};

const decisionSecretOf = (env: Env): string | undefined => {
  const secret = env.VERTEX_DECISION_SERVICE_ACCOUNT;
  return typeof secret === "string" && secret.trim() !== ""
    ? secret.trim()
    : undefined;
};

/** What core routes organization and platform calls by: never a key. */
export const aiProviderRoutes = async (env: Env): Promise<AiProviderRoutes> => {
  const keys = await listAiProviderKeys(env, { scope: "organization" });
  const decision = decisionRouteOf(env);
  return {
    ...(decision &&
    decisionSecretOf(env) !== undefined &&
    env.AI_PROVIDER_ORIGIN === undefined &&
    !env.AI_NETWORK
      ? { decisionUrl: decision.url }
      : {}),
    organization: keys.map(
      ({ id, revision, provider, label, baseUrl, maxOutputTokens }) => ({
        id,
        revision,
        provider,
        label,
        baseUrl,
        ...(maxOutputTokens !== undefined && { maxOutputTokens }),
      })
    ),
    platform: aiProviderIds.filter(
      (provider) => platformKeyOf(env, provider) !== undefined
    ),
  };
};

/** A saved key matching the grant's exact scope, owner, ID, revision and provider, opened in its original context. */
const savedKeyOf = async (
  env: Env,
  claims: Exclude<ProviderClaims, { credential: "platform" }>
): Promise<{ key: string; baseUrl: string | null } | undefined> => {
  const scope: AiProviderScope =
    claims.credential === "personal"
      ? { scope: "personal", userId: claims.userId }
      : { scope: "organization" };
  const row = await drizzle(env.DB)
    .select()
    .from(aiProviderKeys)
    .where(
      and(
        inScope(scope),
        eq(aiProviderKeys.id, claims.keyId),
        eq(aiProviderKeys.revision, claims.revision),
        eq(aiProviderKeys.provider, claims.provider)
      )
    )
    .get();
  const vault = row === undefined ? undefined : await vaultFor(env);
  if (row === undefined || vault === undefined) {
    return undefined;
  }
  try {
    return {
      key: await vault.open(row.sealed, contextOf(row)),
      baseUrl: row.baseUrl,
    };
  } catch (error) {
    log.error("ai.key_unreadable", {
      provider: claims.provider,
      ...errorFields(error),
    });
    return undefined;
  }
};

/** Connect's refusal of a model request: it never reached the provider. */
const refused = (
  reason: AiRefusal,
  claims?: Pick<ModelGrantClaims, "provider" | "credential">
): Response => {
  log.warn("ai.refused", {
    reason,
    provider: claims?.provider,
    credential: claims?.credential,
  });
  // A request that may have reached the provider without an answer is a
  // failure core can't call refused: never sent again, nor billed as nothing.
  const status = reason === "unreachable" ? 502 : 400;
  return Response.json(
    { error: { type: `grasp_${reason}` } },
    { status, headers: { [aiRefusedHeader]: reason } }
  );
};

/** The request headers a provider's API needs, and nothing else of core's. */
const forwardedHeaders = [
  "content-type",
  "accept",
  "anthropic-version",
  "anthropic-beta",
  "x-request-id",
] as const;

/** The response headers core may read: never a cookie, nor a refusal's. */
const answeredHeaders = [
  "content-type",
  "retry-after",
  "retry-after-ms",
  "request-id",
  "x-request-id",
] as const;

/** Whether `request` carries the placeholder, exactly, where the key goes. */
const carriesPlaceholder = (
  request: Request,
  provider: AiProviderId
): boolean => {
  const { keyHeader } = aiProviders[provider];
  return keyHeader === "authorization"
    ? request.headers.get("authorization") ===
        `Bearer ${aiCredentialPlaceholder}`
    : request.headers.get(keyHeader) === aiCredentialPlaceholder;
};

/** One ID a `*` path segment stands for: letters and digits, nothing else. */
const idSegment = /^[A-Za-z0-9]{1,64}$/u;

/** Whether `pathname` is `path`, each `*` segment of it one ID. */
const matchesPath = (pathname: string, path: string): boolean => {
  const asked = pathname.split("/");
  const allowed = path.split("/");
  return (
    asked.length === allowed.length &&
    allowed.every((segment, index) => {
      const given = asked[index] ?? "";
      return segment === "*" ? idSegment.test(given) : segment === given;
    })
  );
};

/** Whether `url` is one of the provider's model endpoints, at `base`. */
const isModelEndpoint = (
  url: URL,
  provider: AiProviderId,
  base: URL
): boolean => {
  const prefix = base.pathname.replace(/\/+$/u, "");
  // A fixed provider's paths are whole; a custom endpoint's sit below its
  // base URL's own path.
  const custom = provider === "openai-compatible";
  return aiProviders[provider].paths.some((path) =>
    matchesPath(url.pathname, custom ? `${prefix}${path}` : path)
  );
};

/**
 * Whether `url` asks for a conversation token of one of the provider's
 * agents (`agentTokens`), with the agent's ID as its one query, or a
 * typed conversation's signed address (`agentSignedUrlQuery`), or reads
 * how one of them is set up (`agentConfigPath`) or one conversation once
 * it ended (`agentConversationPath`), no query: a GET, on Grasp's own key
 * alone.
 */
const isAgentTokenEndpoint = (
  url: URL,
  claims: Pick<ProviderClaims, "provider" | "credential">,
  method: string
): boolean => {
  const { agentTokens, agentSignedUrls } = aiProviders[claims.provider];
  if (
    agentTokens === undefined ||
    claims.credential !== "platform" ||
    method !== "GET"
  ) {
    return false;
  }
  // Its conversation token or, for a typed one, signed address, how the agent is set up (its
  // voice), or how long one conversation ran: one path each, nothing more.
  return (
    (url.pathname === agentTokens && agentTokenQuery.test(url.search)) ||
    (url.pathname === agentSignedUrls &&
      agentSignedUrlQuery.test(url.search)) ||
    ((agentConfigPath.test(url.pathname) ||
      agentConversationPath.test(url.pathname)) &&
      url.search === "")
  );
};

/** Whether `url` is a model endpoint a POST goes to, or an agent's token. */
const isEndpoint = (
  url: URL,
  claims: ProviderClaims,
  base: URL,
  method: string
): boolean =>
  (method === "POST" && isModelEndpoint(url, claims.provider, base)) ||
  isAgentTokenEndpoint(url, claims, method);

/** Where the credential for `claims` may be sent, and the key. */
interface Destination {
  key: string;
  base: URL;
}

/** The same destination for an organization's candidate and its saved key. */
const organizationBase = (
  provider: AiProviderId,
  baseUrl: string | null
): URL | undefined => {
  if (baseUrl !== null) {
    return new URL(baseUrl);
  }
  const host = aiProviderHost(provider);
  return host === undefined ? undefined : new URL(`https://${host}`);
};

/** The key and where it may go, for `claims`; none when there is no key. */
const destinationOf = async (
  env: Env,
  claims: ProviderClaims
): Promise<Destination | undefined> => {
  const { provider, credential } = claims;
  if (credential === "platform") {
    // Grasp's own key goes only to its provider's one platform host, its
    // EU data residency host where it has one (`platformHostOf`): a grant
    // that names any other is sent nowhere, its request's host failing
    // as `endpoint`.
    const key = platformKeyOf(env, provider);
    // On a staging deployment set up for it, a provider's usual host
    // (`PLATFORM_AI_USUAL_HOSTS`): what core routes to, connect pins to.
    const host = platformHostOf(
      provider,
      usualHostProviders(env.PLATFORM_AI_USUAL_HOSTS)
    );
    return key === undefined || host === undefined
      ? undefined
      : { key, base: new URL(`https://${host}`) };
  }
  const found = await savedKeyOf(env, claims);
  if (found === undefined) {
    return undefined;
  }
  const base = organizationBase(provider, found.baseUrl);
  return base === undefined ? undefined : { key: found.key, base };
};

/**
 * How long past the call's deadline connect still lets a request run: core
 * cuts it off at its deadline itself; this is the backstop should core's
 * cut never reach here.
 */
const deadlineBackstopMs = 5000;

/** The longest a provider may take to accept a realtime socket. */
const socketOpenMs = 10_000;

/** Whether `url` may be sent to, `base`'s origin, checked again as it is sent. */
const sendsToBase = (
  url: URL,
  base: URL,
  claims: ProviderClaims,
  policy: EndpointPolicy
): boolean => {
  const { provider } = claims;
  const checked = checkEndpoint(url.href, policy);
  // Pi uses the Anthropic SDK for Messages both directly and through
  // OpenRouter. Its fixed beta query belongs only to that endpoint.
  const spec = aiProviders[provider];
  const query =
    spec.queries.includes(url.search) ||
    (spec.baseUrls["anthropic-messages"] !== undefined &&
      url.pathname.endsWith("/v1/messages") &&
      url.search === "?beta=true") ||
    isAgentTokenEndpoint(url, claims, claims.method ?? "POST");
  return (
    !("refused" in checked) &&
    url.origin === base.origin &&
    query &&
    url.hash === ""
  );
};

/** The request's headers for the provider, the key in its one header. */
const headersFor = (
  incoming: Headers,
  provider: AiProviderId,
  key: string,
  forwardedHost?: string
): Headers => {
  const headers = new Headers();
  for (const name of forwardedHeaders) {
    const value = incoming.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  const { keyHeader } = aiProviders[provider];
  headers.set(keyHeader, keyHeader === "authorization" ? `Bearer ${key}` : key);
  if (forwardedHost !== undefined) {
    headers.set("x-forwarded-host", forwardedHost);
  }
  return headers;
};

const modelList = z.object({ data: z.array(z.unknown()) });
/** An endpoint of one's own may list its models bare, as Together AI does. */
const compatibleModelList = z.union([modelList, z.array(z.unknown())]);
const geminiModelList = z.object({ models: z.array(z.unknown()) });
const openRouterKey = z.object({ data: z.object({ label: z.string() }) });
const geminiError = z.object({
  error: z.object({
    details: z.array(z.object({ reason: z.string().optional() })),
  }),
});

/** The read that proves a key, and what its answer must look like. */
const keyChecks = {
  anthropic: { path: "/v1/models", answer: modelList },
  openai: { path: "/v1/models", answer: modelList },
  mistral: { path: "/v1/models", answer: modelList },
  gemini: { path: "/v1beta/models", answer: geminiModelList },
  openrouter: { path: "/api/v1/key", answer: openRouterKey },
} as const;

/** A reply's JSON, read only to tell what it is; none when it is too long. */
const answeredJson = async (response: Response): Promise<unknown> => {
  const body = await boundedText(response, 2 * 1024 * 1024);
  if (body === undefined) {
    return undefined;
  }
  const json: unknown = JSON.parse(body);
  return json;
};

const openAiError = z.object({
  error: z.object({ message: z.string() }),
});
const anthropicError = z.object({
  error: z.object({ type: z.string() }),
});
const invalidKeyError = z.object({
  error: z.object({ code: z.literal("invalid_api_key") }),
});

/**
 * Prefixes only one provider's keys start with, as its own documentation
 * shows them.
 */
const keyPrefixes = [
  ["sk-ant-", "anthropic"],
  ["sk-or-v1-", "openrouter"],
  ["sk-proj-", "openai"],
  ["AIza", "gemini"],
] as const;

/**
 * Whether the key is plainly another provider's. A custom endpoint takes
 * any: it may well speak for one of these.
 */
const isAnothersKey = (provider: AiProviderId, key: string): boolean =>
  provider !== "openai-compatible" &&
  keyPrefixes.some(
    ([prefix, owner]) => owner !== provider && key.startsWith(prefix)
  );

/**
 * What a refusal says of the key. `forbidden`: the list is closed to the
 * key, which may still answer chats. `wrong`: the provider said the key is
 * bad. `unknown`: anything else, which proves nothing.
 *
 * - OpenAI, and an endpoint speaking its API: a restricted key without the
 *   permission is told it misses the scope `api.model.read`.
 * - Anthropic: `permission_error` (403, or a 401 that says so).
 * - Google: a wrong key is a 400 whose reason is `API_KEY_INVALID`; its
 *   other 400s, such as a region it doesn't serve, prove nothing.
 * - Mistral and OpenRouter document no refusal that is only about listing.
 * - An endpoint of one's own may answer 403 for a path it doesn't open,
 *   while its completions work: closed, unless it says `invalid_api_key`,
 *   OpenAI's code for a wrong key.
 *
 * A 401 is otherwise a wrong key; a 403 never is by itself.
 */
const refusalOf = async (
  provider: AiProviderId,
  response: Response
): Promise<"forbidden" | "wrong" | "unknown"> => {
  const { status } = response;
  if (provider === "gemini" && status === 400) {
    const reply = geminiError.safeParse(await answeredJson(response));
    const invalid =
      reply.success &&
      reply.data.error.details.some(
        ({ reason }) => reason === "API_KEY_INVALID"
      );
    return invalid ? "wrong" : "unknown";
  }
  if (status !== 401 && status !== 403) {
    await response.body?.cancel();
    return "unknown";
  }
  let body: unknown;
  try {
    body = await answeredJson(response);
  } catch {
    // Not JSON: the status alone says what it says.
  }
  if (provider === "openai" || provider === "openai-compatible") {
    const reply = openAiError.safeParse(body);
    if (reply.success && reply.data.error.message.includes("api.model.read")) {
      return "forbidden";
    }
  }
  if (provider === "anthropic") {
    const reply = anthropicError.safeParse(body);
    if (reply.success && reply.data.error.type === "permission_error") {
      return "forbidden";
    }
  }
  if (status === 401) {
    return "wrong";
  }
  if (provider !== "openai-compatible") {
    return "unknown";
  }
  return invalidKeyError.safeParse(body).success ? "wrong" : "forbidden";
};

/**
 * A read without a prompt or tokens, over the same route as a saved key:
 * the provider's model list (`keyChecks`). OpenRouter lists models
 * publicly, so ask for the current key there.
 * Never follow a redirect or pass back the provider's body or error.
 *
 * `proven` is false where the key can't be proven without spending: an
 * endpoint of the organization's own, whose list may be public (200),
 * missing (404 or 405) or closed (403), and a key its provider won't let
 * list models.
 * `replaces` is the save the key would take the place of, none where the
 * provider has no key, for `saveAiProviderKey`.
 */
const revisionToReplace = async (
  env: Env,
  scope: AiProviderScope,
  provider: OrganizationProviderId,
  id: string | undefined,
  expectedRevision: string | undefined
): Promise<string | null> => {
  if (provider === "openai-compatible") {
    if (id === undefined) {
      return null;
    }
    const current = await drizzle(env.DB)
      .select({ revision: aiProviderKeys.revision })
      .from(aiProviderKeys)
      .where(
        and(
          inScope(scope),
          eq(aiProviderKeys.id, id),
          eq(aiProviderKeys.provider, provider)
        )
      )
      .get();
    if (
      current === undefined ||
      (expectedRevision !== undefined && current.revision !== expectedRevision)
    ) {
      throw aiKeyErrors.create("ai_key.changed");
    }
    return current.revision;
  }
  const current = await drizzle(env.DB)
    .select({ revision: aiProviderKeys.revision })
    .from(aiProviderKeys)
    .where(and(inScope(scope), eq(aiProviderKeys.provider, provider)))
    .get();
  return current?.revision ?? null;
};

export const checkAiProviderKey = async (
  env: Env,
  rawScope: unknown,
  request: unknown
): Promise<AiProviderKeyCheck> => {
  const scope = parseScope(rawScope);
  const { provider, id, expectedRevision, key, baseUrl } = candidateOf(
    env,
    request
  );
  const url = organizationBase(provider, baseUrl);
  if (url === undefined) {
    throw aiKeyErrors.create("ai_key.endpoint_refused");
  }
  if (isAnothersKey(provider, key)) {
    throw aiKeyErrors.create("ai_key.other_provider");
  }
  const custom = provider === "openai-compatible";
  const check = custom
    ? {
        path: `${url.pathname.replace(/\/$/u, "")}/models`,
        answer: compatibleModelList,
      }
    : keyChecks[provider];
  url.pathname = check.path;
  const sending = sendingOf(env, url, provider);
  if (sending === "refused") {
    throw aiKeyErrors.create("ai_key.check_unavailable");
  }
  // Read before the provider is asked: a key saved or removed while it
  // answers is then left as it is.
  const replaces = await revisionToReplace(
    env,
    scope,
    provider,
    id,
    expectedRevision
  );
  const probe = new Headers();
  if (provider === "anthropic") {
    probe.set("anthropic-version", "2023-06-01");
  }
  const headers = headersFor(probe, provider, key, sending.forwardedHost);
  let wrong = false;
  let status: number | undefined;
  try {
    const response = await aiRoute(env).fetch(sending.to, {
      method: "GET",
      headers,
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(10_000),
    });
    ({ status } = response);
    if (status === 200) {
      // A login page or an error wrapped in a 200 proves nothing.
      if (check.answer.safeParse(await answeredJson(response)).success) {
        return { proven: !custom, replaces };
      }
    } else if (custom && (status === 404 || status === 405)) {
      await response.body?.cancel();
      return { proven: false, replaces };
    } else {
      const refusal = await refusalOf(provider, response);
      if (refusal === "forbidden") {
        return { proven: false, replaces };
      }
      wrong = refusal === "wrong";
    }
  } catch {
    // An exception can quote the request or the response. Discard both.
  }
  // Never the key, the address, or anything the provider said.
  log.warn("ai.key_check_failed", {
    provider,
    outcome: wrong ? "refused" : "unavailable",
    status,
  });
  throw aiKeyErrors.create(
    wrong ? "ai_key.refused" : "ai_key.check_unavailable"
  );
};

/** The provider's response as core may read it: its status, body and few headers. */
const passedBack = (answered: Response): Response => {
  const headers = new Headers();
  for (const name of answeredHeaders) {
    const value = answered.headers.get(name);
    if (value !== null) {
      headers.set(name, value);
    }
  }
  return new Response(answered.body, { status: answered.status, headers });
};

/** OpenAI's model paths whose JSON bodies take `store`. */
const storingPaths: ReadonlySet<string> = new Set([
  "/v1/responses",
  "/v1/chat/completions",
]);

/** Fields that build on what OpenAI kept of an earlier request. */
const storedContextFields = ["previous_response_id", "conversation"] as const;

/**
 * The body to send: on Grasp's own key to OpenAI, with `store: false`
 * whatever core sent, so nothing of one client's is kept where another
 * holding the same key could read it; `undefined` for one that names a
 * stored response or conversation, or isn't a JSON object. Any other
 * request's body goes as it came: an organization's own key keeps what
 * its owner's account settings say (pi asks `store: false` anyway).
 */
const unstoredBody = (
  asked: ArrayBuffer,
  claims: ProviderClaims,
  url: URL
): ArrayBuffer | Uint8Array | undefined => {
  if (
    claims.credential !== "platform" ||
    claims.provider !== "openai" ||
    !storingPaths.has(url.pathname)
  ) {
    return asked;
  }
  let json: unknown;
  try {
    json = JSON.parse(new TextDecoder().decode(asked));
  } catch {
    return undefined;
  }
  if (
    typeof json !== "object" ||
    json === null ||
    Array.isArray(json) ||
    storedContextFields.some((field) => field in json)
  ) {
    return undefined;
  }
  return new TextEncoder().encode(JSON.stringify({ ...json, store: false }));
};

/**
 * A signal that aborts when core stops the request (`modelFetch`'s
 * `stop`, core's model-transport-connect.ts): a byte arrives, or the
 * stream breaks, as when core went away; and `release`, once the answer
 * began, after which cancelling its body stops it. Never aborts without
 * a stream.
 */
const stoppedBy = (
  stop: unknown
): { signal: AbortSignal; release: () => void } => {
  const controller = new AbortController();
  if (!(stop instanceof ReadableStream)) {
    return {
      signal: controller.signal,
      release: () => {
        // Nothing listened.
      },
    };
  }
  const reader = stop.getReader();
  let released = false;
  const listen = async () => {
    try {
      const { done } = await reader.read();
      if (done) {
        return;
      }
    } catch {
      // Broken: core went away.
    }
    if (!released) {
      controller.abort();
    }
  };
  const release = async () => {
    released = true;
    try {
      await reader.cancel();
    } catch {
      // Core closed it already.
    }
  };
  void listen();
  return {
    signal: controller.signal,
    release: () => {
      void release();
    },
  };
};

/** Whether an HTTP status sends the client elsewhere. */
const isRedirect = (status: number): boolean => status >= 300 && status < 400;

// A valid grant must not become a general Google proxy. Only this model's
// text input can leave, never a file, URI, alternate endpoint or SDK header.
const decisionBody = z.strictObject({
  model: z.literal(decisionModelId),
  input: z.tuple([
    z.strictObject({ type: z.literal("text"), text: z.string().min(1) }),
  ]),
  questions: z.record(
    z.string(),
    z.strictObject({ type: z.literal("noul"), instructions: z.string().min(1) })
  ),
});

const sendDecision = async (
  env: Env,
  request: Request,
  claims: Extract<ModelGrantClaims, { provider: "vertex-decisions" }>,
  stop: unknown
): Promise<Response> => {
  const route = decisionRouteOf(env);
  if (
    !route ||
    claims.project !== route.project ||
    claims.host !== route.host ||
    request.url !== route.url ||
    env.AI_PROVIDER_ORIGIN !== undefined ||
    env.AI_NETWORK !== undefined
  ) {
    return refused("endpoint", claims);
  }
  if (request.method !== "POST") {
    return refused("method", claims);
  }
  if (
    request.headers.get("authorization") !== `Bearer ${aiCredentialPlaceholder}`
  ) {
    return refused("credential_header", claims);
  }
  const body = await request.arrayBuffer();
  if ((await sha256HexOfBytes(body)) !== claims.body) {
    return refused("body", claims);
  }
  try {
    decisionBody.parse(JSON.parse(new TextDecoder().decode(body)));
  } catch {
    return refused("body", claims);
  }
  const remaining = claims.notAfter - Date.now();
  if (remaining <= 0) {
    return refused("grant", claims);
  }
  const secret = decisionSecretOf(env);
  if (secret === undefined) {
    forgetDecisionToken();
    return refused("no_credential", claims);
  }
  const stopped = stoppedBy(stop);
  const signal = AbortSignal.any([
    stopped.signal,
    AbortSignal.timeout(remaining),
  ]);
  try {
    let token: Awaited<ReturnType<typeof decisionToken>>;
    try {
      token = await decisionToken(secret, route.project, signal);
      signal.throwIfAborted();
    } catch {
      // No token, so no request: the model was never asked, whatever failed.
      return refused("no_credential", claims);
    }
    const response = await fetch(route.url, {
      method: "POST",
      body,
      signal,
      redirect: "manual",
      headers: {
        authorization: `Bearer ${token.value}`,
        "content-type": "application/json",
      },
    });
    if (response.status === 401 || response.status === 403) {
      forgetDecisionToken(token);
    }
    if (isRedirect(response.status)) {
      await response.body?.cancel();
      return refused("redirect", claims);
    }
    return passedBack(response);
  } catch {
    return refused("unreachable", claims);
  } finally {
    stopped.release();
  }
};

const sendProviderRequest = async (
  env: Env,
  request: Request,
  claims: ProviderClaims,
  stop: unknown
): Promise<Response> => {
  // A POST, or the one other method its grant names.
  const method = claims.method ?? "POST";
  if (request.method !== method) {
    return refused("method", claims);
  }
  if (!carriesPlaceholder(request, claims.provider)) {
    return refused("credential_header", claims);
  }
  const destination = await destinationOf(env, claims);
  if (destination === undefined) {
    return refused("no_credential", claims);
  }
  const { key, base } = destination;
  // A Request's URL is always absolute and parsed.
  const url = new URL(request.url);
  if (
    url.hostname !== claims.host ||
    !sendsToBase(url, base, claims, policyOf(env))
  ) {
    return refused("endpoint", claims);
  }
  if (!isEndpoint(url, claims, base, method)) {
    return refused("path", claims);
  }
  const sending = sendingOf(env, url, claims.provider);
  if (sending === "refused") {
    return refused("endpoint", claims);
  }
  const headers = headersFor(
    request.headers,
    claims.provider,
    key,
    sending.forwardedHost
  );
  const startedAt = Date.now();
  const asked = await request.arrayBuffer();
  if ((await sha256HexOfBytes(asked)) !== claims.body) {
    return refused("body", claims);
  }
  const body = unstoredBody(asked, claims, url);
  if (body === undefined) {
    return refused("stored", claims);
  }
  const stopped = stoppedBy(stop);
  let answered: Response;
  try {
    answered = await aiRoute(env).fetch(sending.to, {
      method,
      headers,
      // Asking for an agent's token sends no body; its grant's hash is of
      // none, so none came.
      body: method === "POST" ? body : undefined,
      redirect: "manual",
      signal: AbortSignal.any([
        stopped.signal,
        AbortSignal.timeout(
          Math.max(1, claims.notAfter - startedAt + deadlineBackstopMs)
        ),
      ]),
    });
  } catch (error) {
    if (stopped.signal.aborted) {
      // Core stopped waiting: nobody reads this refusal.
      log.info("ai.stopped", {
        provider: claims.provider,
        credential: claims.credential,
        request: claims.request,
        ms: Date.now() - startedAt,
      });
      return refused("unreachable", claims);
    }
    // Never the error's message, which may name the URL: its kind only.
    log.warn("ai.unanswered", {
      provider: claims.provider,
      credential: claims.credential,
      error: error instanceof Error ? error.name : "unknown",
    });
    return refused("unreachable", claims);
  } finally {
    stopped.release();
  }
  log.info("ai.request", {
    provider: claims.provider,
    credential: claims.credential,
    request: claims.request,
    status: answered.status,
    ms: Date.now() - startedAt,
  });
  if (isRedirect(answered.status)) {
    // Never followed: an endpoint that moves is refused, its body unread.
    await answered.body?.cancel();
    return refused("redirect", claims);
  }
  return passedBack(answered);
};

/**
 * Sends one provider request of a model call core's gateway decided, with
 * the credential its grant names, or refuses it (`aiRefusedHeader`).
 */
export const modelFetch = async (
  env: Env,
  signingKeys: readonly string[],
  request: unknown,
  grant: unknown,
  stop?: unknown
): Promise<Response> => {
  if (!(request instanceof Request)) {
    return refused("method");
  }
  let claims: ModelGrantClaims;
  try {
    claims = await verifyModelGrant(signingKeys, grant);
  } catch {
    return refused("grant");
  }
  if (claims.provider === "vertex-decisions") {
    return await sendDecision(env, request, claims, stop);
  }
  return await sendProviderRequest(env, request, claims, stop);
};

/** Passes a message's `data` on to `to` while it is open; a closed socket drops it. */
const passOn = (to: WebSocket, data: unknown): void => {
  if (!(typeof data === "string" || data instanceof ArrayBuffer)) {
    return;
  }
  try {
    to.send(data);
  } catch {
    // Closed meanwhile: its close ends the other end too.
  }
};

/** Closes `socket` with `code`, if it is still open. */
const closeEnd = (socket: WebSocket, code: number): void => {
  try {
    // 1005 and 1006 are reported, never sent.
    socket.close(code === 1005 || code === 1006 ? 1011 : code, "");
  } catch {
    // Closed already.
  }
};

/**
 * Opens a realtime WebSocket of a model call core's gateway decided (a
 * listening or a line said, core's models.ts) to the provider, with
 * Grasp's key, and
 * relays it: the upgrade carries its grant (`aiGrantHeader`) and the
 * placeholder where the key goes, to the provider's own realtime URL.
 * Its client end, or connect's refusal (`aiRefusedHeader`).
 */
export const modelSocket = async (
  env: Env,
  signingKeys: readonly string[],
  request: Request
): Promise<Response> => {
  let claims: ModelGrantClaims;
  try {
    claims = await verifyModelGrant(
      signingKeys,
      request.headers.get(aiGrantHeader)
    );
  } catch {
    return refused("grant");
  }
  if (
    claims.provider === "vertex-decisions" ||
    request.method !== "GET" ||
    request.headers.get("upgrade")?.toLowerCase() !== "websocket"
  ) {
    return refused("method", claims);
  }
  // Only Grasp's own key opens a socket: no organization's is ever held
  // open for minutes on end.
  if (claims.credential !== "platform") {
    return refused("no_credential", claims);
  }
  if (!carriesPlaceholder(request, claims.provider)) {
    return refused("credential_header", claims);
  }
  const destination = await destinationOf(env, claims);
  if (destination === undefined) {
    return refused("no_credential", claims);
  }
  const url = new URL(request.url);
  const { base, key } = destination;
  const checked = checkEndpoint(url.href, policyOf(env));
  if (
    url.hostname !== claims.host ||
    "refused" in checked ||
    url.origin !== base.origin ||
    url.hash !== ""
  ) {
    return refused("endpoint", claims);
  }
  if (
    !aiProviders[claims.provider].realtime.some(
      ({ path, query }) => url.pathname === path && url.search === query
    )
  ) {
    return refused("path", claims);
  }
  const sending = sendingOf(env, url, claims.provider);
  if (sending === "refused") {
    return refused("endpoint", claims);
  }
  const startedAt = Date.now();
  // Only the opening is timed. An upgrade's fetch keeps its signal for the
  // socket's whole life: aborted later, it ends the socket mid-listening
  // (workerd), so the timer is cleared once the provider answered.
  const opening = new AbortController();
  const openTimer = setTimeout(() => {
    opening.abort(
      new DOMException("The provider didn't accept the socket", "TimeoutError")
    );
  }, socketOpenMs);
  let answered: Response;
  try {
    answered = await aiRoute(env).fetch(sending.to, {
      headers: {
        upgrade: "websocket",
        authorization: `Bearer ${key}`,
        ...(sending.forwardedHost === undefined
          ? {}
          : { "x-forwarded-host": sending.forwardedHost }),
      },
      redirect: "manual",
      signal: opening.signal,
    });
  } catch (error) {
    log.warn("ai.unanswered", {
      provider: claims.provider,
      credential: claims.credential,
      error: error instanceof Error ? error.name : "unknown",
    });
    return refused("unreachable", claims);
  } finally {
    clearTimeout(openTimer);
  }
  const upstream = answered.webSocket;
  if (upstream === null) {
    log.warn("ai.socket_refused", {
      provider: claims.provider,
      status: answered.status,
    });
    await answered.body?.cancel();
    return refused("upgrade", claims);
  }
  upstream.accept();
  const { 0: client, 1: server } = new WebSocketPair();
  server.accept();
  log.info("ai.socket", {
    provider: claims.provider,
    credential: claims.credential,
    request: claims.request,
    ms: Date.now() - startedAt,
  });
  const ending = setTimeout(
    () => {
      closeEnd(upstream, 1000);
      closeEnd(server, 1000);
    },
    Math.max(1, claims.notAfter - startedAt + deadlineBackstopMs)
  );
  const end = (code: number): void => {
    clearTimeout(ending);
    closeEnd(upstream, code);
    closeEnd(server, code);
  };
  server.addEventListener("message", (event) => {
    passOn(upstream, event.data);
  });
  upstream.addEventListener("message", (event) => {
    passOn(server, event.data);
  });
  server.addEventListener("close", ({ code }) => {
    end(code);
  });
  upstream.addEventListener("close", ({ code }) => {
    end(code);
  });
  server.addEventListener("error", () => {
    end(1011);
  });
  upstream.addEventListener("error", () => {
    end(1011);
  });
  return new Response(null, { status: 101, webSocket: client });
};

/**
 * Seals again, with the current key, the personal and organization AI keys the
 * previous key sealed, a batch at a time (src/clock.ts).
 */
export const resealAiProviderKeys = async (env: Env): Promise<void> => {
  const vault = await vaultFor(env);
  if (vault?.sealedWithPrevious === undefined) {
    return;
  }
  const db = drizzle(env.DB);
  const rows = await db
    .select()
    .from(aiProviderKeys)
    .where(like(aiProviderKeys.sealed, vault.sealedWithPrevious))
    .limit(resealBatchSize);
  for (const row of rows) {
    const parsed = organizationProviderIdSchema.safeParse(row.provider);
    if (!parsed.success) {
      continue;
    }
    const context = contextOf(row);
    let key: string;
    try {
      // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
      key = await vault.open(row.sealed, context);
    } catch (error) {
      // Left as it is: it goes on failing its provider's calls as
      // `no_credential`, until the owner adds the key again.
      log.error("ai.key_unreadable", {
        provider: parsed.data,
        ...errorFields(error),
      });
      continue;
    }
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    const sealed = await vault.seal(key, context);
    const write = db
      .update(aiProviderKeys)
      .set({ sealed })
      .where(
        and(
          eq(aiProviderKeys.id, row.id),
          eq(aiProviderKeys.revision, row.revision),
          eq(aiProviderKeys.sealed, row.sealed)
        )
      );
    // A database error can quote both copies of the sealed value.
    // oxlint-disable-next-line no-await-in-loop -- a small batch, in turn
    await writing(parsed.data, async () => await write);
  }
};
