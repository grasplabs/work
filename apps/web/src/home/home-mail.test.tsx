// @vitest-environment happy-dom
import { attachmentLimits } from "@grasp-os/shared/connector-attachments";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  appMessage,
  briefMeeting,
  briefReply,
  preparedReply,
} from "./home-fixtures.ts";
import {
  buttonIn,
  closeHome,
  counts,
  openHome,
  press,
  said,
} from "./home-harness.tsx";

// Home's mail as one card, against core faked at its RPC session: one mail
// shown at a time, the most pressing first, the next the moment one is
// sent, done or put off, and what the person wrote kept with its mail;
// Send, which sends exactly what the card shows, to the people it shows,
// once, and waits, saying why, while it can't; and what is prepared when:
// a few as Home opens, then only the one a person comes to and the next.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** The mail cards on the page: still to deal with, and just dealt with. */
const stack = () => {
  const cards = [
    ...document.querySelectorAll<HTMLElement>("[data-home-item^='brief:']"),
  ];
  return {
    open: cards.filter((card) => card.dataset.homeCardStage === "open"),
    left: cards.filter((card) => card.dataset.homeCardStage !== "open"),
  };
};

/** The one mail card open now. */
const shown = (): HTMLElement => {
  const bundle = document
    .querySelector("[data-home-draft]")
    ?.closest<HTMLElement>("[data-home-item]");
  const paged =
    bundle ??
    document.querySelector<HTMLElement>(
      '[data-slot="home-mail-bar"] + [data-home-item]'
    );
  if (paged !== null) {
    return paged;
  }
  const { open } = stack();
  const [card] = open;
  if (card === undefined || open.length > 1) {
    throw new Error(`${open.length} open mail cards`);
  }
  return card;
};

const order = () =>
  [...document.querySelectorAll<HTMLElement>("[data-home-item]")].map(
    (node) => node.dataset.homeItem
  );
const rail = () =>
  [...document.querySelectorAll("[data-home-row] a")].map((link) =>
    link.textContent.trim()
  );
const draftRows = () =>
  [...shown().querySelectorAll<HTMLElement>("[data-home-draft]")].filter(
    (row) => row.closest("[inert]") === null
  );
const toggle = (row: HTMLElement | undefined) =>
  row?.querySelector<HTMLButtonElement>("button[aria-expanded]") ?? undefined;
const bar = () => document.querySelector('[data-slot="home-mail-bar"]');
const place = () => bar()?.textContent.trim();
const step = async (name: "Previous mail" | "Next mail") => {
  await press(buttonIn(bar() ?? document, name));
};

const isOff = (button: HTMLButtonElement | undefined) =>
  button === undefined ||
  button.disabled ||
  button.getAttribute("aria-disabled") === "true";

/** Why Send waits, as its description says it. */
const whyHeld = (): string | undefined => {
  const id = buttonIn(shown(), "Send")?.getAttribute("aria-describedby");
  return id === null || id === undefined
    ? undefined
    : (document.querySelector(`[id="${id}"]`)?.textContent ?? undefined);
};

/** Writes `text` as the reply, in place. */
const write = async (text: string) => {
  const box = shown().querySelector("textarea");
  if (box === null) {
    throw new Error("No reply box");
  }
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLTextAreaElement.prototype,
      "value"
    )?.set?.call(box, text);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

