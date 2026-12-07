import { agentErrors } from "@grasp-os/shared/agent";
import type { AuditEvent } from "@grasp-os/shared/audit";
import type { WorkspaceId } from "@grasp-os/shared/ids";
import { modelErrors } from "@grasp-os/shared/models";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { isolateArgumentDepth } from "@grasp-os/shared/stores";
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { agentApis } from "../src/agent-apis.ts";
import { callableBy } from "../src/agent-capabilities.ts";
import { chatAgentId } from "../src/agent-scope.ts";
import { endedRunsKept } from "../src/chat-code-runs.ts";
import { codeLimits, tooMuchAtOnce } from "../src/code-mode.ts";
import { chatSession, workspace } from "../src/durable-objects.ts";
import { analysisPurpose } from "../src/turn-recall.ts";
import {
  askIn,
  chatObjectOf,
  codeResults,
  codeStep,
  model,
  conversationIn,
  pausedReply,
  chatOf,
  readApiStep,
  returnedOf,
  returnedText,
  says,
  testRunOpening,
  toolResults,
  transcript,
} from "./agent-chat.ts";
import type { WorkspaceStub } from "./agent-chat.ts";
import { chatsWith, runRecords } from "./agent-code-runs.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { turnRecordsOf } from "./model-usage.ts";
import { signedInWithRole } from "./sign-in.ts";
import { conversationTurn } from "./teams-door.ts";

// A chat's agent, through the Workspace object: the loop, the code it runs
// in isolates of their own, and the model gateway, all real (agent-chat.ts).

const idp = mockIdp();

const { newChat, newChatOn } = chatsWith(idp);

