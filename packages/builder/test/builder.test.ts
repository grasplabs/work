import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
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
import { childUsersOf } from "../src/run.ts";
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
const registry = createServer((request, response) => {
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
  response.writeHead(200).end(tarball);
});
let registryUrl = "";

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
  storeDir = mkdtempSync(path.join(work, "store-"))
) =>
  builderServer({
    storeDir,
    packagesUrl: registryUrl,
    workDir: work,
    limits: { ...builderLimits, ...limits },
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

/** The disk share that gives a build `bytes` of the test's disk as it is now. */
const shareOf = (bytes: number): number => {
  const disk = statfsSync(tmpdir());
  return bytes / (disk.bavail * disk.bsize);
};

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

    it("refuses a tarball that doesn't match the lock's integrity, unpacking none of it", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const lock = subjectLock(
        await tarballOf([fileEntry("index.js", "export const value = 1;")])
      );
      served.set(npmTarballPath("subject", "1.0.0"), new Uint8Array([1, 2, 3]));
      const response = await ask(builder({}, storeDir), "/build", {
        lock,
        target: "browser",
        imports: { subject: ["value"] },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual({
        refusal:
          "subject@1.0.0's tarball doesn't match the integrity in the lock.",
      });
      expect(
        pathsUnder(storeDir).filter((at) => at.endsWith("index.js"))
      ).toStrictEqual([]);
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
        { diskShare: shareOf(8 * 1024 * 1024) }
      );
      const hugeAnswer: unknown = await huge.json();

      expect(deep.status).toBe(200);
      expect(huge.status).toBe(422);
      expect(String(field(hugeAnswer, "refusal"))).toMatch(
        /^The App's packages need more room than the builder has: more than \d+ MB, or [\d,]+ files and folders\.$/u
      );
    });

    it("refuses a path longer than a file system holds, and nothing else of it is kept", async () => {
      const response = await build(
        await tarballOf([fileEntry(`${"a".repeat(5000)}.js`, "x")]),
        {}
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual({
        refusal: "subject@1.0.0 has a path longer than a file system holds.",
      });
    });

    it("answers a disk full of other builds' packages unavailable, clears them, then builds", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      await built(
        refusalApp({ "index.js": "export const value = 1;" }),
        builder({}, storeDir)
      );
      const tarball = await tarballOf([
        fileEntry("index.js", new Uint8Array(64 * 1024 * 1024)),
      ]);
      const full = await build(
        tarball,
        { diskShare: shareOf(8 * 1024 * 1024) },
        storeDir
      );
      const cleared = ["files", "locks"].filter((kept) =>
        existsSync(path.join(storeDir, kept))
      );
      const again = await build(tarball, {}, storeDir);

      expect(full.status).toBe(503);
      expect(cleared).toStrictEqual([]);
      expect(again.status).toBe(200);
    });

    it("answers before deleting what a stopped store process left, moved out of the next one's way", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const left = path.join(storeDir, "work", "making-left");
      for (let at = 0; at < 50; at += 1) {
        mkdirSync(path.join(left, `folder${at}`, "inner"), { recursive: true });
      }
      // A store process that hangs on its one fetch until its time ends.
      hanging.add(npmTarballPath("subject", "1.0.0"));
      const response = await build(
        await tarballOf([fileEntry("index.js", "export const value = 1;")]),
        { buildMs: 1000 },
        storeDir
      );
      hanging.clear();

      expect(response.status).toBe(200);
      expect(existsSync(path.join(storeDir, "work"))).toBeFalsy();
      await vi.waitFor(() => {
        expect(readdirSync(path.join(storeDir, "trash"))).toStrictEqual([]);
      });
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
      const modes = pathsUnder(storeDir)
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
      // Its packages fetched already: nothing left to go on with.
      const storeDir = mkdtempSync(path.join(work, "store-"));
      await built(fixture, builder({}, storeDir));
      const answer = await built(fixture, builder({ buildMs: 1 }, storeDir));

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        "The App's packages took longer than 0.001 seconds to build.",
      ]);
    });

    it("answers a build stopped by time unavailable while it fetched more, to go on where it stopped", async () => {
      const lock = await lockOf(
        refusalApp(
          { "index.js": 'export { other as value } from "other";' },
          {
            packages: [
              {
                name: "other",
                version: "1.0.0",
                files: { "index.js": "export const other = 1;" },
              },
            ],
          }
        )
      );
      const subjectKey = "subject@1.0.0";
      const withEdge = {
        ...lock,
        packages: {
          ...lock.packages,
          [subjectKey]: {
            ...lock.packages[subjectKey],
            dependencies: { other: "1.0.0" },
          },
        },
      };
      const storeDir = mkdtempSync(path.join(work, "store-"));
      const request = {
        lock: withEdge,
        target: "browser",
        imports: { subject: ["value"] },
      };
      // `other` arrives, `subject` hangs until the time ends.
      hanging.add(npmTarballPath("subject", "1.0.0"));
      const stopped = await ask(
        builder({ buildMs: 1000 }, storeDir),
        "/build",
        request
      );
      hanging.clear();
      const again = await ask(builder({}, storeDir), "/build", request);
      const answer = packageBuildAnswerSchema.parse(await again.json());

      expect(stopped.status).toBe(503);
      await expect(stopped.json()).resolves.toStrictEqual({
        unavailable: true,
      });
      expect(answer.ok && answer.refused).toStrictEqual({});
    });

    it("refuses a build past its memory, every entry", async () => {
      const answer = await built(fixture, builder({ rssBytes: 1 }));

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        tooLargeSentence("subject", true),
      ]);
    });

    it("refuses a build whose files are past their size, every entry", async () => {
      const answer = await built(fixture, builder({ outputBytes: 10 }));

      expect(answer.ok && answer.refused.subject).toStrictEqual([
        tooLargeSentence("subject", true),
      ]);
    });

    it("answers busy past an organization's share of the queue, while another organization's builds still wait their turn", async () => {
      const handle = builder({ waiting: 4, waitingPerOrganization: 1 });
      const lock = await lockOf(fixture);
      const request = async (organization: string) =>
        await ask(
          handle,
          "/build",
          { lock, target: "browser", imports: fixture.imports },
          organization
        );
      const statuses = await Promise.all(
        ["first", "first", "first", "second"].map(async (organization) => {
          const { status } = await request(organization);
          return status;
        })
      );

      expect(statuses).toStrictEqual([200, 200, 503, 200]);
    });

    it("gives the turn to another organization's build when one waits, before more of the same one's", async () => {
      const handle = builder({ waiting: 4, waitingPerOrganization: 2 });
      const lock = await lockOf(fixture);
      const order: string[] = [];
      await Promise.all(
        ["first 1", "first 2", "first 3", "second 1"].map(async (each) => {
          const response = await ask(
            handle,
            "/build",
            { lock, target: "browser", imports: fixture.imports },
            each.split(" ")[0]
          );
          expect(response.status).toBe(200);
          order.push(each);
        })
      );

      expect(order).toStrictEqual([
        "first 1",
        "second 1",
        "first 2",
        "first 3",
      ]);
    });

    it("clears the store's packages after a build where the disk runs low, and fetches them again", async () => {
      const storeDir = mkdtempSync(path.join(work, "store-"));
      // A share past the whole room: the store is cleared after every build.
      const handle = builder({ diskShare: 2 }, storeDir);
      const first = await built(fixture, handle);
      const cleared = ["files", "locks"].filter((kept) =>
        existsSync(path.join(storeDir, kept))
      );
      const again = await built(fixture, handle);

      expect(cleared).toStrictEqual([]);
      expect(canonical(again)).toBe(canonical(first));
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
