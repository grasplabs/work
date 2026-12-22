import { z } from "zod";

import type { AuditActor } from "./audit.ts";
import { defineErrorFamily } from "./errors.ts";

// The AI providers an organization can reach its models through, one list
// for core and connect. Core's model gateway decides, meters and audits
// every call (apps/core/src/models.ts); connect holds the credentials and
// makes the provider's HTTP call (apps/connect/src/ai-providers.ts). Keys
// belong to a person or organization (sealed in connect), or to Grasp
// for platform features (connect Worker secrets, named here).
//
// A model is named `<provider>/<model>`, by the provider's catalog in pi
// (`anthropic/claude-sonnet-5-5`, `openai/gpt-5.4`,
// `mistral/mistral-small-latest`, `openrouter/<OpenRouter's ID>`), which
// gives its price. An OpenAI-compatible endpoint's models are named by the
// organization (`openai-compatible/<its name there>`) and have no price.
//
// Where a provider runs is shown, never enforced: the admin chooses.

/** The providers an organization can add a key of its own for, in the order they are offered. */
export const organizationProviderIds = [
  "openai",
  "gemini",
  "mistral",
  "anthropic",
  "openrouter",
  "openai-compatible",
] as const;
export const organizationProviderIdSchema = z.enum(organizationProviderIds);
export type OrganizationProviderId = z.infer<
  typeof organizationProviderIdSchema
>;

/**
 * Which save of a provider's key a removal means: the `updatedAt` that
 * save returned. A key saved again since has another.
 */
export const aiKeySavedAtSchema = z.number().int().nonnegative();

/**
 * Every provider: an organization's, and ElevenLabs, which only Grasp's
 * own speech feature reaches, on Grasp's key (core's src/platform-ai.ts):
 * the admin's onboarding is said with it, an interview with Mistral,
 * which holds the onboarding interview too, on Grasp's key.
 */
export const aiProviderIds = [
  ...organizationProviderIds,
  "elevenlabs",
] as const;
export const aiProviderIdSchema = z.enum(aiProviderIds);
export type AiProviderId = z.infer<typeof aiProviderIdSchema>;

/** The APIs a provider speaks, as pi's adapters name them. */
export type AiProviderApi =
  | "anthropic-messages"
  | "google-generative-ai"
  | "openai-responses"
  | "openai-completions";

/** The one request header a provider takes its key in. */
export type AiKeyHeader =
  | "x-api-key"
  | "xi-api-key"
  | "x-goog-api-key"
  | "authorization";

/** One provider, as core routes to it and connect sends to it. */
export interface AiProviderSpec {
  id: AiProviderId;
  /** Its name, for people. */
  label: string;
  /**
   * Its endpoint for each API it speaks; none for an OpenAI-compatible
   * endpoint, whose base URL the organization gives with its key.
   */
  baseUrls: Partial<Record<AiProviderApi, string>>;
  /**
   * The paths below its host a model request may go to, and nothing else
   * its key could reach (files, fine-tuning, an account's settings). For
   * an OpenAI-compatible endpoint, below its base URL's own path. A `*`
   * segment is one ID of letters and digits, such as a voice's.
   */
  paths: readonly string[];
  /**
   * The queries a model request may carry, each exactly and naming no
   * data; `""` where it may carry none. ElevenLabs's has no `""`: a line
   * without `enable_logging=false` would be kept by ElevenLabs.
   */
  queries: readonly string[];
  /**
   * The paths below its host a realtime WebSocket may open, with the one
   * query each takes, and nothing else: OpenAI's and Mistral's realtime
   * transcription,
   * for Grasp's live listening (platform features only, never an
   * organization's key). Empty for a provider with none.
   */
  realtime: readonly { path: string; query: string }[];
  /**
   * The path below its host where a conversation token for one of Grasp's
   * own voice agents is asked (GET, its one query `?agent_id=<agent's
   * ID>`, `agentTokenQuery`), and nothing else: ElevenLabs's agents, for
   * Grasp's interviews (platform features only, never an organization's
   * key). The browser joins the conversation with the token; Grasp's key
   * never leaves connect. None for a provider without.
   */
  agentTokens: string | undefined;
  /**
   * Beside `agentTokens`, where a signed address for one of those agents'
   * conversations is asked, with its own one query (`agentSignedUrlQuery`):
   * a conversation without sound (typed) is held over a WebSocket, which
   * joins with a signed address, not a token. None for a provider without.
   */
  agentSignedUrls: string | undefined;
  /** Only the authorization header prefixes the key with Bearer. */
  keyHeader: AiKeyHeader;
  /** Where it runs, in plain words, for the admin. */
  whereItRuns: string;
  /** Its region, as the model gateway records each call's route. */
  region: "us" | "eu" | "global" | "custom";
  /**
   * The connect Worker secret holding Grasp's own key for it, for platform
   * features. None for Gemini or an OpenAI-compatible endpoint.
   */
  platformSecret:
    | "ANTHROPIC_API_KEY"
    | "OPENAI_API_KEY"
    | "MISTRAL_API_KEY"
    | "OPENROUTER_API_KEY"
    | "ELEVENLABS_API_KEY"
    | undefined;
  /**
   * Its small model: the cheapest text model of its newest generation, by
   * `<provider>/<model>` in pi's catalog. An explicit re-check asks
   * it, and a small call of core's own (a chat's title, core's
   * chat-titles.ts) goes to it for an organization whose default model is
   * of the same maker and dearer (core's model-catalog.ts,
   * `smallModelFor`). Never an older generation because it is cheaper, nor
   * a model the provider deprecated: pi's catalog prices each model but
   * says neither, so it is named here and moves with the provider's
   * releases. None for an OpenAI-compatible endpoint, which names its own.
   */
  smallModel: string | undefined;
  /**
   * Where the provider says how its service is doing, to look at while it
   * isn't answering; none for an endpoint of the organization's own.
   */
  statusPage: string | undefined;
}

