import type { ChatMessage, ChatPartial } from "@grasp-os/shared/chat";
import type { ChatToolCall } from "@grasp-os/shared/chat-tools";
import { describe, expect, it } from "vite-plus/test";

import {
  actionName,
  answerParts,
  groupActivity,
  helloApart,
  visibleTool,
} from "./answer-parts.ts";
import type { AnswerStep, AnswerWork } from "./answer-parts.ts";

const at = "2026-10-27T09:00:00.000Z";
const tool = (toolName: string, callId = toolName): ChatToolCall => ({
  tool: toolName,
  callId,
  codeBefore: 0,
  input: {},
});
const reply = (
  text: string,
  ...tools: ChatToolCall[]
): Extract<ChatMessage, { role: "assistant" }> => ({
  id: 1,
  role: "assistant",
  text,
  code: [],
  tools,
  end: "done",
  at,
});
const note = {
  ...reply("Checking."),
  code: [{ callId: "run", description: "", code: "" }],
};
const final = reply("Found it.");
const results = new Map<string, Extract<ChatMessage, { role: "result" }>>();

describe("a turn's narration", () => {
  it("interleaves live words with their calls and copies only the last answer", () => {
    const partial: ChatPartial = {
      text: final.text,
      reasoning: "",
      tools: [],
      code: [],
    };
    const live = answerParts(
      [note, reply("Next.", tool("readFile")), partial],
      true,
      [],
      results
    );
    expect(live).toStrictEqual({
      notes: new Set([0, 1]),
      body: "Found it.",
      copyText: "Found it.",
    });
    expect(
      answerParts(
        [note, reply("Next.", tool("readFile")), final],
        false,
        [],
        results
      )
    ).toStrictEqual(live);
  });

  it.each(["failed", "cancelled"] as const)(
    "keeps the last words after a %s reply with no text",
    (end) => {
      const turn = [
        note,
        reply("Last note.", tool("readFile")),
        { ...reply("  "), end },
      ];
      expect(answerParts(turn, false, [], results)).toStrictEqual({
        notes: new Set([0]),
        body: "Last note.",
        copyText: "Last note.",
      });
    }
  );

  it("keeps a held change's explanation even after a decision and reload", () => {
    expect(
      answerParts(
        [note, final],
        false,
        [{ callId: "run", outcome: "pending" }],
        results
      )
    ).toStrictEqual({
      notes: new Set(),
      body: "Checking.\n\nFound it.",
      copyText: "Checking.\n\nFound it.",
    });
    expect(
      answerParts(
        [note, final],
        true,
        [{ callId: "run", outcome: "pending" }],
        results
      )
    ).toStrictEqual({
      notes: new Set(),
      body: "Checking.\n\nFound it.",
      copyText: "Checking.\n\nFound it.",
    });
  });

  it("leaves the explanation of an inline plan outside the folded work", () => {
    const plan = {
      ...reply("Ready to build.", tool("proposePlan")),
      planned: { callId: "proposePlan", parts: [], who: "Everyone" },
    };
    expect(answerParts([plan, final], false, [], results).body).toBe(
      "Ready to build.\n\nFound it."
    );
  });

  it("keeps plain replies and memory confirmations, folding mixed work", () => {
    const parts = answerParts(
      [
        reply("Hello."),
        { ...reply("Saved.", tool("remember")), calls: true },
        reply("Checking.", tool("remember"), tool("readFile")),
        final,
      ],
      false,
      [],
      results
    );
    expect(parts.body).toBe("Hello.\n\nSaved.\n\nFound it.");
    expect(parts.notes).toStrictEqual(new Set([2]));
  });

  it("folds progress lines written beside showSteps or writeDocument, while keeping card and other tool text", () => {
    const showingSteps = {
      ...reply("Comparing the three offers."),
      calls: true as const,
      taskCall: true as const,
    };
    const showingWithRemember = {
      ...reply("Noting that and comparing.", tool("remember")),
      calls: true as const,
      taskCall: true as const,
    };
    const streamingSteps: ChatPartial = {
      text: "Starting the comparison.",
      reasoning: "",
      tools: [],
      code: [],
      taskCall: true,
    };
    const thinkingOnly = {
      ...reply("Here is what I see so far."),
      calls: true as const,
    };
    const writingDoc = {
      ...reply("Writing up the comparison."),
      calls: true as const,
      taskCall: true as const,
      documents: [
        { callId: "doc-1", title: "Comparison", markdown: "C is cheapest." },
      ],
    };
    const asking = {
      ...reply("Which matters more?"),
      calls: true as const,
      taskCall: true as const,
      asked: {
        callId: "ask-1",
        questions: [
          {
            kind: "choice" as const,
            question: "Which?",
            options: [{ label: "Price" }, { label: "Speed" }],
          },
        ],
      },
    };
    expect(answerParts([streamingSteps], true, [], results)).toStrictEqual({
      notes: new Set([0]),
      body: "",
      copyText: "",
    });
    expect(
      answerParts(
        [showingSteps, showingWithRemember, thinkingOnly, writingDoc, final],
        false,
        [],
        results
      )
    ).toStrictEqual({
      notes: new Set([0, 1, 3]),
      body: "Here is what I see so far.\n\nFound it.",
      copyText: "Here is what I see so far.\n\nFound it.",
    });
    expect(
      answerParts([showingSteps, asking, final], false, [], results)
    ).toStrictEqual({
      notes: new Set([0]),
      body: "Which matters more?\n\nFound it.",
      copyText: "Which matters more?\n\nFound it.",
    });
  });

  it("preserves paragraph breaks around tool calls without gluing visible replies", () => {
    const parts = answerParts(
      [reply("First."), reply("Second.\n\nThird.")],
      false,
      [],
      results
    );
    expect(parts.body).toBe("First.\n\nSecond.\n\nThird.");
    expect(parts.copyText).toBe("First.\n\nSecond.\n\nThird.");
  });

  it("keeps the latest live words before their step and promotes them if the turn ends there", () => {
    const live = answerParts([note], true, [], results);
    expect(live.notes.has(0)).toBeTruthy();
    expect(live.body).toBe("");
    expect(live.copyText).toBe("");
    expect(answerParts([note], false, [], results).body).toBe("Checking.");
  });
});

