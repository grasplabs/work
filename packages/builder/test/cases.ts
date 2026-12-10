/**
 * The patterns that have broken package builds before (a star re-export
 * from a module that runs setup, CommonJS requiring ES modules, cycles,
 * dual packages, two versions of one package, and more), each a small App:
 * its packages, the versions it takes, what it imports of them, and its
 * code. The builder's golden hashes (builder.test.ts) are taken over these.
 */
import { entryLoads } from "@grasp-os/shared/packages";

/** One package version: its files by path and its dependencies' exact versions. */
export interface FixturePackage {
  name: string;
  version: string;
  files: Record<string, string | Uint8Array>;
  dependencies?: Record<string, string>;
}

/** A small App: its packages, the versions its code takes, what it imports of each entry, and its code. */
export interface FixtureApp {
  name: string;
  packages: readonly FixturePackage[];
  direct: Record<string, string>;
  imports: Record<string, readonly string[]>;
  code: string;
}

/** A package `name@version` of `files`, its package.json from `manifest`. */
const pkg = (
  name: string,
  files: Record<string, string>,
  manifest: Record<string, unknown> = {},
  dependencies: Record<string, string> = {},
  version = "1.0.0"
): FixturePackage => ({
  name,
  version,
  files: {
    "package.json": JSON.stringify({
      name,
      version,
      main: "index.js",
      ...manifest,
      ...(Object.keys(dependencies).length > 0 ? { dependencies } : {}),
    }),
    ...files,
  },
  dependencies,
});

const esm = { type: "module" };

