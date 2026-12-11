import { createHash } from "node:crypto";
import { once } from "node:events";
import {
  existsSync,
  chmodSync,
  lstatSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gzipSync } from "node:zlib";

import { npmRegistryOrigin } from "@grasp-os/shared/dependencies";
import {
  entryLoads,
  isPackageAssetType,
  kitModuleName,
  needsNode,
  npmTarballPath,
  packageAssetAddress,
  packageAssetOf,
  packageBuildEntries,
  packageBuildFiles,
  packageBuilderContract,
  packageClassBytes,
  packageFileOf,
  packageManifestSchema,
  stylesheetClassChars,
  packageTypesHeadSchema,
  tooLargeSentence,
  tooLargeTogetherSentence,
} from "@grasp-os/shared/packages";
import type { GraspLock } from "@grasp-os/shared/packages";
import { packTar } from "modern-tar";
import type { TarEntry } from "modern-tar";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { withUrls } from "../src/assets.ts";
import { builderServer } from "../src/server.ts";
import {
  builderLimits,
  tookTooLong,
  tooLargeToBuild,
} from "../src/settings.ts";
import type { BuilderLimits } from "../src/settings.ts";
import { createStore } from "../src/store.ts";
import { collectTypes } from "../src/types.ts";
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
// 3. A hostile tarball (paths that leave the package, links, an archive
//    that can't be written) writes outside its package, or a real package
//    of any size or depth is refused.
// 4. A build that runs past its time, its heap, what a page's file or an
//    App's server takes is answered anything but its refusal, or its
//    answer's files aren't what its manifest says.
// 5. A registry that stalls, a download cut short or a disk that can't be
//    written becomes a refusal kept for good.
// 6. A build's folder outlives its answer, or the next build waits on an
//    answer nobody reads, or its log names whose it was.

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
/** Says `asked` each time the stand-in is asked for a path. */
const askedNow = new EventTarget();
/** Slow downloads being sent now, and the most at once. */
let sending = 0;
let mostSending = 0;
const registry = createServer((request, response) => {
  asked.set(request.url ?? "", (asked.get(request.url ?? "") ?? 0) + 1);
  askedNow.dispatchEvent(new Event("asked"));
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
  sending += 1;
  mostSending = Math.max(mostSending, sending);
  response.on("close", () => {
    sending -= 1;
  });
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
  const files: Record<string, string | Uint8Array> = {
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

/** A builder of its own, its builds' folders in `workDir`, held to `limits`. */
const builder = (
  limits: Partial<BuilderLimits> = {},
  workDir = mkdtempSync(path.join(work, "builds-"))
) =>
  builderServer({
    packagesUrl: registryUrl,
    workDir,
    limits: { ...builderLimits, ...limits },
  });

const ask = async (
  handle: ReturnType<typeof builder>,
  pathname: string,
  body: object,
  signal?: AbortSignal
): Promise<Response> =>
  await handle(
    new Request(`http://builder${pathname}`, {
      method: "POST",
      body: JSON.stringify({ contract: packageBuilderContract, ...body }),
      ...(signal === undefined ? {} : { signal }),
    })
  );

/** Once the stand-in was asked for tarball path `at` `times` times in all. */
const askedFor = async (at: string, times: number): Promise<void> => {
  while ((asked.get(at) ?? 0) < times) {
    // oxlint-disable-next-line no-await-in-loop -- until the next ask
    await once(askedNow, "asked");
  }
};

/** The log record `response` carries (server.ts `logHeader`), its times as "a number". */
const recordOf = (response: Response): unknown =>
  JSON.parse(
    response.headers.get("x-builder-log") ?? "null",
    (key, value: unknown) =>
      key === "ms" && typeof value === "number" ? "a number" : value
  );

const askToRead = async (
  handle: ReturnType<typeof builder>,
  pathname: string
): Promise<Response> => await handle(new Request(`http://builder${pathname}`));

/** By code unit, never a locale's collation. */
const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

/** `value` as JSON with every object's keys sorted. */
const canonical = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "object" && item !== null && !Array.isArray(item)
      ? Object.fromEntries(
          Object.entries(item).toSorted(([a], [b]) => (a < b ? -1 : 1))
        )
      : item
  );

/** The SHA-256 of `bytes`, hex. */
const sha256Hex = (bytes: Uint8Array | string): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The file name of the address `url` runs to, or none. */
const urlFileName = (url: unknown): string =>
  typeof url === "string" ? path.basename(new URL(url).pathname) : "";

const decoder = new TextDecoder();

/**
 * `response`'s body: its first line as JSON, and the bytes after it; its
 * length checked against what the answer says it is (server.ts
 * `answerLengthHeader`), which the gateway keeps it by.
 */
const framed = async (
  response: Response
): Promise<{ head: unknown; rest: Uint8Array }> => {
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (Number(response.headers.get("x-answer-length")) !== bytes.byteLength) {
    throw new Error("The answer isn't as long as it says");
  }
  const end = bytes.indexOf(10);
  return {
    head: JSON.parse(decoder.decode(bytes.subarray(0, end))),
    rest: bytes.subarray(end + 1),
  };
};

/**
 * A build's answer read: its manifest, each file's code and bytes by
 * address (each file's bytes checked against the manifest's size and
 * SHA-256, and no byte past them), each entry's module and which stand in
 * for CommonJS.
 */
const readBuild = async (response: Response) => {
  const { head, rest } = await framed(response);
  const manifest = packageManifestSchema.parse(head);
  const code = new Map<string, string>();
  const bytesOf = new Map<string, Uint8Array>();
  let at = 0;
  for (const file of manifest.files) {
    const bytes = rest.subarray(at, at + file.size);
    at += file.size;
    if (
      bytes.byteLength !== file.size ||
      createHash("sha256").update(bytes).digest("hex") !== file.sha256
    ) {
      throw new Error(`${file.address} isn't what the manifest says`);
    }
    code.set(file.address, decoder.decode(bytes));
    bytesOf.set(file.address, bytes);
  }
  if (at !== rest.byteLength) {
    throw new Error("The answer has bytes past its manifest's files");
  }
  const { entries, refused } = manifest;
  return {
    manifest,
    code,
    bytesOf,
    modules: Object.fromEntries(
      Object.entries(entries).map(([entry, { file }]) => [
        entry,
        code.get(file) ?? "",
      ])
    ),
    refused,
    commonJs: Object.keys(entries)
      .filter((entry) => entries[entry]?.commonJs === true)
      .toSorted(),
  };
};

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
  return await readBuild(response);
};

/** `answer`'s files written to a new folder under their names (a module's address, another's SHA-256 and type): the folder. */
const writtenOut = (answer: Awaited<ReturnType<typeof built>>): string => {
  const dir = mkdtempSync(path.join(work, "run-"));
  for (const { address, sha256, type } of answer.manifest.files) {
    writeFileSync(
      path.join(
        dir,
        isPackageAssetType(type)
          ? packageAssetOf(sha256, type)
          : packageFileOf(address)
      ),
      answer.bytesOf.get(address) ?? new Uint8Array()
    );
  }
  return dir;
};

/** What `app`'s code answers, run in Node against its build for `target`. */
const runOf = async (
  app: FixtureApp,
  target: "browser" | "worker" = "browser"
): Promise<unknown> => {
  const answer = await built(app, builder(), target);
  const dir = writtenOut(answer);
  let { code } = app;
  for (const entry of Object.keys(app.imports).toSorted(
    (a, b) => b.length - a.length
  )) {
    code = code.replaceAll(
      JSON.stringify(entry),
      JSON.stringify(
        `./${packageFileOf(answer.manifest.entries[entry]?.file ?? "")}`
      )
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
  files: Record<string, string | Uint8Array>,
  { packages = [], ...extra }: Partial<FixtureApp> = {}
): FixtureApp => ({
  name: "refusal",
  packages: [{ name: "subject", version: "1.0.0", files }, ...packages],
  direct: { subject: "1.0.0" },
  imports: { subject: ["value"] },
  code: "",
  ...extra,
});

/** What package `subject`, importing its `value` from `source`, is refused for. */
const importRefused = async (source: string) => {
  const answer = await built(
    refusalApp({
      "index.js": `export { value } from ${JSON.stringify(source)};`,
    })
  );
  return answer.refused.subject;
};

/**
 * What package `subject` is refused for, whose module imports its
 * stylesheet, which `@import`s `specifier`: beside it an image, a native
 * addon, a document, and a stylesheet its browser field maps to nothing.
 */
const stylesheetImportRefused = async (specifier: string) => {
  const answer = await built(
    refusalApp({
      "index.js": 'import "./style.css"; export const value = 1;',
      "style.css": `@import ${JSON.stringify(specifier)};\n.a{color:red}`,
      "pic.png": new Uint8Array([0x89, 0x50]),
      "addon.node": "x",
      "page.html": "<p>x</p>",
      "package.json": JSON.stringify({
        name: "subject",
        version: "1.0.0",
        main: "index.js",
        browser: { "./gone.css": false },
      }),
    })
  );
  return answer.refused;
};

/** A package's files whose `value` loads `count` modules as it runs, each a file of its own. */
const loading = (count: number): Record<string, string> => ({
  "index.js": `export const value = () => Promise.all([${Array.from(
    { length: count },
    (_, at) => `import("./m${at}.js")`
  ).join(",")}]);`,
  ...Object.fromEntries(
    Array.from({ length: count }, (_, at) => [
      `m${at}.js`,
      `export const n = ${at};`,
    ])
  ),
});

/** The lock of package `subject`, served as `tarball`. */
const subjectLock = (tarball: Uint8Array): GraspLock => ({
  lockfileVersion: 2,
  registry: npmRegistryOrigin,
  requested: { subject: "1.0.0" },
  direct: { subject: "1.0.0" },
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

/** A package.json of ES module `name`, its `main` index.js. */
const esmManifest = (name: string): string =>
  manifest(name, "index.js", "module");

/** File `index.js` of a tarball `depth` folders deep, its folders its own (`at`). */
const nested = (at: number, depth: number): string =>
  `${Array.from({ length: depth }, (_, level) => `d${at}-${level}`).join("/")}/index.js`;

/** Every path under `dir`, by its path inside it. */
const pathsUnder = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf-8" });

/** An App of one package `name` of about 300 KB of text, which compresses little. */
const slowAppOf = (name: string): FixtureApp => ({
  name,
  packages: [
    {
      name,
      version: "1.0.0",
      files: {
        "index.js": "export const value = 1;",
        "data.txt": Array.from({ length: 300_000 }, (_, at) =>
          ((at * 2_654_435_761) % 36).toString(36)
        ).join(""),
      },
    },
  ],
  direct: { [name]: "1.0.0" },
  imports: { [name]: ["value"] },
  code: "",
});

const caseNamed = (name: string): FixtureApp => {
  const found = cases.find((app) => app.name === name);
  if (found === undefined) {
    throw new Error(name);
  }
  return found;
};

const aliased = (data: string) =>
  refusalApp(
    {
      "package.json": JSON.stringify({
        name: "subject",
        version: "1.0.0",
        exports: {
          ".": "./index.js",
          "./data": "./data.json",
          "./styles": "./style.css",
          "./logo": "./logo.png",
        },
      }),
      "index.js": "export const value = 1;",
      "data.json": data,
      "style.css": "a {}",
      "logo.png": "x",
    },
    {
      imports: {
        subject: ["value"],
        "subject/data": ["default", "prefix"],
        "subject/styles": ["default"],
        "subject/logo": ["default"],
      },
    }
  );

/** From a package's folder in the layout (store.ts) up to the builder's `workDir`. */
const upToWorkDir = "./../../../../../";

/** An App of package `subject`, of `index` and its package.json's `own` fields, depending on package `b` of package.json fields `b` and files `bFiles` besides. */
const withB = (
  index: string,
  b: Record<string, unknown>,
  own: Record<string, unknown> = {},
  bFiles: Record<string, string> = {}
): FixtureApp => ({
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
          ...own,
        }),
        "index.js": index,
        "other.js": "export const value = 2;",
      },
    },
    {
      name: "b",
      version: "1.0.0",
      files: {
        "package.json": JSON.stringify({ name: "b", version: "1.0.0", ...b }),
        "index.js": "export const value = 3;",
        ...bFiles,
      },
    },
  ],
  direct: { subject: "1.0.0" },
  imports: { subject: ["value"] },
  code: "",
});

/** What a builder answers for an App whose package `subject` imports `source`, which isn't there for it. */
const notThere = (source: string) => ({
  status: 200,
  body: {
    subject: [
      `subject@1.0.0 imports ${source}, which isn't in its package or the packages it depends on.`,
    ],
  },
});

/** What a builder answers for an App it builds whole. */
const builtWhole = { status: 200, body: {} };

/** The same answer, for a file that is there and one that isn't. */
const twice = <T>(answer: T): T[] => [answer, answer];

/**
 * What a builder whose work folder holds `there.js` answers for `appOf`
 * of `there.js` and of `nowhere.js`, a file outside the packages that is
 * there and one that isn't: its status and body for each.
 */
const answersFor = async (appOf: (file: string) => FixtureApp) => {
  const workDir = mkdtempSync(path.join(work, "builds-"));
  writeFileSync(path.join(workDir, "there.js"), "export const value = 1;");
  /** What the builder answers for `app`: its status, and what it refused. */
  const answerOf = async (app: FixtureApp) => {
    const response = await ask(builder({}, workDir), "/build", {
      lock: await lockOf(app),
      target: "browser",
      imports: app.imports,
    });
    if (response.status !== 200) {
      const body: unknown = await response.json();
      return { status: response.status, body };
    }
    const { manifest: answered } = await readBuild(response);
    return { status: 200, body: answered.refused };
  };
  const answers: unknown[] = [];
  for (const file of ["there.js", "nowhere.js"]) {
    // oxlint-disable-next-line no-await-in-loop -- one package served at a time
    answers.push(await answerOf(appOf(file)));
  }
  return answers;
};

/** `app` asked of a builder held to `limits`: its status, what it says (a build's manifest), and how its record is found. */
const askedOf = async (
  app: FixtureApp,
  limits: Partial<BuilderLimits>,
  target: "browser" | "worker" = "browser"
) => {
  const response = await ask(builder(limits), "/build", {
    lock: await lockOf(app),
    target,
    imports: app.imports,
  });
  let body: unknown;
  if (response.status === 200) {
    ({ manifest: body } = await readBuild(response));
  } else {
    body = await response.json();
  }
  const record = recordOf(response);
  return {
    status: response.status,
    body,
    found: [
      field(record, "level"),
      field(record, "outcome"),
      field(record, "why"),
    ],
  };
};

const build = async (tarball: Uint8Array, limits: Partial<BuilderLimits>) =>
  await ask(builder(limits), "/build", {
    lock: subjectLock(tarball),
    target: "browser",
    imports: { subject: ["value"] },
  });

/** The build request of package `name`, served as one module: a small one unless named. */
const buildRequestOf = async (
  name: string,
  module = "export const value = 1;"
) => {
  const app: FixtureApp = {
    name,
    packages: [
      {
        name,
        version: "1.0.0",
        files: { "index.js": module },
      },
    ],
    direct: { [name]: "1.0.0" },
    imports: { [name]: ["value"] },
    code: "",
  };
  return { lock: await lockOf(app), target: "browser", imports: app.imports };
};

