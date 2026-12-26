import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { personOf } from "../src/connections/connections.ts";
import {
  chatObjectOf,
  conversationIn,
  refusingCallsOf,
  setObjectEnv,
  steeredObjects,
  chatOf,
  says,
  toolStep,
  testRunOpening,
  transcriptIn,
} from "./agent-chat.ts";
import { followedChat, openedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { acmeTenant } from "./sign-in-config.ts";
import {
  auditedDuring,
  staffPerson,
  signedInApi,
  outcome,
  signedIn,
  entraPerson,
  withSignIn,
  openRpc,
} from "./sign-in.ts";
import { connectDb } from "./test-env.ts";

// The model must never see typed credentials, even when a request fails,
// two presses race, or someone else knows both IDs. Only Connect may
// open the resulting reference, and only for the original destination.
const idp = mockIdp();
const canary = "sk-canary-SECRET-9999";
const request = {
  target: "sample-key",
  label: "Connect sample",
  reason: "Read boards",
  fields: [{ name: "key", secret: true, label: "API key" }],
  helpUrl: "https://sample.example.com/keys",
};
const sampleClaims = entraPerson(acmeTenant, "example.com", {
  email: "person-2@example.com",
});
const sampleAccount = async () => {
  // The account the sample-key connector's recorded lookup vouches for.
  // A personal connection must match the signed-in person's verified email.
  const coreEnv = withSignIn({ domains: ["acme.test", "example.com"] });
  const session = await signedIn(idp, "microsoft", sampleClaims, { coreEnv });
  const { core } = await openRpc(session, { coreEnv });
  const api = core.authenticate();
  const { userId } = await api.whoami();
  return { api, userId, session };
};
type Owner = Awaited<ReturnType<typeof sampleAccount>>;
const setup = async (
  owner: Owner,
  step = toolStep("requestSecret", request)
) => {
  const callId = step.toolCalls?.[0]?.id ?? "";
  const chat = await chatOf(
    owner.userId,
    step,
    says("Thanks."),
    says("Boards found.")
  );
  const { id } = chat.chat;
  const object = chatObjectOf(chat.stub, id);
  await chat.ask("Connect sample");
  const messages = async () => {
    const opened = await openedChat(object, owner.userId);
    return opened.messages;
  };
  const idle = async () => {
    await vi.waitFor(
      async () => {
        const summary = await owner.api.chats.summary(id);
        expect(summary.running).toBeFalsy();
      },
      { timeout: 20_000 }
    );
  };
  return {
    owner,
    id,
    object,
    callId,
    messages,
    idle,
    provider: chat.provider,
    ask: chat.ask,
    workspace: chat.stub,
  };
};

const redeem = async (
  owner: Owner,
  id: string,
  callId: string,
  secretRef: string
) => {
  const person = await personOf(env, await owner.api.whoami());
  const connect = async () =>
    await env.CONNECT.connectWithKey({
      person,
      scope: "personal",
      classes: [],
      provider: request.target,
      credential: { chatId: id, callId, secretRef },
    });
  const connected = await connect();
  return {
    created: connected.connectionId.length > 0,
    replay: await outcome(connect()),
  };
};

describe("private credential requests", () => {
  it("refuses a credential disguised as a public field", async () => {
    const owner = await signedInApi(idp, "user");
    const step = toolStep("requestSecret", {
      ...request,
      fields: [
        { name: "key", secret: false, label: "Key" },
        { name: "extra", secret: true, label: "Other" },
      ],
    });
    const callId = step.toolCalls?.[0]?.id ?? "";
    const chat = await chatOf(owner.userId, step, says("Cannot connect."));
    await chat.ask("Connect sample");
    const object = chatObjectOf(chat.stub, chat.chat.id);
    const { messages } = await openedChat(object, owner.userId);
    const failure = await outcome(
      owner.api.chats.submitSecret(chat.chat.id, callId, request.target, {
        key: canary,
        extra: "x",
      })
    );
    expect({
      failure,
      cards: messages.flatMap((m) =>
        m.role === "assistant" ? (m.secretRequest ?? []) : []
      ),
      refused: messages.some(
        (m) => m.role === "result" && m.callId === callId && m.failed
      ),
    }).toStrictEqual({
      failure: "agent.secret_not_found",
      cards: [],
      refused: true,
    });
  }, 60_000);

  it("keeps a staff member's saved credential out of the audit trail", async () => {
    const session = await signedIn(idp, "grasp-staff", staffPerson());
    const { core } = await openRpc(session);
    const api = core.authenticate();
    const person = await api.whoami();
    expect(person.staff).toBeTruthy();
    const { id, callId, idle } = await setup({
      api,
      userId: person.userId,
      session,
    });
    const key = `sk_${crypto.randomUUID()}`;
    const events = await auditedDuring(
      async () => {
        await api.chats.submitSecret(id, callId, request.target, { key });
        await idle();
      },
      { staffAccesses: true }
    );
    const views = events.filter(
      ({ detail }) => detail.surface === "chats.submitSecret"
    );
    expect(views.map(({ detail }) => detail.ids)).toStrictEqual([0]);
    const outbox = await env.DB.prepare("SELECT * FROM audit_outbox").all();
    expect(JSON.stringify([events, outbox])).not.toContain(key);
  }, 60_000);

  it("refuses a stale card and a reused model call ID across destinations", async () => {
    const owner = await signedInApi(idp, "admin");
    const first = toolStep("requestSecret", request);
    const callId = first.toolCalls?.[0]?.id ?? "";
    const target = "sample-login";
    const second = toolStep("requestSecret", {
      ...request,
      target,
      fields: [
        { name: "userName", label: "Account", secret: false },
        { name: "password", label: "Password", secret: true },
      ],
    });
    const chat = await chatOf(
      owner.userId,
      first,
      {
        ...second,
        toolCalls:
          second.toolCalls?.map((call) => ({ ...call, id: callId })) ?? [],
      },
      says("Stopped.")
    );
    const { id } = chat.chat;
    const object = chatObjectOf(chat.stub, id);
    const cards = async () => {
      const shown = await openedChat(object, owner.userId);
      return shown.messages.flatMap((m) =>
        m.role === "assistant" ? (m.secretRequest ?? []) : []
      );
    };
    await chat.ask("Connect sample");
    await expect(cards()).resolves.toMatchObject([{ target: request.target }]);
    const wrongTarget = await outcome(
      owner.api.chats.submitSecret(id, callId, target, { key: canary })
    );
    const wrongDecline = await outcome(
      owner.api.chats.declineSecret(id, callId, target)
    );
    await chat.ask("Connect the other sample");
    const transcript = await transcriptIn(object);
    expect(
      transcript.flatMap((message) =>
        message.role === "toolResult" && message.toolCallId === callId
          ? [message.isError]
          : []
      )
    ).toStrictEqual([false, true]);
    const stale = await outcome(
      owner.api.chats.submitSecret(id, callId, request.target, { key: canary })
    );
    const duplicate = await outcome(
      owner.api.chats.declineSecret(id, callId, target)
    );
    expect({
      cards: await cards(),
      wrongTarget,
      wrongDecline,
      stale,
      duplicate,
    }).toStrictEqual({
      cards: [],
      wrongTarget: "agent.secret_not_found",
      wrongDecline: "agent.secret_not_found",
      stale: "agent.secret_not_found",
      duplicate: "agent.secret_not_found",
    });
    await expect(
      connectDb()
        .prepare("SELECT id FROM chat_secrets WHERE call_id=?")
        .bind(callId)
        .first()
    ).resolves.toBeNull();
  }, 60_000);

  it("releases a request when neither sealing nor receipt lookup reaches Connect", async () => {
    const person = await signedInApi(idp, "user");
    const { id, callId, idle } = await setup(person);
    const unavailable = vi
      .fn<() => Promise<never>>()
      .mockRejectedValue(new Error("Connect unavailable"));
    const coreEnv = withSignIn({});
    Object.assign(coreEnv, {
      CONNECT: { sealChatSecret: unavailable, sealedChatSecret: unavailable },
    });
    const { core } = await openRpc(person.session, { coreEnv });
    await expect(
      outcome(
        core
          .authenticate()
          .chats.submitSecret(id, callId, request.target, { key: canary })
      )
    ).resolves.toBe("agent.secret_failed");
    expect(unavailable).toHaveBeenCalledTimes(2);
    await expect(
      person.api.chats.submitSecret(id, callId, request.target, { key: canary })
    ).resolves.toStrictEqual({ key: "…9999" });
    await idle();
  }, 60_000);

  it.each(["missing", "expired"])(
    "recovers a reservation with a %s receipt after restart",
    async (receipt) => {
      const person = await signedInApi(idp, "user");
      const { id, object, callId, idle } = await setup(person);
      await object.takeSecretRequest(
        person.userId,
        callId,
        request.target,
        "saved"
      );
      if (receipt === "expired") {
        const sealed = await env.CONNECT.sealChatSecret({
          userId: person.userId,
          chatId: id,
          callId,
          target: request.target,
          staff: false,
          fields: request.fields,
          values: { key: "previous-key-1234" },
        });
        await connectDb()
          .prepare("UPDATE chat_secrets SET expires_at = 0 WHERE id = ?")
          .bind(sealed.secretRef)
          .run();
      }
      await evictDurableObject(object);
      await expect(
        person.api.chats.submitSecret(id, callId, request.target, {
          key: canary,
        })
      ).resolves.toStrictEqual({ key: "…9999" });
      await idle();
    },
    60_000
  );

  it("accepts a continuation once when Workspace loses the session acknowledgement", async () => {
    const person = await signedInApi(idp, "user");
    const { id, object, callId, idle, workspace, provider } =
      await setup(person);
    const restore = await setObjectEnv(workspace, {
      CHAT_SESSIONS: steeredObjects(env.CHAT_SESSIONS, {
        send:
          (send) =>
          async (...args) => {
            await send(...args);
            throw new Error("Lost acknowledgement");
          },
      }),
    });
    const submit = async () =>
      await person.api.chats.submitSecret(id, callId, request.target, {
        key: canary,
      });
    try {
      await expect(submit()).rejects.toThrow(/.+/u);
      await idle();
      expect(provider.requests).toHaveLength(2);
    } finally {
      await restore();
    }
    await evictDurableObject(object);
    await expect(submit()).resolves.toStrictEqual({ key: "…9999" });
    await idle();
    expect(provider.requests).toHaveLength(2);
  }, 60_000);

  it.each(["send", "stageSecret", "settleSecret", "decline"])(
    "resumes the original decision after losing %s and restarting",
    async (failure) => {
      const person = await signedInApi(idp, "user");
      const { id, object, callId, idle, messages, provider } =
        await setup(person);
      const declining = failure === "decline";
      const coreEnv = withSignIn({});
      Object.assign(
        coreEnv,
        failure === "send" || declining
          ? { WORKSPACES: refusingCallsOf(env.WORKSPACES, "send") }
          : { CHAT_SESSIONS: refusingCallsOf(env.CHAT_SESSIONS, failure) }
      );
      const { core } = await openRpc(person.session, { coreEnv });
      const broken = core.authenticate().chats;
      await expect(
        declining
          ? broken.declineSecret(id, callId, request.target)
          : broken.submitSecret(id, callId, request.target, { key: canary })
      ).rejects.toThrow(/.+/u);
      await idle();
      const receipt = async () =>
        await connectDb()
          .prepare("SELECT id FROM chat_secrets WHERE call_id=?")
          .bind(callId)
          .first<{ id: string }>();
      const sealed = await receipt();
      const pending = await runInDurableObject(object, (_instance, state) =>
        JSON.stringify([...state.storage.kv.list()])
      );
      expect({
        plaintext: pending.includes(canary),
        saved: sealed !== null,
        staged: pending.includes("secret-pending:"),
        kept: sealed !== null && pending.includes(sealed.id),
      }).toStrictEqual({
        plaintext: false,
        saved: !declining,
        staged: failure !== "stageSecret",
        kept: !declining && failure !== "stageSecret",
      });
      await evictDurableObject(object);
      const retry = declining
        ? person.api.chats.declineSecret(id, callId, request.target)
        : person.api.chats.submitSecret(id, callId, request.target, {
            key: "",
          });
      const result = await retry;
      await idle();
      const shown = await messages();
      const cards = shown.flatMap((m) =>
        m.role === "assistant" ? (m.secretRequest ?? []) : []
      );
      expect({
        result,
        state: cards[0]?.state,
        receipt: await receipt(),
        requests: provider.requests.length,
        resumed: JSON.stringify(provider.requests).includes(
          sealed?.id ?? "declined"
        ),
      }).toStrictEqual({
        result: declining ? undefined : { key: "…9999" },
        state: declining ? "declined" : "saved",
        receipt: sealed,
        requests: 2,
        resumed: true,
      });
    },
    60_000
  );

  it.each(["resubmit", "decline", "settle"])(
    "can %s after the staged credential expires",
    async (retry) => {
      const owner = await sampleAccount();
      const { id, object, callId, idle, messages, provider } =
        await setup(owner);
      const accepted = retry === "settle";
      const coreEnv = withSignIn({ domains: ["acme.test", "example.com"] });
      Object.assign(
        coreEnv,
        accepted
          ? {
              CHAT_SESSIONS: refusingCallsOf(env.CHAT_SESSIONS, "settleSecret"),
            }
          : { WORKSPACES: refusingCallsOf(env.WORKSPACES, "send") }
      );
      const { core } = await openRpc(owner.session, { coreEnv });
      await expect(
        core.authenticate().chats.submitSecret(id, callId, request.target, {
          key: "previous-key-1234",
        })
      ).rejects.toThrow(/.+/u);
      await idle();
      const receipt = async () =>
        await connectDb()
          .prepare("SELECT id FROM chat_secrets WHERE call_id=?")
          .bind(callId)
          .first<string>("id");
      const original = await receipt();
      expect(original).toBeTruthy();
      expect(provider.requests).toHaveLength(accepted ? 2 : 1);
      await evictDurableObject(object);
      // Connect runs in a separate Worker, outside Core's fake clock.
      await connectDb()
        .prepare("UPDATE chat_secrets SET expires_at = 0 WHERE id = ?")
        .bind(original)
        .run();
      // Advance the card's clock only. Model grants use the gateway's clock.
      const retryEnv = withSignIn({ domains: ["acme.test", "example.com"] });
      Object.assign(retryEnv, {
        CHAT_SESSIONS: steeredObjects(env.CHAT_SESSIONS, {
          takeSecretRequest:
            (take) =>
            async (...args) => {
              vi.useFakeTimers({
                toFake: ["Date"],
                now: Date.now() + 16 * 60 * 1000,
              });
              try {
                return await take(...args);
              } finally {
                vi.useRealTimers();
              }
            },
        }),
      });
      const reopened = await openRpc(owner.session, { coreEnv: retryEnv });
      const { chats } = reopened.core.authenticate();
      const declining = retry === "decline";
      const decision = declining
        ? chats.declineSecret(id, callId, request.target)
        : chats.submitSecret(id, callId, request.target, { key: canary });
      const result = await decision;
      await idle();
      const shown = await messages();
      const cards = shown.flatMap((m) =>
        m.role === "assistant" ? (m.secretRequest ?? []) : []
      );
      const current = await receipt();
      const connection =
        retry === "resubmit"
          ? await redeem(owner, id, callId, current ?? "")
          : undefined;
      expect({
        result,
        state: cards[0]?.state,
        replaced: current !== original,
        requests: provider.requests.length,
        resumed: JSON.stringify(provider.requests).includes(
          declining ? "declined" : (current ?? "")
        ),
        connection,
      }).toStrictEqual({
        result: declining ? undefined : { key: accepted ? "…1234" : "…9999" },
        state: declining ? "declined" : "saved",
        replaced: retry === "resubmit",
        requests: 2,
        resumed: true,
        connection:
          retry === "resubmit"
            ? { created: true, replay: "connection.secret_invalid" }
            : undefined,
      });
    },
    60_000
  );

  it("keeps receipts out of recall analysis on the next ordinary turn", async () => {
    const { owner, id, callId, idle, ask, provider } = await setup(
      await signedInApi(idp, "user")
    );
    await owner.api.chats.submitSecret(id, callId, request.target, {
      key: canary,
    });
    await idle();
    await ask("Which boards can I open?");
    const analysis = JSON.stringify(provider.analyses.at(-1)?.body);
    expect(analysis).toContain("Connect sample");
    expect(analysis).toContain("Which boards can I open?");
    expect(analysis).not.toMatch(/secretRef|masks|9999/u);
  }, 60_000);

  it("indexes and captures only the person’s words after a credential continuation", async () => {
    const { owner, id, callId, object, idle, messages } = await setup(
      await signedInApi(idp, "user")
    );
    await owner.api.chats.submitSecret(id, callId, request.target, {
      key: canary,
    });
    await idle();
    const shown = await messages();
    const row = await connectDb()
      .prepare("SELECT id FROM chat_secrets WHERE call_id=?")
      .bind(callId)
      .first<{ id: string }>();
    const secretRef = row?.id ?? "";
    const answer = shown.findLast((m) => m.role === "assistant");
    const said = await runInDurableObject(
      object,
      async (instance) => await conversationIn(instance).transcript.said()
    );
    expect(said).toBe("Connect sample");
    await expect(
      object.turnForBrain(owner.userId, answer?.id ?? 0)
    ).resolves.toStrictEqual({ kind: "question", question: "Connect sample" });
    await vi.waitFor(async () => {
      const hits = await owner.api.chats.search("Thanks");
      expect(hits.length).toBeGreaterThan(0);
    });
    const hidden = await Promise.all(
      [secretRef, "secretRef", "masks", "9999"].map(
        async (query) => await owner.api.chats.search(query)
      )
    );
    expect(hidden.flat()).toStrictEqual([]);
  }, 60_000);

  it("seals once through the signed-in chat and keeps only a reference and masks in core", async () => {
    const { owner, id, object, callId, messages, idle, provider } = await setup(
      await sampleAccount()
    );
    const other = await signedInApi(idp, "user");
    const values = { key: canary };
    const otherResult = await outcome(
      other.api.chats.submitSecret(id, callId, request.target, values)
    );
    const submit = async () =>
      await owner.api.chats.submitSecret(id, callId, request.target, values);
    await expect(
      outcome(
        owner.api.chats.submitSecret(id, callId, request.target, { key: "clë" })
      )
    ).resolves.toBe("agent.secret_key_invalid");
    const results = await Promise.allSettled([submit(), submit()]);
    expect(
      results.filter((result) => result.status === "fulfilled")
    ).toStrictEqual([{ status: "fulfilled", value: { key: "…9999" } }]);
    await idle();
    await expect(outcome(submit())).resolves.toBe("agent.secret_not_found");
    const shown = await messages();
    const stored = await runInDurableObject(object, (_instance, state) => {
      const { sql } = state.storage;
      const tables = sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"
        )
        .toArray();
      return JSON.stringify([
        tables.map(({ name }) => sql.exec(`SELECT * FROM "${name}"`).toArray()),
        [...state.storage.kv.list()],
      ]);
    });
    const tables = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name NOT LIKE '%_fts%'"
    ).all<{ name: string }>();
    const rows = await Promise.all(
      tables.results.map(
        async ({ name }) =>
          await env.DB.prepare(`SELECT * FROM "${name}"`).all()
      )
    );
    const transcript = await transcriptIn(object);
    const sealed = await connectDb()
      .prepare("SELECT id FROM chat_secrets WHERE call_id=?")
      .bind(callId)
      .first<{ id: string }>();
    const secretRef = sealed?.id ?? "";
    const connection = await redeem(owner, id, callId, secretRef);
    expect({
      otherResult,
      connection,
      reference:
        secretRef.length > 0 &&
        JSON.stringify(transcript).includes(secretRef) &&
        JSON.stringify(provider.requests).includes(secretRef) &&
        !JSON.stringify(shown).includes(secretRef),
      card: shown.find(
        (m) => m.role === "assistant" && m.secretRequest !== undefined
      ),
    }).toMatchObject({
      otherResult: "agent.chat_not_found",
      connection: { created: true, replay: "connection.secret_invalid" },
      reference: true,
      card: { secretRequest: { state: "saved", masks: { key: "…9999" } } },
    });
    expect(
      JSON.stringify([
        results,
        shown,
        transcript,
        stored,
        rows,
        provider.requests,
      ])
    ).not.toContain(canary);
  }, 60_000);

  it.each(["live", "restarted"])(
    "hides help after outside reads for a %s follower and settles a decline",
    async (mode) => {
      const { owner, id, object, callId, messages, idle } = await setup(
        await signedInApi(idp, "user"),
        {
          ...says(""),
          toolCalls: [
            { id: "call_1", name: "requestSecret", arguments: request },
            {
              id: "call_2",
              name: "requestSecret",
              arguments: { ...request, target: "unknown-provider" },
            },
          ],
        }
      );
      await expect(messages()).resolves.toContainEqual(
        expect.objectContaining({
          role: "result",
          callId: "call_2",
          failed: true,
        })
      );
      const card = async () => {
        const shown = await messages();
        return shown.find(
          (message) =>
            message.role === "assistant" && message.secretRequest !== undefined
        );
      };
      const follower = await followedChat(object, owner.userId);
      await vi.waitFor(() => {
        expect(
          follower
            .messages()
            .find(
              (m) => m.role === "assistant" && m.secretRequest !== undefined
            )
        ).toMatchObject({
          secretRequest: {
            callId: "call_1",
            helpUrl: request.helpUrl,
            readOutside: false,
          },
        });
      });
      if (mode === "restarted") {
        await evictDurableObject(object);
      }
      const run = await object.openCodeRun(
        owner.userId,
        crypto.randomUUID(),
        testRunOpening
      );
      await object.noteOutsideText(owner.userId, run, [
        { connectionId: "outside", told: "account" },
      ]);
      await object.endTurnRun(owner.userId, run, "completed");
      await vi.waitFor(
        () => {
          const replaced = follower.frames
            .flatMap((frame) => frame.replaced ?? [])
            .findLast(
              (m) =>
                m.role === "assistant" && m.secretRequest?.readOutside === true
            );
          expect(replaced).toBeDefined();
          expect(JSON.stringify(replaced)).not.toContain(request.helpUrl);
        },
        { timeout: 10_000 }
      );
      await expect(card()).resolves.toMatchObject({
        secretRequest: { readOutside: true },
      });
      expect(JSON.stringify(await card())).not.toContain(request.helpUrl);
      await owner.api.chats.declineSecret(id, callId, request.target);
      await idle();
      await expect(card()).resolves.toMatchObject({
        secretRequest: { state: "declined" },
      });
      await expect(
        outcome(
          owner.api.chats.submitSecret(id, callId, request.target, {
            key: canary,
          })
        )
      ).resolves.toBe("agent.secret_not_found");
    },
    60_000
  );
});
