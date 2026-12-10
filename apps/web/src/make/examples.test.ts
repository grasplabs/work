import { describe, expect, it } from "vite-plus/test";

import { examplesFor, starterIdeaOf, starterIdeas } from "./examples.ts";

// The ideas to start from: Make something's, the organization's own
// processes first; and those the empty pages offer, each found by the key
// the address carries, only for what it makes.

/** The keys of the ideas for making `kind`. */
const keys = (kind: "app" | "workflow"): string[] =>
  starterIdeas[kind].map(({ key }) => key);

describe("the ideas to start from", () => {
  it("offers three, those of the processes the organization serves first", () => {
    expect({
      own: examplesFor(["i2r", null, "o2c"]).map(({ process }) => process),
      none: examplesFor([]).map(({ process }) => process),
    }).toStrictEqual({
      own: ["o2c", "i2r", "p2p"],
      none: ["p2p", "h2r", "r2r"],
    });
  });

  it("finds an idea by its key only for what it makes, each key once", () => {
    expect({
      app: starterIdeaOf("app", "quote-tracker")?.key,
      workflow: starterIdeaOf("workflow", "p2p")?.key,
      crossed: starterIdeaOf("workflow", "quote-tracker"),
      unknown: starterIdeaOf("app", "anything"),
      missing: starterIdeaOf("app", null),
      unique: [keys("app"), keys("workflow")].map(
        (each) => new Set(each).size === each.length
      ),
    }).toStrictEqual({
      app: "quote-tracker",
      workflow: "p2p",
      crossed: undefined,
      unknown: undefined,
      missing: undefined,
      unique: [true, true],
    });
  });
});