/** The agent's model.call events for `userId`, once `count` have arrived. */
const modelCallsBy = async (
  userId: string,
  count: number
): Promise<AuditEvent[]> => {
  const mine = async () => {
    const events = await allEvents();
    // Never the recall's analysis of a question, a call of its own.
    return events.filter(
      ({ action, actor, detail }) =>
        action === "model.call" &&
        actor.type === "agent" &&
        actor.onBehalfOf === userId &&
        detail.purpose !== analysisPurpose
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

const codeOf = async (call: Promise<unknown>) => {
  try {
    await call;
  } catch (error) {
    return (
      agentErrors.codeOf(error) ??
      modelErrors.codeOf(error) ??
      permissionErrors.codeOf(error) ??
      "failed"
    );
  }
  return "answered";
};

/** What each of `chatId`'s first `count` turns' records says it read from the cache. */
const cacheOfTurns = async (chatId: string, count: number) => {
  const turns = await turnRecordsOf(chatId, count);
  return turns.map(({ inputTokens, cacheReadTokens, cacheWriteTokens }) => ({
    inputTokens,
    cacheReadTokens,
    cacheWriteTokens,
  }));
};

/**
 * Restarts the workspace's object where it is, as a deploy does: a stub to
 * reach it by from then on, as the one it was restarted through is broken.
 */
const restart = async (id: WorkspaceId): Promise<WorkspaceStub> => {
  await runInDurableObject(workspace(env, id), (_instance, state) => {
    state.abort("Restarted by the test");
  }).catch(() => {
    // Aborting fails the call that aborted: that is the restart.
  });
  return workspace(env, id);
};

/** Orders text alphabetically. */
const byText = (a: string, b: string): number => a.localeCompare(b, "en");

describe("chat agent", () => {
  it("hands over each API's declarations whole, every one its code calls, cut nowhere", async () => {
    const { userId } = await signedInWithRole(idp, "builder");
    const { stub, chat, ask } = await chatOf(
      userId,
      ...agentApis.map(({ name }) => readApiStep(name)),
      says("Read.")
    );

    await ask("Read every API.");

    const results = await toolResults(stub, chat.id);
    const read = results.filter(({ tool }) => tool === "readApi");
    expect(
      read.map(({ isError, text }, at) => ({
        isError,
        whole: text.endsWith("\n}"),
        declared: (agentApis[at]?.capabilities ?? [])
          .filter((each) => callableBy(each, "code"))
          .every(({ name }) => text.includes(`  ${name}(args: `)),
      }))
    ).toStrictEqual(
      agentApis.map(() => ({ isError: false, whole: true, declared: true }))
    );
  });

  it("reads as many APIs as one result holds whole when asked for every one at once, and names the rest to read next", async () => {
    const { userId } = await signedInWithRole(idp, "builder");
    const names = agentApis.map(({ name }) => name);
    const { stub, chat, ask } = await chatOf(
      userId,
      readApiStep(...names),
      says("Read.")
    );

    await ask("Read every API at once.");

    const results = await toolResults(stub, chat.id);
    const read = results.find(({ tool }) => tool === "readApi");
    const text = read?.text ?? "";
    const note =
      /\n\n\/\/ More than one result holds: read (?<left>.+) with readApi next\.$/u.exec(
        text
      );
    const left = note?.groups?.left?.split(", ") ?? [];
    const declared = names.filter((name) => !left.includes(name));
    expect({
      isError: read?.isError,
      some: declared.length > 0 && left.length > 0,
      inOrder: [...declared, ...left],
      whole: declared.every((name) =>
        (agentApis.find((api) => api.name === name)?.capabilities ?? [])
          .filter((each) => callableBy(each, "code"))
          .every((each) => text.includes(`  ${each.name}(args: `))
      ),
    }).toStrictEqual({
      isError: false,
      some: true,
      inOrder: names,
      whole: true,
    });
  });

  it("sends a capability its input as JSON text: refuses a value JSON can't write, and one past its bound, before anything runs", async () => {
    const { stub, chat, personId, ask } = await newChat(
      codeStep(
        `export default async (self, env) => {
          const tried = async (input) => { try { await env.chatInfo(input); return "answered"; } catch (error) { return error.message; } };
          const cycle = {}; cycle.self = cycle;
          return [await tried({ count: 1n }), await tried(cycle), await tried(() => 1), await tried({ pad: "x".repeat(${codeLimits.inputChars}) })];
        };`
      ),
      says("Refused.")
    );

    await ask("Send them.");

    const [result] = await codeResults(stub, chat.id);
    const notJson =
      "env.chatInfo takes JSON data: text, numbers, true or false, null, lists and objects, none of them holding itself.";
    expect(result).toStrictEqual({
      isError: false,
      text: returnedText([
        notJson,
        notJson,
        notJson,
        `env.chatInfo's input is more than ${codeLimits.inputChars} characters of JSON: send less at once.`,
      ]),
    });
    // None of them reached core: no call of it was recorded.
    const events = await allEvents();
    expect(
      events.filter(
        ({ action, actor, detail }) =>
          action === "agent.call" &&
          actor.type === "agent" &&
          actor.onBehalfOf === personId &&
          detail.method === "chatInfo"
      )
    ).toStrictEqual([]);
  });

  it("reads holes and undefined as JSON does, and records a call its schema refuses, or whose input nests too deep, under the capability's name", async () => {
    const { stub, chat, personId, ask } = await newChat(
      codeStep(
        `export default async (self, env) => {
          const tried = async (call) => { try { await call(); return "answered"; } catch (error) { return error.message; } };
          return [
            await tried(() => env.chatInfo({ unused: undefined })),
            await tried(() => env.connectionsSearch({ queries: ["mail", , "lunch"] })),
            await tried(() => { let deep = []; for (let at = 0; at < 40; at += 1) deep = [deep]; return env.connectionsList({ deep }); }),
          ];
        };`
      ),
      says("Refused.")
    );

    await ask("Send them.");

    const [result] = await codeResults(stub, chat.id);
    expect(result).toStrictEqual({
      isError: false,
      text: returnedText([
        // A property set to undefined is left out, as JSON writes it.
        "answered",
        // A hole is null, as JSON writes it: no text, so refused.
        "connectionsSearch refused its input:\n- /queries/1: expected string, got null",
        // Read from its text before it is parsed: never made.
        `connectionsList refused its input:\n- the input: its lists and objects nest more than ${isolateArgumentDepth} deep`,
      ]),
    });
    await vi.waitFor(
      async () => {
        const events = await allEvents();
        const refused = events.filter(
          ({ action, actor, detail }) =>
            action === "agent.call" &&
            actor.type === "agent" &&
            actor.onBehalfOf === personId &&
            (detail.method === "connectionsSearch" ||
              detail.method === "connectionsList")
        );
        expect(
          refused.map(({ detail }) => [
            detail.method,
            detail.outcome,
            detail.reason,
          ])
        ).toStrictEqual([
          ["connectionsSearch", "refused", "agent.input_invalid"],
          ["connectionsList", "refused", "agent.input_invalid"],
        ]);
      },
      { timeout: 10_000, interval: 50 }
    );
  });

  it("refuses calls past the input a run may hold at once, before reading them, and answers on afterwards", async () => {
    // Each about 1.2 million characters of JSON, 26 MB once parsed: 95 at
    // once took the host down before.
    const { stub, chat, personId, ask } = await newChat(
      codeStep(
        `export default async (self, env) => {
          const big = { a: Array(399_000).fill({}) };
          return await Promise.all(Array.from({ length: 95 }, async () => { try { await env.chatInfo(big); return "answered"; } catch (error) { return error.message; } }));
        };`
      ),
      says("Refused."),
      codeStep(
        "export default async (self, env) => (await env.chatInfo()).personId;"
      ),
      says("Still here.")
    );

    await ask("Send them all at once.");
    await ask("Who am I?");

    const [many, after] = await codeResults(stub, chat.id);
    const ended = z.array(z.string()).parse(returnedOf(many?.text));
    const atOnce = ended.filter((message) => message === tooMuchAtOnce);
    const schema = ended.filter((message) =>
      message.startsWith("chatInfo refused its input:")
    );
    // Those the bridge let in were read, and their schema's refusal
    // recorded: none refused at once was.
    await vi.waitFor(
      async () => {
        const events = await allEvents();
        const audited = events.filter(
          ({ action, actor, detail }) =>
            action === "agent.call" &&
            actor.type === "agent" &&
            actor.onBehalfOf === personId &&
            detail.method === "chatInfo" &&
            detail.reason === "agent.input_invalid"
        );
        expect(audited).toHaveLength(schema.length);
      },
      { timeout: 10_000, interval: 50 }
    );
    expect({
      // Each one either: refused at once, or let in, read and refused by
      // its schema, which records it.
      ended: atOnce.length + schema.length,
      atOnce: atOnce.length > 0,
      after,
    }).toStrictEqual({
      ended: 95,
      atOnce: true,
      after: { isError: false, text: returnedText(personId) },
    });
  });

  it("answers a question with a code step against the chat's API, its declaration read first", async () => {
    const { stub, chat, personId, provider, ask } = await newChat(
      readApiStep("chat"),
      codeStep(
        "export default async (self, env) => (await env.chatInfo()).personId;"
      ),
      says("You are the person this chat belongs to.")
    );

    const reply = await ask("Who am I?");

    expect(reply).toStrictEqual({
      outcome: "answered",
      answer: "You are the person this chat belongs to.",
      // It read nothing: nothing to label it with.
      provenance: { sources: [] },
    });
    // The code ran with the API core gave it, which knows whom it acts for.
    await expect(codeResults(stub, chat.id)).resolves.toStrictEqual([
      { isError: false, text: returnedText(personId) },
    ]);
    // The model saw the API listed, read its declaration, then the step's
    // result.
    const [first, second, third] = provider.requests.map(({ body }) =>
      JSON.stringify(body)
    );
    const info = "chatInfo(args: {}): Promise<{";
    expect({
      listed: first?.includes("- chat: "),
      declaredUpFront: first?.includes(info),
      declaredOnRead: second?.includes(info),
      result: third?.includes(personId),
    }).toStrictEqual({
      listed: true,
      declaredUpFront: false,
      declaredOnRead: true,
      result: true,
    });
    const messages = await transcript(stub, chat.id);
    expect(messages.map(({ role }) => role)).toStrictEqual([
      "user",
      // The recall before the question: its call and its result.
      "assistant",
      "toolResult",
      "assistant",
      "toolResult",
      "assistant",
      "toolResult",
      "assistant",
    ]);
  });

  it("hands a thinking model its own reasoning back on each later request, at the effort asked, after a restart too", async () => {
    // Anthropic's thinking models refuse a request whose earlier assistant
    // messages lack the signed thinking they gave with them.
    const planned = "Work out six times seven in code.";
    const read = "The code returned 42.";
    const { stub, chat, provider } = await newChat(
      {
        ...codeStep("export default async () => 6 * 7;"),
        thinking: { text: planned, tokens: 20 },
      },
      { ...says("42."), thinking: { text: read, tokens: 10 } }
    );
    await askIn(stub, chat.id, {
      text: "What is six times seven?",
      model,
      effort: "max",
    });
    await evictDurableObject(stub);
    const later = await fakeProvider(says("What six times seven is."));
    await askIn(stub, chat.id, { text: "What did I ask?", model });

    // What each request sent, in Anthropic's wire format.
    const requestSchema = z.object({
      thinking: z.looseObject({ type: z.string(), budget_tokens: z.number() }),
      messages: z.array(
        z.looseObject({
          role: z.string(),
          content: z.union([
            z.string(),
            z.array(
              z.looseObject({
                type: z.string(),
                thinking: z.string().optional(),
                signature: z.string().optional(),
              })
            ),
          ]),
        })
      ),
    });
    expect(
      [...provider.requests, ...later.requests].map(({ body }) => {
        const sent = requestSchema.parse(body);
        return {
          thinking: sent.thinking.type,
          budget: sent.thinking.budget_tokens,
          reasoning: sent.messages
            .filter(({ role }) => role === "assistant")
            .flatMap(({ content }) =>
              typeof content === "string"
                ? []
                : content.flatMap((block) =>
                    block.type === "thinking"
                      ? [{ thinking: block.thinking, signed: block.signature }]
                      : []
                  )
            ),
        };
      })
    ).toStrictEqual([
      { thinking: "enabled", budget: 16_384, reasoning: [] },
      {
        thinking: "enabled",
        budget: 16_384,
        reasoning: [{ thinking: planned, signed: "signed" }],
      },
      // A question that names no effort: medium, a smaller budget.
      {
        thinking: "enabled",
        budget: 8192,
        reasoning: [
          { thinking: planned, signed: "signed" },
          { thinking: read, signed: "signed" },
        ],
      },
    ]);
  });

  it("audits every model request as the workspace's agent, acting for the chat's person, in the chat", async () => {
    const { agent, chat, personId, ask } = await newChat(
      codeStep("export default async () => 1 + 1;"),
      says("Two.")
    );

    await ask("What is 1 + 1?");

    const events = await modelCallsBy(personId, 2);
    expect(events.map(({ actor }) => actor)).toStrictEqual([
      { type: "agent", agentId: agent.agentId, onBehalfOf: personId },
      { type: "agent", agentId: agent.agentId, onBehalfOf: personId },
    ]);
    expect(events.map(({ detail }) => detail)).toStrictEqual([
      expect.objectContaining({
        purpose: "chat.turn",
        outcome: "answered",
        chat: chat.id,
      }),
      expect.objectContaining({
        purpose: "chat.turn",
        outcome: "answered",
        chat: chat.id,
      }),
    ]);
    // Metadata only: never the question or the code.
    expect(JSON.stringify(events)).not.toContain("1 + 1");
  });

  it("names the chat platform a chat came through in the audit of its turns", async () => {
    const { userId } = await signedInWithRole(idp, "user");
    const agentId = chatAgentId;
    await fakeProvider(says("Hello."));

    await conversationTurn(userId, "Hi.");

    const [event] = await modelCallsBy(userId, 1);
    expect(event?.actor).toStrictEqual({
      type: "agent",
      agentId,
      onBehalfOf: userId,
      via: "teams",
    });
  });

  it("hands what the code throws back to the model, which goes on", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        'export default async () => { console.log("Looking."); throw new Error("No such invoice"); };'
      ),
      says("I couldn't find that invoice.")
    );

    const reply = await ask("Find invoice 42.");

    expect(reply.answer).toBe("I couldn't find that invoice.");
    const [result] = await codeResults(stub, chat.id);
    expect(result).toMatchObject({ isError: true });
    expect(result?.text).toMatch(/Looking\.[\s\S]*Error: No such invoice/u);
  });

  it("stops the turn when the person leaves during it", async () => {
    // The model is still answering, with code to run, when they leave.
    const { reply, release } = pausedReply(
      { ...codeStep("export default async () => 'done';"), text: "Running." },
      1
    );
    const { personId, provider, ask } = await newChat(
      reply,
      says("Never asked.")
    );

    const turn = codeOf(ask("Wait."));
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 10_000 }
    );
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(personId)
      .run();
    release();

    await expect(turn).resolves.toBe("permission.person_inactive");
    // No request for them after they left.
    expect(provider.requests).toHaveLength(1);
  });
});

