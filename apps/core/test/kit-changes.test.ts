import changelog from "@grasp-os/app-kit/CHANGELOG.md";
import { describe, expect, it } from "vite-plus/test";

import { changesSince, kitSurface } from "../src/kit-changes.ts";

// The kit's changelog as the agent fixing a refused draft reads it
// (src/kit-changes.ts): the entries added since the kit its App last
// built against, newest first.

/** A changelog of three entries, the newest a change of behaviour alone. */
const written = `# The App kit's changelog

What changed, newest first.

## Cards draw no border

Surface: cccccccccccccccc

Behaviour: a Card has no border now.

## Button's xs size is sm

Surface: cccccccccccccccc

<Button size="xs"> → <Button size="sm">

## Starting point

Surface: bbbbbbbbbbbbbbbb

Nothing to change.
`;

/** The headings of what `surface` gets of `written`. */
const headingsSince = (surface: string): string[] | undefined =>
  changesSince(written, surface)
    ?.split("\n")
    .filter((line) => line.startsWith("## "));

describe("the kit's changelog", () => {
  it("names the entries above the newest that names a surface, all of them for one it never named, and none for the newest", () => {
    expect({
      starting: headingsSince("bbbbbbbbbbbbbbbb"),
      newest: headingsSince("cccccccccccccccc"),
      unknown: headingsSince("0000000000000000"),
    }).toStrictEqual({
      starting: ["## Cards draw no border", "## Button's xs size is sm"],
      newest: undefined,
      unknown: [
        "## Cards draw no border",
        "## Button's xs size is sm",
        "## Starting point",
      ],
    });
  });

  it("takes this release's kit surface from its newest entry", () => {
    expect(kitSurface).toBe(
      /^Surface: (?<hash>[0-9a-f]{16})$/mu.exec(changelog)?.groups?.hash
    );
  });
});
