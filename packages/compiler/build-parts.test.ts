import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { claimsOf } from "./build-kit.ts";
import { pruneReleases } from "./build-release.ts";
import { exportTarget } from "./build-sources.ts";
import { compilerAssets } from "./src/kit.ts";

// The build's own rules, each without a build: what an import names of a
// package, which file of the kit a module goes in, and which releases stay.

/** A file of the kit with one entry. */
const file = (name: string) => ({
  name,
  members: [{ specifier: name, id: `/${name}.ts` }],
});

/** That file as a bundler splits it: the modules in it, and the files it imports. */
const chunk = (name: string, moduleIds: string[], imports: string[] = []) =>
  // SAFETY: the part of a bundler's file `claimsOf` reads.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  ({ fileName: `${name}.js`, moduleIds, imports }) as Parameters<
    typeof claimsOf
  >[1][number];

describe("a package's export", () => {
  const exported = {
    ".": "./src/index.ts",
    "./form": "./src/form.tsx",
    "./components/*": "./src/components/*.tsx",
    "./styles.css": { style: "./src/styles.css" },
  };

  it("is found by its own key, or by the pattern that covers it", () => {
    expect(
      [".", "./form", "./components/button"].map((subpath) =>
        exportTarget(exported, subpath)
      )
    ).toStrictEqual([
      "./src/index.ts",
      "./src/form.tsx",
      "./src/components/button.tsx",
    ]);
  });

  it("is none for a path no key covers, one JavaScript's objects have, or a stylesheet", () => {
    expect(
      ["./lib/button", "constructor", "./styles.css"].map((subpath) =>
        exportTarget(exported, subpath)
      )
    ).toStrictEqual([undefined, undefined, undefined]);
  });
});

describe("the kit's files", () => {
  it("hold each module once, in the first that imports it at once, through what it shares too", () => {
    expect(
      claimsOf(
        [file("base"), file("chart")],
        [
          chunk("base", ["/base.ts"], ["shared.js"]),
          chunk("chart", ["/chart.ts", "/axis.ts"], ["shared.js"]),
          chunk("shared", ["/react.ts"]),
        ]
      )
    ).toStrictEqual(
      new Map([
        ["/base.ts", "base"],
        ["/react.ts", "base"],
        ["/chart.ts", "chart"],
        ["/axis.ts", "chart"],
      ])
    );
  });

  it("are refused where one before imports the only entry of one after", () => {
    expect(() =>
      claimsOf(
        [file("base"), file("chart")],
        [chunk("base", ["/base.ts", "/chart.ts"]), chunk("chart", [])]
      )
    ).toThrow("chart is imported by base, before it");
  });
});

describe("the releases in the assets", () => {
  it("are the three newest by when each was last built, whatever their names", () => {
    const assets = mkdtempSync(path.join(tmpdir(), "grasp-releases-"));
    try {
      const builtAt = { a: 4, b: 1, c: 3, d: 2 };
      for (const [name, at] of Object.entries(builtAt)) {
        const release = path.join(assets, compilerAssets.directory(name));
        mkdirSync(release, { recursive: true });
        utimesSync(release, at, at);
      }
      pruneReleases(assets);
      expect(
        readdirSync(path.join(assets, compilerAssets.directory(""))).toSorted()
      ).toStrictEqual(["a", "c", "d"]);
    } finally {
      rmSync(assets, { recursive: true, force: true });
    }
  });
});
