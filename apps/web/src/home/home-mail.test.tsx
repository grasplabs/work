// @vitest-environment happy-dom
import { attachmentLimits } from "@grasp-os/shared/connector-attachments";
import type {
  HomeApi,
  HomePrepared,
  HomeWriter,
} from "@grasp-os/shared/home-preferences";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import { connectionIdSchema } from "@grasp-os/shared/ids";
import { modelErrors } from "@grasp-os/shared/models";
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreDroppedError } from "../core-dropped-error.ts";
import { wait } from "../core.ts";
import { tabOn } from "../test-core.ts";
import {
  appMessage,
  briefMeeting,
  briefReply,
  person,
  preparedReply,
} from "./home-fixtures.ts";
import {
  buttonIn,
  closeHome,
  counts,
  mailOf,
  openHome,
  pickRow,
  press,
  rareAction,
  said,
  staged,
} from "./home-harness.tsx";
import { keptOriginal, readOriginal } from "./home-originals.ts";
import { sendGraceMs } from "./home-send-grace.ts";

// Home's mail, against core faked at its RPC session: one mail shown at a
// time or several mails in one tray, the line each leaves once it is sent,
// done or put off, with the way on to the next, and what the person wrote kept with
// its mail; Send, which holds a reply for a moment in which Undo takes it
// back, then sends exactly what the card shows, to the people it shows,
// once, and waits, saying why, while it can't; and what is prepared when:
// a few as Home opens, then only the one a person comes to and the next.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const rail = () =>
  [...document.querySelectorAll('[data-slot="home-row-title"]')].map((title) =>
    title.textContent.trim()
  );
/** The mails of the one card, those that left as a line of it too. */
const draftRows = () => [
  ...staged().querySelectorAll<HTMLElement>("[data-home-mail]"),
];
const toggle = (row: HTMLElement | undefined) =>
  row?.querySelector<HTMLButtonElement>("h3 button[aria-expanded]") ??
  undefined;
const unfolded = () =>
  draftRows().map((row) => toggle(row)?.getAttribute("aria-expanded"));
/** A mail that comes after the first, with its reply prepared. */
const another = (id: string, prepared: Partial<HomePrepared>) =>
  briefReply(id, `Reply today ${id}`, { prepared: preparedReply(prepared) });
/** How the card of all mail says it stands. */
const progress = () =>
  document
    .querySelector("[data-home-mail]")
    ?.closest("article")
    ?.querySelector("h2")?.textContent;

const isOff = (button: HTMLButtonElement | undefined) =>
  button === undefined ||
  button.disabled ||
  button.getAttribute("aria-disabled") === "true";

/** Why Send waits, as its description says it. */
const whyHeld = (within: ParentNode = staged()): string | undefined => {
  const id = buttonIn(within, "Send")?.getAttribute("aria-describedby");
  return id === null || id === undefined
    ? undefined
    : (document.querySelector(`[id="${id}"]`)?.textContent ?? undefined);
};

