/**
 * Package graphs the package builder builds in build-heap.ts, the same
 * bytes every time (no randomness, no clock), so what it builds of each
 * can be held to a fixed digest (build-heap.test.ts):
 *
 * - `generated`: two packages of 600 plain modules each, each an entry
 *   the App takes whole, as an App takes a few packages of many modules.
 * - `barrel`: a package of 300 icons behind one `export *` barrel, and a
 *   package of components importing two of them, each entry taken by
 *   name, sharing what both take.
 * - `commonjs`: a CommonJS package requiring a dependency, a JSON file
 *   and a file its browser field replaces, branching on `NODE_ENV`, with
 *   a nested package.json, taken whole.
 */
import { gzipSync } from "node:zlib";

import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import { sha512Integrity } from "@grasp-os/shared/encoding";
import { wholeEntry } from "@grasp-os/shared/packages";
import type { GraspLock, PackageImports } from "@grasp-os/shared/packages";
import { packTar } from "modern-tar";

/** One package graph: its lock, its tarballs and what the App takes of each entry. */
export interface FixtureGraph {
  name: string;
  lock: GraspLock;
  tarballs: { key: string; tarball: Uint8Array }[];
  imports: PackageImports;
}

/** One package of a graph: its manifest's fields, its files and its dependencies by version. */
interface FixturePackage {
  name: string;
  version: string;
  manifest: Record<string, unknown>;
  files: Record<string, string>;
  dependencies?: Record<string, string>;
}

/** When every fixture file was last changed, as its tarball says. */
const mtime = new Date("2026-01-01T00:00:00.000Z");

/** A file of a package's tarball, as `packTar` takes it. */
const tarFile = (
  filePath: string,
  text: string
): {
  header: { name: string; size: number; mtime: Date };
  body: Uint8Array;
} => {
  const body = new TextEncoder().encode(text);
  return {
    // No clock: the same tarball every time.
    header: { name: `package/${filePath}`, size: body.byteLength, mtime },
    body,
  };
};

/** The graph `name` of `packages`, the App asking for `direct` and taking `imports` of its entries. */
const graphOf = async (
  name: string,
  packages: readonly FixturePackage[],
  imports: PackageImports
): Promise<FixtureGraph> => {
  const tarballs: FixtureGraph["tarballs"] = [];
  const locked: GraspLock["packages"] = {};
  for (const each of packages) {
    const dependencies = each.dependencies ?? {};
    const tarball = new Uint8Array(
      gzipSync(
        // oxlint-disable-next-line no-await-in-loop -- one package at a time
        await packTar([
          tarFile(
            "package.json",
            JSON.stringify({
              name: each.name,
              version: each.version,
              license: "MIT",
              ...each.manifest,
              dependencies,
            })
          ),
          ...Object.entries(each.files).map(([at, text]) => tarFile(at, text)),
        ])
      )
    );
    const key = `${each.name}@${each.version}`;
    tarballs.push({ key, tarball });
    locked[key] = {
      name: each.name,
      version: each.version,
      // oxlint-disable-next-line no-await-in-loop -- one package at a time
      integrity: await sha512Integrity(tarball),
      license: "MIT",
      publishedAt: "2026-01-01T00:00:00.000Z",
      dependencies,
    };
  }
  const direct = Object.fromEntries(
    Object.keys(imports).map((entry) => {
      const version = packages.find((each) => each.name === entry)?.version;
      return [entry, version ?? ""];
    })
  );
  return {
    name,
    lock: {
      lockfileVersion: 2,
      registry: npmRegistryOrigin,
      requested: direct,
      direct,
      entries: Object.keys(imports),
      packages: locked,
    },
    tarballs,
    imports,
  };
};

/** Module `at` of a generated package: a table, a class and a function over it. */
const generatedModule = (at: number): string => {
  const items = Array.from(
    { length: 40 },
    (_, item) =>
      `  { id: ${at * 40 + item}, label: "item ${item} of module ${at}", tags: ["t${item % 7}", "m${at % 11}"], weight: ${(item * 31 + at) % 97} },\n`
  ).join("");
  return `export const items${at} = [\n${items}];\n\nexport class Module${at} {\n  constructor(options) {\n    this.options = { ...options, id: ${at} };\n  }\n  pick(tag) {\n    return items${at}.filter((item) => item.tags.includes(tag)).map((item) => \`\${item.label} (\${item.weight})\`);\n  }\n}\n\nexport function weigh${at}(values) {\n  let total = 0;\n  for (const value of values) {\n    total += value.weight * ${at + 1};\n  }\n  return total;\n}\n`;
};

