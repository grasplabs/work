import { describe, expect, it } from "vite-plus/test";

import { kitChangelogErrors, surfaceHash } from "./check-kit-changelog.ts";

// The changelog as a contributor writes it, against the report the build
// wrote: what the check lets through, and what it says to do otherwise.

const before =
  "declare function Button(props: { variant?: 'default' }): JSX.Element;\n";
const after =
  "declare function Button(props: { tone?: 'default' }): JSX.Element;\n";

const changelog = (...entries: string[]): string =>
  ["# The App kit's changelog", "Each entry: …", ...entries].join("\n\n");

const first = `## 1. Starting point\n\nSurface: ${surfaceHash(before)}\n\nNothing to change.`;

describe(kitChangelogErrors, () => {
  it("takes a changelog whose newest entry names the report", () => {
    expect(kitChangelogErrors(before, changelog(first))).toStrictEqual([]);
  });

  it("refuses a changed report with no new entry, naming the entry to add", () => {
    expect(kitChangelogErrors(after, changelog(first))).toStrictEqual([
      `packages/app-kit/kit.api.md changed since the newest entry of packages/app-kit/CHANGELOG.md. Add entry 2 on top, with "Surface: ${surfaceHash(after)}", saying what an App on the kit before must change (the format is at the top of the changelog).`,
    ]);
  });

  it("takes the new entry, and one for behaviour alone with the same report", () => {
    const renamed = [
      "## 2. Button's variant is its tone",
      `Surface: \`${surfaceHash(after)}\``,
      '```tsx\n// Before\n<Button variant="default" />\n// After\n<Button tone="default" />\n```',
    ].join("\n\n");
    const behaviour = `## 3. Button's default tone is darker\n\nSurface: ${surfaceHash(after)}\n\nBehaviour: the default tone draws darker; nothing to change.`;
    expect(
      kitChangelogErrors(after, changelog(behaviour, renamed, first))
    ).toStrictEqual([]);
  });

  it("reads entries as Markdown: a hash in a code block names no report", () => {
    const quoted = `## 2. Button's variant is its tone\n\n\`\`\`text\nSurface: ${surfaceHash(after)}\n\`\`\``;
    expect(kitChangelogErrors(after, changelog(quoted, first))).toContain(
      `"2. Button's variant is its tone" needs one line "Surface: <hash>", the hash of the report it describes.`
    );
  });

  it("refuses entries that don't count down to 1", () => {
    const skipped = `## 3. Button's variant is its tone\n\nSurface: ${surfaceHash(after)}`;
    expect(kitChangelogErrors(after, changelog(skipped, first))).toStrictEqual([
      `"3. Button's variant is its tone" should be "2. …": entries count down to 1, the newest on top.`,
    ]);
  });
});
