import { aiKeyIdSchema, aiProviderErrors } from "@grasp-os/shared/ai-providers";
import type {
  AiProviderAdd,
  AiProviderAdded,
  AiProviderListed,
  AiProviderScope,
  AiProviderTest,
  AiProviderUpdate,
} from "@grasp-os/shared/ai-providers";
import { errorName, log } from "@grasp-os/shared/log";
import type { PersonalMonthSpend } from "@grasp-os/shared/models";
import { personalAiChoiceSchema } from "@grasp-os/shared/personal-ai";
import type {
  PersonalAiApi,
  PersonalAiChoice,
  PersonalAiListing,
} from "@grasp-os/shared/personal-ai";
import { roleErrors } from "@grasp-os/shared/roles";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { auditedBatch, outboxedIfChanged } from "../audit/outbox.ts";
import { memberMayAct } from "../auth/membership-sql.ts";
import { personalAiSettings } from "../db/core/schema.ts";
import { CoreRpcTarget } from "../rpc/rpc-target.ts";
import { withPerson } from "../rpc/session-check.ts";
import type { SessionCheck } from "../rpc/session-check.ts";
import { personalAiAllowed } from "./ai-model-choice.ts";
import {
  checkAndSaveAiProviderKey,
  listedAiProviderKey,
  offeredAiProviders,
  providerKeyRefusal,
  removeSavedAiProviderKey,
  runAiProviderKeyTest,
  startingModelFor,
  updateAiProviderKeyMetadata,
} from "./ai-providers.ts";
import {
  findPersonalKeyForModel,
  personalCatalogModelsOf,
  readPersonalAiSettings,
} from "./personal-ai.ts";
import { personalMonthSpend, spendMonth } from "./spend.ts";

// A personal credential can send a member's private web chats to their own
// AI providers. Uses the exact same check/save/update/test/remove machinery
// as organization providers, scoped strictly to the signed-in session owner.
// - Take the owner only from the session. Recheck actual membership and
//   staff's setting even on an already authenticated connection.
// - Pausing Personal AI and deleting keys remain available after staff
//   revokes access so a member is never locked out of chat.
// - Never answer or log parse issues or provider failures containing input.

const personalScope = (userId: string): AiProviderScope => ({
  scope: "personal",
  userId,
});

const personalActor = (userId: string) => ({ type: "person" as const, userId });

const accessFor = async (env: Env, userId: string): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ member: number; allowed: number }>(
    sql`SELECT ${memberMayAct(userId)} AS member, ${personalAiAllowed} AS allowed`
  );
  if (row.member !== 1) {
    throw roleErrors.create("role.forbidden");
  }
  return row.allowed === 1;
};

const requirePersonalAccess = async (
  env: Env,
  userId: string
): Promise<void> => {
  if (!(await accessFor(env, userId))) {
    throw roleErrors.create("role.forbidden");
  }
};

const refused = (error: unknown): never => {
  throw providerKeyRefusal(error);
};

/** Writes a member's Personal AI toggle and default model, audited in the same batch. */
const writePersonalSettings = async (
  env: Env,
  userId: string,
  next: { enabled: boolean; defaultModel: string | null },
  options?: { allowRevoked?: boolean }
): Promise<void> => {
  const now = Date.now();
  const db = drizzle(env.DB);
  const authorized =
    options?.allowRevoked === true
      ? memberMayAct(userId)
      : and(memberMayAct(userId), personalAiAllowed);
  const whileAllowed = db
    .select({
      userId: sql<string>`${userId}`.as("user_id"),
      enabled: sql<boolean>`${Number(next.enabled)}`.as("enabled"),
      defaultModel: sql<string | null>`${next.defaultModel}`.as(
        "default_model"
      ),
      updatedAt: sql<Date>`${now}`.as("updated_at"),
    })
    .from(sql`(SELECT 1)`)
    .where(authorized);
  const [written] = await auditedBatch(env, db, [
    db
      .insert(personalAiSettings)
      .select(whileAllowed)
      .onConflictDoUpdate({
        target: personalAiSettings.userId,
        set: {
          enabled: next.enabled,
          defaultModel: next.defaultModel,
          // Strictly monotonic so a stale concurrent remove can never match this row.
          updatedAt: sql`MAX(${personalAiSettings.updatedAt} + 1, ${now})`,
        },
        setWhere: sql`${personalAiSettings.enabled} IS NOT ${Number(next.enabled)} OR ${personalAiSettings.defaultModel} IS NOT ${next.defaultModel}`,
      }),
    outboxedIfChanged(db, {
      actor: personalActor(userId),
      action: "personal_ai.updated",
      target: { type: "person", id: userId },
    }),
  ]);
  if (written.meta.changes === 0) {
    const still = await db.get<{ allowed: number }>(
      sql`SELECT ${authorized} AS allowed`
    );
    if (still.allowed !== 1) {
      throw roleErrors.create("role.forbidden");
    }
  }
};

