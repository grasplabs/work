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

// What draws a Soul arriving, which loads on its own: fetched while this file
// loads, so none of the time a test gives it goes to that.
await import("./soul-arrival.tsx");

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
/** Plays it for `seconds`, or until it is over: how it stood in its last frame, what it felt last, and for how long it went on. */
const play = (seconds: number) => {
  const canvas = document.createElement("canvas");
  const last = { pose: standing(), felt: "", seconds: 0 };
  act(() => {
    for (let t = 0; t < seconds; t += FRAME) {
      const pose = standing();
      const on = now?.entrance?.step(FRAME, pose, {
        arms: [vi.fn<() => void>(), vi.fn<() => void>()],
        feel: (name) => {
          last.felt = name;
          return [1, 1, 1];
        },
      });
      if (on === null || on === undefined) {
        return;
      }
      now?.entrance?.show?.(canvas, pose);
      last.pose = pose;
      last.seconds = t;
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
    const { pose, felt, seconds } = play(20);
    // It went on for as long as one takes, and ended by itself.
    expect(seconds).toBeGreaterThan(7);
    expect(seconds).toBeLessThan(13);
    expect([phase(), felt]).toStrictEqual(["stands", "calm"]);
    const rounded = Object.entries(pose).map(([part, is]) => [
      part,
      typeof is === "number" ? Math.round(is * 20) / 20 + 0 : is,
    ]);
    expect(Object.fromEntries(rounded)).toMatchObject(standing());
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

  it("stands there for good once it is paused half-way, also as it wakes", async () => {
    open(<Page id="paused" />);
    await draw();
    play(0.5);
    const before = phase();
    act(() => {
      root?.render(<Page asleep id="paused" />);
    });
    const paused = phase();
    act(() => {
      root?.render(<Page id="paused" />);
    });
    expect([before, paused, phase(), around(), now?.entrance]).toStrictEqual([
      "comes",
      "stands",
      "stands",
      0,
      undefined,
    ]);
  });

  it("stands there in a new shape at once, and still arrives in one nobody has seen", async () => {
    open(<Page id="shaped" />);
    await draw();
    const inFirst = now?.entrance;
    act(() => {
      root?.render(<Page id="shaped" shape="pill" />);
    });
    const unseen = [phase(), around(), now?.entrance !== inFirst];
    play(0.5);
    const before = phase();
    act(() => {
      root?.render(<Page id="shaped" shape="cloud" />);
    });
    expect([unseen, before]).toStrictEqual([["waits", 2, true], "comes"]);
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
      // Its first frame, and as long as it may take from there.
      vi.advanceTimersByTime(16 + 1500);
    });
    const late = phase();
    open(<Page id="slow" />);
    expect([late, phase()]).toStrictEqual(["rises", "waits"]);
  });
});
