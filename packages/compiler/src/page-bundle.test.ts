import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { addressModules } from "@grasp-os/shared/module-addresses";
import { parse } from "es-module-lexer/js";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { esbuildInNode } from "./esbuild-node.ts";
import { bundlePages } from "./page-bundle.ts";
import type { PageBundle, PageModules } from "./page-bundle.ts";

// A published App's pages as the bundler seals them, from the modules the
// compiler makes of each file. What can go wrong, first: a page that runs
// otherwise once bundled (an export renamed, a lazy route loaded at once
// or never), an import of the kit or a package's file pulled in or
// rewritten (the frame's import map and their integrity then miss it), a
// build that bundles differently each time (its artifact, what an admin
// approves, would change), and App code that names something else to
// read (only the modules handed in are read).

/** A package file's address: a file of the builder's, never the App's. */
const packageAddress = "a".repeat(64);

/** The kit's React, by its flat name, as the frame's import map names it. */
const kitReact = "kit~react.js";

const helpers = Array.from({ length: 12 }, (_, at) => at);

/**
 * An App's pages as the compiler hands them over: a route tree importing
 * twelve components and helpers and a lazy route, the kit's React and an
 * approved package's entry, each module by flat name, then addressed as
 * the compiler addresses them.
 */
const compiled = async (): Promise<PageModules> => {
  const sources: Record<string, string> = {
    "app~routeTree.gen.js": [
      ...helpers.map(
        (at) => `import { part${at} } from "app~components~part${at}.js";`
      ),
      `import { format } from "pkg~format.js";`,
      `import { createElement } from "${kitReact}";`,
      `export const routes = [${helpers.map((at) => `part${at}()`).join(", ")}];`,
      `export const lazy = () => import("app~pages~report.js");`,
      `export const element = () => createElement("p", null, format(routes.length));`,
      `export default routes;`,
    ].join("\n"),
    ...Object.fromEntries(
      helpers.map((at) => [
        `app~components~part${at}.js`,
        `import { shared } from "app~lib~shared.js";\nexport const part${at} = () => shared(${at});\nexport const dropped${at} = () => ${at};\n`,
      ])
    ),
    "app~lib~shared.js": `export const shared = (value) => \`part \${value}\`;\n`,
    "app~pages~report.js": `import { shared } from "app~lib~shared.js";\nimport { format } from "pkg~format.js";\nexport default () => format(shared("report"));\n`,
  };
  const { modules, addresses } = await addressModules(sources, {
    "pkg~format.js": packageAddress,
  });
  return { modules, addresses, entry: "app~routeTree.gen.js" };
};

/** Every import of `code`: its specifier, and whether it is an `import()`. */
const importsOf = (code: string): { name: string; dynamic: boolean }[] =>
  parse(code)[0].flatMap(({ specifier, type }) =>
    typeof specifier === "string"
      ? [{ name: specifier, dynamic: type === "dynamic" }]
      : []
  );

/** `pages` bundled, as `bundlePages` bundles pages it doesn't fail. */
const bundled = async (pages: PageModules): Promise<PageModules> => {
  const bundle: PageBundle = await bundlePages(pages, esbuildInNode);
  if (!bundle.ok) {
    throw new Error(`The pages failed: ${bundle.refusals.join("; ")}`);
  }
  return bundle;
};

const dirs: string[] = [];

/** What a bundled or unbundled entry exports, as `run` calls it. */
interface Entry {
  default: unknown;
  lazy: () => Promise<{ default: () => unknown }>;
  element: () => unknown;
}

/** Whether `loaded`, an imported module, is an entry `run` can call. */
const isEntry = (loaded: unknown): loaded is Entry =>
  typeof loaded === "object" &&
  loaded !== null &&
  typeof Reflect.get(loaded, "lazy") === "function" &&
  typeof Reflect.get(loaded, "element") === "function";

/**
 * What `pages`' entry exports once loaded, each module at its address in
 * a directory of its own as the frame loads it, the package's file beside
 * them and the kit's React a stand-in: the routes, the lazy route's
 * default, and what the element renders.
 */
