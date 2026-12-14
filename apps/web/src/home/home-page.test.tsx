// @vitest-environment happy-dom
import type { BrainContestedFact } from "@grasp-os/shared/brain-memories";
import type { WaitingItem } from "@grasp-os/shared/waiting";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { setActiveChat } from "../chat/active-chat.ts";
import { typeInPrompt } from "../chat/test-typing.ts";
import { formatDateTime, formatTime } from "../format.ts";
import { frameChanged } from "../frame/frame-read.ts";
import { untilGone, untilShown } from "../test-dom.ts";
import {
  admin,
  appMessage,
  at,
  heldAction,
  heldWrite,
  person,
} from "./home-fixtures.ts";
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
// settles nothing, and its source's mark naming whose it is; a held
// write's yes only for what the person was shown, through what it came
// by, naming its exact input, and why it waits said through a refusal; a
// refusal said at the card's foot (beside Undo once it left), and pressed
// again, tried again; Undo after a snooze or marking done, never after a
// verdict; a card that left kept in its place, saying in a word what
// became of it and when, its row ticked; one row the current one, that of
// the card looked at; Ask in chat, which never takes the place of the
// person's draft but offers its question above it, and offers nothing
// while the chat is off for want of an AI provider; the count Home says and the sidebar's, the same through
// all of it; and a clear day, with what waits for later and Bring back.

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

/** Noon `days` after the fixtures' day, by this machine's calendar, whatever its zone. */
const localNoon = (days: number): string => {
  const day = new Date(at);
  return new Date(
    day.getFullYear(),
    day.getMonth(),
    day.getDate() + days,
    12
  ).toISOString();
};
/** The fixtures' day, as Home writes a date on this machine's calendar. */
const localDay = new Date(at).toLocaleDateString("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
});

/** The chat's box, and the drafts it keeps: a chat's, and the person's next chat's. */
const newChat = "new.chat";
const draftKey = (chat: string): string => `grasp.chat.draft.user-1.${chat}`;
const saveDraft = (chat: string, text: string): void => {
  localStorage.setItem(draftKey(chat), JSON.stringify({ text, mentions: [] }));
};
/** Whether `chat`'s kept draft reads `text`. */
const draftHas = (chat: string, text: string): boolean =>
  localStorage.getItem(draftKey(chat))?.includes(JSON.stringify(text)) ?? false;
/** Whether what a screen reader is told politely includes `text`. */
const statusSays = (text: string): boolean =>
  [...document.querySelectorAll('output, [role="status"]')].some((each) =>
    each.textContent.includes(text)
  );
const chatBox = (): string =>
  document.querySelector('[role="textbox"]')?.textContent ?? "";
/** Types `text` into the chat's box, in place of what it held, as a person would. */
const typeInChat = async (text: string): Promise<void> => {
  await act(async () => {
    const into = document.querySelector('[role="textbox"]');
    if (into === null) {
      throw new Error("No chat box");
    }
    into.replaceChildren();
    typeInPrompt(into, text);
    await Promise.resolve();
  });
};
/** Sends what the chat's box holds. */
const sendChat = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector('[role="textbox"]')
      ?.closest("form")
      ?.requestSubmit();
    await Promise.resolve();
  });
};
/** The line above the chat's box that offers a question asked over a draft. */
const offerLine = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-slot="ask-offer"]');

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

/**
 * What a control that can't be pressed says when focus comes to it by the
 * keyboard: the tooltip it is described by, as a screen reader hears it.
 */
const reasonOnFocus = async (control: HTMLElement | undefined) => {
  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
    );
    control?.focus();
    await Promise.resolve();
  });
  return await vi.waitFor(() => {
    const id = control?.getAttribute("aria-describedby") ?? "";
    const tip = document.querySelector(`[role="tooltip"][id="${id}"]`);
    if (tip === null) {
      throw new Error("No tooltip describes it yet");
    }
    return tip.textContent;
  });
};

/** The test's day, at noon where it runs: the clock the page and core's fake read. */
const onTheDay = () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 17, 12));
};

/** The one line under the brief's heading, where it says where the brief stands. */
const briefLine = (): string | undefined =>
  document.querySelector("[aria-labelledby$='-title'] > p")?.textContent.trim();

/** The brief's one line, once the section has read what it says. */
const untilLine = async (): Promise<string | undefined> => {
  await untilShown("[aria-labelledby$='-title'] > p");
  return briefLine();
};

/** What the brief's section says politely to a screen reader. */
const briefSaid = (): string | undefined =>
  document
    .querySelector("[aria-labelledby$='-title'] > output[aria-live='polite']")
    ?.textContent.trim();

/** Turns off the one app the brief reads, in Preferences, and closes it. */
const chooseNoApp = async () => {
  await press(buttonIn(document, "Preferences"));
  await press(
    document.querySelector<HTMLElement>(
      '[role="dialog"] [role="switch"][aria-checked="true"]'
    ) ?? undefined
  );
  await press(
    buttonIn(
      document.querySelector<HTMLElement>('[role="dialog"]') ?? document,
      "Done"
    )
  );
};

/** The element whose id is `id`. */
const byId = (id: string): Element | null =>
  document.querySelector(`[id="${id}"]`);

/** What a card is named by: its title, and once it left, what became of it. */
const nameOf = (id: string): string =>
  (card(id).querySelector("section")?.getAttribute("aria-labelledby") ?? "")
    .split(" ")
    .map((each) => byId(each)?.textContent ?? "")
    .join(" ");

/** What a card's head says became of it. */
const resultOf = (id: string): string => {
  const ids = card(id)
    .querySelector("section")
    ?.getAttribute("aria-labelledby");
  return byId(ids?.split(" ")[1] ?? "")?.textContent ?? "";
};

/** The mark by a card's title. */
const markOf = (id: string): string =>
  card(id).querySelector("section > div > span > span")?.innerHTML ?? "";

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

/** Acme's status, which two of the person's own memories disagree on. */
const disagreement: BrainContestedFact = {
  about: {
    entity: { store: "own", id: "e-acme" },
    kind: "customer",
    name: "Acme",
    unreadable: false,
    borrowed: false,
  },
  attribute: "status",
  sides: ["active", "churned"].map((value) => ({
    id: `m-${value}`,
    store: "own",
    about: "e-acme",
    type: "fact",
    attribute: "status",
    object: null,
    value,
    statement: `Acme is ${value}`,
    quote: null,
    source: null,
    yours: true,
    learnedAt: at,
    endedAt: null,
    confirmed: null,
    contested: true,
    validFrom: null,
    validUntil: null,
  })),
  more: false,
};

