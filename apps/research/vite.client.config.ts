import path from "node:path";

import { lingui } from "@lingui/vite-plugin";
import stylex from "@stylexjs/unplugin/vite";
import react from "@vitejs/plugin-react";
import { defineProject } from "vite-plus";

export default defineProject({
  // The site's screens compiled as its build compiles them, failing on
  // anything the React Compiler can't compile (vite.config.ts).
  plugins: [
    stylex(),
    lingui({
      configPath: path.resolve(import.meta.dirname, "../web/lingui.config.ts"),
      macroTransform: true,
    }),
    react({ compiler: { panicThreshold: "all_errors" } }),
  ],
  test: {
    name: "@grasp-os/research:client",
    include: ["client/**/*.test.{ts,tsx}"],
    // Node's own project runs these (the root vite.config.ts).
    exclude: ["client/**/*.node.test.ts"],
    setupFiles: ["@grasp-os/web/test-setup"],
    environment: "happy-dom",
    // As the web app's tests, which draw the same screens (apps/web/vite.config.ts).
    testTimeout: 60_000,
  },
});
