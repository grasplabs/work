import changelog from "@grasp-os/app-kit/CHANGELOG.md";
import { describe, expect, it } from "vite-plus/test";

import { entriesSince, kitEntries } from "../src/apps/versions/kit-changes.ts";

// The kit's changelog as the agent fixing a refused draft reads it
// (src/apps/versions/kit-changes.ts): the entries added since its App last
// built, newest first, bounded.

/** A changelog of `headings`' entries, newest first, each `body` long. */
const changelogOf = (headings: readonly string[], body = "Nothing.") =>
  [
    "# The App kit's changelog",
    "What changed, newest first.",
    ...headings.map(
      (heading) => `## ${heading}\n\nSurface: cccccccccccccccc\n\n${body}`
    ),
  ].join("\n\n");

/** The headings and the last line of what `then` gets of `text`. */
const toldOf = (text: string, then: number) => {
  const told = entriesSince(text, then)?.split("\n");
  return told === undefined
    ? undefined
    : {
        headings: told.filter((line) => line.startsWith("## ")),
        last: told.at(-1),
      };
};

describe("the kit's changelog", () => {
  it("names the entries added since a build, a change of behaviour alone among them, and none when nothing was", () => {
    // The newest two were added after a build that saw one entry: the
    // newest a change of behaviour alone, naming the surface below it.
    const written = changelogOf([
      "Cards draw no border",
      "Button's xs size is sm",
      "Starting point",
    ]);

    expect({
      since1: toldOf(written, 1),
      since3: toldOf(written, 3),
    }).toStrictEqual({
      since1: {
        headings: ["## Cards draw no border", "## Button's xs size is sm"],
        last: "Nothing.",
      },
      since3: undefined,
    });
  });

  it("names at most the newest ten, and no more than about 8,000 characters past the newest, saying how many older were left out", () => {
    const many = changelogOf(
      Array.from({ length: 14 }, (_, at) => `Change ${14 - at}`)
    );
    const long = changelogOf(
      Array.from({ length: 4 }, (_, at) => `Long ${4 - at}`),
      "x".repeat(3000)
    );

    expect({
      many: toldOf(many, 0),
      long: toldOf(long, 0),
    }).toStrictEqual({
      many: {
        headings: Array.from({ length: 10 }, (_, at) => `## Change ${14 - at}`),
        last: "4 older entries left out.",
      },
      long: {
        headings: ["## Long 4", "## Long 3"],
        last: "2 older entries left out.",
      },
    });
  });

  it("records how many entries this release's changelog has", () => {
    expect(kitEntries).toBe(changelog.match(/^## /gmu)?.length);
  });
});
