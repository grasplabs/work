// @vitest-environment happy-dom
import { describe, expect, it } from "vite-plus/test";

import { tabOn } from "../testing/test-core.ts";
import { forget, keep, keptAs, ofTeammate } from "./unsent-drafts.ts";

// What is half written goes with the customer it was for, whose address the
// form keeps as it was typed.

describe("what a person wrote and nobody has yet", () => {
  it("goes with a customer's data however their address was typed, and nobody else's", () => {
    const core = tabOn({});
    const theirs = ofTeammate("tm-ada", "request");
    const others = ofTeammate("tm-ada", "other");
    keep(core, theirs, { to: " Buyer@X.example", task: "Ask about the order" });
    keep(core, others, { to: "seller@x.example", task: "Ask about the price" });

    forget(core, "tm-ada", "buyer@x.example");

    expect({
      theirs: keptAs(core, theirs),
      others: keptAs(core, others),
    }).toStrictEqual({
      theirs: undefined,
      others: { to: "seller@x.example", task: "Ask about the price" },
    });
  });
});
