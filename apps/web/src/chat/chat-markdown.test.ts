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
            code: [{ callId: "c1", code: "count()" }],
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
          asked(9, "e"),
          {
            id: 10,
            role: "assistant",
            text: "",
            code: [],
            tools: [],
            reasoning: { text: "Think it through.", ms: 188_000 },
            end: "cut_off",
            at,
          },
        ],
        provenance: none,
        names: new Map(),
        i18n,
      })
    ).toBe(
      [
        "# Pay",
        "**You:**\n\na",
        "**Grasp:**\n\nThe model couldn't answer. Try again.",
        "**You:**\n\nb",
        "**Grasp:**\n\nHalf\n\nThe model used up its output limit before it finished. Ask it to continue.",
        "**You:**\n\nc",
        "**Grasp:**\n\nStopped.",
        "**You:**\n\nd",
        "**Grasp:**\n\nThis model can't give an answer that long. Pick another model, or ask for less.",
        "**You:**\n\ne",
        // Its thinking spent the limit: a lower level leaves room.
        "**Grasp:**\n\nThe model used up its output limit before it finished. Ask it to continue, or choose a lower level under “How hard it thinks”.",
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
});

describe(plainText, () => {
  it("keeps what someone typed from being read as Markdown, line breaks and all", () => {
    expect(plainText("# Not a heading\n- not a list\n*not bold* a|b")).toBe(
      String.raw`\# Not a heading\
\- not a list\
\*not bold\* a\|b`
    );
  });
});
