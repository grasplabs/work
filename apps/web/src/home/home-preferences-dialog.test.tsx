// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { untilGone, untilShown } from "../test-dom.ts";
import { buttonIn, closeHome, openHome, press } from "./home-harness.tsx";

// Home's preferences, from Tune Home, against core's `home` faked at its
// RPC session (home-harness.tsx): the topics to show first and to leave
// out, added on Enter and removed by their pill's cross, the connections
// Home reads switched on and off as core keeps them, a draft that Save
// sends with the version it read and Cancel or Escape drop, and a save
// refused because another window saved since, the draft kept.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A person with Gmail and Outlook, who chose Gmail and one topic to show. */
const tuned = async (refuse?: "home.preferences_changed") =>
  await openHome({
    items: [],
    accounts: [
      { scope: "personal", status: "active", accountName: "ann@acme.test" },
      {
        scope: "personal",
        status: "active",
        provider: "microsoft",
        accountName: "ann@acme.test",
      },
    ],
    preferences: {
      enabledConnectionIds: ["connection-0"],
      focusRules: ["Board prep"],
      muteRules: [],
    },
    refuse,
  });

const dialog = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  if (found === null) {
    throw new Error("No dialog");
  }
  return found;
};

/** Opens the preferences from Tune Home, once what they read came. */
const openPreferences = async () => {
  await press(buttonIn(document, "Tune Home"));
  await untilShown('[role="dialog"] section');
};

/** The field of the part titled `title`. */
const field = (title: string): HTMLInputElement => {
  const found = dialog().querySelector<HTMLInputElement>(
    `input[aria-label="${title}"]`
  );
  if (found === null) {
    throw new Error(`No field ${title}`);
  }
  return found;
};

/** Types `text` into the field titled `title` and presses Enter, as a person does. */
const addTopic = async (title: string, text: string) => {
  const input = field(title);
  await act(async () => {
    input.focus();
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    input.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    await Promise.resolve();
  });
};

/** The topics of the part titled `title`, as its pills say them. */
const topics = (title: string): string[] => {
  const part = [...dialog().querySelectorAll("section")].find(
    (each) => each.querySelector("h3")?.textContent === title
  );
  return [...(part?.querySelectorAll("button[aria-label^='Remove ']") ?? [])]
    .map((each) => each.getAttribute("aria-label")?.slice("Remove ".length))
    .filter((each) => each !== undefined);
};

/** Each source's switch: its name, and whether it is on. */
const switches = () =>
  [...dialog().querySelectorAll<HTMLElement>('[role="switch"]')].map((each) => [
    each.getAttribute("aria-label"),
    each.getAttribute("aria-checked") === "true",
  ]);

const switchOf = (name: string): HTMLElement => {
  const found = [
    ...dialog().querySelectorAll<HTMLElement>('[role="switch"]'),
  ].find((each) => each.getAttribute("aria-label") === name);
  if (found === undefined) {
    throw new Error(`No switch ${name}`);
  }
  return found;
};

const escape = async () => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await untilGone('[role="dialog"]');
};

describe("Home preferences", () => {
  afterEach(() => {
    closeHome();
  });

  it("opens from Tune Home on what core keeps: the topics to show and leave out, and each source as chosen", async () => {
    await tuned();
    await openPreferences();
    expect({
      title: dialog().querySelector("h2")?.textContent,
      parts: [...dialog().querySelectorAll("section h3")].map(
        (each) => each.textContent
      ),
      show: topics("Show me"),
      hide: topics("Don't show me"),
      sources: switches(),
    }).toStrictEqual({
      title: "Home preferences",
      parts: ["Show me", "Don't show me", "Sources"],
      show: ["Board prep"],
      hide: [],
      sources: [
        ["Gmail (ann@acme.test)", true],
        ["Outlook (ann@acme.test)", false],
      ],
    });
  });

  it("adds a topic once on Enter, whatever its case, and clears the field", async () => {
    await tuned();
    await openPreferences();
    await addTopic("Don't show me", "Recruiting reminders");
    await addTopic("Don't show me", "recruiting REMINDERS");
    await addTopic("Show me", "board prep");
    expect({
      show: topics("Show me"),
      hide: topics("Don't show me"),
      field: field("Don't show me").value,
    }).toStrictEqual({
      show: ["Board prep"],
      hide: ["Recruiting reminders"],
      field: "",
    });
  });

  it("removes a topic by its pill's cross, the keyboard back in its field", async () => {
    await tuned();
    await openPreferences();
    await press(buttonIn(dialog(), "Remove Board prep"));
    expect({
      show: topics("Show me"),
      focus: document.activeElement === field("Show me"),
    }).toStrictEqual({ show: [], focus: true });
  });

  it("saves the draft with the version it read, sources switched on and off, and says it was saved", async () => {
    const { asked } = await tuned();
    await openPreferences();
    await press(switchOf("Outlook (ann@acme.test)"));
    await press(switchOf("Gmail (ann@acme.test)"));
    const shown = switches();
    await addTopic("Don't show me", "Newsletters");
    await press(buttonIn(dialog(), "Save"));
    await untilGone('[role="dialog"]');
    expect({
      shown,
      saves: asked.saves,
      said: document.body.textContent.includes(
        "Your Home preferences are saved."
      ),
    }).toStrictEqual({
      shown: [
        ["Gmail (ann@acme.test)", false],
        ["Outlook (ann@acme.test)", true],
      ],
      saves: [
        {
          preferences: {
            enabledConnectionIds: ["connection-1"],
            focusRules: ["Board prep"],
            muteRules: ["Newsletters"],
          },
          version: 1,
        },
      ],
      said: true,
    });
  });

  it("says a save another window overtook was refused, and keeps the draft", async () => {
    const { asked } = await tuned("home.preferences_changed");
    await openPreferences();
    await addTopic("Show me", "Customer escalations");
    await press(buttonIn(dialog(), "Save"));
    await untilShown('[role="dialog"] [role="alert"]');
    expect({
      alert: dialog().querySelector('[role="alert"]')?.textContent,
      show: topics("Show me"),
      saves: asked.saves.length,
    }).toStrictEqual({
      alert:
        "Your Home choices changed in another window. Cancel and open them again to see what was saved.",
      show: ["Board prep", "Customer escalations"],
      saves: 1,
    });
  });

  it("drops the draft on Cancel and on Escape: each opening starts from what core keeps", async () => {
    const { asked } = await tuned();
    await openPreferences();
    await addTopic("Show me", "Hiring");
    await press(switchOf("Outlook (ann@acme.test)"));
    await press(buttonIn(dialog(), "Cancel"));
    await untilGone('[role="dialog"]');
    await openPreferences();
    const afterCancel = { show: topics("Show me"), sources: switches() };
    await addTopic("Don't show me", "Travel");
    await escape();
    await openPreferences();
    expect({
      afterCancel,
      afterEscape: { hide: topics("Don't show me"), sources: switches() },
      saves: asked.saves,
    }).toStrictEqual({
      afterCancel: {
        show: ["Board prep"],
        sources: [
          ["Gmail (ann@acme.test)", true],
          ["Outlook (ann@acme.test)", false],
        ],
      },
      afterEscape: {
        hide: [],
        sources: [
          ["Gmail (ann@acme.test)", true],
          ["Outlook (ann@acme.test)", false],
        ],
      },
      saves: [],
    });
  });
});
