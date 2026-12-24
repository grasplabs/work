// @vitest-environment happy-dom
import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import type { Entrance } from "@grasp-os/souls/draw";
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
  shape?: Look["shape"];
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

/** How its figure is seen: from the front, all of it in the picture. */
const seen: Parameters<Entrance["step"]>[1] = {
  name: "peach",
  side: 360,
  more: [1, 1],
  lens: () => ({
    vp: Float32Array.of(0.3, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, 0.3, 0, 0, 0, 0, 1),
    eye: [0, 1, 6],
    f: 3,
  }),
};
let comer: ReturnType<Entrance["begin"]> = null;
/** What brings it in is there. */
const ready = async () => {
  comer = await vi.waitFor(() => {
    const made = now?.entrance?.begin(seen) ?? null;
    expect(made).not.toBeNull();
    return made;
  });
};
/** Its figure is drawn, and it can come in. */
const draw = async () => {
  await act(async () => {
    await now?.onDrawn();
  });
  await ready();
};
/** Plays it for `seconds`, or until it is over. */
const play = (seconds: number) => {
  act(() => {
    for (let t = 0; t < seconds; t += FRAME) {
      const on = now?.entrance?.step(FRAME, seen);
      if (on === null || on === undefined) {
        return;
      }
      comer?.step(on, seen.lens(1), [360, 360]);
    }
  });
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
    await ready();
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
