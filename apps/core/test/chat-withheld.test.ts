import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { addSource } from "../src/brain/index.ts";
import {
  withheldResponse,
  withheldResult,
} from "../src/chat/assistant/agent.ts";
import { withheldSummary } from "../src/chat/assistant/chat-agent.ts";
import {
  appRead,
  brainVersionRead,
  encodeBrainPin,
} from "../src/chat/assistant/history-access.ts";
import {
  activeTurnIn,
  askIn,
  chatObjectOf,
  chatOf,
  codeStep,
  declinedByPerson,
  heldStepIn,
  model,
  pausedReply,
  says,
  setObjectEnv,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { failingDb, requestGranted } from "./apps.ts";
import { followedChat } from "./chat-follow.ts";
import { mockIdp } from "./idp.ts";
import { appConnection } from "./mail-connection.ts";
import type { FakeProvider } from "./model-provider.ts";
import { outcome, signedInApi, signedInWithRole, unique } from "./sign-in.ts";

// What a chat's model is sent once a result the chat holds may no longer
// be read (chat/assistant/chat-agent.ts `withhold`), through the chat's own
// object, its turns and the model gateway: the requests the provider gets, and
// what the chat's follower is shown. Starts from the ways it can fail: the
// result, or what the model wrote after it, in a later request; a summary
// pi made of it sent after it was withheld; a restart of the object that
// sends it again; one of two results withheld at once still sent; one
// withheld while the model answers, sent in that turn; the input of a call
// held for the person repeating it; what the chat's person is shown
// changed; the request before the result changed, so the provider's
// prompt cache is lost; and an outage of what the check reads withholding
// anything for good.

const idp = mockIdp();

/** Signing people in and granting permissions can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** A word only the result of {@link reads} holds. */
const canaryOf = (suffix: string): string => `CANARY-${suffix}`;

/** The model runs code whose result holds `canaryOf(suffix)`; its code doesn't. */
const reads = (suffix: string) =>
  codeStep(`return ["CANARY", ${JSON.stringify(suffix)}].join("-");`);

/**
 * The oldest `count` code runs of the chat (all when none is given), never
 * the recall before a question, now rest on `source`: by default one no
 * check confirms (a Knowledge collection, chat/assistant/history-access.ts), so
 * each is withheld from the chat's next request on.
 */
const unreadable = async (
  stub: WorkspaceStub,
  chatId: string,
  count = -1,
  source = "handbook"
): Promise<void> => {
  await runInDurableObject(chatObjectOf(stub, chatId), (_instance, state) => {
    const runs = state.storage.sql
      .exec<{ run: string }>(
        "SELECT id AS run FROM code_runs WHERE tool_call_id NOT LIKE 'recall\\_%' ESCAPE '\\' ORDER BY rowid LIMIT ?",
        count
      )
      .toArray();
    for (const { run } of runs) {
      state.storage.sql.exec(
        "INSERT INTO run_sources (run_id, source_id, withheld_at) VALUES (?, ?, NULL)",
        run,
        source
      );
    }
  });
};

/** A version of a source in the Brain everyone may read, as a run's pin. */
const readablePin = async (): Promise<string> =>
  brainVersionRead(
    await addSource(env, {
      source: { producer: "upload", id: crypto.randomUUID() },
      change: crypto.randomUUID(),
      text: "The route plan.",
      readers: { kind: "everyone" },
    }),
    "person"
  );

/**
 * The Brain away for the chat's object (its store's binding gone), as an
 * outage of what the check reads leaves it: back with what this returns.
 * Objects share the test Worker's env, so the test puts it back at once.
 */
const brainAway = async (stub: WorkspaceStub, chatId: string) =>
  await setObjectEnv(chatObjectOf(stub, chatId), { BRAIN_STORE: undefined });

/**
 * The Brain's binding with each person's own store failing `method`, as
 * an own store away does, the shared store answering.
 */
const ownStoresFailing = (method: string): object =>
  new Proxy(env.BRAIN_STORE, {
    get: (target, name): unknown => {
      const value: unknown = Reflect.get(target, name);
      if (name !== "getByName" || typeof value !== "function") {
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      }
      return (storeName: string): unknown => {
        const store: unknown = Reflect.apply(value, target, [storeName]);
        return storeName.startsWith("person:") && typeof store === "object"
          ? new Proxy(store ?? {}, {
              get: (own, property): unknown =>
                property === method
                  ? async () => {
                      await Promise.resolve();
                      throw new Error("The person's own store is away");
                    }
                  : Reflect.get(own, property),
            })
          : store;
      };
    },
  });

/** The whole of each request the provider got from `from` on, as sent. */
const sentFrom = (provider: FakeProvider, from = 0): string[] =>
  provider.requests.slice(from).map(({ body }) => JSON.stringify(body));

/** What an Anthropic request holds that a prompt cache keys on. */
const promptSchema = z.looseObject({
  system: z.unknown(),
  tools: z.unknown(),
  messages: z.array(z.unknown()),
});

/** How often `part` is in `text`. */
const timesIn = (text: string, part: string): number =>
  text.split(part).length - 1;

/** What the chat's follower is shown as it opens the chat: its messages. */
const shown = async (
  stub: WorkspaceStub,
  chatId: string,
  personId: string
): Promise<string[]> => {
  const follow = await followedChat(chatObjectOf(stub, chatId), personId);
  await vi.waitFor(
    () => {
      expect(follow.frames.length).toBeGreaterThan(0);
    },
    { timeout: 10_000, interval: 20 }
  );
  return follow.messages().map((message) => JSON.stringify(message));
};

describe("a result a chat can no longer read", setUpTime, () => {
  it("is withheld from the next request on, with what the model wrote after it, the request before it sent as it was, and the chat shown as it was", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const suffix = unique();
    const canary = canaryOf(suffix);
    const { stub, chat, provider, ask } = await chatOf(
      userId,
      reads(suffix),
      says(`It departs ${canary}.`),
      says("I can't read that any more.")
    );
    await ask("When does the route plan depart?");
    const before = promptSchema.parse(provider.requests.at(-1)?.body);
    const shownBefore = await shown(stub, chat.id, userId);
    await unreadable(stub, chat.id);

    await ask("And now?");
    const sent = JSON.stringify(provider.requests.at(-1)?.body);
    const after = promptSchema.parse(provider.requests.at(-1)?.body);
    const shownAfter = await shown(stub, chat.id, userId);
    expect({
      canary: sent.includes(canary),
      result: sent.includes(withheldResult),
      response: sent.includes(withheldResponse),
      // The system prompt, the tools, the question and the call before
      // the result, byte for byte.
      system: JSON.stringify(after.system) === JSON.stringify(before.system),
      tools: JSON.stringify(after.tools) === JSON.stringify(before.tools),
      prefix:
        JSON.stringify(after.messages.slice(0, 2)) ===
        JSON.stringify(before.messages.slice(0, 2)),
      // Its person sees what they saw, the result included (only an
      // erasure replaces it there, chat/assistant/conversation.ts
      // `withholdErased`).
      shown: shownAfter.slice(0, shownBefore.length),
    }).toStrictEqual({
      canary: false,
      result: true,
      response: true,
      system: true,
      tools: true,
      prefix: true,
      shown: shownBefore,
    });
  });

  it("is withheld from a summary pi made of it before: the summary and any pre-revocation reply after the read are withheld", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const suffix = unique();
    const canary = canaryOf(suffix);
    // About 26,000 tokens: more than pi keeps of the newest turns as they
    // are when it compacts (20,000).
    const notes = "Route notes. ".repeat(8000);
    const { stub, chat, provider, ask } = await chatOf(
      userId,
      reads(suffix),
      says(`It departs ${canary}.`),
      // As the provider counts it, the chat now nearly fills the model's
      // window (200,000): pi compacts before the next request.
      { ...says(notes), inputTokens: 190_000 },
      // pi's summary of what came before the notes, which repeats it.
      says(`The route plan departs ${canary}.`),
      says("Noted."),
      says("I can't read that any more.")
    );
    await ask("When does the route plan depart?");
    await ask("Tell me about the route.");
    await ask("And then?");
    const summarized = sentFrom(provider).at(-1) ?? "";
    await unreadable(stub, chat.id);
    const from = provider.requests.length;

    await ask("And now?");
    const sent = sentFrom(provider, from);
    expect({
      summarized: summarized.includes(`The route plan departs ${canary}.`),
      requests: sent.length,
      canary: sent.some((body) => body.includes(canary)),
      note: sent.every((body) => body.includes(withheldSummary)),
      kept: sent.some((body) => body.includes(notes)),
    }).toStrictEqual({
      summarized: true,
      requests: 1,
      canary: false,
      note: true,
      kept: false,
    });
  });

  it("stays withheld once the chat's object restarts", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const suffix = unique();
    const canary = canaryOf(suffix);
    const { stub, chat, provider, ask } = await chatOf(
      userId,
      reads(suffix),
      says(`It departs ${canary}.`),
      says("I can't read that any more."),
      says("Still not.")
    );
    await ask("When does the route plan depart?");
    await unreadable(stub, chat.id);
    await ask("And now?");
    try {
      await runInDurableObject(chatObjectOf(stub, chat.id), (_i, state) => {
        state.abort("Killed by the test");
      });
    } catch {
      // The kill ends the call it was made in.
    }

    await ask("And after the restart?");
    const sent = JSON.stringify(provider.requests.at(-1)?.body);
    expect({
      canary: sent.includes(canary),
      result: sent.includes(withheldResult),
      question: sent.includes("And after the restart?"),
    }).toStrictEqual({ canary: false, result: true, question: true });
  });

  it("is withheld with another withheld at once", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const [first, second] = [unique(), unique()];
    const { stub, chat, provider, ask } = await chatOf(
      userId,
      reads(first),
      reads(second),
      says("Both read."),
      says("I can't read either any more.")
    );
    await ask("Read both plans.");
    await unreadable(stub, chat.id);

    await ask("And now?");
    const sent = JSON.stringify(provider.requests.at(-1)?.body);
    expect({
      first: sent.includes(canaryOf(first)),
      second: sent.includes(canaryOf(second)),
      results: timesIn(sent, withheldResult),
    }).toStrictEqual({ first: false, second: false, results: 2 });
  });

  it("is withheld while the model answers: the turn stops at its next request, which goes without it if at all, as does every later one", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const suffix = unique();
    const canary = canaryOf(suffix);
    const { reply, release } = pausedReply(
      {
        ...codeStep("return 1 + 1;"),
        text: `So ${canary}; checking once more.`,
      },
      3
    );
    const { stub, chat, provider, ask } = await chatOf(
      userId,
      reads(suffix),
      reply,
      says("Stopped."),
      says("I can't read that any more.")
    );
    const asked = outcome(ask("When does the route plan depart?"));
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(2);
      },
      { timeout: 20_000, interval: 20 }
    );
    await unreadable(stub, chat.id);
    release();
    // The guard stopped the turn at its next request.
    const stopped = await asked;
    const inTurn = sentFrom(provider, 2);

    await ask("And now?");
    const next = JSON.stringify(provider.requests.at(-1)?.body);
    expect({
      stopped,
      inTurn: inTurn.some((body) => body.includes(canary)),
      canary: next.includes(canary),
      result: next.includes(withheldResult),
      response: next.includes(withheldResponse),
    }).toStrictEqual({
      stopped: "agent.history_revoked",
      inTurn: false,
      canary: false,
      result: true,
      response: true,
    });
  });

  it("is withheld from the input of a call held for the person that repeats it", async () => {
    const person = await signedInApi(idp, "user");
    const admin = await signedInApi(idp, "admin");
    const suffix = unique();
    const canary = canaryOf(suffix);
    const mail = await appConnection([], ["mail.send"], {
      audience: "everyone",
    });
    const asked = await chatOf(
      person.userId,
      reads(suffix),
      // The model mails what it read: the send waits for the person.
      codeStep(
        `return (await tools.connectionsCall({ connection: "MAIL", action: "mail.send", input: ${JSON.stringify(
          { to: "ben@acme.test", subject: canary }
        )} })).pending?.id ?? null;`
      ),
      says("Stopped."),
      says("I can't read that any more.")
    );
    const { stub, chat, provider, ask } = asked;
    await requestGranted(idp, admin, {
      subject: asked.agent,
      object: { type: "connection", connectionId: mail.id },
      actions: ["mail.send"],
      binding: "MAIL",
    });
    await expect(ask("Mail Ben the route plan.")).resolves.toMatchObject({
      outcome: "waiting",
    });
    // Only the read: the send's own run read nothing.
    await unreadable(stub, chat.id, 1);
    const object = chatObjectOf(stub, chat.id);
    const step = await vi.waitFor(
      async () => {
        const found = await heldStepIn(object, person.userId);
        expect(found).not.toBeNull();
        return found ?? { step: "", calls: [] };
      },
      { timeout: 20_000, interval: 50 }
    );
    // The turn parked on the decision: its run goes on once it is made.
    const waited = await activeTurnIn(object);
    const from = provider.requests.length;
    await declinedByPerson(
      person.userId,
      step.calls.map(({ id }) => id)
    );
    // Its record, once it ended: what the next question's turn is told
    // apart from (`askIn`), kept in the background after it settled.
    const stopped = await vi.waitFor(
      async () => {
        const record = await env.DB.prepare(
          "SELECT code FROM chat_turns WHERE id = ?"
        )
          .bind(waited ?? "")
          .first<{ code: string | null }>();
        expect(record).not.toBeNull();
        return record?.code;
      },
      { timeout: 20_000, interval: 50 }
    );

    await ask("And now?");
    // Whatever the turn the decision woke still asked, and the next.
    const sent = sentFrom(provider, from);
    const mailed = await mail.did();
    expect({
      // It read the note of the decline, under the read: its guard stopped
      // it before it sent anything (chat/assistant/chat-agent.ts
      // `requestRefusal`).
      stopped,
      canary: sent.some((body) => body.includes(canary)),
      asked: sent.at(-1)?.includes("And now?"),
      sent: mailed.calls,
    }).toStrictEqual({
      stopped: "history_revoked",
      canary: false,
      asked: true,
      sent: 0,
    });
  });
});

