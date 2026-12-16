// @vitest-environment happy-dom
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
  const { open } = stack();
  const [card] = open;
  if (card === undefined || open.length > 1) {
    throw new Error(`${open.length} open mail cards`);
  }
  return card;
};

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

const canMake = { canMake: true };

describe("Home's mail", () => {
  afterEach(() => {
    vi.useRealTimers();
    closeHome();
    localStorage.clear();
  });

  it("uses the same title typography for linked mail and calendar meetings", async () => {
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
    const mail = titles.find(
      (node) =>
        node.textContent === "Confirm delivery" && node.closest("a") !== null
    );
    expect(mail?.closest("a")?.target).toBe("_blank");
    expect(mail?.className).toBe(meeting?.className);
  });

  it("shows one mail at a time, the most pressing first, and the next once one is sent, done or put off", async () => {
    const urgent = briefReply("1", "Confirm the delivery", {
      priority: 1,
      sentAt: "2026-11-16T08:00:00.000Z",
      prepared: preparedReply({ revision: "one", reply: "Confirmed." }),
    });
    const second = briefReply("2", "Send the contract", {
      priority: 2,
      prepared: preparedReply({ revision: "two" }),
    });
    const third = briefReply("3", "Pick a date", {
      priority: 3,
      prepared: preparedReply({ revision: "three" }),
    });
    const { asked } = await openHome({
      items: [appMessage("note", "Invoices overdue"), third, second, urgent],
      brief: canMake,
    });
    const first = { title: shown().dataset.homeItem, place: place() };

    await press(buttonIn(shown(), "Send"));
    const afterSend = {
      title: shown().dataset.homeItem,
      place: place(),
      left: stack().left.map(({ dataset }) => dataset.homeItem),
      said: said(),
      counts: counts(),
    };
    await press(buttonIn(shown(), "Dismiss"));

    expect({
      first,
      afterSend,
      last: { title: shown().dataset.homeItem, place: place() },
      replies: asked.replies,
      dismissed: asked.dismiss,
      prepares: asked.prepares,
    }).toStrictEqual({
      first: { title: urgent.id, place: "Mail · 1 of 3" },
      afterSend: {
        title: second.id,
        place: "Mail · 1 of 2",
        left: [urgent.id],
        said: "Sent your reply: Confirm the delivery",
        counts: { home: 3, sidebar: 3 },
      },
      last: { title: third.id, place: "Mail" },
      replies: [
        {
          itemId: urgent.id,
          revision: "one",
          body: "Confirmed.",
          declines: false,
          anyway: false,
        },
      ],
      dismissed: [{ itemId: second.id, kind: "brief" }],
      prepares: [],
    });
  });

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
      focused: bar()?.contains(document.activeElement),
    }).toStrictEqual({ shown: second.id, focused: true });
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
        why: "Fill in the part in [brackets] first, then send your reply.",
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
    await step("Next mail");
    await step("Next mail");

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
    await step("Next mail");
    await step("Next mail");
    const waiting = {
      busy: shown().textContent.includes("Preparing your reply…"),
      asked: asked.prepares.length,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    const ready = isOff(buttonIn(shown(), "Send"));

    expect({ waiting, ready, prepares: asked.prepares }).toStrictEqual({
      waiting: { busy: true, asked: 1 },
      ready: false,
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
      still: "Mail",
    });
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
      people: ["To lena@client.test", "Cc sam@client.test"].every((line) =>
        shown().textContent.includes(line)
      ),
    };
    await step("Next mail");

    expect({ first, second: whyHeld() }).toStrictEqual({
      first: {
        off: true,
        why: "Your company hasn't turned on sending mail from Grasp.",
        people: true,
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
