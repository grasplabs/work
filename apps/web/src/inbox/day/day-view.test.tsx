// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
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

import { dayIds, doneAtStart, useDayOpen } from "./day-lives.ts";
import { DayView } from "./day-view.tsx";
import { labDayFor } from "./sample-cards.ts";
import { toolDayFor } from "./sample-tools.ts";

// The sample day's cards when an action can't go through or can't go yet:
// a reply Gmail refuses says why on its row, with Edit and Try again; the
// card's footer then sends what is left, not all; and a Save held back
// says what to change first. The day keeps one state for the page, so the
// tests run in order on it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** The sidebar's Home count, as the sidebar reads it. */
const HomeCount = () => <output data-home-count>{useDayOpen()}</output>;

let root: Root | undefined;
let host: HTMLElement | undefined;

const card = (id: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-thing="${id}"]`);
  if (found === null) {
    throw new Error(`No ${id} card`);
  }
  return found;
};

const button = (within: HTMLElement, name: string | RegExp): HTMLElement => {
  const found = [...within.querySelectorAll<HTMLElement>("button")].find(
    (each) => {
      const label = each.getAttribute("aria-label") ?? each.textContent ?? "";
      return typeof name === "string"
        ? label.trim() === name
        : name.test(label.trim());
    }
  );
  if (found === undefined) {
    throw new Error(`No button ${String(name)}`);
  }
  return found;
};

const press = async (target: HTMLElement, ms = 0) => {
  await act(async () => {
    target.click();
    await vi.advanceTimersByTimeAsync(ms);
  });
};

describe("the sample day when an action fails or waits", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <HomeCount />
          <DayView
            day={labDayFor("en")}
            name="Sanne"
            tools={toolDayFor("en")}
          />
        </I18nProvider>
      );
      await vi.advanceTimersByTimeAsync(2000);
    });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    host?.remove();
    vi.useRealTimers();
  });

  it("counts the same open things in the intro and the sidebar", () => {
    const drawn = [
      ...new Set(
        [...document.querySelectorAll<HTMLElement>("[data-thing]")].map(
          ({ dataset }) => dataset.thing
        )
      ),
    ];
    expect(drawn).toStrictEqual([...dayIds]);
    const open = dayIds.length - doneAtStart.size;
    expect(open).toBe(8);
    expect(document.body.textContent).toContain(
      "Eight things are ready for your review."
    );
    expect(document.querySelector("[data-home-count]")?.textContent).toBe(
      String(open)
    );
  });

  it("holds Save until the meeting changes, and says what to change first", async () => {
    const meeting = card("meeting");
    await press(button(meeting, "Move"), 500);
    const save = button(meeting, "Save changes");
    expect(save.getAttribute("aria-disabled")).toBe("true");
    const hint = document.querySelector(
      `[id="${save.getAttribute("aria-describedby") ?? ""}"]`
    );
    expect(hint?.textContent).toBe("Change the time or the guests first");
  });

  it("says why a reply wasn't sent, with Edit and Try again", async () => {
    const drafts = card("drafts");
    await press(button(drafts, "Send all 5"), 10_000);

    // Daan's reply bounced: its row says so, at once to a screen reader.
    const alert = drafts.querySelector('[role="alert"]');

    expect(alert?.textContent).toBe(
      "Gmail didn't take it: the address bounced. Check it, then try again."
    );
    expect(drafts.textContent).toContain("Not sent");
    expect(button(drafts, "Edit")).toBeDefined();
    expect(button(drafts, "Try again")).toBeDefined();
  });

  it("sends only what is left after one failed, then nothing is left", async () => {
    const drafts = card("drafts");
    // The footer sends what is left, not all again.
    await press(button(drafts, "Send 1 remaining"), 5000);
    expect(drafts.querySelector('[role="alert"]')).toBeNull();
    expect(() => button(drafts, /^Send \d remaining$/u)).toThrow("No button");
  });
});
