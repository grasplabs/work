import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import {
  appendFileSync,
  chmodSync,
  lstatSync,
  readFileSync,
  mkdtempSync,
  readdirSync,
  mkdirSync,
  rmSync,
  statfsSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import {
  needsNode,
  npmTarballPath,
  packageBuildAnswerSchema,
  packageFileName,
  tooLargeSentence,
} from "@grasp-os/shared/packages";
import type { GraspLock } from "@grasp-os/shared/packages";
import { packTar } from "modern-tar";
import type { TarEntry } from "modern-tar";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { BuildError, openWritten } from "../src/build.ts";
import { emptyTrash } from "../src/discard.ts";
import { laneOf } from "../src/lanes.ts";
import { childUsersOf, runProcess } from "../src/run.ts";
import { builderServer } from "../src/server.ts";
import { builderLimits } from "../src/settings.ts";
import type { BuilderLimits } from "../src/settings.ts";
import { cases } from "./cases.ts";
import type { FixtureApp, FixturePackage } from "./cases.ts";

// The builder through its one way in (server.ts), with real Rolldown in
// its own processes, on packages a registry stand-in serves by the npm
// tarball path, as the gateway's package store serves them in the
// builder's container. The ways it can fail, tried here:
// 1. It builds differently from run to run, or not as one bundle of the
//    App runs (the patterns that broke earlier builders).
// 2. A package reaches past its approved lock, a Node.js module, a URL or
//    a second React, or one failing entry refuses the others.
// 3. A hostile tarball (a huge file, very many files or folders, paths
//    that leave the package, links) fills the disk past its share, writes
//    outside its package or holds the builds behind it while it is
//    deleted; or a real package of any size or depth is refused.
// 4. A build runs past its time, memory or output, or one organization's
//    builds hold the others out.
// 5. The disk or a stopped process becomes a refusal kept for good, or a
//    full disk stops every build.
// 6. The server, as root, reads anything but the plain files a build
//    wrote, or runs builds as root.

const work = mkdtempSync(path.join(tmpdir(), "grasp-builder-test-"));
/** Tarballs the stand-in serves, by path. */
const served = new Map<string, Uint8Array>();
/** Tarball paths the stand-in starts to send and never finishes. */
const hanging = new Set<string>();
/** Tarball paths the stand-in sends slowly: 64 KiB, then a pause of 50 ms, as a slow mirror does. */
const dripping = new Set<string>();
/** Tarball paths the stand-in says are twice as long as what it sends. */
const shortened = new Set<string>();
/**
 * Tarball paths the stand-in sends as the gateway's package store does,
 * chunked with the length in `x-length`, but ends cleanly at half of it:
 * a body cut short on its way into the container.
 */
const cutChunked = new Set<string>();
/** Tarball paths the stand-in sends with their bytes changed the first time it is asked, whole after. */
const changedOnce = new Set<string>();
/** How often the stand-in was asked for each path. */
const asked = new Map<string, number>();
const registry = createServer((request, response) => {
  asked.set(request.url ?? "", (asked.get(request.url ?? "") ?? 0) + 1);
  if (hanging.has(request.url ?? "")) {
    response.writeHead(200, { "content-length": "1000000" });
    response.write("x");
    return;
  }
  const tarball = served.get(request.url ?? "");
  if (tarball === undefined) {
    response.writeHead(404).end();
    return;
  }
  if (cutChunked.has(request.url ?? "")) {
    response.writeHead(200, { "x-length": String(tarball.byteLength) });
    response.end(tarball.subarray(0, Math.floor(tarball.byteLength / 2)));
    return;
  }
  if (changedOnce.delete(request.url ?? "")) {
    // As many bytes, the last one different.
    const changed = new Uint8Array(tarball);
    changed[changed.byteLength - 1] = (tarball.at(-1) ?? 0) === 0 ? 1 : 0;
    response.writeHead(200, { "x-length": String(changed.byteLength) });
    response.end(changed);
    return;
  }
  if (shortened.has(request.url ?? "")) {
    response.writeHead(200, {
      "content-length": String(tarball.byteLength * 2),
    });
    response.end(tarball);
    return;
  }
  if (!dripping.has(request.url ?? "")) {
    response.writeHead(200).end(tarball);
    return;
  }
  response.writeHead(200, { "content-length": String(tarball.byteLength) });
  let sent = 0;
  const drip = setInterval(() => {
    response.write(tarball.subarray(sent, sent + 64 * 1024));
    sent += 64 * 1024;
    if (sent >= tarball.byteLength) {
      clearInterval(drip);
      response.end();
    }
  }, 50);
});
let registryUrl = "";

/** The `builder.fetched` lines a console spy took, each as its JSON. */
const fetchedLines = (spy: { mock: { calls: unknown[][] } }): unknown[] =>
  spy.mock.calls
    .map(([line]) => (typeof line === "string" ? line : ""))
    .filter((line) => line.includes('"event":"builder.fetched"'))
    .map((line): unknown => JSON.parse(line));

/** `value[key]` where `value` is an object, else undefined. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/** `entries` as a gzipped tarball, the same bytes every time. */
const tarballOf = async (entries: TarEntry[]): Promise<Uint8Array> =>
  gzipSync(await packTar(entries));

/** A plain file of a tarball, under npm's `package/`. */
const fileEntry = (file: string, text: string | Uint8Array): TarEntry => ({
  header: {
    name: `package/${file}`,
    size: typeof text === "string" ? Buffer.byteLength(text) : text.byteLength,
    mtime: new Date(0),
  },
  body: text,
});

/** `tarball`, served by the stand-in as `name`@`version`'s; its integrity. */
const serve = (name: string, version: string, tarball: Uint8Array): string => {
  served.set(npmTarballPath(name, version), tarball);
  return `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
};

/** `pkg` as npm serves it, its package.json first unless its files have one; its integrity. */
const published = async (pkg: FixturePackage): Promise<string> => {
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: pkg.name,
      version: pkg.version,
      main: "index.js",
      ...(pkg.dependencies === undefined
        ? {}
        : { dependencies: pkg.dependencies }),
    }),
    ...pkg.files,
  };
  return serve(
    pkg.name,
    pkg.version,
    await tarballOf(
      Object.entries(files).map(([file, text]) => fileEntry(file, text))
    )
  );
};

/** A lock entry for `name`@`version` of `integrity`. */
const locked = (
  name: string,
  version: string,
  integrity: string,
  dependencies: Record<string, string> = {}
) => ({
  name,
  version,
  integrity,
  license: "MIT",
  publishedAt: "2026-01-01T00:00:00.000Z",
  dependencies,
});

/** The lock of `app`, its packages published. */
const lockOf = async (app: FixtureApp): Promise<GraspLock> => ({
  lockfileVersion: 2,
  registry: npmRegistryOrigin,
  requested: { ...app.direct },
  direct: { ...app.direct },
  entries: Object.keys(app.imports).toSorted(),
  packages: Object.fromEntries(
    await Promise.all(
      app.packages.map(
        async (pkg) =>
          [
            `${pkg.name}@${pkg.version}`,
            locked(
              pkg.name,
              pkg.version,
              await published(pkg),
              pkg.dependencies
            ),
          ] as const
      )
    )
  ),
});

/** A builder of its own, its store in a fresh folder, held to `limits`. */
const builder = (
  limits: Partial<BuilderLimits> = {},
  storeDir = mkdtempSync(path.join(work, "store-")),
  onExhausted?: () => void
) =>
  builderServer({
    storeDir,
    packagesUrl: registryUrl,
    workDir: work,
    limits: { ...builderLimits, ...limits },
    onExhausted,
  });

const ask = async (
  handle: ReturnType<typeof builder>,
  pathname: string,
  body: unknown,
  organization = "acme"
): Promise<Response> =>
  await handle(
    new Request(`http://builder${pathname}`, {
      method: "POST",
      headers: { "x-grasp-organization": organization },
      body: JSON.stringify(body),
    })
  );

