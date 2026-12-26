import type { AssistantMessage } from "@earendil-works/pi-ai";
import { isContextOverflow } from "@earendil-works/pi-ai/utils/overflow";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { obj, str } from "@earendil-works/pi-schema";
import type { AuditEvent } from "@grasp-os/shared/audit";
import { appIdSchema } from "@grasp-os/shared/ids";
import { isRecord } from "@grasp-os/shared/json";
import type { ModelWait } from "@grasp-os/shared/models";
import { teammateErrors } from "@grasp-os/shared/teammates";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { aiModelsKind } from "../src/ai-model-choice.ts";
import { spendMonth } from "../src/model-spend.ts";
import { modelFailureOf, models } from "../src/models.ts";
import type { ModelCall } from "../src/models.ts";
import { platformAi } from "../src/platform-ai.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { runMinuteTasks } from "./maintenance.ts";
import { countingEnv, fakeProviderFor } from "./model-provider.ts";
import type { ProviderReply } from "./model-provider.ts";
import {
  answersRecorded,
  providerHealthRows,
  recordedUsage,
} from "./model-usage.ts";
import { outcome, signedInApi } from "./sign-in.ts";

// The provider behind connect is the outside system here: a fake that
// answers in each provider's own wire format. Everything else is real,
// connect and the ledger down to the audit log.

/**
 * The most core's own work may add before an answer's first words reach
 * its caller: the rules, the quota policy read from D1, and admission by
 * the model ledger, with the provider answering at once. Stephen's whole
 * turn has 2.3 seconds to his first sound, most of it the
 * model's; core, in workerd, takes a few tens of milliseconds, so this
 * leaves room for a slow CI runner while still failing on a new round
 * trip, or a wait, before the first token.
 */
const firstTokenBudgetMs = 500;

/** A model that doesn't think, on chat completions. */
const mistral = "mistral/mistral-large-2512";
const anthropic = "anthropic/claude-sonnet-4-5";
const openai = "openai/gpt-5.4";

/** The models the organization chose here: its default, then its fallbacks. */
const chosen = [mistral, anthropic, openai];

const answer = (text: string): ProviderReply => ({
  text,
  inputTokens: 1000,
  outputTokens: 100,
});

/**
 * Core's env with the provider answering with `replies` for `models`, the
 * organization's choice.
 */
const withProvider = async (
  replies: ProviderReply[],
  { models: choice = chosen }: { models?: string[] } = {}
) => {
  const provider = await fakeProviderFor(choice, ...replies);
  const providerEnv: Env = { ...env };
  return { provider, providerEnv };
};

const idp = mockIdp();

/**
 * Where the calls here work: an App of their own, made before the first
 * test and kept for the rest, as every call's context must exist.
 */
let madeWork: ModelCall<undefined>["work"] | undefined;

/** Makes the calls' App, before the file's first test. */
const makeWork = async (): Promise<void> => {
  if (madeWork !== undefined) {
    return;
  }
  const builder = await signedInApi(idp, "builder");
  const { id } = await builder.api.apps.create({ name: "Models" });
  const appId = appIdSchema.parse(id);
  madeWork = {
    authority: {
      subject: { type: "app", appId },
      onBehalfOf: builder.userId,
      mode: "interactive",
      appVersion: 1,
    },
    context: { type: "app", appId },
  };
};

/** The calls' work context, once made. */
const work = (): ModelCall<undefined>["work"] => {
  if (madeWork === undefined) {
    throw new Error("The tests' App isn't made yet");
  }
  return madeWork;
};

/** A caller's own check before each request that asks `stop`. */
const checking = (
  stop: () => void
): Pick<ModelCall<undefined>, "reauthorize"> => ({
  reauthorize: async () => {
    await Promise.resolve();
    stop();
  },
});

/** A person no other test uses, so their audit events are this test's. */
const newPerson = () =>
  ({ type: "person", userId: `person-${crypto.randomUUID()}` }) as const;

// Efforts: Claude Opus 4.8 and GPT-5.6 Sol take all five levels; GPT-5.4 none
// past xhigh, Claude Sonnet 4.5 none past high, Claude Opus 4.6 all but
// xhigh, and Mistral Small high only. Mistral Large 2512 doesn't think.
const opus = "anthropic/claude-opus-4-8";
const opus46 = "anthropic/claude-opus-4-6";
const sol = "openai/gpt-5.6-sol";
const mistralSmall = "mistral/mistral-small-latest";
/** A model whose window is small: GPT-4's 8,191 tokens, on OpenRouter. */
const smallModel = "openrouter/openai/gpt-4";
/** A model whose catalog maximum is its window. */
const wholeWindow = "mistral/magistral-medium-latest";
/** A model whose catalog maximum is pi's filler, 90% of its window. */
const unreportedMaximum = "openrouter/deepseek/deepseek-chat-v3.1";
/** A model with a maximum of its own, on chat completions. */
const mistralLarge = "mistral/mistral-large-latest";

/** The request body a call to `model` at `effort` sent the provider. */
const sentAt = async (
  model: string,
  effort?: ModelCall<undefined>["effort"]
): Promise<unknown> => {
  const { provider, providerEnv } = await withProvider([answer("Hello.")], {
    models: [model],
  });
  await models(providerEnv).call({
    model,
    input: "Say hello.",
    effort,
    purpose: "chat.turn",
    trigger: newPerson(),
    work: work(),
  });
  return provider.requests[0]?.body;
};

/** The audit events triggered by `userId`, once `count` have arrived. */
const auditedFor = async (
  userId: string,
  count: number
): Promise<AuditEvent[]> => {
  const mine = async () => {
    const events = await allEvents();
    return events.filter(
      ({ actor }) => actor.type === "person" && actor.userId === userId
    );
  };
  await vi.waitFor(
    async () => {
      await expect(mine()).resolves.toHaveLength(count);
    },
    { timeout: 10_000, interval: 50 }
  );
  return await mine();
};

/** A database or audit log that is down. */
const refuse = (): never => {
  throw new Error("Unavailable");
};

/** The calls each cap test makes, one after another, as a person would. */
const capCalls = async (providerEnv: Env, model: string) => {
  const working = work();
  const appId =
    "context" in working && working.context.type === "app"
      ? working.context.appId
      : undefined;
  const asked = [
    { maxTokens: 500 },
    {},
    { maxTokens: 10_000_000 },
    // An App's bound, as its admin approved it.
    {
      maxTokens: 2000,
      binding: { app: appIdSchema.parse(appId), alias: "writer" },
    },
  ];
  for (const ask of asked) {
    // oxlint-disable-next-line no-await-in-loop -- one after another
    await models(providerEnv).call({
      model,
      input: "Write something.",
      ...ask,
      purpose: ask.maxTokens === 2000 ? "app.resource" : "chat.turn",
      trigger: newPerson(),
      work: working,
    });
  }
};

