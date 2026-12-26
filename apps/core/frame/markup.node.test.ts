import { describe, expect, it } from "vite-plus/test";

import { markupAllowed } from "./markup.ts";

// Which strings a page's frame lets the browser parse (markup.ts), in Node
// (the root config's "scripts" project). That the browsers read no tag
// this doesn't is for the attack tests, in browsers (e2e/attack-apps.ts).

describe(markupAllowed, () => {
  it("lets through markup that names no element refused", () => {
    const allowed = [
      "",
      "plain text, 1 < 2 and 3 > 2",
      "<p class='link'>a link</p>",
      '<svg viewBox="0 0 1 1"><image href="x.png"/></svg>',
      "<links></links><metal>",
      "<!-- a note --><!DOCTYPE html>",
      "<",
    ];
    expect(allowed.filter((text) => !markupAllowed(text))).toStrictEqual([]);
  });

  it("refuses an element that holds a document, or that has an address or a refresh of its own, however its tag is written", () => {
    const refused = [
      "<iframe>",
      "<IFrame src=x>",
      "</iframe>",
      "<iframe",
      "<iframe/>",
      "<object\tdata=x>",
      "<embed\u0001/>",
      "<embed\u007F/>",
      "<x:iframe>",
      "<iframe:x>",
      "<p <iframe>",
      "<frameset>",
      "<link rel=preconnect>",
      "<meta http-equiv=refresh>",
      "<base href=x>",
      '<!DOCTYPE x [<!ENTITY y "z">]>',
      "<!-- <iframe> -->",
    ];
    expect(refused.filter((text) => markupAllowed(text))).toStrictEqual([]);
  });
});
