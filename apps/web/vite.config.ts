import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";

import { appsFrameSource } from "@grasp-os/shared/app-addresses";
import {
  frontendDirectives,
  interviewDirectives,
  policy,
} from "@grasp-os/shared/content-security-policy";
import { isInterviewPagePath } from "@grasp-os/shared/page-paths";
import { getConfig } from "@lingui/conf";
import { lingui } from "@lingui/vite-plugin";
import stylex from "@stylexjs/unplugin/vite";
import { tanstackRouter } from "@tanstack/router-plugin/vite";
import react from "@vitejs/plugin-react";
import { Features } from "lightningcss";
import { defineConfig } from "vite-plus";
import type { Plugin, Rolldown } from "vite-plus";

import { bootPreload } from "./boot-preload.ts";
import { leanParts } from "./lean-parts.ts";
import { localePreload } from "./locale-preload.ts";
import { outlinePrerender } from "./outline-prerender.ts";

// Lingui looks for its config from the working directory, which is the repo
// root when Vite+ runs this build, so its plugin and the lean parts get
// this app's.
const linguiConfigPath = fileURLToPath(
  new URL("lingui.config.ts", import.meta.url)
);
const linguiConfig = getConfig({ configPath: linguiConfigPath });

// Damsko's tokens give a colour's light and dark values in one
// `light-dark()`, which follows the `color-scheme` of the element that
// uses it. Every browser the app supports reads it; rewritten for older
// ones, it leans on variables only a `color-scheme` rule in the same
// stylesheet sets, and without one each colour is invalid.
const keepLightDark = { exclude: Features.LightDark };

/**
 * Vite's dev server serves the app's code from paths of its own, not the
 * build's `/assets/`: its client (HMR), React Refresh's runtime, the app's
 * source, the workspace packages' source outside this app (`/@fs/`),
 * prebundled packages and virtual modules (StyleX's runtime). Not
 * `/page-modules/`, which core still keeps out.
 */
const devScriptPaths = [
  "/@vite/client",
  "/@react-refresh",
  "/@id/",
  "/@fs/",
  "/src/",
  "/node_modules/",
];

/**
 * Core's policy of the frontend (http/security-headers.ts), with what the dev
 * server alone needs, so what production refuses is refused here too.
 * Its HMR websocket is to this origin, which `connect-src 'self'`
 * already allows. React Refresh's preamble is an inline script, let
 * through by its hash alone: any other inline script is still refused.
 * StyleX's stylesheet is a virtual module, outside `/assets/` too.
 */
// Worked out once, as the config loads: should plugin-react stop giving
// its preamble, the dev server fails to start rather than on a request.
const preamble = createHash("sha256")
  .update(react.preambleCode.replace("__BASE__", "/"))
  .digest("base64");

/**
 * The Apps' addresses core gives the frames it opens behind this dev
 * server (`APPS_ORIGIN`, scripts/dev/dev.ts): each its own origin below
 * `apps.localhost`, at core's own port.
 */
const devApps = appsFrameSource("http://*.apps.localhost:8787");

const devPolicy = (origin: string, pathname: string): string => {
  const production = isInterviewPagePath(pathname)
    ? interviewDirectives(origin)
    : frontendDirectives(origin, devApps);
  const scripts = devScriptPaths.map((path) => `${origin}${path}`).join(" ");
  return policy({
    ...production,
    "script-src": `${production["script-src"]} ${scripts} 'sha256-${preamble}'`,
    "style-src": `${production["style-src"]} ${origin}/virtual:stylex.css`,
  });
};

/**
 * Sends the policy on everything the dev server answers, as core does in
 * production. What it proxies to core comes with core's own, which
 * replaces it. The origin is the one the browser asked for, as Vite may
 * take another port than 5173.
 */
const devServerPolicy: Plugin = {
  name: "grasp:dev-server-policy",
  apply: "serve",
  configureServer: (server) => {
    server.middlewares.use((request, response, next) => {
      response.setHeader(
        "content-security-policy",
        devPolicy(
          `http://${request.headers.host ?? "localhost:5173"}`,
          new URL(request.url ?? "/", "http://localhost").pathname
        )
      );
      next();
    });
  },
};

const appFile = (name: string): string =>
  fileURLToPath(new URL(name, import.meta.url));

