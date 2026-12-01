import { packageModulesFile } from "@grasp-os/compiler";
import type { PageBuild } from "@grasp-os/compiler";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import type { FrameCode } from "../src/page-frame.ts";
import { bundledPages, framedPages } from "../src/pages.ts";
import { platformRunner } from "../src/platform-sandbox.ts";
import { reexported } from "./page-frames.ts";

// A published App's pages run as one module (pages.ts `bundledPages`),
// its preview's as the modules the compiler built: the same compile, and
// each App here must run the same way in both, as a frame runs it, in an
// isolate of its own. What each does as it loads, and what its routes'
// loaders find, is written to one trace, compared whole: the order its
// modules and its approved packages run in, which runs only once an
// `import()` asks, which instance each import gets, what a package that
// throws costs, the names code reads. The approved packages are modules
// as the package builder builds them, handed to the compiler as core
// hands them (`packageModulesFile`).

/** An approved package's built module, by its entry. */
type Packages = Record<string, string>;

/** Writes `text` to the trace. */
const log = (text: string): string =>
  `(globalThis as { trace: string[] }).trace.push(${text});`;

/** The page build the compiler answers, as far as a frame runs it. */
const pageBuildSchema = z.looseObject({
  ok: z.literal(true),
  entry: z.string(),
});

/** App `files` with approved `packages`, built for production and framed, and then bundled as a seal does. */
const builtBoth = async (
  files: Record<string, string>,
  packages: Packages
): Promise<{ modules: FrameCode; bundled: FrameCode }> => {
  const app = `parity-${crypto.randomUUID()}`;
  const answer = await platformRunner(env, app).run("compiler", "build", [
    "pages",
    {
      ...files,
      [packageModulesFile]: JSON.stringify({
        graphHash: "a".repeat(64),
        modules: packages,
        refused: {},
        commonJs: [],
      }),
    },
  ]);
  const { built: answered } = z.object({ built: z.unknown() }).parse(answer);
  const parsed = pageBuildSchema.safeParse(answered);
  if (!parsed.success) {
    throw new Error(`The pages don't build: ${JSON.stringify(answered)}`);
  }
  // SAFETY: the compiler's own answer to a pages build, which built.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const built = parsed.data as PageBuild & { ok: true };
  const framed = await framedPages(env, built, "production");
  const bundled = await bundledPages(env, app, 1, framed);
  return { modules: framed.code, bundled: bundled.code };
};

/** `code`'s modules as a frame's import map and addresses resolve them, in an isolate. */
const isolateModules = (code: FrameCode): Record<string, string> => {
  const modules: Record<string, string> = {};
  for (const [name, js] of Object.entries(code.modules)) {
    modules[`${code.addresses[name] ?? ""}.js`] = js;
  }
  for (const [name, file] of Object.entries(code.kit)) {
    const js = code.kitCode[file];
    if (js !== undefined) {
      modules[`kit-file~${file}.js`] = js;
      modules[name] = reexported(`kit-file~${file}.js`, js);
    }
  }
  return modules;
};

/**
 * What `code`'s page module does as a frame loads it, and then what each
 * of its routes' loaders answers, in the routes' order: one trace.
 */
const traced = async (code: FrameCode): Promise<unknown> => {
  const entry = `${code.addresses[code.entry] ?? ""}.js`;
  const probe = `export default {
  fetch: async () => {
    globalThis.trace = [];
    const { routeTree } = await import("./${entry}");
    const started = [...globalThis.trace];
    const routes = [];
    const walk = (route) => {
      routes.push(route);
      for (const child of Object.values(route.children ?? {})) walk(child);
    };
    walk(routeTree);
    const loaded = [];
    for (const route of routes) {
      const id = route.options?.id ?? "__root__";
      loaded.push([id, route.options?.component?.name ?? null]);
      if (route.options?.loader) {
        loaded.push(await route.options.loader({}).catch((error) => "threw " + error.message));
      }
    }
    return Response.json({ started, loaded, trace: globalThis.trace });
  },
};`;
  const worker = env.LOADER.load({
    compatibilityDate,
    mainModule: "probe.js",
    modules: {
      ...Object.fromEntries(
        Object.entries(isolateModules(code)).map(([name, js]) => [name, { js }])
      ),
      "probe.js": probe,
    },
    globalOutbound: null,
  });
  const response = await worker.getEntrypoint().fetch("https://probe/");
  return await response.json();
};

