// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vite-plus/test";

import { loadStartStyles } from "./page-parts.ts";

// What a page needs before it shows. The stylesheet every page paints with
// first comes linked in index.html (lean-parts.ts, `data-first-paint`):
// when it didn't come, the page says it couldn't load (main.tsx), as for
// any part it lacks, and shows no page without its look. Any other
// stylesheet on the page (a dev server's, a browser extension's) says
// nothing about it.

/** A stylesheet link in the head, and what its load left: rules, an empty sheet (Chromium's failure) or none. */
const linked = (
  sheet: "rules" | "empty" | "none",
  attributes: Record<string, string> = {}
): void => {
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = "/assets/some.css";
  for (const [name, value] of Object.entries(attributes)) {
    link.setAttribute(name, value);
  }
  const rules = { rules: [{}], empty: [], none: undefined }[sheet];
  Object.defineProperty(link, "sheet", {
    value: rules === undefined ? null : { cssRules: rules },
  });
  document.head.append(link);
};

describe("what a page needs before it shows", () => {
  afterEach(() => {
    document.head.replaceChildren();
  });

  it("starts once the stylesheet it paints with first came, whatever another one before it did", async () => {
    linked("empty");
    linked("rules", { "data-first-paint": "" });
    await expect(loadStartStyles("whole")).resolves.toBeUndefined();
  });

  it("doesn't start when that stylesheet failed to come, as Chromium or another browser says it", async () => {
    linked("rules");
    linked("empty", { "data-first-paint": "" });
    await expect(loadStartStyles("whole")).rejects.toThrow(
      "first stylesheet didn't load"
    );
    document.head.replaceChildren();
    linked("none", { "data-first-paint": "" });
    await expect(loadStartStyles("whole")).rejects.toThrow(
      "first stylesheet didn't load"
    );
  });

  it("starts on the dev server, whose page links none of its own", async () => {
    linked("empty");
    await expect(loadStartStyles("whole")).resolves.toBeUndefined();
  });
});
