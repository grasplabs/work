import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { logoTypeOf } from "../../../connect/src/logo-type.ts";
import { vendorServers } from "../../../connect/vendor-servers.ts";
import { isBrand } from "./brands.ts";
import { maxBuiltInLogoBytes } from "./built-in-logo-size.ts";
import { logoOf } from "./saved-logos.ts";

// The logos the web app ships for the built-ins, as
// scripts/built-in-logos.ts saves them, and which picture a connector shows.

const folder = path.join(import.meta.dirname, "built-in-logos");
const files = readdirSync(folder).map((file) => ({
  bytes: new Uint8Array(readFileSync(path.join(folder, file))),
  id: path.parse(file).name,
  ending: path.extname(file),
}));
const endings: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
};

describe("the logos the web app ships", () => {
  it("are each of a built-in that exists and has no mark of the product's own, one a built-in", () => {
    expect(files).not.toHaveLength(0);
    const builtIns = new Set(vendorServers.map(({ name }) => name));
    expect(
      files.filter(({ id }) => !builtIns.has(id) || isBrand(id))
    ).toStrictEqual([]);
    expect(new Set(files.map(({ id }) => id)).size).toBe(files.length);
  });

  it("are each the raster image its name says, within the size the script saves", () => {
    expect(
      files.filter(
        ({ bytes, ending }) =>
          endings[ending] === undefined ||
          logoTypeOf(bytes) !== endings[ending] ||
          bytes.byteLength > maxBuiltInLogoBytes
      )
    ).toStrictEqual([]);
  });
});

describe(logoOf, () => {
  const served = "/api/catalog/logos/connector/any";

  it("is none for a connector with the product's own mark, else the one shipped, else the one core serves", () => {
    expect(logoOf("miro", served)).toMatch(/\/built-in-logos\/miro\.png/u);
    expect({
      drawn: logoOf("notion", served),
      servedByCore: logoOf(`mcp_${"0".repeat(32)}`, served),
      neither: logoOf("not-a-built-in", null),
    }).toStrictEqual({
      drawn: null,
      servedByCore: served,
      neither: null,
    });
  });
});
