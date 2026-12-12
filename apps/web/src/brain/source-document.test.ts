import { describe, expect, it } from "vite-plus/test";

import {
  markdownFileName,
  markdownOfDocument,
  splitSourceDocument,
} from "./source-document.ts";

// A source's text as one title and its body: core starts an upload's text
// with its file's name, and a document Grasp saved repeats its title as
// its first heading; the page shows the title once, and saves it so the
// next version reads the same.

describe(splitSourceDocument, () => {
  it("shows a Word file's title once: its file's name goes, and the line saying its stem is the title", () => {
    expect(
      [
        "AI and data guideline.docx\n\nAI and data guideline\n\nUse AI with care.",
        "AI and data guideline.docx\n\n# AI and data guideline\n\nUse AI with care.",
        "AI and data guideline.docx\n\n**AI and data guideline**\n\nUse AI with care.",
      ].map((text) => splitSourceDocument(text, "AI and data guideline.docx"))
    ).toStrictEqual(
      Array.from({ length: 3 }, () => ({
        heading: "AI and data guideline",
        body: "Use AI with care.",
        fileName: "AI and data guideline.docx",
      }))
    );
  });

  it("keeps a first heading that says something else in the body, under the file's stem", () => {
    expect(
      splitSourceDocument("Notes.md\n\n# Agenda\n\n- One", "Notes.md")
    ).toStrictEqual({
      heading: "Notes",
      body: "# Agenda\n\n- One",
      fileName: "Notes.md",
    });
  });

  it("reads a document it saved back as it was written", () => {
    const heading = "Expense policy";
    const body = "## Travel\n\nBook economy.";
    const name = markdownFileName(heading, "Untitled document");
    // As core keeps it: the file's name, a blank line, then its text.
    const kept = `${name}\n\n${markdownOfDocument(heading, body)}`;

    expect({ name, read: splitSourceDocument(kept, name) }).toStrictEqual({
      name: "Expense policy.md",
      read: { heading, body, fileName: name },
    });
  });

  it("names a file after its title without what a file's name may not hold, else after the fallback", () => {
    expect(
      ["Q3 / Q4 #plans", "  ", "#"].map((heading) =>
        markdownFileName(heading, "Untitled document")
      )
    ).toStrictEqual([
      "Q3 Q4 plans.md",
      "Untitled document.md",
      "Untitled document.md",
    ]);
  });
});
