// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { cardGone } from "../src/card.ts";
import { designOf } from "../src/design.ts";
import { mountMaking } from "../src/making.ts";
import type { Making } from "../src/making.ts";
import { closePage, comeIntoView, openPage, paintedOn, pass } from "./page.ts";

// The making scene: settling every pending step when stopped or when the
// graphics card goes, and falling back to a still picture while the card is away.

const mint = designOf({ shape: "orb", hue: "mint" });
let scene: Making | undefined;

const prepareHost = (): HTMLDivElement => {
  const host = document.createElement("div");
  document.body.append(host);
  return host;
};

const noop = () => {
  // Nothing is drawn in the test.
};
const gradient = () => ({ addColorStop: noop });

/** 2D canvas methods `making.js` uses for sparks and still drawings. */
const extendPaper = () => {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  const spy = vi.spyOn(HTMLCanvasElement.prototype, "getContext");
  const prev = spy.getMockImplementation();
  const paper = new Proxy(
    {},
    {
      get: (_, prop) => {
        if (
          prop === "createRadialGradient" ||
          prop === "createLinearGradient"
        ) {
          return gradient;
        }
        return noop;
      },
    }
  );
  spy.mockImplementation(function getContext(
    this: HTMLCanvasElement,
    kind: string
  ) {
    if (kind === "2d") {
      // SAFETY: only the 2D calls used by making.js and plain.js are exercised.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      return paper as never;
    }
    // SAFETY: delegates webgl2 to page.ts's stubbed context.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return prev?.call(this, kind as never) as never;
  });
};

describe("making", () => {
  beforeEach(() => {
    openPage();
    extendPaper();
  });

  afterEach(() => {
    scene?.stop();
    scene = undefined;
    if (cardGone()) {
      paintedOn()?.dispatchEvent(new Event("webglcontextrestored"));
    }
    closePage();
  });

  it("settles grow, name and born when stopped", async () => {
    const host = prepareHost();
    scene = mountMaking(host, { dark: false, calm: false });
    comeIntoView();
    let ready = false;
    const waitReady = async () => {
      await scene?.there;
      ready = true;
    };
    void waitReady();
    await pass(200, { until: () => ready });
    expect(ready).toBeTruthy();

    const pending = [
      scene.grow(1, mint),
      scene.name("Mila"),
      scene.born(mint, false),
    ];
    scene.stop();
    await expect(Promise.all(pending)).resolves.toStrictEqual([
      false,
      false,
      false,
    ]);
    // Calls after stop also settle at once.
    await expect(scene.grow(2, mint)).resolves.toBeFalsy();
  });

  it("plays on where its name comes before whom it will be is ready", async () => {
    scene = mountMaking(prepareHost(), { dark: false, calm: false });
    comeIntoView();
    let ready = false;
    const waitReady = async () => {
      await scene?.there;
      ready = true;
    };
    void waitReady();
    await pass(200, { until: () => ready });

    // Nobody was made ready in these colours yet.
    const coral = designOf({ shape: "orb", hue: "coral" });
    let born = false;
    const make = async (making: Making) => {
      void making.grow(3, coral);
      await making.name("Mila");
      born = await making.born(coral, false);
    };
    void make(scene);
    await pass(1200, { until: () => born });
    expect(born).toBeTruthy();
    expect(scene.places()?.soul).toBeDefined();
  });

  it("settles live steps when the graphics card goes, and mounts calm while it is gone", async () => {
    const host = prepareHost();
    scene = mountMaking(host, { dark: false, calm: false });
    comeIntoView();
    let ready = false;
    const waitReady = async () => {
      await scene?.there;
      ready = true;
    };
    void waitReady();
    await pass(200, { until: () => ready });
    expect(ready).toBeTruthy();

    const growing = scene.grow(1, mint);
    paintedOn()?.dispatchEvent(new Event("webglcontextlost"));
    expect(cardGone()).toBeTruthy();
    await expect(growing).resolves.toBeFalsy();

    scene.stop();
    // While the card is still gone, a new scene falls back to still mode immediately.
    const second = mountMaking(prepareHost(), { dark: false, calm: false });
    scene = second;
    await second.there;
    await expect(
      Promise.all([second.grow(1, mint), second.born(mint, false)])
    ).resolves.toStrictEqual([true, true]);
  });

  it("answers at once where motion is turned off just before the page hears of it", async () => {
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    vi.spyOn(motion, "matches", "get").mockReturnValue(true);
    vi.spyOn(window, "matchMedia").mockReturnValue(motion);
    scene = mountMaking(prepareHost(), { dark: false, calm: false });
    comeIntoView();
    await scene.there;
    await expect(
      Promise.all([scene.grow(1, mint), scene.born(mint, false)])
    ).resolves.toStrictEqual([true, true]);
  });
});
