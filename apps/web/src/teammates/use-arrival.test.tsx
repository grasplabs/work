// @vitest-environment happy-dom
import { designOf } from "@grasp-os/souls/design";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { useArrival } from "./use-arrival.tsx";

// Which Soul arrives on its page and which one just rises there. Nothing is
// drawn here: the tests are the clock that brings it in.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
// Its light changes by these, which this document hasn't got.
Reflect.set(Element.prototype, "animate", vi.fn<() => void>());

const shapes = [
  "orb",
  "oval",
  "squircle",
  "pill",
  "triangle",
  "hex",
  "cloud",
  "drop",
] as const;
const FRAME = 1 / 60;

let root: Root | undefined;
let now: ReturnType<typeof useArrival> | undefined;
const hear = (arrival: ReturnType<typeof useArrival>) => {
  now = arrival;
};

const Page = ({
  id,
  shape = "orb",
  asleep = false,
}: {
  id: string;
  shape?: (typeof shapes)[number];
  asleep?: boolean;
}) => {
  const arrival = useArrival({
    id,
    design: designOf({ shape, hue: "mint" }),
    asleep,
  });
  useEffect(() => {
    hear(arrival);
  });
  return (
    <>
      <output>{arrival.phase}</output>
      <div data-round="">{arrival.round}</div>
    </>
  );
};

const leave = () => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
};
const open = (page: React.ReactElement) => {
  leave();
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(page);
  });
};
const phase = () => document.querySelector("output")?.textContent;
const around = () => document.querySelector("[data-round]")?.childElementCount;

const standing = () => ({
  x: 0,
  y: 0,
  sx: 1,
  sy: 1,
  bank: 0,
  lookX: 0,
  lookY: 0,
  gazeX: 0,
  roll: 0,
  openL: 1,
  openR: 1,
  lean: 0,
  ball: 0,
});
/** Its figure is drawn, and what brings it in is there. */
const draw = async () => {
  await act(async () => {
    await now?.onDrawn();
  });
};
/** Plays it for `seconds`, or until it is over: how it stood in its last frame. */
const play = (seconds: number) => {
  const canvas = document.createElement("canvas");
  let last = standing();
  act(() => {
    for (let t = 0; t < seconds; t += FRAME) {
      const pose = standing();
      const on = now?.entrance?.step(FRAME, pose, {
        arms: [vi.fn<() => void>(), vi.fn<() => void>()],
        feel: () => [1, 1, 1],
      });
      if (on === null || on === undefined) {
        return;
      }
      now?.entrance?.show(canvas, pose);
      last = pose;
    }
  });
  return last;
};

describe("a Soul on its own page", () => {
  afterEach(() => {
    leave();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("arrives the first time it is opened in this window, and only rises after that", async () => {
    open(<Page id="first" />);
    expect(phase()).toBe("waits");
    await draw();
    play(0.5);
    expect(phase()).toBe("comes");
    play(20);
    expect([phase(), around(), now?.entrance]).toStrictEqual([
      "stands",
      0,
      undefined,
    ]);
    open(<Page id="first" />);
    const again = phase();
    open(<Page id="another" />);
    expect([again, phase()]).toStrictEqual(["rises", "waits"]);
  });

  it.each(shapes)("ends as it stands there: %s", async (shape) => {
    // Nothing is laid out here, and some come in from its side.
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(900);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(340);
    open(<Page id={shape} shape={shape} />);
    await draw();
    const { x, y, sx, sy, bank, ball } = play(20);
    for (const [is, stands] of [
      [x, 0],
      [y, 0],
      [sx, 1],
      [sy, 1],
      [bank, 0],
      [ball, 0],
    ] as const) {
      expect(is).toBeCloseTo(stands, 1);
    }
  });

  it("never arrives asleep, nor where the person wants less motion", () => {
    open(<Page asleep id="asleep" />);
    const asleep = phase();
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(new EventTarget(), {
        matches: query.includes("reduced-motion"),
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
      })
    );
    open(<Page id="calm" />);
    expect([asleep, phase()]).toStrictEqual(["rises", "rises"]);
  });

  it("stands there at once when the tab is left half-way, with nothing left round it", async () => {
    open(<Page id="left" />);
    await draw();
    play(0.5);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect([phase(), around(), now?.entrance]).toStrictEqual([
      "stands",
      0,
      undefined,
    ]);
  });

  it("rises when what brings it in takes too long, and arrives another time", () => {
    vi.useFakeTimers();
    open(<Page id="slow" />);
    act(() => {
      vi.advanceTimersByTime(1500);
    });
    const late = phase();
    open(<Page id="slow" />);
    expect([late, phase()]).toStrictEqual(["rises", "waits"]);
  });
});
