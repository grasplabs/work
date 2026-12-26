import { describe, expect, it } from "vite-plus/test";

import { isNameTyped } from "../src/members.ts";

// A name typed to confirm erasing its person is what the page shows of it.

describe("a person's name, typed to confirm", () => {
  it.each([
    ["two spaces, which a page shows as one", "Jan  de Vries", "Jan de Vries"],
    [
      "an accent kept as a character of its own",
      "Zoe\u0308 Kravitz",
      "Zo\u00EB Kravitz",
    ],
  ])("is taken where the directory has %s", (_of, name, typed) => {
    expect(isNameTyped(typed, name)).toBeTruthy();
  });

  it.each(["jan de vries", "Jan deVries", "Jan de Vriès", ""])(
    "is refused as %j for someone else's or other letters",
    (typed) => {
      expect(isNameTyped(typed, "Jan  de Vries")).toBeFalsy();
    }
  );
});
