import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineProject } from "vite-plus";

import { oxcParseTestConfig } from "./oxc-parse-test-config.ts";

// The runtime runs inside workerd (workflow runs, and `describeWorkflow` when core
// saves a workflow), so its tests run there too, without Node compatibility.
// Those that need a page's layout run in a browser (vite.browser.config.ts).
export default defineProject({
  // Fails the suite when it isn't running in workerd.
  test: {
    // No module cache on disk: the root vite.config.ts says why.
    fsModuleCache: false,
    setupFiles: ["../../scripts/test-runs/assert-workerd.ts"],
    exclude: [
      ...defaultExclude,
      "test/**/*.browser.test.ts",
      // Pure logic runs in Node (the root config's `scripts`).
      "**/*.node.test.ts",
    ],
  },
  resolve: { alias: oxcParseTestConfig.alias },
  plugins: [
    cloudflareTest({
      miniflare: {
        compatibilityDate: "2026-09-15",
        modulesRules: oxcParseTestConfig.modulesRules,
      },
    }),
  ],
});
