import { graspAi } from "@grasp-os/shared/ai-providers";
import type { AiProviderRoutes } from "@grasp-os/shared/ai-providers";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { addSource, alarmHostOf, workBrain } from "../src/brain-next.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { parseModelRef, smallModelFor } from "../src/model-catalog.ts";
import { allEvents } from "./audit-events.ts";
import { ownAlarmRun } from "./brain-worked.ts";
import { platformAnthropicKey } from "./connect-providers.ts";
import { answeringProvider, fakeProviderFor } from "./model-provider.ts";
import { noProducers } from "./no-producers.ts";

// Extracting memories as core drives it (GRA-1737; the threat model is on
// the issue): a producer adds a version saying whose words it is, core's
// clock ticks the Brain, and the Brain's two calls go through core's
// model gateway to a faked provider, each recorded with its purpose as
// the Brain's upkeep. The store's own tests hold the rules of what is
// kept (packages/brain-next/test/extraction.test.ts).

/** The Brain's one store, as the test reads what was drawn. */
const store = () => inJurisdiction(env, env.BRAIN_STORE).getByName("brain");

/** The queue's clock across the file: only forward, as core's clock goes. */
const clock = { at: Date.now() };
const tick = async (): Promise<void> => {
  clock.at = Math.max(clock.at + 60_000, Date.now());
  await workBrain(env, new Date(clock.at), noProducers);
};

/** `person`'s own store, as core names it. */
const ownStore = (person: string) =>
  inJurisdiction(env, env.BRAIN_STORE).getByName(`person:${person}`);

/** `env` with `CONNECT.aiProviderRoutes` returning `routes`. */
const withRoutes = (routes: AiProviderRoutes): Env => ({
  ...env,
  CONNECT: new Proxy(env.CONNECT, {
    get: (target, key): unknown => {
      if (key === "aiProviderRoutes") {
        return async () => await Promise.resolve(routes);
      }
      const value: unknown = Reflect.get(target, key);
      return value;
    },
  }),
});

/** The answer of a faked provider for extraction: `proposal` to the read, every statement supported to the check. */
const extractionReply = (body: string, proposal: unknown) => ({
  text: body.includes("You check statements")
    ? JSON.stringify({ supported: [0] })
    : JSON.stringify(proposal),
  inputTokens: 50,
  outputTokens: 20,
});