const pickFiles = async (area: ParentNode, ...files: File[]) => {
  const picker = area.querySelector<HTMLInputElement>(
    'input[type="file"][multiple]'
  );
  if (!picker) {
    throw new Error("Missing file picker");
  }
  await act(async () => {
    Object.defineProperty(picker, "files", {
      value: files,
      configurable: true,
    });
    picker.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
};
const notes = (name: string) =>
  new File(["Paid"], name, { type: "text/plain" });

const canMake = { canMake: true };

const pair = () =>
  [
    briefReply("1", "First", {
      priority: 1,
      prepared: preparedReply({ revision: "one" }),
    }),
    briefReply("2", "Second", {
      priority: 2,
      prepared: preparedReply({ revision: "two" }),
    }),
  ] as const;

const keyboard = async (button: HTMLButtonElement | undefined) => {
  act(() => {
    button?.focus();
    button?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
  });
  await press(button);
};

const release = async (gate: PromiseWithResolvers<null>) => {
  await act(async () => {
    gate.resolve(null);
    await gate.promise;
  });
};

const delivery = async (beforeSend = Promise.resolve(null)) => {
  const urgent = briefReply("1", "Confirm the delivery", {
    priority: 1,
    sentAt: "2026-11-16T08:00:00.000Z",
    subject: "Delivery date",
    prepared: preparedReply({ revision: "one", reply: "Confirmed." }),
  });
  const second = briefReply("2", "Send the contract", {
    priority: 2,
    subject: "Contract",
    prepared: preparedReply({ revision: "two" }),
  });
  const third = briefReply("3", "Pick a date", {
    priority: 3,
    subject: "Meeting",
    prepared: preparedReply({ revision: "three" }),
  });
  const { asked } = await openHome({
    items: [appMessage("note", "Invoices overdue"), third, second, urgent],
    beforeSend,
    brief: canMake,
  });
  return { asked, urgent, second, third };
};

describe("Home's mail", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    closeHome();
    localStorage.clear();
  });

  it("uses the same title typography for mail and calendar meetings", async () => {
    await openHome({
      items: [
        briefMeeting("1", "Team review"),
        briefReply("2", "Confirm delivery"),
      ],
      brief: canMake,
    });
    const titles = [
      ...document.querySelectorAll('[data-home-item] [data-slot="text"]'),
    ];
    const meeting = titles.find((node) => node.textContent === "Team review");
    const mail = titles.find((node) => node.textContent === "Confirm delivery");
    expect(mail?.className).toBe(meeting?.className);
  });

  it("pins the urgent draft first and shows the thread fields when expanded", async () => {
    await delivery();
    expect({
      rail: rail(),
      counts: counts(),
      title: shown().querySelector("section")?.getAttribute("aria-label"),
    }).toStrictEqual({
      rail: ["Review 3 drafts", "Invoices overdue"],
      counts: { home: 4, sidebar: 4 },
      title: "Review 3 drafts",
    });
    expect(
      draftRows().map((row) => [
        row.getAttribute("aria-label"),
        toggle(row)?.getAttribute("aria-expanded"),
      ])
    ).toStrictEqual([
      ["Confirm the delivery", "false"],
      ["Send the contract", "false"],
      ["Pick a date", "false"],
    ]);
    const [first] = draftRows();
    expect(first?.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Urgent"
    );
    await press(toggle(first));
    expect(first?.querySelector('[data-slot="badge"]')?.textContent).toBe(
      "Urgent"
    );
    expect(
      [...(first?.querySelectorAll("dd") ?? [])].map(
        (node) => node.querySelector("bdi")?.textContent ?? node.textContent
      )
    ).toStrictEqual(["lena@client.test", "Delivery date", "anna@acme.test"]);
  });

  it("sends only the edited reply and advances through each draft to the next Home item", async () => {
    const { asked, urgent, second, third } = await delivery();
    const [first] = draftRows();
    await press(toggle(first));
    await press(buttonIn(first ?? document, "Edit"));
    await write("Confirmed for Friday.");
    await press(toggle(draftRows()[1]));
    await press(toggle(first));
    expect(first?.querySelector("textarea")?.value).toBe(
      "Confirmed for Friday."
    );
    await keyboard(buttonIn(first ?? document, "Send"));
    expect({
      rail: rail(),
      title: shown().querySelector("section")?.getAttribute("aria-label"),
      said: said(),
      counts: counts(),
      focused: document.activeElement === toggle(draftRows()[0]),
      expanded: toggle(draftRows()[0])?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      rail: ["Review 2 drafts", "Invoices overdue"],
      title: "Review 2 drafts",
      said: "Sent your reply: Confirm the delivery",
      counts: { home: 3, sidebar: 3 },
      focused: true,
      expanded: "true",
    });
    await press(buttonIn(draftRows()[0] ?? document, "Dismiss"));
    expect({
      rail: rail(),
      shown: shown().dataset.homeItem,
      place: place(),
      counts: counts(),
    }).toStrictEqual({
      rail: ["Review 1 draft", "Invoices overdue"],
      shown: third.id,
      place: undefined,
      counts: { home: 2, sidebar: 2 },
    });
    const last = buttonIn(draftRows()[0] ?? document, "Dismiss");
    act(() => {
      last?.focus();
    });
    await press(last);
    expect({
      rail: rail(),
      counts: counts(),
      focused: document.activeElement?.textContent,
      dismiss: asked.dismiss,
    }).toStrictEqual({
      rail: ["Invoices overdue"],
      counts: { home: 1, sidebar: 1 },
      focused: "Invoices overdue",
      dismiss: [
        { itemId: second.id, kind: "brief" },
        { itemId: third.id, kind: "brief" },
      ],
    });
    expect(asked.replies).toStrictEqual([
      {
        itemId: urgent.id,
        revision: "one",
        body: "Confirmed for Friday.",
        includeSignature: false,
        declines: false,
        anyway: false,
      },
    ]);
  });

  it("restores a snoozed draft to its priority position and reopens its edits on Undo", async () => {
    const first = briefReply("1", "Confirm", {
      priority: 1,
      prepared: preparedReply(),
    });
    const second = briefReply("2", "Reschedule", {
      prepared: preparedReply({ revision: "other" }),
    });
    const { asked } = await openHome({
      items: [briefMeeting("3", "Standup"), second, first],
      brief: canMake,
    });
    expect(rail()).toStrictEqual(["Review 2 drafts", "Standup"]);
    const urgent = document.querySelector<HTMLElement>("[data-home-draft]");
    await press(toggle(urgent ?? undefined));
    await press(buttonIn(urgent ?? document, "Edit"));
    await write("I'll be there.");
    await press(buttonIn(urgent ?? document, "Remind me later"));
    await press(
      [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
        (item) => item.textContent.trim() === "In an hour"
      )
    );
    expect(rail()).toStrictEqual(["Standup", "Review 1 draft"]);
    await press(buttonIn(stack().left[0] ?? document, "Undo"));
    expect({
      rail: rail(),
      reopened: asked.reopen,
      body: document.querySelector<HTMLTextAreaElement>(
        "[data-home-draft] textarea"
      )?.value,
    }).toStrictEqual({
      rail: ["Review 2 drafts", "Standup"],
      reopened: [{ itemId: first.id }],
      body: "I'll be there.",
    });
  });

  it("keeps questions, decisions and incomplete replies individually reachable beside the bundle", async () => {
    const ready = briefReply("1", "Ready", {
      priority: 3,
      prepared: preparedReply(),
    });
    const question = briefReply("2", "Clarify", {
      priority: 2,
      prepared: preparedReply({
        confidence: "low",
        ask: "Which date?",
        reply: null,
      }),
    });
    const gap = briefReply("3", "Quote", {
      priority: 4,
      prepared: preparedReply({
        confidence: "medium",
        ask: "Price?",
        reply: "[price]",
      }),
    });
    const decision = briefReply("4", "Choose", {
      priority: 5,
      card: "needs_decision",
      prepared: preparedReply({
        reply: null,
        options: [
          { label: "Yes", body: "Yes." },
          { label: "No", body: "No." },
        ],
      }),
    });
    await openHome({
      items: [
        gap,
        decision,
        ready,
        question,
        briefReply("5", "Also ready", {
          priority: 5,
          prepared: preparedReply(),
        }),
        briefMeeting("6", "Team review"),
      ],
      brief: canMake,
      models: ["claude"],
    });
    expect(rail()).toStrictEqual([
      "Team review",
      "Clarify",
      "Review 2 drafts",
      "Quote",
      "Choose",
    ]);
    expect(buttonIn(shown(), "Answer in chat")?.textContent).toBe(
      "Answer in chat"
    );
    await press(
      document.querySelector<HTMLElement>(`[data-home-row="${ready.id}"] a`) ??
        undefined
    );
    expect(draftRows()).toHaveLength(2);
    await step("Next mail");
    expect(shown().querySelector("mark")?.textContent).toBe("[price]");
    await step("Next mail");
    expect(buttonIn(shown(), "Yes")?.getAttribute("aria-pressed")).toBe("true");
  });

  it("copies the current draft and allows dismissal when the company has turned sending off", async () => {
    const copied = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const first = briefReply("1", "Reply today", {
      sending: "off",
      priority: 1,
      prepared: preparedReply({ reply: "Ready to copy." }),
    });
    const other = briefReply("2", "Later", {
      sending: "off",
      prepared: preparedReply(),
    });
    const { asked } = await openHome({ items: [other, first], brief: canMake });
    await press(toggle(draftRows()[0]));
    const row = draftRows()[0] ?? document;
    expect(isOff(buttonIn(row, "Send"))).toBeTruthy();
    expect(row.textContent).toContain(
      "Your company hasn't turned on sending mail from Grasp."
    );
    await press(buttonIn(row, "Copy"));
    expect(copied).toHaveBeenCalledWith("Ready to copy.");
    await press(buttonIn(row, "Dismiss"));
    expect(asked.dismiss).toStrictEqual([{ itemId: first.id, kind: "brief" }]);
    expect({
      item: shown().dataset.homeItem,
      off: isOff(buttonIn(shown(), "Send")),
    }).toStrictEqual({ item: other.id, off: true });
  });

  it("keeps the third draft and its focused editor when the first send finishes late", async () => {
    const send = Promise.withResolvers<null>();
    const { asked, urgent, third } = await delivery(send.promise);
    await press(toggle(draftRows()[0]));
    await keyboard(buttonIn(draftRows()[0] ?? document, "Send"));
    const last = draftRows().at(-1);
    await press(toggle(last));
    await press(buttonIn(last ?? document, "Edit"));
    const box = last?.querySelector("textarea");
    act(() => {
      box?.focus();
    });
    await write("Tuesday works.");
    await release(send);
    expect({
      sent: asked.replies.map((r) => r.itemId),
      rail: rail(),
      open: document.activeElement?.closest<HTMLElement>("[data-home-draft]")
        ?.dataset.homeDraft,
      focused: document.activeElement === box,
      value: box?.value,
      expanded: toggle(last)?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      sent: [urgent.id],
      rail: ["Review 2 drafts", "Invoices overdue"],
      open: third.id,
      focused: true,
      value: "Tuesday works.",
      expanded: "true",
    });
  });

  it("leaves pointer focus alone when a draft is dismissed", async () => {
    await delivery();
    await press(toggle(draftRows()[0]));
    const button = buttonIn(draftRows()[0] ?? document, "Dismiss");
    act(() => {
      button?.focus();
      button?.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" })
      );
    });
    const focus = vi.spyOn(HTMLElement.prototype, "focus");
    await press(button);
    expect({
      expanded: toggle(draftRows()[0])?.getAttribute("aria-expanded"),
      focus: focus.mock.instances.includes(toggle(draftRows()[0])),
    }).toStrictEqual({ expanded: "true", focus: false });
  });

  it("keeps an in-flight reply and its calendar refusal through a dismissal and paging away", async () => {
    const send = Promise.withResolvers<null>();
    const [first, second] = pair();
    const question = briefReply("3", "Question", {
      priority: 3,
      prepared: preparedReply({
        confidence: "low",
        reply: null,
        ask: "Which day?",
      }),
    });
    const { asked } = await openHome({
      items: [first, second, question],
      brief: canMake,
      beforeSend: send.promise,
      sendRefusals: ["home.slot_taken"],
    });
    await press(toggle(draftRows()[0]));
    await press(buttonIn(draftRows()[0] ?? document, "Send"));
    await press(toggle(draftRows()[1]));
    await press(buttonIn(draftRows()[1] ?? document, "Dismiss"));
    const row = draftRows()[0] ?? document;
    expect({
      rail: rail(),
      sending: isOff(buttonIn(row, "Send")),
      expanded: toggle(draftRows()[0])?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      rail: ["Review 1 draft", "Question"],
      sending: true,
      expanded: "true",
    });
    await step("Next mail");
    await release(send);
    await step("Previous mail");
    const back = draftRows()[0] ?? document;
    expect({
      error: back.querySelector('[role="alert"]')?.textContent,
      busy: isOff(buttonIn(back, "Send anyway")),
    }).toStrictEqual({
      error:
        "A time in your reply is no longer free in your calendar. Change it, or send it anyway.",
      busy: false,
    });
    await press(buttonIn(back, "Send anyway"));
    expect(
      asked.replies.map(({ itemId, anyway }) => [itemId, anyway])
    ).toStrictEqual([
      [first.id, false],
      [first.id, true],
    ]);
  });

  it("keeps the original textarea until preview when preparation adds a second draft", async () => {
    const prepare = Promise.withResolvers<null>();
    const [first, second] = pair();
    await openHome({
      items: [first, { ...second, prepared: null }],
      brief: canMake,
      drafts: { [second.id]: preparedReply() },
      beforePrepare: prepare.promise,
    });
    await press(buttonIn(shown(), "Edit"));
    const box = shown().querySelector("textarea");
    act(() => {
      box?.focus();
    });
    await write("First line");
    await release(prepare);
    expect({
      same: shown().querySelector("textarea") === box,
      focused: document.activeElement === box,
      body: box?.value,
    }).toStrictEqual({ same: true, focused: true, body: "First line" });
    await write("First line and more");
    await keyboard(buttonIn(shown(), "Preview"));
    const [row] = draftRows();
    expect({
      rail: rail(),
      open: toggle(row)?.getAttribute("aria-expanded"),
      focused: document.activeElement === toggle(row),
      body: row?.textContent.includes("First line and more"),
    }).toStrictEqual({
      rail: ["Review 2 drafts"],
      open: "true",
      focused: true,
      body: true,
    });
  });

  it.each([true, false])(
    "keeps the mail being viewed open as it joins the bundle (already ready: %s)",
    async (ready) => {
      const prepare = Promise.withResolvers<null>();
      const [first, second] = pair();
      await openHome({
        items: [
          { ...first, prepared: ready ? first.prepared : null },
          { ...second, prepared: ready ? null : second.prepared },
        ],
        brief: canMake,
        drafts: { [first.id]: preparedReply(), [second.id]: preparedReply() },
        beforePrepare: prepare.promise,
      });
      act(() => {
        buttonIn(shown(), "Dismiss")?.focus();
      });
      await release(prepare);
      const [row] = draftRows();
      expect({
        id: row?.dataset.homeDraft,
        open: toggle(row)?.getAttribute("aria-expanded"),
        focused: document.activeElement === toggle(row),
      }).toStrictEqual({ id: first.id, open: "true", focused: true });
    }
  );

  it("keeps mail before the meeting through paging, keyboard dismissal, Undo and the last receipt", async () => {
    const [first, second] = pair();
    const meeting = briefMeeting("4", "Standup");
    const question = briefReply("3", "Clarify", {
      priority: 4,
      prepared: preparedReply({ reply: null, confidence: "low", ask: "When?" }),
    });
    await openHome({
      items: [first, meeting, question, second],
      brief: canMake,
    });
    await step("Next mail");
    expect(order()).toStrictEqual([question.id, meeting.id]);
    await keyboard(buttonIn(shown(), "Dismiss"));
    expect(document.activeElement === toggle(draftRows()[0])).toBeTruthy();
    await press(toggle(draftRows()[0]));
    await keyboard(buttonIn(draftRows()[0] ?? document, "Dismiss"));
    const receipt = stack().left.find(
      (card) => card.dataset.homeItem === first.id
    );
    await keyboard(buttonIn(receipt ?? document, "Undo"));
    expect({
      focused: document.activeElement === toggle(draftRows()[0]),
      open: toggle(draftRows()[0])?.getAttribute("aria-expanded"),
    }).toStrictEqual({ focused: true, open: "true" });
    await keyboard(buttonIn(draftRows()[0] ?? document, "Dismiss"));
    await keyboard(buttonIn(draftRows()[0] ?? document, "Dismiss"));
    expect(order()).toStrictEqual([
      first.id,
      second.id,
      question.id,
      meeting.id,
    ]);
    expect(document.activeElement?.textContent).toBe("Standup");
  });

  it.each(["Send", "Dismiss"])(
    "keeps a standalone urgent draft's struck row and receipt after %s",
    async (action) => {
      const [first] = pair();
      await openHome({ items: [first], brief: canMake });
      expect(shown().querySelector('[data-slot="badge"]')?.textContent).toBe(
        "Urgent"
      );
      await press(buttonIn(shown(), action));
      const row = document.querySelector<HTMLElement>("[data-home-row]");
      expect({
        id: row?.dataset.homeRow,
        stage: row?.dataset.homeRowStage,
        receipt: stack().left[0]?.dataset.homeItem,
        counts: counts(),
      }).toStrictEqual({
        id: first.id,
        stage: "striking",
        receipt: first.id,
        counts: { home: 0, sidebar: 0 },
      });
    }
  );

  it("brings a mail marked done back as the one shown with Undo, and shows the mail of a row picked", async () => {
    const first = briefReply("1", "Confirm the delivery", { priority: 1 });
    const second = briefReply("2", "Send the contract");
    const third = briefReply("3", "Pick a date", { priority: 4 });
    await openHome({ items: [first, second, third], brief: canMake });

    await press(buttonIn(shown(), "Dismiss"));
    const next = shown().dataset.homeItem;
    const [done] = stack().left;
    await press(done === undefined ? undefined : buttonIn(done, "Undo"));
    const undone = { title: shown().dataset.homeItem, place: place() };
    const row = document.querySelector<HTMLElement>(
      `[data-home-row="${third.id}"] a`
    );
    await press(row ?? undefined);

    expect({
      next,
      undone,
      picked: { title: shown().dataset.homeItem, place: place() },
      current: document
        .querySelector('[aria-current="page"]')
        ?.closest<HTMLElement>("li")?.dataset.homeRow,
    }).toStrictEqual({
      next: second.id,
      undone: { title: first.id, place: "Mail · 1 of 3" },
      picked: { title: third.id, place: "Mail · 3 of 3" },
      current: third.id,
    });
  });

  it("restores a dismissed mail from its toast after another card takes its place", async () => {
    const first = briefReply("1", "Confirm delivery", { priority: 1 });
    const second = briefReply("2", "Send contract");
    const { asked } = await openHome({
      items: [first, second],
      brief: canMake,
    });
    await press(buttonIn(shown(), "Dismiss"));
    const notice = document.querySelector('[data-slot="toast"]:not([inert])');
    expect(notice?.textContent).toContain("Marked as done");
    expect(shown().dataset.homeItem).toBe(second.id);
    await press(buttonIn(notice ?? document, "Undo"));
    expect({
      restored: shown().dataset.homeItem,
      reopened: asked.reopen,
    }).toStrictEqual({
      restored: first.id,
      reopened: [{ itemId: first.id }],
    });
  });

  it("shows a message inline and leaves Outlook behind an explicit link", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      subject: "Shipping date",
      snippet: "Can you deliver on Friday?",
      mailUrl: "https://outlook.office.com/mail/id/item",
    });
    await openHome({ items: [mail], brief: canMake });
    const preview = buttonIn(shown(), "Shipping date");
    await press(preview);
    expect(shown().textContent).toContain("Can you deliver on Friday?");
    expect(shown().querySelector("a")?.textContent).toContain(
      "Open in Outlook"
    );
    await press(preview);
    expect(preview?.getAttribute("aria-expanded")).toBe("false");
  });

  it("moves focus on to the next mail once one is dealt with from the keyboard", async () => {
    const first = briefReply("1", "Confirm the delivery", { priority: 1 });
    const second = briefReply("2", "Send the contract");
    await openHome({ items: [first, second], brief: canMake });
    const done = buttonIn(shown(), "Dismiss");
    act(() => {
      done?.focus();
    });
    await press(done);

    expect({
      shown: shown().dataset.homeItem,
      focused: shown().contains(document.activeElement),
    }).toStrictEqual({ shown: second.id, focused: true });
  });

  it("selects gaps in place and enables Send only after the last replacement", async () => {
    const mail = briefReply("1", "Quote", {
      prepared: preparedReply({
        confidence: "medium",
        reply:
          "Hi Lena,\r\n\r\nFees: [audit fee] and [setup fee]. Start [start date]. See [terms](https://a.test).\n\nBest, Ruben",
        ask: "Fees and start date",
      }),
    });
    const { asked } = await openHome({
      items: [{ ...mail, hasSignature: true }],
      brief: canMake,
    });
    const marks = () =>
      [...shown().querySelectorAll("mark")].map((mark) => mark.textContent);
    const initial = marks();
    await press(buttonIn(shown(), "[audit fee]"));
    const box = shown().querySelector("textarea");
    if (!box) {
      throw new Error("Missing editor");
    }
    const selected = () =>
      box.value.slice(box.selectionStart, box.selectionEnd);
    const replace = async (value: string) => {
      const at = box.selectionStart;
      await write(
        box.value.slice(0, at) + value + box.value.slice(box.selectionEnd)
      );
      box.setSelectionRange(at + value.length, at + value.length);
    };
    const clicked = {
      focused: document.activeElement === box,
      selected: selected(),
    };
    await replace("500");
    expect({ initial, clicked, remaining: marks() }).toStrictEqual({
      initial: ["[audit fee]", "[setup fee]", "[start date]"],
      clicked: { focused: true, selected: "[audit fee]" },
      remaining: ["[setup fee]", "[start date]"],
    });
    const tab = (options: KeyboardEventInit = {}) =>
      box.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Tab",
          ...options,
          bubbles: true,
          cancelable: true,
        })
      );
    const move = (options?: KeyboardEventInit) => ({
      leaves: tab(options),
      selected: selected(),
    });
    expect([
      move(),
      move({ isComposing: true }),
      move(),
      move({ shiftKey: true }),
    ]).toStrictEqual([
      { leaves: false, selected: "[setup fee]" },
      { leaves: true, selected: "[setup fee]" },
      { leaves: false, selected: "[start date]" },
      { leaves: false, selected: "[setup fee]" },
    ]);
    await replace("200");
    const at = box.value.indexOf("start");
    box.setSelectionRange(at, at);
    await press(box);
    expect({
      selected: selected(),
      remaining: marks(),
      held: isOff(buttonIn(shown(), "Send")),
    }).toStrictEqual({
      selected: "[start date]",
      remaining: ["[start date]"],
      held: true,
    });
    await replace("Monday");
    expect({
      remaining: marks(),
      leaves: tab(),
      held: isOff(buttonIn(shown(), "Send")),
    }).toStrictEqual({ remaining: [], leaves: true, held: false });
    await press(buttonIn(shown(), "Signature added"));
    await press(buttonIn(shown(), "Signature removed"));
    await press(buttonIn(shown(), "Send"));
    expect(asked.replies).toMatchObject([
      {
        includeSignature: true,
        body: "Hi Lena,\n\nFees: 500 and 200. Start Monday. See [terms](https://a.test).\n\nBest, Ruben",
      },
    ]);
  });

  it("keeps uploads on the right draft through collapse, editing and removal", async () => {
    const [first, second] = pair();
    const gate = Promise.withResolvers<null>();
    const { asked } = await openHome({
      items: [{ ...first, hasSignature: true }, second],
      brief: canMake,
      beforeUpload: gate.promise,
    });
    const [one, two] = draftRows();
    await press(toggle(one));
    const area = one ?? document;
    await press(buttonIn(area, "Attach files"));
    await pickFiles(area, notes("first.txt"), notes("second.txt"));
    const pending = {
      busy: one?.textContent.includes("Uploading…"),
      held: isOff(buttonIn(area, "Send")),
    };
    await press(toggle(two));
    const other = {
      file: two?.textContent.includes("first.txt"),
      held: isOff(buttonIn(two ?? document, "Send")),
    };
    await release(gate);
    await press(toggle(one));
    const ready = {
      ready: one?.textContent.includes("Ready"),
      held: isOff(buttonIn(area, "Send")),
    };
    expect({ pending, other, ready }).toStrictEqual({
      pending: { busy: true, held: true },
      other: { file: false, held: false },
      ready: { ready: true, held: false },
    });
    await press(buttonIn(area, "Edit"));
    await write("Attached.");
    await press(buttonIn(area, "Preview"));
    await press(buttonIn(area, "Remove first.txt"));
    expect(one?.textContent).not.toContain("first.txt");
    expect(asked.removed).toStrictEqual([
      { itemId: first.id, revision: "one", attachmentId: "file-1" },
    ]);
    await press(buttonIn(area, "Send"));
    await press(buttonIn(two ?? document, "Send"));
    expect(asked.replies[0]).toMatchObject({
      body: "Attached.",
      itemId: first.id,
      includeSignature: true,
      attachmentIds: ["file-2"],
    });
    expect(asked.replies[1]?.attachmentIds).toBeUndefined();
  });

  it("explains the combined limit before upload and holds both sends until retry", async () => {
    const [first] = pair();
    const { asked } = await openHome({
      items: [first],
      brief: canMake,
      sendRefusals: ["home.slot_taken"],
    });
    await press(buttonIn(shown(), "Send"));
    const full = new File(
      [new Uint8Array(attachmentLimits.totalBytes)],
      "full.txt",
      { type: "text/plain" }
    );
    await pickFiles(shown(), full, notes("more.txt"));
    expect(whyHeld()).toContain("2.75 MiB");
    expect(asked.uploads.map((file) => file.name)).toStrictEqual(["full.txt"]);
    expect(isOff(buttonIn(shown(), "Send anyway"))).toBeTruthy();
    await press(buttonIn(shown(), "Remove full.txt"));
    await press(buttonIn(shown(), "Retry uploading more.txt"));
    expect(whyHeld()).toBeUndefined();
    await press(buttonIn(shown(), "Send anyway"));
    expect(asked.replies[1]).toMatchObject({
      attachmentIds: ["file-2"],
      anyway: true,
    });
  });

  it("uploads smaller files picked alongside and after an oversized file", async () => {
    const [first] = pair();
    const { asked } = await openHome({ items: [first], brief: canMake });
    await pickFiles(
      shown(),
      new File([new Uint8Array(attachmentLimits.fileBytes + 1)], "large.pdf"),
      notes("small.txt")
    );
    await pickFiles(shown(), notes("more.md"));
    expect(whyHeld()).toContain("2.75 MiB");
    expect(asked.uploads).toMatchObject([
      { name: "small.txt", type: "text/plain" },
      { name: "more.md", type: "text/markdown" },
    ]);
    expect(isOff(buttonIn(shown(), "Send"))).toBeTruthy();
    await press(buttonIn(shown(), "Remove large.pdf"));
    expect(isOff(buttonIn(shown(), "Send"))).toBeFalsy();
  });

  it("keeps attached files removable in Preview after clearing the reply", async () => {
    const [first] = pair();
    const { asked } = await openHome({ items: [first], brief: canMake });
    await pickFiles(shown(), notes("notes.txt"));
    await press(buttonIn(shown(), "Edit"));
    await write("");
    await press(buttonIn(shown(), "Preview"));
    await press(buttonIn(shown(), "Remove notes.txt"));
    expect(asked.removed).toStrictEqual([
      { itemId: first.id, revision: "one", attachmentId: "file-1" },
    ]);
  });

  it("removes a late upload without adding it back to the draft", async () => {
    const [first] = pair();
    const gate = Promise.withResolvers<null>();
    const { asked } = await openHome({
      items: [first],
      brief: canMake,
      beforeUpload: gate.promise,
    });
    await pickFiles(shown(), notes("cancel.txt"));
    expect(whyHeld()).toContain("finish uploading");
    await press(buttonIn(shown(), "Remove cancel.txt"));
    await release(gate);
    expect(asked.removed).toMatchObject([{ attachmentId: "file-1" }]);
    expect(whyHeld()).toBeUndefined();
    await press(buttonIn(shown(), "Send"));
    expect(asked.replies[0]?.attachmentIds).toBeUndefined();
  });

  it("keeps the signature override on its own draft through collapse and advancement", async () => {
    const [first, second] = pair();
    const { asked } = await openHome({
      items: [first, second].map((item) => ({ ...item, hasSignature: true })),
      brief: canMake,
    });
    const [one, two] = draftRows();
    await press(toggle(one));
    await press(buttonIn(one ?? document, "Signature added"));
    await press(toggle(two));
    expect(
      buttonIn(two ?? document, "Signature added")?.getAttribute("aria-pressed")
    ).toBe("true");
    await press(toggle(one));
    expect(
      buttonIn(one ?? document, "Signature removed")?.getAttribute(
        "aria-pressed"
      )
    ).toBe("false");
    await press(buttonIn(one ?? document, "Send"));
    await press(buttonIn(two ?? document, "Send"));
    expect(asked.replies).toMatchObject([
      {
        itemId: first.id,
        includeSignature: false,
        body: first.prepared?.reply,
      },
      {
        itemId: second.id,
        includeSignature: true,
        body: second.prepared?.reply,
      },
    ]);
  });

  it("holds Send while a gap in brackets is left, and keeps what the person wrote while they look at another mail", async () => {
    const mail = briefReply("1", "Quote the price", {
      priority: 1,
      prepared: preparedReply({
        confidence: "medium",
        reply: "The price is [insert price]. See [our deck](https://a.test).",
        ask: "What does the yearly plan cost?",
      }),
    });
    const other = briefReply("2", "Send the contract", {
      prepared: preparedReply({ revision: "two" }),
    });
    const { asked } = await openHome({ items: [mail, other], brief: canMake });
    const held = {
      off: isOff(buttonIn(shown(), "Send")),
      why: whyHeld(),
      gap: shown().querySelector("mark")?.textContent,
      ask: shown().textContent.includes("What does the yearly plan cost?"),
    };

    await press(buttonIn(shown(), "Edit"));
    await write("The price is €400. See [our deck](https://a.test).");
    await step("Next mail");
    await step("Previous mail");
    const free = {
      off: isOff(buttonIn(shown(), "Send")),
      kept: shown().querySelector("textarea")?.value,
    };
    await press(buttonIn(shown(), "Send"));

    expect({
      held,
      free,
      bodies: asked.replies.map(({ body }) => body),
    }).toStrictEqual({
      held: {
        off: true,
        why: "Fill in all the details in [brackets] before sending your reply.",
        gap: "[insert price]",
        ask: true,
      },
      free: {
        off: false,
        kept: "The price is €400. See [our deck](https://a.test).",
      },
      bodies: ["The price is €400. See [our deck](https://a.test)."],
    });
  });

  it.each(["low", "conflict"] as const)(
    "takes a %s clarification to chat without offering to send",
    async (confidence) => {
      const ask = "How do you want to respond?";
      const mail = briefReply("1", "Answer the complaint", {
        prepared: preparedReply({ confidence, reply: null, ask }),
      });
      const { asked } = await openHome({
        items: [mail],
        brief: canMake,
        models: ["claude"],
      });
      expect(buttonIn(shown(), "Send")).toBeUndefined();
      await press(buttonIn(shown(), "Answer in chat"));
      expect(document.querySelector('[role="textbox"]')?.textContent).toContain(
        ask
      );
      expect(asked.replies).toHaveLength(0);
    }
  );

  it("swaps a decision's reply with the answer picked, and says a polite no as one", async () => {
    const decision = briefReply("1", "Decide on the discount", {
      card: "needs_decision",
      priority: 1,
      prepared: preparedReply({
        revision: "decision",
        reply: null,
        recommendation: "Counteroffer: their stage is still Proposal.",
        options: [
          { label: "Approve", body: "We can do 10%." },
          { label: "Counteroffer", body: "We can do 5%." },
        ],
      }),
    });
    const invite = briefReply("2", "Answer the invitation", {
      prepared: preparedReply({
        revision: "invite",
        reply: "I would love to.",
        decline: "I can't make it this time.",
      }),
    });
    const { asked } = await openHome({
      items: [decision, invite],
      brief: canMake,
    });

    const before = shown().textContent.includes("We can do 10%.");
    await press(buttonIn(shown(), "Counteroffer"));
    const pressed = buttonIn(shown(), "Counteroffer")?.getAttribute(
      "aria-pressed"
    );
    await press(buttonIn(shown(), "Send"));
    await press(buttonIn(shown(), "Decline"));
    await press(buttonIn(shown(), "Send"));

    expect({
      before,
      pressed,
      replies: asked.replies.map(({ body, declines }) => [body, declines]),
    }).toStrictEqual({
      before: true,
      pressed: "true",
      replies: [
        ["We can do 5%.", false],
        ["I can't make it this time.", true],
      ],
    });
  });

  it("keeps an uncertain send blocked when only one draft remains", async () => {
    const first = briefReply("1", "Confirm", {
      priority: 1,
      prepared: preparedReply(),
    });
    const second = briefReply("2", "Reschedule", {
      prepared: preparedReply({ revision: "other" }),
    });
    const { asked } = await openHome({
      items: [second, first],
      brief: canMake,
      sendRefusals: ["home.send_unknown"],
    });
    await press(toggle(draftRows()[0]));
    await press(buttonIn(draftRows()[0] ?? document, "Send"));
    await press(toggle(draftRows()[1]));
    await press(buttonIn(draftRows()[1] ?? document, "Dismiss"));
    expect({
      id: shown().dataset.homeItem,
      blocked: isOff(buttonIn(shown(), "Send")),
      sent: asked.replies.map((r) => r.itemId),
      why: shown().querySelector('[role="alert"]')?.textContent,
    }).toStrictEqual({
      id: first.id,
      blocked: true,
      sent: [first.id],
      why: "Your reply may have been sent. Check your sent mail, and answer from your mailbox if it isn't there.",
    });
  });

  it("offers to send anyway once a time in the reply is taken, and never sends again what may have gone out", async () => {
    const mail = briefReply("1", "Pick a time", { prepared: preparedReply() });
    const { asked } = await openHome({
      items: [mail],
      brief: canMake,
      sendRefusals: ["home.slot_taken", "home.send_unknown"],
    });

    const offered = buttonIn(shown(), "Send anyway") !== undefined;
    await press(buttonIn(shown(), "Send"));
    const taken = shown().querySelector('[role="alert"]')?.textContent;
    await press(buttonIn(shown(), "Send anyway"));

    expect({
      offered,
      taken,
      unknown: shown().querySelector('[role="alert"]')?.textContent,
      off: isOff(buttonIn(shown(), "Send")),
      again: buttonIn(shown(), "Send anyway"),
      anyway: asked.replies.map(({ anyway }) => anyway),
    }).toStrictEqual({
      offered: false,
      taken:
        "A time in your reply is no longer free in your calendar. Change it, or send it anyway.",
      unknown:
        "Your reply may have been sent. Check your sent mail, and answer from your mailbox if it isn't there.",
      off: true,
      again: undefined,
      anyway: [false, true],
    });
  });

  it("offers to send anyway a reply whose times the person changed themselves", async () => {
    const mail = briefReply("1", "Pick a time", { prepared: preparedReply() });
    const { asked } = await openHome({
      items: [mail],
      brief: canMake,
      sendRefusals: ["home.times_changed"],
    });

    await press(buttonIn(shown(), "Send"));
    const why = shown().querySelector('[role="alert"]')?.textContent;
    await press(buttonIn(shown(), "Send anyway"));

    expect({
      why,
      anyway: asked.replies.map(({ anyway }) => anyway),
      said: said(),
    }).toStrictEqual({
      why: "You changed the times in this reply, so they weren't checked in your calendar. Check them yourself, then send it anyway.",
      anyway: [false, true],
      said: "Sent your reply: Pick a time",
    });
  });

  it("shows just the new question when an edited reply becomes a clarification", async () => {
    const mail = briefReply("1", "Pick a time", {
      prepared: preparedReply({ revision: "old" }),
    });
    const ask = "When would you like to meet?";
    await openHome({
      items: [mail],
      brief: canMake,
      models: ["claude"],
      drafts: {
        [mail.id]: preparedReply({
          revision: "new",
          confidence: "low",
          reply: null,
          ask,
        }),
      },
      sendRefusals: ["home.thread_moved"],
    });
    await press(buttonIn(shown(), "Edit"));
    await write("Tuesday works.");
    await press(buttonIn(shown(), "Send"));
    await vi.waitFor(() => {
      expect(shown().textContent).toContain(ask);
    });
    expect(shown().textContent).not.toMatch(
      /Tuesday works|Check it before you send it/u
    );
    expect(shown().querySelector("textarea")).toBeNull();
    await press(buttonIn(shown(), "Answer in chat"));
    const text = document.querySelector('[role="textbox"]')?.textContent;
    expect(text).toContain(ask);
    expect(text).not.toContain("Tuesday works.");
  });

  it("prepares a conversation that went on anew, and says the person's words were for the one before", async () => {
    const mail = briefReply("1", "Pick a time", {
      prepared: preparedReply({ revision: "old" }),
    });
    const { asked } = await openHome({
      items: [mail],
      brief: canMake,
      drafts: { [mail.id]: preparedReply({ revision: "new" }) },
      sendRefusals: ["home.thread_moved"],
    });
    await press(buttonIn(shown(), "Edit"));
    await write("Tuesday works.");
    await press(buttonIn(shown(), "Send"));
    await vi.waitFor(() => {
      expect(shown().textContent).toContain(
        "This conversation changed since you wrote your reply."
      );
    });
    await press(buttonIn(shown(), "Send"));

    expect({
      prepares: asked.prepares,
      replies: asked.replies.map(({ revision, body }) => [revision, body]),
    }).toStrictEqual({
      prepares: [{ itemIds: [mail.id], ahead: false }],
      replies: [
        ["old", "Tuesday works."],
        ["new", "Tuesday works."],
      ],
    });
  });

  it("prepares three as Home opens, then only the one after the mail a person moved on to", async () => {
    const mails = ["1", "2", "3", "4", "5"].map((id) =>
      briefReply(id, `Mail ${id}`, { priority: Number(id) })
    );
    const ids = mails.map(({ id }) => id);
    const { asked } = await openHome({
      items: mails,
      brief: canMake,
      drafts: Object.fromEntries(
        ids.map((id) => [id, preparedReply({ revision: id })])
      ),
    });
    const opened = [...asked.prepares];
    await press(toggle(draftRows()[1]));
    expect(draftRows()).toHaveLength(4);

    expect({ opened, after: asked.prepares.slice(1) }).toStrictEqual({
      opened: [{ itemIds: ids.slice(0, 3), ahead: true }],
      after: [{ itemIds: ids.slice(3, 4), ahead: true }],
    });
  });

  it("tries a mail once on its own when it got nothing beside others, then leaves it to the person", async () => {
    const first = briefReply("1", "First", { priority: 1 });
    const second = briefReply("2", "Second");
    const { asked } = await openHome({
      items: [first, second],
      brief: canMake,
      unmade: { [first.id]: ["retryable"] },
      drafts: { [first.id]: preparedReply() },
    });
    const ready = isOff(buttonIn(shown(), "Send"));
    await step("Next mail");

    expect({
      ready,
      offered: buttonIn(shown(), "Prepare reply") !== undefined,
      prepares: asked.prepares,
    }).toStrictEqual({
      ready: false,
      offered: true,
      prepares: [
        { itemIds: [first.id, second.id], ahead: true },
        { itemIds: [first.id], ahead: true },
        { itemIds: [second.id], ahead: true },
      ],
    });
  });

  it("looks again at a mail another run prepares, until its reply is there", async () => {
    const mails = ["1", "2", "3", "4"].map((id) =>
      briefReply(id, `Mail ${id}`, {
        priority: Number(id),
        prepared: id === "4" ? null : preparedReply({ revision: id }),
      })
    );
    const last = mails[3]?.id ?? "";
    const { asked } = await openHome({
      items: mails,
      brief: canMake,
      unmade: { [last]: ["preparing"] },
      drafts: { [last]: preparedReply({ revision: "4" }) },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await step("Next mail");
    const waiting = {
      busy: shown().textContent.includes("Preparing your reply…"),
      asked: asked.prepares.length,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    const ready = draftRows().length;

    expect({ waiting, ready, prepares: asked.prepares }).toStrictEqual({
      waiting: { busy: true, asked: 1 },
      ready: 4,
      prepares: [
        { itemIds: [last], ahead: true },
        { itemIds: [last], ahead: true },
      ],
    });
  });

  it("asks again for a mail the person asked for as their own ask, and for nothing once they left Home", async () => {
    const mail = briefReply("1", "First");
    const { asked } = await openHome({
      items: [mail],
      brief: canMake,
      paused: true,
      unmade: { [mail.id]: ["preparing", "preparing", "preparing"] },
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await press(buttonIn(shown(), "Prepare reply"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    const here = [...asked.prepares];
    // The third ask is under way as Home closes; its answer comes after.
    act(() => {
      vi.advanceTimersByTime(3000);
    });
    closeHome();
    await vi.advanceTimersByTimeAsync(10_000);

    expect({
      here,
      after: asked.prepares.length,
      timers: vi.getTimerCount(),
    }).toStrictEqual({
      here: [
        { itemIds: [mail.id], ahead: true },
        { itemIds: [mail.id], ahead: false },
        { itemIds: [mail.id], ahead: false },
      ],
      after: 4,
      timers: 0,
    });
  });

  it("prepares nothing ahead once the day's share is spent, but the mail a person asks for", async () => {
    const first = briefReply("1", "First", { priority: 1 });
    const second = briefReply("2", "Second");
    const { asked } = await openHome({
      items: [first, second],
      brief: canMake,
      paused: true,
      drafts: { [first.id]: preparedReply() },
    });
    const unprepared = buttonIn(shown(), "Send");
    await press(buttonIn(shown(), "Prepare reply"));

    expect({
      unprepared,
      ready: isOff(buttonIn(shown(), "Send")),
      prepares: asked.prepares,
    }).toStrictEqual({
      unprepared: undefined,
      ready: false,
      prepares: [
        { itemIds: [first.id, second.id], ahead: true },
        { itemIds: [first.id], ahead: false },
      ],
    });
  });

  it("does a follow-up only once pressed, showing exactly what it sends", async () => {
    const mail = briefReply("1", "Confirm the deal", {
      card: "needs_action",
      prepared: preparedReply({
        reply: null,
        followUps: [
          {
            skill: "home-attio",
            tool: "update-record",
            label: "Move to Won",
            summary: "Set the deal's stage to Won.",
            input: '{"record_id":"deal-7","stage":"Won"}',
            connectionId: connectionIdSchema.parse("connection-crm"),
            app: "Attio",
            done: false,
          },
        ],
      }),
    });
    const { asked } = await openHome({
      items: [mail],
      brief: canMake,
      models: ["claude"],
    });
    expect(buttonIn(shown(), "Answer in chat")).toBeUndefined();
    expect(buttonIn(shown(), "Send")).toBeUndefined();
    const before = [...asked.followUps];
    // All of it, IDs too, with nothing pressed first.
    const exact = shown().querySelector("pre")?.textContent;
    const where = document.querySelector(
      `[id="${buttonIn(shown(), "Move to Won")?.getAttribute("aria-describedby") ?? ""}"]`
    )?.textContent;
    await press(buttonIn(shown(), "Move to Won"));

    expect({
      before,
      exact,
      where,
      followUps: asked.followUps,
      done: isOff(buttonIn(shown(), "Done")),
      still: place(),
    }).toStrictEqual({
      before: [],
      exact: '{\n  "record_id": "deal-7",\n  "stage": "Won"\n}',
      where: "On Attio (update-record)",
      followUps: [{ itemId: mail.id, revision: "draft-1", index: 0 }],
      done: true,
      still: undefined,
    });
  });

  it("copies a draft when the thread cannot be sent from Home", async () => {
    const copied = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const item = briefReply("1", "Reply elsewhere", {
      sending: "none",
      prepared: preparedReply({ reply: "Use the mailbox." }),
    });
    await openHome({ items: [item], brief: canMake });
    await press(buttonIn(shown(), "Copy"));
    expect(copied).toHaveBeenCalledWith("Use the mailbox.");
    expect(whyHeld()).toBe(
      "This mail can't be answered from Home. Answer it in your mailbox."
    );
  });

  it("summarizes additional recipients and announces urgency once on the collapsed row", async () => {
    const [first, second] = pair();
    const prepared = preparedReply({
      recipients: {
        to: ["a@client.test", "b@client.test"],
        cc: ["c@client.test"],
        bcc: ["d@client.test"],
      },
    });
    await openHome({ items: [{ ...first, prepared }, second], brief: canMake });
    const [row] = draftRows();
    expect(toggle(row)?.textContent).toContain(
      "a@client.test and b@client.test +2"
    );
    expect(toggle(row)?.textContent).toContain("Urgent");
    expect(
      row?.querySelector('[data-slot="badge"]')?.getAttribute("aria-hidden")
    ).toBe("true");
  });

  it("says why a reply can't go out from Home, and to whom it would", async () => {
    const off = briefReply("1", "First", {
      priority: 1,
      sending: "off",
      prepared: preparedReply({
        recipients: {
          to: ["lena@client.test"],
          cc: ["sam@client.test"],
          bcc: [],
        },
      }),
    });
    const unread = briefReply("2", "Second", {
      prepared: preparedReply({ recipients: null }),
    });
    await openHome({ items: [off, unread], brief: canMake });
    const first = {
      off: isOff(buttonIn(shown(), "Send")),
      why: whyHeld(),
      people: [...shown().querySelectorAll("dd bdi")].map(
        (node) => node.textContent
      ),
    };
    await step("Next mail");

    expect({ first, second: whyHeld() }).toStrictEqual({
      first: {
        off: true,
        why: "Your company hasn't turned on sending mail from Grasp.",
        people: ["lena@client.test", "sam@client.test"],
      },
      second:
        "This mail can't be answered from Home. Answer it in your mailbox.",
    });
  });

  it("asks in the chat about the reply as it stands", async () => {
    const mail = briefReply("1", "Send the contract", {
      prepared: preparedReply({ reply: "Attached." }),
    });
    await openHome({ items: [mail], brief: canMake, models: ["claude"] });
    await press(buttonIn(shown(), "Adjust in chat"));

    const box = document.querySelector('[role="textbox"]')?.textContent ?? "";
    expect(
      [
        "Help me adjust my reply to Lena de Vries about “Renewal contract”.",
        "Attached.",
      ].every((part) => box.includes(part))
    ).toBeTruthy();
  });
});
