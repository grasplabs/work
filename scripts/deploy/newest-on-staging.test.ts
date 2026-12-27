import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

/** What the script prints for `commit`, of a main of `new`, `mid` and `old`, once staging was `given` these (and optionally `older` deployments past page 1). */
const newest = (
  commit: string,
  given: string[],
  older: string[] = []
): string => {
  const bin = mkdtempSync(path.join(tmpdir(), "newest-on-staging-"));
  const gh = path.join(bin, "gh");
  const all = [...given, ...older];
  writeFileSync(
    gh,
    `#!/bin/sh
case "$2" in
  *"deployments?environment=staging&sha="*)
    sha=\${2#*sha=}
    sha=\${sha%%&*}
    jq -cn --arg sha "$sha" --argjson all '${JSON.stringify(all)}' '[ $all[] | select(. == $sha) ] | length'
    ;;
  *deployments*)
    echo '${JSON.stringify(given)}'
    ;;
  *)
    echo '["new","mid","old"]'
    ;;
esac
`
  );
  chmodSync(gh, 0o755);
  return execFileSync("bash", ["scripts/deploy/newest-on-staging.sh"], {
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
    expect({
      head: newest("new", []),
      first: newest("mid", []),
      same: newest("mid", ["mid", "old"]),
      // A re-run of an older push, also after another one of those.
      rerun: newest("old", ["old", "mid", "old"]),
      // A newer commit pushed past page 1 by 100 older deployments still blocks an older push.
      evicted: newest(
        "old",
        Array.from({ length: 100 }, () => "old"),
        ["mid"]
      ),
      // Non-main SHAs filling page 1 do not block when no newer commit was deployed.
      nonMain: newest(
        "mid",
        Array.from({ length: 100 }, () => "other")
      ),
    }).toStrictEqual({
      head: "new",
      first: "mid",
      same: "mid",
      rerun: "mid",
      evicted: "mid",
      nonMain: "mid",
    });
    // A commit that isn't among main's newest, or an empty SHA, fails closed.
    expect(() => newest("gone", ["gone"])).toThrow("Command failed");
    expect(() => newest("", ["mid"])).toThrow("Command failed");
  });
});
