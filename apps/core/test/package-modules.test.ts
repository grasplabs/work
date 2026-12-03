import type { PackageTarget } from "@grasp-os/compiler";
import { actorOf } from "@grasp-os/shared/audit";
import { entryLoads, tooLargeSentence } from "@grasp-os/shared/packages";
import type { PackageImports } from "@grasp-os/shared/packages";
import { compatibilityDate } from "@grasp-os/shared/runtime";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";

import { createApp } from "../src/apps.ts";
import { buildCachePrefix } from "../src/build-cache.ts";
import { buildPackages } from "../src/packages/build.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { codeOf } from "./built-packages.ts";
import { named, publish } from "./npm.ts";
import type { Published } from "./npm.ts";
import { person } from "./sealed-apps.ts";
import { unique } from "./sign-in.ts";

// Each package an App uses is built on its own (packages/build.ts), its
// imports of the others pointed at their builds' files. These run what
// the builds make, as a page or an App's server loads it, and check it
// does what one bundle of all of them would: names re-exported through
// an `export *` of another package, live; a `require()` of another
// package run only when called, round a cycle too; an entry run only
// where it is imported, in the order it is; a module Node runs as an ES
// module reading a CommonJS default as Node does; two versions of a
// package two instances.

/** An ES module package `name` of `files` (`index.js` its main), depending on `dependencies`. */
const esm = (
  name: string,
  files: Record<string, string>,
  manifest: Record<string, unknown> = {}
): Published => ({
  name,
  version: "1.0.0",
  manifest: { type: "module", main: "index.js", license: "MIT", ...manifest },
  files,
});

/** A CommonJS package `name` whose `index.js` is `code`. */
const commonJs = (
  name: string,
  code: string,
  manifest: Record<string, unknown> = {}
): Published => ({
  name,
  version: "1.0.0",
  manifest: { main: "index.js", license: "MIT", ...manifest },
  files: { "index.js": code },
});

/** `names` at `^1.0.0`, as a package.json depends on them. */
const onThe = (...names: string[]): Record<string, string> =>
  Object.fromEntries(names.map((name) => [name, "^1.0.0"]));

/**
 * The App's packages `asking` (each at `^1.0.0`, or at its range), asked
 * for and approved in a new App, its `entries` among them, built for
 * `target`, the App's code taking `imports` of them.
 */
const builtFor = async (
  asking: Record<string, string>,
  imports: PackageImports,
  target: PackageTarget = "worker",
  buildEnv: typeof env = env
) => {
  const builder = await person("builder");
  const { id: app } = await createApp(env, builder, { name: `m-${unique()}` });
  const request = await resolveDependencies(env, builder, {
    app,
    purpose: "Show the quarter's totals.",
    dependencies: Object.entries(asking).map(([name, range]) => ({
      name,
      range,
    })),
    entries: Object.keys(imports),
  });
  await decideDependency(env, builder, request.id, {
    approved: true,
    graphHash: request.graphHash,
  });
  const build = async (
    on: typeof env = buildEnv,
    cached = false,
    taken: PackageImports = imports
  ) =>
    await buildPackages(
      on,
      actorOf(builder),
      { type: "app", id: app },
      request.graphHash,
      target,
      () => taken,
      cached
    );
  return { built: await build(), build };
};

/**
 * What `expression` evaluates to in a fresh isolate where the App's
 * modules of `built` load as a page or an App's server loads them: each
 * of `entries` imported in that order, as `m0`, `m1`…, and every file of
 * the packages built beside them, each importing an entry file its
 * package's one module holds as that module.
 */
