import { defineProject } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";

// The runtime's tests that need a page's own layout and DOM
// (test/*.browser.test.ts), in a real Chromium: the preview frame's
// update reveal (src/app/preview-reveal.ts).
export default defineProject({
  test: {
    name: "@grasp-os/runtime:browser",
    root: import.meta.dirname,
    include: ["test/**/*.browser.test.ts"],
    browser: {
      enabled: true,
      headless: true,
      provider: playwright(),
      instances: [{ browser: "chromium" }],
      viewport: { width: 1280, height: 800 },
    },
  },
});