/**
 * Advances `updated_at` on an existing settings row without changing its
 * choice, so an in-flight `remove()` that previously read an empty key list
 * sees the CAS mismatch and re-reads Connect before touching settings.
 */
const touchPersonalSettings = async (
  env: Env,
  userId: string
): Promise<void> => {
  const now = Date.now();
  await drizzle(env.DB)
    .update(personalAiSettings)
    .set({
      updatedAt: sql`MAX(${personalAiSettings.updatedAt} + 1, ${now})`,
    })
    .where(eq(personalAiSettings.userId, userId));
};

/**
 * Reconciles `personal_ai_settings` after a key removal using CAS on
 * `updated_at`: clears the row when no keys remain or drops an orphaned
 * default model, retrying on concurrent updates so a parallel `add()` or
 * `setChoice()` is never overwritten or erased.
 */
const reconcilePersonalSettingsAfterRemove = async (
  env: Env,
  userId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  for (let attempt = 0; attempt < 4; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- CAS retry loop
    const [keys, row] = await Promise.all([
      env.CONNECT.aiProviderKeys(personalScope(userId)).catch(refused),
      db
        .select({
          enabled: personalAiSettings.enabled,
          defaultModel: personalAiSettings.defaultModel,
          updatedAt: personalAiSettings.updatedAt,
        })
        .from(personalAiSettings)
        .where(eq(personalAiSettings.userId, userId))
        .get(),
    ]);
    if (row === undefined) {
      return;
    }
    if (keys.length === 0) {
      // oxlint-disable-next-line no-await-in-loop -- CAS retry loop
      const [deleted] = await auditedBatch(env, db, [
        db
          .delete(personalAiSettings)
          .where(
            and(
              eq(personalAiSettings.userId, userId),
              eq(personalAiSettings.updatedAt, row.updatedAt),
              memberMayAct(userId)
            )
          ),
        outboxedIfChanged(db, {
          actor: personalActor(userId),
          action: "personal_ai.updated",
          target: { type: "person", id: userId },
        }),
      ]);
      if (deleted.meta.changes > 0) {
        return;
      }
      continue;
    }
    const validDefault =
      row.defaultModel !== null &&
      findPersonalKeyForModel(keys, row.defaultModel) !== undefined
        ? row.defaultModel
        : null;
    if (validDefault === row.defaultModel) {
      return;
    }
    const now = Date.now();
    // oxlint-disable-next-line no-await-in-loop -- CAS retry loop
    const [updated] = await auditedBatch(env, db, [
      db
        .update(personalAiSettings)
        .set({
          defaultModel: validDefault,
          updatedAt: sql`MAX(${personalAiSettings.updatedAt} + 1, ${now})`,
        })
        .where(
          and(
            eq(personalAiSettings.userId, userId),
            eq(personalAiSettings.updatedAt, row.updatedAt),
            memberMayAct(userId)
          )
        ),
      outboxedIfChanged(db, {
        actor: personalActor(userId),
        action: "personal_ai.updated",
        target: { type: "person", id: userId },
      }),
    ]);
    if (updated.meta.changes > 0) {
      return;
    }
  }
};

export class PersonalAiRpc extends CoreRpcTarget implements PersonalAiApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async list(): Promise<PersonalAiListing> {
    return await withPerson(this.#check, async ({ userId }) => {
      const [access, keys, settings] = await Promise.all([
        accessFor(this.#env, userId),
        this.#env.CONNECT.aiProviderKeys(personalScope(userId)).catch(refused),
        readPersonalAiSettings(this.#env, userId),
      ]);
      const validDefault =
        settings.defaultModel !== null &&
        findPersonalKeyForModel(keys, settings.defaultModel) !== undefined
          ? settings.defaultModel
          : null;
      return {
        access,
        enabled: settings.enabled,
        defaultModel: validDefault,
        providers: keys.map((key) =>
          listedAiProviderKey(key, [], personalCatalogModelsOf)
        ),
        offered: access ? offeredAiProviders(personalCatalogModelsOf) : [],
      };
    });
  }

