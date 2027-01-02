import type { AssistantMessage, ToolCall } from "@earendil-works/pi-ai";
import { applyPartial } from "@grasp-os/shared/chat";
import { chatDocumentLimits } from "@grasp-os/shared/chat-task";
import { chatToolPreviewChars } from "@grasp-os/shared/chat-tools";
import { describe, expect, it } from "vite-plus/test";

import { chatMessageOf, partialOf } from "../src/chat/messages.ts";
import { partialUpdate } from "../src/chat/updates.ts";

// A response's tool calls as the thread shows them, beside its code steps:
// where each stands among the code steps, and, while the response is
// written, its texts cut short. Pure reads of pi's messages, so unit tests;
// that a chat keeps and shows them is tested through a chat
// (agent-builds.test.ts).

/** A response that called `calls`, in order: code steps and tool calls. */
const response = (
  ...calls: Pick<ToolCall, "name" | "arguments">[]
): AssistantMessage => ({
  role: "assistant",
  content: calls.map((call, at) => ({
    type: "toolCall" as const,
    id: `call_${at}`,
    ...call,
  })),
  api: "anthropic-messages",
  provider: "anthropic",
  model: "claude",
  usage: {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "toolUse",
  timestamp: 0,
});

const code = (source: string) => ({
  name: "codemode",
  arguments: { code: source },
});

const document = (args: ToolCall["arguments"]) => ({
  name: "writeDocument",
  arguments: args,
});

/** A call that changes the document "Plan". */
const change = (rest: object) => ({
  name: "changeDocument",
  arguments: { title: "Plan", changed: "The month", ...rest },
});

describe("a response's tool calls", () => {
  it("separate paragraphs across calls while streaming and once kept", () => {
    const reply = response(code("return 1;"), code("return 2;"));
    reply.content.unshift({ type: "text", text: "First." });
    reply.content.splice(2, 0, { type: "text", text: "Next. " });
    reply.content.push(
      { type: "text", text: "Fi" },
      { type: "text", text: "nal." }
    );
    const kept = chatMessageOf(1, reply, new Date(0));
    expect(partialOf(reply).text).toBe("First.\n\nNext. Final.");
    expect(kept?.role === "assistant" && kept.text).toBe(
      "First.\n\nNext. Final."
    );
  });

  it("stand where the response made them among its code steps", () => {
    const shown = chatMessageOf(
      1,
      response(
        { name: "readFile", arguments: { app: "a", path: "app.ts" } },
        code("return 1;"),
        { name: "writeFile", arguments: { app: "a", files: { "x.md": "x" } } },
        code("return 2;"),
        code("return 3;"),
        { name: "searchBrain", arguments: { question: "expenses" } }
      ),
      new Date(0)
    );

    expect(
      shown?.role === "assistant"
        ? {
            code: shown.code.map(({ callId }) => callId),
            tools: shown.tools.map(({ tool, codeBefore }) => [
              tool,
              codeBefore,
            ]),
          }
        : shown
    ).toStrictEqual({
      code: ["call_1", "call_3", "call_4"],
      tools: [
        ["readFile", 0],
        ["writeFile", 1],
        ["searchBrain", 3],
      ],
    });
  });

  it("say how long the model took to write the response, as pi timed it, so waiting before it isn't counted as work", () => {
    const shown = chatMessageOf(
      1,
      { ...response(code("return 1;")), durationMs: 2345.6 },
      new Date(0)
    );

    expect(shown?.role === "assistant" ? shown.durationMs : shown).toBe(2346);
  });

  it("show their texts cut short while the response is written, and whole once kept", () => {
    const long = "x".repeat(chatToolPreviewChars + 50);
    const written = response({
      name: "writeFile",
      arguments: { app: "a", files: { "src/routes/index.tsx": long } },
    });

    const kept = chatMessageOf(1, written, new Date(0));
    expect({
      partial: partialOf(written).tools[0]?.input,
      kept: kept?.role === "assistant" ? kept.tools[0]?.input : kept,
    }).toStrictEqual({
      partial: {
        app: "a",
        files: {
          "src/routes/index.tsx": `${"x".repeat(chatToolPreviewChars)}…`,
        },
      },
      kept: { app: "a", files: { "src/routes/index.tsx": long } },
    });
  });

  it("show a plan being written by its App's name, and a spreadsheet by its newest whole rows", () => {
    const words = "## What you'll get";
    const columns = [{ name: "What" }, { name: "Each" }];
    const shown = partialOf(
      response(
        {
          name: "proposePlan",
          arguments: {
            parts: [{ kind: "workflow", name: "Reminder" }, { kind: "app" }],
            markdown: words,
          },
        },
        {
          name: "proposePlan",
          arguments: {
            parts: [{ kind: "app", name: "Contacts" }],
            who: "Sales",
            markdown: words,
          },
        },
        { name: "proposePlan", arguments: { parts: [], who: "Sales" } },
        { name: "writeAppPlan", arguments: { title: "Sort", markdown: words } },
        {
          name: "writeSheet",
          arguments: {
            title: "Budget",
            tabs: [
              { name: "Old" },
              { name: "Costs", columns, rows: [["Desks", 42], ["Si"]] },
            ],
          },
        },
        { name: "writeSheet", arguments: { title: "Budget", tabs: [{}] } }
      )
    );
    expect(shown.documents).toStrictEqual([
      { callId: "call_0", kind: "plan", markdown: words },
      { callId: "call_1", title: "Contacts", kind: "plan", markdown: words },
      { callId: "call_3", title: "Sort", kind: "plan", markdown: words },
      {
        callId: "call_4",
        title: "Budget",
        kind: "sheet",
        markdown: "**Costs**\n\n| What | Each |\n| --- | --- |\n| Desks | 42 |",
      },
    ]);
  });

  it("show a change being written by the document's title and its new words, never the old ones, and no spreadsheet's cells", () => {
    const shown = partialOf(
      response(
        change({ edits: [{ find: "in the spr" }] }),
        change({
          edits: [
            { find: "in the spring", replace: "in April" },
            { find: "an old line", replace: "" },
            { find: "Who asks", replace: "Nina kno" },
            {},
          ],
        }),
        change({ cells: [{ cell: "B2", value: 4 }] })
      )
    );
    expect(shown.documents).toStrictEqual([
      { callId: "call_0", kind: "change", title: "Plan", markdown: "" },
      {
        callId: "call_1",
        kind: "change",
        title: "Plan",
        markdown: "in April\n\nNina kno",
      },
      { callId: "call_2", kind: "change", title: "Plan", markdown: "" },
    ]);

    // Stored, it says what it changes until its result does.
    const stored = chatMessageOf(
      1,
      response(
        change({ edits: [{ find: "spring", replace: "April" }] }),
        change({ edits: [] })
      ),
      new Date(0),
      null,
      true
    );
    expect(stored?.role === "assistant" && stored.changes).toStrictEqual([
      { callId: "call_0", title: "Plan" },
    ]);
  });

  it("show a Soul being proposed by how it works, and never a name it would be refused for", () => {
    const soul = { role: "Writes our quotes", starter: "quotes" };
    const shown = partialOf(
      response(
        {
          name: "proposeSoul",
          arguments: { ...soul, name: "Fay", playbook: "Name the week" },
        },
        {
          name: "proposeSoul",
          arguments: { ...soul, name: "Shitty", playbook: "Name the week" },
        },
        { name: "proposeSoul", arguments: { ...soul, name: "Fay" } }
      )
    );
    expect(shown.documents).toStrictEqual([
      {
        callId: "call_0",
        title: "Fay",
        kind: "soul",
        markdown: "Name the week",
      },
      { callId: "call_1", kind: "soul", markdown: "Name the week" },
    ]);
  });

  it("show each document being written from its first words on, whatever its bounds, and no other work", () => {
    const shown = partialOf(
      response(
        document({ title: "T".repeat(5000), markdown: "We open" }),
        document({ title: "Slides", format: "powerpoint", markdown: "" }),
        document({ title: "A", format: "pow", markdown: "# A" }),
        document({ title: "Only a title" }),
        document({ markdown: "" }),
        document({ markdown: "Words first" }),
        { name: "writeSheet", arguments: { title: "Budget", tabs: [] } },
        { name: "changeDocument", arguments: { title: "A", changed: "B" } }
      )
    );
    expect(shown.documents).toStrictEqual([
      {
        callId: "call_0",
        title: "T".repeat(chatDocumentLimits.titleLength),
        markdown: "We open",
      },
      { callId: "call_1", title: "Slides", format: "powerpoint", markdown: "" },
      { callId: "call_2", title: "A", markdown: "# A" },
      { callId: "call_5", markdown: "Words first" },
    ]);
    expect(partialOf(response(code("return 1;")))).not.toHaveProperty(
      "documents"
    );
  });

  it("sends only a document's new words, which a page or a core without them leaves out", () => {
    const before = partialOf(response(code("return 1;")));
    const writing = (markdown: string) => ({
      ...before,
      documents: [{ callId: "call_1", title: "Plan", markdown }],
    });
    const shown = writing("We open");
    const now = writing("We open in March");
    const update = partialUpdate(shown, now);
    const unaware = partialUpdate(shown, before);
    expect(applyPartial(shown, update)).toStrictEqual(now);

    // An open page from before a release finds all it knew of as it was,
    // and a new one takes a core's from before it.
    expect(update).toStrictEqual({
      ...unaware,
      documents: [
        { callId: "call_1", title: "Plan", from: 7, markdown: " in March" },
      ],
    });
    expect(applyPartial(shown, unaware)).toStrictEqual(before);
  });
});
