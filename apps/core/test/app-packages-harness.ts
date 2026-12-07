import {
  buildFiles,
  packageModuleName,
  packageModulePrefix,
} from "@grasp-os/compiler";
import type { Diagnostic } from "@grasp-os/compiler";
import { serverFunctionsIn } from "@grasp-os/runtime/definition";
import { generateModules } from "@grasp-os/runtime/host";
import { appIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";

import { draftOf } from "../src/app-drafted.ts";
import { GateStore } from "../src/app-gate.ts";
import { inspectDraft } from "../src/draft-references.ts";
import { callDraftOn } from "../src/draft-runs.ts";
import { appPreview } from "../src/durable-objects.ts";
import { packageTypesKept } from "../src/packages/build.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { buildPages, checkAppCode, compiledPreview } from "../src/pages.ts";
import { savedBuild } from "../src/save-builds.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { named, npmAdvisoriesAnswer, osvAnswers, publish } from "./npm.ts";
import type { Fixture } from "./sealed-apps.ts";

// An App's approved npm packages, from GRA-1636's threat model: imported
// in its pages and its server code as any package is, each bundled into
// the build's own modules, so a page's are served from the build's own
// directory under the frame's policy, and a server's load in its isolate,
// which has no network. Only the App's approved lock is importable; a
// page's React is the kit's, never a package's; and a graph revoked as
// malware is no longer built, loaded or served.

/** A package for a page: a component on the kit's React. */
export const chart = async (): Promise<string> => {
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
export const maths = async (): Promise<string> => {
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
export const dates = async (): Promise<string> => {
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
export const common = async (): Promise<string> => {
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
export const icons = async (): Promise<string> => {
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
export const barrel = (count: number): string =>
  Array.from({ length: count }, (_, at) => `export * from "./m${at}.js";`).join(
    "\n"
  );

/** A package's modules `m0.js` to `m<count - 1>.js`, each the code `code` gives. */
export const numbered = (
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
export const sharingPackages = async (): Promise<{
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
export const copiesIn = (
  built: Awaited<ReturnType<typeof buildPages>>,
  text: string
): number =>
  built.ok && "modules" in built
    ? Object.entries(built.modules)
        .filter(([name]) => name.startsWith(packageModulePrefix))
        .reduce((copies, [, code]) => copies + code.split(text).length - 1, 0)
    : 0;

/** The approved packages' modules a pages build loads for its pages. */
export const packagesLoaded = (
  built: Awaited<ReturnType<typeof buildPages>>
): string[] =>
  built.ok && "closure" in built
    ? built.closure.modules.filter((name) =>
        name.startsWith(packageModulePrefix)
      )
    : [];

/** The module a pages build holds for approved `entry` of graph `graphHash`. */
export const packageModuleOf = (
  built: Awaited<ReturnType<typeof buildPages>>,
  entry: string,
  graphHash: string
): string | undefined =>
  built.ok && "modules" in built
    ? built.modules[packageModuleName(entry, graphHash)]
    : undefined;

/** The App's files: a page importing `page`, server code importing `server`. */
export const appFiles = (page: string, server: string): TestApp =>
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
export const pageOnlyFiles = (page: string): TestApp =>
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
export const withPage = (page: string): TestApp =>
  withFiles(pageOnlyFiles("unused"), { "src/routes/index.tsx": page });

/** A page of a route showing `shown`, which `taken` defines. */
export const showing = (
  taken: string
): string => `import { createFileRoute } from "@tanstack/react-router";
${taken}

export const Route = createFileRoute("/")({ component: () => <p>{String(shown)}</p> });
`;

/** Which of the texts the dates' and icons' modules hold `code` holds. */
export const textsIn = (code: string | undefined): string[] =>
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
export const approved = async (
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
 * ready for its checks by what the approval starts in the background
 * (app-preview.ts `packagesApproved`): waited for to its end, the types
 * kept and the draft's verdict against them stored by the build after
 * them, never made beside it, so nothing of it lands after the test goes
 * on.
 */
export const withTypes = async (fixture: Fixture, packages: string[]) => {
  const request = await approved(fixture, packages);
  const { revision } = await draftOf(env, fixture.app);
  await vi.waitFor(
    async () => {
      expect(await packageTypesKept(env, request.graphHash)).toBeTruthy();
      const verdict = await runInDurableObject(
        appPreview(env, appIdSchema.parse(fixture.app)),
        (_object, state) =>
          new GateStore(state).verdict(revision, request.graphHash)
      );
      expect(verdict).toBeDefined();
    },
    { timeout: 60_000, interval: 50 }
  );
  return request;
};

/**
 * What the owner's call of `points.doubled` on the App's preview answers
 * once the build it waits for is done: a call while the draft builds
 * again is answered as still being prepared (`page.build_slow`), and
 * waits here for that build (`AppPreview.prepare`, which joins the one
 * under way) before it is made again.
 */
export const previewed = async ({ owner, app }: Fixture): Promise<unknown> => {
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
export const scannedAgo = async (
  request: string,
  ms: number
): Promise<void> => {
  await env.DB.prepare(
    "UPDATE dependency_requests SET malware_checked_at = ? WHERE id = ?"
  )
    .bind(Date.now() - ms, request)
    .run();
};

/** What `build` comes to while neither malware source answers for `names`. */
export const whileSourcesDown = async <T>(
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
export const saidOf = (built: { ok: boolean } & object): string =>
  "diagnostics" in built ? JSON.stringify(built.diagnostics) : "";

/** An App whose page takes `entry` whole. */
export const takenWhole = (entry: string): TestApp =>
  withPage(
    showing(`import * as all from ${JSON.stringify(entry)};

const shown = Object.keys(all).length;`)
  );

/** An App whose page takes `taken` of `entry` by name. */
export const taking = (entry: string, taken: string): TestApp =>
  withPage(
    showing(`import { ${taken} } from ${JSON.stringify(entry)};

const shown = ${taken};`)
  );

/** What a build said, each as `line: message`. */
export const saidAt = (built: { ok: boolean } & object): string[] =>
  "diagnostics" in built && Array.isArray(built.diagnostics)
    ? built.diagnostics.map(
        ({ line, message }: Diagnostic) => `${line ?? 0}: ${message}`
      )
    : [];

/** Mistakes the type check finds: a kit component's, the SDK's, the language's. */
export const typeMistakes: Record<string, string> = {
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
export const typeErrorsOf = async (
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
export const pagesSaved = async (app: string, files: Record<string, string>) =>
  await savedBuild(
    "pages",
    { app: appIdSchema.parse(app), version: 0, files },
    buildFiles,
    async () => await buildPages(env, files, app)
  );

/** A package that ships its types: its `double` takes a number. */
export const typed = async (): Promise<string> => {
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
export const definitelyTyped = async (): Promise<string> => {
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
export const heavyTypes = async (): Promise<string> => {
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
export const checkedAs = (built: { ok: boolean; diagnostics?: Diagnostic[] }) =>
  (built.diagnostics ?? []).map(
    ({ file, line, column, rule, severity, message }) =>
      `${file ?? "(App)"}:${line ?? 0}:${column ?? 0} ${rule}${severity === "warning" ? ` ${message}` : ""}`
  );

/** `files`' pages built for App `app`'s preview as its gate builds them, type-checked. */
export const previewChecked = async (
  app: string,
  files: Record<string, string>
) =>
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
