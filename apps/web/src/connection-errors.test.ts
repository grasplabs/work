import { describe, expect, it } from "vite-plus/test";

import { connectionErrorMessage } from "./connection-errors.ts";

// Anyone can put anything in a link's `?connectionError=`: the page says
// its words for a known code, or its own words, never the link's.
describe("a connecting flow's failure message", () => {
  it("is the page's words for a known code", () => {
    expect(connectionErrorMessage("connection.flow_invalid")).toBe(
      "This connection attempt can't be finished. Try connecting again."
    );
  });

  it("never takes another family's words from a link, nor the generic line", () => {
    expect([
      connectionErrorMessage("member.not_found"),
      connectionErrorMessage("internal.unexpected"),
    ]).toStrictEqual([
      "The connection didn't finish because of a problem on Grasp's side. Try connecting again.",
      "The connection didn't finish because of a problem on Grasp's side. Try connecting again.",
    ]);
  });

  it("is the page's own for a code it doesn't know, never the link's text", () => {
    expect(connectionErrorMessage("<b>click here</b>")).toBe(
      "The connection didn't finish because of a problem on Grasp's side. Try connecting again."
    );
  });
});
