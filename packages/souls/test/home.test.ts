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
  CARD,
  closePage,
  comeIntoView,
  drawWith,
  openPage,
  paintedOn,
  pass,
} from "./page.ts";

// Home when all is done, where no graphics card draws those who lie there.

const NONE = "ANGLE (Google, SwiftShader driver)";
const design = designOf({ shape: "orb", hue: "mint" });
const team = [
  { id: "stephen", design },
  { id: "ada", design },
];

/** They are mounted, as large as on a page; `put` hears where each of them is drawn. */
const mount = async (how: { arrive: boolean; onPick?: () => void }) => {
  vi.resetModules();
  const { mountHome } = await import("../src/home.ts");
  const host = document.createElement("div");
  document.body.append(host);
  const home = mountHome(host, team, how);
  const paper = host.querySelector("canvas")?.getContext("2d");
  if (!paper) {
    throw new Error("Nothing to draw on.");
  }
  const put = vi.spyOn(paper, "setTransform");
  comeIntoView();
  return { home, put };
};
/** The browser takes the graphics card away, and goes on without one. */
const loseCard = () => {
  const on = paintedOn();
  if (!on) {
    throw new Error("Nothing was painted.");
  }
  on.dispatchEvent(new Event("webglcontextlost"));
  drawWith(NONE);
  on.dispatchEvent(new Event("webglcontextrestored"));
};

/** Where each of them is drawn, and how large, on a page that never had a graphics card. */
const lying = async (how: { arrive: boolean }) => {
  drawWith(NONE);
  const { home, put } = await mount(how);
  await pass(10);
  home.stop();
  const { calls } = put.mock;
  put.mockRestore();
  return calls;
};

describe("the Souls that lie on Home", () => {
  beforeEach(openPage);
  afterEach(closePage);

  it("lie in one still picture from the first where there is no graphics card", async () => {
    const still = await lying({ arrive: false });
    expect(still).not.toHaveLength(0);
    await expect(lying({ arrive: true })).resolves.toStrictEqual(still);
  });

  it("lie in that same picture where the graphics card goes as they come in", async () => {
    const still = await lying({ arrive: false });
    drawWith(CARD);
    const { put } = await mount({ arrive: true });
    await pass(60);
    loseCard();
    await pass(10);
    expect(put.mock.calls.slice(-team.length)).toStrictEqual(
      still.slice(-team.length)
    );
  });

  it("make way at once where it goes as they leave", async () => {
    const { home } = await mount({ arrive: false });
    await pass(60);
    const told = vi.fn<(what: string) => void>();
    void home.call("ada").then(() => {
      told("the page may go over to her");
    });
    void home.gone.then(() => {
      told("all are gone");
    });
    await pass(1);
    expect(told).not.toHaveBeenCalled();
    loseCard();
    await pass(1);
    expect(told.mock.calls).toStrictEqual([
      ["the page may go over to her"],
      ["all are gone"],
    ]);
  });
});
