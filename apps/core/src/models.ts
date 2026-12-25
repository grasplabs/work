import type {
  Api,
  AssistantMessage,
  AssistantMessageEventStream,
  FetchFunction,
  Message,
  Model,
  SimpleStreamOptions,
  ThinkingLevel,
  TranscriptContext,
  Usage,
} from "@earendil-works/pi-ai";
// From Pi's `models` entry, not its index: the index brings TypeBox and
// every other part of Pi, which core would otherwise load as it starts.
import {
  clampThinkingLevel,
  getSupportedThinkingLevels,
} from "@earendil-works/pi-ai/models";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai/utils/event-stream";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import type { ProviderTokens } from "@grasp-os/shared/admin-command";
import {
  agentConfigPath,
  agentConversationPath,
  agentSignedUrlQuery,
  agentTokenQuery,
  aiProviders,
  platformRouteOf,
} from "@grasp-os/shared/ai-providers";
import type {
  AiAccess,
  AiProviderRoutes,
  PlatformRoute,
  ProviderTrouble,
} from "@grasp-os/shared/ai-providers";
import {
  auditActorSchema,
  auditEventSchema,
  auditIdentifierMaxLength,
  createAuditEvent,
  delegateActorOf,
} from "@grasp-os/shared/audit";
import type { AuditEntry } from "@grasp-os/shared/audit";
import { deadline, idleDeadline } from "@grasp-os/shared/deadline";
import type {
  Deadline,
  IdleDeadline,
  Stopped,
} from "@grasp-os/shared/deadline";
import { appIdSchema, identifierSchema } from "@grasp-os/shared/ids";
import { alignedWordsOf } from "@grasp-os/shared/interview-speech";
import { isRecord } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  defaultModelEffort,
  modelEfforts,
  modelErrors,
  modelPurposeMaxLength,
} from "@grasp-os/shared/models";
import type {
  ChatQuestionCredential,
  ModelEffort,
  ModelEfforts,
  ModelErrorCode,
  ModelWait,
} from "@grasp-os/shared/models";
import {
  authoritySchema,
  permissionErrors,
  workContextSchema,
} from "@grasp-os/shared/permissions";
import type { PlatformAiFeature } from "@grasp-os/shared/platform-ai";
import { maxDirectionChars, maxSpeechChars } from "@grasp-os/shared/voice";
import type { Speech } from "@grasp-os/shared/voice";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { chatWork } from "./agent-scope.ts";
import type { AgentScope } from "./agent-scope.ts";
import {
  aiRoutesOf,
  graspAiOf,
  graspSmallModelOf,
  readAiSettings,
  routeMatchesRef,
  smallModelOf,
  usableModels,
} from "./ai-model-choice.ts";
import { keepAuditEvent } from "./audit-outbox.ts";
import { allInOrder } from "./in-order.ts";
import {
  adapterFor,
  carefulEffortOf,
  catalogWindowOf,
  parseModelRef,
} from "./model-catalog.ts";
import type { ModelRef } from "./model-catalog.ts";
import { passes } from "./model-failures.ts";
import {
  answerCapOf,
  canStart,
  countedAs,
  endUnanswered,
  heldFor,
  isCount,
  quoteModel,
  reserveRequest,
  tookNothing,
  unseenNanosOf,
  usageCounter,
} from "./model-meter.ts";
import type { Reservation } from "./model-meter.ts";
import { usageCost } from "./model-prices.ts";
import { judgeCall } from "./model-rules.ts";
import type { Refusal } from "./model-rules.ts";
import { chatTurnPurpose } from "./model-spend.ts";
import {
  credentialOf,
  connectRequest,
  connectSocket,
  connectRoute,
  sameCredential,
} from "./model-transport-connect.ts";
import type {
  ConnectTarget,
  ModelCredential,
} from "./model-transport-connect.ts";
import { failureOfResponse } from "./model-transport.ts";
import type { TransportFailure, TransportRoute } from "./model-transport.ts";
import {
  healthKeyOf,
  keepingProvenance,
  recordResponse,
} from "./model-usage.ts";
import type { ProviderNote, UsageRecord } from "./model-usage.ts";
import {
  isPersonalChatModel,
  personalChatChoice,
  personalRouteFor,
  readPersonalAiSettings,
} from "./personal-ai.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { platformAi } from "./platform-ai.ts";
import { usualHostsOf } from "./platform-hosts.ts";
import {
  withQuestionCached,
  withQuestionUncached,
  withSharedPrefixCached,
} from "./prompt-cache.ts";
import {
  charactersOf,
  conversationCostOf,
  hearingCostOf,
  parseAgentRef,
  parseHearingRef,
  parseVoiceRef,
  speechCostOf,
} from "./voice-models.ts";
import type { AgentRef, HearingRef, VoiceRef } from "./voice-models.ts";

// The model gateway: every model call in a deployment goes through here,
// and from here through a model transport (model-transport.ts), never
// straight to a provider: the provider's own API through connect, which
// holds every key (model-transport-connect.ts). An organization's calls
// go with its own key, once it connected an AI provider
// (ai-model-choice.ts), and may use only the models its admins chose: its
// default, then its fallbacks, tried in turn when a provider refuses a
// call before anything could be billed. Until it connected one, and chose
// a model of it, every call fails as `model.no_provider`. Grasp's own
// voice features go the same way with Grasp's own key (`models(env).speak`,
// `listen`). Core holds no provider key. Every request
// is audited as metadata only: who or what asked, why, the model, tokens
// and cost, never the prompt or the answer. The event goes through the
// audit outbox, so a request that was answered (and paid for) is recorded
// even when the audit log can't take it for a moment.
//
// Before anything is sent, a call is checked: its work context
// (model-rules.ts) and its model. A refused call is audited too, with the
// reason, and nothing is sent. The transport only says where an admitted
// request goes: the rules, the audit log and the record of what each
// response used and cost are the gateway's, the same whatever the
// transport.
//
// Each Grasp AI dispatch reserves against the organization's monthly
// limit before Connect sees it. Customer keys and Grasp's internal work
// only contribute to the spend overview. All three use the same pricing
// and cache counts after the provider answers.

/**
 * The most tokens a request's answer may take: the call's cap, never above
 * the model's own maximum; none for a call that names none. Without one,
 * pi asks for the model's maximum, as its own agent does, and fits every
 * request's cap into the window left after its input
 * (`clampMaxTokensToContext`), its thinking within it as each API counts
 * it. Anthropic's adaptive thinking, OpenAI's responses and chat
 * completions count the thinking inside the cap, so a cap of ours would
 * leave a model that thinks long no room for its answer.
 */
const answerTokens = (
  call: { maxTokens?: number },
  model: Model<Api>
): number | undefined =>
  call.maxTokens === undefined
    ? undefined
    : Math.min(call.maxTokens, model.maxTokens);

/**
 * A catalog maximum at this share of the window or more is no limit of
 * the model's own: pi's catalog fills an OpenRouter model whose limit
 * OpenRouter doesn't report with 90% of its window, and gives Mistral's
 * models their window.
 */
const ownMaximumShare = 0.9;

/** Whether `model`'s catalog maximum is a limit of its own (`ownMaximumShare`). */
const statesOwnMaximum = ({ maxTokens, contextWindow }: Model<Api>): boolean =>
  contextWindow <= 0 || maxTokens < Math.floor(contextWindow * ownMaximumShare);

/**
 * Omit the output cap for a model with
 * no limit of its own, which writes until it is done or the window is
 * full. pi would send the catalog's filler, which the window then bounds
 * with its estimate of the input: OpenRouter and Mistral refuse a request
 * whose input and cap pass the window, by their own count of the input,
 * and OpenRouter prices a request at its cap before it routes it, which a
 * key's limit or a small balance can refuse (402). Only chat completions
 * reach such models (model-catalog.ts). An agent loop's request to an
 * OpenAI-compatible endpoint may go without one too (`loopAnswerCap`).
 */
const withoutAnswerCap = (payload: unknown): unknown => {
  if (!isRecord(payload)) {
    return payload;
  }
  const {
    // Pi serializes Mistral's maxTokens after this hook.
    maxTokens: _mistralMaxTokens,
    max_tokens: _maxTokens,
    max_completion_tokens: _maxCompletionTokens,
    ...uncapped
  } = payload;
  return uncapped;
};

/**
 * How an agent loop's request (a chat's, a builder's) that names no cap of
 * its own caps its answer on an organization's or a person's own endpoint:
 * at what they set for it, else not at all. The endpoint says nothing of
 * its models' maximum, so the catalog's is only assumed
 * (`compatibleModel`): never a reason to cut an answer short, nor to hold
 * the limit they set to it. pi still fits a cap into the window.
 */
const loopAnswerCap = ({
  ref,
  endpointLimit,
}: Pick<Route, "ref" | "endpointLimit">): number | "none" | undefined =>
  ref.provider === "openai-compatible" ? (endpointLimit ?? "none") : undefined;

/**
 * How long a call read whole (`call`) may take, retries included, when it
 * doesn't say; and the most it may ask for, which is also the longest a
 * streamed request (`agent`) may take in all: its grant to connect ends
 * then (`streamCeilingMs`).
 */
const defaultTimeoutMs = 3 * 60_000;
const maxTimeoutMs = 15 * 60_000;

/**
 * How long a streamed request may go without a byte from its provider
 * before it fails (`model.timeout`), from when it is sent: a healthy
 * stream is never cut for how long it takes, only for going silent. Five
 * minutes, as Codex waits on a stream (`stream_idle_timeout_ms`) and
 * Node's fetch on a body (undici's `bodyTimeout`), which pi leaves a
 * stream's stalls to: a model that thinks before it writes, such as
 * OpenAI's at a high effort, may send nothing for minutes.
 */
const streamIdleMs = 5 * 60_000;

/**
 * The longest a streamed request may take in all, however much it sends:
 * its grant to connect ends then (`notAfter`). An answer still being
 * written then ends as one cut off at a limit, its words kept
 * (`cutAnswer`).
 */
const streamCeilingMs = maxTimeoutMs;

/**
 * Retries for a request the provider refused for its rate (429), after
 * the wait it asked for.
 */
const maxRetries = 2;

/**
 * The most a call waits on its providers' rate limits in all, from when it
 * starts, its fallback models' included: a wait that would end later
 * isn't waited, and the call fails as rate-limited with the wait the
 * provider asked for. A wait the provider asks for past it is past what
 * the SDKs honour too (OpenAI's and the AI SDK's 60 seconds).
 */
const rateLimitWaitMs = 60_000;

/** The organization's providers and Grasp's, from connect; failed when unread. */
const routesOrFailed = async (env: Env): Promise<AiProviderRoutes> => {
  try {
    return await aiRoutesOf(env);
  } catch (error) {
    // Never a guess: without connect's word, no key is known to use.
    log.error("model.routes_unreadable", errorFields(error));
    throw modelErrors.create("model.failed");
  }
};

/** The organization and platform routes, and which keys may be used. */
const routedBy = async (env: Env) => {
  const [routes, settings] = await allInOrder([
    routesOrFailed(env),
    readAiSettings(env),
  ]);
  return { routes, ...settings };
};

/** The models the organization's calls may use now. */
export interface ModelsNow {
  /**
   * The models its admins chose, its default first, each of a provider it
   * still has connected: none until it connected one and chose.
   */
  models: string[];
  personalModels?: string[];
  organizationModels?: string[];
  endpointLabels?: Record<string, string>;
  personalAvailable?: true;
  personalUnavailable?: true;
}

const endpointLabelsOf = (
  routes: readonly Pick<
    AiProviderRoutes["organization"][number],
    "id" | "provider" | "label"
  >[]
): Record<string, string> => {
  const labels: Record<string, string> = {};
  for (const route of routes) {
    if (route.provider === "openai-compatible" && route.label !== null) {
      labels[route.id] = route.label;
    }
  }
  return labels;
};

/**
 * The models the organization's calls may use now, for whatever picks one
 * (the default, a chat's choices, a binding's approval).
 */
export const modelSettings = async (env: Env): Promise<ModelsNow> => {
  const { routes, choice, source, grasp } = await routedBy(env);
  const endpointLabels = endpointLabelsOf(routes.organization);
  return {
    models: usableModels(routes, choice, source, grasp),
    ...(Object.keys(endpointLabels).length > 0 ? { endpointLabels } : {}),
  };
};

/**
 * A private web chat's offered models: when Personal AI is active, offers
 * both the person's personal models (default first) and any usable
 * organization models so the chat picker can group them clearly; when
 * Personal AI is off, offers the organization's models alone.
 */
export const chatModelSettings = async (
  env: Env,
  userId: string
): Promise<ModelsNow> => {
  const { routes, choice, source, grasp, access } = await routedBy(env);
  const { active, available, invalid } = await personalChatChoice(
    env,
    userId,
    access
  );
  if (invalid === true) {
    return { models: [], personalAvailable: true, personalUnavailable: true };
  }
  const organizationModels = usableModels(routes, choice, source, grasp);
  const endpointLabels = endpointLabelsOf([
    ...routes.organization,
    ...(active?.keys ?? []),
  ]);
  const labelsField =
    Object.keys(endpointLabels).length > 0 ? { endpointLabels } : {};
  if (active === undefined) {
    return {
      models: organizationModels,
      ...labelsField,
      ...(available ? { personalAvailable: true } : {}),
    };
  }
  return {
    models: active.models,
    personalModels: active.models,
    ...(organizationModels.length > 0 ? { organizationModels } : {}),
    ...labelsField,
    ...(available ? { personalAvailable: true } : {}),
  };
};

/**
 * The organization's default model. Throws `model.no_provider` while it
 * has no model to use (no provider connected, or no model chosen), as
 * every call would, which names none to go to it (`routingOf`).
 */
export const defaultModelOf = ({ models: chosen }: ModelsNow): string => {
  const [model] = chosen;
  if (model === undefined) {
    throw modelErrors.create("model.no_provider");
  }
  return model;
};

/** What a call may ask for: a level, or `careful` work of whichever model answers it. */
const callEfforts = [...modelEfforts, "careful"] as const;
type CallEffort = (typeof callEfforts)[number];

/**
 * The thinking level a request asks `model` for: the call's effort, or
 * {@link defaultModelEffort}, as the model takes it. `careful` is the level
 * that model does its best work at (`carefulEffortOf`). A level it lacks
 * becomes the next one up that it has, or its highest when it has none
 * above: pi's rule, which its OpenAI adapters apply anyway, applied here
 * for every provider (Anthropic's falls back its own way). So a call that
 * names none asks what it did before efforts. `undefined` for a model
 * that doesn't think, which pi then asks for none.
 */
const thinkingOf = (
  model: Model<Api>,
  effort: CallEffort = defaultModelEffort
): ThinkingLevel | undefined => {
  if (!model.reasoning) {
    return undefined;
  }
  const level = clampThinkingLevel(
    model,
    effort === "careful" ? carefulEffortOf(model.id) : effort
  );
  return level === "off" ? undefined : level;
};

/**
 * The efforts `ref` takes, least first (those of {@link modelEfforts} its
 * catalog entry supports), and the one a call that names none gets
 * ({@link thinkingOf}). None for a model that doesn't think or isn't one
 * the gateway offers.
 */
export const modelEffortsOf = (ref: string): ModelEfforts => {
  const model = parseModelRef(ref)?.catalog;
  if (model === undefined) {
    return { levels: [], default: null };
  }
  const supported = new Set<string>(getSupportedThinkingLevels(model));
  const levels = modelEfforts.filter((effort) => supported.has(effort));
  const fallback = thinkingOf(model);
  return {
    levels,
    default: levels.find((effort) => effort === fallback) ?? null,
  };
};

/** `<provider>/<model>`, one the deployment allows. */
const modelNameSchema = z.string().min(1);

/** What a call is for, such as `workflow.step` or `chat.turn`. */
const purposePattern = /^[a-z][a-z0-9_]*(?:\.[a-z][a-z0-9_]*)*$/u;

/**
 * What every request says about itself: its model and limits, and what the
 * rules and the audit log go by. A call adds its conversation; an agent
 * loop's requests carry the loop's (`models(env).agent`).
 */
const sessionShape = {
  /** `<provider>/<model>`, one the deployment allows; none for the default (`routingOf`). */
  model: modelNameSchema.optional(),
  /**
   * The most tokens the answer may take, its thinking's among them where
   * the API counts it there: capped at the model's maximum, or refused for
   * a call through a binding. Without one, pi's default ({@link answerTokens}).
   */
  maxTokens: z.int().positive().optional(),
  /**
   * How hard a model that thinks does so before it answers
   * ({@link thinkingOf}); {@link defaultModelEffort} without one.
   * `careful` names no level: each model it goes to gets its own.
   */
  effort: z.enum(callEfforts).optional(),
  /** Why the call is made, for the audit log. */
  purpose: z.string().max(modelPurposeMaxLength).regex(purposePattern),
  /** Who or what asked: a person, an agent, an App or the platform. */
  trigger: auditActorSchema,
  /**
   * IDs of the resources that fed the prompt. The audit log records as
   * many as its event holds (`keepingProvenance`).
   */
  provenance: z.array(identifierSchema).default([]),
  /**
   * Where the call works, and for whom (model-rules.ts). Set by the host,
   * like the trigger. Required of every caller (`ModelCall`,
   * `AgentSession`); a call without one, or with one its authority can't
   * work in, is refused.
   */
  work: z
    .union([
      z.strictObject({
        authority: authoritySchema,
        context: workContextSchema,
        /** The Soul the chat is with: only what its spend counts as. */
        teammate: z.string().optional(),
      }),
      /**
       * Core's own onboarding (onboarding/): reading the kickoff, Stephen's
       * turns. Only core's own code makes such a call: no App or client
       * names a `work` here.
       */
      z.strictObject({ onboarding: z.literal(true) }),
      /**
       * Core's own upkeep of the Brain (brain/model.ts `askModel`): its
       * background work reading a source's text, for no one in particular,
       * kept apart from onboarding in spend and audit (`platform` in its
       * events). Only core's own code makes such a call.
       */
      z.strictObject({ platform: z.literal("brain_upkeep") }),
      /**
       * Core's own sorting of a request someone made of Stephen in a chat
       * app (channels/request-sorting.ts), from their words and his
       * answer, into the company's topics, counted for the person it is
       * for. Only core's own code makes such a call.
       */
      z.strictObject({ platform: z.literal("stephen_requests") }),
      /**
       * An admin's test of an AI provider the organization connected
       * (ai-providers.ts): one fixed line of no one's data, made for the admin, counted as theirs.
       * Only core's own code makes such a call.
       */
      z.strictObject({ platform: z.literal("provider_test") }),
      /**
       * Core's own reading of an agent's instructions for the apps it
       * needs (agent-apps.ts), on the organization's models: the words of
       * whoever manages the agent, made for them, counted as theirs. Only
       * core's own code makes such a call.
       */
      z.strictObject({ platform: z.literal("agent_builder") }),
      /**
       * Core's own proposal for a team's routine (opportunities.ts): from
       * the routine every member reads and the names of the company's
       * Apps, asked by the onboarding's alarm for no one in particular, as
       * a system call. Only core's own code makes such a call.
       */
      z.strictObject({ platform: z.literal("opportunities") }),
      /**
       * A member's dictation, written down as they talk
       * (onboarding/transcription.ts): their own voice, on Grasp's key,
       * made for them, counted as theirs, and never the onboarding's.
       * Only core's own code makes such a call.
       */
      z.strictObject({ platform: z.literal("dictation") }),
      /**
       * A member's Home brief (home-brief.ts): what Grasp synced from the
       * apps they chose, which they may read, asked by them and made for
       * them alone, counted as theirs. Only core's own code makes such a
       * call.
       */
      z.strictObject({ platform: z.literal("teammate"), person: z.string() }),
      z.strictObject({ platform: z.literal("home_briefing") }),
      /**
       * Core's own sample records for the picture on an App's card
       * (app-picture-samples.ts): from its published version's sealed
       * contracts and its name and description, never any data, asked by
       * one of its builders, counted as theirs and named by the App in
       * its audit events. Only core's own code makes such a call.
       */
      z.strictObject({
        platform: z.literal("app_picture"),
        app: appIdSchema,
      }),
    ])
    .optional(),
  requestId: auditEventSchema.shape.requestId,
  /**
   * For a call of a workflow's run: the run lineage its spend counts in,
   * by its root, and the workflow the run is of (model-spend.ts,
   * `spendKeysOf`).
   * From the run's row; set by core's host only, never by App code.
   */
  lineage: z
    .strictObject({
      rootRunId: z.string().min(1).max(128),
      workflowId: z.string().min(1).max(128),
    })
    .optional(),
  /**
   * The App's model binding the call is made through: set by core's model
   * resource only, from the binding's row, never by App code.
   */
  binding: z
    .strictObject({
      app: appIdSchema,
      alias: z.string().min(1).max(64),
    })
    .optional(),
};

