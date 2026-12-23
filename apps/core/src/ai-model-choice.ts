import {
  aiModelChoiceNowSchema,
  aiSmallModelSchema,
  aiSourceSchema,
  graspAi,
} from "@grasp-os/shared/ai-providers";
import type {
  AiAccess,
  AiModelChoiceNow,
  AiProviderId,
  AiProviderRoute,
  AiProviderRoutes,
  AiSource,
} from "@grasp-os/shared/ai-providers";
import { log } from "@grasp-os/shared/log";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { orgSettings } from "./db/core/schema.ts";
import {
  catalogModelsOf,
  parseModelRef,
  pricedModelsOf,
  smallModelFor,
} from "./model-catalog.ts";
import type { ModelRef, PricedModel } from "./model-catalog.ts";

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
// usable (`smallModelOf`). And Grasp's AI as Grasp's staff set it for
// the organization from Grasp's admin (grasp-ai.ts): the model it runs on
// (`grasp_ai_model`) and its monthly limit (`grasp_ai_limit`), none until
// they set one.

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

/** The setting's kind in `org_settings` for the model Grasp's staff chose for Grasp's AI. */
export const graspAiModelKind = "grasp_ai_model";

/** The model chosen for Grasp's AI as stored. */
export const storedGraspModelSchema = z.strictObject({ model: z.string() });

/** The setting's kind in `org_settings` for the monthly limit Grasp's staff set for Grasp's AI. */
export const graspAiLimitKind = "grasp_ai_limit";

/** The monthly limit as stored. */
export const storedGraspLimitSchema = z.strictObject({
  limitUsd: z.int().min(1),
});

/** `value`, the stored model chosen for Grasp's AI: none when it no longer parses. */
export const storedGraspModelOf = (value: string): string | undefined =>
  storedAs(value, storedGraspModelSchema)?.model;

/** Each switch is a separate, staff-only setting. Only the exact grant opens access. */
export const aiAccessKind = (scope: keyof AiAccess) => `ai_access_${scope}`;
export const aiAccessValue = (allowed: boolean) => JSON.stringify({ allowed });

const setting = (kind: string) =>
  sql`(SELECT ${orgSettings.value} FROM ${orgSettings} WHERE ${orgSettings.kind} = ${kind})`;

export const personalAiAllowed = sql`coalesce(${setting(aiAccessKind("personal"))} = ${aiAccessValue(true)}, 0)`;

/** Plain workerd and local development have no hosted staff to grant access. */
export const organizationAiAllowed = (env: Pick<Env, "RUNTIME_PROFILE">) =>
  sql`coalesce(${setting(aiAccessKind("organization"))} = ${aiAccessValue(true)}, ${env.RUNTIME_PROFILE === "workerd" ? 1 : 0})`;

const storedModels = (small: string | null, grasp: string | null) => {
  const storedSmall =
    small === null ? undefined : storedAs(small, storedSmallModelSchema);
  if (small !== null && storedSmall === undefined) {
    log.warn("ai_small_model.unreadable", {});
  }
  const storedGrasp = grasp === null ? undefined : storedGraspModelOf(grasp);
  if (grasp !== null && storedGrasp === undefined) {
    log.warn("grasp_ai_model.unreadable", {});
  }
  return { small: storedSmall?.model ?? null, grasp: storedGrasp ?? null };
};

/**
 * Read access and the choices it governs together. A fresh hosted deployment
 * starts on Grasp AI. A revoked permission never changes who pays. Keep the
 * source and withhold the models until access is restored or an admin switches.
 * An unreadable source also stops routing instead of guessing whose key to use.
 */
export const readAiSettings = async (
  env: Pick<Env, "DB" | "RUNTIME_PROFILE">
): Promise<{
  access: AiAccess;
  choice: AiModelChoiceNow | null;
  source: AiSource;
  small: string | null;
  grasp: string | null;
}> => {
  const { organization, personal, choice, source, small, grasp } =
    await drizzle(env.DB).get<{
      organization: number;
      personal: number;
      choice: string | null;
      source: string | null;
      small: string | null;
      grasp: string | null;
    }>(sql`SELECT
    ${organizationAiAllowed(env)} AS organization,
    ${personalAiAllowed} AS personal,
    ${setting(aiModelsKind)} AS choice,
    ${setting(aiSourceKind)} AS source,
    ${setting(aiSmallModelKind)} AS small,
    ${setting(graspAiModelKind)} AS grasp`);
  const stored =
    source === null ? undefined : storedAs(source, storedSourceSchema);
  const unreadable = source !== null && stored === undefined;
  if (unreadable) {
    log.warn("ai_source.unreadable", {});
  }
  const models = storedModels(small, grasp);
  const canUseOwn = organization === 1 && !unreadable;
  const freshHosted = source === null && env.RUNTIME_PROFILE === "cloudflare";
  return {
    access: { organization: organization === 1, personal: personal === 1 },
    choice: canUseOwn && choice !== null ? storedChoiceOf(choice) : null,
    source: stored?.source ?? (freshHosted ? "grasp" : "own"),
    small: canUseOwn ? models.small : null,
    grasp: models.grasp,
  };
};

/** A model Grasp's AI runs on: its provider, and the model as `<provider>/<model>`. */
export interface GraspAiModel {
  provider: AiProviderId;
  model: string;
}

/** Every model staff can choose for Grasp's AI: each of Grasp's providers' priced models (`pricedModelsOf`). */
export const graspAiModelsOf = (): PricedModel[] =>
  graspAi.providers.flatMap((provider) => pricedModelsOf(provider));

