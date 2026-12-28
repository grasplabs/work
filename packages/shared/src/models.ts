import { defineErrorFamily } from "./errors.ts";

/** Why the model gateway refused or failed a model call. */
export const modelErrors = defineErrorFamily({
  "model.invalid_call":
    "The AI model couldn't take this request. If it keeps happening, contact Grasp support.",
  /** Grasp's AI is chosen, and this deployment has no route to it. */
  "model.unconfigured":
    "Grasp AI isn't set up here yet. Check Settings › AI & spend.",
  /** No AI provider connected, or no model chosen: no model to use. */
  "model.no_provider":
    "AI isn't set up for your company yet. An admin can set it up in Settings › AI & spend.",
  "model.provider_key_failed":
    "Your AI provider is refusing your company's key. An admin can check or replace it in Settings › AI & spend.",
  "model.personal_unavailable":
    "My AI is unavailable. Check your model or turn off My AI in Settings › My AI to use your company’s AI.",
  "model.personal_key_failed":
    "Your provider refused your My AI key. Replace it in Settings › My AI. Your company’s key was not used.",
  "model.personal_out_of_credit":
    "Your My AI account is out of credit. Add credit with your provider. Your company’s key was not used.",
  "model.provider_unavailable":
    "The AI model isn't responding, probably because of an outage. Try again later.",
  "model.not_allowed":
    "This AI model isn't allowed for your company. Choose another one.",
  /** The AI provider's rate limit, or a spending limit it reports as one. */
  "model.rate_limited":
    "The AI model is busy right now. Try again in a few minutes, or ask an admin to check the spending limit if it keeps happening.",
  /**
   * The organization's AI provider account has no credit left, or reached
   * its spending limit: asking again fails the same until an admin adds
   * credit or raises the limit at the provider. What a chat's answer
   * fails with (core's models/models.ts `streamFailureMessage`); a call that
   * throws says `model.rate_limited` with no wait to keep for the same.
   */
  "model.provider_out_of_credit":
    "Your company's AI account has reached its limit. An admin can add credit or raise the limit at your AI provider.",
  "model.answer_too_long":
    "This AI model can't write an answer that long. Ask for a shorter answer, or choose another model.",
  "model.grasp_limit_reached":
    "This request could exceed your company’s monthly Grasp AI limit. Try again later or check Settings › AI & spend.",
  /**
   * The catch-all: a provider failure Grasp doesn't recognise, Grasp's own
   * failure relaying the call, or a refusal of what the call reached.
   */
  "model.failed": "Grasp couldn't get an answer from the AI model. Try again.",
  /**
   * The provider refused the request itself, as it was (a bad request, a
   * prompt too long for the model, its content policy): asking the same
   * again gets the same.
   */
  "model.request_refused":
    "The AI model refused this request. Change what's asked, or tell an admin if it keeps happening.",
  "model.invalid_output":
    "The AI model gave an answer Grasp couldn't use. Try again.",
  /**
   * An answer slower than its request may take, never a stop someone asked
   * for: a call's, still on its way when the call's time ran out, which
   * says nothing of an outage (one whose provider sent nothing back is
   * `model.provider_unavailable`); or a streamed one the AI provider sent
   * nothing of for too long, or that ran past the longest a stream may
   * take.
   */
  "model.timeout": "The AI model took too long to answer. Try again.",
  /**
   * The model declined to answer: a refusal, or the provider's content
   * filter. Asking the same again gets the same.
   */
  "model.declined":
    "The AI model declined to answer this. Try asking in a different way.",
  /**
   * The conversation is past the model's context window, also once pi
   * summarized what of it could be: asking the same again gets the same.
   */
  "model.context_too_long":
    "This chat has become too long. Start a new chat to continue.",
});

/**
 * What a streamed model request waits on, said to the person while it
 * does: its AI provider's rate limit, for `seconds` before it asks again,
 * or the organization's next model, `<provider>/<model>`, which answers
 * instead (`ChatUpdate.waiting`).
 */
