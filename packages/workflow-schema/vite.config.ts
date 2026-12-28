import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineProject } from "vite-plus";

import { oxcParseTestConfig } from "../runtime/oxc-parse-test-config.ts";

// Workflows are checked and generated inside core's Worker, so the tests
// run in workerd too.
export default defineProject({
  test: {
    // No module cache on disk: the root vite.config.ts says why.
    fsModuleCache: false,
    // Fails the suite when it isn't running in workerd.
    setupFiles: ["../../scripts/test-runs/assert-workerd.ts"],
    // Pure logic runs in Node (the root config's `scripts`).
    exclude: [...defaultExclude, "**/*.node.test.ts"],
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
