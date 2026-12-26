import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { buildCachePrefix } from "../../src/apps/versions/build-cache.ts";
import { inspectAppCode, buildPages } from "../../src/apps/versions/builds.ts";
import { builderVersion } from "../../src/packages/builder.ts";
import { packageFileKey } from "../../src/packages/files.ts";
import { appFiles, approved, chart, maths } from "../app-packages-harness.ts";
import { appWith } from "../sealed-apps.ts";
import { onPrem } from "./builds-harness.ts";

// An App's approved packages on-prem: built by the package builder the
// sandbox supervisor serves beside the sandbox (scripts/workerd-sandbox.ts),
// which answers its version and names it on each answer as the gateway
// does on Cloudflare, so core keeps what it made the same way.

describe("an App's approved packages on-prem", () => {
  it("are built by the supervisor's package builder for the App's pages and server code, and kept under the version it answers", async () => {
    const [page, server] = [await chart(), await maths()];
    const files = appFiles(page, server);
    const fixture = await appWith(files, "Charts");
    await approved(fixture, [page, server]);

    const pages = await buildPages(onPrem, files.files, fixture.app);
    const code = await inspectAppCode(onPrem, files.files, fixture.app);
    const version = await builderVersion(onPrem);
    const kept = await env.FILES.list({
      prefix: `${buildCachePrefix}builder-${version}/package-modules/`,
    });
    const loaded = pages.ok ? Object.values(pages.closure.packages) : [];
    const stored = await Promise.all(
      loaded.map(
        async ({ sha256 }) =>
          (await env.FILES.head(packageFileKey(sha256))) !== null
      )
    );

    expect({
      built: pages.ok && code.ok,
      // Its files kept apart, by their bytes' SHA-256, never in the build.
      bundled: loaded.length > 0 && stored.every(Boolean),
      // The pages' build and the server code's.
      kept: kept.objects.length,
    }).toStrictEqual({ built: true, bundled: true, kept: 2 });
  });
});