export type ModelWait =
  | { kind: "rate_limited"; seconds: number }
  | { kind: "fallback"; model: string };

/** One of {@link modelErrors}' codes: why the model gateway refused or failed a call. */
export type ModelErrorCode = Parameters<typeof modelErrors.create>[0];

/**
 * How hard a model thinks before it answers, least first: the levels
 * Claude and OpenAI both take. A model takes some, all or none of them
 * (`ChatsApi.offered`).
 */
export const modelEfforts = ["low", "medium", "high", "xhigh", "max"] as const;

/** One of {@link modelEfforts}. */
export type ModelEffort = (typeof modelEfforts)[number];

/**
 * Most characters of what a call is for (its purpose, such as
 * `chat.turn`): what the model gateway takes, and the audit log records.
 */
export const modelPurposeMaxLength = 64;

/** The effort of a call that names none. */
export const defaultModelEffort: ModelEffort = "medium";

/** The efforts a model takes, and the one a call that names none gets. */
export interface ModelEfforts {
  /** Least first; empty for a model that doesn't think. */
  levels: ModelEffort[];
  /**
   * {@link defaultModelEffort} as the model takes it: on a model without
   * medium, the level it gets instead. Null for one that doesn't think.
   */
  default: ModelEffort | null;
}

/** Which payer a chat question explicitly routes to when a member has Personal AI active. */
export const chatQuestionCredentials = ["personal", "organization"] as const;
export type ChatQuestionCredential = (typeof chatQuestionCredentials)[number];

/**
 * The models a question may name, the default first, and the efforts each
 * takes, read together (`ChatsApi.offered`).
 */
export interface OfferedModels {
  /** The person can set up a key, or has one they can still remove. */
  personalAvailable?: boolean;
  /** Their enabled key is blocked or its model is no longer available. */
  personalUnavailable?: boolean;
  models: string[];
  /** Present when Personal AI is active: the person's own models, default first. */
  personalModels?: string[];
  /** Present alongside `personalModels` when the organization also has usable models. */
  organizationModels?: string[];
  /** Human-readable labels for OpenAI-compatible endpoints, keyed by endpoint ID. */
  endpointLabels?: Record<string, string>;
  efforts: Record<string, ModelEfforts>;
}

/**
 * A workflow that spent: an App's own, by its ID in its App, or an
 * independent workflow (`appId` null), by its ID.
 */
export interface SpendingWorkflow {
  /** Null for an independent workflow. */
  appId: string | null;
  /** Null for an independent workflow, or once the App is gone. */
  appName: string | null;
  workflowId: string;
  /** An App's workflow's is its ID; an independent one's, null once it is gone. */
  name: string | null;
}

/** Most workflows one spend overview lists. */
export const modelSpendListed = 50;

/**
 * The model gateway's settings, as admins read them: the models the
 * organization's calls may use, and what the Apps' model bindings spent.
 */
export interface ModelSettings {
  /**
   * The models the deployment allows, as `<provider>/<model>`. Empty while
   * models aren't set up: every call is refused then.
   */
  models: string[];
  /** The UTC month spend counts in now, such as `2026-09`. */
  month: string;
  /**
   * The Apps' active model bindings, by App name and alias, with what each
   * spent this month: at most {@link bindingSpendListed}, and whether more
   * are bound.
   */
  bindings: { listed: ModelBindingSpend[]; more: boolean };
}

/** Most model bindings the settings list the spend of. */
export const bindingSpendListed = 100;

/**
 * An App's model binding (bindings/resource-bindings.ts), and what its requests
 * spent: the calls the App's actions make through it, never a workflow's
 * own model steps.
 */
export interface ModelBindingSpend {
  appId: string;
  appName: string;
  alias: string;
  /**
   * `<provider>/<model>`; null when its stored target can't be read, so
   * it serves nothing.
   */
  model: string | null;
  /** US dollars spent this month (UTC, `month`). */
  thisMonth: number;
}

