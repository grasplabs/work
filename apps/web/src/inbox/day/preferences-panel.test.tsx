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

import { useDayOpen } from "./day-lives.ts";
import { DayView } from "./day-view.tsx";
import { PreferencesPanel, TuneButton } from "./preferences-panel.tsx";
import { labDayFor } from "./sample-cards.ts";
import { toolDayFor } from "./sample-tools.ts";

// Home's preferences in their popup: a change waits in the popup until
// Save, which changes the day at once (its cards, its list and the
// sidebar's count); Cancel and the cross drop it. Home says what is left
// out and can take it back; and a card's "Not useful" leaves out cards
// like it in one press. The preferences keep one state for the page, so
// each test starts from Reset.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** The sidebar's Home count, as the sidebar reads it. */
const HomeCount = () => <output data-home-count>{useDayOpen()}</output>;

let root: Root | undefined;
let host: HTMLElement | undefined;

const popup = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="dialog"]');

const open = (): HTMLElement => {
  const found = popup();
  if (found === null) {
    throw new Error("No popup");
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

const homeCount = () =>
  document.querySelector("[data-home-count]")?.textContent ?? "";

/** What Home says the preferences leave out, over its cards. */
const homeStatus = () =>
  document.querySelector('ul[aria-label="Today\'s cards"]')
    ?.previousElementSibling?.textContent ?? "";

const named = (within: ParentNode, selector: string, name: string | RegExp) => {
  const found = [...within.querySelectorAll<HTMLElement>(selector)].find(
    (each) => {
      const label = (
        each.getAttribute("aria-label") ?? each.textContent
      ).trim();
      return typeof name === "string" ? label === name : name.test(label);
    }
  );
  if (found === undefined) {
    throw new Error(`Nothing named ${String(name)}`);
  }
  return found;
};

const button = (within: ParentNode, name: string | RegExp) =>
  named(within, "button", name);

const press = async (target: HTMLElement) => {
  await act(async () => {
    target.click();
    await vi.advanceTimersByTimeAsync(500);
  });
};

/** Types `words` in a field and presses Enter. */
const enter = async (field: HTMLInputElement, words: string) => {
  await act(async () => {
    field.value = words;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await vi.advanceTimersByTimeAsync(0);
  });
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    await vi.advanceTimersByTimeAsync(0);
  });
};

const field = (name: string): HTMLInputElement => {
  const found = open().querySelector<HTMLInputElement>(
    `input[aria-label="${name}"]`
  );
  if (found === null) {
    throw new Error(`No field ${name}`);
  }
  return found;
};

/** The topics in a part of the popup, as their pills say them. */
const pills = (part: string): string[] =>
  [
    ...named(open(), "section", new RegExp(`^${part}`, "u")).querySelectorAll(
      "button[aria-label^='Remove ']"
    ),
  ].map((each) => (each.getAttribute("aria-label") ?? "").slice(7));

const sourceSwitch = (name: string) => named(open(), '[role="switch"]', name);

const tune = async () => {
  await press(button(document.body, "Tune Home"));
};

const tools = toolDayFor("en");