describe("extracting memories through core", () => {
  it("draws a memory through core's gateway in two calls, each recorded with its purpose", async () => {
    const name = `Acme${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const teamId = crypto.randomUUID();
    const text = `Mail from ${name}: we renew the contract next Friday.`;
    const provider = await answeringProvider((requests) => {
      const body = JSON.stringify(requests.at(-1)?.body);
      return {
        text: body.includes("You check statements")
          ? JSON.stringify({ supported: [0] })
          : JSON.stringify({
              entities: [{ key: "c", kind: "customer", names: [name] }],
              memories: [
                {
                  about: "c",
                  attribute: "renewal_date",
                  date: { kind: "weekday", weekday: 5, weeks: 0 },
                  type: "fact",
                  statement: `${name} renews on Friday.`,
                  quote: "we renew the contract next Friday",
                },
              ],
            }),
        inputTokens: 50,
        outputTokens: 20,
      };
    });
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text,
      readers: { kind: "team", teamId },
      said: {
        by: { kind: "outside" },
        // Wednesday 11 November 2026, in the organization's time zone.
        at: new Date("2026-11-11T09:00:00Z"),
        priority: "asked",
      },
    });

    await tick();
    const reader = { person: crypto.randomUUID(), groups: [`team:${teamId}`] };
    // One entity, one memory: a first page holds them whole.
    const {
      entities: [entity],
    } = await store().findEntities({ reader, name });
    const { memories } =
      entity === undefined
        ? { memories: [] }
        : await store().readMemories({ entity: entity.id, reader });
    const events = await allEvents();
    const calls = events
      .filter(
        ({ action, detail }) =>
          action === "model.call" &&
          typeof detail.purpose === "string" &&
          detail.purpose.startsWith("brain.extract")
      )
      .map(({ actor, detail }) => ({
        purpose: detail.purpose,
        platform: detail.platform,
        actor,
      }));

    expect({
      calls,
      // Each request held the version's text.
      sent: provider.requests.every(({ body }) =>
        JSON.stringify(body).includes("we renew the contract next Friday")
      ),
      memories: memories.map(({ value, speaker }) => ({ value, speaker })),
    }).toStrictEqual({
      calls: [
        {
          purpose: "brain.extract",
          platform: "brain_upkeep",
          actor: { type: "system" },
        },
        {
          purpose: "brain.extract.check",
          platform: "brain_upkeep",
          actor: { type: "system" },
        },
      ],
      sent: true,
      memories: [{ value: "2026-11-13", speaker: { kind: "outside" } }],
    });
  });

  it("draws from a person's own source when their own store's alarm ticks, for them alone", async () => {
    const name = `Pied${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const person = `person-${crypto.randomUUID()}`;
    await answeringProvider((requests) =>
      extractionReply(JSON.stringify(requests.at(-1)?.body), {
        entities: [{ key: "c", kind: "customer", names: [name] }],
        memories: [
          {
            about: "c",
            attribute: "status",
            value: "active",
            type: "fact",
            statement: `${name} is active.`,
            quote: `${name} is active`,
          },
        ],
      })
    );
    // Only they may read it: core keeps it in their own store.
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: `My notes: ${name} is active.`,
      readers: { kind: "owner", personId: person },
      said: {
        by: { kind: "person", personId: person },
        at: new Date("2026-11-11T09:00:00Z"),
        priority: "upload",
      },
    });
    // The store's own alarm, as set by the add, until it has no more work.
    let ran = 0;
    // oxlint-disable-next-line no-await-in-loop -- one tick after the other
    while (ran < 10 && (await ownAlarmRun(ownStore(person)))) {
      ran += 1;
    }
    const own = { person, groups: [] };
    const {
      entities: [entity],
    } = await ownStore(person).findEntities({ reader: own, name });
    const { memories } =
      entity === undefined
        ? { memories: [] }
        : await ownStore(person).readMemories({
            entity: entity.id,
            reader: own,
          });
    const asSomeoneElse = await ownStore(person)
      .findEntities({ reader: { person: "someone-else", groups: [] }, name })
      .then(() => "answered")
      .catch(() => "refused");
    const shared = await store().findEntities({
      reader: { person, groups: [] },
      name,
    });

    expect({
      ticked: ran > 0,
      memories: memories.map(({ value, speaker }) => ({ value, speaker })),
      asSomeoneElse,
      inShared: shared.entities.length,
    }).toStrictEqual({
      ticked: true,
      memories: [{ value: "active", speaker: { kind: "internal", person } }],
      asSomeoneElse: "refused",
      inShared: 0,
    });
  });

  it("routes brain.extract, brain.extract.check and quick calls to smallModelOf while keeping careful non-extraction work on the main model", async () => {
    const main = "anthropic/claude-sonnet-4-5";
    const expectedSmall = smallModelFor(main);
    expect(expectedSmall).not.toBe(main);

    const name = `Route${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const teamId = crypto.randomUUID();
    await fakeProviderFor(
      [main],
      {
        text: JSON.stringify({
          entities: [{ key: "c", kind: "customer", names: [name] }],
          memories: [
            {
              about: "c",
              attribute: "status",
              value: "signed",
              type: "fact",
              statement: `${name} signed.`,
              quote: `${name} signed`,
            },
          ],
        }),
        inputTokens: 50,
        outputTokens: 20,
      },
      {
        text: JSON.stringify({ supported: [0] }),
        inputTokens: 50,
        outputTokens: 20,
      },
      {
        text: "QUICK_OK",
        inputTokens: 40,
        outputTokens: 5,
      },
      {
        text: "NO_SKILL",
        inputTokens: 50,
        outputTokens: 10,
      }
    );

    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: `Update: ${name} signed the agreement today.`,
      readers: { kind: "team", teamId },
      said: {
        by: { kind: "outside" },
        at: new Date("2026-11-11T09:00:00Z"),
        priority: "asked",
      },
    });
    await tick();

    const host = await alarmHostOf(
      env,
      `person:${crypto.randomUUID()}`,
      async () => await Promise.resolve([])
    );
    const quick = await host.ask({
      purpose: "brain.check",
      role: "quick",
      system: "Answer briefly.",
      input: "Check item.",
      timeoutMs: 10_000,
    });
    const careful = await host.ask({
      purpose: "brain.skill_proposal",
      role: "careful",
      system: "Draft a skill if warranted.",
      input: "Example run.",
      timeoutMs: 10_000,
    });

    const events = await allEvents();
    const byPurpose = (purpose: string) => {
      const matched = events.findLast(
        ({ action, detail }) =>
          action === "model.call" && detail.purpose === purpose
      )?.model;
      return matched === undefined
        ? undefined
        : `${matched.provider}/${matched.model}`;
    };

    expect({
      proposeModel: byPurpose("brain.extract"),
      checkModel: byPurpose("brain.extract.check"),
      quickReply: quick,
      quickModel: byPurpose("brain.check"),
      carefulReply: careful,
      carefulModel: byPurpose("brain.skill_proposal"),
    }).toStrictEqual({
      proposeModel: expectedSmall,
      checkModel: expectedSmall,
      quickReply: { kind: "answer", text: "QUICK_OK", model: expectedSmall },
      quickModel: expectedSmall,
      carefulReply: { kind: "answer", text: "NO_SKILL", model: main },
      carefulModel: main,
    });
  });

  it("falls back cleanly on Grasp AI when the small model's provider key is missing or no platform keys exist", async () => {
    const graspMain = graspAi.models[0].model;
    const fallbackSmall = smallModelFor(graspMain);
    const expectedMainWindow = parseModelRef(graspMain)?.catalog.contextWindow;
    const expectedFallbackWindow =
      parseModelRef(fallbackSmall)?.catalog.contextWindow;
    expect(expectedMainWindow).toBeGreaterThan(0);
    expect(expectedFallbackWindow).toBeGreaterThan(0);

    await answeringProvider(
      () => ({ text: "FALLBACK_OK", inputTokens: 30, outputTokens: 5 }),
      { platformKeys: [platformAnthropicKey] }
    );
    await env.DB.prepare(
      "INSERT INTO org_settings (kind, value, updated_at) VALUES ('ai_source', ?, ?) ON CONFLICT (kind) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
    )
      .bind(JSON.stringify({ source: "grasp" }), Date.now())
      .run();

    try {
      // Grasp has Anthropic (main) but lacks OpenAI (`graspAi.small`):
      // extraction falls back to the cheapest Anthropic model cleanly.
      const anthropicOnlyHost = await alarmHostOf(
        withRoutes({ organization: [], platform: ["anthropic"] }),
        `person:${crypto.randomUUID()}`,
        async () => await Promise.resolve([])
      );
      const fallbackReply = await anthropicOnlyHost.ask({
        purpose: "brain.extract",
        role: "careful",
        system: "Extract facts.",
        input: "Note.",
        timeoutMs: 10_000,
      });

      // No platform keys at all: windows resolve to null and calls pause for account.
      const noKeyHost = await alarmHostOf(
        withRoutes({ organization: [], platform: [] }),
        `person:${crypto.randomUUID()}`,
        async () => await Promise.resolve([])
      );
      const noKeyReply = await noKeyHost.ask({
        purpose: "brain.extract",
        role: "careful",
        system: "Extract facts.",
        input: "Note.",
        timeoutMs: 10_000,
      });

      expect({
        carefulWindow: anthropicOnlyHost.contextTokens,
        extractWindow: anthropicOnlyHost.extractContextTokens,
        fallbackReply,
        noKeyCarefulWindow: noKeyHost.contextTokens,
        noKeyExtractWindow: noKeyHost.extractContextTokens,
        noKeyReply,
      }).toStrictEqual({
        carefulWindow: expectedMainWindow,
        extractWindow: expectedFallbackWindow,
        fallbackReply: {
          kind: "answer",
          text: "FALLBACK_OK",
          model: fallbackSmall,
        },
        noKeyCarefulWindow: null,
        noKeyExtractWindow: null,
        noKeyReply: { kind: "busy", reason: "account" },
      });
    } finally {
      await env.DB.prepare(
        "DELETE FROM org_settings WHERE kind = 'ai_source'"
      ).run();
    }
  });

  it("preserves each model's own context window in mixed-provider configurations", async () => {
    const small = "anthropic/claude-haiku-4-5";
    const expectedSmallWindow = parseModelRef(small)?.catalog.contextWindow;
    expect(expectedSmallWindow).toBeGreaterThan(0);

    // OpenAI-compatible main model + catalogued small model: extraction must
    // keep the known small-model window instead of falling back to null.
    await fakeProviderFor(["openai-compatible/custom-main", small]);
    await env.DB.prepare(
      "INSERT INTO org_settings (kind, value, updated_at) VALUES ('ai_small_model', ?, ?) ON CONFLICT (kind) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at"
    )
      .bind(JSON.stringify({ model: small }), Date.now())
      .run();

    try {
      const mixedHost = await alarmHostOf(
        env,
        `person:${crypto.randomUUID()}`,
        async () => await Promise.resolve([])
      );

      // Two catalogued models with different windows: each task keeps its own.
      const openaiMain = "openai/gpt-5.4";
      const expectedMainWindow =
        parseModelRef(openaiMain)?.catalog.contextWindow;
      expect(expectedMainWindow).toBeGreaterThan(0);
      await fakeProviderFor([openaiMain, small]);
      const dualCatalogHost = await alarmHostOf(
        env,
        `person:${crypto.randomUUID()}`,
        async () => await Promise.resolve([])
      );

      expect({
        mixedCareful: mixedHost.contextTokens,
        mixedExtract: mixedHost.extractContextTokens,
        dualCareful: dualCatalogHost.contextTokens,
        dualExtract: dualCatalogHost.extractContextTokens,
      }).toStrictEqual({
        mixedCareful: null,
        mixedExtract: expectedSmallWindow,
        dualCareful: expectedMainWindow,
        dualExtract: expectedSmallWindow,
      });
    } finally {
      await env.DB.prepare(
        "DELETE FROM org_settings WHERE kind = 'ai_small_model'"
      ).run();
    }
  });
});
