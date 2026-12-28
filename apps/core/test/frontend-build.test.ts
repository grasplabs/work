import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { frontendBuild } from "../src/http/frontend.ts";

// Which build of the frontend core serves, as every connection's first
// round trip tells the page (apps/web/src/core/newer-build.ts): read from the
// frontend's page in the static files, once per isolate.

/** The static files, answering the frontend's page with each of `pages` in turn, and how often they were asked. */
const assetsWith = (
  pages: (() => Response)[]
): { assets: Fetcher; asked: () => number } => {
  let asked = 0;
  return {
    assets: {
      fetch: async () => {
        const page = pages[Math.min(asked, pages.length - 1)];
        asked += 1;
        return await Promise.resolve(
          page?.() ?? new Response(null, { status: 404 })
        );
      },
      connect: (address, options) => env.ASSETS.connect(address, options),
    },
    asked: () => asked,
  };
};

/** A built page of the frontend, its entry named `file`, written as a build may write it. */
const builtPage = (script: string) => () =>
  new Response(
    `<!doctype html><html><head><script src="/src/theme.js"></script>${script}<link rel="modulepreload" href="/assets/vendor-Ab12Cd34.js"></head><body></body></html>`,
    { headers: { "content-type": "text/html" } }
  );

describe("the frontend build core serves", () => {
  it("is the page's entry module's name, however its tag is written, read once for every connection", async () => {
    const double = assetsWith([
      builtPage(
        '<script type="module" crossorigin src="/assets/index-B3xk9aQ1.js"></script>'
      ),
    ]);
    const reordered = assetsWith([
      builtPage(
        "<script crossorigin src='/assets/index-Dk4m2Xq7.js' type=module></script>"
      ),
    ]);

    const answers = await Promise.all([
      frontendBuild(double.assets),
      frontendBuild(double.assets),
      frontendBuild(reordered.assets),
    ]);

    expect({
      answers,
      asked: [double.asked(), reordered.asked()],
    }).toStrictEqual({
      answers: ["index-B3xk9aQ1.js", "index-B3xk9aQ1.js", "index-Dk4m2Xq7.js"],
      asked: [1, 1],
    });
  });

  it("is none where the page loads no entry: core without a frontend", async () => {
    const { assets } = assetsWith([builtPage("")]);

    await expect(frontendBuild(assets)).resolves.toBeNull();
  });

  it("fails while the page can't be read, and is read again by the next connection rather than kept failed", async () => {
    const { assets, asked } = assetsWith([
      () => new Response("unavailable", { status: 503 }),
      builtPage(
        '<script type="module" crossorigin src="/assets/index-B3xk9aQ1.js"></script>'
      ),
    ]);

    const failed = await frontendBuild(assets).catch(() => "failed");
    const next = await frontendBuild(assets);
    const after = await frontendBuild(assets);

    expect({ failed, next, after, asked: asked() }).toStrictEqual({
      failed: "failed",
      next: "index-B3xk9aQ1.js",
      after: "index-B3xk9aQ1.js",
      asked: 2,
    });
  });
});
