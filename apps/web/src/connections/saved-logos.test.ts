import { globSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  logoTypeOf,
  maxBuiltInLogoBytes,
} from "../../../connect/src/logos/logo-type.ts";
import { suiteByServer } from "./brands.ts";
import { logoOf } from "./saved-logos.ts";

const connectors = path.resolve(
  import.meta.dirname,
  "../../../../packages/connectors"
);

describe("built-in connector logos", () => {
  // A connector Logo.dev has no usable logo for ships none: the web draws
  // its letter mark (provider-mark.tsx), as for a logo that doesn't load.
  it("ships a local PNG only for a connector of the release, under its catalog ID", () => {
    const ids = new Set(
      globSync(["*/index.ts", "*/package.json"], {
        cwd: connectors,
      }).map((file) => path.dirname(file))
    );
    const images = globSync("*/logo.png", { cwd: connectors });
    expect(
      images.map((file) => path.dirname(file)).filter((id) => !ids.has(id))
    ).toStrictEqual([]);
    for (const file of images) {
      const id = path.dirname(file);
      const bytes = new Uint8Array(readFileSync(path.join(connectors, file)));
      expect(logoTypeOf(bytes)).toBe("image/png");
      expect(bytes.byteLength).toBeLessThanOrEqual(maxBuiltInLogoBytes);
      const provider = suiteByServer.get(id)?.provider ?? id;
      expect(logoOf(provider, null)).toContain(`/connectors/${id}/logo.png`);
    }
  });

  it("resolves suite IDs and keeps product marks and custom URLs distinct", () => {
    const id = `mcp_${"0".repeat(32)}`;
    const served = `/api/catalog/logos/connector/${id}`;
    expect(logoOf("google", served)).toContain(
      "/connectors/google-workspace/logo.png"
    );
    expect(logoOf("microsoft", served)).toContain(
      "/connectors/microsoft-365/logo.png"
    );
    expect(logoOf("gmail", served)).toBeNull();
    expect(logoOf(id, served)).toBe(served);
    expect(logoOf("miro-copy", null)).toBeNull();
  });
});
