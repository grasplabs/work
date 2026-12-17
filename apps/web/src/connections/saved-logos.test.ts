import { globSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { vendorServers } from "../../../../packages/connectors/testing.ts";
import { logoTypeOf } from "../../../connect/src/logo-type.ts";
import { maxBuiltInLogoBytes } from "./built-in-logo-size.ts";
import { logoOf, savedLogos } from "./saved-logos.ts";

// The logos the web app ships for the built-ins, as
// scripts/built-in-logos.ts saves them, and which picture a connector shows.

const folder = path.join(import.meta.dirname, "built-in-logos");
const files = readdirSync(folder).map((file) => ({
  bytes: new Uint8Array(readFileSync(path.join(folder, file))),
  id: path.parse(file).name,
  ending: path.extname(file),
}));
const connectors = path.resolve(
  import.meta.dirname,
  "../../../../packages/connectors"
);
const overrides = globSync("*/logo.png", { cwd: connectors }).map((file) => ({
  bytes: new Uint8Array(readFileSync(path.join(connectors, file))),
  id: path.dirname(file),
  ending: ".png",
}));
describe("the logos the web app ships", () => {
  it("have one cached file at most per built-in and an optional local override", () => {
    expect(files).not.toHaveLength(0);
    const builtIns = new Set([
      ...vendorServers.map(({ name }) => name),
      ...globSync("*/src/index.ts", { cwd: connectors }).map((file) =>
        path.dirname(path.dirname(file))
      ),
    ]);
    expect(
      [...files, ...overrides].filter(({ id }) => !builtIns.has(id))
    ).toStrictEqual([]);
    expect(new Set(files.map(({ id }) => id)).size).toBe(files.length);
  });

  it("are PNG images within the size the script saves", () => {
    expect(
      [...files, ...overrides].filter(
        ({ bytes, ending }) =>
          ending !== ".png" ||
          logoTypeOf(bytes) !== "image/png" ||
          bytes.byteLength > maxBuiltInLogoBytes
      )
    ).toStrictEqual([]);
  });
});

describe(savedLogos, () => {
  it("uses explicit overrides before brand marks and cached icons, by exact catalog ID", () => {
    const saved = savedLogos(
      {
        "./built-in-logos/notion.png": "unused",
        "./built-in-logos/linear.png": "unused",
        "./built-in-logos/miro.png": "old",
        "./built-in-logos/example.png": "example",
      },
      {
        "../connectors/linear/logo.png": "linear",
        "../connectors/miro/logo.png": "miro",
        "../connectors/google-workspace/logo.png": "google",
        "../connectors/microsoft-365/logo.png": "microsoft",
      }
    );
    expect(Object.fromEntries(saved)).toStrictEqual({
      linear: "linear",
      miro: "miro",
      google: "google",
      microsoft: "microsoft",
      example: "example",
    });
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
