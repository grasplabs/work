// @vitest-environment happy-dom
import type { WaitingItem } from "@grasp-os/shared/waiting";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { appMessage, at, heldAction, heldWrite } from "./home-fixtures.ts";
import {
  buttonIn,
  closeHome,
  counts,
  openHome,
  press,
  said,
} from "./home-harness.tsx";

// Home for every person, against core's feed of what waits faked at its
// RPC session (home-harness.tsx): each item on one of three generic
// bodies, by its kind, never its vendor, with Mark done only on what
// settles nothing; a held write's yes only for what the person was shown,
// through what it came by, naming its exact input; a refusal said at the
// card's foot, and pressed again, tried again; Undo after a snooze or
// marking done, never after a verdict; a card that left kept in its
// place, its row ticked; the row of the card looked at standing out; the
// count Home says and the sidebar's, the same through all of it; and a
// clear day, with what waits for later and Bring back.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A question the Brain asked the person: something to answer. */
const question: WaitingItem = {
  kind: "openQuestion",
  id: "openQuestion:note-1",
  at,
  urgent: false,
  waitsOn: { type: "person", userId: "user-1" },
  verdicts: [],
  notification: {
    id: "note-1",
    type: "gap_asked",
    gap: "gap-1",
    question: "Who signs off on travel?",
    owner: "Finance",
    at,
    read: false,
  },
};

/** The card whose head or body says `words`. */
const cardWith = (words: string): HTMLElement => {
  const card = [
    ...document.querySelectorAll<HTMLElement>("[data-home-item]"),
  ].find((each) => each.textContent.includes(words));
  if (card === undefined) {
    throw new Error(`No card says ${words}`);
  }
  return card;
};

/** The card of item `id`. */
const card = (id: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>("[data-home-item]"),
  ].find((each) => each.dataset.homeItem === id);
  if (found === undefined) {
    throw new Error(`No card ${id}`);
  }
  return found;
};

/** Whether `button` can't be pressed now. */
const off = (button: HTMLButtonElement | undefined): boolean | undefined =>
  button === undefined
    ? undefined
    : button.disabled || button.getAttribute("aria-disabled") === "true";

/** Puts the card of `id` off for an hour, through Remind me later. */
const snooze = async (id: string) => {
  await press(buttonIn(card(id), "Remind me later"));
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent.trim() === "In an hour"
    )
  );
};

/** The list's rows: each one's words, and whether it is the one looked at. */
const rows = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="What waits on you"] a'
    ),
  ].map((row) => ({
    title: row.textContent.trim(),
    current: row.getAttribute("aria-current") !== null,
    done:
      (row.closest("li")?.querySelector('[aria-label="Done"]') ?? null) !==
      null,
  }));

/** The cards, by their items, in the order Home shows them. */
const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-home-item]")].map(
    (each) => each.dataset.homeItem
  );

