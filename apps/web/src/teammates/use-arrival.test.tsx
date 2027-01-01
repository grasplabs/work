// @vitest-environment happy-dom
import { designOf } from "@grasp-os/souls/design";
import type { Look } from "@grasp-os/souls/design";
import type { Entrance } from "@grasp-os/souls/draw";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { wordsBeside } from "./soul-arrival.tsx";
import { SoulStage } from "./soul-night.tsx";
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
  shape = "orb",
  asleep = false,
}: {
  shape?: Look["shape"];
  asleep?: boolean;
}) => {
  const arrival = useArrival({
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
const layoutBox = (
  el: HTMLElement,
  {
    top,
    left = 0,
    width = 0,
    height = 0,
  }: { top: number; left?: number; width?: number; height?: number }
) => {
  Object.defineProperties(el, {
    offsetTop: { configurable: true, value: top },
    offsetLeft: { configurable: true, value: left },
    offsetWidth: { configurable: true, value: width },
    offsetHeight: { configurable: true, value: height },
  });
};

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

  it("arrives each time its page is opened", async () => {
    open(<Page />);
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
    open(<Page />);
    const again = phase();
    await draw();
    play(0.5);
    expect([again, phase()]).toStrictEqual(["waits", "comes"]);
  });

  it("never arrives asleep, nor where the person wants less motion", () => {
    open(<Page asleep />);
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
    open(<Page />);
    expect([asleep, phase()]).toStrictEqual(["rises", "stands"]);
  });

  it("stands there for good once it is paused half-way, also as it wakes", async () => {
    open(<Page />);
    await draw();
    play(0.5);
    const before = phase();
    act(() => {
      root?.render(<Page asleep />);
    });
    const paused = phase();
    act(() => {
      root?.render(<Page />);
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
    open(<Page />);
    await draw();
    const inFirst = now?.entrance;
    act(() => {
      root?.render(<Page shape="pill" />);
    });
    const unseen = [phase(), around(), now?.entrance !== inFirst];
    await ready();
    play(0.5);
    const before = phase();
    act(() => {
      root?.render(<Page shape="cloud" />);
    });
    expect([unseen, before]).toStrictEqual([["waits", 2, true], "comes"]);
    expect([phase(), around(), now?.entrance]).toStrictEqual([
      "stands",
      0,
      undefined,
    ]);
  });

  it("rises when what brings it in takes too long, and waits for it again another time", () => {
    vi.useFakeTimers();
    open(<Page />);
    act(() => {
      // Its first frame, and as long as it may take from there.
      vi.advanceTimersByTime(16 + 4000);
    });
    const late = phase();
    open(<Page />);
    expect([late, phase()]).toStrictEqual(["rises", "waits"]);
  });

  it("doesn't start anew once it rose, when what brings it in comes after all", async () => {
    open(<Page />);
    await draw();
    const old = now?.entrance;
    act(() => {
      root?.render(<Page asleep />);
    });
    act(() => {
      root?.render(<Page />);
    });
    const before = phase();
    act(() => {
      for (let t = 0; t < 1; t += FRAME) {
        old?.step(FRAME, seen);
      }
    });
    expect([before, phase()]).toStrictEqual(["rises", "rises"]);
  });

  it("measures the right edge of words beside the Soul, and none when the Soul stands under them", () => {
    const stage = document.createElement("section");
    const room = document.createElement("div");
    const words = document.createElement("div");
    words.dataset.words = "";
    stage.append(room, words);
    // Desktop: words stand beside the room.
    layoutBox(room, { top: 0 });
    layoutBox(words, { top: 72, left: 48, width: 420, height: 200 });
    expect(wordsBeside(room)).toBe(468);

    // Tall desktop stage: room starts below 0, but words still overlap it vertically.
    layoutBox(room, { top: 40 });
    expect(wordsBeside(room)).toBe(468);

    // Phone: words stand wholly above the room.
    layoutBox(room, { top: 280 });
    expect(wordsBeside(room)).toBeUndefined();
  });

  it("watches the stage itself against the frame corner height for data-night", () => {
    const observed: {
      target: Element;
      options: IntersectionObserverInit | undefined;
      fire: (isIntersecting: boolean) => void;
    }[] = [];
    const Original = globalThis.IntersectionObserver;
    vi.stubGlobal(
      "IntersectionObserver",
      class implements IntersectionObserver {
        readonly root: Element | Document | null;
        readonly rootMargin: string;
        readonly scrollMargin = "0px";
        readonly thresholds: readonly number[] = [0];
        readonly #callback: IntersectionObserverCallback;
        readonly #options: IntersectionObserverInit | undefined;
        #active = true;
        constructor(
          callback: IntersectionObserverCallback,
          options?: IntersectionObserverInit
        ) {
          this.#callback = callback;
          this.#options = options;
          this.root = options?.root ?? null;
          this.rootMargin = options?.rootMargin ?? "0px";
        }
        observe(target: Element) {
          observed.push({
            target,
            options: this.#options,
            fire: (isIntersecting) => {
              if (!this.#active) {
                return;
              }
              // SAFETY: test stub delivers only the field SoulStage reads (`isIntersecting`).
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
              const entry = { isIntersecting } as IntersectionObserverEntry;
              this.#callback([entry], this);
            },
          });
        }
        unobserve() {
          this.#active = false;
        }
        takeRecords(): IntersectionObserverEntry[] {
          return this.#active ? [] : [];
        }
        disconnect() {
          this.#active = false;
        }
      }
    );
    try {
      const scroller = document.createElement("div");
      scroller.dataset.slot = "app-shell-page";
      document.body.append(scroller);
      act(() => {
        root = createRoot(scroller);
        root.render(
          <I18nProvider i18n={i18n}>
            <SoulStage
              back={<span>Back</span>}
              soul={{
                teammateId:
                  // SAFETY: test ID
                  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
                  "tm_0b5d2bd2-7b07-402d-8000-000000000001" as never,
                name: "Ada",
                role: "Answers",
                hue: "leaf",
                shape: "oval",
                variant: null,
                starter: "answers",
                ownerId: "user-1",
                ownerName: "Anna",
                offersTimes: false,
                state: "paused",
                shared: null,
              }}
            >
              <p>Lead</p>
            </SoulStage>
          </I18nProvider>
        );
      });
      const section = scroller.querySelector("section");
      expect({
        count: observed.length,
        target: observed[0]?.target === section,
        options: observed[0]?.options,
        before: section !== null && "night" in section.dataset,
      }).toStrictEqual({
        count: 1,
        target: true,
        options: { root: scroller, rootMargin: "-38px 0px 0px 0px" },
        before: true,
      });
      act(() => {
        observed[0]?.fire(false);
      });
      expect(section !== null && "night" in section.dataset).toBeFalsy();
    } finally {
      vi.stubGlobal("IntersectionObserver", Original);
    }
  });
});
