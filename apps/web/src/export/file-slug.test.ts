import { describe, expect, it } from "vite-plus/test";

import { fileSlug } from "./file-slug.ts";

describe(fileSlug, () => {
  it("keeps a title's letters without their accents, and falls back when it has none", () => {
    expect(
      ["Crème Brûlée B.V.", "Ökologie: 9:00", "会议", "…"].map((title) =>
        fileSlug(title, "memories")
      )
    ).toStrictEqual(["creme-brulee-b-v", "okologie-9-00", "会议", "memories"]);
  });

  it("cuts a long title, and never at a dash", () => {
    expect(fileSlug(`${"a".repeat(59)} long`, "x")).toBe("a".repeat(59));
  });
});