const askToRead = async (
  handle: ReturnType<typeof builder>,
  pathname: string
): Promise<Response> => await handle(new Request(`http://builder${pathname}`));

/** `value` as JSON with every object's keys sorted. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).toSorted(([a], [b]) => (a < b ? -1 : 1))
        )
      : item
  );

const built = async (
  app: FixtureApp,
  handle = builder(),
  target: "browser" | "worker" = "browser"
) => {
  const response = await ask(handle, "/build", {
    lock: await lockOf(app),
    target,
    imports: app.imports,
  });
  if (response.status !== 200) {
    throw new Error(`${response.status} ${await response.text()}`);
  }
  return packageBuildAnswerSchema.parse(await response.json());
};

/** What `app`'s code answers, run in Node against its build. */
const runOf = async (app: FixtureApp): Promise<unknown> => {
  const answer = await built(app);
  if (!answer.ok) {
    throw new Error("not built");
  }
  const dir = mkdtempSync(path.join(work, "run-"));
  for (const [entry, code] of Object.entries(answer.modules)) {
    writeFileSync(path.join(dir, packageFileName(entry)), code);
  }
  for (const [chunk, code] of Object.entries(answer.chunks)) {
    writeFileSync(path.join(dir, chunk), code);
  }
  let { code } = app;
  for (const entry of Object.keys(app.imports).toSorted(
    (a, b) => b.length - a.length
  )) {
    code = code.replaceAll(
      JSON.stringify(entry),
      JSON.stringify(`./${packageFileName(entry)}`)
    );
  }
  writeFileSync(path.join(dir, "app.mjs"), code);
  const module: unknown = await import(path.join(dir, "app.mjs"));
  const run = field(module, "run");
  if (typeof run !== "function") {
    throw new TypeError("The App's code has no run");
  }
  const result: unknown = await Reflect.apply(run, undefined, []);
  return result;
};

/** A refusal's App: package `subject` of `files`, and what else `extra` says. */
const refusalApp = (
  files: Record<string, string>,
  { packages = [], ...extra }: Partial<FixtureApp> = {}
): FixtureApp => ({
  name: "refusal",
  packages: [{ name: "subject", version: "1.0.0", files }, ...packages],
  direct: { subject: "1.0.0" },
  imports: { subject: ["value"] },
  code: "",
  ...extra,
});

/** The lock of package `subject`, served as `tarball`. */
const subjectLock = (tarball: Uint8Array): GraspLock => ({
  lockfileVersion: 2,
  registry: npmRegistryOrigin,
  requested: { subject: "1.0.0" },
  direct: { subject: "1.0.0" },
  entries: ["subject"],
  packages: {
    "subject@1.0.0": locked(
      "subject",
      "1.0.0",
      serve("subject", "1.0.0", tarball)
    ),
  },
});

/** A package.json of `name`, its `main` and `type`. */
const manifest = (name: string, main: string, type?: string): string =>
  JSON.stringify({
    name,
    version: "1.0.0",
    main,
    ...(type === undefined ? {} : { type }),
  });

/** File `index.js` of a tarball `depth` folders deep, its folders its own (`at`). */
const nested = (at: number, depth: number): string =>
  `${Array.from({ length: depth }, (_, level) => `d${at}-${level}`).join("/")}/index.js`;

/** The users the builder would run builds as, given `env` and its own `uid`, or why it won't start. */
const started = (env: Record<string, string>, uid: number): unknown => {
  try {
    return childUsersOf(env, uid);
  } catch (error) {
    return error instanceof Error ? error.message : error;
  }
};

/** Random text of about `bytes`, which compresses to about three quarters. */
const randomText = (bytes: number): string =>
  randomBytes((bytes * 3) / 4).toString("base64");

/** An App of `packages`, importing `shared`. */
const budgetApp = (packages: FixturePackage[]): FixtureApp => ({
  name: "budget",
  packages,
  direct: Object.fromEntries(packages.map((each) => [each.name, each.version])),
  imports: { shared: ["value"] },
  code: "",
});

/** Every path under `dir`, by its path inside it. */
const pathsUnder = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf-8" });

const caseNamed = (name: string): FixtureApp => {
  const found = cases.find((app) => app.name === name);
  if (found === undefined) {
    throw new Error(name);
  }
  return found;
};

/**
 * One organization's package kept, `leftovers` still to delete (256 MB in
 * one file, 20,000 folders, which take seconds, or none), and a budget
 * the disk has only once 256 MB more is free; then another
 * organization's request, waiting at most `leftoverWaitMs` for them, and
 * the first organization's again: both answers, and whether the first
 * organization's package had to be fetched again.
 */
const leftoversScenario = async (
  leftoverWaitMs: number,
  leftovers: "file" | "folders" | "none" = "file"
) => {
  const storeDir = mkdtempSync(path.join(work, "store-"));
  const victim = refusalApp(
    { "index.js": "export const value = 1;" },
    { name: "kept" }
  );
  const victimBuild = {
    lock: await lockOf(victim),
    target: "browser",
    imports: victim.imports,
  };
  await ask(builder({}, storeDir), "/build", victimBuild, "victim");
  const trash = path.join(storeDir, "trash");
  mkdirSync(path.join(trash, "left"), { recursive: true });
  if (leftovers === "file") {
    const chunk = Buffer.alloc(16 * 1024 * 1024, 1);
    for (let at = 0; at < 16; at += 1) {
      appendFileSync(path.join(trash, "left", "bomb"), chunk);
    }
  }
  if (leftovers === "folders") {
    for (let at = 0; at < 20_000; at += 1) {
      mkdirSync(path.join(trash, "left", `f${at}`));
    }
  }
  if (leftovers === "none") {
    rmSync(trash, { recursive: true });
  }
  const disk = statfsSync(storeDir);
  const handle = builder(
    {
      fetchBudgetBytes: disk.bavail * disk.bsize + 128 * 1024 * 1024,
      leftoverWaitMs,
    },
    storeDir
  );
  const other: FixtureApp = {
    name: "other",
    packages: [
      {
        name: "other",
        version: "1.0.0",
        files: { "index.js": "export const value = 2;" },
      },
    ],
    direct: { other: "1.0.0" },
    imports: { other: ["value"] },
    code: "",
  };
  const otherAnswer = await ask(
    handle,
    "/build",
    { lock: await lockOf(other), target: "browser", imports: other.imports },
    "other"
  );
  const before = asked.get(npmTarballPath("subject", "1.0.0")) ?? 0;
  const again = await ask(handle, "/build", victimBuild, "victim");
  return {
    statuses: [otherAnswer.status, again.status],
    refetched: (asked.get(npmTarballPath("subject", "1.0.0")) ?? 0) > before,
  };
};

