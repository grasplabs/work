import {
  aiProviderErrors,
  organizationProviderIds,
} from "@grasp-os/shared/ai-providers";
import {
  personalAiProviderKeySaveSchema,
  personalAiRevisionSchema,
  personalAiUpdateSchema,
} from "@grasp-os/shared/personal-ai";
import type {
  PersonalAiApi,
  PersonalAiListing,
  PersonalAiProviderKey,
  PersonalAiProviderKeySave,
  PersonalAiUpdate,
} from "@grasp-os/shared/personal-ai";
import { roleErrors } from "@grasp-os/shared/roles";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { personalAiAllowed } from "./ai-model-choice.ts";
import { providerKeyRefusal } from "./ai-providers.ts";
import { drainConnectOutboxSoon } from "./audit-drains.ts";
import { memberMayAct } from "./auth/membership-sql.ts";
import { catalogModelsOf } from "./model-catalog.ts";
import { personalModelOf } from "./personal-ai.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// A personal credential can send a member's chat to another provider.
// - Take the owner only from the session. Recheck actual membership and
//   staff's setting even on an already authenticated connection.
// - Never trust a model to select a different provider. Connect checks
//   custom endpoints and binds every change to this owner and revision.
// - Never answer or log parse issues or provider failures containing input.
//   Connect returns only masks and audits changes with the write.

const accessFor = async (env: Env, userId: string): Promise<boolean> => {
  const row = await drizzle(env.DB).get<{ member: number; allowed: number }>(
    sql`SELECT ${memberMayAct(userId)} AS member, ${personalAiAllowed} AS allowed`
  );
  if (row.member !== 1) {
    throw roleErrors.create("role.forbidden");
  }
  return row.allowed === 1;
};

const changed = <T>(env: Env, saved: T | null): T => {
  if (saved === null || saved === false) {
    throw aiProviderErrors.create("ai_provider.failed");
  }
  drainConnectOutboxSoon(env);
  return saved;
};

const refused = (error: unknown): never => {
  throw providerKeyRefusal(error);
};

export class PersonalAiRpc extends CoreRpcTarget implements PersonalAiApi {
  readonly #env: Env;
  readonly #check: SessionCheck;

  constructor(env: Env, check: SessionCheck) {
    super();
    this.#env = env;
    this.#check = check;
  }

  async get(): Promise<PersonalAiListing> {
    return await withPerson(this.#check, async ({ userId }) => {
      const access = await accessFor(this.#env, userId);
      const key =
        await this.#env.CONNECT.personalAiProviderKey(userId).catch(refused);
      return {
        access,
        key,
        available: organizationProviderIds.map((provider) => ({
          provider,
          models: catalogModelsOf(provider).filter(({ model }) =>
            personalModelOf(provider, model)
          ),
        })),
      };
    });
  }

  async save(
    request: PersonalAiProviderKeySave,
    revision: string | null
  ): Promise<PersonalAiProviderKey> {
    return await withPerson(this.#check, async ({ userId }) => {
      if (!(await accessFor(this.#env, userId))) {
        throw roleErrors.create("role.forbidden");
      }
      const input = personalAiProviderKeySaveSchema.safeParse(request);
      const previous = personalAiRevisionSchema.nullable().safeParse(revision);
      if (!input.success || !previous.success) {
        throw aiProviderErrors.create("ai_provider.invalid");
      }
      if (!personalModelOf(input.data.provider, input.data.model)) {
        throw aiProviderErrors.create("ai_provider.model_unavailable");
      }
      const saved = await this.#env.CONNECT.savePersonalAiProviderKey(
        input.data,
        userId,
        previous.data
      ).catch(refused);
      return changed(this.#env, saved);
    });
  }

  async update(request: PersonalAiUpdate): Promise<PersonalAiProviderKey> {
    return await withPerson(this.#check, async ({ userId }) => {
      const access = await accessFor(this.#env, userId);
      const input = personalAiUpdateSchema.safeParse(request);
      if (!input.success) {
        throw aiProviderErrors.create("ai_provider.invalid");
      }
      const { revision, model, enabled, maxOutputTokens } = input.data;
      const key =
        await this.#env.CONNECT.personalAiProviderKey(userId).catch(refused);
      if (key?.revision !== revision) {
        throw aiProviderErrors.create("ai_provider.failed");
      }
      // Pausing stays possible after revocation or a model leaving the
      // catalog, but only on its own: setting or clearing the limit is not.
      const pausing =
        key.enabled &&
        !enabled &&
        key.model === model &&
        maxOutputTokens === undefined;
      if (!access && !pausing) {
        throw roleErrors.create("role.forbidden");
      }
      if (!pausing && !personalModelOf(key.provider, model)) {
        throw aiProviderErrors.create("ai_provider.model_unavailable");
      }
      const saved = await this.#env.CONNECT.updatePersonalAiProviderKey(
        userId,
        revision,
        model,
        enabled,
        maxOutputTokens
      ).catch(refused);
      return changed(this.#env, saved);
    });
  }

  async remove(revision: string): Promise<void> {
    await withPerson(this.#check, async ({ userId }) => {
      await accessFor(this.#env, userId);
      const previous = personalAiRevisionSchema.safeParse(revision);
      if (!previous.success) {
        throw aiProviderErrors.create("ai_provider.invalid");
      }
      const removed = await this.#env.CONNECT.removePersonalAiProviderKey(
        userId,
        previous.data
      ).catch(refused);
      changed(this.#env, removed);
    });
  }
}
