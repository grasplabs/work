import {
  kitModuleName,
  packageFilesFile,
  packageModuleName,
  startAppCompiler,
} from "@grasp-os/compiler";
import type { PageBuild } from "@grasp-os/compiler";
import { fromHex, toBase64 } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import { graspLockSchema } from "@grasp-os/shared/packages";
import { pagePackagePath } from "@grasp-os/shared/pages";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { sealedPage } from "../src/app-releases.ts";
import { appKind } from "../src/apps.ts";
import { withStages } from "../src/build-stages.ts";
import { buildPackages } from "../src/packages/build.ts";
import { packageKeysOf } from "../src/packages/prebuilt.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { cleanScanMaxAgeMs } from "../src/packages/rescan.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { frameAccess, stageFrame } from "../src/page-frame.ts";
import {
  buildAppCode,
  buildPages,
  pageArtifact,
  versionPages,
} from "../src/pages.ts";
import { rollback } from "../src/publish.ts";
import { callStub } from "../src/sandboxed.ts";
import { buildOnSave } from "../src/save-builds.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { rewritePages } from "./app-releases-harness.ts";
import { commitDefined } from "./apps.ts";
import {
  named,
  npmAdvisoriesAnswer,
  osvAnswers,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import {
  allowsScript,
  frameDocument,
  loadFrame,
  routed,
} from "./page-frames.ts";
import type { LoadedFrame } from "./page-frames.ts";
import { appWith, calledAs, seal, sweptAway } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";
import { outcome } from "./sign-in.ts";

// An App's approved npm packages, from GRA-1636's threat model: imported
// in its pages and its server code as any package is. A page's are each
// package version's own files, built once for the organisation and served
// public under `/_pkg/` (packages/prebuilt.ts), on the kit's React; a
// server's are bundled into the build's own modules and load in its
// isolate, which has no network. Only the App's approved lock is
// importable; a page's React is the kit's, never a package's; a page
// starts with no more than its budget; and a graph revoked as malware is
// no longer built, loaded or served.

/** A package for a page: a component on the kit's React. */
const chart = async (): Promise<string> => {
  const name = named("chart");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      license: "MIT",
      exports: { ".": "./index.js", "./server": "./server.js" },
      peerDependencies: { react: "*" },
      peerDependenciesMeta: { react: { optional: true } },
    },
    files: {
      "index.js":
        'import { createElement } from "react";\nexport const Bars = () => createElement("svg", { "aria-label": "bars" });',
      // What a package might do to bring a React of its own.
      "server.js": 'export { renderToString } from "react-dom/server";',
    },
  });
  return name;
};

/** A package for server code: arithmetic, and a reach for the network. */
const maths = async (): Promise<string> => {
  const name = named("maths");
  await publish({
    name,
    version: "1.0.0",
    manifest: { type: "module", main: "index.js", license: "MIT" },
    files: {
      "index.js":
        'export const double = (n) => n * 2;\nexport const reach = async () => String((await fetch("https://example.com/")).status);',
    },
  });
  return name;
};

/** The App's files: a page importing `page`, server code importing `server`. */
const appFiles = (page: string, server: string): TestApp =>
  testApp(
    {
      name: "Charts",
      tables: {
        points: {
          fields: { n: "v.number()" },
          access: { read: "appMembers", write: "appMembers" },
        },
      },
    },
    {
      "server/points.ts": `import { v } from "@grasp-os/sdk";
import { action, query } from "@server/_generated/server";
import { double, reach } from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n),
});

export const reached = action({
  args: {},
  returns: v.string(),
  handler: async () => await reach(),
});
`,
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Bars } from ${JSON.stringify(page)};

export const Route = createFileRoute("/")({ component: () => <Bars /> });
`,
    }
  );

/** An App whose pages alone import `page`: its server code imports none. */
const pageOnlyFiles = (page: string): TestApp =>
  withFiles(appFiles(page, page), {
    "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => args.n * 2,
});
`,
  });

/** `packages` asked for App `fixture` by its builder, and approved by them. */
const approved = async (
  { owner, app }: Fixture,
  packages: string[],
  entries?: string[]
) => {
  const request = await resolveDependencies(env, owner, {
    app,
    purpose: "Chart the points.",
    dependencies: packages.map((name) => ({ name, range: "^1.0.0" })),
    ...(entries === undefined ? {} : { entries }),
  });
  await decideDependency(env, owner, request.id, {
    approved: true,
    graphHash: request.graphHash,
  });
  return request;
};

/** Approval `request` was last found clean `ms` ago. */
const scannedAgo = async (request: string, ms: number): Promise<void> => {
  await env.DB.prepare(
    "UPDATE dependency_requests SET malware_checked_at = ? WHERE id = ?"
  )
    .bind(Date.now() - ms, request)
    .run();
};