const sessionSchema = z.strictObject(sessionShape);
type Asked = z.output<typeof sessionSchema>;
type Session = Asked & { model: string };

/**
 * How long a call read whole may take, in milliseconds, retries included.
 * A streamed request (`agent`) takes none: it fails only once its
 * provider goes silent (`streamIdleMs`).
 */
const timeoutMsSchema = z.int().positive().max(maxTimeoutMs).optional();

const callSchema = z
  .strictObject({
    ...sessionShape,
    timeoutMs: timeoutMsSchema,
    /** Instructions: the system prompt. */
    system: z.string().optional(),
    /** One message to answer: text, or JSON sent as its text. */
    input: z.json().optional(),
    /** A conversation to continue, ending with the person's turn. */
    messages: z
      .array(
        z.strictObject({
          role: z.enum(["user", "assistant"]),
          content: z.string().min(1),
        })
      )
      .min(1)
      .optional(),
  })
  .refine(({ input, messages }) => (input === undefined) !== !messages, {
    message: "Either input or messages",
  })
  .refine(({ messages }) => messages?.at(-1)?.role !== "assistant", {
    message: "Messages end with the person's turn",
  });
type Call = z.output<typeof callSchema>;

/**
 * A call's fields with its model named, or left to the organization's
 * default by a call that may fall back to it (`mayFallBack`): never one
 * through a binding, nor an App's or a workflow's, which name the model
 * they were approved for. A binding says so here; an App's or a
 * workflow's trigger, which `delegateActorOf` types as any actor, is
 * refused as an invalid call (`routingOf`).
 */
type ModelNamed<Fields> =
  | (Fields & { model: string })
  | (Omit<Fields, "model" | "binding"> & {
      model?: undefined;
      binding?: undefined;
    });

/** One model call's fields, its model aside (`ModelCall`). */
type CallFields<Output> = z.input<typeof callSchema> & {
  /** Where the call works: required, so no caller can leave it out. */
  work: NonNullable<z.input<typeof callSchema>["work"]>;
  /**
   * The answer must be JSON that matches this schema: it is validated, and
   * the model asked once more when it doesn't match.
   */
  schema?: z.ZodType<Output>;
  /**
   * Whether an answer that doesn't fit `schema` is asked for once more
   * (the default). False when the call's token bound must hold for the
   * call as a whole rather than for each request (resource-model.ts).
   */
  askAgain?: boolean;
  /**
   * The caller's last check before each provider request is sent, with
   * nothing awaited between: it throws to stop the request, which is then
   * never sent, and the call fails with what it threw (a workflow run's
   * attempt let go of meanwhile, resource-model.ts).
   */
  beforeSend?: () => void;
  /**
   * The caller's own authority, decided again before each provider
   * request, before `beforeSend`: it throws to stop the request, which is
   * then never sent, and the call fails with what it threw (a workflow
   * run's call whose approval or grant went meanwhile, resource-calls.ts).
   */
  reauthorize?: () => Promise<void>;
  /**
   * Told what each request used as it ends, also one whose answer the call
   * can't use: a call that fails answers nothing to read it from.
   */
  onUsed?: (used: Used) => void;
  /** Cancels the call when its caller goes away: a request under way is cut off. */
  signal?: AbortSignal;
  /**
   * Whether a request the provider refused for its rate (429) is sent
   * again, after the wait it asked for (the default, `maxRetries`). False
   * where one call must be one request: a workflow run's model call, which
   * its run's limit of calls counts (resource-calls.ts).
   */
  providerRetries?: boolean;
};

/** One model call. */
export type ModelCall<Output> = ModelNamed<CallFields<Output>>;

/** What a call answered. */
export interface ModelAnswer<Output> {
  /** The answer's text. */
  text: string;
  /**
   * The model that answered, `<provider>/<model>`: the call's, or the one
   * it fell back to.
   */
  model: string;
  /** The answer parsed with the call's schema; `undefined` without one. */
  output: Output;
  /** The model hit its output limit, so the text may stop short. */
  truncated: boolean;
  /**
   * Across every request the call made. `inputTokens` counts the whole
   * prompt, cached or not; `cacheRead` and `cacheWrite` say how much of it
   * was read from the provider's prompt cache, and written to it.
   */
  usage: {
    inputTokens: number;
    outputTokens: number;
    cacheRead: number;
    cacheWrite: number;
  };
  /** In US dollars, at the provider's list prices. */
  cost: number;
}

/**
 * An App's bound takes at most one in this many of the model's window, so
 * an approved bound leaves the rest for the request it answers.
 */
const windowPerBound = 4;

/**
 * The longest answer `model` can promise an App's request: its own
 * maximum, and no more than its share of the window (`windowPerBound`).
 * The share is what a model whose catalog maximum is no limit of its own
 * (`statesOwnMaximum`) is held to, and what keeps any bound from taking
 * the room its request needs.
 */
const promisedAnswer = (model: Model<Api>): number =>
  model.contextWindow > 0
    ? Math.min(
        model.maxTokens,
        Math.floor(model.contextWindow / windowPerBound)
      )
    : model.maxTokens;

/**
 * The longest answer model `<provider>/<model>` can promise an App's
 * request (`promisedAnswer`); undefined for a model the gateway doesn't
 * offer. A model binding is approved only when its declaration's longest
 * request fits (resource-model.ts), and a call through a binding that asks
 * for more is refused, as its approval would be now. Each request is sent
 * with its bound; pi still fits it into the window the prompt leaves, so
 * only a prompt that takes more than the rest of the window gets a
 * shorter answer, which says it was cut off (`truncated`).
 */
export const usableAnswerTokens = (model: string): number | undefined => {
  const ref = parseModelRef(model);
  return ref === undefined ? undefined : promisedAnswer(ref.catalog);
};

export const noUsage: Usage = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  totalTokens: 0,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
};

/** The call's messages in pi's shape. */
const toMessages = (call: Call, model: Model<Api>): Message[] => {
  const timestamp = Date.now();
  if (call.messages === undefined) {
    const { input } = call;
    const content = typeof input === "string" ? input : JSON.stringify(input);
    return [{ role: "user", content, timestamp }];
  }
  return call.messages.map(({ role, content }): Message =>
    role === "user"
      ? { role, content, timestamp }
      : {
          role,
          content: [{ type: "text", text: content }],
          api: model.api,
          provider: model.provider,
          model: model.id,
          usage: noUsage,
          stopReason: "stop",
          timestamp,
        }
  );
};

/** What a call with a `schema` sends as its system prompt: its own, and the schema its answer must match. */
export const structuredSystem = (
  system: string | undefined,
  schema: z.ZodType
): string =>
  [
    ...(system === undefined ? [] : [system]),
    [
      "Answer with only a JSON value that matches this JSON Schema, and no other text:",
      JSON.stringify(z.toJSONSchema(schema, { unrepresentable: "any" })),
    ].join("\n"),
  ].join("\n\n");

const answerText = (answer: AssistantMessage): string =>
  answer.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");

/**
 * What a model may put around the JSON it was asked for alone: a code fence,
 * and words before it, where it worked the answer out first. The JSON starts
 * at the first bracket of all, so a piece of one cut short never counts.
 */
const aroundJsonPattern = /^(?!")[^[{]*(?=[[{])|^```(?:json)?|```$/gu;

/** The answer's JSON parsed with the schema, or why it doesn't fit. */
const parseOutput = <Output>(
  text: string,
  schema: z.ZodType<Output>
): { ok: true; output: Output } | { ok: false; problem: string } => {
  let value: unknown;
  try {
    value = JSON.parse(text.trim().replaceAll(aroundJsonPattern, ""));
  } catch {
    return { ok: false, problem: "it isn't JSON." };
  }
  const parsed = schema.safeParse(value);
  return parsed.success
    ? { ok: true, output: parsed.data }
    : { ok: false, problem: z.prettifyError(parsed.error) };
};

/** Tokens the prompt took, cached or not. */
export const inputTokens = ({ input, cacheRead, cacheWrite }: Usage): number =>
  input + cacheRead + cacheWrite;

/** What `usage` cost on `ref`'s model, in US dollars at list prices. */
const costOf = (ref: ModelRef, usage: Usage): number =>
  usageCost({ provider: ref.provider, id: ref.id, model: ref.catalog }, usage);

const hasFailed = ({ stopReason }: AssistantMessage): boolean =>
  stopReason === "error" || stopReason === "aborted";

/**
 * Characters taken for one token where the provider gave no count: the
 * usual rule of thumb for text, not a tokenizer's count.
 */
const estimatedCharsPerToken = 4;

/** Tokens `chars` characters of text take, by the rule of thumb above: for sizing a request before it is sent. */
export const estimatedTokens = (chars: number): number =>
  Math.ceil(chars / estimatedCharsPerToken);

/** Tokens taken for one picture: half the most any provider counts for one, as a hold doubles its estimate (`heldFor`). */
const pictureTokens = 18_000;

/**
 * What `context`'s pictures weigh in a request's body beyond what their
 * tokens are worth, if `model` is sent them (pi leaves them out for one
 * that takes none): their tokens go by their pixels, not by their bytes.
 * Less than 0 for pictures that weigh little.
 */
const pictureExcess = (
  model: Model<Api>,
  { messages }: TranscriptContext
): number => {
  let excess = 0;
  for (const { content } of model.input.includes("image") ? messages : []) {
    for (const block of typeof content === "string" ? [] : content) {
      if (block.type === "image") {
        excess += block.data.length - pictureTokens * estimatedCharsPerToken;
      }
    }
  }
  return excess;
};

/** What `usage` on Grasp's AI goes on holding by, when the provider's count of it isn't whole (`unseenNanosOf`). */
const unseenOf = (
  ref: ModelRef,
  { sentAt, answerCap }: Pick<GatewayResponse, "sentAt" | "answerCap">,
  usage: Usage
): number => unseenNanosOf(ref, usage, { ms: Date.now() - sentAt, answerCap });

/** The answer as far as it came: its text, reasoning and tool calls. */
const receivedChars = ({ content }: AssistantMessage): number => {
  let chars = 0;
  for (const block of content) {
    if (block.type === "text") {
      chars += block.text.length;
    } else if (block.type === "thinking") {
      chars += block.thinking.length;
    } else {
      chars += block.name.length + JSON.stringify(block.arguments).length;
    }
  }
  return chars;
};

/**
 * The way a request goes, as its audit event and its usage record it: its
 * transport, the provider, the provider's region and whose key, and on
 * Grasp's key which of its features it is for. Identifiers only.
 */
type Way = ModelCredential & {
  transport: string;
  provider: string;
  region: string;
  feature?: PlatformAiFeature;
};

/** A call the gateway took: its model, and the way it goes. */
interface Admitted {
  call: Session;
  ref: ModelRef;
  /** The way it goes, as its audit event and its usage record it. */
  way: Way;
}

/** An admitted request's way to the model, through the deployment's transport. */
interface Route extends Admitted {
  endpoint: TransportRoute;
  /**
   * How the call was let through (`Via`), which a fallback's admission
   * keeps.
   */
  via: Via;
  /**
   * The organization's models to try, in order, should the provider refuse
   * this one before anything could be billed (`fallbackOf`); none for a
   * call that may not fall back.
   */
  fallbacks: readonly string[];
  /**
   * The longest answer whoever added this OpenAI-compatible endpoint set
   * for it, which an agent loop's request asks for (`loopAnswerCap`); none
   * leaves it to the endpoint.
   */
  endpointLimit?: number | undefined;
  /**
   * Whether a provider request of this call may already have been billed
   * (an answer came, or a request's fate is unknown): from then on the
   * call never falls back (`fallbackOf`). Set as its requests end.
   */
  billed?: boolean;
  /** The first dispatch uses admission's check of access and payer. Recheck after a wait or answer. */
  dispatched?: boolean;
  /** Core's env, to record each response. */
  env: Env;
  /** The caller's last check before each provider request (`ModelCall.beforeSend`). */
  beforeSend?: () => void;
  /** The caller's authority, decided again (`ModelCall.reauthorize`). */
  reauthorize?: () => Promise<void>;
  /** Whether a refused request is sent again (`ModelCall.providerRetries`). */
  providerRetries?: boolean;
  /**
   * Told what the call waits on as it starts to (`ModelWait`), and `null`
   * once it no longer does: a streamed request's person sees it.
   */
  onWait?: (wait: ModelWait | null) => void;
}

interface Request extends Route {
  /** Ends the call when it takes too long, retries included. */
  signal: AbortSignal;
  /** When `signal` cuts the call off at the latest, in ms since the epoch. */
  endsAt: number;
  /** The latest a wait on a rate limit may end (`waitsUntilOf`). */
  waitsUntil: number;
  system: string | undefined;
  messages: Message[];
  /** Told what each request used (`ModelCall.onUsed`). */
  onUsed: ((used: Used) => void) | undefined;
  /** Whether the call asks one thing once (`input`), so its question isn't cached. */
  asksOnce: boolean;
}

/**
 * A request may have been billed unless the provider refused it.
 * HTTP 408 and 409 are ambiguous. Among server errors, only Anthropic's
 * explicit 529 overload counts as a refusal (`requestFateOf`).
 */
type RequestFate = "refused" | "maybe_billed";

/** What the gateway said about a request, once it answered. */
interface GatewayResponse {
  reservation?: Reservation;
  dispatchRefusal?:
    | "model.grasp_limit_reached"
    | "model.personal_unavailable"
    | "model.not_allowed";
  /** The cap on the answer in the request being sent (`answerCapOf`). */
  answerCap?: number | undefined;
  /** What the provider's own events count, once whole (`usageCounter`). */
  counted?: ProviderTokens | undefined;
  status: number | undefined;
  logId: string | undefined;
  /** When the last provider request was sent. */
  sentAt: number;
  /**
   * The request's body as sent in bytes, as a script other than Latin takes
   * more tokens a character, less its pictures' excess (`pictureExcess`);
   * 0 before it was.
   */
  sentSize: number;
  /** What the log keeps of a response that refused the request. */
  refusal: ProviderRefusal | undefined;
  /** Each provider request sent, retries included, in order (`RequestFate`). */
  requests: RequestFate[];
  /**
   * The ID of the provider request whose answer streams: its usage row's
   * (model-usage.ts). None until one answered.
   */
  answering: string | undefined;
  /**
   * The wait the last refusal for the provider's rate limit (429) calls
   * for, in seconds, as core bounds it (`rateLimitedSeconds`); none when
   * the last refusal was something else.
   */
  rateLimited: number | undefined;
  /** How the last provider request failed, if it did (model-transport.ts). */
  failure: TransportFailure | undefined;
  /** What the caller's own last check threw, which stopped the request (`ModelCall.reauthorize`). */
  stoppedBy?: { error: unknown };
}

interface Sent extends GatewayResponse {
  answer: AssistantMessage;
}

/**
 * What the log keeps of a provider's refusal: the fields that name what
 * went wrong and can carry no content, never its message, which may quote
 * the prompt or a credential.
 */
interface ProviderRefusal {
  name: string | undefined;
  type: string | undefined;
  code: string | number | undefined;
  /**
   * Whether it says the key's account has no credit or quota left
   * (`outOfCreditOf`): read off its type, its code or its message, and
   * kept as this flag alone, never the message.
   */
  outOfCredit: boolean;
  /** An explicit refusal for overload, never inferred from a message. */
  overloaded: boolean;
  /**
   * Whether it says the provider's content policy turned the prompt away
   * (`declinedOf`): kept as this flag alone, never what it quotes.
   */
  declined: boolean;
}

/**
 * The types and codes providers name a refusal for an account with no
 * credit or quota left by: OpenAI's (and OpenAI-compatible endpoints')
 * `insufficient_quota` and `billing_hard_limit_reached`, Anthropic's
 * `billing_error`, and OpenRouter's and Mistral's payment refusals.
 */
const outOfCreditCodes: ReadonlySet<string> = new Set([
  "insufficient_quota",
  "billing_hard_limit_reached",
  "billing_not_active",
  "billing_error",
  "payment_required",
  "insufficient_credits",
]);

/**
 * What a refusal's message says when the account ran out, where its type
 * doesn't: Anthropic answers a 400 `invalid_request_error` saying "Your
 * credit balance is too low". Matched, never kept.
 */
const outOfCreditMessage =
  /\b(?:credit balance is too low|insufficient (?:credits?|funds|balance|quota)|exceeded your current quota)\b/iu;

/**
 * Whether a refusal's body says its account has no credit or quota left:
 * by one of its types or codes (`names`), or by its message.
 */
const outOfCreditOf = (names: readonly unknown[], message: unknown): boolean =>
  names.some(
    (name) => typeof name === "string" && outOfCreditCodes.has(name)
  ) ||
  (typeof message === "string" && outOfCreditMessage.test(message));

/**
 * The codes providers refuse a prompt their content policy turns away by,
 * before answering: OpenAI's `invalid_prompt` and the `content_filter` of
 * Azure's and OpenAI-compatible endpoints.
 */
const declinedCodes: ReadonlySet<string> = new Set([
  "invalid_prompt",
  "content_filter",
]);

/**
 * Whether a refusal's body says the content policy turned the prompt
 * away: by one of its codes (`declinedCodes`), or as OpenRouter says its
 * moderation flagged the input (a 403 whose `error.metadata` names the
 * flagged input), which would otherwise read as a key refused.
 */
const declinedOf = (names: readonly unknown[], error: unknown): boolean =>
  names.some((name) => typeof name === "string" && declinedCodes.has(name)) ||
  (isRecord(error) &&
    isRecord(error.metadata) &&
    "flagged_input" in error.metadata);

/** An identifier or a number, as a provider names its errors. */
const errorCodeSchema = z.union([
  z.string().regex(/^[A-Za-z][\w.-]{0,63}$/u),
  z.int(),
]);

/** A field of a refusal, if it is an identifier or a number. */
const codeOf = (value: unknown): string | number | undefined =>
  errorCodeSchema.safeParse(value).data;

/** A field of a refusal, if it is an identifier. */
const identifierOf = (value: unknown): string | undefined => {
  const code = codeOf(value);
  return typeof code === "string" ? code : undefined;
};

/** A field of the `error` in a refusal, as OpenAI and Anthropic nest it. */
const nestedOf = (error: unknown, field: "type" | "code"): unknown =>
  isRecord(error) ? error[field] : undefined;

/** The most of a refusal's body that is read. */
const maxRefusalChars = 64 * 1024;

/** What the log keeps of a refusal's body (`ProviderRefusal`). */
const refusalOf = (text: string): ProviderRefusal => {
  const body = text.slice(0, maxRefusalChars);
  let parsed: Record<string, unknown> | undefined;
  try {
    const value: unknown = JSON.parse(body);
    parsed = isRecord(value) ? value : undefined;
  } catch {
    // Not JSON: nothing of it is kept.
  }
  // Anthropic wraps its specific error in a top-level "error" envelope.
  const { error } = parsed ?? {};
  const nestedType = nestedOf(error, "type");
  const type = identifierOf(nestedType) ?? identifierOf(parsed?.type);
  const code = codeOf(parsed?.code) ?? codeOf(nestedOf(error, "code"));
  const names = [
    parsed?.type,
    parsed?.code,
    nestedType,
    nestedOf(error, "code"),
  ];
  return {
    name: identifierOf(parsed?.name),
    type,
    code,
    outOfCredit: outOfCreditOf(
      names,
      isRecord(error) ? error.message : parsed?.message
    ),
    overloaded: nestedType === "overloaded_error",
    declined: declinedOf(names, error),
  };
};

/**
 * Only Anthropic's own overload response establishes a refusal among
 * server errors. Other endpoints can return the same body.
 */
const requestFateOf = (
  { provider }: Way,
  status: number,
  refusal: ProviderRefusal
): RequestFate => {
  if (provider === "anthropic" && status === 529 && refusal.overloaded) {
    return "refused";
  }
  return tookNothing(status) ? "refused" : "maybe_billed";
};

/** A `retry-after` in whole seconds, as opposed to a date. */
const wholeSecondsPattern = /^\d+$/u;

/** A `retry-after-ms`: a number of milliseconds, perhaps with a fraction. */
const decimalPattern = /^\d+(?:\.\d+)?$/u;

/** The least, the most and the default wait a provider's rate limit is held to. */
const rateLimitBounds = {
  leastSeconds: 1,
  mostSeconds: 60,
  defaultSeconds: 30,
};

/**
 * The wait a provider's rate limit calls for, in seconds, read from its
 * refusal's `retry-after-ms` or `retry-after` (seconds, or a date) as a
 * hint, never trusted: held between {@link rateLimitBounds}, its default
 * where it names none that can be read. Core sets the bounds, so no
 * provider, or anything between, makes a caller wait for ever or hammer
 * it.
 */
const rateLimitedSeconds = (headers: Headers, now = Date.now()): number => {
  const { leastSeconds, mostSeconds, defaultSeconds } = rateLimitBounds;
  // A blank or unreadable `retry-after-ms` is none: it never stands in
  // for a readable `retry-after`.
  const msTold = headers.get("retry-after-ms")?.trim() ?? "";
  const ms = decimalPattern.test(msTold) ? Number(msTold) : Number.NaN;
  const told = headers.get("retry-after");
  let seconds = Number.NaN;
  if (Number.isFinite(ms)) {
    seconds = ms / 1000;
  } else if (told !== null && wholeSecondsPattern.test(told.trim())) {
    seconds = Number(told.trim());
  } else if (told !== null) {
    seconds = (Date.parse(told) - now) / 1000;
  }
  if (!Number.isFinite(seconds)) {
    return defaultSeconds;
  }
  return Math.min(mostSeconds, Math.max(leastSeconds, Math.ceil(seconds)));
};

/**
 * The latest a call's waits on rate limits may end, as it starts: within
 * its deadline (`endsAt`), and {@link rateLimitWaitMs} from now.
 */
const waitsUntilOf = (endsAt: number): number =>
  Math.min(endsAt, Date.now() + rateLimitWaitMs);

/** Waits `ms`, or until `signal` aborts, whichever comes first. */
const pause = async (ms: number, signal: AbortSignal): Promise<void> => {
  if (signal.aborted) {
    return;
  }
  // Cut short when the call is: the loop then sees it aborted.
  await scheduler.wait(ms, { signal }).catch(() => null);
};

/** `answered` as it is, but `onBytes` told of each part of its body as it comes. */
const watchedBody = (answered: Response, onBytes: () => void): Response => {
  if (answered.body === null) {
    return answered;
  }
  const body = answered.body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: (part, controller) => {
        onBytes();
        controller.enqueue(part);
      },
    })
  );
  return new Response(body, answered);
};

