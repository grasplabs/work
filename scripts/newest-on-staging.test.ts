import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

/** What the script prints for `commit`, of a main of `new`, `mid` and `old`, once staging was `given` these. */
const newest = (commit: string, given: string[]): string => {
  const bin = mkdtempSync(path.join(tmpdir(), "newest-on-staging-"));
  const gh = path.join(bin, "gh");
  writeFileSync(
    gh,
    `#!/bin/sh\ncase "$2" in *deployments*) echo '${JSON.stringify(given)}' ;; *) echo '["new","mid","old"]' ;; esac\n`
  );
  chmodSync(gh, 0o755);
  return execFileSync("bash", ["scripts/newest-on-staging.sh"], {
    encoding: "utf-8",
    env: {
      PATH: `${bin}:${process.env.PATH}`,
      GITHUB_REPOSITORY: "o/r",
      GITHUB_SHA: commit,
    },
  }).trim();
};

describe("newest-on-staging.sh", () => {
  it("lets a push go on though main moved past it, until staging was given a newer commit", () => {
    expect(newest("mid", ["mid", "old"])).toBe("mid");
    // A re-run of an older push, also after another one of those.
    expect(newest("old", ["old", "mid", "old"])).toBe("mid");
    // A commit that isn't among main's newest is never taken for the newest.
    expect(() => newest("gone", ["gone"])).toThrow("Command failed");
  });
});
