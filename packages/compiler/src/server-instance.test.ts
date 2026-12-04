import { build as esbuild } from "esbuild-wasm";
import { describe, expect, it } from "vite-plus/test";

import { buildServerInstance } from "./server-instance.ts";

// A release's server code as the copy each call evaluates afresh
// (server-instance.ts), built with esbuild's WebAssembly as the package
// builder builds it, then evaluated here as core's run module evaluates it.

/**
 * A release whose modules declare, at their top level, every name a
 * wrapper could use, a `let instance = null` singleton of a package's, a
 * top-level await, and count their calls in module state.
 */
const modules = {
  "app~.grasp~app.js": `import { names } from "app~server~names.js";
import { made } from "pkg~single.js";
export default { names, made };
`,
  "app~server~names.js": `const instance = "instance";
let out = "out";
const exports = "exports";
var module = "module";
function require() { return "require"; }
class registered {}
const runFunction = "runFunction";
const instantiate = "instantiate";
let take = "take";
const __graspServerInstance = "handed";
await Promise.resolve();
export const names = [instance, out, exports, module, require(), typeof registered, runFunction, instantiate, take, __graspServerInstance];
`,
  "pkg~single.js": `let instance = null;
const getInstance = () => (instance ??= { at: "made" });
export const made = getInstance().at;
`,
  "runner.js": `let instance = null;
let calls = 0;
export const runFunction = (registered) => {
  calls += 1;
  instance ??= "runner";
  return { calls, instance, ...registered };
};
`,
};

/** `code`, the built copy, as an ES module of its own. */
const loaded = async (code: string): Promise<unknown> =>
  await import(`data:text/javascript,${encodeURIComponent(code)}`);

/** What one call answers: a fresh copy evaluated, then its runner run. */
const callOf = async (copy: unknown): Promise<unknown> => {
  const instantiate: unknown =
    typeof copy === "object" && copy !== null
      ? Reflect.get(copy, "instantiate")
      : undefined;
  if (typeof instantiate !== "function") {
    throw new TypeError("The copy has no instantiate");
  }
  let answer: unknown;
  await Reflect.apply(instantiate, undefined, [
    (registered: unknown, runFunction: (given: unknown) => unknown) => {
      answer = runFunction(registered);
    },
  ]);
  return answer;
};

describe("a release's server code as each call's own copy", () => {
  it("builds whatever names its modules declare at their top level, and evaluates afresh for each call", async () => {
    const built = await buildServerInstance(
      modules,
      { app: "app~.grasp~app.js", runner: "runner.js" },
      esbuild
    );
    if (!built.ok) {
      throw new Error(built.refusals.join("\n"));
    }
    const copy = await loaded(built.code);
    const answer = {
      calls: 1,
      instance: "runner",
      names: [
        "instance",
        "out",
        "exports",
        "module",
        "require",
        "function",
        "runFunction",
        "instantiate",
        "take",
        "handed",
      ],
      made: "made",
    };
    // Each call counts from 1: none finds what the last left.
    expect([await callOf(copy), await callOf(copy)]).toStrictEqual([
      answer,
      answer,
    ]);
  });

  it("refuses a release that names a module it doesn't hold", async () => {
    const built = await buildServerInstance(
      {
        "app~.grasp~app.js": `import gone from "app~gone.js";\nexport default gone;\n`,
      },
      { app: "app~.grasp~app.js", runner: "app~.grasp~app.js" },
      esbuild
    );
    expect(built).toStrictEqual({
      ok: false,
      refusals: ["app~gone.js isn't among the release's modules"],
    });
  });
});
