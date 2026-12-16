import { modelEfforts } from "@grasp-os/shared/models";
import type { ModelEffort, ModelEfforts } from "@grasp-os/shared/models";

// The model a person asks with and how hard it thinks: one choice, kept in
// this browser for each person, so the next question, on any page and
// after a reload, asks as the last one did. Only what they chose is kept;
// what applies is worked out against what core offers now
// (`chats.offered()`), so a model no longer allowed, or
// an effort the model doesn't take, falls back to the default.

/** What a person last chose, as far as they chose it. */
export interface ModelChoice {
  model?: string;
  effort?: ModelEffort;
}

/** The model and effort a question names: no effort for a model that doesn't think. */
export interface ResolvedChoice {
  model: string;
  effort: ModelEffort | undefined;
}

/** Whether `value` is one of the efforts, as a stored or picked value may not be. */
export const isEffort = (value: unknown): value is ModelEffort =>
  modelEfforts.some((effort) => effort === value);

/**
 * `choice` against what core offers: its model while it is allowed, else
 * the default (the first); its effort while it is that model's and the
 * model takes it, else the model's own default.
 */
export const resolveChoice = (
  models: readonly string[],
  efforts: Readonly<Record<string, ModelEfforts>>,
  choice: ModelChoice
): ResolvedChoice => {
  const model =
    choice.model !== undefined && models.includes(choice.model)
      ? choice.model
      : (models[0] ?? "");
  const offered = Object.hasOwn(efforts, model) ? efforts[model] : undefined;
  const levels = offered?.levels ?? [];
  // The effort goes with the model it was chosen for: a model that falls
  // back to the default starts at that model's own default.
  const effort =
    choice.model === model &&
    choice.effort !== undefined &&
    levels.includes(choice.effort)
      ? choice.effort
      : (offered?.default ?? undefined);
  return { model, effort };
};

/**
 * The effort a question names to core: the one shown only where the person
 * chose it (`choice`) for the model it goes to; none where it is that
 * model's own default, which core applies itself (and lowers for a chat's
 * first question that only greets).
 */
export const chosenEffort = (
  shown: ResolvedChoice,
  choice: ModelChoice
): ModelEffort | undefined =>
  choice.model === shown.model &&
  choice.effort !== undefined &&
  choice.effort === shown.effort
    ? shown.effort
    : undefined;

/**
 * The choice once the person picks `model`: the effort they see now goes
 * with it where that model takes it, and none otherwise, so a model never
 * brings back an effort chosen for another, out of sight since.
 */
export const switchModel = (
  efforts: Readonly<Record<string, ModelEfforts>>,
  shown: ResolvedChoice,
  model: string
): ModelChoice => {
  const levels = Object.hasOwn(efforts, model) ? efforts[model]?.levels : [];
  return shown.effort !== undefined && levels?.includes(shown.effort) === true
    ? { model, effort: shown.effort }
    : { model };
};

const keyOf = (userId: string): string => `grasp.chat.choice.${userId}`;

/** What `userId` last chose in this browser; nothing when it can't be read. */
export const readChoice = (userId: string): ModelChoice => {
  let stored: unknown;
  try {
    stored = JSON.parse(localStorage.getItem(keyOf(userId)) ?? "null");
  } catch {
    // Storage refused (a private window) or not JSON: nothing chosen.
    return {};
  }
  if (typeof stored !== "object" || stored === null) {
    return {};
  }
  const model: unknown = Reflect.get(stored, "model");
  const effort: unknown = Reflect.get(stored, "effort");
  return {
    ...(typeof model === "string" ? { model } : {}),
    ...(isEffort(effort) ? { effort } : {}),
  };
};

/** Keeps `choice` as `userId`'s in this browser, where storage allows. */
export const writeChoice = (userId: string, choice: ModelChoice): void => {
  try {
    localStorage.setItem(keyOf(userId), JSON.stringify(choice));
  } catch {
    // Storage refused: the choice lasts until the page reloads.
  }
};