const ran = async (
  built: {
    modules: Record<string, string>;
    chunks: Record<string, string>;
    aliases: Record<string, string>;
  },
  entries: readonly string[],
  expression: string
): Promise<unknown> => {
  // An entry file its package's one module holds is that module, as a
  // page build points it.
  const pointed = (js: string): string =>
    js.replaceAll(/"\.\/(?<file>~[A-Z0-9]+\.js)"/gu, (whole, file: string) =>
      Object.hasOwn(built.aliases, file)
        ? JSON.stringify(`./${built.aliases[file] ?? file}`)
        : whole
    );
  const modules: Record<string, { js: string }> = Object.fromEntries(
    Object.entries(built.chunks).map(([file, js]) => [
      file,
      { js: pointed(js) },
    ])
  );
  for (const [at, entry] of entries.entries()) {
    modules[`entry${at}.js`] = { js: pointed(built.modules[entry] ?? "") };
  }
  const probe = `${entries.map((_, at) => `import * as m${at} from "./entry${at}.js";`).join("\n")}
export default {
  fetch: async () => {
    try {
      return Response.json({ value: await (async () => ${expression})() });
    } catch (error) {
      return Response.json({ threw: String(error) });
    }
  },
};`;
  const worker = env.LOADER.load({
    compatibilityDate,
    mainModule: "probe.js",
    modules: { ...modules, "probe.js": { js: probe } },
    globalOutbound: null,
  });
  const response = await worker.getEntrypoint().fetch("https://probe/");
  return await response.json();
};

/**
 * Modules `prefix1.js`… `prefix5.js`, each exporting `prefix<n>`, which
 * takes `next<n>` of package `other`: one link of a chain of names two
 * packages take of each other.
 */
const chain = (
  other: string,
  prefix: string,
  next: string
): Record<string, string> =>
  Object.fromEntries(
    [1, 2, 3, 4, 5].map((at) => [
      `${prefix}${at}.js`,
      `import { ${next}${at} } from ${JSON.stringify(other)};\nexport const ${prefix}${at} = () => ${next}${at};`,
    ])
  );

/**
 * `env` whose package builder's builds stop over memory, as the runtime
 * says it, the first `stops` times one is asked for; `calls` counts the
 * builds asked for.
 */
const stoppingBuilds = (stops: number) => {
  const counts = { calls: 0, stops };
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
                        counts.calls += 1;
                        if (counts.stops > 0) {
                          counts.stops -= 1;
                          throw new Error("Worker exceeded memory limit.");
                        }
                        const built: unknown = await Reflect.apply(
                          value,
                          entrypoint,
                          called
                        );
                        return built;
                      }
                    : value;
                },
              })
          : Reflect.get(target, property),
    });
  return {
    counts,
    stopping: {
      ...env,
      LOADER: {
        get: (worker, code) => env.LOADER.get(worker, code),
        load: (code) =>
          Object.hasOwn(code.modules, "package-builder.js")
            ? builderOf(env.LOADER.load(code))
            : env.LOADER.load(code),
      } satisfies WorkerLoader,
    },
  };
};

