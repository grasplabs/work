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
    expect(quotesEdit(whole, edit, added)).toBeTruthy();
    expect(quotesEdit(whole, edit, line(16))).toBeFalsy();
  });

  it("uses the full reader when segmentation or the comparison matrix exceeds its budget", () => {
    const sentences = "Short sentences.\n".repeat(1100);
    expect(editOf(sentences, `${sentences}Changed.`)).toBeUndefined();
    expect(editOf("x".repeat(diffCharsMax + 1), "Updated.")).toBeUndefined();
  });
});
