// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { FirstRun, FirstRunExample } from "./first-run.tsx";
import { wordsOf } from "./test-words.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe("First run", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("keeps the illustration decorative and the examples and actions in reading order", () => {
    const host = document.createElement("main");
    document.body.append(host);
    const root = createRoot(host);
    const actions: string[] = [];
    try {
      act(() => {
        root.render(
          <FirstRun
            items={["bell", "mail", "calendar", "report", "person"]}
            title="Plan the day"
            description="Start with the calendar."
            primary={
              <button
                type="button"
                onClick={() => {
                  actions.push("start");
                }}
              >
                Start
              </button>
            }
            secondary={
              <button
                type="button"
                onClick={() => {
                  actions.push("skip");
                }}
              >
                Skip
              </button>
            }
          >
            <FirstRunExample mark={<span>calendar</span>}>
              See today&apos;s agenda.
            </FirstRunExample>
          </FirstRun>
        );
      });
      const hero = host.querySelector("[data-slot='first-run-hero']");
      expect({
        hidden: hero?.getAttribute("aria-hidden"),
        // Its rendered objects are never dragged away as images.
        dragged: [...(hero?.querySelectorAll("img") ?? [])].map((image) =>
          image.getAttribute("draggable")
        ),
      }).toStrictEqual({
        hidden: "true",
        dragged: ["false", "false", "false", "false", "false"],
      });
      expect(wordsOf(host)).toBe(
        "Plan the dayStart with the calendar.See today's agenda.StartSkip"
      );
      for (const button of host.querySelectorAll("button")) {
        button.click();
      }
      expect(actions).toStrictEqual(["start", "skip"]);
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
    }
  });

  it("brings its objects in after five seconds when a picture stalls", () => {
    // Never decodes.
    const stalled = Promise.withResolvers<boolean>();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(
      async () => {
        await stalled.promise;
      }
    );
    vi.useFakeTimers();
    const host = document.createElement("main");
    document.body.append(host);
    const root = createRoot(host);
    // How each object is drawn: the same while it waits, other once it is in.
    const looks = () =>
      [...host.querySelectorAll("[data-slot='first-run-hero'] img")].map(
        (image) => image.parentElement?.parentElement?.className
      );
    try {
      act(() => {
        root.render(
          <FirstRun
            items={["bell", "mail"]}
            title="Plan the day"
            description="Start with the calendar."
            primary={<button type="button">Start</button>}
          >
            <FirstRunExample mark={<span>calendar</span>}>
              See today&apos;s agenda.
            </FirstRunExample>
          </FirstRun>
        );
      });
      const waiting = looks();
      act(() => {
        vi.advanceTimersByTime(4900);
      });
      const before = looks();
      act(() => {
        vi.advanceTimersByTime(200);
      });
      const after = looks();
      expect({
        held: before,
        cameIn: after.map((look, index) => look !== waiting[index]),
      }).toStrictEqual({ held: waiting, cameIn: [true, true] });
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
    }
  });
});
