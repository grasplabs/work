import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defaultExclude, defineProject } from "vite-plus";

// The state objects are Durable Objects, so their tests run in workerd,
// through the objects' real boundary.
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
      main: "./test/worker.ts",
      miniflare: {
        compatibilityDate: "2026-09-15",
        // As the Workers that run the Chat SDK: its adapters keep each
        // request's context in AsyncLocalStorage.
        compatibilityFlags: ["nodejs_compat"],
        durableObjects: {
          CHAT_STATE: { className: "ChatState", useSQLite: true },
        },
      },
    }),
  ],
});
