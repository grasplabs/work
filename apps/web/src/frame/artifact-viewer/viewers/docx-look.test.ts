import { describe, expect, it } from "vite-plus/test";

import { alignedLists, inTheDark, unbroken } from "./docx-look.ts";

/** How each colour reads in the dark: what it is made from. */
const from = (css: string): string[] =>
  [
    ...css.matchAll(/light-dark\((?<paper>[^,]+), oklch\(from (?<same>\S+) /gu),
  ].map(({ groups }) => groups?.same ?? "");

describe("a Word file's look on the page", () => {
  it("has a like in the dark for each colour of paper, in words, grounds and lines", () => {
    expect(
      from(
        inTheDark(
          ".docx { color: black; } p { background-color: #F4F4F2; border-top: 0.50pt solid #C9C9C5 } i { --docx-accent1-color: #4472C4; color: yellow; }"
        )
      )
    ).toStrictEqual(["black", "#F4F4F2", "#C9C9C5", "#4472C4", "yellow"]);
  });

  it("leaves what is no colour of its own as it is, and turns nothing twice", () => {
    const plain =
      "p { color: inherit; background: transparent; border: none; color: var(--docx-accent1-color); content: '#fff'; }";
    expect(inTheDark(plain)).toBe(plain);
    const once = inTheDark("p { color: #1A1A1A; }");
    expect(inTheDark(once)).toBe(once);
  });

  it("breaks no word by itself, and sets a list's next lines under its words", () => {
    expect(unbroken(".docx { hyphens: auto; }")).toBe(
      ".docx { hyphens: manual; }"
    );
    expect(
      alignedLists(
        "p.docx-num-2-0 {\n  display: list-item;\n  text-indent: -18.00pt;\n}"
      )
    ).toContain("p.docx-num-2-0:before { display: inline-block;");
  });
});
