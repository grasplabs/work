// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { onCard } from "../src/card.ts";
import { designOf } from "../src/design.ts";
import { mountHead } from "../src/head.ts";
import { closePage, openPage, paintedOn, pass } from "./page.ts";

describe("the graphics card", () => {
  beforeEach(openPage);
  afterEach(closePage);

  it("is heard to go and to come back on a page with no more than a head", async () => {
    const heard = vi.fn<(here: boolean) => void>();
    onCard(heard);
    const head = mountHead(designOf({ shape: "orb", hue: "mint" }));
    const paper = {
      canvas: document.createElement("canvas"),
      size: 40,
      drawn: false,
    };
    await pass(200, {
      step: () => {
        head.draw(paper);
      },
      until: () => paper.drawn,
    });

    paintedOn()?.dispatchEvent(new Event("webglcontextlost"));
    expect(heard.mock.calls).toStrictEqual([[false]]);
    // Who asks only now, as a page opened since does, hears it too.
    const late = vi.fn<(here: boolean) => void>();
    onCard(late);
    paintedOn()?.dispatchEvent(new Event("webglcontextrestored"));
    expect(heard.mock.calls).toStrictEqual([[false], [true]]);
    expect(late.mock.calls).toStrictEqual([[false], [true]]);
    head.stop();
  });
});
