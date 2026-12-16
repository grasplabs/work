import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { personOf } from "../src/connections.ts";
import {
  chatObjectOf,
  conversationIn,
  refusingCallsOf,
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
const sampleAccount = async () => {
  // The account the sample-key connector's recorded lookup vouches for.
  // A personal connection must match the signed-in person's verified email.
  const coreEnv = withSignIn({ domains: ["acme.test", "example.com"] });
  const session = await signedIn(
    idp,
    "microsoft",
    entraPerson(acmeTenant, "example.com", { email: "person-2@example.com" }),
    { coreEnv }
  );
  const { core } = await openRpc(session, { coreEnv });
  const api = core.authenticate();
  const { userId } = await api.whoami();
  return { api, userId };
};
type Owner = Awaited<ReturnType<typeof sampleAccount>>;
const setup = async (owner: Owner) => {
  const step = toolStep("requestSecret", request);
  const callId = step.toolCalls?.[0]?.id ?? "";
  const chat = await chatOf(owner.userId, step, says("Thanks."));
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
  return { owner, id, object, callId, messages, idle, provider: chat.provider };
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

  it("hides help after outside reads and settles a decline without a credential", async () => {
    const { owner, id, object, callId, messages, idle } = await setup(
      await signedInApi(idp, "user")
    );
    const card = async () => {
      const shown = await messages();
      return shown.find(
        (message) =>
          message.role === "assistant" && message.secretRequest !== undefined
      );
    };
    await expect(card()).resolves.toMatchObject({
      secretRequest: { helpUrl: request.helpUrl, readOutside: false },
    });
    const follower = await followedChat(object, owner.userId);
    await vi.waitFor(() => {
      expect(JSON.stringify(follower.messages())).toContain(request.helpUrl);
    });
    await evictDurableObject(object);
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
  }, 60_000);
});
