import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import stylex from "@stylexjs/unplugin/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defaultExclude, defineProject } from "vite-plus";

import {
  deployerBindings,
  deployerTestOptions,
} from "../deployer/test/pool.ts";
import { labSettings } from "./test/lab-settings.ts";
import { damskoStyles } from "./vite.config.ts";

const migrations = await readD1Migrations(
  `${import.meta.dirname}/src/db/migrations`
);

/** The deployer's bindings beside the admin's, its test settings over them. */
const deployer = deployerBindings();

/**
 * The admin's tests, in workerd. The Cloudflare Vite plugin (vite.config.ts)
 * can't run as a Vitest project, so the test pool runs the Worker instead,
 * with TanStack Start's plugin for the modules its handler loads: the tests
 * go through the real entry (src/server.ts), app included.
 *
 * The deployer runs beside it, in the same Worker (test/workers.ts), and
 * the admin reaches it as it does deployed: through its `DEPLOYER`
 * binding, here to that Worker's own `Deployer` entrypoint, so every read
 * and act is a real call over a service binding, verifying the forwarded
 * token on the deployer's side. One Worker, as the deployer's fake
 * Cloudflare API (apps/deployer/test/cloudflare-api.ts) answers `fetch`
 * in the tests' isolate, where the deployer's runs' steps run too.
 */
export default defineProject({
  test: {
    // No module cache on disk: the root vite.config.ts says why.
    fsModuleCache: false,
    name: "admin",
    include: ["test/**/*.test.ts"],
    // Pure logic runs in Node (the root config's `scripts`).
    exclude: [...defaultExclude, "**/*.node.test.ts"],
    // The first page a test file renders loads the whole app through Vite's
    // module runner, about 2 s on an idle machine and several times that on
    // a loaded one (CI, or the whole repo's suites at once), past Vitest's
    // 5 s default. A hang still fails, just later.
    testTimeout: 30_000,
    // The pool inlines every dependency, and the module runner loads each
    // module with its own round trip to Vite, one import after another.
    // An icon set's entry re-exports thousands of icon modules (Damsko's,
    // @hugeicons/core-free-icons), so a page with an icon took several
    // times as long as the rest of the app: past 30 s under CI's load.
    // Pre-bundled, it is one module. React stays out of the bundle, so
    // there is one React.
    deps: {
      optimizer: {
        ssr: {
          enabled: true,
          include: ["@grasp-os/ui > @hugeicons/core-free-icons"],
        },
      },
    },
    // Checks the runtime is workerd, then brings the database up to the
    // committed migrations: one after the other, as listed (Vitest's
    // default runs them at once), so the check reports before the
    // migrations fail on their `cloudflare:` imports.
    setupFiles: [
      "../../scripts/test-runs/assert-workerd.ts",
      "../deployer/test/apply-migrations.ts",
      "./test/apply-migrations.ts",
    ],
    sequence: { setupFiles: "list" },
    // Logs go straight to workerd's output, not to Vitest over RPC, as in
    // core and connect. The pool can't send a log from another request
    // than the test's (a workflow run's alarm, a Durable Object) on the
    // test's socket, so it holds the log until the file next sends
    // something. One logged while the file's last update was in flight was
    // never sent: the worker waited for its reply before saying the file
    // had finished, and the run never ended (CI: every file passed, then
    // the step timed out).
    disableConsoleIntercept: true,
    // Vitest hands every stylesheet in as empty, `?raw` too; the
    // opportunity deck inlines the font sheets (src/clients/deck-html.ts),
    // so those come in as they are.
    css: { include: [/\/styles\/fonts\/[a-z-]+\.css/u] },
  },
  plugins: [
    tanstackStart(),
    // The pages a test renders here (test/pages.ts) stand in the frame,
    // whose parts are Damsko's: an uncompiled `stylex.create` throws.
    stylex(damskoStyles("serve")),
    react(),
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // The admin's entry, with the deployer's entrypoint and objects.
      main: "./test/workers.ts",
      // Tests run fully local, including in CI without Cloudflare credentials.
      remoteBindings: false,
      miniflare: {
        ...deployer,
        ...deployerTestOptions,
        // Research's object migrates from its .sql files, as text.
        modulesRules: [{ type: "Text", include: ["**/*.sql"] }],
        bindings: {
          ...deployer.bindings,
          ...deployerTestOptions.bindings,
          // Off production's hostname in wrangler.jsonc: the tests of the
          // admin's own hostname set it themselves (src/admin-host.ts).
          ADMIN_HOST: "",
          ...labSettings,
          // Where TanStack Start answers server functions: the build sets
          // it; here the Worker reads it from process.env, which workerd
          // fills from its vars, so tests can call them through the entry.
          TSS_SERVER_FN_BASE: "/_serverFn/",
          ADMIN_MIGRATIONS: migrations,
        },
        r2Buckets: Array.isArray(deployer.r2Buckets)
          ? [...deployer.r2Buckets, "RESEARCH_AUDIO"]
          : { ...deployer.r2Buckets, RESEARCH_AUDIO: "research-audio" },
        durableObjects: {
          ...deployer.durableObjects,
          LAB: { className: "InterviewLab", useSQLite: true },
        },
        d1Databases: {
          ...deployer.d1Databases,
          ...deployerTestOptions.d1Databases,
        },
        serviceBindings: {
          ...deployer.serviceBindings,
          ...deployerTestOptions.serviceBindings,
          // Both services run at this test Worker's own entrypoints.
          INTERVIEW_LAB: { name: "grasp-admin", entrypoint: "LabAdmin" },
          DEPLOYER: { name: "grasp-admin", entrypoint: "Deployer" },
          // The router the admin calls organizations' cores through, which
          // each test's fake answers in place of (test/cloudflare.ts).
          ROUTER: () => new Response("No router in the tests", { status: 502 }),
        },
      },
    }),
  ],
});
