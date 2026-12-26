import { aiProviders, featuredModels } from "@grasp-os/shared/ai-providers";
import type {
  AiAccess,
  AiProviderKey,
  AiProviderRoute,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { errorName, log } from "@grasp-os/shared/log";
import { modelErrors } from "@grasp-os/shared/models";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { routeMatchesRef } from "./ai-model-choice.ts";
import { personalAiSettings } from "./db/core/schema.ts";
import { catalogModelsOf, isRouteApi, parseModelRef } from "./model-catalog.ts";
import type { ModelRef } from "./model-catalog.ts";

/** Whether `ref` is a chat model whose API the gateway can route through connect. */
export const isPersonalChatModel = (
  ref: ModelRef | undefined,
  provider: OrganizationProviderId
): boolean => {
  if (ref?.provider !== provider) {
    return false;
  }
  const { api, type } = ref.catalog;
  return (
    (type === undefined || type === "chat") &&
    isRouteApi(api) &&
    (provider === "openai-compatible" ||
      aiProviders[provider].baseUrls[api] !== undefined)
  );
};

/** Whether `model` is a usable chat model served by one of `keys`. */
export const findPersonalKeyForModel = (
  keys: readonly AiProviderKey[],
  model: string
): { key: AiProviderKey; ref: ModelRef } | undefined => {
  const ref = parseModelRef(model);
  if (ref === undefined) {
    return undefined;
  }
  const key = keys.find(
    (each) =>
      routeMatchesRef(each, ref) && isPersonalChatModel(ref, each.provider)
  );
  return key === undefined ? undefined : { key, ref };
};

/** Chat models of `provider` that a personal key can serve. */
export const personalCatalogModelsOf = (provider: OrganizationProviderId) =>
  catalogModelsOf(provider).filter(({ model }) =>
    isPersonalChatModel(parseModelRef(model), provider)
  );

/** Read a member's Personal AI toggle and default model from core's DB. */
export const readPersonalAiSettings = async (
  env: Pick<Env, "DB">,
  userId: string
): Promise<{ enabled: boolean; defaultModel: string | null }> => {
  const row = await drizzle(env.DB)
    .select({
      enabled: personalAiSettings.enabled,
      defaultModel: personalAiSettings.defaultModel,
    })
    .from(personalAiSettings)
    .where(eq(personalAiSettings.userId, userId))
    .get();
  return row ?? { enabled: false, defaultModel: null };
};

/**
 * The models offered in a member's chat picker when Personal AI is active:
 * their default model first, followed by the featured models of every
 * connected first-party provider they added.
 */
export const offeredPersonalModels = (
  keys: readonly AiProviderKey[],
  defaultModel: string
): string[] => {
  const featured = keys.flatMap((key) =>
    featuredModels[key.provider].filter(
      (model) => findPersonalKeyForModel([key], model) !== undefined
    )
  );
  return [...new Set([defaultModel, ...featured])];
};

export type PersonalRoute = Pick<
  AiProviderRoute,
  "id" | "revision" | "provider" | "baseUrl" | "maxOutputTokens"
> & {
  model: string;
  ref: ModelRef;
};

export interface PersonalChatActive {
  defaultModel: string;
  models: string[];
  keys: AiProviderKey[];
}

export interface PersonalChatChoice {
  /** Kept visible after revocation so the member can pause or remove their keys. */
  available: boolean;
  /** An active personal choice cannot silently switch to another payer. */
  invalid?: true;
  active?: PersonalChatActive;
}

/** Resolves `askedModel` (or default) against the member's active personal keys. */
export const personalRouteFor = (
  active: PersonalChatActive,
  askedModel?: string
): PersonalRoute | undefined => {
  const model = askedModel ?? active.defaultModel;
  const matched = findPersonalKeyForModel(active.keys, model);
  if (matched === undefined) {
    return undefined;
  }
  const { key, ref } = matched;
  return {
    id: key.id,
    revision: key.revision,
    provider: key.provider,
    baseUrl: key.baseUrl,
    ...(key.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: key.maxOutputTokens }),
    model,
    ref,
  };
};

/** For a member's own chat only. Connect checks key ID and revision again on use. */
export const personalChatChoice = async (
  env: Env,
  userId: string,
  access: AiAccess
): Promise<PersonalChatChoice> => {
  let keys: AiProviderKey[];
  let settings: { enabled: boolean; defaultModel: string | null };
  try {
    [keys, settings] = await Promise.all([
      env.CONNECT.aiProviderKeys({ scope: "personal", userId }),
      readPersonalAiSettings(env, userId),
    ]);
  } catch (error) {
    log.warn("personal_ai.choice_unread", { errorName: errorName(error) });
    // An unreadable choice must never silently move a chat to another provider.
    throw modelErrors.create("model.failed");
  }
  if (!settings.enabled) {
    return { available: access.personal || keys.length > 0 };
  }
  if (
    !access.personal ||
    settings.defaultModel === null ||
    findPersonalKeyForModel(keys, settings.defaultModel) === undefined
  ) {
    return { available: true, invalid: true };
  }
  return {
    available: true,
    active: {
      defaultModel: settings.defaultModel,
      models: offeredPersonalModels(keys, settings.defaultModel),
      keys,
    },
  };
};
