import { describe, expect, it } from "vite-plus/test";

import { memoryFileOf, memoryMarkdownOf } from "./memory-markdown.ts";
import type { MarkdownMemory } from "./memory-markdown.ts";

const said = (
  statement: string,
  learnedAt: string,
  endedAt: string | null = null
): MarkdownMemory => ({ statement, learnedAt, endedAt });

describe("a memory document as Markdown", () => {
  it("lists what is held now, then the history, each with its day, every text kept as text", () => {
    expect(
      memoryMarkdownOf(
        "Acme *Inc*",
        "Customer",
        [
          said("Acme is a customer", "2026-11-02T09:00:00.000Z"),
          said("Pays in\n# 30 days", "2026-11-03T09:00:00.000Z"),
          said("Bills to R&amp;D", "2026-11-04T09:00:00.000Z"),
        ],
        [
          said(
            "Acme is a prospect",
            "2026-10-01T09:00:00.000Z",
            "2026-11-02T09:00:00.000Z"
          ),
        ],
        { history: "History" }
      )
    ).toBe(
      [
        "# Acme \\*Inc\\*",
        "",
        "Customer",
        "",
        "- Acme is a customer (2026-11-02)",
        "- Pays in \\# 30 days (2026-11-03)",
        // Not an entity a reader would show as "&".
        "- Bills to R\\&amp;D (2026-11-04)",
        "",
        "## History",
        "",
        "- Acme is a prospect (2026-11-02)",
        "",
      ].join("\n")
    );
  });

  it("leaves the history out while there is none", () => {
    expect(
      memoryMarkdownOf(
        "You",
        "Person",
        [said("Keeps answers short", "2026-11-02T09:00:00.000Z")],
        [],
        { history: "History" }
      )
    ).not.toContain("##");
  });

  it("names the file after the subject in plain letters, or as memories when it has none", () => {
    expect([
      memoryFileOf("Crème Brûlée B.V."),
      memoryFileOf("Acme / Logistics"),
      memoryFileOf("…"),
    ]).toStrictEqual([
      "creme-brulee-b-v.md",
      "acme-logistics.md",
      "memories.md",
    ]);
  });
});