/** A route at `path` whose component is `Page`, with `options` and `imports`. */
const route = (path: string, options = "", imports = ""): string =>
  `import { createFileRoute } from "@tanstack/react-router";
${imports}
function Page() {
  return <p>${path}</p>;
}
export const Route = createFileRoute("${path}")({ component: Page${options} });
`;

/** Approved packages that write to the trace as they load. */
const packages: Packages = {
  "reads-setup": `globalThis.trace.push("reads-setup sees " + (globalThis.setUp ?? "nothing"));
export const seen = globalThis.setUp ?? "nothing";`,
  first: `globalThis.trace.push("first"); export const first = 1;`,
  second: `globalThis.trace.push("second"); export const second = 2;`,
  shared: `globalThis.trace.push("shared"); export const counter = { n: 0 };`,
  "lazy-only": `globalThis.trace.push("lazy-only"); export const lazy = "lazy";`,
  throws: `globalThis.trace.push("throws"); throw new Error("the package broke");`,
  names: `const named = "named"; const dashed = "dashed"; const constant = 5;
export default "default"; export { named, dashed as "a-b", constant };`,
  more: `export const more = "more"; export function Helper() {}`,
};

const files: Record<string, string> = {
  "src/lib/setup.ts": `${log('"setup"')}
(globalThis as { setUp?: string }).setUp = "set";
export {};
`,
  "src/lib/after.ts": `${log('"after"')}\nexport const after = 1;\n`,
  "src/lib/one.ts": `import { first } from "first";
import { counter } from "shared";

counter.n += 1;
${log('"one"')}
export const one = { first, counter };
`,
  "src/lib/two.ts": `import { second } from "second";
import { counter } from "shared";

counter.n += 1;
${log('"two"')}
export const two = { second, counter };
`,
  "src/lib/widget.ts": `import "throws";

export const widget = "never";
`,
  "src/lib/flaky.ts": `${log('"flaky"')}
if ((globalThis as { failNow?: boolean }).failNow) {
  throw new Error("the module broke");
}
export const flaky = "flaky";
`,
  "src/lib/lazy.ts": `${log('"lazy app module"')}\nexport const box = { id: "box" };\n`,
  "src/lib/names.ts": `export function Foo() {
  return 1;
}
export class Bar {}
export const baz = () => 0;
export class ValidationError extends Error {
  override name = this.constructor.name;
}
`,
  "src/lib/ping.ts": `import { pong } from "./pong";

export const ping = (n: number): string => (n === 0 ? "ping" : pong(n - 1));
`,
  "src/lib/pong.ts": `import { ping } from "./ping";

export const pong = (n: number): string => (n === 0 ? "pong" : ping(n - 1));
`,
  "src/lib/s1.ts": `${log('"s1"')}\nexport {};\n`,
  "src/lib/s2.ts": `${log('"s2"')}\nexport {};\n`,
  "src/routes/index.tsx": route(
    "/",
    `,
  loader: async () => ({
    seen,
    after,
    one: one.counter.n,
    two: two.counter.n,
    same: one.counter === two.counter,
    names: [Foo.name, Bar.name, baz.name, new ValidationError("x").name],
    cycle: ping(3),
  })`,
    `import "../lib/s1";
import "../lib/s2";
import "../lib/setup";
import { seen } from "reads-setup";
import { after } from "../lib/after";
import { one } from "../lib/one";
import { two } from "../lib/two";
import { Foo, Bar, baz, ValidationError } from "../lib/names";
import { ping } from "../lib/ping";`
  ),
  "src/routes/later.tsx": route(
    "/later",
    `,
  loader: async () => {
    const before = [...(globalThis as { trace: string[] }).trace];
    const { lazy } = await import("lazy-only");
    const shared = await import("shared");
    const again = await import("../lib/lazy");
    const box = (await import("../lib/lazy")).box;
    return { before, lazy, counter: shared.counter.n, same: again.box === box };
  }`
  ),
  "src/routes/broken.tsx": route(
    "/broken",
    `,
  loader: async () => {
    const tries: string[] = [];
    for (const _ of [1, 2]) {
      tries.push(await import("../lib/widget").then(() => "loaded", (error: Error) => error.message));
    }
    (globalThis as { failNow?: boolean }).failNow = true;
    for (const _ of [1, 2]) {
      tries.push(await import("../lib/flaky").then(() => "loaded", (error: Error) => error.message));
    }
    return tries;
  }`
  ),
  "src/routes/names.tsx": route(
    "/names",
    `,
  loader: async () => ({
    value: Named,
    named,
    dashed,
    constant,
    keys: Object.keys(all).toSorted(),
    reexported: [more, typeof Helper],
  })`,
    `import Named, { named, "a-b" as dashed, constant } from "names";
import * as all from "names";
import type { Unused } from "names";
import { more, Helper } from "../lib/more";

export type Kept = Unused;`
  ),
  "src/lib/more.ts": `export * from "more";\n`,
};

