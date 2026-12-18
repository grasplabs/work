// @vitest-environment happy-dom
import { attachmentLimits } from "@grasp-os/shared/connector-attachments";
import type { HomeApi } from "@grasp-os/shared/home-preferences";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { modelErrors } from "@grasp-os/shared/models";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreDroppedError } from "../core-dropped-error.ts";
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
  rareAction,
  said,
} from "./home-harness.tsx";
import { sendGraceMs } from "./home-send-grace.ts";

// Home's mail, against core faked at its RPC session: one mail shown at a
// time or several drafts in one tray, the most pressing first, the next the
// moment one is sent, done or put off, and what the person wrote kept with
// its mail; Send, which holds a reply for a moment in which Undo takes it
// back, then sends exactly what the card shows, to the people it shows,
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

/** The mail or the bundle shown. */
const shown = (): HTMLElement => {
  const bundle = document
    .querySelector("[data-home-draft]")
    ?.closest<HTMLElement>("[data-home-item]");
  if (bundle?.dataset.homeCardStage === "open") {
    return bundle;
  }
  const open = stack().open.filter(({ dataset }) => "homeMail" in dataset);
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
  [...document.querySelectorAll('[data-slot="home-row-title"]')].map((title) =>
    title.textContent.trim()
  );
const pickRow = async (id: string) => {
  await press(
    document.querySelector<HTMLElement>(`[data-home-row="${id}"] a`) ??
      undefined
  );
};
/** A bundle's drafts, those that left as a line of it too. */
const draftRows = () => [
  ...shown().querySelectorAll<HTMLElement>("[data-home-draft]"),
];
const toggle = (row: HTMLElement | undefined) =>
  row?.querySelector<HTMLButtonElement>("h3 button[aria-expanded]") ??
  undefined;
const unfolded = () =>
  draftRows().map((row) => toggle(row)?.getAttribute("aria-expanded"));
/** How a bundle says it stands. */
const progress = () =>
  document
    .querySelector("[data-home-draft]")
    ?.closest("article")
    ?.querySelector("h2")?.textContent;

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
  const box = [...shown().querySelectorAll("textarea")].find(
    (each) => each.closest("[inert]") === null
  );
  if (box === undefined) {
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

/** Presses `name`, and lets the moment go by in which Undo takes the reply back. */
const send = async (within: ParentNode, name = "Send") => {
  if (!vi.isFakeTimers()) {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  }
  await press(buttonIn(within, name));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(sendGraceMs);
  });
};

/** The people on a line of the envelope in `within`. */
const line = (within: ParentNode, name: string) =>
  within.querySelector<HTMLFieldSetElement>(`fieldset[aria-label="${name}"]`);
const people = (within: ParentNode, name: string) =>
  [
    ...(line(within, name)?.querySelectorAll(
      "span[title], button[aria-label^='Edit']"
    ) ?? []),
  ].map((each) => each.textContent);

/** Types `text` in a line of the envelope, then what `key` does there. */
const type = async (
  within: ParentNode,
  name: string,
  text: string,
  key = "Enter"
) => {
  const field = line(within, name)?.querySelector("input");
  if (field === undefined || field === null) {
    throw new Error(`No ${name} line`);
  }
  await act(async () => {
    field.focus();
    if (text !== "") {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(field, text);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
    await Promise.resolve();
  });
};

const menuItem = async (name: string) => {
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => item.textContent.trim() === name
    )
  );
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

const moveDeal = {
  skill: "home-attio",
  tool: "update-record",
  label: "Move to Won",
  summary: "Set the deal's stage to Won.",
  input: '{"record_id":"deal-7","stage":"Won"}',
  connectionId: connectionIdSchema.parse("connection-crm"),
  app: "Attio",
  done: false,
};
const originalReply = "Please confirm the delivery today.";
const rewriteMail = briefReply("1", "Confirm delivery", {
  prepared: preparedReply({ reply: originalReply, decline: "No thanks." }),
});
const strip = () =>
  shown().querySelector('[data-rewriting] [role="toolbar"]') ?? shown();
const replyText = () => shown().querySelector("textarea")?.value;
const stripButtons = () =>
  [...strip().querySelectorAll("button")].map(
    (button) => button.getAttribute("aria-label") ?? button.textContent.trim()
  );
