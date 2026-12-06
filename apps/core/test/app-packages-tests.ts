import {
  buildFiles,
  kitModuleName,
  packageModuleName,
  packageModulePrefix,
} from "@grasp-os/compiler";
import type { Diagnostic } from "@grasp-os/compiler";
import { serverFunctionsIn } from "@grasp-os/runtime/definition";
import { generateModules } from "@grasp-os/runtime/host";
import { appIdSchema } from "@grasp-os/shared/ids";
import { packageErrors, packageLimits } from "@grasp-os/shared/packages";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import { draftOf, saveDraft } from "../src/app-drafted.ts";
import { callAppFunction } from "../src/app-functions.ts";
import { GateStore } from "../src/app-gate.ts";
import { cacheKeyOf } from "../src/build-cache.ts";
import { inspectDraft } from "../src/draft-references.ts";
import { callDraftOn } from "../src/draft-runs.ts";
import { appPreview, inJurisdiction } from "../src/durable-objects.ts";
import { preparePackageTypes } from "../src/packages/build.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { cleanScanMaxAgeMs } from "../src/packages/rescan.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import {
  buildAppCode,
  buildPages,
  checkAppCode,
  compiledPreview,
} from "../src/pages.ts";
import { savedBuild } from "../src/save-builds.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { commitDefined } from "./apps.ts";
import { countingRequests } from "./database-requests.ts";
import { agentWriting } from "./draft-writers.ts";
import { makeLive } from "./live-version.ts";
import {
  manifestEntry,
  named,
  npmAdvisoriesAnswer,
  plain as plainOf,
  osvAnswers,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import { partedTests } from "./parted-tests.ts";
import type { PartedTests } from "./parted-tests.ts";
import { appWith, calledAs, failure, seal, sweptAway } from "./sealed-apps.ts";
import type { Fixture } from "./sealed-apps.ts";
import { auditedDuring, outcome } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// An App's approved npm packages, from GRA-1636's threat model: imported
// in its pages and its server code as any package is, each bundled into
// the build's own modules, so a page's are served from the build's own
// directory under the frame's policy, and a server's load in its isolate,
// which has no network. Only the App's approved lock is importable; a
// page's React is the kit's, never a package's; and a graph revoked as
// malware is no longer built, loaded or served.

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

/**
 * A package of dates as date-fns is made: an ES module of many functions,
 * each in its own file, its entry re-exporting them all, a subpath for
 * one, and a polyfill one of them loads, the one file it says has side
 * effects.
 */
const dates = async (): Promise<string> => {
  const name = named("dates");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      license: "MIT",
      exports: { ".": "./index.js", "./add": "./add.js" },
      sideEffects: ["./polyfill.js"],
    },
    files: {
      "index.js":
        'export * from "./format.js";\nexport * from "./add.js";\nexport { sub } from "./sub.js";',
      "polyfill.js": 'globalThis.datesPolyfill = "polyfill kept";',
      "format.js":
        'import "./polyfill.js";\nexport const format = (d) => "formatted " + d;',
      "add.js": 'export const add = (n) => "added " + n;',
      "sub.js": 'export const sub = (n) => "subtracted " + n;',
    },
  });
  return name;
};

/**
 * A CommonJS package whose names are made as it runs, as lodash makes its
 * own: no lexer reads them off its source. It is a function, `double` and
 * `triple` among its properties.
 */
const common = async (): Promise<string> => {
  const name = named("common");
  await publish({
    name,
    version: "1.0.0",
    manifest: { main: "index.js", license: "MIT" },
    files: {
      "index.js": 'module.exports = require("./lib/maths.js");',
      "lib/maths.js": `var maths = function (n) { return n; };
["double", "triple"].forEach(function (name, at) {
  maths[name] = function (n) { return n * (at + 2); };
});
module.exports = maths;`,
    },
  });
  return name;
};

/**
 * A package of icons as lucide-react is made: free of side effects, its
 * entry a barrel naming every icon's own module, with code of its own.
 */
const icons = async (): Promise<string> => {
  const name = named("icons");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      main: "index.js",
      license: "MIT",
      sideEffects: false,
    },
    files: {
      "index.js":
        'globalThis.iconsBarrel = "barrel ran";\nexport { default as Inbox, default as InboxIcon } from "./icons/inbox.js";\nexport { default as Plus } from "./icons/plus.js";',
      "icons/inbox.js": 'export default () => "inbox drawn";',
      "icons/plus.js": 'export default () => "plus drawn";',
    },
  });
  return name;
};

/** An entry re-exporting the first `count` of its package's modules, `m0.js` on. */
const barrel = (count: number): string =>
  Array.from({ length: count }, (_, at) => `export * from "./m${at}.js";`).join(
    "\n"
  );

/** A package's modules `m0.js` to `m<count - 1>.js`, each the code `code` gives. */
const numbered = (
  count: number,
  code: (at: number) => string
): Record<string, string> =>
  Object.fromEntries(
    Array.from({ length: count }, (_, at) => [`m${at}.js`, code(at)])
  );

/**
 * Two packages on one package that keeps state, as ag-grid-react and
 * ag-grid-community keep their modules in ag-grid's `ModuleRegistry`:
 * `grid` registers a name, `gridReact` says whether it is registered. The
 * store lists each copy of it that loads (`storeCopies`).
 */
const sharingPackages = async (): Promise<{
  store: string;
  grid: string;
  gridReact: string;
}> => {
  const [store, grid, gridReact] = [
    named("store"),
    named("grid"),
    named("grid-react"),
  ];
  await publish({
    name: store,
    version: "1.0.0",
    manifest: { type: "module", main: "index.js", license: "MIT" },
    files: {
      "index.js":
        'globalThis.storeCopies = [...(globalThis.storeCopies ?? []), "a copy of the store"];\nexport const registered = new Set();',
    },
  });
  for (const [name, code] of [
    [
      grid,
      `import { registered } from ${JSON.stringify(store)};
export const register = (name) => registered.add(name).size;`,
    ],
    [
      gridReact,
      `import { registered } from ${JSON.stringify(store)};
export const isRegistered = (name) => registered.has(name);`,
    ],
  ] as const) {
    // oxlint-disable-next-line no-await-in-loop -- one package after another
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        main: "index.js",
        license: "MIT",
        dependencies: { [store]: "^1.0.0" },
      },
      files: { "index.js": code },
    });
  }
  return { store, grid, gridReact };
};

/** How many times `text` is in the approved packages' modules of a pages build. */
const copiesIn = (
  built: Awaited<ReturnType<typeof buildPages>>,
  text: string
): number =>
  built.ok && "modules" in built
    ? Object.entries(built.modules)
        .filter(([name]) => name.startsWith(packageModulePrefix))
        .reduce((copies, [, code]) => copies + code.split(text).length - 1, 0)
    : 0;

/** The approved packages' modules a pages build loads for its pages. */
const packagesLoaded = (
  built: Awaited<ReturnType<typeof buildPages>>
): string[] =>
  built.ok && "closure" in built
    ? built.closure.modules.filter((name) =>
        name.startsWith(packageModulePrefix)
      )
    : [];

/** The module a pages build holds for approved `entry` of graph `graphHash`. */
const packageModuleOf = (
  built: Awaited<ReturnType<typeof buildPages>>,
  entry: string,
  graphHash: string
): string | undefined =>
  built.ok && "modules" in built
    ? built.modules[packageModuleName(entry, graphHash)]
    : undefined;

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

/** An App whose only page is `page`, and whose server code imports no package. */
const withPage = (page: string): TestApp =>
  withFiles(pageOnlyFiles("unused"), { "src/routes/index.tsx": page });

/** A page of a route showing `shown`, which `taken` defines. */
const showing = (
  taken: string
): string => `import { createFileRoute } from "@tanstack/react-router";
${taken}

export const Route = createFileRoute("/")({ component: () => <p>{String(shown)}</p> });
`;

/** Which of the texts the dates' and icons' modules hold `code` holds. */
const textsIn = (code: string | undefined): string[] =>
  [
    "formatted",
    "polyfill kept",
    "added",
    "subtracted",
    "inbox drawn",
    "plus drawn",
    "barrel ran",
  ].filter((text) => code?.includes(text) === true);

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

/**
 * `packages` approved for App `fixture` (`approved`), and their types made
 * ready for its checks, as they are in the background once approved.
 */
const withTypes = async (fixture: Fixture, packages: string[]) => {
  const request = await approved(fixture, packages);
  await preparePackageTypes(env, fixture.app, request.graphHash);
  return request;
};