/** The first run's scene: its plate, or its layers while it plays or rests. */
const scene = () =>
  [
    ...document.querySelectorAll<HTMLImageElement>(
      "[data-slot='first-run-hero'] img"
    ),
  ].map((image) => image.getAttribute("src"));

const plate = ["/first-run/home/sorted.webp"];

// The browser tells the scene it has come into view, when the test says.
const observeScene = () => {
  const enter = vi.fn<() => void>();
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      notify: ((entries: { isIntersecting: boolean }[]) => void) | undefined;
      constructor(notify: (entries: { isIntersecting: boolean }[]) => void) {
        this.notify = notify;
      }
      observe(element: Element) {
        if (element.matches("[data-slot='first-run-hero']")) {
          enter.mockImplementation(() => {
            this.notify?.([{ isIntersecting: true }]);
          });
        }
      }
      disconnect() {
        this.notify = undefined;
      }
    }
  );
  return enter;
};

/** Home's first run: a person with no account of their own yet. */
const firstRun = async () =>
  await openHome({
    items: [],
    who: admin,
    accounts: [{ scope: "shared", status: "active" }],
  });

/** Escape, from wherever focus is, and the dialog it closes gone. */
const escape = async () => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await untilGone('[role="dialog"]');
};

const focused = () => document.activeElement?.textContent.trim();

/** Opens Home's setup from the first run, once what it reads came. */
const openSetup = async () => {
  await press(buttonIn(document, "Set up Home"));
  await untilShown('[role="dialog"] section');
  await untilGone('[role="dialog"] [aria-busy="true"]');
};

/** The setup's parts by their titles, and each row's name and what ends it. */
const setup = () =>
  [...document.querySelectorAll('[role="dialog"] section')].map((part) => ({
    title: part.querySelector("h3")?.textContent,
    rows: [...part.querySelectorAll("[data-slot='item-content']")].map(
      (content) => [
        content.textContent,
        ...[...(content.nextElementSibling?.children ?? [])].map(
          (end) => end.textContent
        ),
      ]
    ),
  }));

/** The rows of the setup's part titled `title`. */
const rowsOf = (title: string) =>
  setup().find((part) => part.title === title)?.rows;

/** Toolkits only an admin connects, each asked for by someone. */
const toolkits = [
  "Asana",
  "Basecamp",
  "ClickUp",
  "Dropbox",
  "Figma",
  "GitHub",
].map((name) => ({
  id: name.toLowerCase(),
  name,
  source: "composio" as const,
  auth: "managed" as const,
}));