/** What `build` comes to while neither malware source answers for `names`. */
const whileSourcesDown = async <T>(
  names: readonly string[],
  build: () => Promise<T>
): Promise<T> => {
  for (const name of names) {
    // oxlint-disable-next-line no-await-in-loop -- one control call each
    await Promise.all([osvAnswers(name, 503), npmAdvisoriesAnswer(name, 503)]);
  }
  try {
    return await build();
  } finally {
    for (const name of names) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      await Promise.all([
        osvAnswers(name, null),
        npmAdvisoriesAnswer(name, null),
      ]);
    }
  }
};

/** What a build said of its imports, as one text. */
const saidOf = (built: { ok: boolean } & object): string =>
  "diagnostics" in built ? JSON.stringify(built.diagnostics) : "";

/** The addresses of the packages' files a page build loads (`/_pkg/<address>.js`). */
const filesOf = (built: PageBuild): string[] =>
  built.ok ? Object.keys(built.closure.packages) : [];

/** `length` characters that gzip barely shrinks, the same every run. */
const noise = (length: number): string => {
  let state = 1;
  let text = "";
  while (text.length < length) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    text += state.toString(36);
  }
  return text.slice(0, length);
};

/** A chart that draws with a package of its own, `dot`, which it imports by name. */
const dottedChart = async (): Promise<{ page: string; dot: string }> => {
  const dot = named("dot");
  await publish({
    name: dot,
    version: "1.0.0",
    manifest: { type: "module", main: "index.js", license: "MIT" },
    files: { "index.js": 'export const dot = "dot";' },
  });
  const page = named("dotted");
  await publish({
    name: page,
    version: "1.0.0",
    manifest: {
      type: "module",
      main: "index.js",
      license: "MIT",
      dependencies: { [dot]: "^1.0.0" },
    },
    files: {
      "index.js": `import { dot } from ${JSON.stringify(dot)};\nexport const Bars = () => dot;`,
    },
  });
  return { page, dot };
};

/** Where `pkg`'s one kept file is: its address, and its object in the bucket. */
const keptFileOf = async (
  pkg: string
): Promise<{ address: string; object: string }> => {
  const row = await env.DB.prepare(
    "SELECT key, name, sha256 FROM package_files WHERE package = ?"
  )
    .bind(pkg)
    .first<{ key: string; name: string; sha256: string }>();
  return {
    address: `${row?.key ?? ""}/${row?.name ?? ""}`,
    object: `pkg-files/${row?.key ?? ""}/${row?.name ?? ""}/${row?.sha256 ?? ""}.js`,
  };
};

/** Publishes `name@1.0.0` with `files`, its `index.js` the main, depending on `dependencies`. */
const publishFixture = async (
  name: string,
  files: Record<string, string>,
  {
    main = "index.js",
    type,
    dependencies = [],
  }: { main?: string; type?: "module"; dependencies?: string[] } = {}
): Promise<void> => {
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      main,
      license: "MIT",
      ...(type === undefined ? {} : { type }),
      dependencies: Object.fromEntries(
        dependencies.map((dependency) => [dependency, "^1.0.0"])
      ),
    },
    files,
  });
};

/**
 * What `body` (a module's code, given `files`: each file of `built`'s
 * closure imported as `files[n]`, in order of `entries`) answers, run in
 * an isolate that loads `built`'s package files as served, linked to each
 * other by address, as a frame loads them.
 */
const runLinked = async (
  built: PageBuild,
  entries: string[],
  body: string
): Promise<unknown> => {
  if (!built.ok) {
    throw new Error(`The page didn't build: ${saidOf(built)}`);
  }
  const addresses = Object.keys(built.closure.packages);
  const modules = Object.fromEntries(
    await Promise.all(
      addresses.map(async (address) => {
        const served = await routed(`${pagePackagePath}/${address}.js`);
        return [
          `${pagePackagePath.slice(1)}/${address}.js`,
          await served.text(),
        ] as const;
      })
    )
  );
  const entryOf = (entry: string): string =>
    Object.entries(built.closure.packages).find(
      ([, file]) => file.package === `${entry}@1.0.0`
    )?.[0] ?? "";
  const worker = env.LOADER.load({
    compatibilityDate,
    mainModule: "main.js",
    modules: {
      ...modules,
      "main.js": `${entries.map((entry, at) => `import * as f${at} from ${JSON.stringify(`${pagePackagePath}/${entryOf(entry)}.js`)};`).join("\n")}
const files = [${entries.map((_, at) => `f${at}`).join(", ")}];
export default { fetch: () => Response.json((() => { ${body} })()) };
`,
    },
  });
  const answer = await worker.getEntrypoint().fetch("https://linked/");
  return await answer.json();
};

