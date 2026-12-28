import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { chatTurnPurpose } from "../src/models/spend.ts";
import {
  chatObjectOf,
  chatOf,
  codeStep,
  model,
  pausedReply,
  says,
  turnEnded,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { setObjectDb } from "./object-db.ts";
import { outcome, signedInWithRole } from "./sign-in.ts";

// One record per chat turn (src/chat/turn-records.ts), written as the turn
// settles in its chat's object, through the Workspace's own `ask`: the
// model gateway, connect and pi are real, the provider behind connect is
// the fake (test/model-provider.ts).

const idp = mockIdp();

/**
 * What the gateway's `model.call` audit events of `chatId`'s turns say
 * they used: what a turn's record sums.
 */
const chargedIn = async (chatId: string) => {
  const events = await allEvents();
  const calls = events.filter(
    ({ action, detail }) =>
      action === "model.call" &&
      detail.chat === chatId &&
      detail.purpose === chatTurnPurpose
  );
  return {
    inputTokens: calls.reduce(
      (sum, { model: used }) => sum + (used?.inputTokens ?? 0),
      0
    ),
    outputTokens: calls.reduce(
      (sum, { model: used }) => sum + (used?.outputTokens ?? 0),
      0
    ),
    cacheReadTokens: calls.reduce(
      (sum, { detail }) => sum + Number(detail.cacheReadTokens),
      0
    ),
    micros: Math.round(
      calls.reduce((sum, { cost }) => sum + (cost?.amount ?? 0), 0) * 1e6
    ),
  };
};

/** Core's database, refusing the turns' records alone: `refused` hears of each. */
const refusingRecords = (refused: () => void): D1Database =>
  new Proxy(env.DB, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (property === "prepare") {
        return (query: string) => {
          if (query.startsWith('insert into "chat_turns"')) {
            refused();
            throw new Error("D1 is out of reach");
          }
          return target.prepare(query);
        };
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

describe("a chat turn's record", () => {
  it("records an answered turn once: its times in order, what it used as the gateway charged it, its tools and how it ended", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { ask, chat } = await chatOf(userId, codeStep("return 1 + 1;"), {
      ...says("It is two."),
      cache: { read: 150, write: 20 },
    });
    await expect(ask("What is one and one?")).resolves.toMatchObject({
      outcome: "answered",
    });
    const turns = await turnRecordsOf(chat.id, 1);
    const charged = await chargedIn(chat.id);
    expect(
      turns.map((turn) => ({
        chatId: turn.chatId,
        surface: turn.surface,
        model: turn.model,
        effort: turn.effort,
        outcome: turn.outcome,
        code: turn.code,
        stopReason: turn.stopReason,
        tools: Object.entries(turn.tools).map(([name, { calls }]) => ({
          name,
          calls,
        })),
        retries: turn.retries,
        fallbacks: turn.fallbacks,
        rateLimitWaits: turn.rateLimitWaits,
        compacted: turn.compacted,
        resumed: turn.resumed,
        used: {
          inputTokens: turn.inputTokens,
          outputTokens: turn.outputTokens,
          cacheReadTokens: turn.cacheReadTokens,
          micros: Math.round(turn.cost * 1e6),
        },
        // From the question's arrival: its first request, its first
        // token, its first words shown, then its end, in that order.
        times: [
          turn.firstRequestMs,
          turn.firstTokenMs,
          turn.firstTextMs,
          turn.doneMs,
        ].map(
          (ms, at, all) =>
            ms !== null &&
            all.slice(0, at).every((before) => (before ?? Infinity) <= ms)
        ),
      }))
    ).toStrictEqual([
      {
        chatId: chat.id,
        surface: "web",
        model,
        effort: null,
        outcome: "answered",
        code: null,
        stopReason: "stop",
        tools: [{ name: "codemode", calls: 1 }],
        retries: 0,
        fallbacks: 0,
        rateLimitWaits: 0,
        compacted: false,
        resumed: false,
        // Both responses, the code step's and the answer's, as the
        // gateway's audit events say.
        used: charged,
        times: [true, true, true, true],
      },
    ]);
    expect(charged.cacheReadTokens).toBe(150);
  });

  it("keeps the record of a turn that settled while core's database refused it, and writes it with the next", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId, says("First."), says("Second."));
    const { ask, chat, stub } = asking;
    const object = chatObjectOf(stub, chat.id);
    let refused = 0;
    const refusing = refusingRecords(() => {
      refused += 1;
    });
    const real = env.DB;
    await setObjectDb(object, refusing);
    try {
      // Its record is what an ask waits for: the turn's end is read instead.
      await stub.send(chat.id, userId, { text: "One?", model });
      await expect(turnEnded(asking)).resolves.toBe("First.");
      await vi.waitFor(() => {
        expect(refused).toBeGreaterThan(0);
      });
    } finally {
      await setObjectDb(object, real);
    }
    await expect(ask("Two?")).resolves.toMatchObject({ outcome: "answered" });

    const turns = await turnRecordsOf(chat.id, 2);
    expect(turns.map(({ outcome: ended }) => ended)).toStrictEqual([
      "answered",
      "answered",
    ]);
  });

  it("erases a chat only once its turns' records are written", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId, says("First."));
    const { chat, stub } = asking;
    const object = chatObjectOf(stub, chat.id);
    let refused = 0;
    const real = env.DB;
    await setObjectDb(
      object,
      refusingRecords(() => {
        refused += 1;
      })
    );
    try {
      // Its record is what an ask waits for: the turn's end is read instead.
      await stub.send(chat.id, userId, { text: "One?", model });
      await expect(turnEnded(asking)).resolves.toBe("First.");
      await vi.waitFor(() => {
        expect(refused).toBeGreaterThan(0);
      });
      await expect(outcome(object.erase())).resolves.toBe(
        "internal.unexpected"
      );
    } finally {
      await setObjectDb(object, real);
    }
    await object.erase();

    const turns = await turnRecordsOf(chat.id, 1);
    expect(turns.map(({ outcome: ended }) => ended)).toStrictEqual([
      "answered",
    ]);
  });

  it("erases a chat whose turn's record can never be written, after a bounded number of tries", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId, says("First."));
    const { chat, stub } = asking;
    const object = chatObjectOf(stub, chat.id);
    const real = env.DB;
    let refused = 0;
    await setObjectDb(
      object,
      refusingRecords(() => {
        refused += 1;
      })
    );
    try {
      await stub.send(chat.id, userId, { text: "One?", model });
      await expect(turnEnded(asking)).resolves.toBe("First.");
      await vi.waitFor(() => {
        expect(refused).toBeGreaterThan(0);
      });
      const erased = async (): Promise<string> => {
        const how = await outcome(object.erase());
        return how === "internal.unexpected" && refused < 32
          ? await erased()
          : how;
      };
      await expect(erased()).resolves.toBe("ok");
    } finally {
      await setObjectDb(object, real);
    }

    expect(refused).toBe(16);
  });

  it("keeps no record of a chat erased while its record's write waited", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const asking = await chatOf(userId, says("First."));
    const { chat, stub } = asking;
    const object = chatObjectOf(stub, chat.id);
    const waiting = Promise.withResolvers<boolean>();
    const held = Promise.withResolvers<boolean>();
    let attempts = 0;
    // The record's first write waits until let go, then fails: the
    // erasure's own is written meanwhile.
    const holding = new Proxy(env.DB, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property);
        if (property === "prepare") {
          return (query: string) => {
            if (!query.startsWith('insert into "chat_turns"')) {
              return target.prepare(query);
            }
            attempts += 1;
            if (attempts > 1) {
              return target.prepare(query);
            }
            waiting.resolve(true);
            // Whatever runs it, bound or not, waits, then fails.
            const waits: D1PreparedStatement = new Proxy(
              target.prepare(query),
              {
                get: (statement, name): unknown => {
                  const own: unknown = Reflect.get(statement, name);
                  if (typeof own !== "function") {
                    return own;
                  }
                  return name === "bind"
                    ? () => waits
                    : async () => {
                        await held.promise;
                        throw new Error("D1 is out of reach");
                      };
                },
              }
            );
            return waits;
          };
        }
        return typeof value === "function"
          ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
          : value;
      },
    });
    const real = env.DB;
    await setObjectDb(object, holding);
    try {
      // Its record is what an ask waits for: the turn's end is read instead.
      await stub.send(chat.id, userId, { text: "One?", model });
      await expect(turnEnded(asking)).resolves.toBe("First.");
      await waiting.promise;
      await object.erase();
    } finally {
      held.resolve(true);
      await setObjectDb(object, real);
    }

    // Read after the write that waited has failed: nothing put back.
    const kept = await runInDurableObject(object, (_instance, state) =>
      [...state.storage.kv.list({ prefix: "turnRecord:" })].map(([key]) => key)
    );
    expect(kept).toStrictEqual([]);
  });

  it("records a failed turn with the gateway's code, its first request but no token", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { ask, chat } = await chatOf(userId, { status: 500 });
    await expect(ask("Anyone there?")).resolves.toMatchObject({
      outcome: "failed",
    });
    const [turn] = await turnRecordsOf(chat.id, 1);
    expect({
      outcome: turn?.outcome,
      code: turn?.code,
      stopReason: turn?.stopReason,
      requested: typeof turn?.firstRequestMs,
      firstTokenMs: turn?.firstTokenMs,
      firstTextMs: turn?.firstTextMs,
      outputTokens: turn?.outputTokens,
      tools: turn?.tools,
    }).toStrictEqual({
      outcome: "failed",
      code: "model.provider_unavailable",
      stopReason: "error",
      requested: "number",
      firstTokenMs: null,
      firstTextMs: null,
      outputTokens: 0,
      tools: {},
    });
  });

  it("records a turn its person stopped mid-answer as cancelled, the answer cut off", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const held = pausedReply(says("A long answer, cut off here."), 6);
    const { ask, chat, provider, stub } = await chatOf(userId, held.reply);
    try {
      const answer = ask("Tell me everything.");
      await vi.waitFor(
        () => {
          expect(provider.requests).toHaveLength(1);
        },
        { timeout: 10_000 }
      );
      await chatObjectOf(stub, chat.id).cancel(userId);
      await expect(answer).resolves.toMatchObject({ outcome: "cancelled" });
    } finally {
      held.release();
    }
    const [turn] = await turnRecordsOf(chat.id, 1);
    expect({
      outcome: turn?.outcome,
      code: turn?.code,
      stopReason: turn?.stopReason,
      requested: typeof turn?.firstRequestMs,
    }).toStrictEqual({
      outcome: "cancelled",
      code: null,
      stopReason: "aborted",
      requested: "number",
    });
  });

  it("counts a rate limit the gateway waited out, and how long", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const { ask, chat } = await chatOf(
      userId,
      { status: 429, headers: { "retry-after": "1" } },
      says("Now I can.")
    );
    await expect(ask("Can you answer?")).resolves.toMatchObject({
      outcome: "answered",
    });
    const [turn] = await turnRecordsOf(chat.id, 1);
    expect({
      rateLimitWaits: turn?.rateLimitWaits,
      waitedASecond: (turn?.rateLimitWaitMs ?? 0) >= 900,
      retries: turn?.retries,
      fallbacks: turn?.fallbacks,
      outcome: turn?.outcome,
    }).toStrictEqual({
      rateLimitWaits: 1,
      waitedASecond: true,
      retries: 0,
      fallbacks: 0,
      outcome: "answered",
    });
  });
});