// A test waits up to 10 seconds for a call's audit events (`auditedFor`),
// which reach the log through the audit outbox after the answer. Under
// the default five seconds a slow event would fail as a test timeout, not
// as the events that never came. No test waits more than once, so thirty
// seconds holds that wait and the calls around it on a slow runner.
describe("model gateway", { timeout: 30_000 }, () => {
  beforeEach(makeWork);

  it.each([mistral, anthropic, openai])(
    "answers a chat call to %s, sending it the whole conversation",
    async (model) => {
      const { provider, providerEnv } = await withProvider([
        answer("Hello, Ada."),
      ]);

      const result = await models(providerEnv).call({
        model,
        system: "Greet people by name.",
        messages: [
          { role: "user", content: "Hi, I'm Ada." },
          { role: "assistant", content: "Hi! What can I do?" },
          { role: "user", content: "Say hello." },
        ],
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });

      expect(result).toMatchObject({
        text: "Hello, Ada.",
        output: undefined,
        usage: { inputTokens: 1000, outputTokens: 100 },
      });
      expect(provider.requests).toHaveLength(1);
      // The whole conversation went along, not only the last turn.
      const body = JSON.stringify(provider.requests[0]?.body);
      for (const text of [
        "Greet people by name.",
        "Hi, I'm Ada.",
        "Say hello.",
      ]) {
        expect(body).toContain(text);
      }
    }
  );

  it("asks a model that thinks for an effort with each provider's own parameter", async () => {
    await expect(sentAt(opus, "max")).resolves.toMatchObject({
      thinking: { type: "adaptive" },
      output_config: { effort: "max" },
    });
    await expect(sentAt(sol, "max")).resolves.toMatchObject({
      reasoning: { effort: "max" },
    });
    await expect(sentAt(mistralSmall, "high")).resolves.toMatchObject({
      reasoning_effort: "high",
    });
  });

  it("has a call that asks one thing once keep nothing of its question in the provider's cache, only its instructions", async () => {
    const once = { system: "Greet people.", input: "Say hello." };
    const talk = {
      system: "Greet people.",
      messages: [
        { role: "user" as const, content: "I'm Ada." },
        { role: "assistant" as const, content: "Hi!" },
        { role: "user" as const, content: "Say hello." },
      ],
    };
    const bodies: unknown[] = [];
    for (const model of [opus, sol]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      const { provider, providerEnv } = await withProvider(
        [answer("Hello."), answer("Hello.")],
        { models: [model] }
      );
      for (const asked of [once, talk]) {
        // oxlint-disable-next-line no-await-in-loop -- one after another
        await models(providerEnv).call({
          ...asked,
          model,
          purpose: "workflow.step",
          trigger: newPerson(),
          work: work(),
        });
      }
      bodies.push(...provider.requests.map(({ body }) => body));
    }
    const marked = { cache_control: { type: "ephemeral" } };
    const [claudeOnce, claudeTalk, gptOnce, gptTalk] = bodies;
    expect(claudeOnce).toMatchObject({ system: [marked] });
    expect(claudeOnce).toHaveProperty("messages", [
      { role: "user", content: [{ type: "text", text: "Say hello." }] },
    ]);
    // The next turn of a conversation reads what this one kept.
    expect(claudeTalk).toMatchObject({
      system: [marked],
      messages: [{}, {}, { content: [marked] }],
    });
    // Without it, OpenAI keeps all up to the end of the question by itself.
    expect(gptOnce).toHaveProperty("prompt_cache_options", {
      mode: "explicit",
    });
    expect(gptTalk).not.toHaveProperty("prompt_cache_options");
  });

  it("sends Mistral only the fields its chat completions take, or it refuses the request", async () => {
    // A model with a maximum of its own, so the request carries a cap.
    const body = await sentAt(mistralLarge, "high");
    expect(body).toHaveProperty("max_tokens");
    expect(body).not.toHaveProperty("store");
    expect(body).not.toHaveProperty("max_completion_tokens");
    expect(body).not.toHaveProperty("stream_options");
    expect(JSON.stringify(body)).not.toContain('"developer"');
  });

  it("asks a model that lacks the effort asked for the next one up it takes, or its highest", async () => {
    // The next level up it has, or its highest when it has none above.
    expect({
      gpt54: await sentAt(openai, "max"),
      sonnet45: await sentAt(anthropic, "max"),
      opus46: await sentAt(opus46, "xhigh"),
      mistralSmall: await sentAt(mistralSmall, "medium"),
    }).toStrictEqual({
      gpt54: await sentAt(openai, "xhigh"),
      sonnet45: await sentAt(anthropic, "high"),
      opus46: await sentAt(opus46, "max"),
      mistralSmall: await sentAt(mistralSmall, "max"),
    });
  });

  it("asks for medium effort when a call names none, and a model that doesn't think as before", async () => {
    // One request at a time: a provider connected for the next stops
    // answering the last.
    for (const model of [opus, sol, mistralSmall, anthropic]) {
      // oxlint-disable-next-line no-await-in-loop -- one model at a time
      const unnamed = await sentAt(model);
      // oxlint-disable-next-line no-await-in-loop -- one model at a time
      expect(unnamed).toStrictEqual(await sentAt(model, "medium"));
    }
    await expect(sentAt(opus)).resolves.toMatchObject({
      output_config: { effort: "medium" },
    });
    await expect(sentAt(sol)).resolves.toMatchObject({
      reasoning: { effort: "medium" },
    });
    const maxOfNone = await sentAt(mistral, "max");
    expect(maxOfNone).toStrictEqual(await sentAt(mistral));
  });

  it("asks for careful work at the level each model does best, and records that level", async () => {
    const sonnet = "anthropic/claude-sonnet-5-5";
    const sonnetElsewhere = "openrouter/anthropic/claude-sonnet-5.5";
    for (const [model, effort] of [
      [sonnet, "high"],
      [sonnetElsewhere, "high"],
      [sol, "medium"],
      [mistralSmall, "medium"],
      [mistral, undefined],
    ] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one model at a time
      const careful = await sentAt(model, "careful");
      // oxlint-disable-next-line no-await-in-loop -- one model at a time
      expect(careful).toStrictEqual(await sentAt(model, effort));
    }
    const trigger = newPerson();
    const { provider, providerEnv } = await withProvider(
      [{ status: 401, errorType: "authentication_error" }, answer("Two")],
      { models: [sonnet, sol] }
    );
    const result = await models(providerEnv).call({
      model: sonnet,
      input: "Take care.",
      effort: "careful",
      purpose: "chat.turn",
      trigger,
      work: work(),
    });
    expect({
      model: result.model,
      requests: provider.requests.length,
      fallback: provider.requests[1]?.body,
    }).toMatchObject({
      model: sol,
      requests: 2,
      fallback: { reasoning: { effort: "medium" } },
    });
    const events = await auditedFor(trigger.userId, 3);
    expect(
      Object.fromEntries(
        events
          .filter(({ action }) => action === "model.call")
          .map(({ model, detail }) => [model?.model, detail.effort])
      )
    ).toStrictEqual({
      "claude-sonnet-5-5": "high",
      "gpt-5.6-sol": "medium",
    });
  });

  it("records in the audit log the effort each request asked its model for", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider(
      [answer("One"), answer("Two"), answer("Three")],
      { models: [opus, openai, mistral] }
    );
    for (const model of [opus, openai, mistral]) {
      // oxlint-disable-next-line no-await-in-loop -- one after another
      await models(providerEnv).call({
        model,
        input: "Think hard.",
        effort: "max",
        purpose: "chat.turn",
        trigger,
        work: work(),
      });
    }

    const events = await auditedFor(trigger.userId, 3);
    // GPT-5.4 has no max; Mistral Large 2512 doesn't think.
    expect(
      Object.fromEntries(
        events.map(({ model, detail }) => [model?.model, detail.effort])
      )
    ).toStrictEqual({
      "claude-opus-4-8": "max",
      "gpt-5.4": "xhigh",
      "mistral-large-2512": null,
    });
  });

  it("returns structured output parsed with the call's schema", async () => {
    const { providerEnv } = await withProvider([
      answer('```json\n{ "vendor": "Acme", "total": 42.5 }\n```'),
    ]);

    const result = await models(providerEnv).call({
      model: anthropic,
      system: "Read the invoice.",
      input: { invoice: "Acme, total 42.50" },
      schema: z.object({ vendor: z.string(), total: z.number() }),
      purpose: "workflow.step",
      trigger: newPerson(),
      work: work(),
    });

    expect(result.output).toStrictEqual({ vendor: "Acme", total: 42.5 });
  });

  it.each([
    'It is 40 and "tax" of 2.\n{ "total": 42 }',
    'With tax:\n```json\n{ "total": 42 }\n```',
  ])("takes the JSON after words, asking once: %s", async (text) => {
    const { provider, providerEnv } = await withProvider([answer(text)]);

    const { output } = await models(providerEnv).call({
      model: mistral,
      input: "What's the total?",
      schema: z.object({ total: z.number() }),
      purpose: "workflow.step",
      trigger: newPerson(),
      work: work(),
    });

    expect({ output, asked: provider.requests.length }).toStrictEqual({
      output: { total: 42 },
      asked: 1,
    });
  });

  it("asks again rather than take a piece of JSON cut short", async () => {
    const { provider, providerEnv } = await withProvider([
      answer('Both:\n{ "items": [{ "name": "one" },\n{ "name": "two" }'),
      answer('{ "total": 2 }'),
    ]);

    const { output } = await models(providerEnv).call({
      model: mistral,
      input: "What's the total?",
      schema: z.object({ total: z.number().optional() }),
      purpose: "workflow.step",
      trigger: newPerson(),
      work: work(),
    });

    expect({ output, asked: provider.requests.length }).toStrictEqual({
      output: { total: 2 },
      asked: 2,
    });
  });

  it("asks once more when the answer doesn't match the schema", async () => {
    const trigger = newPerson();
    const { provider, providerEnv } = await withProvider([
      answer("The total is 42."),
      answer('{ "total": 42 }'),
    ]);

    const result = await models(providerEnv).call({
      model: mistral,
      input: "What's the total?",
      schema: z.object({ total: z.number() }),
      purpose: "workflow.step",
      trigger,
      work: work(),
    });

    // Both requests count.
    expect(result).toMatchObject({
      output: { total: 42 },
      usage: { inputTokens: 2000, outputTokens: 200 },
    });
    // The second request shows the model its answer and why it didn't fit.
    expect(provider.requests).toHaveLength(2);
    expect(JSON.stringify(provider.requests[1]?.body)).toMatch(
      /The total is 42\..*isn't JSON/u
    );
    const events = await auditedFor(trigger.userId, 2);
    expect(events.map(({ detail }) => detail)).toStrictEqual(
      expect.arrayContaining([
        expect.objectContaining({ attempt: 1, outcome: "invalid_output" }),
        expect.objectContaining({ attempt: 2, outcome: "answered" }),
      ])
    );
  });

  it("fails when the answer doesn't match the schema the second time either", async () => {
    const trigger = newPerson();
    const { provider, providerEnv } = await withProvider([
      answer('{ "total": "forty-two" }'),
      answer('{ "total": "still forty-two" }'),
    ]);

    await expect(
      outcome(
        models(providerEnv).call({
          model: mistral,
          input: "What's the total?",
          schema: z.object({ total: z.number() }),
          purpose: "workflow.step",
          trigger,
          work: work(),
        })
      )
    ).resolves.toBe("model.invalid_output");
    expect(provider.requests).toHaveLength(2);
    // The feedback names what didn't fit.
    expect(JSON.stringify(provider.requests[1]?.body)).toContain("total");
    await expect(auditedFor(trigger.userId, 2)).resolves.toHaveLength(2);
  });

  it("lets only the opportunity map's own call through its route on Grasp's key: never another model, nor a call from outside the onboarding", async () => {
    const { provider, providerEnv } = await withProvider([answer("Hi.")]);
    const mapCall = async (model: string, from: ModelCall<undefined>["work"]) =>
      await outcome(
        models(providerEnv).opportunityMap({
          model,
          input: "Write the map.",
          purpose: "onboarding.opportunity_map",
          trigger: newPerson(),
          work: from,
        })
      );
    expect({
      otherModel: await mapCall(opus, { onboarding: true }),
      fromAnApp: await mapCall(platformAi.opportunityMap.model, work()),
      sent: provider.requests.length,
    }).toStrictEqual({
      otherModel: "model.not_allowed",
      fromAnApp: "model.not_allowed",
      sent: 0,
    });
  });

  it("refuses a model the organization didn't choose, before anything is sent", async () => {
    const { provider, providerEnv } = await withProvider([], {
      models: [mistral],
    });
    const call = async (model: string) =>
      await models(providerEnv).call({
        model,
        input: "Hello.",
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });

    // A model the gateway offers, but not one the organization chose.
    await expect(outcome(call(anthropic))).resolves.toBe("model.not_allowed");
    // A provider the gateway doesn't offer at all.
    await expect(outcome(call("google/gemini-3-pro"))).resolves.toBe(
      "model.not_allowed"
    );
    // A model with no provider named.
    await expect(outcome(call("mistral-large-latest"))).resolves.toBe(
      "model.not_allowed"
    );
    await expect(call(anthropic)).rejects.toMatchObject({
      code: "model.not_allowed",
      details: { model: anthropic },
    });
    expect(provider.requests).toStrictEqual([]);
  });

  it.each([
    [
      "both input and messages",
      { input: "Hi.", messages: [{ role: "user", content: "Hi." }] },
    ],
    ["neither input nor messages", {}],
    [
      "messages that end with the model's turn",
      { messages: [{ role: "assistant", content: "Hi." }] },
    ],
    [
      "a purpose that isn't a dotted name",
      { input: "Hi.", purpose: "Summarise this invoice" },
    ],
    [
      "a trigger the audit log doesn't know",
      { input: "Hi.", trigger: { type: "admin" } },
    ],
  ])("refuses a call with %s", async (_, fields) => {
    const { provider, providerEnv } = await withProvider([answer("Hi.")]);
    // SAFETY: invalid on purpose: what a caller that isn't type-checked (a
    // workflow isolate, say) could send, which the gateway must refuse.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const call = {
      model: mistral,
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
      ...fields,
    } as ModelCall<undefined>;
    await expect(outcome(models(providerEnv).call(call))).resolves.toBe(
      "model.invalid_call"
    );
    expect(provider.requests).toStrictEqual([]);
  });

  it.each([
    [
      "more IDs than an event names",
      [
        ...Array.from({ length: 150 }, (_, i) => `doc-${i}`),
        // Each ID once.
        "doc-0",
      ],
      { kept: 100, dropped: 50 },
    ],
    [
      // Within the count, but two bytes a character: an event with all of
      // them would be too large for the audit log.
      "IDs too large to record together",
      Array.from({ length: 100 }, (_, i) => `${i}`.padEnd(256, "é")),
      { kept: 50, dropped: 50 },
    ],
  ])(
    "sends a call whose provenance has %s, and records as much of it as fits",
    async (_, provenance, { kept, dropped }) => {
      const trigger = newPerson();
      const { provider, providerEnv } = await withProvider([answer("Hi.")]);

      await expect(
        outcome(
          models(providerEnv).call({
            model: anthropic,
            input: "Hi.",
            purpose: "chat.turn",
            trigger,
            work: work(),
            provenance,
          })
        )
      ).resolves.toBe("ok");

      expect(provider.requests).toHaveLength(1);
      const [event] = await auditedFor(trigger.userId, 1);
      expect({
        provenance: event?.provenance,
        dropped: event?.detail.provenanceDropped,
      }).toStrictEqual({
        provenance: [...new Set(provenance)].slice(0, kept),
        dropped,
      });
    }
  );

  it("audits every call as metadata: who asked, why, model, tokens, cost, provenance", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider([
      {
        text: "It's due on 1 October.",
        inputTokens: 1_000_000,
        outputTokens: 100_000,
      },
    ]);

    await models(providerEnv).call({
      model: anthropic,
      input: "When is the Acme invoice due?",
      purpose: "chat.turn",
      trigger,
      work: work(),
      provenance: ["doc-invoice-1", "mail-2"],
      requestId: "request-1",
    });

    const [event] = await auditedFor(trigger.userId, 1);
    expect(event).toMatchObject({
      source: "core",
      actor: trigger,
      action: "model.call",
      requestId: "request-1",
      provenance: ["doc-invoice-1", "mail-2"],
      model: {
        provider: "anthropic",
        model: "claude-sonnet-4-5",
        inputTokens: 1_000_000,
        outputTokens: 100_000,
      },
      cost: { currency: "USD" },
      detail: {
        purpose: "chat.turn",
        outcome: "answered",
        attempt: 1,
      },
    });
    // At Claude Sonnet 4.5's long-context prices, as its prompt is past
    // 200K tokens: $6 per million tokens in, $22.50 out.
    expect(event?.cost?.amount).toBeCloseTo(8.25);
    // Never the prompt or the answer.
    const stored = JSON.stringify(event);
    expect(stored).not.toContain("Acme");
    expect(stored).not.toContain("October");
  });

  it("says when an answer stopped at the model's output limit", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider([
      { ...answer("The first part of a long"), truncated: true },
    ]);

    const result = await models(providerEnv).call({
      model: mistral,
      input: "Write a long essay.",
      purpose: "chat.turn",
      trigger,
      work: work(),
    });

    expect(result).toMatchObject({
      text: "The first part of a long",
      truncated: true,
    });
    const [event] = await auditedFor(trigger.userId, 1);
    expect(event?.detail).toMatchObject({ outcome: "truncated" });
  });

  it.each([
    // Worded by what was seen: the key refused, requests limited.
    [anthropic, 401, "authentication_error", 1, "model.provider_key_failed"],
    [openai, 402, "insufficient_quota", 1, "model.rate_limited"],
    // Refused for a moment: tried twice more, after the wait it asks for,
    // before it is told it is rate-limited, not that it failed.
    [mistral, 429, "rate_limit_error", 3, "model.rate_limited"],
    // Never asked again: the provider may have taken it on, and billed it.
    [anthropic, 503, "overloaded_error", 1, "model.provider_unavailable"],
    // The request itself refused: the same again gets the same.
    [anthropic, 400, "invalid_request_error", 1, "model.request_refused"],
  ])(
    "audits a call to %s the provider refuses with %i, with its final request ID, status and error type",
    async (model, status, errorType, requests, told) => {
      const trigger = newPerson();
      const { provider, providerEnv } = await withProvider(
        Array.from({ length: requests }, (_, index) => ({
          status,
          errorType,
          headers: {
            "retry-after": "1",
            "request-id": `attempt-${index + 1}`,
          },
        })),
        // No fallback to try instead.
        { models: [model] }
      );

      await expect(
        outcome(
          models(providerEnv).call({
            model,
            input: "Hello.",
            purpose: "chat.turn",
            trigger,
            work: work(),
          })
        )
      ).resolves.toBe(told);
      expect(provider.requests).toHaveLength(requests);
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event).toMatchObject({
        action: "model.call",
        detail: {
          outcome: "failed",
          attempt: 1,
          status,
          errorType,
          gatewayLogId: `attempt-${requests}`,
        },
      });
      // Never the provider's message, which may quote the prompt.
      expect(JSON.stringify(event)).not.toContain("Refused");
    }
  );

  it("reads a rate limit's wait from retry-after when retry-after-ms is blank, a decimal too, held to core's most", async () => {
    const { providerEnv } = await withProvider(
      Array.from({ length: 3 }, () => ({
        status: 429,
        errorType: "rate_limit_error",
        headers: { "retry-after-ms": " ", "retry-after": "60.5" },
      })),
      { models: [mistral] }
    );

    const told = await models(providerEnv)
      .call({
        model: mistral,
        input: "Hello.",
        // Too soon for the wait, so it is told it.
        timeoutMs: 10_000,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      })
      .then(() => "admitted")
      .catch((error: unknown) => error);
    expect(told).toMatchObject({
      code: "model.rate_limited",
      details: { retryAfterSeconds: 60 },
    });
  });

  it("fails as rate-limited, with the wait asked for, once waiting it out would take longer than a call waits on rate limits in all", async () => {
    const { provider, providerEnv } = await withProvider(
      [
        {
          status: 429,
          errorType: "rate_limit_error",
          headers: { "retry-after": "1" },
        },
        // A second wait past the minute a call waits in all.
        {
          status: 429,
          errorType: "rate_limit_error",
          headers: { "retry-after": "60" },
        },
      ],
      { models: [mistral] }
    );

    const told = await models(providerEnv)
      .call({
        model: mistral,
        input: "Hello.",
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      })
      .then(() => "answered")
      .catch((error: unknown) => error);

    expect({ told, requests: provider.requests.length }).toMatchObject({
      told: { code: "model.rate_limited", details: { retryAfterSeconds: 60 } },
      requests: 2,
    });
  });

  it.each([anthropic, mistral, openai])(
    "fails a call %s's model declines as a refused request, never as an outage",
    async (model) => {
      const { providerEnv } = await withProvider(
        [{ ...answer("I can't help with that."), refused: true }],
        { models: [model] }
      );

      await expect(
        outcome(
          models(providerEnv).call({
            model,
            input: "Hello.",
            purpose: "chat.turn",
            trigger: newPerson(),
            work: work(),
          })
        )
      ).resolves.toBe("model.request_refused");
    }
  );

  it("tells a call whose last request was lost that its provider isn't answering, not that it was rate-limited before", async () => {
    const trigger = newPerson();
    const { provider, providerEnv } = await withProvider(
      [
        {
          status: 429,
          errorType: "rate_limit_error",
          headers: { "retry-after": "1", "request-id": "first-refusal" },
        },
        { hang: true },
      ],
      { models: [mistral] }
    );

    await expect(
      outcome(
        models(providerEnv).call({
          model: mistral,
          input: "Hello.",
          timeoutMs: 5000,
          purpose: "chat.turn",
          trigger,
          work: work(),
        })
      )
    ).resolves.toBe("model.provider_unavailable");
    expect(provider.requests).toHaveLength(2);
    const [event] = await auditedFor(trigger.userId, 1);
    expect(event?.detail).toMatchObject({
      outcome: "failed",
      errorType: "timeout",
      status: null,
      gatewayLogId: null,
    });
  });

  it("fails a call that takes longer than its timeout, saying its provider isn't answering, and audits it", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider([{ hang: true }]);

    await expect(
      outcome(
        models(providerEnv).call({
          model: openai,
          input: "Hello.",
          timeoutMs: 100,
          purpose: "chat.turn",
          trigger,
          work: work(),
        })
      )
    ).resolves.toBe("model.provider_unavailable");
    const [event] = await auditedFor(trigger.userId, 1);
    expect(event?.detail).toMatchObject({
      outcome: "failed",
      errorType: "timeout",
    });
  });

  it.each([
    [
      "writing",
      {
        ...answer("The first words, then the rest."),
        // Never released: the answer is still on its way at the deadline.
        pause: { at: 9, until: Promise.withResolvers<boolean>().promise },
      },
    ],
    [
      "thinking",
      {
        ...answer("Words it never got to."),
        thinking: {
          text: "Weigh the options first.",
          tokens: 40,
          pause: { until: Promise.withResolvers<boolean>().promise },
        },
      },
    ],
  ])(
    "fails a call whose model is still %s when its time is up as too slow, never as an outage, and audits it",
    async (_doing, reply) => {
      const trigger = newPerson();
      const { providerEnv } = await withProvider([reply], {
        models: [anthropic],
      });

      await expect(
        outcome(
          models(providerEnv).call({
            model: anthropic,
            input: "Hello.",
            timeoutMs: 500,
            purpose: "chat.turn",
            trigger,
            work: work(),
          })
        )
      ).resolves.toBe("model.timeout");
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event?.detail).toMatchObject({
        outcome: "failed",
        errorType: "timeout",
      });
    }
  );

  it.each([
    { when: "before anything went out", first: [], checks: checking },
    {
      when: "at the last moment before anything went out",
      first: [],
      checks: (stop: () => void) => ({ beforeSend: stop }),
    },
    {
      when: "once its provider asked it to wait",
      first: [
        {
          status: 429,
          errorType: "rate_limit_error",
          headers: { "retry-after": "1" },
        },
      ],
      checks: checking,
    },
    {
      when: "as it asks again for an answer that fits",
      first: [answer("Not JSON.")],
      checks: checking,
    },
  ])(
    "fails a call its caller stops $when with the caller's own word, sending nothing more, to no other model either",
    async ({ first, checks }) => {
      const { provider, providerEnv } = await withProvider(first);

      const stopped = await outcome(
        models(providerEnv).call({
          input: "Hello.",
          schema: z.object({ ok: z.boolean() }),
          purpose: "chat.turn",
          trigger: newPerson(),
          work: work(),
          ...checks(() => {
            if (provider.requests.length === first.length) {
              throw teammateErrors.create("teammate.changed");
            }
          }),
        })
      );

      expect({ stopped, requests: provider.requests.length }).toStrictEqual({
        stopped: "teammate.changed",
        requests: first.length,
      });
    }
  );

  it("leaves no timer behind once a call has answered", async () => {
    const { providerEnv } = await withProvider([answer("Hello.")]);
    // The call's own deadline, told apart from any other timer the isolate
    // sets meanwhile (an outbox drain, say) by a timeout nothing else uses.
    const timeoutMs = 47_123;
    const set = vi.spyOn(globalThis, "setTimeout");
    const cleared = vi.spyOn(globalThis, "clearTimeout");
    try {
      await models(providerEnv).call({
        model: anthropic,
        input: "Hello.",
        timeoutMs,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });

      // A timer left would keep a Durable Object awake for the timeout.
      const ours = set.mock.calls.flatMap(([, delay], index): unknown[] =>
        delay === timeoutMs ? [set.mock.results[index]?.value] : []
      );
      expect(ours).toHaveLength(1);
      expect(cleared.mock.calls.map(([handle]) => handle)).toStrictEqual(
        expect.arrayContaining(ours)
      );
    } finally {
      set.mockRestore();
      cleared.mockRestore();
    }
  });

  // Each API names the cap its own way: Anthropic's messages `max_tokens`,
  // OpenAI's responses `max_output_tokens`, and Mistral's chat completions
  // `max_tokens` (it refuses OpenAI's `max_completion_tokens`). Claude Opus 4.8 and GPT-5.4 may write
  // 128,000 tokens, Mistral Large 262,144 of its 1,048,576.
  it.each([
    [opus, "max_tokens", 128_000],
    [openai, "max_output_tokens", 128_000],
    [mistralLarge, "max_tokens", 262_144],
  ])(
    "caps %s's answer at the call's limit or an App's bound, never above the model's maximum, and at that maximum when the call names none",
    async (model, field, maximum) => {
      const { provider, providerEnv } = await withProvider(
        [answer("One"), answer("Two"), answer("Three"), answer("Four")],
        { models: [model] }
      );

      await capCalls(providerEnv, model);

      expect(
        provider.requests.map(({ body }) =>
          isRecord(body) ? body[field] : undefined
        )
      ).toStrictEqual([500, maximum, maximum, 2000]);
    }
  );

  // pi's catalog gives Mistral's Magistral Medium its whole window as its
  // maximum, and an OpenRouter model whose limit OpenRouter doesn't report
  // 90% of its window. Sent, the window would bound it by pi's estimate of
  // the input, which the provider counts its own way. Each by its own
  // API's name for the cap: Mistral's `max_tokens`, OpenRouter's
  // `max_completion_tokens`.
  it.each([
    [wholeWindow, "max_tokens", "max_completion_tokens"],
    [unreportedMaximum, "max_completion_tokens", "max_tokens"],
  ])(
    "sends %s no cap of its own, only a cap the call names",
    async (model, field, other) => {
      const { provider, providerEnv } = await withProvider(
        [answer("One"), answer("Two"), answer("Three"), answer("Four")],
        { models: [model] }
      );

      await capCalls(providerEnv, model);

      expect(
        provider.requests.map(({ body }) =>
          isRecord(body) ? [body[field], body[other]] : undefined
        )
      ).toStrictEqual([
        [500, undefined],
        [undefined, undefined],
        // Never above the catalog's maximum, as the call asked.
        [expect.any(Number), undefined],
        [2000, undefined],
      ]);
    }
  );

  it("refuses a call through a binding that asks for more than the model can promise beside its request, never cutting it short", async () => {
    const { provider, providerEnv } = await withProvider([answer("Hi.")], {
      models: [smallModel],
    });
    const working = work();
    const appId =
      "context" in working && working.context.type === "app"
        ? working.context.appId
        : undefined;
    const call = async (maxTokens: number) =>
      await models(providerEnv).call({
        model: smallModel,
        input: "Write something.",
        maxTokens,
        purpose: "app.resource",
        trigger: newPerson(),
        work: work(),
        binding: {
          app: appIdSchema.parse(appId),
          alias: "writer",
        },
      });

    // A quarter of GPT-4's 8,191-token window, and one token more: a
    // bound leaves the rest for the request, below GPT-4's own 4,096.
    await expect(call(2048)).rejects.toMatchObject({
      code: "model.answer_too_long",
    });
    expect(provider.requests).toStrictEqual([]);
    await call(2047);
    expect(provider.requests.map(({ body }) => body)).toMatchObject([
      { max_completion_tokens: 2047 },
    ]);
  });

  it("keeps a paid answer when the audit log is down, and appends its event later", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider([answer("Hello, Ada.")]);
    const logDown = new Proxy(env.AUDIT_LOG, {
      get: () => refuse,
    });

    const result = await models({ ...providerEnv, AUDIT_LOG: logDown }).call({
      model: anthropic,
      input: "Say hello.",
      purpose: "chat.turn",
      trigger,
      work: work(),
    });

    expect(result.text).toBe("Hello, Ada.");
    // The clock drains what the log couldn't take.
    await runMinuteTasks();
    const [event] = await auditedFor(trigger.userId, 1);
    expect(event).toMatchObject({ action: "model.call", actor: trigger });
  });

  it("keeps a paid answer when the database refuses its audit event, and appends the event straight to the log", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider([answer("Hello, Ada.")]);
    // Reads still work, so the rules can check where the call works; every
    // write, the audit event's among them, is refused.
    const databaseDown = new Proxy(env.DB, {
      get: (target, key) => {
        if (key === "batch") {
          return refuse;
        }
        const value: unknown = Reflect.get(target, key);
        if (typeof value !== "function") {
          return value;
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });

    const result = await models({ ...providerEnv, DB: databaseDown }).call({
      model: anthropic,
      input: "Say hello.",
      purpose: "chat.turn",
      trigger,
      work: work(),
    });

    expect(result.text).toBe("Hello, Ada.");
    const [event] = await auditedFor(trigger.userId, 1);
    expect(event).toMatchObject({ action: "model.call", actor: trigger });
  });
});