describe("chat agent turns", () => {
  it("can be cancelled while its code runs", async () => {
    const { stub, chat, personId, provider, ask } = await newChat(
      codeStep(
        "export default async () => { await scheduler.wait(10_000); return 'late'; };"
      )
    );

    const reply = ask("Wait a minute.");
    await vi.waitFor(
      async () => {
        expect(provider.requests).toHaveLength(1);
        // The step has started once its call is kept, after the question
        // and the recall before it (its call and result).
        await expect(transcript(stub, chat.id)).resolves.toHaveLength(4);
      },
      { timeout: 10_000 }
    );
    await chatObjectOf(stub, chat.id).cancel(personId);

    await expect(reply).resolves.toMatchObject({ outcome: "cancelled" });
    // pi ends the aborted call with its own result; the run's record says
    // how the run itself ended.
    await expect(codeResults(stub, chat.id)).resolves.toStrictEqual([
      { isError: true, text: "Tool executeCode was aborted" },
    ]);
    await vi.waitFor(async () => {
      await expect(
        // The code step's run, never the recall's before the question.
        runRecords(stub, chat.id).then((records) =>
          records.map(({ status }) => status)
        )
      ).resolves.toStrictEqual(["cancelled"]);
    });
    // No request after the cancelled step.
    expect(provider.requests).toHaveLength(1);
  });

  it("can be cancelled while the model answers", async () => {
    const { stub, chat, personId, provider, ask } = await newChat({
      hang: true,
    });

    const reply = ask("Take your time.");
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 10_000 }
    );
    await expect(
      chatObjectOf(stub, chat.id).cancel(personId)
    ).resolves.toBeTruthy();

    await expect(reply).resolves.toMatchObject({ outcome: "cancelled" });
    const [event] = await modelCallsBy(personId, 1);
    expect(event?.detail).toMatchObject({ outcome: "cancelled" });
  });

  it("refuses a model the organization didn't choose, before anything is kept", async () => {
    const { stub, chat } = await newChat();

    await expect(
      codeOf(askIn(stub, chat.id, { text: "Hi.", model: "openai/gpt-5.4" }))
    ).resolves.toBe("model.not_allowed");
    await expect(transcript(stub, chat.id)).resolves.toStrictEqual([]);
  });

  it("keys a chat's requests to its prompt cache, and records what each request and turn read from it", async () => {
    const openai = "openai/gpt-5.4";
    const { stub, chat, personId, provider } = await newChatOn(
      [model, openai],
      { ...says("Hi."), cache: { read: 900, write: 100 } },
      says("Hi again."),
      says("Hi once more.")
    );
    await askIn(stub, chat.id, { text: "Hi.", model });
    await askIn(stub, chat.id, { text: "Hi again.", model: openai });
    await askIn(stub, chat.id, { text: "Hi once more.", model: openai });

    // OpenAI's responses carry the chat's conversation as their cache key,
    // the same on every turn (pi's session). (Anthropic's cache markers are
    // pi's default either way; its session headers stop at connect.)
    const responses = provider.requests.at(-2);
    const [key, next] = provider.requests
      .slice(-2)
      .map(
        ({ body }) =>
          z.looseObject({ prompt_cache_key: z.string() }).parse(body)
            .prompt_cache_key
      );
    expect({
      responses:
        responses && new URL(responses.url).pathname.endsWith("/responses"),
      stable: key === next,
      keyed: (key ?? "").length > 0,
    }).toStrictEqual({ responses: true, stable: true, keyed: true });
    const calls = await modelCallsBy(personId, 3);
    expect(
      calls.map(({ model: used, detail }) => ({
        inputTokens: used?.inputTokens,
        cacheReadTokens: detail.cacheReadTokens,
        cacheWriteTokens: detail.cacheWriteTokens,
      }))
    ).toStrictEqual([
      // The cache's tokens are among the prompt's.
      { inputTokens: 1200, cacheReadTokens: 900, cacheWriteTokens: 100 },
      { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
    ]);

    // A turn cancelled before the provider counted anything used nothing.
    const cancelled = await newChat({ hang: true });
    const reply = cancelled.ask("Take your time.");
    await vi.waitFor(
      () => {
        expect(cancelled.provider.requests).toHaveLength(1);
      },
      { timeout: 10_000 }
    );
    await chatObjectOf(cancelled.stub, cancelled.chat.id).cancel(
      cancelled.personId
    );
    await expect(reply).resolves.toMatchObject({ outcome: "cancelled" });
    expect({
      cached: await cacheOfTurns(chat.id, 3),
      cancelled: await cacheOfTurns(cancelled.chat.id, 1),
    }).toStrictEqual({
      cached: [
        { inputTokens: 1200, cacheReadTokens: 900, cacheWriteTokens: 100 },
        { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
        { inputTokens: 200, cacheReadTokens: 0, cacheWriteTokens: 0 },
      ],
      cancelled: [{ inputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 }],
    });
  });

  it("stops acting for a person who has left", async () => {
    const { personId, provider, ask } = await newChat(says("Hi."));
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(personId)
      .run();

    await expect(codeOf(ask("Hi."))).resolves.toBe(
      "permission.person_inactive"
    );
    expect(provider.requests).toStrictEqual([]);
  });

  it.each([
    ["a chat that doesn't exist", "missing", "Hi.", "agent.chat_not_found"],
    ["an empty question", undefined, "   ", "agent.invalid_question"],
  ])("refuses %s", async (_, chatId, text, code) => {
    const { stub, chat } = await newChat();

    await expect(
      codeOf(askIn(stub, chatId ?? chat.id, { text, model }))
    ).resolves.toBe(code);
  });
});

