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

const manifestSchema = z.looseObject({
  workers: z.looseObject({
    core: z.looseObject({
      modules: z.array(z.looseObject({ name: z.string() })),
      assets: z.looseObject({
        manifest: z.record(z.string(), z.looseObject({ hash: z.string() })),
      }),
      d1Databases: z.array(
        z.looseObject({
          migrations: z.array(z.looseObject({ sha256: z.string() })),
        })
      ),
    }),
  }),
});
type Manifest = z.infer<typeof manifestSchema>;

const golden = manifestSchema.parse(
  JSON.parse(
    readFileSync(
      path.join(import.meta.dirname, "testdata/golden-manifest.json"),
      "utf-8"
    )
  )
);

const run = (...args: string[]) =>
  spawnSync(process.execPath, [script, ...args], { encoding: "utf-8" });

/** Commit `n` as a release names it. */
const commit = (n: number) => ({
  commit: String(n).repeat(40).slice(0, 40),
  subject: `fix(web): merge ${String(n)}`,
});

/** `golden` with its core changed by `change`. */
const withCore = (change: (core: Manifest["workers"]["core"]) => void) => {
  const manifest = manifestSchema.parse(structuredClone(golden));
  change(manifest.workers.core);
  return manifest;
};

describe("a release build compared with the one its tests ran on", () => {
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

  /** What the merge queue keeps of the release in `dir`. */
  const kept = (dir: string): string => {
    const file = path.join(root, "tested", "manifest.json");
    expect(run("tested", dir, file).status).toBe(0);
    return file;
  };

  beforeEach(() => {
    root = mkdtempSync(path.join(tmpdir(), "grasp-os-release-digest-"));
  });

  afterEach(() => {
    rmSync(root, { force: true, recursive: true });
  });

  it("keeps no field the build gave itself, and agrees with a build of the commit whatever id and time it gave itself", () => {
    const tested = kept(release("tested", golden));
    const keptKeys = Object.keys(
      z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(tested, "utf-8")))
    );
    expect(keptKeys).not.toContain("releaseId");
    expect(keptKeys).not.toContain("createdAt");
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
    const result = run("compare", published, tested);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("is the one its tests ran on");
  });

  it("agrees with a build of the commit that names other commits: the queue's shallower history, or another first-parent line", () => {
    // The merge queue's checkout held one commit; main's fifty.
    const tested = kept(release("tested", { ...golden, commits: [commit(1)] }));
    const published = release("published", {
      ...golden,
      commits: Array.from({ length: 50 }, (_, index) => commit(index + 1)),
    });
    const keptKeys = Object.keys(
      z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(tested, "utf-8")))
    );

    expect({
      kept: keptKeys.includes("commits"),
      status: run("compare", published, tested).status,
    }).toStrictEqual({ kept: false, status: 0 });
  });

  it("refuses a build that ships a module, a migration, a static file, a setting or a commit apart, naming what differs and what to do", () => {
    const tested = kept(release("tested", golden));
    const apart: [Record<string, unknown>, string][] = [
      [
        withCore((core) => {
          core.modules.push({ name: "extra.js", sha256: "0".repeat(64) });
        }),
        "workers.core.modules[extra.js]: only in this build",
      ],
      [
        withCore((core) => {
          const [database] = core.d1Databases;
          const [migration] = database?.migrations ?? [];
          if (migration !== undefined) {
            migration.sha256 = "1".repeat(64);
          }
        }),
        "workers.core.d1Databases[DB].migrations[0000_fixture.sql].sha256:",
      ],
      [
        withCore((core) => {
          Reflect.deleteProperty(core.assets.manifest, "/index.html");
        }),
        "workers.core.assets.manifest[/index.html]: only in the tested build",
      ],
      [{ ...golden, compatibilityDate: "2026-09-16" }, "compatibilityDate:"],
      [{ ...golden, commit: "1".repeat(40) }, "commit:"],
      // A field no hash covers: a module's type, and the modules' order.
      [
        withCore((core) => {
          const [first] = core.modules;
          if (first !== undefined) {
            first.type = "data";
          }
        }),
        'workers.core.modules[0123abcd-0000_events.sql].type: "data" here, "text" tested',
      ],
      [
        withCore((core) => {
          core.modules.reverse();
        }),
        "workers.core.modules (order):",
      ],
    ];
    expect(
      apart.map(([manifest, line], index) => {
        const result = run(
          "compare",
          release(`apart-${index}`, manifest),
          tested
        );
        return [
          result.status,
          result.stderr.includes("Not published"),
          result.stderr.includes(line),
          result.stderr.includes('"Re-run all jobs"'),
        ];
      })
    ).toStrictEqual(apart.map(() => [1, true, true, true]));
  });

  it("fails when there is no tested release, or what there is isn't a release manifest", () => {
    const dir = release("published", golden);
    const notOne = path.join(root, "not-a-manifest.json");
    writeFileSync(notOne, '{"commit": "0"}\n');
    expect(
      [path.join(root, "missing.json"), notOne].map(
        (file) => run("compare", dir, file).status
      )
    ).toStrictEqual([1, 1]);
  });
});