/**
 * How long a streamed turn took to bring its first words to the caller,
 * in milliseconds; `release` lets the provider write the rest.
 */
const firstWordsMs = async (
  providerEnv: Env,
  question: string,
  release: () => void
): Promise<number | undefined> => {
  const agent = await models(providerEnv).agent({
    model: anthropic,
    purpose: "chat.turn",
    trigger: newPerson(),
    work: work(),
  });
  const started = performance.now();
  const stream = agent.stream(
    agent.model,
    normalizeContext({
      messages: [{ role: "user", content: question, timestamp: Date.now() }],
    })
  );
  let firstMs: number | undefined;
  for await (const event of stream) {
    if (firstMs === undefined && event.type === "text_delta") {
      firstMs = performance.now() - started;
      // Only now does the provider go on: an answer core held back until
      // its end would never get here.
      release();
    }
  }
  await stream.result();
  return firstMs;
};

/** The text of what came of a streamed answer. */
const textOf = ({ content }: AssistantMessage): string =>
  content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("");

describe("model gateway for agents", () => {
  beforeEach(makeWork);

  const codeTool = {
    name: "codemode",
    description: "Runs code.",
    parameters: obj({ code: str() }, { open: true }),
  };

  /** A conversation that offers the model the code tool. */
  const withTool = (question: string) =>
    normalizeContext({
      systemPrompt: "Use the tools.",
      messages: [{ role: "user", content: question, timestamp: Date.now() }],
      tools: [codeTool],
    });

  it.each([mistral, anthropic, openai])(
    "streams a tool call from %s through the gateway, and audits the request",
    async (model) => {
      const trigger = newPerson();
      const { provider, providerEnv } = await withProvider([
        {
          text: "Let me check.",
          toolCalls: [
            { id: "call_1", name: "codemode", arguments: { code: "1 + 1" } },
          ],
          inputTokens: 1000,
          outputTokens: 100,
        },
      ]);
      const agent = await models(providerEnv).agent({
        model,
        purpose: "chat.turn",
        trigger,
        work: work(),
      });

      const stream = agent.stream(agent.model, withTool("What is 1 + 1?"));
      const types = new Set<string>();
      for await (const event of stream) {
        types.add(event.type);
      }
      const final = await stream.result();

      const [request] = provider.requests;
      expect({
        streamed: types.has("toolcall_end"),
        stopReason: final.stopReason,
        toolCalls: final.content.flatMap((block) =>
          block.type === "toolCall" ? [[block.name, block.arguments]] : []
        ),
        // The tool went along.
        offered: JSON.stringify(request?.body).includes("Runs code."),
      }).toStrictEqual({
        streamed: true,
        stopReason: "toolUse",
        toolCalls: [["codemode", { code: "1 + 1" }]],
        offered: true,
      });
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event).toMatchObject({
        action: "model.call",
        actor: trigger,
        detail: { purpose: "chat.turn", outcome: "answered", attempt: 1 },
      });
    }
  );

  const continueAfterTool = async (
    model: string,
    thinking?: { text: string; tokens: number }
  ) => {
    const { provider, providerEnv } = await withProvider(
      [
        {
          text: "",
          thinking,
          toolCalls: [
            {
              id: "call00001",
              name: "codemode",
              arguments: { code: "1 + 1" },
            },
          ],
          inputTokens: 1000,
          outputTokens: 100,
        },
        answer("It is 2."),
      ],
      { models: [model] }
    );
    const agent = await models(providerEnv).agent({
      model,
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
    });
    const context = withTool("What is 1 + 1?");

    const called = await agent.stream(agent.model, context).result();
    const toolCall = called.content.find((block) => block.type === "toolCall");
    const followUp = normalizeContext({
      ...context,
      messages: [
        ...context.messages,
        called,
        {
          role: "toolResult",
          toolCallId: toolCall?.id ?? "",
          toolName: "codemode",
          content: [{ type: "text", text: "2" }],
          isError: false,
          timestamp: Date.now(),
        },
      ],
    });
    const answered = await agent.stream(agent.model, followUp).result();

    return { called, answered, provider };
  };

  it.each([mistral, anthropic, openai])(
    "goes on after a tool call that came with no text, with its result, on %s",
    async (model) => {
      const { called, answered, provider } = await continueAfterTool(model);

      expect({
        called: called.stopReason,
        answered: answered.stopReason,
        text: answered.content.flatMap((block) =>
          block.type === "text" ? [block.text] : []
        ),
        requests: provider.requests.length,
      }).toStrictEqual({
        called: "toolUse",
        answered: "stop",
        text: ["It is 2."],
        requests: 2,
      });
    }
  );

  it("sends Mistral its thinking and the matching tool result on the next request", async () => {
    const { called, answered, provider } = await continueAfterTool(
      mistralLarge,
      { text: "Use arithmetic.", tokens: 4 }
    );
    expect(called.stopReason).toBe("toolUse");
    expect(textOf(answered)).toBe("It is 2.");
    expect(provider.requests[1]?.body).toMatchObject({
      messages: [
        { role: "system" },
        { role: "user" },
        {
          role: "assistant",
          content: [
            {
              type: "thinking",
              thinking: [{ type: "text", text: "Use arithmetic." }],
            },
          ],
          tool_calls: [{ id: "call00001", function: { name: "codemode" } }],
        },
        {
          role: "tool",
          tool_call_id: "call00001",
          content: [{ type: "text", text: "2" }],
        },
      ],
    });
  });

  it("logs what a refusal says went wrong, and never its message, which may quote the prompt or a key", async () => {
    const prompt = "What is in the merger memo?";
    const key = "sk-live-4f9a8b7c6d5e4f3a";
    const problem = `Invalid 'messages[2].content': near '${prompt}' (key ${key})`;
    const { providerEnv } = await withProvider(
      [
        {
          status: 400,
          body: {
            error: {
              type: "invalid_request_error",
              code: "invalid_value",
              message: problem,
            },
          },
        },
      ],
      { models: [mistral] }
    );
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {
      // Kept for the test to read.
    });
    try {
      const agent = await models(providerEnv).agent({
        model: mistral,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });
      const failed = await agent.stream(agent.model, withTool(prompt)).result();

      const logged = warn.mock.calls
        .map(([fields]: unknown[]) => fields)
        .find(
          (fields) =>
            z.object({ event: z.literal("model.failed") }).safeParse(fields)
              .success
        );
      expect({ answer: failed.errorMessage, logged }).toMatchObject({
        answer: "The model call failed (400 invalid_request_error).",
        logged: {
          status: 400,
          providerErrorType: "invalid_request_error",
          providerErrorCode: "invalid_value",
        },
      });
      const text = JSON.stringify(logged);
      expect({
        prompt: text.includes(prompt),
        key: text.includes(key),
      }).toStrictEqual({ prompt: false, key: false });
    } finally {
      warn.mockRestore();
    }
  });

  it("refuses a model the organization didn't choose before the loop sends anything", async () => {
    const { provider, providerEnv } = await withProvider([], {
      models: [mistral],
    });

    await expect(
      outcome(
        models(providerEnv).agent({
          model: anthropic,
          purpose: "chat.turn",
          trigger: newPerson(),
          work: work(),
        })
      )
    ).resolves.toBe("model.not_allowed");
    expect(provider.requests).toStrictEqual([]);
  });

  it("admits each request by the organization's models as they stand then, and audits a refusal", async () => {
    const trigger = newPerson();
    const { provider, providerEnv } = await withProvider([answer("One.")]);
    const agent = await models(providerEnv).agent({
      model: anthropic,
      purpose: "chat.turn",
      trigger,
      work: work(),
    });

    await agent.stream(agent.model, withTool("First.")).result();
    // The organization stops choosing the model while the loop runs.
    await env.DB.prepare("UPDATE org_settings SET value = ? WHERE kind = ?")
      .bind(
        JSON.stringify({ defaultModel: mistral, fallbacks: [] }),
        aiModelsKind
      )
      .run();
    const second = await agent
      .stream(agent.model, withTool("Second."))
      .result();

    expect(second).toMatchObject({
      stopReason: "error",
      errorMessage: "The model call was refused (model.not_allowed).",
    });
    expect(provider.requests).toHaveLength(1);
    const events = await auditedFor(trigger.userId, 2);
    expect(events.map(({ action }) => action).toSorted()).toStrictEqual([
      "model.call",
      "model.refused",
    ]);
  });

  it("ends a refused request with a failure in its own words, and audits it", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider(
      [{ status: 401, errorType: "authentication_error" }],
      // No fallback to try instead.
      { models: [anthropic] }
    );
    const agent = await models(providerEnv).agent({
      model: anthropic,
      purpose: "chat.turn",
      trigger,
      work: work(),
    });

    const final = await agent.stream(agent.model, withTool("Hello.")).result();

    expect(final).toMatchObject({
      stopReason: "error",
      errorMessage:
        "Your AI provider is refusing your key (model.provider_key_failed).",
    });
    const [event] = await auditedFor(trigger.userId, 1);
    expect(event?.detail).toMatchObject({
      outcome: "failed",
      status: 401,
      errorType: "authentication_error",
    });
  });

  /** A stream's idle time, lowered from minutes for the tests. */
  const idleMs = 400;

  it.each([
    ["sends nothing at all", { hang: true } as const, ""],
    [
      "goes silent after its first words",
      {
        ...answer("The first words, then nothing."),
        // Never released: the provider says nothing more.
        pause: { at: 9, until: Promise.withResolvers<boolean>().promise },
      },
      "The first",
    ],
  ])(
    "fails a stream whose provider %s for too long as a failure of its own, never as a stop, and keeps what came",
    async (_case, reply, kept) => {
      const trigger = newPerson();
      const { providerEnv } = await withProvider([reply], {
        models: [anthropic],
      });
      const agent = await models({
        ...providerEnv,
        MODEL_STREAM_IDLE_MS: String(idleMs),
      }).agent({
        model: anthropic,
        purpose: "chat.turn",
        trigger,
        work: work(),
      });

      const final = await agent
        .stream(agent.model, withTool("Hello."))
        .result();

      expect({
        stopReason: final.stopReason,
        failure: modelFailureOf(final.errorMessage),
        kept: textOf(final),
      }).toStrictEqual({ stopReason: "error", failure: "model.timeout", kept });
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event?.detail).toMatchObject({
        outcome: "failed",
        errorType: "timeout",
      });
    }
  );

  /** The longest a stream may take, lowered from 15 minutes for the tests. */
  const ceilingMs = 400;

  it.each([
    [
      "still writing its answer",
      {
        ...answer("The first words, then the rest."),
        // Never released: the answer is still on its way at the ceiling.
        pause: { at: 9, until: Promise.withResolvers<boolean>().promise },
      },
      { stopReason: "length", failure: "model.failed", kept: "The first" },
      "truncated",
    ],
    [
      "still thinking, its thinking unsigned",
      {
        ...answer("Words it never got to."),
        thinking: {
          text: "Weigh the options first.",
          tokens: 40,
          // Never released: the thinking never gets its signature.
          pause: { until: Promise.withResolvers<boolean>().promise },
        },
      },
      { stopReason: "error", failure: "model.timeout", kept: "" },
      "failed",
    ],
    [
      "with no words yet",
      { hang: true } as const,
      { stopReason: "error", failure: "model.timeout", kept: "" },
      "failed",
    ],
  ])(
    "ends a stream that reaches the longest a stream may take %s as cut off at a limit where words came, so the next request carries them, else as a timeout",
    async (_case, reply, ended, audited) => {
      const trigger = newPerson();
      const { providerEnv } = await withProvider([reply], {
        models: [anthropic],
      });
      const agent = await models({
        ...providerEnv,
        MODEL_STREAM_CEILING_MS: String(ceilingMs),
      }).agent({
        model: anthropic,
        purpose: "chat.turn",
        trigger,
        work: work(),
      });

      const final = await agent
        .stream(agent.model, withTool("Hello."))
        .result();

      expect({
        stopReason: final.stopReason,
        failure: modelFailureOf(final.errorMessage),
        kept: textOf(final),
      }).toStrictEqual(ended);
      const [event] = await auditedFor(trigger.userId, 1);
      expect(event?.detail).toMatchObject({ outcome: audited });
    }
  );

  it("reads its provider as not answering once a stream it began goes silent, never for one still coming at the longest a stream may take", async () => {
    const never = Promise.withResolvers<boolean>().promise;
    const { providerEnv } = await withProvider(
      [
        {
          ...answer("The first words, then nothing."),
          pause: { at: 9, until: never },
        },
        answer("Fine again."),
        {
          ...answer("Words it never got to."),
          thinking: {
            text: "Weigh the options first.",
            tokens: 40,
            pause: { until: never },
          },
        },
      ],
      { models: [anthropic] }
    );
    const streamed = async (limits: Partial<Env>) => {
      const trigger = newPerson();
      const agent = await models({ ...providerEnv, ...limits }).agent({
        model: anthropic,
        purpose: "chat.turn",
        trigger,
        work: work(),
      });
      await agent.stream(agent.model, withTool("Hello.")).result();
      // Its usage, and what it showed of its provider with it, are
      // written in the background, after its last event.
      await recordedUsage(spendMonth(env), 1, { personId: trigger.userId });
      const rows = await providerHealthRows();
      return rows.find(({ provider }) => provider === "anthropic")
        ?.failingClass;
    };

    const silent = await streamed({ MODEL_STREAM_IDLE_MS: String(idleMs) });
    const answeredAgain = await streamed({});
    const slow = await streamed({ MODEL_STREAM_CEILING_MS: String(ceilingMs) });

    expect({ silent, answeredAgain, slow }).toStrictEqual({
      silent: "not_answering",
      answeredAgain: null,
      slow: null,
    });
  });

  // Each API's thinking: Anthropic's signed block, OpenAI's reasoning item
  // (its signature), and chat completions' reasoning, which has none.
  it.each([opus, openai, mistralLarge])(
    "keeps what %s wrote up to its last words when the ceiling cuts it in a tool call, its thinking among it, never the half-written call, and the next request carries it back",
    async (model) => {
      const { provider, providerEnv } = await withProvider(
        [
          {
            text: "Here is the plan.",
            thinking: { text: "Weigh the options first.", tokens: 40 },
            toolCalls: [
              {
                id: "call_half",
                name: "codemode",
                arguments: { code: "countEveryInvoiceOfTheYear()" },
              },
            ],
            // Never released: the call is half written at the ceiling.
            toolPause: { until: Promise.withResolvers<boolean>().promise },
            inputTokens: 1000,
            outputTokens: 100,
          },
          answer("Going on from the plan."),
        ],
        { models: [model] }
      );
      const agent = await models({
        ...providerEnv,
        MODEL_STREAM_CEILING_MS: String(ceilingMs),
      }).agent({
        model,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });
      const asked = withTool("Plan the year's invoices.");

      const cut = await agent.stream(agent.model, asked).result();
      const next = await agent
        .stream(agent.model, {
          ...asked,
          messages: [
            ...asked.messages,
            cut,
            { role: "user", content: "Go on.", timestamp: Date.now() },
          ],
        })
        .result();

      expect({
        stopReason: cut.stopReason,
        kept: cut.content.map((block) =>
          block.type === "thinking" ? "thinking" : block.type
        ),
        text: textOf(cut),
      }).toStrictEqual({
        stopReason: "length",
        kept: ["thinking", "text"],
        text: "Here is the plan.",
      });
      const sent = JSON.stringify(provider.requests[1]?.body);
      expect({
        answered: [next.stopReason, textOf(next)],
        words: sent.includes("Here is the plan."),
        thought: sent.includes("Weigh the options first."),
        call: sent.includes("call_half") || sent.includes("countEvery"),
      }).toStrictEqual({
        answered: ["stop", "Going on from the plan."],
        words: true,
        thought: true,
        call: false,
      });
    }
  );

  it("streams on for longer than its idle time in all, while the provider keeps sending", async () => {
    const text = "One, two, three, four, five, six.";
    // Each stop of the stream shorter than the idle time, all of them longer.
    const gapMs = idleMs / 4;
    const pause = [5, 10, 16, 22, 28, 33].map((at) => {
      const gone = Promise.withResolvers<boolean>();
      return {
        at,
        until: gone.promise,
        reached: () => {
          setTimeout(() => {
            gone.resolve(true);
          }, gapMs);
        },
      };
    });
    const { providerEnv } = await withProvider([{ ...answer(text), pause }], {
      models: [anthropic],
    });
    const agent = await models({
      ...providerEnv,
      MODEL_STREAM_IDLE_MS: String(idleMs),
    }).agent({
      model: anthropic,
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
    });
    const started = performance.now();

    const final = await agent.stream(agent.model, withTool("Count.")).result();

    expect({
      stopReason: final.stopReason,
      text: textOf(final),
      longer: performance.now() - started > idleMs,
    }).toStrictEqual({ stopReason: "stop", text, longer: true });
  });

  it.each([anthropic, mistral, openai])(
    "ends a stream %s's model declines with the decline's code, never an outage, and keeps its words",
    async (model) => {
      const { providerEnv } = await withProvider(
        [{ ...answer("I can't help with that part."), refused: true }],
        { models: [model] }
      );
      const agent = await models(providerEnv).agent({
        model,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });

      const final = await agent.stream(agent.model, withTool("Hm?")).result();

      expect({
        stopReason: final.stopReason,
        failure: modelFailureOf(final.errorMessage),
        kept: textOf(final),
      }).toStrictEqual({
        stopReason: "error",
        failure: "model.declined",
        kept: "I can't help with that part.",
      });
    }
  );

  it.each([
    [
      "OpenAI's flagged prompt",
      openai,
      400,
      {
        error: {
          type: "invalid_request_error",
          code: "invalid_prompt",
          message: "Invalid prompt: your prompt was flagged.",
        },
      },
    ],
    [
      "OpenRouter's moderation",
      "openrouter/openai/gpt-5.4",
      403,
      {
        error: {
          code: 403,
          message: "Your input was flagged.",
          metadata: {
            reasons: ["harassment"],
            flagged_input: "…",
            provider_name: "OpenAI",
            model_slug: "openai/gpt-5.4",
          },
        },
      },
    ],
  ])(
    "ends a stream refused by %s as declined, never as a key refused",
    async (_case, model, status, body) => {
      const { providerEnv } = await withProvider([{ status, body }], {
        models: [model],
      });
      const agent = await models(providerEnv).agent({
        model,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });

      const final = await agent.stream(agent.model, withTool("Hm?")).result();

      expect(modelFailureOf(final.errorMessage)).toBe("model.declined");
    }
  );

  it.each([
    [
      anthropic,
      {
        type: "error",
        error: {
          type: "invalid_request_error",
          message: "prompt is too long: 213462 tokens > 200000 maximum",
        },
      },
    ],
    [
      openai,
      {
        error: {
          type: "invalid_request_error",
          code: "context_length_exceeded",
          message: "Your input exceeds the context window of this model.",
        },
      },
    ],
    [
      mistral,
      {
        object: "error",
        type: "invalid_request_message_error",
        message:
          "Prompt contains 140000 tokens and 0 draft tokens, too large for model with 131072 maximum context length",
      },
    ],
  ])(
    "ends a stream %s refuses as past its window as too long, in words pi's compaction knows",
    async (model, body) => {
      const { providerEnv } = await withProvider([{ status: 400, body }], {
        models: [model],
      });
      const agent = await models(providerEnv).agent({
        model,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });

      const final = await agent.stream(agent.model, withTool("Hm?")).result();

      expect({
        failure: modelFailureOf(final.errorMessage),
        // pi compacts the conversation and asks once more on this alone.
        compacts: isContextOverflow(final),
      }).toStrictEqual({ failure: "model.context_too_long", compacts: true });
    }
  );

  it.each([
    ["is overloaded", { status: 529, errorType: "overloaded_error" }],
    ["breaks off its answer", { ...answer("Half an answer"), cut: 4 }],
  ])(
    "ends a stream whose provider %s as its provider not answering",
    async (_case, reply) => {
      const { providerEnv } = await withProvider([reply], {
        models: [anthropic],
      });
      const agent = await models(providerEnv).agent({
        model: anthropic,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });

      const final = await agent.stream(agent.model, withTool("Hm?")).result();

      expect(modelFailureOf(final.errorMessage)).toBe(
        "model.provider_unavailable"
      );
    }
  );

  it("says while it waits on its provider's rate limit, and no longer once it got through", async () => {
    const { providerEnv } = await withProvider(
      [
        {
          status: 429,
          errorType: "rate_limit_error",
          headers: { "retry-after": "1" },
        },
        answer("Through."),
      ],
      { models: [mistral] }
    );
    const waits: (ModelWait | null)[] = [];
    const agent = await models(providerEnv).agent(
      {
        model: mistral,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      },
      () => [],
      (wait) => {
        waits.push(wait);
      }
    );

    const final = await agent.stream(agent.model, withTool("Hi.")).result();

    expect(textOf(final)).toBe("Through.");
    expect(waits.at(0)).toStrictEqual({ kind: "rate_limited", seconds: 1 });
    await vi.waitFor(() => {
      expect(waits.at(-1)).toBeNull();
    });
  });

  it("fails a stream as rate-limited, with the wait asked for, once waiting it out would take longer than a call waits in all", async () => {
    const { provider, providerEnv } = await withProvider(
      [
        {
          status: 429,
          errorType: "rate_limit_error",
          headers: { "retry-after": "1" },
        },
        {
          status: 429,
          errorType: "rate_limit_error",
          headers: { "retry-after": "60" },
        },
      ],
      { models: [mistral] }
    );
    const agent = await models(providerEnv).agent({
      model: mistral,
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
    });

    const final = await agent.stream(agent.model, withTool("Hi.")).result();

    expect({
      failure: modelFailureOf(final.errorMessage),
      wait: final.errorMessage?.includes("Try again in 60 seconds"),
      requests: provider.requests.length,
    }).toStrictEqual({
      failure: "model.rate_limited",
      wait: true,
      requests: 2,
    });
  });

  it.each([408, 409])(
    "never falls back after HTTP %i even if the body claims a quota refusal",
    async (status) => {
      const { provider, providerEnv } = await withProvider(
        [{ status, errorType: "insufficient_quota" }, answer("Never sent.")],
        { models: [openai, mistral] }
      );
      const agent = await models(providerEnv).agent({
        model: openai,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      });
      const final = await agent.stream(agent.model, withTool("Hi.")).result();
      expect(final.stopReason).toBe("error");
      expect(provider.requests).toHaveLength(1);
    }
  );

  it("says which of the organization's models answers instead, when its first refuses before anything streams", async () => {
    const { providerEnv } = await withProvider(
      [{ status: 401, errorType: "authentication_error" }, answer("Mistral.")],
      { models: [anthropic, mistral] }
    );
    const waits: (ModelWait | null)[] = [];
    const agent = await models(providerEnv).agent(
      {
        model: anthropic,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      },
      () => [],
      (wait) => {
        waits.push(wait);
      }
    );

    const final = await agent.stream(agent.model, withTool("Hi.")).result();

    expect(textOf(final)).toBe("Mistral.");
    // Over once the request is: told just after its last event.
    await vi.waitFor(() => {
      expect(waits).toStrictEqual([{ kind: "fallback", model: mistral }, null]);
    });
  });

  it("records what fed each request, as the loop has read it by then", async () => {
    const trigger = newPerson();
    const { providerEnv } = await withProvider([
      answer("One."),
      answer("Two."),
    ]);
    const read: string[] = [];
    const agent = await models(providerEnv).agent(
      { model: anthropic, purpose: "chat.turn", trigger, work: work() },
      () => read
    );

    await agent.stream(agent.model, withTool("First.")).result();
    read.push("doc-policy");
    await agent.stream(agent.model, withTool("Second.")).result();

    const events = await auditedFor(trigger.userId, 2);
    expect(events.map(({ provenance }) => provenance)).toStrictEqual(
      expect.arrayContaining([[], ["doc-policy"]])
    );
  });

  it("sends nothing for a request cancelled before it starts", async () => {
    const { provider, providerEnv } = await withProvider([answer("Hi.")]);
    const agent = await models(providerEnv).agent({
      model: anthropic,
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
    });

    const final = await agent
      .stream(agent.model, withTool("Hello."), {
        signal: AbortSignal.abort(),
      })
      .result();

    expect(final.stopReason).toBe("aborted");
    expect(provider.requests).toStrictEqual([]);
  });

  it("stops a request its caller cancels, and audits it as cancelled", async () => {
    const trigger = newPerson();
    const { provider, providerEnv } = await withProvider([{ hang: true }]);
    const agent = await models(providerEnv).agent({
      model: openai,
      purpose: "chat.turn",
      trigger,
      work: work(),
    });
    const cancel = new AbortController();

    const stream = agent.stream(agent.model, withTool("Hello."), {
      signal: cancel.signal,
    });
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 10_000 }
    );
    cancel.abort();

    await expect(stream.result()).resolves.toMatchObject({
      stopReason: "aborted",
      errorMessage: "The model call was cancelled.",
    });
    const [event] = await auditedFor(trigger.userId, 1);
    // The gateway never answered, so nothing was used that can be told:
    // no estimate, and no cost.
    expect(event).toMatchObject({
      detail: {
        outcome: "cancelled",
        errorType: "cancelled",
        estimated: false,
      },
      cost: { amount: 0 },
    });
  });

  it("relays an answer's first words while the provider is still writing, with little of core's own work before them", async () => {
    const warm = Promise.withResolvers<boolean>();
    const measured = Promise.withResolvers<boolean>();
    const { providerEnv } = await withProvider([
      {
        ...answer("Warming up the ledger."),
        pause: { at: 7, until: warm.promise },
      },
      {
        ...answer("Good morning. What does your team do first?"),
        pause: { at: 13, until: measured.promise },
      },
    ]);

    // The first turn starts the ledger and the rest; the second is a turn
    // as a conversation has them.
    await firstWordsMs(providerEnv, "Hello.", () => {
      warm.resolve(true);
    });
    const firstMs = await firstWordsMs(providerEnv, "Good morning.", () => {
      measured.resolve(true);
    });

    expect(firstMs).toBeLessThan(firstTokenBudgetMs);
  });
});

