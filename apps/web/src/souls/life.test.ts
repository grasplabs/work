// @vitest-environment happy-dom
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { liveIn } from "./life.ts";
import type { Life } from "./life.ts";

// One of many Souls, which stands at 600, 260 on the page, 100 px high and wide.

const stir = vi.fn<() => void>();
const wake = vi.fn<() => void>();
let life: Life;

const pointAt = (clientX: number, clientY: number) => {
  vi.advanceTimersByTime(300);
  window.dispatchEvent(
    new PointerEvent("pointermove", { clientX, clientY, pointerType: "mouse" })
  );
  vi.advanceTimersByTime(300);
};

describe("the life of one of many Souls", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const box = document.createElement("span");
    vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
      new DOMRect(600, 260, 100, 100)
    );
    life = liveIn(box, { stir, wake });
  });
  afterEach(() => {
    life.leave();
    document.body.replaceChildren();
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.clearAllMocks();
  });

  it("shows itself every few seconds, and no more once it is gone", () => {
    vi.advanceTimersByTime(30_000);
    const times = stir.mock.calls.length;
    expect(times).toBeGreaterThan(3);
    expect(times).toBeLessThan(15);
    life.leave();
    vi.advanceTimersByTime(30_000);
    expect(stir).toHaveBeenCalledTimes(times);
  });

  it("looks at a pointer that comes near it, until that lies still a while", () => {
    pointAt(20, 20);
    expect(life.look).toBeUndefined();
    pointAt(500, 300);
    expect(life.look).toMatchObject({ x: 500, y: 300 });
    expect(wake).toHaveBeenCalledOnce();
    vi.advanceTimersByTime(1000);
    expect(life.look).toBeUndefined();
  });

  it("looks at what somebody types, and not up again at each letter", () => {
    const field = document.createElement("textarea");
    document.body.append(field);
    vi.spyOn(field, "getBoundingClientRect").mockReturnValue(
      new DOMRect(0, 0, 40, 20)
    );
    for (let letter = 0; letter < 10; letter += 1) {
      field.dispatchEvent(new InputEvent("input", { bubbles: true }));
      vi.advanceTimersByTime(130);
    }
    expect(life.look).toMatchObject({ x: 20, y: 10 });
    expect(wake).toHaveBeenCalledOnce();
  });
});
