import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { adminCommands } from "./admin-command.ts";
import { compatibleHost } from "./ai-providers-fake.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import {
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  staffPerson,
} from "./sign-in.ts";

// A personal choice must belong only to the current member. Test changes
// from other accounts and old tabs through /rpc, including after revocation.
const idp = mockIdp();

const selection = () =>
  ({
    provider: "openai",
    key: `test-personal-${crypto.randomUUID()}`,
    model: "openai/gpt-5.4",
    enabled: true,
  }) as const;

describe("personal AI", { timeout: 60_000 }, () => {
  it("checks access on an open connection and leaves the owner able to remove a key", async () => {
    const { api } = await signedInApi(idp, "user");
    const request = selection();
    const commands = adminCommands();
    await commands.setAiAccess("personal", false);
    await expect(outcome(api.personalAi.save(request, null))).resolves.toBe(
      "role.forbidden"
    );
    await commands.setAiAccess("personal", true);
    const saved = await api.personalAi.save(request, null);
    await commands.setAiAccess("personal", false);
    await expect(api.personalAi.get()).resolves.toMatchObject({
      access: false,
      key: saved,
    });
    await expect(
      outcome(
        api.personalAi.update({
          revision: saved.revision,
          model: saved.model,
          enabled: true,
        })
      )
    ).resolves.toBe("role.forbidden");
    await expect(
      outcome(api.personalAi.save(selection(), saved.revision))
    ).resolves.toBe("role.forbidden");
    await api.personalAi.remove(saved.revision);
    await expect(api.personalAi.get()).resolves.toMatchObject({ key: null });
  });

  it("keeps a revoked personal choice visible until its owner explicitly pauses it", async () => {
    const commands = adminCommands();
    await commands.setAiAccess("personal", true);
    const { api } = await signedInApi(idp, "user");
    const saved = await api.personalAi.save(selection(), null);
    await commands.setAiAccess("personal", false);
    await expect(api.chats.offered()).resolves.toMatchObject({
      personalAvailable: true,
      personalUnavailable: true,
      models: [],
    });
    const pause = {
      model: saved.model,
      revision: saved.revision,
      enabled: false,
    };
    await expect(
      outcome(api.personalAi.update({ ...pause, model: "openai/gpt-5.4-mini" }))
    ).resolves.toBe("role.forbidden");
    const paused = await api.personalAi.update(pause);
    expect(paused).toMatchObject({ model: saved.model, enabled: false });
    const offered = await api.chats.offered();
    expect(offered.personalUnavailable).toBeUndefined();
    await expect(
      outcome(
        api.personalAi.update({
          ...pause,
          revision: paused.revision,
          enabled: true,
        })
      )
    ).resolves.toBe("role.forbidden");
  });

  it("lets the owner of a revoked key pause it but neither set nor clear its answer limit with that", async () => {
    const commands = adminCommands();
    await commands.setAiAccess("personal", true);
    const { api } = await signedInApi(idp, "user");
    const saved = await api.personalAi.save(
      {
        provider: "openai-compatible",
        baseUrl: `https://${compatibleHost}/v1`,
        key: `test-personal-${crypto.randomUUID()}`,
        model: "openai-compatible/auto",
        enabled: true,
        maxOutputTokens: 4096,
      },
      null
    );
    await commands.setAiAccess("personal", false);
    const { model, revision } = saved;
    const pause = { model, revision, enabled: false };
    const changes = [8192, 4096, null];
    const refused: string[] = [];
    for (const maxOutputTokens of changes) {
      refused.push(
        // oxlint-disable-next-line no-await-in-loop -- each against the same saved key
        await outcome(api.personalAi.update({ ...pause, maxOutputTokens }))
      );
    }
    expect(refused).toStrictEqual(changes.map(() => "role.forbidden"));
    await expect(api.personalAi.get()).resolves.toMatchObject({ key: saved });
    await expect(api.personalAi.update(pause)).resolves.toMatchObject({
      enabled: false,
      maxOutputTokens: 4096,
    });
  });

  it("never lets an admin use another person's revision or choose a different owner", async () => {
    await adminCommands().setAiAccess("personal", true);
    const owner = await signedInApi(idp, "user");
    const { api } = await signedInApi(idp, "admin");
    const saved = await owner.api.personalAi.save(selection(), null);
    await expect(api.personalAi.get()).resolves.toMatchObject({ key: null });
    const forged = { ...selection(), userId: owner.userId };
    await expect(outcome(api.personalAi.save(forged, null))).resolves.toBe(
      "ai_provider.invalid"
    );
    await expect(outcome(api.personalAi.remove(saved.revision))).resolves.toBe(
      "ai_provider.failed"
    );
    await expect(
      outcome(api.personalAi.save(selection(), saved.revision))
    ).resolves.toBe("ai_provider.failed");
    await expect(owner.api.personalAi.get()).resolves.toMatchObject({
      key: saved,
    });
  });

  it("does not grant staff a personal provider", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { core } = await openRpc(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const staff = core.authenticate();
    await expect(outcome(staff.personalAi.get())).resolves.toBe(
      "role.forbidden"
    );
    await expect(
      outcome(staff.personalAi.save(selection(), null))
    ).resolves.toBe("role.forbidden");
  });

  it("checks membership again after a member becomes a guest", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, userId } = await signedInApi(idp, "user");
    const saved = await api.personalAi.save(selection(), null);
    await env.DB.prepare("UPDATE members SET role = 'guest' WHERE user_id = ?")
      .bind(userId)
      .run();
    const denied = await outcome(api.personalAi.remove(saved.revision));
    expect(["role.forbidden", "auth.unauthenticated"]).toContain(denied);
    await expect(
      env.CONNECT.personalAiProviderKey(userId)
    ).resolves.toStrictEqual(saved);
  });

  it("keeps a paused model with its key and rejects changes from a stale tab", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, session } = await signedInApi(idp, "builder");
    const request = selection();
    const saved = await api.personalAi.save(request, null);
    const model = "openai/gpt-5.4-mini";
    const paused = await api.personalAi.update({
      revision: saved.revision,
      model,
      enabled: false,
    });
    expect(paused).toMatchObject({ model, enabled: false, mask: saved.mask });
    const { core } = await openRpc(session);
    const other = core.authenticate();
    const { key, available, access } = await other.personalAi.get();
    expect({ access, key }).toMatchObject({ access: true, key: paused });
    expect(
      available
        .find(({ provider }) => provider === request.provider)
        ?.models.map((entry) => entry.model)
    ).toContain(model);
    const stale = {
      remove: await outcome(api.personalAi.remove(saved.revision)),
      add: await outcome(api.personalAi.save(selection(), null)),
      update: await outcome(
        api.personalAi.update({
          revision: saved.revision,
          model,
          enabled: true,
        })
      ),
    };
    expect(stale).toStrictEqual({
      remove: "ai_provider.failed",
      add: "ai_provider.failed",
      update: "ai_provider.failed",
    });
    const active = await other.personalAi.update({
      revision: paused.revision,
      model,
      enabled: true,
    });
    await expect(api.personalAi.get()).resolves.toMatchObject({
      key: { ...active, enabled: true, model, mask: saved.mask },
    });
  });

  it("accepts only models of the saved provider and checks custom endpoints in Connect", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api } = await signedInApi(idp, "user");
    const request = selection();
    const model = "anthropic/claude-sonnet-4-5";
    await expect(
      outcome(api.personalAi.save({ ...request, model }, null))
    ).resolves.toBe("ai_provider.model_unavailable");
    await expect(
      outcome(
        api.personalAi.save({ ...request, model: "openai/missing" }, null)
      )
    ).resolves.toBe("ai_provider.model_unavailable");
    await expect(
      outcome(
        api.personalAi.save(
          {
            ...request,
            provider: "openai-compatible",
            model: "openai-compatible/example",
            baseUrl: "https://127.0.0.1/v1",
          },
          null
        )
      )
    ).resolves.toBe("ai_provider.endpoint_refused");
    const saved = await api.personalAi.save(request, null);
    await expect(
      outcome(
        api.personalAi.update({
          revision: saved.revision,
          model,
          enabled: true,
        })
      )
    ).resolves.toBe("ai_provider.model_unavailable");
    await expect(api.personalAi.get()).resolves.toMatchObject({ key: saved });
  });

  it("answers with a mask and audits changes without recording the key or its mask", async () => {
    await adminCommands().setAiAccess("personal", true);
    const { api, userId } = await signedInApi(idp, "user");
    const spies = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
    ];
    const request = selection();
    try {
      const saved = await api.personalAi.save(request, null);
      const listing = await api.personalAi.get();
      expect(saved.mask).toBe(`…${request.key.slice(-4)}`);
      expect(JSON.stringify([saved, listing])).not.toContain(request.key);
      await api.personalAi.remove(saved.revision);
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
});
