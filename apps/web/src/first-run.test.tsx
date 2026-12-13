// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import { FirstRun, FirstRunExample } from "./first-run.tsx";
import { wordsOf } from "./test-words.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe("First run", () => {
  it("keeps the scene, examples and action in reading order", () => {
    const host = document.createElement("main");
    document.body.append(host);
    const root = createRoot(host);
    const actions: string[] = [];
    try {
      act(() => {
        root.render(
          <FirstRun
            hero={<span>Day</span>}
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
          >
            <FirstRunExample mark={<span>calendar</span>}>
              See today&apos;s agenda.
            </FirstRunExample>
          </FirstRun>
        );
      });
      expect(wordsOf(host)).toBe(
        "DayPlan the dayStart with the calendar.See today's agenda.Start"
      );
      for (const button of host.querySelectorAll("button")) {
        button.click();
      }
      expect(actions).toStrictEqual(["start"]);
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
    }
  });
});