/** Two packages of the same 600 plain modules under their own names, each taken whole. */
const generated = async (): Promise<FixtureGraph> => {
  const files: Record<string, string> = {
    "index.js": Array.from(
      { length: 600 },
      (_, at) => `export * from "./lib/module${at}.js";\n`
    ).join(""),
  };
  for (let at = 0; at < 600; at += 1) {
    files[`lib/module${at}.js`] = generatedModule(at);
  }
  const names = ["generated-0", "generated-1"];
  return await graphOf(
    "generated",
    names.map((name) => ({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js" },
      files,
    })),
    Object.fromEntries(names.map((name) => [name, [wholeEntry]]))
  );
};

/** 300 icons behind one barrel, and components importing two, each entry taken by name. */
const barrel = async (): Promise<FixtureGraph> => {
  const icons: Record<string, string> = {
    "index.js": Array.from(
      { length: 300 },
      (_, at) => `export * from "./icons/icon${at}.js";\n`
    ).join(""),
  };
  for (let at = 0; at < 300; at += 1) {
    icons[`icons/icon${at}.js`] =
      `export const Icon${at} = (size = 24) => ({ name: "icon-${at}", size, path: "M${at} ${at * 3} L${(at * 7) % 100} ${(at * 11) % 100} Z" });\n`;
  }
  return await graphOf(
    "barrel",
    [
      {
        name: "fixture-icons",
        version: "2.1.0",
        manifest: { type: "module", main: "index.js", sideEffects: false },
        files: icons,
      },
      {
        name: "fixture-ui",
        version: "1.4.0",
        manifest: { type: "module", main: "index.js", sideEffects: false },
        files: {
          "index.js": [
            'import { Icon3, Icon7 } from "fixture-icons";',
            'export * from "./menu.js";',
            "export const Button = (label) => ({ label, icon: Icon3(16) });",
            "export const Badge = (count) => ({ count, icon: Icon7() });",
          ].join("\n"),
          "menu.js":
            'import { Icon250 } from "fixture-icons";\nexport const Menu = (items) => items.map((item) => ({ item, icon: Icon250(12) }));\n',
        },
        dependencies: { "fixture-icons": "2.1.0" },
      },
    ],
    {
      "fixture-icons": ["Icon7", "Icon250"],
      "fixture-ui": ["Button", "Menu"],
    }
  );
};

/** A CommonJS package and its dependency, requiring JSON and a file its browser field replaces, taken whole. */
const commonJs = async (): Promise<FixtureGraph> =>
  await graphOf(
    "commonjs",
    [
      {
        name: "fixture-cjs",
        version: "0.9.2",
        manifest: {
          main: "lib/index.js",
          browser: { "./lib/node.js": "./lib/browser.js" },
        },
        files: {
          "lib/index.js": [
            'const dep = require("fixture-dep");',
            'const where = require("./node.js");',
            'const data = require("./data.json");',
            'if (process.env.NODE_ENV !== "production") {',
            "  module.exports.debug = true;",
            "}",
            "module.exports.run = (x) => dep.twice(x) + where.where + data.items.length;",
          ].join("\n"),
          "lib/node.js": 'module.exports.where = "node";\n',
          "lib/browser.js": 'module.exports.where = "browser";\n',
          "lib/data.json": JSON.stringify({ items: [1, 2, 3], name: "data" }),
          "esm/package.json": JSON.stringify({
            type: "module",
            sideEffects: false,
          }),
          "esm/index.js": "export const unused = 1;\n",
        },
        dependencies: { "fixture-dep": "3.0.0" },
      },
      {
        name: "fixture-dep",
        version: "3.0.0",
        manifest: { main: "index.js" },
        files: { "index.js": "exports.twice = (x) => x * 2;\n" },
      },
    ],
    { "fixture-cjs": [wholeEntry] }
  );

/** Every graph, in order. */
export const fixtureGraphs = async (): Promise<FixtureGraph[]> => [
  await generated(),
  await barrel(),
  await commonJs(),
];
