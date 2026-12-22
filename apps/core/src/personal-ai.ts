import { aiProviders } from "@grasp-os/shared/ai-providers";
import type {
  AiAccess,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import { modelErrors } from "@grasp-os/shared/models";
import type { PersonalAiProviderKey } from "@grasp-os/shared/personal-ai";

import { isRouteApi, parseModelRef } from "./model-catalog.ts";

/** A chat model of this provider with a transport the gateway can use. */
export const personalModelOf = (
  provider: OrganizationProviderId,
  model: string
): boolean => {
  const ref = parseModelRef(model);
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

type PersonalRoute = Pick<
  PersonalAiProviderKey,
  "provider" | "baseUrl" | "model" | "revision" | "maxOutputTokens"
>;

interface PersonalChatChoice {
  /** Kept visible after revocation so the member can pause or remove their key. */
  available: boolean;
  /** An active personal choice cannot silently switch to another payer. */
  invalid?: true;
  route?: PersonalRoute;
}

/** For a member's own chat only. Connect checks this revision again on use. */
export const personalChatChoice = async (
  env: Env,
  userId: string,
  access: AiAccess
): Promise<PersonalChatChoice> => {
  let key: PersonalAiProviderKey | null;
  try {
    key = await env.CONNECT.personalAiProviderKey(userId);
  } catch {
    // An unreadable choice must never silently move a chat to another provider.
    throw modelErrors.create("model.failed");
  }
  if (key?.enabled !== true) {
    return { available: access.personal || key !== null };
  }
  const { provider, baseUrl, model, revision, maxOutputTokens } = key;
  if (!access.personal || !personalModelOf(provider, model)) {
    return { available: true, invalid: true };
  }
  return {
    available: true,
    route: {
      provider,
      baseUrl,
      model,
      revision,
      ...(maxOutputTokens === undefined ? {} : { maxOutputTokens }),
    },
  };
};
