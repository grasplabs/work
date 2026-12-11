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
});
