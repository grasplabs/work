import {
  compatibleModelRef,
  featuredModels,
} from "@grasp-os/shared/ai-providers";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { personalChatChoice } from "../src/personal-ai.ts";
import { adminCommands } from "./admin-command.ts";
import { aiProvidersControlUrl, compatibleHost } from "./ai-providers-fake.ts";
import type { PlannedReply } from "./ai-providers-fake.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { streamText } from "./provider-streams.ts";
import {
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
} from "./sign-in.ts";
import { testBinding } from "./test-env.ts";

// A personal choice must belong only to the current member. Test changes
// from other accounts and old tabs through /rpc, including after revocation.
const idp = mockIdp();

const openaiKey = () =>
  ({
    provider: "openai",
    key: `test-personal-${crypto.randomUUID()}`,
  }) as const;

const isFetcher = (value: unknown): value is Fetcher =>
  typeof value === "object" && value !== null && "fetch" in value;

const plan = async (key: string, replies: PlannedReply[]): Promise<void> => {
  const fetcher = testBinding("CONNECT_PROVIDERS");
  if (!isFetcher(fetcher)) {
    throw new TypeError("Expected CONNECT_PROVIDERS fetcher");
  }
  const response = await fetcher.fetch(aiProvidersControlUrl, {
    method: "POST",
    body: JSON.stringify({ key, replies }),
  });
  await response.body?.cancel();
};