/** The provider's own ID for a request, as its log names it. */
const providerLogIdOf = (headers: Headers | undefined): string | undefined =>
  headers?.get("request-id") ?? headers?.get("x-request-id") ?? undefined;

type RequestCache = Pick<SimpleStreamOptions, "sessionId" | "cacheRetention">;

/** Staff access and who pays, read again for a send that no longer follows
 * right on its admission (`stale`): a retry, which reuses its route, and one
 * that waited for its hold. Connect independently checks a personal key's
 * revision at dispatch. */
const checkDispatchAccess = async (
  route: Route,
  response: GatewayResponse,
  stale: boolean
) => {
  const { credential, feature } = route.way;
  if (
    !stale ||
    // Grasp's own features are Grasp's to pay for, whatever is chosen.
    (credential === "platform" && feature !== "organization")
  ) {
    return;
  }
  const { access, source, choice } = await readAiSettings(route.env);
  let personalAllowed = access.personal;
  if (
    credential === "personal" &&
    personalAllowed &&
    route.via.kind !== "test"
  ) {
    const userId =
      route.via.kind === "chosen" ? route.via.chatUserId : undefined;
    if (userId === undefined) {
      personalAllowed = false;
    } else {
      const settings = await readPersonalAiSettings(route.env, userId);
      personalAllowed = settings.enabled;
    }
  }
  const allowed = {
    personal: personalAllowed,
    // No choice is left without access or a readable source.
    organization:
      route.via.kind === "test"
        ? access.organization
        : source === "own" && choice !== null,
    platform: source === "grasp",
  };
  if (!allowed[credential]) {
    response.dispatchRefusal =
      credential === "personal"
        ? "model.personal_unavailable"
        : "model.not_allowed";
    throw modelErrors.create(response.dispatchRefusal);
  }
};

/**
 * What a provider's refusal says, and the refusal to pass on. One whose
 * body broke off still has its status and headers: it says nothing more,
 * and goes on without the body nobody could read.
 */
const readRefusal = async (
  answered: Response
): Promise<{ refusal: ProviderRefusal; passed: Response }> => {
  try {
    const refusal = refusalOf(await answered.clone().text());
    return { refusal, passed: answered };
  } catch {
    return { refusal: refusalOf(""), passed: new Response(null, answered) };
  }
};

/** The ID of the request about to be sent, and on Grasp's AI its hold. */
const reserveDispatch = async (
  { env, way, call, ref }: Route,
  response: GatewayResponse
): Promise<{ id: string; reservation?: Reservation }> => {
  if (way.credential !== "platform" || way.feature !== "organization") {
    return { id: crypto.randomUUID() };
  }
  const quote = quoteModel(ref, response.answerCap);
  const reservation = await reserveRequest(env, call.model, quote);
  if (!reservation) {
    response.dispatchRefusal = "model.grasp_limit_reached";
    throw new Error("Grasp AI limit reached");
  }
  return { id: reservation.id, reservation };
};

/**
 * Opens one request through the gateway: the model's answer as it streams
 * in, and the gateway's response once it came. pi reports a failed request
 * as a final error event instead of throwing. `onBytes` is told as each
 * provider request is sent and as each part of its answer comes, for a
 * deadline that waits for silence (`streamIdleMs`).
 */
const open = async (
  route: Route,
  context: TranscriptContext,
  {
    signal,
    endsAt,
    waitsUntil,
    onBytes,
    cache,
    loop = false,
    asksOnce,
  }: {
    signal: AbortSignal;
    endsAt: number;
    waitsUntil: number;
    onBytes?: () => void;
    cache?: RequestCache;
    /** Whether an agent loop asks: a chat's turn, a builder (`loopAnswerCap`). */
    loop?: boolean;
    /** Whether the call asks one thing once, so its question isn't cached. */
    asksOnce: boolean;
  }
) => {
  const { endpoint, call, ref } = route;
  const excess = pictureExcess(endpoint.model, context);
  const response: GatewayResponse = {
    status: undefined,
    logId: undefined,
    sentAt: 0,
    sentSize: 0,
    refusal: undefined,
    requests: [],
    answering: undefined,
    rateLimited: undefined,
    failure: undefined,
  };
  // Each provider request, retries included, goes straight to the
  // provider under an ID of its own, and is noted as it ends: whether it
  // may have been billed (`RequestFate`), the one whose answer streams
  // (`answering`), its body's size as sent, should what it used have to be
  // estimated (`usedBy`), and what a refusal's body says went wrong, which
  // the provider SDKs drop when it isn't in their provider's shape.
  const sendOnce: FetchFunction = async (input, init) => {
    // Only to the route's own host, whatever asks: a request anywhere
    // else, after a redirect an SDK took or a base URL gone wrong, is
    // never sent (a key's one destination).
    const asked = new Request(input, init);
    if (new URL(asked.url).hostname !== endpoint.host) {
      log.error("model.route_host_mismatch", {
        model: call.model,
        transport: endpoint.transport,
      });
      throw new Error("The model request's host isn't its route's");
    }
    // Before anything is held: a retry another account pays for now, or
    // one cancelled, takes no hold, and is never refused for the limit.
    signal.throwIfAborted();
    await checkDispatchAccess(route, response, route.dispatched === true);
    const { id, reservation } = await reserveDispatch(route, response);
    const unanswered = async (refused: boolean, logId?: string) => {
      if (reservation) {
        const held = refused
          ? 0
          : heldFor(
              reservation,
              unseenOf(ref, response, {
                ...noUsage,
                input: estimatedTokens(response.sentSize),
              })
            );
        await endUnanswered(route.env, reservation, held, logId);
      }
    };
    let callerAsked = false;
    try {
      // The hold was waited for, and only the limit decides it: who pays
      // may have changed meanwhile, on the first request as on a retry.
      await checkDispatchAccess(route, response, reservation !== undefined);
      // The caller's last word, with nothing awaited after it before the
      // request is sent: refused or cancelled, it is never sent.
      callerAsked = true;
      await route.reauthorize?.();
      signal.throwIfAborted();
      route.beforeSend?.();
      route.dispatched = true;
    } catch (error) {
      if (callerAsked && error !== signal.reason) {
        response.stoppedBy = { error };
      }
      await unanswered(true);
      throw error;
    }
    response.sentAt = Date.now();
    response.sentSize =
      typeof init?.body === "string"
        ? Math.max(0, new TextEncoder().encode(init.body).length - excess)
        : 0;
    // Unknown until an answer's status says otherwise.
    const request = response.requests.push("maybe_billed") - 1;
    let answered;
    try {
      // A retry that gets no answer must not inherit the previous refusal.
      response.status = undefined;
      response.logId = undefined;
      response.refusal = undefined;
      response.rateLimited = undefined;
      onBytes?.();
      answered = await endpoint.send(asked, id, endsAt);
    } catch (error) {
      await unanswered(false);
      // Not answered at all: down, unless its caller cut it off. It may
      // have been taken on.
      response.failure = signal.aborted
        ? undefined
        : { kind: "provider_down", status: undefined };
      throw error;
    }
    response.status = answered.status;
    response.logId = providerLogIdOf(answered.headers);
    if (!answered.ok) {
      const { refusal, passed } = await readRefusal(answered);
      // A prompt the content policy turned away is refused as itself,
      // whatever its status: never a key refused, nor a rate limit.
      const failure: TransportFailure = refusal.declined
        ? { kind: "refused", status: answered.status }
        : failureOfResponse(
            answered.status,
            answered.status === 429 ? rateLimitedSeconds(answered.headers) : 0,
            refusal.outOfCredit
          );
      response.failure = failure;
      // Only a rate limit is waited out: an account out of credit (a 429
      // too, at OpenAI) fails the same way however long it waits.
      response.rateLimited =
        failure.kind === "rate_limited" ? failure.retryAfterSeconds : undefined;
      response.requests[request] = requestFateOf(
        route.way,
        answered.status,
        refusal
      );
      await unanswered(
        response.requests[request] === "refused",
        response.logId
      );
      response.refusal = refusal;
      return passed;
    }
    response.failure = undefined;
    if (reservation) {
      response.reservation = reservation;
    }
    response.answering = id;
    return onBytes === undefined ? answered : watchedBody(answered, onBytes);
  };
  // The gateway retries only a rate limit's refusal, which the provider made before
  // taking anything on, after the wait it asked for, and only while that
  // wait ends before the call's deadline and within the most it waits on
  // rate limits (`waitsUntil`): the SDKs' rule of a few retries that
  // honour `retry-after`, held to a total, as OpenAI's guide asks. Never a
  // server error or a request that got no answer: those may have been
  // taken on, and billed. Whoever watches is told of each wait.
  const measured: FetchFunction = async (input, init) => {
    let answered = await sendOnce(input, init);
    for (
      let retry = 0;
      retry < maxRetries &&
      route.providerRetries !== false &&
      answered.status === 429 &&
      response.rateLimited !== undefined &&
      Date.now() + response.rateLimited * 1000 < waitsUntil;
      retry += 1
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as asked
      await answered.body?.cancel();
      route.onWait?.({ kind: "rate_limited", seconds: response.rateLimited });
      // oxlint-disable-next-line no-await-in-loop -- the wait the provider asked for
      await pause(response.rateLimited * 1000, signal);
      route.onWait?.(null);
      // oxlint-disable-next-line no-await-in-loop -- one after another
      answered = await sendOnce(input, init);
    }
    return answered;
  };
  const { model } = endpoint;
  const cap =
    answerTokens(call, model) ??
    (loop ? loopAnswerCap(route) : undefined) ??
    (statesOwnMaximum(model) ? undefined : "none");
  const metered =
    route.way.credential === "platform" && route.way.feature === "organization";
  const countedBy = usageCounter(route.ref);
  let basePayload: ((payload: unknown) => unknown) | undefined;
  if (model.api === "anthropic-messages") {
    basePayload = asksOnce
      ? withQuestionUncached
      : (payload) => withQuestionCached(withSharedPrefixCached(payload));
  } else if (cap === "none") {
    basePayload = withoutAnswerCap;
  }
  const onPayload: SimpleStreamOptions["onPayload"] = metered
    ? (payload) => {
        const sent = basePayload?.(payload) ?? payload;
        response.answerCap = answerCapOf(sent);
        return sent;
      }
    : basePayload;
  const streamSimple = await adapterFor(model.api);
  const events = streamSimple(model, context, {
    ...endpoint.auth,
    // OpenAI's own way to write nothing (pi: `prompt_cache_options`).
    ...(asksOnce && model.api === "openai-responses"
      ? { cacheRetention: "none" as const }
      : cache),
    fetch: measured,
    signal,
    maxTokens: cap === "none" ? undefined : cap,
    // Only the gateway retries, when the provider refused before billing.
    maxRetries: 0,
    reasoning: thinkingOf(model, call.effort),
    onPayload,
    ...(metered
      ? {
          onProviderStreamEvent: (event) => {
            response.counted = countedBy(event);
          },
        }
      : {}),
  });
  return { events, response };
};

/** Why a request failed, as far as can be told without its message. */
interface Failure {
  status: number | undefined;
  /**
   * The provider's error type, such as `rate_limit_error`, or `timeout` or
   * `cancelled` when it was stopped here.
   */
  errorType: string | undefined;
  /** Why it was stopped here, if it was: cut off before it ended. */
  stopped: Stopped | undefined;
}

/** Read only structured response fields. Pi's error text may quote the prompt. */
const failureOf = (
  { refusal, status }: Sent,
  stopped: Stopped | undefined
): Failure => ({
  status,
  errorType: stopped ?? refusal?.type,
  stopped,
});

/**
 * A failed request as the log records it: the status and error type, and
 * what the provider's refusal says went wrong, where there was one
 * (`ProviderRefusal`). Never free text from the provider or pi: their
 * messages may quote the prompt or a credential.
 */
const failureFields = (
  model: string,
  { answer, refusal }: Sent,
  { status, errorType }: Failure
) => ({
  model,
  status,
  errorType,
  stopReason: answer.stopReason,
  providerErrorName: refusal?.name,
  providerErrorType: refusal?.type,
  providerErrorCode: refusal?.code,
});

/** A failure in our own words, for whoever reads the answer. */
const failureMessage = ({ status, errorType }: Failure): string => {
  if (errorType === "cancelled") {
    return "The model call was cancelled.";
  }
  const cause = [status, errorType].filter((part) => part !== undefined);
  return cause.length === 0
    ? "The model call failed."
    : `The model call failed (${cause.join(" ")}).`;
};

/** The model error code a failed answer's message names, as "(model.run_limit)". */
const namedFailure = /\((?<code>model\.[a-z_]+)\)/u;

/**
 * Why a model call failed, from the message the gateway put on its failed
 * answer: the code of {@link modelErrors} it names, or `model.failed` for
 * one that names none (the provider failed it). Never the message itself,
 * which may hold a provider's status and error type.
 */
export const modelFailureOf = (
  errorMessage: string | undefined
): ModelErrorCode =>
  modelErrors.codeOf({
    code: namedFailure.exec(errorMessage ?? "")?.groups?.code,
  }) ?? "model.failed";