  async add(request: AiProviderAdd): Promise<AiProviderAdded> {
    return await withPerson(this.#check, async ({ userId }) => {
      await requirePersonalAccess(this.#env, userId);
      const { saved, checked } = await checkAndSaveAiProviderKey(
        this.#env,
        personalScope(userId),
        personalActor(userId),
        request,
        async () => {
          await requirePersonalAccess(this.#env, userId);
        }
      );
      const listed = listedAiProviderKey(saved, [], personalCatalogModelsOf);
      const starting = startingModelFor(listed);
      let addedModel = null;
      try {
        if (starting === null) {
          // Even for a custom endpoint (no default model yet), bump updated_at
          // so any concurrent last-key removal re-reads Connect.
          await touchPersonalSettings(this.#env, userId);
        } else {
          const existing = await drizzle(this.#env.DB)
            .select({
              enabled: personalAiSettings.enabled,
              defaultModel: personalAiSettings.defaultModel,
            })
            .from(personalAiSettings)
            .where(eq(personalAiSettings.userId, userId))
            .get();
          const keys = await this.#env.CONNECT.aiProviderKeys(
            personalScope(userId)
          );
          const currentDefaultValid =
            existing?.defaultModel !== null &&
            existing?.defaultModel !== undefined &&
            findPersonalKeyForModel(keys, existing.defaultModel) !== undefined;
          if (currentDefaultValid) {
            await touchPersonalSettings(this.#env, userId);
          } else {
            await writePersonalSettings(this.#env, userId, {
              // First personal key turns Personal AI on; an explicitly paused user stays paused.
              enabled: existing === undefined ? true : existing.enabled,
              defaultModel: starting.model,
            });
            addedModel = starting;
          }
        }
      } catch (error) {
        log.error("ai_provider.model_setup_failed", {
          scope: "personal",
          provider: listed.provider,
          errorName: errorName(error),
        });
        // The key is already saved in Connect; let the page report that clearly.
        throw aiProviderErrors.create("ai_provider.model_setup_failed");
      }
      return { ...listed, addedModel, checked };
    });
  }

  async update(request: AiProviderUpdate): Promise<AiProviderListed> {
    return await withPerson(this.#check, async ({ userId }) => {
      await requirePersonalAccess(this.#env, userId);
      const saved = await updateAiProviderKeyMetadata(
        this.#env,
        personalScope(userId),
        personalActor(userId),
        request
      );
      return listedAiProviderKey(saved, [], personalCatalogModelsOf);
    });
  }

  async test(keyId: string, model?: string): Promise<AiProviderTest> {
    return await withPerson(this.#check, async ({ userId }) => {
      await requirePersonalAccess(this.#env, userId);
      const parsedId = aiKeyIdSchema.safeParse(keyId);
      if (
        !parsedId.success ||
        (model !== undefined && typeof model !== "string")
      ) {
        throw aiProviderErrors.create("ai_provider.invalid");
      }
      const keys = await this.#env.CONNECT.aiProviderKeys(
        personalScope(userId)
      ).catch(refused);
      const connected = keys.find((each) => each.id === parsedId.data);
      if (connected === undefined) {
        throw aiProviderErrors.create("ai_provider.not_connected");
      }
      return await runAiProviderKeyTest(
        this.#env,
        { credential: "personal", userId, keyId: connected.id },
        connected,
        personalActor(userId),
        model
      );
    });
  }

  async remove(keyId: string, revision?: string): Promise<void> {
    await withPerson(this.#check, async ({ userId }) => {
      // Removal stays allowed even when staff disabled Personal AI.
      await accessFor(this.#env, userId);
      await removeSavedAiProviderKey(
        this.#env,
        personalScope(userId),
        personalActor(userId),
        keyId,
        revision
      );
      await reconcilePersonalSettingsAfterRemove(this.#env, userId);
    });
  }

  async setChoice(choice: PersonalAiChoice): Promise<void> {
    await withPerson(this.#check, async ({ userId }) => {
      const access = await accessFor(this.#env, userId);
      const parsed = personalAiChoiceSchema.safeParse(choice);
      if (!parsed.success) {
        throw aiProviderErrors.create("ai_provider.invalid");
      }
      const { enabled, defaultModel } = parsed.data;
      const current = await readPersonalAiSettings(this.#env, userId);
      // Pausing stays possible after revocation or a model leaving the catalog.
      const pausingOnly =
        current.enabled &&
        !enabled &&
        (defaultModel === current.defaultModel || defaultModel === null);
      if (!access && !pausingOnly) {
        throw roleErrors.create("role.forbidden");
      }
      if (enabled && defaultModel === null) {
        throw aiProviderErrors.create("ai_provider.model_unavailable");
      }
      if (!pausingOnly && defaultModel !== null) {
        const keys = await this.#env.CONNECT.aiProviderKeys(
          personalScope(userId)
        ).catch(refused);
        if (findPersonalKeyForModel(keys, defaultModel) === undefined) {
          throw aiProviderErrors.create("ai_provider.model_unavailable");
        }
      }
      await writePersonalSettings(
        this.#env,
        userId,
        { enabled, defaultModel },
        { allowRevoked: pausingOnly }
      );
    });
  }

  async spend(): Promise<PersonalMonthSpend> {
    return await withPerson(this.#check, async (person) => {
      if (person.staff) {
        throw roleErrors.create("role.forbidden");
      }
      await accessFor(this.#env, person.userId);
      const now = new Date();
      return await personalMonthSpend(
        this.#env,
        person.userId,
        spendMonth(this.#env, now),
        now
      );
    });
  }
}