describe("tuning Home in its popup", () => {
  beforeEach(async () => {
    vi.useFakeTimers();
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    await act(async () => {
      root?.render(
        <I18nProvider i18n={i18n}>
          <HomeCount />
          <TuneButton />
          <DayView day={labDayFor("en")} name="Sanne" tools={tools} />
          <PreferencesPanel tools={tools} />
        </I18nProvider>
      );
      await vi.advanceTimersByTimeAsync(2000);
    });
  });

  afterEach(async () => {
    // Back to how Home starts, for the next test.
    const reset = [...document.querySelectorAll("button")].find(
      (each) => each.textContent.trim() === "Reset"
    );
    if (reset !== undefined) {
      await press(reset);
    }
    act(() => {
      root?.unmount();
    });
    host?.remove();
    vi.useRealTimers();
  });

  it("opens on the topics Home starts with and every app it reads, each on", async () => {
    expect(popup()).toBeNull();
    await tune();

    expect({
      title: open().querySelector("h2")?.textContent,
      show: pills("Show me"),
      hide: pills("Don't show me"),
      sources: open().querySelectorAll('[role="switch"]').length,
      on: open().querySelectorAll('[role="switch"][aria-checked="true"]')
        .length,
    }).toStrictEqual({
      title: "Home preferences",
      show: [
        "Unanswered DMs and threads that need my reply",
        "Prep for upcoming client meetings",
      ],
      hide: ["FYIs, newsletters, and threads I already answered"],
      sources: 14,
      on: 14,
    });
  });

  it("tells Show me and Don't show me apart: each title has its mark, each list its own pill", async () => {
    await tune();
    const part = (name: string) =>
      named(open(), "section", new RegExp(`^${name}`, "u"));
    const look = (name: string) => {
      const remove = part(name).querySelector("button[aria-label^='Remove ']");
      return {
        mark: part(name).querySelector("h3")?.previousElementSibling
          ?.firstElementChild?.tagName,
        pill: remove?.parentElement?.className ?? "",
      };
    };
    const show = look("Show me");
    const hide = look("Don't show me");

    expect({
      marks: [show.mark, hide.mark],
      apart: show.pill !== "" && hide.pill !== "" && show.pill !== hide.pill,
    }).toStrictEqual({ marks: ["svg", "svg"], apart: true });

    // A pill's cross takes the topic away and gives the keyboard back to the field.
    await press(
      button(open(), "Remove FYIs, newsletters, and threads I already answered")
    );
    expect({
      hide: pills("Don't show me"),
      focus: document.activeElement === field("Don't show me"),
    }).toStrictEqual({ hide: [], focus: true });
  });

  it("changes Home only on Save, then at once: its cards, its list and the sidebar's count", async () => {
    await tune();
    await press(sourceSwitch("Slack"));
    await enter(field("Don't show me"), "Linear alerts");
    const before = { slack: cards().includes("message"), count: homeCount() };
    await press(button(open(), "Save"));

    expect({
      before,
      closed: popup(),
      slack: cards().includes("message"),
      linear: cards().includes("linear"),
      count: homeCount(),
      status: homeStatus(),
    }).toStrictEqual({
      before: { slack: true, count: "8" },
      closed: null,
      slack: false,
      linear: false,
      count: "6",
      status: "Showing 7 of 9 · 2 hidden by your preferencesShow hiddenReset",
    });
  });

  it("drops what Cancel or the cross leave, and opens on Home's preferences again", async () => {
    await tune();
    await press(sourceSwitch("Slack"));
    await enter(field("Show me"), "Linear issues");
    await press(button(open(), "Cancel"));
    const cancelled = { slack: cards().includes("message"), popup: popup() };

    await tune();
    const reopened = {
      slack: open()
        .querySelector('[role="switch"][aria-label="Slack"]')
        ?.getAttribute("aria-checked"),
      show: pills("Show me"),
    };
    await press(
      button(open(), "Remove FYIs, newsletters, and threads I already answered")
    );
    await press(button(open(), "Close"));
    await tune();

    expect({ cancelled, reopened, hide: pills("Don't show me") }).toStrictEqual(
      {
        cancelled: { slack: true, popup: null },
        reopened: {
          slack: "true",
          show: [
            "Unanswered DMs and threads that need my reply",
            "Prep for upcoming client meetings",
          ],
        },
        hide: ["FYIs, newsletters, and threads I already answered"],
      }
    );
  });

  it("puts first what a topic in Show me names, and a pill's cross takes it away", async () => {
    await tune();
    await enter(field("Show me"), "Linear issues");
    await press(button(open(), "Save"));
    const first = cards().slice(0, 3);

    await tune();
    await press(button(open(), "Remove Linear issues"));
    await press(button(open(), "Save"));

    expect({ first, after: cards().slice(0, 3) }).toStrictEqual({
      first: ["drafts", "meeting", "linear"],
      after: ["drafts", "meeting", "sharepoint"],
    });
  });

  it("shows what is left out for a look, and Reset brings Home back as it started", async () => {
    await tune();
    await press(sourceSwitch("Slack"));
    await press(button(open(), "Save"));
    await press(button(document.body, "Show hidden"));
    const revealed = {
      slack: cards().includes("message"),
      status: homeStatus(),
    };
    await press(button(document.body, "Hide again"));
    const hidden = { slack: cards().includes("message"), count: homeCount() };
    await press(button(document.body, "Reset"));

    expect({
      revealed,
      hidden,
      reset: { slack: cards().includes("message"), status: homeStatus() },
    }).toStrictEqual({
      revealed: {
        slack: true,
        status:
          "Showing everything, 1 card your preferences leave out tooHide againReset",
      },
      hidden: { slack: false, count: "7" },
      reset: { slack: true, status: "" },
    });
  });

  it("leaves out cards like one marked Not useful at once, Undo takes it back, and the topic is in the popup", async () => {
    const message = document.querySelector<HTMLElement>(
      '[data-thing="message"]'
    );
    if (message === null) {
      throw new Error("No Slack card");
    }
    await press(button(message, "Not useful"));
    await press(button(document.body, "Leave out similar from Slack"));
    const left = { slack: cards().includes("message"), count: homeCount() };

    // From another card, its way to the popup.
    const notion = document.querySelector<HTMLElement>('[data-thing="notion"]');
    if (notion === null) {
      throw new Error("No Notion card");
    }
    await press(button(notion, "Not useful"));
    await press(button(document.body, "Open preferences"));
    const topics = pills("Don't show me");
    await press(button(open(), "Cancel"));
    await press(button(document.body, "Undo"));

    expect({ left, topics, undone: cards().includes("message") }).toStrictEqual(
      {
        left: { slack: false, count: "7" },
        topics: [
          "FYIs, newsletters, and threads I already answered",
          "Cards like “Update #finance on Kestrel payment terms” from Slack",
        ],
        undone: true,
      }
    );
  });
});