/** What a request failed with that its provider (a 4xx) or a permission refused. */
const refusedFailure = /\((?:4\d\d\b|permission\.)/u;

/**
 * Whether what failed an answer with `errorMessage` passes by itself: its
 * provider down, limiting or slow, never a request that was refused.
 */
export const failurePasses = (errorMessage: string | undefined): boolean =>
  passes(modelFailureOf(errorMessage)) &&
  !refusedFailure.test(errorMessage ?? "");

/**
 * The provider's own stop reasons (pi's `rawStopReason`) that say the
 * model declined to answer: Anthropic's `refusal` and its safety filter's
 * `sensitive`, and the content filter of chat completions (OpenAI,
 * OpenRouter, Mistral) and of OpenAI's responses. pi ends each as an
 * error, its message free text.
 */
const declinedStops: ReadonlySet<string> = new Set([
  "refusal",
  "sensitive",
  "content_filter",
  "incomplete.content_filter",
]);

/**
 * Why a failed request failed of itself, as opposed to its provider
 * failing: the model declined to answer (`declinedStops`, or a refusal
 * its content policy made before answering), or the conversation is past
 * the model's context window (pi's `isContextOverflow`, which reads each
 * provider's words for it, and which pi's compaction goes by too). Asking
 * the same again gets the same. None for anything else.
 */
const answerFaultOf = ({
  answer,
  refusal,
}: Pick<Sent, "answer" | "refusal">):
  | "model.declined"
  | "model.context_too_long"
  | undefined => {
  if (answer.stopReason !== "error") {
    return undefined;
  }
  if (
    refusal?.declined === true ||
    (answer.rawStopReason !== undefined &&
      declinedStops.has(answer.rawStopReason))
  ) {
    return "model.declined";
  }
  return isContextOverflow(answer) ? "model.context_too_long" : undefined;
};

/** How one request ended, as the audit log records it. */
type Outcome =
  | "answered"
  | "truncated"
  | "invalid_output"
  | "failed"
  | "cancelled";

/** What one request used, and cost in US dollars. */
interface Used {
  /** The prompt's tokens, the cache's among them. */
  inputTokens: number;
  /** Of `inputTokens`, those read from and written to the provider's cache. */
  cacheReadTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  cost: number;
  /** Whether any of it is an estimate, not the provider's count. */
  estimated: boolean;
  /** For an estimate on Grasp's AI, what its hold goes by (`unseenNanosOf`). */
  unseenNanos: number;
}

const countOf = (value: unknown): number => (isCount(value) ? value : 0);

/** `usage` with a count that isn't one as none: it is never recorded. */
const countsOf = (usage: Usage): Usage => {
  const cacheWrite = countOf(usage.cacheWrite);
  return {
    ...usage,
    input: countOf(usage.input),
    output: countOf(usage.output),
    cacheRead: countOf(usage.cacheRead),
    cacheWrite,
    ...(usage.cacheWrite1h === undefined
      ? {}
      : { cacheWrite1h: Math.min(countOf(usage.cacheWrite1h), cacheWrite) }),
  };
};

/**
 * What a request used, as the provider counted it, and where it didn't,
 * an estimate. A request the provider began to answer and that then
 * failed, timed out or was cancelled comes without a full count: chat
 * completions and OpenAI's responses count in their last event only, and
 * Anthropic counts the answer at its end; and an answer may end with no
 * count at all (pi's chat completions end a stream with no usage chunk as
 * answered, counting nothing). Counted as nothing, the spend overview
 * would miss them. So the prompt, if it wasn't counted, is taken from the
 * request's size as sent, and the answer from what came of it, if that is
 * more than was counted, at {@link estimatedCharsPerToken} characters a
 * token, priced at the model's list prices. A request that got no
 * response is counted as nothing: the provider may not have taken it.
 * On Grasp's AI the provider's own events decide (`usageCounter`): an
 * answer that failed with its counts whole, such as one the model declined,
 * is exact, and one missing any count, or whose counts pi didn't take in
 * before it failed, is an estimate.
 */
const usedBy = ({ ref }: Pick<Route, "ref">, sent: Sent): Used => {
  const { answer, status, reservation, counted } = sent;
  const usage = countsOf(answer.usage);
  const responded = status !== undefined && status >= 200 && status < 300;
  const promptCounted = inputTokens(usage) > 0;
  const uncounted = reservation !== undefined && !countedAs(counted, usage);
  const estimating =
    responded &&
    (reservation === undefined
      ? hasFailed(answer) || !promptCounted
      : uncounted);
  // The estimate is of the prompt's own tokens, never the cache's.
  const input =
    estimating && !promptCounted ? estimatedTokens(sent.sentSize) : 0;
  const output = estimating
    ? Math.max(0, estimatedTokens(receivedChars(answer)) - usage.output)
    : 0;
  const used = {
    ...usage,
    input: usage.input + input,
    output: usage.output + output,
  };
  return {
    inputTokens: inputTokens(used),
    cacheReadTokens: usage.cacheRead,
    cacheWriteTokens: usage.cacheWrite,
    outputTokens: used.output,
    cost: costOf(ref, used),
    estimated: uncounted || input + output > 0,
    unseenNanos: unseenOf(ref, sent, used),
  };
};

/** What the audit log records of one request. */
interface Recorded extends Omit<Used, "unseenNanos"> {
  logId: string | undefined;
  attempt: number;
  outcome: Outcome;
  status: number | undefined;
  errorType: string | undefined;
}

/**
 * The chat a call works in, if it works in one: its actor is the
 * organization's agent, in everyone's chats.
 */
const chatOf = ({ work }: Session): string | null =>
  work !== undefined && "context" in work && work.context.type === "chat"
    ? work.context.chatId
    : null;

/**
 * The run of an independent workflow a call works for, if it does: its
 * actor is the system (`delegateActorOf`), so its workflow, run and
 * person are named here.
 */
const workflowRunOf = ({
  work,
}: Session): { workflow: string; run: string; person: string } | object =>
  work !== undefined && "context" in work && work.context.type === "workflowRun"
    ? {
        workflow: work.context.workflowId,
        run: work.context.runId,
        person: work.authority.onBehalfOf,
      }
    : {};

/**
 * The platform upkeep a call is core's own for, if it is one: named in
 * its audit events, so its spend is told apart from everyone else's.
 */
const platformOf = ({ work }: Session): { platform: string } | object =>
  work !== undefined && "platform" in work
    ? { platform: work.platform, ...("app" in work ? { app: work.app } : {}) }
    : {};

/**
 * The App's model binding a call is made through, for its audit events:
 * its alias and its App, which a call made, through other Apps, from a
 * workflow run's doesn't name otherwise (its trigger is the run, of the
 * first App: resource-model.ts).
 */
const bindingOf = ({
  binding,
}: Session): { binding?: string; bindingApp?: string } =>
  binding === undefined
    ? {}
    : { binding: binding.alias, bindingApp: binding.app };

const auditEntry = (
  { call, ref, way }: Admitted,
  recorded: Recorded
): AuditEntry => {
  const { logId } = recorded;
  return keepingProvenance(call.provenance, (provenance, dropped) => ({
    actor: call.trigger,
    action: "model.call",
    requestId: call.requestId,
    provenance,
    model: {
      provider: ref.provider,
      model: ref.id,
      inputTokens: recorded.inputTokens,
      outputTokens: recorded.outputTokens,
    },
    cost: { amount: recorded.cost, currency: "USD" },
    detail: {
      purpose: call.purpose,
      outcome: recorded.outcome,
      attempt: recorded.attempt,
      // Of `inputTokens`, what the provider's prompt cache served and
      // took: the request's cache share is `cacheReadTokens / inputTokens`.
      cacheReadTokens: recorded.cacheReadTokens,
      cacheWriteTokens: recorded.cacheWriteTokens,
      status: recorded.status ?? null,
      errorType: recorded.errorType ?? null,
      // Whether its tokens and cost are partly an estimate (`usedBy`).
      estimated: recorded.estimated,
      // The way it went: its transport, the provider's region, and whose
      // key (the organization's own, or Grasp's for a platform feature).
      transport: way.transport,
      region: way.region,
      credential: way.credential ?? null,
      // Never an ID so long that the event would be refused.
      gatewayLogId:
        logId !== undefined && logId.length <= auditIdentifierMaxLength
          ? logId
          : null,
      // How hard the model was asked to think: a cost the person chose.
      effort: thinkingOf(ref.catalog, call.effort) ?? null,
      provenanceDropped: dropped,
      chat: chatOf(call),
      ...bindingOf(call),
      ...workflowRunOf(call),
      ...platformOf(call),
    },
  }));
};

/**
 * The most any request can add to its call's audit event: a call whose
 * event wouldn't fit the audit log with it is refused before anything is
 * sent and paid for, rather than left unrecorded after.
 */
const largestRecord: Recorded = {
  inputTokens: Number.MAX_SAFE_INTEGER,
  cacheReadTokens: Number.MAX_SAFE_INTEGER,
  cacheWriteTokens: Number.MAX_SAFE_INTEGER,
  outputTokens: Number.MAX_SAFE_INTEGER,
  cost: Number.MAX_VALUE,
  estimated: true,
  logId: "x".repeat(auditIdentifierMaxLength),
  attempt: 2,
  outcome: "invalid_output",
  status: 599,
  errorType: "x".repeat(64),
};

/** The longest way a call's audit event can name. */
const largestWay: Way = {
  transport: "x".repeat(64),
  provider: "x".repeat(32),
  region: "x".repeat(32),
  credential: "organization",
};

/** What each way a request fails shows of its provider; none for the request's own fault. */
const failureTroubles: Readonly<
  Record<TransportFailure["kind"], ProviderTrouble | undefined>
> = {
  auth: "refused",
  quota: "limiting",
  rate_limited: "limiting",
  provider_down: "not_answering",
  refused: undefined,
};

/**
 * Whether a call's time ran out on a provider that does answer: this
 * request's answer was on its way, or the call's request before it was
 * answered (one that didn't fit its schema), which left this one only the
 * rest of the call's time. It says how long the answer takes, and nothing
 * of an outage.
 */
const tooSlow = (
  { billed }: Pick<Route, "billed">,
  { answering }: Pick<Sent, "answering">,
  stopped: Stopped | undefined
): boolean =>
  stopped === "timeout" && (answering !== undefined || billed === true);

/**
 * What a failed request on a person's or the organization's key showed of its
 * provider, by the HTTP class seen, never a guess at why
 * (`ProviderTrouble`): it refused the key (401, 403); it limited the
 * request (429, an account's rate or spending limit); or it didn't answer
 * (5xx, no answer, an answer that broke off, or the call's deadline
 * passed with nothing back).
 * None for a call its caller cancelled, a refusal of the request itself,
 * an answer that failed of itself (`answerFaultOf`: a provider that
 * answered with a refusal answered) or was too slow for its call
 * (`tooSlow`), or one on Grasp's key, whose features say so in their own
 * words.
 */
const troubleOf = (
  route: Route,
  sent: Sent,
  stopped?: Stopped
): ProviderTrouble | undefined => {
  const { failure, requests, answering } = sent;
  if (
    route.way.credential === "platform" ||
    stopped === "cancelled" ||
    tooSlow(route, sent, stopped) ||
    (stopped === undefined && answerFaultOf(sent) !== undefined)
  ) {
    return undefined;
  }
  if (stopped === "timeout") {
    // Only once a request went out: one that never reached the provider
    // shows nothing of it.
    return requests.length > 0 ? "not_answering" : undefined;
  }
  if (failure === undefined) {
    // An answer begun that broke off: the provider stopped answering.
    return answering === undefined ? undefined : "not_answering";
  }
  return failureTroubles[failure.kind];
};

/**
 * How a request's provider fared, for its health (model-usage.ts): it
 * worked once it answered; it failed as its provider refused it, or as it
 * showed the provider stopped answering (`troubleOf`). Nothing for a call
 * its caller cancelled, or a request that never went out.
 */
const healthOf = (
  route: Route,
  sent: Sent,
  outcome: Outcome,
  stopped: Stopped | undefined
): ProviderNote | undefined => {
  const { provider, credential } = route.way;
  if (credential === "personal") {
    return undefined;
  }
  const healthProvider = healthKeyOf(provider, route.ref.endpointId);
  if (outcome !== "failed") {
    return outcome === "cancelled"
      ? undefined
      : { provider: healthProvider, credential };
  }
  const { failure } = sent;
  if (failure !== undefined) {
    return {
      provider: healthProvider,
      credential,
      failed: {
        failure: failure.kind,
        ...(failure.status === undefined ? {} : { status: failure.status }),
        ...(failureTroubles[failure.kind] === undefined
          ? {}
          : { trouble: failureTroubles[failure.kind] }),
      },
    };
  }
  return troubleOf(route, sent, stopped) === "not_answering"
    ? {
        provider: healthProvider,
        credential,
        failed: { failure: "provider_down", trouble: "not_answering" },
      }
    : undefined;
};

/**
 * Records one request, however it ended, after it: its audit event, with
 * what it used as the provider counted it, or an estimate where it has no
 * full count (`usedBy`), stored before it returns; its usage, once a
 * request was answered, and its provider's health, in the background
 * (model-usage.ts). Never throws: nothing of it fails the call.
 */
const record = async (
  env: Env,
  route: Route,
  sent: Sent,
  attempt: number,
  outcome: Outcome,
  failure?: Failure
): Promise<void> => {
  const { call, way } = route;
  const { answering, logId, status } = sent;
  const used = usedBy(route, sent);
  const usage: UsageRecord | undefined =
    answering === undefined
      ? undefined
      : {
          id: answering,
          ...(sent.reservation
            ? {
                settlement: {
                  reservation: sent.reservation,
                  unseenNanos: used.unseenNanos,
                  ...(logId === undefined ? {} : { providerRequestId: logId }),
                  cacheWriteHourTokens:
                    countsOf(sent.answer.usage).cacheWrite1h ?? 0,
                },
              }
            : {}),
          model: call.model,
          purpose: call.purpose,
          credential: way.credential,
          ...(way.feature === undefined ? {} : { feature: way.feature }),
          inputTokens: used.inputTokens,
          outputTokens: used.outputTokens,
          cacheReadTokens: used.cacheReadTokens,
          cacheWriteTokens: used.cacheWriteTokens,
          cost: used.cost,
          estimated: used.estimated,
        };
  const health = healthOf(route, sent, outcome, failure?.stopped);
  await recordResponse(
    env,
    {
      entry: auditEntry(route, {
        ...used,
        logId,
        attempt,
        outcome,
        status,
        errorType: failure?.errorType,
      }),
      at: Date.now(),
      spend: call,
      ...(usage === undefined ? {} : { usage }),
      ...(health === undefined ? {} : { health }),
    },
    // What Grasp's AI cost is written before its answer is given: the
    // month's limit is read off it, so the call after one that reached
    // the limit is refused, not let through while the write is under way.
    {
      awaited: way.credential === "platform" && way.feature === "organization",
    }
  );
};

/**
 * The audit entry of a refused call, with as much of its provenance as
 * fits the audit log (`provenanceDropped` says how much didn't), so a
 * refusal is always recorded.
 */
const refusedEntry = (
  call: Session,
  { code, because }: Refusal
): AuditEntry => {
  // Never a model name so long that the event would be refused.
  const model =
    call.model.length <= auditIdentifierMaxLength ? call.model : null;
  return keepingProvenance(call.provenance, (provenance, dropped) => ({
    actor: call.trigger,
    action: "model.refused",
    requestId: call.requestId,
    provenance,
    detail: {
      purpose: call.purpose,
      reason: code,
      because: because ?? null,
      model,
      provenanceDropped: dropped,
      chat: chatOf(call),
      ...bindingOf(call),
      ...workflowRunOf(call),
      ...platformOf(call),
    },
  }));
};

/** Records a call the deployment's rules refused, with the reason, and refuses it. */
const refuse = async (
  env: Env,
  call: Session,
  refusal: Refusal
): Promise<never> => {
  const { code, because } = refusal;
  log.warn("model.refused", { reason: code, because });
  await keepAuditEvent(env, drizzle(env.DB), refusedEntry(call, refusal));
  if (code === "permission.context_invalid") {
    throw permissionErrors.create(code);
  }
  throw modelErrors.create(code, {
    model: call.model,
    ...(because === undefined ? {} : { because }),
  });
};

/**
 * Refuses a call on Grasp's AI past its month's limit, audited. It fails
 * as a provider limiting requests does, which billed nothing: a workflow
 * run waits and tries again (workflows/host.ts), and goes on once the
 * organization's AI answers, on its own key or in the next month, for
 * as long as a step waits for its AI at all (`aiKeyHoldMsOf`,
 * workflows/host.ts): past that the step fails.
 */
const dispatchError = async (
  { env, call, ref, billed }: Route,
  code: NonNullable<GatewayResponse["dispatchRefusal"]>
) => {
  log.warn("model.refused", { reason: code });
  await keepAuditEvent(env, drizzle(env.DB), refusedEntry(call, { code }));
  return modelErrors.create(code, {
    model: call.model,
    provider: ref.provider,
    ...(code === "model.grasp_limit_reached" ? { trouble: "limiting" } : {}),
    unbilled: billed !== true,
  });
};

/** Sends one request through the gateway and waits for the whole answer. */
const send = async (request: Request): Promise<Sent> => {
  const { system, messages, signal, endsAt, waitsUntil, asksOnce } = request;
  const { events, response } = await open(
    request,
    normalizeContext({ systemPrompt: system, messages }),
    { signal, endsAt, waitsUntil, asksOnce }
  );
  const answer = await events.result();
  if (response.dispatchRefusal !== undefined) {
    throw await dispatchError(request, response.dispatchRefusal);
  }
  return { answer, ...response };
};

/** `fields` parsed with `schema`, or refused as an invalid call. */
const parseCall = <Schema extends z.ZodType>(
  schema: Schema,
  fields: unknown
): z.output<Schema> => {
  const parsed = schema.safeParse(fields);
  if (!parsed.success) {
    throw modelErrors.create("model.invalid_call");
  }
  return parsed.data;
};

/**
 * How a call is let through to a model:
 * - `chosen`: an ordinary call, to one of the models the organization's
 *   admins chose, or the owner's one personal model for their own chat.
 *   `admitChat` alone supplies that owner's ID from the chat's scope.
 * - `test`: an admin's test of a provider the organization connected
 *   (ai-providers.ts): any of that provider's models, with its key.
 * - `opportunityMap`: a call writing the opportunity map (onboarding/
 *   opportunity-map.ts), Grasp's own feature: its one model, with
 *   Grasp's key, whatever the organization chose.
 * - `small`: a small call of core's own,
 *   to the model for small tasks (`smallModelOf`) alone, with no fallback:
 *   the one the admins chose for them, or the cheapest of the default's
 *   provider, each with its provider's key; or Grasp's for them, on
 *   Grasp's AI. Only core's own
 *   code goes this way (`models(env).small`): a call that merely names
 *   that model, such as a chat turn's, goes as `chosen` and is refused
 *   unless the admins chose it. One whose caller reckoned with a model
 *   (`expected`) goes to that one or nowhere (`SmallModelChangedError`).
 *
 * With `expectedKey`, whose key pays for the turn it belongs to, a call
 * goes on that payer's or nowhere (`admit`).
 */
type ProviderTestTarget =
  | { credential: "organization"; keyId: string }
  | { credential: "personal"; userId: string; keyId: string };

type Via =
  | {
      kind: "chosen";
      chatUserId?: string;
      preferredCredential?: ChatQuestionCredential;
      expectedKey?: ModelCredential;
    }
  | ({ kind: "test" } & ProviderTestTarget)
  | { kind: "opportunityMap" }
  | {
      kind: "small";
      expected?: string | undefined;
      expectedKey?: ModelCredential | undefined;
    };

const chosenVia = { kind: "chosen" } as const;

/**
 * Thrown in place of a small call whose caller reckoned with another model
 * than the one it would go to now, `model`: the organization chose it
 * meanwhile. Nothing was sent, nor audited.
 */
export class SmallModelChangedError extends Error {
  readonly model: string;

  constructor(model: string) {
    super("The organization's small model changed before the call was sent");
    this.name = "SmallModelChangedError";
    this.model = model;
  }
}

/** Refuses a small call that would go to another `model` than its caller reckoned with. */
const requireExpected = (via: Via, model: string): void => {
  if (via.kind === "small" && (via.expected ?? model) !== model) {
    throw new SmallModelChangedError(model);
  }
};

/** Where an admitted call goes, and how. */
interface Routing {
  endpoint: TransportRoute;
  way: Way;
  /** The models to fall back to, in order (`Route.fallbacks`). */
  fallbacks: readonly string[];
  /** The longest answer set for the endpoint (`Route.endpointLimit`). */
  endpointLimit?: number;
}

/**
 * The route to `ref` through connect, on `target`'s key; refused as not
 * allowed when the provider's API isn't one a route may speak.
 */
const connectRouting = async (
  env: Env,
  call: Session,
  ref: ModelRef,
  target: ConnectTarget,
  fallbacks: readonly string[],
  feature: PlatformAiFeature = "organization"
): Promise<Routing> => {
  const endpoint = connectRoute(env, target, ref);
  if (endpoint === undefined) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  return {
    endpoint,
    way: {
      transport: endpoint.transport,
      provider: target.provider,
      region: target.platform?.region ?? aiProviders[target.provider].region,
      ...credentialOf(target),
      // A text call on Grasp's key is the organization's own, on Grasp's
      // AI (`graspRouting`), which it pays Grasp for, or a feature of
      // Grasp's own (`mapRouting`), which Grasp pays for.
      ...(target.credential === "platform" ? { feature } : {}),
    },
    fallbacks,
    ...(target.provider === "openai-compatible" &&
    target.maxOutputTokens !== undefined
      ? { endpointLimit: target.maxOutputTokens }
      : {}),
  };
};

/**
 * Whether `call` may fall back to the organization's other models: only a
 * call that names no model of its own approval, the organization's own
 * chats, agents and core's features, which use whichever of its chosen
 * models answers. A call through an App's model binding, or an App's own,
 * goes to the model it was approved for, and to no other: its prompt
 * never reaches a provider its approval didn't name.
 */
const mayFallBack = ({ binding, trigger }: Asked): boolean =>
  binding === undefined && trigger.type !== "app";

/**
 * Where an organization's own call goes on Grasp's AI: to its one model
 * (the one Grasp's staff chose, `chosen`, where it runs here), or a `small`
 * call of core's own to the one for small tasks alone
 * (`graspSmallModelOf`), on Grasp's key, and nothing else; refused past
 * its month's limit. The organization's own key is never used in its
 * place, nor Grasp's for any other model.
 */
const graspRouting = async (
  env: Env,
  call: Session,
  routes: AiProviderRoutes,
  ref: ModelRef | undefined,
  { chosen, small }: { chosen: string | null; small: boolean }
): Promise<{ ref: ModelRef; routing: Routing }> => {
  // Read with the call: a model staff chose since goes from the next call
  // on, and a call already out ends on the model it went to.
  const main = graspAiOf(routes, chosen);
  if (main === undefined) {
    throw modelErrors.create("model.unconfigured");
  }
  const grasp = small ? graspSmallModelOf(routes, main) : main;
  const platform = platformRouteOf(grasp.provider, usualHostsOf(env));
  if (ref === undefined || call.model !== grasp.model) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  if (platform === undefined) {
    throw modelErrors.create("model.unconfigured");
  }
  const target = {
    credential: "platform",
    provider: grasp.provider,
    baseUrl: null,
    platform,
  } as const;
  return {
    ref,
    routing: await connectRouting(env, call, ref, target, []),
  };
};

/**
 * Where Grasp's own key for `provider` goes, as `routes` and the
 * deployment's hosts have it, or the code it is refused with: Grasp has no
 * key for it here, or it has no fixed host. The one decision a call and
 * `canListen` share, so neither says what the other doesn't.
 */
const platformTargetOf = (
  env: Env,
  routes: AiProviderRoutes,
  provider: ConnectTarget["provider"]
):
  | (ConnectTarget & { platform: PlatformRoute })
  | "model.not_allowed"
  | "model.unconfigured" => {
  if (!routes.platform.includes(provider)) {
    return "model.not_allowed";
  }
  const platform = platformRouteOf(provider, usualHostsOf(env));
  if (platform === undefined) {
    return "model.unconfigured";
  }
  return { credential: "platform", provider, baseUrl: null, platform };
};

/**
 * The opportunity map, Grasp's own text feature of the onboarding: the
 * provider whose key it goes on, and the one model fixed for it
 * (src/platform-ai.ts).
 */
const mapFeature = {
  provider: platformAi.opportunityMap.provider,
  admits: (model: string): boolean => model === platformAi.opportunityMap.model,
};

/**
 * Where a call writing the opportunity map goes: to its one model
 * (src/platform-ai.ts), on Grasp's key for its provider, and nothing else.
 * Only core's own onboarding asks, never an App or a person's chat; a
 * provider Grasp has no key for leaves it refused, never served by the
 * organization's own.
 */
const mapRouting = async (
  env: Env,
  call: Session,
  routes: AiProviderRoutes,
  ref: ModelRef | undefined
): Promise<{ ref: ModelRef; routing: Routing }> => {
  const onboarding = call.work !== undefined && "onboarding" in call.work;
  if (ref === undefined || !onboarding || !mapFeature.admits(call.model)) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  const target = platformTargetOf(env, routes, mapFeature.provider);
  if (target === "model.not_allowed") {
    return await refuse(env, call, { code: target, because: "platform" });
  }
  if (target === "model.unconfigured") {
    throw modelErrors.create(target);
  }
  return {
    ref,
    routing: await connectRouting(
      env,
      call,
      ref,
      target,
      [],
      "opportunity_map"
    ),
  };
};

/**
 * Where a call writing the opportunity map goes (`mapRouting`): it always
 * names its one model, read with the providers alone.
 */
const mapRoutingOf = async (
  env: Env,
  asked: Asked
): Promise<{ call: Session; ref: ModelRef; routing: Routing }> => {
  if (asked.model === undefined) {
    throw modelErrors.create("model.invalid_call");
  }
  const call = { ...asked, model: asked.model };
  const routes = await routesOrFailed(env);
  return {
    call,
    ...(await mapRouting(env, call, routes, parseModelRef(call.model))),
  };
};

const requiresPersonalKey = (via: Extract<Via, { kind: "chosen" }>): boolean =>
  via.expectedKey?.credential === "personal" ||
  via.preferredCredential === "personal";

/** No personal selection means use the organization. A broken or changed
 * selection must fail without trying another provider or key. */
const personalRouting = async (
  env: Env,
  asked: Asked,
  via: Via,
  access: AiAccess
) => {
  if (via.kind === "test" && via.credential === "personal") {
    if (asked.model === undefined) {
      throw modelErrors.create("model.invalid_call");
    }
    const call = { ...asked, model: asked.model };
    const ref = parseModelRef(call.model);
    if (!access.personal || ref === undefined) {
      return await refuse(env, call, { code: "model.not_allowed" });
    }
    const keys = await env.CONNECT.aiProviderKeys({
      scope: "personal",
      userId: via.userId,
    }).catch(() => {
      throw modelErrors.create("model.failed");
    });
    const matched = keys.find(
      (each) =>
        each.id === via.keyId &&
        routeMatchesRef(each, ref) &&
        isPersonalChatModel(ref, each.provider)
    );
    if (matched === undefined) {
      return await refuse(env, call, { code: "model.not_allowed" });
    }
    const target: ConnectTarget = {
      credential: "personal",
      userId: via.userId,
      keyId: matched.id,
      revision: matched.revision,
      provider: matched.provider,
      baseUrl: matched.baseUrl,
      ...(matched.maxOutputTokens === undefined
        ? {}
        : { maxOutputTokens: matched.maxOutputTokens }),
    };
    return {
      call,
      ref,
      routing: await connectRouting(env, call, ref, target, []),
    };
  }
  if (via.kind !== "chosen" || via.chatUserId === undefined) {
    return null;
  }
  const userId = via.chatUserId;
  const { active, invalid } = await personalChatChoice(env, userId, access);
  if (invalid === true || (active === undefined && requiresPersonalKey(via))) {
    if (asked.model === undefined) {
      throw modelErrors.create("model.personal_unavailable");
    }
    return await refuse(
      env,
      { ...asked, model: asked.model },
      { code: "model.personal_unavailable" }
    );
  }
  if (active === undefined || via.preferredCredential === "organization") {
    return null;
  }
  const call = { ...asked, model: asked.model ?? active.defaultModel };
  const personal = personalRouteFor(active, call.model);
  if (personal === undefined) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  const target: ConnectTarget = {
    credential: "personal",
    userId,
    keyId: personal.id,
    revision: personal.revision,
    provider: personal.provider,
    baseUrl: personal.baseUrl,
    ...(personal.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: personal.maxOutputTokens }),
  };
  return {
    call,
    ref: personal.ref,
    routing: await connectRouting(env, call, personal.ref, target, []),
  };
};