/**
 * Gemini names the model in the request path. Share the supported chat
 * models between core's pi catalog and connect's exact path allowlist.
 * Google's catalog also includes research agents and retired models.
 */
export const geminiModelIds = [
  "gemini-4-neon",
  "gemini-4-hydrogen",
  "gemini-4-carbon",
  "gemini-3.8-flash",
  "gemini-3.6-flash",
  "gemini-3.5-flash-lite",
  "gemini-3.1-flash-lite",
  "gemini-3.1-pro-preview",
  "gemini-3-flash-preview",
] as const;

/**
 * The providers. Mistral is reached through its OpenAI-compatible chat
 * completions (`https://api.mistral.ai/v1`), which pi's OpenAI adapter
 * speaks with a custom fetch, as every route must here.
 */
export const aiProviders: Readonly<Record<AiProviderId, AiProviderSpec>> = {
  anthropic: {
    id: "anthropic",
    label: "Anthropic",
    baseUrls: { "anthropic-messages": "https://api.anthropic.com" },
    paths: ["/v1/messages"],
    // Anthropic's SDK asks its beta Messages API, which names no data.
    queries: ["", "?beta=true"],
    realtime: [],
    agentTokens: undefined,
    agentSignedUrls: undefined,
    keyHeader: "x-api-key",
    whereItRuns: "Anthropic, United States",
    region: "us",
    platformSecret: "ANTHROPIC_API_KEY",
    smallModel: "anthropic/claude-haiku-5-5",
    statusPage: "https://status.anthropic.com",
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    baseUrls: {
      "openai-responses": "https://api.openai.com/v1",
      "openai-completions": "https://api.openai.com/v1",
    },
    // Its audio endpoints too, for Grasp's own speech and transcription
    // (core's src/platform-ai.ts): models, never files or an account's.
    paths: [
      "/v1/responses",
      "/v1/chat/completions",
      "/v1/audio/transcriptions",
    ],
    queries: [""],
    realtime: [{ path: "/v1/realtime", query: "?intent=transcription" }],
    agentTokens: undefined,
    agentSignedUrls: undefined,
    keyHeader: "authorization",
    whereItRuns: "OpenAI, United States",
    region: "us",
    platformSecret: "OPENAI_API_KEY",
    smallModel: "openai/gpt-6-luna",
    statusPage: "https://status.openai.com",
  },
  gemini: {
    id: "gemini",
    label: "Gemini",
    baseUrls: {
      "google-generative-ai":
        "https://generativelanguage.googleapis.com/v1beta",
    },
    paths: geminiModelIds.map(
      (id) => `/v1beta/models/${id}:streamGenerateContent`
    ),
    queries: ["?alt=sse"],
    realtime: [],
    agentTokens: undefined,
    agentSignedUrls: undefined,
    keyHeader: "x-goog-api-key",
    whereItRuns: "Google, global",
    region: "global",
    platformSecret: undefined,
    smallModel: "gemini/gemini-3.5-flash-lite",
    statusPage: "https://aistudio.google.com/status",
  },
  mistral: {
    id: "mistral",
    label: "Mistral",
    baseUrls: { "openai-completions": "https://api.mistral.ai/v1" },
    // Its chat completions, which the onboarding interview's notes also
    // run on with Grasp's key.
    paths: ["/v1/chat/completions"],
    queries: [""],
    // Voxtral's realtime transcription, for Grasp's live listening.
    realtime: [
      {
        path: "/v1/audio/transcriptions/realtime",
        query: "?model=voxtral-mini-transcribe-realtime-3",
      },
    ],
    agentTokens: undefined,
    agentSignedUrls: undefined,
    keyHeader: "authorization",
    whereItRuns: "Mistral AI, European Union (France)",
    region: "eu",
    platformSecret: "MISTRAL_API_KEY",
    smallModel: "mistral/mistral-small-latest",
    statusPage: "https://status.mistral.ai",
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    baseUrls: {
      "anthropic-messages": "https://openrouter.ai/api",
      "openai-completions": "https://openrouter.ai/api/v1",
    },
    paths: ["/api/v1/messages", "/api/v1/chat/completions"],
    queries: [""],
    realtime: [],
    agentTokens: undefined,
    agentSignedUrls: undefined,
    keyHeader: "authorization",
    whereItRuns:
      "OpenRouter, United States, passing each call on to the model's provider",
    region: "us",
    platformSecret: "OPENROUTER_API_KEY",
    smallModel: "openrouter/openai/gpt-6-luna",
    statusPage: "https://status.openrouter.ai",
  },
  "openai-compatible": {
    id: "openai-compatible",
    label: "OpenAI Compatible",
    baseUrls: {},
    paths: ["/chat/completions"],
    queries: [""],
    realtime: [],
    agentTokens: undefined,
    agentSignedUrls: undefined,
    keyHeader: "authorization",
    whereItRuns: "Wherever your endpoint runs",
    region: "custom",
    platformSecret: undefined,
    smallModel: undefined,
    statusPage: undefined,
  },
  // Grasp's own speech feature only, never an organization's key: a line
  // of the admin's onboarding said with when each character is said, kept
  // by neither side.
  elevenlabs: {
    id: "elevenlabs",
    label: "ElevenLabs",
    baseUrls: {},
    paths: ["/v1/text-to-speech/*/with-timestamps"],
    queries: ["?enable_logging=false&output_format=mp3_44100_128"],
    realtime: [],
    // Its agents' conversation tokens, for Grasp's interviews.
    agentTokens: "/v1/convai/conversation/token",
    // A typed conversation's signed address (`agentSignedUrls`).
    agentSignedUrls: "/v1/convai/conversation/get-signed-url",
    keyHeader: "xi-api-key",
    whereItRuns: "ElevenLabs, United States",
    region: "us",
    platformSecret: "ELEVENLABS_API_KEY",
    smallModel: undefined,
    statusPage: "https://status.elevenlabs.io",
  },
};

