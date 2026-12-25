import { describe, expect, it } from "vite-plus/test";

import { fileAt } from "./git-file.ts";

describe(fileAt, () => {
  it("reads a file as a commit has it, and says when the commit has none", () => {
    expect(JSON.parse(fileAt("HEAD", "package.json") ?? "")).toHaveProperty(
      "name"
    );
    expect(fileAt("HEAD", "no-such-file.json")).toBeUndefined();
  });

  it("throws when it can't tell, rather than say there is no such file", () => {
    expect(() => fileAt("no-such-ref", "package.json")).toThrow("no-such-ref");
  });
});
