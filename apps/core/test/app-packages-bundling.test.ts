import { packageLimits } from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { cacheKeyOf } from "../src/build-cache.ts";
import { buildPages } from "../src/pages.ts";
import { withFiles } from "./app-definitions.ts";
import {
  appFiles,
  approved,
  barrel,
  chart,
  dates,
  icons,
  numbered,
  packageModuleOf,
  saidAt,
  saidOf,
  showing,
  takenWhole,
  taking,
  textsIn,
  withPage,
} from "./app-packages-harness.ts";
import { makeLive } from "./live-version.ts";
import { named, publish } from "./npm.ts";
import { appWith, calledAs, seal } from "./sealed-apps.ts";

// An App's approved npm packages (app-packages.test.ts), as a build takes
// of them only what the App's code imports: side effects, barrels, cycles
// of export * and the limits an entry is built past.

describe("an App's approved packages", () => {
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

    const byName = await buildPages(env, taking(name, "v7").files, fixture.app);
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
});
