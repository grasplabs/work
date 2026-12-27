/**
 * The App kit's changelog against its surface report, both in
 * packages/app-kit: the compiler's build writes kit.api.md, what an App
 * page can import from the kit; CHANGELOG.md says, newest first, what
 * changed in it and what an App must change. The newest entry names the
 * report it describes by its hash, so a report that changed with no new
 * entry fails here, with the hash the new entry names. That the report
 * is the one the build writes, CI's e2e-build job checks in the merge
 * queue (ci.yml).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const reportFile = "packages/app-kit/kit.api.md";
const changelogFile = "packages/app-kit/CHANGELOG.md";

/** The hash an entry names its report by. */
export const surfaceHash = (report: string): string =>
  createHash("sha256").update(report).digest("hex").slice(0, 16);

/** The newest entry's `Surface:` line: the first in the changelog. */
const surfaceLine = /^Surface: (?<hash>[0-9a-f]{16})$/mu;

/** What is wrong with `changelog` for `report`, if anything. */
export const kitChangelogError = (
  report: string,
  changelog: string
): string | undefined => {
  const hash = surfaceHash(report);
  return surfaceLine.exec(changelog)?.groups?.hash === hash
    ? undefined
    : `${reportFile} changed since the newest entry of ${changelogFile}. Add an entry on top, with "Surface: ${hash}", saying what an App must change (the format is at the top of the changelog).`;
};

if (import.meta.main) {
  const root = path.join(import.meta.dirname, "../..");
  const missing = [
    [reportFile, "build it (node packages/compiler/build.ts) and commit it"],
    [changelogFile, "restore it"],
  ].filter(([file = ""]) => !existsSync(path.join(root, file)));
  const error =
    missing.length > 0
      ? missing.map(([file, fix]) => `${file} is missing: ${fix}.`).join("\n")
      : kitChangelogError(
          readFileSync(path.join(root, reportFile), "utf-8"),
          readFileSync(path.join(root, changelogFile), "utf-8")
        );
  if (error !== undefined) {
    console.error(error);
    process.exit(1);
  }
}