describe("chat agent after a restart", () => {
  it("stops the turn when its person leaves during it and a restart of its chat's object cuts it short, and says why", async () => {
    const { reply, release } = pausedReply(
      { ...codeStep("export default async () => 'done';"), text: "Running." },
      1
    );
    const { id, chat, personId, provider, ask } = await newChat(
      reply,
      says("Never asked.")
    );

    const turn = codeOf(ask("Wait."));
    await vi.waitFor(
      () => {
        expect(provider.requests).toHaveLength(1);
      },
      { timeout: 10_000 }
    );
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(personId)
      .run();
    // The turn is set up again as the object wakes, for a person who left.
    await runInDurableObject(
      chatSession(env, { workspaceId: id, chatId: chat.id }),
      (_, state) => {
        state.abort("Restarted by the test");
      }
    ).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });

    await expect(turn).resolves.toBe("permission.person_inactive");
    release();
    expect(provider.requests).toHaveLength(1);
  });

  it("continues the conversation with everything before it", async () => {
    const { stub, chat, ask } = await newChat(
      codeStep(
        "export default async (self, env) => (await env.chatInfo()).chatId;"
      ),
      says("This chat's ID is known.")
    );
    await ask("Which chat is this?");

    await evictDurableObject(stub);
    const provider = await fakeProvider(says("You asked which chat this is."));
    const reply = await ask("What did I ask before?");

    expect(reply.answer).toBe("You asked which chat this is.");
    const sent = JSON.stringify(provider.requests[0]?.body);
    for (const earlier of [
      "Which chat is this?",
      "env.chatInfo()",
      chat.id,
      "This chat's ID is known.",
      "What did I ask before?",
    ]) {
      expect(sent).toContain(earlier);
    }
  });

  it("goes on from a turn a restart of its ChatSession cut short, the chat shown running throughout", async () => {
    // The answer after the restart pauses, so the turn is still under way
    // when the chat is read.
    const answer = pausedReply(says("42."), 1);
    const { id, stub, chat, personId, ask } = await newChat(
      codeStep(
        "export default async () => { await scheduler.wait(2_000); return 6 * 7; };"
      ),
      answer.reply
    );
    // The question's call breaks with the restarts: the turn goes on.
    const reply = ask("What is 6 * 7?")
      .then(() => "settled")
      .catch(() => "settled");
    // The question, the recall before it (its call and result), and the
    // code step's call.
    await vi.waitFor(
      async () => {
        await expect(transcript(stub, chat.id)).resolves.toHaveLength(4);
      },
      { timeout: 10_000 }
    );
    // The chat's object restarts mid-step, as a crash would cut it short.
    const session = chatSession(env, { workspaceId: id, chatId: chat.id });
    await runInDurableObject(session, (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    // The Workspace restarts too: the chat still shows its turn running,
    // as the ChatSession says.
    const woken = await restart(id);
    const { running } = await woken.chatSummary(chat.id, personId);
    // Its heartbeat alarm picks the turn up again, if it hasn't yet.
    await runDurableObjectAlarm(
      chatSession(env, { workspaceId: id, chatId: chat.id })
    );
    answer.release();
    await vi.waitFor(
      async () => {
        await expect(transcript(woken, chat.id)).resolves.toHaveLength(6);
      },
      { timeout: 15_000 }
    );
    const results = await codeResults(woken, chat.id);
    const messages = await transcript(woken, chat.id);
    expect({
      running,
      answered: messages.at(-1)?.role,
      results: results.length,
      settled: await reply,
    }).toStrictEqual({
      running: true,
      answered: "assistant",
      results: 1,
      settled: "settled",
    });
    await vi.waitFor(async () => {
      await expect(woken.chatSummary(chat.id, personId)).resolves.toMatchObject(
        {
          running: false,
        }
      );
    });
  });

  it("goes on from a turn a restart of both objects cut short once a note is the first call to reach its ChatSession, the note told though that call is reset too", async () => {
    const answer = pausedReply(says("42."), 1);
    const { id, stub, chat, personId, provider } = await newChat(
      codeStep(
        "export default async () => { await scheduler.wait(2_000); return 6 * 7; };"
      ),
      answer.reply
    );
    // Sent as the page sends it, and nothing asks after it: the turn goes
    // on through the restarts by itself.
    await stub.send(chat.id, personId, { text: "What is 6 * 7?", model });
    // The question, the recall before it (its call and result), and the
    // code step's call.
    await vi.waitFor(
      async () => {
        await expect(transcript(stub, chat.id)).resolves.toHaveLength(4);
      },
      { timeout: 10_000 }
    );
    // The Workspace first, so nothing asks for the turn again, then the
    // chat's object, mid-step.
    const woken = await restart(id);
    await runInDurableObject(
      chatSession(env, { workspaceId: id, chatId: chat.id }),
      (_, state) => {
        state.abort("Restarted by the test");
      }
    ).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    // The chat's object resets under the note's own call too, as one that
    // opens cold under load can: the note is made again, and told.
    await runInDurableObject(
      chatSession(env, { workspaceId: id, chatId: chat.id }),
      (instance, state) => {
        // On the class, as a call reaches its methods there, and only once:
        // the object that starts again has the method as it is.
        const methods = Reflect.getPrototypeOf(instance) ?? instance;
        const note: unknown = Reflect.get(methods, "note");
        // Back as it was however the test ends: the class is the isolate's.
        onTestFinished(() => {
          Reflect.set(methods, "note", note);
        });
        Reflect.set(methods, "note", async () => {
          Reflect.set(methods, "note", note);
          state.abort("Reset under the note by the test");
          await Promise.resolve();
        });
      }
    );
    // A connection decided meanwhile: its note wakes the chat's object.
    await woken.connectionDecided(chat.id, personId, {
      binding: "MAIL",
      decision: "denied",
    });
    answer.release();
    const messages = await vi.waitFor(
      async () => {
        const kept = await transcript(woken, chat.id);
        expect(kept).toHaveLength(6);
        return kept;
      },
      { timeout: 15_000 }
    );
    expect(messages.at(-1)).toMatchObject({
      role: "assistant",
      content: [{ type: "text", text: "42." }],
    });
    expect(
      provider.requests.some(({ body }) =>
        JSON.stringify(body).includes(
          'The connection you asked for as \\"MAIL\\" was denied'
        )
      )
    ).toBeTruthy();
  });
});

