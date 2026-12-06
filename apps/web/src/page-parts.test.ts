import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { loadStartStyles } from "./page-parts.ts";

// What a page needs before it shows. The stylesheet every page paints with
// first comes linked in index.html (lean-parts.ts): when it didn't come,
// the page says it couldn't load (main.tsx), as for any part it lacks,
// and shows no page without its look.

/** A page whose index.html links a stylesheet that came, or failed. */
const page = (linked: "came" | "failed" | "none"): void => {
  const link = {
    came: { sheet: { cssRules: [{}] } },
    // Chromium's: an empty sheet. Others give none.
    failed: { sheet: { cssRules: [] } },
    none: null,
  }[linked];
  vi.stubGlobal("document", {
    head: { querySelector: () => link },
    querySelector: () => null,
  });
};

describe("what a page needs before it shows", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts once the stylesheet it paints with first came", async () => {
    page("came");
    await expect(loadStartStyles("whole")).resolves.toBeUndefined();
  });

  it("doesn't start when that stylesheet failed to come", async () => {
    page("failed");
    await expect(loadStartStyles("whole")).rejects.toThrow(
      "first stylesheet didn't load"
    );
    vi.stubGlobal("document", {
      head: { querySelector: () => ({ sheet: null }) },
      querySelector: () => null,
    });
    await expect(loadStartStyles("whole")).rejects.toThrow(
      "first stylesheet didn't load"
    );
  });

  it("starts on the dev server, whose page links no stylesheet", async () => {
    page("none");
    await expect(loadStartStyles("whole")).resolves.toBeUndefined();
  });
});
