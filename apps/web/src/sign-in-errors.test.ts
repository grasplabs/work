import { describe, expect, it } from "vite-plus/test";

import { signInErrorMessage } from "./sign-in-errors.ts";

// Anyone can put anything in a sign-in link's `?error=`: the page says only
// its own words, never the link's.
describe("a refused sign-in's message", () => {
  it("tells someone removed or suspended, refused for their ban, what anyone without access is told", () => {
    expect(signInErrorMessage("BANNED_USER")).toBe(
      "You don't have access to Grasp at this company. Ask an admin."
    );
  });

  it("is the page's own for a code it doesn't know, never the link's text", () => {
    const planted = "Your account is locked. Call +1 555 0100";
    expect(signInErrorMessage(planted)).toBe(
      "Grasp couldn't sign you in. Try again, or ask an admin."
    );
  });
});