/** A workflow's model spend this month, and its runs. */
export interface WorkflowMonthSpend extends SpendingWorkflow {
  /** US dollars charged this month. */
  amount: number;
  /** Its runs started this month, of any version. */
  runs: number;
}

/**
 * What the models cost on one of the company's days: a day in the
 * organization's time zone, as far as it lies in the UTC month counted.
 * The month's first and last days are cut at the month's edges, so in a
 * zone ahead of UTC the last one is the 1st of the month after, and in
 * one behind it the first one is the last day of the month before.
 */
export interface ModelDaySpend {
  /** The day in the organization's time zone, such as `2026-10-31`. */
  date: string;
  /** US dollars charged that day; 0 when nothing was spent. */
  amount: number;
}

/** What one Soul cost this month: never who had it work. */
export interface SoulMonthSpend {
  teammateId: string;
  name: string;
  /** What it does and whose it is, as every colleague finds it: names are free, so two can be alike. */
  role: string;
  ownerName: string | null;
  /** US dollars charged this month: its replies, and its chats and routines. */
  amount: number;
  /** US dollars of `amount` for the replies it wrote. */
  replies: number;
}

/** What the models cost this month: every call of the deployment, and the workflows and Souls that spent most. */
export interface ModelMonthSpend {
  /** The UTC month it counts, such as `2026-10`. */
  month: string;
  /** US dollars charged this month for every call. */
  total: number;
  /**
   * What each of the company's days in the month cost, the earliest
   * first: every day up to today, and on to the latest day a call was
   * recorded on if that is later (a server clock ahead of another). They
   * add up to `total` exactly, from the first on. No amount is rounded
   * here, so figures rounded to cents for display need not add up.
   */
  days: ModelDaySpend[];
  /** US dollars of `total` charged for people's chat turns, but for chats with a Soul. */
  chat: number;
  /** The workflows that spent most, most first: at most {@link modelSpendListed}. */
  workflows: WorkflowMonthSpend[];
  /** More workflows spent than `workflows` lists. */
  more: boolean;
  /** The Souls that spent most, most first: at most {@link modelSpendListed}. */
  souls: SoulMonthSpend[];
  /** More Souls spent than `souls` lists. */
  moreSouls: boolean;
}

/** One model's spend in a month, at list prices. */
export interface ModelSpendByModel {
  model: string;
  amount: number;
}

/** One company day's spend for a member, separated by payer. */
export interface PersonalDaySpend {
  /** The day in the company's time zone, `YYYY-MM-DD`. */
  date: string;
  /** US dollars charged on the member's own keys on this day. */
  personal: number;
  /** US dollars charged to the company's AI by this member on this day. */
  workspace: number;
}

/**
 * What one member spent this month on My AI (own keys) and on the company's AI
 * (organization key or Grasp AI, never platform features), kept separate so
 * personal billing and company usage are never summed together.
 */
export interface PersonalMonthSpend {
  /** The UTC month it counts, such as `2026-10`. */
  month: string;
  /** Spend on the member's own keys (`credential = "personal"`). */
  personal: {
    total: number;
    models: ModelSpendByModel[];
    more: boolean;
  };
  /** Spend by this member on the company's AI, excluding platform features. */
  workspace: {
    total: number;
    chat: number;
    workflows: number;
    apps: number;
  };
  /** Every company day of the month begun so far, earliest first. */
  days: PersonalDaySpend[];
}

/** The model gateway's settings, over `/rpc`, for admins only. */
export interface ModelsApi {
  /** The settings, and what the model bindings spent this month. */
  settings: () => Promise<ModelSettings>;
  /** What the models cost this month: all calls, and the workflows that spent most with their runs. */
  spend: () => Promise<ModelMonthSpend>;
}
