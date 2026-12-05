import { expect } from "@playwright/test";
import type { Response } from "@playwright/test";

import { test } from "./csp.ts";

// The theme script (apps/web/src/theme.js) gives the page its light or
// dark before anything of it shows, and keeps Zod jitless before the app
// runs (the CSP fixture fails the test on Zod's eval probe). It blocks the
// page while it loads, so it is a file of the build named by its content,
// which a browser keeps instead of asking for it again on every load.

declare global {
  interface Window {
    /** Whether the root was dark as the body began (the test's init script). */
    darkAtBody?: boolean;
  }
}

test.use({ colorScheme: "dark" });

test("paints the theme before the page shows, from a script the browser keeps", async ({
  page,
}) => {
  // Nothing of the page can show before its body exists.
  await page.addInitScript(() => {
    new MutationObserver((_, observer) => {
      if (document.body !== null) {
        window.darkAtBody = document.documentElement.classList.contains("dark");
        observer.disconnect();
      }
    }).observe(document, { childList: true, subtree: true });
  });
  const served = new Map<string, Response>();
  page.on("response", (response) => {
    served.set(new URL(response.url()).pathname, response);
  });

  await page.goto("/");

  // The one script in <head> that holds the page up: no module, not async.
  const blocking = page.locator(
    'head > script:not([type="module"]):not([async]):not([defer])'
  );
  await expect(blocking).toHaveCount(1);
  const src = (await blocking.getAttribute("src")) ?? "";
  expect(src).toMatch(/^\/assets\/theme-[\w-]{8,}\.js$/u);
  expect(served.get(src)?.headers()["cache-control"]).toBe(
    "public, max-age=31536000, immutable"
  );
  expect(await page.evaluate(() => window.darkAtBody)).toBeTruthy();
});