/** Only a permitted organization provider can serve the organization's
 * models. An admin's test may also name one not yet selected. */
const organizationRouting = async (
  env: Env,
  call: Session,
  ref: ModelRef | undefined,
  settings: Awaited<ReturnType<typeof routedBy>>,
  via: Via,
  chosen: string[]
) => {
  const { routes } = settings;
  let connected: AiProviderRoutes["organization"][number] | undefined;
  if (ref !== undefined) {
    connected =
      via.kind === "test" && via.credential === "organization"
        ? routes.organization.find(
            (route) => route.id === via.keyId && routeMatchesRef(route, ref)
          )
        : routes.organization.find((route) => routeMatchesRef(route, ref));
  }
  const at = chosen.indexOf(call.model);
  if (
    !settings.access.organization ||
    (via.kind === "chosen" && at === -1) ||
    ref === undefined ||
    connected === undefined
  ) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  const target: ConnectTarget = {
    credential: "organization",
    keyId: connected.id,
    revision: connected.revision,
    provider: connected.provider,
    baseUrl: connected.baseUrl,
    ...(connected.maxOutputTokens === undefined
      ? {}
      : { maxOutputTokens: connected.maxOutputTokens }),
  };
  return {
    call,
    ref,
    routing: await connectRouting(
      env,
      call,
      ref,
      target,
      via.kind === "chosen" && mayFallBack(call) ? chosen.slice(at + 1) : []
    ),
  };
};

/**
 * Where `asked` goes, as `via` lets it through (`Via`), or its refusal,
 * audited: a model of a provider with no key for it is never routed. One
 * that names none goes to the default (a small call: `smallModelOf`), or
 * fails as `model.no_provider`, unaudited, while there is none.
 */
const routingOf = async (
  env: Env,
  asked: Asked,
  via: Via
): Promise<{ call: Session; ref: ModelRef; routing: Routing }> => {
  // Only a call that may fall back may leave its model to the default: an
  // App's, a workflow's or a binding's that lost its model is no call.
  if (
    asked.model === undefined &&
    via.kind !== "small" &&
    !mayFallBack(asked)
  ) {
    throw modelErrors.create("model.invalid_call");
  }
  const settings = await routedBy(env);
  const { routes, choice, source, small, grasp, access } = settings;
  const personal = await personalRouting(env, asked, via, access);
  if (personal !== null) {
    return personal;
  }
  const chosen = usableModels(routes, choice, source, grasp);
  const model =
    via.kind === "small"
      ? smallModelOf(routes, choice, source, small, grasp)
      : (asked.model ?? chosen[0]);
  if (model === undefined) {
    throw modelErrors.create("model.no_provider");
  }
  requireExpected(via, model);
  const call = { ...asked, model };
  const ref = parseModelRef(model);
  if (via.kind !== "test" && chosen.length === 0) {
    return await refuse(env, call, {
      code: "model.no_provider",
      because: "model",
    });
  }
  if (via.kind !== "test" && source === "grasp") {
    const to = { chosen: grasp, small: via.kind === "small" };
    return { call, ...(await graspRouting(env, call, routes, ref, to)) };
  }
  return await organizationRouting(env, call, ref, settings, via, chosen);
};

/**
 * Checks a request against the deployment's rules and the organization's
 * providers, before anything is sent, and routes it to the model. Its
 * route and the rules' verdict read nothing of each other (the rules judge
 * where the call works, never its model), so both are read at once, and
 * refused in the order they were read one after the other: a route
 * refused is said, and audited, before the rules' word.
 */
const admit = async (
  env: Env,
  asked: Asked,
  via: Via = chosenVia
): Promise<Route> => {
  const [{ call, ref, routing }, verdict] = await allInOrder([
    via.kind === "opportunityMap"
      ? mapRoutingOf(env, asked)
      : routingOf(env, asked, via),
    judgeCall(env, asked),
  ]);
  // A turn outlives settings changes and may be resumed after a restart.
  // Never send its next prompt to a different payer, even on the same model.
  const key = "expectedKey" in via ? via.expectedKey : undefined;
  if (key !== undefined && !sameCredential(key, routing.way)) {
    return await refuse(env, call, {
      code:
        key.credential === "personal"
          ? "model.personal_unavailable"
          : "model.not_allowed",
    });
  }
  const { endpoint } = routing;
  try {
    createAuditEvent(
      auditEntry({ call, ref, way: largestWay }, largestRecord),
      "core"
    );
  } catch {
    // Never expected: its provenance is kept to what fits, and every other
    // field is bounded. Refused, so no request goes unrecorded.
    throw modelErrors.create("model.invalid_call");
  }
  // A binding's bound is the App's to rely on: a request for more than
  // the model can promise is refused, as its approval would be now.
  if (
    call.binding !== undefined &&
    call.maxTokens !== undefined &&
    call.maxTokens > promisedAnswer(endpoint.model)
  ) {
    return await refuse(env, call, { code: "model.answer_too_long" });
  }
  if (!verdict.ok) {
    return await refuse(env, call, verdict);
  }
  return {
    call,
    ref,
    way: routing.way,
    endpoint,
    via,
    fallbacks: routing.fallbacks,
    endpointLimit: routing.endpointLimit,
    env,
  };
};

/**
 * Whether any provider request `response` covers may have been billed: one
 * whose answer streams, or one of unknown fate. Refusals can't have been.
 */
const mayHaveBilled = ({ requests }: Pick<GatewayResponse, "requests">) =>
  requests.includes("maybe_billed");

/**
 * The route of the organization's next model for a call the provider
 * refused (`Route.fallbacks`), admitted afresh by the rules, or none:
 * only once the provider refused it before anything could be billed (its
 * credentials, an account out of credit, or a rate limit its retries
 * didn't outlast), never after a
 * server error, no answer or an answer begun, never past its deadline or
 * once its caller cancelled or stopped it, never once a request of the
 * call may have been billed, never for a call that allows one provider
 * request only (`providerRetries: false`), and never for a call bound to
 * the model it was approved for (`mayFallBack`). A fallback model the rules refuse is
 * audited as refused, and the call fails as the first did.
 */
const fallbackOf = async (
  env: Env,
  route: Route,
  response: GatewayResponse,
  stopped: Stopped | undefined
): Promise<Route | undefined> => {
  const { failure } = response;
  const [next] = route.fallbacks;
  if (
    next === undefined ||
    // A caller that allows no request beyond its first (a workflow step:
    // one step, one provider request) gets no other model either.
    route.providerRetries === false ||
    !mayFallBack(route.call) ||
    route.billed === true ||
    mayHaveBilled(response) ||
    failure === undefined ||
    response.stoppedBy !== undefined ||
    stopped !== undefined ||
    response.answering !== undefined ||
    (failure.kind !== "auth" &&
      failure.kind !== "quota" &&
      failure.kind !== "rate_limited")
  ) {
    return undefined;
  }
  let admitted: Route;
  try {
    admitted = await admit(
      env,
      { ...route.call, model: next },
      {
        kind: "chosen",
        expectedKey: credentialOf(route.way),
      }
    );
  } catch (error) {
    if (
      modelErrors.codeOf(error) === undefined &&
      permissionErrors.codeOf(error) === undefined
    ) {
      throw error;
    }
    return undefined;
  }
  return { ...route, ...admitted };
};

/** The code a call fails with for what its provider showed. */
const troubleCodes = {
  refused: "model.provider_key_failed",
  not_answering: "model.provider_unavailable",
  limiting: "model.rate_limited",
} as const satisfies Record<ProviderTrouble, ModelErrorCode>;

/** A workflow may send again only if every request was refused. */
const provablyUnbilled = (
  route: Route,
  response: GatewayResponse,
  stopped: Stopped | undefined
): boolean =>
  stopped === undefined &&
  route.billed !== true &&
  response.answering === undefined &&
  response.failure !== undefined &&
  response.requests.length > 0 &&
  !mayHaveBilled(response);

/**
 * The failure of a call whose provider showed `trouble`, naming it and
 * the provider, so a workflow run can wait for it (workflows/host.ts),
 * with the wait a rate limit asked for, where it did, and whether it
 * provably billed nothing (`provablyUnbilled`), so a call tried once may
 * be run again.
 */
const troubleError = (
  route: Route,
  trouble: ProviderTrouble,
  waitSeconds: number | undefined,
  unbilled: boolean
) =>
  modelErrors.create(
    route.way.credential === "personal" && trouble === "refused"
      ? "model.personal_key_failed"
      : troubleCodes[trouble],
    {
      model: route.call.model,
      provider: route.way.provider,
      trouble,
      ...(waitSeconds === undefined ? {} : { retryAfterSeconds: waitSeconds }),
      ...(unbilled ? { unbilled: true } : {}),
    }
  );

/**
 * What a failed request failed of, which the call's error and the stream's
 * last message each word their own way (`answerCall`,
 * `streamFailureMessage`). Cut off (`stopped`), only what it showed of its
 * provider, or that its answer was too slow (`tooSlow`), on any key; else,
 * in order, the provider's rate limit, a refusal of its
 * own (`fault`, `answerFaultOf`), what it showed of its provider
 * (`troubleOf`), a refusal of the request itself, or `model.failed`. A
 * 429 whose words pi also reads as a window too small (`/too many
 * tokens/`) is a rate limit to a call, waited out, and a window too small
 * to a stream, which pi compacts for.
 */
const failedOf = (route: Route, sent: Sent, stopped?: Stopped) => {
  const trouble = troubleOf(route, sent, stopped);
  const retryAfter = stopped === undefined ? sent.rateLimited : undefined;
  const refused = stopped === undefined && sent.failure?.kind === "refused";
  const fault = stopped === undefined ? answerFaultOf(sent) : undefined;
  const code: ModelErrorCode =
    (retryAfter === undefined ? undefined : "model.rate_limited") ??
    fault ??
    (trouble === undefined ? undefined : troubleCodes[trouble]) ??
    (tooSlow(route, sent, stopped) ? "model.timeout" : undefined) ??
    (refused ? "model.request_refused" : "model.failed");
  return {
    code,
    fault,
    trouble,
    retryAfter,
    unbilled: provablyUnbilled(route, sent, stopped),
  };
};

/** What a stream ends with for what its provider showed. */
const troubleMessages: Readonly<Record<ProviderTrouble, string>> = {
  refused: "Your AI provider is refusing your key (model.provider_key_failed).",
  not_answering:
    "Your AI provider isn't answering (model.provider_unavailable).",
  limiting: "Your AI provider is limiting requests (model.rate_limited).",
};

/**
 * What a stream ends with when its provider limited it because the key's
 * account has no credit left (`quota`): never a wait that passes, so told
 * apart from a rate limit.
 */
const outOfCreditEnd =
  "Your AI provider account has no credit left (model.provider_out_of_credit).";

/** Records that `from` fell back to `to`'s model, and why. Metadata only. */
const auditFallback = async (
  env: Env,
  from: Route,
  to: Route,
  failure: TransportFailure | undefined
): Promise<void> => {
  const why = failure?.kind ?? "failed";
  log.warn("model.fallback", {
    from: from.call.model,
    to: to.call.model,
    why,
  });
  await keepAuditEvent(env, drizzle(env.DB), {
    actor: from.call.trigger,
    action: "model.fallback",
    requestId: from.call.requestId,
    detail: {
      purpose: from.call.purpose,
      from:
        from.call.model.length <= auditIdentifierMaxLength
          ? from.call.model
          : null,
      to:
        to.call.model.length <= auditIdentifierMaxLength ? to.call.model : null,
      why,
      status:
        failure !== undefined && "status" in failure
          ? (failure.status ?? null)
          : null,
      chat: chatOf(from.call),
      ...workflowRunOf(from.call),
      ...platformOf(from.call),
    },
  });
};

/**
 * Sends `request`, and again to each of the organization's fallback
 * models while the provider refuses it before anything could be billed
 * (`fallbackOf`), each refused request recorded as `attempt`.
 */
const sendFallingBack = async (
  env: Env,
  request: Request,
  limit: Deadline,
  attempt: number
): Promise<Sent> => {
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- one model after another
    const sent = await send(request);
    if (!hasFailed(sent.answer)) {
      // Answered: whatever the call asks next (a second try at its
      // schema) comes after a request that was billed.
      request.billed = request.billed === true || mayHaveBilled(sent);
      return sent;
    }
    const stopped = limit.stopped();
    // oxlint-disable-next-line no-await-in-loop -- one model after another
    const next = await fallbackOf(env, request, sent, stopped);
    if (next === undefined) {
      return sent;
    }
    const failure = failureOf(sent, stopped);
    log.warn("model.failed", failureFields(request.call.model, sent, failure));
    // oxlint-disable-next-line no-await-in-loop -- in order
    await record(env, request, sent, attempt, "failed", failure);
    // oxlint-disable-next-line no-await-in-loop -- in order
    await auditFallback(env, request, next, sent.failure);
    Object.assign(request, next);
  }
};

/** A call's requests: one, or a second when the answer doesn't fit its schema. */
const answerCall = async <Output>(
  env: Env,
  request: Request,
  schema: z.ZodType<Output> | undefined,
  limit: Deadline,
  askAgain = true
): Promise<ModelAnswer<Output>> => {
  const { call } = request;
  const usage = {
    inputTokens: 0,
    outputTokens: 0,
    cacheRead: 0,
    cacheWrite: 0,
  };
  let cost = 0;
  // A call with a schema asks once more when the answer doesn't fit it.
  const attempts = schema === undefined || !askAgain ? 1 : 2;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    // Each attempt follows up on the answer before it.
    // oxlint-disable-next-line no-await-in-loop
    const sent = await sendFallingBack(env, request, limit, attempt);
    const { answer } = sent;
    // What core records of it (`usedBy`): an estimate where the provider
    // sent no count, so the caller sees what its audit event says.
    const used = usedBy(request, sent);
    usage.inputTokens += used.inputTokens;
    usage.outputTokens += used.outputTokens;
    usage.cacheRead += used.cacheReadTokens;
    usage.cacheWrite += used.cacheWriteTokens;
    cost += used.cost;
    request.onUsed?.(used);
    const text = answerText(answer);
    const truncated = answer.stopReason === "length";

    if (hasFailed(answer)) {
      const stopped = limit.stopped();
      const failure = failureOf(sent, stopped);
      log.warn("model.failed", failureFields(call.model, sent, failure));
      // oxlint-disable-next-line no-await-in-loop -- in order
      await record(env, request, sent, attempt, "failed", failure);
      if (sent.stoppedBy !== undefined) {
        // Its caller's own no, said as it was: nothing of the model's.
        throw sent.stoppedBy.error;
      }
      const { code, fault, trouble, retryAfter, unbilled } = failedOf(
        request,
        sent,
        stopped
      );
      if (trouble !== undefined) {
        throw troubleError(request, trouble, retryAfter, unbilled);
      }
      // Turned away by the provider's rate limit, retries and all: it
      // took nothing on, and asking again after the wait may get through.
      // Not one cut off meanwhile, by its deadline or its caller: that is
      // what it failed of then.
      if (code === "model.rate_limited") {
        throw modelErrors.create(code, {
          model: call.model,
          ...(retryAfter === undefined
            ? {}
            : { retryAfterSeconds: retryAfter }),
        });
      }
      // The provider refused the request itself (a 4xx other than its
      // key, credit or rate: a bad request, a prompt too long for the
      // model, its content policy), on any key, or answered with a
      // refusal of its own (`answerFaultOf`: the model declined, or the
      // prompt is past its window), and nothing cut it off: asking the
      // same again gets the same. Retried as a failed call is
      // (`model.failed`), and said in words of its own: the request was
      // refused, so what is asked has to change.
      //
      // Only here, a call that ends with an error: the streamed answers
      // (`agent`) end with a message instead, which names its own code
      // for a decline or a window too small (`model.declined`,
      // `model.context_too_long`) and none for any other refusal, whose
      // readers take a missing code for exactly this (the interview words
      // it "say it another way"; a chat, a failed answer). Speech
      // (`speak`) is Grasp's own voice on its own key, read by its own
      // words. Neither is used by the Brain's work queue, which needs
      // this code to tell an item's refused request from an outage.
      throw modelErrors.create(
        fault === undefined ? code : "model.request_refused"
      );
    }
    if (schema === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await record(
        env,
        request,
        sent,
        attempt,
        truncated ? "truncated" : "answered"
      );
      // SAFETY: without a schema `Output` can't be inferred, so it is its
      // default, `undefined`.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const output = undefined as Output;
      // A fallback puts its route in place of the request's (`sendFallingBack`).
      return {
        text,
        model: request.call.model,
        output,
        truncated,
        usage,
        cost,
      };
    }
    // An answer cut short is judged like any other: JSON that stops short
    // doesn't parse, so the model is asked again.
    const result = parseOutput(text, schema);
    // oxlint-disable-next-line no-await-in-loop -- in order
    await record(
      env,
      request,
      sent,
      attempt,
      result.ok ? "answered" : "invalid_output"
    );
    if (result.ok) {
      return {
        text,
        model: request.call.model,
        output: result.output,
        truncated,
        usage,
        cost,
      };
    }
    request.messages.push(answer, {
      role: "user",
      content: `That answer doesn't fit: ${result.problem}\nAnswer again, with only the JSON.`,
      timestamp: Date.now(),
    });
  }
  throw modelErrors.create("model.invalid_output");
};