describe("the package builder", () => {
  beforeAll(async () => {
    registry.listen(0, "127.0.0.1");
    await once(registry, "listening");
    const address = registry.address();
    registryUrl = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  });

  afterAll(async () => {
    registry.close();
    await once(registry, "close");
    // What the tests moved aside, deleted by the processes they started.
    await vi.waitFor(
      () => {
        if (pathsUnder(work).some((at) => /(?:^|\/)trash\/[^/]+$/u.test(at))) {
          throw new Error("Still deleting");
        }
      },
      { timeout: 30_000 }
    );
    rmSync(work, { recursive: true, force: true });
  });

  describe("its builds", () => {
    // The same bytes on every machine and run: Rolldown and its settings
    // are pinned, entries sorted, chunks named by their content.
    const golden: Record<string, string> = {
      "a star re-export from a module that runs setup":
        "8e5852d1c749bab4ca2d42c3a6e836d58e5f0436184fc7e35bad95d390c45441",
      "two side-effect-free entries importing different packages with side effects":
        "02d5edafcf6c77dad4b49704948f8868fb16c1b92f1cac8fd2aa5b051ef6ef2b",
      "entries with side effects, in the order imported, one only another page takes":
        "0de1804fb55b052d159fcc31dde6fb8947feca0d1e2f07bd17267d0d2a871ac0",
      "a CommonJS package requiring an ES module one, inside a function":
        "9204f298d11c5c4c10ed52db0b04de57424c61223c038971024fb6bbb4de2cca",
      "a guarded require of a package that throws as it loads":
        "ae07e12216145454c3f7aae8bbe927b6b43eccd895dccd550e4174c0cd6e7cd9",
      "two CommonJS packages requiring each other as they load":
        "40e3ffec5d4338b20c193334983321a090696de88469a349ce4dc30c9815a5c4",
      "two ES module packages importing each other":
        "9035163c140c91830ab6aa4c3e65a6dd229bf8aaa655836ae9cd3d4209273fbb",
      "a CommonJS default read by a .mjs module and by a plain ES module":
        "4e0cca3c55e4192e78f496f2996686022775b0fb4a3284a79feb67f9fdee3022",
      "a live binding through another package's export *":
        "f1534d9af3ffba96e5ed3bfbb8e810f9b17fd729fef9ed369f265836b8a56d8c",
      "a namespace read by name":
        "77fee1c33b01ea697223e6b4ccc72ccbe364b839378c355f20c4614c2037b7a7",
      "an entry reaching a module its package lists with side effects, and a CommonJS entry":
        "a7f5799258a6b4f8571528404308064ceac95c61e1ea370215a505ee2b4e7266",
      "two versions of one package, two instances":
        "6a250e93acb690b33f9ac10983aa61548e39d63dcd8a91249a63c9b60c503abf",
      "a dual package required by CommonJS and imported by an ES module":
        "71840b3ba5a728a4f8e9f0afddf055a868a28052a2b9167d2c2b9688b1c90268",
      "an import() of another package":
        "15cfaff362df43e20042641c79c12ad9e81f75de31f126b108890a241d5f6045",
    };

    it.each(cases)("builds $name to the same bytes every time", async (app) => {
      const first = await built(app);
      const again = await built(app);

      expect(canonical(again)).toBe(canonical(first));
      expect(createHash("sha256").update(canonical(first)).digest("hex")).toBe(
        golden[app.name]
      );
    });

    it("runs a star re-export's setup, as one bundle of the App does", async () => {
      await expect(
        runOf(caseNamed("a star re-export from a module that runs setup"))
      ).resolves.toStrictEqual([1, "registered"]);
    });

    it("keeps a guarded require lazy, so its throw is caught", async () => {
      await expect(
        runOf(
          caseNamed("a guarded require of a package that throws as it loads")
        )
      ).resolves.toBe("caught fails as it loads");
    });

    it("gives a dual package's require its CommonJS file and its import its ES module", async () => {
      await expect(
        runOf(
          caseNamed(
            "a dual package required by CommonJS and imported by an ES module"
          )
        )
      ).resolves.toStrictEqual(["require", "import"]);
    });

    it("makes an optional dependency the lock lacks fail where the code loads it, as where it isn't installed", async () => {
      await expect(
        runOf({
          name: "optional",
          packages: [
            {
              name: "optional",
              version: "1.0.0",
              files: {
                "package.json": JSON.stringify({
                  name: "optional",
                  version: "1.0.0",
                  main: "index.js",
                  optionalDependencies: { absent: "1.0.0" },
                }),
                "index.js":
                  'let found;\ntry { require("absent"); found = "found"; } catch (error) { found = error.code; }\nexports.found = found;',
              },
            },
          ],
          direct: { optional: "1.0.0" },
          imports: { optional: ["found"] },
          code: 'import { found } from "optional";\nexport const run = () => found;',
        })
      ).resolves.toBe("MODULE_NOT_FOUND");
    });

    it("tells CommonJS entries by their extension, their package's type and their syntax", async () => {
      const answer = await built({
        name: "formats",
        packages: [
          {
            name: "by-cjs",
            version: "1.0.0",
            files: {
              "package.json": manifest("by-cjs", "index.cjs"),
              "index.cjs": "exports.value = 1;",
            },
          },
          {
            name: "by-cts",
            version: "1.0.0",
            files: {
              "package.json": manifest("by-cts", "index.cts"),
              "index.cts": "exports.value = 1;",
            },
          },
          {
            name: "by-syntax",
            version: "1.0.0",
            files: {
              "package.json": manifest("by-syntax", "index.js"),
              "index.js": "module.exports = { value: 1 };",
            },
          },
          {
            name: "by-type",
            version: "1.0.0",
            files: {
              "package.json": manifest("by-type", "index.js", "module"),
              "index.js": "export const value = 1;",
            },
          },
          {
            name: "by-mjs",
            version: "1.0.0",
            files: {
              "package.json": manifest("by-mjs", "index.mjs"),
              "index.mjs": "export const value = 1;",
            },
          },
        ],
        direct: {
          "by-cjs": "1.0.0",
          "by-cts": "1.0.0",
          "by-syntax": "1.0.0",
          "by-type": "1.0.0",
          "by-mjs": "1.0.0",
        },
        imports: {
          "by-cjs": ["*"],
          "by-cts": ["*"],
          "by-syntax": ["*"],
          "by-type": ["*"],
          "by-mjs": ["*"],
        },
        code: "",
      });

      expect(answer.ok && answer.commonJs).toStrictEqual([
        "by-cjs",
        "by-cts",
        "by-syntax",
      ]);
    });
  });

  describe("its refusals", () => {
    it("refuses an entry that needs a Node.js module, in the package's words", async () => {
      const answer = await built(
        refusalApp({
          "index.js": 'import fs from "fs"; export const value = fs;',
        })
      );

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        needsNode("subject@1.0.0", "fs"),
      ]);
    });

    it("refuses a URL import, which is never fetched", async () => {
      const answer = await built(
        refusalApp({
          "index.js": 'export { value } from "https://example.com/x.js";',
        })
      );

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports https://example.com/x.js, which is never fetched.",
      ]);
    });

    it("refuses a page any React but the kit's", async () => {
      const answer = await built(
        refusalApp({
          "index.js":
            'export { renderToString as value } from "react-dom/server";',
        })
      );

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports react-dom/server, which the kit's React doesn't have.",
      ]);
    });

    it("lets a CommonJS package require the kit's React on a page, as an import of it", async () => {
      const answer = await built(
        refusalApp({
          "package.json": manifest("subject", "index.js", "commonjs"),
          "index.js":
            'const React = require("react"); exports.value = typeof React;',
        })
      );

      expect(answer.ok && answer.refused).toStrictEqual({});
      expect(answer.ok && answer.modules.subject).toMatch(
        /from"react"|from "react"/u
      );
    });

    it("refuses a relative import that leaves the importing package, which reaches packages only through its own lock edges", async () => {
      const answer = await built(
        refusalApp(
          {
            "index.js":
              'export { value } from "../../../app/node_modules/elsewhere/index.js";',
          },
          {
            packages: [
              {
                name: "elsewhere",
                version: "1.0.0",
                files: { "index.js": "export const value = 1;" },
              },
            ],
            direct: { subject: "1.0.0", elsewhere: "1.0.0" },
          }
        )
      );

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports ../../../app/node_modules/elsewhere/index.js, which is outside its package and the packages it depends on.",
      ]);
    });

    it("refuses a bare import that climbs out of the package it names to reach one the importer doesn't depend on", async () => {
      const answer = await built({
        name: "climbing",
        packages: [
          {
            name: "subject",
            version: "1.0.0",
            dependencies: { b: "1.0.0" },
            files: {
              "index.js":
                'export { value } from "b/../../../c@1.0.0/node_modules/c/index.js";',
            },
          },
          {
            name: "b",
            version: "1.0.0",
            files: { "index.js": "export const value = 1;" },
          },
          {
            name: "c",
            version: "1.0.0",
            files: { "index.js": "export const value = 2;" },
          },
        ],
        direct: { subject: "1.0.0", c: "1.0.0" },
        imports: { subject: ["value"] },
        code: "",
      });

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports b/../../../c@1.0.0/node_modules/c/index.js, which is outside its package and the packages it depends on.",
      ]);
    });

    it("lets a package's browser field map a dependency's name to its own file", async () => {
      const answer = await built({
        name: "shimmed",
        packages: [
          {
            name: "subject",
            version: "1.0.0",
            files: {
              "package.json": JSON.stringify({
                name: "subject",
                version: "1.0.0",
                main: "index.js",
                browser: { b: "./shim.js" },
              }),
              "index.js": 'module.exports = require("b");',
              "shim.js": "module.exports = { value: 1 };",
            },
          },
        ],
        direct: { subject: "1.0.0" },
        imports: { subject: ["value"] },
        code: "",
      });

      expect(answer.ok && answer.refused).toStrictEqual({});
    });

    it("lets a package's own import map name one of its dependencies", async () => {
      const answer = await built({
        name: "mapped",
        packages: [
          {
            name: "subject",
            version: "1.0.0",
            dependencies: { b: "1.0.0" },
            files: {
              "package.json": JSON.stringify({
                name: "subject",
                version: "1.0.0",
                main: "index.js",
                imports: { "#value": "b" },
              }),
              "index.js": 'export { value } from "#value";',
            },
          },
          {
            name: "b",
            version: "1.0.0",
            files: { "index.js": "export const value = 1;" },
          },
        ],
        direct: { subject: "1.0.0" },
        imports: { subject: ["value"] },
        code: "",
      });

      expect(answer.ok && answer.refused).toStrictEqual({});
    });

    it("refuses a package the importing version doesn't depend on in the lock", async () => {
      const answer = await built(
        refusalApp(
          { "index.js": 'export { value } from "elsewhere";' },
          {
            packages: [
              {
                name: "elsewhere",
                version: "1.0.0",
                files: { "index.js": "export const value = 1;" },
              },
            ],
            direct: { subject: "1.0.0", elsewhere: "1.0.0" },
          }
        )
      );

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports elsewhere, which it doesn't depend on in the lock.",
      ]);
    });

    it("builds the entries that can and refuses only the one that can't", async () => {
      const answer = await built(
        refusalApp(
          { "index.js": 'import "fs"; export const value = 1;' },
          {
            packages: [
              {
                name: "fine",
                version: "1.0.0",
                files: { "index.js": "export const value = 2;" },
              },
            ],
            direct: { subject: "1.0.0", fine: "1.0.0" },
            imports: { subject: ["value"], fine: ["value"] },
          }
        )
      );

      expect(answer.ok && Object.keys(answer.refused)).toStrictEqual([
        "subject",
      ]);
      expect(answer.ok && Object.keys(answer.modules)).toStrictEqual(["fine"]);
    });

    it("refuses a tarball that doesn't match the lock's integrity twice, unpacking none of it", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const lock = subjectLock(
        await tarballOf([fileEntry("index.js", "export const value = 1;")])
      );
      const at = npmTarballPath("subject", "1.0.0");
      served.set(at, new Uint8Array([1, 2, 3]));
      const before = asked.get(at) ?? 0;
      const response = await ask(builder({}, storeDir), "/build", {
        lock,
        target: "browser",
        imports: { subject: ["value"] },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual({
        refusal: "subject@1.0.0 doesn't match its approved version.",
      });
      expect((asked.get(at) ?? 0) - before).toBe(2);
      expect(
        pathsUnder(storeDir).filter((file) => file.endsWith("index.js"))
      ).toStrictEqual([]);
    });

    it("downloads a version once more when its bytes don't match, and builds it when they match the second time", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const lock = subjectLock(
        await tarballOf([fileEntry("index.js", "export const value = 2;")])
      );
      const at = npmTarballPath("subject", "1.0.0");
      const before = asked.get(at) ?? 0;
      changedOnce.add(at);
      const warned = vi.spyOn(console, "warn");
      const response = await ask(builder({}, storeDir), "/build", {
        lock,
        target: "browser",
        imports: { subject: ["value"] },
      });

      expect({
        status: response.status,
        asked: (asked.get(at) ?? 0) - before,
      }).toStrictEqual({ status: 200, asked: 2 });
      // The second download in the log, a warning, so the way in's faults
      // stay counted though the build passed.
      expect(fetchedLines(warned)).toStrictEqual([
        expect.objectContaining({ ok: true, refetched: 1, wrongLength: 0 }),
      ]);
      warned.mockRestore();
    });

    it("refuses a lock that lists a version under another key, which would unpack it twice", async () => {
      const lock = subjectLock(
        await tarballOf([fileEntry("index.js", "export const value = 1;")])
      );
      const subject = lock.packages["subject@1.0.0"];
      const response = await ask(builder(), "/build", {
        lock: {
          ...lock,
          packages: { ...lock.packages, "alias@9.9.9": subject },
        },
        target: "browser",
        imports: { subject: ["value"] },
      });

      expect(response.status).toBe(400);
    });
  });

  describe("its defences against a hostile tarball", () => {
    const build = async (
      tarball: Uint8Array,
      limits: Partial<BuilderLimits>,
      storeDir?: string
    ) =>
      await ask(builder(limits, storeDir), "/build", {
        lock: subjectLock(tarball),
        target: "browser",
        imports: { subject: ["value"] },
      });

    it("takes a package of any depth and size, held only to its share of the disk", async () => {
      // No depth, count or size of its own: 100 folders deep builds.
      const deep = await build(
        await tarballOf([
          fileEntry("package.json", manifest("subject", "index.js")),
          fileEntry("index.js", 'export { value } from "./deep.js";'),
          fileEntry("deep.js", `export { value } from "./${nested(0, 100)}";`),
          fileEntry(nested(0, 100), "export const value = 1;"),
        ]),
        {}
      );
      // 64 MB of zeros, a small tarball, against a share of 8 MB.
      const huge = await build(
        await tarballOf([
          fileEntry("index.js", new Uint8Array(64 * 1024 * 1024)),
        ]),
        { fetchBudgetBytes: 8 * 1024 * 1024 }
      );

      expect(deep.status).toBe(200);
      expect(huge.status).toBe(422);
      await expect(huge.json()).resolves.toStrictEqual({
        refusal:
          "The App's packages are too large to use together. Choose fewer or smaller packages.",
      });
    });

    it("charges what it reads past: zeros under a path it skips, and a flood of folder headers, refused at the budget", async () => {
      const share = { fetchBudgetBytes: 8 * 1024 * 1024 };
      const skipped = await build(
        await tarballOf([
          fileEntry("index.js", "export const value = 1;"),
          {
            header: {
              name: "package/../../outside.bin",
              size: 64 * 1024 * 1024,
              mtime: new Date(0),
            },
            body: new Uint8Array(64 * 1024 * 1024),
          },
        ]),
        share
      );
      const headers = await build(
        await tarballOf(
          Array.from({ length: 20_000 }, (_, at) => ({
            header: {
              name: `package/folder${at}/`,
              type: "directory" as const,
              size: 0,
              mtime: new Date(0),
            },
          }))
        ),
        share
      );

      expect([skipped.status, headers.status]).toStrictEqual([422, 422]);
    });

    it("stops a tarball of very many folders, or very many empty files, at its share of the disk", async () => {
      // Each file and folder takes at least a block of the disk, as an
      // inode would where the disk counts them: a share of 400 blocks.
      const share = { fetchBudgetBytes: 400 * 4096 };
      const folders = await build(
        await tarballOf(
          Array.from({ length: 50 }, (_, at) => fileEntry(nested(at, 20), ""))
        ),
        share
      );
      const files = await build(
        await tarballOf(
          Array.from({ length: 2000 }, (_, at) => fileEntry(`f/${at}`, ""))
        ),
        share
      );

      expect([folders.status, files.status]).toStrictEqual([422, 422]);
    });

    it("refuses an archive whose paths can't all be written, for good, never as a failure that may pass", async () => {
      // A file `a`, then a file under `a`; and one file twice.
      const conflicting = await build(
        await tarballOf([fileEntry("a", "x"), fileEntry("a/b", "y")]),
        {}
      );
      const repeated = await build(
        await tarballOf([
          fileEntry("index.js", "x"),
          fileEntry("index.js", "y"),
        ]),
        {}
      );

      expect([conflicting.status, repeated.status]).toStrictEqual([422, 422]);
      await expect(repeated.json()).resolves.toStrictEqual({
        refusal: "subject@1.0.0 can't be unpacked.",
      });
    });

    it("refuses a path longer than a file system holds, and nothing else of it is kept", async () => {
      const response = await build(
        await tarballOf([fileEntry(`${"a".repeat(5000)}.js`, "x")]),
        {}
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual({
        refusal: "subject@1.0.0 can't be unpacked.",
      });
    });

    it("refuses a decompression bomb at its own share of the disk, leaving every other organization's packages kept", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      // Two organizations' requests over one store: the attacker's held
      // to a share of 8 MB.
      await ask(
        builder({}, storeDir),
        "/build",
        {
          lock: await lockOf(
            refusalApp({ "index.js": "export const value = 1;" })
          ),
          target: "browser",
          imports: { subject: ["value"] },
        },
        "victim"
      );
      const kept = pathsUnder(path.join(storeDir, "files"));
      // 64 MB of zeros in a tarball of a few KB, from another organization.
      const bomb = await ask(
        builder({ fetchBudgetBytes: 8 * 1024 * 1024 }, storeDir),
        "/build",
        {
          lock: subjectLock(
            await tarballOf([
              fileEntry("index.js", new Uint8Array(64 * 1024 * 1024)),
            ])
          ),
          target: "browser",
          imports: { subject: ["value"] },
        },
        "attacker"
      );

      expect(bomb.status).toBe(422);
      await expect(bomb.json()).resolves.toStrictEqual({
        refusal:
          "The App's packages are too large to use together. Choose fewer or smaller packages.",
      });
      expect(kept.length).toBeGreaterThan(0);
      expect(
        pathsUnder(path.join(storeDir, "files")).filter((at) =>
          kept.includes(at)
        )
      ).toStrictEqual(kept);
    });

    it("gives a lock the same answer whatever the store holds: one over its budget refused cold and with its versions kept, one under it built both ways", async () => {
      // Two packages of random text, 2 MB and 1 MB, which compresses to
      // about three quarters: the first alone takes about 3.5 MB of the
      // budget (its tarball and what it unpacks to), both about 5.3 MB;
      // the budget, 4.5 MB.
      const shared = {
        name: "shared",
        version: "1.0.0",
        files: {
          "index.js": "export const value = 1;",
          "data.txt": randomText(2 * 1024 * 1024),
        },
      };
      const extra = {
        name: "extra",
        version: "1.0.0",
        files: {
          "index.js": "export const more = 1;",
          "data.txt": randomText(1024 * 1024),
        },
      };
      const request = async (packages: FixturePackage[], storeDir: string) => {
        const response = await ask(
          builder({ fetchBudgetBytes: 4.5 * 1024 * 1024 }, storeDir),
          "/build",
          {
            lock: await lockOf(budgetApp(packages)),
            target: "browser",
            imports: { shared: ["value"] },
          }
        );
        return response.status;
      };
      const cold = mkdtempSync(path.join(work, "store-"));
      const kept = mkdtempSync(path.join(work, "store-"));

      expect({
        overCold: await request([shared, extra], cold),
        underCold: await request([shared], kept),
        overKept: await request([shared, extra], kept),
        underKept: await request([shared], kept),
      }).toStrictEqual({
        overCold: 422,
        underCold: 200,
        overKept: 422,
        underKept: 200,
      });
    });

    it("clears nothing another organization keeps while leftovers being deleted will give the room back", async () => {
      const { statuses, refetched } = await leftoversScenario(
        builderLimits.leftoverWaitMs,
        "file"
      );

      expect({ statuses, refetched }).toStrictEqual({
        statuses: [200, 200],
        refetched: false,
      });
    });

    it("waits only a few seconds for leftovers being deleted, then goes on without clearing others' packages", async () => {
      // No wait at all: the leftovers are still being deleted when it goes
      // on, so it clears nothing anyone keeps.
      const { statuses, refetched } = await leftoversScenario(0, "folders");

      expect({ statuses, refetched }).toStrictEqual({
        statuses: [200, 200],
        refetched: false,
      });
    });

    it("clears what no request uses when the room is short and nothing is being deleted", async () => {
      const { statuses, refetched } = await leftoversScenario(0, "none");

      expect({ statuses, refetched }).toStrictEqual({
        statuses: [200, 200],
        refetched: true,
      });
    });

    it("starts an organization's next request, sent at once, only after its last fetch's leftovers are deleted, while another organization's builds", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const handle = builder({ fetchBudgetBytes: 20_000 * 4096 }, storeDir);
      const bomb = ask(
        handle,
        "/build",
        {
          lock: subjectLock(
            await tarballOf(
              Array.from({ length: 2000 }, (_, at) =>
                fileEntry(nested(at, 20), "")
              )
            )
          ),
          target: "browser",
          imports: { subject: ["value"] },
        },
        "attacker"
      );
      // Its fetch under way, the same organization asks again: waited for
      // as an event, however long the disk takes to start it.
      await vi.waitFor(
        () => {
          expect(readdirSync(path.join(storeDir, "work"))).not.toStrictEqual(
            []
          );
        },
        { timeout: 60_000 }
      );
      const again = ask(
        handle,
        "/build",
        {
          lock: await lockOf(
            refusalApp({ "index.js": "export const value = 1;" }, { name: "x" })
          ),
          target: "browser",
          imports: { subject: ["value"] },
        },
        "attacker"
      );
      const refused = await bomb;
      const leftovers = readdirSync(path.join(storeDir, "trash"));
      const other = await ask(
        handle,
        "/build",
        {
          lock: await lockOf(
            refusalApp({ "index.js": "export const value = 1;" }, { name: "y" })
          ),
          target: "browser",
          imports: { subject: ["value"] },
        },
        "other"
      );
      const later = await again;
      const stillThere = readdirSync(path.join(storeDir, "trash")).filter(
        (name) => leftovers.includes(name)
      );

      expect([refused.status, other.status, later.status]).toStrictEqual([
        422, 200, 200,
      ]);
      expect(stillThere).toStrictEqual([]);
    });

    it("ends a deletion only once its folders are gone, though another deletes in the same trash at once", async () => {
      const trash = mkdtempSync(path.join(work, "trash-"));
      // A hostile fetch's leftovers: 2,000 files, 20 folders deep.
      for (let at = 0; at < 2000; at += 1) {
        const folder = path.join(trash, "left", nested(at, 20));
        mkdirSync(path.dirname(folder), { recursive: true });
        writeFileSync(folder, "");
      }
      // Two deletions of the one trash, as another organization's
      // leftovers or a fetch clearing room start one beside it: each
      // looked at the moment it says it is done.
      const goneWhenDone = async (): Promise<boolean> => {
        await emptyTrash(trash).deleting;
        return readdirSync(trash).length === 0;
      };

      await expect(
        Promise.all([goneWhenDone(), goneWhenDone()])
      ).resolves.toStrictEqual([true, true]);
    });

    it("says so, while idle, when the disk stays low with nothing left to clear, for a fresh container", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const exhausted = vi.fn<() => undefined>();
      // A fetch's budget past what the disk holds: short of it whatever
      // is cleared.
      const handle = builder(
        { fetchBudgetBytes: Number.MAX_SAFE_INTEGER },
        storeDir,
        exhausted
      );
      await built(
        refusalApp({ "index.js": "export const value = 1;" }),
        handle
      );
      // An event, waited for however long the clearing takes.
      await vi.waitFor(
        () => {
          expect(exhausted).toHaveBeenCalledWith();
        },
        { timeout: 60_000 }
      );
      const health = await askToRead(handle, "/health");

      expect(health.status).toBe(503);
      expect(
        pathsUnder(path.join(storeDir, "files")).filter((at) =>
          at.endsWith("complete")
        )
      ).toStrictEqual([]);
    });

    it("cuts a registry that stops sending, answering unavailable, and moves its unfinished folder out of the way", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const handle = builder({ progressMs: 200 }, storeDir);
      const subjectBuild = async (text: string) =>
        await ask(handle, "/build", {
          lock: subjectLock(await tarballOf([fileEntry("index.js", text)])),
          target: "browser",
          imports: { subject: ["value"] },
        });
      hanging.add(npmTarballPath("subject", "1.0.0"));
      const response = await subjectBuild("export const value = 1;");
      hanging.clear();

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toStrictEqual({
        unavailable: true,
      });
      expect(readdirSync(path.join(storeDir, "work"))).toStrictEqual([]);
      // Deleted by the time the organization's next request is let in,
      // which waits for exactly that: no moment left to the disk's pace.
      const leftovers = readdirSync(path.join(storeDir, "trash"));
      await subjectBuild("export const value = 3;");
      expect(
        readdirSync(path.join(storeDir, "trash")).filter((name) =>
          leftovers.includes(name)
        )
      ).toStrictEqual([]);
    });

    it("lets an organization's next request in once its own leftovers are gone, though another folder in the trash can't be deleted", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      // Another's folder in the trash that can't be deleted (a file in a
      // folder no one may write), named to come first in a listing.
      const stuck = path.join(storeDir, "trash", "0000-stuck");
      mkdirSync(stuck, { recursive: true });
      writeFileSync(path.join(stuck, "kept"), "");
      chmodSync(stuck, 0o500);
      const handle = builder({ progressMs: 200 }, storeDir);
      const subjectBuild = async (text: string) =>
        await ask(handle, "/build", {
          lock: subjectLock(await tarballOf([fileEntry("index.js", text)])),
          target: "browser",
          imports: { subject: ["value"] },
        });
      hanging.add(npmTarballPath("subject", "1.0.0"));
      const cut = await subjectBuild("export const value = 4;");
      hanging.clear();
      const leftovers = readdirSync(path.join(storeDir, "trash")).filter(
        (name) => name !== "0000-stuck"
      );
      const next = await subjectBuild("export const value = 5;");
      const stillThere = readdirSync(path.join(storeDir, "trash")).filter(
        (name) => leftovers.includes(name)
      );
      chmodSync(stuck, 0o700);
      rmSync(stuck, { recursive: true });

      expect({
        cut: cut.status,
        next: next.status,
        leftovers: leftovers.length,
        stillThere,
      }).toStrictEqual({ cut: 503, next: 200, leftovers: 1, stillThere: [] });
    });

    it("answers a download shorter than it said unavailable, never a mismatch refused for good", async () => {
      shortened.add(npmTarballPath("subject", "1.0.0"));
      const response = await build(
        await tarballOf([fileEntry("index.js", "export const value = 1;")]),
        {}
      );
      shortened.clear();

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toStrictEqual({
        unavailable: true,
      });
    });

    it("answers a chunked download that ends short of its stated length unavailable, never a mismatch refused for good", async () => {
      cutChunked.add(npmTarballPath("subject", "1.0.0"));
      const warned = vi.spyOn(console, "warn");
      const response = await build(
        await tarballOf([fileEntry("index.js", "export const value = 1;")]),
        {}
      );
      cutChunked.clear();

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toStrictEqual({
        unavailable: true,
      });
      expect(fetchedLines(warned)).toStrictEqual([
        expect.objectContaining({ ok: false, refetched: 0, wrongLength: 1 }),
      ]);
      warned.mockRestore();
    });

    it("builds a large version from a slow mirror that never stalls, on the first request", async () => {
      // 3 MB that doesn't compress, sent 64 KiB at a time with pauses,
      // each pause shorter than the progress window: slow, never stalled.
      const noise = new Uint8Array(3 * 1024 * 1024).map(
        (_, at) => (at * 2_654_435_761) % 251
      );
      const tarball = await tarballOf([
        fileEntry("package.json", manifest("subject", "index.js")),
        fileEntry("index.js", "export const value = 1;"),
        fileEntry("data.bin", noise),
      ]);
      dripping.add(npmTarballPath("subject", "1.0.0"));
      const response = await build(tarball, { progressMs: 200 });
      dripping.clear();
      const answer = packageBuildAnswerSchema.parse(await response.json());

      expect(answer.ok && answer.refused).toStrictEqual({});
      expect(answer.ok && Object.keys(answer.modules)).toStrictEqual([
        "subject",
      ]);
    });

    it("writes nothing outside the package, and no link", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const response = await build(
        await tarballOf([
          fileEntry("index.js", "export const value = 1;"),
          {
            header: {
              name: "package/../../escaped.js",
              size: 1,
              mtime: new Date(0),
            },
            body: "x",
          },
          {
            header: { name: "/absolute.js", size: 1, mtime: new Date(0) },
            body: "x",
          },
          {
            header: {
              name: "package/symlinked.js",
              size: 0,
              type: "symlink",
              linkname: "/etc/passwd",
              mtime: new Date(0),
            },
          },
          {
            header: {
              name: "package/hardlinked.js",
              size: 0,
              type: "link",
              linkname: "package/index.js",
              mtime: new Date(0),
            },
          },
        ]),
        {},
        storeDir
      );
      const paths = pathsUnder(storeDir);

      expect(response.status).toBe(200);
      expect(
        paths.filter((at) => /escaped|absolute|symlinked|hardlinked/u.test(at))
      ).toStrictEqual([]);
      expect(
        paths.filter(
          (at) =>
            at.includes("files") &&
            lstatSync(path.join(storeDir, at)).isSymbolicLink()
        )
      ).toStrictEqual([]);
    });
  });

  describe("its store", () => {
    it("builds into a store folder not made yet", async () => {
      const answer = await built(
        refusalApp({ "index.js": "export const value = 1;" }),
        builder({}, path.join(work, "not-made-yet", "store"))
      );

      expect(answer.ok && answer.refused).toStrictEqual({});
    });

    it("leaves every folder and file it makes readable by the build's user, which can't write them", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      await built(
        refusalApp({ "index.js": "export const value = 1;" }),
        builder({}, storeDir)
      );
      // What the build reads: the versions and the layouts, not the store
      // process's own unfinished or deleted folders.
      const modes = pathsUnder(storeDir)
        .filter((at) => /^(?:files|locks)(?:\/|$)/u.test(at))
        .filter((at) => !lstatSync(path.join(storeDir, at)).isSymbolicLink())
        .map((at) => lstatSync(path.join(storeDir, at)).mode % 0o1000);

      expect(modes.length).toBeGreaterThan(0);
      expect(
        modes.filter((mode) => mode !== 0o755 && mode !== 0o644)
      ).toStrictEqual([]);
    });
  });

  describe("its limits", () => {
    const fixture = refusalApp({ "index.js": "export const value = 1;" });

    it("refuses a build past its time, every entry", async () => {
      // No time for the build: none of its processes starts.
      const answer = await built(fixture, builder({ buildMs: 0 }));

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "The App's packages took longer than 0 seconds to build.",
      ]);
    });

    it("refuses a build past its memory, every entry", async () => {
      // A module long enough that bundling it outlasts the first look at
      // the process's memory.
      const long = refusalApp({
        "index.js": `export const value = 1;\n${Array.from({ length: 100_000 }, (_, at) => `export function f${at}() { return ${at}; }`).join("\n")}`,
      });
      const answer = await built(long, builder({ rssBytes: 1 }));

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "subject needs more memory to build than one build may use. Choose a smaller package, or one that does less.",
      ]);
    });

    it("refuses a build whose files are past their size, every entry", async () => {
      const answer = await built(fixture, builder({ outputBytes: 10 }));

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        tooLargeSentence("subject", true),
      ]);
    });

    it("answers busy past an organization's share of the builder, while another organization's request still builds", async () => {
      const handle = builder({ requests: 4, requestsPerOrganization: 1 });
      const lock = await lockOf(fixture);
      const request = async (organization: string) =>
        await ask(
          handle,
          "/build",
          { lock, target: "browser", imports: fixture.imports },
          organization
        );
      const statuses = await Promise.all(
        ["first", "first", "second"].map(async (organization) => {
          const { status } = await request(organization);
          return status;
        })
      );

      expect(statuses).toStrictEqual([200, 503, 200]);
    });

    it("gives a place to another organization's request when one waits, before more of the same one's, one place an organization", async () => {
      const lane = laneOf(1, 60_000);
      const order: string[] = [];
      const take = async (who: string): Promise<void> => {
        await lane.acquire(who.split(" ")[0] ?? "");
        order.push(who);
      };
      await take("first 1");
      const waiting = [take("first 2"), take("first 3"), take("second 1")];
      for (const who of ["first", "second", "first", "first"]) {
        lane.release(who);
        // oxlint-disable-next-line no-await-in-loop -- each place taken before the next is freed
        await Promise.resolve();
      }
      await Promise.all(waiting);
      const two = laneOf(2, 60_000);
      const placed = await Promise.all([
        two.acquire("first"),
        two.acquire("second"),
      ]);

      expect(order).toStrictEqual([
        "first 1",
        "second 1",
        "first 2",
        "first 3",
      ]);
      expect(placed).toStrictEqual([true, true]);
    });

    it("answers a disk it can't write unavailable, never a refusal", async () => {
      const file = path.join(work, "not-a-folder");
      writeFileSync(file, "");
      const response = await ask(
        builder({}, path.join(file, "store")),
        "/build",
        {
          lock: await lockOf(fixture),
          target: "browser",
          imports: fixture.imports,
        }
      );

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toStrictEqual({
        unavailable: true,
      });
    });
  });

  describe("its way in", () => {
    it("carries each request's log records in its answer, nothing of whose request it was", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const response = await ask(
        builder({}, storeDir),
        "/build",
        {
          lock: subjectLock(
            await tarballOf([fileEntry("index.js", "export const value = 6;")])
          ),
          target: "browser",
          imports: { subject: ["value"] },
        },
        "logged-organization"
      );
      const header = response.headers.get("x-builder-log") ?? "";
      // Measures as what they are: a time or a size, never the same twice.
      const records: unknown = JSON.parse(header, (key, value: unknown) =>
        ["ms", "freeBytes", "trashEntries"].includes(key) &&
        typeof value === "number"
          ? "a number"
          : value
      );

      expect(response.status).toBe(200);
      expect(records).toStrictEqual([
        {
          level: "info",
          event: "builder.fetched",
          ok: true,
          versions: 1,
          ms: "a number",
          refetched: 0,
          wrongLength: 0,
          freeBytes: "a number",
          trashEntries: "a number",
          budgetBytes: builderLimits.fetchBudgetBytes,
        },
        { level: "info", event: "builder.built", ms: "a number" },
      ]);
      expect(header).not.toMatch(/logged-organization|subject|store-/u);
    });

    it("answers only its build, types and health requests", async () => {
      const handle = builder();
      const health = await askToRead(handle, "/health");
      const read = await askToRead(handle, "/build");
      const elsewhere = await ask(handle, "/anything", {});
      const unlocked = await ask(handle, "/build", { lock: {} });

      expect(
        [health, read, elsewhere, unlocked].map(({ status }) => status)
      ).toStrictEqual([200, 404, 404, 400]);
    });

    it("leaves out a package whose declarations are more than a check is handed, reading only what it gives, and gives the others", async () => {
      const fixture: FixtureApp = {
        name: "huge-types",
        packages: [
          {
            name: "huge",
            version: "1.0.0",
            files: {
              "index.js": "export const value = 1;",
              // More than a check is handed (8 MB), compressing to little.
              "index.d.ts": `export declare const value: number;\n${" ".repeat(9 * 1024 * 1024)}`,
            },
          },
          {
            name: "small",
            version: "1.0.0",
            files: {
              "index.js": "export const value = 1;",
              "index.d.ts": "export declare const value: number;",
            },
          },
        ],
        direct: { huge: "1.0.0", small: "1.0.0" },
        imports: { huge: ["value"], small: ["value"] },
        code: "",
      };
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const handle = builder({}, storeDir);
      const request = {
        lock: await lockOf(fixture),
        types: { direct: {}, packages: {} },
      };
      await ask(handle, "/types", request);
      // Its declarations made unreadable: only reading them could fail.
      for (const at of pathsUnder(storeDir).filter(
        (each) => each.includes("huge") && each.endsWith("index.d.ts")
      )) {
        chmodSync(path.join(storeDir, at), 0o000);
      }
      const response = await ask(handle, "/types", request);
      const blob = new Uint8Array(await response.arrayBuffer());
      const length =
        blob.byteLength >= 4
          ? new DataView(blob.buffer, blob.byteOffset).getUint32(0, true)
          : 0;
      const list: unknown =
        response.status === 200
          ? JSON.parse(new TextDecoder().decode(blob.subarray(4, 4 + length)))
          : undefined;

      expect({
        status: response.status,
        tooLarge: field(list, "tooLarge"),
        files: field(list, "files"),
      }).toStrictEqual({
        status: 200,
        tooLarge: ["huge"],
        files: [
          ["small@1.0.0/package.json", expect.any(Number)],
          ["small@1.0.0/index.d.ts", 35],
        ],
      });
    });

    it("gives the types of a package whose package.json isn't JSON, reading it as empty, never as a failure that may pass", async () => {
      const fixture: FixtureApp = {
        name: "broken-manifest",
        packages: [
          {
            name: "broken",
            version: "1.0.0",
            files: {
              "package.json": "{ not json",
              "index.d.ts": "export declare const value: number;",
            },
          },
        ],
        direct: { broken: "1.0.0" },
        imports: { broken: ["value"] },
        code: "",
      };
      const response = await ask(builder(), "/types", {
        lock: await lockOf(fixture),
        types: { direct: {}, packages: {} },
      });

      expect(response.status).toBe(200);
    });

    it("gives a lock's declaration files and package.json for the type check", async () => {
      const fixture: FixtureApp = {
        name: "typed",
        packages: [
          {
            name: "typed",
            version: "1.0.0",
            files: {
              "index.js": "export const value = 1;",
              "index.d.ts": "export declare const value: number;",
            },
          },
        ],
        direct: { typed: "1.0.0" },
        imports: { typed: ["value"] },
        code: "",
      };
      const response = await ask(builder(), "/types", {
        lock: await lockOf(fixture),
        types: { direct: {}, packages: {} },
      });
      const blob = new Uint8Array(await response.arrayBuffer());
      const length = new DataView(blob.buffer, blob.byteOffset).getUint32(
        0,
        true
      );
      const list: unknown = JSON.parse(
        new TextDecoder().decode(blob.subarray(4, 4 + length))
      );

      expect(field(list, "files")).toStrictEqual([
        ["typed@1.0.0/package.json", expect.any(Number)],
        ["typed@1.0.0/index.d.ts", 35],
      ]);
    });
  });

  describe("its server as root", () => {
    it("reads only a plain file a build wrote, within its size, no link followed and no pipe waited on", async () => {
      const dir = mkdtempSync(path.join(work, "written-"));
      const secret = path.join(work, "secret");
      writeFileSync(secret, "not the build's");
      writeFileSync(path.join(dir, "plain.js"), "export {};");
      symlinkSync(secret, path.join(dir, "linked.js"));
      execFileSync("mkfifo", [path.join(dir, "pipe.js")]);
      const read = async (name: string, limit = 1024) => {
        try {
          const opened = await openWritten(path.join(dir, name), limit);
          if (opened === "output") {
            return opened;
          }
          const text = await opened.handle.readFile("utf-8");
          await opened.handle.close();
          return text;
        } catch (error) {
          return error instanceof BuildError
            ? `${error.kind}: ${error.message}`
            : error;
        }
      };
      const refused =
        "refused: The App's packages' build wrote something other than files.";

      expect({
        plain: await read("plain.js"),
        tooLarge: await read("plain.js", 4),
        linked: await read("linked.js"),
        pipe: await read("pipe.js"),
      }).toStrictEqual({
        plain: "export {};",
        tooLarge: "output",
        linked: refused,
        pipe: refused,
      });
    });

    it("ends a process's run when it exits, though a process it started still holds its output", async () => {
      const dir = mkdtempSync(path.join(work, "holder-"));
      const script = path.join(dir, "holder.mjs");
      const pidFile = path.join(dir, "pid");
      // It starts a process that keeps its output open and sleeps, answers,
      // and exits.
      writeFileSync(
        script,
        `import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
const holder = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: ["ignore", "inherit", "ignore"], detached: true });
writeFileSync(${JSON.stringify(pidFile)}, String(holder.pid));
holder.unref();
process.stdout.write("answered\\n", () => process.exit(0));
`
      );
      const ended = await runProcess(script, "", {
        deadline: Number.POSITIVE_INFINITY,
        rssBytes: Number.MAX_SAFE_INTEGER,
        user: undefined,
      });
      process.kill(Number(readFileSync(pidFile, "utf-8")), "SIGKILL");

      expect({ code: ended.code, out: ended.out }).toStrictEqual({
        code: 0,
        out: "answered\n",
      });
    });

    it("runs a build's processes with Rolldown's threads and the heap held to the same numbers on every machine", async () => {
      const dir = mkdtempSync(path.join(work, "env-"));
      const script = path.join(dir, "env.mjs");
      writeFileSync(
        script,
        `const heap = process.execArgv.filter((flag) => flag.includes("space-size"));
process.stdout.write(JSON.stringify({ rayon: process.env.RAYON_NUM_THREADS, rolldown: process.env.ROLLDOWN_WORKER_THREADS, tokio: process.env.TOKIO_WORKER_THREADS, heap }));
`
      );
      const ended = await runProcess(script, "", {
        deadline: Number.POSITIVE_INFINITY,
        rssBytes: Number.MAX_SAFE_INTEGER,
        user: undefined,
        threads: builderLimits.buildThreads,
        heapMb: builderLimits.buildHeapMb,
      });

      expect(JSON.parse(ended.out)).toStrictEqual({
        rayon: "1",
        rolldown: "1",
        tokio: "1",
        heap: ["--max-old-space-size=512", "--max-semi-space-size=8"],
      });
    });

    it("takes a process whose heap fills for the memory limit, never a stop that may pass", async () => {
      const dir = mkdtempSync(path.join(work, "heap-"));
      const script = path.join(dir, "heap.mjs");
      writeFileSync(
        script,
        "const kept = []; for (;;) { kept.push(new Array(1e6).fill(kept.length)); }\n"
      );
      const ended = await runProcess(script, "", {
        deadline: Number.POSITIVE_INFINITY,
        rssBytes: Number.MAX_SAFE_INTEGER,
        user: undefined,
        heapMb: 32,
      });

      expect(ended.limit).toBe("memory");
    });

    it("refuses to run builds as root: without both users, or with root as one", () => {
      const users = {
        BUILDER_STORE_USER: "10001:10001",
        BUILDER_BUILD_USER: "10002:10002",
      };

      expect({
        asRoot: started(users, 0),
        rootWithout: started({ BUILDER_STORE_USER: "10001:10001" }, 0),
        rootAsBuild: started({ ...users, BUILDER_BUILD_USER: "0:0" }, 0),
        notRoot: started({}, 501),
      }).toStrictEqual({
        asRoot: {
          storeUser: { uid: 10_001, gid: 10_001 },
          buildUser: { uid: 10_002, gid: 10_002 },
        },
        rootWithout:
          "As root, the builder needs BUILDER_STORE_USER and BUILDER_BUILD_USER to run builds as",
        rootAsBuild:
          "BUILDER_BUILD_USER is not uid:gid of a user other than root",
        notRoot: { storeUser: undefined, buildUser: undefined },
      });
    });
  });
});
