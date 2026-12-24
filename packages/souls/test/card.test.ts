// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { designOf } from "../src/design.ts";
import {
  closePage,
  comeIntoView,
  drawWith,
  openPage,
  paintedOn,
  pass,
} from "./page.ts";

const mint = designOf({ shape: "orb", hue: "mint" });
const BY_ITSELF =
  "ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0)), SwiftShader driver)";

/** A page nothing was drawn on yet, and what hears of its card. */
const freshPage = async () => {
  vi.resetModules();
  const { onCard, mountFigure, mountHead, supported } =
    await import("../src/draw.ts");
  const heard = vi.fn<(here: boolean) => void>();
  onCard(heard);
  return { onCard, mountFigure, mountHead, supported, heard };
};
/** Where a figure stands there. */
const putCanvas = () => {
  const canvas = document.createElement("canvas");
  document.body.append(canvas);
  return canvas;
};
/** Draws a head there. */
const drawHead = async (
  mountHead: Awaited<ReturnType<typeof freshPage>>["mountHead"]
) => {
  const head = mountHead(mint);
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
  return head;
};

describe("the graphics card", () => {
  beforeEach(openPage);
  afterEach(closePage);

  it.each([
    { name: BY_ITSELF },
    { name: "llvmpipe (LLVM 15.0.7, 256 bits)" },
    { name: "llvmpipe, or similar", openly: true },
    {
      name: "ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11 vs_5_0 ps_5_0)",
    },
  ])("is not there for a browser that draws with $name", async (browser) => {
    drawWith(browser.name, browser.openly);
    const { mountFigure, supported, heard } = await freshPage();
    expect(supported()).toBeFalsy();
    // Whoever asks for a picture hears it, and something else is shown.
    const figure = mountFigure(putCanvas(), mint);
    comeIntoView();
    await pass(2);
    expect(heard.mock.calls).toStrictEqual([[false]]);
    figure.stop();
  });

  it("doesn't come back where the browser goes on without it", async () => {
    const { mountHead, supported, heard } = await freshPage();
    const head = await drawHead(mountHead);
    paintedOn()?.dispatchEvent(new Event("webglcontextlost"));
    drawWith(BY_ITSELF);
    paintedOn()?.dispatchEvent(new Event("webglcontextrestored"));
    expect(heard.mock.calls).toStrictEqual([[false]]);
    expect(supported()).toBeFalsy();
    head.stop();
  });

  it("is heard to go and to come back on a page with no more than a head", async () => {
    const { onCard, mountHead, heard } = await freshPage();
    const head = await drawHead(mountHead);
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
