/**
 * Which changes leave core's tests out of a merge queue run
 * (test-reach.ts), and that core's tests indeed load nothing from the
 * folders it says they don't.
 */
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { changedSince, foldersCoreNeverLoads, reaches } from "./test-reach.ts";

const root = path.resolve(import.meta.dirname, "../..");

/** The files of a repository, by path from its root, and what is in each. */
interface Tree {
  readonly files: ReadonlySet<string>;
  readonly read: (file: string) => string;
}

const manifest = z.object({
  name: z.string().min(1),
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
  peerDependencies: z.record(z.string(), z.string()).default({}),
});

const parseManifest = (
  file: string,
  text: string
): z.infer<typeof manifest> => {
  try {
    return manifest.parse(JSON.parse(text));
  } catch (error) {
    throw new Error(`Could not read ${file}`, { cause: error });
  }
};

/** Where a file is in one of the folders core never loads. */
const isExcluded = (file: string): boolean =>
  foldersCoreNeverLoads.some((folder) => `${file}/`.startsWith(folder));

/**
 * The web app's build, which core's deployment and its build steps name.
 * Its tests answer with a frontend of their own (apps/core/test/test-run.ts).
 */
const webBuild = "apps/web/dist";

/** The relative paths a file names, in an import or any other string. */
const relativePath = /(?<=["'`/}])(?:\.{1,2}\/)+[\w@.()[\]/-]*/gu;

/** The workspace packages a file names as a module, whole or a part of one. */
const packageName = /(?<=["'`])@grasp-os\/[\w-]+(?=["'`/])/gu;

/** How a path in an import can leave the file's name off. */
const endings = ["", ".ts", ".tsx", ".js", ".mjs", "/index.ts", "/index.tsx"];

/**
 * What core's files, and every file they lead to, name in the folders core
 * never loads, as `<file>: <what it names>`. It starts from the files of
 * core and of each package core's manifest leads to. From there it follows
 * what the files name: a path to a single file outside those packages
 * leads to that file alone, and a package no manifest declares to all of
 * its files.
 */
const excludedLoads = ({ files, read }: Tree): string[] => {
  const packages = new Map(
    [...files]
      .filter((file) => path.posix.basename(file) === "package.json")
      .map((file) => {
        const { name, ...on } = parseManifest(file, read(file));
        const folder = `${path.posix.dirname(file)}/`;
        return [
          name,
          {
            folder,
            on: Object.values(on).flatMap((each) => Object.keys(each)),
          },
        ] as const;
      })
  );
  if (!packages.has("@grasp-os/core")) {
    throw new Error("Could not find @grasp-os/core in the workspace manifests");
  }
  const folders = [...packages.values()].map(({ folder }) => folder);
  const found = new Set<string>();
  const reachedFiles = new Set<string>();
  const reachedPackages = new Set<string>();
  const toRead: string[] = [];

  const reachFile = (file: string): void => {
    if (!reachedFiles.has(file)) {
      reachedFiles.add(file);
      toRead.push(file);
    }
  };
  const reachPackage = (name: string, by: string): void => {
    const reached = packages.get(name);
    if (reached === undefined || reachedPackages.has(name)) {
      return;
    }
    if (isExcluded(reached.folder)) {
      // Core's manifest names the web app only to deploy it.
      if (by !== "apps/core/package.json" || name !== "@grasp-os/web") {
        found.add(`${by}: ${name}`);
      }
      return;
    }
    reachedPackages.add(name);
    for (const file of files) {
      if (file.startsWith(reached.folder)) {
        reachFile(file);
      }
    }
    for (const each of reached.on) {
      reachPackage(each, `${reached.folder}package.json`);
    }
  };

  reachPackage("@grasp-os/core", "");
  for (let file = toRead.pop(); file !== undefined; file = toRead.pop()) {
    if (
      !/\.(?:[cm]?[jt]sx?|jsonc)$/u.test(file) ||
      // Generated from the wrangler configuration, which is read itself.
      file.endsWith("worker-configuration.d.ts")
    ) {
      continue;
    }
    const text = read(file);
    for (const [name] of text.matchAll(packageName)) {
      reachPackage(name, file);
    }
    // A build step's paths are from its package's folder, not its file's.
    const from = file;
    const bases = [
      path.posix.dirname(file),
      ...folders.filter((folder) => from.startsWith(folder)),
    ];
    for (const [relative] of text.matchAll(relativePath)) {
      for (const base of bases) {
        const to = path.posix.join(base, relative);
        if (isExcluded(to) && !to.startsWith(webBuild)) {
          found.add(`${file}: ${to}`);
        }
        const named = endings
          .map((ending) => `${to}${ending}`)
          .find((each) => files.has(each));
        if (named !== undefined && !isExcluded(named)) {
          reachFile(named);
        }
      }
    }
  }
  return [...found].toSorted();
};

/** This repository's committed files. */
const repository: Tree = {
  files: new Set(
    execFileSync("git", ["ls-files", "-z", "--", ":!scripts/testdata"], {
      cwd: root,
      encoding: "utf-8",
    })
      .split("\0")
      .filter((file) => file !== "")
  ),
  read: (file) => readFileSync(path.join(root, file), "utf-8"),
};

/** A repository of core, connect, the web app and ui, with `more` added. */
const treeWith = (more: Record<string, string>): Tree => {
  const files = new Map(
    Object.entries({
      "apps/core/package.json":
        '{ "name": "@grasp-os/core", "devDependencies": { "@grasp-os/web": "workspace:*" } }',
      "apps/core/build-steps/steps.ts": 'const dist = "../web/dist";',
      "apps/connect/package.json": '{ "name": "@grasp-os/connect" }',
      "apps/web/package.json": '{ "name": "@grasp-os/web" }',
      "apps/web/src/words.ts": "",
      "packages/ui/package.json": '{ "name": "@grasp-os/ui" }',
      ...more,
    })
  );
  return {
    files: new Set(files.keys()),
    read: (file) => files.get(file) ?? "",
  };
};

describe(reaches, () => {
  it("leaves core's tests out when every file is one core never loads", () => {
    const changed = ["apps/web/src/main.tsx", "e2e/chat.spec.ts"];
    expect(reaches(changed, "@grasp-os/core")).toBeFalsy();
    expect(reaches(changed, "@grasp-os/core:pages")).toBeFalsy();
    expect(reaches(changed, "@grasp-os/web")).toBeTruthy();
    expect(reaches(changed, "scripts")).toBeTruthy();
  });

  it("runs core's tests when any file is elsewhere", () => {
    for (const other of [
      "apps/core/src/index.ts",
      "packages/shared/src/rpc.ts",
      "pnpm-lock.yaml",
      "packages/ui-new/index.ts",
      ".github/workflows/ci.yml",
    ]) {
      expect(
        reaches(["apps/web/src/main.tsx", other], "@grasp-os/core")
      ).toBeTruthy();
    }
  });
});

describe(changedSince, () => {
  it("names a moved file at its old place and its new one", () => {
    const repo = mkdtempSync(path.join(tmpdir(), "test-reach-"));
    try {
      const git = (...args: string[]): void => {
        execFileSync(
          "git",
          [
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            ...args,
          ],
          { cwd: repo }
        );
      };
      mkdirSync(path.join(repo, "apps/core"), { recursive: true });
      mkdirSync(path.join(repo, "apps/web"), { recursive: true });
      writeFileSync(path.join(repo, "apps/core/words.ts"), "export {};\n");
      git("init", "--quiet");
      git("add", ".");
      git("commit", "--quiet", "-m", "before");
      renameSync(
        path.join(repo, "apps/core/words.ts"),
        path.join(repo, "apps/web/words.ts")
      );
      git("add", ".");
      git("commit", "--quiet", "-m", "after");

      const changed = changedSince("HEAD^1", repo);
      expect(changed).toStrictEqual([
        "apps/core/words.ts",
        "apps/web/words.ts",
      ]);
      expect(reaches(changed, "@grasp-os/core")).toBeTruthy();
    } finally {
      rmSync(repo, { recursive: true });
    }
  });

  it("is asked for what a queue entry changes: one commit, tested on its own", () => {
    // ci.yml compares an entry with its first parent. With merge commits
    // of several, or a run for a group's last entry alone, that parent
    // would no longer be what the untested change is against: then change
    // GRASP_CHANGED_SINCE there first.
    const { rules } = z
      .object({
        rules: z.array(
          z.object({
            type: z.string(),
            parameters: z.record(z.string(), z.unknown()).optional(),
          })
        ),
      })
      .parse(JSON.parse(repository.read(".github/rulesets/main.json")));
    expect(
      rules.find(({ type }) => type === "merge_queue")?.parameters
    ).toMatchObject({ merge_method: "SQUASH", grouping_strategy: "ALLGREEN" });
  });
});

describe("the folders core never loads", () => {
  it("are named by nothing core's tests lead to", () => {
    expect(excludedLoads(repository)).toStrictEqual([]);
  });

  it("are found through a package's name, declared or not", () => {
    expect(
      excludedLoads(
        treeWith({
          "apps/core/src/a.ts": 'import { words } from "@grasp-os/web/words";',
          "apps/core/src/b.ts": 'await import("@grasp-os/ui");',
        })
      )
    ).toStrictEqual([
      "apps/core/src/a.ts: @grasp-os/web",
      "apps/core/src/b.ts: @grasp-os/ui",
    ]);
  });

  it("are found through a file outside core's packages, not that file's neighbours", () => {
    expect(
      excludedLoads(
        treeWith({
          "apps/core/test/sign-in.ts": 'import "../../connect/test/broker.ts";',
          "apps/connect/test/broker.ts": 'export * from "./words";',
          "apps/connect/test/words.ts":
            'import { words } from "../../web/src/words.ts";',
          "apps/connect/test/other.ts": 'import "@grasp-os/ui";',
        })
      )
    ).toStrictEqual(["apps/connect/test/words.ts: apps/web/src/words.ts"]);
  });

  it("cannot be checked when core's manifest is missing or renamed", () => {
    const withoutCore: Tree = {
      files: new Set(["apps/web/package.json"]),
      read: () => '{ "name": "@grasp-os/web" }',
    };
    expect(() => excludedLoads(withoutCore)).toThrow(/@grasp-os\/core/u);
    expect(() =>
      excludedLoads(
        treeWith({
          "apps/core/package.json": '{ "name": "@grasp-os/other" }',
        })
      )
    ).toThrow(/@grasp-os\/core/u);
  });

  it("cannot be checked when a workspace manifest is unreadable", () => {
    expect(() =>
      excludedLoads(treeWith({ "apps/core/package.json": "{}" }))
    ).toThrow(/apps\/core\/package\.json/u);
    expect(() =>
      excludedLoads(treeWith({ "apps/core/package.json": "{" }))
    ).toThrow(/apps\/core\/package\.json/u);
    expect(() =>
      excludedLoads(treeWith({ "apps/web/package.json": "{}" }))
    ).toThrow(/apps\/web\/package\.json/u);
  });
});