/** Top-level await: an App module's, and a package's reached both statically and by an `import()`. */
const awaiting: Packages = {
  awaits: `globalThis.trace.push("awaits starts");
await Promise.resolve();
globalThis.trace.push("awaits ends");
export const awaited = { id: "awaited" };`,
};

const awaitingFiles: Record<string, string> = {
  "src/lib/late.ts": `import { awaited } from "awaits";

${log('"late sees " + awaited.id')}
export const late = awaited;
`,
  "src/lib/ticks.ts": `await Promise.resolve();
${log('"ticks"')}
export const ticks = 1;
`,
  "src/routes/index.tsx": route(
    "/",
    `,
  loader: async () => {
    const { late } = await import("../lib/late");
    return { ticks, same: late === awaited };
  }`,
    `import { awaited } from "awaits";
import { ticks } from "../lib/ticks";`
  ),
};

describe("a published App's bundle", { timeout: 120_000 }, () => {
  it("runs as its preview's modules do: the order of its modules and packages, what loads only on import(), each instance, what a package that throws costs, and the names code reads", async () => {
    const { modules, bundled } = await builtBoth(files, packages);
    const preview = await traced(modules);

    expect({
      bundled: await traced(bundled),
      // The App's own code in one module, each package a module of its own.
      own: Object.keys(bundled.modules).filter((name) =>
        name.startsWith("app~")
      ),
    }).toStrictEqual({ bundled: preview, own: [bundled.entry] });
    // What the preview did, so the comparison is of something.
    const started = [
      "s1",
      "s2",
      "setup",
      "reads-setup sees set",
      "after",
      "first",
      "shared",
      "one",
      "second",
      "two",
    ];
    expect(preview).toStrictEqual({
      started,
      loaded: [
        ["__root__", null],
        ["/", "Page"],
        {
          seen: "set",
          after: 1,
          // One package instance, which both modules counted on.
          one: 2,
          two: 2,
          same: true,
          names: ["Foo", "Bar", "baz", "ValidationError"],
          cycle: "pong",
        },
        ["/broken", "Page"],
        [
          "the package broke",
          "the package broke",
          "the module broke",
          "the module broke",
        ],
        ["/later", "Page"],
        {
          before: [...started, "throws", "flaky"],
          lazy: "lazy",
          counter: 2,
          same: true,
        },
        ["/names", "Page"],
        {
          value: "default",
          named: "named",
          dashed: "dashed",
          constant: 5,
          keys: ["a-b", "constant", "default", "named"],
          reexported: ["more", "function"],
        },
      ],
      trace: [...started, "throws", "flaky", "lazy-only", "lazy app module"],
    });
  });

  it("waits for top-level await as its preview's modules do, a package reached both statically and by an import() run once", async () => {
    const { modules, bundled } = await builtBoth(awaitingFiles, awaiting);
    const preview = await traced(modules);

    await expect(traced(bundled)).resolves.toStrictEqual(preview);
    expect(preview).toMatchObject({
      started: ["awaits starts", "awaits ends", "ticks"],
      trace: ["awaits starts", "awaits ends", "ticks", "late sees awaited"],
    });
  });
});