describe("an App's approved packages", () => {
  it("are imported in its pages and server code, a page's from its package version's own file on the kit's React, a server's running in its isolate", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);

    const pages = await buildPages(env, files.files, fixture.app);
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);
    const doubled = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );
    const [address] = filesOf(pages);
    const served = await routed(`${pagePackagePath}/${address}.js`);
    const code = await served.text();

    expect({
      built: pages.ok,
      status: served.status,
      cache: served.headers.get("cache-control"),
      // On the kit's React module, by name: never a copy of React.
      onKitReact: code.includes(kitModuleName("react")),
      doubled,
    }).toMatchObject({
      built: true,
      status: 200,
      cache: "public, max-age=31536000, immutable",
      onKitReact: true,
      doubled: { ok: true, value: 42 },
    });
  });

  it("are built once per package version, the same file for every App and every edit, never with the App's code", async () => {
    const [page, server] = [await chart(), await maths()];
    const first = await appWith(pageOnlyFiles(page), "Charts");
    const second = await appWith(appFiles(page, server), "Charts");
    await approved(first, [page]);
    // Another graph, the same version of the page's package in it.
    await approved(second, [page, server]);
    const edited = withFiles(pageOnlyFiles(page), {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Bars } from ${JSON.stringify(page)};

export const Route = createFileRoute("/")({ component: () => <section><Bars /></section> });
`,
    });

    const built = [
      await buildPages(env, pageOnlyFiles(page).files, first.app),
      await buildPages(env, edited.files, first.app),
      await buildPages(env, appFiles(page, server).files, second.app),
    ];
    const kept = await env.DB.prepare(
      "SELECT count(*) AS files FROM package_files WHERE package = ?"
    )
      .bind(`${page}@1.0.0`)
      .first<{ files: number }>();

    expect({
      built: built.map(({ ok }) => ok),
      files: new Set(built.flatMap((each) => filesOf(each))).size,
      kept: kept?.files,
    }).toStrictEqual({ built: [true, true, true], files: 1, kept: 1 });
  });

  it("are named in their frame's policy by their directory and in its import map by each file's SHA-256, only for a build that loads one", async () => {
    const page = await chart();
    const files = pageOnlyFiles(page);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page]);
    const without = withFiles(files, {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

export const Route = createFileRoute("/")({ component: () => <p>No chart</p> });
`,
    });

    const frames = await Promise.all(
      [files, without].map(async ({ files: source }) => {
        const { code, artifact } = await versionPages(
          env,
          source,
          1,
          fixture.app,
          "production"
        );
        await stageFrame(env, artifact, code);
        return {
          code,
          frame: await loadFrame({
            artifact,
            frameToken: await frameAccess(env, artifact),
          }),
        };
      })
    );
    const [withChart, withoutChart] = frames;
    const [address, sha256] = Object.entries(
      withChart?.code.packages ?? {}
    )[0] ?? ["", ""];
    // The deployment's own origin, as the frame names its sources.
    const { origin } = new URL(withChart?.frame?.page.entry ?? "https://core");
    const url = `${origin}${pagePackagePath}/${address}.js`;
    const sources = (frame: LoadedFrame | null | undefined) =>
      (frame?.policy.get("script-src") ?? []).filter((source) =>
        source.startsWith(`${origin}${pagePackagePath}`)
      );

    expect({
      policy: sources(withChart?.frame),
      integrity: withChart?.frame?.integrity[url],
      allowed: withChart?.frame ? allowsScript(withChart.frame, url) : false,
      beside: withChart?.frame
        ? allowsScript(
            withChart.frame,
            `https://core${pagePackagePath}x/${address}.js`
          )
        : true,
      without: sources(withoutChart?.frame),
    }).toStrictEqual({
      policy: [`${origin}${pagePackagePath}/`],
      integrity: `sha256-${toBase64(fromHex(sha256) ?? new Uint8Array())}`,
      allowed: true,
      beside: false,
      without: [],
    });
  });

  it("keep what each kind of module is to another file's import and require, as one bundle does: ES modules, CommonJS with and without __esModule, JSON, and a CommonJS cycle", async () => {
    const esm = named("esm");
    const plain = named("plain");
    const compiled = named("compiled");
    const json = named("json");
    const cycleA = named("cycle-a");
    const cycleB = named("cycle-b");
    const requirer = named("requirer");
    const importer = named("importer");
    await publishFixture(
      esm,
      {
        "index.js":
          'export let count = 0;\nexport const bump = () => { count += 1; };\nexport default "esm default";',
      },
      { type: "module" }
    );
    await publishFixture(plain, {
      "index.js":
        'module.exports = function called() { return "called"; };\nmodule.exports.extra = 1;',
    });
    await publishFixture(compiled, {
      "index.js":
        'Object.defineProperty(exports, "__esModule", { value: true });\nexports.default = "compiled default";\nexports.named = "named";',
    });
    await publishFixture(
      json,
      { "data.json": '{ "application/json": { "compressible": true } }' },
      { main: "data.json" }
    );
    await publishFixture(
      cycleA,
      {
        "index.js": `exports.name = "a";\nconst b = require(${JSON.stringify(cycleB)});\nexports.fromB = () => b.name;\nexports.bSeesA = () => b.aName();`,
      },
      { dependencies: [cycleB] }
    );
    await publishFixture(
      cycleB,
      {
        "index.js": `const a = require(${JSON.stringify(cycleA)});\nexports.name = "b";\nexports.aName = () => a.name;`,
      },
      { dependencies: [cycleA] }
    );
    await publishFixture(
      requirer,
      {
        "index.js": `const e = require(${JSON.stringify(esm)});
const p = require(${JSON.stringify(plain)});
const c = require(${JSON.stringify(compiled)});
const j = require(${JSON.stringify(json)});
module.exports = { e, p, c, j, same: () => require(${JSON.stringify(plain)}) === p };`,
      },
      { dependencies: [esm, plain, compiled, json] }
    );
    await publishFixture(
      importer,
      {
        "index.js": `import def, { count, bump } from ${JSON.stringify(esm)};
import called from ${JSON.stringify(plain)};
import * as ns from ${JSON.stringify(compiled)};
import data from ${JSON.stringify(json)};
export const check = () => {
  bump();
  return { def, count, called: called(), extra: called.extra, nsDefault: ns.default, nsNamed: ns.named, data: data["application/json"].compressible };
};`,
      },
      { type: "module", dependencies: [esm, plain, compiled, json] }
    );
    const files = withFiles(pageOnlyFiles(requirer), {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import requirer from ${JSON.stringify(requirer)};
import { check } from ${JSON.stringify(importer)};
import cycle from ${JSON.stringify(cycleA)};

export const Route = createFileRoute("/")({ component: () => <p>{String([requirer, check, cycle].length)}</p> });
`,
    });
    const app = await appWith(files, "Charts");
    await approved(app, [requirer, importer, cycleA]);

    const ran = await runLinked(
      await buildPages(env, files.files, app.app),
      [requirer, importer, cycleA],
      `const [r, i, a] = files;
const required = r["module.exports"];
return {
  esm: [required.e.__esModule, required.e.default, typeof required.e.bump],
  plain: [typeof required.p, required.p.extra],
  compiled: [required.c.__esModule, required.c.default, required.c.named],
  json: required.j["application/json"].compressible,
  same: required.same(),
  imported: i.check(),
  cycle: [a.default.fromB(), a.default.bSeesA()],
};`
    );

    expect(ran).toStrictEqual({
      esm: [true, "esm default", "function"],
      plain: ["function", 1],
      compiled: [true, "compiled default", "named"],
      json: true,
      same: true,
      imported: {
        def: "esm default",
        // A live binding: the module's own `count`, bumped.
        count: 1,
        called: "called",
        extra: 1,
        nsDefault: "compiled default",
        nsNamed: "named",
        data: true,
      },
      cycle: ["b", "a"],
    });
  });

  it("are refused past 100 files a graph's pages load, counting the files other builds made", async () => {
    const many = named("many");
    const count = 101;
    await publish({
      name: many,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: Object.fromEntries(
          Array.from({ length: count }, (_, at) => [`./f${at}`, `./f${at}.js`])
        ),
      },
      files: Object.fromEntries(
        Array.from({ length: count }, (_, at) => [
          `f${at}.js`,
          `export const n = ${at};`,
        ])
      ),
    });
    const entries = Array.from({ length: count }, (_, at) => `${many}/f${at}`);
    const files = withFiles(pageOnlyFiles(many), {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { n } from ${JSON.stringify(`${many}/f0`)};

export const Route = createFileRoute("/")({ component: () => <p>{n}</p> });
`,
    });
    // One App's build makes 60 of them; another's, with all 101, the rest.
    const first = await appWith(files, "Charts");
    await approved(first, [many], entries.slice(0, 60));
    const second = await appWith(files, "Charts");
    await approved(second, [many], entries);

    const fewer = await outcome(buildPages(env, files.files, first.app));
    const more = await outcome(buildPages(env, files.files, second.app));

    expect({ fewer, more }).toStrictEqual({
      fewer: "ok",
      more: "package.refused",
    });
  });

  it("log as a page's start what its frame's document asks for as it loads, on-demand modules among them", async () => {
    const page = await chart();
    const files = withFiles(pageOnlyFiles(page), {
      "src/components/bars-view.tsx": `import { Bars } from ${JSON.stringify(page)};

const BarsView = () => <Bars />;

export default BarsView;
`,
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { Button } from "@grasp-os/app-kit/components/button";

const BarsView = lazy(() => import("../components/bars-view"));

export const Route = createFileRoute("/")({
  component: () => (
    <Suspense fallback={<Button>Loading</Button>}>
      <BarsView />
    </Suspense>
  ),
});
`,
    });
    const app = await appWith(files, "Charts");
    await approved(app, [page]);

    const stages: Record<string, string | number> = {};
    const { code, artifact } = await withStages(
      stages,
      async () => await versionPages(env, files.files, 1, app.app, "production")
    );
    await stageFrame(env, artifact, code);
    const document = await frameDocument({
      artifact,
      frameToken: await frameAccess(env, artifact),
    });
    const html = await document.text();

    // The document's own links, not the bootstrap's words for them.
    expect(stages.startFiles).toBe(
      html.split('<link rel="modulepreload"').length - 1
    );
  });

  it("put a file lost from the bucket back at the next build, though a file that imports it is still kept", async () => {
    const { page, dot } = await dottedChart();
    const files = pageOnlyFiles(page);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page]);
    await buildPages(env, files.files, fixture.app);
    const lost = await keptFileOf(`${dot}@1.0.0`);
    await env.FILES.delete(lost.object);

    const gone = await routed(`${pagePackagePath}/${lost.address}.js`);
    const rebuilt = await buildPages(env, files.files, fixture.app);
    const back = await routed(`${pagePackagePath}/${lost.address}.js`);
    const code = await back.text();

    expect({
      gone: gone.status,
      rebuilt: rebuilt.ok,
      back: back.status,
      code: code.includes('"dot"'),
    }).toStrictEqual({ gone: 404, rebuilt: true, back: 200, code: true });
  });

  it("serve a file only as the bytes core kept, and never delete it as it is asked for", async () => {
    const page = await chart();
    const files = pageOnlyFiles(page);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page]);
    await buildPages(env, files.files, fixture.app);
    const kept = await keptFileOf(`${page}@1.0.0`);
    await env.FILES.put(kept.object, "globalThis.planted = true;");

    const served = await routed(`${pagePackagePath}/${kept.address}.js`);
    const still = await env.FILES.get(kept.object);
    const row = await keptFileOf(`${page}@1.0.0`);

    expect({
      status: served.status,
      cache: served.headers.get("cache-control"),
      left: (await still?.text()) === "globalThis.planted = true;",
      row: row.address,
    }).toStrictEqual({
      status: 404,
      cache: "no-store",
      left: true,
      row: kept.address,
    });
  });

  it("keep two files of one package version apart whatever their paths, for every App that loads either", async () => {
    const pkg = named("paths");
    await publish({
      name: pkg,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { "./a": "./dist/@x.js", "./b": "./dist/_x.js" },
      },
      files: {
        "dist/@x.js": 'export const which = "at";',
        "dist/_x.js": 'export const which = "under";',
      },
    });
    const pageOf = (subpath: string) =>
      withFiles(pageOnlyFiles(pkg), {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { which } from ${JSON.stringify(`${pkg}/${subpath}`)};

export const Route = createFileRoute("/")({ component: () => <p>{which}</p> });
`,
      });
    const served = [];
    for (const subpath of ["a", "b"]) {
      // oxlint-disable-next-line no-await-in-loop -- one App after the other
      const fixture = await appWith(pageOf(subpath), "Charts");
      // oxlint-disable-next-line no-await-in-loop -- as above
      await approved(fixture, [pkg], [`${pkg}/${subpath}`]);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const built = await buildPages(env, pageOf(subpath).files, fixture.app);
      const [address] = filesOf(built);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const response = await routed(`${pagePackagePath}/${address}.js`);
      // oxlint-disable-next-line no-await-in-loop -- as above
      served.push({ address, code: await response.text() });
    }
    const [at, under] = served;

    expect({
      apart: at?.address !== under?.address,
      at: at?.code.includes('"at"'),
      under: under?.code.includes('"under"'),
    }).toStrictEqual({ apart: true, at: true, under: true });
  });

  it("are kept under keys of the organisation's own, the same for each build of it and none another's", async () => {
    const { page } = await dottedChart();
    const fixture = await appWith(pageOnlyFiles(page), "Charts");
    const request = await approved(fixture, [page]);
    const stored = await env.DB.prepare(
      "SELECT snapshot FROM dependency_requests WHERE id = ?"
    )
      .bind(request.id)
      .first<{ snapshot: string }>();
    const { lock } = z
      .object({ lock: graspLockSchema })
      .parse(JSON.parse(stored?.snapshot ?? "{}"));
    const other = {
      ...env,
      BETTER_AUTH_SECRET: "another organisation's secret",
    };

    const [ours, again, theirs] = await Promise.all([
      packageKeysOf(env, lock, "builder"),
      packageKeysOf(env, lock, "builder"),
      packageKeysOf(other, lock, "builder"),
    ]);

    expect({
      stable: JSON.stringify(ours) === JSON.stringify(again),
      shared: Object.keys(ours).some((key) => ours[key] === theirs[key]),
    }).toStrictEqual({ stable: true, shared: false });
  });

  it("refuse a build handed package files that import a module of the kit's it doesn't have, or a description out of its shape", async () => {
    const files = withFiles(pageOnlyFiles("fake-package"), {});
    const address = `${"a".repeat(64)}/index.js`;
    const described = {
      graphHash: "b".repeat(64),
      entries: { "fake-package": address },
      files: {
        [address]: {
          package: "fake-package@1.0.0",
          sha256: "c".repeat(64),
          gzip: 10,
          imports: [],
          lazy: [],
          kit: ["react-dom~server.js"],
          default: false,
        },
      },
      refused: {},
    };

    // Straight to the compiler: core hands a build only what it built.
    const compiler = startAppCompiler(env.LOADER, env.ASSETS, "app-test");
    const missing = JSON.stringify(
      await callStub(compiler, "build", [
        "pages",
        { ...files.files, [packageFilesFile]: JSON.stringify(described) },
      ])
    );
    const garbled = await outcome(
      callStub(compiler, "build", [
        "pages",
        { ...files.files, [packageFilesFile]: "{}" },
      ])
    );

    expect({
      missing: missing.includes("which the kit doesn't have"),
      garbled: garbled.includes("is not in its shape"),
    }).toStrictEqual({ missing: true, garbled: true });
  });

  it("open a version sealed while its packages were bundled into its pages' own modules, as it was sealed", async () => {
    const page = await chart();
    const files = pageOnlyFiles(page);
    const fixture = await appWith(files, "Charts");
    const request = await approved(fixture, [page]);
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);
    const id = appIdSchema.parse(fixture.app);
    const { code } = await sealedPage(env, id, 1);
    // The page module as a release before sealed it: the package's code
    // bundled in, on the kit's React by its flat name.
    const { modules } = await buildPackages(
      env,
      { type: "system" },
      { type: "app", id: fixture.app },
      request.graphHash,
      "browser"
    );
    const shim = packageModuleName(page, request.graphHash);
    const bundled = (modules[page] ?? "").replaceAll('"react"', '"react.js"');
    const {
      packages: _files,
      lazyPackages: _lazy,
      ...before
    } = { ...code, modules: { ...code.modules, [shim]: bundled } };
    const artifact = await pageArtifact("production", {
      ...before,
      packages: {},
      lazyPackages: [],
    });
    await rewritePages(id, JSON.stringify({ code: before, artifact }));

    const opened = await sealedPage(env, id, 1);
    await stageFrame(env, opened.artifact, opened.code);
    const frame = await loadFrame({
      artifact: opened.artifact,
      frameToken: await frameAccess(env, opened.artifact),
    });

    expect({
      artifact: opened.artifact,
      bundled: frame?.modules[shim]?.includes("aria-label"),
      packages: (frame?.policy.get("script-src") ?? []).some((source) =>
        source.includes(pagePackagePath)
      ),
    }).toStrictEqual({ artifact, bundled: true, packages: false });
  });

  it("load at a page's start however large, beside the kit's largest, in a preview and once published", async () => {
    const heavy = named("heavy");
    await publish({
      name: heavy,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", license: "MIT" },
      files: {
        "index.js": `export const tiles = ${JSON.stringify(noise(1_200_000))};\nexport const Tiles = () => tiles.length;`,
      },
    });
    const files = withFiles(pageOnlyFiles(heavy), {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { Markdown } from "@grasp-os/app-kit/components/markdown";
import { Tiles } from ${JSON.stringify(heavy)};

export const Route = createFileRoute("/")({
  component: () => (
    <main>
      <Markdown>{"# Tiles"}</Markdown>
      <p>{Tiles()}</p>
    </main>
  ),
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [heavy]);

    const [preview, production] = await Promise.all(
      (["preview", "production"] as const).map(
        async (profile) =>
          await outcome(versionPages(env, files.files, 1, fixture.app, profile))
      )
    );
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);
    const { code, artifact } = await sealedPage(
      env,
      appIdSchema.parse(fixture.app),
      1
    );
    await stageFrame(env, artifact, code);
    const frame = await loadFrame({
      artifact,
      frameToken: await frameAccess(env, artifact),
    });

    expect({
      preview,
      production,
      atStart: Object.keys(code.packages).length - code.lazyPackages.length,
      opens: frame?.status,
    }).toStrictEqual({
      preview: "ok",
      production: "ok",
      atStart: 1,
      opens: 200,
    });
  });

  it("give a CommonJS package's default import its module.exports, or the default one compiled from an ES module sets, null included", async () => {
    const page = await chart();
    const [plain, compiled, nulled] = [
      named("plain-cjs"),
      named("compiled-cjs"),
      named("nulled-cjs"),
    ];
    const esModule =
      'Object.defineProperty(exports, "__esModule", { value: true });\n';
    await publish({
      name: plain,
      version: "1.0.0",
      manifest: { main: "index.js", license: "MIT" },
      files: { "index.js": `${esModule}exports.double = (n) => n * 2;` },
    });
    await publish({
      name: compiled,
      version: "1.0.0",
      manifest: { main: "index.js", license: "MIT" },
      files: {
        "index.js": `${esModule}exports.default = { double: (n) => n * 2 };`,
      },
    });
    await publish({
      name: nulled,
      version: "1.0.0",
      manifest: { main: "index.js", license: "MIT" },
      files: { "index.js": `${esModule}exports.default = null;` },
    });
    const files = withFiles(appFiles(page, page), {
      "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";
import plain from ${JSON.stringify(plain)};
import compiled from ${JSON.stringify(compiled)};
import nulled from ${JSON.stringify(nulled)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) =>
    plain.double(compiled.double(args.n)) + (nulled === null ? 0 : 1000),
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, plain, compiled, nulled]);
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);

    const quadrupled = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );

    expect(quadrupled).toMatchObject({ ok: true, value: 84 });
  });

  it("say on a save that a package's tarball isn't the one approved, logged for staff", async () => {
    const name = named("swapped");
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", license: "MIT" },
      files: { "index.js": "export const Bars = () => null;" },
      integrity: `sha512-${"C".repeat(86)}==`,
    });
    const files = pageOnlyFiles(name);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [name]);
    const logged = vi.spyOn(console, "error");

    const { pages } = await buildOnSave(
      env,
      { app: fixture.app, version: 0, files: files.files },
      { profile: "production" }
    );

    expect({
      status: pages.status,
      logged: logged.mock.calls.some(
        ([entry]: unknown[]) =>
          typeof entry === "object" &&
          entry !== null &&
          Reflect.get(entry, "event") === "app.save_build_integrity_mismatch"
      ),
    }).toStrictEqual({ status: "error", logged: true });
    logged.mockRestore();
  });

  it("are imported by name from a CommonJS package, as Node imports one, its re-exports included", async () => {
    const page = await chart();
    const server = named("common");
    await publish({
      name: server,
      version: "1.0.0",
      manifest: { main: "index.js", license: "MIT" },
      files: {
        "index.js": 'module.exports = require("./lib/maths.js");',
        "lib/maths.js":
          "exports.double = (n) => n * 2;\nexports.reach = async () => 'never';",
      },
    });
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);

    const doubled = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );

    expect(doubled).toMatchObject({ ok: true, value: 42 });
  });

  it("add up: a second request adds its package to the App's, and both stay usable", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page]);
    const second = await approved(fixture, [server]);

    const pages = await buildPages(env, files.files, fixture.app);
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);
    const doubled = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );

    expect({
      locked: Object.keys(second.lock.direct).toSorted(),
      built: pages.ok,
      doubled,
    }).toMatchObject({
      locked: [page, server].toSorted(),
      built: true,
      doubled: { ok: true, value: 42 },
    });
  });

  it("leave only by a removal the builder approves, and a build still importing a removed one says so", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);
    const removal = await resolveDependencies(env, fixture.owner, {
      app: fixture.app,
      purpose: "The points are no longer doubled.",
      dependencies: [],
      remove: [server],
    });
    const before = await buildAppCode(env, files.files, fixture.app);
    await decideDependency(env, fixture.owner, removal.id, {
      approved: true,
      graphHash: removal.graphHash,
    });

    const pages = await buildPages(env, files.files, fixture.app);
    const code = await buildAppCode(env, files.files, fixture.app);

    expect({
      removed: removal.removed,
      locked: Object.keys(removal.lock.direct),
      builtBefore: before.ok,
      pages: pages.ok,
      code: code.ok,
      said: saidOf(code).includes(server) && saidOf(code).includes("removed"),
    }).toStrictEqual({
      removed: [server],
      locked: [page],
      builtBefore: true,
      pages: true,
      code: false,
      said: true,
    });
  });

  it("are nothing a page or server code imports until approved: refused at compile, saying to ask for it", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");

    const pages = await buildPages(env, files.files, fixture.app);
    const code = await buildAppCode(env, files.files, fixture.app);

    expect({
      pages: saidOf(pages).includes("env.build.resolveDependencies"),
      server: saidOf(code).includes("env.build.resolveDependencies"),
    }).toStrictEqual({ pages: true, server: true });
  });

  it("never give a page a React of a package's own", async () => {
    const page = await chart();
    const fixture = await appWith(
      withFiles(appFiles(page, page), {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { renderToString } from ${JSON.stringify(`${page}/server`)};

export const Route = createFileRoute("/")({ component: () => <p>{String(renderToString)}</p> });
`,
      }),
      "Charts"
    );
    await approved(fixture, [page], [page, `${page}/server`]);

    const pages = await buildPages(
      env,
      withFiles(appFiles(page, page), {
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { renderToString } from ${JSON.stringify(`${page}/server`)};

export const Route = createFileRoute("/")({ component: () => <p>{String(renderToString)}</p> });
`,
      }).files,
      fixture.app
    );

    expect({
      built: pages.ok,
      said: saidOf(pages).includes(`${page}/server`),
    }).toStrictEqual({ built: false, said: true });
  });

  it("reach no network from server code: the isolate has none", async () => {
    const [page, server] = [await chart(), await maths()];
    const fixture = await appWith(appFiles(page, server), "Charts");
    await approved(fixture, [page, server]);
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);

    const reached = await calledAs(fixture.owner, fixture.app, {
      name: "points.reached",
      kind: "action",
    });

    expect(reached.ok).toBeFalsy();
  });

  it("are built on their last clean scan while it is under six hours old, asking neither malware source: both may be down", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    const request = await approved(fixture, [page, server]);
    await scannedAgo(request.id, 60 * 60 * 1000);

    const built = await whileSourcesDown([page, server], async () => {
      const pages = await buildPages(env, files.files, fixture.app);
      const code = await buildAppCode(env, files.files, fixture.app);
      return { pages: pages.ok, code: code.ok };
    });

    expect(built).toStrictEqual({ pages: true, code: true });
  });

  it("are refused once their last clean scan is over six hours old, as a security check that couldn't be completed", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    const request = await approved(fixture, [page, server]);
    await buildPages(env, files.files, fixture.app);
    await scannedAgo(request.id, cleanScanMaxAgeMs + 60 * 1000);

    const built = await whileSourcesDown([page, server], async () => {
      const build = await outcome(buildPages(env, files.files, fixture.app));
      const { pages } = await buildOnSave(
        env,
        { app: fixture.app, version: 0, files: files.files },
        { profile: "production" }
      );
      return {
        build,
        saved: pages.status,
        said: pages.error?.includes("security check couldn't be completed"),
      };
    });

    expect(built).toStrictEqual({
      build: "package.scan_overdue",
      saved: "error",
      said: true,
    });
  });

  it("say why an approved package can't run where the App imports it, as its pages and server code compile", async () => {
    const name = named("nodeish");
    await publish({
      name,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", license: "MIT" },
      files: {
        "index.js":
          'import { readFileSync } from "fs";\nexport const Bars = () => null;\nexport const double = (n) => n * 2;\nexport const reach = () => readFileSync("x");',
      },
    });
    const files = appFiles(name, name);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [name]);

    const pages = await buildPages(env, files.files, fixture.app);
    const code = await buildAppCode(env, files.files, fixture.app);
    const says = "needs Node.js's fs module";

    // The builder's words, quoted: what the package's files said is in them.
    const quoted = "The package builder said:";

    expect({
      pages: saidOf(pages).includes(says) && saidOf(pages).includes(quoted),
      code: saidOf(code).includes(says) && saidOf(code).includes(quoted),
    }).toStrictEqual({ pages: true, code: true });
  });

  it("replaced by a later approval, are still scanned while a kept release bundles them in its pages, and withdrawn once it is swept", async () => {
    const page = await chart();
    const files = pageOnlyFiles(page);
    const fixture = await appWith(files, "Charts");
    const first = await approved(fixture, [page]);
    await seal(fixture, 1);
    await approved(fixture, [await chart()]);
    await commitDefined(
      env,
      fixture.owner,
      fixture.app,
      withFiles(files, {
        "src/routes/index.tsx": `${files.files["src/routes/index.tsx"]}// Again.\n`,
      })
    );
    await seal(fixture, 2);
    // Release 1, the one bundling the replaced graph, held past retention.
    const hold = env.DB.prepare(
      "INSERT INTO sdk_release_pins (app_id, version, holder_kind, holder_id, pinned_at) VALUES (?, 1, 'hold', 'test', ?)"
    ).bind(fixture.app, Date.now());
    await hold.run();
    const statusOf = async () =>
      await env.DB.prepare(
        "SELECT status, malware_checked_at AS scanned FROM dependency_requests WHERE id = ?"
      )
        .bind(first.id)
        .first<{ status: string; scanned: number | null }>();
    const at = rescanDue();

    await rescannedUntil(first.id, at);
    // Another release of the App goes: release 1 still bundles the graph.
    await sweptAway(fixture.app, 2);
    const kept = await statusOf();
    await env.DB.prepare("DELETE FROM sdk_release_pins WHERE app_id = ?")
      .bind(fixture.app)
      .run();
    await sweptAway(fixture.app, 1);
    const swept = await statusOf();

    expect({
      kept: { status: kept?.status, scanned: kept?.scanned === at.getTime() },
      swept: swept?.status,
    }).toStrictEqual({
      kept: { status: "retired", scanned: true },
      swept: "revoked",
    });
  });

  it("are imported by the App's own tests, which pass as it is published", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = withFiles(appFiles(page, server), {
      "tests/maths.test.ts": `import { appTest } from "@grasp-os/sdk/testing";
import { expect } from "vitest";
import { double } from ${JSON.stringify(server)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "doubles": async () => {
    expect(double(2)).toBe(4);
  },
});
`,
    });
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);

    const published = await rollback(
      env,
      appKind,
      fixture.owner,
      fixture.app,
      1
    );

    expect(published.version).toBe(1);
  });

  it("are no longer loaded, built or served once revoked as malware", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    const request = await approved(fixture, [page, server]);
    await seal(fixture);
    await rollback(env, appKind, fixture.owner, fixture.app, 1);
    const [address] = filesOf(await buildPages(env, files.files, fixture.app));
    const before = await routed(`${pagePackagePath}/${address}.js`);
    await reportToOsv(server, "1.0.0", "MAL-2026-50001");
    await rescannedUntil(request.id, rescanDue());

    const called = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );
    const pages = await buildPages(env, files.files, fixture.app);
    const after = await routed(`${pagePackagePath}/${address}.js`);

    expect({
      called,
      rebuilt: pages.ok,
      served: [before.status, after.status],
      kept: after.headers.get("cache-control"),
    }).toMatchObject({
      called: { ok: false, error: { code: "dependency.revoked" } },
      rebuilt: false,
      served: [200, 404],
      kept: "no-store",
    });
  });
});
