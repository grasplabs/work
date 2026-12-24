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

/** Where each of them lies in the one picture there is in the end, and how large. */
const lying = async (
  how: { arrive: boolean },
  { goes = false }: { goes?: boolean } = {}
) => {
  vi.resetModules();
  const { mountHome } = await import("../src/home.ts");
  const host = document.createElement("div");
  document.body.append(host);
  drawWith(goes ? CARD : NONE);
  const home = mountHome(host, team, how);
  const paper = host.querySelector("canvas")?.getContext("2d");
  if (!paper) {
    throw new Error("Nothing to draw on.");
  }
  const put = vi.spyOn(paper, "setTransform");
  comeIntoView();
  if (goes) {
    // They are on their way in by now.
    await pass(60);
    paintedOn()?.dispatchEvent(new Event("webglcontextlost"));
    drawWith(NONE);
    paintedOn()?.dispatchEvent(new Event("webglcontextrestored"));
  }
  await pass(10);
  home.stop();
  const last = put.mock.calls.slice(-team.length);
  put.mockRestore();
  return last;
};

describe("the Souls that lie on Home", () => {
  beforeEach(openPage);
  afterEach(closePage);

  it.each([
    { where: "there is no graphics card", goes: false },
    { where: "the graphics card goes as they come in", goes: true },
  ])(
    "lie in one still picture as if they had been there all along where $where",
    async ({ goes }) => {
      const still = await lying({ arrive: false });
      expect(still).toHaveLength(team.length);
      await expect(lying({ arrive: true }, { goes })).resolves.toStrictEqual(
        still
      );
    }
  );
});