/**
 * The one query an agent's conversation token is asked with
 * (`agentTokens`): the agent's ID, nothing else.
 */
export const agentTokenQuery = /^\?agent_id=agent_[A-Za-z0-9]{1,64}$/u;

/**
 * The one query a typed conversation's signed address is asked with
 * (`agentSignedUrls`): the agent's ID, and that the conversation's ID
 * comes with it, so core can ask how long it ran (`agentConversationPath`).
 */
export const agentSignedUrlQuery =
  /^\?agent_id=agent_[A-Za-z0-9]{1,64}&include_conversation_id=true$/u;

/** A conversation's ID at ElevenLabs, as its token or signed address names it. */
export const agentConversationId = /^conv_[A-Za-z0-9]{1,64}$/u;

/**
 * Where one conversation with one of Grasp's own voice agents is read,
 * once it ended: a GET with no query, for whether it is over, whose agent
 * held it and how long it ran (core's onboarding/voice.ts gives back what
 * it didn't use of what it was charged). Only ElevenLabs's path; on
 * Grasp's own key alone.
 */
export const agentConversationPath =
  /^\/v1\/convai\/conversations\/conv_[A-Za-z0-9]{1,64}$/u;

/**
 * Where one of Grasp's own voice agents is read, at a provider with agents
 * (`agentTokens`): a GET with no query, for what the agent is set up with
 * (core reads its voice, so all Stephen says outside the conversation is
 * in the same voice). Only ElevenLabs's path; on Grasp's own key alone.
 */
export const agentConfigPath =
  /^\/v1\/convai\/agents\/agent_[A-Za-z0-9]{1,64}$/u;

/** The host a fixed provider's requests go to; none for a custom endpoint. */
export const aiProviderHost = (provider: AiProviderId): string | undefined => {
  const [base] = Object.values(aiProviders[provider].baseUrls);
  return base === undefined ? undefined : new URL(base).hostname;
};

/**
 * The host Grasp's own key for a provider goes to where it isn't the
 * provider's usual one: its EU data residency host, for OpenAI. Grasp's
 * own features there always go to it, in the EU whatever the deployment:
 * keeping them there is Grasp's to do. ElevenLabs isn't here: Grasp's
 * ElevenLabs workspace has no EU data residency, so Stephen's voice and
 * his agent are on its usual host (`usualHosts`) on every deployment.
 */
const platformHosts: Readonly<Partial<Record<AiProviderId, string>>> = {
  openai: "eu.api.openai.com",
};

/** Where a platform feature's requests go on Grasp's own key, and where that is. */
export interface PlatformRoute {
  host: string;
  /** Its region, as the model gateway records it. */
  region: AiProviderSpec["region"];
  /** Where it runs, in plain words. */
  whereItRuns: string;
}

/**
 * A provider's usual host, outside the EU: where OpenAI's platform
 * features may be sent for testing (`usualHostProviders`), as its EU data
 * residency host takes only keys of a project that has EU residency; and
 * where ElevenLabs's always go (`platformHosts`).
 */
const usualHosts: Readonly<Partial<Record<AiProviderId, string>>> = {
  openai: "api.openai.com",
  elevenlabs: "api.elevenlabs.io",
};

/**
 * The providers named in a deployment's `PLATFORM_AI_USUAL_HOSTS`
 * setting, comma-separated: those whose platform features go to the
 * provider's usual host there (`usualHosts`), not its EU data residency
 * host. For testing only, with a key of an account that has no EU
 * residency: the admin sets it on a staging deployment alone, never on
 * production's. A name that isn't a provider with a usual host counts for
 * nothing, and so does a setting that isn't text.
 */
