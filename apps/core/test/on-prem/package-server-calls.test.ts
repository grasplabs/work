import { serverPackageBytes } from "@grasp-os/shared/packages";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { appFiles, approved, chart, mathsOf } from "../app-packages-harness.ts";
import { idp } from "../app-preview-harness.ts";
import { mockIdpWith } from "../idp.ts";
import { makeLive } from "../live-version.ts";
import { guardNetwork } from "../network-guard.ts";
import { appWith, calledAs, seal } from "../sealed-apps.ts";

// An App's server code with an approved package as large as one may be,
// on-prem and air-gapped: sealed, its package's text sent to the sandbox
// with the App's modules as it is inspected, and again on each call, each
// within what the supervisor takes in one message; nothing of the journey
// reaches outside (`guardNetwork`).

mockIdpWith(idp);
guardNetwork();

describe("an App's server package as large as one may be, on-prem", () => {
  it("is published with the App and runs its server function, the network blocked", async () => {
    const [page, server] = [
      await chart(),
      await mathsOf(serverPackageBytes - 16 * 1024),
    ];
    const fixture = await appWith(appFiles(page, server), "Charts");
    await approved(fixture, [page, server]);
    const release = await seal(fixture);
    await makeLive(env, fixture.owner, fixture.app, 1);
    const called = await calledAs(
      fixture.owner,
      fixture.app,
      { name: "points.doubled", kind: "query" },
      { n: 21 }
    );
    const packaged = release.manifest.artifacts.filter(({ path }) =>
      path.startsWith("packages/")
    );

    expect({
      // Its package's file most of what an App's server packages may be.
      large: packaged.some(
        ({ bytes }) => bytes > serverPackageBytes - 32 * 1024
      ),
      called,
    }).toStrictEqual({ large: true, called: { ok: true, value: 42 } });
  });
});
