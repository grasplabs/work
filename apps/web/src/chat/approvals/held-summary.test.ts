import { describe, expect, it } from "vite-plus/test";

import { cutOf, summaryOf, tellingOf } from "./held-summary.ts";

const list = (items: readonly string[]): string => items.join(", ");

/** A summary row holding `value`. */
const row = (
  value: { kind: "text"; text: string } | { kind: "list"; items: string[] }
) => ({ key: "k", label: "K", value });

describe(summaryOf, () => {
  it("labels each property in plain words, in the input's order, and leaves IDs and empty values to the exact input, counted", () => {
    expect(
      summaryOf(
        JSON.stringify({
          team_id: "9cfb482a",
          issueTitle: "Send the invoice",
          labelIds: ["a", "b"],
          description: "",
          priority: 2,
          urgent: true,
          assignee: null,
        })
      )
    ).toStrictEqual({
      rows: [
        {
          key: "issueTitle",
          label: "Issue title",
          value: { kind: "text", text: "Send the invoice" },
        },
        {
          key: "priority",
          label: "Priority",
          value: { kind: "text", text: "2" },
        },
        { key: "urgent", label: "Urgent", value: { kind: "flag", on: true } },
      ],
      more: 4,
    });
  });

  it("shows the tool's own labels first, then what it doesn't describe, and at most six rows", () => {
    const input = Object.fromEntries(
      ["a", "b", "c", "d", "e", "f", "g", "h"].map((key) => [key, key])
    );
    const summary = summaryOf(JSON.stringify(input), {
      title: "Do it",
      fields: [{ input: "h", label: "Last first", value: "h" }],
      complete: false,
    });

    expect({
      labels: summary.rows.map(({ label }) => label),
      more: summary.more,
    }).toStrictEqual({
      labels: ["Last first", "A", "B", "C", "D", "E"],
      more: 2,
    });
  });

  it("says a nested value by what it holds, and shows what nobody sees as escapes", () => {
    expect(
      summaryOf(
        JSON.stringify({
          contact: { name: "Ben", email_address: "ben@acme.test" },
          files: [{ name: "invoice.pdf" }, { name: "notes​.txt" }],
          rows: [[1], [2]],
          note: "Pay‮me",
        })
      ).rows.map(({ value }) => value)
    ).toStrictEqual([
      { kind: "parts", names: ["Name", "Email address"] },
      { kind: "list", items: ["invoice.pdf", "notes\\u{200B}.txt"] },
      { kind: "count", count: 2 },
      { kind: "text", text: "Pay\\u{202E}me" },
    ]);
  });

  it("leaves out, uncounted, what the card shows elsewhere", () => {
    const summary = summaryOf(
      JSON.stringify({ url: "https://example.com", formats: ["markdown"] }),
      undefined,
      (key) => key === "url"
    );

    expect(summary).toStrictEqual({
      rows: [
        {
          key: "formats",
          label: "Formats",
          value: { kind: "list", items: ["markdown"] },
        },
      ],
      more: 0,
    });
  });
});

describe(cutOf, () => {
  it("keeps a short text whole, a six-line email too", () => {
    const text = "Hi Ben,\n\nThe invoice.\n\nBest,\nSanne";

    expect(cutOf(text)).toStrictEqual({ start: text, cut: false });
  });

  it("cuts a long text after six lines, or 280 characters, at a whole word", () => {
    const lines = ["1", "2", "3", "4", "5", "6", "7"].join("\n");
    const words = `${"word ".repeat(55)}lastword`;

    expect([
      cutOf(lines),
      cutOf(words).start.endsWith("word"),
      cutOf(words).start.length <= 280,
    ]).toStrictEqual([{ start: "1\n2\n3\n4\n5\n6", cut: true }, true, true]);
  });
});

describe(tellingOf, () => {
  it("says the first short value on one line, a short list joined, and nothing when none is", () => {
    expect([
      tellingOf(
        {
          rows: [
            row({ kind: "text", text: "Line one\nLine two" }),
            row({ kind: "list", items: ["ben@acme.test", "jo@acme.test"] }),
          ],
          more: 0,
        },
        list
      ),
      tellingOf(
        { rows: [row({ kind: "text", text: "x".repeat(81) })], more: 0 },
        list
      ),
    ]).toStrictEqual(["ben@acme.test, jo@acme.test", undefined]);
  });
});