describe("personal AI", { timeout: 60_000 }, () => {
  it("checks access on an open connection and leaves the owner able to remove a key", async () => {
    const { api } = await signedInApi(idp, "user");
    const request = openaiKey();
    const commands = adminCommands();
    await commands.setAiAccess("personal", false);
    await expect(outcome(api.personalAi.add(request))).resolves.toBe(
      "role.forbidden"
    );
    await commands.setAiAccess("personal", true);
    const saved = await api.personalAi.add(request);
    await api.personalAi.setChoice({
      enabled: true,
      defaultModel: "openai/gpt-5.4",
    });
    await commands.setAiAccess("personal", false);
    await expect(api.personalAi.list()).resolves.toMatchObject({
      access: false,
      enabled: true,
      defaultModel: "openai/gpt-5.4",
      providers: [expect.objectContaining({ id: saved.id, mask: saved.mask })],
    });
    await expect(
      outcome(
        api.personalAi.setChoice({
          enabled: true,
          defaultModel: "openai/gpt-5.4",
        })
      )
    ).resolves.toBe("role.forbidden");
    await expect(outcome(api.personalAi.add(openaiKey()))).resolves.toBe(
      "role.forbidden"
    );
    await api.personalAi.remove(saved.id, saved.revision);
    const afterRemove = await api.personalAi.list();
    // Once access returns, adding a fresh provider turns Personal AI back on.
    await commands.setAiAccess("personal", true);
    await api.personalAi.add(openaiKey());
    const afterReadd = await api.personalAi.list();
    expect({ afterRemove, afterReadd }).toMatchObject({
      afterRemove: { providers: [], enabled: false, defaultModel: null },
      afterReadd: { enabled: true, defaultModel: featuredModels.openai[0] },
    });
  });

  it("logs what kind of error keeps a choice from being read or set up, never its words", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, userId } = await signedInApi(idp, "user");
    const warned = vi.spyOn(console, "warn").mockReturnValue();
    const failed = vi.spyOn(console, "error").mockReturnValue();
    onTestFinished(() => {
      warned.mockRestore();
      failed.mockRestore();
    });
    const words = "what the person typed";
    const down: Env = {
      ...env,
      CONNECT: new Proxy(env.CONNECT, {
        get: () => () => {
          throw new RangeError(words);
        },
      }),
    };
    const read = await outcome(
      personalChatChoice(down, userId, { personal: true, organization: true })
    );
    await env.DB.prepare(
      `CREATE TRIGGER personal_ai_down BEFORE INSERT ON personal_ai_settings BEGIN SELECT RAISE(ABORT, '${words}'); END`
    ).run();
    onTestFinished(async () => {
      await env.DB.prepare("DROP TRIGGER personal_ai_down").run();
    });
    const added = await outcome(api.personalAi.add(openaiKey()));

    const lines = [...warned.mock.calls, ...failed.mock.calls].flat();
    expect({ read, added, lines }).toMatchObject({
      read: "model.failed",
      added: "ai_provider.model_setup_failed",
      lines: [
        { event: "personal_ai.choice_unread", errorName: "RangeError" },
        { event: "ai_provider.model_setup_failed", scope: "personal" },
      ],
    });
    expect(JSON.stringify(lines)).not.toContain(words);
  });

  it("keeps a revoked personal choice visible until its owner explicitly pauses it", async () => {
    const commands = adminCommands();
    await commands.setAiAccess("personal", true);
    const { api } = await signedInApi(idp, "user");
    await api.personalAi.add(openaiKey());
    await api.personalAi.setChoice({
      enabled: true,
      defaultModel: "openai/gpt-5.4",
    });
    await commands.setAiAccess("personal", false);
    await expect(api.chats.offered()).resolves.toMatchObject({
      personalAvailable: true,
      personalUnavailable: true,
      models: [],
    });
    await expect(
      outcome(
        api.personalAi.setChoice({
          enabled: false,
          defaultModel: "openai/gpt-5.4-mini",
        })
      )
    ).resolves.toBe("role.forbidden");
    await api.personalAi.setChoice({
      enabled: false,
      defaultModel: "openai/gpt-5.4",
    });
    await expect(api.personalAi.list()).resolves.toMatchObject({
      enabled: false,
      defaultModel: "openai/gpt-5.4",
    });
    const offered = await api.chats.offered();
    expect(offered.personalUnavailable).toBeUndefined();
    await expect(
      outcome(
        api.personalAi.setChoice({
          enabled: true,
          defaultModel: "openai/gpt-5.4",
        })
      )
    ).resolves.toBe("role.forbidden");
  });

  it("lets the owner of a revoked custom endpoint pause Personal AI but not edit its settings", async () => {
    const commands = adminCommands();
    await commands.setAiAccess("personal", true);
    const { api } = await signedInApi(idp, "user");
    const saved = await api.personalAi.add({
      provider: "openai-compatible",
      label: "Private Router",
      baseUrl: `https://${compatibleHost}/v1`,
      key: `test-personal-${crypto.randomUUID()}`,
      maxOutputTokens: 4096,
    });
    const model = compatibleModelRef(saved.id, "auto");
    await api.personalAi.setChoice({ enabled: true, defaultModel: model });
    await commands.setAiAccess("personal", false);
    const changes = [8192, 4096, null] as const;
    const refused: string[] = [];
    for (const maxOutputTokens of changes) {
      refused.push(
        // oxlint-disable-next-line no-await-in-loop -- each against the same saved key
        await outcome(
          api.personalAi.update({
            id: saved.id,
            revision: saved.revision,
            label: "Private Router",
            maxOutputTokens,
          })
        )
      );
    }
    expect(refused).toStrictEqual(changes.map(() => "role.forbidden"));
    await expect(api.personalAi.list()).resolves.toMatchObject({
      enabled: true,
      providers: [
        expect.objectContaining({
          id: saved.id,
          maxOutputTokens: 4096,
        }),
      ],
    });
    await api.personalAi.setChoice({ enabled: false, defaultModel: model });
    await expect(api.personalAi.list()).resolves.toMatchObject({
      enabled: false,
      defaultModel: model,
    });
  });

  it("never lets an admin use another person's key ID or revision or choose a different owner", async () => {
    await adminCommands().setAiAccess("personal", true);
    const owner = await signedInApi(idp, "user");
    const { api } = await signedInApi(idp, "admin");
    const saved = await owner.api.personalAi.add(openaiKey());
    await expect(api.personalAi.list()).resolves.toMatchObject({
      providers: [],
    });
    const forged = { ...openaiKey(), userId: owner.userId };
    await expect(outcome(api.personalAi.add(forged))).resolves.toBe(
      "ai_provider.invalid"
    );
    await api.personalAi.remove(saved.id, saved.revision);
    await expect(
      outcome(
        api.personalAi.update({
          id: saved.id,
          revision: saved.revision,
          label: "Stolen",
        })
      )
    ).resolves.toBe("ai_provider.key_changed");
    await expect(owner.api.personalAi.list()).resolves.toMatchObject({
      providers: [expect.objectContaining({ id: saved.id, mask: saved.mask })],
    });
  });

  it("does not grant staff a personal provider", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const staff = core.authenticate();
    await expect(outcome(staff.personalAi.list())).resolves.toBe(
      "role.forbidden"
    );
    await expect(outcome(staff.personalAi.add(openaiKey()))).resolves.toBe(
      "role.forbidden"
    );
  });

  it("checks membership again after a member becomes a guest", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, userId } = await signedInApi(idp, "user");
    const saved = await api.personalAi.add(openaiKey());
    await env.DB.prepare("UPDATE members SET role = 'guest' WHERE user_id = ?")
      .bind(userId)
      .run();
    const denied = await outcome(
      api.personalAi.remove(saved.id, saved.revision)
    );
    expect(["role.forbidden", "auth.unauthenticated"]).toContain(denied);
    await expect(
      env.CONNECT.aiProviderKeys({ scope: "personal", userId })
    ).resolves.toMatchObject([
      { id: saved.id, revision: saved.revision, mask: saved.mask },
    ]);
  });

  it("keeps a paused model with its key and rejects stale revisions on key mutations", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, session } = await signedInApi(idp, "builder");
    const request = openaiKey();
    const saved = await api.personalAi.add(request);
    const model = "openai/gpt-5.4-mini";
    await api.personalAi.setChoice({ enabled: false, defaultModel: model });
    const { core } = await openRpc(session);
    const other = core.authenticate();
    const listed = await other.personalAi.list();
    expect(listed).toMatchObject({
      access: true,
      enabled: false,
      defaultModel: model,
      providers: [expect.objectContaining({ id: saved.id, mask: saved.mask })],
    });
    expect(
      listed.offered
        .find(({ provider }) => provider === request.provider)
        ?.models.map((entry) => entry.model)
    ).toContain(model);
    const replaced = await other.personalAi.add(openaiKey());
    await api.personalAi.remove(saved.id, saved.revision);
    const staleUpdate = await outcome(
      api.personalAi.update({
        id: saved.id,
        revision: saved.revision,
        label: "Stale",
      })
    );
    expect(staleUpdate).toBe("ai_provider.key_changed");
    await other.personalAi.setChoice({ enabled: true, defaultModel: model });
    await expect(api.personalAi.list()).resolves.toMatchObject({
      enabled: true,
      defaultModel: model,
      providers: [
        expect.objectContaining({ id: replaced.id, mask: replaced.mask }),
      ],
    });
  });

  it("accepts only models of connected providers and checks custom endpoints in Connect", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api } = await signedInApi(idp, "user");
    const request = openaiKey();
    await expect(
      outcome(
        api.personalAi.add({
          provider: "openai-compatible",
          label: "Local",
          key: request.key,
          baseUrl: "https://127.0.0.1/v1",
        })
      )
    ).resolves.toBe("ai_provider.endpoint_refused");
    const saved = await api.personalAi.add(request);
    await expect(
      outcome(
        api.personalAi.setChoice({
          enabled: true,
          defaultModel: "anthropic/claude-sonnet-4-5",
        })
      )
    ).resolves.toBe("ai_provider.model_unavailable");
    await expect(
      outcome(
        api.personalAi.setChoice({
          enabled: true,
          defaultModel: "openai/missing",
        })
      )
    ).resolves.toBe("ai_provider.model_unavailable");
    await expect(api.personalAi.list()).resolves.toMatchObject({
      providers: [expect.objectContaining({ id: saved.id })],
    });
  });

  it("connects multiple providers and custom endpoints, updates metadata without re-pasting, tests a key, and offers models of every connected provider", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api } = await signedInApi(idp, "user");
    const anthropicSecret = `test-personal-${crypto.randomUUID()}`;
    const openai = await api.personalAi.add(openaiKey());
    const anthropic = await api.personalAi.add({
      provider: "anthropic",
      key: anthropicSecret,
    });
    const azure = await api.personalAi.add({
      provider: "openai-compatible",
      label: "Azure EU",
      baseUrl: `https://${compatibleHost}/azure/v1`,
      key: `test-personal-${crypto.randomUUID()}`,
      maxOutputTokens: 8192,
    });
    const local = await api.personalAi.add({
      provider: "openai-compatible",
      label: "Local vLLM",
      baseUrl: `https://${compatibleHost}/vllm/v1`,
      key: `test-personal-${crypto.randomUUID()}`,
    });

    const azureModel = compatibleModelRef(azure.id, "gpt-eu");
    const localModel = compatibleModelRef(local.id, "llama-3.3-70b");
    await api.personalAi.setChoice({ enabled: true, defaultModel: azureModel });

    const offered = await api.chats.offered();
    expect(offered.models).toStrictEqual([
      azureModel,
      ...featuredModels.openai,
      ...featuredModels.anthropic,
    ]);

    const updated = await api.personalAi.update({
      id: azure.id,
      revision: azure.revision,
      label: "Azure West EU",
      maxOutputTokens: null,
    });
    expect(updated).toMatchObject({
      id: azure.id,
      label: "Azure West EU",
      mask: azure.mask,
    });
    expect(updated.maxOutputTokens).toBeUndefined();

    await plan(anthropicSecret, [
      {
        sse: streamText("anthropic-messages", {
          text: "OK",
          inputTokens: 10,
          outputTokens: 1,
        }),
      },
    ]);
    await expect(api.personalAi.test(anthropic.id)).resolves.toStrictEqual({
      ok: true,
      model: "anthropic/claude-haiku-5-5",
    });

    // Removing the local endpoint leaves Azure and the default choice untouched.
    await api.personalAi.remove(local.id, local.revision);
    const afterLocalRemove = await api.personalAi.list();
    const unavailableLocal = await outcome(
      api.personalAi.setChoice({ enabled: true, defaultModel: localModel })
    );
    // Removing Azure clears the default that depended on it, leaving other keys intact.
    await api.personalAi.remove(azure.id, updated.revision);
    const afterAzureRemove = await api.personalAi.list();

    expect({
      afterLocal: {
        enabled: afterLocalRemove.enabled,
        defaultModel: afterLocalRemove.defaultModel,
        providers: afterLocalRemove.providers.map(({ id, label }) => ({
          id,
          label,
        })),
      },
      unavailableLocal,
      afterAzure: {
        enabled: afterAzureRemove.enabled,
        defaultModel: afterAzureRemove.defaultModel,
        providerCount: afterAzureRemove.providers.length,
      },
    }).toStrictEqual({
      afterLocal: {
        enabled: true,
        defaultModel: azureModel,
        providers: [
          { id: openai.id, label: "OpenAI" },
          { id: anthropic.id, label: "Anthropic" },
          { id: azure.id, label: "Azure West EU" },
        ],
      },
      unavailableLocal: "ai_provider.model_unavailable",
      afterAzure: {
        enabled: true,
        defaultModel: null,
        providerCount: 2,
      },
    });
  });

  it("answers with a mask and audits changes without recording the key or its mask", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, userId } = await signedInApi(idp, "user");
    const spies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
    ];
    const request = openaiKey();
    try {
      const saved = await api.personalAi.add(request);
      const listing = await api.personalAi.list();
      expect(saved.mask).toBe(`…${request.key.slice(-4)}`);
      expect(JSON.stringify([saved, listing])).not.toContain(request.key);
      await api.personalAi.remove(saved.id, saved.revision);
      const recorded = await allEvents();
      const events = recorded.filter(
        ({ actor, action }) =>
          actor.type === "person" &&
          actor.userId === userId &&
          action.startsWith("personal_ai.")
      );
      expect(events.map(({ action }) => action).toSorted()).toStrictEqual([
        "personal_ai.added",
        "personal_ai.removed",
        "personal_ai.updated",
        "personal_ai.updated",
      ]);
      const output = JSON.stringify([
        events,
        spies.map((spy) => spy.mock.calls),
      ]);
      expect(output).not.toContain(request.key);
      expect(output).not.toContain(saved.mask);
    } finally {
      vi.restoreAllMocks();
    }
  });

  it("does not erase settings saved by a concurrent add when removing the last key", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, session } = await signedInApi(idp, "user");
    const first = await api.personalAi.add(openaiKey());
    const { core: otherCore } = await openRpc(session);
    const other = otherCore.authenticate();

    const real = env.CONNECT;
    let interleaved = false;
    env.CONNECT = new Proxy(real, {
      get: (target, name) => {
        if (name === "aiProviderKeys") {
          return async (...args: Parameters<typeof real.aiProviderKeys>) => {
            const keys = await real.aiProviderKeys(...args);
            if (!interleaved && keys.length === 0) {
              interleaved = true;
              await other.personalAi.add({
                provider: "anthropic",
                key: `test-personal-${crypto.randomUUID()}`,
              });
            }
            return keys;
          };
        }
        const method: unknown = Reflect.get(target, name);
        if (typeof method !== "function") {
          return method;
        }
        return async (...args: unknown[]): Promise<unknown> =>
          await Reflect.apply(method, target, args);
      },
    });
    try {
      await api.personalAi.remove(first.id, first.revision);
    } finally {
      env.CONNECT = real;
    }

    const listed = await api.personalAi.list();
    expect({
      interleaved,
      enabled: listed.enabled,
      defaultModel: listed.defaultModel,
      providers: listed.providers.map(({ provider }) => provider),
    }).toStrictEqual({
      interleaved: true,
      enabled: true,
      defaultModel: featuredModels.anthropic[0],
      providers: ["anthropic"],
    });
  });
});
