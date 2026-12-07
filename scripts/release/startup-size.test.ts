import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { preloadScript } from "../../apps/web/boot-preload.ts";
import { fixtureBuild, info } from "./fixture-release.ts";
import { collectAssets, collectModules } from "./hash-lib.ts";
import {
  generateManifest,
  verifyRelease,
  writeRelease,
} from "./manifest-lib.ts";
import {
  connectionModules,
  eagerlyImported,
  firstSessionModules,
  pageStartupFiles,
  startupModules,
  staticFileModules,
} from "./startup-size.ts";

describe("what core imports as it starts", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "grasp-os-startup-size-"));
  });

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  it("is its main module and what that imports or re-exports, followed through, never what it imports only when a request needs it", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    const sizes = new Map<string, number>();
    const write = (name: string, source: string): void => {
      writeFileSync(path.join(bundle, name), source);
      sizes.set(name, Buffer.byteLength(source));
    };
    write(
      "index.js",
      [
        'import { a } from "./chunk-A.js";',
        'import "./chunk-E.js";',
        'export { c } from "./chunk-C.js";',
        'import sql from "./0000_events.sql";',
        'import { DurableObject } from "cloudflare:workers";',
        'export default { fetch: async () => new Response((await import("./chunk-B.js")).b + a + sql + DurableObject.name) };',
        "",
      ].join("\n")
    );
    write(
      "chunk-A.js",
      'import { d } from "./chunk-D.js";\nexport const a = d;\n'
    );
    write("chunk-B.js", `export const b = "${"b".repeat(1000)}";\n`);
    write("chunk-C.js", "export const c = 3;\n");
    write("chunk-D.js", 'import "./chunk-A.js";\nexport const d = 4;\n');
    write("chunk-E.js", "globalThis.e = 5;\n");
    write("0000_events.sql", "CREATE TABLE events (id TEXT);\n");
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    expect(
      startupModules(await verifyRelease(out), "core").toSorted((x, y) =>
        x.name.localeCompare(y.name)
      )
    ).toStrictEqual(
      ["chunk-A.js", "chunk-C.js", "chunk-D.js", "chunk-E.js", "index.js"].map(
        (name) => ({ name, size: sizes.get(name) })
      )
    );
  });

  it("to answer one of the frontend's files, is that and what its fetch handler imports, followed through, never what an object's or another handler's code imports, nor what the handler's code imports only when a request needs it", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    const sizes = new Map<string, number>();
    const write = (name: string, source: string): void => {
      writeFileSync(path.join(bundle, name), source);
      sizes.set(name, Buffer.byteLength(source));
    };
    write(
      "index.js",
      [
        'import { a } from "./chunk-A.js";',
        'export class Object { async fetch() { return (await import("./chunk-O.js")).o; } }',
        "const handlers = {",
        '  fetch: async (request) => (await import("./chunk-F.js")).answer(request, a),',
        '  email: async () => (await import("./chunk-M.js")).m,',
        "};",
        "export { handlers as default };",
        "",
      ].join("\n")
    );
    write("chunk-A.js", "export const a = 1;\n");
    write(
      "chunk-F.js",
      [
        'import { g } from "./chunk-G.js";',
        'export const answer = async (request, a) => request.url === "/" ? g + a : (await import("./chunk-R.js")).r;',
        "",
      ].join("\n")
    );
    write("chunk-G.js", "export const g = 2;\n");
    write("chunk-R.js", `export const r = "${"r".repeat(1000)}";\n`);
    write("chunk-O.js", `export const o = "${"o".repeat(1000)}";\n`);
    write("chunk-M.js", `export const m = "${"m".repeat(1000)}";\n`);
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    expect(
      staticFileModules(await verifyRelease(out), "core").toSorted((x, y) =>
        x.name.localeCompare(y.name)
      )
    ).toStrictEqual(
      ["chunk-A.js", "chunk-F.js", "chunk-G.js", "index.js"].map((name) => ({
        name,
        size: sizes.get(name),
      }))
    );
  });

  it("to open a connection, is what a frontend's file needs and the modules holding the connection's code and what each copy starts, followed through, never what a signed-in session or a route needs", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    const sizes = new Map<string, number>();
    const write = (name: string, source: string): void => {
      writeFileSync(path.join(bundle, name), source);
      sizes.set(name, Buffer.byteLength(source));
    };
    const map = (name: string, source: string): void => {
      writeFileSync(
        path.join(bundle, `${name}.map`),
        JSON.stringify({
          version: 3,
          sources: [source],
          sourcesContent: [""],
          mappings: "",
        })
      );
    };
    write(
      "index.js",
      'export default { fetch: async (request) => (await import("./chunk-E.js")).handle(request) };\n'
    );
    write(
      "chunk-E.js",
      [
        "export const handle = async (request) =>",
        '  request.url.endsWith("/rpc")',
        '    ? (await import("./chunk-R.js")).open(await import("./chunk-I.js"))',
        '    : (await import("./chunk-T.js")).route(request);',
        "",
      ].join("\n")
    );
    write(
      "chunk-R.js",
      'import { c } from "./chunk-C.js";\nexport const open = async () => (await import("./chunk-S.js")).s + c;\n'
    );
    map("chunk-R.js", "../../apps/core/src/rpc.ts");
    // A second module holding some of the same source: followed too.
    write("chunk-Q.js", "export const q = 3;\n");
    map("chunk-Q.js", "../../apps/core/src/rpc.ts");
    write("chunk-C.js", "export const c = 1;\n");
    write("chunk-I.js", "export const i = 2;\n");
    map("chunk-I.js", "../../apps/core/src/isolate-start.ts");
    write("chunk-S.js", `export const s = "${"s".repeat(1000)}";\n`);
    write("chunk-T.js", `export const route = () => "${"t".repeat(1000)}";\n`);
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    expect(
      connectionModules(await verifyRelease(out), "core").toSorted((x, y) =>
        x.name.localeCompare(y.name)
      )
    ).toStrictEqual(
      [
        "chunk-C.js",
        "chunk-E.js",
        "chunk-I.js",
        "chunk-Q.js",
        "chunk-R.js",
        "index.js",
      ].map((name) => ({ name, size: sizes.get(name) }))
    );
  });

  it("for a signed-in connection's first round, is what opening it needs and the modules holding its session and the onboarding area, followed through, never another area or what the onboarding imports only where it is used", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    const sizes = new Map<string, number>();
    const write = (name: string, source: string): void => {
      writeFileSync(path.join(bundle, name), source);
      sizes.set(name, Buffer.byteLength(source));
    };
    const map = (name: string, source: string): void => {
      writeFileSync(
        path.join(bundle, `${name}.map`),
        JSON.stringify({
          version: 3,
          sources: [source],
          sourcesContent: [""],
          mappings: "",
        })
      );
    };
    write(
      "index.js",
      'export default { fetch: async (request) => (await import("./chunk-E.js")).handle(request) };\n'
    );
    write(
      "chunk-E.js",
      'export const handle = async () => (await import("./chunk-R.js")).open(await import("./chunk-I.js"));\n'
    );
    write(
      "chunk-R.js",
      'export const open = async () => (await import("./chunk-S.js")).session;\n'
    );
    map("chunk-R.js", "../../apps/core/src/rpc.ts");
    write("chunk-I.js", "export const i = 2;\n");
    map("chunk-I.js", "../../apps/core/src/isolate-start.ts");
    write(
      "chunk-S.js",
      [
        'import { g } from "./chunk-G.js";',
        "export const session = {",
        '  onboarding: async () => (await import("./chunk-O.js")).o + g,',
        '  apps: async () => (await import("./chunk-A.js")).a,',
        "};",
        "",
      ].join("\n")
    );
    map("chunk-S.js", "../../apps/core/src/session-rpc.ts");
    write("chunk-G.js", "export const g = 3;\n");
    write(
      "chunk-O.js",
      'import { k } from "./chunk-K.js";\nexport const o = async () => (await import("./chunk-D.js")).d + k;\n'
    );
    map("chunk-O.js", "../../apps/core/src/onboarding/rpc.ts");
    write("chunk-K.js", "export const k = 4;\n");
    write("chunk-A.js", `export const a = "${"a".repeat(1000)}";\n`);
    write("chunk-D.js", `export const d = "${"d".repeat(1000)}";\n`);
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    expect(
      firstSessionModules(await verifyRelease(out), "core").toSorted((x, y) =>
        x.name.localeCompare(y.name)
      )
    ).toStrictEqual(
      [
        "chunk-E.js",
        "chunk-G.js",
        "chunk-I.js",
        "chunk-K.js",
        "chunk-O.js",
        "chunk-R.js",
        "chunk-S.js",
        "index.js",
      ].map((name) => ({ name, size: sizes.get(name) }))
    );
  });

  it("fails when no module holds a signed-in session's code, rather than count less", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    writeFileSync(
      path.join(bundle, "index.js"),
      'export default { fetch: async () => (await import("./chunk-R.js")).r };\n'
    );
    writeFileSync(path.join(bundle, "chunk-R.js"), "export const r = 1;\n");
    for (const [name, source] of [
      ["chunk-R.js", "../../apps/core/src/rpc.ts"],
      ["index.js", "../../apps/core/src/isolate-start.ts"],
    ] as const) {
      writeFileSync(
        path.join(bundle, `${name}.map`),
        JSON.stringify({
          version: 3,
          sources: [source],
          sourcesContent: [""],
          mappings: "",
        })
      );
    }
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    const release = await verifyRelease(out);
    expect(() => firstSessionModules(release, "core")).toThrow(
      "no module of core's holds apps/core/src/session-rpc.ts"
    );
  });

  it("fails when no module holds the connection's code, rather than count less", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    writeFileSync(
      path.join(bundle, "index.js"),
      'export default { fetch: async () => (await import("./chunk-E.js")).e };\n'
    );
    writeFileSync(path.join(bundle, "chunk-E.js"), "export const e = 1;\n");
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    const release = await verifyRelease(out);
    expect(() => connectionModules(release, "core")).toThrow(
      "no module of core's holds apps/core/src/rpc.ts"
    );
  });

  it("fails when the fetch handler imports nothing it can follow, rather than count the startup alone", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    writeFileSync(
      path.join(bundle, "index.js"),
      [
        'import { a } from "./chunk-A.js";',
        'const fetch = async (request) => (await import("./chunk-F.js")).answer(request, a);',
        "export default { fetch };",
        "",
      ].join("\n")
    );
    writeFileSync(path.join(bundle, "chunk-A.js"), "export const a = 1;\n");
    writeFileSync(
      path.join(bundle, "chunk-F.js"),
      "export const answer = () => new Response();\n"
    );
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    const release = await verifyRelease(out);
    expect(() => staticFileModules(release, "core")).toThrow(
      "index.js's fetch handler imports no module of its own by name"
    );
  });

  it("fails on a static import of a module the release doesn't ship", async () => {
    const bundle = path.join(dir, "bundle");
    mkdirSync(bundle);
    writeFileSync(
      path.join(bundle, "index.js"),
      'import { a } from "./chunk-A.js";\nexport default { a };\n'
    );
    writeFileSync(
      path.join(bundle, "chunk-A.js"),
      'export { b as a } from "./chunk-GONE.js";\n'
    );
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const split = {
      ...core,
      ...(await collectModules(bundle, {
        mainModule: "index.js",
        sourceMaps: true,
      })),
    };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, split]), [
      connect,
      split,
    ]);

    const release = await verifyRelease(out);
    expect(() => startupModules(release, "core")).toThrow(
      "chunk-A.js imports chunk-GONE.js, which core doesn't ship"
    );
  });
});