const callModel = async <Output>(
  env: Env,
  {
    schema,
    askAgain,
    beforeSend,
    reauthorize,
    onUsed,
    signal,
    providerRetries = true,
    ...fields
  }: CallFields<Output>,
  via: Via = chosenVia
): Promise<ModelAnswer<Output>> => {
  const call = parseCall(callSchema, fields);
  const admitted = await admit(env, call, via);
  const route: Route = {
    ...admitted,
    ...(beforeSend === undefined ? {} : { beforeSend }),
    ...(reauthorize === undefined ? {} : { reauthorize }),
    providerRetries,
  };
  const limit = deadline(call.timeoutMs ?? defaultTimeoutMs, signal);
  try {
    return await answerCall(
      env,
      {
        ...route,
        signal: limit.signal,
        endsAt: limit.endsAt,
        waitsUntil: waitsUntilOf(limit.endsAt),
        system:
          schema === undefined
            ? call.system
            : structuredSystem(call.system, schema),
        messages: toMessages(call, route.endpoint.model),
        onUsed,
        asksOnce: call.input !== undefined,
      },
      schema,
      limit,
      askAgain
    );
  } finally {
    limit.clear();
  }
};

/** A failed answer in our own words, for a request that got none. */
const failedAnswer = (
  model: Model<Api>,
  errorMessage: string,
  stopReason: "error" | "aborted" = "error"
): AssistantMessage => ({
  role: "assistant",
  content: [],
  api: model.api,
  provider: model.provider,
  model: model.id,
  usage: noUsage,
  stopReason,
  errorMessage,
  timestamp: Date.now(),
});

/**
 * `sent`'s answer with its usage as the gateway recorded it (`usedBy`):
 * the provider's counts, with an estimate on top where a request's count
 * fell short of what came of it, priced at list prices with the tiers pi's
 * catalog leaves out, in place of pi's own. So what a chat shows of a
 * reply, answered or failed, is what its `model.call` audit event says it
 * used and cost.
 */
const chargedAnswer = (
  route: Pick<Route, "ref">,
  sent: Sent
): AssistantMessage => {
  const { answer } = sent;
  const used = usedBy(route, sent);
  const usage = countsOf(answer.usage);
  return {
    ...answer,
    usage: {
      ...usage,
      // The estimate goes to the prompt's own tokens, beside the cache's.
      input: usage.input + used.inputTokens - inputTokens(usage),
      output: used.outputTokens,
      totalTokens: used.inputTokens + used.outputTokens,
      cost: { ...usage.cost, total: used.cost },
    },
  };
};

/**
 * The context window of the model pi named `model` answered with, in
 * tokens, from the catalog of the providers the gateway offers; none for
 * a model it doesn't offer (core's own words, `grasp`).
 */
export const contextWindowOf = (model: string): number | undefined =>
  catalogWindowOf(model);

/**
 * What a stream ends with once its provider went silent for too long
 * (`streamIdleMs`), or it ran past the longest a stream may take
 * (`streamCeilingMs`) before any words came.
 */
const streamTimeoutMessage =
  "Your AI provider sent nothing for too long (model.timeout).";

/**
 * What a failed stream its deadline didn't end ends with: cancelled, as
 * its caller cancelled it; else the code of what it failed of where it is
 * known (`modelFailureOf` reads it back): a decline or a window too small
 * (`answerFaultOf`), its provider's rate limit with the wait it asked
 * for, or the provider's trouble; else the status and error type, which
 * name no code (`model.failed`). A window too small is said in words pi's
 * `isContextOverflow` knows, so pi compacts the conversation, where it
 * has something to summarize, and asks once more before the turn fails
 * of it: the provider's own words, which the gateway put in their place
 * before, never let it.
 */
const streamFailureMessage = (
  route: Route,
  sent: Sent,
  failure: Failure
): string => {
  if (failure.stopped !== undefined) {
    return failureMessage(failure);
  }
  const { fault, trouble, retryAfter } = failedOf(route, sent);
  if (fault === "model.declined") {
    return "The model declined to answer (model.declined).";
  }
  if (fault === "model.context_too_long") {
    return "The prompt is too long for the model's context window (model.context_too_long).";
  }
  if (retryAfter !== undefined) {
    return `The model's provider is limiting requests for now (model.rate_limited). Try again in ${retryAfter} seconds.`;
  }
  if (trouble === undefined) {
    return failureMessage(failure);
  }
  if (route.way.credential === "personal") {
    if (trouble === "refused") {
      return "Your provider refused your personal key (model.personal_key_failed).";
    }
    if (sent.failure?.kind === "quota") {
      return "Your personal AI account is out of credit (model.personal_out_of_credit).";
    }
  }
  return trouble === "limiting" && sent.failure?.kind === "quota"
    ? outOfCreditEnd
    : troubleMessages[trouble];
};

/**
 * `answer`, cut off at the stream's ceiling, as an answer the model's
 * limit ended. Keep the words and completed thinking, never a partial
 * tool call. Some adapters (Mistral) finish thinking without a signature.
 * None when no words came.
 */
const cutAnswer = (
  answer: AssistantMessage,
  finishedThinking: ReadonlySet<number>
): AssistantMessage | undefined => {
  const content = answer.content.filter(
    (block, index) =>
      (block.type === "text" && block.text !== "") ||
      (block.type === "thinking" &&
        (block.redacted === true ||
          Boolean(block.thinkingSignature) ||
          finishedThinking.has(index)))
  );
  if (!content.some((block) => block.type === "text")) {
    return undefined;
  }
  const { errorMessage: _failed, ...kept } = answer;
  return { ...kept, content, stopReason: "length" };
};

/**
 * A streamed request that failed, as sent. One whose answer had begun and
 * then went `silent` for as long as a stream may (`streamIdleMs`) shows
 * its provider down, whatever came before: only an answer that was still
 * coming is too slow (`tooSlow`).
 */
const failedStream = (
  answer: AssistantMessage,
  response: GatewayResponse,
  silent: boolean
): Sent => ({
  ...response,
  answer,
  ...(silent && response.answering !== undefined
    ? { failure: { kind: "provider_down", status: undefined } }
    : {}),
});

/**
 * Streams one admitted request to `out`, event by event, and records it
 * before its last event: the loop sees an answer only once its audit event
 * is stored (`record`; its usage follows in the background). A failure
 * reaches the loop in our own words.
 */
const relayEvents = async (
  env: Env,
  route: Route,
  { events, response }: Awaited<ReturnType<typeof open>>,
  out: AssistantMessageEventStream,
  limit: IdleDeadline
): Promise<Route | undefined> => {
  // The answer as far as it came, as the adapter's last event had it.
  let partial: AssistantMessage | undefined;
  const finishedThinking = new Set<number>();
  for await (const event of events) {
    if (event.type === "thinking_end") {
      finishedThinking.add(event.contentIndex);
    }
    if (event.type === "error") {
      if (response.dispatchRefusal !== undefined) {
        const error = await dispatchError(route, response.dispatchRefusal);
        out.push({
          type: "error",
          reason: "error",
          error: failedAnswer(
            route.endpoint.model,
            `The model call was refused (${modelErrors.codeOf(error)}).`
          ),
        });
        return undefined;
      }
      const stopped = limit.stopped();
      const silent = limit.silent();
      const sent = failedStream(event.error, response, silent);
      // Still streaming when the ceiling came: cut off at a limit, as a
      // provider's own cap ends an answer, with its words kept.
      const cut =
        stopped === "timeout" && !silent
          ? cutAnswer(chargedAnswer(route, sent), finishedThinking)
          : undefined;
      if (cut !== undefined) {
        await record(env, route, sent, 1, "truncated");
        out.push({ type: "done", reason: "length", message: cut });
        return undefined;
      }
      const failure = failureOf(sent, stopped);
      log.warn("model.failed", failureFields(route.call.model, sent, failure));
      await record(
        env,
        route,
        sent,
        1,
        stopped === "cancelled" ? "cancelled" : "failed",
        failure
      );
      // Refused before anything streamed: the loop never saw it, so it
      // may go to the organization's next model.
      const next =
        partial === undefined
          ? await fallbackOf(env, route, response, stopped)
          : undefined;
      if (next !== undefined) {
        await auditFallback(env, route, next, response.failure);
        route.onWait?.({ kind: "fallback", model: next.call.model });
        return next;
      }
      const charged = chargedAnswer(route, sent);
      if (stopped === "timeout") {
        // A failure, never a stop someone asked for: pi ended it as
        // aborted, as its signal was.
        out.push({
          type: "error",
          reason: "error",
          error: {
            ...charged,
            stopReason: "error",
            errorMessage: streamTimeoutMessage,
          },
        });
        return undefined;
      }
      out.push({
        ...event,
        error: {
          ...charged,
          errorMessage: streamFailureMessage(route, sent, failure),
        },
      });
      return undefined;
    }
    if (event.type === "done") {
      const sent: Sent = { answer: event.message, ...response };
      await record(
        env,
        route,
        sent,
        1,
        event.reason === "length" ? "truncated" : "answered"
      );
      out.push({ ...event, message: chargedAnswer(route, sent) });
      return undefined;
    }
    ({ partial } = event);
    out.push(event);
  }
  // The adapter ended without a last event: a failure, recorded as one,
  // with what came of the answer, and was streamed on, so it is counted
  // (`usedBy`).
  const answer: AssistantMessage = {
    ...failedAnswer(route.endpoint.model, "The model call failed."),
    content: partial?.content ?? [],
    usage: partial?.usage ?? noUsage,
  };
  const sent: Sent = { answer, ...response };
  await record(env, route, sent, 1, "failed");
  out.push({
    type: "error",
    reason: "error",
    error: chargedAnswer(route, sent),
  });
  return undefined;
};

/** {@link streamCeilingMs}, or less where the env says (tests). */
const streamCeilingMsOf = (
  env: Pick<Env, "MODEL_STREAM_CEILING_MS">
): number => {
  const set = Number(env.MODEL_STREAM_CEILING_MS);
  return Number.isInteger(set) && set > 0 && set < streamCeilingMs
    ? set
    : streamCeilingMs;
};

/** {@link streamIdleMs}, or less where the env says (tests). */
const streamIdleMsOf = (env: Pick<Env, "MODEL_STREAM_IDLE_MS">): number => {
  const set = Number(env.MODEL_STREAM_IDLE_MS);
  return Number.isInteger(set) && set > 0 && set < streamIdleMs
    ? set
    : streamIdleMs;
};

/**
 * One request of an agent loop: admitted by the deployment's rules as they
 * stand now (a refusal is audited, and reaches the loop in our words),
 * then sent and streamed to `out`, until its provider goes silent for too
 * long (`streamIdleMs`), never for how long it streams, up to
 * `streamCeilingMs`. `onWait` is told what it waits on meanwhile.
 */
const relay = async (
  env: Env,
  session: Session,
  model: Model<Api>,
  context: TranscriptContext,
  out: AssistantMessageEventStream,
  caller: AbortSignal | undefined,
  cache: RequestCache,
  via: Via,
  onWait: Route["onWait"]
): Promise<void> => {
  if (caller?.aborted === true) {
    // Cancelled before it was sent: nothing to record.
    out.push({
      type: "error",
      reason: "aborted",
      error: failedAnswer(model, "The model call was cancelled.", "aborted"),
    });
    return;
  }
  let route: Route | undefined;
  try {
    route = {
      ...(await admit(env, session, via)),
      ...(onWait === undefined ? {} : { onWait }),
    };
  } catch (error) {
    const code = modelErrors.codeOf(error) ?? permissionErrors.codeOf(error);
    if (code === undefined) {
      throw error;
    }
    out.push({
      type: "error",
      reason: "error",
      error: failedAnswer(model, `The model call was refused (${code}).`),
    });
    return;
  }
  const limit = idleDeadline(
    streamIdleMsOf(env),
    streamCeilingMsOf(env),
    caller
  );
  const waitsUntil = waitsUntilOf(limit.endsAt);
  try {
    let current: Route | undefined = route;
    while (current !== undefined) {
      // One model after another, as the call falls back.
      // oxlint-disable-next-line no-await-in-loop
      current = await relayEvents(
        env,
        current,
        // oxlint-disable-next-line no-await-in-loop
        await open(current, context, {
          signal: limit.signal,
          endsAt: limit.endsAt,
          waitsUntil,
          onBytes: limit.touch,
          cache,
          loop: true,
          asksOnce: false,
        }),
        out,
        limit
      );
    }
  } finally {
    limit.clear();
    // Whatever it waited on is over with the request.
    onWait?.(null);
  }
};

/**
 * {@link relay}, but never failing: if the request can't be recorded, say,
 * the loop gets a failure instead of waiting for an answer forever.
 */
const relayOrFail = async (
  env: Env,
  session: Session,
  model: Model<Api>,
  context: TranscriptContext,
  out: AssistantMessageEventStream,
  caller: AbortSignal | undefined,
  cache: RequestCache,
  via: Via,
  onWait: Route["onWait"]
): Promise<void> => {
  try {
    await relay(env, session, model, context, out, caller, cache, via, onWait);
  } catch (error) {
    log.error("model.stream_failed", errorFields(error));
    // Ignored if the loop already has the request's last event.
    out.push({
      type: "error",
      reason: "error",
      error: failedAnswer(model, "The model call failed."),
    });
  }
};

// Speech and listening: Grasp's own voice features, which Grasp pays for
// (src/platform-ai.ts). A speech model says a line, and a
// transcription model writes down what someone says (voice-models.ts),
// each fixed in code at its provider's EU host. They go through the gateway
// like any model call, as what is said and heard is interview content:
// the rules judge it, and once it ended, what it used is recorded at its
// price per character or per second, with its audit event, never anything
// said or heard (model-usage.ts). They go to the provider's own
// API through connect, with Grasp's own key for it, which connect holds
// (`platformSecret` in @grasp-os/shared/ai-providers): core holds no key,
// and a provider Grasp has no key for is refused (`model.not_allowed`,
// because `platform`), never served by another.

/** A voice's ID as Mistral names one: letters, digits, `_` and `-`, such as `voice_485`. */
const voiceIdPattern = /^[A-Za-z0-9_-]{1,64}$/u;

/** An ISO 639-1 language code. */
const languagePattern = /^[a-z]{2}$/u;

const speechSchema = z.strictObject({
  model: modelNameSchema,
  timeoutMs: timeoutMsSchema,
  purpose: sessionShape.purpose,
  trigger: sessionShape.trigger,
  provenance: sessionShape.provenance,
  work: sessionShape.work,
  requestId: sessionShape.requestId,
  /**
   * The line to say: at most `maxSpeechChars`, with the direction its
   * caller may lead it with, which bounds what it costs.
   */
  text: z
    .string()
    .trim()
    .min(1)
    .max(maxSpeechChars + maxDirectionChars),
  voice: z.string().regex(voiceIdPattern),
  language: z.string().regex(languagePattern),
});
type SpeechSession = z.output<typeof speechSchema>;

/** One line for a speech model to say. */
export type SpeechCall = z.input<typeof speechSchema> & {
  /** Where the call works: required, so no caller can leave it out. */
  work: NonNullable<z.input<typeof speechSchema>["work"]>;
};

/** How long a line may take to say when the call doesn't say, retry included. */
const speechTimeoutMs = 60_000;

/**
 * Retries for a line the provider refused for a moment (429 or 5xx): it
 * says so many lines at a time and turns the rest away, which is over in
 * a moment.
 */
const speechRetries = 1;

/** The wait before a line turned away is asked for again. */
const speechRetryMs = 500;

/** The audio asked of ElevenLabs: MP3 at 44.1 kHz, 128 kbit/s, its default. */
const elevenLabsFormat = {
  query: "mp3_44100_128",
  mime: "audio/mpeg",
} as const;

/**
 * Steadier than ElevenLabs's default: a voice says many separate lines,
 * so one line should sound like the next more than it should surprise.
 */
const elevenLabsVoiceSettings = { stability: 0.7, similarity_boost: 0.8 };

/** The same seed for every line ElevenLabs says, so the same words sound the same. */
const elevenLabsSeed = 7;

/** ElevenLabs's answer: the audio, and when each character is said. */
const elevenLabsSpokenSchema = z.object({
  audio_base64: z.string().min(1),
  alignment: z.object({
    characters: z.array(z.string()),
    character_start_times_seconds: z.array(z.number().nonnegative()),
    character_end_times_seconds: z.array(z.number().nonnegative()),
  }),
});

/**
 * A line's provider request: ElevenLabs's, which tells when each
 * character is said, with the line's language, and kept by neither side
 * (`enable_logging=false`).
 */
const speechRequestOf = (
  call: SpeechSession,
  ref: VoiceRef
): { path: string; body: string } => {
  const query = new URLSearchParams({
    enable_logging: "false",
    output_format: elevenLabsFormat.query,
  });
  return {
    path: `/v1/text-to-speech/${call.voice}/with-timestamps?${query.toString()}`,
    body: JSON.stringify({
      text: call.text,
      model_id: ref.id,
      language_code: call.language,
      seed: elevenLabsSeed,
      voice_settings: elevenLabsVoiceSettings,
    }),
  };
};

/** Base64 as bytes; `undefined` for text that isn't base64. */
const bytesOf = (base64: string): Uint8Array | undefined => {
  try {
    return Uint8Array.from(atob(base64), (char) => char.codePointAt(0) ?? 0);
  } catch {
    return undefined;
  }
};

/** What the audit log records of one line, however it ended. */
interface SpeechRecord {
  /** Characters said; 0 when the provider said nothing. */
  characters: number;
  /** Where its route went (`platformRouteOf`). */
  region: Way["region"];
  cost: number;
  logId: string | undefined;
  outcome: Outcome;
  status: number | undefined;
  errorType: string | undefined;
}

/** The way a platform voice feature goes, as its audit event and usage record it. */
const platformWay = (
  provider: ConnectTarget["provider"],
  platform: PlatformRoute,
  feature: PlatformAiFeature
): Way => ({
  transport: "connect",
  provider,
  region: platform.region,
  credential: "platform",
  feature,
});

/** A line's audit entry: a `model.call`, as any model call's. */
const speechEntry = (
  call: SpeechSession,
  ref: VoiceRef,
  recorded: SpeechRecord
): AuditEntry => {
  const { logId } = recorded;
  return keepingProvenance(call.provenance, (provenance, dropped) => ({
    actor: call.trigger,
    action: "model.call",
    requestId: call.requestId,
    provenance,
    // A speech model counts characters, not tokens (`characters`).
    model: {
      provider: ref.provider,
      model: ref.id,
      inputTokens: 0,
      outputTokens: 0,
    },
    cost: { amount: recorded.cost, currency: "USD" },
    detail: {
      purpose: call.purpose,
      outcome: recorded.outcome,
      attempt: 1,
      status: recorded.status ?? null,
      errorType: recorded.errorType ?? null,
      characters: recorded.characters,
      voice: call.voice,
      language: call.language,
      transport: "connect",
      region: recorded.region,
      credential: "platform",
      gatewayLogId:
        logId !== undefined && logId.length <= auditIdentifierMaxLength
          ? logId
          : null,
      provenanceDropped: dropped,
      chat: chatOf(call),
      ...workflowRunOf(call),
    },
  }));
};

