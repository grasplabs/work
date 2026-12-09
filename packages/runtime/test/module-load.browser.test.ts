import { describe, expect, it } from "vite-plus/test";

import { moduleUnloaded } from "../src/app/module-load.ts";

// What a frame's page says of a start that failed as its modules loaded
// (page-runtime.ts): a module the browser couldn't load is no error of
// the App's, one whose code threw is. In a real browser, which words each
// its own way.

/** What importing `url` threw. */
const thrownBy = async (url: string): Promise<unknown> => {
  try {
    await import(url);
  } catch (error) {
    return error;
  }
  throw new Error(`${url} loaded.`);
};

/** A module of `code`, as a frame would import it. */
const moduleOf = (code: string): string =>
  URL.createObjectURL(new Blob([code], { type: "text/javascript" }));

describe("a frame's page failing to load its modules", () => {
  it("tells a module the browser couldn't load, itself or one it imports, from one whose code threw", async () => {
    const gone = new URL("/no-such-module.js", location.href).href;
    const importsGone = moduleOf(`import ${JSON.stringify(gone)};`);
    const throws = moduleOf(`throw new TypeError("The App broke.");`);
    expect({
      gone: moduleUnloaded(await thrownBy(gone)),
      importsGone: moduleUnloaded(await thrownBy(importsGone)),
      throws: moduleUnloaded(await thrownBy(throws)),
    }).toStrictEqual({ gone: true, importsGone: true, throws: false });
  });
});
