import { z } from "zod";

import { aiModelChoiceSchema } from "./ai-providers.ts";
import type {
  AiProviderAdd,
  AiProviderAdded,
  AiProviderListed,
  AiProvidersListing,
  AiProviderTest,
  AiProviderUpdate,
} from "./ai-providers.ts";
import type { PersonalMonthSpend } from "./models.ts";

/** Whether Personal AI is active for a member's chats, and their default model. */
export const personalAiChoiceSchema = z.strictObject({
  enabled: z.boolean(),
  defaultModel: aiModelChoiceSchema.shape.defaultModel.nullable(),
});
export type PersonalAiChoice = z.input<typeof personalAiChoiceSchema>;

/** A member's own AI providers and Personal AI toggle. */
export interface PersonalAiListing {
  /** Whether Grasp's staff allow Personal AI for this organization. */
  access: boolean;
  /** Whether Personal AI is active for this member's private web chats. */
  enabled: boolean;
  /** Default model when Personal AI is active; null until chosen. */
  defaultModel: string | null;
  providers: AiProviderListed[];
  offered: AiProvidersListing["offered"];
}

/**
 * A member's own AI providers (core's `/rpc`). Uses the exact same provider
 * add/update/test/remove contract as `AiProvidersApi`; the session alone
 * identifies the owner.
 */
export interface PersonalAiApi {
  list: () => Promise<PersonalAiListing>;
  /** Checks the key before saving it and sets a starting default model where needed. */
  add: (request: AiProviderAdd) => Promise<AiProviderAdded>;
  /** Updates a custom endpoint's label or output limit without re-pasting its key. */
  update: (request: AiProviderUpdate) => Promise<AiProviderListed>;
  /** One tiny call to `model`, or the provider's own test model. */
  test: (keyId: string, model?: string) => Promise<AiProviderTest>;
  /** Removes one personal key. The owner can still remove keys when Personal AI is disabled. */
  remove: (keyId: string, revision?: string) => Promise<void>;
  /** Enables or pauses Personal AI and sets the default personal model. */
  setChoice: (choice: PersonalAiChoice) => Promise<void>;
  /** What the signed-in member spent this month on My AI and on the company's AI. */
  spend: () => Promise<PersonalMonthSpend>;
}
