// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import type {
  ChatDocumentWritten,
  ChatSheet,
  ChatWorkWritten,
} from "@grasp-os/shared/chat-task";
import type { SheetCell } from "@grasp-os/shared/sheets";
import { describe, expect, it } from "vite-plus/test";

import { cellChanges, comparedLines, plainLines } from "./changes.ts";
import { documentsIn, versionsIn } from "./written.ts";

type Reply = Extract<ChatMessage, { role: "assistant" }>;
type Result = Extract<ChatMessage, { role: "result" }>;

const at = "2026-11-11T09:00:00.000Z";

const asked = (id: number): ChatMessage => ({
  id,
  role: "user",
  text: "And now?",
  at,
});

const reply = (id: number, documents?: ChatDocumentWritten[]): Reply => ({
  id,
  role: "assistant",
  text: "",
  code: [],
  tools: [],
  end: "done",
  ...(documents === undefined ? {} : { calls: true, documents }),
  at,
});

const ended = (
  id: number,
  callId: string,
  more: { failed?: boolean; wrote?: ChatWorkWritten } = {}
): Result => ({
  id,
  role: "result",
  callId,
  text: "",
  failed: false,
  at,
  ...more,
});

const plan = (callId: string, markdown: string, title = "Plan") => ({
  callId,
  title,
  markdown,
});

const sheet = (rent: number): ChatSheet => ({
  title: "Budget",
  tabs: [
    {
      name: "Costs",
      columns: [{ name: "What" }, { name: "Amount", type: "number" }],
      rows: [
        ["Rent", rent],
        ["Power", 50],
        ["Total", { formula: "SUM(B2:B3)" }],
      ],
    },
  ],
});

describe("the versions of what an agent wrote", () => {
  it("keeps each writing and each change of one title, oldest first", () => {
    const versions = versionsIn([
      asked(1),
      reply(2, [plan("a", "One.")]),
      ended(3, "a", { wrote: { version: 1 } }),
      asked(4),
      reply(5),
      ended(6, "b", {
        wrote: {
          version: 2,
          work: { title: "Plan", markdown: "Two.", changed: "The number" },
        },
      }),
      asked(7),
      reply(8, [plan("c", "Three.", "PLAN "), plan("d", "Other.", "Note")]),
      ended(9, "c", { wrote: { version: 3 } }),
      ended(10, "d", { wrote: { version: 1 } }),
    ]);
    expect(
      versions.map((each) =>
        each.map(({ document }) => [
          document.version,
          "markdown" in document ? document.markdown : "",
        ])
      )
    ).toStrictEqual([
      [
        [1, "One."],
        [2, "Two."],
        [3, "Three."],
      ],
      [[1, "Other."]],
    ]);
  });

  it("counts no writing that failed, was cut off or can't be told from another", () => {
    const replies = [
      reply(1, [plan("a", "Failed.", "A"), plan("b", "Cut off.", "B")]),
      reply(4, [plan("c", "Twice.", "C"), plan("c", "Twice.", "D")]),
    ];
    const results = [
      ended(2, "a", { failed: true }),
      // Another response's: `b` itself never ended.
      ended(5, "b"),
      ended(6, "c"),
    ];
    expect(documentsIn(replies, results)).toStrictEqual([]);
  });

  it("cites a page of an answer before, which the page may not have loaded", () => {
    const page = { id: "w1", url: "https://a.example/x", host: "a.example" };
    const [versions = []] = versionsIn([
      reply(5),
      ended(6, "b", {
        wrote: {
          version: 2,
          work: { title: "Plan", markdown: "Up [1](w1).", changed: "It" },
          cited: [{ ...page, title: "X" }],
        },
      }),
    ]);
    expect([...(versions[0]?.found.ids ?? [])]).toStrictEqual([
      ["w1", page.url],
    ]);
    expect(versions[0]?.found.pages.get(page.url)?.title).toBe("X");
  });

  it("says only the last version of a title as an answer's own", () => {
    const written = documentsIn(
      [reply(1, [plan("a", "One.")]), reply(3, [plan("b", "Two.")])],
      [ended(2, "a"), ended(4, "b")]
    );
    expect(written).toStrictEqual([plan("b", "Two.")]);
  });
});

const linked = (address: string) => `See [the plan](${address}).`;

const total = (cell: SheetCell): ChatSheet => ({
  title: "Budget",
  tabs: [
    {
      name: "Costs",
      columns: [{ name: "N", type: "money", currency: "EUR" }],
      rows: [[1.001], [cell]],
    },
  ],
});

const held = (cell: SheetCell): ChatSheet => ({
  title: "List",
  tabs: [{ name: "One", columns: [{ name: "N" }], rows: [[cell]] }],
});

describe("what changed between two versions", () => {
  it("reads a document as its words, a line for each part", () => {
    expect(
      plainLines(
        "# Plan\n\nWe **start** [now](https://a.example).\n\n- One\n- Two\n\n| A | B |\n| - | - |\n| 1 | 2 |"
      )
    ).toBe("Plan\nWe start now.\n• One\n• Two\nA | B\n1 | 2");
  });

  it("says where a link leads, where only that changed", () => {
    expect(
      comparedLines(linked("https://a.example"), linked("https://b.example"))
    ).toStrictEqual([
      "See the plan.\nthe plan: https://a.example",
      "See the plan.\nthe plan: https://b.example",
    ]);
    expect(
      comparedLines(
        "[A](https://a.example) or B",
        "A or [B](https://a.example)"
      )
    ).toStrictEqual([
      "A or B\nA: https://a.example",
      "A or B\nB: https://a.example",
    ]);
    expect(
      comparedLines(
        "[A][x]\n\n[x]: https://a.example",
        "[A](https://a.example)"
      )
    ).toStrictEqual(["A", "A"]);
  });

  it("names a formula that was replaced by what it came to, and a number its column rounds", () => {
    expect(
      cellChanges(total({ formula: "A2*2" }), total(2.002), "en")
    ).toMatchObject([{ cell: "A3", before: "€2.00 (=A2*2)", after: "€2.00" }]);
    expect(cellChanges(total(2.001), total(2.002), "en")).toMatchObject([
      { cell: "A3", before: "2.001", after: "2.002" },
    ]);
  });

  it("names a number that became a text", () => {
    expect(cellChanges(held(10), held("10"), "en")).toMatchObject([
      { cell: "A2", before: "10", after: '"10"' },
    ]);
    expect(
      cellChanges(held({ formula: "1/0" }), held({ formula: "1/0" }), "en")
    ).toStrictEqual([]);
  });

  it("names the cells that show something else, also those a changed cell works through to", () => {
    expect(cellChanges(sheet(100), sheet(120), "en")).toStrictEqual([
      { tab: "Costs", cell: "B2", before: "100", after: "120" },
      { tab: "Costs", cell: "B4", before: "150", after: "170" },
    ]);
    expect(cellChanges(sheet(100), sheet(100), "en")).toStrictEqual([]);
  });
});
