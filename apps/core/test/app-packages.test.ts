import { kitModuleName } from "@grasp-os/compiler";
import type { PageBuild } from "@grasp-os/compiler";
import { fromHex, toBase64 } from "@grasp-os/shared/encoding";
import { pagePackagePath } from "@grasp-os/shared/pages";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { appKind } from "../src/apps.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { cleanScanMaxAgeMs } from "../src/packages/rescan.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { frameAccess, stageFrame } from "../src/page-frame.ts";
import { buildAppCode, buildPages, versionPages } from "../src/pages.ts";
import { rollback } from "../src/publish.ts";
import { buildOnSave } from "../src/save-builds.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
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
import { allowsScript, loadFrame, routed } from "./page-frames.ts";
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

  it("are refused at a page's start past what a page starts with, naming the package, and load on demand once lazy", async () => {
    const heavy = named("heavy");
    await publish({
      name: heavy,
      version: "1.0.0",
      manifest: { type: "module", main: "index.js", license: "MIT" },
      files: {
        "index.js": `export const tiles = ${JSON.stringify(noise(1_200_000))};\nexport const Tiles = () => tiles.length;`,
      },
    });
    const atStart = withFiles(pageOnlyFiles(heavy), {});
    const onDemand = withFiles(pageOnlyFiles(heavy), {
      "src/components/tiles-view.tsx": `import { Tiles } from ${JSON.stringify(heavy)};

export default function TilesView() {
  return <p>{Tiles()}</p>;
}
`,
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense } from "react";

const TilesView = lazy(() => import("../components/tiles-view"));

export const Route = createFileRoute("/")({
  component: () => (
    <Suspense fallback={<p>Loading</p>}>
      <TilesView />
    </Suspense>
  ),
});
`,
    });
    const fixture = await appWith(atStart, "Charts");
    await approved(fixture, [heavy]);

    const refusal = await versionPages(
      env,
      atStart.files,
      1,
      fixture.app,
      "production"
    ).then(
      () => {},
      (error: unknown) => error
    );
    const failed =
      typeof refusal === "object" && refusal !== null ? refusal : {};
    const said = JSON.stringify("details" in failed ? failed.details : null);
    const lazily = await versionPages(
      env,
      onDemand.files,
      1,
      fixture.app,
      "production"
    );

    expect({
      refused: "code" in failed ? failed.code : undefined,
      named: said.includes(`${heavy}@1.0.0`),
      howTo: said.includes("lazy(() => import("),
      lazy: lazily.code.lazyPackages.length,
      loads: Object.keys(lazily.code.packages).length,
    }).toStrictEqual({
      refused: "page.build_failed",
      named: true,
      howTo: true,
      lazy: 1,
      loads: 1,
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
