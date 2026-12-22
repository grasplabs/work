import { z } from "zod";

import {
  aiModelChoiceSchema,
  aiProviderAddSchema,
  compatibleOutputTokensSchema,
} from "./ai-providers.ts";
import type {
  AiProviderKey,
  AiProviderModel,
  OrganizationProviderId,
} from "./ai-providers.ts";

/** Changes on every save, including a change of model or a pause. */
export const personalAiRevisionSchema = z.uuid();

const selection = {
  model: aiModelChoiceSchema.shape.defaultModel,
  enabled: z.boolean(),
};

export const personalAiUpdateSchema = z.strictObject({
  revision: personalAiRevisionSchema,
  ...selection,
  /**
   * Only for an OpenAI-compatible endpoint: null goes back to the
   * endpoint's own default, and leaving it out keeps the limit as it is.
   */
  maxOutputTokens: compatibleOutputTokensSchema.nullable().optional(),
});
export type PersonalAiUpdate = z.input<typeof personalAiUpdateSchema>;

/** The same provider and endpoint requirements apply to a member's key. */
export const personalAiProviderKeySaveSchema = z.discriminatedUnion(
  "provider",
  [
    aiProviderAddSchema.options[0].extend(selection),
    aiProviderAddSchema.options[1].extend(selection),
  ]
);
export type PersonalAiProviderKeySave = z.input<
  typeof personalAiProviderKeySaveSchema
>;

/** Connect keeps the choice and key together. Only its mask leaves Connect. */
export interface PersonalAiProviderKey
  extends AiProviderKey, Omit<PersonalAiUpdate, "maxOutputTokens"> {}

export interface PersonalAiListing {
  /** Whether Grasp's staff allow personal AI for this organization. */
  access: boolean;
  key: PersonalAiProviderKey | null;
  available: {
    provider: OrganizationProviderId;
    models: AiProviderModel[];
  }[];
}

/** A member's own chat provider. The session alone identifies the owner. */
export interface PersonalAiApi {
  get: () => Promise<PersonalAiListing>;
  /** A null revision means a first save, only if there is no key yet. */
  save: (
    request: PersonalAiProviderKeySave,
    revision: string | null
  ) => Promise<PersonalAiProviderKey>;
  update: (request: PersonalAiUpdate) => Promise<PersonalAiProviderKey>;
  /** The owner can still remove a key when personal AI is unavailable. */
  remove: (revision: string) => Promise<void>;
}