/** `response`'s status, once its body has been read: a build's turn ends only then. */
const statusOf = async (response: Response): Promise<number> => {
  await response.arrayBuffer();
  return response.status;
};

/** What `response` says: its status and its JSON. */
const said = async (response: Response) => {
  const body: unknown = await response.json();
  return { status: response.status, body };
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
        "ec8ba36900187a12faa12ae17f02a56d7e6e704e20a46fdf337ebc2704db76f0",
      "two side-effect-free entries importing different packages with side effects":
        "bfc4e2656a08736b19edd1fd59a08c178b45b33fe830117a9d32d2b6c788603d",
      "entries with side effects, in the order imported, one only another page takes":
        "730d7383ce9ef6993eda577c13102318358396844e511e8b33bada598402fc72",
      "a CommonJS package requiring an ES module one, inside a function":
        "78e8395517b17c1d5345a7b11bb036a308c21deee2f2c2d93e13a2defd50f4e7",
      "a guarded require of a package that throws as it loads":
        "ea8d6699bb62844580d3431fd331b8455ef44944f8aecf74f2f5aabc54ec2f6f",
      "two CommonJS packages requiring each other as they load":
        "6deff47b01021d336cbfbef573009b3ab370b122d1539e7a89d19c80e8e99c3b",
      "two ES module packages importing each other":
        "ab29dedd1acc2376755d793cd4bf1b3deaaaaa034a76a1dc7a0a69d34acb6324",
      "a CommonJS default read by a .mjs module and by a plain ES module":
        "1893037ccc78ba6d5780b91f379f692a06e932bcdd6125cd3c5ba2e14f366866",
      "a live binding through another package's export *":
        "36469e812562a81f358cd0add5253567d1c7ab5746e655c7c4a31a7a2960714d",
      "a namespace read by name":
        "acd3778aec3864958139de99128460172f181a766cb09c421e83c845eb8689e3",
      "an entry reaching a module its package lists with side effects, and a CommonJS entry":
        "c991c456b81037b30931b60de6ea867b6a50fe4b22fda3dd840041797a2467d2",
      "two versions of one package, two instances":
        "1b7af6632febc93bca885ac17cf1eba4d9af3c07380eac4527aa6dabce4b00e4",
      "a dual package required by CommonJS and imported by an ES module":
        "4ab186f06eb8f3229f9e2de1773dcbe049ab0b0f6e7bc660e4867d41c7604bd2",
      "an import() of another package":
        "4c0356bee2f028a3fb9ad8a15a427b59f892d6a9e91aaeccd4f1656f384a26cb",
      "a package's JSON files, a set imported whole and by property, and its package.json":
        "254de8d7353de0f8697e4220e6a80d7b92b7e15d8cec6c279c34ccd2618477f3",
    };

    it.each(cases)("builds $name to the same bytes every time", async (app) => {
      const first = await built(app);
      const again = await built(app);

      const bytesOf = (answer: typeof first): string =>
        canonical([answer.manifest, [...answer.code]]);

      expect(bytesOf(again)).toBe(bytesOf(first));
      expect(createHash("sha256").update(bytesOf(first)).digest("hex")).toBe(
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

    it("runs a server's package whose guarded import of a module that throws as it loads fails only where it is imported", async () => {
      await expect(
        runOf(
          {
            name: "guarded",
            packages: [
              {
                name: "guarded",
                version: "1.0.0",
                files: {
                  "index.js":
                    'export const ready = "ready";\nexport const load = async () => { try { return (await import("./broken.js")).x; } catch (error) { return error.message; } };',
                  "broken.js":
                    'export const x = 1;\nthrow new Error("broken");',
                },
              },
            ],
            direct: { guarded: "1.0.0" },
            imports: { guarded: ["ready", "load"] },
            code: 'import { ready, load } from "guarded";\nexport const run = async () => [ready, await load()];',
          },
          "worker"
        )
      ).resolves.toStrictEqual(["ready", "broken"]);
    });

    it("runs one entry of a server's packages though another entry of the same build throws as it loads, the App not importing it", async () => {
      await expect(
        runOf(
          {
            name: "siblings",
            packages: [
              {
                name: "fine",
                version: "1.0.0",
                files: { "index.js": 'export const value = "fine";' },
              },
              {
                name: "throws",
                version: "1.0.0",
                files: {
                  "index.js":
                    'export const value = 1;\nthrow new Error("throws");',
                },
              },
            ],
            direct: { fine: "1.0.0", throws: "1.0.0" },
            imports: { fine: ["value"], throws: ["value"] },
            code: 'import { value } from "fine";\nexport const run = () => value;',
          },
          "worker"
        )
      ).resolves.toBe("fine");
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

    it("builds a package whose browser field leads back to itself", async () => {
      await expect(
        runOf({
          name: "looped",
          packages: [
            {
              name: "looped",
              version: "1.0.0",
              files: {
                "package.json": JSON.stringify({
                  name: "looped",
                  version: "1.0.0",
                  main: "index.js",
                  browser: { "./index.js": "./index.js", looped: "./index.js" },
                }),
                "index.js": 'exports.where = "itself";',
              },
            },
          ],
          direct: { looped: "1.0.0" },
          imports: { looped: ["where"] },
          code: 'import { where } from "looped";\nexport const run = () => where;',
        })
      ).resolves.toBe("itself");
    });

    it("gives a package that branches on NODE_ENV its production branch", async () => {
      await expect(
        runOf({
          name: "branching",
          packages: [
            {
              name: "branching",
              version: "1.0.0",
              files: {
                "index.js":
                  'exports.mode = process.env.NODE_ENV === "production" ? "production" : "development";',
              },
            },
          ],
          direct: { branching: "1.0.0" },
          imports: { branching: ["mode"] },
          code: 'import { mode } from "branching";\nexport const run = () => mode;',
        })
      ).resolves.toBe("production");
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

      expect(answer.commonJs).toStrictEqual(["by-cjs", "by-cts", "by-syntax"]);
    });

    it("names each file by its address, importing the others as ./<address>.js, even where they import each other in a cycle, and runs them written under their addresses", async () => {
      // `a` loads `c` as it runs, `c` imports `b`, `b` imports `a`: each
      // in a chunk of its own, importing each other in a cycle.
      const app: FixtureApp = {
        name: "cyclic",
        packages: [
          {
            name: "cyclic",
            version: "1.0.0",
            files: {
              "package.json": manifest("cyclic", "a.js", "module"),
              "a.js":
                'export const a = () => "a";\nexport const lazy = () => import("./c.js");',
              "b.js":
                'import { a } from "./a.js";\nexport const b = () => "b of " + a();',
              "c.js":
                'import { b } from "./b.js";\nexport const c = () => "c of " + b();',
            },
          },
        ],
        direct: { cyclic: "1.0.0" },
        imports: { "cyclic/a.js": ["a", "lazy"], "cyclic/b.js": ["b"] },
        code: 'import { lazy } from "cyclic/a.js";\nimport { b } from "cyclic/b.js";\nexport const run = async () => [(await lazy()).c(), b()];',
      };
      const answer = await built(app);
      const { files, entries } = answer.manifest;
      const importsOf = new Map(
        files.map((file) => [file.address, file.imports])
      );
      /** Whether `from` reaches `to` through the files' imports. */
      const reaches = (
        from: string,
        to: string,
        seen = new Set<string>()
      ): boolean =>
        (importsOf.get(from) ?? []).some(
          (next) =>
            next === to ||
            (!seen.has(next) && reaches(next, to, seen.add(next)))
        );

      expect({
        exports: Object.values(entries).map(({ exports }) =>
          exports.toSorted()
        ),
        cycle: files.some(({ address }) => reaches(address, address)),
        // Each sibling import in its code, by address, and only those its
        // manifest line lists.
        pointed: files.every(({ address, imports }) => {
          const named = [
            ...(answer.code.get(address) ?? "").matchAll(
              /["`]\.\/(?<name>[^"`]+)["`]/gu
            ),
          ].map((found) => found.groups?.name ?? "");
          return (
            canonical([...new Set(named)].toSorted(byCode)) ===
            canonical(imports.map(packageFileOf))
          );
        }),
        addresses: files.every(
          ({ address }) =>
            /^[0-9a-f]{64}$/u.test(address) &&
            !(answer.code.get(address) ?? "").includes("./~")
        ),
      }).toStrictEqual({
        exports: [["a", "lazy"], ["b"]],
        cycle: true,
        pointed: true,
        addresses: true,
      });
      await expect(runOf(app)).resolves.toStrictEqual([
        "c of b of a",
        "b of a",
      ]);
    });

    it("runs a package's JSON set, read whole and by property, and its package.json", async () => {
      await expect(
        runOf(
          caseNamed(
            "a package's JSON files, a set imported whole and by property, and its package.json"
          )
        )
      ).resolves.toStrictEqual(["mdi", ["home"], "icon-sets"]);
    });

    it("builds a CommonJS package's JSON and text files as the ES modules Rolldown makes of them, without a property the JSON lacks", async () => {
      const app: FixtureApp = {
        name: "data files",
        packages: [
          {
            name: "data",
            version: "1.0.0",
            files: {
              "package.json": manifest("data", "index.js", "commonjs"),
              "index.js": "exports.value = 1;",
              "set.json": JSON.stringify({ prefix: "mdi" }),
              "notes.txt": "hello",
            },
          },
        ],
        direct: { data: "1.0.0" },
        imports: {
          "data/set.json": ["default", "prefix", "absent"],
          "data/notes.txt": ["default"],
        },
        code: 'import set, { prefix } from "data/set.json";\nimport notes from "data/notes.txt";\nexport const run = () => [set.prefix, prefix, notes];',
      };
      const answer = await built(app);

      expect([answer.refused, answer.commonJs]).toStrictEqual([{}, []]);
      await expect(runOf(app)).resolves.toStrictEqual(["mdi", "mdi", "hello"]);
    });

    it("builds a page's stylesheets, one the App imports from a package and one a package's module imports, each its @imports inlined and the fonts and images it points at beside it, named by their bytes' SHA-256, with the classes each declares", async () => {
      // Bytes no text decoder keeps as they are.
      const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0xff, 0x00, 0xfe]);
      const woff2 = new Uint8Array([0x77, 0x4f, 0x46, 0x32, 0x80, 0x81]);
      const answer = await built(
        refusalApp(
          {
            "index.js": 'import "./style.css"; export const value = 1;',
            "style.css":
              '@import "./base.css";\n@import url("https://elsewhere.example/more.css");\n.a{background:url("./img/pic.png?v=2#part")}\n@font-face{font-family:F;src:url(./font.woff2) format("woff2")}\n.b{background:url(https://elsewhere.example/x.png)}\n.c{background:url(./missing.png)}',
            "base.css": ".base{color:red}",
            "theme.css": ".theme{background:url(img/pic.png)}",
            "img/pic.png": png,
            "font.woff2": woff2,
          },
          { imports: { subject: ["value"], "subject/theme.css": [entryLoads] } }
        )
      );
      const { files, entries } = answer.manifest;
      const byAddress = new Map(files.map((file) => [file.address, file]));
      const sheetOf = (entry: string) => {
        const module = byAddress.get(entries[entry]?.file ?? "");
        return byAddress.get(
          (module?.imports ?? []).find(
            (address) => byAddress.get(address)?.type === "css"
          ) ?? ""
        );
      };
      const stylesheetOf = (entry: string): string =>
        answer.code.get(sheetOf(entry)?.address ?? "") ?? "";
      const pngName = packageAssetOf(sha256Hex(png), "png");
      const woff2Name = packageAssetOf(sha256Hex(woff2), "woff2");

      expect(answer.refused).toStrictEqual({});
      expect(files.map(({ type }) => type).toSorted()).toStrictEqual([
        "css",
        "css",
        "js",
        "js",
        "png",
        "woff2",
      ]);
      // Each that is no module named by the SHA-256 of its bytes, as they
      // are, at the address of that and its type.
      const misaddressed = await Promise.all(
        files.map(async ({ address, sha256: hash, type }) =>
          isPackageAssetType(type) &&
          (address !== (await packageAssetAddress(hash, type)) ||
            sha256Hex(answer.bytesOf.get(address) ?? new Uint8Array()) !== hash)
            ? [address]
            : []
        )
      );
      expect(misaddressed.flat()).toStrictEqual([]);
      expect({
        size: files.find(({ sha256: hash }) => hash === sha256Hex(png))?.size,
        subject: stylesheetOf("subject"),
        theme: stylesheetOf("subject/theme.css"),
        classes: {
          subject: sheetOf("subject")?.classes,
          theme: sheetOf("subject/theme.css")?.classes,
        },
        // A stylesheet loads what it points at; its module loads it.
        imports: files
          .filter(({ type }) => type === "css")
          .map(({ imports }) => imports.length)
          .toSorted((a, b) => a - b),
      }).toStrictEqual({
        size: png.byteLength,
        subject: `.base{color:red}.a{background:url("./${pngName}#part")}@font-face{font-family:F;src:url("./${woff2Name}")format("woff2")}.b{background:url("https://elsewhere.example/x.png")}.c{background:url("./missing.png")}`,
        theme: `.theme{background:url("./${pngName}")}`,
        classes: { subject: ["base", "a", "b", "c"], theme: ["theme"] },
        imports: [1, 2],
      });
    });

    it("points an import of a package's file, and `new URL(…, import.meta.url)` of one, at the file emitted beside the module, as it runs; one of no type a page loads, or missing, is left as written", async () => {
      const wasm = new Uint8Array([
        0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00,
      ]);
      const app = refusalApp(
        {
          "index.js": [
            'import icon from "./icon.svg";',
            "export const value = [",
            '  new URL("./mod.wasm", import.meta.url).href,',
            "  new URL(`./mod.wasm#x`, import.meta.url).href,",
            "  icon,",
            '  new URL("./worker.js", import.meta.url).href,',
            '  new URL("./gone.wasm", import.meta.url).href,',
            "];",
          ].join("\n"),
          "icon.svg": "<svg xmlns='http://www.w3.org/2000/svg'/>",
          "mod.wasm": wasm,
          "worker.js": "",
        },
        {
          code: 'import { value } from "subject"; export const run = () => value;',
        }
      );
      const answer = await built(app);
      const run = await runOf(app);

      expect(Array.isArray(run) ? run.map(urlFileName) : run).toStrictEqual([
        packageAssetOf(sha256Hex(wasm), "wasm"),
        packageAssetOf(sha256Hex(wasm), "wasm"),
        packageAssetOf(
          sha256Hex("<svg xmlns='http://www.w3.org/2000/svg'/>"),
          "svg"
        ),
        "worker.js",
        "gone.wasm",
      ]);
      expect(Array.isArray(run) ? new URL(String(run[1])).hash : "").toBe("#x");
      // The module loads both, so a page loads them with it.
      expect(
        answer.manifest.files
          .find(({ type }) => type === "js")
          ?.imports.map(
            (address) =>
              answer.manifest.files.find((file) => file.address === address)
                ?.type
          )
          .toSorted()
      ).toStrictEqual(["svg", "wasm"]);
    });

    it("puts each URL of a bundled stylesheet in place of its placeholder alone, in one pass: never in a class or string of the same letters, never reading a `$` pattern, never reading what it put in place", () => {
      expect(
        withUrls(
          '.BgYpCG{content:"x BgYpCG"}.a{background:url("BgYpCG")}.b{background:image-set("ng3zBa" 1x)}',
          new Map([
            ["BgYpCG", "data:,$'$&$$"],
            ["ng3zBa", 'ng3zBa"BgYpCG'],
          ])
        )
      ).toBe(
        String.raw`.BgYpCG{content:"x BgYpCG"}.a{background:url("data:,$'$&$$")}.b{background:image-set("ng3zBa\"BgYpCG" 1x)}`
      );
    });

    it("names the classes a stylesheet declares as its parser reads them: in any part of a selector and any rule, escapes undone, each once, never a comment's, a string's or an attribute selector's, nor one a page can't write as a class", async () => {
      const long = "l".repeat(stylesheetClassChars);
      const answer = await built(
        refusalApp({
          "index.js": 'import "./style.css"; export const value = 1;',
          "style.css": [
            "/* .commented { color: red } */",
            '.leaflet-container a:not(.leaflet-zoom-anim, .x\\:y) { color: red; content: ".in-a-string" }',
            '[class~="by-attribute"] .ag-theme-alpine:is(.a .b) > .c:has(> .d):nth-child(2n of .e) { color: red }',
            ".\\31 23, .é, .has\\ space { color: red }",
            "@media (min-width: 1px) { .in-media { color: red } }",
            "@supports (display: grid) { @layer kit { .in-layer { color: red } } }",
            ".nest { color: red; & .nested { color: blue } }",
            `.${long}, .${long}l { color: red }`,
            ".leaflet-container { color: blue }",
          ].join("\n"),
        })
      );
      const sheets = answer.manifest.files.filter(({ type }) => type === "css");

      expect(answer.refused).toStrictEqual({});
      expect(sheets.map(({ classes }) => classes)).toStrictEqual([
        [
          "leaflet-container",
          "leaflet-zoom-anim",
          "x:y",
          "ag-theme-alpine",
          "a",
          "b",
          "c",
          "d",
          "e",
          "123",
          "é",
          "in-media",
          "in-layer",
          "nest",
          "nested",
          long,
        ],
      ]);
    });

    it("names a build's classes until they take what a manifest holds of them, leaving the rest out, and builds it", async () => {
      // 30,000 classes of 6 characters, 9 bytes each as JSON with a comma:
      // past what a manifest holds of them.
      const names = Array.from(
        { length: 30_000 },
        (_, at) => `c${String(at).padStart(5, "0")}`
      );
      const answer = await built(
        refusalApp({
          "index.js": 'import "./many.css"; export const value = 1;',
          "many.css": names.map((name) => `.${name}{color:red}`).join("\n"),
        })
      );
      const sheet = answer.manifest.files.find(({ type }) => type === "css");

      expect({
        refused: answer.refused,
        classes: sheet?.classes,
      }).toStrictEqual({
        refused: {},
        classes: names.slice(0, Math.floor(packageClassBytes / 9)),
      });
    });

    it("keeps a stylesheet's URL as written, `$` patterns and all, drops an `@import` of elsewhere written with spaces and tabs, and loads no stylesheet for a module whose stylesheets minify to nothing", async () => {
      const dataUrl = "data:image/svg+xml,<svg>$'$&$$$`</svg>";
      const answer = await built(
        refusalApp(
          {
            "index.js": 'import "./style.css"; export const value = 1;',
            "style.css": `@import "\t https://elsewhere.example/more.css";\n.a{background:url(${JSON.stringify(dataUrl)})}`,
            "empty.css": "/* nothing a page draws */",
          },
          { imports: { subject: ["value"], "subject/empty.css": [entryLoads] } }
        )
      );
      const { files, entries } = answer.manifest;
      const importsOf = (entry: string): (string | undefined)[] =>
        (
          files.find(({ address }) => address === entries[entry]?.file)
            ?.imports ?? []
        ).map((address) => answer.code.get(address));

      expect({
        refused: answer.refused,
        subject: importsOf("subject"),
        empty: importsOf("subject/empty.css"),
      }).toStrictEqual({
        refused: {},
        subject: [`.a{background:url(${JSON.stringify(dataUrl)})}`],
        empty: [],
      });
    });

    it("keeps files of the same bytes as two types apart, a stylesheet and an image of its very bytes each at an address of its own, and loads an image of the same bytes under two extensions", async () => {
      const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
      // The stylesheet's bytes as Lightning CSS writes them.
      const sheet = ".a{color:red}";
      const answer = await built(
        refusalApp(
          {
            "index.js":
              'import "./style.css"; import icon from "./icon.svg"; export const value = icon;',
            "style.css": ".a { color: red; }",
            "icon.svg": sheet,
            "photos.css":
              ".b{background:url(./pic.jpg)}.c{background:url(./pic.jpeg)}",
            "pic.jpg": jpeg,
            "pic.jpeg": jpeg,
          },
          {
            imports: { subject: ["value"], "subject/photos.css": [entryLoads] },
          }
        )
      );
      const { files, entries } = answer.manifest;
      const loadedBy = (entry: string) =>
        (
          files.find(({ address }) => address === entries[entry]?.file)
            ?.imports ?? []
        ).map((address) => files.find((file) => file.address === address));
      const photos = answer.code.get(
        loadedBy("subject/photos.css")[0]?.address ?? ""
      );
      const pointedAt = [
        ...(photos ?? "").matchAll(/url\("\.\/(?<name>[^"]+)"\)/gu),
      ].map(({ groups }) => groups?.name);

      expect({
        refused: answer.refused,
        // The stylesheet and the image of its bytes, both loaded.
        same: loadedBy("subject")
          .filter((file) => file?.sha256 === sha256Hex(sheet))
          .map((file) => file?.type ?? "")
          .toSorted((a, b) => (a < b ? -1 : 1)),
        // Each name the stylesheet points at, a file of the build.
        pointedAt: pointedAt.map((name) =>
          files.some(
            ({ sha256: hash, type }) =>
              isPackageAssetType(type) && packageAssetOf(hash, type) === name
          )
        ),
      }).toStrictEqual({
        refused: {},
        same: ["css", "svg"],
        pointedAt: [true, true],
      });
    });

    it("leaves a package's text file that reads as `new URL(…, import.meta.url)` as it is, pointing at nothing", async () => {
      const text = 'new URL("./mod.wasm", import.meta.url)';
      const app = refusalApp(
        {
          "index.js":
            'import notes from "./notes.txt"; export const value = notes;',
          "notes.txt": text,
          "mod.wasm": new Uint8Array([0x00, 0x61, 0x73, 0x6d]),
        },
        {
          code: 'import { value } from "subject"; export const run = () => value;',
        }
      );
      const answer = await built(app);

      expect({
        refused: answer.refused,
        types: answer.manifest.files.map(({ type }) => type),
      }).toStrictEqual({ refused: {}, types: ["js"] });
      await expect(runOf(app)).resolves.toBe(text);
    });

    it.each(["browser", "worker"] as const)(
      "bundles Node.js's modules that need no host into a %s's code, imported and required, by `node:` and bare names alike",
      async (target) => {
        const app = refusalApp(
          {
            "package.json": manifest("subject", "index.js", "module"),
            "index.js": [
              'import { Buffer } from "node:buffer";',
              'import { EventEmitter, once } from "events";',
              'import { Readable } from "node:stream";',
              'import { pipeline } from "stream/promises";',
              'import { ReadableStream } from "node:stream/web";',
              'import path from "node:path";',
              'import { posix } from "path/posix";',
              'import { format, inherits } from "node:util";',
              'import { isDate } from "util/types";',
              'import { fileURLToPath } from "node:url";',
              'import { gunzipSync, gzipSync } from "zlib";',
              'import { createHash, createHmac, hash, randomBytes, randomUUID } from "node:crypto";',
              'import { StringDecoder } from "string_decoder";',
              'import assert from "node:assert";',
              'import { strictEqual } from "assert/strict";',
              'import { stringify } from "node:querystring";',
              'import { toASCII } from "punycode";',
              'import process, { env, nextTick } from "node:process";',
              'import { setImmediate, setInterval as repeat, setTimeout as delay } from "timers";',
              'import { setTimeout as later } from "node:timers/promises";',
              'import { required } from "./required.cjs";',
              "export const value = async () => {",
              "  const emitter = new EventEmitter();",
              '  const heard = once(emitter, "said");',
              '  emitter.emit("said", "heard");',
              "  const chunks = [];",
              '  await pipeline(Readable.from(["a", "b"]), async (source) => { for await (const chunk of source) chunks.push(chunk); });',
              "  function Child() {}",
              "  inherits(Child, EventEmitter);",
              "  assert.deepStrictEqual({ a: [1] }, { a: [1] });",
              '  strictEqual(path.join("/a", "..", "b"), "/b");',
              '  const ticked = await new Promise((resolve) => nextTick(resolve, "ticked"));',
              '  const immediate = await new Promise((resolve) => setImmediate(resolve, "immediate"));',
              "  return {",
              '    buffer: Buffer.from("hi").toString("base64"),',
              "    events: (await heard)[0],",
              '    stream: chunks.join(""),',
              "    web: typeof ReadableStream,",
              '    path: posix.basename("/x/y.js", ".js"),',
              '    util: [format("%s=%d", "n", 1), new Child() instanceof EventEmitter, isDate(new Date(0))],',
              '    url: fileURLToPath("file:///a/b"),',
              '    zlib: gunzipSync(gzipSync("zipped")).toString(),',
              "    crypto: [",
              '      createHash("sha256").update("abc").digest("hex"),',
              '      createHash("sha256").update("YWJj", "base64url").digest("base64url"),',
              '      hash("sha256", "abc", "buffer").length,',
              '      createHash("sha256").update("abc").digest("buffer").length,',
              '      createHmac("SHA-1", "key").update("abc").digest("base64"),',
              "      randomBytes(70000).length,",
              "      randomUUID().length,",
              "      [Number.NaN, -1, 1.5].map((size) => { try { randomBytes(size); return null; } catch (error) { return error.name; } }),",
              "    ],",
              '    decoder: new StringDecoder("utf8").write(Buffer.from([0xe2, 0x82, 0xac])),',
              '    querystring: stringify({ a: 1, b: "x y" }),',
              '    punycode: toASCII("mañana.com"),',
              "    process: [env, process.env, process.argv, process.version, process.platform, process.cwd(), typeof process.exit],",
              '    timers: [ticked, immediate, await later(1, "later"), [delay, repeat, setImmediate].map((fn) => { try { fn("1+1", 0); return null; } catch (error) { return error.name; } })],',
              "    required,",
              "  };",
              "};",
            ].join("\n"),
            "required.cjs": [
              'const { Buffer } = require("buffer");',
              'const EventEmitter = require("node:events");',
              'const { inspect } = require("util");',
              'const { createHash } = require("crypto");',
              'const { env } = require("process");',
              "exports.required = [",
              '  Buffer.from("required").toString("hex"),',
              "  typeof EventEmitter,",
              "  inspect({ a: 1 }),",
              '  createHash("md5").update("").digest("hex"),',
              "  env,",
              "];",
            ].join("\n"),
          },
          {
            code: 'import { value } from "subject"; export const run = () => value();',
          }
        );

        await expect(runOf(app, target)).resolves.toStrictEqual({
          buffer: "aGk=",
          events: "heard",
          stream: "ab",
          web: "function",
          path: "y",
          util: ["n=1", true, true],
          url: "/a/b",
          zlib: "zipped",
          crypto: [
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
            "ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0",
            32,
            32,
            "T9CyFSdu8S8rPkyOysKBFJi2Vvw=",
            70_000,
            36,
            ["RangeError", "RangeError", "RangeError"],
          ],
          decoder: "€",
          querystring: "a=1&b=x%20y",
          punycode: "xn--maana-pta.com",
          process: [{}, {}, [], "", "browser", "/", "undefined"],
          timers: [
            "ticked",
            "immediate",
            "later",
            ["TypeError", "TypeError", "TypeError"],
          ],
          required: [
            "7265717569726564",
            "function",
            "{ a: 1 }",
            "d41d8cd98f00b204e9800998ecf8427e",
            {},
          ],
        });
      }
    );

    it("gives a bare name of one of Node.js's modules the package's own locked package of that name, and a `node:` one always the builder's", async () => {
      const app: FixtureApp = {
        name: "own events",
        packages: [
          {
            name: "subject",
            version: "1.0.0",
            files: {
              "package.json": manifest("subject", "index.js", "module"),
              "index.js":
                'import { marker } from "events";\nimport { EventEmitter } from "node:events";\nexport const value = [marker, typeof EventEmitter];',
            },
            dependencies: { events: "3.3.0" },
          },
          {
            name: "events",
            version: "3.3.0",
            files: { "index.js": 'exports.marker = "npm\'s events";' },
          },
        ],
        direct: { subject: "1.0.0" },
        imports: { subject: ["value"] },
        code: 'import { value } from "subject"; export const run = () => value;',
      };

      await expect(runOf(app)).resolves.toStrictEqual([
        "npm's events",
        "function",
      ]);
    });

    it("bundles none of Node.js's modules a package doesn't import: the same bytes as before", async () => {
      const answer = await built(
        refusalApp({
          "package.json": manifest("subject", "index.js", "module"),
          "index.js": 'export const value = "plain";',
        })
      );

      expect(
        [...answer.code.values()].filter((code) => code.includes("Buffer"))
      ).toStrictEqual([]);
    });
  });

  describe("its refusals", () => {
    it("refuses a JSON entry that isn't valid JSON in a sentence of its own, building the package's other entries", async () => {
      const answer = await built(
        refusalApp(
          { "index.js": "export const value = 1;", "data.json": "{ key: 1 }" },
          { imports: { "subject/data.json": ["default"], subject: ["value"] } }
        )
      );

      expect(answer.refused).toStrictEqual({
        "subject/data.json": [
          "subject/data.json isn't valid JSON, so an App can't import it.",
        ],
      });
      expect(Object.keys(answer.modules)).toStrictEqual(["subject"]);
    });

    it("tells an entry's kind by the file its package's exports map it to, never by its name: valid JSON, a stylesheet and an image build, invalid JSON is refused in its sentence", async () => {
      const valid = await built(aliased(JSON.stringify({ prefix: "mdi" })));
      const invalid = await built(aliased("{ prefix: 1 }"));
      const others = ["subject", "subject/logo", "subject/styles"];

      expect({
        valid: [valid.refused, Object.keys(valid.modules).toSorted()],
        invalid: [invalid.refused, Object.keys(invalid.modules).toSorted()],
      }).toStrictEqual({
        valid: [{}, [...others, "subject/data"].toSorted()],
        invalid: [
          {
            "subject/data": [
              "subject/data isn't valid JSON, so an App can't import it.",
            ],
          },
          others,
        ],
      });
    });

    it("never builds a stylesheet or a file a page loads whole, large or small, so the entries build in one pass; a JSON file is, never parsed as code", async () => {
      const large = 300 * 1024;
      const app = refusalApp(
        {
          "package.json": JSON.stringify({
            name: "subject",
            version: "1.0.0",
            exports: {
              ".": "./index.js",
              "./data": "./data.json",
              "./small": "./small.css",
              "./large": "./large.css",
              "./image": "./image.png",
            },
          }),
          "index.js": "export const value = 1;",
          "data.json": JSON.stringify({ prefix: "mdi" }),
          "small.css": "a { color: red }",
          "large.css": Array.from(
            { length: large / 32 },
            (_, at) => `.c${at} { color: #${at % 10}${at % 10}${at % 10} }`
          ).join("\n"),
          "image.png": new Uint8Array(large).fill(7),
        },
        {
          imports: {
            subject: ["value"],
            "subject/data": ["default"],
            "subject/small": [entryLoads],
            "subject/large": [entryLoads],
            "subject/image": ["default"],
          },
        }
      );
      const response = await ask(builder(), "/build", {
        lock: await lockOf(app),
        target: "browser",
        imports: app.imports,
      });
      const bundles = field(recordOf(response), "bundles");
      const answer = await readBuild(response);

      expect({
        bundles,
        whole: Object.fromEntries(
          Object.entries(answer.manifest.entries).map(([entry, { whole }]) => [
            entry,
            whole,
          ])
        ),
        refused: answer.refused,
      }).toStrictEqual({
        bundles: 1,
        whole: {
          subject: true,
          "subject/data": true,
          "subject/small": false,
          "subject/large": false,
          "subject/image": false,
        },
        refused: {},
      });
    });

    it.each([
      ["addon.node", "a native Node.js addon"],
      ["page.html", "a .html file"],
      ["feed.xml", "a .xml file"],
      ["data.yaml", "a .yaml file"],
      // Rolldown tells a file's kind by its extension's case.
      ["DATA.JSON", "a .JSON file"],
    ])(
      "refuses an entry of a file it can't build, %s, saying what kind of file it is",
      async (file, kind) => {
        const answer = await built(
          refusalApp(
            { "index.js": "export const value = 1;", [file]: "x" },
            {
              imports: { [`subject/${file}`]: ["default"], subject: ["value"] },
            }
          )
        );

        expect(answer.refused).toStrictEqual({
          [`subject/${file}`]: [
            `subject/${file} is ${kind}, which an App can't import from a package.`,
          ],
        });
        expect(Object.keys(answer.modules)).toStrictEqual(["subject"]);
      }
    );

    it("refuses a package whose module imports a native addon or a document, saying what kind of file it imports", async () => {
      const answer = await built(
        refusalApp({
          "index.js":
            'import addon from "./addon.node"; export const value = addon;',
          "addon.node": "x",
        })
      );
      const page = await built(
        refusalApp({
          "index.js":
            'import page from "./page.html"; export const value = page;',
          "page.html": "<script>alert(1)</script>",
        })
      );

      expect([answer.refused, page.refused]).toStrictEqual([
        {
          subject: [
            "subject/addon.node is a native Node.js addon, which an App can't import from a package.",
          ],
        },
        {
          subject: [
            "subject/page.html is a .html file, which an App can't import from a package.",
          ],
        },
      ]);
    });

    it("refuses a stylesheet's `@import` of anything but a stylesheet, as any import of a native addon or a document is, and takes one a browser field maps to nothing as a stylesheet of nothing", async () => {
      expect({
        image: await stylesheetImportRefused("./pic.png"),
        addon: await stylesheetImportRefused("./addon.node"),
        document: await stylesheetImportRefused("./page.html"),
        nothing: await stylesheetImportRefused("./gone.css"),
      }).toStrictEqual({
        image: {
          subject: [
            "subject/style.css imports ./pic.png, which isn't a stylesheet.",
          ],
        },
        addon: {
          subject: [
            "subject/addon.node is a native Node.js addon, which an App can't import from a package.",
          ],
        },
        document: {
          subject: [
            "subject/page.html is a .html file, which an App can't import from a package.",
          ],
        },
        nothing: {},
      });
    });

    it.each([
      ["style.css", "a stylesheet"],
      ["module.wasm", "WebAssembly"],
      ["font.woff2", "a font"],
      ["logo.png", "an image"],
      ["clip.mp4", "a video"],
    ])(
      "refuses %s for an App's server, as an entry or imported by a package's module, saying only a page loads it",
      async (file, kind) => {
        const entry = await built(
          refusalApp(
            { "index.js": "export const value = 1;", [file]: "x" },
            {
              imports: {
                [`subject/${file}`]: [entryLoads],
                subject: ["value"],
              },
            }
          ),
          builder(),
          "worker"
        );
        const imported = await built(
          refusalApp({
            "index.js": `import ${JSON.stringify(`./${file}`)}; export const value = 1;`,
            [file]: "x",
          }),
          builder(),
          "worker"
        );

        expect([entry.refused, imported.refused]).toStrictEqual([
          {
            [`subject/${file}`]: [
              `subject/${file} is ${kind}, which only a page loads, never an App's server: import it in a page.`,
            ],
          },
          {
            subject: [
              `subject/${file} is ${kind}, which only a page loads, never an App's server: import it in a page.`,
            ],
          },
        ]);
      }
    );

    it("imports a package's own JSON file named with a query as JSON, and refuses an entry it can't build named with one", async () => {
      const app = refusalApp(
        {
          "index.js":
            'import data from "./data.json?v=1"; export const value = data.name;',
          "data.json": JSON.stringify({ name: "from JSON" }),
          "addon.node": "x",
          "package.json": JSON.stringify({
            name: "subject",
            version: "1.0.0",
            exports: { ".": "./index.js", "./data": "./addon.node?x=1" },
          }),
        },
        {
          code: 'import { value } from "subject"; export const run = () => value;',
        }
      );
      const refused = await built({
        ...app,
        imports: { subject: ["value"], "subject/data": ["default"] },
      });

      await expect(runOf(app)).resolves.toBe("from JSON");
      expect(refused.refused).toStrictEqual({
        "subject/data": [
          "subject/data is a native Node.js addon, which an App can't import from a package.",
        ],
      });
    });

    it("makes one module of a package's own file imported with two queries: both imports share its state", async () => {
      const app = refusalApp(
        {
          "index.js":
            'import { box as one } from "./c.js?1"; import { box as two } from "./c.js?2"; one.n += 1; two.n += 1; export const value = [one === two, one.n];',
          "c.js": "export const box = { n: 0 };",
          "package.json": manifest("subject", "index.js", "module"),
        },
        {
          code: 'import { value } from "subject"; export const run = () => value;',
        }
      );

      await expect(runOf(app)).resolves.toStrictEqual([true, 2]);
    });

    it("builds a package whose file in a folder named with a # imports its neighbour relatively", async () => {
      const app = refusalApp(
        {
          "dir#1/index.js": 'export { value } from "./value.js";',
          "dir#1/value.js": 'export const value = "beside";',
          "package.json": manifest("subject", "dir#1/index.js", "module"),
        },
        {
          code: 'import { value } from "subject"; export const run = () => value;',
        }
      );

      await expect(runOf(app)).resolves.toBe("beside");
    });

    it("tells a package's module type by its package.json read as the resolver reads it, a byte order mark before it", async () => {
      const app = refusalApp(
        {
          "index.js": 'export const value = "module";',
          "package.json": `\uFEFF${manifest("subject", "index.js", "module")}`,
        },
        {
          code: 'import { value } from "subject"; export const run = () => value;',
        }
      );

      await expect(runOf(app)).resolves.toBe("module");
    });

    it.each(["browser", "worker"] as const)(
      "refuses a %s's entry that needs one of Node.js's modules that reaches the host, by either name, in the package's words",
      async (target) => {
        const sources = [
          "fs",
          "node:fs/promises",
          "child_process",
          "node:net",
          "vm",
          "node:os",
          "http",
          "node:worker_threads",
          "node:path/win32",
          "node:sqlite",
        ];
        const names = sources.map((_, at) => `host-${at}`);
        const answer = await built(
          {
            name: "host modules",
            packages: sources.map((source, at) => ({
              name: `host-${at}`,
              version: "1.0.0",
              files: {
                "index.js": `import * as node from ${JSON.stringify(source)}; export const value = node;`,
              },
            })),
            direct: Object.fromEntries(names.map((name) => [name, "1.0.0"])),
            imports: Object.fromEntries(names.map((name) => [name, ["value"]])),
            code: "",
          },
          builder(),
          target
        );

        expect(answer.refused).toStrictEqual(
          Object.fromEntries(
            [
              "fs",
              "fs",
              "child_process",
              "net",
              "vm",
              "os",
              "http",
              "worker_threads",
              "path",
              "sqlite",
            ].map((module, at) => [
              `host-${at}`,
              [needsNode(`host-${at}@1.0.0`, module)],
            ])
          )
        );
      }
    );

    it("builds an ES module entry the App takes names of whole, every name it exports in its manifest, so a name taken later needs no build; a CommonJS one down to its names", async () => {
      const answer = await built({
        name: "whole",
        packages: [
          {
            name: "subject",
            version: "1.0.0",
            files: {
              "package.json": manifest("subject", "index.js", "module"),
              "index.js":
                "export const value = 1;\nexport const other = 2;\nexport default 3;",
            },
          },
          {
            name: "legacy",
            version: "1.0.0",
            files: {
              "index.js": "exports.value = 1;\nexports.other = 2;",
            },
          },
        ],
        direct: { subject: "1.0.0", legacy: "1.0.0" },
        imports: { subject: ["value"], legacy: ["value"] },
        code: "",
      });

      expect(
        Object.fromEntries(
          Object.entries(answer.manifest.entries).map(
            ([entry, { exports, whole }]) => [
              entry,
              { exports: exports.toSorted(), whole },
            ]
          )
        )
      ).toStrictEqual({
        subject: { exports: ["default", "other", "value"], whole: true },
        legacy: { exports: ["value"], whole: false },
      });
    });

    it("builds a barrel down to the names taken: its whole is far more than they are", async () => {
      const count = 40;
      const answer = await built(
        refusalApp(
          {
            "package.json": manifest("subject", "index.js", "module"),
            "index.js": Array.from(
              { length: count },
              (_, at) => `export { v${at} } from "./m${at}.js";`
            ).join("\n"),
            ...Object.fromEntries(
              Array.from({ length: count }, (_, at) => [
                `m${at}.js`,
                `export const v${at} = ${at};`,
              ])
            ),
          },
          { imports: { subject: ["v0"] } }
        )
      );

      expect(answer.manifest.entries.subject).toMatchObject({
        exports: ["v0"],
        whole: false,
      });
    });

    it("builds an entry down to its names where built whole it is too large, or gives fewer names than the App takes (a CommonJS module's, through export *), refusing nothing", async () => {
      const tooLarge = await built(
        refusalApp({
          "package.json": manifest("subject", "index.js", "module"),
          "index.js":
            'export const value = 1;\nexport { big } from "./big.js";',
          "big.js": `export const big = "${"b".repeat(300 * 1024)}";`,
        })
      );
      const fewer = await built(
        refusalApp(
          {
            "package.json": manifest("subject", "index.js", "module"),
            "index.js": 'export * from "./legacy.cjs";\nexport const own = 1;',
            "legacy.cjs": "exports.value = 1;",
          },
          { imports: { subject: ["value"] } }
        )
      );

      expect({
        tooLarge: [
          tooLarge.manifest.entries.subject?.whole,
          tooLarge.manifest.entries.subject?.exports,
          [...tooLarge.code.values()].join("").includes("bbbb"),
          tooLarge.refused,
        ],
        fewer: [
          fewer.manifest.entries.subject?.whole,
          fewer.manifest.entries.subject?.exports,
          fewer.refused,
        ],
      }).toStrictEqual({
        tooLarge: [false, ["value"], false, {}],
        fewer: [false, ["value"], {}],
      });
    });

    it("keeps one copy of a package two entries share where they are built whole, in one build: its state is one", async () => {
      const app: FixtureApp = {
        name: "shared",
        packages: [
          {
            name: "store",
            version: "1.0.0",
            files: {
              "package.json": manifest("store", "index.js", "module"),
              "index.js": "export const instance = {};",
            },
          },
          ...["left", "right"].map((name) => ({
            name,
            version: "1.0.0",
            dependencies: { store: "1.0.0" },
            files: {
              "package.json": JSON.stringify({
                name,
                version: "1.0.0",
                main: "index.js",
                type: "module",
                dependencies: { store: "1.0.0" },
              }),
              "index.js": `import { instance } from "store";\nexport const ${name} = instance;\nexport const unused = 1;`,
            },
          })),
        ],
        direct: { left: "1.0.0", right: "1.0.0" },
        imports: { left: ["left"], right: ["right"] },
        code: 'import { left } from "left";\nimport { right } from "right";\nexport const run = () => left === right;',
      };
      const answer = await built(app);

      expect({
        whole: Object.values(answer.manifest.entries).map(({ whole }) => whole),
        one: await runOf(app),
      }).toStrictEqual({ whole: [true, true], one: true });
    });

    it("quotes what Rolldown says of a package it can't build naming its file in the package, never where the builder works", async () => {
      const answer = await built(
        refusalApp({
          "index.js": 'export { value } from "./other.js";',
          "other.js": "export const another = 1;",
        })
      );
      const [reason = ""] = answer.refused.subject ?? [];

      expect(reason).toBe('"value" is not exported by "subject/index.js".');
    });

    it("quotes what Rolldown says of a package it can't build never naming where the builder works, even where its folder's name has a space in it", async () => {
      const workDir = mkdtempSync(path.join(work, "a space-"));
      const answer = await built(
        refusalApp({
          "index.js": 'export { value } from "./other.js";',
          "other.js": "export const another = 1;",
        }),
        builder({}, workDir)
      );

      expect(answer.refused.subject).toStrictEqual([
        '"value" is not exported by "subject/index.js".',
      ]);
    });

    it("refuses a URL import, which is never fetched", async () => {
      const answer = await built(
        refusalApp({
          "index.js": 'export { value } from "https://example.com/x.js";',
        })
      );

      expect(answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports https://example.com/x.js, which is never fetched.",
      ]);
    });

    it("keeps a refusal to its first 500 characters, however long what it names", async () => {
      const url = `http://${"a".repeat(3_000_000)}.com/x.js`;
      const answer = await built(
        refusalApp({ "index.js": `export { value } from "${url}";` })
      );
      const [reason = ""] = answer.refused.subject ?? [];

      expect(reason).toHaveLength(500);
    });

    it("refuses a page any React but the kit's", async () => {
      const answer = await built(
        refusalApp({
          "index.js": 'export { prerender as value } from "react-dom/static";',
        })
      );

      expect(answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports react-dom/static, which the kit's React doesn't have.",
      ]);
    });

    it("imports React DOM's server rendering and React's development JSX runtime on a page from the kit, by their flat names", async () => {
      const answer = await built(
        refusalApp({
          "package.json": manifest("subject", "index.js", "module"),
          "index.js":
            'import { renderToStaticMarkup } from "react-dom/server";\nimport { jsxDEV } from "react/jsx-dev-runtime";\nexport const value = [renderToStaticMarkup, jsxDEV];',
        })
      );
      const imported = [
        ...(answer.modules.subject ?? "").matchAll(/from\s*"(?<name>[^"]+)"/gu),
      ].map((found) => found.groups?.name ?? "");

      expect({
        refused: answer.refused,
        imported: imported.toSorted(byCode),
        kit: answer.manifest.files.map(({ kit }) => kit),
      }).toStrictEqual({
        refused: {},
        imported: ["react-dom~server.js", "react~jsx-dev-runtime.js"],
        kit: [["react-dom~server.js", "react~jsx-dev-runtime.js"]],
      });
    });

    it("lets a CommonJS package require the kit's React on a page, as an import of it by the kit's flat name", async () => {
      const answer = await built(
        refusalApp({
          "package.json": manifest("subject", "index.js", "commonjs"),
          "index.js":
            'const React = require("react"); exports.value = typeof React;',
        })
      );

      expect(answer.refused).toStrictEqual({});
      expect(answer.modules.subject).toMatch(/from\s*"react\.js"/u);
      expect(answer.manifest.files.map(({ kit }) => kit)).toStrictEqual([
        [kitModuleName("react")],
      ]);
    });

    it("imports the kit's React on a page by its flat names, never by a package's, and names each in its file's manifest line", async () => {
      const answer = await built(
        refusalApp({
          "package.json": manifest("subject", "index.js", "module"),
          "index.js":
            'import { jsx } from "react/jsx-runtime";\nimport { createRoot } from "react-dom/client";\nexport const value = [jsx, createRoot];',
        })
      );
      const imported = [
        ...(answer.modules.subject ?? "").matchAll(/from\s*"(?<name>[^"]+)"/gu),
      ].map((found) => found.groups?.name ?? "");

      expect({
        refused: answer.refused,
        imported: imported.toSorted(byCode),
        kit: answer.manifest.files.map(({ kit }) => kit),
      }).toStrictEqual({
        refused: {},
        imported: ["react-dom~client.js", "react~jsx-runtime.js"],
        kit: [["react-dom~client.js", "react~jsx-runtime.js"]],
      });
    });

    it("refuses a relative import that leaves the importing package as a file that isn't there, as it reaches packages only through its own lock edges", async () => {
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

      expect(answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports ../../../app/node_modules/elsewhere/index.js, which isn't in its package or the packages it depends on.",
      ]);
    });

    it("refuses an absolute import, and a relative one that leaves its package, as a file that isn't there whether what it names exists or not: never saying what the machine holds", async () => {
      const there = path.join(work, "outside.js");
      writeFileSync(there, "export const value = 1;");
      const sources = [
        there,
        path.join(work, "nowhere.js"),
        "../../../../outside.js",
        "../../../../nowhere.js",
      ];

      const refused: unknown[] = [];
      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one package served at a time
        refused.push(await importRefused(source));
      }

      expect(refused).toStrictEqual(
        sources.map((source) => [
          `subject@1.0.0 imports ${source}, which isn't in its package or the packages it depends on.`,
        ])
      );
    });

    it("refuses a package that imports an entry's stand-in by the builder's own name for it, for an entry of the build or any other", async () => {
      const refused: unknown[] = [];
      for (const entry of ["elsewhere", "untaken"]) {
        // oxlint-disable-next-line no-await-in-loop -- one package served at a time
        const answer = await built(
          refusalApp(
            {
              "index.js": `export { value } from ${JSON.stringify(`\0grasp-entry:${entry}`)};`,
            },
            {
              packages: [
                {
                  name: "elsewhere",
                  version: "1.0.0",
                  files: { "index.js": "export const value = 1;" },
                },
                {
                  name: "untaken",
                  version: "1.0.0",
                  files: { "index.js": "export const value = 2;" },
                },
              ],
              direct: {
                subject: "1.0.0",
                elsewhere: "1.0.0",
                untaken: "1.0.0",
              },
              imports: { subject: ["value"], elsewhere: ["value"] },
            }
          )
        );
        refused.push(answer.refused.subject);
      }

      expect(refused).toStrictEqual([
        [
          'subject@1.0.0 imports "\\u0000grasp-entry:elsewhere", which has a null character no import may have.',
        ],
        [
          'subject@1.0.0 imports "\\u0000grasp-entry:untaken", which has a null character no import may have.',
        ],
      ]);
    });

    it("refuses a package's import with a null character anywhere in it", async () => {
      const sources = ["\0grasp-missing:fs", "\0other", "./index.js\0"];

      const refused: unknown[] = [];
      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one package served at a time
        refused.push(await importRefused(source));
      }

      expect(refused).toStrictEqual(
        sources.map((source) => [
          `subject@1.0.0 imports ${JSON.stringify(source)}, which has a null character no import may have.`,
        ])
      );
    });

    it("builds the App's entries from their stand-ins while refusing the package that imports one", async () => {
      const answer = await built(
        refusalApp(
          { "index.js": 'export { value } from "\\0grasp-entry:elsewhere";' },
          {
            packages: [
              {
                name: "elsewhere",
                version: "1.0.0",
                files: { "index.js": "export const value = 1;" },
              },
            ],
            direct: { subject: "1.0.0", elsewhere: "1.0.0" },
            imports: { subject: ["value"], elsewhere: ["value"] },
          }
        )
      );

      expect({
        refused: Object.keys(answer.refused),
        entries: Object.fromEntries(
          Object.entries(answer.manifest.entries).map(
            ([entry, { exports }]) => [entry, exports]
          )
        ),
      }).toStrictEqual({
        refused: ["subject"],
        entries: { elsewhere: ["value"] },
      });
    });

    it("answers a package whose package.json maps an import out of it as one mapping it to a file that isn't there, whether the file it maps to is there or not: never saying what the machine holds", async () => {
      const maps: Record<string, (file: string) => FixtureApp> = {
        "its own import map": (file) =>
          withB(
            'export { value } from "#value";',
            {},
            { imports: { "#value": `${upToWorkDir}${file}` } }
          ),
        "its browser field, for a file of its own": (file) =>
          withB(
            'export { value } from "./other.js";',
            {},
            { browser: { "./other.js": `${upToWorkDir}${file}` } }
          ),
        "its browser field, for a name": (file) =>
          withB(
            'export { value } from "c";',
            {},
            { browser: { c: `${upToWorkDir}${file}` } }
          ),
        "a dependency's exports": (file) =>
          withB('export { value } from "b/value";', {
            exports: { ".": "./index.js", "./value": `${upToWorkDir}${file}` },
          }),
        "a dependency's browser field": (file) =>
          withB('export { value } from "b";', {
            browser: { "./index.js": `${upToWorkDir}${file}` },
          }),
      };

      const answered: Record<string, unknown> = {};
      for (const [map, appOf] of Object.entries(maps)) {
        // oxlint-disable-next-line no-await-in-loop -- one package served at a time
        answered[map] = await answersFor(appOf);
      }

      expect(answered).toStrictEqual({
        "its own import map": twice(notThere("#value")),
        "its browser field, for a file of its own": twice(
          notThere("./other.js")
        ),
        // A name its browser field maps to nothing there is the name.
        "its browser field, for a name": twice({
          status: 200,
          body: {
            subject: [
              "subject@1.0.0 imports c, which it doesn't depend on in the lock.",
            ],
          },
        }),
        "a dependency's exports": twice(notThere("b/value")),
        "a dependency's browser field": twice(notThere("b")),
      });
    });

    it.each([
      ["main", (file: string) => `${upToWorkDir}${file}`, builtWhole],
      ["module", (file: string) => `${upToWorkDir}${file}`, builtWhole],
      ["browser", (file: string) => `${upToWorkDir}${file}`, builtWhole],
      // Exports never fall back: what they name is the package's entry.
      [
        "exports",
        (file: string) => ({ ".": `${upToWorkDir}${file}` }),
        notThere("b"),
      ],
    ])(
      "answers a dependency whose package.json %s leads out of its package as one leading to a file that isn't there, whether the file there exists or not",
      async (key, target, answer) => {
        const answered = await answersFor((file) =>
          withB('export { value } from "b";', { [key]: target(file) })
        );

        expect(answered).toStrictEqual([answer, answer]);
      }
    );

    it("builds a dependency whose package.json in a folder of its own leads out of it from what is in the folder, whether the file there exists or not", async () => {
      const answered = await answersFor((file) =>
        withB(
          'export { value } from "b/sub";',
          {},
          {},
          {
            // What a resolver falls back to where the file named isn't there.
            "sub/index.js": "export const value = 5;",
            "sub/package.json": JSON.stringify({
              main: `../${upToWorkDir}${file}`,
              exports: { ".": `./../${upToWorkDir}${file}` },
            }),
          }
        )
      );

      expect(answered).toStrictEqual([builtWhole, builtWhole]);
    });

    it("builds a dependency whose package.json in a folder of its own points to a file elsewhere in the package", async () => {
      const answer = await built(
        withB(
          'export { value } from "b/sub";',
          {},
          {},
          {
            "sub/package.json": JSON.stringify({ main: "../dist/x.js" }),
            "dist/x.js": "export const value = 4;",
          }
        )
      );

      expect({
        refused: answer.refused,
        exports: answer.manifest.entries.subject?.exports,
      }).toStrictEqual({ refused: {}, exports: ["value"] });
    });

    it("builds an import map entry that names a dependency whose main leads out of it from what is in the dependency, whether the file there exists or not", async () => {
      const answered = await answersFor((file) =>
        withB(
          'export { value } from "#dep";',
          { main: `${upToWorkDir}${file}` },
          { imports: { "#dep": "b" } }
        )
      );

      expect(answered).toStrictEqual([builtWhole, builtWhole]);
    });

    it.each([
      [
        "an import map's name through ..",
        (file: string) => ({
          imports: { "#value": `b/../${upToWorkDir}${file}` },
        }),
      ],
      [
        "an import map's file: URL",
        (file: string) => ({
          imports: { "#value": `file:${upToWorkDir}${file}` },
        }),
      ],
      [
        "an import map's array of targets",
        (file: string) => ({
          imports: { "#value": [`b/../${upToWorkDir}${file}`, "./other.js"] },
        }),
      ],
      [
        "a browser field's name through ..",
        (file: string) => ({ browser: { c: `b/../${upToWorkDir}${file}` } }),
      ],
      [
        "a browser field's file: URL",
        (file: string) => ({ browser: { c: `file:${upToWorkDir}${file}` } }),
      ],
      [
        "a browser field's query and fragment",
        (file: string) => ({
          browser: { "./other.js": `${upToWorkDir}${file}?x#y` },
        }),
      ],
    ])(
      "refuses a package whose package.json maps a name out of it, %s, as a file that isn't there, whether the file there exists or not",
      async (_case, own) => {
        const answered = await answersFor((file) =>
          withB('export { value } from "#value";', {}, own(file))
        );

        expect(answered).toStrictEqual([
          notThere("#value"),
          notThere("#value"),
        ]);
      }
    );

    it.each([
      [
        "a package.json that starts with a byte order mark",
        (file: string) =>
          withB(
            'export { value } from "b";',
            {},
            {},
            {
              "package.json": `\uFEFF${JSON.stringify({ name: "b", version: "1.0.0", main: `${upToWorkDir}${file}` })}`,
            }
          ),
      ],
      [
        "a # in a folder of its main",
        (file: string) =>
          withB('export { value } from "b";', {
            main: `x#/../${upToWorkDir}${file}`,
          }),
      ],
    ])(
      "builds a dependency of %s leading out of it from what is in it, whether the file there exists or not",
      async (_case, appOf) => {
        await expect(answersFor(appOf)).resolves.toStrictEqual([
          builtWhole,
          builtWhole,
        ]);
      }
    );

    it("answers a dependency whose package.json exports nest past what a resolver walks as one exporting nothing, every time", async () => {
      const depth = 20_000;
      const app = withB(
        'export { value } from "b";',
        {},
        {},
        {
          "package.json": `{"name":"b","version":"1.0.0","exports":{".":${'{"deeper":'.repeat(depth)}"./index.js"${"}".repeat(depth)}}}`,
        }
      );

      await expect(answersFor(() => app)).resolves.toStrictEqual([
        notThere("b"),
        notThere("b"),
      ]);
    });

    it("builds and types a package that holds a package.json it doesn't use leading out of it, and one whose main is written with backslashes, the others of the lock with them", async () => {
      const app = withB(
        'export { value } from "b";',
        { main: "lib\\index.js" },
        {},
        {
          "test/fixtures/package.json": JSON.stringify({
            main: `../../${upToWorkDir}there.js`,
          }),
          "index.d.ts": "export declare const value: number;",
        }
      );
      const response = await ask(builder(), "/types", {
        lock: await lockOf(app),
        types: { direct: {}, packages: {} },
      });
      await response.body?.cancel();

      expect({
        built: await answersFor(() => app),
        typed: response.status,
      }).toStrictEqual({ built: [builtWhole, builtWhole], typed: 200 });
    });

    it("refuses an import that leaves its package past a query or a fragment, and an import map's name through .., as a file that isn't there whether the file is there or not", async () => {
      const sources = [
        `${upToWorkDir}FILE?raw`,
        `${upToWorkDir}FILE#part`,
        "#../../../../../../FILE",
      ];

      const answered: Record<string, unknown> = {};
      for (const source of sources) {
        // oxlint-disable-next-line no-await-in-loop -- one package served at a time
        answered[source] = await answersFor((file) =>
          withB(
            `export { value } from ${JSON.stringify(source.replace("FILE", file))};`,
            {}
          )
        );
      }

      expect(answered).toStrictEqual(
        Object.fromEntries(
          sources.map((source) => [
            source,
            ["there.js", "nowhere.js"].map((file) =>
              notThere(source.replace("FILE", file))
            ),
          ])
        )
      );
    });

    it("tells a CommonJS module of a package without a package.json by its own syntax, never by a package.json above the packages' folder", async () => {
      const workDir = mkdtempSync(path.join(work, "builds-"));
      writeFileSync(
        path.join(workDir, "package.json"),
        JSON.stringify({ type: "module" })
      );
      const response = await ask(builder({}, workDir), "/build", {
        lock: subjectLock(
          await tarballOf([fileEntry("index.js", "exports.value = 1;")])
        ),
        target: "browser",
        imports: { subject: ["value"] },
      });
      const { manifest: answered } = await readBuild(response);

      expect({
        refused: answered.refused,
        commonJs: answered.entries.subject?.commonJs,
      }).toStrictEqual({ refused: {}, commonJs: true });
    });

    it("refuses a bare import that climbs out of the package it names to reach one the importer doesn't depend on, as a file that isn't there", async () => {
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

      expect(answer.refused.subject).toStrictEqual([
        "subject@1.0.0 imports b/../../../c@1.0.0/node_modules/c/index.js, which isn't in its package or the packages it depends on.",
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

      expect(answer.refused).toStrictEqual({});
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

      expect(answer.refused).toStrictEqual({});
    });

    it("links every version of a lock where its dependants and the App reach it, many of one scope among them", async () => {
      // Twelve packages of one scope, each the App's and each depending on
      // the next, beside one of no scope: their links share folders.
      const scoped = Array.from({ length: 12 }, (_, at) => `@many/p${at}`);
      const answer = await built({
        name: "many of one scope",
        packages: [
          ...scoped.map((name, at) => ({
            name,
            version: "1.0.0",
            dependencies: {
              [scoped[(at + 1) % scoped.length] ?? name]: "1.0.0",
              plain: "1.0.0",
            },
            files: {
              "index.js": `export { value as next } from "${scoped[(at + 1) % scoped.length] ?? name}"; export { value as plain } from "plain"; export const value = ${at};`,
            },
          })),
          {
            name: "plain",
            version: "1.0.0",
            files: { "index.js": "export const value = -1;" },
          },
        ],
        direct: Object.fromEntries(scoped.map((name) => [name, "1.0.0"])),
        imports: Object.fromEntries(
          scoped.map((name) => [name, ["next", "plain"]])
        ),
        code: "",
      });

      expect({
        refused: answer.refused,
        built: Object.keys(answer.modules).toSorted(byCode),
      }).toStrictEqual({ refused: {}, built: scoped.toSorted(byCode) });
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

      expect(answer.refused.subject).toStrictEqual([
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

      expect(Object.keys(answer.refused)).toStrictEqual(["subject"]);
      expect(Object.keys(answer.modules)).toStrictEqual(["fine"]);
    });

    it("refuses a tarball that doesn't match the lock's integrity twice for now, never for good: a mirror may serve it right later", async () => {
      const lock = subjectLock(
        await tarballOf([fileEntry("index.js", "export const value = 1;")])
      );
      const at = npmTarballPath("subject", "1.0.0");
      served.set(at, new Uint8Array([1, 2, 3]));
      const before = asked.get(at) ?? 0;
      const response = await ask(builder(), "/build", {
        lock,
        target: "browser",
        imports: { subject: ["value"] },
      });

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual({
        refusal: "subject@1.0.0 doesn't match its approved version.",
        final: false,
      });
      expect((asked.get(at) ?? 0) - before).toBe(2);
    });

    it("downloads a version once more when its bytes don't match, and builds it when they match the second time", async () => {
      const lock = subjectLock(
        await tarballOf([fileEntry("index.js", "export const value = 2;")])
      );
      const at = npmTarballPath("subject", "1.0.0");
      const before = asked.get(at) ?? 0;
      changedOnce.add(at);
      const response = await ask(builder(), "/build", {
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
      expect(recordOf(response)).toStrictEqual(
        expect.objectContaining({ level: "warn", refetched: 1, wrongLength: 0 })
      );
    });

    it("cuts a download off as it runs past what a build may download, too large for now, never fetching it again: a mirror's garbage isn't the package's size", async () => {
      const tarball = await tarballOf([
        fileEntry("index.js", "export const value = 1;"),
      ]);
      const lock = subjectLock(tarball);
      const at = npmTarballPath("subject", "1.0.0");
      // Five times what the build may download, matching nothing.
      served.set(at, new Uint8Array(tarball.byteLength * 10).fill(7));
      const before = asked.get(at) ?? 0;
      const garbage = await ask(
        builder({ downloadBytes: tarball.byteLength * 2 }),
        "/build",
        { lock, target: "browser", imports: { subject: ["value"] } }
      );

      expect({
        said: await said(garbage),
        asked: (asked.get(at) ?? 0) - before,
      }).toStrictEqual({
        said: {
          status: 422,
          body: { refusal: tooLargeToBuild, final: false },
        },
        asked: 1,
      });
    });

    it("counts only the download that matched toward a build's bytes, so a version downloaded twice builds", async () => {
      const tarball = await tarballOf([
        fileEntry("index.js", "export const value = 3;"),
      ]);
      const lock = subjectLock(tarball);
      const at = npmTarballPath("subject", "1.0.0");
      const before = asked.get(at) ?? 0;
      changedOnce.add(at);
      // Room for one download of it, not two.
      const response = await ask(
        builder({ downloadBytes: Math.floor(tarball.byteLength * 1.5) }),
        "/build",
        { lock, target: "browser", imports: { subject: ["value"] } }
      );

      expect({
        status: response.status,
        asked: (asked.get(at) ?? 0) - before,
      }).toStrictEqual({ status: 200, asked: 2 });
    });

    it("refuses a version the registry doesn't have for now, never for good: a mirror may not have it yet", async () => {
      const lock = subjectLock(
        await tarballOf([fileEntry("index.js", "export const value = 1;")])
      );
      served.delete(npmTarballPath("subject", "1.0.0"));
      const response = await ask(builder(), "/build", {
        lock,
        target: "browser",
        imports: { subject: ["value"] },
      });

      await expect(said(response)).resolves.toStrictEqual({
        status: 422,
        body: {
          refusal: "subject@1.0.0 is no longer available.",
          final: false,
        },
      });
    });

    it("fetches from a mirror whose address has a path of its own", async () => {
      const mirror = "/artifactory/api/npm/npm-remote";
      const tarball = await tarballOf([
        fileEntry("package.json", manifest("subject", "index.js")),
        fileEntry("index.js", "export const value = 1;"),
      ]);
      const lock = subjectLock(tarball);
      // Served only under the mirror's own path.
      served.delete(npmTarballPath("subject", "1.0.0"));
      served.set(`${mirror}${npmTarballPath("subject", "1.0.0")}`, tarball);
      const handle = builderServer({
        packagesUrl: `${registryUrl}${mirror}`,
        workDir: mkdtempSync(path.join(work, "builds-")),
        limits: builderLimits,
      });
      const response = await ask(handle, "/build", {
        lock,
        target: "browser",
        imports: { subject: ["value"] },
      });

      expect(response.status).toBe(200);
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
    it("takes a package of any depth and of any size up to what a build may hold, as a build on a computer of its own does", async () => {
      // No depth of its own: 100 folders deep builds.
      const deep = await build(
        await tarballOf([
          fileEntry("package.json", manifest("subject", "index.js")),
          fileEntry("index.js", 'export { value } from "./deep.js";'),
          fileEntry("deep.js", `export { value } from "./${nested(0, 100)}";`),
          fileEntry(nested(0, 100), "export const value = 1;"),
        ]),
        {}
      );
      // 64 MB of zeros, a small tarball: well within a build's bytes.
      const huge = await build(
        await tarballOf([
          fileEntry("package.json", manifest("subject", "index.js")),
          fileEntry("index.js", "export const value = 1;"),
          fileEntry("zeros", new Uint8Array(64 * 1024 * 1024)),
        ]),
        {}
      );

      expect([deep.status, huge.status]).toStrictEqual([200, 200]);
    });

    it("refuses in plain words a build past what it may download (for now, as it is cut off unverified), unpack or hold in files (for good), the files it reads past counted too", async () => {
      const files = [
        fileEntry("package.json", manifest("subject", "index.js")),
        fileEntry("index.js", "export const value = 1;"),
        // Read past by a build, as declarations are: unpacked all the same.
        fileEntry("zeros.d.ts", new Uint8Array(4 * 1024 * 1024)),
      ];
      const tarball = await tarballOf(files);
      const answers = [
        await build(tarball, { downloadBytes: tarball.byteLength - 1 }),
        await build(tarball, { unpackedBytes: 1024 * 1024 }),
        await build(tarball, { entries: files.length - 1 }),
      ];

      await expect(Promise.all(answers.map(said))).resolves.toStrictEqual([
        { status: 422, body: { refusal: tooLargeToBuild, final: false } },
        { status: 422, body: { refusal: tooLargeToBuild, final: true } },
        { status: 422, body: { refusal: tooLargeToBuild, final: true } },
      ]);
    });

    it("counts each folder a build makes as an entry, as the disk holds it as one", async () => {
      // Three files, each four folders deep of its own: 3 entries, 15
      // with their folders.
      const files = [0, 1, 2].map((at) =>
        fileEntry(nested(at, 4), "export const value = 1;")
      );
      const tarball = await tarballOf(files);

      await expect(
        said(await build(tarball, { entries: 10 }))
      ).resolves.toStrictEqual({
        status: 422,
        body: { refusal: tooLargeToBuild, final: true },
      });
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
        final: true,
      });
    });

    it("refuses a path longer than a file system holds", async () => {
      const response = await build(
        await tarballOf([fileEntry(`${"a".repeat(5000)}.js`, "x")]),
        {}
      );

      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toStrictEqual({
        refusal: "subject@1.0.0 can't be unpacked.",
        final: true,
      });
    });

    it("cuts a registry that stops sending, answering unavailable", async () => {
      hanging.add(npmTarballPath("subject", "1.0.0"));
      let response: Response;
      try {
        response = await build(
          await tarballOf([fileEntry("index.js", "export const value = 1;")]),
          { progressMs: 200 }
        );
      } finally {
        hanging.clear();
      }

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toStrictEqual({
        unavailable: true,
      });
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
      const response = await build(
        await tarballOf([fileEntry("index.js", "export const value = 1;")]),
        {}
      );
      cutChunked.clear();

      expect(response.status).toBe(503);
      await expect(response.json()).resolves.toStrictEqual({
        unavailable: true,
      });
      expect(recordOf(response)).toStrictEqual(
        expect.objectContaining({
          level: "error",
          refetched: 0,
          wrongLength: 1,
        })
      );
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
      const answer = await readBuild(response);

      expect(answer.refused).toStrictEqual({});
      expect(Object.keys(answer.modules)).toStrictEqual(["subject"]);
    });

    it("builds a package whose declarations, read past, come before a large module", async () => {
      // A build unpacks no declarations: each is read past, to its end,
      // or the decoder would wait on it before the next entry for ever.
      const response = await build(
        await tarballOf([
          fileEntry("package.json", manifest("subject", "index.js")),
          fileEntry("index.d.ts", "export declare const value: number;"),
          fileEntry(
            "index.js",
            `export const value = 1;\n//${" ".repeat(9 * 1024 * 1024)}`
          ),
        ]),
        {}
      );

      expect(response.status).toBe(200);
    });

    it("writes nothing outside the package, and no link", async () => {
      const dir = mkdtempSync(path.join(work, "store-"));
      const lock = subjectLock(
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
          {
            header: {
              name: "package/fifo.js",
              size: 0,
              type: "fifo",
              mtime: new Date(0),
            },
          },
          {
            header: {
              name: "package/device.js",
              size: 0,
              type: "character-device",
              mtime: new Date(0),
            },
          },
        ])
      );
      // The store alone, laying the lock out in its own folder, looked at
      // once it has.
      await createStore(dir, registryUrl, builderLimits, "build").install(lock);
      const paths = pathsUnder(path.dirname(dir));

      expect(
        paths.filter((at) =>
          /escaped|absolute|symlinked|hardlinked|fifo|device/u.test(at)
        )
      ).toStrictEqual([]);
      expect(
        pathsUnder(path.join(dir, "tree", "subject@1.0.0")).filter((at) =>
          lstatSync(
            path.join(dir, "tree", "subject@1.0.0", at)
          ).isSymbolicLink()
        )
      ).toStrictEqual([]);
    });

    it.each(["browser", "worker"] as const)(
      "builds a %s's package with the packages its tarball bundles, scoped and nested ones too, which it alone reaches by name",
      async (target) => {
        const app: FixtureApp = {
          name: "bundling",
          packages: [
            {
              name: "subject",
              version: "1.0.0",
              files: {
                "package.json": JSON.stringify({
                  name: "subject",
                  version: "1.0.0",
                  type: "module",
                  main: "index.js",
                  dependencies: { helper: "1.0.0", "@scope/helper": "1.0.0" },
                  bundledDependencies: ["helper", "@scope/helper"],
                }),
                "index.js":
                  'import { a } from "helper";\nimport { b } from "@scope/helper";\nexport const value = a + b;',
                "node_modules/helper/package.json": esmManifest("helper"),
                "node_modules/helper/index.js":
                  'import { c } from "deep";\nexport const a = "a" + c;',
                "node_modules/helper/node_modules/deep/package.json":
                  esmManifest("deep"),
                "node_modules/helper/node_modules/deep/index.js":
                  'export const c = "c";',
                "node_modules/@scope/helper/package.json":
                  esmManifest("@scope/helper"),
                "node_modules/@scope/helper/index.js": 'export const b = "b";',
              },
            },
            {
              name: "other",
              version: "1.0.0",
              files: {
                "package.json": esmManifest("other"),
                "index.js": 'export { a as value } from "helper";',
              },
              dependencies: { subject: "1.0.0" },
            },
          ],
          direct: { subject: "1.0.0", other: "1.0.0" },
          imports: { subject: ["value"], other: ["value"] },
          code: 'import { value } from "subject"; export const run = () => value;',
        };
        const answer = await built(app, builder(), target);

        expect(answer.refused).toStrictEqual({
          other: [
            "other@1.0.0 imports helper, which it doesn't depend on in the lock.",
          ],
        });
        await expect(
          runOf({ ...app, imports: { subject: ["value"] } }, target)
        ).resolves.toBe("acb");
      }
    );

    it("unpacks of a tarball's `node_modules` only the packages its own package.json says it bundles, never the kit's React or the platform's own, and nothing else", async () => {
      const dir = mkdtempSync(path.join(work, "store-"));
      const lock = subjectLock(
        await tarballOf([
          fileEntry(
            "package.json",
            JSON.stringify({
              name: "subject",
              version: "1.0.0",
              main: "index.js",
              dependencies: { helper: "1.0.0", listed: "1.0.0" },
              bundleDependencies: true,
            })
          ),
          fileEntry("index.js", "export const value = 1;"),
          fileEntry("lib/node_modules/stray/index.js", "x"),
          fileEntry("node_modules/helper/index.js", "x"),
          fileEntry("node_modules/helper/lib/more.js", "x"),
          fileEntry("node_modules/helper/index.d.ts", "x"),
          fileEntry("node_modules/helper/node_modules/inner/index.js", "x"),
          fileEntry("node_modules/helper/node_modules/react/index.js", "x"),
          fileEntry(
            "node_modules/helper/node_modules/@grasp-os/sdk/index.js",
            "x"
          ),
          fileEntry("node_modules/helper/node_modules/Bad Name/index.js", "x"),
          fileEntry("node_modules/helper/../evil/index.js", "x"),
          fileEntry("node_modules/evil/index.js", "x"),
          fileEntry("node_modules/react/index.js", "x"),
          fileEntry("node_modules/@grasp-os/sdk/index.js", "x"),
          {
            header: {
              name: "package/node_modules/helper/linked.js",
              size: 0,
              type: "symlink",
              linkname: "/etc/passwd",
              mtime: new Date(0),
            },
          },
        ])
      );
      await createStore(dir, registryUrl, builderLimits, "build").install(lock);
      const into = path.join(
        dir,
        "tree",
        "subject@1.0.0",
        "node_modules",
        "subject"
      );

      expect(
        pathsUnder(into)
          .filter((at) => !lstatSync(path.join(into, at)).isDirectory())
          .map((at) => at.split(path.sep).join("/"))
          .toSorted(byCode)
      ).toStrictEqual([
        "index.js",
        "node_modules/helper/index.js",
        "node_modules/helper/lib/more.js",
        "node_modules/helper/node_modules/inner/index.js",
        "package.json",
      ]);
    });

    it("unpacks none of a tarball's `node_modules` its package.json lists in no bundled dependencies, nor the kit's React it lists", async () => {
      const dir = mkdtempSync(path.join(work, "store-"));
      const lock = subjectLock(
        await tarballOf([
          fileEntry(
            "package.json",
            JSON.stringify({
              name: "subject",
              version: "1.0.0",
              main: "index.js",
              bundledDependencies: ["react", "react-dom", "@grasp-os/sdk"],
            })
          ),
          fileEntry("index.js", "export const value = 1;"),
          fileEntry("node_modules/react/index.js", "x"),
          fileEntry("node_modules/react-dom/index.js", "x"),
          fileEntry("node_modules/@grasp-os/sdk/index.js", "x"),
          fileEntry("node_modules/evil/index.js", "x"),
        ])
      );
      await createStore(dir, registryUrl, builderLimits, "build").install(lock);
      const into = path.join(
        dir,
        "tree",
        "subject@1.0.0",
        "node_modules",
        "subject"
      );

      expect(pathsUnder(into).toSorted(byCode)).toStrictEqual([
        "index.js",
        "package.json",
      ]);
    });

    it("counts the files a tarball bundles against what a build may hold, as its own", async () => {
      const files = [
        fileEntry(
          "package.json",
          JSON.stringify({
            name: "subject",
            version: "1.0.0",
            main: "index.js",
            bundledDependencies: ["helper"],
          })
        ),
        fileEntry("index.js", "export const value = 1;"),
        fileEntry("node_modules/helper/index.js", "x"),
        fileEntry("node_modules/helper/zeros", new Uint8Array(2 * 1024 * 1024)),
      ];
      const tarball = await tarballOf(files);
      // Its four files and the two folders the bundled one is in.
      const answers = [
        await build(tarball, { unpackedBytes: 1024 * 1024 }),
        await build(tarball, { entries: 5 }),
        await build(tarball, { entries: 6 }),
      ];

      await expect(
        Promise.all(answers.map(async (answer) => await statusOf(answer)))
      ).resolves.toStrictEqual([422, 422, 200]);
    });
  });

  describe("its limits", () => {
    const fixture = refusalApp({ "index.js": "export const value = 1;" });

    it("refuses a build past its time in a sentence of its own, never for good, logged as a warning with its reason", async () => {
      // A millisecond: no build's process gets as far as an answer.
      await expect(askedOf(fixture, { buildMs: 1 })).resolves.toStrictEqual({
        status: 422,
        body: { refusal: tookTooLong, final: false },
        found: ["warn", "too long", "time"],
      });
    });

    it("refuses a build whose heap runs out as too large to build, logged as a time-out is, with its reason", async () => {
      // A heap of 8 MiB, and a module of 100,000 functions to bundle.
      const long = refusalApp({
        "index.js": `export const value = 1;\n${Array.from({ length: 100_000 }, (_, at) => `export function f${at}() { return ${at}; }`).join("\n")}`,
      });
      await expect(askedOf(long, { buildHeapMb: 8 })).resolves.toStrictEqual({
        status: 422,
        body: { refusal: tooLargeToBuild, final: true },
        found: ["warn", "too large", "memory"],
      });
    });

    it("builds what a process answers whole after printing heap words of its own, never refusing it as too large", async () => {
      // Node.js as a host may start it: its own words about a heap first,
      // then the build, which ends well. Each build's process is started on
      // this process's Node.js, so that is a script saying them for the
      // build alone.
      const real = process.execPath;
      const node = path.join(mkdtempSync(path.join(work, "node-")), "node");
      writeFileSync(
        node,
        `#!/bin/sh\necho "FATAL ERROR: Reached heap limit Allocation failed - JavaScript heap out of memory" >&2\nexec "${real}" "$@"\n`
      );
      chmodSync(node, 0o755);
      let response: Response;
      process.execPath = node;
      try {
        response = await ask(builder(), "/build", {
          lock: await lockOf(fixture),
          target: "browser",
          imports: fixture.imports,
        });
      } finally {
        process.execPath = real;
      }

      expect(response.status).toBe(200);
      const answer = await readBuild(response);
      expect(Object.keys(answer.manifest.entries)).toStrictEqual(["subject"]);
    });

    it("answers a build whose process can't be started unavailable, its turn freed for the next", async () => {
      const handle = builder();
      const request = {
        lock: await lockOf(fixture),
        target: "browser",
        imports: fixture.imports,
      };
      const real = process.execPath;
      let answers: Response[];
      // No Node.js there: the process can't be started.
      process.execPath = path.join(work, "no-node");
      try {
        answers = [
          await ask(handle, "/build", request),
          await ask(handle, "/build", request),
        ];
      } finally {
        process.execPath = real;
      }

      await expect(
        Promise.all(answers.map(async (answer) => await said(answer)))
      ).resolves.toStrictEqual(
        Array.from({ length: 2 }, () => ({
          status: 503,
          body: { unavailable: true },
        }))
      );
    });

    it("answers a build whose process something else killed as too large for now, never for good: the machine's memory isn't the packages' verdict", async () => {
      const at = npmTarballPath("subject", "1.0.0");
      hanging.add(at);
      let response: Response;
      try {
        const before = asked.get(at) ?? 0;
        const handle = builder({ progressMs: 30_000 });
        const answering = ask(handle, "/build", {
          lock: subjectLock(
            await tarballOf([fileEntry("index.js", "export const value = 1;")])
          ),
          target: "browser",
          imports: { subject: ["value"] },
        });
        await askedFor(at, before + 1);
        // The build's own process killed (SIGKILL), as the kernel's OOM
        // killer would end it.
        handle.kill();
        response = await answering;
      } finally {
        hanging.clear();
      }

      await expect(said(response)).resolves.toStrictEqual({
        status: 422,
        body: { refusal: tooLargeToBuild, final: false },
      });
    });

    it("refuses an entry whose page file is past what one may be", async () => {
      const answer = await built(fixture, builder({ fileBytes: 10 }));

      expect(answer.refused.subject).toStrictEqual([
        tooLargeSentence("subject"),
      ]);
    });

    it("refuses only the entry whose page file is past what one may be, naming its package, and builds the others", async () => {
      const two = refusalApp(
        { "index.js": `export const value = "${"x".repeat(20_000)}";` },
        {
          packages: [
            {
              name: "small",
              version: "1.0.0",
              files: { "index.js": "export const value = 1;" },
            },
          ],
          direct: { subject: "1.0.0", small: "1.0.0" },
          imports: { subject: ["value"], small: ["value"] },
        }
      );
      const answer = await built(two, builder({ fileBytes: 10_000 }));

      expect({
        refused: answer.refused,
        built: Object.keys(answer.modules),
      }).toStrictEqual({
        refused: { subject: [tooLargeSentence("subject")] },
        built: ["small"],
      });
    });

    it("measures a page file in bytes, never characters", async () => {
      // 10,000 characters of two bytes each.
      const wide = refusalApp({
        "index.js": `export const value = "${"é".repeat(10_000)}";`,
      });
      const fits = await built(wide, builder({ fileBytes: 30_000 }));
      const past = await built(wide, builder({ fileBytes: 15_000 }));

      expect({
        fits: [fits.refused, Object.keys(fits.modules)],
        past: past.refused,
      }).toStrictEqual({
        fits: [{}, ["subject"]],
        past: { subject: [tooLargeSentence("subject")] },
      });
    });

    it("refuses a name two of a package's modules give through export *, naming the package and the name", async () => {
      const tangled = refusalApp(
        {
          "index.js": 'export * from "./a.js";\nexport * from "./b.js";',
          "a.js": 'export * from "./b.js";\nexport * from "./d.js";',
          "b.js": 'export * from "./a.js";\nexport * from "./c.js";',
          "c.js": 'export const x = "x of c";\nexport const y = "y of c";',
          "d.js": 'export const x = "x of d";',
        },
        { imports: { subject: ["x"] } }
      );

      await expect(built(tangled)).resolves.toMatchObject({
        refused: {
          subject: [
            '"subject" doesn\'t export "x": two of its modules give one by that name.',
          ],
        },
      });
    });

    it("refuses each entry of a build whose files together are past what its server or page takes, for good, logged as too large: one past it alone named, the others too large together", async () => {
      const two = refusalApp(
        { "index.js": `export const value = "${"x".repeat(2000)}";` },
        {
          packages: [
            {
              name: "small",
              version: "1.0.0",
              files: { "index.js": "export const value = 1;" },
            },
          ],
          direct: { subject: "1.0.0", small: "1.0.0" },
          imports: { subject: ["value"], small: ["value"] },
        }
      );
      // Each file alone is below it; together they are past it.
      const answer = await built(two, builder(), "worker");
      const largest = Math.max(
        ...answer.manifest.files.map(({ size }) => size)
      );
      const total = answer.manifest.files.reduce(
        (sum, { size }) => sum + size,
        0
      );

      expect(largest).toBeLessThan(total - 1);
      await expect(
        askedOf(two, { serverBytes: total - 1 }, "worker")
      ).resolves.toStrictEqual({
        status: 200,
        body: {
          files: [],
          entries: {},
          // Neither alone is past it: too large together, not one named.
          refused: {
            subject: [tooLargeTogetherSentence("server")],
            small: [tooLargeTogetherSentence("server")],
          },
        },
        found: ["warn", "too large", "server"],
      });
      // A page's build to its own total, past which the same.
      await expect(
        askedOf(two, { pageBytes: total - 1 }, "browser")
      ).resolves.toStrictEqual({
        status: 200,
        body: {
          files: [],
          entries: {},
          refused: {
            subject: [tooLargeTogetherSentence("page")],
            small: [tooLargeTogetherSentence("page")],
          },
        },
        found: ["warn", "too large", "page"],
      });
      // One whose files alone are past it named as the cause, the other
      // too large together.
      const subjectFile = answer.manifest.entries.subject?.file;
      const own =
        answer.manifest.files.find(({ address }) => address === subjectFile)
          ?.size ?? 0;
      await expect(
        askedOf(two, { serverBytes: own - 1 }, "worker")
      ).resolves.toMatchObject({
        body: {
          refused: {
            subject: [tooLargeSentence("subject")],
            small: [tooLargeTogetherSentence("server")],
          },
        },
      });
    });

    it("refuses each entry of a build of more files than one build may make, for good, as it does one too large: one past it alone named, the others too large together; a build of as many builds", async () => {
      const small = {
        name: "small",
        version: "1.0.0",
        files: loading(2),
      };
      // Its entry's file and as many more as fill one build.
      const atMost = refusalApp(loading(packageBuildFiles - 1));
      const pastAlone = refusalApp(loading(packageBuildFiles), {
        packages: [small],
        direct: { subject: "1.0.0", small: "1.0.0" },
        imports: { subject: ["value"], small: ["value"] },
      });

      const fits = await askedOf(atMost, {});
      const past = await askedOf(pastAlone, {});

      const fitting = packageManifestSchema.safeParse(fits.body).data;

      expect({
        fits: [fits.status, fitting?.files.length, fitting?.refused],
        past,
      }).toStrictEqual({
        fits: [200, packageBuildFiles, {}],
        past: {
          status: 200,
          body: {
            files: [],
            entries: {},
            refused: {
              subject: [tooLargeSentence("subject")],
              small: [tooLargeTogetherSentence("page")],
            },
          },
          found: ["warn", "too large", "page"],
        },
      });
    });

    it("answers a disk it can't write unavailable, never a refusal", async () => {
      const file = path.join(work, "not-a-folder");
      writeFileSync(file, "");
      const response = await ask(
        builder({}, path.join(file, "builds")),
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
    it("carries the build's log record in its answer, nothing of whose request it was", async () => {
      const response = await ask(builder(), "/build", {
        lock: subjectLock(
          await tarballOf([fileEntry("index.js", "export const value = 6;")])
        ),
        target: "browser",
        imports: { subject: ["value"] },
      });
      const header = response.headers.get("x-builder-log") ?? "";

      expect(response.status).toBe(200);
      expect(recordOf(response)).toStrictEqual({
        level: "info",
        event: "builder.built",
        kind: "build",
        versions: 1,
        ms: "a number",
        stderrBytes: 0,
        refetched: 0,
        wrongLength: 0,
        bundles: 1,
        outcome: "built",
      });
      expect(header).not.toMatch(/subject|builds-/u);
    });

    it("builds the requests it is sent together one at a time", async () => {
      // Two Apps' packages, each sent slowly: one build's download never
      // overlaps the other's.
      const handle = builder();
      const apps = [slowAppOf("together-one"), slowAppOf("together-two")];
      const locks = await Promise.all(apps.map(lockOf));
      for (const app of apps) {
        dripping.add(npmTarballPath(app.name, "1.0.0"));
      }
      mostSending = 0;
      const statuses = await Promise.all(
        apps.map(
          async (app, at) =>
            await statusOf(
              await ask(handle, "/build", {
                lock: locks[at],
                target: "browser",
                imports: app.imports,
              })
            )
        )
      );
      dripping.clear();

      expect({ statuses, mostSending }).toStrictEqual({
        statuses: [200, 200],
        mostSending: 1,
      });
    });

    it("answers past its waiting room unavailable, stops the build whose asker went, and starts none whose asker went while it waited", async () => {
      const handle = builder({ waitingBuilds: 1, progressMs: 30_000 });
      const at = npmTarballPath("gone-running", "1.0.0");
      hanging.add(at);
      try {
        const requests = await Promise.all([
          buildRequestOf("gone-running"),
          buildRequestOf("gone-waiting"),
          buildRequestOf("past-the-room"),
          buildRequestOf("after-them"),
        ]);
        const before = asked.get(at) ?? 0;
        const [running, waiting] = [
          new AbortController(),
          new AbortController(),
        ];
        const first = ask(handle, "/build", requests[0], running.signal);
        await askedFor(at, before + 1);
        const second = ask(handle, "/build", requests[1], waiting.signal);
        // Answered at once, past the room `second` holds: `second` waits in it.
        const past = await ask(handle, "/build", requests[2]);
        waiting.abort();
        running.abort();
        await Promise.allSettled([first, second]);
        hanging.clear();
        const after = await ask(handle, "/build", requests[3]);

        expect({
          past: await said(past),
          waitingFetched:
            asked.get(npmTarballPath("gone-waiting", "1.0.0")) ?? 0,
          after: after.status,
        }).toStrictEqual({
          past: { status: 503, body: { unavailable: true } },
          waitingFetched: 0,
          after: 200,
        });
      } finally {
        hanging.clear();
      }
    });

    it("frees the place of a build whose asker went while it waited at once, for the next to take", async () => {
      const handle = builder({ waitingBuilds: 1, progressMs: 30_000 });
      const at = npmTarballPath("left-running", "1.0.0");
      hanging.add(at);
      try {
        const requests = await Promise.all([
          buildRequestOf("left-running"),
          buildRequestOf("left-waiting"),
          buildRequestOf("left-past"),
          buildRequestOf("left-next"),
        ]);
        const before = asked.get(at) ?? 0;
        const [running, waiting] = [
          new AbortController(),
          new AbortController(),
        ];
        const first = ask(handle, "/build", requests[0], running.signal);
        await askedFor(at, before + 1);
        const second = ask(handle, "/build", requests[1], waiting.signal);
        // The room is full: `second` waits in it.
        const past = await ask(handle, "/build", requests[2]);
        waiting.abort();
        // Its place, taken while the first still runs.
        const next = ask(handle, "/build", requests[3]);
        running.abort();
        hanging.clear();
        const [gone, , taken] = await Promise.all([second, first, next]);

        expect({
          past: past.status,
          gone: gone.status,
          next: taken.status,
        }).toStrictEqual({ past: 503, gone: 503, next: 200 });
      } finally {
        hanging.clear();
      }
    });

    it("holds the next build until an answer's reader is done with it, and frees it, its folder deleted, once the reader cancels it part-way", async () => {
      const workDir = mkdtempSync(path.join(work, "builds-"));
      const handle = builder({ waitingBuilds: 1 }, workDir);
      const names = ["cancelled-first", "cancelled-next", "cancelled-past"];
      const [first, ...after] = await Promise.all(
        names.map(
          async (name, at) =>
            // The first's answer a megabyte: read in many parts.
            await buildRequestOf(
              name,
              at === 0
                ? `export const value = "${"a".repeat(1024 * 1024)}";`
                : undefined
            )
        )
      );
      const answer = await ask(handle, "/build", first ?? {});
      const [folder = ""] = readdirSync(workDir);
      const reader = answer.body?.getReader();
      const part = await reader?.read();
      // Two more asked while the first's answer is still being read: one
      // waits, and the room is full for the other, refused at once.
      const [next, past] = after.map(
        async (request) => await ask(handle, "/build", request)
      );
      const refused = await Promise.race([next, past]);
      const held = {
        refused: refused?.status,
        folder: existsSync(path.join(workDir, folder)),
        fetched: names
          .slice(1)
          .map((name) => asked.get(npmTarballPath(name, "1.0.0")) ?? 0),
      };
      await reader?.cancel();
      const answers = await Promise.all([next, past]);
      const waited = answers.find((response) => response !== refused);

      expect({
        status: answer.status,
        read: (part?.value?.byteLength ?? 0) > 0,
        held,
        waited: waited === undefined ? 0 : await statusOf(waited),
        // The waiting build's turn came only once the first's folder was gone.
        left: existsSync(path.join(workDir, folder)),
      }).toStrictEqual({
        status: 200,
        read: true,
        held: { refused: 503, folder: true, fetched: [0, 0] },
        waited: 200,
        left: false,
      });
    });

    it("stops the build under way when it is stopped, and the one waiting, starting none after, leaving no folder", async () => {
      const workDir = mkdtempSync(path.join(work, "builds-"));
      const handle = builder({ waitingBuilds: 1, progressMs: 30_000 }, workDir);
      const at = npmTarballPath("stopped-running", "1.0.0");
      hanging.add(at);
      try {
        const requests = await Promise.all([
          buildRequestOf("stopped-running"),
          buildRequestOf("stopped-waiting"),
          buildRequestOf("stopped-past"),
        ]);
        const before = asked.get(at) ?? 0;
        const first = ask(handle, "/build", requests[0]);
        await askedFor(at, before + 1);
        const second = ask(handle, "/build", requests[1]);
        // The room is full: `second` waits in it as the builder stops.
        const past = await ask(handle, "/build", requests[2]);
        await handle.stop();
        hanging.clear();

        expect({
          past: past.status,
          first: await said(await first),
          second: await said(await second),
          waitingFetched:
            asked.get(npmTarballPath("stopped-waiting", "1.0.0")) ?? 0,
          left: readdirSync(workDir),
        }).toStrictEqual({
          past: 503,
          first: { status: 503, body: { unavailable: true } },
          second: { status: 503, body: { unavailable: true } },
          waitingFetched: 0,
          left: [],
        });
      } finally {
        hanging.clear();
      }
    });

    it("answers only its build, types and health requests, in its own contract", async () => {
      const handle = builder();
      const health = await askToRead(handle, "/health");
      const read = await askToRead(handle, "/build");
      const elsewhere = await ask(handle, "/anything", {});
      const unlocked = await ask(handle, "/build", { lock: {} });
      const app = refusalApp({ "index.js": "export const value = 1;" });
      const lock = await lockOf(app);
      // Each in the builder's contract, another, and none.
      const contracts = [
        packageBuilderContract,
        packageBuilderContract + 1,
        undefined,
      ];
      const builds = await Promise.all(
        contracts.map(
          async (contract) =>
            await statusOf(
              await ask(handle, "/build", {
                contract,
                lock,
                target: "browser",
                imports: app.imports,
              })
            )
        )
      );
      const types = await Promise.all(
        contracts.map(
          async (contract) =>
            await statusOf(
              await ask(handle, "/types", {
                contract,
                lock,
                types: { direct: {}, packages: {} },
              })
            )
        )
      );

      expect([
        ...[health, read, elsewhere, unlocked].map(({ status }) => status),
        ...builds,
        ...types,
      ]).toStrictEqual([200, 404, 404, 400, 200, 400, 400, 200, 400, 400]);
    });

    it(`refuses a build of more entries than one takes (${packageBuildEntries}) at once, before it fetches a package`, async () => {
      const name = "too-many-entries";
      const app: FixtureApp = {
        name,
        packages: [
          {
            name,
            version: "1.0.0",
            files: { "index.js": "export const value = 1;" },
          },
        ],
        direct: { [name]: "1.0.0" },
        imports: Object.fromEntries(
          Array.from({ length: packageBuildEntries + 1 }, (_, at) => [
            `${name}/m${at}`,
            ["value"],
          ])
        ),
        code: "",
      };

      const { status, body } = await said(
        await ask(builder(), "/build", {
          lock: await lockOf(app),
          target: "browser",
          imports: app.imports,
        })
      );

      expect({
        status,
        why: String(field(body, "error")).includes(
          `at most ${packageBuildEntries} entries`
        ),
        fetched: asked.get(npmTarballPath(name, "1.0.0")),
      }).toStrictEqual({ status: 400, why: true, fetched: undefined });
    });

    it("types loosely only the package whose declaration files are past what one check holds, saying so and writing none of its files, every smaller package keeping its types", async () => {
      const fixture: FixtureApp = {
        name: "huge-types",
        packages: [
          {
            name: "huge",
            version: "1.0.0",
            files: {
              "index.js": "export const value = 1;",
              // Past what one check holds (8 MiB), compressing to little.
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
          {
            name: "untyped",
            version: "1.0.0",
            files: { "index.js": "export const value = 1;" },
          },
        ],
        direct: { huge: "1.0.0", small: "1.0.0", untyped: "1.0.0" },
        imports: { huge: ["value"], small: ["value"], untyped: ["value"] },
        code: "",
      };
      const dir = mkdtempSync(path.join(work, "store-"));
      const lock = await lockOf(fixture);
      const store = createStore(dir, registryUrl, builderLimits, "types");
      await store.fetchAll(lock);
      const { head, object } = await collectTypes(store, lock, {
        direct: {},
        packages: {},
      });

      const smallTypes = "export declare const value: number;";

      expect({
        loose: head.list.loose,
        tooLarge: head.list.tooLarge,
        direct: head.list.direct,
        files: head.list.files.map(([named]) => named),
        size: head.size,
        written: Buffer.concat(object).toString("utf-8").includes(smallTypes),
      }).toStrictEqual({
        loose: ["untyped"],
        tooLarge: ["huge"],
        direct: { small: "1.0.0" },
        files: ["small@1.0.0/package.json", "small@1.0.0/index.d.ts"],
        size: Buffer.concat(object).byteLength,
        written: true,
      });
      expect(head.size).toBeLessThan(1024);
    });

    it("fits typed packages alone into one check: one typed loosely takes nothing of it, however large its package.json, and is named in no direct entry", async () => {
      const fixture: FixtureApp = {
        name: "loose-beside-typed",
        packages: [
          {
            name: "medium",
            version: "1.0.0",
            files: {
              "index.js": "export const value = 1;",
              // Most of what one check holds (8 MiB), compressing to little.
              "index.d.ts": `export declare const value: number;\n${" ".repeat(6 * 1024 * 1024)}`,
            },
          },
          {
            name: "untyped",
            version: "1.0.0",
            files: {
              "index.js": "export const value = 1;",
              "package.json": JSON.stringify({
                name: "untyped",
                version: "1.0.0",
                main: "index.js",
                description: " ".repeat(3 * 1024 * 1024),
              }),
            },
          },
        ],
        direct: { medium: "1.0.0", untyped: "1.0.0" },
        imports: { medium: ["value"], untyped: ["value"] },
        code: "",
      };
      const dir = mkdtempSync(path.join(work, "store-"));
      const lock = await lockOf(fixture);
      const store = createStore(dir, registryUrl, builderLimits, "types");
      await store.fetchAll(lock);
      const { head } = await collectTypes(store, lock, {
        direct: {},
        packages: {},
      });

      expect({
        loose: head.list.loose,
        tooLarge: head.list.tooLarge,
        direct: head.list.direct,
        files: head.list.files.map(([named]) => named),
      }).toStrictEqual({
        loose: ["untyped"],
        tooLarge: undefined,
        direct: { medium: "1.0.0" },
        files: ["medium@1.0.0/package.json", "medium@1.0.0/index.d.ts"],
      });
    });

    it("answers the types of a package of more declaration files than one head lists with a head, typing it loosely, saying so, none of its files written, a smaller package's types written beside", async () => {
      // As an icon set's: thousands of small declaration files.
      const icons = Object.fromEntries(
        Array.from({ length: 21_500 }, (_, at) => [
          `icons/outlined/IconNumber${String(at).padStart(5, "0")}Outlined.d.ts`,
          "export {};",
        ])
      );
      const fixture: FixtureApp = {
        name: "many-types",
        packages: [
          {
            name: "icons",
            version: "1.0.0",
            files: { "index.js": "export const value = 1;", ...icons },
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
        direct: { icons: "1.0.0", small: "1.0.0" },
        imports: { icons: ["value"], small: ["value"] },
        code: "",
      };
      const response = await ask(builder(), "/types", {
        lock: await lockOf(fixture),
        types: { direct: {}, packages: {} },
      });
      const { status } = response;
      const { head, rest } = await framed(response);
      const parsed = packageTypesHeadSchema.safeParse(head);

      expect({
        status,
        tooLarge: parsed.data?.list.tooLarge,
        direct: parsed.data?.list.direct,
        files: parsed.data?.list.files.map(([named]) => named),
        written: decoder.decode(rest),
      }).toStrictEqual({
        status: 200,
        tooLarge: ["icons"],
        direct: { small: "1.0.0" },
        files: ["small@1.0.0/package.json", "small@1.0.0/index.d.ts"],
        written: `${JSON.stringify({ name: "small", version: "1.0.0", main: "index.js" })}export declare const value: number;`,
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
      const { head, rest } = await framed(response);
      const { size, sha256, list } = packageTypesHeadSchema.parse(head);
      const manifestSize = list.files[0]?.[1] ?? 0;

      expect({
        files: list.files,
        size,
        sha256,
        object: decoder.decode(rest.subarray(manifestSize)),
      }).toStrictEqual({
        files: [
          ["typed@1.0.0/package.json", expect.any(Number)],
          ["typed@1.0.0/index.d.ts", 35],
        ],
        size: rest.byteLength,
        sha256: createHash("sha256").update(rest).digest("hex"),
        // Each file back to back, its package.json first.
        object: "export declare const value: number;",
      });
      expect(
        JSON.parse(decoder.decode(rest.subarray(0, manifestSize)))
      ).toMatchObject({
        name: "typed",
      });
    });

    it("lists no alias of a package the kit types among the types' direct dependencies, its own types package typing it", async () => {
      const fixture: FixtureApp = {
        name: "kit-alias",
        packages: [
          {
            name: "react",
            version: "18.99.0",
            files: { "index.js": "export const value = 1;" },
          },
          {
            name: "@types/my-react",
            version: "1.0.0",
            files: { "index.d.ts": "export declare const value: number;" },
          },
        ],
        direct: { "my-react": "react@18.99.0", "@types/my-react": "1.0.0" },
        imports: { "my-react": ["value"] },
        code: "",
      };
      const response = await ask(builder(), "/types", {
        lock: await lockOf(fixture),
        types: { direct: {}, packages: {} },
      });
      const { head } = await framed(response);
      const { list } = packageTypesHeadSchema.parse(head);

      expect({
        direct: list.direct,
        edges: Object.keys(list.edges),
        loose: list.loose,
      }).toStrictEqual({
        direct: { "@types/my-react": "1.0.0" },
        edges: ["@types/my-react@1.0.0"],
        loose: [],
      });
    });

    it("leaves out a types-only version the registry refuses, for now or for good, giving the others", async () => {
      const fixture = refusalApp({
        "index.js": "export const value = 1;",
        "index.d.ts": "export declare const value: number;",
      });
      const tarball = await tarballOf([
        fileEntry("index.d.ts", "export declare const value: number;"),
      ]);
      const integrity = serve("@types/missing", "1.0.0", tarball);
      // One the registry doesn't have, one whose bytes never match.
      served.delete(npmTarballPath("@types/missing", "1.0.0"));
      served.set(
        npmTarballPath("@types/wrong", "1.0.0"),
        new Uint8Array([1, 2, 3])
      );
      const response = await ask(builder(), "/types", {
        lock: await lockOf(fixture),
        types: {
          direct: { "@types/missing": "1.0.0", "@types/wrong": "1.0.0" },
          packages: {
            "@types/missing@1.0.0": locked(
              "@types/missing",
              "1.0.0",
              integrity
            ),
            "@types/wrong@1.0.0": locked("@types/wrong", "1.0.0", integrity),
          },
        },
      });

      expect(response.status).toBe(200);
      expect(
        JSON.parse(response.headers.get("x-builder-log") ?? "null")
      ).toMatchObject({ outcome: "built", why: "incomplete" });
    });

    it("refuses types whose versions, types-only ones too, are more than a build may download, for now, never leaving one out for it", async () => {
      const fixture = refusalApp({
        "index.js": "export const value = 1;",
        "index.d.ts": "export declare const value: number;",
      });
      const large = await tarballOf([
        fileEntry("index.d.ts", "export declare const large: number;"),
      ]);
      // Less than the types-only version alone.
      const response = await ask(
        builder({ downloadBytes: large.byteLength - 1 }),
        "/types",
        {
          lock: await lockOf(fixture),
          types: {
            direct: { "@types/large": "1.0.0" },
            packages: {
              "@types/large@1.0.0": locked(
                "@types/large",
                "1.0.0",
                serve("@types/large", "1.0.0", large)
              ),
            },
          },
        }
      );

      await expect(said(response)).resolves.toStrictEqual({
        status: 422,
        body: { refusal: tooLargeToBuild, final: false },
      });
    });

    it("removes a version's tarball once it is refused, so the disk holds no more than the build counts", async () => {
      const fixture = refusalApp({
        "index.js": "export const value = 1;",
        "index.d.ts": "export declare const value: number;",
      });
      const tarball = await tarballOf([
        fileEntry("index.d.ts", "export declare const value: number;"),
      ]);
      const integrity = serve("@types/held", "1.0.0", tarball);
      // One whose bytes never match, refused and left out; one the
      // registry starts to send and never finishes, holding the build.
      served.set(
        npmTarballPath("@types/mismatched", "1.0.0"),
        new Uint8Array(4096).fill(7)
      );
      const held = npmTarballPath("@types/held", "1.0.0");
      hanging.add(held);
      const mismatched = npmTarballPath("@types/mismatched", "1.0.0");
      const before = asked.get(mismatched) ?? 0;
      const heldBefore = asked.get(held) ?? 0;
      try {
        const control = new AbortController();
        const answering = ask(
          // One version at a time, in the order listed: the mismatched one
          // done with before the held one is asked for.
          builder({ fetchesAtOnce: 1 }),
          "/types",
          {
            lock: await lockOf(fixture),
            types: {
              direct: {
                "@types/mismatched": "1.0.0",
                "@types/held": "1.0.0",
              },
              packages: {
                "@types/mismatched@1.0.0": locked(
                  "@types/mismatched",
                  "1.0.0",
                  integrity
                ),
                "@types/held@1.0.0": locked("@types/held", "1.0.0", integrity),
              },
            },
          },
          control.signal
        ).catch(() => null);
        // The mismatched one asked for twice and refused, the held one
        // under way after it.
        await askedFor(mismatched, before + 2);
        await askedFor(held, heldBefore + 1);
        const tarballs = pathsUnder(work).filter(
          (file) => file.endsWith(".tgz") && file.includes("mismatched")
        );
        control.abort();
        await answering;

        expect(tarballs).toStrictEqual([]);
      } finally {
        hanging.delete(held);
      }
    });
  });
});
