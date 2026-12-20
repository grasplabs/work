import { describe, expect, it } from "vite-plus/test";

import {
  diffCharsMax,
  editOf,
  excerptText,
  quotesEdit,
} from "../src/extraction-diff.ts";

const line = (index: number) =>
  `Warehouse ${index} received another shipment today.`;
describe("document edits", () => {
  it("merges overlapping context and keeps exact original passages across Unicode and CRLF", () => {
    const header = "Subject: Weekly notes\r\n\r\n";
    const paragraphs = Array.from({ length: 40 }, (_, i) => line(i));
    const document = () => header + paragraphs.join("\r\n");
    const prior = document();
    const added = "Åsa delivered 🍐 and pears.";
    paragraphs[15] = added;
    paragraphs[17] = "Sales grew by 20%.";
    paragraphs[30] = "Another delivery is due.";
    const whole = document();
    const edit = editOf(prior, whole);
    if (!edit) {
      throw new Error("Expected an incremental edit");
    }
    const text = excerptText(whole, edit.spans);
    expect(text).toContain(paragraphs.slice(14, 19).join("\r\n"));
    expect(text).toContain(paragraphs.slice(29, 32).join("\r\n"));
    expect(text.split(line(16))).toHaveLength(2);
    expect(
      [added, line(16), "Sales grew by 20"].map((quote) =>
        quotesEdit(whole, edit, quote)
      )
    ).toStrictEqual([true, false, false]);
  });

  it("uses the full reader when segmentation or the comparison matrix exceeds its budget", () => {
    const sentences = "Short sentences.\n".repeat(1100);
    expect(
      editOf(sentences, "Other sentences.\n".repeat(1100))
    ).toBeUndefined();
    expect(editOf(sentences, `${sentences}Changed.`)?.changed).toHaveLength(1);
    expect(editOf("x".repeat(diffCharsMax + 1), "Updated.")).toBeUndefined();
  });

  it("keeps a comparison after a mid-line sentence boundary", () => {
    const whole = "Keep churn low! > 5% is bad.";
    const change = { start: whole.indexOf(">"), end: whole.length };
    const edit = { spans: [change], changed: [change] };
    expect(
      ["> 5% is bad.", "5% is bad."].map((quote) =>
        quotesEdit(whole, edit, quote)
      )
    ).toStrictEqual([true, false]);
  });

  it("matches folded words in each displayed passage and only over changed words", () => {
    const whole = "Acme ships. End. Hidden. Start. ACME\n   ships.";
    const start = whole.indexOf("ACME");
    const edit = {
      spans: [
        { start: 0, end: 16 },
        { start: whole.indexOf("Start"), end: whole.length },
      ],
      changed: [{ start, end: whole.length }],
    };
    expect(
      [
        "Acme ships",
        "ACME ships",
        "End [...] Start ACME",
        "Acme [...] ships",
        "Start",
        "ships End",
      ].map((quote) => quotesEdit(whole, edit, quote))
    ).toStrictEqual([true, true, false, false, false, false]);
  });

  it.each([
    ["", "DRAFT / NOT APPROVED."],
    ["Status: Approved.", "Status: Rejected."],
    ["Client: Acme Corp", "Client: Beta Corp"],
    ["Client: Acme Corp", ""],
    ["", "Client: Beta Corp"],
  ])("reads a header change from %s to %s in full", (before, after) => {
    const body = Array.from({ length: 40 }, (_, i) => line(i)).join("\n");
    expect(editOf(`${before}\n${body}`, `${after}\n${body}`)).toBeUndefined();
  });

  it.each([
    "# Results",
    "Unless cancelled by April.",
    "The board rejected the plan.",
    "| Name | Status |",
    "DRAFT / NOT APPROVED",
  ])(
    "reads changed structural context or qualifications in full (%s)",
    (context) => {
      const body = Array.from({ length: 40 }, (_, i) => line(i)).join("\n");
      const original = `${body}\nDelta renews on 1 May.`;
      const qualified = `${original}\n${context}`;
      expect(editOf(qualified, original)).toBeUndefined();
      expect(editOf(original, qualified)).toBeUndefined();
    }
  );
});
