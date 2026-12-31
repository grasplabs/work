import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { makeConfig } from "@lingui/conf";
import { formatter } from "@lingui/format-po";
import { build } from "vite-plus";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { catalogParts } from "./catalog-parts.ts";

/** What a build of `files` writes, with one part for every catalog it imports: the whole build's. */
const built = async (files: Record<string, string>): Promise<string> => {
  const root = await mkdtemp(path.join(tmpdir(), "catalog-parts-"));
  onTestFinished(async () => {
    await rm(root, { recursive: true });
  });
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(root, name);
    // oxlint-disable-next-line no-await-in-loop -- a handful of small files
    await mkdir(path.dirname(file), { recursive: true });
    // oxlint-disable-next-line no-await-in-loop -- a handful of small files
    await writeFile(file, text);
  }
  const { plugin } = catalogParts({
    linguiConfig: makeConfig(
      {
        rootDir: root,
        sourceLocale: "en",
        locales: ["en", "nl"],
        catalogs: [{ path: "<rootDir>/{locale}/messages", include: [root] }],
        format: formatter({ explicitIdAsDefault: true }),
      },
      { skipValidation: true }
    ),
    partOf: () => "site",
    modules: (graph) => graph.getModuleIds(),
  });
  const written = await build({
    root,
    configFile: false,
    logLevel: "silent",
    plugins: [plugin],
    build: { write: false, rolldownOptions: { input: `${root}/main.js` } },
  });
  return JSON.stringify(written);
};

describe("a part of the catalogs", () => {
  it("keeps what the part's own modules say, whichever part a catalog is imported as", async () => {
    const code = await built({
      "nl/messages.po": [
        'msgid "used"\nmsgstr "gebruikt"',
        'msgid "later"\nmsgstr "straks"',
        'msgid "elsewhere"\nmsgstr "ergens anders"',
      ].join("\n\n"),
      "main.js": `
      import("./nl/messages.po").then(console.log);
      import("./nl/messages.po?lean=page").then(console.log);
      import("./later.js");
      console.log("used");`,
      "later.js": 'console.log("later");',
    });
    expect(code).toContain("gebruikt");
    expect(code).toContain("straks");
    expect(code).not.toContain("ergens anders");
  });
});
