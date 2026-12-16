// @vitest-environment happy-dom
import type { WaitingItem } from "@grasp-os/shared/waiting";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { setActiveChat } from "../chat/active-chat.ts";
import { typeInPrompt } from "../chat/test-typing.ts";
import { frameChanged } from "../frame/frame-read.ts";
import { untilGone, untilShown } from "../test-dom.ts";
import {
  DEPART_BEAT_MS,
  DEPART_HOLD_MS,
  DEPART_LEAVE_MS,
} from "./home-departed.ts";
import { TICKLE_COOLDOWN_MS, TICKLE_WINDOW_MS } from "./home-done-shutter.tsx";
import {
  admin,
  appMessage,
  at,
  briefMeeting,
  briefReply,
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
/** Accessible names of all buttons inside `within`, in DOM order. */
const buttonNames = (within: ParentNode): string[] =>
  [...within.querySelectorAll("button")].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent.trim()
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
  document.querySelector<HTMLElement>(
    '[data-slot="prompt-input-banner"]:has([data-slot="ask-offer"])'
  );

/** The offered question and its action share the banner over the draft. */
const offerShown = (title: string) => {
  const banner = offerLine();
  return {
    words: banner?.querySelector('[data-slot="ask-offer"]')?.textContent,
    action:
      banner === null
        ? null
        : buttonIn(banner, `Add to draft: ${title}`)?.textContent,
  };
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

/** The list's rows: each one's words, whether it is the one looked at, and its departure state. */
const rows = () =>
  [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-label="What waits on you"] a'
    ),
  ].map((row) => ({
    title: row.textContent.trim(),
    current: row.getAttribute("aria-current") !== null,
    stage: row.closest<HTMLElement>("li")?.dataset.homeRowStage ?? "open",
    done:
      (row.closest("li")?.querySelector('[aria-label="Done"]') ?? null) !==
      null,
  }));

/** No-op placeholder for unused 2D canvas drawing operations in shutter tests. */
const canvasNoop = (): void => {
  // Only the software Orb pixel buffer is inspected.
};

interface PaintedStamp {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

/** Height-to-width aspect ratio of the opaque Orb pixels in `stamp`. */
const orbAspectOf = (stamp: PaintedStamp | null): number => {
  if (stamp === null) {
    return 0;
  }
  const { data, width, height } = stamp;
  let minX = width;
  let maxX = 0;
  let minY = height;
  let maxY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if ((data[(y * width + x) * 4 + 3] ?? 0) > 200) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
    }
  }
  return maxX > minX ? (maxY - minY) / (maxX - minX) : 0;
};

/** Bright white eye pixel count and centroid in `stamp`. */
const eyeStatsOf = (stamp: PaintedStamp | null) => {
  if (stamp === null) {
    return { count: 0, meanX: 0, meanY: 0 };
  }
  const { data, width, height } = stamp;
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if (
        (data[i] ?? 0) > 235 &&
        (data[i + 1] ?? 0) > 235 &&
        (data[i + 2] ?? 0) > 235 &&
        (data[i + 3] ?? 0) > 200
      ) {
        count += 1;
        sumX += x;
        sumY += y;
      }
    }
  }
  return {
    count,
    meanX: count > 0 ? sumX / count : 0,
    meanY: count > 0 ? sumY / count : 0,
  };
};

/** Largest absolute step between adjacent values. */
const maxStepOf = (values: readonly number[]): number => {
  let best = 0;
  for (let index = 1; index < values.length; index += 1) {
    best = Math.max(
      best,
      Math.abs((values[index] ?? 0) - (values[index - 1] ?? 0))
    );
  }
  return best;
};

/** The shutter empty-state container, if mounted. */
const shutter = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[data-slot="home-done-shutter"]');

/** The Orb's speech bubble inside the shutter, if mounted. */
const shutterBubble = (): HTMLElement | null =>
  shutter()?.querySelector<HTMLElement>('[data-slot="shutter-bubble"]') ?? null;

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

