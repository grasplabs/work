import { defineProject } from "vite-plus";
import { playwright } from "vite-plus/test/browser-playwright";

// The runtime's tests that need a real browser (test/*.browser.test.ts),
// in Chromium: the preview frame's update reveal
// (src/app/page/preview-reveal.ts), which needs a page's own layout and DOM,
// and the SDK's value cases, which must give a browser's answers as they
// give workerd's.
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
