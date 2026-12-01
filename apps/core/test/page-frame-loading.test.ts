import { sha256Hex } from "@grasp-os/shared/encoding";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { frameAccess, stageFrame } from "../src/page-frame.ts";
import { kitOf, loadFrame } from "./page-frames.ts";

// What a page's frame loads as it starts, and what only once imported
// (page-frame.ts, `FrameCode.lazy`): every App module of the build is
// asked for as the document is read, but a route's code the seal split
// out, which the router imports once the person goes there. The ways it
// could fail:
//
// - A page loads code of routes it doesn't show: what the seal split out
//   is never preloaded.
// - An `import()` an App's own code writes is taken for a split route's,
//   and loads late, or not at all once its token expired: only what the
//   build names as split out is left to load later.
// - A module loaded later runs unchecked bytes: the import map names
//   every module of the build with its integrity, those loaded later too.

/** A module's address, here a hash of its name: what its importers name. */
const addressOf = async (name: string): Promise<string> =>
  await sha256Hex(`page-frame-loading:${name}`);

/**
 * A build whose route tree imports its layout statically and its far
 * page with `import()`, split out by the seal; the layout imports a
 * helper of the App's own with an `import()` of its own.
 */
const splitBuild = async () => {
  const tree = await addressOf("tree");
  const layout = await addressOf("layout");
  const far = await addressOf("far");
  const helper = await addressOf("helper");
  const code = {
    entry: "app~tree",
    runtime: "kit~runtime",
    modules: {
      "app~tree": [
        'import "kit~runtime";',
        `import { layout } from "./${layout}.js";`,
        `export const far = () => import("./${far}.js");`,
        "export const routeTree = layout;",
        "",
      ].join("\n"),
      "app~layout": `export const layout = () => import("./${helper}.js");\n`,
      "app~far": 'export default "far";\n',
      "app~helper": 'export const helper = "helper";\n',
    },
    addresses: {
      "app~tree": tree,
      "app~layout": layout,
      "app~far": far,
      "app~helper": helper,
    },
    lazy: ["app~far"],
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
  return frame;
};

describe("what a page's frame loads as it starts", { timeout: 60_000 }, () => {
  it("asks for every App module as its document is read but a route's code the seal split out, each under the integrity the import map names", async () => {
    const frame = await splitBuild();
    const appAddress = (name: string): string => frame.addresses[name] ?? "";
    expect({
      preloaded: Object.keys(frame.preloads)
        .filter((address) => !address.includes("/_kit/"))
        .toSorted(),
      vouched: ["app~tree", "app~layout", "app~far", "app~helper"].map(
        (name) => frame.integrity[appAddress(name)] !== undefined
      ),
      sameIntegrity: Object.entries(frame.preloads).every(
        ([address, integrity]) => frame.integrity[address] === integrity
      ),
    }).toStrictEqual({
      preloaded: [
        appAddress("app~tree"),
        appAddress("app~layout"),
        appAddress("app~helper"),
      ].toSorted(),
      vouched: [true, true, true, true],
      sameIntegrity: true,
    });
  });
});
