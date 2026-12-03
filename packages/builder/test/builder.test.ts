import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";

import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import {
  needsNode,
  npmTarballPath,
  packageBuildAnswerSchema,
  packageFileName,
} from "@grasp-os/shared/packages";
import type { GraspLock } from "@grasp-os/shared/packages";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { builderServer } from "../src/server.ts";
import { storeAt } from "../src/store.ts";
import { cases } from "./cases.ts";
import type { FixtureApp, FixturePackage } from "./cases.ts";

// The builder through its one way in (server.ts), with real Rolldown, on
// packages a registry stand-in serves by the npm tarball path, as the
// gateway's package store serves them in the builder's container.

const work = mkdtempSync(path.join(tmpdir(), "grasp-builder-test-"));
/** Tarballs the stand-in serves, by path. */
const served = new Map<string, Uint8Array>();
const registry = createServer((request, response) => {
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

/** `pkg` as npm serves it, a gzipped tarball of `package/`, served by the stand-in; its integrity. */
const published = (
  pkg: FixturePackage,
  extra: Record<string, unknown> = {}
): string => {
  const dir = mkdtempSync(path.join(work, "pack-"));
  const files: Record<string, string> = {
    "package.json": JSON.stringify({
      name: pkg.name,
      version: pkg.version,
      main: "index.js",
      ...extra,
      ...(pkg.dependencies === undefined
        ? {}
        : { dependencies: pkg.dependencies }),
    }),
    ...pkg.files,
  };
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(dir, "package", file)), {
      recursive: true,
    });
    writeFileSync(path.join(dir, "package", file), text);
  }
  // Without macOS's AppleDouble files, which no npm tarball has.
  execFileSync(
    "tar",
    ["-czf", path.join(dir, "package.tgz"), "-C", dir, "package"],
    {
      env: { ...process.env, COPYFILE_DISABLE: "1" },
    }
  );
  const tarball = new Uint8Array(readFileSync(path.join(dir, "package.tgz")));
  served.set(npmTarballPath(pkg.name, pkg.version), tarball);
  return `sha512-${createHash("sha512").update(tarball).digest("base64")}`;
};

/** The lock of `app`, its packages published. */
const lockOf = (app: FixtureApp): GraspLock => ({
  lockfileVersion: 2,
  registry: npmRegistryOrigin,
  requested: { ...app.direct },
  direct: { ...app.direct },
  entries: Object.keys(app.imports).toSorted(),
  packages: Object.fromEntries(
    app.packages.map((pkg) => {
      // The cases' package.json is in their files: published as it is.
      const integrity = published(pkg);
      return [
        `${pkg.name}@${pkg.version}`,
        {
          name: pkg.name,
          version: pkg.version,
          integrity,
          license: "MIT",
          publishedAt: "2026-01-01T00:00:00.000Z",
          dependencies: pkg.dependencies ?? {},
        },
      ];
    })
  ),
});

/** A builder of its own, its store in a fresh folder. */
const builder = () =>
  builderServer(storeAt(mkdtempSync(path.join(work, "store-")), registryUrl));

const ask = async (
  handle: ReturnType<typeof builder>,
  pathname: string,
  body: unknown
): Promise<Response> =>
  await handle(
    new Request(`http://builder${pathname}`, {
      method: "POST",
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

const built = async (app: FixtureApp, handle = builder()) => {
  const response = await ask(handle, "/build", {
    lock: lockOf(app),
    target: "browser",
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

  describe("the builder's builds", () => {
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
  });

  describe("the builder's refusals", () => {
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
      const fixture = refusalApp({ "index.js": "export const value = 1;" });
      const lock = lockOf(fixture);
      served.set(npmTarballPath("subject", "1.0.0"), new Uint8Array([1, 2, 3]));
      const response = await ask(builder(), "/build", {
        lock,
        target: "browser",
        imports: fixture.imports,
      });
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual({
        refusal:
          "subject@1.0.0's tarball doesn't match the integrity in the lock.",
      });
    });
  });

  describe("the builder's way in", () => {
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
        lock: lockOf(fixture),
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
});
