import { describe, expect, it } from "vite-plus/test";

import { kitChangelogError, surfaceHash } from "./check-kit-changelog.ts";

// The changelog as a contributor writes it, against the report the build
// wrote: what the check lets through, and what it says to do otherwise.

const before =
  "declare function Button(props: { variant?: 'default' }): JSX.Element;\n";
const after =
  "declare function Button(props: { tone?: 'default' }): JSX.Element;\n";

const changelog = (...entries: string[]): string =>
  ["# The App kit's changelog", "Each entry: …", ...entries].join("\n\n");

const first = `## Starting point\n\nSurface: ${surfaceHash(before)}\n\nNothing to change.`;

describe(kitChangelogError, () => {
  it("refuses a changed report with no new entry, naming the hash to add", () => {
    expect(kitChangelogError(after, changelog(first))).toBe(
      `packages/app-kit/kit.api.md changed since the newest entry of packages/app-kit/CHANGELOG.md. Add an entry on top, with "Surface: ${surfaceHash(after)}", saying what an App must change (the format is at the top of the changelog).`
    );
  });

  it("takes the new entry on top", () => {
    const renamed = [
      "## Button's variant is its tone",
      `Surface: ${surfaceHash(after)}`,
      '```tsx\n// Before\n<Button variant="default" />\n// After\n<Button tone="default" />\n```',
    ].join("\n\n");
    expect(kitChangelogError(after, changelog(renamed, first))).toBeUndefined();
  });
});
