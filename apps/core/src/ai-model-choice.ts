import {
  aiModelChoiceNowSchema,
  aiSmallModelSchema,
  aiSourceSchema,
  graspAi,
} from "@grasp-os/shared/ai-providers";
import type {
  AiModelChoiceNow,
  AiProviderId,
  AiProviderRoutes,
  AiSource,
} from "@grasp-os/shared/ai-providers";
import { log } from "@grasp-os/shared/log";
import { eq, inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { orgSettings } from "./db/core/schema.ts";
import {
  catalogModelsOf,
  parseModelRef,
  smallModelFor,
} from "./model-catalog.ts";

// The organization's own AI providers, as core's model gateway routes by
// them (models.ts): which providers it connected, from connect, which holds
// their keys (`aiProviderRoutes`, never a key), and the models its admins
// chose, its default and fallbacks, kept beside its other settings
// (`org_settings`, kind `ai_models`): the only models its calls may use.
// A provider's removal drops its models from the choice (ai-providers.ts),
// and the choice is read as it stands, each model of a provider still
// connected (`choiceNow`), so a removed one is never offered, saved again
// or called. Beside them, the model they chose for small tasks
// (`org_settings`, kind `ai_small_model`), none for Automatic: kept as
// they chose it, as a provider comes and goes, and used only while it is
// usable (`smallModelOf`).

/** The setting's kind in `org_settings`. */
export const aiModelsKind = "ai_models";

/** The organization's providers and Grasp's, from connect: never a key. */
export const aiRoutesOf = async (
  env: Pick<Env, "CONNECT">
): Promise<AiProviderRoutes> => await env.CONNECT.aiProviderRoutes();

/** `value`, stored as JSON, as `schema` reads it; none when it no longer parses. */
const storedAs = <Output>(
  value: string,
  schema: z.ZodType<Output>
): Output | undefined => {
  try {
    return schema.safeParse(JSON.parse(value)).data;
  } catch {
    return undefined;
  }
};

/** The models stored as `value`, checked again as read: none when it no longer parses. */
const storedChoiceOf = (value: string): AiModelChoiceNow | null => {
  const choice = storedAs(value, aiModelChoiceNowSchema);
  if (choice === undefined) {
    log.warn("ai_models.unreadable", {});
  }
  return choice ?? null;
};

/**
 * The models the organization's admins chose, and the stored value they
 * were read from, for a write that only lands while it is still that
 * value: none until they chose, or when it no longer parses.
 */
export const readStoredChoice = async (
  env: Pick<Env, "DB">
): Promise<{ value: string; choice: AiModelChoiceNow } | null> => {
  const [row] = await drizzle(env.DB)
    .select({ value: orgSettings.value })
    .from(orgSettings)
    .where(eq(orgSettings.kind, aiModelsKind));
  const choice = row === undefined ? null : storedChoiceOf(row.value);
  return row === undefined || choice === null
    ? null
    : { value: row.value, choice };
};

/** The setting's kind in `org_settings` for whose key the organization's AI runs on. */
export const aiSourceKind = "ai_source";

const storedSourceSchema = z.strictObject({ source: aiSourceSchema });

/** The setting's kind in `org_settings` for the model of small tasks. */
export const aiSmallModelKind = "ai_small_model";

/** The model for small tasks as stored: none for Automatic. */
const storedSmallModelSchema = z.strictObject({
  model: aiSmallModelSchema,
});

/**
 * The models the organization's admins chose (none until they chose, or
 * when it no longer parses) and whose key its AI runs on, in one query.
 * Its AI runs on its own key until its admins chose Grasp's AI, and on its
 * own again when what is stored no longer parses: never Grasp's key by
 * default or by mistake, as Grasp pays for every call on it. And the
 * model they chose for small tasks: Automatic until they chose one, or
 * when it no longer parses.
 */
export const readAiSettings = async (
  env: Pick<Env, "DB">
): Promise<{
  choice: AiModelChoiceNow | null;
  source: AiSource;
  small: string | null;
}> => {
  const rows = await drizzle(env.DB)
    .select({ kind: orgSettings.kind, value: orgSettings.value })
    .from(orgSettings)
    .where(
      inArray(orgSettings.kind, [aiModelsKind, aiSourceKind, aiSmallModelKind])
    );
  const valueOf = (kind: string) =>
    rows.find((row) => row.kind === kind)?.value;
  const choice = valueOf(aiModelsKind);
  const source = valueOf(aiSourceKind);
  const stored =
    source === undefined ? undefined : storedAs(source, storedSourceSchema);
  if (source !== undefined && stored === undefined) {
    log.warn("ai_source.unreadable", {});
  }
  const small = valueOf(aiSmallModelKind);
  const storedSmall =
    small === undefined ? undefined : storedAs(small, storedSmallModelSchema);
  if (small !== undefined && storedSmall === undefined) {
    log.warn("ai_small_model.unreadable", {});
  }
  return {
    choice: choice === undefined ? null : storedChoiceOf(choice),
    source: stored?.source ?? "own",
    small: storedSmall?.model ?? null,
  };
};

/** Grasp's AI on this deployment: its first model whose provider Grasp has a key for here; none without one. */
export const graspAiOf = (
  routes: AiProviderRoutes
): (typeof graspAi.models)[number] | undefined =>
  graspAi.models.find(({ provider }) => routes.platform.includes(provider));

/** Whether this deployment has a key of Grasp's for Grasp's AI. */
export const graspAiAvailable = (routes: AiProviderRoutes): boolean =>
  graspAiOf(routes) !== undefined;

/** Whether `model` is one of `providers`. */
const isModelOf = (
  providers: readonly AiProviderId[],
  model: string
): boolean => {
  const ref = parseModelRef(model);
  return (
    ref !== undefined && providers.some((provider) => provider === ref.provider)
  );
};

/** The providers the organization connected. */
const connectedOf = (routes: AiProviderRoutes): AiProviderId[] =>
  routes.organization.map(({ provider }) => provider);

/** Whether `model` is one of a provider the organization connected. */
export const isConnectedModel = (
  routes: AiProviderRoutes,
  model: string
): boolean => isModelOf(connectedOf(routes), model);

/**
 * `choice` without the models of providers other than `providers`: its
 * default none when it was of one of them.
 */
export const choiceOf = (
  providers: readonly AiProviderId[],
  choice: AiModelChoiceNow | null
): AiModelChoiceNow | null =>
  choice === null
    ? null
    : {
        defaultModel:
          choice.defaultModel !== null &&
          isModelOf(providers, choice.defaultModel)
            ? choice.defaultModel
            : null,
        fallbacks: choice.fallbacks.filter((model) =>
          isModelOf(providers, model)
        ),
      };

/** The choice as it stands: each model of a provider still connected. */
export const choiceNow = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null
): AiModelChoiceNow | null => choiceOf(connectedOf(routes), choice);