const writeAnswer = async (text: string) => {
  const box = card(question.id).querySelector("textarea");
  if (box === null) {
    throw new Error("Missing answer field");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  return box;
};

describe("Home", () => {
  afterEach(() => {
    closeHome();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("draws something to approve, to answer and to know, each from its source by the mark core serves, whatever the vendor", async () => {
    await openHome({
      items: [heldWrite(), question, appMessage("note-2", "Invoices overdue")],
    });
    const write = card("heldWrite:write-1");
    const asked = card("openQuestion:note-1");
    const notice = card("appMessage:note-2");

    expect({
      write: ["Confirm", "Decline", "Remind me later"].map(
        (name) => buttonIn(write, name) !== undefined
      ),
      // A verdict waits: never marked done.
      writeDone: buttonIn(write, "Mark done"),
      askedDone: buttonIn(asked, "Mark done"),
      // A connector of no vendor Grasp knows, with no logo: its first letter.
      writeFrom: write.querySelector('[data-slot="brand-icon"]')?.textContent,
      answer: buttonIn(asked, "Answer") !== undefined,
      notice: [
        notice.textContent.includes("Three invoices are overdue."),
        buttonIn(notice, "Mark done") !== undefined,
        notice.textContent.includes("Open the App"),
      ],
      rows: rows().map(({ title }) => title),
    }).toStrictEqual({
      write: [true, true, true],
      writeDone: undefined,
      askedDone: undefined,
      writeFrom: "C",
      answer: true,
      notice: [true, true, true],
      rows: [
        "Approve Create an invoice on Custom ERP (ops@acme.test)?",
        "Invoices overdue",
        "Who signs off on travel?",
      ],
    });
  });

  it("confirms a held write for exactly the input shown, and offers no Undo once it is through", async () => {
    const { asked } = await openHome({ items: [heldWrite()] });
    await press(buttonIn(card("heldWrite:write-1"), "Confirm"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Approved: /u);
    });

    expect({
      asked: asked.settle,
      undo: buttonIn(card("heldWrite:write-1"), "Undo"),
      counts: counts(),
    }).toStrictEqual({
      asked: [
        {
          kind: "heldWrite",
          id: "write-1",
          verdict: "approve",
          inputHash: "a".repeat(64),
        },
      ],
      undo: undefined,
      counts: { home: 0, sidebar: 0 },
    });
  });

  it("keeps a card that left in its place for the visit, saying what became of it, with its row ticked while settled and gone while marked done", async () => {
    await openHome({
      items: [heldWrite(), appMessage("note-2", "Invoices overdue"), question],
    });
    const before = order();
    await press(buttonIn(card("heldWrite:write-1"), "Confirm"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Approved: /u);
    });
    await press(buttonIn(card("appMessage:note-2"), "Mark done"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Marked done: /u);
    });

    expect({
      order: order(),
      write: [
        card("heldWrite:write-1").textContent.includes("Approved: "),
        buttonIn(card("heldWrite:write-1"), "Undo"),
      ],
      notice: [
        card("appMessage:note-2").textContent.includes("Marked done · "),
        buttonIn(card("appMessage:note-2"), "Undo") !== undefined,
      ],
      rows: rows().map(({ title, done }) => ({ title, done })),
      counts: counts(),
    }).toStrictEqual({
      order: before,
      write: [true, undefined],
      notice: [true, true],
      rows: [
        {
          title: "Approve Create an invoice on Custom ERP (ops@acme.test)?",
          done: true,
        },
        { title: "Who signs off on travel?", done: false },
      ],
      counts: { home: 1, sidebar: 1 },
    });
  });

  it("lights the row of the card scrolled to, and of the card a row picks", async () => {
    await openHome({
      items: [heldWrite(), appMessage("note-2", "Invoices overdue"), question],
    });
    // Laid out as when the first card has scrolled past and the second's
    // top just went under the view's top: the second is the one looked at.
    const tops: Record<string, number> = {
      "heldWrite:write-1": -600,
      "appMessage:note-2": -40,
      "openQuestion:note-1": 900,
    };
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function rect(this: HTMLElement) {
        return new DOMRect(0, tops[this.dataset.homeItem ?? ""] ?? 0, 0, 0);
      }
    );
    const atFirst = rows().map(({ current }) => current);
    const cards = document.querySelector('[aria-label="Cards"]');
    await act(async () => {
      window.dispatchEvent(new Event("scroll"));
      // Whichever scrolls Home, the page or its pane, says so.
      for (
        let node = cards?.parentElement ?? null;
        node !== null;
        node = node.parentElement
      ) {
        node.dispatchEvent(new Event("scroll"));
      }
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(rows().map(({ current }) => current)).toStrictEqual([
        false,
        true,
        false,
      ]);
    });
    await press(
      document.querySelectorAll<HTMLElement>(
        '[aria-label="What waits on you"] a'
      )[2]
    );

    expect({
      atFirst,
      picked: rows().map(({ current }) => current),
    }).toStrictEqual({
      atFirst: [false, false, false],
      picked: [false, false, true],
    });
  });

  it.each([
    {
      case: "read private data",
      action: heldAction({ warning: "privateRead" }),
      says: "This chat read private data: this may send it out",
      confirm: false,
    },
    {
      case: "would visit addresses nobody typed",
      action: heldAction({ visits: ["https://files.example.test/a?b=1"] }),
      says: "It would visit files.example.test.",
      confirm: false,
    },
    {
      case: "came through a binding that can't be read",
      action: heldAction({ binding: "unreadable" }),
      says: "What this came through can no longer be read, so it can't be confirmed.",
      confirm: true,
    },
  ])(
    "says before Details that a held write $case, and holds Confirm while it can't be confirmed",
    async ({ action, says, confirm }) => {
      const { asked } = await openHome({ items: [heldWrite(action)] });
      const write = card("heldWrite:write-1");
      const shown = write.textContent.includes(says);
      await press(buttonIn(write, "Confirm"));

      expect({
        shown,
        held: off(buttonIn(write, "Confirm")),
        asked: asked.settle.length,
      }).toStrictEqual({
        shown: true,
        held: confirm,
        asked: confirm ? 0 : 1,
      });
    }
  );

  it("says why core refused a verdict at the card's foot, and tries again when pressed again", async () => {
    const { asked } = await openHome({
      items: [heldWrite()],
      refuse: "settle",
    });
    await press(buttonIn(card("heldWrite:write-1"), "Confirm"));
    await vi.waitFor(() => {
      expect(
        card("heldWrite:write-1").querySelector('[role="alert"]')
      ).not.toBeNull();
    });
    const refused = {
      alert: (
        card("heldWrite:write-1").querySelector('[role="alert"]')
          ?.textContent ?? ""
      ).includes("That isn't an item of what waits."),
      counts: counts(),
    };
    await press(buttonIn(card("heldWrite:write-1"), "Confirm"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Approved: /u);
    });

    expect({
      refused,
      tries: asked.settle.length,
      after: counts(),
    }).toStrictEqual({
      refused: {
        alert: true,
        counts: { home: 1, sidebar: 1 },
      },
      tries: 2,
      after: { home: 0, sidebar: 0 },
    });
  });

  it("counts what waits as the sidebar does through a snooze, its Undo, marking done and a verdict", async () => {
    const { asked } = await openHome({
      items: [heldWrite(), appMessage("note-2", "Invoices overdue")],
    });
    const seen = [counts()];
    await snooze("heldWrite:write-1");
    await vi.waitFor(() => {
      expect(counts().sidebar).toBe(1);
    });
    seen.push(counts());
    await press(buttonIn(card("heldWrite:write-1"), "Undo"));
    await vi.waitFor(() => {
      expect(counts().sidebar).toBe(2);
    });
    seen.push(counts());
    await press(buttonIn(card("appMessage:note-2"), "Mark done"));
    await vi.waitFor(() => {
      expect(counts().sidebar).toBe(1);
    });
    seen.push(counts());
    const undoAfterDismiss =
      buttonIn(card("appMessage:note-2"), "Undo") !== undefined;
    await press(buttonIn(card("heldWrite:write-1"), "Confirm"));
    await vi.waitFor(() => {
      expect(counts().sidebar).toBe(0);
    });
    seen.push(counts());

    expect({
      seen,
      undoAfterDismiss,
      reopened: asked.reopen,
      snoozed: asked.snooze.length,
      dismissed: asked.dismiss,
    }).toStrictEqual({
      seen: [
        { home: 2, sidebar: 2 },
        { home: 1, sidebar: 1 },
        { home: 2, sidebar: 2 },
        { home: 1, sidebar: 1 },
        { home: 0, sidebar: 0 },
      ],
      undoAfterDismiss: true,
      reopened: [{ itemId: "heldWrite:write-1" }],
      snoozed: 1,
      dismissed: [{ itemId: "appMessage:note-2", kind: "appMessage" }],
    });
  });

  it("warns that Home is incomplete when a source fails with nothing else waiting", async () => {
    await openHome({
      items: [],
      unread: [{ part: "notifications", code: "internal.unexpected" }],
    });
    const text = document.body.textContent;
    expect(text).toContain(
      "Part of Home couldn't be loaded, so some items may be missing. Reload the page to try again."
    );
    expect(text).not.toContain("You're all clear for today");
    expect(text).not.toContain("There are no open tasks at the moment.");
  });

  it("says the day is clear, with what waits for later and Bring back", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    const { asked } = await openHome({
      items: [appMessage("note-2", "Invoices overdue")],
      setAside: {
        "appMessage:note-2": {
          status: "snoozed",
          snoozeUntil: "2026-11-17T15:00:00.000Z",
          updatedAt: at,
        },
      },
    });
    expect(asked.markRead).toHaveLength(0);
    const clear = {
      says: [
        "You're all clear for today",
        "There are no open tasks at the moment.",
      ].map((words) => document.body.textContent.includes(words)),
      counts: counts(),
    };
    await press(buttonIn(document.body, "1 later"));
    await press(buttonIn(document.body, "Bring back: Invoices overdue"));
    await vi.waitFor(() => {
      expect(cardWith("Three invoices are overdue.")).toBeDefined();
    });

    expect({ clear, reopened: asked.reopen, after: counts() }).toStrictEqual({
      clear: { says: [true, true], counts: { home: 0, sidebar: 0 } },
      reopened: [{ itemId: "appMessage:note-2" }],
      after: { home: 1, sidebar: 1 },
    });
  });

  it("brings back just the reminders due while Home stays open and when the tab returns", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(at);
    const items = [heldWrite(), appMessage("due", "Invoices overdue")];
    const { asked } = await openHome({
      items,
      setAside: {
        "appMessage:due": {
          status: "snoozed",
          snoozeUntil: "2026-11-17T11:00:00.000Z",
          updatedAt: at,
        },
      },
    });
    await snooze("heldWrite:write-1");
    await vi.waitFor(() => {
      expect(counts()).toStrictEqual({ home: 0, sidebar: 0 });
    });
    items.push(appMessage("unseen", "New message"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    expect(counts()).toStrictEqual({ home: 1, sidebar: 1 });
    expect(buttonIn(card("heldWrite:write-1"), "Confirm")).toBeDefined();
    vi.setSystemTime("2026-11-17T11:00:00.000Z");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      await Promise.resolve();
    });
    expect(counts()).toStrictEqual({ home: 2, sidebar: 2 });
    expect(card("appMessage:due").textContent).toContain("Invoices overdue");
    expect(asked.markRead).toStrictEqual([{ ids: ["due"], upTo: at }]);
  });

  it("names the audience and publishes the edited answer after a refusal", async () => {
    const { asked } = await openHome({
      items: [question],
      refuse: "brain.gap_invalid",
    });
    const body = card(question.id);
    expect(body.textContent).toContain(
      "Everyone in the company reads your answer, with your name."
    );
    const box = await writeAnswer("Sales");
    await press(buttonIn(body, "Answer"));
    await vi.waitFor(() => {
      expect(body.querySelector('[role="alert"]')).toBeTruthy();
    });
    expect(box.value).toBe("Sales");
    await writeAnswer("Finance");
    await press(buttonIn(body, "Answer"));
    await vi.waitFor(() => {
      expect(said()).toContain("Answered:");
    });
    expect(asked.answers).toStrictEqual(["Sales", "Finance"]);
  });

  it("keeps the person's words when another answer closed the question first", async () => {
    await openHome({ items: [question], refuse: "brain.gap_closed" });
    const box = await writeAnswer("Finance");
    await press(buttonIn(card(question.id), "Answer"));
    await vi.waitFor(() => {
      expect(card(question.id).textContent).toContain(
        "This question is already closed."
      );
    });
    expect([
      box.value,
      off(buttonIn(card(question.id), "Answer")),
    ]).toStrictEqual(["Finance", true]);
  });

  it("marks what it shows read when an urgent notice comes before a newer message", async () => {
    const earlier = "2026-11-17T08:00:00.000Z";
    const { asked } = await openHome({
      items: [
        {
          kind: "stoppedEvents",
          id: "stoppedEvents:stop",
          urgent: true,
          at: earlier,
          account: null,
          waitsOn: question.waitsOn,
          verdicts: [],
          notification: {
            id: "stop",
            type: "events_stopped",
            connection: "mail",
            event: "mail.received",
            resource: null,
            reason: "failed",
            at: earlier,
            read: false,
          },
        },
        appMessage("newer", "Invoices overdue"),
      ],
    });
    await act(async () => {
      await Promise.resolve();
    });

    expect(asked.markRead).toStrictEqual([
      { ids: ["stop", "newer"], upTo: at },
    ]);
  });
});
