import { expect } from "@playwright/test";
import type { Response } from "@playwright/test";

import { test } from "./csp.ts";

// The theme script (apps/web/src/theme.js) gives the page its light or
// dark before anything of it shows, and keeps Zod jitless before the app
// runs (the CSP fixture fails the test on Zod's eval probe). It and the
// sidebar's fold script block the page while they load, so each is a file
// of the build named by its content, which a browser keeps instead of
// asking for it again on every load.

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

  // The scripts in <head> that hold the page up (no module, not async):
  // the theme's, and Damsko's that folds the sidebar of the app's empty
  // frame as the person left it (apps/web/outline-prerender.ts). Each a
  // file of the build named by its content, which a browser keeps.
  const blocking = page.locator(
    'head > script:not([type="module"]):not([async]):not([defer])'
  );
  const sources = await blocking.evaluateAll((scripts) =>
    scripts.map((script) => script.getAttribute("src") ?? "")
  );
  expect(sources).toStrictEqual([
    expect.stringMatching(/^\/assets\/theme-[\w-]{8,}\.js$/u),
    expect.stringMatching(/^\/assets\/sidebar-fold-[\w-]{8,}\.js$/u),
  ]);
  for (const src of sources) {
    expect(served.get(src)?.headers()["cache-control"]).toBe(
      "public, max-age=31536000, immutable"
    );
  }
  expect(await page.evaluate(() => window.darkAtBody)).toBeTruthy();
});