export const usualHostProviders = (setting: unknown): AiProviderId[] =>
  typeof setting === "string"
    ? setting.split(",").flatMap((name) => {
        const provider = aiProviderIdSchema.safeParse(name.trim());
        return provider.success && Object.hasOwn(usualHosts, provider.data)
          ? [provider.data]
          : [];
      })
    : [];

/**
 * Where Grasp's own key for `provider` sends a platform feature's
 * requests: its EU data residency host where it has one, else its own.
 * None for a provider without a fixed host. A provider in `usual` (the
 * deployment's `usualHostProviders`, on staging only) goes to its usual
 * host, and is said to run where that is, never in the EU.
 */
export const platformRouteOf = (
  provider: AiProviderId,
  usual: readonly AiProviderId[] = []
): PlatformRoute | undefined => {
  const testing = usual.includes(provider) ? usualHosts[provider] : undefined;
  if (testing !== undefined) {
    return {
      host: testing,
      region: aiProviders[provider].region,
      whereItRuns: aiProviders[provider].whereItRuns,
    };
  }
  const eu = platformHosts[provider];
  if (eu !== undefined) {
    return {
      host: eu,
      region: "eu",
      whereItRuns: `${aiProviders[provider].label}, European Union`,
    };
  }
  // A provider with no host of its own for an organization's key, such as
  // ElevenLabs, goes to its usual host on Grasp's.
  const host = aiProviderHost(provider) ?? usualHosts[provider];
  return host === undefined
    ? undefined
    : {
        host,
        region: aiProviders[provider].region,
        whereItRuns: aiProviders[provider].whereItRuns,
      };
};

/**
 * The one host Grasp's own key for `provider` may be sent to
 * (`platformRouteOf`): connect pins a platform request to it.
 */
export const platformHostOf = (
  provider: AiProviderId,
  usual: readonly AiProviderId[] = []
): string | undefined => platformRouteOf(provider, usual)?.host;

/**
 * What core puts where the key goes, which connect replaces with the real
 * key: a request that carries anything else there is refused, so core can
 * never send a credential of its own, nor learn the real one.
 */
export const aiCredentialPlaceholder = "grasp-connect-ai-credential";

/**
 * The header on connect's own refusal of a model request, naming why: it
 * never reached the provider. Dropped from every provider response, so a
 * provider can't pass one off.
 */
export const aiRefusedHeader = "x-grasp-ai-refused";

/** Why connect refused a model request, as its header names it. */
export const aiRefusals = [
  "grant",
  "no_credential",
  "endpoint",
  "path",
  "method",
  "credential_header",
  "redirect",
  "unreachable",
  "upgrade",
  "body",
  "stored",
] as const;
export type AiRefusal = (typeof aiRefusals)[number];

/** Whose key a request uses. */
export const aiCredentialSourceSchema = z.enum([
  "organization",
  "personal",
  "platform",
]);
export type AiCredentialSource = z.infer<typeof aiCredentialSourceSchema>;

/** The most characters a key may have. */
export const aiKeyMaxLength = 512;

/**
 * A provider key as an admin pastes it: printable ASCII without spaces, as
 * a request header carries it.
 */
export const aiKeySchema = z
  .string()
  .trim()
  .min(8)
  .max(aiKeyMaxLength)
  .regex(/^[\u0021-\u007E]+$/u);

/** The most characters a custom endpoint's base URL may have. */
export const aiBaseUrlMaxLength = 2048;

/**
 * A model of an OpenAI-compatible endpoint, by the organization's name for
 * it there, as servers name them (`llama-3.3-70b`, `meta-llama/Llama-3`).
 */
export const compatibleModelNamePattern = /^[\w.:@-]+(?:\/[\w.:@-]+)*$/u;

/** The most output tokens an OpenAI-compatible endpoint's calls can be limited to. */
export const compatibleOutputTokensMax = 128_000;

/** The most output tokens of one call to an OpenAI-compatible endpoint. */
export const compatibleOutputTokensSchema = z
  .int()
  .min(1)
  .max(compatibleOutputTokensMax);

/** A key to add, as the admin's request to core says it. */
export const aiProviderAddSchema = z.discriminatedUnion("provider", [
  z.strictObject({
    provider: organizationProviderIdSchema.exclude(["openai-compatible"]),
    key: aiKeySchema,
  }),
  z.strictObject({
    provider: z.literal("openai-compatible"),
    key: aiKeySchema,
    baseUrl: z.string().trim().min(1).max(aiBaseUrlMaxLength),
    /** None for the endpoint's own default. */
    maxOutputTokens: compatibleOutputTokensSchema.optional(),
  }),
]);
export type AiProviderAdd = z.input<typeof aiProviderAddSchema>;

/** The organization's choice of models: its default, then its fallbacks. */
export const aiModelChoiceSchema = z.strictObject({
  defaultModel: z.string().min(1).max(256),
  /** Tried in order when a call is refused before anything was billed. */
  fallbacks: z.array(z.string().min(1).max(256)).max(5).default([]),
});
export type AiModelChoice = z.output<typeof aiModelChoiceSchema>;

