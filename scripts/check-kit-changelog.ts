/**
 * The App kit's changelog against its surface report, both in
 * packages/app-kit: the compiler's build writes kit.api.md, what an App
 * page can import from the kit; CHANGELOG.md says, newest first, what
 * changed in it and what an App on an older kit must change. Each entry
 * names the report it describes by its hash, so a report that changed
 * with no new entry fails here, with the hash the new entry names. That
 * the report is the one the build writes, CI's release job checks
 * (ci.yml).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";

import { fromMarkdown } from "mdast-util-from-markdown";

const kit = path.join(import.meta.dirname, "../packages/app-kit");
const reportFile = "packages/app-kit/kit.api.md";
const changelogFile = "packages/app-kit/CHANGELOG.md";

/** The hash an entry names its report by. */
export const surfaceHash = (report: string): string =>
  createHash("sha256").update(report).digest("hex").slice(0, 16);

/** A Markdown node, as far as this reads it. */
interface MarkdownNode {
  readonly type: string;
  readonly depth?: number;
  readonly value?: string;
  readonly children?: readonly MarkdownNode[];
}

/** A node's text, its inline code's included. */
const textOf = (node: MarkdownNode): string =>
  node.value ?? (node.children ?? []).map(textOf).join("");

const entryHeading = /^(?<number>\d+)\. \S/u;
const surfaceLine = /^Surface: (?<hash>[0-9a-f]{16})$/u;

/**
 * What is wrong with `changelog` for `report`: its entries (`## <n>. …`)
 * must count down to 1, each name its report (`Surface: <hash>`), and the
 * newest name this one.
 */
export const kitChangelogErrors = (
  report: string,
  changelog: string
): string[] => {
  const entries: { heading: string; number?: number; hashes: string[] }[] = [];
  const { children }: { children: readonly MarkdownNode[] } =
    fromMarkdown(changelog);
  for (const node of children) {
    if (node.type === "heading" && node.depth === 2) {
      const heading = textOf(node);
      const number = entryHeading.exec(heading)?.groups?.number;
      entries.push({
        heading,
        ...(number === undefined ? {} : { number: Number(number) }),
        hashes: [],
      });
    } else if (node.type === "paragraph") {
      const hash = surfaceLine.exec(textOf(node))?.groups?.hash;
      if (hash !== undefined) {
        entries.at(-1)?.hashes.push(hash);
      }
    }
  }
  const errors = entries.flatMap(({ heading, number, hashes }, index) => [
    ...(number === entries.length - index
      ? []
      : [
          `"${heading}" should be "${entries.length - index}. …": entries count down to 1, the newest on top.`,
        ]),
    ...(hashes.length === 1
      ? []
      : [
          `"${heading}" needs one line "Surface: <hash>", the hash of the report it describes.`,
        ]),
  ]);
  const hash = surfaceHash(report);
  const [newest] = entries;
  if (newest?.hashes[0] !== hash) {
    errors.push(
      `${reportFile} changed since the newest entry of ${changelogFile}. Add entry ${entries.length + 1} on top, with "Surface: ${hash}", saying what an App on the kit before must change (the format is at the top of the changelog).`
    );
  }
  return errors;
};

if (import.meta.main) {
  const errors = kitChangelogErrors(
    readFileSync(path.join(kit, "kit.api.md"), "utf-8"),
    readFileSync(path.join(kit, "CHANGELOG.md"), "utf-8")
  );
  if (errors.length > 0) {
    console.error(errors.join("\n"));
    process.exit(1);
  }
}
