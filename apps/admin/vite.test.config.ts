import { readdirSync, readFileSync } from "node:fs";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import stylex from "@stylexjs/unplugin/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import react from "@vitejs/plugin-react";
import { defineProject } from "vite-plus";

import { accessTeam } from "./test/access-config.ts";
import { mailControlStandInScript } from "./test/mail-control-stand-in.ts";
import { damskoStyles } from "./vite.config.ts";

const migrations = await readD1Migrations(
  `${import.meta.dirname}/src/db/migrations`
);

/**
 * Core's migrations as their files hold them, for the test that applies
 * real migrations through the admin's client (triggers, comments).
 */
const coreMigrationsDir = `${import.meta.dirname}/../core/src/db/core/migrations`;
const coreMigrationFiles = readdirSync(coreMigrationsDir)
  .filter((name) => name.endsWith(".sql"))
  .toSorted()
  .map((name) => ({
    name,
    sql: readFileSync(`${coreMigrationsDir}/${name}`, "utf-8"),
  }));

/**
 * The admin's tests, in workerd. The Cloudflare Vite plugin (vite.config.ts)
 * can't run as a Vitest project, so the test pool runs the Worker instead,
 * with TanStack Start's plugin for the modules its handler loads: the tests
 * go through the real entry (src/server.ts), app included.
 */
export default defineProject({
  test: {
    name: "admin",
    include: ["test/**/*.test.ts"],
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
      "../../scripts/assert-workerd.ts",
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
      // Tests run fully local, including in CI without Cloudflare credentials.
      remoteBindings: false,
      miniflare: {
        bindings: {
          // The Access team test/access.ts stands in for.
          CF_ACCESS_AUD: accessTeam.audience,
          CF_ACCESS_ISS: accessTeam.issuer,
          // Off whatever a developer's .dev.vars sets: the tests of the
          // bypass set it themselves.
          DEV_ACCESS_EMAIL: "",
          // workerd has no jurisdictions (src/env.d.ts).
          DURABLE_OBJECT_JURISDICTION: "none",
          // Where provisioned clients are served (src/deploy/context.ts),
          // which no stage's OAuth relay serves: no relay mode, but where
          // a test asks for it.
          CLIENT_DOMAIN: "grasp.test",
          // Off production's hostname in wrangler.jsonc: the tests of the
          // admin's own hostname set it themselves (src/admin-host.ts).
          ADMIN_HOST: "",
          // Where TanStack Start answers server functions: the build sets
          // it; here the Worker reads it from process.env, which workerd
          // fills from its vars, so tests can call them through the entry.
          TSS_SERVER_FN_BASE: "/_serverFn/",
          // Grasp's OAuth apps, which clients' sign-in names (src/deploy/core-config.ts).
          ENTRA_CLIENT_ID: "test-entra-app",
          GOOGLE_CLIENT_ID: "test-google-app.apps.googleusercontent.com",
          ADMIN_MIGRATIONS: migrations,
          CORE_MIGRATION_FILES: coreMigrationFiles,
        },
        // The router the admin calls organizations' cores through, which
        // each test's fake answers in place of (test/cloudflare-api-mock.ts).
        // The gateway's mail quotas, kept by a stand-in for it
        // (test/mail-control-stand-in.ts).
        serviceBindings: {
          ROUTER: () => new Response("No router in the tests", { status: 502 }),
          MAIL_CONTROL: { name: "mail-control", entrypoint: "MailControl" },
        },
        workers: [
          {
            name: "mail-control",
            modules: true,
            script: mailControlStandInScript,
            compatibilityDate: "2026-09-15",
          },
        ],
        // Where the fake Cloudflare API runs client D1 queries, one for
        // each database it holds at once (test/cloudflare-api-workers.ts).
        d1Databases: {
          ...Object.fromEntries(
            Array.from({ length: 24 }, (_, slot) => [
              `CLIENT_D1_${slot}`,
              `client-d1-${slot}`,
            ])
          ),
          // An empty admin database a migration test brings up step by
          // step, with rows in it (test/admin-migrations.test.ts).
          MIGRATION_D1: "migration-d1",
        },
      },
    }),
  ],
});