/**
 * How `model`, chosen for Grasp's AI, stands on this deployment: it
 * `runs`; the catalog doesn't offer it for Grasp's AI (`not_offered`: not
 * of Grasp's providers, retired, or without a price); or Grasp has no key
 * here for its provider (`no_key`).
 */
export const graspModelStanding = (
  routes: AiProviderRoutes,
  model: string
): { runs: GraspAiModel } | { refused: "not_offered" | "no_key" } => {
  const offered = graspAiModelsOf().find((each) => each.model === model);
  if (offered === undefined) {
    return { refused: "not_offered" };
  }
  return routes.platform.includes(offered.provider)
    ? { runs: { provider: offered.provider, model: offered.model } }
    : { refused: "no_key" };
};

/**
 * Grasp's AI on this deployment: the model Grasp's staff chose
 * (`chosen`) while it runs here (`graspModelStanding`); else, as for an
 * organization nobody chose for, the first of the default rule's models
 * whose provider Grasp has a key for here; none without one.
 */
export const graspAiOf = (
  routes: AiProviderRoutes,
  chosen: string | null
): GraspAiModel | undefined => {
  const standing =
    chosen === null ? undefined : graspModelStanding(routes, chosen);
  return standing !== undefined && "runs" in standing
    ? standing.runs
    : graspAi.models.find(({ provider }) => routes.platform.includes(provider));
};

/**
 * The model small tasks go to on Grasp's AI that runs on `main`: Grasp's
 * own pick for them (`graspAi.small`) where Grasp has a key for its
 * provider here, and otherwise the cheapest of `main`'s provider
 * (`smallModelFor`).
 */
export const graspSmallModelOf = (
  routes: AiProviderRoutes,
  main: GraspAiModel
): GraspAiModel =>
  routes.platform.includes(graspAi.small.provider)
    ? graspAi.small
    : { provider: main.provider, model: smallModelFor(main.model) };

/** Whether this deployment has a key of Grasp's for Grasp's AI: its default rule runs wherever any of its models does. */
export const graspAiAvailable = (routes: AiProviderRoutes): boolean =>
  graspAiOf(routes, null) !== undefined;

/** Whether `route` (one connected key/endpoint) can serve `ref`. */
export const routeMatchesRef = (
  route: Pick<AiProviderRoute, "id" | "provider">,
  ref: ModelRef
): boolean =>
  ref.provider === "openai-compatible"
    ? route.provider === "openai-compatible" && route.id === ref.endpointId
    : route.provider === ref.provider;

/** Whether `model` is served by one of `keys`. */
export const isModelOf = (
  keys: readonly Pick<AiProviderRoute, "id" | "provider">[],
  model: string
): boolean => {
  const ref = parseModelRef(model);
  return ref !== undefined && keys.some((key) => routeMatchesRef(key, ref));
};

/** Whether `model` is one of a provider or endpoint the organization connected. */
export const isConnectedModel = (
  routes: AiProviderRoutes,
  model: string
): boolean => isModelOf(routes.organization, model);

/**
 * `choice` without the models of providers or endpoints not in `keys`: its
 * default none when it was of one removed.
 */
export const choiceOf = (
  keys: readonly Pick<AiProviderRoute, "id" | "provider">[],
  choice: AiModelChoiceNow | null
): AiModelChoiceNow | null =>
  choice === null
    ? null
    : {
        defaultModel:
          choice.defaultModel !== null && isModelOf(keys, choice.defaultModel)
            ? choice.defaultModel
            : null,
        fallbacks: choice.fallbacks.filter((model) => isModelOf(keys, model)),
      };

/** The choice as it stands: each model of a provider or endpoint still connected. */
export const choiceNow = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null
): AiModelChoiceNow | null => choiceOf(routes.organization, choice);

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
 * key, the ones its admins chose (`chosenModels`). On Grasp's AI, its
 * one model (`graspAiOf`, with the model Grasp's staff chose, `grasp`)
 * and no other, whatever it chose or connected (its small tasks go
 * elsewhere, `smallModelOf`, which no other call may); none where this
 * deployment has no key of Grasp's for it, never a model on its own key
 * instead: a call goes on the key the organization chose, or nowhere.
 */
export const usableModels = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null,
  source: AiSource,
  grasp: string | null
): string[] => {
  if (source === "grasp") {
    const model = graspAiOf(routes, grasp);
    return model === undefined ? [] : [model.model];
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
 * The model every small call of core's own (a chat's title, a person's
 * Home) goes to now, the one place that decides it: on the organization's
 * own key, the model its admins chose for small tasks (`small`) while it
 * is usable
 * (`isUsableSmallModel`), and otherwise Automatic's
 * (`automaticSmallModelOf`); the gateway lets either through beside the
 * models its admins chose. On Grasp's AI, Grasp's model for them
 * (`graspSmallModelOf`). None while it has no model to use.
 */
export const smallModelOf = (
  routes: AiProviderRoutes,
  choice: AiModelChoiceNow | null,
  source: AiSource,
  small: string | null,
  grasp: string | null
): string | undefined => {
  if (source === "grasp") {
    const main = graspAiOf(routes, grasp);
    return main === undefined
      ? undefined
      : graspSmallModelOf(routes, main).model;
  }
  return small !== null && isUsableSmallModel(routes, small)
    ? small
    : automaticSmallModelOf(routes, choice);
};
