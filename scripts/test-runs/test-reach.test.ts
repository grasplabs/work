/**
 * Which changes leave core's tests out of a merge queue run
 * (test-reach.ts), and that core's tests indeed load nothing from the
 * folders it says they don't.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { foldersCoreNeverLoads, reaches } from "./test-reach.ts";

const root = path.resolve(import.meta.dirname, "../..");

const filesIn = (...folders: string[]): string[] =>
  execFileSync("git", ["ls-files", "-z", "--", ...folders], {
    cwd: root,
    encoding: "utf-8",
  })
    .split("\0")
    .filter((file) => file !== "");

const read = (file: string): string =>
  readFileSync(path.join(root, file), "utf-8");

const manifest = z.object({
  name: z.string(),
  dependencies: z.record(z.string(), z.string()).default({}),
  devDependencies: z.record(z.string(), z.string()).default({}),
  peerDependencies: z.record(z.string(), z.string()).default({}),
});

/** The workspace's packages and apps by name: their folder, and what they depend on. */
const workspace = new Map(
  filesIn("apps", "packages")
    .filter((file) => path.basename(file) === "package.json")
    .map((file) => {
      const { name, ...on } = manifest.parse(JSON.parse(read(file)));
      return [
        name,
        {
          folder: `${path.dirname(file)}/`,
          on: Object.values(on).flatMap((each) => Object.keys(each)),
        },
      ] as const;
    })
);

/**
 * The folders of core and all it depends on, directly or not. Without the
 * web app, which core depends on only to be deployed with its build: its
 * tests answer with a frontend of their own (apps/core/test/test-run.ts).
 */
const coresFolders = (): string[] => {
  const seen = new Set<string>();
  const visit = (name: string): void => {
    const found = workspace.get(name);
    if (found === undefined || seen.has(name) || name === "@grasp-os/web") {
      return;
    }
    seen.add(name);
    for (const each of found.on) {
      visit(each);
    }
  };
  visit("@grasp-os/core");
  return [...seen].map((name) => workspace.get(name)?.folder ?? "");
};

/** The web app's build, which core's deployment and its build steps name. */
const webBuild = "apps/web/dist";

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

describe("the folders core never loads", () => {
  it("hold nothing core or what it depends on is made of", () => {
    const folders = coresFolders();
    expect(folders).toContain("apps/core/");
    expect(folders).toContain("packages/shared/");
    expect(
      folders.filter((folder) => foldersCoreNeverLoads.includes(folder))
    ).toStrictEqual([]);
  });

  it("are read by no path in them", () => {
    const named = filesIn(...coresFolders())
      .filter((file) => /\.(?:[cm]?[jt]sx?|jsonc?)$/u.test(file))
      .flatMap((file) =>
        [...read(file).matchAll(/["'`](?<to>(?:\.\.\/)+[^"'`\s$]*)/gu)]
          .map(({ groups }) =>
            path.posix.join(path.posix.dirname(file), groups?.to ?? "")
          )
          .filter(
            (to) =>
              foldersCoreNeverLoads.some((folder) =>
                `${to}/`.startsWith(folder)
              ) && !to.startsWith(webBuild)
          )
          .map((to) => `${file}: ${to}`)
      );
    expect(named).toStrictEqual([]);
  });
});