describe("pre-turn recall", () => {
  const recall = tool("searchBrain", "recall_1");

  it("hides automatic pre-turn recall even when it has hits, while keeping explicit searches visible", () => {
    expect(visibleTool(recall)).toBeFalsy();
    expect(
      visibleTool({ ...recall, input: { query: "tell me about notion" } })
    ).toBeFalsy();
    expect(visibleTool(tool("searchBrain"))).toBeTruthy();
    expect(
      visibleTool({
        ...recall,
        input: { question: "what is our Notion setup?" },
      })
    ).toBeTruthy();
  });
});

const call = (id: string, connection: string, action: string): AnswerStep => ({
  id,
  connection,
  action,
  label: `Used ${connection}`,
  active: "Running",
  from: "tool",
  status: "done",
  kind: "connect",
  calls: [],
  result: undefined,
});
const script = (id: string, ...calls: AnswerStep[]): AnswerWork => ({
  kind: "step",
  step: {
    id,
    label: "Ran",
    active: "Running",
    from: "code",
    status: "done",
    kind: "code",
    calls,
    result: undefined,
  },
});

describe("connector activity", () => {
  it("groups actions across scripts by connection until the next progress note", () => {
    const first = Array.from({ length: 45 }, (_, index) =>
      call(String(index), "a", "Read")
    );
    const work = [
      script("one", ...first, call("45", "b", "Read")),
      script("two", call("46", "a", "Read"), call("47", "a", "Find")),
      { kind: "note" as const, text: "Now checking." },
      script("three", call("48", "a", "Read")),
    ];
    const expected = [
      {
        step: {
          connection: "a",
          count: 47,
          calls: [
            { label: "Read", count: 46 },
            { label: "Find", count: 1 },
          ],
        },
      },
      { step: { connection: "b", count: 1 } },
      { kind: "note", text: "Now checking." },
      { step: { connection: "a", count: 1 } },
    ];
    expect(groupActivity(work)).toMatchObject(expected);
    expect(groupActivity(structuredClone(work))).toMatchObject(expected);
  });

  it("preserves completed calls when the containing script stops", () => {
    const work = script("run", call("a", "sales", "Read"));
    if (work.kind === "step") {
      work.step.status = "stopped";
    }
    expect(
      groupActivity([
        script("first", call("b", "sales", "Read")),
        { kind: "note", text: "Last update", inBody: true },
        work,
      ])
    ).toMatchObject([
      { step: { count: 1, status: "done" } },
      { step: { count: 1, status: "done", calls: [{ label: "Read" }] } },
    ]);
  });

  it("formats vendor actions as words and rejects arguments, markup, and overlong names", () => {
    expect(actionName("getInboxConversation")).toBe("Get Inbox Conversation");
    expect(actionName("SEARCH_LEM\u200BLIST_\u202ECONTACTS")).toBe(
      "Search Lemlist Contacts"
    );
    expect(actionName('search({"query":"secret"})')).toBeUndefined();
    expect(actionName("<script>")).toBeUndefined();
    expect(actionName("a".repeat(201))).toBeUndefined();
  });

  it("surfaces failures and active calls over stopped calls and keeps a running code step after its first call finishes", () => {
    const stoppedCall: AnswerStep = {
      ...call("1", "crm", "Read"),
      status: "stopped",
    };
    const failedCall: AnswerStep = {
      ...call("2", "crm", "Write"),
      status: "failed",
    };
    const runningScript: AnswerWork = {
      kind: "step",
      step: {
        id: "run-live",
        label: "Ran",
        active: "Running",
        from: "code",
        status: "running",
        kind: "code",
        calls: [stoppedCall, failedCall],
        result: undefined,
      },
    };
    expect(groupActivity([runningScript])).toMatchObject([
      { step: { id: "run-live", status: "running", calls: [] } },
      { step: { connection: "crm", status: "failed", count: 2 } },
    ]);
  });
});

describe("a Soul's hello", () => {
  it("stands apart from what comes under it", () => {
    expect(
      helloApart("Hi, I'm Pip 👋\n\nI draft your quotes.", true)
    ).toStrictEqual({
      hello: "Hi, I'm Pip 👋",
      rest: "I draft your quotes.",
    });
    expect(helloApart("Hoi 👋🏽\n\nEén.\n\nTwee.", true).rest).toBe(
      "Eén.\n\nTwee."
    );
  });

  it("stays in an answer nobody but Grasp says", () => {
    const text = "Hi 👋\n\nWhat can I do?";
    expect(helloApart(text, false)).toStrictEqual({ rest: text });
  });

  it.each([
    "Hi, I'm Pip 👋",
    "Hi, I'm Pip 👋\n\n",
    "Hi, I'm Pip.\n\nI draft your quotes.",
    "# Ready 🎉\n\nThe quote is done.",
    "**Done** ✅\n\nThe quote is done.",
    "- Done ✅\n\nThe quote is done.",
    `${"A long first paragraph that is no hello. ".repeat(3)}🎉\n\nMore.`,
  ])("stays one message in %j", (text) => {
    expect(helloApart(text, true)).toStrictEqual({ rest: text });
  });
});