describe("chat agent code run retention", () => {
  it("keeps no more closed leases than it may, however many runs end", async () => {
    const { stub, chat, personId } = await newChat();
    const object = chatObjectOf(stub, chat.id);
    // Just past the most it keeps: the oldest two forgotten.
    const forgotten = 2;

    // Leases opened and closed as runs do, one after the other, in the
    // chat's own object: no call of each from outside it.
    const ids = await runInDurableObject(object, async (instance) => {
      const conversation = conversationIn(instance);
      const opened: string[] = [];
      for (let run = 0; run < endedRunsKept + forgotten; run += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one run after the other
        const id = await conversation.openCodeRun(
          personId,
          crypto.randomUUID(),
          testRunOpening
        );
        // oxlint-disable-next-line no-await-in-loop -- one run after the other
        await conversation.endTurnRun(personId, id, "completed");
        opened.push(id);
      }
      return opened;
    });
    // A late call of the oldest forgotten and kept, and the newest: a
    // closed lease kept answers its first as its own (`first`); one
    // forgotten answers as ended, unlogged.
    const lateAt = async (at: number) =>
      await object.callFromCodeRun(personId, ids.at(at) ?? "");

    expect({
      oldest: await lateAt(0),
      lastForgotten: await lateAt(forgotten - 1),
      oldestKept: await lateAt(forgotten),
      newest: await lateAt(-1),
    }).toStrictEqual({
      oldest: { call: "ended", first: false },
      lastForgotten: { call: "ended", first: false },
      oldestKept: { call: "ended", first: true },
      newest: { call: "ended", first: true },
    });
  });

  it("keeps no open lease after many runs, whether they complete, throw or fail to load", async () => {
    const kinds = [
      "export default async (self, env) => { console.log((await env.chatInfo()).chatId); return 1; };",
      "export default async (self, env) => { await env.chatInfo(); throw new Error('nope'); };",
      "export default async () => {",
    ];
    const turns = 4;
    const replies = Array.from({ length: turns }, (_, turn) => [
      codeStep(kinds[0] ?? "", 5),
      codeStep(kinds[1 + (turn % 2)] ?? "", 5),
      says("Done."),
    ]).flat();
    const { stub, chat, ask } = await newChat(...replies);

    for (let turn = 0; turn < turns; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn at a time per chat
      await ask("Run them.");
    }

    const records = await runRecords(stub, chat.id);
    // No run left open, each turn's recall before the question among them:
    // each answers a late call as ended. What the runtime holds for them
    // can't be read.
    const object = chatObjectOf(stub, chat.id);
    const held = await runInDurableObject(object, (_instance, state) => ({
      runs: state.storage.sql
        .exec<{ id: string }>("SELECT id FROM code_runs")
        .toArray()
        .map(({ id }) => id),
    }));
    const late = [];
    for (const id of held.runs) {
      // oxlint-disable-next-line no-await-in-loop -- one run after the other
      late.push(await object.admitFromCodeRun(chat.personId, id));
    }
    expect({
      runs: held.runs.length,
      open: late.filter(({ call }) => call === "open").length,
    }).toStrictEqual({ runs: turns * 11, open: 0 });
    expect(
      records.map(({ status }) => String(status)).toSorted(byText)
    ).toStrictEqual(
      [
        ...Array.from({ length: 20 }, () => "completed"),
        ...Array.from({ length: 10 }, () => "load_failed"),
        ...Array.from({ length: 10 }, () => "threw"),
      ].toSorted(byText)
    );
  });
});