/**
 * What the owner's call of `points.doubled` on the App's preview answers
 * once the build it waits for is done: a call while the draft builds
 * again is answered as still being prepared (`page.build_slow`), and
 * waits here for that build (`AppPreview.prepare`, which joins the one
 * under way) before it is made again.
 */
const previewed = async ({ owner, app }: Fixture): Promise<unknown> => {
  const call = JSON.stringify({
    reference: { name: "points.doubled", kind: "query" },
    args: { n: 21 },
  });
  for (let tries = 1; ; tries += 1) {
    // oxlint-disable-next-line no-await-in-loop -- again only once the build it waited for is done
    const { result } = await callDraftOn(env, owner, app, call, {
      deadline: Date.now() + 60_000,
      origin: "page",
    });
    const error: unknown =
      typeof result === "object" && result !== null
        ? Reflect.get(result, "error")
        : undefined;
    const slow =
      typeof error === "object" &&
      error !== null &&
      Reflect.get(error, "code") === "page.build_slow";
    if (!slow || tries === 3) {
      return result;
    }
    // oxlint-disable-next-line no-await-in-loop -- as above
    await appPreview(env, app).prepare();
  }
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

/** An App whose page takes `entry` whole. */
const takenWhole = (entry: string): TestApp =>
  withPage(
    showing(`import * as all from ${JSON.stringify(entry)};

const shown = Object.keys(all).length;`)
  );

/** An App whose page takes `taken` of `entry` by name. */
const taking = (entry: string, taken: string): TestApp =>
  withPage(
    showing(`import { ${taken} } from ${JSON.stringify(entry)};

const shown = ${taken};`)
  );

/** What a build said, each as `line: message`. */
const saidAt = (built: { ok: boolean } & object): string[] =>
  "diagnostics" in built && Array.isArray(built.diagnostics)
    ? built.diagnostics.map(
        ({ line, message }: Diagnostic) => `${line ?? 0}: ${message}`
      )
    : [];

/** Mistakes the type check finds: a kit component's, the SDK's, the language's. */
const typeMistakes: Record<string, string> = {
  "src/components/m-prop.tsx":
    'import { Button } from "@grasp-os/app-kit/components/button";\n\nexport const Wrong = () => <Button nope={1}>x</Button>;\n',
  "src/components/m-query.tsx":
    'import { useQuery } from "@grasp-os/sdk/react";\n\nimport { api } from "@server/_generated/api";\n\nexport const useWrong = () => useQuery(api.points.doubled, { n: "x" });\n',
  "src/components/m-assign.tsx": 'export const wrong: number = "x";\n',
  "server/mistakes.ts":
    'import { v } from "@grasp-os/sdk";\nimport { query } from "@server/_generated/server";\n\nexport const wrong = query({ args: {}, returns: v.string(), handler: () => 1 });\n',
};

/** A build's type errors (`TS<code>`), as `file:line:column rule`, sorted. */
const typeErrors = (built: {
  ok: boolean;
  diagnostics?: Diagnostic[];
}): string[] =>
  (built.diagnostics ?? [])
    .filter(({ rule }) => rule.startsWith("TS"))
    .map(
      ({ file, line, column, rule }) =>
        `${file ?? "(App)"}:${line ?? 0}:${column ?? 0} ${rule}`
    )
    .toSorted();

/** The type errors of `fixture`'s pages and server code, as `file:line:column rule`, sorted. */
const typeErrorsOf = async (
  { app }: Fixture,
  files: Readonly<Record<string, string>>
): Promise<{ pages: string[]; server: string[] }> => {
  const inspected = await inspectDraft(env, app, files);
  if (!("manifest" in inspected)) {
    throw inspected.failed;
  }
  const sealed = {
    ...files,
    ...(await generateModules(inspected.manifest, serverFunctionsIn(files))),
  };
  return {
    pages: typeErrors(await buildPages(env, files, app)),
    server: typeErrors(await checkAppCode(env, sealed, app)),
  };
};

/** `files`' pages as a draft's gate reports their build (save-builds.ts `savedBuild`). */
const pagesSaved = async (app: string, files: Record<string, string>) =>
  await savedBuild(
    "pages",
    { app: appIdSchema.parse(app), version: 0, files },
    buildFiles,
    async () => await buildPages(env, files, app)
  );

/** A package that ships its types: its `double` takes a number. */
const typed = async (): Promise<string> => {
  const name = named("typed");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      main: "index.js",
      types: "index.d.ts",
      license: "MIT",
    },
    files: {
      "index.js": "export const double = (n) => n * 2;",
      "index.d.ts": "export declare const double: (n: number) => number;\n",
    },
  });
  return name;
};

/** A package that ships no types, with DefinitelyTyped's published for it: its `triple` takes a number. */
const definitelyTyped = async (): Promise<string> => {
  const name = named("untyped");
  await publish({
    name,
    version: "1.0.0",
    manifest: { type: "module", main: "index.js", license: "MIT" },
    files: { "index.js": "export const triple = (n) => n * 3;" },
  });
  await publish({
    name: `@types/${name}`,
    version: "1.0.0",
    manifest: { types: "index.d.ts", license: "MIT" },
    files: {
      "index.d.ts": "export declare const triple: (n: number) => number;\n",
    },
  });
  return name;
};

/**
 * A package whose types take a check past its memory ceiling once read:
 * eight maps, each from 90,000 keys of its own to themselves, about 17 MiB
 * of the checker's memory each (page-sandbox.test.ts has them as App
 * code), and a value of each.
 */
const heavyTypes = async (): Promise<string> => {
  const name = named("heavy");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      main: "index.js",
      types: "index.d.ts",
      license: "MIT",
    },
    files: {
      "index.js": Array.from(
        { length: 8 },
        (_, at) => `export const keys${at} = { k${at}_00001: "k${at}_00001" };`
      ).join("\n"),
      "index.d.ts": `type Digit = "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9";
${Array.from(
  { length: 8 },
  (
    _,
    at
  ) => `export type Key${at} = \`k${at}_\${Digit}\${Digit}\${Digit}\${Digit}\${Exclude<Digit, "0">}\`;
export type Keys${at} = { [K in Key${at}]: K };
export declare const keys${at}: Keys${at};`
).join("\n")}
`,
    },
  });
  return name;
};

/** A build's diagnostics, each as `file:line:column rule`, a warning's message after it. */
const checkedAs = (built: { ok: boolean; diagnostics?: Diagnostic[] }) =>
  (built.diagnostics ?? []).map(
    ({ file, line, column, rule, severity, message }) =>
      `${file ?? "(App)"}:${line ?? 0}:${column ?? 0} ${rule}${severity === "warning" ? ` ${message}` : ""}`
  );

/** `files`' pages built for App `app`'s preview as its gate builds them, type-checked. */
const previewChecked = async (app: string, files: Record<string, string>) =>
  await runInDurableObject(
    appPreview(env, appIdSchema.parse(app)),
    async (_object, state) => {
      const store = new GateStore(state);
      const compiled = await compiledPreview(
        env,
        app,
        files,
        store.previewRecords("module"),
        store.previewRecords("check")
      );
      return await compiled.check();
    }
  );

/** The run's tests, written once, its parts' files each running part of them (parted-tests.ts). */
export const appPackagesTests: PartedTests = ({ describe, it }) => {
  describe("an App's approved packages", () => {
    it("are imported in its pages and server code, a page's from the build's own modules on the kit's React, a server's running in its isolate", async () => {
      const [page, server] = [await chart(), await maths()];
      const files = appFiles(page, server);
      const fixture = await appWith(files, "Charts");
      const request = await approved(fixture, [page, server]);

      const pages = await buildPages(env, files.files, fixture.app);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);
      const doubled = await calledAs(
        fixture.owner,
        fixture.app,
        { name: "points.doubled", kind: "query" },
        { n: 21 }
      );
      const module =
        pages.ok && "modules" in pages
          ? Object.entries(pages.modules).find(([name]) =>
              name.startsWith(
                packageModuleName(page, request.graphHash).slice(0, -3)
              )
            )
          : undefined;

      expect({
        built: pages.ok,
        // On the kit's React module, by name: never a copy of React.
        onKitReact: module?.[1].includes(kitModuleName("react")),
        doubled,
      }).toMatchObject({
        built: true,
        onKitReact: true,
        doubled: { ok: true, value: 42 },
      });
    });

    it("leave the type check of the App's own code as it is: the same mistakes give the same errors with packages and without", async () => {
      // Neither package ships types: each entry is typed loosely, which
      // checks nothing less of the App's own code.
      const [page, server] = [await chart(), await maths()];
      const withPackages = withFiles(appFiles(page, server), typeMistakes);
      const packaged = await appWith(withPackages, "Charts");
      await approved(packaged, [page, server]);
      const withoutPackages = withFiles(withPackages, {
        "src/routes/index.tsx":
          'import { createFileRoute } from "@tanstack/react-router";\n\nexport const Route = createFileRoute("/")({ component: () => <p>Points</p> });\n',
        "server/points.ts":
          'import { v } from "@grasp-os/sdk";\nimport { query } from "@server/_generated/server";\n\nexport const doubled = query({\n  args: { n: v.number() },\n  returns: v.number(),\n  handler: async (_ctx, args) => args.n * 2,\n});\n',
      });
      const plain = await appWith(withoutPackages, "Charts");
      const errors = {
        pages: [
          "src/components/m-assign.tsx:1:14 TS2322",
          "src/components/m-prop.tsx:3:36 TS2322",
          "src/components/m-query.tsx:5:62 TS2322",
        ],
        server: ["server/mistakes.ts:4:76 TS2322"],
      };

      expect({
        withPackages: await typeErrorsOf(packaged, withPackages.files),
        withoutPackages: await typeErrorsOf(plain, withoutPackages.files),
      }).toStrictEqual({ withPackages: errors, withoutPackages: errors });
    });

    it("type-check the App's code against their own types, or DefinitelyTyped's: a wrong use is an error, a right one none, and one with neither is typed loosely with a warning", async () => {
      const [own, published, untyped] = [
        await typed(),
        await definitelyTyped(),
        await maths(),
      ];
      const files = withPage(
        showing(`import { double } from ${JSON.stringify(own)};