describe("an App's packages, each built on its own", () => {
  it("take a name another package re-exports through its export * from that package by name: its build cut to the names taken, the name live as it changes", async () => {
    const [own, star] = [named("starred"), named("star")];
    await publish(
      esm(
        star,
        {
          "index.js":
            'export let count = 0;\nexport function inc() { count += 1; }\nexport const unused = () => "never taken";',
        },
        { sideEffects: false }
      )
    );
    await publish(
      esm(
        own,
        {
          // A barrel: its own names from modules of their own, the rest
          // from the other package.
          "index.js": `export * from ${JSON.stringify(star)};\nexport { mine } from "./mine.js";`,
          "mine.js": 'export const mine = "mine";',
        },
        { sideEffects: false, dependencies: onThe(star) }
      )
    );

    const { built } = await builtFor(onThe(own), {
      [own]: ["count", "inc", "mine"],
    });

    expect({
      ran: await ran(built, [own], "(m0.inc(), [m0.count, m0.mine])"),
      cut: Object.values(built.chunks).some((code) =>
        code.includes("never taken")
      ),
    }).toStrictEqual({ ran: { value: [1, "mine"] }, cut: false });
  });

  it("take of another package only the names a package reads off its namespace (import * as), as one bundle would", async () => {
    const [shapes, area] = [named("shapes"), named("area")];
    await publish(
      esm(
        shapes,
        {
          "index.js":
            'export const square = (n) => n * n;\nexport const cube = () => "a cube never read";',
        },
        { sideEffects: false }
      )
    );
    await publish(
      esm(
        area,
        {
          "index.js": `import * as shapes from ${JSON.stringify(shapes)};\nexport const area = (n) => shapes.square(n);`,
        },
        { dependencies: onThe(shapes) }
      )
    );

    const { built } = await builtFor(onThe(area), { [area]: ["area"] });

    expect({
      ran: await ran(built, [area], "m0.area(3)"),
      cube: Object.values(built.chunks).some((code) =>
        code.includes("a cube never read")
      ),
    }).toStrictEqual({ ran: { value: 9 }, cube: false });
  });

  it("run a package another requires only when require() is called: one that throws as it loads, required inside a try, leaves the App working", async () => {
    const [failing, guarded] = [named("failing"), named("guarded")];
    await publish(commonJs(failing, 'throw new Error("fails as it loads");'));
    await publish(
      commonJs(
        guarded,
        `let found;\ntry { require(${JSON.stringify(failing)}); found = "loaded"; } catch (error) { found = "caught: " + error.message; }\nexports.found = found;`,
        { dependencies: onThe(failing) }
      )
    );

    const { built } = await builtFor(onThe(guarded), { [guarded]: ["found"] });

    await expect(ran(built, [guarded], "m0.found")).resolves.toStrictEqual({
      value: "caught: fails as it loads",
    });
  });

  it("run two CommonJS packages that require each other as they load: each gets the other's exports so far, as in Node", async () => {
    const [first, second] = [named("first-cjs"), named("second-cjs")];
    await publish(
      commonJs(
        first,
        `exports.one = 1;\nconst second = require(${JSON.stringify(second)});\nexports.sum = () => exports.one + second.two;\nexports.seen = second.seen;`,
        { dependencies: onThe(second) }
      )
    );
    await publish(
      commonJs(
        second,
        `exports.two = 2;\nconst first = require(${JSON.stringify(first)});\nexports.seen = first.one;`,
        { dependencies: onThe(first) }
      )
    );

    const { built } = await builtFor(onThe(first), {
      [first]: ["seen", "sum"],
    });

    await expect(
      ran(built, [first], "[m0.sum(), m0.seen]")
    ).resolves.toStrictEqual({
      value: [3, 1],
    });
  });

  it("run two ES module packages that import each other", async () => {
    const [ping, pong] = [named("ping"), named("pong")];
    await publish(
      esm(
        ping,
        {
          "index.js": `import { pong } from ${JSON.stringify(pong)};\nexport const ping = (n) => (n > 0 ? pong(n - 1) : "ping");`,
        },
        { dependencies: onThe(pong) }
      )
    );
    await publish(
      esm(
        pong,
        {
          "index.js": `import { ping } from ${JSON.stringify(ping)};\nexport const pong = (n) => (n > 0 ? ping(n - 1) : "pong");`,
        },
        { dependencies: onThe(ping) }
      )
    );

    const { built } = await builtFor(onThe(ping), { [ping]: ["ping"] });

    await expect(
      ran(built, [ping], "[m0.ping(3), m0.ping(4)]")
    ).resolves.toStrictEqual({
      value: ["pong", "ping"],
    });
  });

  it("run a package's entries only where they are imported, in the order they are: one imported for what it does first, one another page takes never", async () => {
    const name = named("polyfilled");
    await publish(
      esm(
        name,
        {
          "index.js":
            'globalThis.ran = [...(globalThis.ran ?? []), "main sees " + String(globalThis.filled)];\nexport const main = 1;',
          "polyfill.js":
            'globalThis.filled = "filled";\nglobalThis.ran = [...(globalThis.ran ?? []), "polyfill"];',
          "other.js":
            'globalThis.ran = [...(globalThis.ran ?? []), "other"];\nexport const other = 2;',
        },
        {
          exports: {
            ".": "./index.js",
            "./polyfill": "./polyfill.js",
            "./other": "./other.js",
          },
        }
      )
    );

    const { built } = await builtFor(onThe(name), {
      [`${name}/polyfill`]: [entryLoads],
      [name]: ["main"],
      // Taken by another page, which this one isn't.
      [`${name}/other`]: ["other"],
    });

    await expect(
      ran(built, [`${name}/polyfill`, name], "globalThis.ran")
    ).resolves.toStrictEqual({ value: ["polyfill", "main sees filled"] });
  });

  it("build a package that says it has no side effects as one module for every entry taken, its entries' names apart, another package's import of each pointed at it", async () => {
    const [shared, user] = [named("one-module"), named("one-module-user")];
    await publish(
      esm(
        shared,
        {
          "index.js":
            'export default "the root";\nexport const $$62$x = "a root name like a subpath\'s";',
          "a.js": 'export default "a";\nexport const x = "a\'s x";',
          "b.js": 'export default "b";\nexport const x = "b\'s x";',
        },
        {
          sideEffects: false,
          exports: { ".": "./index.js", "./a": "./a.js", "./b": "./b.js" },
        }
      )
    );
    await publish(
      esm(
        user,
        {
          "index.js": `import a, { x as ax } from ${JSON.stringify(`${shared}/a`)};\nimport b, { x as bx } from ${JSON.stringify(`${shared}/b`)};\nexport const seen = [a, ax, b, bx];`,
        },
        { dependencies: onThe(shared) }
      )
    );

    const { built } = await builtFor(onThe(shared, user), {
      [shared]: ["$$62$x", "default"],
      [`${shared}/a`]: ["default", "x"],
      [user]: ["seen"],
    });
    const holders = new Set(Object.values(built.aliases));

    expect({
      ran: await ran(
        built,
        [shared, `${shared}/a`, user],
        "[m0.default, m0.$$62$x, m1.default, m1.x, m2.seen]"
      ),
      // The root, a and b, which the other package imports: one module.
      held: Object.keys(built.aliases).length,
      modules: holders.size,
    }).toStrictEqual({
      ran: {
        value: [
          "the root",
          "a root name like a subpath's",
          "a",
          "a's x",
          ["a", "a's x", "b", "b's x"],
        ],
      },
      held: 3,
      modules: 1,
    });
  });

  it("give an entry of its own, run only where imported, to one that reaches a module its package lists with side effects, and to a CommonJS one", async () => {
    const name = named("listed");
    await publish({
      name,
      version: "1.0.0",
      manifest: {
        type: "module",
        license: "MIT",
        sideEffects: ["./register.js"],
        exports: {
          ".": "./index.js",
          "./plain": "./plain.js",
          "./required": "./required.cjs",
        },
      },
      files: {
        "register.js":
          'globalThis.ran = [...(globalThis.ran ?? []), "registered"];',
        "index.js": 'import "./register.js";\nexport const root = 1;',
        "plain.js": "export const plain = 2;",
        "required.cjs":
          'globalThis.ran = [...(globalThis.ran ?? []), "required"];\nexports.required = 3;',
      },
    });

    const { built } = await builtFor(onThe(name), {
      [name]: ["root"],
      [`${name}/plain`]: ["plain"],
      [`${name}/required`]: ["required"],
    });

    expect({
      // A page importing only the free entry runs neither of the others.
      ran: await ran(
        built,
        [`${name}/plain`],
        "[m0.plain, globalThis.ran ?? []]"
      ),
      // Only the free entry is held by the package's one module.
      held: Object.keys(built.aliases).length,
    }).toStrictEqual({ ran: { value: [2, []] }, held: 1 });
  });

  it("make the same files every time it builds the same graph, a package's one module and its entries' chunks among them", async () => {
    const [shared, split, user] = [
      named("same-shared"),
      named("same-split"),
      named("same-user"),
    ];
    await publish(
      esm(
        shared,
        {
          "index.js": 'export const root = "root";',
          "a.js": 'export const a = "a";',
        },
        {
          sideEffects: false,
          exports: { ".": "./index.js", "./a": "./a.js" },
        }
      )
    );
    await publish(
      esm(
        split,
        {
          "common.js": 'export const common = (n) => "common " + n;',
          "x.js":
            'import { common } from "./common.js";\nexport const x = common("x");',
          "y.js":
            'import { common } from "./common.js";\nexport const y = common("y");\nexport const later = async () => (await import("./late.js")).late;',
          "late.js": 'export const late = "late";',
        },
        { exports: { "./x": "./x.js", "./y": "./y.js" } }
      )
    );
    await publish(
      esm(
        user,
        {
          "index.js": `import { a } from ${JSON.stringify(`${shared}/a`)};\nimport { x } from ${JSON.stringify(`${split}/x`)};\nexport const both = () => a + x;`,
        },
        { dependencies: onThe(shared, split) }
      )
    );

    const { built, build } = await builtFor(onThe(shared, split, user), {
      [shared]: ["root"],
      [`${split}/y`]: ["later", "y"],
      [user]: ["both"],
    });
    const again = await build();

    expect({
      same: [again.modules, again.chunks, again.aliases],
      held: Object.keys(built.aliases).length > 0,
      chunked: Object.keys(built.chunks).some((file) => file.startsWith("~C")),
    }).toStrictEqual({
      same: [built.modules, built.chunks, built.aliases],
      held: true,
      chunked: true,
    });
  });

  it("give a module Node runs as an ES module (.mjs) a CommonJS package's module.exports as its default, and a plain ES module the default the package says it has", async () => {
    const [compiled, node, plainEsm] = [
      named("compiled"),
      named("node-esm"),
      named("plain-esm"),
    ];
    await publish(
      commonJs(
        compiled,
        'Object.defineProperty(exports, "__esModule", { value: true });\nexports.default = "the compiled default";\nexports.other = 1;'
      )
    );
    const reading = `import value from ${JSON.stringify(compiled)};\nexport const read = typeof value === "object" ? "module.exports" : value;`;
    await publish({
      name: node,
      version: "1.0.0",
      manifest: {
        main: "index.mjs",
        license: "MIT",
        dependencies: onThe(compiled),
      },
      files: { "index.mjs": reading },
    });
    await publish(
      esm(plainEsm, { "index.js": reading }, { dependencies: onThe(compiled) })
    );

    const { built } = await builtFor(onThe(node, plainEsm), {
      [node]: ["read"],
      [plainEsm]: ["read"],
    });

    await expect(
      ran(built, [node, plainEsm], "[m0.read, m1.read]")
    ).resolves.toStrictEqual({
      value: ["module.exports", "the compiled default"],
    });
  });

  it("give two packages that depend on two versions of one package two instances of it, whose code is the same", async () => {
    const [shared, older, newer] = [
      named("versioned"),
      named("older"),
      named("newer"),
    ];
    for (const version of ["1.0.0", "2.0.0"]) {
      // oxlint-disable-next-line no-await-in-loop -- one version after the other
      await publish({
        ...esm(shared, { "index.js": "export const state = {};" }),
        version,
      });
    }
    await publish(
      esm(
        older,
        {
          "index.js": `export { state as olderState } from ${JSON.stringify(shared)};`,
        },
        { dependencies: { [shared]: "^1.0.0" } }
      )
    );
    await publish(
      esm(
        newer,
        {
          "index.js": `export { state as newerState } from ${JSON.stringify(shared)};`,
        },
        { dependencies: { [shared]: "^2.0.0" } }
      )
    );

    const { built } = await builtFor(onThe(older, newer), {
      [older]: ["olderState"],
      [newer]: ["newerState"],
    });

    await expect(
      ran(built, [older, newer], "m0.olderState === m1.newerState")
    ).resolves.toStrictEqual({ value: false });
  });

  it("run an ES module package a CommonJS one requires in a page only when require() is called", async () => {
    const [lazy, user] = [named("lazy-esm"), named("page-cjs")];
    await publish(
      esm(lazy, {
        "index.js":
          'globalThis.loaded = [...(globalThis.loaded ?? []), "esm"];\nexport const value = 5;',
      })
    );
    await publish(
      commonJs(
        user,
        `globalThis.loaded = [...(globalThis.loaded ?? []), "cjs"];\nexports.later = () => require(${JSON.stringify(lazy)}).value;`,
        { dependencies: onThe(lazy) }
      )
    );

    const { built } = await builtFor(
      onThe(user),
      { [user]: ["later"] },
      "browser"
    );

    await expect(
      ran(
        built,
        [user],
        "[[...globalThis.loaded], m0.later(), [...globalThis.loaded]]"
      )
    ).resolves.toStrictEqual({ value: [["cjs"], 5, ["cjs", "esm"]] });
  });

  it("refuse an entry whose package takes more of another with each build than a build follows, saying so", async () => {
    const [left, right] = [named("left-chain"), named("right-chain")];
    await publish(
      esm(
        left,
        {
          ...chain(right, "a", "b"),
          "index.js": [1, 2, 3, 4, 5]
            .map((at) => `export { a${at} } from "./a${at}.js";`)
            .join("\n"),
        },
        { sideEffects: false, dependencies: onThe(right) }
      )
    );
    await publish(
      esm(
        right,
        {
          ...Object.fromEntries(
            [1, 2, 3, 4, 5].map((at) => [
              `b${at}.js`,
              `import { a${at + 1} } from ${JSON.stringify(left)};\nexport const b${at} = () => a${at + 1};`,
            ])
          ),
          "index.js": [1, 2, 3, 4, 5]
            .map((at) => `export { b${at} } from "./b${at}.js";`)
            .join("\n"),
        },
        { sideEffects: false, dependencies: onThe(left) }
      )
    );

    const { built } = await builtFor(onThe(left), { [left]: ["a1"] });

    expect(built.refused).toStrictEqual({
      [left]: [
        expect.stringContaining("take more of each other with every build"),
      ],
    });
  });

  it("say of an App's import whose package needs another package's entry that can't be built which import it is and what to do: a name that package lacks, or a package too large to use", async () => {
    const [lacking, taker, large, user] = [
      named("lacking"),
      named("taker"),
      named("large"),
      named("large-user"),
    ];
    await publish(esm(lacking, { "index.js": "export const there = 1;" }));
    await publish(
      esm(
        taker,
        {
          "index.js": `import { missing } from ${JSON.stringify(lacking)};\nexport const takes = () => missing;`,
        },
        { dependencies: onThe(lacking) }
      )
    );
    await publish(
      esm(large, {
        "index.js": `export const big = ${JSON.stringify("x".repeat(3 * 1024 * 1024 + 1024))};`,
      })
    );
    await publish(
      esm(
        user,
        {
          "index.js": `import { big } from ${JSON.stringify(large)};\nexport const uses = () => big.length;`,
        },
        { dependencies: onThe(large) }
      )
    );

    const { built } = await builtFor(onThe(taker, user), {
      [taker]: ["takes"],
      [user]: ["uses"],
    });

    expect(built.refused).toStrictEqual({
      [taker]: [
        `${taker} needs ${lacking}, which can't be built: ${lacking} doesn't export "missing", which a package that uses it imports.`,
      ],
      [user]: [
        `${user} needs ${large}, which is too large to use in an App. Import fewer names from ${user}, or choose a lighter package than ${user}.`,
      ],
    });
  });

  it("build a package that stopped a builder over memory once, in a fresh builder; refuse one that stops it there too as too large to use, kept ten minutes, then built again", async () => {
    const [once, always] = [named("stopped-once"), named("stopped-always")];
    await publish(esm(once, { "index.js": "export const value = 1;" }));
    await publish(esm(always, { "index.js": "export const value = 2;" }));
    const first = await builtFor(onThe(once), { [once]: ["value"] });
    const second = await builtFor(onThe(always), { [always]: ["value"] });

    // Each stored by its first build; built again on builders that stop.
    const stoppedOnce = stoppingBuilds(1);
    const retried = await first.build(stoppedOnce.stopping, true);
    const stoppedAlways = stoppingBuilds(Number.POSITIVE_INFINITY);
    const refused = await second.build(stoppedAlways.stopping, true);
    const calledBefore = stoppedAlways.counts.calls;
    await expect
      .poll(async () => {
        const before = stoppedAlways.counts.calls;
        const again = await second.build(stoppedAlways.stopping, true);
        return {
          refused: again.refused,
          built: stoppedAlways.counts.calls - before,
        };
      })
      .toStrictEqual({
        refused: { [always]: [tooLargeSentence(always)] },
        built: 0,
      });

    // Past the ten minutes, on a builder that no longer stops.
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 11 * 60 * 1000 });
    const quiet = stoppingBuilds(0);
    const later = await second.build(quiet.stopping, true).finally(() => {
      vi.useRealTimers();
    });

    expect({
      retried: Object.keys(retried.modules),
      calls: stoppedOnce.counts.calls,
      refused: refused.refused,
      // Tried in the warm builder, then in a fresh one.
      stopped: calledBefore,
      later: { built: Object.keys(later.modules), calls: quiet.counts.calls },
    }).toStrictEqual({
      retried: [once],
      calls: 2,
      refused: { [always]: [tooLargeSentence(always)] },
      stopped: 2,
      later: { built: [always], calls: 1 },
    });
  });

  it("keep a refusal of a package that stopped the builder only with the App's graph: built again once the App's imports change, never met by another App", async () => {
    const [stopping, other] = [named("stops-here"), named("beside-it")];
    await publish(esm(stopping, { "index.js": "export const value = 1;" }));
    await publish(
      esm(other, {
        "index.js": "export const one = 1;\nexport const two = 2;",
      })
    );
    const taking = (names: string[]) => ({
      [stopping]: ["value"],
      [other]: names,
    });
    const first = await builtFor(onThe(stopping, other), taking(["one"]));
    const second = await builtFor(onThe(stopping, other), taking(["one"]));

    const stopped = await first.build(
      stoppingBuilds(Number.POSITIVE_INFINITY).stopping,
      true
    );
    const quiet = stoppingBuilds(0);
    // The same App, its imports changed: built again, the stop gone.
    const changed = await first.build(quiet.stopping, true, taking(["two"]));
    // Another App, the same graph and imports: never the first's stop.
    const another = await second.build(stoppingBuilds(0).stopping, true);

    expect({
      stopped: stopped.refused,
      changed: Object.keys(changed.modules),
      another: Object.keys(another.modules),
    }).toStrictEqual({
      // Every build stops on that builder: both are refused.
      stopped: {
        [other]: [tooLargeSentence(other)],
        [stopping]: [tooLargeSentence(stopping)],
      },
      changed: [other, stopping].toSorted(),
      another: [other, stopping].toSorted(),
    });
  });

  it("build a package whose require() of another, inside a try, can't be built here: the require fails as it is called, and its fallback runs", async () => {
    const [nodeOnly, guarded] = [named("node-only"), named("falls-back")];
    await publish(
      esm(nodeOnly, {
        "index.js":
          'import { readFileSync } from "fs";\nexport const read = () => readFileSync("x");',
      })
    );
    await publish(
      commonJs(
        guarded,
        `let reader;\ntry { reader = require(${JSON.stringify(nodeOnly)}).read; } catch (error) { reader = () => "fallback: " + error.code; }\nexports.read = reader;`,
        { dependencies: onThe(nodeOnly) }
      )
    );

    const { built } = await builtFor(onThe(guarded), { [guarded]: ["read"] });

    expect({
      refused: built.refused,
      ran: await ran(built, [guarded], "m0.read()"),
    }).toStrictEqual({
      refused: {},
      ran: { value: "fallback: MODULE_NOT_FOUND" },
    });
  });

  it("read a graph built before from the build cache in one read: no package of it built or read again", async () => {
    const [base, top] = [named("cached-base"), named("cached-top")];
    await publish(esm(base, { "index.js": "export const base = 1;" }));
    await publish(
      esm(
        top,
        {
          "index.js": `import { base } from ${JSON.stringify(base)};\nexport const top = () => base;`,
        },
        { dependencies: onThe(base) }
      )
    );
    const { build } = await builtFor(onThe(top), { [top]: ["top"] });
    const first = await build(env, true);
    const reads: string[] = [];
    const counting = new Proxy(env.FILES, {
      get: (target, property, receiver): unknown => {
        const value: unknown = Reflect.get(target, property, receiver);
        if (property === "get" && typeof value === "function") {
          return async (key: string, ...rest: unknown[]): Promise<unknown> => {
            if (key.startsWith(buildCachePrefix)) {
              reads.push(key);
            }
            const got: unknown = await Reflect.apply(value, target, [
              key,
              ...rest,
            ]);
            return got;
          };
        }
        return typeof value === "function" ? value.bind(target) : value;
      },
    });

    await expect
      .poll(async () => {
        reads.length = 0;
        const again = await build({ ...env, FILES: counting }, true);
        return {
          reads: reads.length,
          same: codeOf(again, top) === codeOf(first, top),
        };
      })
      .toStrictEqual({ reads: 1, same: true });
  });
});