describe("what a model request reads before it is sent", () => {
  beforeEach(makeWork);

  it("reads the organization's providers once and its settings in one query, for a turn's request", async () => {
    const { provider, providerEnv } = await withProvider([answer("Hello.")]);
    const { count, countedEnv } = countingEnv(providerEnv);
    const agent = await models(countedEnv).agent({
      model: anthropic,
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
    });
    const admitted = structuredClone(count);

    const stream = agent.stream(
      agent.model,
      normalizeContext({
        messages: [{ role: "user", content: "Hi.", timestamp: Date.now() }],
      })
    );
    await stream.result();
    await answersRecorded(provider);

    expect({
      admitted,
      request: {
        settings: count.settings - admitted.settings,
        connect: count.connect.slice(admitted.connect.length),
      },
    }).toStrictEqual({
      admitted: { settings: 1, connect: ["aiProviderRoutes"] },
      request: { settings: 1, connect: ["aiProviderRoutes", "modelFetch"] },
    });
  });

  it("reads them once for a small call of core's own, which names no model, and sends it to its small model", async () => {
    const { provider, providerEnv } = await withProvider([answer("A title")]);
    const { count, countedEnv } = countingEnv(providerEnv);

    const { model } = await models(countedEnv).small({
      input: "Name this chat.",
      purpose: "chat.title",
      trigger: newPerson(),
      work: work(),
    });
    await answersRecorded(provider);

    expect({ model, sent: provider.requests.length, count }).toStrictEqual({
      model: "mistral/mistral-small-latest",
      sent: 1,
      count: { settings: 1, connect: ["aiProviderRoutes", "modelFetch"] },
    });
  });

  it("sends a call that names no model to the organization's default", async () => {
    const { providerEnv } = await withProvider([answer("Hello.")]);

    const { model } = await models(providerEnv).call({
      input: "Say hello.",
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
    });

    expect(model).toBe(mistral);
  });
});