/**
 * The organization's models as they stand, each of a provider it still
 * has connected: its default, none once the provider it was of is
 * removed, until an admin chooses another; and its fallbacks.
 */
export const aiModelChoiceNowSchema = z.strictObject({
  defaultModel: aiModelChoiceSchema.shape.defaultModel.nullable(),
  fallbacks: aiModelChoiceSchema.shape.fallbacks,
});
export type AiModelChoiceNow = z.output<typeof aiModelChoiceNowSchema>;

/**
 * The model its admins chose for small tasks of core's own (a chat's
 * title), one of a provider it connected; none for Automatic: the
 * cheapest model of its default's provider (core's `smallModelOf`).
 */
export const aiSmallModelSchema =
  aiModelChoiceSchema.shape.defaultModel.nullable();

/** The model for small tasks, as an organization's admins see it. */
export interface AiSmallModelListed {
  /** The one its admins chose; none for Automatic. */
  chosen: string | null;
  /**
   * Whether the one chosen is still of a provider it has connected and
   * still offered: while it isn't, Automatic's model is used instead.
   */
  usable: boolean;
  /** The model Automatic goes to now; none until a default is chosen. */
  automatic: string | null;
}

/** A key connect keeps, as it shows it: never the key, only its mask. */
export interface AiProviderKey {
  provider: OrganizationProviderId;
  /** The key's last four characters, such as `…a3f2`: never its start. */
  mask: string;
  /** For an OpenAI-compatible endpoint: the base URL its key goes to. */
  baseUrl: string | null;
  /** Only for an OpenAI-compatible endpoint with a limit of its own. */
  maxOutputTokens?: number;
  /** When it was added, and last replaced, in ms since the epoch. */
  addedAt: number;
  updatedAt: number;
}

/**
 * What core routes by, from connect: the organization's providers (with a
 * custom endpoint's base URL and output limit) and those Grasp has a key
 * for. Never a key.
 */
export interface AiProviderRoutes {
  /** Exact regional URL approved on connect, only when provisioned. */
  decisionUrl?: string;
  organization: Pick<
    AiProviderKey,
    "provider" | "baseUrl" | "maxOutputTokens"
  >[];
  platform: AiProviderId[];
}

/** How a provider's calls went lately, as the model gateway noted them. */
export interface AiProviderStatus {
  /** When a call last worked, and last failed, in ms since the epoch. */
  lastOkAt: number | null;
  lastFailedAt: number | null;
  /** How it last failed: `auth`, `quota`, `rate_limited`, `refused`, `provider_down`. */
  lastFailure: string | null;
  lastStatus: number | null;
  /**
   * What its calls show now, by what was seen (`ProviderTrouble`); null
   * while the last call worked, or once its key was replaced.
   */
  failingClass: ProviderTrouble | null;
  /**
   * Since when they show it: the first failure of that kind after the
   * last call that worked.
   */
  failingSince: number | null;
}

/** A model an admin can choose, by `<provider>/<model>`, with its name. */
export interface AiProviderModel {
  model: string;
  /** Its name for people, as the provider's catalog has it. */
  name: string;
}

/**
 * What a provider's failing calls show, by the HTTP class seen, never a
 * guess at why: it refuses the key (401, 403), it isn't answering (5xx,
 * a timeout, no answer at all), or it is limiting requests (429, or an
 * account's rate or spending limit).
 */
export const providerTroubles = [
  "refused",
  "not_answering",
  "limiting",
] as const;
export type ProviderTrouble = (typeof providerTroubles)[number];

/** One of the organization's providers, as its admins see it. */
export interface AiProviderListed extends AiProviderKey {
  label: string;
  whereItRuns: string;
  /** None until a call went through it. */
  status: AiProviderStatus | null;
  /**
   * The models it offers to choose from; none for an OpenAI-compatible
   * endpoint, whose models the organization names itself.
   */
  models: AiProviderModel[];
}

/** A saved key and the model newly chosen for it, if any. */
export interface AiProviderAdded extends AiProviderListed {
  addedModel: AiProviderModel | null;
  /**
   * False where the key was saved without a check: a custom endpoint, whose
   * list of models may be public, missing or closed to the key, or a key its
   * provider won't let list models.
   */
  checked: boolean;
}

/** Grasp's own AI features, which Grasp pays for, on its own keys. */
export const aiPlatformFeatures = [
  "transcription",
  "speech",
  "interview",
  "conversation",
  "opportunity_map",
] as const;
export type AiPlatformFeature = (typeof aiPlatformFeatures)[number];

/**
 * Who handles one of Grasp's own AI features for this deployment, whatever
 * provider the organization connected: always on Grasp's key, never its
 * own, so its admins see where that data goes.
 */
export interface AiPlatformUse {
  feature: AiPlatformFeature;
  /** The provider, and where it runs. */
  provider: { id: AiProviderId; label: string; whereItRuns: string };
}

