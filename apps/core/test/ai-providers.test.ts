/**
 * The organization's own AI providers, end to end: an admin adds a key
 * through core's `/rpc`, connect seals it, and core's model gateway
 * reaches the provider's own API through connect, which adds the key.
 * The providers are the outside systems here, faked behind connect's
 * fetch (test/ai-providers-fake.ts); core, connect, the usage record and
 * the audit log are real.
 *
 * The ways it can fail come first (threat model in src/ai-providers.ts,
 * src/model-transport-connect.ts and connect's src/ai-provider-keys.ts and
 * src/model-transport.ts): a key that lands in core's database, its logs,
 * the audit log or an answer; a key sent to any host but its provider's,
 * or in more than one header; a custom endpoint on a private, metadata
 * or plain-HTTP address; a call with no provider connected. Then the
 * conformance every provider's route passes, and what the organization's admins do with their keys.
 */
import type { Api, Model } from "@earendil-works/pi-ai";
import { ANTHROPIC_MODELS } from "@earendil-works/pi-ai/providers/anthropic.models";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { adminCommandPath } from "@grasp-os/shared/admin-command";
import { adminSnapshotPurpose } from "@grasp-os/shared/admin-snapshot";
import {
  aiCredentialPlaceholder,
  aiProviderErrors,
  compatibleModelRef,
  featuredModels,
  graspAi,
} from "@grasp-os/shared/ai-providers";
import type {
  AiProviderAdded,
  AiSource,
  OrganizationProviderId,
} from "@grasp-os/shared/ai-providers";
import {
  aiStatusReportPath,
  aiStatusReportPurpose,
  aiStatusReportSchema,
} from "@grasp-os/shared/ai-status-report";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import { platformUpdateSignatureHeader } from "@grasp-os/shared/platform-change";
import { env } from "cloudflare:workers";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { chatAgentId } from "../src/agent-scope.ts";
import {
  graspAiModelsOf,
  graspAiOf,
  graspModelStanding,
  smallModelOf,
  usableModels,
} from "../src/ai-model-choice.ts";
import { modelUsage, graspAiRequests } from "../src/db/core/schema.ts";
import { workspace } from "../src/durable-objects.ts";
import { parseModelRef, pricedModelOf } from "../src/model-catalog.ts";
import { quoteModel } from "../src/model-meter.ts";
import { nanosPerDollar } from "../src/model-prices.ts";
import { graspAiMonth, monthSpend, spendMonth } from "../src/model-spend.ts";
import { modelFailureOf, models, modelSettings } from "../src/models.ts";
import type { ModelCall } from "../src/models.ts";
import { onboardingStore } from "../src/onboarding/store-stub.ts";
import { personalWorkspaceId } from "../src/personal-workspace.ts";
import { analysisPurpose } from "../src/turn-recall.ts";
import {
  adminCommands,
  adminSnapshot,
  commandSignature,
  commandStaff,
  deliver,
  envelopeOf,
  postCommand,
} from "./admin-command.ts";
import { askIn, codeStep, toolStep } from "./agent-chat.ts";
import {
  aiProvidersControlUrl,
  bridgeUrl,
  compatibleHost,
  releaseUrl,
} from "./ai-providers-fake.ts";
import type {
  BridgeCommand,
  PlannedReply,
  ProviderRequest,
} from "./ai-providers-fake.ts";
import { allEvents } from "./audit-events.ts";
import {
  platformAnthropicKey,
  platformOpenAiKey,
} from "./connect-providers.ts";
import { afterHold } from "./grasp-ai-holds.ts";
import { mockIdp } from "./idp.ts";
import { holdAlarm } from "./interview-link.ts";
import { teamsMade } from "./members-teams.ts";
import type { Answer } from "./model-provider.ts";
import { recordedUsage } from "./model-usage.ts";
import { agree, fact, mapped, team } from "./onboarding-team.ts";
import { streamParts, streamText } from "./provider-streams.ts";
import { withRecallClock } from "./recall-clock.ts";
import {
  auditedDuring,
  openRpc,
  outcome,
  routed,
  signedIn,
  signedInApi,
  staffPerson,
  unique,
} from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";
import { adminCallSecret, connectDb, testBinding } from "./test-env.ts";

const idp = mockIdp();

/** Grasp's staff member the admin's commands come from, as the audit log records them. */
const staffActor = { type: "staff", userId: commandStaff, via: "console" };

/** The organization's AI as Grasp's admin reads it (core's ai-status-report.ts). */
const aiStatusReport = async () => {
  const body = JSON.stringify({ sentAt: new Date().toISOString() });
  const response = await routed(aiStatusReportPath, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [platformUpdateSignatureHeader]: await commandSignature(
        body,
        adminCallSecret(),
        aiStatusReportPurpose
      ),
    },
    body,
  });
  return aiStatusReportSchema.parse(await response.json());
};

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

/** The Worker standing in for the internet behind connect. */
const internet = (): Fetcher => {
  const binding = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(binding)) {
    throw new TypeError("Expected the providers Worker as CONNECT_PROVIDERS");
  }
  return binding;
};

/** Plans how the providers answer the requests that carry `key`, in order. */
const plan = async (key: string, replies: PlannedReply[]): Promise<void> => {
  await internet().fetch(aiProvidersControlUrl, {
    method: "POST",
    body: JSON.stringify({ key, replies }),
  });
};

/** Plans how the provider answers the checks of `key`, in order. */
const planChecks = async (
  key: string,
  checks: PlannedReply[]
): Promise<void> => {
  await internet().fetch(aiProvidersControlUrl, {
    method: "POST",
    body: JSON.stringify({ key, checks }),
  });
};

/** Every key check a provider got that carries `text`. */
const checksCarrying = async (text: string): Promise<ProviderRequest[]> => {
  const response = await internet().fetch(
    `${aiProvidersControlUrl}?anywhere=${encodeURIComponent(text)}&checks`
  );
  return await response.json();
};

/** Every request a provider got whose headers or body carry `text`. */
const carrying = async (text: string): Promise<ProviderRequest[]> => {
  const response = await internet().fetch(
    `${aiProvidersControlUrl}?anywhere=${encodeURIComponent(text)}`
  );
  return await response.json();
};

/** The cap on its answer each request that carried `key` asked for, in order; null for none. */
const answerCaps = async (key: string): Promise<(number | null)[]> => {
  const asked = z.object({
    max_tokens: z.number().optional(),
    max_completion_tokens: z.number().optional(),
  });
  const sent = await carrying(key);
  return sent.map(({ body }) => {
    const caps = asked.parse(JSON.parse(body));
    return caps.max_tokens ?? caps.max_completion_tokens ?? null;
  });
};

/**
 * `promise`, whether it has settled yet, and `done`, which settles with it
 * and never rejects: awaited once the test finished, its failure is never
 * left unhandled, whatever ended the test.
 */
const watched = <T>(promise: Promise<T>) => {
  const state = { settled: false };
  const settling = async (): Promise<T> => {
    try {
      return await promise;
    } finally {
      state.settled = true;
    }
  };
  const settled = settling();
  return {
    promise: settled,
    done: outcome(settled),
    settled: () => state.settled,
  };
};

/**
 * Once the beginning of the held answer to `key`'s request was sent on,
 * with `call` still waiting for the rest; failed at once, with what it
 * ended with, should `call` end first.
 */
const answerBegun = async (
  key: string,
  call: { promise: Promise<unknown>; settled: () => boolean }
): Promise<void> => {
  await vi.waitFor(
    async () => {
      if (call.settled()) {
        return;
      }
      const requests = await carrying(key);
      expect(requests.some(({ begun }) => begun === true)).toBeTruthy();
    },
    { timeout: 10_000, interval: 20 }
  );
  if (call.settled()) {
    // Its own error, should it have failed, rather than the wait's.
    const ended = await call.promise;
    throw new Error(
      `The call ended before its answer began: ${JSON.stringify(ended)}`
    );
  }
};

/** Once `key`'s one request was dropped by its sender. */
const providerRequestDropped = async (key: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      const requests = await carrying(key);
      expect(requests).toMatchObject([{ dropped: true }]);
    },
    { timeout: 5000, interval: 50 }
  );
};

/** Bridges a key to the test, or answers a request that came over it (`bridgeUrl`). */
const onBridge = async (
  asked: { key: string } | { id: string; commands: BridgeCommand[] }
): Promise<void> => {
  const response = await internet().fetch(bridgeUrl, {
    method: "POST",
    body: JSON.stringify(asked),
  });
  await response.body?.cancel();
};

/** Lets a reply held by `name` go on (`PlannedReply`). */
const release = async (name: string): Promise<void> => {
  await internet().fetch(releaseUrl, {
    method: "POST",
    body: JSON.stringify({ release: name }),
  });
};

/** A key no other test uses, so what carries it is this test's. */
const newKey = (): string => `test-byok-${crypto.randomUUID()}`;

/** An answer as `api`'s stream sends it. */
const answered = (
  api: Parameters<typeof streamText>[0],
  text: string,
  usage: Partial<Answer> = {}
): PlannedReply => ({
  sse: streamText(api, {
    text,
    inputTokens: 1000,
    outputTokens: 100,
    ...usage,
  }),
});

/**
 * One answer for each request a chat's turn makes on the organization's
 * key, in whatever order they come: its recall's analysis, its title and
 * the answer itself.
 */
const organizationAnswers = ({ api }: { api: ProviderCase["api"] }) =>
  Array.from({ length: 3 }, () => answered(api, "Organization answer."));

/**
 * What a chat's turn asks first on its payer's key, before its answer: its
 * recall's analysis, here that nothing is to be looked up.
 */
const nothingToRecall = '{"action":"skip","query":null}';

/** Asks as `askIn` does, the recall's analysis never cut off as late. */
const askSteadily = async (
  ...asked: Parameters<typeof askIn>
): ReturnType<typeof askIn> =>
  await withRecallClock(async () => await askIn(...asked));

/** A person no other test uses, so their audit events are this test's. */
const newPerson = () =>
  ({ type: "person", userId: `person-${crypto.randomUUID()}` }) as const;

/** The audit events whose actor is `userId`, once `count` have arrived. */
const auditedFor = async (
  userId: string,
  count: number
): Promise<AuditEvent[]> => {
  const mine = async () => {
    const events = await allEvents();
    return events.filter(
      ({ actor }) => "userId" in actor && actor.userId === userId
    );
  };
  await vi.waitFor(
    async () => {
      const found = await mine();
      expect(found.length).toBeGreaterThanOrEqual(count);
    },
    { timeout: 10_000, interval: 50 }
  );
  return await mine();
};

/** The App the calls work in, made once for the file. */
let madeWork: ModelCall<undefined>["work"] | undefined;

/** This test's admin, who sets the providers up: a session per test. */
let signedInAdmin: Awaited<ReturnType<typeof signedInApi>> | undefined;

/** This test's admin, and the App the calls work in. */
const admin = async () => {
  signedInAdmin ??= await signedInApi(idp, "admin");
  if (madeWork === undefined) {
    const { id } = await signedInAdmin.api.apps.create({ name: "Providers" });
    const appId = appIdSchema.parse(id);
    madeWork = {
      authority: {
        subject: { type: "app", appId },
        onBehalfOf: signedInAdmin.userId,
        mode: "interactive",
        appVersion: 1,
      },
      context: { type: "app", appId },
    };
  }
  return { admin: signedInAdmin, work: madeWork };
};

/** One call through the gateway, as an App's for `trigger`. */
const callOf = async (
  model: string,
  fields: Partial<ModelCall<undefined>> = {}
): Promise<Extract<ModelCall<undefined>, { model: string }>> => {
  const { work } = await admin();
  return {
    model,
    input: "Say hello.",
    purpose: "chat.turn",
    trigger: newPerson(),
    work,
    ...fields,
  };
};

/** Where each provider's route goes, and how it takes its key. */
interface ProviderCase {
  provider: OrganizationProviderId;
  model: string;
  api: Parameters<typeof streamText>[0];
  host: string;
  path: string;
  header: "x-api-key" | "x-goog-api-key" | "authorization";
  region: string;
  baseUrl?: string;
}

const anthropicCase: ProviderCase = {
  provider: "anthropic",
  model: "anthropic/claude-sonnet-4-5",
  api: "anthropic-messages",
  host: "api.anthropic.com",
  // Anthropic's SDK asks its beta Messages API.
  path: "/v1/messages?beta=true",
  header: "x-api-key",
  region: "us",
};

const openaiCase: ProviderCase = {
  provider: "openai",
  model: "openai/gpt-5.4",
  api: "openai-responses",
  host: "api.openai.com",
  path: "/v1/responses",
  header: "authorization",
  region: "us",
};

const compatibleCase: ProviderCase = {
  provider: "openai-compatible",
  model: "openai-compatible/llama-3.3-70b",
  api: "openai-completions",
  host: compatibleHost,
  path: "/v1/chat/completions",
  header: "authorization",
  region: "custom",
  baseUrl: `https://${compatibleHost}/v1`,
};

const providerCases: ProviderCase[] = [
  anthropicCase,
  openaiCase,
  {
    provider: "gemini",
    model: "gemini/gemini-3.8-flash",
    api: "google-generative-ai",
    host: "generativelanguage.googleapis.com",
    path: "/v1beta/models/gemini-3.8-flash:streamGenerateContent?alt=sse",
    header: "x-goog-api-key",
    region: "global",
  },
  {
    provider: "mistral",
    model: "mistral/mistral-large-latest",
    api: "mistral-conversations",
    host: "api.mistral.ai",
    path: "/v1/chat/completions",
    header: "authorization",
    region: "eu",
  },
  {
    provider: "openrouter",
    model: "openrouter/openai/gpt-5.4",
    api: "openai-completions",
    host: "openrouter.ai",
    path: "/api/v1/chat/completions",
    header: "authorization",
    region: "us",
  },
  {
    provider: "openrouter",
    model: "openrouter/anthropic/claude-sonnet-5.5",
    api: "anthropic-messages",
    host: "openrouter.ai",
    path: "/api/v1/messages?beta=true",
    header: "authorization",
    region: "us",
  },
  compatibleCase,
];

/**
 * Takes the organization's models back to none chosen, as before its
 * first key: a checked key starts them with its provider's own model.
 */
const forgetChoice = async (): Promise<void> => {
  await env.DB.prepare(
    "DELETE FROM org_settings WHERE kind = 'ai_models'"
  ).run();
};

/** Connects `each`'s provider with `key`, as an admin adds it. */
const added = async (
  each: ProviderCase,
  key: string
): Promise<AiProviderAdded> => {
  const { admin: by } = await admin();
  if (each.provider === "openai-compatible") {
    return await by.api.aiProviders.add({
      provider: "openai-compatible",
      label: "Acme LLM",
      key,
      baseUrl: each.baseUrl ?? "",
    });
  }
  return await by.api.aiProviders.add({ provider: each.provider, key });
};

const modelFor = (each: ProviderCase, endpointId?: string): string =>
  each.provider === "openai-compatible" && endpointId !== undefined
    ? compatibleModelRef(
        endpointId,
        each.model.slice("openai-compatible/".length)
      )
    : each.model;

/** Connects `each`'s provider with a new key, and makes its model the default. */
const connectCase = async (
  each: ProviderCase,
  fallbacks: string[] = []
): Promise<{ key: string; model: string; saved: AiProviderAdded }> => {
  const key = newKey();
  const saved = await added(each, key);
  const model = modelFor(each, saved.id);
  const { admin: by } = await admin();
  await by.api.aiProviders.setModels({ defaultModel: model, fallbacks });
  return { key, model, saved };
};

/** Connects `each`'s provider with a new key, and makes its model the default. */
const connected = async (
  each: ProviderCase,
  fallbacks: string[] = []
): Promise<string> => {
  const { key } = await connectCase(each, fallbacks);
  return key;
};

/**
 * Where `key` went: the hosts it reached, the headers it was in, whether
 * a body carried it, and whether core's placeholder reached a provider.
 */
const placesOf = async (key: string) => {
  const carried = await carrying(key);
  const placeholder = await carrying(aiCredentialPlaceholder);
  return {
    requests: carried.length > 0,
    hosts: [...new Set(carried.map(({ host }) => host))],
    headers: [
      ...new Set(
        carried.flatMap(({ headers }) =>
          Object.entries(headers)
            .filter(([, value]) => value.includes(key))
            .map(([name]) => name)
        )
      ),
    ],
    inBody: carried.some(({ body }) => body.includes(key)),
    placeholder: placeholder.length > 0,
  };
};

/** Where a key should go: to `host`, in `header` alone, and nowhere else. */
const onlyAt = ({ host, header }: Pick<ProviderCase, "host" | "header">) => ({
  requests: true,
  hosts: [host],
  headers: [header],
  inBody: false,
  placeholder: false,
});

/** The rows of every table in core's database, as text. */
const coreDatabaseText = async (): Promise<string> => {
  const tables = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '%_fts%'"
  ).all<{ name: string }>();
  const rows = await Promise.all(
    tables.results.map(
      async ({ name }) => await env.DB.prepare(`SELECT * FROM "${name}"`).all()
    )
  );
  return JSON.stringify(rows.map(({ results }) => results));
};

/** Whether `later` is after `earlier`, both times read. */
const after = (later: number | null, earlier: number | null): boolean =>
  later !== null && earlier !== null && later > earlier;

/** Sets up an organization that defaults to OpenAI and falls back to Claude. */
const fallingBack = async (): Promise<{ openai: string; claude: string }> => {
  const openai = await connected(openaiCase);
  const claude = newKey();
  await added(anthropicCase, claude);
  const { admin: by } = await admin();
  await by.api.aiProviders.setModels({
    defaultModel: openaiCase.model,
    fallbacks: [anthropicCase.model],
  });
  return { openai, claude };
};

/** How many requests carried Grasp's Anthropic key so far. */
const onGraspKey = async (): Promise<number> => {
  const carried = await carrying(platformAnthropicKey);
  return carried.length;
};