/** What `call` failed with, or `answered`. */
const outcomeOf = async (call: Promise<unknown>): Promise<unknown> => {
  try {
    await call;
    return "answered";
  } catch (error) {
    return error;
  }
};

/**
 * A provider's per-minute token limit, refused as a rate limit (429) in
 * words pi also reads as a window too small (`too many tokens`).
 */
const tokensPerMinute = {
  status: 429,
  body: {
    type: "error",
    error: {
      type: "rate_limit_error",
      message: "Tokens per minute limit exceeded - too many tokens processed.",
    },
  },
  headers: { "retry-after": "60" },
};

describe("a rate limit in words pi reads as a window too small", () => {
  beforeEach(makeWork);

  it("fails a call as rate-limited, with the wait asked for, so its caller waits", async () => {
    const { providerEnv } = await withProvider([tokensPerMinute], {
      models: [anthropic],
    });

    const told = await outcomeOf(
      models(providerEnv).call({
        model: anthropic,
        input: "Hello.",
        // Too soon for the wait, so it is told it.
        timeoutMs: 10_000,
        purpose: "chat.turn",
        trigger: newPerson(),
        work: work(),
      })
    );

    expect(told).toMatchObject({
      code: "model.rate_limited",
      details: { retryAfterSeconds: 60 },
    });
  });

  it("ends a stream as a window too small, which pi compacts for", async () => {
    const { providerEnv } = await withProvider([tokensPerMinute], {
      models: [anthropic],
    });
    const agent = await models(providerEnv).agent({
      model: anthropic,
      purpose: "chat.turn",
      trigger: newPerson(),
      work: work(),
    });

    const stream = agent.stream(
      agent.model,
      normalizeContext({
        messages: [{ role: "user", content: "Hi.", timestamp: Date.now() }],
      })
    );

    await expect(stream.result()).resolves.toMatchObject({
      stopReason: "error",
      errorMessage:
        "The prompt is too long for the model's context window (model.context_too_long).",
    });
  });
});

describe("a call that names no model", () => {
  beforeEach(makeWork);

  it("is refused as invalid for an App, whose call goes to the model it was approved for only", async () => {
    const { provider, providerEnv } = await withProvider([answer("Hello.")]);
    const madeFor = work();
    if (!("authority" in madeFor) || madeFor.authority.subject.type !== "app") {
      throw new Error("Expected an App's work");
    }

    const told = await outcomeOf(
      models(providerEnv).call({
        input: "Say hello.",
        purpose: "chat.turn",
        trigger: {
          type: "app",
          appId: madeFor.authority.subject.appId,
          part: "server",
        },
        work: madeFor,
      })
    );

    expect({ told, sent: provider.requests.length }).toMatchObject({
      told: { code: "model.invalid_call" },
      sent: 0,
    });
  });
});
