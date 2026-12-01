import { sha256Hex } from "@grasp-os/shared/encoding";
import { pageModuleFailed } from "@grasp-os/shared/pages";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { frameAccess, stageFrame } from "../src/page-frame.ts";
import { kitOf, loadFrame } from "./page-frames.ts";

// What a page's frame loads as it starts, and what only once imported
// (page-frame.ts `startingModules`, `servedModule`): the App's modules the
// page's module imports statically are asked for as the document is read;
// a module only an `import()` reaches, a route's split page, is asked for
// once imported. The ways it could fail:
//
// - A module the page starts with is left to its importer, each level of
//   imports a round trip: every module the page's module reaches
//   statically is preloaded, its imports' imports too.
// - A module loaded later runs unchecked bytes: the import map names
//   every module of the build with its integrity, those loaded later too.
// - A module loaded later can't be loaded any more (its token expired)
//   and the page shows an error: each `import()` of one is served with the
//   runtime's catch, which starts the frame again (lost-modules.ts).
// - A string that merely spells a module's address is taken for an
//   import, and rewritten: only the lexer's imports are.

/** A module's address, here a hash of its name: what its importers name. */
const addressOf = async (name: string): Promise<string> =>
  await sha256Hex(`page-frame-loading:${name}`);

/**
 * A build whose route tree imports its layout statically and its far
 * page with `import()`; the far page imports a part of its own.
 */
const splitBuild = async () => {
  const tree = await addressOf("tree");
  const layout = await addressOf("layout");
  const far = await addressOf("far");
  const part = await addressOf("part");
  const modules = {
    "app~tree": [
      'import "kit~runtime";',
      `import { layout } from "./${layout}.js";`,
      `export const far = () => import("./${far}.js");`,
      `export const spelled = "./${far}.js";`,
      "export const routeTree = layout;",
      "",
    ].join("\n"),
    "app~layout": 'export const layout = "layout";\n',
    "app~far": `import { part } from "./${part}.js";\nexport default part;\n`,
    "app~part": 'export const part = "part";\n',
  };
  const code = {
    entry: "app~tree",
    runtime: "kit~runtime",
    modules,
    addresses: {
      "app~tree": tree,
      "app~layout": layout,
      "app~far": far,
      "app~part": part,
    },
    ...(await kitOf({ "kit~runtime": "export const run = 1;\n" })),
    css: "",
  };
  const artifact = await sha256Hex(`page-frame-loading:${crypto.randomUUID()}`);
  await stageFrame(env, artifact, code);
  const frame = await loadFrame({
    artifact,
    frameToken: await frameAccess(env, artifact),
  });
  if (frame === null) {
    throw new Error("The build's frame wasn't served.");
  }
  return { frame, far };
};

describe("what a page's frame loads as it starts", { timeout: 60_000 }, () => {
  it("asks for what the page's module imports statically as its document is read, and for what only an import() reaches once imported, each under the integrity the import map names", async () => {
    const { frame } = await splitBuild();
    const appAddress = (name: string): string => frame.addresses[name] ?? "";
    expect({
      preloaded: Object.keys(frame.preloads)
        .filter((address) => !address.includes("/_kit/"))
        .toSorted(),
      vouched: ["app~tree", "app~layout", "app~far", "app~part"].map(
        (name) => frame.integrity[appAddress(name)] !== undefined
      ),
      sameIntegrity: Object.entries(frame.preloads).every(
        ([address, integrity]) => frame.integrity[address] === integrity
      ),
    }).toStrictEqual({
      preloaded: [appAddress("app~tree"), appAddress("app~layout")].toSorted(),
      vouched: [true, true, true, true],
      sameIntegrity: true,
    });
  });

  it("serves each import() of the App's modules with the runtime's catch, and a string that merely spells an address as it is", async () => {
    const { frame, far } = await splitBuild();
    const tree = frame.modules["app~tree"] ?? "";
    const { search } = new URL(frame.page.entry);
    expect({
      imported: tree.includes(
        `import(${JSON.stringify(`./${far}.js${search}`)}).catch(globalThis[Symbol.for(${JSON.stringify(pageModuleFailed)})])`
      ),
      spelled: tree.includes(`export const spelled = "./${far}.js";`),
      // Served under its token like any other, once asked for.
      far: frame.modules["app~far"]?.startsWith("import { part }"),
    }).toStrictEqual({ imported: true, spelled: true, far: true });
  });
});