const run = async (
  pages: PageModules
): Promise<{ routes: unknown; report: unknown; element: unknown }> => {
  const dir = mkdtempSync(path.join(tmpdir(), "grasp-page-bundle-"));
  dirs.push(dir);
  const kit = path.join(dir, "kit-react.js");
  writeFileSync(
    kit,
    `export const createElement = (tag, props, text) => \`<\${tag}>\${text}</\${tag}>\`;\n`
  );
  writeFileSync(
    path.join(dir, `${packageAddress}.js`),
    `export const format = (value) => \`[\${value}]\`;\n`
  );
  for (const [name, code] of Object.entries(pages.modules)) {
    writeFileSync(
      path.join(dir, `${pages.addresses[name]}.js`),
      code.replaceAll(kitReact, "./kit-react.js")
    );
  }
  const entry: unknown = await import(
    pathToFileURL(path.join(dir, `${pages.addresses[pages.entry]}.js`)).href
  );
  if (!isEntry(entry)) {
    throw new Error("The entry exports no routes");
  }
  const report = await entry.lazy();
  return {
    routes: entry.default,
    report: report.default(),
    element: entry.element(),
  };
};

describe("bundling an App's published pages", () => {
  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("collapses many modules into an entry and a lazy route's chunk", async () => {
    const pages = await compiled();
    const bundle = await bundled(pages);
    const chunks = new Set(
      Object.values(bundle.addresses).map((address) => `./${address}.js`)
    );
    // The lazy route stays an `import()` of a chunk of its own.
    const lazy = importsOf(bundle.modules[pages.entry] ?? "").filter(
      ({ dynamic }) => dynamic
    );
    const all = Object.values(bundle.modules).join("\n");
    expect({
      before: Object.keys(pages.modules).length,
      few: Object.keys(bundle.modules).length <= 3,
      entry: bundle.entry,
      addressed: Object.keys(bundle.addresses).toSorted(),
      lazy: lazy.map(({ name }) => chunks.has(name)),
      // Tree-shaken and minified: what nothing uses is gone.
      dropped: all.includes("dropped3"),
      smaller: all.length < Object.values(pages.modules).join("\n").length,
    }).toStrictEqual({
      before: 15,
      few: true,
      entry: pages.entry,
      addressed: Object.keys(bundle.modules).toSorted(),
      lazy: [true],
      dropped: false,
      smaller: true,
    });
  });

  it("runs as the unbundled pages run", async () => {
    const pages = await compiled();
    const [before, after] = [await run(pages), await run(await bundled(pages))];
    expect(after).toStrictEqual(before);
    expect(after.element).toBe("<p>[12]</p>");
    expect(after.report).toBe("[part report]");
  });

  it("leaves the kit's imports and the packages' files as they are", async () => {
    const bundle = await bundled(await compiled());
    const own = new Set(
      Object.values(bundle.addresses).map((address) => `./${address}.js`)
    );
    const outside = Object.values(bundle.modules)
      .flatMap((code) => importsOf(code))
      .map(({ name }) => name)
      .filter((name) => !own.has(name));
    expect(new Set(outside)).toStrictEqual(
      new Set([kitReact, `./${packageAddress}.js`])
    );
  });

  it("bundles the same pages to the same chunks every time", async () => {
    const pages = await compiled();
    const [first, second] = await Promise.all([
      bundlePages(pages, esbuildInNode),
      bundlePages(pages, esbuildInNode),
    ]);
    expect(second).toStrictEqual(first);
  });

  it("reads no module but those it is handed", async () => {
    const pages = await compiled();
    const hostile: PageModules = {
      ...pages,
      modules: {
        ...pages.modules,
        [pages.entry]: `import secret from "../../../etc/passwd";\nimport other from "./${"b".repeat(64)}.js";\nexport default [secret, other];\n`,
      },
    };
    const bundle = await bundled(hostile);
    const imported = importsOf(bundle.modules[pages.entry] ?? "").map(
      ({ name }) => name
    );
    expect(imported).toStrictEqual([
      "../../../etc/passwd",
      `./${"b".repeat(64)}.js`,
    ]);
  });

  it("answers pages it can't bundle with esbuild's messages, naming their modules by their flat names, never their addresses", async () => {
    const pages = await compiled();
    const shared = pages.addresses["app~lib~shared.js"] ?? "";
    const broken: PageModules = {
      ...pages,
      modules: {
        ...pages.modules,
        [pages.entry]: `import { missing } from "./${shared}.js";\nexport default missing;\n`,
      },
    };
    const bundle = await bundlePages(broken, esbuildInNode);
    const refusals = bundle.ok ? [] : bundle.refusals;

    expect({
      ok: bundle.ok,
      named: refusals.some(
        (refusal) =>
          refusal.includes(pages.entry) &&
          refusal.includes("app~lib~shared.js") &&
          refusal.includes("missing")
      ),
      addressed: refusals.some((refusal) => /[0-9a-f]{64}/u.test(refusal)),
    }).toStrictEqual({ ok: false, named: true, addressed: false });
  });
});
