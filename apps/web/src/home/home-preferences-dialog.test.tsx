// @vitest-environment happy-dom
import { homePreferencesSchema } from "@grasp-os/shared/home-preferences";
import { act } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { untilGone, untilShown } from "../test-dom.ts";
import { appMessage } from "./home-fixtures.ts";
import {
  buttonIn,
  closeHome,
  homeMenu,
  openHome,
  press,
  said,
} from "./home-harness.tsx";

// Home's preferences, from Tune Home, against core's `home` faked at its
// RPC session (home-harness.tsx): the topics to show first and to leave
// out, added on Enter and removed by their pill's cross, the connections
// Home reads switched on and off as core keeps them, a draft that Save
// sends with the version it read and Cancel or Escape drop, a save
// refused because another window saved since, the draft kept, and a
// dialog that holds still while a save runs.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** Gmail and Outlook, the person's own. */
const mailboxes = [
  {
    scope: "personal" as const,
    status: "active" as const,
    accountName: "ann@acme.test",
  },
  {
    scope: "personal" as const,
    status: "active" as const,
    provider: "microsoft",
    accountName: "ann@acme.test",
  },
];

/** A person with Gmail and Outlook, who chose Gmail and one topic to show. */
const tuned = async () =>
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
  });

const dialog = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[role="dialog"]');
  if (found === null) {
    throw new Error("No dialog");
  }
  return found;
};

/** Presses Tune Home, from the keyboard on it, as a person does. */
const openDialog = async () => {
  const tune = buttonIn(document, "Tune Home");
  tune?.focus();
  await press(tune);
};

/** Opens the preferences from Tune Home, the keyboard on it, once what they read came. */
const openPreferences = async () => {
  await openDialog();
  await untilShown('[role="dialog"] section');
};

/** Whether `control` can be pressed or typed in. */
const usable = (control: HTMLElement | undefined): boolean =>
  control !== undefined &&
  !control.hasAttribute("disabled") &&
  !Object.hasOwn(control.dataset, "disabled") &&
  control.getAttribute("aria-disabled") !== "true" &&
  !(control instanceof HTMLInputElement && control.readOnly);

/** What describes `control` (`aria-describedby`): its tooltip's words, if it has any. */
const description = (control: HTMLElement | undefined): string =>
  (control?.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .map((id) => document.querySelector(`#${id}`)?.textContent ?? "")
    .join("");

/** What Home's live region says now: its one node. */
const spoken = () =>
  document.querySelector("output[aria-live]")?.firstElementChild;

/** The dialog's corner cross. */
const cross = () => buttonIn(dialog(), "Close");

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

/** Presses Escape wherever the keyboard is. */
const pressEscape = async () => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
};

const escape = async () => {
  await pressEscape();
  await untilGone('[role="dialog"]');
};

