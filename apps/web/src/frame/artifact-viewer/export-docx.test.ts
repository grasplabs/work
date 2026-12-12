// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import { docxNameOf, exportMarkdownToDocx } from "./export-docx.ts";

// A document written in Grasp as a Word file: its Markdown, headings,
// marks, lists, a callout and a table among it, comes out as a Word file
// (a zip, as every .docx is) holding its words.

const SOURCE = [
  "# Quarterly plan",
  "",
  "We grow **revenue** by *10%* with [the team](https://example.com).",
  "",
  "- Hire two people",
  "- Close the deal",
  "",
  "1. Price it",
  "2. Send it",
  "",
  "- [x] Ask legal",
  "",
  "> [!NOTE]",
  "> Dates may move.",
  "",
  "| Step | Who |",
  "| --- | --- |",
  "| Price | Sales |",
].join("\n");

/** Each file a zip holds, by its name, as text: read from its local headers, inflated where deflated. */
const entriesOf = async (bytes: Uint8Array): Promise<Map<string, string>> => {
  const entries = new Map<string, string>();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  // Each local file header (PK\x03\x04), one after another.
  while (
    at + 30 <= bytes.length &&
    view.getUint32(at, true) === 0x04_03_4b_50
  ) {
    const method = view.getUint16(at + 8, true);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const extraLength = view.getUint16(at + 28, true);
    const start = at + 30 + nameLength + extraLength;
    const name = new TextDecoder().decode(
      bytes.subarray(at + 30, at + 30 + nameLength)
    );
    const data = bytes.slice(start, start + size);
    const text =
      method === 8
        ? // oxlint-disable-next-line no-await-in-loop -- one file after another, each where the one before ends
          await new Response(
            new Blob([data])
              .stream()
              .pipeThrough(new DecompressionStream("deflate-raw"))
          ).text()
        : new TextDecoder().decode(data);
    entries.set(name, text);
    at = start + size;
  }
  return entries;
};

describe(exportMarkdownToDocx, () => {
  it("writes the document as a Word file", async () => {
    const bytes = await exportMarkdownToDocx("Quarterly plan", SOURCE);
    const entries = await entriesOf(bytes);
    const words = entries.get("word/document.xml") ?? "";
    expect({
      zip: new TextDecoder().decode(bytes.subarray(0, 2)),
      types: entries.has("[Content_Types].xml"),
      numbering: entries.has("word/numbering.xml"),
      said: [
        "Quarterly plan",
        "revenue",
        "Hire two people",
        "Price it",
        "Ask legal",
        "Dates may move.",
        "Sales",
      ].filter((each) => !words.includes(each)),
      table: words.includes("<w:tbl>"),
      link: words.includes("<w:hyperlink"),
    }).toStrictEqual({
      zip: "PK",
      types: true,
      numbering: true,
      said: [],
      table: true,
      link: true,
    });
  });

  it("names the file after the document's title", () => {
    expect([docxNameOf("Plan: Q3/Q4"), docxNameOf("  ")]).toStrictEqual([
      "Plan  Q3 Q4.docx",
      "Document.docx",
    ]);
  });
});