/**
 * The models most organizations choose, by provider, the one to start
 * with first: what an admin is offered before the provider's whole list.
 * Each is one of the provider's own models, as core's catalog names it.
 * A custom endpoint names its own models, so it has none.
 */
export const featuredModels: Readonly<
  Record<OrganizationProviderId, readonly string[]>
> = {
  anthropic: [
    "anthropic/claude-sonnet-5-5",
    "anthropic/claude-opus-5-5",
    "anthropic/claude-haiku-5-5",
  ],
  openai: ["openai/gpt-5.5", "openai/gpt-5.4", "openai/gpt-5.4-mini"],
  gemini: [
    "gemini/gemini-3.8-flash",
    "gemini/gemini-4-neon",
    "gemini/gemini-3.5-flash-lite",
  ],
  mistral: [
    "mistral/mistral-large-latest",
    "mistral/mistral-medium-latest",
    "mistral/mistral-small-latest",
  ],
  openrouter: [
    "openrouter/anthropic/claude-sonnet-5.5",
    "openrouter/openai/gpt-5.5",
    "openrouter/google/gemini-2.5-pro",
  ],
  "openai-compatible": [],
};

/**
 * Whose key the organization's AI runs on: its `own`, a provider's it
 * connected, with the models its admins chose; or `grasp`, Grasp's own
 * key, on the model Grasp runs it on and one for small tasks (`graspAi`),
 * paid for by use.
 */
export const aiSources = ["own", "grasp"] as const;
export const aiSourceSchema = z.enum(aiSources);
export type AiSource = z.infer<typeof aiSourceSchema>;

/**
 * Grasp's AI: an organization's own AI on a key of Grasp's. Grasp's staff
 * choose, per organization, which model it runs on, from every model of
 * Grasp's `providers` that core's catalog offers with list prices (core's
 * `graspAiModelsOf`), so a new model is offered once the catalog lists
 * it; and its monthly limit. Where they chose none, or chose a model this
 * deployment can't run now (the catalog no longer lists it, or Grasp has
 * no key here for its provider), the default rule: the first of `models`
 * whose provider Grasp has a key for here (`graspAiOf` in core).
 * Anthropic's where it can; OpenAI's where Grasp has only that one, so a
 * deployment with an OpenAI key alone still offers it.
 */
export const graspAi = {
  /** The providers whose models staff can choose for it. */
  providers: ["anthropic", "openai"],
  /** The default rule, in order: what an organization nobody chose for runs on. */
  models: [
    { provider: "anthropic", model: "anthropic/claude-sonnet-5-5" },
    { provider: "openai", model: "openai/gpt-5.5" },
  ],
  /**
   * What small tasks of core's own (a chat's title, a person's Home) run
   * on, whichever model the rest does, where Grasp has a key for its
   * provider; elsewhere the cheapest of that model's provider (core's
   * `graspSmallModelOf`).
   */
  small: { provider: "openai", model: "openai/gpt-6-luna" },
  /**
   * The most an organization's use of Grasp's AI may come to in a UTC
   * month, in US dollars at list prices, until staff set its own: past
   * it, its calls on Grasp's key are refused until the next month.
   */
  monthlyLimitUsd: 100,
  /**
   * The most staff can set an organization's monthly limit to, in US
   * dollars: five hundred times the default, far past what a company's
   * use comes to on any plan Grasp sells, so it never stands in the way of
   * a real one, while a slip of the keyboard (a few zeros too many) can't
   * leave Grasp's key open to a bill without bound. A client that needs
   * more is a change here.
   */
  maxMonthlyLimitUsd: 50_000,
} as const satisfies {
  providers: readonly AiProviderId[];
  models: readonly { provider: AiProviderId; model: string }[];
  small: { provider: AiProviderId; model: string };
  monthlyLimitUsd: number;
  maxMonthlyLimitUsd: number;
};

/** An organization's monthly limit for Grasp's AI as staff set it: whole US dollars, from 1 to `graspAi.maxMonthlyLimitUsd`. */
export const graspAiLimitSchema = z
  .int()
  .min(1)
  .max(graspAi.maxMonthlyLimitUsd);

/** A model staff choose for Grasp's AI, as `<provider>/<model>`: core checks it against its catalog. */
export const graspAiModelSchema = z.string().min(3).max(256);

/**
 * Why a new chat on Grasp's AI can't start, though what a smaller request
 * reserves may still fit:
 * - `limit`: the month's whole limit is less than one chat request reserves;
 * - `spent`: what is spent leaves less than that until the next month;
 * - `held`: other requests' reservations do, until those end.
 */
export type GraspChatsBlocked = "limit" | "spent" | "held";

/** Grasp's AI, as an organization's admins see it. */
export interface GraspAiListed {
  /** Whether this deployment has Grasp's key for it: without one it can't be chosen. */
  available: boolean;
  model: AiProviderModel;
  /** The model its small tasks go to, which may be another provider's. */
  small: AiProviderModel;
  /** Where the calls of `model` run, in plain words. */
  whereItRuns: string;
  /**
   * This month's use of it against its limit, in US dollars: at the
   * limit its calls are refused until the next month.
   */
  month: { spentUsd: number; limitUsd: number; reached: boolean };
  /** Null while a new chat can start, as the gateway checks it. */
  chatsBlocked: GraspChatsBlocked | null;
}

