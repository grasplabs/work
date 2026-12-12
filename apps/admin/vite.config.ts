import { readFileSync } from "node:fs";
import path from "node:path";

import { cloudflare } from "@cloudflare/vite-plugin";
import type { PluginConfig, WorkerConfig } from "@cloudflare/vite-plugin";
import stylex from "@stylexjs/unplugin/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { bindings } from "cf/config";
import { Features } from "lightningcss";
import { defineConfig } from "vite-plus";

import { cfWorker } from "../../scripts/cf-worker.ts";
import { browserDeniedFiles, serverOnlyCheck } from "./server-only-check.ts";

/**
 * Damsko's tokens give a colour's light and dark values in one
 * `light-dark()`, which every browser staff use reads: kept as written by
 * both CSS passes, StyleX's and Vite's, as in apps/web, whose config says
 * why.
 */
const keepLightDark = { exclude: Features.LightDark };

/**
 * StyleX's options for Damsko's components (packages/ui), as apps/web
 * sets them: each `stylex.create` compiled to class names before React's
 * own transforms (the plugin runs first, whatever its place in a list),
 * its CSS joined to the browser's stylesheet outside any cascade layer.
 * In a dev server or a test, what can't be read yet on a cold start is
 * left out rather than an error; a build fails on it. The plugin, typed
 * as `any`, is called where each config lists its plugins: here,
 * vite.e2e.config.ts, vite.components.config.ts and vite.test.config.ts.
 */
export const damskoStyles = (command: "serve" | "build") => ({
  lightningcssOptions: {
    ...keepLightDark,
    errorRecovery: command === "serve",
    minify: true,
  },
});

/**
 * The admin's plugins, its Worker as cloudflare.config.ts builds it from
 * wrangler.jsonc, with `worker` on top: what the browser journeys change
 * (vite.e2e.config.ts).
 */
export const adminPlugins = (worker: PluginConfig = {}) => [
  cloudflare({ viteEnvironment: { name: "ssr" }, ...worker }),
  // The browser's build fails on anything of the Worker's that would reach
  // it: a module marked server-only (`import
  // "@tanstack/react-start/server-only"`) whose code survives into it, its
  // bindings, its database, and test helpers. A server function's own body
  // is the server's alone, and never counts. Every module the browser
  // doesn't load must be marked (server-only-check.ts).
  tanstackStart({
    importProtection: {
      behavior: "error",
      client: {
        specifiers: ["cloudflare:workers", "drizzle-orm", /^drizzle-orm\//u],
        // Start's own default (`*.server.*`) as well, which a list of
        // files would otherwise replace; and the tests' helpers, never the
        // app's.
        files: [...browserDeniedFiles],
      },
    },
  }),
  // Fail the build on anything the React Compiler can't compile, instead
  // of silently shipping it uncompiled.
  react({ compiler: { panicThreshold: "all_errors" } }),
  {
    name: "grasp-admin-build",
    config: () => ({
      css: { lightningcss: keepLightDark },
    }),
  },
  serverOnlyCheck(path.join(import.meta.dirname, "src")),
];

/**
 * What a local run of the admin (`vp dev`, and the browser journeys'
 * server) runs its Workers with beyond wrangler.jsonc: workerd implements
 * no Durable Object jurisdictions (the deployer's src/env.d.ts), as
 * core's and connect's local runs pass too; a local run answers on
 * localhost, never moving to production's own hostname (src/admin-host.ts).
 * Never in a build: a deployment keeps its objects in the EU.
 */
export const localVars = {
  DURABLE_OBJECT_JURISDICTION: "none",
  ADMIN_HOST: "",
} as const;

/** `localVars` as the Worker's text bindings (cf's config). */
export const localEnv = Object.fromEntries(
  Object.entries(localVars).map(([name, value]) => [name, bindings.text(value)])
);

/** Local service bindings run beside the admin, without public asset routes. */
const localService = (app: "deployer" | "interview-lab") => {
  const directory = path.join(import.meta.dirname, "..", app);
  const worker = cfWorker(
    readFileSync(path.join(directory, "wrangler.jsonc"), "utf-8"),
    "production"
  );
  const env = { ...worker.env, ...localEnv };
  Reflect.deleteProperty(env, "ASSETS");
  return {
    // SAFETY: the plugin parses auxiliary configs through cf’s schema. Its type names the parsed config, while cfWorker builds the input.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    config: {
      ...worker,
      assets: undefined,
      entrypoint: path.join(directory, "src/index.ts"),
      env,
    } as WorkerConfig,
  };
};

/** Only local development runs auxiliary Workers. Builds use deployed bindings. */
export const adminWorker = (command: "serve" | "build"): PluginConfig => {
  if (command === "build") {
    return {};
  }
  return {
    config: (loaded) => ({
      ...loaded,
      worker: {
        ...loaded.worker,
        env: { ...loaded.worker.env, ...localEnv },
      },
    }),
    auxiliaryWorkers: [localService("deployer"), localService("interview-lab")],
  };
};

export default defineConfig(({ command }) => ({
  plugins: [
    stylex(damskoStyles(command)),
    ...adminPlugins(adminWorker(command)),
  ],
}));
