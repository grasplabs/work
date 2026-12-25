// How core's test builds are kept (prebuilt.ts, `keepPrebuilt`): by
// builders in processes of their own, as test runs and CI's test-caches
// job start them, each keeping what it built under its key.
import { spawn } from "node:child_process";
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { keepPrebuilt } from "./prebuilt.ts";

describe("core's test builds, kept", () => {
  let scratch = "";
  let root = "";
  let script = "";

  // The builders' script is written once, before any starts: written again
  // for each, it is empty for a moment, and a builder that reads it then
  // ends well having built nothing.
  beforeEach(() => {
    scratch = mkdtempSync(path.join(tmpdir(), "prebuilt-keep-"));
    root = path.join(scratch, "test-prebuilt");
    script = path.join(scratch, "builder.ts");
    writeFileSync(
      script,
      `import { appendFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { keepPrebuilt } from ${JSON.stringify(path.join(import.meta.dirname, "prebuilt.ts"))};
const [root, key, built] = process.argv.slice(2);
await keepPrebuilt(key, async (dir) => {
  appendFileSync(built, key + "\\n");
  writeFileSync(path.join(dir, "made"), key);
  await setTimeout(300);
}, root);
`
    );
  });

  afterEach(() => {
    rmSync(scratch, { recursive: true, force: true });
  });

  /**
   * A builder in a process of its own keeping `key` in `root`: its build
   * notes itself in `built` and takes a moment, so builders started
   * together overlap.
   */
  const builder = async (key: string, built: string): Promise<number> => {
    const child = spawn(process.execPath, [script, root, key, built], {
      stdio: "inherit",
    });
    const { promise, resolve } = Promise.withResolvers<number>();
    child.on("close", (code) => {
      resolve(code ?? -1);
    });
    return await promise;
  };

  it("keeps one build of each key when several builders of several keys run at once", async () => {
    const built = path.join(scratch, "built");
    writeFileSync(built, "");
    const keys = ["a", "a", "a", "b", "b", "c"];

    const exits = await Promise.all(
      keys.map(async (key) => await builder(key, built))
    );

    expect({
      exits,
      kept: readdirSync(root).toSorted(),
      made: ["a", "b", "c"].map((key) =>
        readFileSync(path.join(root, key, "made"), "utf-8")
      ),
      built: readFileSync(built, "utf-8")
        .split("\n")
        .filter(Boolean)
        .toSorted(),
      locks: readdirSync(`${root}-locks`),
    }).toStrictEqual({
      exits: [0, 0, 0, 0, 0, 0],
      kept: ["a", "b", "c"],
      made: ["a", "b", "c"],
      built: ["a", "b", "c"],
      locks: [],
    });
  });

  it("keeps nothing of a build that fails", async () => {
    await expect(
      keepPrebuilt(
        "a",
        async (dir) => {
          writeFileSync(path.join(dir, "half"), "");
          await Promise.resolve();
          throw new Error("The build failed.");
        },
        root
      )
    ).rejects.toThrow("The build failed.");
    expect(readdirSync(root)).toStrictEqual([]);
  });
});