/** Whose keys staff allow this organization to use. */
export interface AiAccess {
  organization: boolean;
  personal: boolean;
}

/** The organization's AI providers and its choice of models. */
export interface AiProvidersListing {
  access: AiAccess;
  /** Whose key its AI runs on. */
  source: AiSource;
  /** Grasp's AI, which it can run on in place of a provider of its own. */
  grasp: GraspAiListed;
  providers: AiProviderListed[];
  /** Every provider an admin can add, with where it runs. */
  offered: {
    provider: OrganizationProviderId;
    label: string;
    whereItRuns: string;
    /** Its models an admin can choose once it is connected; none for a custom endpoint, whose models the organization names. */
    models: AiProviderModel[];
  }[];
  /** The models its calls use, as they stand; none until an admin chose. */
  choice: AiModelChoiceNow | null;
  /** The model its small tasks, such as a chat's title, go to. */
  small: AiSmallModelListed;
  /**
   * Who handles Grasp's own AI features (transcription, speech), on
   * Grasp's keys.
   */
  platform: AiPlatformUse[];
}

/** How a test of a provider went: one tiny call through the gateway. */
export type AiProviderTest =
  | { ok: true; model: string }
  | { ok: false; model: string; code: string };

/** Why core refused an admin's AI provider request. */
export const aiProviderErrors = defineErrorFamily({
  "ai_provider.invalid": "That isn't a valid AI provider request.",
  "ai_provider.key_refused": "That key didn't work. Paste another one.",
  "ai_provider.check_unavailable":
    "Couldn't check the key just now. Try again.",
  "ai_provider.key_other_provider":
    "That key is for another provider. Check which one you picked.",
  "ai_provider.key_changed":
    "This key changed while it was checked, so nothing was saved. Try again.",
  "ai_provider.model_setup_failed":
    "The key was saved. Choose a model in Settings.",
  "ai_provider.endpoint_refused":
    "This address can't be used. Use a public address that starts with https://.",
  "ai_provider.not_connected": "That AI provider isn't connected.",
  "ai_provider.model_unavailable":
    "None of your connected AI providers offers this model.",
  "ai_provider.grasp_unavailable":
    "Grasp's own AI isn't available for your company. Connect your company's own AI provider, or contact Grasp support.",
  "ai_provider.vault_unavailable":
    "Grasp can't store keys safely right now, so the key wasn't saved. Contact Grasp support.",
  "ai_provider.failed":
    "This change couldn't be saved. Try again, and contact Grasp support if it keeps happening.",
});

/**
 * The organization's AI providers, for its admins (core's `/rpc`): add a
 * key (it goes straight to connect, sealed there, never kept or logged by
 * core), test it with one tiny call through the gateway, choose the
 * models, and remove a key. Every change is audited.
 */
export interface AiProvidersApi {
  list: () => Promise<AiProvidersListing>;
  /**
   * Checks the key before saving it (`checked`) and adds a starting model
   * where needed.
   */
  add: (request: AiProviderAdd) => Promise<AiProviderAdded>;
  /** One tiny call to `model`, or the provider's own test model. */
  test: (
    provider: OrganizationProviderId,
    model?: string
  ) => Promise<AiProviderTest>;
  /** Sets the default model and its fallbacks, each a connected provider's. */
  setModels: (choice: z.input<typeof aiModelChoiceSchema>) => Promise<void>;
  /** Sets the model for small tasks, a connected provider's; none for Automatic. */
  setSmallModel: (model: string | null) => Promise<void>;
  /**
   * Removes the provider's key; connect deletes it. With `savedAt` (the
   * `updatedAt` its `add` returned), only while that save is still the
   * key kept: a key saved again since stays.
   */
  remove: (provider: OrganizationProviderId, savedAt?: number) => Promise<void>;
  /** Sets whose key the organization's AI runs on: its own, or Grasp's. */
  setSource: (source: AiSource) => Promise<void>;
}

/** A key core hands connect to keep, as an admin gave it. */
export const aiProviderKeySaveSchema = z.strictObject({
  provider: organizationProviderIdSchema,
  key: aiKeySchema,
  /** Only for an OpenAI-compatible endpoint, and required for it. */
  baseUrl: z.string().trim().min(1).max(aiBaseUrlMaxLength).optional(),
  /** Only for an OpenAI-compatible endpoint: none for its own default. */
  maxOutputTokens: compatibleOutputTokensSchema.optional(),
});
export type AiProviderKeySave = z.input<typeof aiProviderKeySaveSchema>;

/** Why connect refused to keep a key. */
export const aiKeyErrors = defineErrorFamily({
  "ai_key.invalid": "This isn't a valid key for this AI provider.",
  "ai_key.refused": "That key didn't work. Paste another one.",
  "ai_key.check_unavailable": "Couldn't check the key just now. Try again.",
  "ai_key.other_provider":
    "That key is for another provider. Check which one you picked.",
  "ai_key.changed":
    "This key changed while it was checked, so nothing was saved. Try again.",
  "ai_key.endpoint_refused":
    "This address can't be used. Use a public address that starts with https://.",
  "ai_key.vault_unavailable":
    "Grasp can't store keys safely right now, so the key wasn't saved. Contact Grasp support.",
  "ai_key.failed": "The key couldn't be saved or removed. Try again.",
});