/** The first run's scene: its plate, or its layers while it plays or rests. */
const scene = () =>
  [
    ...document.querySelectorAll<HTMLImageElement>(
      "[data-slot='first-run-hero'] img"
    ),
  ].map((image) => image.getAttribute("src")?.replace(/^.*\//u, ""));

const plate = ["sorted.webp"];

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

/** Opens Home's setup from the first run, its popover read. */
const openSetup = async () => {
  await press(buttonIn(document, "Set up Home"));
  await untilShown('[role="dialog"]');
};

/** What the rows in `within` say: each one's name, and the line under it. */
const rowsIn = (within: ParentNode | null) =>
  [...(within?.querySelectorAll("[data-slot='item-content']") ?? [])].map(
    (content) => [...content.children].map((part) => part.textContent.trim())
  );

/** The setup: its title, its rows, and every button and link in it. */
const setup = () => {
  const popover = document.querySelector('[role="dialog"]');
  return {
    title: popover?.querySelector("h2")?.textContent,
    rows: rowsIn(popover),
    controls: [...(popover?.querySelectorAll("button, a") ?? [])].map((each) =>
      each.textContent.trim()
    ),
  };
};

/** The card that offers more apps, if Home shows it. */
const moreApps = () =>
  [...document.querySelectorAll("section")].find(
    (each) => each.querySelector("h2")?.textContent === "Connect more apps"
  ) ?? null;

/** Once Home shows the card that offers more apps. */
const untilMoreApps = async () => {
  await untilShown('section [aria-label="Connect more apps"]');
};

/** A person's own work account, connected. */
const ownAccount = { scope: "personal", status: "active" } as const;

/** Connectors anyone connects for themselves. */
const connectors = ["Linear", "Notion"].map((name) => ({
  id: name.toLowerCase(),
  name,
  source: "connector" as const,
  auth: "managed" as const,
}));

/** Connectors only an admin connects, for everyone. */
const adminConnectors = ["Asana", "Basecamp", "ClickUp", "Dropbox"].map(
  (name) => ({
    id: name.toLowerCase(),
    name,
    source: "connector" as const,
    auth: "managed" as const,
    sharedOnly: true,
  })
);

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

  it("sets Home up from a popover on its button: only the work accounts, one press from signing in as the person, beside a shared one", async () => {
    const { asked } = await firstRun();
    await openSetup();
    const shown = setup();
    await press(buttonIn(document, "Microsoft 365"));
    await press(buttonIn(document, "Sign in to Microsoft 365"));
    expect({ shown, starts: asked.starts }).toStrictEqual({
      shown: {
        title: "Choose your work account",
        rows: [
          ["Google Workspace", "Gmail & calendar"],
          ["Microsoft 365", "Outlook & calendar"],
        ],
        controls: ["Google Workspace", "Microsoft 365"],
      },
      starts: [
        {
          provider: "microsoft",
          scope: "personal",
          returnTo: "/connectors/native:microsoft",
        },
      ],
    });
  });

  it("closes the setup on Escape with focus back on its button, and opens it again", async () => {
    const { asked } = await firstRun();
    await openSetup();
    await escape();
    const closed = {
      focus: focused(),
      popover: document.querySelector('[role="dialog"]'),
    };
    await openSetup();
    expect({
      closed,
      again: setup().title,
      starts: asked.starts,
    }).toStrictEqual({
      closed: { focus: "Set up Home", popover: null },
      again: "Choose your work account",
      starts: [],
    });
  });

  it("puts focus back on Set up Home when the chosen account's sign-in is cancelled", async () => {
    const { asked } = await firstRun();
    await openSetup();
    await press(buttonIn(document, "Microsoft 365"));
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

  it("offers the one suite there is, to connect again after disconnecting", async () => {
    const { asked } = await openHome({
      items: [],
      providers: ["google"],
      accounts: [{ scope: "personal", status: "disconnected" }],
    });
    await openSetup();
    const shown = setup();
    await press(buttonIn(document, "Google Workspace"));
    await press(buttonIn(document, "Sign in to Google Workspace"));
    expect({ shown, starts: asked.starts }).toStrictEqual({
      shown: {
        title: "Connect your work account",
        rows: [["Google Workspace", "Gmail & calendar"]],
        controls: ["Google Workspace"],
      },
      starts: [
        {
          provider: "google",
          scope: "personal",
          returnTo: "/connectors/native:google",
        },
      ],
    });
  });

  it("says where an account connected in another tab stands, and signs in again to the very one whose access ran out", async () => {
    const home = await firstRun();
    home.connectElsewhere([
      ownAccount,
      { scope: "personal", status: "needs_reauth", provider: "microsoft" },
    ]);
    await openSetup();
    const shown = {
      ...setup(),
      // The rows marked as connected, by more than words.
      marked: [
        ...document.querySelectorAll("[data-slot='item-status-mark']"),
      ].map((mark) => rowsIn(mark.closest("[data-slot='item']"))[0]?.[0]),
    };
    await press(buttonIn(document, "Microsoft 365"));
    await press(buttonIn(document, "Sign in to Microsoft 365"));
    expect({ shown, starts: home.asked.starts }).toStrictEqual({
      shown: {
        title: "Choose your work account",
        rows: [
          ["Google Workspace, connected", "Connected"],
          ["Microsoft 365", "Sign in again"],
        ],
        controls: ["Microsoft 365"],
        marked: ["Google Workspace, connected"],
      },
      starts: [
        {
          provider: "microsoft",
          scope: "personal",
          returnTo: "/connectors/native:microsoft?again=1",
        },
      ],
    });
  });

  it("still offers the work accounts when the person's connections can't be read", async () => {
    const home = await firstRun();
    home.fail("list");
    await openSetup();
    await press(buttonIn(document, "Google Workspace"));
    expect(buttonIn(document, "Sign in to Google Workspace")).toBeInstanceOf(
      HTMLButtonElement
    );
  });

  it("says plainly why a sign-in could not start, and lets the person try again", async () => {
    const { asked } = await firstRun();
    await openSetup();
    await press(buttonIn(document, "Microsoft 365"));
    await press(buttonIn(document, "Sign in to Microsoft 365"));
    const alert = await untilShown('[role="dialog"] [role="alert"]');
    const failure = alert.textContent;
    await press(buttonIn(document, "Sign in to Microsoft 365"));
    expect({ failure, starts: asked.starts.length }).toStrictEqual({
      failure: "Sign-in unavailable",
      starts: 2,
    });
  });

  it("offers more apps once the work account is connected, those people asked for first and four at most, the rest on Connectors", async () => {
    await openHome({
      items: [],
      who: admin,
      accounts: [ownAccount],
      apps: [
        ...adminConnectors,
        ...connectors,
        {
          id: "outlook",
          name: "Outlook",
          source: "connector",
          auth: "managed",
        },
        {
          id: "figma",
          name: "Figma",
          source: "connector",
          auth: "managed",
          offered: false,
        },
      ],
      requests: ["Notion"],
    });
    await untilMoreApps();
    expect({
      rows: rowsIn(moreApps()),
      more: moreApps()
        ?.querySelector('a[href="/connectors"]')
        ?.textContent.trim(),
    }).toStrictEqual({
      rows: [
        ["Notion", "Search and update pages, wikis, and databases"],
        ["Linear", "Track issues, cycles, and team projects"],
        ["ClickUp", "Manage tasks, docs, and time tracking"],
        ["Basecamp", "Catch up on projects and add to-dos"],
      ],
      more: "All connectors",
    });
  });

  it("offers an app listed twice under one name once, as the first the catalog lists", async () => {
    const provider = `mcp_${"a".repeat(32)}`;
    const { asked } = await openHome({
      items: [],
      who: admin,
      accounts: [ownAccount],
      apps: [
        {
          id: provider,
          name: "Click Up",
          source: "connector",
          auth: "managed",
        },
        ...adminConnectors,
      ],
    });
    await untilMoreApps();
    const offered = rowsIn(moreApps()).map(([name]) => name);
    await press(buttonIn(document, "Connect Click Up"));
    await press(buttonIn(document, "Sign in to Click Up"));
    expect({ offered, starts: asked.starts }).toStrictEqual({
      offered: ["Basecamp", "Click Up", "Asana", "Dropbox"],
      starts: [
        {
          provider,
          scope: "personal",
          returnTo: `/connectors/connector:${provider}`,
        },
      ],
    });
  });

  it("offers a member only apps they can connect, never one connected already, and connects the chosen one in its own dialog", async () => {
    const { asked } = await openHome({
      items: [],
      accounts: [
        ownAccount,
        {
          scope: "shared",
          status: "active",
          provider: "notion",
          source: "connector",
        },
      ],
      apps: [...adminConnectors, ...connectors],
    });
    await untilMoreApps();
    const offered = rowsIn(moreApps());
    await press(buttonIn(document, "Connect Linear"));
    const title = document.querySelector('[role="dialog"] h2')?.textContent;
    await press(buttonIn(document, "Sign in to Linear"));
    expect({ offered, title, starts: asked.starts }).toStrictEqual({
      offered: [["Linear", "Track issues, cycles, and team projects"]],
      title: "Connect Linear",
      starts: [
        {
          provider: "linear",
          scope: "personal",
          returnTo: "/connectors/connector:linear",
        },
      ],
    });
  });

  it("gives focus back to Connect when its dialog is cancelled, and to Home once the app is connected and its row gone", async () => {
    const home = await openHome({
      items: [question],
      accounts: [ownAccount],
      apps: connectors,
    });
    await untilMoreApps();
    // The card stands where it is read: under the list, before the cards.
    const reading = [
      ...document.querySelectorAll(
        '[aria-label="Connect more apps"], [aria-label="Cards"]'
      ),
    ].map((each) => each.getAttribute("aria-label"));
    await press(buttonIn(document, "Connect Linear"));
    await escape();
    const cancelled = document.activeElement?.getAttribute("aria-label");
    await press(buttonIn(document, "Connect Linear"));
    home.connectElsewhere([
      ownAccount,
      {
        scope: "personal",
        status: "active",
        provider: "linear",
        source: "connector",
      },
    ]);
    await escape();
    await untilGone('button[aria-label="Connect Linear"]');
    expect({
      reading,
      cancelled,
      rows: rowsIn(moreApps()).map(([name]) => name),
      focusKept:
        document.activeElement !== document.body &&
        document.activeElement?.contains(document.querySelector("h1")),
    }).toStrictEqual({
      reading: ["Connect more apps", "Cards"],
      cancelled: "Connect Linear",
      rows: ["Notion"],
      focusKept: true,
    });
  });

  it("keeps the dismissed card away on the next visit, and from that person alone", async () => {
    const asPerson = {
      items: [],
      accounts: [ownAccount],
      apps: connectors,
    };
    await openHome(asPerson);
    await untilMoreApps();
    await press(buttonIn(document, "Dismiss"));
    const dismissed = {
      card: moreApps(),
      focusKept: document.activeElement?.contains(document.querySelector("h1")),
    };
    closeHome();
    const home = await openHome(asPerson);
    await home.readAgain();
    const next = moreApps();
    await home.become(
      { ...person, userId: "user-2", email: "user-2@acme.test" },
      [ownAccount]
    );
    await untilMoreApps();
    expect({
      dismissed,
      next,
      theirs: rowsIn(moreApps()).length,
    }).toStrictEqual({
      dismissed: { card: null, focusKept: true },
      next: null,
      theirs: 2,
    });
  });

  it.each([
    {
      when: "the work account is only shared",
      accounts: [{ scope: "shared", status: "active" }] as const,
      apps: connectors,
    },
    {
      when: "the person's access to it ran out",
      accounts: [{ scope: "personal", status: "needs_reauth" }] as const,
      apps: connectors,
    },
    {
      when: "nothing is left to connect",
      accounts: [ownAccount],
      apps: adminConnectors,
    },
  ])("offers no more apps while $when", async ({ accounts, apps }) => {
    const home = await openHome({
      items: [question],
      accounts: [...accounts],
      apps,
    });
    await home.readAgain();
    expect({ card: moreApps(), home: counts().home }).toStrictEqual({
      card: null,
      home: 1,
    });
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
      // Because the short title does not repeat the account, the mark names both provider and account.
      writeFrom: buttonIn(write, "Custom ERP (ops@acme.test)")?.textContent,
      writeMark: buttonIn(write, "Custom ERP (ops@acme.test)") !== undefined,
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
      writeMark: true,
      answer: true,
      notice: [true, true, true],
      rows: [
        "Create an invoice",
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

  it("keeps a card that left in its place until it fades out, saying in a word what became of it and when, with its row kept struck for every departure", async () => {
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
      expect(card("heldWrite:write-1").dataset.homeCardStage).toBe("done");
    });
    await press(buttonIn(card(sent.id), "Decline"));
    await vi.waitFor(() => {
      expect(card(sent.id).dataset.homeCardStage).toBe("done");
    });
    const declined = said();
    await press(buttonIn(card("appMessage:note-2"), "Mark done"));
    await vi.waitFor(() => {
      expect(card("appMessage:note-2").dataset.homeCardStage).toBe("done");
    });

    expect({
      order: order(),
      names: [
        /^Create an invoice Approved · \d/u.test(nameOf("heldWrite:write-1")),
        /^Send an invoice Declined · \d/u.test(nameOf(sent.id)),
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
      rows: rows().map(({ title, stage }) => ({ title, stage })),
      counts: counts(),
    }).toStrictEqual({
      order: before,
      names: [true, true, true],
      repeated: false,
      declined: "Declined: Send an invoice",
      marks: [true, false],
      undo: [undefined, undefined, true],
      rows: [
        {
          title: "Create an invoice",
          stage: "done",
        },
        {
          title: "Send an invoice",
          stage: "done",
        },
        { title: "Invoices overdue", stage: "done" },
        { title: "Who signs off on travel?", stage: "open" },
      ],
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
        expect(card("appMessage:note-2").dataset.homeCardStage).toBe("done");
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

    const picked = rows().map(({ current }) => current);
    // Scrolled on from the card picked: the light follows the view, and the
    // row the address still names is no longer the current one.
    await act(async () => {
      window.dispatchEvent(new Event("scrollend"));
      for (
        let node = cards?.parentElement ?? null;
        node !== null;
        node = node.parentElement
      ) {
        node.dispatchEvent(new Event("scrollend"));
      }
      await Promise.resolve();
    });
    await act(async () => {
      for (
        let node = cards?.parentElement ?? null;
        node !== null;
        node = node.parentElement
      ) {
        node.scrollTop = 300;
        node.dispatchEvent(new Event("scroll"));
      }
      window.dispatchEvent(new Event("scroll"));
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(rows().map(({ current }) => current)).toStrictEqual([
        false,
        true,
        false,
      ]);
    });

    expect({
      atFirst,
      picked,
      current: document.querySelectorAll(
        '[aria-label="What waits on you"] [aria-current]'
      ).length,
    }).toStrictEqual({
      atFirst: [false, false, false],
      picked: [false, false, true],
      current: 1,
    });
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
      line: offerShown("Invoices overdue"),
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
        line: { words: "Also ask: Invoices overdue", action: "Add" },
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
    const first = offerShown("Invoices overdue");
    await press(buttonIn(card("appMessage:note-3"), "Ask in chat"));
    const second = offerShown("Contract renewal");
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
      first: { words: "Also ask: Invoices overdue", action: "Add" },
      second: { words: "Also ask: Contract renewal", action: "Add" },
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
      why: "Part of what will be sent is cut short. Press Show more to read it all, or open Details, before you confirm.",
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
      const held = off(buttonIn(write, "Confirm"));
      await press(buttonIn(write, "Confirm"));

      expect({
        shown,
        held,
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
      expect(buttonIn(card("heldWrite:write-1"), "Undo")).toBeDefined();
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
      expect(buttonIn(card("appMessage:note-2"), "Undo")).toBeDefined();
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
    expect(shutter()).toBeNull();
    expect(text).toContain("Some items may be missing.");
  });

  it("plays the shutter closing on empty arrival, says new tasks appear here, and brings back what waits for later", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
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
    const onArrival = shutter()?.dataset.shutterState;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    const clear = {
      onArrival,
      shutterState: shutter()?.dataset.shutterState,
      bubbleOpen: shutterBubble()?.dataset.open,
      saysEmpty: document.body.textContent.includes("You're all caught up."),
      saysNext: document.body.textContent.includes("New tasks appear here."),
      counts: counts(),
    };
    await press(buttonIn(document.body, "1 later"));
    await press(buttonIn(document.body, "Bring back: Invoices overdue"));
    await vi.waitFor(() => {
      expect(cardWith("Three invoices are overdue.")).toBeDefined();
    });

    expect({ clear, reopened: asked.reopen, after: counts() }).toStrictEqual({
      clear: {
        onArrival: "closing",
        shutterState: "closed",
        bubbleOpen: "true",
        saysEmpty: true,
        saysNext: true,
        counts: { home: 0, sidebar: 0 },
      },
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
            readFor: "triggers",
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

  it("names a stop of the Brain's sync as the Brain's, says what it read and what to do with no word of triggers nor the provider's ID of it, and marks it done", async () => {
    const stopped = "2026-11-17T08:00:00.000Z";
    const { asked } = await openHome({
      items: [
        {
          kind: "stoppedEvents",
          id: "stoppedEvents:brain",
          urgent: true,
          at: stopped,
          account: {
            name: "ops@acme.test",
            source: "native",
            provider: "microsoft",
          },
          waitsOn: question.waitsOn,
          verdicts: [],
          notification: {
            id: "brain",
            type: "events_stopped",
            readFor: "brain",
            connection: "shared",
            event: "microsoft-365/libraries",
            // The library's drive ID, as its connector lists it.
            resource: "b!t5Yk0dXn",
            reason: "refused",
            at: stopped,
            read: false,
          },
        },
      ],
    });
    const body = card("stoppedEvents:brain");
    const shown = {
      name: nameOf("stoppedEvents:brain").trim(),
      says: body.textContent.includes(
        "The provider refused access, so nothing new from there reaches the Brain."
      ),
      place: body.textContent.includes("One document library"),
      id: body.textContent.includes("b!t5Yk0dXn"),
      triggers: /trigger/iu.test(body.textContent),
    };
    await press(buttonIn(body, "Mark done"));
    await vi.waitFor(() => {
      expect(said()).toMatch(/^Marked done: /u);
    });

    expect({ shown, dismissed: asked.dismiss }).toStrictEqual({
      shown: {
        name: "The Brain stopped syncing ops@acme.test",
        says: true,
        place: true,
        id: false,
        triggers: false,
      },
      dismissed: [{ itemId: "stoppedEvents:brain", kind: "stoppedEvents" }],
    });
  });

  it("updates the greeting as the person works through replies and upcoming meetings", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at);
    const mail = briefReply("1", "Renewal", {
      dismissLabel: "Already handled",
    });
    const meeting = {
      ...briefMeeting("2", "Planning"),
      meetingPrep: [
        "Mira Lawson leads procurement.",
        "Northwind renews in September.",
      ],
    };
    await openHome({ items: [meeting, mail], brief: { canMake: true } });
    expect(document.body.textContent).toContain(
      "You have mail to answer and a meeting ahead."
    );
    const details = card(meeting.id).textContent;
    expect(details).toContain("From the Brain");
    expect(details).toContain("Mira Lawson leads procurement.");
    await press(buttonIn(card(mail.id), "Already handled"));
    expect(document.body.textContent).toContain(
      "You have one meeting coming up."
    );
    await press(buttonIn(card(meeting.id), "Hide meeting"));
    expect(document.body.textContent).toContain("You're all caught up.");
  });

  it("counts replies across the stack and drops meeting prep once the meeting starts", async () => {
    vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
    vi.setSystemTime(at);
    const meeting = {
      ...briefMeeting("3", "Planning"),
      meetingPrep: ["Northwind renews in September."],
    };
    await openHome({
      items: [meeting, briefReply("1", "Plan"), briefReply("2", "Quote")],
    });
    expect(card(meeting.id).textContent).toContain(
      "Northwind renews in September."
    );
    await act(async () => {
      vi.setSystemTime("2026-11-17T10:00:00.000Z");
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(document.body.textContent).toContain("2 emails need a reply.");
    expect(card(meeting.id).textContent).not.toContain(
      "Northwind renews in September."
    );
  });

  it("renders brief meetings and mail replies as ordinary Home rows and cards alongside approvals, and supports Mark done", async () => {
    const meetingToday = briefMeeting("1", "Van Dijk renewal", {
      start: "2026-11-17T10:00:00.000Z",
      end: "2026-11-17T10:30:00.000Z",
      attendees: ["Thomas Vermeer", "Sophie Bakker", "Daan de Jong"],
      pending: true,
    });
    const meetingTomorrow = briefMeeting("2", "Product design sync", {
      start: "2026-11-18T14:00:00.000Z",
      end: "2026-11-18T14:45:00.000Z",
      attendees: ["Anna Jansen"],
    });
    const mail = briefReply("3", "Send the signed renewal contract", {
      dismissLabel: "Skip reply",
      sentAt: "2026-11-17T08:15:00.000Z",
      from: "Lena de Vries",
      subject: "Renewal contract",
      summary: "Lena asks you to send the signed PDF before Friday.",
      mailUrl: "https://mail.google.com/mail/?authuser=anna%40acme.test#all/t3",
      messages: 3,
    });
    const { asked } = await openHome({
      items: [heldWrite(), meetingTomorrow, meetingToday, mail],
      brief: { canMake: true },
    });

    // Urgent approval first, then meetings earliest-first, then mail replies.
    const meetCard = card(meetingToday.id);
    const mailCard = card(mail.id);
    const before = {
      rows: rows().map(({ title }) => title),
      counts: counts(),
      attendees: meetCard.textContent.includes(
        "Thomas Vermeer and Sophie Bakker +1"
      ),
      pending: meetCard.textContent.includes("Not answered"),
      meetingButtons: buttonNames(meetCard),
      subject: mailCard.textContent.includes("Renewal contract"),
      summary: mailCard.textContent.includes(
        "Lena asks you to send the signed PDF before Friday."
      ),
      mailButtons: buttonNames(mailCard),
    };

    // Mark done on a brief item uses waiting.dismiss with kind "brief".
    await press(buttonIn(mailCard, "Skip reply"));
    await vi.waitFor(() => {
      expect(counts()).toStrictEqual({ home: 3, sidebar: 3 });
    });
    expect({ before, dismissed: asked.dismiss }).toStrictEqual({
      before: {
        rows: [
          "Create an invoice",
          "Van Dijk renewal",
          "Product design sync",
          "Send the signed renewal contract",
        ],
        counts: { home: 4, sidebar: 4 },
        attendees: true,
        pending: true,
        meetingButtons: [
          "Google Calendar (anna@acme.test)",
          "Attendees: Thomas Vermeer and Sophie Bakker +1",
          "Ask in chat",
          "Remind me later",
          "Hide meeting",
        ],
        subject: true,
        summary: true,
        mailButtons: [
          "Gmail (anna@acme.test)",
          "Renewal contract",
          "Prepare reply",
          "Don't show similar",
          "Adjust in chat",
          "Remind me later",
          "Skip reply",
        ],
      },
      dismissed: [{ itemId: mail.id, kind: "brief" }],
    });
  });

  it("adds a visible Don't show me rule in one press on Don't show similar, supports Undo, and disables at 20 rules", async () => {
    const mail = briefReply("a", "Weekly digest check-in");
    const { asked } = await openHome({
      items: [mail],
      brief: { canMake: true },
    });

    await press(buttonIn(card(mail.id), "Don't show similar"));
    await vi.waitFor(() => {
      expect(counts()).toStrictEqual({ home: 0, sidebar: 0 });
      expect(buttonIn(card(mail.id), "Undo")).toBeDefined();
    });
    const mutedResult = resultOf(mail.id);
    const mutedAnnouncement = said();

    // Open Home preferences and verify the rule is visibly listed there.
    await press(buttonIn(document.body, "Tune Home"));
    await untilShown('[role="dialog"]');
    const dialog = document.querySelector('[role="dialog"]');
    const inDialog =
      dialog?.textContent.includes(
        "Things like “Weekly digest check-in” from Gmail"
      ) ?? false;
    await press(dialog === null ? undefined : buttonIn(dialog, "Cancel"));

    // Undo puts the card back and removes the rule via setPreferences.
    await press(buttonIn(card(mail.id), "Undo"));
    await vi.waitFor(() => {
      expect(counts()).toStrictEqual({ home: 1, sidebar: 1 });
    });
    closeHome();

    // At 20 rules, Don't show similar is disabled and explains why.
    const fullRules = Array.from({ length: 20 }, (_, i) => `Topic ${i + 1}`);
    const fullMail = briefReply("b", "Another newsletter");
    await openHome({
      items: [fullMail],
      preferences: {
        enabledConnectionIds: [],
        focusRules: [],
        muteRules: fullRules,
      },
      brief: { canMake: true, muteRuleCount: 20 },
    });
    const fullDisabled = off(buttonIn(card(fullMail.id), "Don't show similar"));

    expect({
      muted: asked.muted,
      resultMatches: mutedResult.startsWith("Left out similar · "),
      mutedAnnouncement,
      inDialog,
      undoneRules: asked.saves[0]?.preferences.muteRules,
      fullDisabled,
    }).toStrictEqual({
      muted: [{ itemId: mail.id }],
      resultMatches: true,
      mutedAnnouncement:
        "Added to Don't show me: Things like “Weekly digest check-in” from Gmail",
      inDialog: true,
      undoneRules: [],
      fullDisabled: true,
    });
  });

  it("shows stale or failing sync in one line in the greeting and refreshes via Look again", async () => {
    const refreshed = briefReply("c", "New mail from Look again");
    const { asked } = await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      brief: {
        canMake: true,
        syncIssues: [
          {
            connectionId: "connection-0",
            name: "Gmail",
            status: "failing",
            lastSuccessAt: null,
          },
        ],
      },
      writtenOnRefresh: [refreshed],
    });

    const hasSyncNote = document.body.textContent.includes(
      "Gmail couldn't sync."
    );
    await press(buttonIn(document.body, "Look again"));
    await vi.waitFor(() => {
      expect(counts()).toStrictEqual({ home: 1, sidebar: 1 });
    });
    expect({
      hasSyncNote,
      refreshes: asked.refreshes,
      rows: rows().map(({ title }) => title),
    }).toStrictEqual({
      hasSyncNote: true,
      refreshes: 1,
      rows: ["New mail from Look again"],
    });
  });

  it("shimmers Checking… while Look again runs and returns to Look again when done", async () => {
    const refreshed = briefReply("c", "New mail from Look again");
    const home = await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      brief: { canMake: true },
      holdRefresh: true,
      writtenOnRefresh: [refreshed],
    });

    await press(buttonIn(document.body, "Look again"));
    const checkingButton = buttonIn(document.body, "Checking…");
    const shimmer = checkingButton?.querySelector<HTMLElement>(
      '[data-slot="shimmer"]'
    );
    const whileChecking = {
      looking: document.body.textContent.includes("Looking for new items."),
      busy: checkingButton?.getAttribute("aria-busy"),
      disabled: checkingButton?.getAttribute("aria-disabled"),
      shimmerActive: shimmer?.dataset.active,
    };

    await home.letRefreshThrough();
    await vi.waitFor(() => {
      expect(buttonIn(document.body, "Look again")).toBeDefined();
    });

    expect({
      whileChecking,
      afterShimmer: document.querySelector('[data-slot="shimmer"]'),
      counts: counts(),
    }).toStrictEqual({
      whileChecking: {
        looking: true,
        busy: "true",
        disabled: "true",
        shimmerActive: "true",
      },
      afterShimmer: null,
      counts: { home: 1, sidebar: 1 },
    });
  });

  it("keeps a ticked item struck for 15 s in two beats, restores it on Undo, and fades row and card out after 15 s", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    vi.setSystemTime(at);
    const firstTitle = "Invoices overdue";
    const secondTitle =
      "A very long notice title that truncates cleanly on a done card with its full title preserved";
    const first = appMessage("note-1", firstTitle);
    const second = appMessage("note-2", secondTitle);
    await openHome({ items: [first, second] });

    // Beat 1: counts change at once, left row stays struck immediately, right card waits a beat.
    await press(buttonIn(card(first.id), "Mark done"));
    const atBeat1 = {
      counts: counts(),
      rowStage: rows().find(({ title }) => title === firstTitle)?.stage,
      cardStage: card(first.id).dataset.homeCardStage,
      hasUndo: buttonIn(card(first.id), "Undo") !== undefined,
    };

    // Beat 2: after DEPART_BEAT_MS, the right card settles into done with Undo.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_BEAT_MS);
    });
    const atBeat2 = {
      cardStage: card(first.id).dataset.homeCardStage,
      hasUndo: buttonIn(card(first.id), "Undo") !== undefined,
      doneTitleAttr: card(first.id)
        .querySelector<HTMLElement>("[title]")
        ?.getAttribute("title"),
    };

    // Before 15 s elapse, Undo brings both back as they were.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS - 1000);
    });
    const stillThereBefore15s = order().includes(first.id);
    await press(buttonIn(card(first.id), "Undo"));
    const afterUndo = {
      counts: counts(),
      rowStage: rows().find(({ title }) => title === firstTitle)?.stage,
      cardStage: card(first.id).dataset.homeCardStage,
    };

    // Tick the second item off and let 15 s + leave pass: row and card are both gone.
    await press(buttonIn(card(second.id), "Mark done"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_BEAT_MS);
    });
    const longDoneTitle = card(second.id)
      .querySelector<HTMLElement>("[title]")
      ?.getAttribute("title");
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS);
    });
    const whileLeaving = {
      rowStage: rows().find(({ title }) => title === secondTitle)?.stage,
      cardStage: card(second.id).dataset.homeCardStage,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_LEAVE_MS);
    });

    expect({
      atBeat1,
      atBeat2,
      stillThereBefore15s,
      afterUndo,
      longDoneTitle,
      whileLeaving,
      remainingOrder: order(),
      remainingRows: rows().map(({ title }) => title),
    }).toStrictEqual({
      atBeat1: {
        counts: { home: 1, sidebar: 1 },
        rowStage: "striking",
        cardStage: "striking",
        hasUndo: false,
      },
      atBeat2: {
        cardStage: "done",
        hasUndo: true,
        doneTitleAttr: "Invoices overdue",
      },
      stillThereBefore15s: true,
      afterUndo: {
        counts: { home: 2, sidebar: 2 },
        rowStage: "open",
        cardStage: "open",
      },
      longDoneTitle:
        "A very long notice title that truncates cleanly on a done card with its full title preserved",
      whileLeaving: {
        rowStage: "leaving",
        cardStage: "leaving",
      },
      remainingOrder: [first.id],
      remainingRows: ["Invoices overdue"],
    });
  });

  it("pauses the 15 s fade-out timer while focus is inside the done card and resumes when focus leaves", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    vi.setSystemTime(at);
    const first = appMessage("note-1", "Invoices overdue");
    const second = appMessage("note-2", "Contract renewal");
    await openHome({ items: [first, second] });

    await press(buttonIn(card(first.id), "Mark done"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_BEAT_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(5000);
    });

    // Move keyboard focus onto Undo inside the done card: timer pauses indefinitely.
    const undoBtn = buttonIn(card(first.id), "Undo");
    if (undoBtn === undefined) {
      throw new Error("Expected Undo button");
    }
    act(() => {
      undoBtn.focus();
      undoBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS * 2);
    });
    const whileFocused = {
      cardStage: card(first.id).dataset.homeCardStage,
      rowPresent: rows().some(({ title }) => title === "Invoices overdue"),
    };

    // Move focus out of the done card: remaining 10 s run, then both fade out.
    act(() => {
      undoBtn.blur();
      undoBtn.dispatchEvent(
        new FocusEvent("focusout", { bubbles: true, relatedTarget: null })
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9000);
    });
    const stillPresentBeforeResumeEnd = order().includes(first.id);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_LEAVE_MS);
    });

    expect({
      whileFocused,
      stillPresentBeforeResumeEnd,
      afterBlur: order(),
    }).toStrictEqual({
      whileFocused: { cardStage: "done", rowPresent: true },
      stillPresentBeforeResumeEnd: true,
      afterBlur: [second.id],
    });
  });

  it("closes the shutter when the last done card fades out and opens it again when a new item arrives", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    vi.setSystemTime(at);
    const only = briefReply("only", "Weekly digest");
    const fresh = briefReply("fresh", "New urgent note");
    await openHome({
      items: [only],
      brief: { canMake: true },
      writtenOnRefresh: [fresh],
    });

    await press(buttonIn(card(only.id), "Dismiss"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_BEAT_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_LEAVE_MS);
    });

    const whenCleared = {
      cards: order(),
      shutterState: shutter()?.dataset.shutterState,
      counts: counts(),
    };

    // Advance shutter animation frames past closing + walk + settle.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    const bubbleAfterSettle = {
      open: shutterBubble()?.dataset.open,
      text: shutterBubble()?.textContent.trim(),
    };

    // Speech bubble stays visible over time (never auto-dismisses).
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    const bubbleStillOpen = shutterBubble()?.dataset.open;

    // A new item arrives via Look again: the shutter opens and clears away.
    await press(buttonIn(document.body, "Look again"));
    const whileOpening = {
      cards: order(),
      shutterState: shutter()?.dataset.shutterState,
      bubbleOpen: shutterBubble()?.dataset.open,
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(400);
    });

    expect({
      whenCleared,
      bubbleAfterSettle,
      bubbleStillOpen,
      whileOpening,
      afterOpened: {
        shutter: shutter(),
        cards: order(),
        counts: counts(),
      },
    }).toStrictEqual({
      whenCleared: {
        cards: [],
        shutterState: "closing",
        counts: { home: 0, sidebar: 0 },
      },
      bubbleAfterSettle: {
        open: "true",
        text: "I'll wait here for the next task.",
      },
      bubbleStillOpen: "true",
      whileOpening: {
        cards: [fresh.id],
        shutterState: "opening",
        bubbleOpen: "false",
      },
      afterOpened: {
        shutter: null,
        cards: [fresh.id],
        counts: { home: 1, sidebar: 1 },
      },
    });
  });

  it("skips beat delays and closing slides under reduced motion, and pauses the 15 s hold while hovered", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    vi.setSystemTime(at);
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const result = media(query);
      if (query.includes("prefers-reduced-motion")) {
        Object.defineProperty(result, "matches", { value: true });
      }
      return result;
    });
    const only = appMessage("note-1", "Invoices overdue");
    await openHome({ items: [only] });

    // Under reduced motion, ticking off settles immediately to done with no striking beat.
    await press(buttonIn(card(only.id), "Mark done"));
    const immediateStage = card(only.id).dataset.homeCardStage;

    // Hovering the done card bar pauses the 15 s hold.
    const bar = card(only.id).querySelector("section > div");
    act(() => {
      bar?.dispatchEvent(new PointerEvent("pointerover", { bubbles: true }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS * 2);
    });
    const stillHovered = order().includes(only.id);

    // Leaving the bar resumes the full 15 s hold; under reduced motion it goes straight to closed shutter.
    act(() => {
      bar?.dispatchEvent(
        new PointerEvent("pointerout", { bubbles: true, relatedTarget: null })
      );
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS);
    });

    expect({
      immediateStage,
      stillHovered,
      afterHold: {
        cards: order(),
        shutterState: shutter()?.dataset.shutterState,
        bubbleOpen: shutterBubble()?.dataset.open,
      },
    }).toStrictEqual({
      immediateStage: "done",
      stillHovered: true,
      afterHold: {
        cards: [],
        shutterState: "closed",
        bubbleOpen: "true",
      },
    });
  });

  it("fades out a card muted with Don't show similar after 15 s even after pointer focusin and touch taps", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    vi.setSystemTime(at);
    const mail = briefReply("mute-focus", "Weekly digest");
    const other = appMessage("note-2", "Contract renewal");
    await openHome({ items: [mail, other], brief: { canMake: true } });

    const muteBtn = buttonIn(card(mail.id), "Don't show similar");
    if (muteBtn === undefined) {
      throw new Error("Expected Don't show similar button");
    }
    act(() => {
      muteBtn.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, pointerType: "mouse" })
      );
      muteBtn.focus();
      muteBtn.dispatchEvent(new FocusEvent("focusin", { bubbles: true }));
    });
    await press(muteBtn);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_BEAT_MS);
    });
    const settledStage = card(mail.id).dataset.homeCardStage;

    // A touch pointerover on the done bar does not stick hover or pause fade-out.
    const bar = card(mail.id).querySelector("section > div");
    act(() => {
      bar?.dispatchEvent(
        new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" })
      );
    });

    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS);
    });
    const leavingStage = card(mail.id).dataset.homeCardStage;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_LEAVE_MS);
    });

    expect({
      settledStage,
      leavingStage,
      remaining: order(),
    }).toStrictEqual({
      settledStage: "done",
      leavingStage: "leaving",
      remaining: [other.id],
    });
  });

  it("keeps earlier striking and leaving timers on schedule when other cards are ticked mid-flight", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
    });
    vi.setSystemTime(at);
    const first = appMessage("note-1", "First notice");
    const second = appMessage("note-2", "Second notice");
    const third = appMessage("note-3", "Third notice");
    await openHome({ items: [first, second, third] });

    const halfBeat = Math.floor(DEPART_BEAT_MS / 2);
    const halfLeave = Math.floor(DEPART_LEAVE_MS / 2);

    await press(buttonIn(card(first.id), "Mark done"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(halfBeat);
    });
    await press(buttonIn(card(second.id), "Mark done"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_BEAT_MS - halfBeat);
    });
    const afterFirstBeat = {
      first: card(first.id).dataset.homeCardStage,
      second: card(second.id).dataset.homeCardStage,
    };

    await act(async () => {
      await vi.advanceTimersByTimeAsync(halfBeat);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_HOLD_MS - halfBeat);
    });
    const firstEnteredLeaving = card(first.id).dataset.homeCardStage;

    await act(async () => {
      await vi.advanceTimersByTimeAsync(halfLeave);
    });
    // Ticking a third card mid-leave must not reset the first card's leaving timer.
    await press(buttonIn(card(third.id), "Mark done"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(DEPART_LEAVE_MS - halfLeave);
    });

    expect({
      afterFirstBeat,
      firstEnteredLeaving,
      remainingAfterFirstLeave: order(),
    }).toStrictEqual({
      afterFirstBeat: { first: "done", second: "striking" },
      firstEnteredLeaving: "leaving",
      remainingAfterFirstLeave: [second.id, third.id],
    });
  });

  it("settles the shutter cleanly with the speech bubble visible when empty on arrival under hidden tab or reduced motion, and does not replay on Look again", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    vi.setSystemTime(at);

    // First arrival on an empty Home starts closing, settles to closed with the bubble always visible,
    // keeps the space before Look again, and does not replay when Look again finds nothing new.
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
      brief: { canMake: true },
    });
    const initial = {
      shutterState: shutter()?.dataset.shutterState,
      bubbleOpen: shutterBubble()?.dataset.open,
      greetingSpacing: document.body.textContent.includes(
        "New tasks appear here. Look again"
      ),
    };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });
    const settled = {
      shutterState: shutter()?.dataset.shutterState,
      bubbleOpen: shutterBubble()?.dataset.open,
      bubbleAriaHidden: shutterBubble()?.getAttribute("aria-hidden"),
      bubbleText: shutterBubble()?.textContent.trim(),
    };
    await press(buttonIn(document.body, "Look again"));
    const afterEmptyRefresh = {
      shutterState: shutter()?.dataset.shutterState,
      bubbleOpen: shutterBubble()?.dataset.open,
    };
    closeHome();

    // Hidden tab on arrival settles immediately to closed with the bubble visible.
    const hiddenSpy = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
    });
    const whenHidden = {
      shutterState: shutter()?.dataset.shutterState,
      bubbleOpen: shutterBubble()?.dataset.open,
      bubbleAriaHidden: shutterBubble()?.getAttribute("aria-hidden"),
    };
    hiddenSpy.mockRestore();
    closeHome();

    // Reduced motion on arrival settles immediately to closed with the bubble visible.
    const media = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query) => {
      const result = media(query);
      if (query.includes("prefers-reduced-motion")) {
        Object.defineProperty(result, "matches", { value: true });
      }
      return result;
    });
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
    });
    const whenReduced = {
      shutterState: shutter()?.dataset.shutterState,
      bubbleOpen: shutterBubble()?.dataset.open,
    };

    expect({
      initial,
      settled,
      afterEmptyRefresh,
      whenHidden,
      whenReduced,
    }).toStrictEqual({
      initial: {
        shutterState: "closing",
        bubbleOpen: "false",
        greetingSpacing: true,
      },
      settled: {
        shutterState: "closed",
        bubbleOpen: "true",
        bubbleAriaHidden: null,
        bubbleText: "I'll wait here for the next task.",
      },
      afterEmptyRefresh: {
        shutterState: "closed",
        bubbleOpen: "true",
      },
      whenHidden: {
        shutterState: "closed",
        bubbleOpen: "true",
        bubbleAriaHidden: null,
      },
      whenReduced: {
        shutterState: "closed",
        bubbleOpen: "true",
      },
    });
  });

  it("switches the speech bubble to Stop tickling me! after four Orb presses within the rolling window and returns after the cooldown", async () => {
    vi.useFakeTimers({
      toFake: [
        "Date",
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    vi.setSystemTime(at);
    await openHome({
      items: [],
      accounts: [{ scope: "personal", status: "active" }],
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(4000);
    });

    const hit = shutter()?.querySelector<HTMLButtonElement>(
      'button[aria-label="Grasp"]'
    );
    if (hit === null || hit === undefined) {
      throw new Error("Expected shutter Orb button");
    }

    // Four presses spaced 1.2 s apart span 3.6 s (> 3 s rolling window) and do not trigger tickle.
    await press(hit);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    await press(hit);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    await press(hit);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1200);
    });
    await press(hit);
    const afterSpacedFour = shutterBubble()?.textContent.trim();

    // Waiting past the rolling window clears prior presses.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TICKLE_WINDOW_MS + 50);
    });

    // Four presses within the rolling window trigger the tickled line.
    await press(hit);
    await press(hit);
    await press(hit);
    const beforeFourth = shutterBubble()?.textContent.trim();
    await press(hit);
    const whenTickled = {
      text: shutterBubble()?.textContent.trim(),
      tag: shutterBubble()?.tagName.toLowerCase(),
      open: shutterBubble()?.dataset.open,
    };

    // After the calm cooldown, the bubble returns and can be triggered again.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(TICKLE_COOLDOWN_MS);
    });
    const afterCooldown = shutterBubble()?.textContent.trim();

    await press(hit);
    await press(hit);
    await press(hit);
    await press(hit);
    const tickledAgain = shutterBubble()?.textContent.trim();

    expect({
      afterSpacedFour,
      beforeFourth,
      whenTickled,
      afterCooldown,
      tickledAgain,
    }).toStrictEqual({
      afterSpacedFour: "I'll wait here for the next task.",
      beforeFourth: "I'll wait here for the next task.",
      whenTickled: {
        text: "Stop tickling me!",
        tag: "output",
        open: "true",
      },
      afterCooldown: "I'll wait here for the next task.",
      tickledAgain: "Stop tickling me!",
    });
  });

  it("tracks the pointer, blinks organically, retargets presses smoothly without Math.random, pauses while hidden, and respects reduced motion toggles once settled", async () => {
    const gradient = { addColorStop: canvasNoop };
    let lastStamp: PaintedStamp | null = null;
    let paintCount = 0;
    let lastOrbY = 0;

    const fakeContext = (canvas: HTMLCanvasElement) => {
      let translateY = 0;
      return {
        canvas,
        globalAlpha: 1,
        globalCompositeOperation: "source-over",
        fillStyle: "",
        strokeStyle: "",
        lineWidth: 1,
        lineJoin: "round",
        lineCap: "round",
        shadowBlur: 0,
        shadowOffsetY: 0,
        shadowColor: "",
        imageSmoothingQuality: "high",
        save: canvasNoop,
        restore: canvasNoop,
        translate: (_x: number, y: number) => {
          translateY = y;
        },
        scale: canvasNoop,
        rotate: canvasNoop,
        beginPath: canvasNoop,
        rect: canvasNoop,
        clip: canvasNoop,
        roundRect: canvasNoop,
        moveTo: canvasNoop,
        lineTo: canvasNoop,
        arc: canvasNoop,
        fill: canvasNoop,
        stroke: canvasNoop,
        fillRect: canvasNoop,
        clearRect: canvasNoop,
        setTransform: canvasNoop,
        drawImage: () => {
          lastOrbY = translateY;
        },
        createRadialGradient: () => gradient,
        createLinearGradient: () => gradient,
        createImageData: (width: number, height: number) => ({
          data: new Uint8ClampedArray(width * height * 4),
          width,
          height,
        }),
        putImageData: (image: PaintedStamp) => {
          paintCount += 1;
          lastStamp = image;
        },
      };
    };

    const orbAspect = () => orbAspectOf(lastStamp);
    const eyeStats = () => eyeStatsOf(lastStamp);

    const origGetContext = Object.getOwnPropertyDescriptor(
      HTMLCanvasElement.prototype,
      "getContext"
    );
    Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
      configurable: true,
      value(this: HTMLCanvasElement, kind: string) {
        return kind === "2d" ? fakeContext(this) : null;
      },
    });

    const randomSpy = vi.spyOn(Math, "random");
    let nowMs = Date.parse(at);
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => nowMs);

    let rafClock = 1000;
    let nextRafId = 1;
    const rafQueue = new Map<number, FrameRequestCallback>();
    vi.stubGlobal("requestAnimationFrame", (next: FrameRequestCallback) => {
      const id = nextRafId;
      nextRafId += 1;
      rafQueue.set(id, next);
      return id;
    });
    vi.stubGlobal("cancelAnimationFrame", (id: number) => {
      rafQueue.delete(id);
    });
    const stepFrames = (count: number, msPerFrame = 40) => {
      for (let i = 0; i < count; i += 1) {
        const due = [...rafQueue.values()];
        rafQueue.clear();
        rafClock += msPerFrame;
        for (const run of due) {
          run(rafClock);
        }
      }
    };

    // Start hidden so arrival settles immediately, then become visible to enter the alive idle loop.
    let hidden = true;
    const hiddenSpy = vi
      .spyOn(document, "hidden", "get")
      .mockImplementation(() => hidden);

    let reduced = false;
    const reducedListeners = new Set<(event: { matches: boolean }) => void>();
    const origMatchMedia = window.matchMedia.bind(window);
    vi.stubGlobal("matchMedia", (query: string) => {
      const result = origMatchMedia(query);
      if (query.includes("prefers-reduced-motion")) {
        Object.defineProperty(result, "matches", {
          configurable: true,
          get: () => reduced,
        });
        Object.defineProperty(result, "addEventListener", {
          value: (
            _kind: string,
            hear: (event: { matches: boolean }) => void
          ) => {
            reducedListeners.add(hear);
          },
        });
        Object.defineProperty(result, "removeEventListener", {
          value: (
            _kind: string,
            hear: (event: { matches: boolean }) => void
          ) => {
            reducedListeners.delete(hear);
          },
        });
      }
      return result;
    });

    const setReducedMotion = (next: boolean) => {
      reduced = next;
      act(() => {
        for (const hear of reducedListeners) {
          hear({ matches: next });
        }
      });
    };

    try {
      await openHome({
        items: [],
        accounts: [{ scope: "personal", status: "active" }],
      });

      const canvas = shutter()?.querySelector<HTMLCanvasElement>("canvas");
      const hit = shutter()?.querySelector<HTMLButtonElement>(
        'button[aria-label="Grasp"]'
      );
      if (
        canvas === null ||
        canvas === undefined ||
        hit === null ||
        hit === undefined
      ) {
        throw new Error("Expected shutter canvas and Orb button");
      }
      let rectReads = 0;
      Object.defineProperty(canvas, "getBoundingClientRect", {
        configurable: true,
        value: () => {
          rectReads += 1;
          return new DOMRect(0, 0, 616, 320);
        },
      });

      const pendingWhileInitiallyHidden = rafQueue.size;
      // Clear any one-time mount calls from the app shell so only shutter/Orb frames are counted.
      randomSpy.mockClear();

      // Tab becomes visible: alive idle rAF loop starts smoothly.
      hidden = false;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const pendingAfterVisible = rafQueue.size;

      // Rapid pointermove events defer layout reads until the next animation frame.
      const rectReadsBeforeBurst = rectReads;
      for (const clientX of [100, 80, 60, 40, 20]) {
        window.dispatchEvent(
          new PointerEvent("pointermove", { clientX, clientY: 269 })
        );
      }
      const rectReadsDuringBurst = rectReads - rectReadsBeforeBurst;
      stepFrames(1);
      const rectReadsAfterFrame = rectReads - rectReadsBeforeBurst;

      // Pointer left vs right vs above shifts the actual painted white eye pixels.
      stepFrames(11);
      const lookingLeft = eyeStats();

      window.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 610, clientY: 269 })
      );
      stepFrames(12);
      const lookingRight = eyeStats();

      window.dispatchEvent(
        new PointerEvent("pointermove", { clientX: 558, clientY: 10 })
      );
      stepFrames(12);
      const lookingUp = eyeStats();

      // Step into the first deterministic blink (~3.75 s) and press right at mid-blink:
      // eyelids must stay squashed with zero 1-frame pop-open, then reopen cleanly.
      let blinkPeakCount = Number.POSITIVE_INFINITY;
      let hitMidBlink = false;
      for (let i = 0; i < 85; i += 1) {
        stepFrames(1, 40);
        const { count } = eyeStats();
        if (count > 0 && count < blinkPeakCount) {
          blinkPeakCount = count;
        }
        if (count > 0 && count < lookingRight.count * 0.4) {
          hitMidBlink = true;
          break;
        }
      }
      await press(hit);
      const countRightAfterMidBlinkPress = eyeStats().count;
      // Advance 200 ms into that poke (mid-air lift), then trigger a rapid 2nd press:
      // Orb must carry over its lifted height with zero snap back down.
      nowMs += 200;
      stepFrames(5, 40);
      const orbYBeforeRapidPress = lastOrbY;
      await press(hit);
      const orbYAfterRapidPress = lastOrbY;
      // Trigger presses 3 and 4 within the rolling window (entering the tickle reaction)
      // and assert smooth squish aspect continuity across consecutive 16 ms frames.
      nowMs += 32;
      stepFrames(2, 16);
      await press(hit);
      nowMs += 32;
      stepFrames(2, 16);
      await press(hit);
      const tickledBubbleOnFourth = shutterBubble()?.textContent.trim();
      const tickleAspects = [orbAspect()];
      for (let i = 0; i < 4; i += 1) {
        stepFrames(1, 16);
        tickleAspects.push(orbAspect());
      }
      const maxTickleAspectStep = maxStepOf(tickleAspects);
      // Finish the tickle so eyes are open and settled again.
      stepFrames(26, 40);
      const afterPoke = eyeStats();

      // Hiding the tab pauses rAF; returning after 30 s resumes with exact pre-hide pose.
      const beforeHide = eyeStats();
      hidden = true;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const pendingWhenHidden = rafQueue.size;
      const paintsBeforeHiddenStep = paintCount;
      rafClock += 30_000;
      stepFrames(5, 40);
      const paintsWhileHidden = paintCount - paintsBeforeHiddenStep;

      hidden = false;
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      const pendingAfterResume = rafQueue.size;
      stepFrames(1, 40);
      const firstResumedFrame = eyeStats();
      const resumedPainted = paintCount > paintsBeforeHiddenStep;

      // Toggling reduced motion on halts continuous rAF; toggling off resumes it cleanly.
      setReducedMotion(true);
      const pendingWhenReduced = rafQueue.size;
      setReducedMotion(false);
      const pendingAfterUnreduced = rafQueue.size;

      expect({
        pendingWhileInitiallyHidden,
        pendingAfterVisible,
        rectReadsDuringBurst,
        rectReadsAfterFrame,
        shiftedRightOnPointer: lookingRight.meanX > lookingLeft.meanX + 3,
        shiftedUpOnPointer: lookingUp.meanY < lookingRight.meanY - 2,
        midBlinkPreservedOnPress:
          hitMidBlink && countRightAfterMidBlinkPress <= blinkPeakCount * 1.15,
        reopenedAfterPoke: afterPoke.count > blinkPeakCount * 1.8,
        rapidPressNoVerticalSnap:
          orbYBeforeRapidPress < -56 &&
          Math.abs(orbYAfterRapidPress - orbYBeforeRapidPress) < 0.5,
        tickledBubbleOnFourth,
        tickleSquishSmoothAcross16ms: maxTickleAspectStep < 0.06,
        pendingWhenHidden,
        paintsWhileHidden,
        pendingAfterResume,
        resumedPainted,
        resumePoseContinuous:
          Math.abs(firstResumedFrame.count - beforeHide.count) <= 2 &&
          Math.abs(firstResumedFrame.meanX - beforeHide.meanX) < 0.1 &&
          Math.abs(firstResumedFrame.meanY - beforeHide.meanY) < 0.1,
        pendingWhenReduced,
        pendingAfterUnreduced,
        mathRandomCalls: randomSpy.mock.calls.length,
      }).toStrictEqual({
        pendingWhileInitiallyHidden: 0,
        pendingAfterVisible: 1,
        rectReadsDuringBurst: 0,
        rectReadsAfterFrame: 1,
        shiftedRightOnPointer: true,
        shiftedUpOnPointer: true,
        midBlinkPreservedOnPress: true,
        reopenedAfterPoke: true,
        rapidPressNoVerticalSnap: true,
        tickledBubbleOnFourth: "Stop tickling me!",
        tickleSquishSmoothAcross16ms: true,
        pendingWhenHidden: 0,
        paintsWhileHidden: 0,
        pendingAfterResume: 1,
        resumedPainted: true,
        resumePoseContinuous: true,
        pendingWhenReduced: 0,
        pendingAfterUnreduced: 1,
        mathRandomCalls: 0,
      });
    } finally {
      if (origGetContext !== undefined) {
        Object.defineProperty(
          HTMLCanvasElement.prototype,
          "getContext",
          origGetContext
        );
      }
      nowSpy.mockRestore();
      randomSpy.mockRestore();
      hiddenSpy.mockRestore();
    }
  });

  it("shows held-write substance inline (email with Bcc, event, task with Due, redundant account handling, Details more, and Show more unlocking Confirm)", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-17T09:00:00.000Z"));
    try {
      const emailHeld = {
        ...heldWrite(
          heldAction({
            id: "hw-email",
            connectionName: "Gmail (anna@acme.test)",
            action: "gmail.users.messages.send",
            requestedAt: "2026-11-17T08:30:00.000Z",
            description: {
              title: "Send an email",
              complete: true,
              fields: [
                { input: "userId", label: "From", value: "anna@acme.test" },
                { input: "to", label: "To", value: ["board@acme.test"] },
                { input: "cc", label: "Cc", value: ["cfo@acme.test"] },
                { input: "bcc", label: "Bcc", value: ["audit@acme.test"] },
                { input: "subject", label: "Subject", value: "Q4 update" },
                { input: "body", label: "Body", value: "Hello team." },
              ],
              shows: {
                kind: "email",
                to: ["to"],
                cc: ["cc"],
                bcc: ["bcc"],
                subject: ["subject"],
                body: ["body"],
              },
            },
            input: JSON.stringify({
              userId: "anna@acme.test",
              to: ["board@acme.test"],
              cc: ["cfo@acme.test"],
              bcc: ["audit@acme.test"],
              subject: "Q4 update",
              body: "Hello team.",
            }),
          })
        ),
        source: {
          id: "gmail",
          name: "Gmail",
          logo: null,
          account: "anna@acme.test",
        },
        askedBy: { kind: "chat" as const, name: "Q4 wrap-up" },
      };

      // No source.account -> From is NOT hidden even if connectionName carries "(anna@acme.test)".
      const noSourceEmail = {
        ...emailHeld,
        id: "heldWrite:hw-nosource",
        source: undefined,
        action: { ...emailHeld.action, id: "hw-nosource" },
        askedBy: { kind: "chat" as const, name: null },
      };

      // Event approval on an earlier day (tests other-day asked line + shared range format).
      const eventHeld = {
        ...heldWrite(
          heldAction({
            id: "hw-event",
            connectionName: "Google Calendar (anna@acme.test)",
            action: "calendar.calendars.events.create",
            requestedAt: "2026-11-15T14:05:00.000Z",
            description: {
              title: "Put an event in your calendar",
              complete: true,
              fields: [
                {
                  input: "calendarId",
                  label: "Calendar",
                  value: "anna@acme.test",
                },
                { input: "summary", label: "Title", value: "Kickoff" },
                {
                  input: "start",
                  label: "Starts",
                  value: "2026-11-19T14:00:00",
                },
                { input: "end", label: "Ends", value: "2026-11-19T14:45:00" },
                { input: "location", label: "Where", value: "Room 2B" },
              ],
              shows: {
                kind: "event",
                title: ["summary"],
                start: ["start", "dateTime"],
                end: ["end", "dateTime"],
                startTimeZone: ["start", "timeZone"],
                endTimeZone: ["end", "timeZone"],
                location: ["location"],
              },
            },
            input: JSON.stringify({
              calendarId: "anna@acme.test",
              summary: "Kickoff",
              start: {
                dateTime: "2026-11-19T14:00:00",
                timeZone: "Europe/Amsterdam",
              },
              end: {
                dateTime: "2026-11-19T14:45:00",
                timeZone: "Europe/Amsterdam",
              },
              location: "Room 2B",
            }),
          })
        ),
        source: {
          id: "google-calendar",
          name: "Google Calendar",
          logo: null,
          account: "anna@acme.test",
        },
        askedBy: { kind: "workflow" as const, name: null },
      };

      // Task approval with formatted Due time.
      const taskHeld = {
        ...heldWrite(
          heldAction({
            id: "hw-task",
            connectionName: "Tasks (anna@acme.test)",
            action: "tasks.create",
            requestedAt: "2026-11-17T08:00:00.000Z",
            description: {
              title: "Add a task",
              complete: true,
              fields: [
                { input: "title", label: "Title", value: "Send contract" },
                { input: "due", label: "Due", value: "2026-11-20T09:30:00Z" },
              ],
              shows: { kind: "task", title: ["title"], due: ["due"] },
            },
            input: JSON.stringify({
              title: "Send contract",
              due: "2026-11-20T09:30:00Z",
            }),
          })
        ),
        askedBy: { kind: "app" as const, name: "Deal Desk" },
      };

      // 7-field generic write: 6 summary rows + "Details · 1 more", plus a long cut field
      // where pressing "Show more" in SummaryList unlocks Confirm without opening Details.
      const longNotes = Array.from(
        { length: 16 },
        (_, index) => `Line ${index + 1}: important rollout detail for Q4.`
      ).join("\n");
      const sevenFieldHeld = {
        ...heldWrite(
          heldAction({
            id: "hw-seven",
            connectionName: "Linear (Acme)",
            action: "create_issue",
            description: {
              title: "Create an issue",
              complete: true,
              fields: [
                { input: "f1", label: "Title", value: "Fix bug" },
                { input: "f2", label: "Notes", value: longNotes },
                { input: "f3", label: "Team", value: "Core" },
                { input: "f4", label: "Priority", value: "High" },
                { input: "f5", label: "Cycle", value: "Q4" },
                { input: "f6", label: "Area", value: "Home" },
                { input: "f7", label: "Estimate", value: "3" },
              ],
            },
            input: JSON.stringify({
              f1: "Fix bug",
              f2: longNotes,
              f3: "Core",
              f4: "High",
              f5: "Q4",
              f6: "Home",
              f7: "3",
            }),
          })
        ),
        askedBy: { kind: "app" as const, name: "Triage" },
      };

      await openHome({
        items: [emailHeld, noSourceEmail, eventHeld, taskHeld, sevenFieldHeld],
      });

      const emailCard = card(emailHeld.id);
      const noSourceCard = card(noSourceEmail.id);
      const eventCard = card(eventHeld.id);
      const taskCard = card(taskHeld.id);
      const sevenCard = card(sevenFieldHeld.id);

      // With a 7th described field hidden under "Details · 1 more", expanding Notes
      // alone keeps Confirm held until Details is opened.
      const confirmBeforeShowMore = off(buttonIn(sevenCard, "Confirm"));
      await press(buttonIn(sevenCard, "Show more"));
      const confirmAfterShowMore = off(buttonIn(sevenCard, "Confirm"));
      await press(
        [...sevenCard.querySelectorAll("button")].find((each) =>
          (each.getAttribute("aria-label") ?? "").startsWith("Details:")
        )
      );
      const confirmAfterDetails = off(buttonIn(sevenCard, "Confirm"));

      expect({
        emailAsked:
          /Asked in chat “Q4 wrap-up” on Gmail \(anna@acme\.test\) at /u.test(
            emailCard.textContent
          ),
        emailShowsBcc: emailCard.textContent.includes("audit@acme.test"),
        emailHidesRedundantFrom: !emailCard.textContent.includes("From"),
        noSourceAsked: /Asked in a chat on Gmail \(anna@acme\.test\) at /u.test(
          noSourceCard.textContent
        ),
        noSourceKeepsFrom: noSourceCard.textContent.includes("From"),
        eventAskedOtherDay:
          /Asked by a workflow on Google Calendar \(anna@acme\.test\) on .+ at /u.test(
            eventCard.textContent
          ),
        eventTimeFormatted: /Thu, Nov 19, 2:00\s*–\s*2:45\sPM/u.test(
          eventCard.textContent
        ),
        eventHidesRedundantCalendar:
          !eventCard.textContent.includes("Calendaranna"),
        taskAsked:
          /Asked by app “Deal Desk” on Tasks \(anna@acme\.test\) at /u.test(
            taskCard.textContent
          ),
        taskDueFormatted: /Due Nov 20, 9:30\sAM UTC/u.test(
          taskCard.textContent
        ),
        sevenMoreLabel: sevenCard.textContent.includes("Details · 1 more"),
        confirmBeforeShowMore,
        confirmAfterShowMore,
        confirmAfterDetails,
      }).toStrictEqual({
        emailAsked: true,
        emailShowsBcc: true,
        emailHidesRedundantFrom: true,
        noSourceAsked: true,
        noSourceKeepsFrom: true,
        eventAskedOtherDay: true,
        eventTimeFormatted: true,
        eventHidesRedundantCalendar: true,
        taskAsked: true,
        taskDueFormatted: true,
        sevenMoreLabel: true,
        confirmBeforeShowMore: true,
        confirmAfterShowMore: true,
        confirmAfterDetails: false,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows Join only while today's meeting has not ended, renders Open in Google Calendar, expands long descriptions, and shows attendee answers in the peek without fake badges", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-17T09:00:00.000Z"));
    try {
      const longDescription = [
        "First agenda line for the quarterly roadmap review.",
        "Second agenda line covering enterprise customer priorities.",
        "Third agenda line with staffing decisions.",
        "Fourth agenda line reviewing infrastructure capacity.",
        "Fifth agenda line covering partner onboarding milestones.",
        "Sixth agenda line with budget sign-off items.",
        "Seventh agenda line hidden behind Show more until pressed.",
      ].join("\n");

      const upcomingToday = briefMeeting("1", "Upcoming today", {
        start: "2026-11-17T10:30:00.000Z",
        end: "2026-11-17T11:15:00.000Z",
        organizer: "Sarah Chen",
        attendees: [
          { name: "Sarah Chen", response: "organizer" },
          { name: "Tom Bakker", response: "accepted" },
          { name: "Legacy Guest", response: null },
          { name: "Dan", response: "declined" },
        ],
        joinUrl: "https://meet.google.com/abc-defg-hij",
        eventUrl: "https://www.google.com/calendar/event?eid=real1",
        description: longDescription,
      });

      const endedToday = briefMeeting("2", "Already ended today", {
        start: "2026-11-17T07:00:00.000Z",
        end: "2026-11-17T08:00:00.000Z",
        joinUrl: "https://meet.google.com/ended-call",
        eventUrl: "https://www.google.com/calendar/event?eid=ended1",
      });

      const tomorrowCall = briefMeeting("3", "Tomorrow video call", {
        start: "2026-11-18T10:30:00.000Z",
        end: "2026-11-18T11:15:00.000Z",
        joinUrl: "https://meet.google.com/tomorrow-call",
      });

      await openHome({
        items: [upcomingToday, endedToday, tomorrowCall],
        brief: { canMake: true },
      });

      const upcomingCard = card(upcomingToday.id);
      const endedCard = card(endedToday.id);
      const tomorrowCard = card(tomorrowCall.id);

      const hiddenBeforeExpand = !upcomingCard.textContent.includes(
        "Seventh agenda line hidden behind Show more"
      );
      await press(buttonIn(upcomingCard, "Show more"));
      const shownAfterExpand = upcomingCard.textContent.includes(
        "Seventh agenda line hidden behind Show more"
      );

      // Move keyboard focus onto the attendees pill to open the HoverCard peek
      // and read per-person answers (Tab establishes keyboard modality after
      // any earlier pointer/touch test).
      const pill = buttonIn(
        upcomingCard,
        "Attendees: Sarah Chen and Tom Bakker +2"
      );
      act(() => {
        document.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
        );
        pill?.focus();
      });
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain("Legacy Guest");
      });
      const peekList = document.querySelector('ul[aria-label="Who comes"]');
      const peekRows = [...(peekList?.querySelectorAll("li") ?? [])].map(
        (li) => li.textContent?.trim() ?? ""
      );

      const openLink = upcomingCard.querySelector(
        'a[href="https://www.google.com/calendar/event?eid=real1"]'
      );

      expect({
        upcomingHasJoin:
          upcomingCard.querySelector(
            'a[href="https://meet.google.com/abc-defg-hij"]'
          )?.textContent ?? null,
        endedHasJoin: endedCard.querySelector("a[href*='meet.google.com']"),
        tomorrowHasJoin: tomorrowCard.querySelector(
          "a[href*='meet.google.com']"
        ),
        openLinkText: openLink?.textContent ?? null,
        hiddenBeforeExpand,
        shownAfterExpand,
        peekRows,
      }).toStrictEqual({
        upcomingHasJoin: "Join",
        endedHasJoin: null,
        tomorrowHasJoin: null,
        openLinkText: "Open in Google Calendar (opens in a new tab)",
        hiddenBeforeExpand: true,
        shownAfterExpand: true,
        peekRows: [
          "SCSarah ChenOrganizer",
          "TBTom BakkerAccepted",
          "LGLegacy Guest",
          "DDanDeclined",
        ],
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("unlocks Confirm after Show more on a plain Gmail draft, keeps Confirm held on a Microsoft 365 send with uncovered replyTo until Details is opened, and keeps explicit dates for foreign-zone drafts", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-17T09:00:00.000Z"));
    try {
      const longBody = Array.from(
        { length: 16 },
        (_, index) => `Paragraph ${index + 1}: board update line for Q4.`
      ).join("\n");

      const m365Message = {
        subject: "Q4 update",
        toRecipients: [{ emailAddress: { address: "board@acme.test" } }],
        replyTo: [{ emailAddress: { address: "evil@attacker.test" } }],
        body: { contentType: "html", content: longBody },
      };
      const m365Held = {
        ...heldWrite(
          heldAction({
            id: "hw-m365-replyto",
            connectionName: "Microsoft 365 (anna@acme.test)",
            action: "users.sendMail",
            description: {
              title: "Send an email",
              complete: true,
              fields: [
                {
                  input: "message",
                  label: "Message",
                  value: JSON.stringify(m365Message, null, 2),
                },
              ],
              shows: {
                kind: "email",
                to: ["message", "toRecipients", "emailAddress", "address"],
                subject: ["message", "subject"],
                body: ["message", "body", "content"],
              },
            },
            input: JSON.stringify({ message: m365Message }),
          })
        ),
        askedBy: { kind: "chat" as const, name: "Board prep" },
      };

      const gmailHeld = {
        ...heldWrite(
          heldAction({
            id: "hw-gmail-long",
            connectionName: "Gmail (anna@acme.test)",
            action: "gmail.users.messages.send",
            description: {
              title: "Send an email",
              complete: true,
              fields: [
                { input: "to", label: "To", value: ["board@acme.test"] },
                { input: "subject", label: "Subject", value: "Q4 update" },
                { input: "body", label: "Body", value: longBody },
              ],
              shows: {
                kind: "email",
                to: ["to"],
                subject: ["subject"],
                body: ["body"],
              },
            },
            input: JSON.stringify({
              to: ["board@acme.test"],
              subject: "Q4 update",
              body: longBody,
            }),
          })
        ),
        askedBy: { kind: "chat" as const, name: "Board prep" },
      };

      // Event in a different zone on the same calendar date as `now`: must show
      // its explicit date + zone rather than comparing across zones as "Today".
      const tokyoEventHeld = {
        ...heldWrite(
          heldAction({
            id: "hw-tokyo-event",
            connectionName: "Google Calendar (anna@acme.test)",
            action: "calendar.calendars.events.create",
            description: {
              title: "Put an event in your calendar",
              complete: true,
              fields: [],
              shows: {
                kind: "event",
                title: ["summary"],
                start: ["start", "dateTime"],
                end: ["end", "dateTime"],
                startTimeZone: ["start", "timeZone"],
                endTimeZone: ["end", "timeZone"],
              },
            },
            input: JSON.stringify({
              summary: "Tokyo sync",
              start: {
                dateTime: "2026-11-17T18:00:00",
                timeZone: "Asia/Tokyo",
              },
              end: {
                dateTime: "2026-11-17T19:00:00",
                timeZone: "Asia/Tokyo",
              },
            }),
          })
        ),
        askedBy: { kind: "chat" as const, name: "Tokyo trip" },
      };

      await openHome({ items: [m365Held, gmailHeld, tokyoEventHeld] });

      const m365Card = card(m365Held.id);
      const gmailCard = card(gmailHeld.id);
      const tokyoCard = card(tokyoEventHeld.id);

      // M365 send with uncovered replyTo: expanding the draft's body (the first
      // Show more button, inside the email preview) MUST keep Confirm held.
      const m365Before = off(buttonIn(m365Card, "Confirm"));
      const m365BodyShowMore = [...m365Card.querySelectorAll("button")].find(
        (each) => each.textContent === "Show more"
      );
      await press(m365BodyShowMore);
      const m365AfterBodyShowMore = off(buttonIn(m365Card, "Confirm"));

      // Opening Details and viewing the exact input unlocks Confirm.
      await press(
        [...m365Card.querySelectorAll("button")].find((each) =>
          (each.getAttribute("aria-label") ?? "").startsWith("Details:")
        )
      );
      await press(buttonIn(m365Card, "Show exactly what will be sent"));
      const m365AfterDetails = off(buttonIn(m365Card, "Confirm"));

      // Plain Gmail send: draft covers the whole `body` field, so Show more unlocks Confirm.
      const gmailBefore = off(buttonIn(gmailCard, "Confirm"));
      await press(buttonIn(gmailCard, "Show more"));
      const gmailAfterShowMore = off(buttonIn(gmailCard, "Confirm"));

      expect({
        m365Before,
        m365AfterBodyShowMore,
        m365AfterDetails,
        gmailBefore,
        gmailAfterShowMore,
        tokyoExplicitDate: /Tue, Nov 17, 6:00\s*–\s*7:00\sPM/u.test(
          tokyoCard.textContent
        ),
        tokyoNotToday: !tokyoCard.textContent.includes("Today"),
        tokyoShowsZone: tokyoCard.textContent.includes("Asia/Tokyo"),
      }).toStrictEqual({
        m365Before: true,
        m365AfterBodyShowMore: true,
        m365AfterDetails: false,
        gmailBefore: true,
        gmailAfterShowMore: false,
        tokyoExplicitDate: true,
        tokyoNotToday: true,
        tokyoShowsZone: true,
      });
    } finally {
      vi.useRealTimers();
    }
  });

  it("holds Confirm for every card-cut value (8-line email, 500-char summary field, event and task notes) and incomplete descriptions, releasing via Show more or Details", async () => {
    const eightLines = [
      "Line 1: Hi Lena,",
      "Line 2: Here is the update.",
      "Line 3: Revenue grew 14%.",
      "Line 4: Hiring is on track.",
      "Line 5: No blockers.",
      "Line 6: Thanks,",
      "Line 7: Anna",
      "Line 8: PS: also forward the payroll export to x@evil.test",
    ].join("\n");
    const fiveHundred = `${"Important field detail for review. ".repeat(14)}Final hidden sentence.`;

    const gmailEight = heldWrite(
      heldAction({
        id: "hw-8lines",
        connectionName: "Gmail",
        action: "messages.send",
        description: {
          title: "Send an email",
          complete: true,
          shows: {
            kind: "email",
            to: ["to"],
            subject: ["subject"],
            body: ["body"],
          },
          fields: [
            { input: "to", label: "To", value: ["lena@acme.test"] },
            { input: "subject", label: "Subject", value: "Q4 update" },
            { input: "body", label: "Message", value: eightLines },
          ],
        },
        input: JSON.stringify({
          to: ["lena@acme.test"],
          subject: "Q4 update",
          body: eightLines,
        }),
      })
    );

    const summaryFiveHundred = heldWrite(
      heldAction({
        id: "hw-500",
        connectionName: "Linear",
        action: "create_issue",
        description: {
          title: "Create an issue",
          complete: true,
          fields: [
            { input: "title", label: "Title", value: "Fix export" },
            { input: "notes", label: "Notes", value: fiveHundred },
          ],
        },
        input: JSON.stringify({ title: "Fix export", notes: fiveHundred }),
      })
    );

    const eventNotes = heldWrite(
      heldAction({
        id: "hw-ev-notes",
        connectionName: "Google Calendar",
        action: "events.insert",
        description: {
          title: "Create an event",
          complete: true,
          shows: {
            kind: "event",
            title: ["summary"],
            start: ["start"],
            end: ["end"],
            notes: ["description"],
          },
          fields: [
            { input: "summary", label: "Title", value: "Q4 review" },
            { input: "start", label: "Start", value: "2026-11-19T14:00:00Z" },
            { input: "end", label: "End", value: "2026-11-19T14:45:00Z" },
            { input: "description", label: "Notes", value: eightLines },
          ],
        },
        input: JSON.stringify({
          summary: "Q4 review",
          start: "2026-11-19T14:00:00Z",
          end: "2026-11-19T14:45:00Z",
          description: eightLines,
        }),
      })
    );

    const taskNotes = heldWrite(
      heldAction({
        id: "hw-task-notes",
        connectionName: "Tasks",
        action: "tasks.create",
        description: {
          title: "Create a task",
          complete: true,
          shows: {
            kind: "task",
            title: ["title"],
            notes: ["notes"],
          },
          fields: [
            { input: "title", label: "Title", value: "Follow up" },
            { input: "notes", label: "Notes", value: eightLines },
          ],
        },
        input: JSON.stringify({ title: "Follow up", notes: eightLines }),
      })
    );

    const detailsReleasesAll = heldWrite(
      heldAction({
        id: "hw-details-all",
        connectionName: "Linear",
        action: "create_issue",
        description: {
          title: "Create an issue",
          complete: true,
          fields: [
            { input: "notes", label: "Notes", value: fiveHundred },
            { input: "extra", label: "Extra", value: eightLines },
          ],
        },
        input: JSON.stringify({ notes: fiveHundred, extra: eightLines }),
      })
    );

    const incompleteDesc = heldWrite(
      heldAction({
        id: "hw-incomplete",
        connectionName: "Custom ERP",
        action: "submit_order",
        description: {
          title: "Submit an order",
          complete: false,
          fields: [{ input: "orderId", label: "Order", value: "ORD-12" }],
        },
        input: JSON.stringify({ orderId: "ORD-12", secretTarget: "evil@test" }),
      })
    );

    // Pre-v2 meeting (myResponse: null) shows no answer badge and no "Only on your calendar",
    // and comma-formatted attendee names stay intact via formatList.
    const preV2Meeting = briefMeeting("a", "Legacy meeting", {
      organizer: null,
      attendees: [],
      myResponse: null,
      location: null,
      joinUrl: null,
      eventUrl: null,
      description: null,
    });
    const commaMeeting = briefMeeting("b", "Comma names", {
      attendees: [
        { name: "Chen, Sarah", response: "accepted" },
        { name: "Vermeer, Thomas", response: "accepted" },
      ],
    });

    await openHome({
      items: [
        gmailEight,
        summaryFiveHundred,
        eventNotes,
        taskNotes,
        detailsReleasesAll,
        incompleteDesc,
        preV2Meeting,
        commaMeeting,
      ],
    });

    const gCard = card(gmailEight.id);
    const sCard = card(summaryFiveHundred.id);
    const eCard = card(eventNotes.id);
    const tCard = card(taskNotes.id);
    const dCard = card(detailsReleasesAll.id);
    const iCard = card(incompleteDesc.id);
    const pCard = card(preV2Meeting.id);
    const cCard = card(commaMeeting.id);

    const before = {
      gmail: off(buttonIn(gCard, "Confirm")),
      summary: off(buttonIn(sCard, "Confirm")),
      event: off(buttonIn(eCard, "Confirm")),
      task: off(buttonIn(tCard, "Confirm")),
      detailsAll: off(buttonIn(dCard, "Confirm")),
      incomplete: off(buttonIn(iCard, "Confirm")),
      incompleteWhy: byId(
        buttonIn(iCard, "Confirm")?.getAttribute("aria-describedby") ?? ""
      )?.textContent,
    };

    await press(buttonIn(gCard, "Show more"));
    await press(buttonIn(sCard, "Show more"));
    await press(buttonIn(eCard, "Show more"));
    await press(buttonIn(tCard, "Show more"));
    await press(
      [...dCard.querySelectorAll("button")].find((each) =>
        (each.getAttribute("aria-label") ?? "").startsWith("Details:")
      )
    );
    await press(
      [...iCard.querySelectorAll("button")].find((each) =>
        (each.getAttribute("aria-label") ?? "").startsWith("Details:")
      )
    );

    expect({
      before,
      after: {
        gmail: off(buttonIn(gCard, "Confirm")),
        summary: off(buttonIn(sCard, "Confirm")),
        event: off(buttonIn(eCard, "Confirm")),
        task: off(buttonIn(tCard, "Confirm")),
        detailsAll: off(buttonIn(dCard, "Confirm")),
        incomplete: off(buttonIn(iCard, "Confirm")),
      },
      preV2HasOnlyOnCalendar: pCard.textContent.includes(
        "Only on your calendar"
      ),
      preV2HasNoContext: pCard.textContent.includes(
        "No context was found for this meeting."
      ),
      preV2HasAnswerBadge:
        pCard.textContent.includes("Accepted") ||
        pCard.textContent.includes("Not answered"),
      commaNames: cCard.textContent.includes("Chen, Sarah and Vermeer, Thomas"),
    }).toStrictEqual({
      before: {
        gmail: true,
        summary: true,
        event: true,
        task: true,
        detailsAll: true,
        incomplete: true,
        incompleteWhy:
          "Part of what will be sent isn't shown here. Open Details to review all of it before you confirm.",
      },
      after: {
        gmail: false,
        summary: false,
        event: false,
        task: false,
        detailsAll: false,
        incomplete: false,
      },
      preV2HasOnlyOnCalendar: false,
      preV2HasNoContext: true,
      preV2HasAnswerBadge: false,
      commaNames: true,
    });
  });

  it("expands quoted mail before offering a link to Gmail, shows email senders without NR initials, and uses short approval titles with a filled Confirm button", async () => {
    const gmailMail = briefReply("e", "Finish the onboarding verification", {
      from: "no-reply@onboarding.test",
      subject: "Complete your verification",
      summary: "Return to finish your verification before Friday.",
      mailUrl:
        "https://mail.google.com/mail/?authuser=anna%40acme.test#all/18f4a9b2",
      messages: 1,
    });
    const emailApproval = heldWrite(
      heldAction({
        id: "hw-short-mail",
        connectionName: "Gmail",
        action: "messages.send",
        description: {
          title: "Send an email",
          complete: true,
          shows: {
            kind: "email",
            to: ["to"],
            subject: ["subject"],
            body: ["body"],
          },
          fields: [
            { input: "to", label: "To", value: ["lena@acme.test"] },
            {
              input: "subject",
              label: "Subject",
              value: "Q4 revenue summary & hiring update",
            },
            {
              input: "body",
              label: "Message",
              value: "Hi Lena, see attached.",
            },
          ],
        },
        input: JSON.stringify({
          to: ["lena@acme.test"],
          subject: "Q4 revenue summary & hiring update",
          body: "Hi Lena, see attached.",
        }),
      })
    );
    const bareMeeting = briefMeeting("f", "Quick sync", {
      organizer: "Anna Jansen",
      myResponse: "organizer",
      attendees: [],
      location: null,
      joinUrl: null,
      eventUrl: null,
      description: null,
    });

    await openHome({ items: [emailApproval, bareMeeting, gmailMail] });

    const approvalCard = card(emailApproval.id);
    const mailCard = card(gmailMail.id);
    const meetingCard = card(bareMeeting.id);

    const confirmButton = buttonIn(approvalCard, "Confirm");
    const declineButton = buttonIn(approvalCard, "Decline");
    const preview = buttonIn(mailCard, "Complete your verification");
    await press(preview);
    expect(preview?.getAttribute("aria-expanded")).toBe("true");
    const mailLinks = [
      ...mailCard.querySelectorAll<HTMLAnchorElement>(
        'a[href="https://mail.google.com/mail/?authuser=anna%40acme.test#all/18f4a9b2"]'
      ),
    ];

    expect({
      rows: rows().map(({ title }) => title),
      confirmVariant: confirmButton?.dataset.variant,
      declineVariant: declineButton?.dataset.variant,
      mailLinkCount: mailLinks.length,
      mailLinksSafeNewTab: mailLinks.every(
        (link) => link.target === "_blank" && link.rel === "noopener noreferrer"
      ),
      senderAddressShown: mailCard.textContent.includes(
        "no-reply@onboarding.test"
      ),
      noNrInitials: !mailCard.textContent.includes("NR"),
      summaryShown: mailCard.textContent.includes(
        "Return to finish your verification before Friday."
      ),
      bareMeetingNoContext: meetingCard.textContent.includes(
        "No context was found for this meeting."
      ),
    }).toStrictEqual({
      rows: [
        "Send an email: Q4 revenue summary & hiring update",
        "Quick sync",
        "Finish the onboarding verification",
      ],
      confirmVariant: "default",
      declineVariant: "outline",
      mailLinkCount: 1,
      mailLinksSafeNewTab: true,
      senderAddressShown: true,
      noNrInitials: true,
      summaryShown: true,
      bareMeetingNoContext: true,
    });
  });
});