/** Every module `roots` import statically, however deep. */
const importedFrom = (
  roots: readonly string[],
  context: Rolldown.ChunkingContext
): Set<string> => {
  const seen = new Set<string>();
  const next = [...roots];
  for (let id = next.pop(); id !== undefined; id = next.pop()) {
    if (!seen.has(id)) {
      seen.add(id);
      next.push(...(context.getModuleInfo(id)?.importedIds ?? []));
    }
  }
  return seen;
};

/**
 * Code we install rather than write: npm's packages, Damsko's source and
 * the helpers Vite adds (its preload of a dynamic import's files, which
 * Damsko's lazy parts use too).
 */
const installed = /^\0vite\/|[\\/](?:node_modules|packages[\\/]ui)[\\/]/u;

/** What a page outside the app may run, worked out once per chunking. */
const outsideApp = new WeakMap<Rolldown.ChunkingContext, Set<string>>();

const runsOutsideApp = (
  id: string,
  context: Rolldown.ChunkingContext
): boolean => {
  let reached = outsideApp.get(context);
  if (reached === undefined) {
    reached = importedFrom(
      [appFile("index.html"), appFile("src/interview-routes.tsx")],
      context
    );
    outsideApp.set(context, reached);
  }
  return reached.has(id);
};

// Keep main.tsx with its HTML entry. Otherwise Vite can turn an
// import-only entry into several module scripts, and core reads the
// first one's URL as the build while main.tsx reads its own.
const entryFiles = new Set([appFile("index.html"), appFile("src/main.tsx")]);

/**
 * The files a page runs as it starts, as few as the build can make them.
 * Left to itself, Rolldown gives every set of entries that share a module
 * a file of its own, and each route's page is such an entry: the app's
 * start came in 116 files, most a few kilobytes, each a request through
 * the router and core. Yet everything the app's route tree imports runs
 * before any page does, so it may as well come together.
 *
 * Rolldown tags `$initial` the modules an entry of the build runs, as it
 * tree-shakes (not what a package's index re-exports that nothing uses),
 * so the app's route tree is an entry too (`rolldownOptions.input`).
 * One group sorts the entry's dependencies into four files, by the name it gives
 * each: what a page outside the app may run too
 * (main.tsx's and the interview's), and what only the app's start runs,
 * each split into what we install and what we write. The installed files
 * change only when a package does, so a release leaves them in the
 * browser's cache. Every module no start runs (a page, an editor, the
 * chat's markdown) stays where Rolldown puts it, loaded when it's needed.
 *
 * "Outside the app" follows imports, not use: what the interview can reach
 * through the UI library's index counts, so the interview loads a few of
 * the app's components it doesn't run, never the reverse, and the app's
 * start holds just what it runs. Each module goes to the one file that
 * takes it (`includeDependenciesRecursively: false`): Rolldown's default
 * would add every module it imports, through those same indexes.
 */
const startChunks: Rolldown.CodeSplittingOptions = {
  includeDependenciesRecursively: false,
  groups: [
    {
      tags: ["$initial"],
      // `name` is a function: the bundler's timing report names the group by this.
      debugName: "start-chunks",
      name: (id, context) => {
        if (entryFiles.has(id)) {
          return null;
        }
        const scope = runsOutsideApp(id, context) ? "start" : "app";
        return installed.test(id) ? `${scope}-installed` : scope;
      },
    },
  ],
};

