import path from "node:path";

import { defineConfig, devices } from "@playwright/test";

import { adminPort } from "./e2e/stack.ts";

const ci = process.env.CI === "true";

const adminOrigin = `http://localhost:${adminPort}`;

/**
 * The admin's journeys (e2e/admin): a stack of their own, as the
 * admin runs apart from client deployments. The admin is built and
 * previewed from apps/admin/vite.e2e.config.ts, which puts the admin's
 * tests' fake Cloudflare API and a stand-in for Access around its
 * unchanged entry: a build, never the dev server, so no journey waits on
 * the dev server compiling on first request, and none signs in through
 * the dev bypass, which a build doesn't hold.
 */
export default defineConfig({
  testDir: "e2e/admin",
  testMatch: "**/*.e2e.ts",
  // The longest journeys: a client deployed again and again (a pin, an
  // unpin, a rollback), each deploy's runs against the fake Cloudflare API
  // and the page reading itself again, on a loaded machine.
  timeout: 180_000,
  forbidOnly: ci,
  retries: ci ? 2 : 0,
  // One at a time: a rollout reaches every active client in ring 0, and
  // each journey seeds its own as the only one.
  workers: 1,
  reporter: ci ? "github" : "list",
  use: {
    ...devices["Desktop Chrome"],
    baseURL: adminOrigin,
    trace: "retain-on-failure",
  },
  // Never a server already running: its state wouldn't be the journeys'.
  webServer: {
    // The dir comes from `env` below, so no path is ever shell syntax.
    // Built in its own mode, `e2e`, which no deploy takes.
    command: `rm -rf "$ADMIN_E2E_STATE" && vp -C apps/admin build --config vite.e2e.config.ts --mode e2e && vp -C apps/admin preview --config vite.e2e.config.ts --mode e2e --port ${adminPort} --strictPort`,
    env: {
      ADMIN_E2E_STATE: path.join(
        import.meta.dirname,
        "apps/admin/.wrangler/e2e-state"
      ),
    },
    port: adminPort,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
