// @vitest-environment happy-dom
import { CalendarIcon } from "@grasp-os/ui/lib/icons";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it } from "vite-plus/test";

import { FirstRun, FirstRunExample } from "./first-run.tsx";
import { wordsOf } from "./test-words.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe("First run", () => {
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
            <FirstRunExample
              icon={CalendarIcon}
              title="Meetings"
              description="See today's agenda."
            />
          </FirstRun>
        );
      });
      expect(
        host
          .querySelector("[data-slot='first-run-hero']")
          ?.getAttribute("aria-hidden")
      ).toBe("true");
      expect(wordsOf(host)).toBe(
        "Plan the dayStart with the calendar.MeetingsSee today's agenda.StartSkip"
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
});