export default defineConfig(({ command, isSsrBuild }) => {
  // The app's empty frame in index.html until the app draws its own.
  const outline = outlinePrerender();
  // The outline's own server build (outline-prerender.ts) draws Damsko's
  // parts alone: StyleX and React, no page, routes or catalogs.
  const page = isSsrBuild !== true;
  return {
    plugins: [
      page &&
        tanstackRouter({
          target: "react",
          autoCodeSplitting: true,
          // Only a page's component is a file of its own. Its loader comes with
          // the app, so the page's reads start as it is asked for, beside the
          // fetch of its file, not once that file has come and run (the
          // router's docs: a split loader "introduces an additional trip to the
          // server before the data can be fetched"); a loader therefore imports
          // only small modules. A page whose loader reads with its own code
          // keeps them together in its file, as its route says
          // (`codeSplitGroupings`). What stands in its place (failed, not found,
          // loading) comes with the app too: when a page's file can't be
          // fetched, as after a new release, the error that says so must not
          // need a file of its own. What a route checks before it loads
          // (`validateSearch`, `beforeLoad`) comes with the app as well, so it
          // imports only small modules of plain checks.
          codeSplittingOptions: { defaultBehavior: [["component"]] },
        }),
      // Damsko's components (packages/ui) are StyleX: each `stylex.create`
      // is compiled to class names before React's own transforms, in this
      // app's files and the package's alike, and their CSS joins the build's
      // stylesheet. StyleX names a variable by its file's package and path,
      // so both sides of the package boundary agree with no alias here.
      // Outside any cascade layer, where it holds over Damsko's base layer
      // (styles.css) whichever stylesheet the page loads first: in layers of
      // its own it lost to it whenever its sheet came first, as after an
      // edit in development.
      stylex({
        lightningcssOptions: {
          ...keepLightDark,
          // A cold start in development asks for the CSS before every file
          // is compiled: what can't be read yet is left out, not an error,
          // and the whole CSS follows a moment later. A build reads every
          // file first, so there a CSS error fails it.
          errorRecovery: command === "serve",
          minify: true,
        },
      }),
      // Lingui's macros turn the English in the code into catalog lookups,
      // and a `.po` catalog the page imports into its messages. Listed before
      // react(): both transform first (`enforce: "pre"`), in the order listed,
      // and the React Compiler must see the code the macros leave, which is
      // the code that runs. The other order still builds, and the page then
      // throws on a `Trans` nothing defines.
      page && lingui({ configPath: linguiConfigPath, macroTransform: true }),
      // Fail the build on anything the React Compiler can't compile,
      // instead of silently shipping it uncompiled.
      react({ compiler: { panicThreshold: "all_errors" } }),
      ...(page
        ? [
            outline.plugin,
            // The lean pages' own part of the stylesheet and of each catalog.
            leanParts({ linguiConfig, firstPaintClasses: outline.classes }),
            localePreload(),
            bootPreload(),
            devServerPolicy,
          ]
        : []),
    ],
    // Damsko's code colours (packages/ui, code-block-highlight.ts): plain ESM
    // with no dependencies, its core and each language imported only as code
    // in it is shown. Prebundled, a language found late makes the dev server
    // bundle again and answer the imports under way with 504 (Outdated
    // Optimize Dep), and the code stays plain until the page is loaded anew.
    optimizeDeps: { exclude: ["@pierre/highlights"] },
    css: { lightningcss: keepLightDark },
    html: {
      // index.html's classic script, src/theme.js, which has to run before
      // first paint, so it can't be a module: the build copies it into
      // `/assets/` under its content's hash, as it names every other script,
      // and core lets a browser keep such a file for a year
      // (src/entry.ts). Vite bundles module scripts itself.
      additionalAssetSources: {
        script: {
          srcAttributes: ["src"],
          filter: ({ attributes }) => attributes.type !== "module",
        },
      },
    },
    build: {
      // Fonts are always files of their own: Vite would inline one under
      // 4 KiB as a `data:` URL, which the page's CSP refuses (font-src is
      // default-src, 'self'; core's http/security-headers.ts). The ElevenLabs
      // SDK's audio worklets and the theme script too (interview/live.ts,
      // src/theme.js): they are scripts, and script-src takes none from
      // `data:`.
      assetsInlineLimit: (file) =>
        file.endsWith(".woff2") ||
        file.endsWith("/src/theme.js") ||
        file.includes("/@elevenlabs/client/worklets/")
          ? false
          : undefined,
      rolldownOptions: page
        ? {
            input: {
              index: appFile("index.html"),
              "app-routes": appFile("src/app-routes.tsx"),
            },
            output: { codeSplitting: startChunks },
          }
        : {},
    },
    test: {
      setupFiles: ["./src/testing/test-setup.ts"],
      // Tests draw whole pages, beside core's on the same CI runner, where
      // some took longer than Vitest's 5 s default. Such a test goes on
      // beside the tests after it, and they fail with it (December 2026).
      // The same default as core's (apps/core/vite.config.ts).
      testTimeout: 60_000,
    },
    server: {
      // Core (wrangler dev) serves the API and Cap'n Web.
      proxy: {
        // With its WebSockets: a chat's dictation (/api/transcription)
        // is one, and without `ws` it never opens here.
        "/api": { target: "http://localhost:8787", ws: true },
        "/rpc": { target: "ws://localhost:8787", ws: true },
        // The SDK docs, which core's build adds to its static files.
        "/docs": "http://localhost:8787",
      },
    },
  };
});
