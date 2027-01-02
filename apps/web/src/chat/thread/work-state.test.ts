import { describe, expect, it } from "vite-plus/test";

import { readingFileOf, signOf } from "./work-state.ts";

// What Grasp is doing while it works on a question (work-state.ts).

const step = (callId: string) => ({
  callId,
  code: "return 1;",
  description: "",
});
const nothingRan = () => false;
/** A read the answer called, as the thread shows it. */
const toolRead = (callId: string) => ({
  callId,
  tool: "searchBrain",
  codeBefore: 0,
  input: {},
});

describe("what Grasp is doing", () => {
  it("thinks before any answer shows", () => {
    expect(signOf({ partial: null, replies: [], ran: nothingRan })).toBe(
      "thinking"
    );
  });

  it("follows what the answer being written shows: its words, or the code it writes", () => {
    expect(
      signOf({
        partial: { text: "So", code: [], tools: [], reasoning: "" },
        replies: [],
        ran: nothingRan,
      })
    ).toBe("writing");
    expect(
      signOf({
        partial: {
          text: "Let me look.",
          code: [step("a")],
          tools: [],
          reasoning: "",
        },
        replies: [],
        ran: nothingRan,
      })
    ).toBe("working");
    // The words of a document it writes are words too.
    expect(
      signOf({
        partial: {
          text: "",
          code: [],
          tools: [],
          reasoning: "",
          documents: [{ callId: "d", title: "Plan", markdown: "We" }],
        },
        replies: [],
        ran: nothingRan,
      })
    ).toBe("writing");
    // Words that are not there yet are not being written.
    expect(
      signOf({
        partial: { text: " ", code: [], tools: [], reasoning: "" },
        replies: [{ code: [step("a")], tools: [] }],
        ran: () => true,
      })
    ).toBe("thinking");
  });

  it("works while the code of its last answer runs, and thinks once it has the result", () => {
    const replies = [{ code: [step("a")], tools: [] }];
    expect(signOf({ partial: null, replies, ran: nothingRan })).toBe("working");
    expect(
      signOf({ partial: null, replies, ran: (callId) => callId === "a" })
    ).toBe("thinking");
    expect(
      signOf({
        partial: null,
        replies: [{ code: [], tools: [] }],
        ran: nothingRan,
      })
    ).toBe("thinking");
  });

  it("works while any read of its last answer runs, though the last ended first", () => {
    const replies = [
      { code: [], tools: [toolRead("a"), toolRead("b"), toolRead("c")] },
    ];
    expect(
      signOf({ partial: null, replies, ran: (callId) => callId === "c" })
    ).toBe("working");
    expect(signOf({ partial: null, replies, ran: () => true })).toBe(
      "thinking"
    );
  });
});

/** A call of step `callId`'s code, as the chat shows it. */
const call = (
  callId: string,
  method: string,
  target: { type: string; id: string } | null,
  outcome: "ok" | "refused" = "ok"
) => ({
  id: 1,
  callId,
  method,
  target,
  summary: {},
  outcome,
  reason: null,
  at: "2026-10-27T08:00:02.000Z",
});

describe("the file Grasp reads", () => {
  const plan = {
    id: "file-plan",
    name: "plan.md",
    type: "md" as const,
    bytes: 20,
    createdAt: "2026-10-27T08:00:00.000Z",
  };
  const question = {
    id: 1,
    role: "user" as const,
    text: "Read the plan.",
    at: "2026-10-27T08:00:01.000Z",
  };
  const messages = [{ ...question, files: [plan] }];
  const read = call("a", "chat.readFile", { type: "chat_file", id: plan.id });

  it("is the file the running step's code read, by the name its question shows", () => {
    expect(
      readingFileOf({
        doing: "working",
        step: step("a"),
        tools: [read],
        messages,
      })
    ).toBe("plan.md");
  });

  it("is none while Grasp does anything else, or the step read no file of the chat's", () => {
    expect({
      thinking: readingFileOf({
        doing: "thinking",
        step: step("a"),
        tools: [read],
        messages,
      }),
      anotherStep: readingFileOf({
        doing: "working",
        step: step("b"),
        tools: [read],
        messages,
      }),
      refused: readingFileOf({
        doing: "working",
        step: step("a"),
        tools: [
          call(
            "a",
            "chat.readFile",
            { type: "chat_file", id: plan.id },
            "refused"
          ),
        ],
        messages,
      }),
      otherCall: readingFileOf({
        doing: "working",
        step: step("a"),
        tools: [call("a", "knowledge.read", { type: "document", id: plan.id })],
        messages,
      }),
      unknownFile: readingFileOf({
        doing: "working",
        step: step("a"),
        tools: [read],
        messages: [{ ...question, files: [] }],
      }),
    }).toStrictEqual({
      thinking: undefined,
      anotherStep: undefined,
      refused: undefined,
      otherCall: undefined,
      unknownFile: undefined,
    });
  });
});
