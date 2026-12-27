import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineProject } from "vite-plus";

import { coreStandInScript } from "./test/core-stand-in.ts";

export default defineProject({
  test: {
    // No module cache on disk: the root vite.config.ts says why.
    fsModuleCache: false,
    // Fails the suite when it isn't running in workerd.
    setupFiles: ["../../scripts/test-runs/assert-workerd.ts"],
    // Pure logic runs in Node (the root config's `scripts`).
    exclude: [...defaultExclude, "**/*.node.test.ts"],
  },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        // The dispatch namespace runs only on Cloudflare: tests put its
        // `get` in front of this stand-in core (test/fixtures.ts,
        // `fakeNamespace`), reached the way the namespace reaches a script.
        serviceBindings: { CORE_STAND_IN: "core-stand-in" },
        workers: [
          {
            name: "core-stand-in",
            modules: true,
            script: coreStandInScript,
            compatibilityDate: "2026-09-15",
          },
        ],
      },
    }),
  ],
});