/** What `source`, a module of areas, imports eagerly that it loads lazily. */
const eagerIn = (source: string): string[] =>
  eagerlyImported("areas.ts", source).toSorted();

describe("what a module loads at its first use", () => {
  it("is never also what it imports as it is evaluated, but for its types", () => {
    expect({
      types: eagerIn(
        'import type { A } from "./a.ts";\nexport const a = async () => (await import("./a.ts")).A;\n'
      ),
      value: eagerIn(
        'import { A } from "./a.ts";\nexport const a = async () => (await import("./a.ts")).A;\n'
      ),
      mixed: eagerIn(
        'import { type A, B } from "./a.ts";\nexport const a = async () => (await import("./a.ts")).A + B;\n'
      ),
      bare: eagerIn(
        'import "./b.ts";\nexport const b = async () => await import("./b.ts");\n'
      ),
      other: eagerIn(
        'import { C } from "./c.ts";\nexport const a = async () => (await import("./a.ts")).A + C;\n'
      ),
      reexported: eagerIn(
        'export { A } from "./a.ts";\nexport * from "./b.ts";\nexport * as C from "./c.ts";\nexport const all = async () => [await import("./a.ts"), await import("./b.ts"), await import("./c.ts")];\n'
      ),
      reexportedTypes: eagerIn(
        'export type { A } from "./a.ts";\nexport const a = async () => await import("./a.ts");\n'
      ),
    }).toStrictEqual({
      types: [],
      value: ["./a.ts"],
      mixed: ["./a.ts"],
      bare: ["./b.ts"],
      other: [],
      reexported: ["./a.ts", "./b.ts", "./c.ts"],
      reexportedTypes: [],
    });
  });

  it("fails on a module that doesn't parse, rather than find nothing in it", () => {
    expect(() => eagerlyImported("areas.ts", "export const = ;")).toThrow(
      "areas.ts doesn't parse"
    );
  });
});