describe("Home", () => {
  afterEach(() => {
    closeHome();
    // A question sent from the chat opens the chat it made: none for the next.
    setActiveChat(undefined, "chat");
    localStorage.clear();
    sessionStorage.removeItem("grasp.home.sorted");
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("sets Home up in one dialog, the work account to connect as the person beside a shared one, then other apps, and starts personal sign-in for the chosen one", async () => {
    const { asked } = await openHome({
      items: [],
      who: admin,
      accounts: [{ scope: "shared", status: "active" }],
    });
    await openSetup();
    const parts = setup();
    await press(buttonIn(document, "Connect Microsoft 365"));
    await press(buttonIn(document, "Sign in to Microsoft 365"));
    expect({ parts, starts: asked.starts }).toStrictEqual({
      parts: [
        {
          title: "Work account",
          rows: [
            ["Google Workspace", "Connect"],
            ["Microsoft 365", "Connect"],
          ],
        },
        { title: "Connectors", rows: [] },
        // The shared account core lets them choose, by its provider here.
        { title: "Preferences", rows: [["google", ""]] },
      ],
      starts: [
        {
          provider: "microsoft",
          scope: "personal",
          returnTo: "/connectors/native:microsoft",
        },
      ],
    });
  });

  it("closes the setup on Escape with focus back on its button, and shows it afresh next time", async () => {
    const { asked } = await firstRun();
    await openSetup();
    await escape();
    const closed = {
      focus: focused(),
      dialog: document.querySelector('[role="dialog"]'),
    };
    await openSetup();
    expect({
      closed,
      again: setup().map(({ title }) => title),
      starts: asked.starts,
    }).toStrictEqual({
      closed: { focus: "Set up Home", dialog: null },
      again: ["Work account", "Connectors", "Preferences"],
      starts: [],
    });
  });

  it("puts focus back on Set up Home when the chosen account's sign-in is cancelled", async () => {
    const { asked } = await firstRun();
    await openSetup();
    await press(buttonIn(document, "Connect Microsoft 365"));
    const signIn = buttonIn(document, "Sign in to Microsoft 365") !== undefined;
    await escape();
    expect({
      signIn,
      focus: focused(),
      dialog: document.querySelector('[role="dialog"]'),
      starts: asked.starts,
    }).toStrictEqual({
      signIn: true,
      focus: "Set up Home",
      dialog: null,
      starts: [],
    });
  });

  it("shows the first run's scene finished at once under reduced motion, its layers never drawn", async () => {
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const result = media(query);
      if (query.includes("prefers-reduced-motion")) {
        Object.defineProperty(result, "matches", { value: true });
      }
      return result;
    });
    observeScene();
    await firstRun();
    const hero = document.querySelector("[data-slot='first-run-hero']");
    expect({
      hidden: hero?.getAttribute("aria-hidden"),
      shown: scene(),
    }).toStrictEqual({ hidden: "true", shown: plate });
  });

  it("shows the finished scene when a layer cannot decode", async () => {
    const enter = observeScene();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockRejectedValue(
      new Error("broken image")
    );
    await firstRun();
    const waiting = scene().length;
    await act(async () => {
      enter();
      await Promise.resolve();
    });
    expect({ waiting, shown: scene() }).toStrictEqual({
      waiting: 14,
      shown: plate,
    });
  });

  it("gives up on a stalled layer after five seconds, even if it decodes later", async () => {
    const enter = observeScene();
    const layer = Promise.withResolvers<boolean>();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(
      async () => {
        await layer.promise;
      }
    );
    await firstRun();
    vi.useFakeTimers();
    act(() => {
      enter();
      vi.advanceTimersByTime(4900);
    });
    const before = scene().length;
    act(() => {
      vi.advanceTimersByTime(200);
    });
    const given = scene();
    await act(async () => {
      layer.resolve(true);
      await layer.promise;
    });
    expect({ before, given, later: scene() }).toStrictEqual({
      before: 14,
      given: plate,
      later: plate,
    });
  });

  it("plays the scene once it comes into view, holds it at rest, and shows the finished plate on the next visit in the tab", async () => {
    const enter = observeScene();
    vi.spyOn(HTMLImageElement.prototype, "decode").mockImplementation(
      async () => {
        await Promise.resolve();
      }
    );
    await firstRun();
    await act(async () => {
      enter();
      await Promise.resolve();
    });
    const playing = scene().length;
    const tick = document.querySelector(
      "[data-slot='first-run-hero'] img[src$='/tick.webp']"
    );
    act(() => {
      tick?.dispatchEvent(new Event("animationend", { bubbles: true }));
    });
    const rested = scene().length;
    closeHome();
    await firstRun();
    expect({ playing, rested, next: scene() }).toStrictEqual({
      playing: 14,
      rested: 14,
      next: plate,
    });
  });

  it("opens the only offered suite's sign-in from the setup after disconnecting", async () => {
    const { asked } = await openHome({
      items: [],
      providers: ["google"],
      accounts: [{ scope: "personal", status: "disconnected" }],
    });
    await openSetup();
    await press(buttonIn(document, "Connect Google Workspace"));
    await press(buttonIn(document, "Sign in to Google Workspace"));
    expect(asked.starts).toStrictEqual([
      {
        provider: "google",
        scope: "personal",
        returnTo: "/connectors/native:google",
      },
    ]);
  });

  it("lists the person's other apps in the setup: their own account by its name, a shared one only as connected, and one whose access ran out as the Connectors page says it", async () => {
    await openHome({
      items: [],
      accounts: [
        { scope: "shared", status: "active" },
        {
          scope: "personal",
          status: "active",
          provider: "linear",
          source: "connector",
          accountName: "alex.smith@acme.test",
        },
        {
          scope: "shared",
          status: "active",
          provider: "slack",
          source: "composio",
          accountName: "ops@acme.test",
        },
        {
          scope: "personal",
          status: "needs_reauth",
          provider: "notion",
          source: "connector",
          accountName: "alex@acme.test",
        },
        {
          scope: "shared",
          status: "needs_reauth",
          provider: "asana",
          source: "composio",
        },
      ],
      apps: [
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
        { id: "slack", name: "Slack", source: "composio", auth: "managed" },
        { id: "notion", name: "Notion", source: "connector", auth: "managed" },
        { id: "asana", name: "Asana", source: "composio", auth: "managed" },
      ],
    });
    await openSetup();
    expect(setup()).toStrictEqual([
      {
        title: "Work account",
        rows: [
          ["Google Workspace", "Connect"],
          ["Microsoft 365", "Connect"],
        ],
      },
      {
        title: "Connectors",
        rows: [
          ["Linear", "alex.smith@acme.test"],
          ["Slack", "Connected"],
          ["Notion", "Sign in again"],
          ["Asana", "Waiting for an admin"],
        ],
      },
      {
        title: "Preferences",
        rows: [
          ["google", ""],
          ["linear · alex.smith@acme.test", ""],
          ["slack · ops@acme.test", ""],
        ],
      },
    ]);
  });

  it("signs in again from the setup to the very account whose access ran out", async () => {
    const { asked } = await openHome({
      items: [],
      accounts: [
        {
          scope: "personal",
          status: "needs_reauth",
          provider: "notion",
          source: "connector",
          accountName: "alex@acme.test",
        },
      ],
      apps: [
        { id: "notion", name: "Notion", source: "connector", auth: "managed" },
      ],
    });
    await openSetup();
    await press(buttonIn(document, "Sign in to Notion again"));
    await untilGone('[role="dialog"] section');
    const title = document.querySelector('[role="dialog"] h2')?.textContent;
    await press(buttonIn(document, "Sign in to Notion"));
    expect({ title, starts: asked.starts }).toStrictEqual({
      title: "Sign in to Notion again",
      starts: [
        {
          provider: "notion",
          scope: "personal",
          returnTo: "/connectors/connector:notion?again=1",
        },
      ],
    });
  });

  it("says an app needs the person when one of its accounts ran out beside one that works, as the Connectors page does, offering sign-in again where it is theirs", async () => {
    await openHome({
      items: [],
      accounts: [
        {
          scope: "shared",
          status: "active",
          provider: "linear",
          source: "connector",
        },
        {
          scope: "personal",
          status: "needs_reauth",
          provider: "linear",
          source: "connector",
          accountName: "alex@acme.test",
        },
        {
          scope: "personal",
          status: "active",
          provider: "notion",
          source: "connector",
          accountName: "alex@acme.test",
        },
        {
          scope: "shared",
          status: "needs_reauth",
          provider: "notion",
          source: "connector",
        },
        {
          scope: "personal",
          status: "active",
          provider: "miro",
          source: "connector",
          accountName: "alex@acme.test",
        },
        {
          scope: "personal",
          status: "needs_reauth",
          provider: "miro",
          source: "connector",
          accountName: "alex.smith@acme.test",
        },
      ],
      apps: [
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
        { id: "notion", name: "Notion", source: "connector", auth: "managed" },
        { id: "miro", name: "Miro", source: "connector", auth: "managed" },
      ],
    });
    await openSetup();
    expect(rowsOf("Connectors")).toStrictEqual([
      ["Linear", "Sign in again"],
      ["Notion", "Waiting for an admin"],
      ["Miro", "Sign in again"],
    ]);
  });

  it("tells an admin to connect again a shared toolkit whose access ran out, and to sign in again to a shared connector", async () => {
    await openHome({
      items: [],
      who: admin,
      accounts: [
        {
          scope: "shared",
          status: "needs_reauth",
          provider: "asana",
          source: "composio",
        },
        {
          scope: "shared",
          status: "needs_reauth",
          provider: "notion",
          source: "connector",
        },
      ],
      apps: [
        { id: "asana", name: "Asana", source: "composio", auth: "managed" },
        { id: "notion", name: "Notion", source: "connector", auth: "managed" },
      ],
    });
    await openSetup();
    expect(rowsOf("Connectors")).toStrictEqual([
      ["Asana", "Connect again"],
      ["Notion", "Sign in again"],
    ]);
  });

  it("recommends only what a member can connect, before the six places are filled", async () => {
    await openHome({
      items: [],
      apps: [
        ...toolkits,
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
      requests: [...toolkits.map(({ name }) => name), "Linear"],
    });
    await openSetup();
    expect(rowsOf("Connectors")).toStrictEqual([["Linear", "Connect"]]);
  });

  it("recommends six apps at most, the rest on Connectors", async () => {
    await openHome({
      items: [],
      who: admin,
      apps: [
        ...toolkits,
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
      requests: [...toolkits.map(({ name }) => name), "Linear"],
    });
    await openSetup();
    expect({
      rows: rowsOf("Connectors"),
      more: document
        .querySelector('[role="dialog"] a[href="/connectors"]')
        ?.textContent.trim(),
    }).toStrictEqual({
      rows: toolkits.map(({ name }) => [name, "Connect"]),
      more: "All connectors",
    });
  });

  it("connects another app from the setup in its own dialog, the setup closed", async () => {
    await openHome({
      items: [],
      apps: [
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
      requests: ["Linear"],
    });
    await openSetup();
    await press(buttonIn(document, "Connect Linear"));
    await untilGone('[role="dialog"] section');
    const dialogs = [...document.querySelectorAll('[role="dialog"]')];
    expect({
      dialogs: dialogs.length,
      title: dialogs[0]?.querySelector("h2")?.textContent,
    }).toStrictEqual({ dialogs: 1, title: "Connect Linear" });
  });

  it("says plainly why a sign-in could not start, and lets the person try again", async () => {
    const { asked } = await firstRun();
    await openSetup();
    await press(buttonIn(document, "Connect Microsoft 365"));
    await press(buttonIn(document, "Sign in to Microsoft 365"));
    const alert = await untilShown('[role="dialog"] [role="alert"]');
    const failure = alert.textContent;
    await press(buttonIn(document, "Sign in to Microsoft 365"));
    expect({ failure, starts: asked.starts.length }).toStrictEqual({
      failure: "Sign-in unavailable",
      starts: 2,
    });
  });

  it("says the person's apps didn't load when the first read of them fails, and reads them again when asked, keeping focus on Try again", async () => {
    const home = await openHome({
      items: [],
      accounts: [
        {
          scope: "personal",
          status: "active",
          provider: "linear",
          source: "connector",
          accountName: "alex.smith@acme.test",
        },
      ],
      apps: [
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
    });
    home.fail("list");
    await openSetup();
    const failed = {
      rows: rowsOf("Connectors"),
      more: document
        .querySelector('[role="dialog"] a[href="/connectors"]')
        ?.textContent.trim(),
    };
    const retry = buttonIn(
      document.querySelector('[role="dialog"]') ?? document,
      "Try again"
    );
    retry?.focus();
    await press(retry);
    await untilGone('[role="dialog"] [aria-busy="true"]');
    const stillFailing = {
      rows: rowsOf("Connectors"),
      focused: document.activeElement === retry,
    };
    home.mend("list");
    await press(retry);
    await untilGone('[role="dialog"] [aria-busy="true"]');
    expect({ failed, stillFailing, again: rowsOf("Connectors") }).toStrictEqual(
      {
        failed: {
          rows: [["This didn't load", "Try again"]],
          more: "All connectors",
        },
        stillFailing: {
          rows: [["This didn't load", "Try again"]],
          focused: true,
        },
        again: [["Linear", "alex.smith@acme.test"]],
      }
    );
  });

  it("reads the setup again for the person's new role, the dialog staying open", async () => {
    const home = await openHome({
      items: [],
      apps: [
        ...toolkits.slice(0, 1),
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
      requests: ["Asana", "Linear"],
    });
    await openSetup();
    const asMember = rowsOf("Connectors");
    await home.become(admin);
    await untilGone('[role="dialog"] [aria-busy="true"]');
    expect({ asMember, asAdmin: rowsOf("Connectors") }).toStrictEqual({
      asMember: [["Linear", "Connect"]],
      asAdmin: [
        ["Asana", "Connect"],
        ["Linear", "Connect"],
      ],
    });
  });

  it("keeps the recommendations shown when a later read of what people asked for fails", async () => {
    const home = await openHome({
      items: [],
      apps: [
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
      requests: ["Linear"],
    });
    await openSetup();
    const first = rowsOf("Connectors");
    await escape();
    home.fail("appRequests");
    await openSetup();
    expect({ first, again: rowsOf("Connectors") }).toStrictEqual({
      first: [["Linear", "Connect"]],
      again: [["Linear", "Connect"]],
    });
  });

  it("never shows one person's apps in another's setup, even when the other's first read fails", async () => {
    const home = await openHome({
      items: [],
      accounts: [
        {
          scope: "personal",
          status: "active",
          provider: "linear",
          source: "connector",
          accountName: "alex.smith@acme.test",
        },
      ],
      apps: [
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
    });
    await openSetup();
    const theirs = rowsOf("Connectors");
    await escape();
    await home.become({
      ...person,
      userId: "user-2",
      email: "user-2@acme.test",
      name: "Ben de Vries",
    });
    home.fail("list");
    await openSetup();
    expect({ theirs, next: rowsOf("Connectors") }).toStrictEqual({
      theirs: [["Linear", "alex.smith@acme.test"]],
      next: [["This didn't load", "Try again"]],
    });
  });

  it("keeps what the setup showed when a later read of the person's connections fails", async () => {
    const home = await openHome({
      items: [],
      accounts: [
        {
          scope: "personal",
          status: "active",
          provider: "linear",
          source: "connector",
          accountName: "alex.smith@acme.test",
        },
      ],
      apps: [
        { id: "linear", name: "Linear", source: "connector", auth: "managed" },
      ],
    });
    await openSetup();
    const first = setup();
    await escape();
    home.fail("list");
    await openSetup();
    expect({ first, again: setup() }).toStrictEqual({
      first: [
        {
          title: "Work account",
          rows: [
            ["Google Workspace", "Connect"],
            ["Microsoft 365", "Connect"],
          ],
        },
        { title: "Connectors", rows: [["Linear", "alex.smith@acme.test"]] },
        {
          title: "Preferences",
          rows: [["linear · alex.smith@acme.test", ""]],
        },
      ],
      again: first,
    });
  });

  it("saves which apps the brief reads as the person turns one on, naming the version it replaces", async () => {
    const { asked } = await openHome({
      items: [],
      who: admin,
      accounts: [{ scope: "shared", status: "active" }],
    });
    await openSetup();
    await press(
      [...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].find(
        (each) => each.getAttribute("aria-label") === "Read google"
      )
    );
    expect({
      saves: asked.saves,
      on: document
        .querySelector('[role="switch"][aria-label="Read google"]')
        ?.getAttribute("aria-checked"),
    }).toStrictEqual({
      saves: [
        {
          preferences: {
            enabledConnectionIds: ["connection-0"],
            focusRules: [],
            muteRules: [],
          },
          version: 0,
        },
      ],
      on: "true",
    });
  });

  it("lays out the person's day when they press for it: today's meetings, tomorrow's, mail that waits, then the rest, a line each, under one line of when it was made", async () => {
    onTheDay();
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
    });
    await untilLine();
    const before = briefLine();
    const saidBefore = briefSaid();
    await press(buttonIn(document, "Make a brief"));
    const brief = document.querySelector("[aria-labelledby$='-title']");
    expect({
      before,
      saidBefore,
      said: briefSaid() === briefLine(),
      again: buttonIn(document, "Make a new brief") !== undefined,
      after: /^Made .+ from your apps\.$/u.test(briefLine() ?? ""),
      groups: [...(brief?.querySelectorAll("section") ?? [])].map((group) => [
        group.querySelector("h3")?.textContent,
        ...[...group.querySelectorAll("li")].map((row) => [
          row.querySelector("time")?.textContent ?? null,
          row.querySelector("button")?.getAttribute("aria-label"),
        ]),
      ]),
      links: brief?.querySelectorAll("a").length,
    }).toStrictEqual({
      before: "No brief made today yet.",
      saidBefore: "",
      said: true,
      again: true,
      after: true,
      groups: [
        [
          "Today's meetings",
          [
            formatTime(new Date(2026, 10, 17, 23, 30)),
            "Ask in chat: prepare for “Quarterly review with Acme”, from Google Workspace",
          ],
        ],
        [
          "Tomorrow's meetings",
          [
            formatTime(new Date(2026, 10, 18, 9)),
            "Ask in chat: prepare for “Planning with Acme”, from Google Workspace",
          ],
        ],
        [
          "Waiting for your answer",
          [
            null,
            "Ask in chat: draft a reply to “Lena asks for the signed contract”, from Google Workspace",
          ],
        ],
        [
          "Also worth knowing",
          [
            null,
            "Ask in chat: plan a meeting about “Invoices are due Friday”, from Google Workspace",
          ],
        ],
      ],
      links: 0,
    });
  });

  it.each([
    [
      "a meeting's, with its words",
      "Ask in chat: prepare for “Quarterly review with Acme”, from Google Workspace",
      0,
      "From Google Workspace",
      () =>
        `Prepare me for the meeting “Quarterly review with Acme” (${formatDateTime(new Date(2026, 10, 17, 23, 30))}). Find what I need to know in my calendar and mail, and list it briefly.`,
    ],
    [
      "a mail's, with its mark",
      "Ask in chat: draft a reply to “Lena asks for the signed contract”, from Google Workspace",
      1,
      "Draft a reply",
      () =>
        "Draft a reply to the mail “Lena asks for the signed contract”. Find it in my mail and write a draft for me to check. Don't send anything.",
    ],
  ])(
    "puts %s question in the chat's box, whole, for the person to read and send, sending nothing; its tooltip one line, where from beside words, its words over a mark",
    async (_line, name, which, tip, expected) => {
      onTheDay();
      const { asked } = await openHome({
        items: [],
        models: ["model-1"],
        accounts: [{ scope: "personal", status: "active" }],
        briefReads: ["connection-0"],
      });
      await untilLine();
      await press(buttonIn(document, "Make a brief"));
      // The action in both its forms, by its name: the column shows one.
      const named = [...document.querySelectorAll("button")].filter(
        (each) => each.getAttribute("aria-label") === name
      );
      const tipped = await reasonOnFocus(named[which]);
      await press(named[which]);

      expect({
        tip: tipped,
        box: chatBox(),
        sent: asked.sent,
        chats: asked.watched,
      }).toStrictEqual({ tip, box: expected(), sent: [], chats: [] });
    }
  );

  it("takes a brief made yesterday for none today: no day, and Make a brief", async () => {
    onTheDay();
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
      madeOn: -1,
    });
    await untilLine();
    await press(buttonIn(document, "Make a brief"));
    const brief = document.querySelector("[aria-labelledby$='-title']");

    expect({
      line: briefLine(),
      make: buttonIn(document, "Make a brief") !== undefined,
      rows: brief?.querySelectorAll("li").length,
    }).toStrictEqual({
      line: "No brief made today yet.",
      make: true,
      rows: 0,
    });
  });

  it("says in its one line that a brief had nothing new to show", async () => {
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
      emptyBrief: true,
    });
    await untilLine();
    await press(buttonIn(document, "Make a brief"));
    expect(briefLine()).toMatch(/^Made .+, with nothing new to show\.$/u);
  });

  it("says in its one line that apps it chose couldn't be read, before saying it had nothing new", async () => {
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
      emptyBrief: true,
      briefGap: "unreachable",
    });
    await untilLine();
    await press(buttonIn(document, "Make a brief"));
    expect(briefLine()).toBe("2 of your apps couldn't be read.");
  });

  it("names the apps Grasp hasn't synced yet in its one line, rather than saying there was nothing new", async () => {
    await openHome({
      items: [],
      accounts: [
        { scope: "personal", status: "active" },
        { scope: "personal", status: "active", provider: "microsoft" },
      ],
      briefReads: ["connection-0", "connection-1"],
      emptyBrief: true,
      briefGap: "unsynced",
    });
    await untilLine();
    await press(buttonIn(document, "Make a brief"));
    expect(briefLine()).toBe(
      "Grasp hasn't synced Google Workspace and Microsoft 365 yet."
    );
  });

  it("says in its one line that a brief couldn't be made, in place of where it stood", async () => {
    const { fail } = await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
    });
    await untilLine();
    fail("makeBrief");
    await press(buttonIn(document, "Make a brief"));
    const brief = document.querySelector("[aria-labelledby$='-title']");
    // Under the heading, only the line that says it failed, said once.
    expect({
      lines: [...(brief?.children ?? [])]
        .slice(1)
        .filter((line) => line.tagName !== "OUTPUT")
        .map((line) => line.textContent),
      said: briefSaid(),
    }).toStrictEqual({
      lines: ["Your brief couldn't be made. Try again soon."],
      said: "",
    });
  });

  it("keeps no app chosen when apps are switched off while a brief is being made", async () => {
    const { holdMake } = await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
    });
    await untilLine();
    const letGo = holdMake();
    await press(buttonIn(document, "Make a brief"));
    await chooseNoApp();
    await vi.waitFor(() => {
      expect(briefLine()).toBe("No apps chosen yet.");
    });
    await letGo();
    expect({
      line: briefLine(),
      disabled: buttonIn(document, "Make a brief")?.getAttribute(
        "aria-disabled"
      ),
    }).toStrictEqual({ line: "No apps chosen yet.", disabled: "true" });
  });

  it("takes a brief made from no app for none: no brief today while an app is chosen, and no app chosen once none is", async () => {
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
      emptyBrief: true,
      briefGap: "sourceless",
    });
    await untilLine();
    await press(buttonIn(document, "Make a brief"));
    const chosen = {
      line: briefLine(),
      make: buttonIn(document, "Make a brief") !== undefined,
    };
    await chooseNoApp();
    await vi.waitFor(() => {
      expect(briefLine()).toBe("No apps chosen yet.");
    });
    expect(chosen).toStrictEqual({
      line: "No brief made today yet.",
      make: true,
    });
  });

  it("keeps Preferences open when the brief's first read arrives, and what a newer read said", async () => {
    const { releaseBrief } = await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefRead: "held",
    });
    await untilShown("[aria-labelledby$='-title']");
    // While the first read waits, an app is chosen and read again.
    await press(buttonIn(document, "Preferences"));
    await press(
      document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]') ??
        undefined
    );
    await press(
      buttonIn(
        document.querySelector<HTMLElement>('[role="dialog"]') ?? document,
        "Done"
      )
    );
    await vi.waitFor(() => {
      expect(briefLine()).toBe("No brief made today yet.");
    });
    await press(buttonIn(document, "Preferences"));
    await releaseBrief();
    const dialog = document.querySelector('[role="dialog"]');
    expect({
      line: briefLine(),
      open: dialog !== null,
      focused: dialog?.contains(document.activeElement) ?? false,
    }).toStrictEqual({
      line: "No brief made today yet.",
      open: true,
      focused: true,
    });
  });

  it("says a brief being made since before the visit is under way, and reads it again from Try again in that line", async () => {
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
      briefRead: "making",
    });
    const section = await untilShown("[aria-labelledby$='-title']");
    const line = await vi.waitFor(() => {
      const found = buttonIn(section, "Try again")?.parentElement;
      if (found === null || found === undefined) {
        throw new Error("Not yet");
      }
      return found.textContent;
    });
    await press(buttonIn(section, "Try again"));
    await vi.waitFor(() => {
      expect(briefLine()).toBe("No brief made today yet.");
    });
    expect(line).toBe("Your brief is being made. Wait a moment.Try again");
  });

  it("says in its one line that the brief didn't load, and reads it again from Try again in that line", async () => {
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
      briefRead: "failsOnce",
    });
    const section = await untilShown("[aria-labelledby$='-title']");
    // The line, with Try again in it.
    const failed = await vi.waitFor(() => {
      const line = buttonIn(section, "Try again")?.parentElement;
      if (line === null || line === undefined) {
        throw new Error("Not yet");
      }
      return line.textContent;
    });
    await press(buttonIn(section, "Try again"));
    await vi.waitFor(() => {
      expect(briefLine()).toBe("No brief made today yet.");
    });
    expect({
      failed,
      make: buttonIn(document, "Make a brief") !== undefined,
    }).toStrictEqual({ failed: "This didn't loadTry again", make: true });
  });

  it("can't make a brief with no app chosen: says so in one line, Make says why, and Preferences, beside it, is the fix", async () => {
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
    });
    await untilLine();
    const button = buttonIn(document, "Make a brief");
    const why = await reasonOnFocus(button);
    const blocked = {
      line: briefLine(),
      disabled: button?.getAttribute("aria-disabled"),
      focused: document.activeElement === button,
      why,
    };
    await press(buttonIn(document, "Preferences"));
    await press(
      document.querySelector<HTMLElement>('[role="dialog"] [role="switch"]') ??
        undefined
    );
    await press(
      buttonIn(
        document.querySelector<HTMLElement>('[role="dialog"]') ?? document,
        "Done"
      )
    );
    await vi.waitFor(() => {
      expect(briefLine()).toBe("No brief made today yet.");
    });

    expect({
      blocked,
      disabled: buttonIn(document, "Make a brief")?.getAttribute(
        "aria-disabled"
      ),
    }).toStrictEqual({
      blocked: {
        line: "No apps chosen yet.",
        disabled: "true",
        focused: true,
        why: "Choose an app in Preferences first.",
      },
      disabled: null,
    });
  });

  it("keeps Make a brief focusable but unpressable without an AI provider, saying why, and gives an admin the way to fix it", async () => {
    await openHome({
      items: [],
      who: admin,
      models: [],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
    });
    await untilShown(
      "[aria-labelledby$='-title'] a[href='/settings/ai-providers']"
    );
    const button = buttonIn(document, "Make a brief");
    const why = await reasonOnFocus(button);
    expect({
      disabled: button?.getAttribute("aria-disabled"),
      focused: document.activeElement === button,
      why,
      fix: [...document.querySelectorAll("a")]
        .find((link) => link.textContent === "Connect an AI provider")
        ?.getAttribute("href"),
    }).toStrictEqual({
      disabled: "true",
      focused: true,
      why: "Your company has no AI provider yet.",
      fix: "/settings/ai-providers",
    });
  });

  it("offers Preferences beside the brief on a Home full of cards, opening Home's setup", async () => {
    await openHome({
      items: [heldWrite()],
      accounts: [{ scope: "personal", status: "active" }],
      briefReads: ["connection-0"],
    });
    await untilLine();
    await press(buttonIn(document, "Preferences"));
    expect(
      [...document.querySelectorAll('[role="dialog"] section h3')].map(
        (heading) => heading.textContent
      )
    ).toStrictEqual(["Work account", "Connectors", "Preferences"]);
  });

  it("shows a clear day when the person has connected their own account", async () => {
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
    });
    expect(counts()).toStrictEqual({ home: 0, sidebar: 0 });
  });

  it("shows a clear day when neither suite is offered", async () => {
    await openHome({ items: [], providers: [] });
    expect(counts()).toStrictEqual({ home: 0, sidebar: 0 });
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
      writeFrom: buttonIn(write, "Custom ERP")?.textContent,
      // Its title names the account: the mark names the provider alone.
      writeMark: buttonIn(write, "Custom ERP") !== undefined,
      answer: buttonIn(asked, "Answer") !== undefined,
      notice: [
        notice.textContent.includes("Three invoices are overdue."),
        buttonIn(notice, "Mark done") !== undefined,
        notice.textContent.includes("Open the App"),
      ],
    }).toStrictEqual({
      write: [true, true, true],
      writeDone: undefined,
      askedDone: undefined,
      writeFrom: "C",
      writeMark: true,
      answer: true,
      notice: [true, true, true],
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

  it("keeps a card that left in its place for the visit, saying in a word what became of it and when", async () => {
    const sent = heldWrite(
      heldAction({
        id: "write-2",
        description: { title: "Send an invoice", fields: [], complete: true },
      })
    );
    await openHome({
      items: [
        heldWrite(),
        sent,
        appMessage("note-2", "Invoices overdue"),
        question,
      ],
    });
    const before = order();
    await press(buttonIn(card("heldWrite:write-1"), "Confirm"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Approved: /u);
    });
    await press(buttonIn(card(sent.id), "Decline"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Declined: /u);
    });
    const declined = said();
    await press(buttonIn(card("appMessage:note-2"), "Mark done"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Marked done: /u);
    });

    expect({
      order: order(),
      names: [
        /^Approve Create an invoice on Custom ERP \(ops@acme\.test\)\? Approved · \d/u.test(
          nameOf("heldWrite:write-1")
        ),
        /^Approve Send an invoice on Custom ERP \(ops@acme\.test\)\? Declined · \d/u.test(
          nameOf(sent.id)
        ),
        nameOf("appMessage:note-2").startsWith(
          "Invoices overdue Marked done · "
        ),
      ],
      // Said once, in a word: the title isn't said again under it.
      repeated: card("heldWrite:write-1").textContent.includes("Approved: "),
      declined,
      // A tick for what was approved or marked done; never for a decline.
      marks: [
        markOf("heldWrite:write-1") === markOf("appMessage:note-2"),
        markOf(sent.id) === markOf("heldWrite:write-1"),
      ],
      undo: [
        buttonIn(card("heldWrite:write-1"), "Undo"),
        buttonIn(card(sent.id), "Undo"),
        buttonIn(card("appMessage:note-2"), "Undo") !== undefined,
      ],
      counts: counts(),
    }).toStrictEqual({
      order: before,
      names: [true, true, true],
      repeated: false,
      declined:
        "Declined: Approve Send an invoice on Custom ERP (ops@acme.test)?",
      marks: [true, false],
      undo: [undefined, undefined, true],
      counts: { home: 1, sidebar: 1 },
    });
  });

  it.each([
    { now: localNoon(1), says: /^Marked done · yesterday \d/u },
    // Two days on: no longer yesterday, the date.
    {
      now: localNoon(2),
      says: new RegExp(`^Marked done · ${localDay}, \\d`, "u"),
    },
  ])(
    "dates what became of a card by the calendar, at $now",
    async ({ now, says }) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(now);
      await openHome({ items: [appMessage("note-2", "Invoices overdue")] });
      await press(buttonIn(card("appMessage:note-2"), "Mark done"));
      await vi.waitFor(() => {
        expect(said()).toMatch(/^Marked done: /u);
      });

      expect(resultOf("appMessage:note-2")).toMatch(says);
    }
  );

  it("names a card's source by its mark, with the account its title leaves out", async () => {
    await openHome({
      items: [heldWrite(heldAction({ connectionName: "Custom ERP" }))],
    });

    expect(
      buttonIn(card("heldWrite:write-1"), "Custom ERP (ops@acme.test)")
    ).toBeDefined();
  });

  it("asks about a card in the chat's empty box, its title quoted whole", async () => {
    await openHome({ items: [appMessage("note-2", "Invoices overdue?")] });
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));

    expect(chatBox()).toBe(
      "What is this about, and what should I do next? “Invoices overdue?”"
    );
  });

  it("offers a card's question by its title above a draft of the person's, said in full, and Add to draft puts it after their words", async () => {
    saveDraft(newChat, "My own question");
    await openHome({ items: [appMessage("note-2", "Invoices overdue")] });
    const asked =
      "What is this about, and what should I do next? “Invoices overdue”";
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));
    const offered = {
      box: chatBox(),
      line: offerLine()?.textContent,
      said: statusSays(asked),
    };
    await press(
      buttonIn(offerLine() ?? document.body, "Add to draft: Invoices overdue")
    );
    await vi.waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("textbox");
    });

    expect({
      offered,
      added: draftHas(newChat, `My own question\n\n${asked}`),
      line: offerLine(),
    }).toStrictEqual({
      offered: {
        box: "My own question",
        line: "Invoices overdueAdd to draft",
        said: true,
      },
      added: true,
      line: null,
    });
  });

  it("offers a second card's question in place of the first's in the open chat, and lets it go", async () => {
    saveDraft(newChat, "My own question");
    await openHome({
      items: [
        appMessage("note-2", "Invoices overdue"),
        appMessage("note-3", "Contract renewal"),
      ],
    });
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));
    const first = offerLine()?.textContent;
    await press(buttonIn(card("appMessage:note-3"), "Ask in chat"));
    const second = offerLine()?.textContent;
    await press(buttonIn(offerLine() ?? document.body, "Don't add it"));
    // The line gone, the focus is back in the box, not lost to the page.
    await vi.waitFor(() => {
      expect(document.activeElement?.getAttribute("role")).toBe("textbox");
    });

    expect({
      first,
      second,
      box: chatBox(),
      kept: draftHas(newChat, "My own question"),
      line: offerLine(),
    }).toStrictEqual({
      first: "Invoices overdueAdd to draft",
      second: "Contract renewalAdd to draft",
      box: "My own question",
      kept: true,
      line: null,
    });
  });

  it("lets an offer go once the chat shows another chat's draft, and never adds it there", async () => {
    saveDraft(newChat, "My own question");
    saveDraft("chat-b", "Another chat's words");
    await openHome({ items: [appMessage("note-2", "Invoices overdue")] });
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));
    const offered = offerLine() !== null;
    act(() => {
      setActiveChat("chat-b", "chat");
    });
    const elsewhere = { box: chatBox(), line: offerLine() };
    act(() => {
      setActiveChat(undefined, "chat");
    });

    expect({
      offered,
      elsewhere,
      back: { box: chatBox(), line: offerLine() },
      other: draftHas("chat-b", "Another chat's words"),
    }).toStrictEqual({
      offered: true,
      elsewhere: { box: "Another chat's words", line: null },
      back: { box: "My own question", line: null },
      other: true,
    });
  });

  it("lets an offer go with the draft it was offered over once that draft is sent, and never adds it to the next", async () => {
    saveDraft(newChat, "My own question");
    const { asked } = await openHome({
      items: [appMessage("note-2", "Invoices overdue")],
      models: ["anthropic/claude-sonnet-5-5"],
    });
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));
    const offered = offerLine() !== null;
    await sendChat();
    await vi.waitFor(() => {
      expect(asked.sent).toStrictEqual(["My own question"]);
    });
    const afterSend = { box: chatBox(), line: offerLine() };
    await typeInChat("A follow-up");

    expect({
      offered,
      afterSend,
      next: { box: chatBox(), line: offerLine() },
    }).toStrictEqual({
      offered: true,
      afterSend: { box: "", line: null },
      next: { box: "A follow-up", line: null },
    });
  });

  it("lets an offer go once the person clears the draft it was offered over, and never adds it to what they type next", async () => {
    saveDraft(newChat, "My own question");
    const { asked } = await openHome({
      items: [appMessage("note-2", "Invoices overdue")],
      models: ["anthropic/claude-sonnet-5-5"],
    });
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));
    const offered = offerLine() !== null;
    await typeInChat("");
    const cleared = { box: chatBox(), line: offerLine() };
    await typeInChat("Something else");

    expect({
      offered,
      cleared,
      next: { box: chatBox(), line: offerLine() },
      sent: asked.sent,
    }).toStrictEqual({
      offered: true,
      cleared: { box: "", line: null },
      next: { box: "Something else", line: null },
      sent: [],
    });
  });

  it("says the chat is off until an AI provider is connected, keeps the draft out of sight and untouched, and offers nothing on Ask", async () => {
    saveDraft(newChat, "My own question");
    const kept = localStorage.getItem(draftKey(newChat));
    await openHome({
      items: [appMessage("note-2", "Invoices overdue")],
      models: [],
    });
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));
    const box = document.querySelector('[data-slot="no-provider-box"]');

    expect({
      says: box?.textContent,
      link: box?.closest("a") !== null,
      editor: document.querySelector('[role="textbox"]'),
      line: offerLine(),
      kept: localStorage.getItem(draftKey(newChat)),
    }).toStrictEqual({
      says: "Off until an AI provider is connected",
      link: false,
      editor: null,
      line: null,
      kept,
    });
  });

  it("shows the draft kept while the chat was off again once an AI provider is connected", async () => {
    saveDraft(newChat, "My own question");
    const { offer } = await openHome({
      items: [appMessage("note-2", "Invoices overdue")],
      models: [],
    });
    await press(buttonIn(card("appMessage:note-2"), "Ask in chat"));
    const wasOff =
      document.querySelector('[data-slot="no-provider-box"]') !== null;
    await act(async () => {
      offer(["anthropic/claude-sonnet-5-5"]);
      frameChanged();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(chatBox()).toBe("My own question");
    });

    expect({
      wasOff,
      offAfter: document.querySelector('[data-slot="no-provider-box"]'),
    }).toStrictEqual({ wasOff: true, offAfter: null });
  });

  it("takes an admin from the chat that is off to the AI providers page", async () => {
    await openHome({
      items: [],
      models: [],
      who: { ...person, role: "admin" },
    });
    const box = document.querySelector('[data-slot="no-provider-box"]');

    expect({
      name: box?.getAttribute("aria-label"),
      to: box?.getAttribute("href"),
    }).toStrictEqual({
      name: "Off until an AI provider is connected. Go to AI providers.",
      to: "/settings/ai-providers",
    });
  });

  it("keeps saying why Confirm waits when core refuses another answer", async () => {
    const long = Array.from({ length: 40 }, (_, line) => `line ${line}`).join(
      "\n"
    );
    await openHome({
      items: [
        heldWrite(
          heldAction({
            description: {
              title: "Create an invoice",
              fields: [{ input: "notes", label: "Notes", value: long }],
              complete: true,
            },
          })
        ),
      ],
      refuse: "settle",
    });
    const write = card("heldWrite:write-1");
    await press(buttonIn(write, "Decline"));
    await vi.waitFor(() => {
      expect(write.querySelector('[role="alert"]')).not.toBeNull();
    });
    const confirm = buttonIn(write, "Confirm");

    expect({
      held: off(confirm),
      why: byId(confirm?.getAttribute("aria-describedby") ?? "")?.textContent,
      refused: write.querySelector('[role="alert"]')?.textContent,
    }).toStrictEqual({
      held: true,
      why: "Part of what will be sent is cut short. Open Details and show it all, or exactly what will be sent, to confirm.",
      refused: "That isn't an item of what waits.",
    });
  });

  it("says beside Undo why core refused to put a card back, and puts it back when pressed again", async () => {
    const { asked } = await openHome({
      items: [appMessage("note-2", "Invoices overdue")],
      refuse: "reopen",
    });
    await press(buttonIn(card("appMessage:note-2"), "Mark done"));
    await vi.waitFor(() => {
      expect(buttonIn(card("appMessage:note-2"), "Undo")).toBeDefined();
    });
    await press(buttonIn(card("appMessage:note-2"), "Undo"));
    await vi.waitFor(() => {
      expect(
        card("appMessage:note-2").querySelector('[role="alert"]')
      ).not.toBeNull();
    });
    const refused = {
      says: card("appMessage:note-2").querySelector('[role="alert"]')
        ?.textContent,
      undo: off(buttonIn(card("appMessage:note-2"), "Undo")),
      counts: counts(),
    };
    await press(buttonIn(card("appMessage:note-2"), "Undo"));
    await vi.waitFor(() => {
      expect(said()).toBe("Back on Home: Invoices overdue");
    });

    expect({
      refused,
      alert: card("appMessage:note-2").querySelector('[role="alert"]'),
      tries: asked.reopen.length,
      after: counts(),
    }).toStrictEqual({
      refused: {
        says: "That isn't an item of what waits.",
        undo: false,
        counts: { home: 0, sidebar: 0 },
      },
      alert: null,
      tries: 2,
      after: { home: 1, sidebar: 1 },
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

  it("leaves the facts sources disagree on off Home and its counts", async () => {
    await openHome({
      items: [heldWrite()],
      contested: [disagreement],
    });

    expect({
      counts: counts(),
      cards: [
        ...document.querySelectorAll<HTMLElement>("[data-home-item]"),
      ].map((each) => each.dataset.homeItem),
      said: document.body.textContent.includes("One thing is waiting for you."),
    }).toStrictEqual({
      counts: { home: 1, sidebar: 1 },
      cards: ["heldWrite:write-1"],
      said: true,
    });
  });

  it("loads whole, its count shown and nothing said missing, when reading the facts to check fails", async () => {
    const { fail, readAgain } = await openHome({
      items: [heldWrite()],
      contested: [disagreement],
    });
    fail("contested");

    await readAgain();

    expect({
      counts: counts(),
      // Home's own warning over its cards, which says what it couldn't read.
      warned: [...document.querySelectorAll('[data-slot="alert"]')].map(
        (each) => each.textContent
      ),
    }).toStrictEqual({ counts: { home: 1, sidebar: 1 }, warned: [] });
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

  it("names whom it was asked of and the audience, and publishes the edited answer after a refusal", async () => {
    const { asked } = await openHome({
      items: [question],
      refuse: "brain.gap_invalid",
    });
    const body = card(question.id);
    expect(body.textContent).toContain(
      "Asked of Finance. Everyone in the company reads your answer, with your name."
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
