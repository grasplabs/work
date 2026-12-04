import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { fixtureBuild, info } from "./fixture-release.ts";
import { collectModules } from "./hash-lib.ts";
import {
  generateManifest,
  verifyRelease,
  writeRelease,
} from "./manifest-lib.ts";
import { startupModules } from "./startup-size.ts";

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