describe("Home preferences", () => {
  afterEach(() => {
    closeHome();
  });

  it("names the empty recovery dialog and returns focus to the Home menu in dark mode", async () => {
    document.documentElement.dataset.mode = "dark";
    try {
      await openHome({
        items: [],
        accounts: mailboxes,
        brief: { canReviewFiltered: true },
      });
      await homeMenu("Filtered by Grasp");
      await untilShown('[role="dialog"] [aria-busy="false"]');
      const label = dialog().getAttribute("aria-labelledby") ?? "";
      expect([
        document.querySelector(`#${label}`)?.textContent,
        dialog().querySelector('[aria-busy="false"]')?.textContent,
      ]).toStrictEqual(["Filtered by Grasp", "No messages were filtered."]);
      await escape();
      expect(document.activeElement).toBe(buttonIn(document, "Home menu"));
    } finally {
      delete document.documentElement.dataset.mode;
    }
  });

  it("keeps the keyboard on a busy sender choice and the row available after a failed restore", async () => {
    const { letSavesThrough } = await openHome({
      items: [],
      accounts: mailboxes,
      brief: { canReviewFiltered: true },
      holdSaves: true,
      refuse: "restoreFiltered",
      filtered: [
        {
          sender: "news@example.test",
          reason: "routine",
          at: "2026-12-17T09:00:00Z",
          subject: "Weekly update",
          id: "a",
        },
      ],
    });
    await homeMenu("Filtered by Grasp");
    await untilShown("[data-restore]");
    const sender = buttonIn(dialog(), "Never filter this sender");
    sender?.focus();
    await press(sender);
    const heldFocus =
      document.activeElement === sender &&
      sender?.getAttribute("aria-disabled") === "true";
    await letSavesThrough();
    const restore = buttonIn(dialog(), "Move to Home");
    restore?.focus();
    await press(restore);
    await untilShown('article [role="alert"]');
    expect([
      heldFocus,
      document.activeElement === restore,
      dialog().querySelector('[role="alert"]')?.textContent,
    ]).toStrictEqual([
      true,
      true,
      "This message is no longer available. Check your mailbox.",
    ]);
    await press(restore);
    expect(dialog().textContent).toContain("No messages were filtered.");
  });

  it("shows filtered messages, reverses a sender choice and moves focus after each restore", async () => {
    const mail = {
      sender: "alerts@example.test",
      reason: "routine" as const,
      at: "2026-12-17T09:00:00Z",
    };
    const { asked } = await openHome({
      items: [],
      accounts: mailboxes,
      brief: { canReviewFiltered: true },
      filtered: [
        { ...mail, subject: "Weekly update", id: "a" },
        { ...mail, subject: "News", id: "b" },
      ],
    });
    await homeMenu("Filtered by Grasp");
    await untilShown("[data-restore]");
    expect(dialog().textContent).toContain(mail.sender);
    const toggle = () => buttonIn(dialog(), "Never filter this sender");
    await press(toggle());
    expect(toggle()?.getAttribute("aria-pressed")).toBe("true");
    await press(toggle());
    expect(
      asked.saves.map((save) => save.preferences.focusRules)
    ).toStrictEqual([[mail.sender], []]);
    await press(buttonIn(dialog(), "Move to Home"));
    expect(document.activeElement).toBe(buttonIn(dialog(), "Move to Home"));
    await press(buttonIn(dialog(), "Move to Home"));
    expect({
      restored: asked.restores,
      focus: document.activeElement?.textContent,
      spoken: dialog().querySelector("output")?.textContent,
    }).toStrictEqual({
      restored: ["a", "b"],
      focus: "No messages were filtered.",
      spoken: "News is back on Home.",
    });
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
      focus: document.activeElement === field("Show me"),
    }).toStrictEqual({
      title: "Home preferences",
      parts: ["Show me", "Don't show me", "Sources"],
      show: ["Board prep"],
      hide: [],
      sources: [
        ["Gmail (ann@acme.test)", true],
        ["Outlook (ann@acme.test)", false],
      ],
      focus: true,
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
      said: said(),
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
      said: "Your Home preferences are saved.",
    });
  });

  it("refuses every save after another window saved, keeps the draft and every control, and saves once opened again on the other window's choices", async () => {
    const { asked, saveElsewhere } = await tuned();
    await openPreferences();
    await addTopic("Show me", "Customer escalations");
    saveElsewhere({
      enabledConnectionIds: ["connection-1"],
      focusRules: ["Hiring"],
      muteRules: [],
    });
    await press(buttonIn(dialog(), "Save"));
    await untilShown('[role="dialog"] [role="alert"]');
    const refused = {
      alert: dialog().querySelector('[role="alert"]')?.textContent,
      show: topics("Show me"),
      usable: [
        buttonIn(dialog(), "Save"),
        buttonIn(dialog(), "Cancel"),
        cross(),
        buttonIn(dialog(), "Remove Board prep"),
        field("Show me"),
        switchOf("Outlook (ann@acme.test)"),
      ].map(usable),
    };
    await press(buttonIn(dialog(), "Save"));
    await untilShown('[role="dialog"] [role="alert"]');
    const again = {
      alert: dialog().querySelector('[role="alert"]')?.textContent,
      show: topics("Show me"),
    };
    await press(buttonIn(dialog(), "Cancel"));
    await untilGone('[role="dialog"]');
    await openPreferences();
    const reopened = { show: topics("Show me"), sources: switches() };
    await press(buttonIn(dialog(), "Save"));
    await untilGone('[role="dialog"]');
    expect({
      refused,
      again,
      reopened,
      saves: asked.saves.map(({ version }) => version),
    }).toStrictEqual({
      refused: {
        alert: "Changed in another window. Open them again.",
        show: ["Board prep", "Customer escalations"],
        usable: [true, true, true, true, true, true],
      },
      again: {
        alert: "Changed in another window. Open them again.",
        show: ["Board prep", "Customer escalations"],
      },
      reopened: {
        show: ["Hiring"],
        sources: [
          ["Gmail (ann@acme.test)", false],
          ["Outlook (ann@acme.test)", true],
        ],
      },
      saves: [1, 1, 2],
    });
  });

  it("says a second save again in Home's live region, as a fresh node with the same words", async () => {
    await tuned();
    await openPreferences();
    await press(buttonIn(dialog(), "Save"));
    await untilGone('[role="dialog"]');
    const first = spoken();
    await openPreferences();
    await press(buttonIn(dialog(), "Save"));
    await untilGone('[role="dialog"]');
    const second = spoken();
    expect({
      words: [first?.textContent, second?.textContent],
      fresh: first !== second && first?.isConnected === false,
      one: document.querySelector("output[aria-live]")?.childElementCount,
    }).toStrictEqual({
      words: [
        "Your Home preferences are saved.",
        "Your Home preferences are saved.",
      ],
      fresh: true,
      one: 1,
    });
  });

  it("keeps the keyboard on Try again while a failed read is asked again, and puts it in Show me once it came", async () => {
    const { letReadsThrough } = await openHome({
      items: [],
      accounts: mailboxes,
      failReads: 1,
    });
    await openDialog();
    // The failed read's row: its Try again is the only button in it.
    await untilShown('[role="dialog"] [data-slot="item-actions"] button');
    const again = buttonIn(dialog(), "Try again");
    const failed = document.activeElement === again;
    await press(again);
    const retrying = document.activeElement === buttonIn(dialog(), "Try again");
    await letReadsThrough();
    await untilShown('[role="dialog"] section');
    expect({
      failed,
      retrying,
      came: document.activeElement === field("Show me"),
    }).toStrictEqual({ failed: true, retrying: true, came: true });
  });

  it("changes nothing while it saves: no switch, no pill's cross, and no cross in its corner", async () => {
    const { asked, letSavesThrough } = await openHome({
      items: [],
      accounts: mailboxes,
      preferences: {
        enabledConnectionIds: ["connection-0"],
        focusRules: ["Board prep"],
        muteRules: [],
      },
      holdSaves: true,
    });
    await openPreferences();
    const before = cross() !== undefined;
    await press(buttonIn(dialog(), "Save"));
    await press(switchOf("Outlook (ann@acme.test)"));
    await press(buttonIn(dialog(), "Remove Board prep"));
    const locked = [
      switchOf("Gmail (ann@acme.test)"),
      switchOf("Outlook (ann@acme.test)"),
      buttonIn(dialog(), "Remove Board prep"),
      field("Show me"),
      field("Don't show me"),
      buttonIn(dialog(), "Cancel"),
      buttonIn(dialog(), "Save"),
    ];
    const whileSaving = {
      cross: cross() !== undefined,
      show: topics("Show me"),
      sources: switches(),
      why: locked.map(description),
      inReach: locked.map((each) => each !== undefined && each.tabIndex >= 0),
    };
    await letSavesThrough();
    await untilGone('[role="dialog"]');
    expect({
      before,
      whileSaving,
      saves: asked.saves.length,
    }).toStrictEqual({
      before: true,
      whileSaving: {
        cross: false,
        show: ["Board prep"],
        sources: [
          ["Gmail (ann@acme.test)", true],
          ["Outlook (ann@acme.test)", false],
        ],
        why: Array.from({ length: 7 }, () => "Saving your preferences…"),
        inReach: Array.from({ length: 7 }, () => true),
      },
      saves: 1,
    });
  });

  it("opens on the first pill's cross while Show me is full, and gives the keyboard back to Tune Home as it closes", async () => {
    await openHome({
      items: [],
      accounts: mailboxes,
      preferences: {
        enabledConnectionIds: [],
        focusRules: Array.from(
          { length: 20 },
          (_, index) => `Topic ${index + 1}`
        ),
        muteRules: [],
      },
    });
    await openPreferences();
    const opened =
      document.activeElement === buttonIn(dialog(), "Remove Topic 1");
    await escape();
    expect({
      opened,
      closed: document.activeElement === buttonIn(document, "Tune Home"),
    }).toStrictEqual({ opened: true, closed: true });
  });

  it("suggests the work accounts to a person with no sources, each with Connect, and every connector; Connect waits while it saves", async () => {
    const { letSavesThrough } = await openHome({
      items: [appMessage("note-1", "Invoices overdue")],
      holdSaves: true,
    });
    await openPreferences();
    const sources = [...dialog().querySelectorAll("section")].at(-1);
    const offered = {
      connect: [...(sources?.querySelectorAll("a") ?? [])].map(
        (each) => each.getAttribute("aria-label") ?? each.textContent
      ),
      switches: switches(),
    };
    await press(buttonIn(dialog(), "Save"));
    const connect = [...dialog().querySelectorAll("a")].find(
      (each) => each.getAttribute("aria-label") === "Connect Google Workspace"
    );
    await press(connect);
    const whileSaving = {
      open: document.querySelector('[role="dialog"]') !== null,
      connect: connect?.getAttribute("aria-disabled"),
    };
    await letSavesThrough();
    await untilGone('[role="dialog"]');
    expect({ offered, whileSaving }).toStrictEqual({
      offered: {
        connect: [
          "Connect Google Workspace",
          "Connect Microsoft 365",
          "All connectors",
        ],
        switches: [],
      },
      whileSaving: { open: true, connect: "true" },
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

  it("sends only the sources it shows: a connection chosen before that has no switch now is left out", async () => {
    const { asked } = await openHome({
      items: [],
      accounts: mailboxes,
      preferences: {
        enabledConnectionIds: ["connection-0", "connection-7"],
        focusRules: [],
        muteRules: [],
      },
    });
    await openPreferences();
    await press(buttonIn(dialog(), "Save"));
    await untilGone('[role="dialog"]');
    expect(
      asked.saves.map(({ preferences }) => preferences.enabledConnectionIds)
    ).toStrictEqual([["connection-0"]]);
  });

  it("keeps the keyboard in the field as the list fills to its 20 topics and as one goes again", async () => {
    await openHome({
      items: [],
      accounts: mailboxes,
      preferences: {
        enabledConnectionIds: [],
        focusRules: Array.from(
          { length: 19 },
          (_, index) => `Topic ${index + 1}`
        ),
        muteRules: [],
      },
    });
    await openPreferences();
    await addTopic("Show me", "Topic 20");
    const filled = {
      count: topics("Show me").length,
      focus: document.activeElement === field("Show me"),
    };
    await press(buttonIn(dialog(), "Remove Topic 3"));
    expect({
      filled,
      emptied: {
        count: topics("Show me").length,
        focus: document.activeElement === field("Show me"),
      },
    }).toStrictEqual({
      filled: { count: 20, focus: true },
      emptied: { count: 19, focus: true },
    });
  });

  it("stays open while it saves, whatever asks it to close, and closes once core kept the choices", async () => {
    const { asked, letSavesThrough } = await openHome({
      items: [],
      accounts: mailboxes,
      holdSaves: true,
    });
    await openPreferences();
    await addTopic("Show me", "Hiring");
    await press(buttonIn(dialog(), "Save"));
    await pressEscape();
    await press(buttonIn(dialog(), "Cancel"));
    const whileSaving = {
      open: document.querySelector('[role="dialog"]') !== null,
      field: field("Show me").readOnly,
    };
    await letSavesThrough();
    await untilGone('[role="dialog"]');
    expect({
      whileSaving,
      saves: asked.saves.map(({ preferences }) => preferences.focusRules),
    }).toStrictEqual({
      whileSaving: { open: true, field: true },
      saves: [["Hiring"]],
    });
  });

  it("puts a pasted topic on one line as core keeps it: a tab or a break is a space, a bidi control goes", async () => {
    const { asked } = await tuned();
    await openPreferences();
    await addTopic("Show me", "Board\tdecks\u2028for\u202E Q3");
    await press(buttonIn(dialog(), "Save"));
    await untilGone('[role="dialog"]');
    const sent = asked.saves[0]?.preferences;
    expect({
      show: sent?.focusRules,
      accepted: homePreferencesSchema.safeParse(sent).success,
    }).toStrictEqual({
      show: ["Board prep", "Board decks for Q3"],
      accepted: true,
    });
  });

  it("opens empty on saved choices core can't read, says so, and saves over them on the version core gave", async () => {
    const { asked } = await openHome({
      items: [],
      accounts: mailboxes,
      unreadableAt: 4,
    });
    await openPreferences();
    const shown = {
      said: dialog().textContent.includes(
        "Saved choices couldn't be read. Choose again."
      ),
      show: topics("Show me"),
      sources: switches(),
    };
    await press(buttonIn(dialog(), "Save"));
    await untilGone('[role="dialog"]');
    expect({ shown, saves: asked.saves }).toStrictEqual({
      shown: {
        said: true,
        show: [],
        sources: [
          ["Gmail (ann@acme.test)", false],
          ["Outlook (ann@acme.test)", false],
        ],
      },
      saves: [
        {
          preferences: {
            enabledConnectionIds: [],
            focusRules: [],
            muteRules: [],
          },
          version: 4,
        },
      ],
    });
  });
});
