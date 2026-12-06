// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { minuteMs, useMinute } from "./use-minute.ts";

// React's own check that updates are wrapped in act().
Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const start = new Date("2026-12-06T09:00:00.000Z");

/** A component showing the time it is given. */
const Shown = ({ name }: { name: string }) => (
  <time data-name={name}>{useMinute().toISOString()}</time>
);

/** Shows `names`, one component each; what unmounts them all. */
const shown = async (...names: string[]): Promise<() => Promise<void>> => {
  const container = document.createElement("div");
  document.body.replaceChildren(container);
  const root = createRoot(container);
  await act(async () => {
    root.render(
      <>
        {names.map((name) => (
          <Shown key={name} name={name} />
        ))}
      </>
    );
    await Promise.resolve();
  });
  return async () => {
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    container.remove();
  };
};

/** The time each shown component shows, by its name. */
const showing = (): Record<string, string> =>
  Object.fromEntries(
    [...document.querySelectorAll("time")].map((time) => [
      time.dataset.name ?? "",
      time.textContent ?? "",
    ])
  );

/** The page hidden, or seen again, as the browser says it. */
const visibility = async (state: "hidden" | "visible"): Promise<void> => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    value: state,
  });
  await act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
    await Promise.resolve();
  });
};

describe("the time shown as minutes pass", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(start);
  });
  afterEach(() => {
    Reflect.deleteProperty(document, "visibilityState");
    vi.useRealTimers();
  });

  it("is read again each minute, by one timer for every component showing it", async () => {
    const leave = await shown("list", "row");
    const timers = vi.getTimerCount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(minuteMs);
    });
    const after = showing();
    await leave();

    expect({ timers, after }).toStrictEqual({
      timers: 1,
      after: {
        list: "2026-12-06T09:01:00.000Z",
        row: "2026-12-06T09:01:00.000Z",
      },
    });
  });

  it("is read again at once when the page is seen again, as after a laptop slept", async () => {
    const leave = await shown("list");
    await visibility("hidden");
    // Asleep for a night: no timer ran.
    vi.setSystemTime(new Date("2026-12-07T07:30:00.000Z"));
    const asleep = showing();
    await visibility("visible");
    const woken = showing();
    await leave();

    expect({ asleep, woken }).toStrictEqual({
      asleep: { list: "2026-12-06T09:00:00.000Z" },
      woken: { list: "2026-12-07T07:30:00.000Z" },
    });
  });

  it("leaves no timer once the last component showing it is gone, and reads the time anew for the next", async () => {
    const leave = await shown("list", "row");
    await leave();
    const timers = vi.getTimerCount();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    const again = await shown("later");
    const later = showing();
    await again();

    expect({ timers, later }).toStrictEqual({
      timers: 0,
      later: { later: "2026-12-06T12:00:00.000Z" },
    });
  });
});