describe("what the app's page loads as it starts", () => {
  let dir = "";

  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), "grasp-os-page-startup-size-"));
  });

  afterEach(() => {
    rmSync(dir, { force: true, recursive: true });
  });

  /** A release whose frontend ships `files` (name to contents) beside its preload script. */
  const releaseWith = async (
    preloads: Parameters<typeof preloadScript>[0],
    files: Record<string, string>
  ) => {
    const assets = path.join(dir, "assets");
    mkdirSync(path.join(assets, "assets"), { recursive: true });
    writeFileSync(
      path.join(assets, "assets", "boot-preload-Ab1_c-2.js"),
      preloadScript(preloads)
    );
    for (const [name, source] of Object.entries(files)) {
      writeFileSync(path.join(assets, name), source);
    }
    const [connect, core] = await Promise.all([
      fixtureBuild("connect"),
      fixtureBuild("core"),
    ]);
    const withAssets = { ...core, assets: await collectAssets(assets) };
    const out = path.join(dir, "release");
    writeRelease(out, generateManifest(info, [connect, withAssets]), [
      connect,
      withAssets,
    ]);
    return await verifyRelease(out);
  };

  it("is what index.html runs and preloads, then what its preload script asks for at the app's addresses, each once by its size, never the interview's", async () => {
    const files = {
      "index.html": [
        "<!doctype html><head>",
        '<script src="/theme.js"></script>',
        '<script type="module" crossorigin src="/assets/index.js"></script>',
        '<link rel="modulepreload" crossorigin href="/assets/react.js">',
        '<link rel="stylesheet" href="/assets/index.css">',
        "</head>",
      ].join("\n"),
      "theme.js": "document.documentElement.dataset.theme = 'light';\n",
      "assets/index.js": 'import "./react.js";\n',
      "assets/react.js": `export const react = "${"r".repeat(300)}";\n`,
      "assets/index.css": "body { margin: 0; }\n",
      "assets/app-routes.js": 'import "./index.js";\n',
      "assets/interview-routes.js": `export const talk = "${"t".repeat(500)}";\n`,
      "assets/members.js": `export const page = "${"m".repeat(900)}";\n`,
    };
    const release = await releaseWith(
      {
        app: ["/assets/app-routes.js", "/assets/index.js"],
        interview: ["/assets/interview-routes.js", "/assets/index.js"],
      },
      files
    );

    expect(pageStartupFiles(release, "core")).toStrictEqual([
      {
        name: "/assets/index.js",
        size: Buffer.byteLength(files["assets/index.js"]),
      },
      {
        name: "/assets/react.js",
        size: Buffer.byteLength(files["assets/react.js"]),
      },
      {
        name: "/assets/app-routes.js",
        size: Buffer.byteLength(files["assets/app-routes.js"]),
      },
    ]);
  });

  it("fails on a file the page loads that the release doesn't ship", async () => {
    const release = await releaseWith(
      { app: ["/assets/app-routes-GONE.js"], interview: [] },
      { "index.html": "<!doctype html>" }
    );

    expect(() => pageStartupFiles(release, "core")).toThrow(
      "the page loads /assets/app-routes-GONE.js, which core doesn't ship"
    );
  });
});
