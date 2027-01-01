import { describe, expect, it } from "vite-plus/test";

import { quoteOf } from "../composer/quote.ts";
import { askedAbout } from "./about-file.tsx";

describe("a question about a document", () => {
  it("names the file first, before what else it quotes, and keeps the words", () => {
    expect(quoteOf(askedAbout("Make it shorter.", "Plan.docx"))).toStrictEqual({
      quote: "📄 Plan.docx",
      words: "Make it shorter.",
    });
    const both = quoteOf(
      askedAbout("> We open in May.\n\nIs that so?", "Plan.docx")
    );
    expect(both.words).toBe("Is that so?");
    expect(both.quote?.split("\n")[0]).toBe("📄 Plan.docx");
    expect(both.quote).toContain("We open in May.");
  });
});
