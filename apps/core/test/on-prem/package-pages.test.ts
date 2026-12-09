import { describe, expect, it } from "vite-plus/test";

import {
  approvedFor,
  chartPackage,
  deskCharting,
  idp,
  writeDraft,
} from "../app-preview-harness.ts";
import { mockIdpWith } from "../idp.ts";
import { guardNetwork } from "../network-guard.ts";
import { askedPaths } from "../npm.ts";
import { loadFrame } from "../page-frames.ts";
import { notesApp } from "../preview-drafts.ts";
import { signedInApi } from "../sign-in.ts";

// A page with an approved package on-prem, air-gapped: the package builder
// the sandbox supervisor serves reads packages only from the mirror its
// `--packages-url` names (here the tests' registry, test/sandbox-setup.ts),
// and nothing else of the journey reaches outside (`guardNetwork`).

mockIdpWith(idp);
guardNetwork();

describe("an App's page with an approved package on-prem", () => {
  it("opens in a draft's preview with the package's files served from the App's address, the builder reading the mirror alone", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    const before = await askedPaths();
    await approvedFor(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });

    const frame = await loadFrame(await builder.api.apps.preview.open(app));
    const after = await askedPaths();
    const asked = after.slice(before.length);

    expect({
      loaded: frame?.status,
      // Its files, as the App's address serves them: the chart's code.
      served: Object.values(frame?.packages ?? {}).some((code) =>
        code.includes("aria-label")
      ),
      // Its tarball, from the mirror.
      mirror: asked.some((path) => path.includes(chart)),
    }).toStrictEqual({ loaded: 200, served: true, mirror: true });
  });
});
