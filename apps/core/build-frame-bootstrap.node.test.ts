import { describe, expect, it } from "vite-plus/test";

import { bundleFrameBootstrap } from "./build-frame-bootstrap.ts";

// The frame's bootstrap as core puts it inline (build-frame-bootstrap.ts),
// in Node (the root config's "scripts" project): one strict function
// called at once, so nothing it keeps is a binding of the window's global
// scope, and no module syntax, which an inline classic script can't hold.

describe("the frame's bootstrap", () => {
  it("is one strict function called at once, importing and exporting nothing", async () => {
    const text = await bundleFrameBootstrap();

    expect({
      opens: text.startsWith('"use strict";\n(function() {'),
      closes: text.trimEnd().endsWith("})();"),
      modular: /^\s*(?:import|export)\b/mu.test(text),
    }).toStrictEqual({ opens: true, closes: true, modular: false });
  });

  it("enters by nothing another frame of the App's address could replace: no fetch, no promise's then read, no global Error", async () => {
    const text = await bundleFrameBootstrap();

    expect({
      promise: text.match(/\bPromise\b[\w.]*/gu),
      fetches: /\bfetch\b/u.test(text),
      thens: /\.then\(/u.test(text),
      errors: /\bnew Error\(/u.test(text),
    }).toStrictEqual({
      promise: ["Promise.prototype.then"],
      fetches: false,
      thens: false,
      errors: false,
    });
  });
});
