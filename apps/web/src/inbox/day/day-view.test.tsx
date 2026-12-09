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
// says what to change first. Then Look again settles the day, and a card
// put off until later waits under the list until it is brought back. The
// day keeps one state for the page, so the tests run in order on it.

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

/** The cards on Home, by id, in their order. */
const cards = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      'ul[aria-label="Today\'s cards"] > [data-thing]'
    ),
  ].map(({ dataset }) => dataset.thing ?? "");

/** The rows of the day's list, by their titles. */
const rows = (): string[] =>
  [
    ...document.querySelectorAll<HTMLElement>(
      'ul[aria-label="What needs you"] li'
    ),
  ].map((each) => each.textContent.trim());

const homeCount = () =>
  document.querySelector("[data-home-count]")?.textContent ?? "";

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

  it("looks again: Checking… for a moment, then what is finished goes after what waits", async () => {
    await press(button(card("deal"), "Mark done"), 2000);
    const again = button(document.body, "Look again");
    await press(again);
    const checking = {
      words: again.textContent,
      held: again.getAttribute("aria-disabled"),
    };
    // Pressed again while it checks, nothing more happens.
    await press(again, 300);
    const during = cards().indexOf("deal");
    await press(again, 300);

    expect({
      checking,
      during,
      after: again.textContent,
      last: cards().slice(-2).toSorted(),
    }).toStrictEqual({
      checking: { words: "Checking…", held: "true" },
      during: 4,
      after: "Look again",
      last: ["asana", "deal"],
    });
  });

  it("puts a card off until later under the list, and Bring back puts it back", async () => {
    const before = { count: homeCount(), rows: rows() };
    await press(button(card("sharepoint"), "Remind me later"), 500);
    const item = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((each) => each.textContent.trim() === "This afternoon");
    if (item === undefined) {
      throw new Error("No This afternoon in the menu");
    }
    await press(item, 500);
    const pill = button(document.body, "1 later");
    const left = rows();
    const away = {
      card: cards().includes("sharepoint"),
      count: homeCount(),
      open: pill.getAttribute("aria-expanded"),
    };
    await press(pill, 500);
    const waiting = document.querySelector<HTMLElement>(
      'ul[aria-label="For later"]'
    );
    if (waiting === null) {
      throw new Error("No list for later");
    }
    const title =
      waiting.querySelector('[data-slot="item-title"]')?.textContent ?? "";
    const shown = {
      open: pill.getAttribute("aria-expanded"),
      rows: waiting.querySelectorAll("li").length,
      note: waiting.textContent.includes("Back this afternoon"),
      listed: before.rows.includes(title),
      left: left.includes(title),
    };
    await press(button(waiting, "Bring back"), 500);

    expect({
      away,
      shown,
      back: {
        card: cards().includes("sharepoint"),
        rows: rows(),
        count: homeCount(),
      },
    }).toStrictEqual({
      away: {
        card: false,
        count: String(Number(before.count) - 1),
        open: "false",
      },
      shown: { open: "true", rows: 1, note: true, listed: true, left: false },
      back: { card: true, rows: before.rows, count: before.count },
    });
    expect(() => button(document.body, "1 later")).toThrow("No button");
  });

  it("opens a collapsed card in place when clicked instead of linking out, and keeps source badges icon-only", async () => {
    const notion = card("notion");
    const headButton = notion.querySelector<HTMLButtonElement>(
      "button[aria-expanded]"
    );
    if (headButton === null) {
      throw new Error("No collapsed card header button");
    }
    expect(headButton.getAttribute("aria-expanded")).toBe("false");
    expect(headButton.closest("a")).toBeNull();
    expect(headButton.querySelector("a")).toBeNull();
    await press(headButton, 500);
    expect(headButton.getAttribute("aria-expanded")).toBe("true");

    const meeting = card("meeting");
    const sourceButtons = [
      ...meeting.querySelectorAll<HTMLButtonElement>("button[aria-label]"),
    ].filter((each) =>
      /^(?:Attio|Gmail): /u.test(each.getAttribute("aria-label") ?? "")
    );
    expect(sourceButtons).toHaveLength(3);
    for (const chip of sourceButtons) {
      expect(chip.textContent.trim()).toBe("");
    }
  });
});
