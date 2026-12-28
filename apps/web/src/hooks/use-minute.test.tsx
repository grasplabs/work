// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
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

/** The root the components are shown in, while any are. */
let root: Root | undefined;

/** Shows `names`, one component each, in one root: those already shown stay mounted. */
const show = async (...names: string[]): Promise<void> => {
  if (root === undefined) {
    const container = document.createElement("div");
    document.body.replaceChildren(container);
    root = createRoot(container);
  }
  const mounted = root;
  await act(async () => {
    mounted.render(
      <>
        {names.map((name) => (
          <Shown key={name} name={name} />
        ))}
      </>
    );
    await Promise.resolve();
  });
};

/** Unmounts every shown component. */
const leave = async (): Promise<void> => {
  const mounted = root;
  root = undefined;
  if (mounted !== undefined) {
    await act(async () => {
      mounted.unmount();
      await Promise.resolve();
    });
  }
  document.body.replaceChildren();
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
  afterEach(async () => {
    await leave();
    Reflect.deleteProperty(document, "visibilityState");
    vi.useRealTimers();
  });

  it("is read again each minute, by one timer for every component showing it", async () => {
    await show("list", "row");
    const timers = vi.getTimerCount();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(minuteMs);
    });
    const after = showing();

    expect({ timers, after }).toStrictEqual({
      timers: 1,
      after: {
        list: "2026-12-06T09:01:00.000Z",
        row: "2026-12-06T09:01:00.000Z",
      },
    });
  });

  it("is read anew for a component that mounts while another shows it, which moves on with it, by the same one timer", async () => {
    // The sidebar shows it for as long as the app is open.
    await show("sidebar");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    await show("sidebar", "chats");
    const opened = showing();
    const timers = vi.getTimerCount();

    expect({ opened, timers }).toStrictEqual({
      opened: {
        sidebar: "2026-12-06T09:00:30.000Z",
        chats: "2026-12-06T09:00:30.000Z",
      },
      timers: 1,
    });
  });

  it("is read again at once when the page is seen again, as after a laptop slept", async () => {
    await show("list");
    await visibility("hidden");
    // Asleep for a night: no timer ran.
    vi.setSystemTime(new Date("2026-12-07T07:30:00.000Z"));
    const asleep = showing();
    await visibility("visible");
    const woken = showing();

    expect({ asleep, woken }).toStrictEqual({
      asleep: { list: "2026-12-06T09:00:00.000Z" },
      woken: { list: "2026-12-07T07:30:00.000Z" },
    });
  });

  it("leaves no timer once the last component showing it is gone, and reads the time anew for the next", async () => {
    await show("list", "row");
    await leave();
    const timers = vi.getTimerCount();
    vi.setSystemTime(new Date("2026-12-06T12:00:00.000Z"));
    await show("later");
    const later = showing();

    expect({ timers, later }).toStrictEqual({
      timers: 0,
      later: { later: "2026-12-06T12:00:00.000Z" },
    });
  });
});
