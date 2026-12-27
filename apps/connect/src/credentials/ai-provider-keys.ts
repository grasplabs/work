import {
  aiKeyErrors,
  aiKeyIdSchema,
  aiKeyRevisionSchema,
  aiProviderIds,
  aiProviderAddSchema,
  aiProviders,
  aiProviderScopeSchema,
  aiProviderUpdateSchema,
  organizationProviderIds,
  organizationProviderIdSchema,
} from "@grasp-os/shared/ai-providers";
import type {
  AiProviderId,
  AiProviderKey,
  AiProviderRoutes,
  AiProviderScope,
} from "@grasp-os/shared/ai-providers";
import { auditActorSchema, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import type { ModelGrantClaims } from "@grasp-os/shared/capability";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, isNull, like, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { z } from "zod";

import { checkEndpoint } from "../ai/ai-endpoint-guard.ts";
import type { EndpointPolicy } from "../ai/ai-endpoint-guard.ts";
import { policyOf } from "../ai/ai-endpoint-route.ts";
import { recordEventIf } from "../audit.ts";
import { aiProviderKeys, auditOutbox } from "../db/schema.ts";
import { erasureBegan } from "../erasure/erased-people.ts";
import { resealBatchSize, vaultFor } from "./vault.ts";

// The AI providers' credentials, each kept here and never in core, which
// reads only what is listed (@grasp-os/shared/ai-providers). Three
// sources: the organization's own key per provider, a person's own key
// (both sealed here, src/credentials/vault.ts), and Grasp's own keys for
// platform features, as connect Worker secrets (`OPENAI_API_KEY` and the like).
// They are sent by src/ai/model-transport.ts, and by
// src/credentials/ai-key-check.ts before a key is saved. Threat model, and how
// each is closed:
//
// - A key leaks to core, the logs or the database: a key is sealed as soon
//   as it arrives, bound to its provider and, for a custom endpoint, its
//   base URL (a key moved to another row or another base URL doesn't
//   open), and never answered back: listings carry only a mask of its last
//   four characters (`…a3f2`). Neither this file nor the two that send a
//   key (above) log a header, a body, a URL's query, or a database
//   error's message (it quotes its query's values: the sealed key, its
//   mask), only identifiers, statuses and timings; a save or removal that
//   fails is `ai_key.failed`, which carries nothing of it.
// - A personal key used by another person or after a switch: core names
//   the authenticated person. Only a personal grant naming that owner,
//   provider and current enabled revision may use it. The vault binds all
//   three so swapping sealed rows never works. Organization listings and
//   routes read only the organization's own rows (`inScope`), and audit
//   events omit a personal key's metadata.
// - A key changed with no trace: a save or removal and its audit event
//   are one write (connect's audit outbox, which core drains), so one is
//   never kept without the other.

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

export const parseScope = (scope: unknown): AiProviderScope =>
  aiKeyErrors.parse("ai_key.invalid", aiProviderScopeSchema, scope);

export const inScope = (scope: AiProviderScope): SQL =>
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
  request: z.output<typeof aiProviderAddSchema>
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
export const candidateOf = (env: Env, request: unknown) => {
  const parsed = aiProviderAddSchema.safeParse(request);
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
 * same batch. Writes only over the revision `replaces` names (over none when
 * null); otherwise fails with `ai_key.changed`.
 */
export const saveAiProviderKey = async (
  env: Env,
  rawScope: unknown,
  request: unknown,
  by: unknown,
  replaces: unknown
): Promise<AiProviderKey> => {
  const scope = parseScope(rawScope);
  const found = aiKeyRevisionSchema.nullable().safeParse(replaces);
  if (!found.success) {
    throw aiKeyErrors.create("ai_key.invalid");
  }
  const actor = changerOf(scope, by);
  const candidate = candidateOf(env, request);
  const { provider, label, key, baseUrl, maxOutputTokens } = candidate;
  const ownerUserId = scope.scope === "personal" ? scope.userId : null;
  // An endpoint is replaced by its ID, and a new one replaces none.
  if (
    provider === "openai-compatible" &&
    (candidate.id === undefined) !== (found.data === null)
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
    expectedRevision: string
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
        .where(
          and(
            inScope(scope),
            eq(aiProviderKeys.id, id),
            eq(aiProviderKeys.provider, provider),
            eq(aiProviderKeys.revision, expectedRevision)
          )
        )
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
    const { data: revision } = found;
    if (revision === null) {
      const written = await insertNew(crypto.randomUUID());
      if (written !== undefined) {
        return written;
      }
      // First-party provider: at most one per scope/owner.
      const exists = await db
        .select({ id: aiProviderKeys.id })
        .from(aiProviderKeys)
        .where(and(inScope(scope), eq(aiProviderKeys.provider, provider)))
        .get();
      throw aiKeyErrors.create(
        exists === undefined || provider === "openai-compatible"
          ? "ai_key.failed"
          : "ai_key.changed"
      );
    }
    // Found by its revision, which is its own: an endpoint only by its ID too.
    const current = await db
      .select({ id: aiProviderKeys.id })
      .from(aiProviderKeys)
      .where(
        and(
          inScope(scope),
          eq(aiProviderKeys.provider, provider),
          eq(aiProviderKeys.revision, revision),
          candidate.id === undefined
            ? undefined
            : eq(aiProviderKeys.id, candidate.id)
        )
      )
      .get();
    const written =
      current === undefined
        ? undefined
        : await replaceExisting(current.id, revision);
    if (written === undefined) {
      throw aiKeyErrors.create("ai_key.changed");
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
export const platformKeyOf = (
  env: Env,
  provider: AiProviderId
): string | undefined => {
  const name = aiProviders[provider].platformSecret;
  const key = name === undefined ? undefined : env[name];
  return typeof key === "string" && key.trim() !== "" ? key.trim() : undefined;
};

/** What core routes organization and platform calls by: never a key. */
export const aiProviderRoutes = async (env: Env): Promise<AiProviderRoutes> => {
  const keys = await listAiProviderKeys(env, { scope: "organization" });
  return {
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
export const savedKeyOf = async (
  env: Env,
  claims: Exclude<ModelGrantClaims, { credential: "platform" }>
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