export const cases: FixtureApp[] = [
  {
    name: "a star re-export from a module that runs setup",
    packages: [
      pkg(
        "setup-star",
        {
          "index.js":
            'globalThis.registered = "registered";\nexport * from "star-source";',
        },
        esm,
        { "star-source": "1.0.0" }
      ),
      pkg("star-source", { "index.js": "export const value = 1;" }, esm),
    ],
    direct: { "setup-star": "1.0.0" },
    imports: { "setup-star": ["value"] },
    code: 'import { value } from "setup-star";\nexport const run = () => [value, globalThis.registered ?? "not registered"];',
  },
  {
    name: "two side-effect-free entries importing different packages with side effects",
    packages: [
      pkg(
        "free-entries",
        {
          "x.js": 'import { one } from "effect-one";\nexport const x = one;',
          "y.js": 'import { two } from "effect-two";\nexport const y = two;',
        },
        {
          ...esm,
          sideEffects: false,
          exports: { "./x": "./x.js", "./y": "./y.js" },
        },
        { "effect-one": "1.0.0", "effect-two": "1.0.0" }
      ),
      pkg("effect-one", { "index.js": "export const one = 1;" }, esm),
      pkg("effect-two", { "index.js": "export const two = 2;" }, esm),
    ],
    direct: { "free-entries": "1.0.0" },
    // `free-entries/y` is another page's.
    imports: { "free-entries/x": ["x"], "free-entries/y": ["y"] },
    code: 'import { x } from "free-entries/x";\nexport const run = () => x;',
  },
  {
    name: "entries with side effects, in the order imported, one only another page takes",
    packages: [
      pkg(
        "polyfilled",
        {
          "index.js":
            'export const main = () => globalThis.filled ?? "not filled";',
          "polyfill.js": 'globalThis.filled = "filled";',
          "other.js": "export const other = 1;",
        },
        {
          ...esm,
          exports: {
            ".": "./index.js",
            "./polyfill": "./polyfill.js",
            "./other": "./other.js",
          },
        }
      ),
    ],
    direct: { polyfilled: "1.0.0" },
    imports: {
      "polyfilled/polyfill": [entryLoads],
      polyfilled: ["main"],
      "polyfilled/other": ["other"],
    },
    code: 'import "polyfilled/polyfill";\nimport { main } from "polyfilled";\nexport const run = () => main();',
  },
  {
    name: "a CommonJS package requiring an ES module one, inside a function",
    packages: [
      pkg(
        "lazy-user",
        { "index.js": 'exports.later = () => require("lazy-esm").value;' },
        {},
        { "lazy-esm": "1.0.0" }
      ),
      pkg("lazy-esm", { "index.js": "export const value = 5;" }, esm),
    ],
    direct: { "lazy-user": "1.0.0" },
    imports: { "lazy-user": ["later"] },
    code: 'import { later } from "lazy-user";\nexport const run = () => later();',
  },
  {
    name: "a guarded require of a package that throws as it loads",
    packages: [
      pkg(
        "guarded",
        {
          "index.js":
            'let found;\ntry { require("throws-loading"); found = "loaded"; } catch (error) { found = "caught " + error.message; }\nexports.found = found;',
        },
        {},
        { "throws-loading": "1.0.0" }
      ),
      pkg("throws-loading", {
        "index.js": 'throw new Error("fails as it loads");',
      }),
    ],
    direct: { guarded: "1.0.0" },
    imports: { guarded: ["found"] },
    code: 'import { found } from "guarded";\nexport const run = () => found;',
  },
  {
    name: "two CommonJS packages requiring each other as they load",
    packages: [
      pkg(
        "cycle-a",
        {
          "index.js":
            'exports.one = 1;\nconst b = require("cycle-b");\nexports.sum = () => exports.one + b.two;\nexports.seen = b.seen;',
        },
        {},
        { "cycle-b": "1.0.0" }
      ),
      pkg(
        "cycle-b",
        {
          "index.js":
            'exports.two = 2;\nconst a = require("cycle-a");\nexports.seen = a.one;',
        },
        {},
        { "cycle-a": "1.0.0" }
      ),
    ],
    direct: { "cycle-a": "1.0.0" },
    imports: { "cycle-a": ["seen", "sum"] },
    code: 'import { seen, sum } from "cycle-a";\nexport const run = () => [sum(), seen];',
  },
  {
    name: "two ES module packages importing each other",
    packages: [
      pkg(
        "ping",
        {
          "index.js":
            'import { pong } from "pong";\nexport const ping = (n) => (n > 0 ? pong(n - 1) : "ping");',
        },
        esm,
        { pong: "1.0.0" }
      ),
      pkg(
        "pong",
        {
          "index.js":
            'import { ping } from "ping";\nexport const pong = (n) => (n > 0 ? ping(n - 1) : "pong");',
        },
        esm,
        { ping: "1.0.0" }
      ),
    ],
    direct: { ping: "1.0.0" },
    imports: { ping: ["ping"] },
    code: 'import { ping } from "ping";\nexport const run = () => [ping(3), ping(4)];',
  },
  {
    name: "a CommonJS default read by a .mjs module and by a plain ES module",
    packages: [
      pkg("compiled", {
        "index.js":
          'Object.defineProperty(exports, "__esModule", { value: true });\nexports.default = "the compiled default";',
      }),
      pkg(
        "node-esm",
        {
          "index.mjs":
            'import value from "compiled";\nexport const read = typeof value === "object" ? "module.exports" : value;',
        },
        { main: "index.mjs" },
        { compiled: "1.0.0" }
      ),
      pkg(
        "plain-esm",
        {
          "index.js":
            'import value from "compiled";\nexport const read = typeof value === "object" ? "module.exports" : value;',
        },
        esm,
        { compiled: "1.0.0" }
      ),
    ],
    direct: { "node-esm": "1.0.0", "plain-esm": "1.0.0" },
    imports: { "node-esm": ["read"], "plain-esm": ["read"] },
    code: 'import { read as fromNode } from "node-esm";\nimport { read as fromPlain } from "plain-esm";\nexport const run = () => [fromNode, fromPlain];',
  },
  {
    name: "a live binding through another package's export *",
    packages: [
      pkg(
        "barrel",
        {
          "index.js":
            'export * from "counter";\nexport { mine } from "./mine.js";',
          "mine.js": 'export const mine = "mine";',
        },
        { ...esm, sideEffects: false },
        { counter: "1.0.0" }
      ),
      pkg(
        "counter",
        {
          "index.js":
            "export let count = 0;\nexport function inc() { count += 1; }",
        },
        { ...esm, sideEffects: false }
      ),
    ],
    direct: { barrel: "1.0.0" },
    imports: { barrel: ["count", "inc", "mine"] },
    code: 'import { count, inc, mine } from "barrel";\nexport const run = () => { const before = count; inc(); return [before, count, mine]; };',
  },
  {
    name: "a namespace read by name",
    packages: [
      pkg(
        "area",
        {
          "index.js":
            'import * as shapes from "shapes";\nexport const area = (n) => shapes.square(n);',
        },
        esm,
        { shapes: "1.0.0" }
      ),
      pkg(
        "shapes",
        {
          "index.js":
            "export const square = (n) => n * n;\nexport const cube = (n) => n * n * n;",
        },
        esm
      ),
    ],
    direct: { area: "1.0.0" },
    imports: { area: ["area"] },
    code: 'import { area } from "area";\nexport const run = () => area(3);',
  },
  {
    name: "an entry reaching a module its package lists with side effects, and a CommonJS entry",
    packages: [
      pkg(
        "listed",
        {
          "register.js": 'globalThis.registered = "registered";',
          "index.js": 'import "./register.js";\nexport const root = 1;',
          "plain.js": "export const plain = 2;",
          "required.cjs": "exports.required = 3;",
        },
        {
          ...esm,
          sideEffects: ["./register.js"],
          exports: {
            ".": "./index.js",
            "./plain": "./plain.js",
            "./required": "./required.cjs",
          },
        }
      ),
    ],
    direct: { listed: "1.0.0" },
    imports: {
      listed: ["root"],
      "listed/plain": ["plain"],
      "listed/required": ["required"],
    },
    code: 'import { plain } from "listed/plain";\nexport const run = () => [plain, globalThis.registered ?? "not registered"];',
  },
  {
    name: "two versions of one package, two instances",
    packages: [
      pkg(
        "older",
        { "index.js": 'export { state as olderState } from "versioned";' },
        esm,
        { versioned: "1.0.0" }
      ),
      pkg(
        "newer",
        { "index.js": 'export { state as newerState } from "versioned";' },
        esm,
        { versioned: "2.0.0" }
      ),
      pkg("versioned", { "index.js": "export const state = {};" }, esm),
      pkg(
        "versioned",
        { "index.js": "export const state = {};" },
        esm,
        {},
        "2.0.0"
      ),
    ],
    direct: { older: "1.0.0", newer: "1.0.0" },
    imports: { older: ["olderState"], newer: ["newerState"] },
    code: 'import { olderState } from "older";\nimport { newerState } from "newer";\nexport const run = () => olderState === newerState;',
  },
  {
    name: "a dual package required by CommonJS and imported by an ES module",
    packages: [
      pkg(
        "dual",
        {
          "index.cjs": 'exports.kind = "require";',
          "index.mjs": 'export const kind = "import";',
        },
        {
          exports: {
            ".": { require: "./index.cjs", import: "./index.mjs" },
          },
        }
      ),
      pkg(
        "requirer",
        { "index.js": 'exports.kind = require("dual").kind;' },
        {},
        { dual: "1.0.0" }
      ),
      pkg("importer", { "index.js": 'export { kind } from "dual";' }, esm, {
        dual: "1.0.0",
      }),
    ],
    direct: { requirer: "1.0.0", importer: "1.0.0" },
    imports: { requirer: ["kind"], importer: ["kind"] },
    code: 'import { kind as required } from "requirer";\nimport { kind as imported } from "importer";\nexport const run = () => [required, imported];',
  },
  {
    name: "an import() of another package",
    packages: [
      pkg(
        "loader",
        {
          "index.js":
            'export const load = async () => (await import("loaded")).value;',
        },
        esm,
        { loaded: "1.0.0" }
      ),
      pkg("loaded", { "index.js": "export const value = 7;" }, esm),
    ],
    direct: { loader: "1.0.0" },
    imports: { loader: ["load"] },
    code: 'import { load } from "loader";\nexport const run = async () => await load();',
  },
  {
    name: "a package's JSON files, a set imported whole and by property, and its package.json",
    packages: [
      pkg(
        "icon-sets",
        {
          "json/mdi.json": JSON.stringify({
            prefix: "mdi",
            icons: { home: { body: "<path/>" } },
          }),
          "index.js": "export const sets = 1;",
        },
        esm
      ),
    ],
    direct: { "icon-sets": "1.0.0" },
    imports: {
      "icon-sets/json/mdi.json": ["default", "prefix"],
      "icon-sets/package.json": ["default"],
    },
    code: 'import set, { prefix } from "icon-sets/json/mdi.json";\nimport manifest from "icon-sets/package.json";\nexport const run = () => [prefix, Object.keys(set.icons), manifest.name];',
  },
];