/** The most a line can add to its audit event (`largestRecord`). */
const largestSpeech: SpeechRecord = {
  characters: maxSpeechChars + maxDirectionChars,
  region: "custom",
  cost: Number.MAX_VALUE,
  logId: "x".repeat(auditIdentifierMaxLength),
  outcome: "invalid_output",
  status: 599,
  errorType: "x".repeat(64),
};

/** A line's way to the speech model, through connect. */
interface SpeechRoute {
  env: Env;
  call: SpeechSession;
  ref: VoiceRef;
  way: Way;
  /** Sends the line once, as provider request `id`. */
  send: (id: string, limit: Deadline) => Promise<Response>;
  /** What the line's text is charged as (`charactersOf`). */
  characters: number;
  /** Where its requests go on Grasp's own key (`platformRouteOf`). */
  platform: PlatformRoute;
}

/**
 * Where a platform voice feature goes: Grasp's own key for `provider`,
 * through connect; refused, and audited, when Grasp has no key for it.
 */
const platformTarget = async (
  env: Env,
  call: Session,
  provider: ConnectTarget["provider"]
): Promise<ConnectTarget & { platform: PlatformRoute }> => {
  const target = platformTargetOf(env, await routesOrFailed(env), provider);
  if (target === "model.not_allowed") {
    return await refuse(env, call, { code: target, because: "platform" });
  }
  if (target === "model.unconfigured") {
    throw modelErrors.create(target);
  }
  return target;
};

/**
 * Checks a line against the deployment's rules, as `admit` does a text
 * model's call, before anything is sent: a model that isn't a speech
 * model of the gateway's, one the rules don't let it use, or one whose
 * provider Grasp has no key for is refused, and audited.
 */
const admitSpeech = async (
  env: Env,
  call: SpeechSession
): Promise<SpeechRoute> => {
  const ref = parseVoiceRef(call.model);
  if (ref === undefined) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  try {
    createAuditEvent(speechEntry(call, ref, largestSpeech), "core");
  } catch {
    // Never expected, as for a text model's call (`admit`).
    throw modelErrors.create("model.invalid_call");
  }
  const target = await platformTarget(env, call, ref.provider);
  const verdict = await judgeCall(env, call);
  if (!verdict.ok) {
    return await refuse(env, call, verdict);
  }
  const { path, body } = speechRequestOf(call, ref);
  return {
    env,
    call,
    ref,
    way: platformWay(ref.provider, target.platform, "speech"),
    send: async (id, limit) =>
      await connectRequest(
        env,
        target,
        path,
        {
          headers: {
            "content-type": "application/json",
            accept: "application/json",
          },
          body,
        },
        { providerRequest: id, endsAt: limit.endsAt, signal: limit.signal }
      ),
    characters: charactersOf(call.text),
    platform: target.platform,
  };
};

/** What one line's provider requests came to. */
interface SpeechSent {
  /** The provider's last response, if one came. */
  answered: Response | undefined;
  /** The ID of the request the provider answered, once one did. */
  answering: string | undefined;
}

/**
 * Sends one provider request for a line: `again` when the provider
 * refused it for a moment (429 or 5xx), which may be asked once more;
 * `done` once it ended any other way.
 */
const sendSpeechOnce = async (
  route: SpeechRoute,
  limit: Deadline,
  sent: SpeechSent
): Promise<"again" | "done"> => {
  if (limit.signal.aborted) {
    return "done";
  }
  const id = crypto.randomUUID();
  let answered: Response | undefined;
  try {
    answered = await route.send(id, limit);
  } catch {
    return "done";
  }
  sent.answered = answered;
  if (answered.ok) {
    sent.answering = id;
    return "done";
  }
  return answered.status === 429 || answered.status >= 500 ? "again" : "done";
};

/**
 * Sends a line, and once more when the provider refused it for a moment,
 * as the model gateway does a text model's request. One that didn't
 * connect is not sent again: it may have been said, and billed.
 */
const sendSpeech = async (
  route: SpeechRoute,
  limit: Deadline
): Promise<SpeechSent> => {
  const sent: SpeechSent = { answered: undefined, answering: undefined };
  for (let request = 0; request <= speechRetries; request += 1) {
    if (request > 0) {
      // oxlint-disable-next-line no-await-in-loop -- one request at a time
      await sent.answered?.body?.cancel();
      // Only the last request's response says how the line ended.
      sent.answered = undefined;
      // oxlint-disable-next-line no-await-in-loop -- one request at a time
      await pause(speechRetryMs, limit.signal);
    }
    // oxlint-disable-next-line no-await-in-loop -- one request at a time
    const ended = await sendSpeechOnce(route, limit, sent);
    if (ended === "done") {
      break;
    }
  }
  return sent;
};

/**
 * What a line's answer holds, read; `undefined` when it isn't a line. Its
 * words are timed as ElevenLabs aligned them.
 */
const readSpeech = async (answered: Response): Promise<Speech | undefined> => {
  const answer: unknown = await answered.json().catch(() => null);
  const aligned = elevenLabsSpokenSchema.safeParse(answer);
  if (!aligned.success) {
    return undefined;
  }
  const audio = bytesOf(aligned.data.audio_base64);
  const words = alignedWordsOf(aligned.data.alignment);
  return audio === undefined || words === undefined
    ? undefined
    : { audio, mime: elevenLabsFormat.mime, words };
};

/** The line the provider answered with, read; none when it said nothing. */
const heardSpeech = async ({
  answered,
  answering,
}: SpeechSent): Promise<Speech | undefined> => {
  if (answered === undefined || answering === undefined) {
    return undefined;
  }
  try {
    return await readSpeech(answered);
  } catch {
    // Cut off while its answer came in: said and billed all the same.
    return undefined;
  }
};

/** How a line ended, as the audit log records it. */
const speechOutcome = (
  speech: Speech | undefined,
  said: boolean,
  stopped: Stopped | undefined
): Outcome => {
  if (speech !== undefined) {
    return "answered";
  }
  if (stopped === "cancelled") {
    return "cancelled";
  }
  // Said, but not as a line can be read.
  return said && stopped === undefined ? "invalid_output" : "failed";
};

/**
 * Records a line, however it ended, after it (model-usage.ts): its audit
 * event, and once the provider said it, its characters, which it bills
 * whether its answer could be read or not.
 */
const recordSpeech = async (
  route: SpeechRoute,
  sent: SpeechSent,
  { outcome, stopped }: { outcome: Outcome; stopped: Stopped | undefined }
): Promise<void> => {
  const { env, call, ref, way } = route;
  const { answering } = sent;
  const status = sent.answered?.status;
  const refusal =
    sent.answered !== undefined && !sent.answered.ok
      ? refusalOf(await sent.answered.text().catch(() => ""))
      : undefined;
  const errorType = stopped ?? refusal?.type;
  if (outcome !== "answered") {
    log.warn("model.failed", {
      model: call.model,
      status,
      errorType,
      providerErrorCode: refusal?.code,
    });
  }
  const characters = answering === undefined ? 0 : route.characters;
  const cost = speechCostOf(ref, characters);
  await recordResponse(env, {
    entry: speechEntry(call, ref, {
      characters,
      region: route.platform.region,
      cost,
      logId: providerLogIdOf(sent.answered?.headers),
      outcome,
      status,
      errorType,
    }),
    at: Date.now(),
    spend: call,
    ...(answering === undefined
      ? {}
      : {
          // A speech model's input is the characters it says.
          usage: {
            id: answering,
            model: call.model,
            purpose: call.purpose,
            credential: way.credential,
            feature: "speech",
            inputTokens: characters,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cost,
            estimated: false,
          },
          health: { provider: way.provider, credential: way.credential },
        }),
  });
};

// Listening: a transcription model writes down what someone says
// (voice-models.ts), live over the provider's realtime socket
// (transcription.ts), or from a recording (onboarding/hear.ts). The rules
// judge it before anything is sent, and the audit log records it once it
// ended, with the seconds heard and what they cost (model-usage.ts), never
// anything heard. The caller reaches the provider only through what its
// admission hands it (`Listening.send`, `Listening.socket`), each through
// connect with Grasp's key, and is held to the seconds admitted. The
// provider's own limit on sockets at once, the relay's per link, and the
// router's per address bound how many are open.

/** The most seconds one listening may hear: above any socket's or recording's. */
const maxListeningSeconds = 60 * 60;

/** The longest one listening may stay open. */
const maxListeningOpenMs = 60 * 60 * 1000;

const listeningSchema = z.strictObject({
  model: modelNameSchema,
  purpose: sessionShape.purpose,
  trigger: sessionShape.trigger,
  provenance: sessionShape.provenance,
  work: sessionShape.work,
  requestId: sessionShape.requestId,
  /** The most seconds of audio it may hear: what the caller holds the upstream to. */
  seconds: z.int().positive().max(maxListeningSeconds),
  /** How long it may stay open, in ms. */
  openMs: z.int().positive().max(maxListeningOpenMs),
});
type ListeningSession = z.output<typeof listeningSchema>;

/** A transcription model asked to listen. */
export type ListeningCall = z.input<typeof listeningSchema> & {
  /** Where the call works: required, so no caller can leave it out. */
  work: NonNullable<z.input<typeof listeningSchema>["work"]>;
};

/** How a listening ended, as the audit log records it. */
export type ListeningOutcome = "answered" | "failed" | "cancelled";

/** A listening the gateway admitted: the way to the provider, and how it is recorded. */
export interface Listening {
  /** The model as its provider's API names it, such as `gpt-4o-transcribe`. */
  modelId: string;
  /**
   * Sends one request of it to `path` at the provider (a recording to
   * write down), through connect with Grasp's key, until it may no longer
   * be open. Throws when no answer came.
   */
  send: (
    path: string,
    init: { headers: Record<string, string>; body: BodyInit },
    signal?: AbortSignal
  ) => Promise<Response>;
  /**
   * Opens its realtime socket to `pathAndQuery` at the provider, through
   * connect, which relays it with Grasp's key until it may no longer be
   * open. Throws when it won't open.
   */
  socket: (pathAndQuery: string, signal?: AbortSignal) => Promise<WebSocket>;
  /** The seconds admitted: the most it may hear. */
  seconds: number;
  /**
   * Records the seconds it heard (whole seconds, rounded up, and never
   * more than admitted), and audits it as a model call. Once: a second
   * call does nothing. Never throws.
   */
  heard: (seconds: number, outcome: ListeningOutcome) => Promise<void>;
}

/** What the audit log records of one listening, however it ended. */
interface HeardRecord {
  /** Seconds heard. */
  seconds: number;
  /** Where its route went (`platformRouteOf`). */
  region: Way["region"];
  cost: number;
  outcome: Outcome;
}

/** A listening's audit entry: a `model.call`, as any model call's. */
const listeningEntry = (
  call: ListeningSession,
  ref: HearingRef,
  recorded: HeardRecord
): AuditEntry =>
  keepingProvenance(call.provenance, (provenance, dropped) => ({
    actor: call.trigger,
    action: "model.call",
    requestId: call.requestId,
    provenance,
    // A transcription model counts seconds heard, not tokens (`seconds`).
    model: {
      provider: ref.provider,
      model: ref.id,
      inputTokens: 0,
      outputTokens: 0,
    },
    cost: { amount: recorded.cost, currency: "USD" },
    detail: {
      purpose: call.purpose,
      outcome: recorded.outcome,
      attempt: 1,
      seconds: recorded.seconds,
      transport: "connect",
      region: recorded.region,
      credential: "platform",
      provenanceDropped: dropped,
      chat: chatOf(call),
      ...workflowRunOf(call),
      ...platformOf(call),
    },
  }));

/** The most a listening can add to its audit event (`largestRecord`). */
const largestHeard: HeardRecord = {
  seconds: maxListeningSeconds,
  region: "custom",
  cost: Number.MAX_VALUE,
  outcome: "invalid_output",
};

/** The seconds a listening is recorded as: whole, rounded up, at most `most`. */
const chargedSeconds = (heard: number, most: number): number =>
  Number.isFinite(heard) ? Math.min(most, Math.ceil(Math.max(0, heard))) : most;

/**
 * Checks a listening against the deployment's rules, as `admitSpeech`
 * does a line, before anything is sent. A model that isn't a
 * transcription model of the gateway's (a speech model, or a text model),
 * one the rules don't let it use, or one whose provider Grasp has no key
 * for refuses it, audited as a refused model call.
 */
const listenThrough = async (
  env: Env,
  fields: ListeningCall
): Promise<Listening> => {
  const call = parseCall(listeningSchema, fields);
  const ref = parseHearingRef(call.model);
  if (ref === undefined) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  try {
    createAuditEvent(listeningEntry(call, ref, largestHeard), "core");
  } catch {
    // Never expected, as for a text model's call (`admit`).
    throw modelErrors.create("model.invalid_call");
  }
  const target = await platformTarget(env, call, ref.provider);
  const verdict = await judgeCall(env, call);
  if (!verdict.ok) {
    return await refuse(env, call, verdict);
  }
  const way = platformWay(ref.provider, target.platform, "transcription");
  // One provider request a listening, whatever its length.
  const id = crypto.randomUUID();
  const endsAt = Date.now() + call.openMs;
  const sentBy = (stop: AbortSignal | undefined) => ({
    providerRequest: id,
    endsAt,
    ...(stop === undefined ? {} : { signal: stop }),
  });
  let ended = false;
  return {
    modelId: ref.id,
    send: async (path, init, stop) =>
      await connectRequest(env, target, path, init, sentBy(stop)),
    socket: async (pathAndQuery, stop) =>
      await connectSocket(env, target, pathAndQuery, sentBy(stop)),
    seconds: call.seconds,
    heard: async (heard, outcome) => {
      if (ended) {
        return;
      }
      ended = true;
      const seconds = chargedSeconds(heard, call.seconds);
      const cost = hearingCostOf(ref, seconds);
      // Once the listening ended: no answer waits on it.
      await recordResponse(
        env,
        {
          entry: listeningEntry(call, ref, {
            seconds,
            region: target.platform.region,
            cost,
            outcome,
          }),
          at: Date.now(),
          spend: call,
          // A transcription model's input is the seconds it hears.
          usage: {
            id,
            model: call.model,
            purpose: call.purpose,
            credential: way.credential,
            feature: "transcription",
            inputTokens: seconds,
            outputTokens: 0,
            cacheReadTokens: 0,
            cacheWriteTokens: 0,
            cost,
            estimated: false,
          },
          ...(outcome === "answered"
            ? { health: { provider: way.provider, credential: way.credential } }
            : {}),
        },
        { awaited: true }
      );
    },
  };
};

/**
 * Whether `model` could be asked to listen here: a transcription model of
 * the gateway's, whose provider Grasp has a key and a host for. What
 * `listenThrough` refuses as not allowed or unconfigured, asked without a
 * call: nothing is sent, charged or audited. The rules judge a call by
 * where it works, which this has none of.
 */
const canListen = async (env: Env, model: string): Promise<boolean> => {
  const ref = parseHearingRef(model);
  if (ref === undefined) {
    return false;
  }
  const routes = await routesOrFailed(env);
  return typeof platformTargetOf(env, routes, ref.provider) !== "string";
};

// A conversation with one of Grasp's own voice agents (ElevenLabs's
// agents: listening, the model and the voice in one live conversation,
// which the browser joins itself with a token): admitted, judged and
// refused like a listening; once its token is asked, recorded as one model
// call, with what the conversation is expected to last and cost,
// estimated, as its length is known only to ElevenLabs. Its audio never
// passes core or connect; what core sends is the agent's ID, never
// anything said.

/** The longest a conversation's cost is estimated at. */
const maxConversationSeconds = 60 * 60;

/** How long asking for a conversation's token may take. */
const agentTokenRequestMs = 20_000;

const conversingSchema = z.strictObject({
  /** `<provider>/<agent's ID>`: one of Grasp's own agents (`parseAgentRef`). */
  model: modelNameSchema,
  purpose: sessionShape.purpose,
  trigger: sessionShape.trigger,
  provenance: sessionShape.provenance,
  work: sessionShape.work,
  requestId: sessionShape.requestId,
  /** How long the conversation is expected to last: what its cost is estimated at. */
  seconds: z.int().positive().max(maxConversationSeconds),
  /**
   * Without sound, typed: held over a WebSocket, so the provider is asked
   * for a signed address to join it with (`agentSignedUrls`), not a token.
   */
  textOnly: z.boolean().default(false),
});
type ConversingSession = z.output<typeof conversingSchema>;

/** A conversation with a voice agent asked to open. */
export type ConversingCall = z.input<typeof conversingSchema> & {
  /** Where the call works: required, so no caller can leave it out. */
  work: NonNullable<z.input<typeof conversingSchema>["work"]>;
};

/** What the audit log records of one conversation as it opened. */
interface ConversedRecord {
  /** The seconds its cost is estimated at. */
  seconds: number;
  region: Way["region"];
  cost: number;
  outcome: Outcome;
  status: number | undefined;
}

/** A conversation's audit entry: a `model.call`, as any model call's. */
const conversingEntry = (
  call: ConversingSession,
  ref: AgentRef,
  recorded: ConversedRecord
): AuditEntry =>
  keepingProvenance(call.provenance, (provenance, dropped) => ({
    actor: call.trigger,
    action: "model.call",
    requestId: call.requestId,
    provenance,
    // A conversation is billed by the minute, not by tokens (`seconds`),
    // and named by its agent, which holds its models.
    model: {
      provider: ref.provider,
      model: ref.id,
      inputTokens: 0,
      outputTokens: 0,
    },
    cost: { amount: recorded.cost, currency: "USD" },
    detail: {
      purpose: call.purpose,
      outcome: recorded.outcome,
      attempt: 1,
      status: recorded.status ?? null,
      seconds: recorded.seconds,
      transport: "connect",
      region: recorded.region,
      credential: "platform",
      provenanceDropped: dropped,
      chat: chatOf(call),
      ...workflowRunOf(call),
      ...platformOf(call),
    },
  }));

/** The most a conversation can add to its audit event (`largestRecord`). */
const largestConversed: ConversedRecord = {
  seconds: maxConversationSeconds,
  region: "custom",
  cost: Number.MAX_VALUE,
  outcome: "invalid_output",
  status: 599,
};

/** How long the voice an agent was read with stands before it is read again, in ms. */
const agentVoiceMs = 10 * 60_000;
/** The voice each agent was read with, and when, in this isolate. */
const agentVoices = new Map<string, { voice: string; at: number }>();
/**
 * How long reading an agent's voice may take, in ms: a line waits on it
 * before it is said, so a slow read gives up soon and the line is said in
 * the voice kept before, or the one fixed in code.
 */
const agentVoiceReadMs = 3000;

const agentSetupSchema = z.object({
  conversation_config: z.object({
    tts: z.object({ voice_id: z.string().regex(voiceIdPattern) }),
  }),
});

/**
 * The voice one of Grasp's own agents speaks with, as its dashboard sets
 * it: read from the agent through connect with Grasp's key (no model is
 * called, nothing is said), and kept a few minutes. A read that takes
 * longer than `agentVoiceReadMs` gives up. Undefined when it can't be
 * read; the caller keeps the voice fixed in code.
 */
const agentVoice = async (
  env: Env,
  model: string
): Promise<string | undefined> => {
  const ref = parseAgentRef(model);
  if (ref === undefined) {
    return undefined;
  }
  const path = `/v1/convai/agents/${ref.id}`;
  const kept = agentVoices.get(model);
  if (kept !== undefined && Date.now() - kept.at < agentVoiceMs) {
    return kept.voice;
  }
  const target = platformTargetOf(env, await routesOrFailed(env), ref.provider);
  if (typeof target === "string" || !agentConfigPath.test(path)) {
    return kept?.voice;
  }
  try {
    const answered = await connectRequest(
      env,
      target,
      path,
      { method: "GET", headers: { accept: "application/json" } },
      {
        providerRequest: crypto.randomUUID(),
        endsAt: Date.now() + agentVoiceReadMs,
        signal: AbortSignal.timeout(agentVoiceReadMs),
      }
    );
    const setup = agentSetupSchema.safeParse(
      answered.ok ? await answered.json() : null
    );
    if (!setup.success) {
      log.warn("model.agent_voice_unread", { status: answered.status });
      return kept?.voice;
    }
    const voice = setup.data.conversation_config.tts.voice_id;
    agentVoices.set(model, { voice, at: Date.now() });
    return voice;
  } catch (error) {
    log.warn("model.agent_voice_unread", errorFields(error));
    return kept?.voice;
  }
};

