import { describe, expect, it } from "vite-plus/test";

import { unquoted } from "../src/skills.ts";

describe(unquoted, () => {
  it("leaves out the lines that start with >, and keeps the rest as it is", () => {
    expect(
      unquoted("Say sorry.\n> We are sorry.\n\t > So are we.\nIf 3 > 2, stop.")
    ).toBe("Say sorry.\n\n\nIf 3 > 2, stop.");
  });
});
