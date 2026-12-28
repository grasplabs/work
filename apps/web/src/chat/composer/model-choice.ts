import { chatQuestionCredentials, modelEfforts } from "@grasp-os/shared/models";
import type {
  ChatQuestionCredential,
  ModelEffort,
  ModelEfforts,
} from "@grasp-os/shared/models";

// The model a person asks with and how hard it thinks: one choice, kept in
// this browser for each person, so the next question, on any page and
// after a reload, asks as the last one did. Only what they chose is kept;
// what applies is worked out against what core offers now
// (`chats.offered()`), so a model no longer allowed, or
// an effort the model doesn't take, falls back to the default.

/** What a person last chose, as far as they chose it. */
export interface ModelChoice {
  model?: string;
  credential?: ChatQuestionCredential;
  effort?: ModelEffort;
}

/** The model, optional explicit payer, and effort a question names. */
export interface ResolvedChoice {
  model: string;
  credential?: ChatQuestionCredential | undefined;
  effort: ModelEffort | undefined;
}

/** Separate Personal and Organization model lists when Personal AI is active alongside org models. */
export interface ModelGroups {
  personal?: readonly string[];
  organization?: readonly string[];
}

/** Whether `value` is one of the efforts, as a stored or picked value may not be. */
export const isEffort = (value: unknown): value is ModelEffort =>
  modelEfforts.some((effort) => effort === value);

/** Whether `value` is one of the explicit chat payers (`"personal"` or `"organization"`). */
export const isChatCredential = (
  value: unknown
): value is ChatQuestionCredential =>
  chatQuestionCredentials.some((credential) => credential === value);

const resolveGroupedModel = (
  personal: readonly string[],
  organization: readonly string[],
  choice: ModelChoice
): { model: string; credential: ChatQuestionCredential } => {
  if (
    choice.credential === "organization" &&
    choice.model !== undefined &&
    organization.includes(choice.model)
  ) {
    return { model: choice.model, credential: "organization" };
  }
  if (
    choice.credential !== "organization" &&
    choice.model !== undefined &&
    personal.includes(choice.model)
  ) {
    return { model: choice.model, credential: "personal" };
  }
  if (
    choice.credential === undefined &&
    choice.model !== undefined &&
    organization.includes(choice.model)
  ) {
    return { model: choice.model, credential: "organization" };
  }
  return { model: personal[0] ?? "", credential: "personal" };
};

const resolveModelSelection = (
  models: readonly string[],
  choice: ModelChoice,
  groups?: ModelGroups
): {
  model: string;
  credential: ChatQuestionCredential | undefined;
  grouped: boolean;
} => {
  const personal = groups?.personal ?? [];
  const organization = groups?.organization ?? [];
  if (personal.length > 0 && organization.length > 0) {
    return {
      ...resolveGroupedModel(personal, organization, choice),
      grouped: true,
    };
  }
  return {
    model:
      choice.model !== undefined && models.includes(choice.model)
        ? choice.model
        : (models[0] ?? ""),
    credential: undefined,
    grouped: false,
  };
};

/**
 * `choice` against what core offers: its model (and payer, when both Personal
 * and Organization groups are offered) while it is allowed, else the default
 * (the first); its effort while it is that model's and the model takes it,
 * else the model's own default.
 */
export const resolveChoice = (
  models: readonly string[],
  efforts: Readonly<Record<string, ModelEfforts>>,
  choice: ModelChoice,
  groups?: ModelGroups
): ResolvedChoice => {
  const { model, credential, grouped } = resolveModelSelection(
    models,
    choice,
    groups
  );
  const offered = Object.hasOwn(efforts, model) ? efforts[model] : undefined;
  const levels = offered?.levels ?? [];
  const samePick =
    choice.model === model &&
    (!grouped ||
      choice.credential === undefined ||
      choice.credential === credential);
  // The effort goes with the model it was chosen for: a model that falls
  // back to the default starts at that model's own default.
  const effort =
    samePick && choice.effort !== undefined && levels.includes(choice.effort)
      ? choice.effort
      : (offered?.default ?? undefined);
  return {
    model,
    ...(credential === undefined ? {} : { credential }),
    effort,
  };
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
  (shown.credential === undefined ||
    choice.credential === undefined ||
    choice.credential === shown.credential) &&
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
  model: string,
  credential?: ChatQuestionCredential
): ModelChoice => {
  const levels = Object.hasOwn(efforts, model) ? efforts[model]?.levels : [];
  return {
    model,
    ...(credential === undefined ? {} : { credential }),
    ...(shown.effort !== undefined && levels?.includes(shown.effort) === true
      ? { effort: shown.effort }
      : {}),
  };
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
  const credential: unknown = Reflect.get(stored, "credential");
  const effort: unknown = Reflect.get(stored, "effort");
  return {
    ...(typeof model === "string" ? { model } : {}),
    ...(isChatCredential(credential) ? { credential } : {}),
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
