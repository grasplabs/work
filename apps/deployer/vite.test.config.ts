import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineProject } from "vite-plus";

import { deployerTestOptions } from "./test/pool.ts";

/**
 * The deployer's tests, in workerd, through its real entry (src/index.ts):
 * its interface through the loopback binding to its own `Deployer`
 * entrypoint (`exports.Deployer`), its cron and queue, its runs.
 */
export default defineProject({
  test: {
    // No module cache on disk: the root vite.config.ts says why.
    fsModuleCache: false,
    name: "deployer",
    include: ["test/**/*.test.ts"],
    // Pure logic runs in Node (the root config's `scripts`).
    exclude: [...defaultExclude, "**/*.node.test.ts"],
    testTimeout: 30_000,
    // Checks the runtime is workerd, then brings the database up to the
    // committed migrations: one after the other, as listed (Vitest's
    // default runs them at once), so the check reports before the
    // migrations fail on their `cloudflare:` imports.
    setupFiles: [
      "../../scripts/test-runs/assert-workerd.ts",
      "./test/apply-migrations.ts",
    ],
    sequence: { setupFiles: "list" },
    // Logs go straight to workerd's output, not to Vitest over RPC, as in
    // the admin, core and connect: the pool can't send a log from another
    // request than the test's (a workflow run's alarm, a Durable Object)
    // on the test's socket, and one held while the file's last update was
    // in flight was never sent.
    disableConsoleIntercept: true,
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      // Tests run fully local, including in CI without Cloudflare credentials.
      remoteBindings: false,
      miniflare: deployerTestOptions,
    }),
  ],
});
