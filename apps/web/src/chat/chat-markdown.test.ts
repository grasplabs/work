import type { ChatMessage } from "@grasp-os/shared/chat";
import type { ModelErrorCode } from "@grasp-os/shared/models";
import { i18n } from "@lingui/core";
import { describe, expect, it } from "vite-plus/test";

import { chatMarkdown, plainText } from "./chat-markdown.ts";

// What an exported chat holds: its questions as typed, its answers with
// how each ended, and its sources, and nothing of the code steps it ran.

const at = "2026-10-04T10:00:00.000Z";

const asked = (id: number, text: string): ChatMessage => ({
  id,
  role: "user",
  text,
  at,
});

const answered = (
  id: number,
  text: string,
  end: "done" | "cut_off" | "cancelled" | "failed" = "done",
  failure?: ModelErrorCode
): ChatMessage => ({
  id,
  role: "assistant",
  text,
  code: [],
  tools: [],
  end,
  at,
  ...(failure === undefined ? {} : { failure }),
});

const none = { sources: [] };

describe(chatMarkdown, () => {
  it("writes the title, each question and answer under who said it, and the sources by name, never by ID", () => {
    expect(
      chatMarkdown({
        title: "Open invoices",
        messages: [
          asked(1, "How many invoices are open?"),
          {
            id: 2,
            role: "assistant",
            text: "",
            code: [{ callId: "c1", code: "count()", description: "" }],
            tools: [],
            end: "done",
            at,
          },
          {
            id: 3,
            role: "result",
            callId: "c1",
            text: "12",
            failed: false,
            at,
          },
          answered(4, "| Open |\n| --- |\n| 12 |"),
        ],
        provenance: { sources: ["conn-1", "conn-9"] },
        names: new Map([
          [
            "conn-1",
            { name: "Microsoft 365", provider: "microsoft", logo: null },
          ],
        ]),
        i18n,
      })
    ).toBe(
      [
        "# Open invoices",
        "**You:**\n\nHow many invoices are open?",
        // An answer that opens with a table keeps it a table.
        "**Grasp:**\n\n| Open |\n| --- |\n| 12 |",
        "## Sources",
        "- Microsoft 365\n- Unknown source",
      ].join("\n\n")
    );
  });

  it("keeps the words between attachments and a neutral label for a file alone", () => {
    const file = {
      id: "a",
      name: "notes.txt",
      type: "txt",
      bytes: 42,
      createdAt: at,
    } as const;
    expect(
      chatMarkdown({
        title: "Notes",
        messages: [
          {
            id: 1,
            role: "user",
            text: "Check[Attachment 1]please",
            files: [file],
            at,
          },
          {
            id: 2,
            role: "user",
            text: "[Attachment 1]",
            files: [{ ...file, id: "b" }],
            at,
          },
        ],
        provenance: none,
        names: new Map(),
        i18n,
      })
    ).toBe(
      "# Notes\n\n**You:**\n\nCheck please\n\n**You:**\n\n\\[Attachment 1\\]"
    );
  });

  it("says how an answer ended when it didn't finish", () => {
    expect(
      chatMarkdown({
        title: "Pay",
        messages: [
          asked(1, "a"),
          answered(2, "", "failed", "model.failed"),
          asked(3, "b"),
          answered(4, "Half", "cut_off"),
          asked(5, "c"),
          answered(6, "", "cancelled"),
          asked(7, "d"),
          answered(8, "", "failed", "model.answer_too_long"),
        ],
        provenance: none,
        names: new Map(),
        i18n,
      })
    ).toBe(
      [
        "# Pay",
        "**You:**\n\na",
        "**Grasp:**\n\nThe answer was cut off.",
        "**You:**\n\nb",
        "**Grasp:**\n\nHalf\n\nThe answer reached its length limit.",
        "**You:**\n\nc",
        "**Grasp:**\n\nStopped.",
        "**You:**\n\nd",
        "**Grasp:**\n\nThat answer is too long for this AI model. Ask for a shorter one.",
      ].join("\n\n")
    );
  });

  it("includes the answer being written, as far as it has come", () => {
    expect(
      chatMarkdown({
        title: "Hello",
        messages: [asked(1, "Hi")],
        partial: { text: "Hello the", code: [], tools: [], reasoning: "" },
        provenance: none,
        names: new Map(),
        i18n,
      })
    ).toBe("# Hello\n\n**You:**\n\nHi\n\n**Grasp:**\n\nHello the");
  });

  it("leaves the sources out when the answers drew on none", () => {
    expect(
      chatMarkdown({
        title: "Hello",
        messages: [asked(1, "Hi")],
        provenance: none,
        names: new Map(),
        i18n,
      })
    ).toBe("# Hello\n\n**You:**\n\nHi");
  });

  it("expands verified short web citation IDs per turn without leaking across turns", () => {
    expect(
      chatMarkdown({
        title: "Briefing",
        messages: [
          asked(1, "First question"),
          answered(2, "No search here [1](w1)."),
          asked(3, "Latest news"),
          {
            id: 4,
            role: "assistant",
            text: "",
            code: [],
            tools: [
              {
                callId: "s1",
                tool: "webSearch",
                input: { queries: ["news"] },
                codeBefore: 0,
              },
            ],
            end: "done",
            at,
          },
          {
            id: 5,
            role: "result",
            callId: "s1",
            text: "ok",
            failed: false,
            at,
            webSources: [
              {
                title: "NATO advisory",
                url: "https://nato.int/advisory",
                host: "nato.int",
                id: "w1",
              },
            ],
          },
          answered(6, "Met in Brussels [1](w1)."),
        ],
        provenance: none,
        names: new Map(),
        i18n,
      })
    ).toBe(
      [
        "# Briefing",
        "**You:**\n\nFirst question",
        "**Grasp:**\n\nNo search here \\[1\\].",
        "**You:**\n\nLatest news",
        "**Grasp:**\n\nMet in Brussels [1](https://nato.int/advisory).",
      ].join("\n\n")
    );
  });

  it("inlines verified short-ID reference links per turn so two turns reusing [1] keep distinct URLs", () => {
    const exported = chatMarkdown({
      title: "Two turns",
      messages: [
        asked(1, "Brussels news"),
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [
            {
              callId: "s1",
              tool: "webSearch",
              input: { queries: ["Brussels"] },
              codeBefore: 0,
            },
          ],
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "s1",
          text: "ok",
          failed: false,
          at,
          webSources: [
            {
              title: "NATO advisory",
              url: "https://nato.int/advisory",
              host: "nato.int",
              id: "w1",
            },
          ],
        },
        answered(4, "Met in Brussels [1].\n\n[1]: w1"),
        asked(5, "Dutch coverage"),
        {
          id: 6,
          role: "assistant",
          text: "",
          code: [],
          tools: [
            {
              callId: "s2",
              tool: "webSearch",
              input: { queries: ["NOS"] },
              codeBefore: 0,
            },
          ],
          end: "done",
          at,
        },
        {
          id: 7,
          role: "result",
          callId: "s2",
          text: "ok",
          failed: false,
          at,
          webSources: [
            {
              title: "NOS artikel",
              url: "https://nos.nl/artikel",
              host: "nos.nl",
              id: "w2",
            },
          ],
        },
        answered(8, "Dutch outlet [NOS][1].\n\n[1]: w2"),
      ],
      provenance: none,
      names: new Map(),
      i18n,
    });

    expect(exported).toBe(
      [
        "# Two turns",
        "**You:**\n\nBrussels news",
        "**Grasp:**\n\nMet in Brussels [1](https://nato.int/advisory).",
        "**You:**\n\nDutch coverage",
        "**Grasp:**\n\nDutch outlet [NOS](https://nos.nl/artikel).",
      ].join("\n\n")
    );
  });

  it("includes each answer's written documents in place, with latest revisions and expanded citations", () => {
    const exported = chatMarkdown({
      title: "Suppliers",
      messages: [
        asked(1, "Compare them."),
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [
            {
              callId: "s1",
              tool: "webSearch",
              input: { queries: ["suppliers"] },
              codeBefore: 0,
            },
          ],
          end: "done",
          calls: true,
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "s1",
          text: "ok",
          failed: false,
          at,
          webSources: [
            {
              title: "Supplier C",
              url: "https://supplier-c.example/prices",
              host: "supplier-c.example",
              id: "w1",
            },
          ],
        },
        {
          id: 4,
          role: "assistant",
          text: "",
          code: [],
          tools: [],
          documents: [
            {
              callId: "d1",
              title: "Suppliers compared",
              markdown: "# Suppliers compared\n\nDraft.",
            },
          ],
          end: "done",
          calls: true,
          at,
        },
        {
          id: 5,
          role: "result",
          callId: "d1",
          text: "Written.",
          failed: false,
          at,
        },
        {
          id: 6,
          role: "assistant",
          text: "",
          code: [],
          tools: [],
          documents: [
            {
              callId: "d2",
              title: "Suppliers compared",
              markdown: "# Suppliers compared\n\nC is cheapest [1](w1).",
            },
            {
              callId: "d3",
              title: "Refused draft",
              markdown: "Should not appear.",
            },
          ],
          end: "done",
          calls: true,
          at,
        },
        {
          id: 7,
          role: "result",
          callId: "d2",
          text: "Written.",
          failed: false,
          at,
        },
        {
          id: 8,
          role: "result",
          callId: "d3",
          text: "Refused.",
          failed: true,
          at,
        },
        answered(9, "Take C."),
        asked(10, "Thanks."),
        answered(11, "You're welcome."),
      ],
      provenance: none,
      names: new Map(),
      i18n,
    });

    expect(exported).toBe(
      [
        "# Suppliers",
        "**You:**\n\nCompare them.",
        "**Grasp:**\n\nTake C.\n\n## Suppliers compared\n\nC is cheapest [1](https://supplier-c.example/prices).",
        "**You:**\n\nThanks.",
        "**Grasp:**\n\nYou're welcome.",
      ].join("\n\n")
    );
  });
});

describe(plainText, () => {
  it("keeps what someone typed from being read as Markdown, line breaks and all", () => {
    expect(plainText("# Not a heading\n- not a list\n*not bold* a|b")).toBe(
      String.raw`\# Not a heading \
\- not a list \
\*not bold\* a\|b`
    );
  });

  it("keeps an address at a line's end apart from the line break", () => {
    expect(plainText("https://x.example/a_b\nWhat is it?")).toBe(
      String.raw`https://x.example/a_b \
What is it?`
    );
  });
});
