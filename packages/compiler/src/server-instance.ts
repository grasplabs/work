import type { build, Plugin } from "esbuild-wasm";

// An App's server code (its own modules, its packages' and the SDK sealed
// with it, by flat name, as its release holds them) as one module that
// evaluates all of it afresh each time it is asked: `instantiate(take)`,
// which hands `take` the App's registration and its runner. Core
// keeps one isolate per App build and runs every call of it there, by
// everyone (its release-runner.ts); each call instantiates the code anew,
// so what one call leaves in module state (a cache, a map, a pool of
// randomness) no other call finds, as when each call had an isolate of
// its own. Built from a release's sealed modules, never from source, so a
// release sealed before this needs nothing of its own: core builds its
// instance the first time it runs it. Nothing it is handed runs here.

/** What a build of an App's server instance answers. */
export type ServerInstanceBuild =
  | { readonly ok: true; readonly code: string }
  | { readonly ok: false; readonly refusals: string[] };

/** The namespace the release's modules are loaded from, by flat name. */
const namespace = "grasp-server";

/** The build's own entry: none of the release's modules has this name. */
const entry = "\u0000grasp-server-instance";

/** Every path, as esbuild's filters take it: Go's syntax has no `u` flag. */
// oxlint-disable-next-line require-unicode-regexp -- see above
const anyPath = /.*/;

/** Resolves and loads only the release's modules, by their flat names. */
const releasePlugin = (
  modules: Readonly<Record<string, string>>,
  entrySource: string
): Plugin => ({
  name: "grasp-server",
  setup: (built) => {
    built.onResolve({ filter: anyPath }, ({ path }) =>
      path === entry || Object.hasOwn(modules, path)
        ? { path, namespace }
        : { errors: [{ text: `${path} isn't among the release's modules` }] }
    );
    built.onLoad({ filter: anyPath, namespace }, ({ path }) => ({
      contents: path === entry ? entrySource : (modules[path] ?? ""),
      loader: "js",
    }));
  },
});

/**
 * The bundle of every module the instance reaches as the body of
 * `instantiate`, which runs it all again on each call, top-level awaits
 * included. The bundle's top level is that function's body, so nothing of
 * the wrapper's may be declared there, or a module's own top-level name
 * would clash with it: the function is anonymous, takes no named
 * parameter, and the entry hands its result to `arguments[0]`, a name
 * strict code (all of a bundle) can never declare.
 */
const wrapped = (
  body: string
): string => `export const instantiate = async function () {
${body}
};
`;

/**
 * The server instance of `modules` (`ServerInstance`): `app` the App's
 * entry, which registers it, and `runner` the sealed SDK's runner, both
 * among `modules`. Built by `esbuild`'s `build`, which its caller started.
 */
export const buildServerInstance = async (
  modules: Readonly<Record<string, string>>,
  { app, runner }: { app: string; runner: string },
  esbuild: typeof build
): Promise<ServerInstanceBuild> => {
  // `arguments` is `instantiate`'s own: the entry is the bundle's top
  // level, never wrapped in a function of esbuild's (`wrapped`).
  const entrySource = `import registered from ${JSON.stringify(app)};
import { runFunction } from ${JSON.stringify(runner)};
arguments[0](registered, runFunction);
`;
  try {
    const result = await esbuild({
      entryPoints: [entry],
      bundle: true,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      write: false,
      logLevel: "silent",
      plugins: [releasePlugin(modules, entrySource)],
    });
    const [output, ...rest] = result.outputFiles;
    if (output === undefined || rest.length > 0) {
      return { ok: false, refusals: ["It didn't build into one module"] };
    }
    const code = wrapped(output.text);
    // Parsed once more as the module it is: one that doesn't parse would
    // fail its isolate's start, for every call, so it is refused here and
    // never kept.
    await esbuild({
      stdin: { contents: code, loader: "js" },
      format: "esm",
      target: "es2022",
      write: false,
      logLevel: "silent",
    });
    return { ok: true, code };
  } catch (error) {
    const errors: unknown =
      typeof error === "object" && error !== null
        ? Reflect.get(error, "errors")
        : undefined;
    if (!Array.isArray(errors)) {
      throw error;
    }
    return {
      ok: false,
      refusals: errors.map((message: unknown) =>
        typeof message === "object" && message !== null
          ? String(Reflect.get(message, "text"))
          : String(message)
      ),
    };
  }
};
