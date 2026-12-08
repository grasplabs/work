import { packageModuleName } from "@grasp-os/compiler";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { buildCachePrefix } from "../../src/build-cache.ts";
import { builderVersion } from "../../src/packages/builder.ts";
import { buildPages } from "../../src/pages.ts";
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
    const request = await approved(fixture, [page, server]);

    const pages = await buildPages(onPrem, files.files, fixture.app);
    const version = await builderVersion(onPrem);
    const kept = await env.FILES.list({
      prefix: `${buildCachePrefix}builder-${version}/package-modules/`,
    });
    const pageModule = packageModuleName(page, request.graphHash).slice(0, -3);

    expect({
      built: pages.ok,
      bundled:
        pages.ok &&
        "modules" in pages &&
        Object.keys(pages.modules).some((name) => name.startsWith(pageModule)),
      // The check of what was asked for, for a page and for server code,
      // and the pages' build and the server code's.
      kept: kept.objects.length,
    }).toStrictEqual({ built: true, bundled: true, kept: 4 });
  });
});