/**
 * The models the organization's calls may use, in order: its default,
 * then its fallbacks, each of a provider it still has connected. None
 * until it chose.
 */
export const chosenModels = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null
): string[] => {
  const now = choiceNow(routes, choice);
  return now === null
    ? []
    : [
        ...new Set(
          now.defaultModel === null
            ? now.fallbacks
            : [now.defaultModel, ...now.fallbacks]
        ),
      ];
};

/**
 * The models the organization's calls may use now, in order. On its own
 * key, the ones its admins chose (`chosenModels`). On Grasp's AI, Grasp's
 * one model and no other, whatever it chose or connected; none where this
 * deployment has no key of Grasp's for it, never a model on its own key
 * instead: a call goes on the key the organization chose, or nowhere.
 */
export const usableModels = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null,
  source: AiSource
): string[] => {
  if (source === "grasp") {
    const grasp = graspAiOf(routes);
    return grasp === undefined ? [] : [grasp.model];
  }
  return chosenModels(routes, choice);
};

/**
 * Whether `model`, chosen for small tasks, can be called now: of a
 * provider the organization still has connected and, where the provider
 * has a catalog, still in it, so a model the provider retired is never
 * asked. A custom endpoint's, which the organization names, while the
 * endpoint is connected.
 */
export const isUsableSmallModel = (
  routes: AiProviderRoutes,
  model: string
): boolean => {
  const ref = parseModelRef(model);
  return (
    ref !== undefined &&
    isConnectedModel(routes, model) &&
    (ref.provider === "openai-compatible" ||
      catalogModelsOf(ref.provider).some((each) => each.model === model))
  );
};

/**
 * Automatic's model for small tasks now: the cheapest of the
 * organization's default's provider (`smallModelFor`). None until it
 * has a default to use.
 */
export const automaticSmallModelOf = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null
): string | undefined => {
  const [main] = chosenModels(routes, choice);
  return main === undefined ? undefined : smallModelFor(main);
};

/**
 * The model every small call of core's own (a chat's title) goes to now,
 * the one place that decides it: on the organization's own key, the
 * model its admins chose for small tasks (`small`) while it is usable
 * (`isUsableSmallModel`), and otherwise Automatic's
 * (`automaticSmallModelOf`); the gateway lets either through beside the
 * models its admins chose. On Grasp's AI, its one model. None while it
 * has no model to use.
 */
export const smallModelOf = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null,
  source: AiSource,
  small: string | null
): string | undefined => {
  const [main] = usableModels(routes, choice, source);
  if (main === undefined || source === "grasp") {
    return main;
  }
  return small !== null && isUsableSmallModel(routes, small)
    ? small
    : automaticSmallModelOf(routes, choice);
};