describe("a check of what the chat read that fails", setUpTime, () => {
  it("refuses the turn before it starts, withholds nothing for good, and the same question asked again once it can be checked reads the whole chat", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const suffix = unique();
    const canary = canaryOf(suffix);
    const { stub, chat, provider, ask } = await chatOf(
      userId,
      reads(suffix),
      says(`It departs ${canary}.`),
      says("It departs at nine.")
    );
    await ask("When does the route plan depart?");
    await unreadable(stub, chat.id, -1, await readablePin());
    const before = provider.requests.length;
    // Its person's page, which is shown why it was refused.
    const page = await followedChat(chatObjectOf(stub, chat.id), userId);
    const back = await brainAway(stub, chat.id);
    let refused: string;
    try {
      refused = await outcome(
        askIn(stub, chat.id, { text: "And now?", model }, page)
      );
    } finally {
      await back();
    }
    const whileAway = provider.requests.length - before;

    await ask("And now?");
    const sent = JSON.stringify(provider.requests.at(-1)?.body);
    expect({
      refused,
      whileAway,
      canary: sent.includes(canary),
      withheld: sent.includes(withheldResult),
    }).toStrictEqual({
      refused: "agent.history_unchecked",
      whileAway: 0,
      canary: true,
      withheld: false,
    });
  });

  it("stops a turn it fails in, withholds nothing for good, and the same question asked again once it can be checked reads the whole chat", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const suffix = unique();
    const canary = canaryOf(suffix);
    const { reply, release } = pausedReply(
      { ...codeStep("return 1 + 1;"), text: "Checking." },
      3
    );
    const { stub, chat, provider, ask } = await chatOf(
      userId,
      reads(suffix),
      reply,
      says("Stopped."),
      says("It departs at nine.")
    );
    const asked = outcome(ask("When does the route plan depart?"));
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(2);
      },
      { timeout: 20_000, interval: 20 }
    );
    await unreadable(stub, chat.id, 1, await readablePin());
    const back = await brainAway(stub, chat.id);
    let stopped: string;
    try {
      release();
      stopped = await asked;
    } finally {
      await back();
    }
    const inTurn = sentFrom(provider, 2);

    await ask("When does the route plan depart?");
    const sent = JSON.stringify(provider.requests.at(-1)?.body);
    expect({
      stopped,
      inTurn: inTurn.some((body) => body.includes(canary)),
      canary: sent.includes(canary),
      withheld: sent.includes(withheldResult),
    }).toStrictEqual({
      stopped: "agent.history_unchecked",
      inTurn: false,
      canary: true,
      withheld: false,
    });
  });

  // Each reader the check asks that used to answer a failure as "not
  // readable": a failure now refuses the turn and withholds nothing, and
  // the same read refusing (a pin nothing answers: no such version,
  // memory or App) still withholds the run once the reader is back.
  it.each([
    {
      name: "the person's own store, for a version",
      pin: () =>
        brainVersionRead(
          {
            source: { producer: "upload", id: crypto.randomUUID() },
            version: 1,
          },
          "person"
        ),
      away: { BRAIN_STORE: ownStoresFailing("readableVersions") },
    },
    {
      name: "the person's own store, for a memory",
      pin: () =>
        encodeBrainPin({
          kind: "memory",
          reach: "person",
          role: "cited",
          ref: {
            store: "own",
            memory: crypto.randomUUID(),
            basis: {
              source: null,
              writer: "app:crm",
              learnedAt: 0,
              speaker: { kind: "system" },
              about: crypto.randomUUID(),
              object: null,
            },
          },
        }),
      away: { BRAIN_STORE: ownStoresFailing("readableMemories") },
    },
    {
      name: "the App a run built",
      pin: () => appRead("build", crypto.randomUUID()),
      away: { DB: failingDb(/from "apps"/u) },
    },
  ])(
    "refuses the turn when $name fails, and withholds once it refuses",
    async (reader) => {
      const { userId } = await signedInWithRole(idp, "user");
      const suffix = unique();
      const canary = canaryOf(suffix);
      const { stub, chat, provider, ask } = await chatOf(
        userId,
        reads(suffix),
        says(`It departs ${canary}.`),
        says("I can't read that any more.")
      );
      await ask("When does the route plan depart?");
      await unreadable(stub, chat.id, -1, reader.pin());
      const before = provider.requests.length;
      // Its person's page, which is shown why it was refused.
      const page = await followedChat(chatObjectOf(stub, chat.id), userId);
      const back = await setObjectEnv(chatObjectOf(stub, chat.id), reader.away);
      let refused: string;
      try {
        refused = await outcome(
          askIn(stub, chat.id, { text: "And now?", model }, page)
        );
      } finally {
        await back();
      }
      const whileAway = provider.requests.length - before;

      await ask("And now?");
      const sent = JSON.stringify(provider.requests.at(-1)?.body);
      expect({
        refused,
        whileAway,
        canary: sent.includes(canary),
        withheld: sent.includes(withheldResult),
      }).toStrictEqual({
        refused: "agent.history_unchecked",
        whileAway: 0,
        canary: false,
        withheld: true,
      });
    }
  );
});