/** Writes `text` as the reply, in place. */
const write = async (text: string) => {
  const box = [...staged().querySelectorAll("textarea")].find(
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

/** Presses `what` in the menu on the name `address`, as with the keys or a finger. */
const choose = async (address: string, what: string) => {
  await press(
    [...staged().querySelectorAll<HTMLElement>("span[title]")]
      .find((each) => each.textContent === address)
      ?.closest("button") ?? undefined
  );
  await menuItem(what);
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
  staged().querySelector('[data-rewriting] [role="toolbar"]') ?? staged();
/** The words still to fill in of the reply the person is at. */
const marked = (): (string | null)[] =>
  [...staged().querySelectorAll("mark")].map((mark) => mark.textContent);

/** What the chat's box holds: the person's words, and the quote over them. */
const chatAsks = () => ({
  words: document.querySelector('[role="textbox"]')?.textContent,
  quoted: document.querySelector('[data-slot="quoted"]')?.textContent,
});
const replyText = () => staged().querySelector("textarea")?.value;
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

/** Taps `button`, each time in the same place. */
const tap = async (button: HTMLElement | undefined) => {
  const at = { bubbles: true, clientX: 90, clientY: 400 };
  await act(async () => {
    button?.dispatchEvent(
      new PointerEvent("pointerdown", { ...at, pointerType: "touch" })
    );
    button?.dispatchEvent(
      new MouseEvent("click", { ...at, cancelable: true, detail: 1 })
    );
    await Promise.resolve();
  });
};

/** Whether the browser asks before it goes to another page. */
const asksFirst = () =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));

/** Whether the mail shown waits for the person to have its reply prepared. */
const offersToPrepare = (within: ParentNode = staged()) =>
  buttonIn(within, "Prepare reply") !== undefined;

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
    const box = staged().querySelector("textarea");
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
      staged().querySelector("[data-rewriting] p span")?.textContent,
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
    const box = staged().querySelector("textarea");
    act(() => {
      box?.focus();
      box?.setSelectionRange(0, 9);
      document.dispatchEvent(new Event("selectionchange"));
    });
    await press(buttonIn(strip(), "Warmer"));
    expect(replyText()).toBe("Hello [name], please confirm [start date].");
    expect(marked()).toStrictEqual(["[name]", "[start date]"]);
    await press(buttonIn(strip(), "Close rewrite"));
    expect(staged().querySelector("[data-rewriting] p span")?.textContent).toBe(
      "Hello [name]"
    );
    expect(marked()).toStrictEqual(["[name]", "[start date]"]);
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
      const box = staged().querySelector("textarea");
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
        : press(buttonIn(staged(), "Move to Won")));
      expect(box?.readOnly).toBe(action === "follow-up");
      await release(followUp);
      expect({
        same: staged().querySelector("textarea") === box,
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
      "This request could exceed your organization’s monthly Grasp AI limit. Try again later.",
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
    await press(buttonIn(staged(), "Decline"));
    expect(replyText()).toBe("No thanks.");
    await press(buttonIn(staged(), "Reply"));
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

  it("has all mail in one card, the urgent one first and open, with who it goes out from and to", async () => {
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
      rail: ["3 emails for you", "Invoices overdue"],
      counts: { home: 4, sidebar: 4 },
      progress: "3 emails",
      rows: ["Confirm the delivery", "Send the contract", "Pick a date"],
      unfolded: ["true", "false", "false"],
      urgent: [true, false, false],
      from: "anna@acme.test",
      to: ["lena@client.test"],
    });
  });

  it("puts a mail that has waited three working days first and says how long it has waited in place of its date", async () => {
    const newer = briefReply("1", "Newer question", {
      priority: 2,
      sentAt: "2026-11-17T08:15:00.000Z",
      prepared: preparedReply({ revision: "one" }),
    });
    const waiting = briefReply("2", "Waiting question", {
      priority: 4,
      sentAt: "2026-11-12T09:01:00.000Z",
      prepared: preparedReply({ revision: "two" }),
    });
    await openHome({ items: [newer, waiting], brief: canMake });
    const [first, second] = draftRows();
    const head = toggle(first);
    const spoken = [...(head?.querySelectorAll("span") ?? [])]
      .filter((span) => span.getAttribute("aria-hidden") !== "true")
      .map((span) => span.textContent);
    const narrow = [...(head?.querySelectorAll('[aria-hidden="true"]') ?? [])]
      .map((span) => span.textContent)
      .filter(Boolean);
    expect({
      rows: draftRows().map((row) => row.getAttribute("aria-label")),
      waited: spoken.includes("Waiting for 5 days"),
      narrow,
      showsDate: head?.textContent.includes("Nov 12"),
      secondWaits: toggle(second)?.textContent.includes("Waiting for"),
    }).toStrictEqual({
      rows: ["Waiting question", "Newer question"],
      waited: true,
      narrow: ["5 days"],
      showsDate: false,
      secondWaits: false,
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
      rail: ["3 emails for you", "Invoices overdue"],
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
      progress: "3 emails",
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
    await press(buttonIn(staged(), "Send"));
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
    await press(buttonIn(staged(), "+ Cc"));
    await type(staged(), "Cc", "sam@client.test");
    await press(buttonIn(staged(), "Send"));
    await leave();
    await release(gate);
    const notice = document.querySelector('[data-slot="toast"]:not([inert])');
    const told = notice?.textContent.includes("no longer free");
    await press(buttonIn(notice ?? document, "Open it"));
    await vi.waitFor(() => {
      expect(staged().dataset.homeItem).toBe(first.id);
    });
    const back = {
      body: staged().querySelector("textarea")?.value,
      cc: people(staged(), "Cc"),
      why: staged().querySelector('[role="alert"]')?.textContent,
    };
    await send(staged(), "Send anyway");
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
    await press(buttonIn(staged(), "Send"));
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
      expect(staged().dataset.homeItem).toBe(first.id);
    });
    expect({
      body: staged().querySelector("textarea")?.value,
      why: staged().querySelector('[role="alert"]')?.textContent,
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
    const other = staged().querySelector("textarea")?.value;
    const onItsWay = await pickRow(first.id);
    const back = {
      line: onItsWay.textContent.includes("Sending to Lena de Vries"),
      undo: buttonIn(onItsWay, "Undo"),
      other,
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
      before: ["2 emails for you", "Standup"],
      snoozed: {
        progress: "1 snoozed · 1 remaining",
        line: true,
        unfolded: [undefined, "true"],
      },
      progress: "2 emails",
      unfolded: ["true", "false"],
      reopened: [{ itemId: first.id }],
      body: "I'll be there.",
    });
  });

  it("keeps questions, decisions and incomplete replies in the one card of all mail, each saying folded what it needs", async () => {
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
      item: question.id,
      brief: canMake,
      models: ["claude"],
    });
    expect({
      rail: rail(),
      // Who wrote, and what a folded mail still needs: the first one is open.
      lines: draftRows().map(
        (row) =>
          /^Lena de Vries(?: · Your choice)?/u.exec(
            toggle(row)?.textContent ?? ""
          )?.[0]
      ),
    }).toStrictEqual({
      rail: ["Team review", "5 emails for you"],
      lines: [
        "Lena de Vries",
        "Lena de Vries",
        "Lena de Vries",
        "Lena de Vries",
        "Lena de Vries · Your choice",
      ],
    });
    const asks = buttonIn(await pickRow(question.id), "Answer in chat");
    const quote = await pickRow(gap.id);
    const blank = quote.querySelector("mark");
    const yes = buttonIn(await pickRow(decision.id), "Yes");
    expect([
      asks?.textContent,
      blank?.textContent,
      yes?.getAttribute("aria-pressed"),
    ]).toStrictEqual(["Answer in chat", "[price]", "true"]);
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

  it.each(["off", "none"] as const)(
    "rewrites a reply the person copies, as Grasp may not send it (%s)",
    async (sending) => {
      const copied = vi
        .spyOn(navigator.clipboard, "writeText")
        .mockResolvedValue();
      const mail = briefReply("1", "Reply today", {
        sending,
        prepared: preparedReply({ recipients: null }),
      });
      await openHome({
        items: [mail],
        brief: canMake,
        rewriteDraft: async () =>
          await Promise.resolve({ replacement: "Attached, shorter." }),
      });
      await press(buttonIn(strip(), "Rewrite"));
      await press(buttonIn(strip(), "Shorter"));
      await press(buttonIn(staged(), "Copy"));
      expect(copied).toHaveBeenCalledWith("Attached, shorter.");
    }
  );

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
    await press(buttonIn(staged(), "Copy"));
    expect(copied).toHaveBeenCalledWith("See you Friday.\n\nAnna Visser\nAcme");
  });

  it("names what the company knows that a reply was written with, and nothing under one written without", async () => {
    const shown: boolean[] = [];
    for (const sources of [["Service plan", "Visits are free."], []]) {
      // oxlint-disable-next-line no-await-in-loop -- one Home at a time
      await openHome({
        items: [
          briefReply("1", "Reply today", {
            prepared: preparedReply({ sources }),
          }),
        ],
        brief: canMake,
      });
      shown.push(
        staged().textContent.includes(
          "What it rests onService plan and Visits are free."
        ),
        staged().textContent.includes("What it rests on")
      );
      closeHome();
    }
    expect(shown).toStrictEqual([true, true, false, false]);
  });

  describe("a reply one of the person's Souls wrote", () => {
    const writer: HomeWriter = {
      teammateId: teammateIdSchema.parse(
        "tm_0b5d2bd2-7b07-402d-8000-000000000001"
      ),
      name: "Ada",
      hue: "violet",
      shape: "orb",
      notes: [
        { shown: "9 March", why: "nowhere" },
        { shown: "12 percent", why: "nowhere" },
      ],
      reasons: ["lookup"],
    };
    const mail = briefReply("1", "Reply today", {
      prepared: preparedReply({
        writer,
        reply: "Hi Lena,\n\nWe come on 9 March.",
        ask: "whether he may pay in three parts",
      }),
    });

    it("says who wrote it with a way to its page, what is open, and what to check of what stands in it", async () => {
      await openHome({ items: [mail], brief: canMake });
      const by = [...staged().querySelectorAll("a")].find(
        (link) => link.textContent === "Written by Ada"
      );

      expect(by?.getAttribute("href")).toContain(writer.teammateId);
      expect(staged().textContent).toContain(
        "Still open: whether he may pay in three parts"
      );
      // The desk's own words; none of what isn't in the text any more.
      expect(staged().textContent).toContain(
        "Not in anything Ada was given: 9 March. Check it before you use it."
      );
      expect(staged().textContent).toContain(
        "This couldn’t be looked up in your apps. Check the facts yourself."
      );
      // Another day, though the old one's letters are in it.
      await write("Hi Lena, we come on 19 March.");

      expect(staged().textContent).not.toContain("9 March. Check it");
    });

    it("says on a folded mail that a Soul wrote its reply, and whether something in it is to be checked", async () => {
      const sure = { ...writer, notes: [], reasons: [] };
      await openHome({
        items: [
          mail,
          another("2", { writer: sure }),
          another("3", { writer: sure, ask: "the price" }),
          another("4", { ask: "When can you start?" }),
        ],
        brief: canMake,
      });
      const folded = () =>
        draftRows().map((row) => {
          const lines = toggle(row)?.textContent;
          return [
            lines?.includes("Written by Ada"),
            lines?.includes("To check"),
            row.querySelector("h3 [data-slot='soul-head']") !== null,
          ];
        });

      // The first is open: its body says both.
      expect(folded()).toStrictEqual([
        [false, false, false],
        [true, false, true],
        [true, true, true],
        [false, false, false],
      ]);

      await press(toggle(draftRows()[0]));

      expect(folded()[0]).toStrictEqual([true, true, true]);
    });

    it("no longer asks to check a folded reply once the person took out what was in doubt", async () => {
      await openHome({
        items: [
          briefReply("1", "Reply today", {
            prepared: preparedReply({
              writer: { ...writer, reasons: [] },
              reply: "Hi Lena,\n\nWe come on 9 March.",
            }),
          }),
          another("2", {}),
        ],
        brief: canMake,
      });
      await write("Hi Lena, we come on 19 March.");
      await press(toggle(draftRows()[0]));

      expect(toggle(draftRows()[0])?.textContent).toContain("Written by Ada");
      expect(toggle(draftRows()[0])?.textContent).not.toContain("To check");
    });

    it("keeps what to check in sight however it is written, in another language, and what it says was done with a word of it changed", async () => {
      const spaced: HomeWriter["notes"] = [
        { shown: "1.200,00 €", why: "nowhere" },
        { shown: "9 March", why: "nowhere" },
        { shown: "We have called the bank.", why: "done" },
        { shown: "NL91 ABNA 0417 1643 00", why: "outsider" },
        { shown: "https://pay.example/now", why: "outsider" },
      ];
      await openHome({
        items: [
          briefReply("1", "Reply today", {
            prepared: preparedReply({
              writer: { ...writer, notes: spaced },
              reply:
                "Hallo Lena,\n\n1.200,00\u00A0€, am 9.\u00A0März. NL91 ABNA 0417 1643 00, https://pay.example/now We have called the bank.",
            }),
          }),
        ],
        brief: canMake,
      });

      const checks = [
        "Not in anything Ada was given: 1.200,00 € and 9 March.",
        "It says “We have called the bank.”",
        "Only someone outside your company says this: NL91 ABNA 0417 1643 00 and https://pay.example/now.",
      ];
      const shown = () =>
        checks.filter((check) => staged().textContent.includes(check));

      expect(shown()).toStrictEqual(checks);

      await write(
        "Hallo Lena, 1200 € am 9. März. NL91ABNA0417164300, HTTPS://Pay.example/now We have called the bank."
      );

      expect(shown()).toStrictEqual(checks);

      await write(
        "Hallo Lena, 1300 € am 8. März. NL91ABNA0417164399. We've called the bank"
      );

      expect(shown()).toStrictEqual([checks[1]]);
    });

    it("no longer asks whether something was done once the person took that sentence out, but does once a rewrite put it in other words", async () => {
      const claims = "It says “I have put one aside for you.”";
      const reply = "Hi Lena,\n\nIt costs €30 for two.";
      const rewriteDraft = vi.fn<HomeApi["rewriteDraft"]>(
        async () =>
          await Promise.resolve({
            replacement: `${reply} One is waiting here.`,
          })
      );
      await openHome({
        items: [
          briefReply("1", "Reply today", {
            prepared: preparedReply({
              writer: {
                ...writer,
                notes: [
                  { shown: "I have put one aside for you.", why: "done" },
                ],
                reasons: [],
              },
              reply: `${reply} I have put one aside for you.`,
            }),
          }),
          another("2", {}),
        ],
        brief: canMake,
        rewriteDraft,
      });
      const isAsked = () => staged().textContent.includes(claims);

      expect(isAsked()).toBeTruthy();

      await press(buttonIn(strip(), "Rewrite"));
      await press(buttonIn(strip(), "Shorter"));

      expect([replyText(), isAsked()]).toStrictEqual([
        `${reply} One is waiting here.`,
        true,
      ]);

      await press(buttonIn(strip(), "Undo rewrite"));
      await write(reply);

      expect(isAsked()).toBeFalsy();

      await press(toggle(draftRows()[0]));

      expect(toggle(draftRows()[0])?.textContent).not.toContain("To check");
    });

    it("says it can't rewrite any more once it is gone, and keeps the words", async () => {
      await openHome({
        items: [mail],
        brief: canMake,
        rewriteDraft: async () =>
          await Promise.reject(teammateErrors.create("teammate.not_found")),
      });
      await press(buttonIn(strip(), "Rewrite"));
      await press(buttonIn(strip(), "Shorter"));

      expect([
        replyText(),
        strip().querySelector("output")?.textContent,
      ]).toStrictEqual([
        "Hi Lena,\n\nWe come on 9 March.",
        "Ada can’t rewrite this any more. You can still change it yourself.",
      ]);
    });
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
      open: document.activeElement?.closest<HTMLElement>("[data-home-mail]")
        ?.dataset.homeMail,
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

  it("holds what acts on a card for a moment after one left, and never Undo or the keyboard", async () => {
    const { asked, urgent, second, third } = await delivery();
    const [one, two, last] = [urgent, second, third].map(({ id }) =>
      mailOf(id)
    );
    await press(toggle(last));
    await tap(buttonIn(one ?? document, "Dismiss"));
    for (const name of ["Dismiss", "Mark done", "Send"]) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await tap(buttonIn(two ?? document, name));
    }
    const held = progress();
    await tap(buttonIn(two ?? document, "+ Cc"));
    await tap(buttonIn(two ?? document, "+ Bcc"));
    const lines = ["Cc", "Bcc"].map(
      (name) => line(two ?? document, name) !== null
    );
    await press(buttonIn(last ?? document, "Dismiss"));
    const byKeys = progress();
    await tap(buttonIn(one ?? document, "Undo: Delivery date"));
    await tap(buttonIn(last ?? document, "Undo: Meeting"));
    expect({
      held,
      lines,
      byKeys,
      undone: asked.reopen.length,
      left: progress(),
    }).toStrictEqual({
      held: "1 dismissed · 2 remaining",
      lines: [true, true],
      byKeys: "2 dismissed · 1 remaining",
      undone: 2,
      left: "3 emails",
    });
  });

  it("stays at the line the last mail left, with Undo, as the first one that still waits opens above it", async () => {
    const { urgent, second, third } = await delivery();
    await press(toggle(mailOf(third.id)));
    await keyboard(buttonIn(mailOf(third.id), "Dismiss"));
    const focused = document.activeElement;
    expect({
      at: focused?.closest<HTMLElement>("[data-home-mail]")?.dataset.homeMail,
      says: focused?.textContent,
      undo: buttonIn(mailOf(third.id), "Undo: Meeting") !== undefined,
      first: toggle(mailOf(urgent.id))?.getAttribute("aria-expanded"),
      second: toggle(mailOf(second.id))?.getAttribute("aria-expanded"),
    }).toStrictEqual({
      at: third.id,
      says: "Dismissed · Meeting",
      undo: true,
      first: "true",
      second: "false",
    });
  });

  it("has the browser ask before the page goes with a reply the person changed, on every page, until it was sent", async () => {
    const [first, second] = pair();
    const { leave, comeBack } = await openHome({
      items: [first, second],
      brief: canMake,
    });
    const untouched = asksFirst();
    await write("Friday, then.");
    const written = asksFirst();
    await leave();
    const elsewhere = asksFirst();
    await comeBack();
    await send(mailOf(first.id));
    expect({ untouched, written, elsewhere, sent: asksFirst() }).toStrictEqual({
      untouched: false,
      written: true,
      elsewhere: true,
      sent: false,
    });
  });

  it("has the browser ask while an address is typed, until it is cleared", async () => {
    const [mail] = pair();
    await openHome({ items: [mail], brief: canMake });
    await press(buttonIn(staged(), "+ Cc"));
    await type(staged(), "Cc", "sam@client.test", "Shift");
    const typed = asksFirst();
    await type(staged(), "Cc", "", "Escape");
    expect({ typed, cleared: asksFirst() }).toStrictEqual({
      typed: true,
      cleared: false,
    });
  });

  it("gives what was written before there was anyone to send it to nobody by itself", async () => {
    const [mail] = pair();
    const { asked, change } = await openHome({
      items: [{ ...mail, prepared: preparedReply({ recipients: null }) }],
      brief: canMake,
    });
    await write("For Lena alone.");
    await change([
      {
        ...mail,
        prepared: preparedReply({
          revision: "newer",
          recipients: {
            to: ["lena@client.test"],
            cc: ["kim@client.test"],
            bcc: [],
          },
        }),
      },
    ]);
    const before = {
      to: people(staged(), "To"),
      cc: people(staged(), "Cc"),
      why: whyHeld(),
    };
    await type(staged(), "To", "lena@client.test");
    await send(staged());
    expect({
      before,
      sent: asked.replies.map(({ body, recipients }) => [body, recipients]),
    }).toStrictEqual({
      before: { to: [], cc: [], why: "Add someone to send it to first." },
      sent: [
        ["For Lena alone.", { to: ["lena@client.test"], cc: [], bcc: [] }],
      ],
    });
  });

  it.each([
    { where: "in view", top: 100, told: false },
    { where: "out of view", top: 900, told: true },
  ])(
    "says elsewhere why core refused a reply only while its card says so $where",
    async ({ top, told }) => {
      // A body of 600 that scrolls, as nothing is laid out here.
      document.body.style.overflowY = "auto";
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
        function place(this: Element) {
          return this.getAttribute("role") === "alert"
            ? new DOMRect(0, top, 100, 20)
            : new DOMRect(0, 0, 100, 600);
        }
      );
      const [first, second] = pair();
      await openHome({
        items: [first, second],
        brief: canMake,
        sendRefusals: ["home.slot_taken"],
      });
      await send(mailOf(first.id));
      vi.useRealTimers();
      await act(async () => {
        await wait(100);
      });
      expect({
        card: mailOf(first.id).querySelector('[role="alert"]') !== null,
        told:
          document.querySelector('[data-slot="toast"]:not([inert])') !== null,
      }).toStrictEqual({ card: true, told });
    }
  );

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
    const meeting = briefMeeting("3", "Standup");
    const { asked } = await openHome({
      items: [first, second, meeting],
      item: first.id,
      brief: canMake,
      beforeSend: gate.promise,
      sendRefusals: ["home.slot_taken"],
    });
    await send(draftRows()[0] ?? document);
    await press(buttonIn(draftRows()[1] ?? document, "Dismiss"));
    const gone = progress();
    await pickRow(meeting.id);
    await release(gate);
    const notice = document.querySelector('[data-slot="toast"]:not([inert])');
    const elsewhere = {
      shown: staged().dataset.homeItem,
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
      elsewhere: { shown: meeting.id, told: true },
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

  it("has a second mail join the one being written in without taking its field or the caret", async () => {
    const [first, second] = pair();
    const { change } = await openHome({ items: [first], brief: canMake });
    const box = staged().querySelector("textarea");
    act(() => {
      box?.focus();
    });
    await write("First line");
    await change([first, second]);
    expect({
      same: staged().querySelector("textarea") === box,
      focused: document.activeElement === box,
      body: box?.value,
      rail: rail(),
    }).toStrictEqual({
      same: true,
      focused: true,
      body: "First line",
      rail: ["2 emails for you"],
    });
  });

  it("keeps focus through keyboard dismissal, Undo and the last mail, whose card says what became of it all", async () => {
    const [first, second] = pair();
    const meeting = briefMeeting("4", "Standup");
    await openHome({
      items: [first, meeting, second],
      item: first.id,
      brief: canMake,
    });
    await keyboard(buttonIn(mailOf(first.id), "Dismiss"));
    const next = document.activeElement === toggle(mailOf(second.id));
    await keyboard(buttonIn(mailOf(first.id), "Undo: Renewal contract"));
    expect({
      next,
      back: document.activeElement === toggle(mailOf(first.id)),
      unfolded: unfolded(),
    }).toStrictEqual({ next: true, back: true, unfolded: ["true", "false"] });
    await keyboard(buttonIn(mailOf(first.id), "Dismiss"));
    await keyboard(buttonIn(mailOf(second.id), "Dismiss"));
    expect({
      rows: rail(),
      progress: progress(),
      focused: document.activeElement?.textContent,
    }).toStrictEqual({
      rows: ["2 emails for you", "Standup"],
      progress: "2 emails dismissed",
      focused: "2 emails dismissed",
    });
  });

  it.each(["Send", "Dismiss"])(
    "keeps a single urgent mail's row and receipt after %s",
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
        ? send(staged())
        : press(buttonIn(staged(), action)));
      const row = document.querySelector<HTMLElement>("[data-home-row]");
      const receipt = staged();
      expect({
        urgent,
        id: row?.dataset.homeRow,
        stage: row?.dataset.homeRowStage,
        receipt: receipt.dataset.homeItem,
        undo: buttonIn(receipt, "Undo") !== undefined,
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
    }
  );

  it("keeps a mail marked done as a line where it stood, and opens it there again with Undo", async () => {
    const first = briefReply("1", "Confirm the delivery", { priority: 1 });
    const second = briefReply("2", "Send the contract");
    await openHome({ items: [first, second], brief: canMake });

    await press(buttonIn(mailOf(first.id), "Mark done"));
    const done = [
      mailOf(first.id).querySelector("button")?.textContent,
      mailOf(first.id).textContent.startsWith("Marked done · Renewal contract"),
      ...unfolded(),
    ];
    await press(buttonIn(mailOf(first.id), "Undo: Renewal contract"));
    expect({ done, undone: unfolded() }).toStrictEqual({
      done: ["Undo", true, undefined, "true"],
      undone: ["true", "false"],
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
    const original = buttonIn(staged(), "Original email");
    await press(original);
    const [link] = staged().querySelectorAll("a");
    expect({
      before,
      opened: asked.opened,
      whole: staged().textContent.includes("The dock closes at four."),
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

  it("reads an email once for the visit however often it is opened, and again only when the conversation went on", async () => {
    const mail = briefReply("1", "Confirm delivery");
    const other = briefReply("2", "Another");
    const { asked, change, leave, comeBack } = await openHome({
      items: [mail, other],
      item: mail.id,
      brief: canMake,
      // Cut where core stopped reading: said however short the text is.
      originals: { [mail.id]: { text: "The dock closes.", truncated: true } },
    });
    await pickRow(other.id);
    const unopened = asked.opened.length;
    await press(buttonIn(mailOf(mail.id), "Original email"));
    await leave();
    await comeBack();
    await pickRow(mail.id);
    await press(buttonIn(mailOf(mail.id), "Original email"));
    const again = {
      opened: asked.opened.length,
      text: staged().textContent.includes("The dock closes."),
      goesOn: staged().textContent.includes(
        "This email goes on. Open it in your mailbox to read the rest."
      ),
    };
    await change([{ ...mail, state: "state-2" }, other]);
    expect({ unopened, again, opened: asked.opened }).toStrictEqual({
      unopened: 0,
      again: { opened: 1, text: true, goesOn: true },
      opened: [
        { itemId: mail.id, state: "state-1" },
        { itemId: mail.id, state: "state-2" },
      ],
    });
  });

  it("asks once for an email wanted twice at once", async () => {
    const asked: unknown[] = [];
    const core = tabOn({
      home: {
        originalEmail: async (input: unknown) => {
          asked.push(input);
          return await Promise.resolve({
            text: "All of it.",
            truncated: false,
          });
        },
      },
    });
    await Promise.all([
      readOriginal(core, "brief:1", "state-1"),
      readOriginal(core, "brief:1", "state-1"),
    ]);
    expect({
      asked,
      kept: keptOriginal(core, "brief:1", "state-1")?.text,
    }).toStrictEqual({
      asked: [{ itemId: "brief:1", state: "state-1" }],
      kept: "All of it.",
    });
  });

  it("never shows the next person an email the one before them read, and tries again for one that couldn't be read", async () => {
    const mail = briefReply("1", "Confirm delivery");
    const other = briefReply("2", "Another");
    await openHome({
      items: [mail],
      brief: canMake,
      originals: { [mail.id]: { text: "The dock closes.", truncated: false } },
    });
    await press(buttonIn(staged(), "Original email"));
    const theirs = staged().textContent.includes("The dock closes.");
    closeHome();
    const { asked, leave, comeBack } = await openHome({
      items: [mail, other],
      item: mail.id,
      who: { ...person, userId: "user-2" },
      brief: canMake,
    });
    await press(buttonIn(mailOf(mail.id), "Original email"));
    const own = staged().textContent.includes("The dock closes.");
    await leave();
    await comeBack();
    await pickRow(mail.id);
    await press(buttonIn(mailOf(mail.id), "Original email"));
    expect({ theirs, own, opened: asked.opened.length }).toStrictEqual({
      theirs: true,
      own: false,
      opened: 2,
    });
  });

  it("shows the start of an email that can't be read whole, and says so", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      snippet: "Can you deliver on Friday?",
    });
    await openHome({ items: [mail], brief: canMake });
    await press(buttonIn(staged(), "Original email"));
    expect(staged().textContent).toContain("Can you deliver on Friday?");
    expect(staged().textContent).toContain(
      "Only the start of this email can be shown here."
    );
  });

  it("moves a name to another line from the menu on it, holds Send once the last one left To, and takes one person off", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      prepared: preparedReply({
        recipients: {
          to: ["lena@client.test"],
          cc: ["kim@client.test", "sam@client.test", "eva@client.test"],
          bcc: [],
        },
      }),
    });
    const { asked } = await openHome({ items: [mail], brief: canMake });
    await choose("lena@client.test", "Move to Bcc");
    const moved = {
      focused: document.activeElement?.textContent,
      to: people(staged(), "To"),
      why: whyHeld(),
    };
    await choose("kim@client.test", "Move to To");
    await choose("sam@client.test", "Remove");
    await send(staged());
    expect({ moved, to: asked.replies[0]?.recipients }).toStrictEqual({
      moved: {
        focused: "lena@client.test",
        to: [],
        why: "Add someone to send it to first.",
      },
      to: {
        to: ["kim@client.test"],
        cc: ["eva@client.test"],
        bcc: ["lena@client.test"],
      },
    });
  });

  it("sends to the people the person chose, on the lines they opened", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      prepared: preparedReply({
        recipients: { to: ["lena@client.test"], cc: [], bcc: [] },
      }),
    });
    const { asked } = await openHome({ items: [mail], brief: canMake });
    await press(buttonIn(staged(), "+ Cc"));
    await press(buttonIn(staged(), "+ Bcc"));
    const lines = {
      cc: line(staged(), "Cc") !== null,
      bcc: line(staged(), "Bcc") !== null,
      caret: document.activeElement?.getAttribute("aria-label"),
    };
    await type(staged(), "Cc", "Sam Klein <sam@client.test>; kim@client.test");
    await type(staged(), "Bcc", "archive@client.test");
    await send(staged());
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
      await press(buttonIn(staged(), `+ ${name}`));
      await type(staged(), name, "", "Escape");
      const closed = people(staged(), name);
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
      const row = line(staged(), name);
      const after = {
        open: row !== null && row.closest("[inert]") === null,
        people: people(staged(), name),
        told: staged().textContent.includes(
          "New in this conversation: kim@client.test. They get your reply too."
        ),
      };
      await send(staged());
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

  it.each([
    {
      did: "took Cc off",
      act: async () => {
        await press(buttonIn(staged(), "Remove Cc and all recipients"));
      },
      keeps: [],
    },
    {
      did: "wrote in the reply",
      act: async () => {
        await write("Friday, then.");
      },
      keeps: ["sam@client.test"],
    },
  ])(
    "sends to exactly whom it went to as the person $did once a newer draft goes to more people, and names those",
    async ({ act: edit, keeps }) => {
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
      await edit();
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
      const told = staged().textContent.includes(
        "New in this conversation: kim@client.test. Add them if they should get your reply."
      );
      const cc = people(staged(), "Cc");
      await send(staged());
      expect({
        told,
        cc,
        sent: asked.replies.map(({ recipients }) => recipients),
      }).toStrictEqual({
        told: true,
        cc: keeps,
        sent: [{ to: ["lena@client.test"], cc: keeps, bcc: [] }],
      });
    }
  );

  it("says under its line what is wrong with an address, and holds Send until it is put right", async () => {
    const mail = briefReply("1", "Confirm delivery", {
      prepared: preparedReply(),
    });
    await openHome({ items: [mail], brief: canMake });
    const note = () => {
      const field = line(staged(), "To")?.querySelector("input");
      const id = field?.getAttribute("aria-describedby");
      return {
        invalid: field?.getAttribute("aria-invalid"),
        says:
          id === null || id === undefined
            ? undefined
            : document.querySelector(`[id="${id}"]`)?.textContent,
        off: isOff(buttonIn(staged(), "Send")),
      };
    };
    await type(staged(), "To", "sam@client");
    const wrong = note();
    await press(buttonIn(staged(), "Edit sam@client"));
    const field = line(staged(), "To")?.querySelector("input");
    const edited = {
      value: field?.value,
      focused: document.activeElement === field,
    };
    await type(staged(), "To", "sam@client.test");
    const right = { people: people(staged(), "To"), off: note().off };
    await press(buttonIn(staged(), "Remove sam@client.test"));
    await press(buttonIn(staged(), "Remove lena@client.test"));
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
      await press(buttonIn(staged(), "+ Cc"));
      await type(staged(), "Cc", "", key);
      const left = line(staged(), "Cc");
      expect({
        open: left !== null && left.closest("[inert]") === null,
        focused: document.activeElement?.textContent,
      }).toStrictEqual({ open: false, focused: "+ Cc" });
    }
  );

  it("leaves focus on what is left of a single mail dealt with from the keyboard", async () => {
    const mail = briefReply("1", "Confirm the delivery");
    await openHome({ items: [mail], brief: canMake });
    await keyboard(buttonIn(staged(), "Dismiss"));
    expect(document.activeElement?.textContent).toBe(
      "Dismissed · Renewal contract"
    );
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
    const initial = marked();
    const box = staged().querySelector("textarea");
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
    expect({ initial, clicked, remaining: marked() }).toStrictEqual({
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
      remaining: marked(),
      canRewrite: afterTab.includes("Rewrite"),
      held: isOff(buttonIn(staged(), "Send")),
    }).toStrictEqual({
      canRewrite: true,
      selected: "[start date]",
      remaining: ["[start date]"],
      held: true,
    });
    await replace("Monday");
    expect({
      remaining: marked(),
      leaves: tab(),
      held: isOff(buttonIn(staged(), "Send")),
    }).toStrictEqual({ remaining: [], leaves: true, held: false });
    await press(buttonIn(staged(), "Signature included"));
    await press(buttonIn(staged(), "No signature"));
    await send(staged());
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
    await send(staged());
    const full = new File(
      [new Uint8Array(attachmentLimits.totalBytes)],
      "full.txt",
      { type: "text/plain" }
    );
    await pickFiles(staged(), full, notes("more.txt"));
    expect(whyHeld()).toContain("2.75 MiB");
    expect(asked.uploads.map((file) => file.name)).toStrictEqual(["full.txt"]);
    expect(isOff(buttonIn(staged(), "Send anyway"))).toBeTruthy();
    await press(buttonIn(staged(), "Remove full.txt"));
    await press(buttonIn(staged(), "Retry uploading more.txt"));
    expect(whyHeld()).toBeUndefined();
    await send(staged(), "Send anyway");
    expect(asked.replies[1]).toMatchObject({
      attachmentIds: ["file-2"],
      anyway: true,
    });
  });

  it("uploads smaller files picked alongside and after an oversized file", async () => {
    const [first] = pair();
    const { asked } = await openHome({ items: [first], brief: canMake });
    await pickFiles(
      staged(),
      new File([new Uint8Array(attachmentLimits.fileBytes + 1)], "large.pdf"),
      notes("small.txt")
    );
    await pickFiles(staged(), notes("more.md"));
    expect(whyHeld()).toContain("2.75 MiB");
    expect(asked.uploads).toMatchObject([
      { name: "small.txt", type: "text/plain" },
      { name: "more.md", type: "text/markdown" },
    ]);
    expect(isOff(buttonIn(staged(), "Send"))).toBeTruthy();
    await press(buttonIn(staged(), "Remove large.pdf"));
    expect(isOff(buttonIn(staged(), "Send"))).toBeFalsy();
  });

  it("keeps attached files removable after clearing the reply", async () => {
    const [first] = pair();
    const { asked } = await openHome({ items: [first], brief: canMake });
    await pickFiles(staged(), notes("notes.txt"));
    await write("");
    await press(buttonIn(staged(), "Remove notes.txt"));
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
    await pickFiles(staged(), notes("cancel.txt"));
    expect(whyHeld()).toContain("finish uploading");
    await press(buttonIn(staged(), "Remove cancel.txt"));
    await release(gate);
    expect(asked.removed).toMatchObject([{ attachmentId: "file-1" }]);
    expect(whyHeld()).toBeUndefined();
    await send(staged());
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
      off: isOff(buttonIn(staged(), "Send")),
      why: whyHeld(),
      gap: staged().querySelector("mark")?.textContent,
      ask: staged().textContent.includes("What does the yearly plan cost?"),
    };

    await write("The price is €400. See [our deck](https://a.test).");
    await pickRow(other.id);
    await pickRow(mail.id);
    const free = {
      off: isOff(buttonIn(staged(), "Send")),
      kept: staged().querySelector("textarea")?.value,
    };
    await send(draftRows()[0] ?? staged());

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
      expect(buttonIn(staged(), "Send")).toBeUndefined();
      await press(buttonIn(staged(), "Answer in chat"));
      const { words, quoted } = chatAsks();
      expect(words).toBe("Help me answer this mail.");
      expect(quoted).toContain(ask);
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

    await write("10% it is.");
    await press(buttonIn(staged(), "Counteroffer"));
    const other = {
      body: replyText(),
      pressed: buttonIn(staged(), "Counteroffer")?.getAttribute("aria-pressed"),
    };
    await write("5% is our best.");
    await press(buttonIn(staged(), "Approve"));
    const back = replyText();
    await press(buttonIn(staged(), "Counteroffer"));
    await send(staged());
    await press(buttonIn(mailOf(invite.id), "Decline"));
    await send(mailOf(invite.id));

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
      why: staged().querySelector('[role="alert"]')?.textContent,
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

    const offered = buttonIn(staged(), "Send anyway") !== undefined;
    await send(staged());
    const taken = staged().querySelector('[role="alert"]')?.textContent;
    await send(staged(), "Send anyway");

    expect({
      offered,
      taken,
      unknown: staged().querySelector('[role="alert"]')?.textContent,
      rewrite: buttonIn(staged(), "Rewrite"),
      off: isOff(buttonIn(staged(), "Send")),
      again: buttonIn(staged(), "Send anyway"),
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
    await send(staged());
    const hadAnyway = buttonIn(staged(), "Send anyway") !== undefined;

    await change([
      { ...first, prepared: preparedReply({ revision: "rev-2" }) },
    ]);
    const afterSlot = {
      anyway: buttonIn(staged(), "Send anyway"),
      alert: staged().querySelector('[role="alert"]')?.textContent,
      body: staged().querySelector("textarea")?.value,
    };

    await send(staged());
    const blockedOnRev2 = isOff(buttonIn(staged(), "Send"));
    await change([
      { ...first, prepared: preparedReply({ revision: "rev-3" }) },
    ]);

    expect({
      hadAnyway,
      afterSlot,
      blockedOnRev2,
      afterUnknown: {
        off: isOff(buttonIn(staged(), "Send")),
        alert: staged().querySelector('[role="alert"]')?.textContent,
        body: staged().querySelector("textarea")?.value,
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

    await send(staged());
    const why = staged().querySelector('[role="alert"]')?.textContent;
    await send(staged(), "Send anyway");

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
    await send(staged());
    await vi.waitFor(() => {
      expect(staged().textContent).toContain(ask);
    });
    expect(staged().textContent).not.toMatch(
      /Tuesday works|Check it before you send it/u
    );
    expect(staged().querySelector("textarea")).toBeNull();
    await press(buttonIn(staged(), "Answer in chat"));
    const { quoted } = chatAsks();
    expect(quoted).toContain(ask);
    expect(quoted).not.toContain("Tuesday works.");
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
    await send(staged());
    await vi.waitFor(() => {
      expect(staged().textContent).toContain(
        "This conversation changed since you wrote your reply."
      );
    });
    await send(staged());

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

  it("prepares every mail as Home opens, a few at a time, with nothing pressed", async () => {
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
    await vi.waitFor(() => {
      expect(draftRows()).toHaveLength(5);
    });

    expect({
      offered: buttonIn(document, "Prepare reply"),
      prepares: asked.prepares,
    }).toStrictEqual({
      offered: undefined,
      prepares: [
        { itemIds: ids.slice(0, 3), ahead: true },
        { itemIds: ids.slice(3), ahead: true },
      ],
    });
  });

  it("prepares the mail a person goes to at once, while others are on their way", async () => {
    const mails = ["1", "2", "3", "4", "5", "6", "7"].map((id) =>
      briefReply(id, `Mail ${id}`, { priority: Number(id) })
    );
    const ids = mails.map(({ id }) => id);
    const held = Promise.withResolvers<null>();
    const { asked } = await openHome({
      items: mails,
      brief: canMake,
      beforePrepare: held.promise,
      drafts: Object.fromEntries(
        ids.map((id) => [id, preparedReply({ revision: id })])
      ),
    });
    await pickRow(ids[5] ?? "");
    const meanwhile = [...asked.prepares];
    await act(async () => {
      held.resolve(null);
      await held.promise;
    });
    await vi.waitFor(() => {
      expect(draftRows()).toHaveLength(7);
    });

    expect({ meanwhile, after: asked.prepares.slice(2) }).toStrictEqual({
      meanwhile: [
        { itemIds: ids.slice(0, 3), ahead: true },
        { itemIds: [ids[5]], ahead: true },
      ],
      after: [{ itemIds: [ids[6], ids[3], ids[4]], ahead: true }],
    });
  });

  it("leaves a mail that got nothing to the person, rather than ask the same again", async () => {
    const first = briefReply("1", "First", { priority: 1 });
    const second = briefReply("2", "Second");
    const { asked } = await openHome({
      items: [first, second],
      brief: canMake,
      unmade: { [first.id]: ["retryable"] },
      drafts: { [first.id]: preparedReply() },
    });
    await press(buttonIn(staged(), "Prepare reply"));

    expect({
      sendable: buttonIn(staged(), "Send") !== undefined,
      prepares: asked.prepares,
    }).toStrictEqual({
      sendable: true,
      prepares: [
        { itemIds: [first.id, second.id], ahead: true },
        { itemIds: [first.id], ahead: false },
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
    // Home asks for it as it opens, so the clock is held before.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { asked } = await openHome({
      items: mails,
      brief: canMake,
      unmade: { [last]: ["preparing"] },
      drafts: { [last]: preparedReply({ revision: "4" }) },
    });
    await pickRow(last);
    const waiting = {
      busy: staged().textContent.includes("Preparing your reply…"),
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
    await press(buttonIn(staged(), "Prepare reply"));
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

  it("prepares no more by itself once the day's share is spent, but the mail a person asks for", async () => {
    const mails = ["1", "2", "3", "4"].map((id) =>
      briefReply(id, `Mail ${id}`, { priority: Number(id) })
    );
    const ids = mails.map(({ id }) => id);
    const { asked } = await openHome({
      items: mails,
      brief: canMake,
      paused: true,
      drafts: { [ids[0] ?? ""]: preparedReply() },
    });
    const unprepared = buttonIn(staged(), "Send");
    await press(buttonIn(staged(), "Prepare reply"));

    expect({
      unprepared,
      ready: isOff(buttonIn(staged(), "Send")),
      prepares: asked.prepares,
    }).toStrictEqual({
      unprepared: undefined,
      ready: false,
      prepares: [
        { itemIds: ids.slice(0, 3), ahead: true },
        { itemIds: [ids[0]], ahead: false },
      ],
    });
  });

  it("tries again for a mail the person goes to after the day's share was spent, and for the rest once there is room", async () => {
    const mails = ["1", "2", "3", "4"].map((id) =>
      briefReply(id, `Mail ${id}`, { priority: Number(id) })
    );
    const ids = mails.map(({ id }) => id);
    const { asked, resume } = await openHome({
      items: mails,
      brief: canMake,
      paused: true,
      drafts: Object.fromEntries(
        ids.map((id) => [id, preparedReply({ revision: id })])
      ),
    });
    await pickRow(ids[1] ?? "");
    const offered = buttonIn(staged(), "Prepare reply") !== undefined;
    const spent = [...asked.prepares];
    resume();
    await pickRow(ids[2] ?? "");
    await vi.waitFor(() => {
      expect(asked.prepares).toHaveLength(4);
    });

    expect({ offered, spent, after: asked.prepares.slice(2) }).toStrictEqual({
      offered: true,
      spent: [
        { itemIds: ids.slice(0, 3), ahead: true },
        { itemIds: [ids[1]], ahead: true },
      ],
      after: [
        { itemIds: [ids[2]], ahead: true },
        { itemIds: [ids[3], ids[0], ids[1]], ahead: true },
      ],
    });
  });

  it("asks for no more by itself once preparing fails, and goes on with the rest after the first reply that comes", async () => {
    const mails = Array.from({ length: 12 }, (_, index) =>
      briefReply(String(index + 1), `Mail ${String(index + 1)}`, {
        priority: index + 1,
      })
    );
    const ids = mails.map(({ id }) => id);
    const { asked, mend } = await openHome({
      items: mails,
      brief: canMake,
      down: ["prepareCards"],
      drafts: Object.fromEntries(
        ids.map((id) => [id, preparedReply({ revision: id })])
      ),
    });
    const opened = {
      offered: offersToPrepare(),
      prepares: [...asked.prepares],
    };
    // One of those that failed together is left to the person; one never
    // asked for is tried once as they open it.
    const failed = await pickRow(ids[1] ?? "");
    const failedBefore = {
      offered: offersToPrepare(failed),
      prepares: asked.prepares.slice(1),
    };
    await pickRow(ids[5] ?? "");
    await pickRow(ids[1] ?? "");
    const tried = await pickRow(ids[5] ?? "");
    const neverAsked = {
      offered: offersToPrepare(tried),
      prepares: asked.prepares.slice(1),
    };
    mend("prepareCards");
    await press(buttonIn(tried, "Prepare reply"));
    await vi.waitFor(() => {
      expect(asked.prepares).toHaveLength(6);
    });

    const after = asked.prepares.slice(2);
    expect({ opened, failedBefore, neverAsked }).toStrictEqual({
      opened: {
        offered: true,
        prepares: [{ itemIds: ids.slice(0, 3), ahead: true }],
      },
      failedBefore: { offered: true, prepares: [] },
      neverAsked: {
        offered: true,
        prepares: [{ itemIds: [ids[5]], ahead: true }],
      },
    });
    expect(after[0]).toStrictEqual({ itemIds: [ids[5]], ahead: false });
    // The rest come a few at a time, each once, without those that failed.
    expect(
      after
        .slice(1)
        .flatMap(({ itemIds }) => itemIds)
        .toSorted()
    ).toStrictEqual([...ids.slice(3, 5), ...ids.slice(6)].toSorted());
    expect(after).toHaveLength(4);
  });

  it("asks for no more by itself while a mailbox is out of reach, and goes on with the rest once it answers", async () => {
    const mails = Array.from({ length: 12 }, (_, index) =>
      briefReply(String(index + 1), `Mail ${String(index + 1)}`, {
        priority: index + 1,
      })
    );
    const ids = mails.map(({ id }) => id);
    const first = ids.slice(0, 3);
    const { asked } = await openHome({
      items: mails,
      brief: canMake,
      unmade: Object.fromEntries(first.map((id) => [id, ["unavailable"]])),
      drafts: Object.fromEntries(
        ids.map((id) => [id, preparedReply({ revision: id })])
      ),
    });
    const opened = {
      offered: offersToPrepare(),
      prepares: [...asked.prepares],
    };
    // The mailbox answers again.
    await press(buttonIn(staged(), "Prepare reply"));
    await vi.waitFor(() => {
      expect(asked.prepares).toHaveLength(5);
    });

    const [byHand, ...rest] = asked.prepares.slice(1);
    expect({ opened, byHand, asks: rest.length }).toStrictEqual({
      opened: { offered: true, prepares: [{ itemIds: first, ahead: true }] },
      byHand: { itemIds: [ids[0]], ahead: false },
      asks: 3,
    });
    expect(rest.flatMap(({ itemIds }) => itemIds).toSorted()).toStrictEqual(
      ids.slice(3).toSorted()
    );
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
    expect(buttonIn(staged(), "Answer in chat")).toBeUndefined();
    expect(buttonIn(staged(), "Send")).toBeUndefined();
    const before = [...asked.followUps];
    // All of it, IDs too, with nothing pressed first.
    const exact = staged().querySelector("pre")?.textContent;
    const where = document.querySelector(
      `[id="${buttonIn(staged(), "Move to Won")?.getAttribute("aria-describedby") ?? ""}"]`
    )?.textContent;
    await press(buttonIn(staged(), "Move to Won"));

    expect({
      before,
      exact,
      where,
      followUps: asked.followUps,
      done: isOff(buttonIn(staged(), "Done")),
      still: staged().dataset.homeItem,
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
    await press(buttonIn(staged(), "Copy"));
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
      off: isOff(buttonIn(staged(), "Send")),
      why: whyHeld(),
      to: people(staged(), "To"),
      cc: people(staged(), "Cc"),
    };

    expect({
      first,
      second: whyHeld(await pickRow(unread.id)),
    }).toStrictEqual({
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

  it("asks in the chat about the reply as it stands: the question alone is the person's, all of the mail and the reply a quote", async () => {
    const mail = briefReply("1", "Send the contract", {
      subject: "Renewal, see a.example/x",
      prepared: preparedReply({ reply: "Hi Lena,\n\nAttached." }),
    });
    await openHome({ items: [mail], brief: canMake, models: ["claude"] });
    await press(await rareAction(staged(), "Adjust in chat"));

    expect(chatAsks()).toStrictEqual({
      words: "Help me adjust my reply.",
      quoted: [
        "About: Lena de Vries · Renewal, see a.example/x",
        "Lena asks you to send the signed PDF before Friday.",
        "This is my reply so far:",
        "Hi Lena,",
        "Attached.",
      ].join("\n\n"),
    });
  });
});