/** What core reads of a conversation that ended (`agentConversation`): nothing it said. */
const agentConversationSchema = z.object({
  conversation_id: z.string(),
  agent_id: z.string(),
  status: z.string(),
  metadata: z.object({ call_duration_secs: z.number().min(0) }),
});

/** How a conversation with one of Grasp's own voice agents stands, as its provider says. */
export interface AgentConversation {
  /** `initiated`, `in-progress`, `processing`, `done` or `failed`, as ElevenLabs names them. */
  status: string;
  /** How long it ran, in seconds. */
  seconds: number;
}

/**
 * How one conversation with one of Grasp's own voice agents stands, read
 * from its provider through connect with Grasp's key, by the ID it was
 * opened with: no model is called and nothing is said. What the provider
 * answers holds the conversation's transcript too; only whose agent held
 * it, whether it is over and how long it ran are read, and nothing of it
 * is kept or logged. `missing` when the provider knows no such
 * conversation (one never joined); undefined when it can't be read.
 */
const agentConversation = async (
  env: Env,
  model: string,
  conversation: string
): Promise<AgentConversation | "missing" | undefined> => {
  const ref = parseAgentRef(model);
  const path = `/v1/convai/conversations/${conversation}`;
  if (ref === undefined || !agentConversationPath.test(path)) {
    return undefined;
  }
  const target = platformTargetOf(env, await routesOrFailed(env), ref.provider);
  if (typeof target === "string") {
    return undefined;
  }
  try {
    const answered = await connectRequest(
      env,
      target,
      path,
      { method: "GET", headers: { accept: "application/json" } },
      {
        providerRequest: crypto.randomUUID(),
        endsAt: Date.now() + agentTokenRequestMs,
      }
    );
    if (answered.status === 404) {
      await answered.body?.cancel();
      return "missing";
    }
    const read = agentConversationSchema.safeParse(
      answered.ok ? await answered.json() : null
    );
    if (!answered.ok) {
      await answered.body?.cancel();
    }
    // A reply about another call or agent cannot free this call's slot
    // or give back any of its listening.
    if (
      !read.success ||
      read.data.conversation_id !== conversation ||
      read.data.agent_id !== ref.id
    ) {
      log.warn("model.agent_conversation_unread", { status: answered.status });
      return undefined;
    }
    return {
      status: read.data.status,
      seconds: read.data.metadata.call_duration_secs,
    };
  } catch (error) {
    log.warn("model.agent_conversation_unread", errorFields(error));
    return undefined;
  }
};

/**
 * Where a conversation with `ref` is asked at its provider, and with what
 * query: a token, or for a typed one (`textOnly`) a signed address, which
 * comes with its conversation's ID, as a token does by itself: what the
 * conversation is read by once it ended (`agentConversation`). None when
 * the provider has no agents.
 */
const conversationAsked = (
  ref: AgentRef,
  { textOnly }: Pick<ConversingSession, "textOnly">
): { tokens: string; query: string } | undefined => {
  const spec = aiProviders[ref.provider];
  const tokens = textOnly ? spec.agentSignedUrls : spec.agentTokens;
  const query = `?agent_id=${encodeURIComponent(ref.id)}${textOnly ? "&include_conversation_id=true" : ""}`;
  return tokens !== undefined &&
    (textOnly ? agentSignedUrlQuery : agentTokenQuery).test(query)
    ? { tokens, query }
    : undefined;
};

/**
 * Opens a conversation with one of Grasp's own voice agents through the
 * gateway: asks its provider for a conversation token with Grasp's key,
 * through connect, which the browser joins the conversation with, never
 * the key. Refused, and audited, before anything is sent when the rules or
 * Grasp's keys don't let it through, as a listening is; otherwise asked
 * once, and recorded as one model call whatever came of it. The agent is
 * the caller's own, Grasp's (src/platform-ai.ts), never one a page names.
 * Answers the provider's response, which the caller reads; throws when
 * none came.
 */
const openConversation = async (
  env: Env,
  fields: ConversingCall,
  signal?: AbortSignal
): Promise<Response> => {
  const call = parseCall(conversingSchema, fields);
  const ref = parseAgentRef(call.model);
  const asked = ref === undefined ? undefined : conversationAsked(ref, call);
  if (ref === undefined || asked === undefined) {
    return await refuse(env, call, { code: "model.not_allowed" });
  }
  const { tokens, query } = asked;
  try {
    createAuditEvent(conversingEntry(call, ref, largestConversed), "core");
  } catch {
    // Never expected, as for a text model's call (`admit`).
    throw modelErrors.create("model.invalid_call");
  }
  const target = await platformTarget(env, call, ref.provider);
  const verdict = await judgeCall(env, call);
  if (!verdict.ok) {
    return await refuse(env, call, verdict);
  }
  const way = platformWay(ref.provider, target.platform, "conversation");
  const id = crypto.randomUUID();
  let answered: Response | undefined;
  try {
    answered = await connectRequest(
      env,
      target,
      `${tokens}${query}`,
      { method: "GET", headers: { accept: "application/json" } },
      {
        providerRequest: id,
        endsAt: Date.now() + agentTokenRequestMs,
        ...(signal === undefined ? {} : { signal }),
      }
    );
    return answered;
  } finally {
    const opened = answered?.ok === true;
    const cost = opened ? conversationCostOf(call.seconds) : 0;
    await recordResponse(
      env,
      {
        entry: conversingEntry(call, ref, {
          seconds: opened ? call.seconds : 0,
          region: target.platform.region,
          cost,
          outcome: opened ? "answered" : "failed",
          status: answered?.status,
        }),
        at: Date.now(),
        spend: call,
        usage: {
          id,
          model: call.model,
          purpose: call.purpose,
          credential: way.credential,
          feature: "conversation",
          inputTokens: opened ? call.seconds : 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cost,
          // Its length is ElevenLabs's to know: the cost is what it is expected to last.
          estimated: true,
        },
        ...(opened
          ? { health: { provider: way.provider, credential: way.credential } }
          : {}),
      },
      { awaited: true }
    );
  }
};

/**
 * Says a line through the gateway: refused, audited, before anything is
 * sent when the rules or Grasp's keys don't let it through; otherwise
 * sent, and recorded with its characters, however it ended.
 */
const speakLine = async (
  env: Env,
  fields: SpeechCall,
  signal: AbortSignal | undefined
): Promise<Speech> => {
  const call = parseCall(speechSchema, fields);
  const route = await admitSpeech(env, call);
  const limit = deadline(call.timeoutMs ?? speechTimeoutMs, signal);
  try {
    const sent = await sendSpeech(route, limit);
    const speech = await heardSpeech(sent);
    const stopped = limit.stopped();
    const outcome = speechOutcome(
      speech,
      sent.answering !== undefined,
      stopped
    );
    await recordSpeech(route, sent, { outcome, stopped });
    if (speech !== undefined) {
      return speech;
    }
    if (sent.answered?.status === 429 && stopped === undefined) {
      throw modelErrors.create("model.rate_limited", {
        model: call.model,
        retryAfterSeconds: rateLimitedSeconds(sent.answered.headers),
      });
    }
    throw modelErrors.create("model.failed");
  } finally {
    limit.clear();
  }
};

/** A model for an agent loop: pi's stream function, bound to one model. */
export interface AgentModel {
  /** The model at the deployment's gateway, as the loop names it. */
  model: Model<Api>;
  /** The model as a call names it: the session's, or the default. */
  name: string;
  /**
   * Streams one request, with the tools its transcript declares. Whatever
   * model the loop passes, the request goes to this one, through the
   * gateway, with the cap the loop asks for (pi's compaction asks for
   * one), else the session's. Never throws: a failure is the stream's
   * last event.
   */
  stream: (
    model: Model<Api>,
    context: TranscriptContext,
    options?: SimpleStreamOptions
  ) => AssistantMessageEventStream;
}

/** An agent loop's session: everything of a call but the conversation. */
export type AgentSession = ModelNamed<
  z.input<typeof sessionSchema> & {
    /** Where the loop works: required, as of a call. */
    work: NonNullable<z.input<typeof sessionSchema>["work"]>;
  }
>;

/**
 * An agent loop's session as the gateway admitted it (`models(env).admitChat`),
 * for the loop it is set up for (`models(env).loopOf`): only the gateway
 * makes one, and it holds nothing a caller could change.
 */
export interface AdmittedSession {
  /** The model as a call names it: the session's, or the default. */
  readonly name: string;
  readonly key: ModelCredential;
}

/** What the gateway admitted for each session it handed out (`AdmittedSession`). */
const admittedSessions = new WeakMap<
  AdmittedSession,
  { session: Session; model: Model<Api>; via: Via }
>();

/** Admits `fields` for an agent loop, refused before the loop keeps or sends anything. */
const admitSession = async (
  env: Env,
  fields: AgentSession,
  via: Extract<Via, { kind: "chosen" }> = chosenVia
): Promise<AdmittedSession> => {
  const route = await admit(env, parseCall(sessionSchema, fields), via);
  const { call: session, endpoint, way } = route;
  if (
    way.credential === "platform" &&
    way.feature === "organization" &&
    !(await canStart(env, route.ref))
  ) {
    throw await dispatchError(route, "model.grasp_limit_reached");
  }
  const key = Object.freeze(credentialOf(way));
  const admitted: AdmittedSession = Object.freeze({ name: session.model, key });
  admittedSessions.set(admitted, {
    session,
    model: endpoint.model,
    via: {
      kind: "chosen",
      expectedKey: key,
      ...(key.credential === "personal" ? { chatUserId: key.userId } : {}),
    },
  });
  return admitted;
};

/**
 * The agent loop of `admitted`, a session the gateway admitted up front:
 * each request goes to the model admitted, and is admitted again by the
 * rules as they stand then.
 */
const loopOf = (
  env: Env,
  admitted: AdmittedSession,
  provenance: () => readonly string[],
  onWait: Route["onWait"]
): AgentModel => {
  const held = admittedSessions.get(admitted);
  if (held === undefined) {
    throw modelErrors.create("model.invalid_call");
  }
  const { session, model, via } = held;
  return {
    model,
    name: session.model,
    stream: (_model, context, options) => {
      const out = createAssistantMessageEventStream();
      // What fed this request: whatever the loop has read by now.
      const request: Session = {
        ...session,
        maxTokens: options?.maxTokens ?? session.maxTokens,
        provenance: [...new Set([...session.provenance, ...provenance()])],
      };
      // The loop reads the answer from `out` as it streams in.
      // The loop's prompt cache options reach the provider as pi sets them:
      // a fallback model's request keeps them too.
      void relayOrFail(
        env,
        request,
        model,
        context,
        out,
        options?.signal,
        {
          sessionId: options?.sessionId,
          cacheRetention: options?.cacheRetention,
        },
        via,
        onWait
      );
      return out;
    },
  };
};

/** An agent loop on a session admitted now (`admitSession`, `loopOf`). */
const agentModel = async (
  env: Env,
  fields: AgentSession,
  provenance: () => readonly string[],
  onWait: Route["onWait"]
): Promise<AgentModel> =>
  loopOf(env, await admitSession(env, fields), provenance, onWait);

/** The one place a person's own key can pay: their private chat in Grasp's web app. */
const isPrivateWebChat = (scope: Omit<AgentScope, "runId">): boolean =>
  scope.ownChat === true &&
  scope.shared !== true &&
  scope.via === "web" &&
  scope.workspaceId === personalWorkspaceId(scope.personId);

/**
 * The model gateway for core: `await models(env).call({ model, input,
 * purpose, trigger })`, to the organization's default model when it names
 * none. Refuses a model the organization didn't choose
 * or its rules don't let the call use, sends the call to the provider
 * through connect, falling back to the organization's next model
 * when the provider refuses it before anything could be billed, and
 * records every request it makes, and every refusal, in the audit log. With a `schema`, the answer is JSON that matches it.
 *
 * `await models(env).agent({ model, purpose, trigger, work }, provenance,
 * onWait)` is the same for an agent loop: a model that streams and calls
 * tools. The session is refused up front, before the loop keeps or sends
 * anything, and each request is admitted again by the rules as they stand
 * then (the context, what `provenance` says it has read by then), sent
 * and audited like a call's. A request fails once its
 * provider goes silent for too long, never for how long it streams, and
 * `onWait` is told while one waits on a rate limit or another model
 * answers instead (`ModelWait`). `admitChat` and `loopOf` are the same
 * in two: the session admitted up front, then its loop, for a caller that
 * admits before it sets the loop up (a chat's turn, agent-conversation.ts).
 *
 * `await models(env).speak({ model, text, voice, language, purpose,
 * trigger, work }, signal)` has a speech model say a line, with Grasp's
 * key for its provider: judged by the same rules, charged per character,
 * and audited like a call. It returns the audio
 * and when each word is said.
 *
 * `await models(env).listen({ model, seconds, openMs, purpose, trigger,
 * work })` admits a transcription model to hear at most `seconds` of
 * audio, with Grasp's key for its provider: judged by the same rules,
 * refused and audited like a call when they don't let it through. It
 * returns the way to the provider, and `heard`, which records what was
 * heard and audits it once it ended.
 */
export const models = (env: Env) => ({
  call: async <Output = undefined>(
    call: ModelCall<Output>
  ): Promise<ModelAnswer<Output>> => await callModel(env, call),
  /**
   * A small call of core's own, routed to the
   * organization's model for small tasks (`smallModelOf`), the only route
   * that model takes when it isn't one of the models the admins chose for
   * everything else, and with no fallback to their other, dearer models.
   * With `expected`, the model its caller reckoned with, it goes to that
   * one or throws `SmallModelChangedError`.
   */
  small: async <Output = undefined>(
    call: Omit<CallFields<Output>, "model">,
    expected?: string
  ): Promise<ModelAnswer<Output>> =>
    await callModel(env, call, { kind: "small", expected }),
  /**
   * A small call that carries the words of a chat's turn (`turn`). On the
   * person's own key it uses their one model. Any other turn's goes as
   * `small`. Either is refused once another payer would get it. With no
   * turn (`null`), whoever pays now does.
   */
  smallInTurn: async <Output = undefined>(
    turn: AdmittedSession | null,
    call: Omit<CallFields<Output>, "model">
  ): Promise<ModelAnswer<Output>> => {
    if (turn?.key.credential !== "personal") {
      return await callModel(env, call, {
        kind: "small",
        expectedKey: turn?.key,
      });
    }
    const held = admittedSessions.get(turn);
    if (held === undefined) {
      throw modelErrors.create("model.invalid_call");
    }
    return await callModel(env, { ...call, model: turn.name }, held.via);
  },
  /**
   * An admin's or member's test of a connected AI provider key: one tiny call
   * to any model served by that key, metered and audited like any other.
   */
  providerTest: async (
    call: CallFields<undefined> & { model: string },
    target: ProviderTestTarget
  ): Promise<ModelAnswer<undefined>> =>
    await callModel(env, call, { kind: "test", ...target }),
  agent: async (
    session: AgentSession,
    provenance: () => readonly string[] = () => [],
    onWait?: (wait: ModelWait | null) => void
  ): Promise<AgentModel> => await agentModel(env, session, provenance, onWait),
  /**
   * Whose key would pay for a question asked in `scope` now. None where
   * no person's key can pay, so nobody's choice there changes who does.
   */
  chatPayer: async (
    scope: Omit<AgentScope, "runId">,
    model?: string,
    credential?: ChatQuestionCredential
  ): Promise<ModelCredential | undefined> => {
    if (!isPrivateWebChat(scope)) {
      if (credential === "personal") {
        throw modelErrors.create("model.personal_unavailable");
      }
      return undefined;
    }
    const { access, source } = await readAiSettings(env);
    const { personId: userId } = scope;
    const { active, invalid } = await personalChatChoice(env, userId, access);
    if (
      invalid === true ||
      (active === undefined && credential === "personal")
    ) {
      throw modelErrors.create("model.personal_unavailable");
    }
    if (active === undefined || credential === "organization") {
      return { credential: source === "grasp" ? "platform" : "organization" };
    }
    // Prefer the key serving `model` when the person still has it; otherwise
    // fall back to their active default key so a turn on another provider or
    // payer is refused cleanly as `agent.payer_changed`.
    const route = personalRouteFor(active, model) ?? personalRouteFor(active);
    if (route === undefined) {
      throw modelErrors.create("model.personal_unavailable");
    }
    return {
      credential: "personal",
      userId,
      keyId: route.id,
      revision: route.revision,
    };
  },
  /** Only a turn of the owner's private web chat can choose their key.
   * Neither the purpose nor the actor of an arbitrary call grants access. */
  admitChat: async (
    scope: Omit<AgentScope, "runId">,
    {
      model,
      effort,
      credential,
    }: {
      model: string | undefined;
      effort?: ModelEffort | undefined;
      credential?: ChatQuestionCredential | undefined;
    },
    provenance: string[],
    by: { staff: boolean } | { key: ModelCredential }
  ): Promise<AdmittedSession> => {
    const work = chatWork(scope);
    const own =
      isPrivateWebChat(scope) &&
      ("staff" in by ? !by.staff : by.key.credential === "personal");
    if (credential === "personal" && !own) {
      throw modelErrors.create("model.personal_unavailable");
    }
    return await admitSession(
      env,
      {
        ...(model === undefined ? {} : { model }),
        effort,
        purpose: chatTurnPurpose,
        trigger: delegateActorOf(work.authority, scope.via),
        provenance,
        work,
      },
      {
        kind: "chosen",
        ...(own ? { chatUserId: scope.personId } : {}),
        ...(credential === undefined
          ? {}
          : { preferredCredential: credential }),
        ...("key" in by ? { expectedKey: by.key } : {}),
      }
    );
  },
  /** The loop of a session `admitChat` admitted: the rest of `agent`. */
  loopOf: (
    admitted: AdmittedSession,
    provenance: () => readonly string[] = () => [],
    onWait?: (wait: ModelWait | null) => void
  ): AgentModel => loopOf(env, admitted, provenance, onWait),
  /**
   * A call writing the opportunity map (onboarding/opportunity-map.ts):
   * to its one model (src/platform-ai.ts), on Grasp's key, whatever the
   * organization chose; judged, metered and audited like any, and
   * recorded as Grasp's `opportunity_map` feature.
   */
  opportunityMap: async <Output = undefined>(
    call: ModelCall<Output>
  ): Promise<ModelAnswer<Output>> =>
    await callModel(env, call, { kind: "opportunityMap" }),
  /** Says a line. */
  speak: async (call: SpeechCall, signal?: AbortSignal): Promise<Speech> =>
    await speakLine(env, call, signal),
  listen: async (call: ListeningCall): Promise<Listening> =>
    await listenThrough(env, call),
  /**
   * Whether `listen` would take `model` at all, by Grasp's keys and hosts
   * as they stand: asked before a call, with nothing sent or audited.
   */
  canListen: async (model: string): Promise<boolean> =>
    await canListen(env, model),
  /**
   * Opens a conversation with one of Grasp's own voice agents
   * (`openConversation`): judged, refused and audited like a listening;
   * answers the provider's response, which holds the token to join it with,
   * or for a typed one (`textOnly`) its signed address.
   */
  converse: async (
    call: ConversingCall,
    signal?: AbortSignal
  ): Promise<Response> => await openConversation(env, call, signal),
  /**
   * The voice one of Grasp's own agents speaks with (`agentVoice`), as its
   * dashboard sets it; undefined when it can't be read.
   */
  agentVoice: async (model: string): Promise<string | undefined> =>
    await agentVoice(env, model),
  /**
   * How a conversation with one of Grasp's own voice agents stands
   * (`agentConversation`), by its ID; `missing` when the provider knows
   * none, undefined when it can't be read.
   */
  agentConversation: async (
    model: string,
    conversation: string
  ): Promise<AgentConversation | "missing" | undefined> =>
    await agentConversation(env, model, conversation),
});