/** What connect found of a key before it is kept. */
export interface AiProviderKeyCheck {
  /** Whether the provider proved the key: false where it can't be asked. */
  proven: boolean;
  /**
   * The `updatedAt` of the key it would replace, null where the provider
   * had none. A save given it writes only while that still holds.
   */
  replaces: number | null;
}

/**
 * What core reaches in connect for AI providers, over the `CONNECT`
 * service binding. No method returns a key.
 */
export interface AiProviderConnectApi {
  /**
   * Checks a candidate with its provider without keeping it. A key refused,
   * or a check that failed, throws.
   */
  checkAiProviderKey: (
    request: AiProviderKeySave
  ) => Promise<AiProviderKeyCheck>;
  /**
   * Seals and keeps the organization's key for a provider, replacing any,
   * and records it for the audit log in the same write, in `by`'s name.
   * With `replaces` (`AiProviderKeyCheck`), only over that save, or over
   * none: a key saved or removed since stays as it is (`ai_key.changed`).
   */
  saveAiProviderKey: (
    request: AiProviderKeySave,
    by: AuditActor,
    replaces?: number | null
  ) => Promise<AiProviderKey>;
  /**
   * Deletes the organization's key for a provider, recorded for the audit
   * log in the same write, in `by`'s name; whether it had one. With
   * `savedAt`, only the key that save wrote (`aiKeySavedAtSchema`).
   */
  removeAiProviderKey: (
    provider: AiProviderId,
    by: AuditActor,
    savedAt?: number
  ) => Promise<boolean>;
  /** The organization's keys, as masks. */
  aiProviderKeys: () => Promise<AiProviderKey[]>;
  /** What core routes by (`AiProviderRoutes`). */
  aiProviderRoutes: () => Promise<AiProviderRoutes>;
  /**
   * Sends one provider request of a model call, which core's gateway
   * decided, with the credential `grant` names
   * (`signModelGrant`): only to the provider's own host (or the
   * organization's registered base URL), only to its model paths,
   * carrying `aiCredentialPlaceholder` where the key goes, which connect
   * replaces with the key, in that one header. Never follows a redirect.
   * The provider's response as it streams, or connect's own refusal
   * (`aiRefusedHeader`). Stops the request, before its answer began, when
   * a byte arrives on `stop` or it breaks; `stop` closing says the
   * answer began (core's model-transport-connect.ts). Without one, only
   * the call's deadline stops it.
   */
  modelFetch: (
    request: Request,
    grant: string,
    stop?: ReadableStream<Uint8Array>
  ) => Promise<Response>;
}

/**
 * The header a realtime WebSocket's upgrade to connect carries its model
 * grant in (connect's `fetch`, `modelSocket`): an upgrade can't go over
 * RPC, so it goes over the service binding's `fetch`, to the provider's
 * own URL, with the placeholder where the key goes.
 */
export const aiGrantHeader = "x-grasp-model-grant";

// A decision is not a selectable chat provider. Both Workers independently
// pin the deployment, project and destination before any credentials are read.
export const decisionModelId = "gemini-decision-2";
interface DecisionRouteTarget {
  readonly location: "us" | "eu";
  readonly host: string;
  readonly apiVersion: "v1beta1";
}
const decisionRoutes: Readonly<{
  eu: DecisionRouteTarget | null;
  us: DecisionRouteTarget;
}> = {
  eu: null,
  us: {
    location: "us",
    host: "aiplatform.us.rep.googleapis.com",
    apiVersion: "v1beta1",
  },
};

export const decisionRouteOf = (env: {
  RUNTIME_PROFILE?: string;
  DURABLE_OBJECT_JURISDICTION?: string;
  VERTEX_DECISION_PROJECT?: string;
  VERTEX_DECISION_APPROVED?: string;
}): DecisionRoute | null => {
  const project = env.VERTEX_DECISION_PROJECT;
  const jurisdiction = env.DURABLE_OBJECT_JURISDICTION;
  let route: DecisionRouteTarget | null = null;
  if (jurisdiction === "none") {
    route = decisionRoutes.us;
  } else if (jurisdiction === undefined || jurisdiction === "eu") {
    route = decisionRoutes.eu;
  }
  if (
    env.RUNTIME_PROFILE !== "cloudflare" ||
    env.VERTEX_DECISION_APPROVED !== "true" ||
    !route ||
    typeof project !== "string" ||
    !/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/u.test(project)
  ) {
    return null;
  }
  const baseURL = `https://${route.host}/${route.apiVersion}/projects/${project}/locations/${route.location}`;
  return { ...route, project, baseURL, url: `${baseURL}/decisions` };
};
export type DecisionRoute = DecisionRouteTarget & {
  baseURL: string;
  url: string;
  project: string;
};