const ways = ["Shorter", "Warmer", "More direct", "Formal", "Other"];
const keyIn = async (key: string, extra: KeyboardEventInit = {}) => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, ...extra })
    );
    await Promise.resolve();
  });
};
const instruction = async (words: string) => {
  await press(buttonIn(strip(), "Other"));
  await act(async () => {
    const field = strip().querySelector("input");
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, words);
    field?.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

describe("Home's mail", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    closeHome();
    localStorage.clear();
  });

  it.each([
    ["Shorter", "shorter"],
    ["Warmer", "warmer"],
    ["More direct", "direct"],
    ["Formal", "formal"],
  ])(
    "applies %s to the whole reply as one undoable edit",
    async (label, tone) => {
      const rewriteDraft = vi.fn<HomeApi["rewriteDraft"]>(
        async () => await Promise.resolve({ replacement: "Confirm today." })
      );
      await openHome({ items: [rewriteMail], brief: canMake, rewriteDraft });
      await press(buttonIn(strip(), "Rewrite"));
      expect(stripButtons()).toStrictEqual([...ways, "Close rewrite"]);
      await press(buttonIn(strip(), label));
      expect(rewriteDraft).toHaveBeenCalledWith({
        itemId: rewriteMail.id,
        revision: "draft-1",
        body: originalReply,
        selection: null,
        instruction: { tone },
      });
      expect(replyText()).toBe("Confirm today.");
      await keyIn("z", { metaKey: true });
      expect(replyText()).toBe(originalReply);
      await keyIn("z", { ctrlKey: true, shiftKey: true });
      expect(replyText()).toBe("Confirm today.");
    }
  );

  it("keeps a partial selection lit as whole words through Other and restores it on Undo", async () => {
    const rewriteDraft = vi.fn<HomeApi["rewriteDraft"]>(
      async () => await Promise.resolve({ replacement: "verify" })
    );
    await openHome({ items: [rewriteMail], brief: canMake, rewriteDraft });
    const box = shown().querySelector("textarea");
    await act(async () => {
      box?.focus();
      box?.setSelectionRange(9, 12);
      document.dispatchEvent(new Event("selectionchange"));
      await Promise.resolve();
    });
    await instruction("Use verify");
    expect([
      box?.selectionStart,
      box?.selectionEnd,
      shown().querySelector("[data-rewriting] p span")?.textContent,
    ]).toStrictEqual([7, 14, "confirm"]);

    await press(buttonIn(strip(), "Rewrite"));
    expect(rewriteDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        selection: { start: 7, end: 14 },
        instruction: { tone: "other", text: "Use verify" },
      })
    );
    expect(stripButtons()).toStrictEqual([
      ...ways,
      "Undo rewrite",
      "Close rewrite",
    ]);
    expect(replyText()).toBe("Please verify the delivery today.");
    await press(buttonIn(strip(), "Undo rewrite"));
    expect(replyText()).toBe(originalReply);
  });

  it("keeps gaps marked inside and outside the rewritten words", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      prepared: preparedReply({
        reply: "Hi [name], please confirm [start date].",
      }),
    });
    await openHome({
      items: [mail],
      brief: canMake,
      rewriteDraft: async () =>
        await Promise.resolve({ replacement: "Hello [name]" }),
    });
    const box = shown().querySelector("textarea");
    act(() => {
      box?.focus();
      box?.setSelectionRange(0, 9);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await press(buttonIn(strip(), "Warmer"));
    const marks = () =>
      [...shown().querySelectorAll("mark")].map((mark) => mark.textContent);
    expect(replyText()).toBe("Hello [name], please confirm [start date].");
    expect(marks()).toStrictEqual(["[name]", "[start date]"]);
    await press(buttonIn(strip(), "Close rewrite"));
    expect(shown().querySelector("[data-rewriting] p span")?.textContent).toBe(
      "Hello [name]"
    );
    expect(marks()).toStrictEqual(["[name]", "[start date]"]);
  });

  it.each(["refresh", "follow-up"])(
    "keeps focus and selection through a %s and discards the pending answer",
    async (action) => {
      const followUp = Promise.withResolvers<null>();
      const mail = {
        ...rewriteMail,
        prepared: preparedReply({
          reply: originalReply,
          followUps: [moveDeal],
        }),
      };
      const gate = Promise.withResolvers<null>();
      const rewriteDraft = vi.fn<HomeApi["rewriteDraft"]>(async () => {
        await gate.promise;
        return { replacement: "Late" };
      });
      const { change } = await openHome({
        items: [mail],
        beforeFollowUp: followUp.promise,
        brief: canMake,
        rewriteDraft,
      });
      const box = shown().querySelector("textarea");
      act(() => {
        box?.focus();
        box?.setSelectionRange(7, 14);
        document.dispatchEvent(new Event("selectionchange"));
      });
      await press(buttonIn(strip(), "Formal"));
      expect(rewriteDraft).toHaveBeenCalledOnce();
      await (action === "refresh"
        ? change([
            {
              ...mail,
              prepared: preparedReply({
                revision: "new",
                reply: originalReply,
              }),
            },
          ])
        : press(buttonIn(shown(), "Move to Won")));
      expect(box?.readOnly).toBe(action === "follow-up");
      await release(followUp);
      expect({
        same: shown().querySelector("textarea") === box,
        focused: document.activeElement === box,
        selection: [box?.selectionStart, box?.selectionEnd],
      }).toStrictEqual({ same: true, focused: true, selection: [7, 14] });
      expect(stripButtons()).toContain("Rewrite");
      await release(gate);
      expect(replyText()).toBe(originalReply);
    }
  );

  it("explains a dropped rewrite connection and leaves the words available to retry", async () => {
    await openHome({
      items: [rewriteMail],
      brief: canMake,
      rewriteDraft: async () =>
        await Promise.reject(new CoreDroppedError("offline")),
    });
    await press(buttonIn(strip(), "Rewrite"));
    await press(buttonIn(strip(), "Shorter"));
    expect([
      replyText(),
      strip().querySelector("output")?.textContent,
    ]).toStrictEqual([
      originalReply,
      "Grasp can't be reached right now. Try again in a moment.",
    ]);
  });

  it("keeps the custom instruction on failure and backs out one step per Escape", async () => {
    await openHome({
      items: [rewriteMail],
      brief: canMake,
      rewriteDraft: async () =>
        await Promise.reject(
          homePreferencesErrors.create("home.rewrite_failed")
        ),
    });
    await press(buttonIn(strip(), "Rewrite"));
    await instruction("Make it lively");
    expect([
      stripButtons(),
      document.activeElement === strip().querySelector("input"),
    ]).toStrictEqual([["Rewrite", "Back to the options"], true]);
    await press(buttonIn(strip(), "Rewrite"));
    expect([
      replyText(),
      strip().querySelector("input")?.value,
      strip().querySelector("output")?.textContent,
    ]).toStrictEqual([
      originalReply,
      "Make it lively",
      "Grasp couldn’t rewrite this text safely. Try a different instruction.",
    ]);
    await keyIn("Escape", { isComposing: true });
    expect(stripButtons()).toStrictEqual(["Rewrite", "Back to the options"]);
    await keyIn("Escape");
    expect(stripButtons()).toStrictEqual([...ways, "Close rewrite"]);
    await keyIn("Escape");
    expect(stripButtons()).toContain("Rewrite");
  });

  it.each([
    [
      "model.grasp_limit_reached",
      "This month's AI allowance is used up. It resets next month.",
    ],
    [
      "model.provider_unavailable",
      "The AI model isn't responding. Try again in a moment.",
    ],
  ] as const)(
    "explains %s under the presets and keeps the reply",
    async (code, message) => {
      await openHome({
        items: [rewriteMail],
        brief: canMake,
        rewriteDraft: async () =>
          await Promise.reject(modelErrors.create(code)),
      });
      await press(buttonIn(strip(), "Rewrite"));
      await press(buttonIn(strip(), "Formal"));
      expect([
        replyText(),
        strip().querySelector("output")?.textContent,
      ]).toStrictEqual([originalReply, message]);
    }
  );

  it("ignores a second press and a late rewrite after typing", async () => {
    const gate = Promise.withResolvers<null>();
    const rewriteDraft = vi.fn<HomeApi["rewriteDraft"]>(async () => {
      await gate.promise;
      return { replacement: "too late" };
    });
    await openHome({ items: [rewriteMail], brief: canMake, rewriteDraft });
    await press(buttonIn(strip(), "Rewrite"));
    await press(buttonIn(strip(), "Formal"));
    await press(buttonIn(strip(), "Warmer"));
    await write("My own reply");
    await release(gate);
    expect(rewriteDraft).toHaveBeenCalledOnce();
    expect(replyText()).toBe("My own reply");
  });

  it("keeps history with the answer and drops requests that outlive it or its revision", async () => {
    const gate = Promise.withResolvers<null>();
    const rewriteDraft = vi
      .fn<HomeApi["rewriteDraft"]>()
      .mockResolvedValueOnce({ replacement: "Confirmed." })
      .mockImplementation(async () => {
        await gate.promise;
        return { replacement: "Late." };
      });
    const { change } = await openHome({
      items: [rewriteMail],
      brief: canMake,
      rewriteDraft,
    });
    await press(buttonIn(strip(), "Rewrite"));
    await press(buttonIn(strip(), "Shorter"));
    await press(buttonIn(strip(), "Warmer"));
    await press(buttonIn(shown(), "Decline"));
    expect(replyText()).toBe("No thanks.");
    await press(buttonIn(shown(), "Reply"));
    expect(replyText()).toBe("Confirmed.");
    await press(buttonIn(strip(), "Undo rewrite"));
    expect(replyText()).toBe(originalReply);
    await press(buttonIn(strip(), "Rewrite"));
    await press(buttonIn(strip(), "Formal"));
    await change([
      { ...rewriteMail, prepared: preparedReply({ revision: "new" }) },
    ]);
    await release(gate);
    expect(replyText()).toBe(originalReply);
    expect(stripButtons()).not.toContain("Undo rewrite");
  });

  it("bundles the drafts, the urgent one first and open, with who it goes out from and to", async () => {
    await delivery();
    const [first] = draftRows();
    expect({
      rail: rail(),
      counts: counts(),
      progress: progress(),
      rows: draftRows().map((row) => row.getAttribute("aria-label")),
      unfolded: unfolded(),
      urgent: draftRows().map((row) =>
        toggle(row)?.textContent.includes("Urgent")
      ),
      from: first?.querySelector('span[title="anna@acme.test"]')?.textContent,
      to: people(first ?? document, "To"),
    }).toStrictEqual({
      rail: ["Created 3 drafts for you", "Invoices overdue"],
      counts: { home: 4, sidebar: 4 },
      progress: "3 drafts ready",
      rows: ["Confirm the delivery", "Send the contract", "Pick a date"],
      unfolded: ["true", "false", "false"],
      urgent: [true, false, false],
      from: "anna@acme.test",
      to: ["lena@client.test"],
    });
  });

  it("sends only the edited reply and advances through each draft to the next Home item", async () => {
    const { asked, urgent, second, third } = await delivery();
    await write("Confirmed for Friday.");
    await press(toggle(draftRows()[1]));
    await press(toggle(draftRows()[0]));
    await press(toggle(draftRows()[0]));
    const [first] = draftRows();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await press(toggle(draftRows()[1]));
    await keyboard(buttonIn(first ?? document, "Send"));
    const sending = {
      asked: asked.replies.length,
      counts: counts(),
      progress: progress(),
      line: first?.textContent.includes("Sending to Lena de Vries"),
      focused: document.activeElement === toggle(draftRows()[1]),
      unfolded: unfolded(),
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(sendGraceMs);
    });
    expect({
      sending,
      rail: rail(),
      progress: progress(),
      line: first?.textContent.includes("Sent to Lena de Vries"),
      undo: buttonIn(first ?? document, "Undo: Delivery date"),
      said: said(),
      counts: counts(),
    }).toStrictEqual({
      sending: {
        asked: 0,
        counts: { home: 4, sidebar: 4 },
        progress: "1 sending · 2 remaining",
        line: true,
        focused: true,
        unfolded: [undefined, "true", "false"],
      },
      rail: ["Created 3 drafts for you", "Invoices overdue"],
      progress: "1 of 3 sent",
      line: true,
      undo: undefined,
      said: "Sent your reply: Confirm the delivery",
      counts: { home: 3, sidebar: 3 },
    });
    await press(buttonIn(draftRows()[1] ?? document, "Dismiss"));
    expect({
      progress: progress(),
      unfolded: unfolded(),
      counts: counts(),
    }).toStrictEqual({
      progress: "1 sent · 1 dismissed · 1 remaining",
      unfolded: [undefined, undefined, "true"],
      counts: { home: 2, sidebar: 2 },
    });
    await keyboard(buttonIn(draftRows()[2] ?? document, "Mark done"));
    expect({
      progress: progress(),
      counts: counts(),
      focused: document.activeElement?.textContent,
      dismiss: asked.dismiss,
    }).toStrictEqual({
      progress: "1 sent · 1 marked done · 1 dismissed",
      counts: { home: 1, sidebar: 1 },
      focused: "1 sent · 1 marked done · 1 dismissed",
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

  it("takes a reply back with Undo before it goes out, as it was written and open again", async () => {
    const { asked } = await delivery();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await write("Confirmed for Friday.");
    const [first] = draftRows();
    await keyboard(buttonIn(first ?? document, "Send"));
    await keyboard(buttonIn(first ?? document, "Undo: Delivery date"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(sendGraceMs * 2);
    });
    expect({
      replies: asked.replies,
      progress: progress(),
      unfolded: unfolded(),
      focused: document.activeElement === toggle(draftRows()[0]),
      body: first?.querySelector("textarea")?.value,
      said: said(),
    }).toStrictEqual({
      replies: [],
      progress: "3 drafts ready",
      unfolded: ["true", "false", "false"],
      focused: true,
      body: "Confirmed for Friday.",
      said: "Back on Home: Confirm the delivery",
    });
  });

  it("sends a reply still held at once as the person goes elsewhere in Grasp, and never twice", async () => {
    const [first] = pair();
    const { asked, leave } = await openHome({ items: [first], brief: canMake });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await press(buttonIn(shown(), "Send"));
    const held = asked.replies.length;
    await leave();
    const left = asked.replies.map(({ itemId }) => itemId);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(sendGraceMs * 2);
    });
    expect({ held, left, after: asked.replies.length }).toStrictEqual({
      held: 0,
      left: [first.id],
      after: 1,
    });
  });

  it("gives the greeting and the sidebar one count while a reply is held, sent or taken back", async () => {
    const { asked } = await delivery();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const [first] = draftRows();
    await press(buttonIn(first ?? document, "Send"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(sendGraceMs - 1);
    });
    const held = counts();
    await press(buttonIn(first ?? document, "Undo: Delivery date"));
    const back = counts();
    await send(first ?? document);
    expect({
      held,
      back,
      sent: counts(),
      replies: asked.replies.length,
    }).toStrictEqual({
      held: { home: 4, sidebar: 4 },
      back: { home: 4, sidebar: 4 },
      sent: { home: 3, sidebar: 3 },
      replies: 1,
    });
  });

  it("keeps a reply refused after the person left Home as they wrote it, to the people they chose, a press away", async () => {
    const [first] = pair();
    const gate = Promise.withResolvers<null>();
    const { asked, leave } = await openHome({
      items: [first],
      brief: canMake,
      beforeSend: gate.promise,
      sendRefusals: ["home.slot_taken"],
    });
    await write("Friday, then.");
    await press(buttonIn(shown(), "+ Cc"));
    await type(shown(), "Cc", "sam@client.test");
    await press(buttonIn(shown(), "Send"));
    await leave();
    await release(gate);
    const notice = document.querySelector('[data-slot="toast"]:not([inert])');
    const told = notice?.textContent.includes("no longer free");
    await press(buttonIn(notice ?? document, "Open it"));
    await vi.waitFor(() => {
      expect(shown().dataset.homeItem).toBe(first.id);
    });
    const back = {
      body: shown().querySelector("textarea")?.value,
      cc: people(shown(), "Cc"),
      why: shown().querySelector('[role="alert"]')?.textContent,
    };
    await send(shown(), "Send anyway");
    expect({ told, back, sent: asked.replies }).toMatchObject({
      told: true,
      back: {
        body: "Friday, then.",
        cc: ["sam@client.test"],
        why: "A time in your reply is no longer free in your calendar. Change it, or send it anyway.",
      },
      sent: [false, true].map((anyway) => ({
        body: "Friday, then.",
        recipients: {
          to: ["lena@client.test"],
          cc: ["sam@client.test"],
          bcc: [],
        },
        anyway,
      })),
    });
  });

  it("shows the recovery toast and navigates back when a leaving send fails before navigation settles", async () => {
    const [first] = pair();
    const { leave } = await openHome({
      items: [first],
      brief: canMake,
      sendRefusals: ["home.slot_taken"],
    });
    await write("Leaving fast.");
    await press(buttonIn(shown(), "Send"));
    await leave();
    await vi.waitFor(() => {
      expect(
        document
          .querySelector('[data-slot="toast"]:not([inert])')
          ?.textContent.includes("no longer free")
      ).toBeTruthy();
    });
    const notice = document.querySelector('[data-slot="toast"]:not([inert])');
    await press(buttonIn(notice ?? document, "Open it"));
    await vi.waitFor(() => {
      expect(shown().dataset.homeItem).toBe(first.id);
    });
    expect({
      body: shown().querySelector("textarea")?.value,
      why: shown().querySelector('[role="alert"]')?.textContent,
    }).toStrictEqual({
      body: "Leaving fast.",
      why: "A time in your reply is no longer free in your calendar. Change it, or send it anyway.",
    });
  });

  it("sends what is held once when a failed read takes Home's place, still on its way as Home comes back, and keeps what was written on another mail", async () => {
    const [first, second] = pair();
    const gate = Promise.withResolvers<null>();
    const { asked, fail, mend, readAgain } = await openHome({
      items: [first, second],
      brief: canMake,
      beforeSend: gate.promise,
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await press(buttonIn(draftRows()[0] ?? document, "Send"));
    await write("Not sent yet.");
    const held = asked.replies.length;
    fail("waiting");
    await readAgain();
    const gone = {
      cards: document.querySelectorAll("[data-home-item]").length,
      sent: asked.replies.map(({ itemId }) => itemId),
    };
    mend("waiting");
    await readAgain();
    const [onItsWay] = stack().left;
    const back = {
      line: onItsWay?.textContent.includes("Sending to Lena de Vries"),
      undo: buttonIn(onItsWay ?? document, "Undo"),
      other: shown().querySelector("textarea")?.value,
    };
    await release(gate);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(sendGraceMs * 2);
    });
    expect({
      held,
      gone,
      back,
      said: said(),
      sent: asked.replies.length,
      counts: counts(),
    }).toStrictEqual({
      held: 0,
      gone: { cards: 0, sent: [first.id] },
      back: { line: true, undo: undefined, other: "Not sent yet." },
      said: "Sent your reply: First",
      sent: 1,
      counts: { home: 1, sidebar: 1 },
    });
  });

  it("brings a snoozed draft back where it was with its edits on Undo", async () => {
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
    const before = rail();
    await write("I'll be there.");
    const [row] = draftRows();
    await press(buttonIn(row ?? document, "Snooze"));
    await menuItem("In an hour");
    const snoozed = {
      progress: progress(),
      line: row?.textContent.includes("Back "),
      unfolded: unfolded(),
    };
    await press(buttonIn(row ?? document, "Undo: Renewal contract"));
    expect({
      before,
      snoozed,
      progress: progress(),
      unfolded: unfolded(),
      reopened: asked.reopen,
      body: draftRows()[0]?.querySelector("textarea")?.value,
    }).toStrictEqual({
      before: ["Created 2 drafts for you", "Standup"],
      snoozed: {
        progress: "1 snoozed · 1 remaining",
        line: true,
        unfolded: [undefined, "true"],
      },
      progress: "2 drafts ready",
      unfolded: ["true", "false"],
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
      "Created 2 drafts for you",
      "Quote",
      "Choose",
    ]);
    expect(buttonIn(shown(), "Answer in chat")?.textContent).toBe(
      "Answer in chat"
    );
    await pickRow(ready.id);
    expect(draftRows()).toHaveLength(2);
    await pickRow(gap.id);
    expect(shown().querySelector("mark")?.textContent).toBe("[price]");
    await pickRow(decision.id);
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
    const row = draftRows()[0] ?? document;
    expect(isOff(buttonIn(row, "Send"))).toBeTruthy();
    expect(whyHeld()).toBe(
      "Your company hasn't turned on sending mail from Grasp."
    );
    await press(buttonIn(row, "Copy"));
    expect(copied).toHaveBeenCalledWith("Ready to copy.");
    await press(buttonIn(row, "Dismiss"));
    expect(asked.dismiss).toStrictEqual([{ itemId: first.id, kind: "brief" }]);
    expect({
      unfolded: unfolded(),
      off: isOff(buttonIn(draftRows()[1] ?? document, "Send")),
    }).toStrictEqual({ unfolded: [undefined, "true"], off: true });
  });

  it("copies the mail as it goes out, its signature under it", async () => {
    const copied = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    const mail = briefReply("1", "Reply today", {
      prepared: preparedReply({ reply: "See you Friday." }),
    });
    await openHome({
      items: [{ ...mail, hasSignature: true }],
      brief: canMake,
      signature: "Anna Visser\nAcme",
    });
    await press(buttonIn(shown(), "Copy"));
    expect(copied).toHaveBeenCalledWith("See you Friday.\n\nAnna Visser\nAcme");
  });

  it("keeps the third draft and its focused editor when the first send finishes late", async () => {
    const gate = Promise.withResolvers<null>();
    const { asked, urgent, third } = await delivery(gate.promise);
    await send(draftRows()[0] ?? document);
    const last = draftRows().at(-1);
    await press(toggle(draftRows()[1]));
    await press(toggle(last));
    const box = last?.querySelector("textarea");
    act(() => {
      box?.focus();
    });
    await write("Tuesday works.");
    const meanwhile = progress();
    await release(gate);
    expect({
      sent: asked.replies.map((r) => r.itemId),
      meanwhile,
      progress: progress(),
      open: document.activeElement?.closest<HTMLElement>("[data-home-draft]")
        ?.dataset.homeDraft,
      focused: document.activeElement === box,
      value: box?.value,
      unfolded: unfolded(),
    }).toStrictEqual({
      sent: [urgent.id],
      meanwhile: "1 sending · 2 remaining",
      progress: "1 of 3 sent",
      open: third.id,
      focused: true,
      value: "Tuesday works.",
      unfolded: [undefined, "false", "true"],
    });
  });

  it("leaves pointer focus alone when a draft is dismissed", async () => {
    await delivery();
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
      unfolded: unfolded(),
      focus: focus.mock.instances.includes(toggle(draftRows()[1])),
    }).toStrictEqual({ unfolded: [undefined, "true", "false"], focus: false });
  });

  it("opens a draft core refused where it is, saying why, after the person moved on", async () => {
    const gate = Promise.withResolvers<null>();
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
      beforeSend: gate.promise,
      sendRefusals: ["home.slot_taken"],
    });
    await send(draftRows()[0] ?? document);
    await press(buttonIn(draftRows()[1] ?? document, "Dismiss"));
    const gone = progress();
    await pickRow(question.id);
    await release(gate);
    const notice = document.querySelector('[data-slot="toast"]:not([inert])');
    const elsewhere = {
      shown: shown().dataset.homeItem,
      told: notice?.textContent.includes("no longer free in your calendar"),
    };
    await press(buttonIn(notice ?? document, "Open it"));
    const back = draftRows()[0] ?? document;
    expect({
      gone,
      elsewhere,
      unfolded: unfolded(),
      error: back.querySelector('[role="alert"]')?.textContent,
      off: isOff(buttonIn(back, "Send anyway")),
    }).toStrictEqual({
      gone: "1 sending · 1 dismissed",
      elsewhere: { shown: question.id, told: true },
      unfolded: ["true", undefined],
      error:
        "A time in your reply is no longer free in your calendar. Change it, or send it anyway.",
      off: false,
    });
    await send(back, "Send anyway");
    expect(
      asked.replies.map(({ itemId, anyway }) => [itemId, anyway])
    ).toStrictEqual([
      [first.id, false],
      [first.id, true],
    ]);
  });

  it("keeps the mail being written in alone until it is left, as another draft is ready", async () => {
    const prepare = Promise.withResolvers<null>();
    const [first, second] = pair();
    await openHome({
      items: [first, { ...second, prepared: null }],
      brief: canMake,
      drafts: { [second.id]: preparedReply() },
      beforePrepare: prepare.promise,
    });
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
      rail: rail(),
    }).toStrictEqual({
      same: true,
      focused: true,
      body: "First line",
      rail: ["First", "Second"],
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

  it("keeps mail before the meeting through keyboard dismissal, Undo and the last receipt", async () => {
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
    await pickRow(question.id);
    expect(order()).toStrictEqual([question.id, meeting.id]);
    await keyboard(buttonIn(shown(), "Dismiss"));
    expect(shown().contains(document.activeElement)).toBeTruthy();
    await keyboard(buttonIn(draftRows()[0] ?? document, "Dismiss"));
    await keyboard(
      buttonIn(draftRows()[0] ?? document, "Undo: Renewal contract")
    );
    expect({
      focused: document.activeElement === toggle(draftRows()[0]),
      unfolded: unfolded(),
    }).toStrictEqual({ focused: true, unfolded: ["true", "false"] });
    await keyboard(buttonIn(draftRows()[0] ?? document, "Dismiss"));
    await keyboard(buttonIn(draftRows()[1] ?? document, "Dismiss"));
    expect({
      order: order(),
      progress: progress(),
      focused: document.activeElement?.textContent,
    }).toStrictEqual({
      order: [first.id, question.id, meeting.id],
      progress: "2 drafts dismissed",
      focused: "2 drafts dismissed",
    });
    await press(buttonIn(document, "Next"));
    expect(document.activeElement?.textContent).toContain("Standup");
  });

  it.each(["Send", "Dismiss"])(
    "keeps a standalone urgent draft's row and receipt after %s, with the way on",
    async (action) => {
      const [first] = pair();
      const meeting = briefMeeting("4", "Standup");
      const { asked } = await openHome({
        items: [first, meeting],
        brief: canMake,
      });
      const urgent = document.querySelector(
        `[data-home-row="${first.id}"] [data-slot="badge"]`
      )?.textContent;
      await (action === "Send"
        ? send(shown())
        : press(buttonIn(shown(), action)));
      const row = document.querySelector<HTMLElement>("[data-home-row]");
      const [receipt] = stack().left;
      expect({
        urgent,
        id: row?.dataset.homeRow,
        stage: row?.dataset.homeRowStage,
        receipt: receipt?.dataset.homeItem,
        undo: buttonIn(receipt ?? document, "Undo") !== undefined,
        asked: asked.replies.length + asked.dismiss.length,
        counts: counts(),
      }).toStrictEqual({
        urgent: "Urgent",
        id: first.id,
        stage: "striking",
        receipt: first.id,
        undo: action === "Dismiss",
        asked: 1,
        counts: { home: 1, sidebar: 1 },
      });
      await press(buttonIn(receipt ?? document, "Next"));
      expect(document.activeElement?.textContent).toContain("Standup");
    }
  );

  it("brings a mail marked done back as the one shown with Undo, and shows the mail of a row picked", async () => {
    const first = briefReply("1", "Confirm the delivery", { priority: 1 });
    const second = briefReply("2", "Send the contract");
    const third = briefReply("3", "Pick a date", { priority: 4 });
    await openHome({ items: [first, second, third], brief: canMake });

    await press(buttonIn(shown(), "Mark done"));
    const next = shown().dataset.homeItem;
    const [done] = stack().left;
    await press(done === undefined ? undefined : buttonIn(done, "Undo"));
    const undone = shown().dataset.homeItem;
    await pickRow(third.id);

    expect({
      next,
      undone,
      picked: shown().dataset.homeItem,
      current: document
        .querySelector('[aria-current="page"]')
        ?.closest<HTMLElement>("li")?.dataset.homeRow,
    }).toStrictEqual({
      next: second.id,
      undone: first.id,
      picked: third.id,
      current: third.id,
    });
  });

  it("reads the whole email only once it is opened, with its mailbox an explicit link under it", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      subject: "Shipping date",
      snippet: "Can you deliver on Friday?",
      mailUrl: "https://outlook.office.com/mail/id/item",
    });
    const { asked } = await openHome({
      items: [mail],
      brief: canMake,
      originals: {
        [mail.id]: {
          text: "Can you deliver on Friday?\nThe dock closes at four.",
          truncated: false,
        },
      },
    });
    const before = asked.opened.length;
    const original = buttonIn(shown(), "Original email");
    await press(original);
    const [link] = shown().querySelectorAll("a");
    expect({
      before,
      opened: asked.opened,
      whole: shown().textContent.includes("The dock closes at four."),
      link: [link?.textContent, link?.getAttribute("href")],
    }).toStrictEqual({
      before: 0,
      opened: [{ itemId: mail.id, state: "state-1" }],
      whole: true,
      link: [
        "Open in Outlook (opens in a new tab)",
        "https://outlook.office.com/mail/id/item",
      ],
    });
    await press(original);
    await press(original);
    expect({
      open: original?.getAttribute("aria-expanded"),
      opened: asked.opened.length,
    }).toStrictEqual({ open: "true", opened: 1 });
  });

  it("shows the start of an email that can't be read whole, and says so", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      snippet: "Can you deliver on Friday?",
    });
    await openHome({ items: [mail], brief: canMake });
    await press(buttonIn(shown(), "Original email"));
    expect(shown().textContent).toContain("Can you deliver on Friday?");
    expect(shown().textContent).toContain(
      "Only the start of this email can be shown here."
    );
  });

  it("sends to the people the person chose, on the lines they opened", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      prepared: preparedReply({
        recipients: { to: ["lena@client.test"], cc: [], bcc: [] },
      }),
    });
    const { asked } = await openHome({ items: [mail], brief: canMake });
    await press(buttonIn(shown(), "+ Cc"));
    await press(buttonIn(shown(), "+ Bcc"));
    const lines = {
      cc: line(shown(), "Cc") !== null,
      bcc: line(shown(), "Bcc") !== null,
      caret: document.activeElement?.getAttribute("aria-label"),
    };
    await type(shown(), "Cc", "Sam Klein <sam@client.test>; kim@client.test");
    await type(shown(), "Bcc", "archive@client.test");
    await send(shown());
    expect({ lines, to: asked.replies[0]?.recipients }).toStrictEqual({
      lines: { cc: true, bcc: true, caret: "Add to Bcc" },
      to: {
        to: ["lena@client.test"],
        cc: ["sam@client.test", "kim@client.test"],
        bcc: ["archive@client.test"],
      },
    });
  });

  it.each([
    ["Cc", "cc"],
    ["Bcc", "bcc"],
  ] as const)(
    "shows who a newer draft adds in %s, though the person closed that line, and says they are new",
    async (name, field) => {
      const [mail] = pair();
      const { asked, change } = await openHome({
        items: [mail],
        brief: canMake,
      });
      await press(buttonIn(shown(), `+ ${name}`));
      await type(shown(), name, "", "Escape");
      const closed = people(shown(), name);
      await change([
        {
          ...mail,
          prepared: preparedReply({
            revision: "newer",
            recipients: {
              to: ["lena@client.test"],
              cc: [],
              bcc: [],
              [field]: ["kim@client.test"],
            },
          }),
        },
      ]);
      const row = line(shown(), name);
      const after = {
        open: row !== null && row.closest("[inert]") === null,
        people: people(shown(), name),
        told: shown().textContent.includes(
          "New in this conversation: kim@client.test. They get your reply too."
        ),
      };
      await send(shown());
      expect({
        closed,
        after,
        sent: asked.replies.map(({ revision, recipients }) => [
          revision,
          recipients,
        ]),
      }).toStrictEqual({
        closed: [],
        after: { open: true, people: ["kim@client.test"], told: true },
        sent: [["newer", undefined]],
      });
    }
  );

  it("sends to exactly whom the person chose once a newer draft goes to more people, and names those", async () => {
    const [mail] = pair();
    const { asked, change } = await openHome({
      items: [
        {
          ...mail,
          prepared: preparedReply({
            revision: "one",
            recipients: {
              to: ["lena@client.test"],
              cc: ["sam@client.test"],
              bcc: [],
            },
          }),
        },
      ],
      brief: canMake,
    });
    await press(buttonIn(shown(), "Remove Cc and all recipients"));
    await change([
      {
        ...mail,
        prepared: preparedReply({
          revision: "newer",
          recipients: {
            to: ["lena@client.test"],
            cc: ["sam@client.test", "kim@client.test"],
            bcc: [],
          },
        }),
      },
    ]);
    const told = shown().textContent.includes(
      "New in this conversation: kim@client.test. Add them if they should get your reply."
    );
    const cc = people(shown(), "Cc");
    await send(shown());
    expect({
      told,
      cc,
      sent: asked.replies.map(({ recipients }) => recipients),
    }).toStrictEqual({
      told: true,
      cc: [],
      sent: [{ to: ["lena@client.test"], cc: [], bcc: [] }],
    });
  });

  it("says under its line what is wrong with an address, and holds Send until it is put right", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      prepared: preparedReply(),
    });
    await openHome({ items: [mail], brief: canMake });
    const note = () => {
      const field = line(shown(), "To")?.querySelector("input");
      const id = field?.getAttribute("aria-describedby");
      return {
        invalid: field?.getAttribute("aria-invalid"),
        says:
          id === null || id === undefined
            ? undefined
            : document.querySelector(`[id="${id}"]`)?.textContent,
        off: isOff(buttonIn(shown(), "Send")),
      };
    };
    await type(shown(), "To", "sam@client");
    const wrong = note();
    await press(buttonIn(shown(), "Edit sam@client"));
    const field = line(shown(), "To")?.querySelector("input");
    const edited = {
      value: field?.value,
      focused: document.activeElement === field,
    };
    await type(shown(), "To", "sam@client.test");
    const right = { people: people(shown(), "To"), off: note().off };
    await press(buttonIn(shown(), "Remove sam@client.test"));
    await press(buttonIn(shown(), "Remove lena@client.test"));
    expect({ wrong, edited, right, nobody: whyHeld() }).toStrictEqual({
      wrong: {
        invalid: "true",
        says: "“sam@client” isn't a full address yet.",
        off: true,
      },
      edited: { value: "sam@client", focused: true },
      right: { people: ["lena@client.test", "sam@client.test"], off: false },
      nobody: "Add someone to send it to first.",
    });
  });

  it.each(["Escape", "Backspace"])(
    "closes an empty Cc line with %s and gives focus back to its button",
    async (key) => {
      const mail = briefReply("1", "Confirm", { prepared: preparedReply() });
      await openHome({ items: [mail], brief: canMake });
      await press(buttonIn(shown(), "+ Cc"));
      await type(shown(), "Cc", "", key);
      const left = line(shown(), "Cc");
      expect({
        open: left !== null && left.closest("[inert]") === null,
        focused: document.activeElement?.textContent,
      }).toStrictEqual({ open: false, focused: "+ Cc" });
    }
  );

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
    const box = shown().querySelector("textarea");
    if (!box) {
      throw new Error("Missing editor");
    }
    act(() => {
      box.focus();
    });
    const into = box.value.indexOf("audit");
    box.setSelectionRange(into, into);
    await press(box);
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
    });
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
      canRewrite: stripButtons().includes("Rewrite"),
      focused: document.activeElement === box,
      selected: selected(),
    };
    await replace("500");
    expect({ initial, clicked, remaining: marks() }).toStrictEqual({
      initial: ["[audit fee]", "[setup fee]", "[start date]"],
      clicked: { focused: true, selected: "[audit fee]", canRewrite: true },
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
    act(() => {
      document.dispatchEvent(new Event("selectionchange"));
    });
    const afterTab = stripButtons();
    await replace("200");
    const at = box.value.indexOf("start");
    box.setSelectionRange(at, at);
    await press(box);
    expect({
      selected: selected(),
      remaining: marks(),
      canRewrite: afterTab.includes("Rewrite"),
      held: isOff(buttonIn(shown(), "Send")),
    }).toStrictEqual({
      canRewrite: true,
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
    await press(buttonIn(shown(), "Signature included"));
    await press(buttonIn(shown(), "No signature"));
    await send(shown());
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
    const area = one ?? document;
    await press(buttonIn(area, "Attach files"));
    await pickFiles(area, notes("first.txt"), notes("second.txt"));
    const pending = {
      busy: one?.textContent.includes("Uploading…"),
      held: isOff(buttonIn(area, "Send")),
    };
    await press(toggle(one));
    await press(toggle(two));
    const other = {
      file: two?.textContent.includes("first.txt"),
      held: isOff(buttonIn(two ?? document, "Send")),
    };
    await release(gate);
    await press(toggle(two));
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
    await write("Attached.");
    await press(buttonIn(area, "Remove first.txt"));
    expect(one?.textContent).not.toContain("first.txt");
    expect(asked.removed).toStrictEqual([
      { itemId: first.id, revision: "one", attachmentId: "file-1" },
    ]);
    await send(area);
    await send(two ?? document);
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
    await send(shown());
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
    await send(shown(), "Send anyway");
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

  it("keeps attached files removable after clearing the reply", async () => {
    const [first] = pair();
    const { asked } = await openHome({ items: [first], brief: canMake });
    await pickFiles(shown(), notes("notes.txt"));
    await write("");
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
    await send(shown());
    expect(asked.replies[0]?.attachmentIds).toBeUndefined();
  });

  it("keeps the signature override on its own draft through collapse and advancement", async () => {
    const [first, second] = pair();
    const { asked } = await openHome({
      items: [first, second].map((item) => ({ ...item, hasSignature: true })),
      brief: canMake,
    });
    const [one, two] = draftRows();
    await press(buttonIn(one ?? document, "Signature included"));
    await press(toggle(one));
    await press(toggle(two));
    await press(toggle(one));
    expect({
      one: buttonIn(one ?? document, "No signature") !== undefined,
      two: buttonIn(two ?? document, "Signature included") !== undefined,
    }).toStrictEqual({ one: true, two: true });
    await send(one ?? document);
    await send(two ?? document);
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

    await write("The price is €400. See [our deck](https://a.test).");
    await pickRow(other.id);
    await pickRow(mail.id);
    const free = {
      off: isOff(buttonIn(shown(), "Send")),
      kept: shown().querySelector("textarea")?.value,
    };
    await send(draftRows()[0] ?? shown());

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

  it("keeps what is written with the answer it was written for, and says a polite no as one", async () => {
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
    const body = () => shown().querySelector("textarea")?.value;

    await write("10% it is.");
    await press(buttonIn(shown(), "Counteroffer"));
    const other = {
      body: body(),
      pressed: buttonIn(shown(), "Counteroffer")?.getAttribute("aria-pressed"),
    };
    await write("5% is our best.");
    await press(buttonIn(shown(), "Approve"));
    const back = body();
    await press(buttonIn(shown(), "Counteroffer"));
    await send(shown());
    await press(buttonIn(shown(), "Decline"));
    await send(shown());

    expect({
      other,
      back,
      replies: asked.replies.map(({ body: words, declines }) => [
        words,
        declines,
      ]),
    }).toStrictEqual({
      other: { body: "We can do 5%.", pressed: "true" },
      back: "10% it is.",
      replies: [
        ["5% is our best.", false],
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
    await send(draftRows()[0] ?? document);
    const announced = said();
    await press(buttonIn(draftRows()[1] ?? document, "Dismiss"));
    expect({
      announced,
      unfolded: unfolded(),
      blocked: isOff(buttonIn(draftRows()[0] ?? document, "Send")),
      sent: asked.replies.map((r) => r.itemId),
      why: shown().querySelector('[role="alert"]')?.textContent,
    }).toStrictEqual({
      announced:
        "Your reply may have been sent: Confirm. Check your sent mail before you answer again.",
      unfolded: ["true", undefined],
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
    await send(shown());
    const taken = shown().querySelector('[role="alert"]')?.textContent;
    await send(shown(), "Send anyway");

    expect({
      offered,
      taken,
      unknown: shown().querySelector('[role="alert"]')?.textContent,
      rewrite: buttonIn(shown(), "Rewrite"),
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
      rewrite: undefined,
      anyway: [false, true],
    });
  });

  it("clears an earlier revision's refusal and Send anyway once a newer draft arrives, while keeping edits", async () => {
    const first = briefReply("1", "Pick a time", {
      prepared: preparedReply({ revision: "rev-1" }),
    });
    const { change } = await openHome({
      items: [first],
      brief: canMake,
      sendRefusals: ["home.slot_taken", "home.send_unknown"],
    });
    await write("Kept across revisions.");
    await send(shown());
    const hadAnyway = buttonIn(shown(), "Send anyway") !== undefined;

    await change([
      { ...first, prepared: preparedReply({ revision: "rev-2" }) },
    ]);
    const afterSlot = {
      anyway: buttonIn(shown(), "Send anyway"),
      alert: shown().querySelector('[role="alert"]')?.textContent,
      body: shown().querySelector("textarea")?.value,
    };

    await send(shown());
    const blockedOnRev2 = isOff(buttonIn(shown(), "Send"));
    await change([
      { ...first, prepared: preparedReply({ revision: "rev-3" }) },
    ]);

    expect({
      hadAnyway,
      afterSlot,
      blockedOnRev2,
      afterUnknown: {
        off: isOff(buttonIn(shown(), "Send")),
        alert: shown().querySelector('[role="alert"]')?.textContent,
        body: shown().querySelector("textarea")?.value,
      },
    }).toStrictEqual({
      hadAnyway: true,
      afterSlot: {
        anyway: undefined,
        alert: undefined,
        body: "Kept across revisions.",
      },
      blockedOnRev2: true,
      afterUnknown: {
        off: false,
        alert: undefined,
        body: "Kept across revisions.",
      },
    });
  });

  it("offers to send anyway a reply whose times the person changed themselves", async () => {
    const mail = briefReply("1", "Pick a time", { prepared: preparedReply() });
    const { asked } = await openHome({
      items: [mail],
      brief: canMake,
      sendRefusals: ["home.times_changed"],
    });

    await send(shown());
    const why = shown().querySelector('[role="alert"]')?.textContent;
    await send(shown(), "Send anyway");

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
    await write("Tuesday works.");
    await send(shown());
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
    await write("Tuesday works.");
    await send(shown());
    await vi.waitFor(() => {
      expect(shown().textContent).toContain(
        "This conversation changed since you wrote your reply."
      );
    });
    await send(shown());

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
    await pickRow(second.id);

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
    await pickRow(last);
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
        followUps: [moveDeal],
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
      still: shown().dataset.homeItem,
    }).toStrictEqual({
      before: [],
      exact: '{\n  "record_id": "deal-7",\n  "stage": "Won"\n}',
      where: "On Attio (update-record)",
      followUps: [{ itemId: mail.id, revision: "draft-1", index: 0 }],
      done: true,
      still: mail.id,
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
      to: people(shown(), "To"),
      cc: people(shown(), "Cc"),
    };
    await pickRow(unread.id);

    expect({ first, second: whyHeld() }).toStrictEqual({
      first: {
        off: true,
        why: "Your company hasn't turned on sending mail from Grasp.",
        to: ["lena@client.test"],
        cc: ["sam@client.test"],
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
    await press(await rareAction(shown(), "Adjust in chat"));

    const box = document.querySelector('[role="textbox"]')?.textContent ?? "";
    expect(
      [
        "Help me adjust my reply to Lena de Vries about “Renewal contract”.",
        "Attached.",
      ].every((part) => box.includes(part))
    ).toBeTruthy();
  });
});
