import { describe, expect, it } from "vite-plus/test";

import { latestThoughtTitle } from "./thoughts.ts";

const thought = (text: string, streaming = true) => ({
  kind: "thought" as const,
  text,
  streaming,
});

describe(latestThoughtTitle, () => {
  it("gives the newest whole title of the thought still arriving, as plain words", () => {
    expect([
      latestThoughtTitle([
        thought(
          "**Reading the question**\n\nFirst.\n\n**Comparing `options`:**"
        ),
      ]),
      // The next one, its end not here yet.
      latestThoughtTitle([thought("**Comparing options**\n\nSo.\n\n**Writ")]),
      latestThoughtTitle([
        thought("**Comparing options**\n\n```md\n**Not a title**\n```\n"),
      ]),
      latestThoughtTitle([
        thought(
          "**Considering how each of the workspace tools handles permissions**"
        ),
      ]),
    ]).toStrictEqual([
      "Comparing options",
      "Comparing options",
      "Comparing options",
      "Considering how each of the workspace tools handles…",
    ]);
  });

  it("gives none without a title, nor once the thought is whole", () => {
    expect([
      latestThoughtTitle([]),
      latestThoughtTitle([thought("Two and **two** make four.")]),
      latestThoughtTitle([thought("**Comparing options**", false)]),
    ]).toStrictEqual([undefined, undefined, undefined]);
  });
});
