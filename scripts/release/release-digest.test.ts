import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

// Two builds of one commit, the merge queue's that its e2e stack ran on
// and main's that is published, compared as CI compares them: by the
// script, on the release directories release:build writes.

const script = path.join(import.meta.dirname, "release-digest.ts");

const golden = z
  .record(z.string(), z.unknown())
  .parse(
    JSON.parse(
      readFileSync(
        path.join(import.meta.dirname, "testdata/golden-manifest.json"),
        "utf-8"
      )
    )
  );

const digestOf = (dir: string) =>
  spawnSync(process.execPath, [script, dir], { encoding: "utf-8" });

const compared = (dir: string, digestFile: string) =>
  spawnSync(process.execPath, [script, dir, digestFile], {
    encoding: "utf-8",
  });

describe("a release build's digest", () => {
  let root = "";

  /** A release directory holding `manifest`, written as `text` makes it. */
  const release = (
    name: string,
    manifest: Record<string, unknown>,
    text = (value: Record<string, unknown>) =>
      `${JSON.stringify(value, null, 2)}\n`
  ): string => {
    const dir = path.join(root, name);
    mkdirSync(dir);
    writeFileSync(path.join(dir, "manifest.json"), text(manifest));
    return dir;
  };

  /** The digest file of the release in `dir`, as the merge queue keeps it. */
  const kept = (dir: string): string => {
    const printed = digestOf(dir);
    expect(printed.status).toBe(0);
    const file = path.join(root, `${path.basename(dir)}.digest`);
    writeFileSync(file, printed.stdout);
    return file;
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "grasp-os-release-digest-"));
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it("is the same for two builds of a commit, whatever id and time each gave itself", () => {
    const tested = kept(release("tested", golden));
    const published = release(
      "published",
      {
        ...golden,
        releaseId: "dev-tp9tmt",
        createdAt: "2026-11-29T16:00:00.000Z",
      },
      // Another key order and layout: the digest reads the fields.
      (value) =>
        JSON.stringify(Object.fromEntries(Object.entries(value).toReversed()))
    );
    const result = compared(published, tested);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain(readFileSync(tested, "utf-8").trim());
  });

  it("refuses a build that ships a file, a setting or a commit apart", () => {
    const tested = kept(release("tested", golden));
    const assets = Object.entries(
      z.record(z.string(), z.unknown()).parse(golden.assets)
    );
    const [first] = assets;
    const apart = [
      // A static file with other bytes.
      {
        ...golden,
        assets: Object.fromEntries([
          ["00000000000000000000000000000000", first?.[1]],
          ...assets.slice(1),
        ]),
      },
      // Another compatibility date: no blob changes, the Worker does.
      { ...golden, compatibilityDate: "2026-09-16" },
      // Another commit's build.
      { ...golden, commit: "1".repeat(40) },
    ];
    expect(
      apart.map((manifest, index) => {
        const result = compared(release(`apart-${index}`, manifest), tested);
        return [result.status, result.stderr.includes("not published")];
      })
    ).toStrictEqual([
      [1, true],
      [1, true],
      [1, true],
    ]);
  });

  it("fails on a digest file that holds no digest", () => {
    const dir = release("published", golden);
    const file = path.join(root, "empty.digest");
    writeFileSync(file, "\n");
    expect(compared(dir, file).status).not.toBe(0);
  });
});