import { triple } from ${JSON.stringify(published)};
import { double as twice } from ${JSON.stringify(untyped)};

const right = [double(1), triple(2), twice("3")];
const wrong = [double("1"), triple("2")];
const shown = [...right, ...wrong].length;`)
      );
      const fixture = await appWith(files, "Charts");
      await withTypes(fixture, [own, published, untyped]);

      expect(
        checkedAs(await buildPages(env, files.files, fixture.app))
      ).toStrictEqual([
        "src/routes/index.tsx:7:23 TS2345",
        "src/routes/index.tsx:7:36 TS2345",
        `src/routes/index.tsx:4:33 package-types ${untyped} has no types among the App's approved packages, so what this file uses from it isn't type-checked.`,
      ]);
    });

    it("check a build against the types of the graph it bundled, never another approved while it compiles", async () => {
      const name = named("retyped");
      /** Version `number` of the package, whose `double` takes `takes`. */
      const version = async (number: string, takes: string) =>
        await publish({
          name,
          version: number,
          manifest: {
            type: "module",
            main: "index.js",
            types: "index.d.ts",
            license: "MIT",
          },
          files: {
            "index.js": "export const double = (n) => n;",
            "index.d.ts": `export declare const double: (n: ${takes}) => ${takes};\n`,
          },
        });
      await version("1.0.0", "number");
      const files = withPage(
        showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`)
      );
      const fixture = await appWith(files, "Charts");
      await withTypes(fixture, [name]);
      // Once the build has bundled its graph, another is approved, whose
      // types would pass the page.
      let approvedAnew = false;
      const builderOf = (worker: WorkerStub): WorkerStub =>
        new Proxy(worker, {
          get: (target, property): unknown =>
            property === "getEntrypoint"
              ? (...args: Parameters<WorkerStub["getEntrypoint"]>) =>
                  new Proxy(target.getEntrypoint(...args), {
                    get: (entrypoint, method): unknown => {
                      const value: unknown = Reflect.get(entrypoint, method);
                      return method === "build" && typeof value === "function"
                        ? async (...called: unknown[]): Promise<unknown> => {
                            const built: unknown = await Reflect.apply(
                              value,
                              entrypoint,
                              called
                            );
                            if (!approvedAnew) {
                              approvedAnew = true;
                              await version("1.1.0", "string");
                              await approved(fixture, [name]);
                            }
                            return built;
                          }
                        : value;
                    },
                  })
              : Reflect.get(target, property),
        });
      const switching = {
        ...env,
        LOADER: {
          get: (worker, code) => env.LOADER.get(worker, code),
          load: (code) =>
            Object.hasOwn(code.modules, "package-builder.js")
              ? builderOf(env.LOADER.load(code))
              : env.LOADER.load(code),
        } satisfies WorkerLoader,
      };

      const building = buildPages(switching, files.files, fixture.app);
      const said = await outcome(building);
      const built = said === "ok" ? checkedAs(await building) : said;

      expect(approvedAnew).toBeTruthy();
      // Its own graph's types, which the page fails, or its own graph
      // refused: never the other's, which would pass it.
      expect([
        ["src/routes/index.tsx:4:22 TS2345"],
        "dependency.approval_required",
      ]).toContainEqual(built);
    });

    it("bring the draft's check to its packages' types once their approval is told to the App's object, with no edit: a wrong call written right after the approval is refused once they are ready", async () => {
      const name = await typed();
      const fixture = await appWith(
        withPage(showing("const shown = 1;")),
        "Charts"
      );
      const request = await approved(fixture, [name]);
      // Written right after the approval, before its types may be ready.
      const { id: chatId } = await startedChat(fixture.owner, "Charts");
      const { revision } = await draftOf(env, fixture.app);
      const written = await saveDraft(
        env,
        fixture.app,
        revision,
        {
          changes: {
            "src/routes/index.tsx":
              showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`),
          },
        },
        await agentWriting(fixture.owner, chatId)
      );

      // What the approval tells the App's object, awaited here.
      await appPreview(env, fixture.app).packagesApproved(request.graphHash);
      // The verdict the object keeps of its draft, read without asking for one.
      const kept = await runInDurableObject(
        appPreview(env, fixture.app),
        (_object, state) =>
          state.storage.sql
            .exec<{
              revision: number;
              outcome: string;
              builds: string;
            }>("SELECT revision, outcome, builds FROM gate_results")
            .toArray()
      );

      expect(
        kept.map(({ revision: at, outcome: verdict, builds }) => ({
          at,
          verdict,
          typeError: builds.includes('"rule":"TS2345"'),
        }))
      ).toStrictEqual([
        { at: written.revision, verdict: "refused", typeError: true },
      ]);
    });

    it("tell whether the App's package types are kept from their small entry as a gate starts, reading their blob only where a check runs", async () => {
      const name = await typed();
      const fixture = await appWith(
        withPage(showing("const shown = 1;")),
        "Charts"
      );
      const request = await withTypes(fixture, [name]);
      const key = await cacheKeyOf("package-types", [request.graphHash]);
      const blobKey = key.replace(/\.json$/u, ".blob");
      const { id: chatId } = await startedChat(fixture.owner, "Charts");
      const writer = await agentWriting(fixture.owner, chatId);
      /** What of the graph's kept types the gate of a write of `changes` reads. */
      const readWriting = async (
        changes: Record<string, string>
      ): Promise<{ entry: number; blob: number }> => {
        const read = { entry: 0, blob: 0 };
        const { FILES: files } = env;
        env.FILES = new Proxy(files, {
          get: (target, property): unknown => {
            if (property === "get") {
              return async (...args: Parameters<typeof target.get>) => {
                read.entry += Number(args[0] === key);
                read.blob += Number(args[0] === blobKey);
                return await target.get(...args);
              };
            }
            const value: unknown = Reflect.get(target, property);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        try {
          const { revision } = await draftOf(env, fixture.app);
          await saveDraft(env, fixture.app, revision, { changes }, writer);
        } finally {
          env.FILES = files;
        }
        return read;
      };

      // A page that imports the package: its check reads the blob. Then a
      // note beside it: every build and every check part kept, the gate
      // reads the entry alone.
      const checking = await readWriting({
        "src/routes/index.tsx":
          showing(`import { double } from ${JSON.stringify(name)};

const shown = double(2);`),
      });
      const cached = await readWriting({ "notes.md": "What the chart shows." });

      expect({ checking: checking.blob > 0, cached }).toStrictEqual({
        checking: true,
        cached: { entry: 1, blob: 0 },
      });
    });

    it("make the App's package types again where their head is kept but their object is gone: the next check after it has them", async () => {
      const name = await typed();
      const files = withPage(
        showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`)
      );
      const fixture = await appWith(
        withPage(showing("const shown = 1;")),
        "Charts"
      );
      const request = await withTypes(fixture, [name]);
      const key = await cacheKeyOf("package-types", [request.graphHash]);
      const blobKey = key.replace(/\.json$/u, ".blob");
      // Their object gone, as storage answers this build; what it writes there
      // counted.
      let madeAgain = 0;
      const gone = {
        ...env,
        FILES: new Proxy(env.FILES, {
          get: (target, property): unknown => {
            if (property === "get") {
              return async (...args: Parameters<typeof target.get>) =>
                await (args[0] === blobKey
                  ? Promise.resolve(null)
                  : target.get(...args));
            }
            if (property === "put") {
              return async (...args: Parameters<typeof target.put>) => {
                madeAgain += Number(args[0] === blobKey);
                return await target.put(...args);
              };
            }
            const value: unknown = Reflect.get(target, property);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      };

      // Checked loosely, and their making started by the check itself.
      const loose = checkedAs(await buildPages(gone, files.files, fixture.app));
      await vi.waitFor(
        () => {
          expect(madeAgain).toBeGreaterThan(0);
        },
        { timeout: 30_000, interval: 100 }
      );
      const checked = checkedAs(
        await buildPages(env, files.files, fixture.app)
      );

      expect({ loose, checked }).toStrictEqual({
        loose: [],
        checked: ["src/routes/index.tsx:4:22 TS2345"],
      });
    });

    it("check loosely, keeping nothing, where the App's kept package types can't be read now: the check still answers", async () => {
      const name = await typed();
      const files = withPage(
        showing(`import { double } from ${JSON.stringify(name)};

const shown = double("2");`)
      );
      const fixture = await appWith(
        withPage(showing("const shown = 1;")),
        "Charts"
      );
      const request = await withTypes(fixture, [name]);
      const key = await cacheKeyOf("package-types", [request.graphHash]);
      const blobKey = key.replace(/\.json$/u, ".blob");
      // Storage failing on the types' blob alone.
      const failing = {
        ...env,
        FILES: new Proxy(env.FILES, {
          get: (target, property): unknown => {
            if (property === "get") {
              return async (...args: Parameters<typeof target.get>) => {
                if (args[0] === blobKey) {
                  throw new Error("R2 timed out.");
                }
                return await target.get(...args);
              };
            }
            const value: unknown = Reflect.get(target, property);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
      };

      const loose = checkedAs(
        await buildPages(failing, files.files, fixture.app)
      );
      const checked = checkedAs(
        await buildPages(env, files.files, fixture.app)
      );

      expect({ loose, checked }).toStrictEqual({
        loose: [],
        checked: ["src/routes/index.tsx:4:22 TS2345"],
      });
    });

    it("check against types resolved after the approval and pinned for the graph: loosely and silently before they are ready, or while the registry is down, keeping nothing; a newer @types changes nothing", async () => {
      const name = await definitelyTyped();
      const files = withPage(
        showing(`import { triple } from ${JSON.stringify(name)};

const shown = triple("3");`)
      );
      // Its draft imports nothing: no build of it is this test's.
      const fixture = await appWith(
        withPage(showing("const shown = 1;")),
        "Charts"
      );
      const request = await withTypes(fixture, [name]);
      const key = await cacheKeyOf("package-types", [request.graphHash]);
      /** Forgets what was kept of the graph's types, and with `pin` what was pinned. */
      const forget = async (pin: boolean) => {
        await Promise.all([
          env.FILES.delete(key),
          env.FILES.delete(key.replace(/\.json$/u, ".blob")),
          ...(pin
            ? [
                env.DB.prepare("DELETE FROM package_types WHERE graph_hash = ?")
                  .bind(request.graphHash)
                  .run(),
              ]
            : []),
        ]);
      };
      // The registry down for types alone: the code builds as ever.
      const down = {
        ...env,
        CONNECT: new Proxy(env.CONNECT, {
          get: (target, property): unknown =>
            property === "npmMetadata"
              ? async (...args: Parameters<typeof target.npmMetadata>) =>
                  String(args[0]).startsWith("@types/")
                    ? await Promise.reject(
                        packageErrors.create("package.registry_unavailable")
                      )
                    : await target.npmMetadata(...args)
              : Reflect.get(target, property),
        }),
      };

      // Not ready (none kept, as this build sees it, and none pinned), and
      // the registry down: loose, silent, and kept by no one.
      await forget(true);
      const handed: string[][] = [];
      const checksOf = (worker: WorkerStub): WorkerStub =>
        new Proxy(worker, {
          get: (target, property): unknown =>
            property === "getEntrypoint"
              ? (...args: Parameters<WorkerStub["getEntrypoint"]>) =>
                  new Proxy(target.getEntrypoint(...args), {
                    get: (entrypoint, method): unknown => {
                      const value: unknown = Reflect.get(entrypoint, method);
                      return method === "check" && typeof value === "function"
                        ? async (...called: unknown[]): Promise<unknown> => {
                            const [asked] = called;
                            handed.push(
                              typeof asked === "object" && asked !== null
                                ? Object.keys(asked).toSorted()
                                : []
                            );
                            return await Reflect.apply(
                              value,
                              entrypoint,
                              called
                            );
                          }
                        : value;
                    },
                  })
              : Reflect.get(target, property),
        });
      const notReady = {
        ...down,
        FILES: new Proxy(env.FILES, {
          get: (target, property): unknown => {
            if (property === "get") {
              return async (...args: Parameters<typeof target.get>) =>
                await (args[0].startsWith(key.slice(0, key.lastIndexOf("/")))
                  ? Promise.resolve(null)
                  : target.get(...args));
            }
            const value: unknown = Reflect.get(target, property);
            return typeof value === "function" ? value.bind(target) : value;
          },
        }),
        // What the checker is handed: no sign of types not ready, only none.
        LOADER: {
          get: (worker, code) => checksOf(env.LOADER.get(worker, code)),
          load: (code) => checksOf(env.LOADER.load(code)),
        } satisfies WorkerLoader,
      };
      const loose = checkedAs(
        await buildPages(notReady, files.files, fixture.app)
      );
      const pinned = await preparePackageTypes(
        env,
        fixture.app,
        request.graphHash
      );
      const checked = checkedAs(
        await buildPages(env, files.files, fixture.app)
      );
      // DefinitelyTyped publishes again, and what was kept goes.
      await publish({
        name: `@types/${name}`,
        version: "1.0.1",
        manifest: { types: "index.d.ts", license: "MIT" },
        files: {
          "index.d.ts": "export declare const triple: (n: string) => string;\n",
        },
      });
      await forget(false);
      const again = await preparePackageTypes(
        env,
        fixture.app,
        request.graphHash
      );

      expect({
        loose,
        handed:
          handed.length > 0 &&
          handed.every(
            (keys) => keys.includes("files") && !keys.includes("packages")
          ),
        checked,
        pinned: pinned.direct,
        again: again.direct,
      }).toStrictEqual({
        loose: [],
        handed: true,
        checked: ["src/routes/index.tsx:4:22 TS2345"],
        pinned: { [name]: "1.0.0", [`@types/${name}`]: "1.0.0" },
        again: { [name]: "1.0.0", [`@types/${name}`]: "1.0.0" },
      });
    });

    it("resolve an approved graph's types against its code, never changing it, and leave out types found to be malware, audited, never touching the approval", async () => {
      const [untyped, shared, only, harmful, evil] = [
        named("untyped"),
        named("shared"),
        named("types-only"),
        named("harmful"),
        named("evil"),
      ];
      await publish(plainOf(shared, "1.0.0"));
      await publish(plainOf(shared, "1.5.0"));
      await publish(plainOf(only, "1.0.0"));
      await publish(plainOf(evil, "1.0.0"));
      await reportToOsv(evil, "1.0.0", "MAL-2026-40178");
      await publish(
        plainOf(untyped, "1.0.0", { dependencies: { [shared]: "^1.0.0" } })
      );
      // Its types take an older copy of what its code depends on, and one of
      // their own.
      await publish({
        ...plainOf(`@types/${untyped}`, "1.0.0", {
          types: "index.d.ts",
          dependencies: { [shared]: "~1.0.0", [only]: "^1.0.0" },
        }),
        files: { "index.d.ts": "export declare const value: number;\n" },
      });
      await publish(plainOf(harmful, "1.0.0"));
      await publish({
        ...plainOf(`@types/${harmful}`, "1.0.0", {
          types: "index.d.ts",
          dependencies: { [evil]: "^1.0.0" },
        }),
        files: { "index.d.ts": "export declare const value: number;\n" },
      });
      const fixture = await appWith(
        withPage(showing("const shown = 1;")),
        "Charts"
      );

      let request: Awaited<ReturnType<typeof approved>> | undefined;
      let types: Awaited<ReturnType<typeof preparePackageTypes>> | undefined;
      const events = await auditedDuring(async () => {
        request = await approved(fixture, [untyped, harmful]);
        types = await preparePackageTypes(env, fixture.app, request.graphHash);
      });

      expect({
        code: Object.keys(request?.lock.packages ?? {}).toSorted(),
        direct: types?.direct,
        typesOf: types?.edges[`@types/${untyped}@1.0.0`],
        loose: types?.loose,
        audited: events.some(
          ({ action, detail }) =>
            action === "dependency.malware_refused" &&
            detail.package === evil &&
            detail.at === "types"
        ),
      }).toStrictEqual({
        code: [
          `${harmful}@1.0.0`,
          `${shared}@1.5.0`,
          `${untyped}@1.0.0`,
        ].toSorted(),
        direct: {
          [harmful]: "1.0.0",
          [untyped]: "1.0.0",
          [`@types/${untyped}`]: "1.0.0",
        },
        typesOf: { [shared]: "1.0.0", [only]: "1.0.0" },
        loose: [harmful],
        audited: true,
      });
    });

    it("type loosely the largest package's entries, one package at a time, until the others' types fit what one check is handed, before the check, never refusing the App: a warning where it imports each", async () => {
      const [large, larger] = [named("large-types"), named("larger-types")];
      for (const [name, extra] of [
        [large, 0],
        [larger, 256 * 1024],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one publish at a time
        await publish({
          name,
          version: "1.0.0",
          entries: [
            manifestEntry(name, {
              type: "module",
              main: "index.js",
              types: "index.d.ts",
            }),
            { path: "package/index.js", content: "export const answer = 42;" },
            {
              path: "package/index.d.ts",
              content: "export declare const answer: number;",
            },
            // Each package's within what a version stores of them; the two
            // together more than one check is handed.
            {
              path: "package/more.d.ts",
              zeros: packageLimits.checkTypesBytes / 2 + 512 * 1024 + extra,
            },
          ],
        });
      }
      const files = withPage(
        showing(`import { answer } from ${JSON.stringify(larger)};
import { answer as again } from ${JSON.stringify(large)};

const unchecked: string = answer;
const checked: string = again;
const shown = unchecked + checked;`)
      );
      const fixture = await appWith(files, "Charts");
      await withTypes(fixture, [large, larger]);

      expect(
        checkedAs(await buildPages(env, files.files, fixture.app))
      ).toStrictEqual([
        // The smaller one's types are checked.
        "src/routes/index.tsx:6:7 TS2322",
        `src/routes/index.tsx:2:24 package-types ${larger}'s types are too large to check with the App's other packages, so what this file uses from it isn't type-checked.`,
      ]);
    });

    it("type a check past its memory ceiling with their types loosely instead, never refusing the App for them, the same on a write and at publishing", async () => {
      const heavy = await heavyTypes();
      const taken = `import { ${Array.from({ length: 8 }, (_, at) => `keys${at}`).join(", ")} } from `;
      const files = withPage(
        showing(`${taken}${JSON.stringify(heavy)};

const shown = [${Array.from({ length: 8 }, (_, at) => `keys${at}.k${at}_00001`).join(", ")}].join();`)
      );
      const fixture = await appWith(files, "Charts");
      await withTypes(fixture, [heavy]);
      const warned = [
        `src/routes/index.tsx:2:${taken.length + 1} package-types ${heavy}'s types are too large to check with the App's other packages, so what this file uses from it isn't type-checked.`,
      ];

      expect({
        published: checkedAs(await buildPages(env, files.files, fixture.app)),
        written: checkedAs(await previewChecked(fixture.app, files.files)),
      }).toStrictEqual({ published: warned, written: warned });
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
      await makeLive(env, fixture.owner, fixture.app, 1);

      const quadrupled = await calledAs(
        fixture.owner,
        fixture.app,
        { name: "points.doubled", kind: "query" },
        { n: 21 }
      );

      expect(quadrupled).toMatchObject({ ok: true, value: 84 });
    });

    it("say on a save that a package's tarball isn't the one approved, where its stored copy is gone and it is stored again, logged for staff", async () => {
      const name = named("swapped");
      const version = {
        name,
        version: "1.0.0",
        manifest: { type: "module", main: "index.js", license: "MIT" },
        files: { "index.js": "export const Bars = () => null;" },
      };
      await publish(version);
      // Approved as the registry served it; it serves other bytes after,
      // before the App's pages first import it.
      const fixture = await appWith(
        withPage(showing("const shown = 1;")),
        "Charts"
      );
      const request = await approved(fixture, [name]);
      await publish({
        ...version,
        files: { "index.js": "export const Bars = () => 'swapped';" },
      });
      // Stored as approved, then lost: the save stores it again from the
      // registry's other bytes.
      await env.DB.prepare("DELETE FROM stored_packages WHERE integrity = ?")
        .bind(request.lock.packages[`${name}@1.0.0`]?.integrity ?? "")
        .run();
      const logged = vi.spyOn(console, "error");

      const pages = await pagesSaved(fixture.app, pageOnlyFiles(name).files);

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

    it("are imported from a CommonJS package by name, as a namespace, by default and by import(), each name read off what it exports as it runs, its re-exports included", async () => {
      const [page, server] = [await chart(), await common()];
      const files = withFiles(appFiles(page, page), {
        "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";
import maths, { double } from ${JSON.stringify(server)};
import * as all from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => {
    const loaded = await import(${JSON.stringify(server)});
    return double(args.n) + all.triple(args.n) * 100 + maths(args.n) * 10_000 + loaded.double(args.n) * 1_000_000;
  },
});
`,
      });
      const fixture = await appWith(files, "Charts");
      await approved(fixture, [page, server]);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);

      const called = await calledAs(
        fixture.owner,
        fixture.app,
        { name: "points.doubled", kind: "query" },
        { n: 1 }
      );

      expect(called).toMatchObject({ ok: true, value: 2_010_302 });
    });

    it("add up: a second request adds its package to the App's, and both stay usable", async () => {
      const [page, server] = [await chart(), await maths()];
      const files = appFiles(page, server);
      const fixture = await appWith(files, "Charts");
      await approved(fixture, [page]);
      const second = await approved(fixture, [server]);

      const pages = await buildPages(env, files.files, fixture.app);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);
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

    it("load one copy of a package two of them depend on, as npm installs it: what one registers in it, the other reads, in a page and on the server", async () => {
      const { grid, gridReact } = await sharingPackages();
      const files = withFiles(appFiles(grid, grid), {
        "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";
import { register } from ${JSON.stringify(grid)};
import { isRegistered } from ${JSON.stringify(gridReact)};

export const registered = query({
  args: {},
  returns: v.array(v.number()),
  handler: async () => [register("rows"), Number(isRegistered("rows")), (Reflect.get(globalThis, "storeCopies") as unknown[]).length],
});
`,
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { register } from ${JSON.stringify(grid)};
import { isRegistered } from ${JSON.stringify(gridReact)};

export const Route = createFileRoute("/")({
  component: () => <p>{String(register("rows") === 1 && isRegistered("rows"))}</p>,
});
`,
      });
      const fixture = await appWith(files, "Charts");
      await approved(fixture, [grid, gridReact]);

      const pages = await buildPages(env, files.files, fixture.app);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);
      const called = await calledAs(fixture.owner, fixture.app, {
        name: "points.registered",
        kind: "query",
      });

      expect({
        built: pages.ok,
        // The store's code once, in a chunk both entries import, which the
        // page loads with them.
        copies: copiesIn(pages, "a copy of the store"),
        loaded: packagesLoaded(pages).length,
        called,
      }).toMatchObject({
        built: true,
        copies: 1,
        loaded: 3,
        called: { ok: true, value: [1, 1, 1] },
      });
    });

    it("load the modules a package's entries share once, an entry imported only for what it does as it loads among them", async () => {
      const name = named("grid-modules");
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: {
            ".": "./index.js",
            "./register": "./register.js",
            "./rows": "./rows.js",
          },
        },
        files: {
          "store.js":
            'globalThis.storeCopies = [...(globalThis.storeCopies ?? []), "a copy of the store"];\nexport const registered = new Set();',
          "index.js":
            'import { registered } from "./store.js";\nexport const has = (name) => registered.has(name);',
          // Imported for what it does as it loads: it registers.
          "register.js":
            'import { registered } from "./store.js";\nregistered.add("charts");',
          "rows.js":
            'import { registered } from "./store.js";\nexport const rows = () => registered.size;',
        },
      });
      const entries = [name, `${name}/register`, `${name}/rows`];
      const files = withFiles(appFiles(name, name), {
        "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";
import ${JSON.stringify(`${name}/register`)};
import { has } from ${JSON.stringify(name)};
import { rows } from ${JSON.stringify(`${name}/rows`)};

export const registered = query({
  args: {},
  returns: v.array(v.number()),
  handler: async () => [Number(has("charts")), rows(), (Reflect.get(globalThis, "storeCopies") as unknown[]).length],
});
`,
        "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import ${JSON.stringify(`${name}/register`)};
import { has } from ${JSON.stringify(name)};
import { rows } from ${JSON.stringify(`${name}/rows`)};

export const Route = createFileRoute("/")({
  component: () => <p>{String(has("charts") && rows())}</p>,
});
`,
      });
      const fixture = await appWith(files, "Charts");
      await approved(fixture, [name], entries);

      const pages = await buildPages(env, files.files, fixture.app);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);
      const called = await calledAs(fixture.owner, fixture.app, {
        name: "points.registered",
        kind: "query",
      });

      expect({
        built: pages.ok,
        copies: copiesIn(pages, "a copy of the store"),
        called,
      }).toMatchObject({
        built: true,
        copies: 1,
        called: { ok: true, value: [1, 1, 1] },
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
        pages: saidOf(pages).includes("env.buildResolveDependencies"),
        server: saidOf(code).includes("env.buildResolveDependencies"),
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
      await makeLive(env, fixture.owner, fixture.app, 1);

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
        const pages = await pagesSaved(fixture.app, files.files);
        return {
          build,
          saved: pages.status,
          said: pages.error?.includes(
            "safety check for code packages is behind"
          ),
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

    it("are built down to what the App's pages take of them: a name nothing imports, and a module its package says has no side effects, left out, a module it lists kept", async () => {
      const [date, icon] = [await dates(), await icons()];
      const narrowed = withPage(
        showing(`import { format } from ${JSON.stringify(date)};
import { add } from ${JSON.stringify(`${date}/add`)};
import { InboxIcon } from ${JSON.stringify(icon)};

const shown = [format(1), add(2), InboxIcon()];`)
      );
      const fixture = await appWith(narrowed, "Charts");
      const request = await approved(
        fixture,
        [date, icon],
        [date, `${date}/add`, icon]
      );
      const whole = withPage(
        showing(`import * as all from ${JSON.stringify(date)};

const shown = all;`)
      );

      const built = await buildPages(env, narrowed.files, fixture.app);
      const wholly = await buildPages(env, whole.files, fixture.app);

      expect({
        dates: textsIn(packageModuleOf(built, date, request.graphHash)),
        add: textsIn(packageModuleOf(built, `${date}/add`, request.graphHash)),
        icons: textsIn(packageModuleOf(built, icon, request.graphHash)),
        whole: textsIn(packageModuleOf(wholly, date, request.graphHash)),
        // An entry the page doesn't import is nothing to build.
        unimported: textsIn(packageModuleOf(wholly, icon, request.graphHash)),
      }).toStrictEqual({
        dates: ["formatted", "polyfill kept"],
        add: ["added"],
        icons: ["inbox drawn"],
        whole: ["formatted", "polyfill kept", "added", "subtracted"],
        unimported: [],
      });
    });

    it("read a package's sideEffects as esbuild does: by the package.json nearest each file, a leading slash from its folder, and a pattern of many stars in time linear in the name", async () => {
      const name = named("effects");
      const long = "a".repeat(60);
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: { ".": "./index.js" },
          // The second, run as a backtracking regular expression against
          // the long name, held the builder for close to a minute.
          sideEffects: ["/polyfill.js", `${"*a".repeat(8)}*b`],
        },
        files: {
          "index.js": `import "./polyfill.js";\nimport "./dist/esm/effect.js";\nimport "./${long}.js";\nexport const used = () => "used";`,
          "polyfill.js": 'globalThis.effects = "polyfill kept";',
          // A folder's own package.json, saying nothing of side effects:
          // its files have them, whatever the package's says.
          "dist/esm/package.json": '{ "type": "module" }',
          "dist/esm/effect.js": 'globalThis.effects = "nested kept";',
          [`${long}.js`]: 'globalThis.effects = "long left out";',
        },
      });
      const files = withPage(
        showing(`import { used } from ${JSON.stringify(name)};

const shown = used();`)
      );
      const fixture = await appWith(files, "Charts");
      const request = await approved(fixture, [name]);

      const built = await buildPages(env, files.files, fixture.app);
      const code = packageModuleOf(built, name, request.graphHash) ?? "";

      expect(
        ["polyfill kept", "nested kept", "long left out"].filter((text) =>
          code.includes(text)
        )
      ).toStrictEqual(["polyfill kept", "nested kept"]);
    });

    it("follow a barrel's re-exports round a cycle, and refuse an entry whose chain of them is deeper than a build follows, saying so", async () => {
      const [cycle, chain] = [named("cycle"), named("chain")];
      await publish({
        name: cycle,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: { ".": "./index.js" },
          sideEffects: false,
        },
        files: {
          "index.js":
            'export * from "./loop.js";\nexport const own = () => "own drawn";',
          "loop.js":
            'export * from "./index.js";\nexport const looped = () => "looped drawn";',
        },
      });
      const depth = 70;
      await publish({
        name: chain,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: { ".": "./m0.js" },
          sideEffects: false,
        },
        files: Object.fromEntries(
          Array.from({ length: depth + 1 }, (_, at) => [
            `m${at}.js`,
            at === depth
              ? 'export const deep = () => "deep drawn";'
              : `export * from "./m${at + 1}.js";`,
          ])
        ),
      });
      const looped = withPage(
        showing(`import { looped, own } from ${JSON.stringify(cycle)};

const shown = [looped(), own()];`)
      );
      const deep = withPage(
        showing(`import { deep } from ${JSON.stringify(chain)};

const shown = deep();`)
      );
      const fixture = await appWith(looped, "Charts");
      const request = await approved(fixture, [cycle, chain]);

      const built = await buildPages(env, looped.files, fixture.app);
      const refused = await buildPages(env, deep.files, fixture.app);
      const code = packageModuleOf(built, cycle, request.graphHash) ?? "";

      expect({
        looped: ["looped drawn", "own drawn"].filter((text) =>
          code.includes(text)
        ),
        refused: refused.ok,
        said: saidOf(refused).includes(
          `${chain} re-exports its names through more than 64 modules, one after another: more than a build follows.`
        ),
      }).toStrictEqual({
        looped: ["looped drawn", "own drawn"],
        refused: false,
        said: true,
      });
    });

    it("build a side-effect-free barrel past the limits down to the name taken, refuse it taken whole saying to take names, a misspelt name as one, and build one at the limits", async () => {
      const name = named("barrel");
      const limit = packageLimits.buildModules;
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: { ".": "./index.js", "./limit": "./limit.js" },
          sideEffects: false,
        },
        files: {
          // Itself and `limit` modules: one past what a build may load.
          "index.js": barrel(limit),
          // Itself and one module fewer: as many as it may.
          "limit.js": barrel(limit - 1),
          ...numbered(limit, (at) => `export const v${at} = "module ${at}";`),
        },
      });
      const fixture = await appWith(takenWhole(name), "Charts");
      const request = await approved(fixture, [name], [name, `${name}/limit`]);

      const byName = await buildPages(
        env,
        taking(name, "v7").files,
        fixture.app
      );
      const misspelt = await buildPages(
        env,
        taking(name, "v99999").files,
        fixture.app
      );
      const whole = await buildPages(env, takenWhole(name).files, fixture.app);
      const atLimits = await buildPages(
        env,
        takenWhole(`${name}/limit`).files,
        fixture.app
      );
      // A refusal is kept as a build is: the next build of the same imports
      // is answered from it.
      const key = await cacheKeyOf("package-modules", [
        request.graphHash,
        "browser",
        { [name]: ["*"] },
      ]);
      await vi.waitFor(async () => {
        await expect(env.FILES.head(key)).resolves.not.toBeNull();
      });
      const taken = packageModuleOf(byName, name, request.graphHash) ?? "";

      expect({
        byName: ["module 7", "module 8"].filter((text) => taken.includes(text)),
        misspelt: saidAt(misspelt),
        whole: saidAt(whole),
        atLimits: packageModuleOf(
          atLimits,
          `${name}/limit`,
          request.graphHash
        )?.includes(`module ${limit - 2}`),
      }).toStrictEqual({
        byName: ["module 7"],
        misspelt: [
          `2: "${name}" doesn't export "v99999": import only what it exports, and check the name's spelling and case.`,
        ],
        whole: [
          expect.stringContaining(
            `${name}, taken whole, reaches more than ${limit} modules or 3 MB of code, more than a build holds: import the names you use from it rather than the whole package`
          ),
        ],
        atLimits: true,
      });
    });

    it("run what an entry does as it loads wherever the code imports it so, beside a name it lacks that only a type uses, alone, or beside a name it has", async () => {
      const page = await chart();
      const [lacking, alone, beside] = [
        named("setup-lacking"),
        named("setup-alone"),
        named("setup-beside"),
      ];
      for (const name of [lacking, alone, beside]) {
        // oxlint-disable-next-line no-await-in-loop -- one package after another
        await publish({
          name,
          version: "1.0.0",
          // No `sideEffects`: its code runs as it loads.
          manifest: { type: "module", main: "index.js", license: "MIT" },
          files: {
            "index.js": `globalThis[${JSON.stringify(name)}] = "set up";\nexport const used = () => "used";`,
          },
        });
      }
      const files = withFiles(appFiles(page, page), {
        "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";
import ${JSON.stringify(lacking)};
import { Missing } from ${JSON.stringify(lacking)};
import ${JSON.stringify(alone)};
import ${JSON.stringify(beside)};
import { used } from ${JSON.stringify(beside)};

export type Lacking = typeof Missing;

export const setUp = query({
  args: {},
  returns: v.array(v.string()),
  handler: async () => [
    ...[${[lacking, alone, beside].map((name) => JSON.stringify(name)).join(", ")}].map((name) =>
      String(Reflect.get(globalThis, name))
    ),
    used(),
  ],
});
`,
      });
      const fixture = await appWith(files, "Charts");
      await approved(fixture, [page, lacking, alone, beside]);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);

      const called = await calledAs(fixture.owner, fixture.app, {
        name: "points.setUp",
        kind: "query",
      });

      expect(called).toMatchObject({
        ok: true,
        value: ["set up", "set up", "set up", "used"],
      });
    });

    it("refuse by name what still reads the whole entry past the limits, a barrel with side effects and a CommonJS graph, saying the names can't be traced", async () => {
      const [sided, cjs] = [named("sided"), named("required")];
      const limit = packageLimits.buildModules;
      await publish({
        name: sided,
        version: "1.0.0",
        // No `sideEffects`: every module of it may have them.
        manifest: { type: "module", license: "MIT", main: "index.js" },
        files: {
          "index.js": barrel(limit),
          ...numbered(limit, (at) => `export const v${at} = "module ${at}";`),
        },
      });
      await publish({
        name: cjs,
        version: "1.0.0",
        manifest: { license: "MIT", main: "index.js" },
        files: {
          "index.js": `module.exports = Object.assign({}, ${Array.from(
            { length: limit },
            (_, at) => `require("./m${at}.js")`
          ).join(", ")});`,
          ...numbered(limit, (at) => `exports.v${at} = "module ${at}";`),
        },
      });
      const fixture = await appWith(taking(sided, "v7"), "Charts");
      await approved(fixture, [sided, cjs]);
      const traced = (entry: string): string =>
        `The names taken from ${entry} can't all be traced to modules of their own, so the build reads the whole entry: more than ${limit} modules or 3 MB of code, more than a build holds. Check that each name exists in it, or import from a subpath of the package.`;

      const withEffects = await buildPages(
        env,
        taking(sided, "v7").files,
        fixture.app
      );
      const required = await buildPages(
        env,
        taking(cjs, "v7").files,
        fixture.app
      );

      expect({
        withEffects: saidAt(withEffects).map((said) =>
          said.includes(traced(sided))
        ),
        required: saidAt(required).map((said) => said.includes(traced(cjs))),
      }).toStrictEqual({ withEffects: [true], required: [true] });
    });

    it("refuse an entry past the limit on bytes of code, under a name as long as an entry may be, and build one just under it", async () => {
      const name = named("bulky");
      const long = `${name}/${"x".repeat(256 - name.length - 1)}`;
      const bytes = packageLimits.buildBytes;
      /** A module of about `share` of the limit's bytes. */
      const sized = (share: number, text: string) =>
        `export const ${text} = "${text[0]?.repeat(Math.floor(bytes * share)) ?? ""}";`;
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: {
            [`.${long.slice(name.length)}`]: "./over.js",
            "./under": "./under.js",
          },
          sideEffects: false,
        },
        files: {
          "over.js":
            'export * from "./a.js";\nexport * from "./b.js";\nexport * from "./c.js";',
          "under.js": 'export * from "./a.js";\nexport * from "./b.js";',
          "a.js": sized(0.48, "a"),
          "b.js": sized(0.48, "b"),
          "c.js": sized(0.1, "c"),
        },
      });
      const fixture = await appWith(takenWhole(`${name}/under`), "Charts");
      const request = await approved(fixture, [name], [long, `${name}/under`]);

      const under = await buildPages(
        env,
        takenWhole(`${name}/under`).files,
        fixture.app
      );
      const over = await buildPages(env, takenWhole(long).files, fixture.app);

      expect({
        under: packageModuleOf(
          under,
          `${name}/under`,
          request.graphHash
        )?.includes("bbbb"),
        over: saidAt(over),
      }).toStrictEqual({
        under: true,
        over: [
          expect.stringContaining(
            `${long}, taken whole, reaches more than ${packageLimits.buildModules} modules or 3 MB of code, more than a build holds: import the names you use from it rather than the whole package`
          ),
        ],
      });
    });

    it("never guess where a name of a cycle of export * comes from: one two of its modules give differently is refused, another through the same cycle imported", async () => {
      const name = named("tangled");
      await publish({
        name,
        version: "1.0.0",
        manifest: {
          type: "module",
          license: "MIT",
          exports: { ".": "./index.js" },
          sideEffects: false,
        },
        files: {
          "index.js": 'export * from "./a.js";\nexport * from "./b.js";',
          "a.js": 'export * from "./b.js";\nexport * from "./d.js";',
          "b.js": 'export * from "./a.js";\nexport * from "./c.js";',
          "c.js":
            'export const x = () => "x of c";\nexport const y = () => "y of c";',
          "d.js": 'export const x = () => "x of d";',
        },
      });
      const page = (taken: string) =>
        withPage(
          showing(`import { ${taken} } from ${JSON.stringify(name)};

const shown = ${taken}();`)
        );
      const fixture = await appWith(page("y"), "Charts");
      const request = await approved(fixture, [name]);

      const unique = await buildPages(env, page("y").files, fixture.app);
      const ambiguous = await buildPages(env, page("x").files, fixture.app);
      const code = packageModuleOf(unique, name, request.graphHash) ?? "";

      expect({
        unique: ["y of c", "x of c", "x of d"].filter((text) =>
          code.includes(text)
        ),
        ambiguous: ambiguous.ok,
        // The diagnostics as JSON: the message's quotes escaped.
        said: saidOf(ambiguous).includes(
          JSON.stringify(`"${name}" doesn't export "x"`).slice(1, -1)
        ),
      }).toStrictEqual({
        unique: ["y of c"],
        ambiguous: false,
        said: true,
      });
    });

    it('take an ES module that calls one of its names "*" as any ES module: its namespace by import * as and import(), never that name', async () => {
      const page = await chart();
      const starred = named("starred");
      await publish({
        name: starred,
        version: "1.0.0",
        manifest: { type: "module", main: "index.js", license: "MIT" },
        files: {
          "index.js": 'export const value = 1;\nexport { value as "*" };',
        },
      });
      const files = withFiles(appFiles(page, page), {
        "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";
import * as all from ${JSON.stringify(starred)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => {
    const loaded = await import(${JSON.stringify(starred)});
    return args.n * all.value + loaded.value * 10;
  },
});
`,
      });
      const fixture = await appWith(files, "Charts");
      await approved(fixture, [page, starred]);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);

      const called = await calledAs(
        fixture.owner,
        fixture.app,
        { name: "points.doubled", kind: "query" },
        { n: 2 }
      );

      expect(called).toMatchObject({ ok: true, value: 12 });
    });

    it("refuse a page's build that imports a name its package doesn't export, saying where, never leaving it to fail in the page", async () => {
      const date = await dates();
      const files =
        withPage(`import { createFileRoute } from "@tanstack/react-router";
import { formatt } from ${JSON.stringify(date)};

export const Route = createFileRoute("/")({ component: () => <p>{formatt(1)}</p> });
`);
      const fixture = await appWith(files, "Charts");
      await approved(fixture, [date]);

      const built = await buildPages(env, files.files, fixture.app);

      expect({
        built: built.ok,
        diagnostics: "diagnostics" in built ? built.diagnostics : [],
      }).toMatchObject({
        built: false,
        diagnostics: [
          {
            rule: "imports",
            file: "src/routes/index.tsx",
            line: 2,
            message: `"${date}" doesn't export "formatt": import only what it exports, and check the name's spelling and case.`,
          },
        ],
      });
    });

    it("build an App's packages again once its code takes a name of them anew, and never for the same names", async () => {
      const date = await dates();
      const page = (taken: string) =>
        withPage(`import { createFileRoute } from "@tanstack/react-router";
import { ${taken} } from ${JSON.stringify(date)};

export const Route = createFileRoute("/")({ component: () => <p>{String(${taken.split(",")[0]})}</p> });
`);
      // Its draft imports none of them: what its approval builds of its
      // preview builds nothing these builds take.
      const fixture = await appWith(
        withPage(
          'import { createFileRoute } from "@tanstack/react-router";\n\nexport const Route = createFileRoute("/")({ component: () => <p>Dates</p> });\n'
        ),
        "Charts"
      );
      const request = await approved(fixture, [date]);
      let builds = 0;
      const counted = {
        ...env,
        LOADER: {
          get: (name, code) => env.LOADER.get(name, code),
          load: (code) => {
            // By its module: the Loader core is handed names the isolate's
            // entry module after the entrypoint it quiets.
            if (Object.hasOwn(code.modules, "package-builder.js")) {
              builds += 1;
            }
            return env.LOADER.load(code);
          },
        } satisfies WorkerLoader,
      };
      const counts: number[] = [];

      await buildPages(counted, page("format").files, fixture.app);
      counts.push(builds);
      // Kept in the background: the next build reads it once it landed.
      const key = await cacheKeyOf("package-modules", [
        request.graphHash,
        "browser",
        { [date]: ["format"] },
      ]);
      await vi.waitFor(async () => {
        await expect(env.FILES.head(key)).resolves.not.toBeNull();
      });
      // Another page, taking the same name.
      await buildPages(
        counted,
        withFiles(page("format"), {
          "src/routes/other.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { format } from ${JSON.stringify(date)};

export const Route = createFileRoute("/other")({ component: () => <p>{format(2)}</p> });
`,
        }).files,
        fixture.app
      );
      counts.push(builds);
      await buildPages(counted, page("format, add").files, fixture.app);
      counts.push(builds);

      // The first stores the version in a builder of its own first, as an
      // approved lock's first build does, then builds.
      expect(counts).toStrictEqual([2, 2, 3]);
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

    it("are imported by the App's own tests, which pass as it is published, taking what its server code doesn't: a name, a whole entry and a CommonJS namespace", async () => {
      const [page, date, counts] = [
        await chart(),
        await dates(),
        await common(),
      ];
      const files = withFiles(appFiles(page, page), {
        "server/points.ts": `import { v } from "@grasp-os/sdk";
import { query } from "@server/_generated/server";
import { format } from ${JSON.stringify(date)};
import { double } from ${JSON.stringify(counts)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n) + format(1).length * 0,
});
`,
        "tests/maths.test.ts": `import { appTest } from "@grasp-os/sdk/testing";
import { expect } from "vitest";
import { add } from ${JSON.stringify(date)};
import * as adding from ${JSON.stringify(`${date}/add`)};
import * as all from ${JSON.stringify(counts)};
import schema from "../server/schema.ts";

export default appTest(schema, {
  "takes what the server code doesn't": async () => {
    expect([add(1), adding.add(2), all.triple(3), all.default(4)]).toStrictEqual(["added 1", "added 2", 9, 4]);
  },
});
`,
      });
      const fixture = await appWith(files, "Charts");
      await approved(
        fixture,
        [page, date, counts],
        [page, date, `${date}/add`, counts]
      );

      const published = await makeLive(env, fixture.owner, fixture.app, 1);

      expect(published.version).toBe(1);
    });

    it("refuse a preview's calls once a package its shown build bundles is revoked as malware", async () => {
      const [page, server] = [await chart(), await maths()];
      const fixture = await appWith(appFiles(page, server), "Charts");
      const request = await approved(fixture, [page, server]);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);
      const approvedAnswer = await previewed(fixture);
      await reportToOsv(server, "1.0.0", "MAL-2026-50003");
      await rescannedUntil(request.id, rescanDue());
      // The rescan builds the preview again in the background: a call before
      // that let go of the build was refused by its release's check instead
      // (`dependency.revoked`). Its build, joined or after it, lets go.
      await appPreview(env, fixture.app).prepare();

      expect({
        approved: approvedAnswer,
        revoked: await failure(async () => await previewed(fixture)),
      }).toStrictEqual({
        approved: { ok: true, value: 42 },
        // The build that bundles it is let go of, and nothing that bundles
        // it builds in its place: nothing of it runs.
        revoked: "page.build_failed",
      });
    });

    it("refuse a mutation's commit once a package its release bundles is revoked as malware while it runs: nothing is written", async () => {
      const [page, server] = [await chart(), await maths()];
      const fixture = await appWith(
        withFiles(appFiles(page, server), {
          "server/points.ts": `import { v } from "@grasp-os/sdk";
import { mutation, query } from "@server/_generated/server";
import { double } from ${JSON.stringify(server)};

export const doubled = query({
  args: { n: v.number() },
  returns: v.number(),
  handler: async (_ctx, args) => double(args.n),
});

export const add = mutation({
  args: { n: v.number() },
  returns: v.id("points"),
  handler: async (ctx, args) => await ctx.db.insert("points", { n: double(args.n) }),
});
`,
        }),
        "Charts"
      );
      const request = await approved(fixture, [page, server]);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);
      // The release verified in this isolate, as on any later call.
      await expect(
        calledAs(
          fixture.owner,
          fixture.app,
          { name: "points.doubled", kind: "query" },
          { n: 1 }
        )
      ).resolves.toStrictEqual({ ok: true, value: 2 });
      // Revoked once the call was admitted and its handler ran: as the gate
      // before its commit (the release, its packages and the roles in one
      // batch) is sent.
      let revoked = 0;
      const { db } = countingRequests(async (statements) => {
        if (
          statements[0]?.startsWith('select "revoked_at"') === true &&
          statements.some((text) => text.includes('"dependency_requests"'))
        ) {
          revoked += 1;
          await reportToOsv(server, "1.0.0", "MAL-2026-50004");
          await rescannedUntil(request.id, rescanDue());
        }
      });
      const added = await callAppFunction(
        { ...env, DB: db },
        fixture.owner,
        fixture.app,
        JSON.stringify({
          reference: { name: "points.add", kind: "mutation" },
          args: { n: 21 },
        }),
        "workflow"
      );
      const written = await runInDurableObject(
        inJurisdiction(env, env.DATA_STORES).getByName(fixture.store),
        (_store, state) =>
          state.storage.sql
            .exec<{ records: number }>(
              "SELECT count(*) AS records FROM sdk_records"
            )
            .one().records
      );

      expect({ added: added.result, written, revoked }).toMatchObject({
        added: { ok: false, error: { code: "dependency.revoked" } },
        written: 0,
        revoked: 1,
      });
    });

    it("are no longer loaded, built or served once revoked as malware", async () => {
      const [page, server] = [await chart(), await maths()];
      const files = appFiles(page, server);
      const fixture = await appWith(files, "Charts");
      const request = await approved(fixture, [page, server]);
      await seal(fixture);
      await makeLive(env, fixture.owner, fixture.app, 1);
      await reportToOsv(server, "1.0.0", "MAL-2026-50001");
      await rescannedUntil(request.id, rescanDue());

      const called = await calledAs(
        fixture.owner,
        fixture.app,
        { name: "points.doubled", kind: "query" },
        { n: 21 }
      );
      const pages = await buildPages(env, files.files, fixture.app);

      expect({ called, rebuilt: pages.ok }).toMatchObject({
        called: { ok: false, error: { code: "dependency.revoked" } },
        rebuilt: false,
      });
    });
  });
};

/**
 * The part of the run's tests the file `file` (its `import.meta.url`)
 * names, app-packages-<part>-of-<parts>.test.ts, with the hooks every file of
 * the run registers for itself.
 */
export const appPackagesFile = (file: string): void => {
  partedTests(file, appPackagesTests);
};