/** The events of Grasp's AI's settings in `events`: what changed, from what, to what, and by whom. */
const changesIn = (events: readonly AuditEvent[]) =>
  events
    .filter(({ action }) => action.startsWith("grasp_ai."))
    .map(({ action, actor, detail }) => ({ action, actor, detail }));

/** What core answered a delivered envelope: its status and code. */
const commandRefusal = async (response: Response) => ({
  status: response.status,
  code:
    z
      .object({ code: z.string() })
      .safeParse(await response.json().catch(() => null)).data?.code ?? null,
});

/** Whether `request`, sent to a provider, asked for model `id`. */
const askedModel = (request: ProviderRequest | undefined, id: string) =>
  request?.body.includes(`"model":"${id}"`) === true;

/** Where small tasks go on Grasp's AI set to Claude Opus, where Grasp has keys for `platform`. */
const smallOn = (platform: ("anthropic" | "openai" | "mistral")[]) =>
  smallModelOf(
    { organization: [], platform },
    null,
    "grasp",
    "openai/gpt-5.5",
    "anthropic/claude-opus-5-5"
  );

describe("AI providers", { timeout: 60_000 }, () => {
  beforeEach(async () => {
    signedInAdmin = undefined;
    // Each test starts with no provider connected and no model chosen.
    await connectDb().prepare("DELETE FROM ai_provider_keys").run();
    await env.DB.prepare(
      "DELETE FROM org_settings WHERE kind IN ('ai_access_organization', 'ai_access_personal', 'ai_models', 'ai_source', 'ai_small_model', 'grasp_ai_model', 'grasp_ai_limit')"
    ).run();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("starts hosted clients on Grasp AI and accepts only staff grants for customer keys", async () => {
    const hosted = { ...env, RUNTIME_PROFILE: "cloudflare" };
    const { admin: by } = await admin();
    const { core } = await openRpc(by.session, { coreEnv: hosted });
    const providers = core.authenticate().aiProviders;
    await expect(providers.list()).resolves.toMatchObject({
      access: { organization: false, personal: false },
      source: "grasp",
      offered: [],
    });
    await expect(modelSettings(hosted)).resolves.toMatchObject({
      models: [graspAi.models[0].model],
    });
    const staff = adminCommands(hosted);
    const events = await auditedDuring(async () => {
      await staff.setAiAccess("personal", true);
      await staff.setAiAccess("personal", true);
    });
    expect(changesIn(events)).toStrictEqual([
      {
        action: "grasp_ai.access_set",
        actor: staffActor,
        detail: { from: null, to: 1 },
      },
    ]);
    const snapshot = await adminSnapshot(hosted);
    expect(snapshot.graspAi?.access).toStrictEqual({
      organization: false,
      personal: true,
    });
    expect({
      add: await outcome(providers.add({ provider: "openai", key: newKey() })),
      source: await outcome(providers.setSource("own")),
    }).toStrictEqual({ add: "role.forbidden", source: "role.forbidden" });
  });

  it("revokes organization keys on an open session without changing the saved choice or charging Grasp AI", async () => {
    const hosted = { ...env, RUNTIME_PROFILE: "cloudflare" };
    const { admin: by } = await admin();
    const { core } = await openRpc(by.session, { coreEnv: hosted });
    const providers = core.authenticate().aiProviders;
    const staff = adminCommands(hosted);
    await staff.setAiAccess("personal", true);
    await staff.setAiAccess("organization", true);
    await providers.add({ provider: "openai", key: newKey() });
    await providers.setModels({ defaultModel: openaiCase.model });
    await expect(providers.list()).resolves.toMatchObject({
      access: { organization: true, personal: true },
      source: "grasp",
    });
    await providers.setSource("own");
    await providers.setSmallModel(openaiCase.model);
    await staff.setAiAccess("organization", false);

    const blocked = await providers.list();
    expect(blocked).toMatchObject({
      access: { organization: false, personal: true },
      source: "own",
      choice: null,
      small: { chosen: null, automatic: null },
      providers: [],
    });
    expect({
      test: await outcome(providers.test("openai")),
      models: await outcome(
        providers.setModels({ defaultModel: openaiCase.model })
      ),
      small: await outcome(providers.setSmallModel(null)),
      remove: await outcome(providers.remove("openai")),
    }).toStrictEqual({
      test: "role.forbidden",
      models: "role.forbidden",
      small: "role.forbidden",
      remove: "role.forbidden",
    });

    const before = await onGraspKey();
    expect({
      blocked: await modelSettings(hosted),
      call: await outcome(
        models(hosted).call(await callOf(graspAi.models[0].model))
      ),
      charged: (await onGraspKey()) - before,
    }).toMatchObject({
      blocked: { models: [] },
      call: "model.no_provider",
      charged: 0,
    });

    await staff.setAiAccess("organization", true);
    const restored = await modelSettings(hosted);
    await staff.setAiAccess("organization", false);
    await providers.setSource("grasp");
    const switched = await modelSettings(hosted);
    expect({
      restored: restored.models,
      switched: switched.models,
    }).toStrictEqual({
      restored: [openaiCase.model],
      switched: [graspAi.models[0].model],
    });
  });

  it("stops hosted requests when a saved source is unreadable", async () => {
    const hosted = { ...env, RUNTIME_PROFILE: "cloudflare" };
    await env.DB.prepare(
      "INSERT INTO org_settings (kind, value, updated_at) VALUES ('ai_source', 'invalid', ?)"
    )
      .bind(Date.now())
      .run();
    await expect(modelSettings(hosted)).resolves.toMatchObject({ models: [] });
  });

  // A person's key must never be reached by another member or an App,
  // even when it asks for the same model with a chat's purpose. A refused,
  // revoked or replaced key must never move a turn to another payer.
  it("uses a personal provider only for that member's own chat and separates its usage", async () => {
    const organization = await connected(openaiCase);
    const { admin: owner } = await admin();
    const other = await signedInApi(idp, "user");
    const personal = newKey();
    await adminCommands().setAiAccess("personal", true);
    const { model } = anthropicCase;
    await owner.api.personalAi.add({ provider: "anthropic", key: personal });
    await owner.api.personalAi.setChoice({
      enabled: true,
      defaultModel: model,
    });
    expect({
      own: await owner.api.chats.offered(),
      organization: await owner.api.chats.offered("organization"),
      other: await other.api.chats.offered(),
    }).toMatchObject({
      own: {
        personalAvailable: true,
        models: [
          model,
          ...featuredModels.anthropic.filter((entry) => entry !== model),
        ],
        personalModels: [
          model,
          ...featuredModels.anthropic.filter((entry) => entry !== model),
        ],
        organizationModels: [openaiCase.model],
      },
      organization: { models: [openaiCase.model] },
      other: { models: [openaiCase.model] },
    });
    const mine = workspace(env, personalWorkspaceId(owner.userId));
    const chat = await startedChat(owner, "Private chat");
    expect({
      other: await outcome(
        other.api.chats.send(chat.id, { text: "Hello.", model })
      ),
      unchosen: await outcome(
        owner.api.chats.send(chat.id, {
          text: "Hello.",
          model: openaiCase.model,
        })
      ),
    }).toStrictEqual({
      other: "agent.chat_not_found",
      unchosen: "model.not_allowed",
    });
    await plan(personal, [
      answered(anthropicCase.api, nothingToRecall),
      answered(anthropicCase.api, "Personal answer."),
    ]);
    await plan(organization, [answered(openaiCase.api, "App answer.")]);
    const turn = await askSteadily(mine, chat.id, { text: "Hello.", model });
    const app = await callOf(openaiCase.model, {
      trigger: { type: "person", userId: owner.userId },
    });
    const answer = await models(env).call(app);
    const requests = await carrying(personal);
    expect({
      chat: turn.answer,
      app: answer.text,
      requests: requests.length,
    }).toStrictEqual({
      chat: "Personal answer.",
      app: "App answer.",
      requests: 2,
    });
    const used = await recordedUsage(spendMonth(env), 2, {
      credential: "personal",
      personId: owner.userId,
    });
    expect(
      Object.fromEntries(used.map((row) => [row.purpose, row.model]))
    ).toStrictEqual({ [analysisPurpose]: model, "chat.turn": model });
  });

  it("routes explicit personal and organization credentials strictly even for the same model and exposes endpoint labels", async () => {
    const organization = await connected(openaiCase);
    const { admin: by } = await admin();
    const orgEndpoint = await by.api.aiProviders.add({
      provider: "openai-compatible",
      label: "Acme Gateway",
      baseUrl: compatibleCase.baseUrl ?? "",
      key: newKey(),
    });
    const orgCustomModel = compatibleModelRef(orgEndpoint.id, "llama-3.3-70b");
    await by.api.aiProviders.setModels({
      defaultModel: openaiCase.model,
      fallbacks: [orgCustomModel],
    });
    await adminCommands().setAiAccess("personal", true);
    const personal = newKey();
    await by.api.personalAi.add({ provider: "openai", key: personal });
    await by.api.personalAi.setChoice({
      enabled: true,
      defaultModel: openaiCase.model,
    });

    const offered = await by.api.chats.offered();
    expect(offered).toMatchObject({
      personalModels: [
        openaiCase.model,
        ...featuredModels.openai.filter((entry) => entry !== openaiCase.model),
      ],
      organizationModels: [openaiCase.model, orgCustomModel],
      endpointLabels: { [orgEndpoint.id]: "Acme Gateway" },
    });

    const mine = workspace(env, personalWorkspaceId(by.userId));
    const chat = await startedChat(by, "Mixed payer");
    await plan(organization, [
      answered(openaiCase.api, nothingToRecall),
      answered(openaiCase.api, "Organization answer."),
    ]);
    await plan(personal, [
      answered(openaiCase.api, nothingToRecall),
      answered(openaiCase.api, "Personal answer."),
    ]);

    const orgTurn = await askSteadily(mine, chat.id, {
      text: "Ask org.",
      model: openaiCase.model,
      credential: "organization",
    });
    const personalSentBefore = await carrying(personal);
    const personalBefore = personalSentBefore.length;
    const personalTurn = await askSteadily(mine, chat.id, {
      text: "Ask personal.",
      model: openaiCase.model,
      credential: "personal",
    });
    const orgSentAfter = await carrying(organization);
    const personalSentAfter = await carrying(personal);
    const orgAfter = orgSentAfter.length;
    const personalAfter = personalSentAfter.length;
    expect({
      orgAnswer: orgTurn.answer,
      personalAnswer: personalTurn.answer,
      personalBefore,
      orgAfter,
      personalAfter,
    }).toStrictEqual({
      orgAnswer: "Organization answer.",
      personalAnswer: "Personal answer.",
      personalBefore: 0,
      orgAfter: 2,
      personalAfter: 2,
    });

    // Revoked personal AI must still refuse explicit organization bypass until turned off.
    await adminCommands().setAiAccess("personal", false);
    const revokedBypass = await outcome(
      by.api.chats.send(chat.id, {
        text: "Bypass?",
        model: openaiCase.model,
        credential: "organization",
      })
    );
    await by.api.personalAi.setChoice({ enabled: false, defaultModel: null });
    const personalWhileOff = await outcome(
      by.api.chats.send(chat.id, {
        text: "Personal while off?",
        model: openaiCase.model,
        credential: "personal",
      })
    );
    expect({ revokedBypass, personalWhileOff }).toStrictEqual({
      revokedBypass: "model.personal_unavailable",
      personalWhileOff: "model.personal_unavailable",
    });
  });

  it("asks a router at a person's own endpoint, below its path, and takes the answer of whichever model it picked", async () => {
    // The organization has a key for the same host, which must stay unused.
    const organization = await connected(compatibleCase);
    const owner = await signedInApi(idp, "user");
    await adminCommands().setAiAccess("personal", true);
    const personal = newKey();
    const savedPersonal = await owner.api.personalAi.add({
      provider: "openai-compatible",
      label: "Private Router",
      baseUrl: `https://${compatibleHost}/inference/v1`,
      key: personal,
    });
    const model = compatibleModelRef(savedPersonal.id, "auto");
    await owner.api.personalAi.setChoice({
      enabled: true,
      defaultModel: model,
    });
    const [decision = "", sse = ""] = [nothingToRecall, "Routed answer."].map(
      (text) =>
        streamText(compatibleCase.api, {
          text,
          inputTokens: 1000,
          outputTokens: 100,
        }).replaceAll('"model":"model"', '"model":"maker/picked-model"')
    );
    expect(sse).toContain("maker/picked-model");
    await plan(personal, [{ sse: decision }, { sse }]);
    const onGrasp = await onGraspKey();
    const mine = workspace(env, personalWorkspaceId(owner.userId));
    const chat = await startedChat(owner, "Private chat");
    const turn = await askSteadily(mine, chat.id, { text: "Hello.", model });
    const sent = await carrying(personal);
    const others = await carrying(organization);
    expect({
      answer: turn.answer,
      organization: others.length,
      grasp: (await onGraspKey()) - onGrasp,
    }).toStrictEqual({ answer: "Routed answer.", organization: 0, grasp: 0 });
    expect(
      sent.map(({ host, path, key, body }) => ({
        host,
        path,
        key,
        model: z.object({ model: z.string() }).parse(JSON.parse(body)).model,
        // Grasp doesn't know the longest answer of what a router picks: only
        // the recall's analysis, a call of its own, sets one.
        capped: /"max_(?:completion_)?tokens"/u.test(body),
      }))
    ).toStrictEqual(
      [true, false].map((capped) => ({
        host: compatibleHost,
        path: "/inference/v1/chat/completions",
        key: personal,
        model: "auto",
        capped,
      }))
    );
    // Counted under the model asked for, at no price: Grasp knows none.
    await expect(
      recordedUsage(spendMonth(env), 2, {
        credential: "personal",
        personId: owner.userId,
      })
    ).resolves.toMatchObject(
      Array.from({ length: 2 }, () => ({
        model,
        inputTokens: 1000,
        outputTokens: 100,
        cost: 0,
        feature: null,
      }))
    );
  });

  // Grasp knows no maximum of a custom endpoint's models. What it assumes
  // must neither cut a chat's answer short nor hold down the limit someone
  // set; an explicit budget, and anything but an agent loop, stays as it was.
  it("caps an agent loop's answer at an organization's own endpoint by the call, else by the limit set for it, else not at all", async () => {
    const { admin: by } = await admin();
    const { api, baseUrl = "" } = compatibleCase;
    let endpointId: string | undefined;
    const capsOf = async (limits: { maxOutputTokens?: number }) => {
      const key = newKey();
      const saved = await by.api.aiProviders.add({
        provider: "openai-compatible",
        label: "Acme LLM",
        baseUrl,
        key,
        ...(endpointId === undefined ? {} : { id: endpointId }),
        ...limits,
      });
      endpointId = saved.id;
      const model = compatibleModelRef(saved.id, "llama-3.3-70b");
      await by.api.aiProviders.setModels({ defaultModel: model });
      await plan(
        key,
        ["One", "Two", "Three"].map((text) => answered(api, text))
      );
      const { input: _input, ...session } = await callOf(model);
      for (const maxTokens of [undefined, 500]) {
        // oxlint-disable-next-line no-await-in-loop -- sequential calls on the same planned key
        const agent = await models(env).agent({
          ...session,
          ...(maxTokens === undefined ? {} : { maxTokens }),
        });
        // oxlint-disable-next-line no-await-in-loop -- sequential calls on the same planned key
        await agent
          .stream(
            agent.model,
            normalizeContext({
              messages: [
                { role: "user", content: "Hello.", timestamp: Date.now() },
              ],
            })
          )
          .result();
      }
      await models(env).call(await callOf(model));
      return await answerCaps(key);
    };
    const unset = await capsOf({});
    const set = await capsOf({ maxOutputTokens: 32_768 });
    const most = await capsOf({ maxOutputTokens: 128_000 });
    const reset = await capsOf({});
    expect({ unset, set, reset }).toStrictEqual({
      unset: [null, 500, 8192],
      set: [32_768, 500, 8192],
      reset: [null, 500, 8192],
    });
    // Fitted into the window its prompt leaves.
    expect(most[0]).toBeGreaterThan(100_000);
    expect(most[0]).toBeLessThan(128_000);
  });

  it("caps a private chat at a person's own endpoint by the limit they set, until they clear it", async () => {
    const owner = await signedInApi(idp, "user");
    await adminCommands().setAiAccess("personal", true);
    const key = newKey();
    const saved = await owner.api.personalAi.add({
      provider: "openai-compatible",
      label: "Private Router",
      baseUrl: `https://${compatibleHost}/inference/v1`,
      key,
      maxOutputTokens: 32_768,
    });
    const model = compatibleModelRef(saved.id, "auto");
    await owner.api.personalAi.setChoice({
      enabled: true,
      defaultModel: model,
    });
    await plan(
      key,
      ["One", "Two", "Three"].flatMap((text) => [
        answered(compatibleCase.api, nothingToRecall),
        answered(compatibleCase.api, text),
      ])
    );
    const mine = workspace(env, personalWorkspaceId(owner.userId));
    const chat = await startedChat(owner, "Private chat");
    await askSteadily(mine, chat.id, { text: "First.", model });
    // A change that doesn't name the limit leaves it.
    const kept = await owner.api.personalAi.update({
      id: saved.id,
      revision: saved.revision,
      label: "Private Router",
    });
    await askSteadily(mine, chat.id, { text: "Second.", model });
    await owner.api.personalAi.update({
      id: saved.id,
      revision: kept.revision,
      label: "Private Router",
      maxOutputTokens: null,
    });
    await askSteadily(mine, chat.id, { text: "Third.", model });
    // Each answer's, after its recall's analysis, which caps its own.
    await expect(answerCaps(key)).resolves.toStrictEqual([
      2048,
      32_768,
      2048,
      32_768,
      2048,
      null,
    ]);
  });

  it("keeps a failed or revoked personal key off the organization's account even for the same model", async () => {
    const organization = await connected(anthropicCase);
    const owner = await signedInApi(idp, "user");
    await adminCommands().setAiAccess("personal", true);
    const personal = newKey();
    const { model } = anthropicCase;
    const saved = await owner.api.personalAi.add({
      provider: "anthropic",
      key: personal,
    });
    await owner.api.personalAi.setChoice({
      enabled: true,
      defaultModel: model,
    });
    const mine = workspace(env, personalWorkspaceId(owner.userId));
    // Named after its question, so its title is asked for beside the answer.
    const chat = await startedChat(owner, "Hello.");
    const question = { text: "Hello.", model };
    // Whatever the turn asks on the key is refused, in whatever order.
    await plan(
      personal,
      Array.from({ length: 3 }, () => ({ status: 401 }))
    );
    await expect(askIn(mine, chat.id, question)).resolves.toMatchObject({
      error: "model.personal_key_failed",
    });
    const titlesAsked = async () => {
      const requests = await carrying(personal);
      return requests.filter(({ body }) => body.includes("You name a chat."))
        .length;
    };
    await vi.waitFor(
      async () => {
        await expect(titlesAsked()).resolves.toBe(1);
      },
      { timeout: 10_000, interval: 20 }
    );
    const asked = await carrying(personal);
    await adminCommands().setAiAccess("personal", false);
    await expect(owner.api.chats.offered()).resolves.toMatchObject({
      personalAvailable: true,
      personalUnavailable: true,
      models: [],
    });
    await expect(
      outcome(owner.api.chats.send(chat.id, question))
    ).resolves.toBe("model.personal_unavailable");
    const ownRequests = await carrying(personal);
    const orgRequests = await carrying(organization);
    expect({
      personal: ownRequests.length - asked.length,
      titles: await titlesAsked(),
      organization: orgRequests.length,
    }).toStrictEqual({ personal: 0, titles: 1, organization: 0 });
    await owner.api.personalAi.remove(saved.id, saved.revision);
    await plan(organization, organizationAnswers(anthropicCase));
    await expect(askIn(mine, chat.id, question)).resolves.toMatchObject({
      answer: "Organization answer.",
    });
  });

  it("rechecks the personal key's revision before sending a tool result", async () => {
    const organization = await connected(anthropicCase);
    const owner = await signedInApi(idp, "user");
    await adminCommands().setAiAccess("personal", true);
    const personal = newKey();
    const { model } = anthropicCase;
    await owner.api.personalAi.add({
      provider: "anthropic",
      key: personal,
    });
    await owner.api.personalAi.setChoice({
      enabled: true,
      defaultModel: model,
    });
    const mine = workspace(env, personalWorkspaceId(owner.userId));
    const chat = await startedChat(owner, "Private chat");
    const [begun = "", rest = ""] = streamParts(anthropicCase.api, {
      ...codeStep("return 2 + 2;"),
      text: "Adding.",
      pause: { at: 3, until: Promise.resolve() },
    });
    const paused = crypto.randomUUID();
    await plan(personal, [
      answered(anthropicCase.api, nothingToRecall),
      { hold: begun, resume: { release: paused, rest } },
    ]);
    const call = watched(
      askSteadily(mine, chat.id, { text: "What is 2 + 2?", model })
    );
    onTestFinished(async () => {
      await release(paused);
      await call.done;
    });
    await answerBegun(personal, call);
    const replacement = newKey();
    await owner.api.personalAi.add({
      provider: "anthropic",
      key: replacement,
    });
    await release(paused);
    await expect(call.promise).resolves.toMatchObject({
      error: "model.personal_unavailable",
    });
    await expect(carrying(personal)).resolves.toHaveLength(2);
    await expect(carrying(replacement)).resolves.toHaveLength(0);
    await expect(carrying(organization)).resolves.toHaveLength(0);
  });

  // What a turn asks of a model goes on the key that pays for it: its
  // recall's analysis and the check of a memory too. What the Brain keeps
  // of it afterwards is the organization's, as of any turn.
  it("pays for all a turn asks on the person's own key, and notes the turn for their Brain as any", async () => {
    await connected(anthropicCase);
    const owner = await signedInApi(idp, "user");
    await adminCommands().setAiAccess("personal", true);
    const personal = newKey();
    const { model } = anthropicCase;
    await owner.api.personalAi.add({
      provider: "anthropic",
      key: personal,
    });
    await owner.api.personalAi.setChoice({
      enabled: true,
      defaultModel: model,
    });
    const mine = workspace(env, personalWorkspaceId(owner.userId));
    const text = "Answer me in Dutch from now on.";
    const chat = await startedChat(owner, "Private chat");
    await plan(personal, [
      answered(anthropicCase.api, nothingToRecall),
      {
        sse: streamText(
          anthropicCase.api,
          toolStep("remember", {
            about: "me",
            attribute: "instruction",
            value: "Answer in Dutch",
            type: "instruction",
            statement: "Answer in Dutch",
            quote: text,
          })
        ),
      },
      answered(anthropicCase.api, '{"theirs":true}'),
      answered(anthropicCase.api, "Remembered."),
    ]);
    const turn = await askSteadily(mine, chat.id, { text, model });
    const ownRequests = await carrying(personal);
    const { asked, noted } = await vi.waitFor(
      async () => {
        const events = await allEvents();
        const theirs = events.filter(
          ({ action, target }) =>
            action === "chat.turn_noted" &&
            target?.id.startsWith(`${owner.userId}/${chat.id}`) === true
        );
        expect(theirs).toHaveLength(1);
        return {
          noted: theirs,
          asked: events.filter(
            ({ action, detail }) =>
              action === "model.call" && detail.chat === chat.id
          ),
        };
      },
      { timeout: 10_000, interval: 50 }
    );
    expect({
      answer: turn.answer,
      requests: ownRequests.length,
      paid: asked.map(({ detail }) => detail.credential),
      // The note says which turn, never what was asked in it.
      saysWhat: JSON.stringify(noted).includes(text),
    }).toStrictEqual({
      answer: "Remembered.",
      requests: 4,
      paid: ["personal", "personal", "personal", "personal"],
      saysWhat: false,
    });
  });

  // A retry reuses its route, so what changed while it waited must still
  // stop it: a revoked key, or an account the organization no longer chose.
  const rateLimited = { status: 429, headers: { "retry-after": "1" } };

  it.each([
    {
      when: "staff revoke its keys after a rate limit",
      source: "own",
      first: rateLimited,
      change: async () => {
        await adminCommands().setAiAccess("organization", false);
      },
    },
    {
      when: "it switches to Grasp's AI after an answer that misses the schema",
      source: "own",
      first: answered(anthropicCase.api, "Not JSON."),
      change: async () => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
      },
    },
    {
      when: "it switches to its own keys after a rate limit on Grasp's AI",
      source: "grasp",
      first: rateLimited,
      change: async () => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("own");
        // Too little for another request: not why this one is refused.
        await adminCommands().setGraspLimit(1);
      },
    },
  ] as const)(
    "sends nothing more on the organization's earlier account when $when",
    async ({ source, first, change }) => {
      const own = await connected(anthropicCase);
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource(source);
      const key = source === "own" ? own : platformAnthropicKey;
      await plan(key, [first]);
      const before = await carrying(key);
      // Changed as the first request goes: only the retry's check sees it.
      const call = await callOf(
        source === "own" ? anthropicCase.model : graspAi.models[0].model,
        { reauthorize: change }
      );
      await expect(
        outcome(
          models(env).call({ ...call, schema: z.object({ ok: z.boolean() }) })
        )
      ).resolves.toBe("model.not_allowed");
      const sent = await carrying(key);
      expect(sent.length - before.length).toBe(1);
    }
  );

  // A turn's small calls (its title, its recall's analysis) carry what was
  // said in it, and may go out after the organization switched who pays.
  it.each([
    { from: "own", to: "grasp" },
    { from: "grasp", to: "own" },
  ] as const)(
    "keeps a turn's small calls on the payer it was admitted for once the organization switches from $from to $to",
    async ({ from, to }) => {
      await connected(anthropicCase);
      const ownSmall = newKey();
      await added(openaiCase, ownSmall);
      const { admin: by, work } = await admin();
      await by.api.aiProviders.setSmallModel(openaiCase.model);
      const small = {
        own: { key: ownSmall, model: openaiCase.model },
        grasp: { key: platformOpenAiKey, model: graspAi.small.model },
      };
      await by.api.aiProviders.setSource(from);
      const chat = await startedChat(by, "Private chat");
      const turn = await models(env).admitChat(
        {
          workspaceId: personalWorkspaceId(by.userId),
          agentId: chatAgentId,
          chatId: chatIdSchema.parse(chat.id),
          personId: by.userId,
          via: "web",
          ownChat: true,
        },
        { model: undefined },
        [],
        { staff: false }
      );
      const said = `Said in the turn: ${crypto.randomUUID()}`;
      const call = {
        input: said,
        purpose: "chat.title",
        trigger: newPerson(),
        work,
      };
      await plan(small[from].key, [answered(openaiCase.api, "A title.")]);
      const before = await models(env).smallInTurn(turn, call);
      await by.api.aiProviders.setSource(to);
      const switched = await outcome(models(env).smallInTurn(turn, call));
      const sentInTurn = await carrying(said);
      // A call of no turn's goes to whoever pays now.
      await plan(small[to].key, [answered(openaiCase.api, "A title.")]);
      const unpinned = await models(env).smallInTurn(null, call);
      const sent = await carrying(said);
      expect({
        before: before.model,
        switched,
        sentInTurn: sentInTurn.map(({ key }) => key),
        unpinned: unpinned.model,
        sent: sent.map(({ key }) => key),
      }).toStrictEqual({
        before: small[from].model,
        switched: "model.not_allowed",
        sentInTurn: [small[from].key],
        unpinned: small[to].model,
        sent: [small[from].key, small[to].key],
      });
    }
  );

  // Taking the hold waits on the database. A switch of who pays that lands
  // in that wait must still stop the request, and free what it held.
  it.each([
    { when: "its first request", replies: [], switchAt: 1 },
    { when: "a retry", replies: [rateLimited], switchAt: 2 },
  ])(
    "sends nothing on Grasp's key when the organization switches to its own while $when waits for its hold",
    async ({ replies, switchAt }) => {
      await drizzle(env.DB).delete(graspAiRequests);
      await connected(anthropicCase);
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      await plan(platformAnthropicKey, replies);
      let holds = 0;
      const switching = afterHold(env.DB, async () => {
        holds += 1;
        if (holds === switchAt) {
          await by.api.aiProviders.setSource("own");
        }
      });
      const before = await onGraspKey();
      const { input: _input, ...session } = await callOf(
        graspAi.models[0].model
      );
      const agent = await models({ ...env, DB: switching }).agent(session);
      const answer = await agent
        .stream(
          agent.model,
          normalizeContext({
            messages: [
              { role: "user", content: "Hello.", timestamp: Date.now() },
            ],
          })
        )
        .result();
      const rows = await drizzle(env.DB).select().from(graspAiRequests);
      expect({
        failure: modelFailureOf(answer.errorMessage),
        sent: (await onGraspKey()) - before,
        holds: rows.map(({ state, heldNanos }) => ({ state, heldNanos })),
      }).toStrictEqual({
        failure: "model.not_allowed",
        sent: replies.length,
        holds: Array.from({ length: switchAt }, () => ({
          state: "refused",
          heldNanos: 0,
        })),
      });
    }
  );

  describe("an organization's own keys", () => {
    it("keeps a key only in connect, sealed, and never logs, stores or answers it in core", async () => {
      const spies = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      const key = newKey();
      const { admin: by } = await admin();

      const saved = await by.api.aiProviders.add({ provider: "openai", key });
      await by.api.aiProviders.setModels({ defaultModel: openaiCase.model });
      await plan(key, [answered("openai-responses", "Hello.")]);
      await models(env).call(await callOf(openaiCase.model));
      const listing = await by.api.aiProviders.list();
      const sealed = await connectDb()
        .prepare("SELECT * FROM ai_provider_keys")
        .all();

      expect(listing.providers).toMatchObject([
        { provider: "openai", mask: `…${key.slice(-4)}` },
      ]);
      expect(sealed.results).toHaveLength(1);
      // Nowhere: not what core answered, not connect's database, not
      // core's, not the audit log, not core's logs.
      const everywhere = JSON.stringify([
        saved,
        listing,
        sealed.results,
        await coreDatabaseText(),
        await allEvents(),
        spies.map((spy) => spy.mock.calls),
      ]);
      expect(everywhere).not.toContain(key);
    });

    it("checks a key with its provider before keeping it: a refused one is kept nowhere, and its refusal quotes nothing", async () => {
      const spies = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      const { admin: by } = await admin();
      const kept = newKey();
      await by.api.aiProviders.add({ provider: "openai", key: kept });
      const wrong = newKey();
      const forbidden = newKey();
      await planChecks(wrong, [{ status: 401 }]);
      await planChecks(forbidden, [{ status: 403 }]);

      const failures = await Promise.all(
        [wrong, forbidden].map(async (key) => {
          try {
            await by.api.aiProviders.add({ provider: "openai", key });
          } catch (error) {
            return error;
          }
          return null;
        })
      );
      const listing = await by.api.aiProviders.list();
      const sealed = await connectDb()
        .prepare("SELECT * FROM ai_provider_keys")
        .all();
      const sent = await Promise.all(
        [wrong, forbidden].map(async (key) => [
          ...(await checksCarrying(key)),
          ...(await carrying(key)),
        ])
      );

      expect({
        refused: failures.map((failure) => aiProviderErrors.codeOf(failure)),
        masks: listing.providers.map(({ mask }) => mask),
        sent: sent.map((requests) =>
          requests.map(({ host, method, path }) => `${method} ${host}${path}`)
        ),
      }).toStrictEqual({
        // A 403 alone says nothing of the key: it couldn't be checked.
        refused: ["ai_provider.key_refused", "ai_provider.check_unavailable"],
        masks: [`…${kept.slice(-4)}`],
        // The check alone: no prompt, and nothing after it.
        sent: [
          ["GET api.openai.com/v1/models"],
          ["GET api.openai.com/v1/models"],
        ],
      });
      const everywhere = JSON.stringify([
        failures.map(String),
        failures.map((failure) =>
          failure instanceof Error ? failure.message : null
        ),
        listing,
        sealed.results,
        await coreDatabaseText(),
        await allEvents(),
        spies.map((spy) => spy.mock.calls),
      ]);
      expect(everywhere).not.toContain(wrong);
      expect(everywhere).not.toContain(forbidden);
    });

    it("calls a key it could not check unchecked, never wrong, keeps nothing of it and follows no redirect", async () => {
      const { admin: by } = await admin();
      const kept = newKey();
      await by.api.aiProviders.add({ provider: "anthropic", key: kept });
      const replies: PlannedReply[] = [
        { status: 503 },
        { status: 500 },
        { status: 429 },
        // A sign-in page or a proxy's answer: a 200 that lists no models.
        { status: 200, body: { page: "Sign in" } },
        // Followed, it would reach a host the fake serves, and be seen.
        { redirect: "https://api.openai.com/v1/models" },
      ];
      const keys = replies.map(() => newKey());
      await Promise.all(
        keys.map(async (key, index) => {
          const reply = replies[index];
          if (reply !== undefined) {
            await planChecks(key, [reply]);
          }
        })
      );

      const refused = await Promise.all(
        keys.map(
          async (key) =>
            await outcome(
              by.api.aiProviders.add({ provider: "anthropic", key })
            )
        )
      );
      const { providers } = await by.api.aiProviders.list();
      const sent = await Promise.all(
        keys.map(async (key) => [
          ...(await checksCarrying(key)),
          ...(await carrying(key)),
        ])
      );

      expect({
        refused,
        masks: providers.map(({ mask }) => mask),
        sent: sent.map((requests) => requests.map(({ host }) => host)),
      }).toStrictEqual({
        refused: keys.map(() => "ai_provider.check_unavailable"),
        masks: [`…${kept.slice(-4)}`],
        sent: keys.map(() => ["api.anthropic.com"]),
      });
    });

    it("keeps the key where its model can't be set, and sets one when the key is saved again", async () => {
      const { admin: by } = await admin();
      await env.DB.prepare(
        "CREATE TRIGGER ai_models_down BEFORE INSERT ON org_settings WHEN NEW.kind = 'ai_models' BEGIN SELECT RAISE(ABORT, 'down'); END"
      ).run();

      const failed = await outcome(
        by.api.aiProviders.add({ provider: "openai", key: newKey() })
      );
      const kept = await by.api.aiProviders.list();
      await env.DB.prepare("DROP TRIGGER ai_models_down").run();
      const again = await by.api.aiProviders.add({
        provider: "openai",
        key: newKey(),
      });

      expect({
        failed,
        kept: kept.providers.map(({ provider }) => provider),
        chosen: kept.choice?.defaultModel ?? null,
        added: again.addedModel?.model,
      }).toStrictEqual({
        failed: "ai_provider.model_setup_failed",
        kept: ["openai"],
        chosen: null,
        added: featuredModels.openai[0],
      });
    });

    it("saves a key its provider won't let list models, and says it wasn't checked", async () => {
      const { admin: by } = await admin();
      const restricted = newKey();
      await planChecks(restricted, [
        {
          status: 403,
          body: {
            error: { message: "Missing scopes: api.model.read." },
          },
        },
      ]);

      const saved = await by.api.aiProviders.add({
        provider: "openai",
        key: restricted,
      });
      const { providers } = await by.api.aiProviders.list();

      expect({
        checked: saved.checked,
        masks: providers.map(({ mask }) => mask),
      }).toStrictEqual({
        checked: false,
        masks: [`…${restricted.slice(-4)}`],
      });
    });

    it("never sends a provider a key that is plainly another's", async () => {
      const { admin: by } = await admin();
      const key = `sk-ant-${newKey()}`;

      const refused = await outcome(
        by.api.aiProviders.add({ provider: "openai", key })
      );
      const { providers } = await by.api.aiProviders.list();

      expect({
        refused,
        providers,
        sent: [...(await checksCarrying(key)), ...(await carrying(key))],
      }).toStrictEqual({
        refused: "ai_provider.key_other_provider",
        providers: [],
        sent: [],
      });
    });

    it.each(["saved", "removed", "first saved"] as const)(
      "leaves a key %s while a slow check ran as it is",
      async (meanwhile) => {
        const { admin: by } = await admin();
        const existing =
          meanwhile === "first saved"
            ? undefined
            : await by.api.aiProviders.add({
                provider: "openai",
                key: newKey(),
              });
        const slow = newKey();
        const name = `check-${crypto.randomUUID()}`;
        await planChecks(slow, [{ release: name }]);
        const adding = watched(
          by.api.aiProviders.add({ provider: "openai", key: slow })
        );
        onTestFinished(async () => {
          await release(name);
          await adding.done;
        });
        await vi.waitFor(
          async () => {
            await expect(checksCarrying(slow)).resolves.toHaveLength(1);
          },
          { timeout: 10_000, interval: 20 }
        );

        const newer = newKey();
        await (meanwhile === "removed" && existing !== undefined
          ? by.api.aiProviders.remove(existing.id)
          : by.api.aiProviders.add({ provider: "openai", key: newer }));
        await release(name);
        const late = await adding.done;
        const { providers } = await by.api.aiProviders.list();

        expect({
          late,
          masks: providers.map(({ mask }) => mask),
        }).toStrictEqual({
          late: "ai_provider.key_changed",
          masks: meanwhile === "removed" ? [] : [`…${newer.slice(-4)}`],
        });
      }
    );

    it("keeps a checked key once, and starts the organization's models with the first provider's first featured model alone", async () => {
      const { admin: by } = await admin();

      const first = await by.api.aiProviders.add({
        provider: "openai",
        key: newKey(),
      });
      const afterFirst = await by.api.aiProviders.list();
      const second = await by.api.aiProviders.add({
        provider: "anthropic",
        key: newKey(),
      });
      const afterSecond = await by.api.aiProviders.list();
      // A new key for a provider leaves the choice as it is too.
      await by.api.aiProviders.setModels({
        defaultModel: first.addedModel?.model ?? "",
        fallbacks: [],
      });
      const replaced = await by.api.aiProviders.add({
        provider: "anthropic",
        key: newKey(),
      });
      const afterReplaced = await by.api.aiProviders.list();
      const sealed = await connectDb()
        .prepare("SELECT provider FROM ai_provider_keys ORDER BY provider")
        .all<{ provider: string }>();

      expect({
        added: [first, second, replaced].map(
          ({ addedModel }) => addedModel?.model ?? null
        ),
        choices: [afterFirst, afterSecond, afterReplaced].map(
          ({ choice }) => choice
        ),
        sealed: sealed.results.map(({ provider }) => provider),
      }).toStrictEqual({
        // A second provider joins nothing until an admin chooses its model.
        added: [featuredModels.openai[0], null, null],
        choices: [
          { defaultModel: featuredModels.openai[0], fallbacks: [] },
          { defaultModel: featuredModels.openai[0], fallbacks: [] },
          { defaultModel: featuredModels.openai[0], fallbacks: [] },
        ],
        sealed: ["anthropic", "openai"],
      });
    });

    it("refuses a custom endpoint on a private, internal, metadata or plain-HTTP address, and keeps nothing", async () => {
      const { admin: by } = await admin();
      const refused = await Promise.all(
        [
          "http://llm.acme-ai.test/v1",
          "https://169.254.169.254/latest",
          "https://metadata.google.internal/v1",
          "https://10.0.0.8/v1",
          "https://127.0.0.1/v1",
          "https://localhost/v1",
          "https://models.internal/v1",
          "https://[::1]/v1",
          "https://127.0.0.1.nip.io/v1",
          "https://169-254-169-254.acme-ai.test/v1",
          "https://llm.acme-ai.test:8443/v1",
          `https://${["user", "pass"].join(":")}@llm.acme-ai.test/v1`,
        ].map(
          async (baseUrl) =>
            await outcome(
              by.api.aiProviders.add({
                provider: "openai-compatible",
                label: "Local",
                key: newKey(),
                baseUrl,
              })
            )
        )
      );
      const { providers } = await by.api.aiProviders.list();

      expect(new Set(refused)).toStrictEqual(
        new Set(["ai_provider.endpoint_refused"])
      );
      expect(providers).toStrictEqual([]);
    });

    it("sends a custom endpoint's key only to the base URL it was added with, asking its model by its own name", async () => {
      const { key, model } = await connectCase(compatibleCase);
      await plan(key, [answered("openai-completions", "Hello from Llama.")]);

      const answer = await models(env).call(await callOf(model));

      expect(answer.text).toBe("Hello from Llama.");
      const [request] = await carrying(key);
      const asked: unknown = JSON.parse(request?.body ?? "{}");
      expect({ path: request?.path, asked }).toMatchObject({
        path: "/v1/chat/completions",
        asked: { model: "llama-3.3-70b" },
      });
      await expect(placesOf(key)).resolves.toStrictEqual(
        onlyAt(compatibleCase)
      );
    });

    it("supports multiple custom endpoints with independent routing, metadata edits, health status, and pruning", async () => {
      const { admin: by } = await admin();
      const firstKey = newKey();
      const secondKey = newKey();
      const first = await by.api.aiProviders.add({
        provider: "openai-compatible",
        label: "Azure EU",
        baseUrl: `https://${compatibleHost}/azure/v1`,
        key: firstKey,
        maxOutputTokens: 4096,
      });
      const second = await by.api.aiProviders.add({
        provider: "openai-compatible",
        label: "Local vLLM",
        baseUrl: `https://${compatibleHost}/vllm/v1`,
        key: secondKey,
      });
      const firstModel = compatibleModelRef(first.id, "gpt-eu");
      const secondModel = compatibleModelRef(second.id, "llama-3.3-70b");
      await by.api.aiProviders.setModels({
        defaultModel: firstModel,
        fallbacks: [secondModel],
      });

      const updated = await by.api.aiProviders.update({
        id: first.id,
        revision: first.revision,
        label: "Azure West EU",
        maxOutputTokens: 8192,
      });
      expect(updated).toMatchObject({
        id: first.id,
        label: "Azure West EU",
        maxOutputTokens: 8192,
        mask: first.mask,
      });

      await plan(firstKey, [answered("openai-completions", "From Azure.")]);
      await plan(secondKey, [{ status: 401 }]);
      const fromFirst = await models(env).call(await callOf(firstModel));
      const fromSecond = await outcome(
        models(env).call(await callOf(secondModel))
      );
      const listed = await by.api.aiProviders.list();
      const firstListed = listed.providers.find(({ id }) => id === first.id);
      const secondListed = listed.providers.find(({ id }) => id === second.id);

      const [firstRequests, secondRequests] = await Promise.all([
        carrying(firstKey),
        carrying(secondKey),
      ]);
      // Removing the second endpoint drops only its model from the choice.
      await by.api.aiProviders.remove(second.id);
      const afterRemove = await by.api.aiProviders.list();

      expect({
        fromFirst: fromFirst.text,
        fromSecond,
        firstOk: typeof firstListed?.status?.lastOkAt,
        firstFailure: firstListed?.status?.lastFailure,
        secondFailure: secondListed?.status?.lastFailure,
        firstPath: firstRequests[0]?.path,
        secondPath: secondRequests[0]?.path,
        choice: afterRemove.choice,
        remainingIds: afterRemove.providers.map(({ id }) => id),
      }).toStrictEqual({
        fromFirst: "From Azure.",
        fromSecond: "model.provider_key_failed",
        firstOk: "number",
        firstFailure: null,
        secondFailure: "auth",
        firstPath: "/azure/v1/chat/completions",
        secondPath: "/vllm/v1/chat/completions",
        choice: { defaultModel: firstModel, fallbacks: [] },
        remainingIds: [first.id],
      });
    });

    it("fails every call as having no provider while none is connected, and while none of its models is chosen", async () => {
      const noProvider = await outcome(
        models(env).call(await callOf(openaiCase.model))
      );
      await added(openaiCase, newKey());
      await forgetChoice();
      const noModel = await outcome(
        models(env).call(await callOf(openaiCase.model))
      );

      expect({ noProvider, noModel }).toStrictEqual({
        noProvider: "model.no_provider",
        noModel: "model.no_provider",
      });
    });

    it("refuses a model the organization didn't choose once it connected a provider, and one of a provider it didn't connect", async () => {
      await connected(openaiCase);

      const unchosen = await outcome(
        models(env).call(await callOf("openai/gpt-5-mini"))
      );
      const unconnected = await outcome(
        models(env).call(await callOf(anthropicCase.model))
      );

      expect({ unchosen, unconnected }).toStrictEqual({
        unchosen: "model.not_allowed",
        unconnected: "model.not_allowed",
      });
    });

    it("drops a removed provider's models from the choice for good, its default none until an admin chooses another", async () => {
      const openaiSaved = await added(openaiCase, newKey());
      const anthropicSaved = await added(anthropicCase, newKey());
      const { admin: by } = await admin();
      await by.api.aiProviders.setModels({
        defaultModel: anthropicCase.model,
        fallbacks: [openaiCase.model],
      });

      const choiceNow = async () => {
        const { choice } = await by.api.aiProviders.list();
        return choice;
      };
      await by.api.aiProviders.remove(openaiSaved.id);
      const fallbackGone = await choiceNow();
      await by.api.aiProviders.remove(anthropicSaved.id);
      const defaultGone = await choiceNow();
      // Connected again, neither comes back: the choice was changed, not
      // only read without them. The first added starts it on its first
      // model; the second adds nothing.
      await added(openaiCase, newKey());
      await added(anthropicCase, newKey());
      const reconnected = await choiceNow();
      await by.api.aiProviders.setModels({
        defaultModel: openaiCase.model,
        fallbacks: [],
      });

      expect({ fallbackGone, defaultGone, reconnected }).toStrictEqual({
        fallbackGone: { defaultModel: anthropicCase.model, fallbacks: [] },
        defaultGone: { defaultModel: null, fallbacks: [] },
        reconnected: {
          defaultModel: featuredModels.openai[0],
          fallbacks: [],
        },
      });
      await expect(choiceNow()).resolves.toStrictEqual({
        defaultModel: openaiCase.model,
        fallbacks: [],
      });
    });

    it("prunes a removed provider's models from a choice another admin saved meanwhile, never overwriting it", async () => {
      const mistralCase = providerCases.find(
        ({ provider }) => provider === "mistral"
      );
      if (mistralCase === undefined) {
        throw new TypeError("Expected Mistral's case");
      }
      const openaiSaved = await added(openaiCase, newKey());
      await added(anthropicCase, newKey());
      await added(mistralCase, newKey());
      const { admin: by } = await admin();
      await by.api.aiProviders.setModels({
        defaultModel: openaiCase.model,
        fallbacks: [anthropicCase.model],
      });
      const other = await signedInApi(idp, "admin");
      const saved = {
        defaultModel: anthropicCase.model,
        fallbacks: [mistralCase.model],
      };
      // The other admin saves after the removal read the choice and
      // before it wrote: as it asks connect which providers are left.
      const real = env.CONNECT;
      let between = true;
      env.CONNECT = new Proxy(real, {
        get: (target, name) => {
          if (name === "aiProviderRoutes") {
            return async () => {
              if (between) {
                between = false;
                await other.api.aiProviders.setModels(saved);
              }
              return await real.aiProviderRoutes();
            };
          }
          // Any other method as connect has it: an RPC stub binds nothing.
          const method: unknown = Reflect.get(target, name);
          if (typeof method !== "function") {
            return method;
          }
          return async (...args: unknown[]): Promise<unknown> =>
            await Reflect.apply(method, target, args);
        },
      });
      try {
        await by.api.aiProviders.remove(openaiSaved.id);
      } finally {
        env.CONNECT = real;
      }

      const { choice } = await by.api.aiProviders.list();
      expect({ interleaved: !between, choice }).toStrictEqual({
        interleaved: true,
        choice: saved,
      });
    });

    it("adds, tests, uses, replaces and removes a key", async () => {
      const { admin: by } = await admin();
      const first = newKey();
      const second = newKey();
      await plan(first, [
        answered("anthropic-messages", "OK"),
        answered("anthropic-messages", "Hello."),
      ]);
      await plan(second, [answered("anthropic-messages", "Hello again.")]);

      const savedFirst = await by.api.aiProviders.add({
        provider: "anthropic",
        key: first,
      });
      const tested = await by.api.aiProviders.test(savedFirst.id);
      await by.api.aiProviders.setModels({ defaultModel: anthropicCase.model });
      const used = await models(env).call(await callOf(anthropicCase.model));
      const savedSecond = await by.api.aiProviders.add({
        provider: "anthropic",
        key: second,
      });
      const replaced = await models(env).call(
        await callOf(anthropicCase.model)
      );
      const { providers } = await by.api.aiProviders.list();
      await by.api.aiProviders.remove(savedSecond.id);
      const removed = await outcome(
        models(env).call(await callOf(anthropicCase.model))
      );
      const kept = await connectDb()
        .prepare("SELECT * FROM ai_provider_keys")
        .all();

      expect(tested).toStrictEqual({
        ok: true,
        model: "anthropic/claude-haiku-5-5",
      });
      expect([used.text, replaced.text, removed]).toStrictEqual([
        "Hello.",
        "Hello again.",
        "model.no_provider",
      ]);
      expect(providers[0]?.status?.lastOkAt).toBeTypeOf("number");
      const [withFirst, withSecond] = await Promise.all([
        carrying(first),
        carrying(second),
      ]);
      expect({
        first: withFirst.length,
        second: withSecond.length,
        kept: kept.results.length,
      }).toStrictEqual({ first: 2, second: 1, kept: 0 });
    });

    it("removes only the save it names: a key another admin saved since stays", async () => {
      const { admin: by } = await admin();
      const tried = await by.api.aiProviders.add({
        provider: "anthropic",
        key: newKey(),
      });
      // Another key lands while the first one's test runs (another
      // admin's, from another tab); the same millisecond would read as
      // the same save.
      await vi.waitFor(() => {
        expect(Date.now()).toBeGreaterThan(tried.updatedAt);
      });
      const replaced = await by.api.aiProviders.add({
        provider: "anthropic",
        key: newKey(),
      });

      await by.api.aiProviders.remove(tried.id, tried.revision);
      const afterStale = await by.api.aiProviders.list();
      await by.api.aiProviders.remove(replaced.id, replaced.revision);
      const afterOwn = await by.api.aiProviders.list();

      expect({
        stale: afterStale.providers.map(({ mask }) => mask),
        own: afterOwn.providers.length,
      }).toStrictEqual({
        stale: [replaced.mask],
        own: 0,
      });
    });

    it("audits each change in the admin's name, and the test as a call through the gateway, never with the key", async () => {
      const { admin: by } = await admin();
      const key = newKey();
      await plan(key, [answered("anthropic-messages", "OK")]);

      const addedFirst = await by.api.aiProviders.add({
        provider: "anthropic",
        key,
      });
      await by.api.aiProviders.test(addedFirst.id);
      await by.api.aiProviders.setModels({ defaultModel: anthropicCase.model });
      const replacedKey = await by.api.aiProviders.add({
        provider: "anthropic",
        key: newKey(),
      });
      await by.api.aiProviders.remove(replacedKey.id);

      const events = await auditedFor(by.userId, 8);
      // Connect records a key's changes in its own outbox, core the rest
      // in its: the log has them all, each in its own outbox's order. The
      // first key started the choice on its model, and the removal took
      // the model out of it: changes of their own.
      expect(
        events
          .filter(({ action }) => action.startsWith("ai_provider."))
          .map(({ action, source }) => `${source} ${action}`)
          .toSorted()
      ).toStrictEqual([
        "connect ai_provider.added",
        "connect ai_provider.removed",
        "connect ai_provider.replaced",
        "core ai_provider.models_set",
        "core ai_provider.models_set",
        "core ai_provider.models_set",
        "core ai_provider.tested",
      ]);
      expect(
        events
          .filter(({ source }) => source === "connect")
          .map(({ action }) => action)
      ).toStrictEqual([
        "ai_provider.added",
        "ai_provider.replaced",
        "ai_provider.removed",
      ]);
      expect(
        events.find(({ action }) => action === "model.call")
      ).toMatchObject({
        model: { provider: "anthropic", model: "claude-haiku-5-5" },
        detail: {
          purpose: "ai_provider.test",
          transport: "connect",
          credential: "organization",
          platform: "provider_test",
        },
      });
      expect(JSON.stringify(events)).not.toContain(key);
    });

    it("offers each connected provider's models to choose from, and takes any of them as the default", async () => {
      const { admin: by } = await admin();
      await added(openaiCase, newKey());
      await added(compatibleCase, newKey());

      const { providers } = await by.api.aiProviders.list();
      const offered = Object.fromEntries(
        providers.map(({ provider, models: each }) => [provider, each])
      );
      const openai = offered.openai ?? [];
      const last = openai.at(-1)?.model ?? "";
      await by.api.aiProviders.setModels({
        defaultModel: last,
        fallbacks: [openaiCase.model],
      });
      const { choice } = await by.api.aiProviders.list();

      expect(openai.map(({ model }) => model)).toContain(openaiCase.model);
      expect(
        openai.filter(
          ({ model, name }) => !model.startsWith("openai/") || name === ""
        )
      ).toStrictEqual([]);
      // A custom endpoint's models are named by the organization.
      expect(offered["openai-compatible"]).toStrictEqual([]);
      expect(choice).toStrictEqual({
        defaultModel: last,
        fallbacks: last === openaiCase.model ? [] : [openaiCase.model],
      });
    });

    it("offers every provider's models before it is connected, the ones most choose among them", async () => {
      const { admin: by } = await admin();

      const { providers, offered } = await by.api.aiProviders.list();
      const catalog = new Map<string, string[]>(
        offered.map(({ provider, models: each }) => [
          provider,
          each.map(({ model }) => model),
        ])
      );

      expect(providers).toStrictEqual([]);
      // A custom endpoint's models are named by the organization.
      expect(catalog.get("openai-compatible")).toStrictEqual([]);
      // Every model an admin is offered first is one the gateway can call.
      expect(
        Object.entries(featuredModels).flatMap(([provider, featured]) =>
          featured.filter(
            (model) => !(catalog.get(provider) ?? []).includes(model)
          )
        )
      ).toStrictEqual([]);
    });

    it("takes a model for small tasks from the organization's own admins only, one a connected provider still offers, or Automatic, on record in the admin's name", async () => {
      const { admin: by } = await admin();
      await added(openaiCase, newKey());
      await forgetChoice();
      const member = await signedInApi(idp, "user");

      const refused = {
        byMember: await outcome(
          member.api.aiProviders.setSmallModel(openaiCase.model)
        ),
        notConnected: await outcome(
          by.api.aiProviders.setSmallModel(anthropicCase.model)
        ),
        notOffered: await outcome(
          by.api.aiProviders.setSmallModel("openai/gpt-0-retired")
        ),
        // What the page's own types would never send.
        unknown: await outcome(
          by.api.aiProviders.setSmallModel(z.custom<string>().parse(""))
        ),
      };
      await by.api.aiProviders.setSmallModel(openaiCase.model);
      // The same choice again changes nothing, and records nothing.
      await by.api.aiProviders.setSmallModel(openaiCase.model);
      const { small } = await by.api.aiProviders.list();
      await by.api.aiProviders.setSmallModel(null);

      const set = async () => {
        const audited = await auditedFor(by.userId, 1);
        return audited
          .filter(({ action }) => action === "ai_provider.small_model_set")
          .map(({ detail }) => detail);
      };
      await vi.waitFor(
        async () => {
          await expect(set()).resolves.toHaveLength(2);
        },
        { timeout: 10_000, interval: 50 }
      );
      expect({ refused, small, set: await set() }).toStrictEqual({
        refused: {
          byMember: "role.forbidden",
          notConnected: "ai_provider.model_unavailable",
          notOffered: "ai_provider.model_unavailable",
          unknown: "ai_provider.invalid",
        },
        // No default chosen yet: Automatic has no model to go to.
        small: { chosen: openaiCase.model, usable: true, automatic: null },
        set: [{ model: openaiCase.model }, { model: "automatic" }],
      });
    });

    it("lets only the organization's admins read its providers, and its own admins change them", async () => {
      const member = await signedInApi(idp, "user");
      const key = newKey();

      const adding = await outcome(
        member.api.aiProviders.add({ provider: "openai", key })
      );
      const listed = await outcome(member.api.aiProviders.list());

      expect({
        added: adding,
        listed,
        checked: [...(await checksCarrying(key)), ...(await carrying(key))],
      }).toStrictEqual({
        added: "role.forbidden",
        listed: "role.forbidden",
        // Refused before a check: the provider never saw it.
        checked: [],
      });
    });

    it("refuses a key change from an admin demoted since their session was checked", async () => {
      const key = newKey();
      const { admin: by } = await admin();
      const savedOpenai = await by.api.aiProviders.add({
        provider: "openai",
        key,
      });
      await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
        .bind(by.userId)
        .run();

      const refusedKey = newKey();
      const adding = await outcome(
        by.api.aiProviders.add({ provider: "anthropic", key: refusedKey })
      );
      const removing = await outcome(by.api.aiProviders.remove(savedOpenai.id));
      const kept = await connectDb()
        .prepare("SELECT provider FROM ai_provider_keys")
        .all<{ provider: string }>();

      expect({
        adding,
        removing,
        checked: [
          ...(await checksCarrying(refusedKey)),
          ...(await carrying(refusedKey)),
        ],
      }).toStrictEqual({
        adding: "role.forbidden",
        removing: "role.forbidden",
        checked: [],
      });
      expect(kept.results.map(({ provider }) => provider)).toStrictEqual([
        "openai",
      ]);
    });

    it("keeps nothing for an admin demoted while their key was being checked", async () => {
      const { admin: by } = await admin();
      const key = newKey();
      const name = `check-${crypto.randomUUID()}`;
      await planChecks(key, [{ release: name }]);

      const adding = watched(
        by.api.aiProviders.add({ provider: "openai", key })
      );
      onTestFinished(async () => {
        await release(name);
        await adding.done;
      });
      await vi.waitFor(
        async () => {
          await expect(checksCarrying(key)).resolves.toHaveLength(1);
        },
        { timeout: 10_000, interval: 20 }
      );
      await env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?")
        .bind(by.userId)
        .run();
      await release(name);
      const refused = await adding.done;
      const kept = await connectDb()
        .prepare("SELECT provider FROM ai_provider_keys")
        .all();
      const choice = await env.DB.prepare(
        "SELECT value FROM org_settings WHERE kind = 'ai_models'"
      ).all();

      expect({
        refused,
        kept: kept.results,
        choice: choice.results,
      }).toStrictEqual({ refused: "role.forbidden", kept: [], choice: [] });
    });

    it("answers a save the database refuses as a failure that quotes nothing of what was written", async () => {
      const spies = [
        vi.spyOn(console, "log"),
        vi.spyOn(console, "warn"),
        vi.spyOn(console, "error"),
      ];
      const key = newKey();
      const marker = "QUOTED:";
      const { admin: by } = await admin();
      // A database error quotes its query's values: here the sealed key
      // and its mask, behind the marker.
      await connectDb()
        .prepare(
          `CREATE TRIGGER quoting_refusal BEFORE INSERT ON ai_provider_keys BEGIN SELECT RAISE(ABORT, '${marker}' || NEW.sealed || ' ' || NEW.mask); END`
        )
        .run();
      let failure: unknown;
      try {
        await by.api.aiProviders.add({ provider: "openai", key });
      } catch (error) {
        failure = error;
      } finally {
        await connectDb().prepare("DROP TRIGGER quoting_refusal").run();
      }

      expect(aiProviderErrors.codeOf(failure)).toBe("ai_provider.failed");
      const everywhere = JSON.stringify([
        String(failure),
        failure instanceof Error ? failure.message : null,
        spies.map((spy) => spy.mock.calls),
        await coreDatabaseText(),
      ]);
      // The key, or its mask as written (`…` and its last four): four hex
      // characters alone turn up in the database's own text by chance.
      expect(everywhere).not.toContain(marker);
      expect(everywhere).not.toContain(key);
      expect(everywhere).not.toContain(`…${key.slice(-4)}`);
    });

    it("lets Grasp staff read and add providers as an admin, and audits each ask, naming nothing they hold", async () => {
      const key = newKey();
      const { admin: by } = await admin();
      await by.api.aiProviders.add({ provider: "openai", key });
      const { core } = await openRpc(
        await signedIn(idp, "grasp-staff", staffPerson())
      );
      const staff = core.authenticate();
      const { userId } = await staff.whoami();

      const listing = await outcome(staff.aiProviders.list());
      const staffKey = newKey();
      const adding = await outcome(
        staff.aiProviders.add({ provider: "anthropic", key: staffKey })
      );

      expect({ listing, adding }).toStrictEqual({
        listing: "ok",
        adding: "ok",
      });
      const audited = await auditedFor(userId, 2);
      const views = audited.filter(({ action }) => action === "staff.accessed");
      expect(views.map(({ detail }) => detail.surface)).toStrictEqual(
        expect.arrayContaining(["aiProviders.list", "aiProviders.add"])
      );
      for (const held of [key, staffKey]) {
        expect(JSON.stringify(views)).not.toContain(held);
        expect(JSON.stringify(views)).not.toContain(`…${held.slice(-4)}`);
      }
    });
  });

  describe("Grasp's own work for the organization", () => {
    it("reads who does the work someone says isn't theirs with the organization's default model", async () => {
      await holdAlarm();
      const store = onboardingStore(env);
      // The team's map is drawn before the organization connects its own
      // provider, as an onboarding that began on Grasp's models.
      const ids = await team(["lea", "max", "mia", "mo", "pim"]);
      await mapped(ids);
      const works = await store.teamWorks(ids.team);
      const tickets = works.find(({ name }) => name === "handling new tickets");
      const rota = works.find(({ name }) => name === "planning the rota");
      if (tickets === undefined || rota === undefined) {
        throw new Error("Expected the team's map");
      }
      await agree(ids.max, [
        fact("x1", "who", "Pim handles the new tickets, not Max."),
        fact("x2", "work", "Max plans the rota with Lea."),
      ]);
      const key = await connected(openaiCase);
      await plan(key, [
        answered(
          openaiCase.api,
          JSON.stringify({ does: rota.id, person: ids.pim })
        ),
      ]);

      await store.drawNext();

      const drawn = await store.teamWorks(ids.team);
      const sent = await carrying(key);
      expect({
        models: sent.map(
          ({ body }) =>
            z.object({ model: z.string() }).parse(JSON.parse(body)).model
        ),
        ticketsByPim: drawn
          .find(({ id }) => id === tickets.id)
          ?.doers.includes(ids.pim),
      }).toStrictEqual({ models: ["gpt-5.4"], ticketsByPim: true });
    });

    it("arranges the company's teams into regions with the organization's default model", async () => {
      // Arranged here, as the store's alarm would, never by itself: held
      // before the key is connected, so an alarm the last test's end let
      // go of can't send this test's key a call of its own.
      await holdAlarm();
      const key = await connected(openaiCase);
      const { admin: by } = await admin();
      const tag = unique();
      await by.api.onboarding.saveRoster(
        await teamsMade({
          teams: [
            { id: `sales-${tag}`, name: "Sales", lead: null },
            { id: `support-${tag}`, name: "Support", lead: null },
          ],
          people: [
            {
              id: `ann-${tag}`,
              name: "Ann Example",
              team: `sales-${tag}`,
              title: "Account manager",
            },
          ],
        })
      );
      const sales = `sales-${tag}`;
      const support = `support-${tag}`;
      await plan(key, [
        answered(
          openaiCase.api,
          JSON.stringify({
            groups: [{ name: "Customers", teamIds: [sales, support] }],
          })
        ),
      ]);

      await onboardingStore(env).arrangeNext();

      const { teamGroups } = await by.api.brain.read();
      const sent = await carrying(key);
      expect({
        models: sent.map(
          ({ body }) =>
            z.object({ model: z.string() }).parse(JSON.parse(body)).model
        ),
        arranged: teamGroups
          .filter(({ name }) => name === "Customers")
          .map(({ teamIds }) => teamIds.toSorted()),
      }).toStrictEqual({
        models: ["gpt-5.4"],
        arranged: [[sales, support].toSorted()],
      });
    });
  });

  describe("falling back", () => {
    it("tries the next model when a provider refuses a call before anything was billed, says which answered, and audits it", async () => {
      const keys = await fallingBack();
      // Refused for its credentials: OpenAI takes nothing on.
      await plan(keys.openai, [{ status: 401 }]);
      await plan(keys.claude, [answered("anthropic-messages", "From Claude.")]);
      const trigger = newPerson();

      const answer = await models(env).call(
        await callOf(openaiCase.model, { trigger })
      );

      expect({ text: answer.text, model: answer.model }).toStrictEqual({
        text: "From Claude.",
        model: anthropicCase.model,
      });
      const events = await auditedFor(trigger.userId, 3);
      expect(
        events.map(({ action, model, detail }) => ({
          action,
          provider: model?.provider ?? null,
          outcome: detail.outcome ?? null,
          why: detail.why ?? null,
        }))
      ).toStrictEqual([
        {
          action: "model.call",
          provider: "openai",
          outcome: "failed",
          why: null,
        },
        {
          action: "model.fallback",
          provider: null,
          outcome: null,
          why: "auth",
        },
        {
          action: "model.call",
          provider: "anthropic",
          outcome: "answered",
          why: null,
        },
      ]);
    });

    it("never falls back onto Grasp's account when the organization switches to it before its provider refuses", async () => {
      const key = await connected(openaiCase);
      await added(anthropicCase, newKey());
      const { admin: by } = await admin();
      // The model Grasp's AI runs on too, so the name alone would pass.
      await by.api.aiProviders.setModels({
        defaultModel: openaiCase.model,
        fallbacks: [graspAi.models[0].model],
      });
      await onBridge({ key });
      const before = await onGraspKey();
      const failed = outcome(models(env).call(await callOf(openaiCase.model)));
      const id = await vi.waitFor(async () => {
        const response = await internet().fetch(
          `${bridgeUrl}?key=${encodeURIComponent(key)}`
        );
        const { requests } = z
          .object({ requests: z.array(z.object({ id: z.string() })) })
          .parse(await response.json());
        const [request] = requests;
        if (request === undefined) {
          throw new Error("The provider was not asked yet");
        }
        return request.id;
      });
      await by.api.aiProviders.setSource("grasp");
      await onBridge({ id, commands: [{ status: 401 }] });

      await expect(failed).resolves.toBe("model.provider_key_failed");
      await expect(onGraspKey()).resolves.toBe(before);
    });

    it("never falls back once a provider failed a call it may have billed", async () => {
      const keys = await fallingBack();
      await plan(keys.openai, [{ status: 503 }]);

      const failed = await outcome(
        models(env).call(await callOf(openaiCase.model))
      );

      expect(failed).toBe("model.provider_unavailable");
      await expect(carrying(keys.claude)).resolves.toStrictEqual([]);
    });

    it("never falls back once an earlier request of the call was billed: a paid answer that missed its schema, then a refusal", async () => {
      const keys = await fallingBack();
      // The first answer is paid for but isn't the JSON asked for; asked
      // again, the provider refuses the call's credentials.
      await plan(keys.openai, [
        answered("openai-responses", "Not JSON."),
        { status: 401 },
      ]);
      await plan(keys.claude, [answered("anthropic-messages", '{"ok":true}')]);
      const trigger = newPerson();

      const failed = await outcome(
        models(env).call({
          ...(await callOf(openaiCase.model, { trigger })),
          schema: z.object({ ok: z.boolean() }),
        })
      );

      // The key stopped working, said so: never another model's answer.
      expect(failed).toBe("model.provider_key_failed");
      await expect(carrying(keys.openai)).resolves.toHaveLength(2);
      await expect(carrying(keys.claude)).resolves.toStrictEqual([]);
      const events = await auditedFor(trigger.userId, 2);
      expect(events.map(({ action }) => action)).toStrictEqual([
        "model.call",
        "model.call",
      ]);
    });

    it("never falls back for a call through an App's model binding, which goes to its approved model only", async () => {
      const keys = await fallingBack();
      await plan(keys.openai, [
        { status: 429, headers: { "retry-after": "600" } },
      ]);
      await plan(keys.claude, [answered("anthropic-messages", "From Claude.")]);
      const fields = await callOf(openaiCase.model);
      const { work } = fields;
      if (
        work === undefined ||
        !("context" in work) ||
        work.context.type !== "app"
      ) {
        throw new Error("Expected an App's work");
      }

      const failed = await outcome(
        models(env).call({
          ...fields,
          binding: { app: work.context.appId, alias: "writer" },
          // The provider's wait outlasts it: never asked again either.
          timeoutMs: 5000,
        })
      );

      expect(failed).toBe("model.rate_limited");
      await expect(carrying(keys.claude)).resolves.toStrictEqual([]);
    });

    it("never falls back for a call that allows one provider request only, as a workflow step does", async () => {
      const keys = await fallingBack();
      await plan(keys.openai, [
        { status: 429, headers: { "retry-after": "1" } },
        { status: 429, headers: { "retry-after": "1" } },
      ]);
      await plan(keys.claude, [answered("anthropic-messages", "From Claude.")]);

      const failed = await outcome(
        models(env).call({
          ...(await callOf(openaiCase.model)),
          providerRetries: false,
        })
      );

      expect(failed).toBe("model.rate_limited");
      await expect(carrying(keys.openai)).resolves.toHaveLength(1);
      await expect(carrying(keys.claude)).resolves.toStrictEqual([]);
    });

    it("falls back when the default's account has no credit left, as OpenAI refuses it with a 429, asking it once", async () => {
      const keys = await fallingBack();
      // Out of credit, not a rate limit: waiting its retry-after gets
      // nothing but the same refusal.
      await plan(keys.openai, [
        {
          status: 429,
          headers: { "retry-after": "1" },
          body: {
            error: {
              message: "You exceeded your current quota.",
              type: "insufficient_quota",
              code: "insufficient_quota",
            },
          },
        },
        { status: 429, headers: { "retry-after": "1" } },
      ]);
      await plan(keys.claude, [answered("anthropic-messages", "From Claude.")]);
      const trigger = newPerson();

      const answer = await models(env).call(
        await callOf(openaiCase.model, { trigger })
      );

      expect(answer.text).toBe("From Claude.");
      await expect(carrying(keys.openai)).resolves.toHaveLength(1);
      const events = await auditedFor(trigger.userId, 3);
      expect(
        events.find(({ action }) => action === "model.fallback")?.detail
      ).toMatchObject({ why: "quota", status: 429 });
    });

    it("falls back in an agent's loop too, before anything streamed", async () => {
      const keys = await fallingBack();
      await plan(keys.openai, [{ status: 403 }]);
      await plan(keys.claude, [answered("anthropic-messages", "From Claude.")]);
      const { input: _input, ...session } = await callOf(openaiCase.model);

      const agent = await models(env).agent(session);
      const answer = await agent
        .stream(
          agent.model,
          normalizeContext({
            messages: [
              { role: "user", content: "Hello.", timestamp: Date.now() },
            ],
          })
        )
        .result();

      expect({
        stopReason: answer.stopReason,
        content: answer.content,
      }).toMatchObject({
        stopReason: "stop",
        content: [{ type: "text", text: "From Claude." }],
      });
    });
  });

  describe("a key that stopped working", () => {
    it("says what the provider showed, by HTTP class, when there is no backup model, in a call and in an agent's loop", async () => {
      const key = await connected(anthropicCase);
      await plan(key, [
        // Anthropic's refusal for an account with no credit left.
        {
          status: 400,
          body: {
            type: "error",
            error: {
              type: "invalid_request_error",
              message:
                "Your credit balance is too low to access the Anthropic API.",
            },
          },
        },
        {
          status: 402,
          body: { type: "error", error: { type: "billing_error" } },
        },
        { status: 503 },
        { status: 403 },
      ]);

      const outOfCredit = await outcome(
        models(env).call(await callOf(anthropicCase.model))
      );
      const billing = await outcome(
        models(env).call(await callOf(anthropicCase.model))
      );
      const down = await outcome(
        models(env).call(await callOf(anthropicCase.model))
      );
      const { input: _input, ...session } = await callOf(anthropicCase.model);
      const agent = await models(env).agent(session);
      const looped = await agent
        .stream(
          agent.model,
          normalizeContext({
            messages: [
              { role: "user", content: "Hello.", timestamp: Date.now() },
            ],
          })
        )
        .result();
      const asked = await carrying(key);

      expect({
        outOfCredit,
        billing,
        down,
        looped: modelFailureOf(looped.errorMessage),
        // Each sent once, never waited out and asked again.
        asked: asked.length,
      }).toStrictEqual({
        outOfCredit: "model.rate_limited",
        billing: "model.rate_limited",
        down: "model.provider_unavailable",
        looped: "model.provider_key_failed",
        asked: 4,
      });
    });

    it("reads as failing since its first failure after the last call that worked, until the key is replaced or a call works", async () => {
      const key = await connected(anthropicCase);
      await plan(key, [
        answered("anthropic-messages", "Fine."),
        { status: 401 },
        { status: 401 },
      ]);
      const { admin: by } = await admin();
      const unread = {
        failingSince: null,
        failingClass: null,
        lastFailedAt: null,
        lastFailure: null,
      };
      const statusNow = async () => {
        const { providers } = await by.api.aiProviders.list();
        return providers[0]?.status ?? unread;
      };

      await models(env).call(await callOf(anthropicCase.model));
      const working = await statusNow();
      const beforeFailing = Date.now();
      await outcome(models(env).call(await callOf(anthropicCase.model)));
      const firstFailure = await statusNow();
      await outcome(models(env).call(await callOf(anthropicCase.model)));
      const stillFailing = await statusNow();
      // The admin replaces the key: what the old one's refusals said ends.
      await added(anthropicCase, key);
      const replaced = await statusNow();
      await plan(key, [{ status: 401 }]);
      await outcome(models(env).call(await callOf(anthropicCase.model)));
      const failingAgain = await statusNow();
      // The provider stops answering: a run of failures of another kind,
      // since its own first one.
      await plan(key, [{ status: 503 }]);
      await outcome(models(env).call(await callOf(anthropicCase.model)));
      const down = await statusNow();
      await plan(key, [answered("anthropic-messages", "Fine again.")]);
      await models(env).call(await callOf(anthropicCase.model));
      const workingAgain = await statusNow();

      expect({
        working: working.failingSince,
        since: after(firstFailure.failingSince, beforeFailing - 1),
        kept: stillFailing.failingSince === firstFailure.failingSince,
        later: after(stillFailing.lastFailedAt, stillFailing.failingSince),
        how: stillFailing.lastFailure,
        shows: stillFailing.failingClass,
        replaced: replaced.failingSince,
        failingAgain: after(
          failingAgain.failingSince,
          stillFailing.lastFailedAt
        ),
        down: {
          shows: down.failingClass,
          since: after(down.failingSince, failingAgain.failingSince),
        },
        workingAgain: workingAgain.failingSince,
      }).toStrictEqual({
        working: null,
        since: true,
        kept: true,
        later: true,
        how: "auth",
        shows: "refused",
        replaced: null,
        failingAgain: true,
        down: { shows: "not_answering", since: true },
        workingAgain: null,
      });
    });

    it("reads as not answering once an answer breaks off or its deadline passes with nothing back, whatever the request is charged, and never for an answer slower than its call", async () => {
      const key = await connected(anthropicCase);
      const whole = answered("anthropic-messages", "Fine.");
      const sse = "sse" in whole ? whole.sse : "";
      await plan(key, [
        whole,
        // The answer begins, and stops partway.
        { sse: sse.slice(0, Math.floor(sse.length / 2)) },
        answered("anthropic-messages", "Fine again."),
        // The answer begins, and is still coming when the call's time is up.
        {
          hold: streamText("anthropic-messages", {
            text: "Slow",
            inputTokens: 1000,
            outputTokens: 100,
            cut: 3,
          }),
        },
        // An answer the call can't use, and its second request gets none in
        // the time the first left it.
        answered("anthropic-messages", "Not what was asked."),
        { hang: true },
        { hang: true },
      ]);
      const { admin: by } = await admin();
      const showsNow = async () => {
        const { providers } = await by.api.aiProviders.list();
        return providers[0]?.status?.failingClass ?? null;
      };

      await models(env).call(await callOf(anthropicCase.model));
      const broke = await outcome(
        models(env).call(await callOf(anthropicCase.model))
      );
      const afterBreak = await showsNow();
      await models(env).call(await callOf(anthropicCase.model));
      const slow = await outcome(
        models(env).call(await callOf(anthropicCase.model, { timeoutMs: 500 }))
      );
      const afterSlow = await showsNow();
      const slowAgain = await outcome(
        models(env).call({
          ...(await callOf(anthropicCase.model, { timeoutMs: 1000 })),
          schema: z.object({ city: z.string() }),
        })
      );
      const afterSlowAgain = await showsNow();
      const silent = await outcome(
        models(env).call(await callOf(anthropicCase.model, { timeoutMs: 500 }))
      );
      const afterSilent = await showsNow();

      expect({
        broke,
        afterBreak,
        slow,
        afterSlow,
        slowAgain,
        afterSlowAgain,
        silent,
        afterSilent,
      }).toStrictEqual({
        broke: "model.provider_unavailable",
        afterBreak: "not_answering",
        slow: "model.timeout",
        afterSlow: null,
        slowAgain: "model.timeout",
        afterSlowAgain: null,
        silent: "model.provider_unavailable",
        afterSilent: "not_answering",
      });
    });
  });

  describe("Grasp's own keys, for platform features", () => {
    it("tells the organization's admins which provider handles each of Grasp's own features, and where it runs", async () => {
      const { admin: by } = await admin();

      const listing = await by.api.aiProviders.list();

      // OpenAI and Mistral in the EU; ElevenLabs at its usual one, Grasp has no EU residency workspace there.
      expect(
        listing.platform.map(
          ({ feature, provider }) => `${feature}: ${provider.whereItRuns}`
        )
      ).toStrictEqual([
        "transcription: Mistral AI, European Union (France)",
        "speech: ElevenLabs, United States",
        "conversation: ElevenLabs, United States",
        "opportunity_map: OpenAI, European Union",
      ]);
    });
  });

  // Grasp's AI: the organization's own calls on Grasp's key, which Grasp
  // pays the provider for. The ways it can go wrong, tried first:
  //
  // - Grasp's key used for an organization that never chose it: because
  //   it has no provider of its own, or its own key stopped working.
  // - Grasp's key used for any model but Grasp's one, or the
  //   organization's own key used in its place once it chose Grasp's AI.
  // - Someone but one of its admins choosing it: a member.
  // - Its use not told apart from Grasp's own features, or missing from
  //   what the organization spent.
  // - An organization spending without bound on Grasp's key: past its
  //   month's limit a call must not reach the provider.
  describe("Grasp's AI, on Grasp's key", () => {
    /** Whose usage the limit's tests record, so it is theirs to clear. */
    const graspSpender = "grasp-ai-limit-test";

    beforeEach(async () => {
      await drizzle(env.DB).delete(graspAiRequests);
    });

    afterEach(async () => {
      await drizzle(env.DB)
        .delete(modelUsage)
        .where(eq(modelUsage.personId, graspSpender));
    });

    it("keeps on-prem clients on their own keys by default, even with no provider or when the key is refused", async () => {
      const { admin: by } = await admin();
      const before = await onGraspKey();
      const { spentUsd } = await graspAiMonth(env, spendMonth(env));

      const listing = await by.api.aiProviders.list();
      const noProvider = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );
      // Its own Anthropic key, which Anthropic refuses.
      const key = newKey();
      await added(anthropicCase, key);
      await by.api.aiProviders.setModels({
        defaultModel: graspAi.models[0].model,
      });
      await plan(key, [{ status: 401 }]);
      const refusedKey = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );

      expect({
        source: listing.source,
        offered: listing.grasp,
        noProvider,
        refusedKey,
        onGraspKey: (await onGraspKey()) - before,
        after: await graspAiMonth(env, spendMonth(env)),
      }).toStrictEqual({
        source: "own",
        offered: {
          available: true,
          model: { model: graspAi.models[0].model, name: "Claude Sonnet 5.5" },
          small: { model: graspAi.small.model, name: "GPT-6 Luna" },
          whereItRuns: "Anthropic, United States",
          month: {
            spentUsd,
            limitUsd: graspAi.monthlyLimitUsd,
            reached: false,
          },
          chatsBlocked: null,
        },
        noProvider: "model.no_provider",
        refusedKey: "model.provider_key_failed",
        onGraspKey: 0,
        after: listing.grasp.month,
      });
    });

    it("tells a call on Grasp's key whose request the provider refused from one whose provider failed", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      await plan(platformAnthropicKey, [
        {
          status: 400,
          body: {
            type: "error",
            error: { type: "invalid_request_error", message: "Refused." },
          },
        },
        { status: 503 },
      ]);

      const refused = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );
      const down = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );

      expect({ refused, down }).toStrictEqual({
        refused: "model.request_refused",
        down: "model.failed",
      });
    });

    it.each([
      { status: 400, code: "model.request_refused", state: "refused" },
      { status: 503, code: "model.failed", state: "review" },
      // Only its body would say it was overloaded, and took nothing on.
      { status: 529, code: "model.failed", state: "review" },
    ])(
      "goes by the status and the provider's request ID of a $status whose body breaks off",
      async ({ status, code, state }) => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        await plan(platformAnthropicKey, [
          { status, cut: true, headers: { "request-id": `req-cut-${status}` } },
        ]);
        await expect(
          outcome(models(env).call(await callOf(graspAi.models[0].model)))
        ).resolves.toBe(code);
        const rows = await drizzle(env.DB).select().from(graspAiRequests);
        expect(
          rows.map((row) => ({
            state: row.state,
            held: row.heldNanos > 0,
            providerRequestId: row.providerRequestId,
          }))
        ).toStrictEqual([
          {
            state,
            held: state === "review",
            providerRequestId: `req-cut-${status}`,
          },
        ]);
      }
    );

    it.each<{ when: string; reply: PlannedReply }>([
      { when: "before its answer began", reply: { hang: true } },
      {
        when: "mid-answer",
        reply: {
          hold: streamText("anthropic-messages", {
            text: "Hello",
            inputTokens: 1000,
            outputTokens: 100,
            cut: 3,
          }),
        },
      },
    ])(
      "holds for a reply stopped $when what it is estimated at, not its reservation",
      async ({ reply }) => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        const before = await onGraspKey();
        await plan(platformAnthropicKey, [reply]);
        const cancel = new AbortController();
        const call = outcome(
          models(env).call(
            await callOf(graspAi.models[0].model, { signal: cancel.signal })
          )
        );
        await vi.waitFor(
          async () => {
            const sent = await carrying(platformAnthropicKey);
            expect(sent).toHaveLength(before + 1);
            expect(sent.at(-1)?.begun === true).toBe("hold" in reply);
          },
          { timeout: 10_000, interval: 50 }
        );
        cancel.abort();
        await expect(call).resolves.toBe("model.failed");
        await vi.waitFor(async () => {
          const [row] = await drizzle(env.DB).select().from(graspAiRequests);
          expect(row?.state).toBe("review");
          expect(row?.heldNanos).toBeGreaterThan(0);
          // Its whole reservation is dollars; so small a request is under ten cents.
          expect(row?.reservedNanos).toBeGreaterThan(nanosPerDollar);
          expect(row?.heldNanos).toBeLessThan(nanosPerDollar / 10);
        });
      }
    );

    it("holds for a prompt by its script and its pictures' tokens, not by its characters or a picture's bytes", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      const { input: _input, ...session } = await callOf(
        graspAi.models[0].model
      );
      const agent = await models(env).agent(session);
      const heldForPrompt = async (
        sent: { picture: number } | { text: string }
      ) => {
        const block =
          "text" in sent
            ? { type: "text" as const, text: sent.text }
            : {
                type: "image" as const,
                data: "A".repeat(sent.picture),
                mimeType: "image/png",
              };
        await drizzle(env.DB).delete(graspAiRequests);
        await plan(platformAnthropicKey, [{ status: 503 }]);
        await agent
          .stream(
            agent.model,
            normalizeContext({
              messages: [
                { role: "user", content: [block], timestamp: Date.now() },
              ],
            })
          )
          .result();
        const [row] = await drizzle(env.DB).select().from(graspAiRequests);
        return (row?.heldNanos ?? 0) / nanosPerDollar;
      };
      const small = await heldForPrompt({ picture: 1000 });
      const photo = await heldForPrompt({ picture: 1_200_000 });
      const latin = await heldForPrompt({ text: "a".repeat(400_000) });
      const chinese = await heldForPrompt({
        text: "字".repeat(400_000),
      });
      // A picture's at 36,000 tokens, whatever it weighs; the rest is time.
      expect(small).toBeGreaterThan(0.05);
      expect(small).toBeLessThan(0.2);
      expect(photo).toBeGreaterThan(0.05);
      expect(photo).toBeLessThan(0.2);
      // Three bytes a character against one.
      expect(chinese).toBeGreaterThan(latin * 2);
    });

    it("waits out a rate limit whose body breaks off, and holds only for the request that answered", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      await plan(platformAnthropicKey, [
        { status: 429, cut: true, headers: { "retry-after": "1" } },
        answered("anthropic-messages", "Through."),
      ]);
      await expect(
        models(env).call(await callOf(graspAi.models[0].model))
      ).resolves.toMatchObject({ text: "Through." });
      const rows = await drizzle(env.DB).select().from(graspAiRequests);
      expect(
        rows.map(({ state, heldNanos }) => `${state} ${heldNanos}`).toSorted()
      ).toStrictEqual(["refused 0", "reported 0"]);
    });

    it("runs the organization's calls on Grasp's one model with Grasp's key, recorded as its own use of Grasp's AI", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      await plan(platformAnthropicKey, [
        answered("anthropic-messages", "Hello, Ada."),
      ]);
      const trigger = newPerson();
      const before = await monthSpend(env, spendMonth(env));

      const answer = await models(env).call(
        await callOf(graspAi.models[0].model, { trigger })
      );

      const [event] = await auditedFor(trigger.userId, 1);
      const rows = await recordedUsage(spendMonth(env), 1, {
        credential: "platform",
        personId: trigger.userId,
      });
      const spent = await monthSpend(env, spendMonth(env));
      const { models: usable } = await modelSettings(env);
      const listing = await by.api.aiProviders.list();
      expect({
        text: answer.text,
        usable,
        source: listing.source,
        // What it spent counts as the organization's, on its spend overview.
        counted: spent.total > before.total,
      }).toStrictEqual({
        text: "Hello, Ada.",
        usable: [graspAi.models[0].model],
        source: "grasp",
        counted: true,
      });
      await expect(placesOf(platformAnthropicKey)).resolves.toStrictEqual(
        onlyAt(anthropicCase)
      );
      expect(event?.detail).toMatchObject({
        outcome: "answered",
        credential: "platform",
        region: "us",
      });
      expect(rows).toMatchObject([
        {
          model: graspAi.models[0].model,
          credential: "platform",
          feature: "organization",
          inputTokens: 1000,
          outputTokens: 100,
        },
      ]);
    });

    it.each([
      { missing: "final output", from: '"output_tokens":100', to: '"other":1' },
      { missing: "input", from: '"input_tokens":1000', to: '"other":1' },
      {
        missing: "usable input",
        from: '"input_tokens":1000',
        to: '"input_tokens":-7',
      },
    ])(
      "keeps the hold and records an estimate, in the audit log too, when Anthropic sends no $missing count",
      async ({ from, to }) => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        const sse = streamText("anthropic-messages", {
          text: "A partial count.",
          inputTokens: 1000,
          outputTokens: 100,
        }).replace(from, to);
        await plan(platformAnthropicKey, [{ sse }]);
        const trigger = newPerson();
        await models(env).call(
          await callOf(graspAi.models[0].model, { trigger })
        );
        const rows = await recordedUsage(spendMonth(env), 1, {
          credential: "platform",
          personId: trigger.userId,
        });
        const [event] = await auditedFor(trigger.userId, 1);
        expect(rows).toMatchObject([{ estimated: true }]);
        expect(event?.detail).toMatchObject({ estimated: true });
        const snapshot = await adminSnapshot();
        expect(snapshot.graspAi?.meter?.review).toBe(1);
        expect(snapshot.graspAi?.meter?.heldUsd).toBeGreaterThan(0);
      }
    );

    // The provider counted whole, but in an event pi fails on before it
    // takes the count in: what would be priced is not what was counted.
    it.each([
      {
        name: "Anthropic",
        model: graspAi.models[0].model,
        key: platformAnthropicKey,
        api: "anthropic-messages",
        broken: (sse: string) =>
          sse
            .replace('"output_tokens":0', '"output_tokens":1')
            .replace(/"delta":\{"stop_reason":[^}]*\},/u, ""),
      },
      {
        name: "OpenAI",
        model: graspAi.models[1].model,
        key: platformOpenAiKey,
        api: "openai-responses",
        broken: (sse: string) =>
          sse.replace(
            '"status":"completed"',
            '"status":"completed","output":5'
          ),
      },
    ] as const)(
      "keeps the hold when $name's final count comes in an event that can't be read",
      async ({ model, key, api, broken }) => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        await adminCommands().setGraspModel(model);
        const whole = streamText(api, {
          text: "A count not taken in.",
          inputTokens: 1000,
          outputTokens: 100,
        });
        const sse = broken(whole);
        await plan(key, [{ sse }]);
        const trigger = newPerson();
        await expect(
          outcome(models(env).call(await callOf(model, { trigger })))
        ).resolves.toBe("model.failed");
        const rows = await recordedUsage(spendMonth(env), 1, {
          credential: "platform",
          personId: trigger.userId,
        });
        const [event] = await auditedFor(trigger.userId, 1);
        const { graspAi: ai } = await adminSnapshot();
        expect({
          changed: sse !== whole,
          rows,
          audited: event?.detail.estimated,
          held: (ai?.meter?.heldUsd ?? 0) > 0,
          meter: ai?.meter,
        }).toMatchObject({
          changed: true,
          rows: [{ estimated: true }],
          audited: true,
          held: true,
          meter: { review: 1, reported: 0 },
        });
      }
    );

    it("settles an answer the model declined at the provider's final counts, and releases its hold", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      await plan(platformAnthropicKey, [
        {
          sse: streamText("anthropic-messages", {
            text: "I",
            inputTokens: 1000,
            outputTokens: 100,
            refused: true,
          }),
        },
      ]);
      const trigger = newPerson();
      await expect(
        outcome(
          models(env).call(await callOf(graspAi.models[0].model, { trigger }))
        )
      ).resolves.toBe("model.request_refused");
      const rows = await recordedUsage(spendMonth(env), 1, {
        credential: "platform",
        personId: trigger.userId,
      });
      expect(rows).toMatchObject([
        { estimated: false, inputTokens: 1000, outputTokens: 100 },
      ]);
      const snapshot = await adminSnapshot();
      expect(snapshot.graspAi?.meter).toMatchObject({ heldUsd: 0, review: 0 });
    });

    it("asks only the model chosen, never one Anthropic would answer with in its place at another price", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      const fable = "anthropic/claude-fable-5-2";
      await adminCommands().setGraspModel(fable);
      await plan(platformAnthropicKey, [
        answered("anthropic-messages", "As myself."),
      ]);
      await models(env).call(await callOf(fable));
      const sent = await carrying(platformAnthropicKey);
      const body: unknown = JSON.parse(sent.at(-1)?.body ?? "null");
      expect(body).toMatchObject({ model: "claude-fable-5-2" });
      expect(body).not.toHaveProperty("fallbacks");
    });

    it("refuses every model but Grasp's one on Grasp's AI, and never uses the organization's own key in its place", async () => {
      const own = await connected(openaiCase);
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      const before = await onGraspKey();

      const ownModel = await outcome(
        models(env).call(await callOf(openaiCase.model))
      );
      const otherClaude = await outcome(
        models(env).call(await callOf("anthropic/claude-opus-5-5"))
      );
      const ownKeyUsed = await carrying(own);

      expect({
        ownModel,
        otherClaude,
        ownKeyUsed: ownKeyUsed.length,
        onGraspKey: (await onGraspKey()) - before,
      }).toStrictEqual({
        ownModel: "model.not_allowed",
        otherClaude: "model.not_allowed",
        ownKeyUsed: 0,
        onGraspKey: 0,
      });
    });

    it("goes back to the organization's own key when an admin chooses it again", async () => {
      const own = await connected(openaiCase);
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      await by.api.aiProviders.setSource("own");
      await plan(own, [answered(openaiCase.api, "Hello again.")]);
      const before = await onGraspKey();

      const answer = await models(env).call(await callOf(openaiCase.model));
      const onGrasp = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );

      expect({
        text: answer.text,
        onGrasp,
        onGraspKey: (await onGraspKey()) - before,
      }).toStrictEqual({
        text: "Hello again.",
        onGrasp: "model.not_allowed",
        onGraspKey: 0,
      });
      await expect(placesOf(own)).resolves.toStrictEqual(onlyAt(openaiCase));
    });

    it("is chosen only by the organization's admins, never a member, and on record in the admin's name", async () => {
      const { admin: by } = await admin();
      const member = await signedInApi(idp, "user");

      const byMember = await outcome(member.api.aiProviders.setSource("grasp"));
      const unknown = await outcome(
        // What the page's own types would never send.
        by.api.aiProviders.setSource(z.custom<AiSource>().parse("anyone"))
      );
      const kept = await by.api.aiProviders.list();
      await by.api.aiProviders.setSource("grasp");
      // The same choice again changes nothing, and records nothing.
      await by.api.aiProviders.setSource("grasp");

      const audited = await auditedFor(by.userId, 1);
      expect({
        byMember,
        unknown,
        kept: kept.source,
        set: audited
          .filter(({ action }) => action === "ai_provider.source_set")
          .map(({ detail }) => detail),
      }).toStrictEqual({
        byMember: "role.forbidden",
        unknown: "ai_provider.invalid",
        kept: "own",
        set: [{ source: "grasp" }],
      });
    });

    /** Records that the organization's use of Grasp's AI came to `usd` more this month, as an answered call does. */
    const spentOnGraspAi = async (usd: number): Promise<void> => {
      await drizzle(env.DB)
        .insert(modelUsage)
        .values({
          id: crypto.randomUUID(),
          period: spendMonth(env),
          personId: graspSpender,
          triggerType: "person",
          model: graspAi.models[0].model,
          credential: "platform",
          feature: "organization",
          inputTokens: 0,
          outputTokens: 0,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cost: usd,
          estimated: false,
          createdAt: new Date(),
        });
    };

    it("answers until the month's use of Grasp's AI reaches its limit, then refuses every call without reaching the provider, and never limits the organization's own key", async () => {
      const own = await connected(openaiCase);
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      // Enough for a full request, even without a cache hit.
      await spentOnGraspAi(graspAi.monthlyLimitUsd - 10);
      await plan(platformAnthropicKey, [
        answered("anthropic-messages", "Still here."),
      ]);
      const under = await models(env).call(
        await callOf(graspAi.models[0].model)
      );
      const beforeLimit = await by.api.aiProviders.list();

      await spentOnGraspAi(10);
      const before = await onGraspKey();
      const trigger = newPerson();
      const atLimit = await outcome(
        models(env).call(await callOf(graspAi.models[0].model, { trigger }))
      );
      const again = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );
      const listing = await by.api.aiProviders.list();
      const [refused] = await auditedFor(trigger.userId, 1);

      // On its own key again, its calls answer as before.
      await by.api.aiProviders.setSource("own");
      await plan(own, [answered(openaiCase.api, "On our own key.")]);
      const ownKey = await models(env).call(await callOf(openaiCase.model));

      expect({
        under: under.text,
        beforeLimit: beforeLimit.grasp.month.reached,
        atLimit,
        again,
        reachedProvider: (await onGraspKey()) - before,
        month: {
          limitUsd: listing.grasp.month.limitUsd,
          reached: listing.grasp.month.reached,
        },
        audited: [refused?.action, refused?.detail.reason],
        ownKey: ownKey.text,
      }).toStrictEqual({
        under: "Still here.",
        beforeLimit: false,
        atLimit: "model.grasp_limit_reached",
        again: "model.grasp_limit_reached",
        reachedProvider: 0,
        month: { limitUsd: graspAi.monthlyLimitUsd, reached: true },
        audited: ["model.refused", "model.grasp_limit_reached"],
        ownKey: "On our own key.",
      });
    });

    it("refuses before dispatch when a request would put the month over its limit", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      const { spentUsd } = await graspAiMonth(env, spendMonth(env));
      await spentOnGraspAi(graspAi.monthlyLimitUsd - spentUsd - 1e-9);
      const before = await onGraspKey();
      const last = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );
      expect({ last, requests: (await onGraspKey()) - before }).toStrictEqual({
        last: "model.grasp_limit_reached",
        requests: 0,
      });
    });

    it("under a limit smaller than a request may cost, refuses it before dispatch, and takes one whose capped answer makes it fit", async () => {
      const { admin: by } = await admin();
      await by.api.aiProviders.setSource("grasp");
      const { spentUsd } = await graspAiMonth(env, spendMonth(env));
      // Sonnet 5.5 holds $4 for its window and $1.28 for its longest answer.
      await adminCommands().setGraspLimit(Math.ceil(spentUsd) + 5);
      await spentOnGraspAi(Math.ceil(spentUsd) - spentUsd);
      const before = await onGraspKey();
      const uncapped = await outcome(
        models(env).call(await callOf(graspAi.models[0].model))
      );
      const refusedUnsent = (await onGraspKey()) - before;
      await plan(platformAnthropicKey, [
        answered("anthropic-messages", "It fits."),
      ]);
      const capped = await models(env).call(
        await callOf(graspAi.models[0].model, { maxTokens: 1000 })
      );
      expect({ uncapped, refusedUnsent, capped: capped.text }).toStrictEqual({
        uncapped: "model.grasp_limit_reached",
        refusedUnsent: 0,
        capped: "It fits.",
      });
    });

    it("runs on its first model Grasp has a key for here, OpenAI where that is the only one, and none without one, never the organization's own instead", () => {
      const choice = { defaultModel: openaiCase.model, fallbacks: [] };
      const own = {
        id: "key-openai",
        revision: "rev-1",
        provider: "openai" as const,
        label: null,
        baseUrl: null,
      };
      expect({
        noKey: usableModels(
          { organization: [own], platform: ["mistral"] },
          choice,
          "grasp",
          null
        ),
        keyed: usableModels(
          { organization: [own], platform: ["openai", "anthropic"] },
          choice,
          "grasp",
          null
        ),
        openaiOnly: usableModels(
          { organization: [own], platform: ["openai"] },
          choice,
          "grasp",
          null
        ),
        own: usableModels(
          { organization: [own], platform: ["anthropic"] },
          choice,
          "own",
          null
        ),
      }).toStrictEqual({
        noKey: [],
        keyed: [graspAi.models[0].model],
        openaiOnly: [graspAi.models[1].model],
        own: [openaiCase.model],
      });
    });

    it("sends small tasks to Grasp's model for them, and where Grasp has no key for it to the cheapest of its main model's provider", () => {
      expect({
        both: smallOn(["anthropic", "openai"]),
        anthropicOnly: smallOn(["anthropic"]),
        neither: smallOn(["mistral"]),
      }).toStrictEqual({
        both: graspAi.small.model,
        anthropicOnly: "anthropic/claude-haiku-5-5",
        neither: undefined,
      });
    });

    // Grasp's AI as Grasp's staff set it from Grasp's admin: the model it
    // runs on and its monthly limit, one command each (grasp-ai.ts). The
    // ways it can go wrong, tried first:
    //
    // - Someone but Grasp's admin setting them: a command not signed with
    //   this company's key for commands, or an organization's own admin.
    // - A model the deployment can't run or price, or one outside Grasp's
    //   providers; a limit that isn't whole dollars from 1 to the most.
    // - Two changes at once, one of them lost from the audit log.
    // - A call already out as the model changes, or the next call still on
    //   the old one.
    // - The limit lowered under this month's use, then calls still going out.
    describe("as Grasp's staff set it", () => {
      const opus = "anthropic/claude-opus-5-5";
      const gpt = "openai/gpt-5.5";

      it("is set only by Grasp's admin's command signed for this company: not unsigned, not with another purpose's key, and not by the organization's own admin", async () => {
        const { admin: by } = await admin();
        const body = JSON.stringify(
          envelopeOf({ type: "grasp_ai.model", payload: { model: opus } })
        );

        const unsigned = await commandRefusal(await postCommand(body));
        const otherKey = await commandRefusal(
          await postCommand(body, {
            signature: await commandSignature(
              body,
              adminCallSecret(),
              adminSnapshotPurpose
            ),
          })
        );
        // Its own admin, signed in, posting it with their session.
        const ownAdmin = await commandRefusal(
          await routed(adminCommandPath, {
            method: "POST",
            headers: {
              "content-type": "application/json",
              cookie: by.session,
            },
            body,
          })
        );
        const snapshot = await adminSnapshot();

        expect({
          unsigned,
          otherKey,
          ownAdmin,
          chosen: snapshot.graspAi?.chosen,
          model: snapshot.graspAi?.model,
        }).toStrictEqual({
          unsigned: { status: 401, code: "auth.unauthenticated" },
          otherKey: { status: 401, code: "auth.unauthenticated" },
          ownAdmin: { status: 401, code: "auth.unauthenticated" },
          chosen: null,
          model: graspAi.models[0].model,
        });
      });

      it("refuses a model its catalog doesn't offer for Grasp's AI, and a limit that isn't whole dollars from 1 to the most, changing nothing", async () => {
        const outside = [
          // Not one of Grasp's providers.
          "mistral/mistral-large-latest",
          "openrouter/anthropic/claude-sonnet-5.5",
          "openai-compatible/llama-3.3-70b",
          // No model at all of Anthropic's, or no provider.
          "anthropic/claude-sonnet-9-9",
          "claude-opus-5-5",
        ];
        const limits = [0, -5, 12.5, graspAi.maxMonthlyLimitUsd + 1, 1e12];

        const refusedModels = await Promise.all(
          outside.map(
            async (model) =>
              await commandRefusal(
                await deliver(
                  envelopeOf({ type: "grasp_ai.model", payload: { model } })
                )
              )
          )
        );
        const refusedLimits = await Promise.all(
          limits.map(
            async (limitUsd) =>
              await commandRefusal(
                await deliver(
                  envelopeOf({ type: "grasp_ai.limit", payload: { limitUsd } })
                )
              )
          )
        );
        const snapshot = await adminSnapshot();

        expect({
          refusedModels,
          refusedLimits,
          chosen: snapshot.graspAi?.chosen,
          limitUsd: snapshot.graspAi?.limitUsd,
          limitChosen: snapshot.graspAi?.limitChosen,
        }).toStrictEqual({
          refusedModels: outside.map(() => ({
            status: 400,
            code: "grasp_ai.model_not_offered",
          })),
          // Malformed: refused before it is read as a command at all.
          refusedLimits: limits.map(() => ({
            status: 403,
            code: "request.forbidden",
          })),
          chosen: null,
          limitUsd: graspAi.monthlyLimitUsd,
          limitChosen: false,
        });
      });

      it("offers every priced model of Grasp's providers its catalog has, each with its list prices and where it runs", async () => {
        const snapshot = await adminSnapshot();
        const offered = snapshot.graspAi?.models ?? [];
        const byProvider = (provider: string) =>
          offered.filter((each) => each.provider === provider);

        expect({
          providers: [...new Set(offered.map(({ provider }) => provider))],
          defaultModel: snapshot.graspAi?.defaultModel,
          opus: offered.find(({ model }) => model === opus),
          gpt: offered.find(({ model }) => model === gpt),
          priced: offered.every(
            ({ inputUsd, outputUsd }) => inputUsd > 0 && outputUsd > 0
          ),
          keyed: offered.every(({ keyed }) => keyed),
          // By name, the highest first: a family's newest before its older ones.
          sonnets: byProvider("anthropic")
            .map(({ name }) => name)
            .filter((name) => name.startsWith("Claude Sonnet 5")),
        }).toStrictEqual({
          providers: ["anthropic", "openai"],
          defaultModel: graspAi.models[0].model,
          opus: {
            model: opus,
            name: "Claude Opus 5.5",
            provider: "anthropic",
            inputUsd: 4,
            outputUsd: 20,
            keyed: true,
            whereItRuns: "Anthropic, United States",
          },
          gpt: {
            model: gpt,
            name: "GPT-5.5",
            provider: "openai",
            inputUsd: 5,
            outputUsd: 30,
            keyed: true,
            whereItRuns: "OpenAI, European Union",
          },
          priced: true,
          keyed: true,
          sonnets: ["Claude Sonnet 5.5", "Claude Sonnet 5"],
        });
      });

      it("runs the organization's calls on the model staff chose from the next call on, small ones on Grasp's model for them and nothing else on that one, its admins seeing both, each change audited from and to", async () => {
        const { admin: by, work } = await admin();
        await by.api.aiProviders.setSource("grasp");

        const changes = await auditedDuring(async () => {
          await adminCommands().setGraspModel(opus);
          // The same again changes nothing, and records nothing.
          await adminCommands().setGraspModel(opus);
        });
        await plan(platformAnthropicKey, [
          answered("anthropic-messages", "On Opus."),
        ]);
        await plan(platformOpenAiKey, [
          answered("openai-responses", "A title."),
        ]);
        const answer = await models(env).call(await callOf(opus));
        const small = await models(env).small({
          input: "Name this chat.",
          purpose: "chat.title",
          trigger: newPerson(),
          work,
        });
        const [carried, carriedSmall] = await Promise.all([
          carrying(platformAnthropicKey),
          carrying(platformOpenAiKey),
        ]);
        const sent = [...carried.slice(-1), ...carriedSmall.slice(-1)];
        const oldDefault = await outcome(
          models(env).call(await callOf(graspAi.models[0].model))
        );
        const namesSmall = await outcome(
          models(env).call(await callOf(graspAi.small.model))
        );
        const listing = await by.api.aiProviders.list();
        const { models: usable } = await modelSettings(env);

        expect({
          changes: changesIn(changes),
          answer: answer.text,
          small: small.model,
          sent: [
            askedModel(sent[0], "claude-opus-5-5"),
            askedModel(sent[1], "gpt-6-luna"),
          ],
          oldDefault,
          namesSmall,
          usable,
          seen: [listing.grasp.model.model, listing.grasp.small.model],
        }).toStrictEqual({
          changes: [
            {
              action: "grasp_ai.model_set",
              actor: staffActor,
              detail: { from: null, to: opus },
            },
          ],
          answer: "On Opus.",
          small: graspAi.small.model,
          sent: [true, true],
          oldDefault: "model.not_allowed",
          // Only core's own small calls go there: never one that names it.
          namesSmall: "model.not_allowed",
          usable: [opus],
          seen: [opus, graspAi.small.model],
        });

        // To another provider's: its calls go there, on Grasp's key for it.
        const next = await auditedDuring(async () => {
          await adminCommands().setGraspModel(gpt);
        });
        await plan(platformOpenAiKey, [
          answered("openai-responses", "On GPT."),
        ]);
        const onGpt = await models(env).call(await callOf(gpt));
        const onOpus = await outcome(models(env).call(await callOf(opus)));
        const toOpenAi = await carrying(platformOpenAiKey);
        expect({
          changes: changesIn(next),
          onGpt: onGpt.text,
          onOpus,
          gptAsked: askedModel(toOpenAi.at(-1), "gpt-5.5"),
        }).toStrictEqual({
          changes: [
            {
              action: "grasp_ai.model_set",
              actor: staffActor,
              detail: { from: opus, to: gpt },
            },
          ],
          onGpt: "On GPT.",
          onOpus: "model.not_allowed",
          gptAsked: true,
        });
      });

      it("lets a call already out end on the model it went to, counted, as the model changes under it, and sends the next to the new one", async () => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        await adminCommands().setGraspModel(opus);
        const parts = streamParts("anthropic-messages", {
          text: "Still Opus.",
          inputTokens: 1000,
          outputTokens: 100,
          pause: { at: 5, until: Promise.resolve() },
        });
        const [begun = "", rest = ""] = parts;
        const paused = crypto.randomUUID();
        await plan(platformAnthropicKey, [
          { hold: begun, resume: { release: paused, rest } },
        ]);
        const earlier = await carrying(platformAnthropicKey);
        const before = earlier.length;
        const trigger = newPerson();
        const call = watched(models(env).call(await callOf(opus, { trigger })));
        onTestFinished(async () => {
          await release(paused);
          await call.done;
        });
        await vi.waitFor(
          async () => {
            const requests = await carrying(platformAnthropicKey);
            expect(requests.slice(before)).toMatchObject([{ begun: true }]);
          },
          { timeout: 10_000, interval: 20 }
        );

        await adminCommands().setGraspModel(graspAi.models[0].model);
        await release(paused);
        const answer = await call.promise;
        const rows = await recordedUsage(spendMonth(env), 1, {
          credential: "platform",
          personId: trigger.userId,
        });
        await plan(platformAnthropicKey, [
          answered("anthropic-messages", "On Sonnet."),
        ]);
        const next = await models(env).call(
          await callOf(graspAi.models[0].model)
        );
        const again = await outcome(models(env).call(await callOf(opus)));

        expect({
          answer: answer.text,
          counted: rows.map(({ model, feature }) => ({ model, feature })),
          next: next.text,
          again,
        }).toStrictEqual({
          answer: "Still Opus.",
          counted: [{ model: opus, feature: "organization" }],
          next: "On Sonnet.",
          again: "model.not_allowed",
        });
      });

      it("takes two changes at once one after the other, each on record, the second from what the first set", async () => {
        const changes = await auditedDuring(async () => {
          await Promise.all([
            adminCommands().setGraspModel(opus),
            adminCommands().setGraspModel(gpt),
          ]);
        });
        const snapshot = await adminSnapshot();
        const set = changesIn(changes).map(({ detail }) => detail);
        const [first, second] = set.toSorted((one, other) =>
          one.from === null ? -1 : Number(other.from === null)
        );

        expect({
          count: set.length,
          first: first?.from,
          chained: second?.from === first?.to,
          kept: snapshot.graspAi?.chosen === second?.to,
        }).toStrictEqual({
          count: 2,
          first: null,
          chained: true,
          kept: true,
        });
      });

      it("refuses calls past the limit staff set exactly as past the default one, the admin and its admins reading it, and answers again once it is raised", async () => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        const { spentUsd } = await graspAiMonth(env, spendMonth(env));
        const limitUsd = Math.ceil(spentUsd) + 10;
        // Set to the default where nobody had set one: a change from none.
        const atDefault = await auditedDuring(async () => {
          await adminCommands().setGraspLimit(graspAi.monthlyLimitUsd);
        });
        const set = await auditedDuring(async () => {
          await adminCommands().setGraspLimit(limitUsd);
        });
        // Reserve the full request, then release what it did not use.
        await spentOnGraspAi(limitUsd - spentUsd - 8);
        await plan(platformAnthropicKey, [
          answered("anthropic-messages", "Under it."),
        ]);
        const under = await models(env).call(
          await callOf(graspAi.models[0].model)
        );
        await spentOnGraspAi(8);
        const before = await onGraspKey();
        const atLimit = await outcome(
          models(env).call(await callOf(graspAi.models[0].model))
        );
        const reachedProvider = (await onGraspKey()) - before;
        const listing = await by.api.aiProviders.list();
        const report = await aiStatusReport();
        const snapshot = await adminSnapshot();

        const raised = await auditedDuring(async () => {
          await adminCommands().setGraspLimit(limitUsd + 10);
        });
        await plan(platformAnthropicKey, [
          answered("anthropic-messages", "Raised."),
        ]);
        const raisedAnswer = await models(env).call(
          await callOf(graspAi.models[0].model)
        );

        expect({
          atDefault: changesIn(atDefault).map(({ detail }) => detail),
          set: changesIn(set).map(({ detail }) => detail),
          under: under.text,
          atLimit,
          reachedProvider,
          listed: listing.grasp.month.limitUsd,
          reported: report.graspAi?.limitMicros,
          snapshot: {
            limitUsd: snapshot.graspAi?.limitUsd,
            limitChosen: snapshot.graspAi?.limitChosen,
          },
          raised: changesIn(raised).map(({ detail }) => detail),
          after: raisedAnswer.text,
        }).toStrictEqual({
          atDefault: [{ from: null, to: graspAi.monthlyLimitUsd }],
          set: [{ from: graspAi.monthlyLimitUsd, to: limitUsd }],
          under: "Under it.",
          atLimit: "model.grasp_limit_reached",
          reachedProvider: 0,
          listed: limitUsd,
          reported: limitUsd * 1_000_000,
          snapshot: { limitUsd, limitChosen: true },
          raised: [{ from: limitUsd, to: limitUsd + 10 }],
          after: "Raised.",
        });
      });

      it("refuses the next call at once when the limit is lowered under this month's use", async () => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        await spentOnGraspAi(2);
        const { spentUsd } = await graspAiMonth(env, spendMonth(env));

        await adminCommands().setGraspLimit(Math.max(1, Math.floor(spentUsd)));
        const before = await onGraspKey();
        const refused = await outcome(
          models(env).call(await callOf(graspAi.models[0].model))
        );

        expect({
          refused,
          reachedProvider: (await onGraspKey()) - before,
        }).toStrictEqual({
          refused: "model.grasp_limit_reached",
          reachedProvider: 0,
        });
      });

      it("tells the organization's admins and Grasp's staff that a chat can't start, and whether the limit, what is spent or other requests' reservations keep it from it", async () => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        const blocked = async () => {
          const { grasp } = await by.api.aiProviders.list();
          const report = await aiStatusReport();
          return {
            why: grasp.chatsBlocked,
            staffRead: report.graspAi?.chatsBlocked,
            reached: grasp.month.reached,
          };
        };
        const ref = parseModelRef(graspAi.models[0].model);
        if (ref === undefined) {
          throw new Error("The default model left the catalog.");
        }
        const chatUsd = quoteModel(ref).reservedNanos / nanosPerDollar;
        const { spentUsd } = await graspAiMonth(env, spendMonth(env));

        await adminCommands().setGraspLimit(Math.floor(spentUsd) + 1);
        const underOneChat = await blocked();

        // Room for one chat, and less than a dollar more.
        await adminCommands().setGraspLimit(Math.ceil(spentUsd + chatUsd));
        const fits = await blocked();
        await drizzle(env.DB)
          .insert(graspAiRequests)
          .values({
            id: crypto.randomUUID(),
            period: spendMonth(env),
            model: graspAi.models[0].model,
            prices: "{}",
            reservedNanos: nanosPerDollar,
            heldNanos: nanosPerDollar,
            state: "review",
            createdAt: new Date(),
          });
        const held = await blocked();
        await drizzle(env.DB).delete(graspAiRequests);
        await spentOnGraspAi(1);
        const spent = await blocked();

        expect({ underOneChat, fits, held, spent }).toStrictEqual({
          underOneChat: { why: "limit", staffRead: "limit", reached: false },
          fits: { why: null, staffRead: undefined, reached: false },
          held: { why: "held", staffRead: "held", reached: false },
          spent: { why: "spent", staffRead: "spent", reached: false },
        });
      });

      it("runs on the default rule while what staff chose can't run here, and says what was chosen", async () => {
        const { admin: by } = await admin();
        await by.api.aiProviders.setSource("grasp");
        // A model a later catalog no longer lists, as a release would leave it.
        const retired = "anthropic/claude-opus-1";
        await env.DB.prepare(
          "INSERT INTO org_settings (kind, value, updated_at) VALUES ('grasp_ai_model', ?, ?)"
        )
          .bind(JSON.stringify({ model: retired }), Date.now())
          .run();
        await plan(platformAnthropicKey, [
          answered("anthropic-messages", "On the default."),
        ]);

        const answer = await models(env).call(
          await callOf(graspAi.models[0].model)
        );
        const snapshot = await adminSnapshot();

        expect({
          answer: answer.text,
          chosen: snapshot.graspAi?.chosen,
          model: snapshot.graspAi?.model,
          // Where Grasp has no key for a chosen model's provider, the
          // default rule's too, as this deployment's keys say it.
          noKey: graspAiOf({ organization: [], platform: ["anthropic"] }, gpt),
          noKeyAtAll: graspAiOf({ organization: [], platform: [] }, gpt),
          standing: graspModelStanding(
            { organization: [], platform: ["anthropic"] },
            gpt
          ),
        }).toStrictEqual({
          answer: "On the default.",
          chosen: retired,
          model: graspAi.models[0].model,
          noKey: graspAi.models[0],
          noKeyAtAll: undefined,
          standing: { refused: "no_key" },
        });
      });

      it("offers only the catalog's models the gateway can route for their provider, at finite list prices", () => {
        const anthropicModels: Readonly<Record<string, Model<Api>>> =
          ANTHROPIC_MODELS;
        const base = Object.values(anthropicModels).find(
          (each) => each.api === "anthropic-messages" && each.cost.input > 0
        );
        const choice = { model: "anthropic/a-model", name: "A model" };
        const offered = (change: Partial<Model<Api>>) =>
          base === undefined
            ? "no catalog"
            : pricedModelOf("anthropic", choice, { ...base, ...change }) !==
              undefined;
        const priced = (input: number, output: number) =>
          base === undefined
            ? "no catalog"
            : offered({ cost: { ...base.cost, input, output } });
        const cached = (cacheRead: number, cacheWrite: number) =>
          base === undefined
            ? "no catalog"
            : offered({ cost: { ...base.cost, cacheRead, cacheWrite } });

        expect({
          asListed: offered({}),
          apiTheProviderHasNoEndpointFor: offered({
            api: "openai-completions",
          }),
          apiNoAdapterTakes: offered({ api: "google-generative-ai" }),
          infiniteInput: priced(Number.POSITIVE_INFINITY, 15),
          notANumberOutput: priced(3, Number.NaN),
          free: priced(0, 0),
          cacheReadNotANumber: cached(Number.NaN, 3.75),
          cacheWriteNegative: cached(0.3, -1),
          cacheFree: cached(0, 0),
          everyListedOneRoutes: graspAiModelsOf().every(
            (each) =>
              each.inputUsd > 0 &&
              Number.isFinite(each.inputUsd) &&
              Number.isFinite(each.outputUsd)
          ),
        }).toStrictEqual({
          asListed: true,
          apiTheProviderHasNoEndpointFor: false,
          apiNoAdapterTakes: false,
          infiniteInput: false,
          notANumberOutput: false,
          free: false,
          cacheReadNotANumber: false,
          cacheWriteNegative: false,
          cacheFree: true,
          everyListedOneRoutes: true,
        });
      });
    });
  });

  describe.each(providerCases)("the route to $model", (each) => {
    it("streams an answer, sending the key once, to the provider's own host only", async () => {
      const { key, model } = await connectCase(each);
      await plan(key, [answered(each.api, "Hello, Ada.")]);

      const answer = await models(env).call(await callOf(model));

      expect(answer).toMatchObject({
        text: "Hello, Ada.",
        usage: { inputTokens: 1000, outputTokens: 100 },
      });
      const [request] = await carrying(key);
      expect(request?.path).toBe(each.path);
      await expect(placesOf(key)).resolves.toStrictEqual(onlyAt(each));
    });

    it("waits out an answer that pauses mid-stream, and records its usage, cost and route in the audit log and its usage", async () => {
      const { key, model } = await connectCase(each);
      const parts = streamParts(each.api, {
        text: "Hello, Ada.",
        inputTokens: 1000,
        outputTokens: 100,
        pause: { at: 5, until: Promise.resolve() },
      });
      // Split at its pause: nothing else would pause it.
      expect(parts).toHaveLength(2);
      const [begun = "", rest = ""] = parts;
      const paused = crypto.randomUUID();
      await plan(key, [{ hold: begun, resume: { release: paused, rest } }]);
      const trigger = newPerson();

      // Read whole, with nothing told of its text as it streams.
      const call = watched(models(env).call(await callOf(model, { trigger })));
      // Let go of the held answer however the test ends, and wait for it:
      // after the test's own error, never in its place.
      onTestFinished(async () => {
        await release(paused);
        await call.done;
      });
      await answerBegun(key, call);
      await release(paused);

      const answer = await call.promise;
      const [event] = await auditedFor(trigger.userId, 1);
      // Written in the background after its audit event.
      const rows = await recordedUsage(spendMonth(env), 1, {
        personId: trigger.userId,
      });
      expect({
        text: answer.text,
        priced: answer.cost > 0,
      }).toStrictEqual({
        text: "Hello, Ada.",
        // At its list prices; a custom endpoint's model has none.
        priced: each.provider !== "openai-compatible",
      });
      expect(event).toMatchObject({
        action: "model.call",
        model: {
          provider: each.provider,
          inputTokens: 1000,
          outputTokens: 100,
        },
        cost: { amount: answer.cost },
        detail: {
          outcome: "answered",
          transport: "connect",
          region: each.region,
          credential: "organization",
        },
      });
      expect(rows).toMatchObject([
        {
          model,
          credential: "organization",
          inputTokens: 1000,
          outputTokens: 100,
          cost: answer.cost,
        },
      ]);
    });

    it("stops a request its caller cancels mid-answer as it waits for the answer whole", async () => {
      const { key, model } = await connectCase(each);
      const begun = streamText(each.api, {
        text: "Hello",
        inputTokens: 1000,
        outputTokens: 100,
        cut: 3,
      });
      await plan(key, [{ hold: begun }]);
      const cancel = new AbortController();
      const trigger = newPerson();

      const call = watched(
        outcome(
          models(env).call(
            await callOf(model, { trigger, signal: cancel.signal })
          )
        )
      );
      // Cancelled however the test ends, and waited for.
      onTestFinished(async () => {
        cancel.abort();
        await call.done;
      });
      await answerBegun(key, call);
      cancel.abort();

      await expect(call.promise).resolves.toBe("model.failed");
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event?.detail).toMatchObject({
        outcome: "failed",
        errorType: "cancelled",
        status: 200,
      });
      await providerRequestDropped(key);
    });

    it("stops the provider's request when its caller cancels before the answer began", async () => {
      const { key, model } = await connectCase(each);
      await plan(key, [{ hang: true }]);
      const cancel = new AbortController();

      const call = outcome(
        models(env).call(await callOf(model, { signal: cancel.signal }))
      );
      await vi.waitFor(
        async () => {
          await expect(carrying(key)).resolves.toHaveLength(1);
        },
        { timeout: 10_000, interval: 50 }
      );
      cancel.abort();

      await expect(call).resolves.toBe("model.failed");
      // Long before the call's deadline, which connect would stop it at.
      await vi.waitFor(
        async () => {
          const [request] = await carrying(key);
          expect(request?.dropped).toBeTruthy();
        },
        { timeout: 5000, interval: 50 }
      );
    });

    it("fails a request that takes longer than its timeout, saying the provider isn't answering", async () => {
      const { key, model } = await connectCase(each);
      await plan(key, [{ hang: true }]);
      const trigger = newPerson();

      const late = await outcome(
        models(env).call(await callOf(model, { trigger, timeoutMs: 500 }))
      );

      expect(late).toBe("model.provider_unavailable");
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event?.detail).toMatchObject({
        outcome: "failed",
        errorType: "timeout",
      });
    });

    it("waits out a rate limit it can within its deadline, and is refused for one it can't", async () => {
      const { key, model } = await connectCase(each);
      await plan(key, [
        { status: 429, headers: { "retry-after": "1" } },
        answered(each.api, "After the wait."),
        { status: 429, headers: { "retry-after": "3600" } },
      ]);

      const waited = await models(env).call(await callOf(model));
      // Its wait, held to core's most (a minute), ends past its deadline.
      const refused = await outcome(
        models(env).call(await callOf(model, { timeoutMs: 10_000 }))
      );

      expect([waited.text, refused]).toStrictEqual([
        "After the wait.",
        "model.rate_limited",
      ]);
      await expect(carrying(key)).resolves.toHaveLength(3);
    });

    it("fails a call whose key the provider refuses, without asking again, and says so in its status", async () => {
      const { key, model } = await connectCase(each);
      await plan(key, [{ status: 401 }]);
      const trigger = newPerson();

      const refused = await outcome(
        models(env).call(await callOf(model, { trigger }))
      );
      const asked = await carrying(key);
      const { admin: by } = await admin();
      const { providers } = await by.api.aiProviders.list();

      expect([refused, asked.length]).toStrictEqual([
        "model.provider_key_failed",
        1,
      ]);
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event?.detail).toMatchObject({ outcome: "failed", status: 401 });
      expect(providers[0]?.status).toMatchObject({
        lastFailure: "auth",
        lastStatus: 401,
      });
    });
  });
});
