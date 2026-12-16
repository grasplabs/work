import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { personOf } from "../src/connections.ts";
import {
  chatObjectOf,
  chatOf,
  says,
  toolStep,
  testRunOpening,
  transcriptIn,
} from "./agent-chat.ts";
import { openedChat } from "./chat-follow.ts";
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
      owner.api.chats.submitSecret(chat.chat.id, callId, {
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

  it("seals once through the signed-in chat and keeps only a reference and masks in core", async () => {
    const { owner, id, object, callId, messages, idle, provider } = await setup(
      await sampleAccount()
    );
    const other = await signedInApi(idp, "user");
    const values = { key: canary };
    const otherResult = await outcome(
      other.api.chats.submitSecret(id, callId, values)
    );
    const submit = async () =>
      await owner.api.chats.submitSecret(id, callId, values);
    await expect(
      outcome(owner.api.chats.submitSecret(id, callId, { key: "" }))
    ).resolves.toBe("agent.secret_failed");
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
    const run = await object.openCodeRun(
      owner.userId,
      crypto.randomUUID(),
      testRunOpening
    );
    await object.noteOutsideText(owner.userId, run, [
      { connectionId: "outside", told: "account" },
    ]);
    await object.endTurnRun(owner.userId, run, "completed");
    await expect(card()).resolves.toMatchObject({
      secretRequest: { readOutside: true },
    });
    expect(JSON.stringify(await card())).not.toContain(request.helpUrl);
    await owner.api.chats.declineSecret(id, callId);
    await idle();
    await expect(card()).resolves.toMatchObject({
      secretRequest: { state: "declined" },
    });
    await expect(
      outcome(owner.api.chats.submitSecret(id, callId, { key: canary }))
    ).resolves.toBe("agent.secret_not_found");
  }, 60_000);
});
