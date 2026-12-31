import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { buildPages } from "../src/apps/versions/builds.ts";
import { withFiles } from "./app-definitions.ts";
import {
  appFiles,
  approved,
  chart,
  dates,
  icons,
  packageModuleOf,
  saidOf,
  showing,
  textsIn,
  withPage,
} from "./app-packages-harness.ts";
import { makeLive } from "./live-version.ts";
import { named, publish } from "./npm.ts";
import { builderAsked } from "./package-builder.ts";
import { appWith, calledAs, seal } from "./sealed-apps.ts";

// An App's approved npm packages (app-packages.test.ts), as a build takes
// of them only what the App's code imports: names, what an entry does as
// it loads, cycles of export *, and a build made again only for an entry
// taken anew, or a name anew of an entry not built whole. How the package
// builder bundles them is its own (packages/builder/test/builder.test.ts).

describe("an App's approved packages", () => {
  it("are built down to what the App's pages take of a barrel, a module its package says has no side effects left out, and whole where an entry is small and no barrel, a module its package lists kept", async () => {
    const [date, icon, glyph] = [await dates(), await icons(), named("glyphs")];
    // A barrel: an entry that is nothing but re-exports, too many to
    // take whole.
    const glyphs = Array.from({ length: 40 }, (_, at) => at);
    await publish({
      name: glyph,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { ".": "./index.js" },
        sideEffects: false,
      },
      files: {
        "index.js": glyphs
          .map((at) => `export { default as G${at} } from "./g${at}.js";`)
          .join("\n"),
        ...Object.fromEntries(
          glyphs.map((at) => [
            `g${at}.js`,
            `export default () => "glyph ${at} drawn";`,
          ])
        ),
      },
    });
    const narrowed = withPage(
      showing(`import { format } from ${JSON.stringify(date)};
import { add } from ${JSON.stringify(`${date}/add`)};
import { InboxIcon } from ${JSON.stringify(icon)};
import { G1 } from ${JSON.stringify(glyph)};

const shown = [format(1), add(2), InboxIcon(), G1()];`)
    );
    const fixture = await appWith(narrowed, "Charts");
    await approved(fixture, [date, icon, glyph]);
    const whole = withPage(
      showing(`import * as all from ${JSON.stringify(date)};

const shown = all;`)
    );

    const built = await buildPages(env, narrowed.files, fixture.app);
    const wholly = await buildPages(env, whole.files, fixture.app);
    const drawn =
      (await packageModuleOf(built, fixture.app, narrowed.files, glyph)) ?? "";

    expect({
      dates: textsIn(
        await packageModuleOf(built, fixture.app, narrowed.files, date)
      ),
      add: textsIn(
        await packageModuleOf(built, fixture.app, narrowed.files, `${date}/add`)
      ),
      icons: textsIn(
        await packageModuleOf(built, fixture.app, narrowed.files, icon)
      ),
      glyphs: glyphs.filter((at) => drawn.includes(`glyph ${at} drawn`)),
      whole: textsIn(
        await packageModuleOf(wholly, fixture.app, whole.files, date)
      ),
      // An entry the page doesn't import is nothing to build.
      unimported: textsIn(
        await packageModuleOf(wholly, fixture.app, whole.files, icon)
      ),
    }).toStrictEqual({
      dates: ["formatted", "polyfill kept", "added", "subtracted"],
      add: ["added"],
      icons: ["inbox drawn", "plus drawn", "barrel ran"],
      glyphs: [1],
      whole: ["formatted", "polyfill kept", "added", "subtracted"],
      unimported: [],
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
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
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
    await approved(fixture, [name]);

    const unique = await buildPages(env, page("y").files, fixture.app);
    const ambiguous = await buildPages(env, page("x").files, fixture.app);
    const code =
      (await packageModuleOf(unique, fixture.app, page("y").files, name)) ?? "";

    expect({
      unique: ["y of c", "x of c", "x of d"].filter((text) =>
        code.includes(text)
      ),
      ambiguous: ambiguous.ok,
      // The diagnostics as JSON: the message's quotes escaped. The page's
      // import of the package is where it is refused: its entry built
      // whole gives no name of a cycle that gives it two ways, so that
      // build covers no page taking it, and the builder says why.
      said: saidOf(ambiguous).includes(
        JSON.stringify(
          `"${name}" is approved, but it can't run in a page. The package builder said: ${JSON.stringify(`"${name}" doesn't export "x": two of its modules give one by that name.`)}`
        ).slice(1, -1)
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
      "server/points.ts": `import { v } from "@grasp-os/sdk/app";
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

  it("give a page the classes the stylesheet it imports of them declares, beside Tailwind's, and still refuse a misspelt class", async () => {
    const map = named("map");
    await publish({
      name: map,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        exports: { ".": "./index.js", "./map.css": "./map.css" },
      },
      files: {
        "index.js": 'export const tiles = "tiles";',
        "map.css":
          ".leaflet-container{position:relative}.leaflet-pane:not(.leaflet-zoom-anim){z-index:400}.hljs{color:inherit}",
      },
    });
    const files =
      withPage(`import { createFileRoute } from "@tanstack/react-router";
import ${JSON.stringify(`${map}/map.css`)};

export const Route = createFileRoute("/")({
  component: () => <div className="leaflet-container leaflet-zoom-anim hljs h-[320px] flx">Map</div>,
});
`);
    const fixture = await appWith(files, "Maps");
    await approved(fixture, [map]);

    const built = await buildPages(env, files.files, fixture.app);

    expect({
      built: built.ok,
      refused: ("diagnostics" in built ? built.diagnostics : []).map(
        ({ rule, message }) => [
          rule,
          message.slice(0, message.indexOf(" is not")),
        ]
      ),
    }).toStrictEqual({
      built: false,
      refused: [["design/no-unknown-classes", '"flx"']],
    });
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

  it("build an App's packages again once its code takes an entry of them anew, and never for the same names, or a name anew of an entry built whole", async () => {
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
    await approved(fixture, [date]);
    const before = await builderAsked();
    const counts: number[] = [];
    const builds = async () => {
      const { builds: now } = await builderAsked();
      counts.push(now - before.builds);
    };

    await buildPages(env, page("format").files, fixture.app);
    await builds();
    // Another page, taking the same name.
    await buildPages(
      env,
      withFiles(page("format"), {
        "src/routes/other.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { format } from ${JSON.stringify(date)};

export const Route = createFileRoute("/other")({ component: () => <p>{format(2)}</p> });
`,
      }).files,
      fixture.app
    );
    await builds();
    // A name anew of the entry, which was built whole: that build covers it.
    await buildPages(env, page("format, add").files, fixture.app);
    await builds();
    // An entry anew: built again.
    await buildPages(
      env,
      withFiles(page("format"), {
        "src/routes/other.tsx": `import { createFileRoute } from "@tanstack/react-router";
import { add } from ${JSON.stringify(`${date}/add`)};

export const Route = createFileRoute("/other")({ component: () => <p>{add(2)}</p> });
`,
      }).files,
      fixture.app
    );
    await builds();

    expect(counts).toStrictEqual([1, 1, 1, 2]);
  });
});
