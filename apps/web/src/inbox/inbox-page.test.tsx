// @vitest-environment happy-dom

import type {
  BrainContestedFact,
  BrainMemoryPlace,
  BrainMemoryShown,
} from "@grasp-os/shared/brain-memories";
import { brainGapErrors } from "@grasp-os/shared/brain-records";
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  appIdSchema,
  connectionIdSchema,
  permissionIdSchema,
  runIdSchema,
  triggerIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type {
  EventsStoppedNotification,
  GapAskedNotification,
} from "@grasp-os/shared/notifications";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { ConnectionLabel, Permission } from "@grasp-os/shared/permissions";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { PageWithPanel } from "../frame/page-panel.tsx";
import type { Loaded } from "../load-from-core.tsx";
import { InboxPage } from "./inbox-page.tsx";
import { inboxItems } from "./items.ts";
import type { Waiting } from "./waiting.ts";

// The Inbox on Damsko: the item to decide stands in the side panel beside
// the list on a wide window, and opens in a sheet on a phone once its row
// is pressed; J and K walk what waits, Skip puts an item at the back; an
// item that is answered leaves, and the one after it opens, its answers
// held back a moment; one whose answer core refused stays, with core's
// reason, until the person moves on. Core's brain and permissions are
// faked as the page reaches them over RPC.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** A question the Brain asked the person, as core notifies them of it. */
const askedOf = (id: string, question: string): GapAskedNotification => ({
  id,
  type: "gap_asked",
  gap: `gap-${id}`,
  question,
  owner: "Head of finance",
  // The newest first: the inbox's own order.
  at: `2026-11-1${String(5 - Number(id))}T09:00:00.000Z`,
  read: false,
});

/**
 * Connect stopped hearing a mailbox at the person's Microsoft 365
 * connection for `reason`, as core notifies them of it.
 */
const stoppedOf = (
  reason: EventsStoppedNotification["reason"]
): EventsStoppedNotification => ({
  id: reason,
  type: "events_stopped",
  connection: "mail",
  event: "m365.mail.received",
  resource: "invoices@acme.test",
  reason,
  at: "2026-11-16T09:00:00.000Z",
  read: false,
});

/** A permission request of App `name`'s, waiting for an admin. */
const requestOf = (id: string, name: string): Permission => ({
  id: permissionIdSchema.parse(id),
  subject: { type: "app", appId: appIdSchema.parse(`app-${id}`) },
  object: {
    type: "connection",
    connectionId: connectionIdSchema.parse("invoices"),
  },
  actions: ["read"],
  binding: name.toUpperCase(),
  status: "requested",
  requestedBy: "builder",
  requestedAt: `2026-11-1${id}T09:00:00.000Z`,
  grantedBy: null,
  grantedAt: null,
  revokedBy: null,
  revokedAt: null,
  requestedVia: null,
  chat: null,
  connectionLabels: { invoices: { kind: "named", name: "invoices" } },
});

/**
 * How core answers a grant or a decline of request `id`: `drop` takes it
 * off what waits, as core does once it is answered, here or elsewhere.
 */
type Answers = (drop: (id: string) => void) => {
  grant: (id: string) => Promise<unknown>;
  decline: (id: string) => Promise<unknown>;
};

/**
 * Core refuses the first grant (another version of the App was published,
 * say) and the request still waits; it takes every answer after that.
 */
const refusedOnce: Answers = (drop) => {
  let refused = false;
  return {
    grant: async (id) => {
      await Promise.resolve();
      if (!refused) {
        refused = true;
        throw permissionErrors.create("permission.conflict");
      }
      drop(id);
      return {};
    },
    decline: async (id) => {
      await Promise.resolve();
      drop(id);
      return {};
    },
  };
};

/** Core takes every answer. */
const taken: Answers = (drop) => ({
  grant: async (id) => {
    await Promise.resolve();
    drop(id);
    return {};
  },
  decline: async (id) => {
    await Promise.resolve();
    drop(id);
    return {};
  },
});

/**
 * Someone answered every request elsewhere just before: core refuses the
 * answer given here (`permission.not_requested`), and lists it no more.
 */
const answeredElsewhere: Answers = (drop) => {
  const refuse = async (id: string) => {
    await Promise.resolve();
    drop(id);
    throw permissionErrors.create("permission.not_requested");
  };
  return { grant: refuse, decline: refuse };
};

const three = (): GapAskedNotification[] => [
  askedOf("1", "Who approves a refund?"),
  askedOf("2", "Who pays the invoices?"),
  askedOf("3", "Who signs a quote?"),
];

/** The width a `(min-width: Nrem)` query asks about. */
const minWidth = /^\(min-width:\s*(?<at>[\d.]+)rem\)$/u;

/** A window `width` wide: happy-dom lays nothing out, so the width queries say it. */
const windowOf = (width: number): void => {
  // The frame's card, which it reads to seat the panel beside the page:
  // the whole window, less the sidebar and its gutters where it stands.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: width < 1024 ? width : width - 252, height: 800 })
  );
  vi.stubGlobal("matchMedia", (query: string) => {
    const at = Number(minWidth.exec(query)?.groups?.at) * 16;
    return Object.assign(new EventTarget(), {
      matches: width >= at,
      media: query,
    });
  });
};

/**
 * The Inbox at `at`, in a window `width` wide, for an admin: `asked`,
 * `stopped` (at the connection "mail", Acme mail) and `requests` wait,
 * core answering requests as `answers` says and Brain questions as
 * `answerGap` does; `notLoaded` are the reads that failed, as the page's
 * loader hands them.
 */
const shown = async ({
  asked = [],
  stopped = [],
  requests = [],
  width = 1440,
  at = "/inbox",
  notLoaded = [],
  answers = taken,
  gapClosed = false,
  people = new Map<string, string>(),
  decisions = [],
  recorded = Promise.resolve(),
  reread,
  conflicts = [],
  confirmed = "done",
}: {
  asked?: GapAskedNotification[];
  stopped?: EventsStoppedNotification[];
  requests?: Permission[];
  width?: number;
  at?: string;
  notLoaded?: Loaded<unknown>[];
  answers?: Answers;
  /** Someone answered every Brain question just before: core refuses an answer. */
  gapClosed?: boolean;
  /** The people the directory knows, by ID. */
  people?: ReadonlyMap<string, string>;
  /** Decisions that wait on the person, each approved once confirmed. */
  decisions?: DecisionView[];
  /** What an answer to a decision waits for before core records it. */
  recorded?: Promise<unknown>;
  /** What every read after the first waits for before it is back. */
  reread?: Promise<unknown>;
  /** Facts sources disagree on that are the person's to settle. */
  conflicts?: BrainContestedFact[];
  /**
   * How core answers keeping a side: settled, settled or changed
   * elsewhere already (the fact then waits no more), or refused.
   */
  confirmed?: "done" | "nothing" | "refused";
}) => {
  windowOf(width);
  let open = asked;
  let waits = requests;
  let undecided = decisions;
  let disputed = conflicts;
  const answered: string[] = [];
  // Every answer to a Brain question that reached core, taken or not.
  const tried: string[] = [];
  const brain = {
    answerGap: async (gap: string, answer: string) => {
      tried.push(gap);
      await Promise.resolve();
      open = open.filter((each) => each.gap !== gap);
      if (gapClosed) {
        throw brainGapErrors.create("brain.gap_closed");
      }
      answered.push(`${gap}: ${answer}`);
      return {};
    },
  };
  const answering = answers((id) => {
    waits = waits.filter((each) => each.id !== id);
  });
  const permissions = {
    grant: async (id: string, _reviewed: unknown) => {
      answered.push(`grant ${id}`);
      return await answering.grant(id);
    },
    decline: async (id: string) => {
      answered.push(`decline ${id}`);
      return await answering.decline(id);
    },
  };
  const decided = {
    review: async (id: string, response: { approved: boolean }) =>
      await Promise.resolve({
        state: "review",
        decision: undecided.find((each) => each.id === id),
        response,
      }),
    confirm: async () =>
      await Promise.resolve({ confirmation: "confirmation-1" }),
    answer: async (id: string) => {
      await recorded;
      const decision = undecided.find((each) => each.id === id);
      undecided = undecided.filter((each) => each.id !== id);
      answered.push(`approve ${id}`);
      return {
        ...decision,
        status: "approved",
        decided: {
          by: { userId: "user-1", name: "Ada" },
          at: "2026-11-17T12:00:00.000Z",
        },
      };
    },
  };
  const brainMemories = {
    confirm: async ({ store, memory }: BrainMemoryPlace) => {
      answered.push(`keep ${store} ${memory}`);
      await Promise.resolve();
      if (confirmed === "refused") {
        throw new Error("The connection dropped");
      }
      disputed = disputed.filter(
        ({ sides }) => !sides.some(({ id }) => id === memory)
      );
      return confirmed;
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        brain: typeof brain;
        permissions: typeof permissions;
        decisions: typeof decided;
        brainMemories: typeof brainMemories;
      }) => Promise<T>
    ): Promise<T> =>
      await action({ brain, permissions, decisions: decided, brainMemories }),
  };
  let reads = 0;
  const rootRoute = createRootRoute({ component: Outlet });
  const inbox = createRoute({
    getParentRoute: () => rootRoute,
    path: "/inbox",
    validateSearch: z.object({ item: z.string().optional() }),
    loader: async (): Promise<{
      asked: GapAskedNotification[];
      requests: Permission[];
      decisions: DecisionView[];
      disputes: BrainContestedFact[];
    }> => {
      await Promise.resolve();
      reads += 1;
      if (reads > 1) {
        await reread;
      }
      return {
        asked: open,
        requests: waits,
        decisions: undecided,
        disputes: disputed,
      };
    },
  });
  const Inbox = () => {
    const {
      asked: notifications,
      requests: pending,
      decisions: waitingOn,
      disputes,
    }: {
      asked: GapAskedNotification[];
      requests: Permission[];
      decisions: DecisionView[];
      disputes: BrainContestedFact[];
    } = inbox.useLoaderData();
    const { item } = inbox.useSearch();
    const waiting = {
      held: { state: "ready", data: [] },
      outcomes: { state: "ready", data: [] },
      notifications: {
        state: "ready",
        data: {
          page: {
            notifications: [...notifications, ...stopped],
            unread: notifications.length + stopped.length,
          },
          accounts: new Map([
            [
              "mail",
              { name: "Acme mail", source: "native", provider: "microsoft" },
            ],
          ]),
        },
      },
      reconnect: { state: "ready", data: [] },
      requests: {
        state: "ready",
        data: {
          requests: pending,
          directory: { people, teams: new Map(), apps: new Map() },
        },
      },
      decisions: { state: "ready", data: waitingOn },
      heldStarts: { state: "ready", data: [] },
      bindings: { state: "ready", data: [] },
      conflicts: { state: "ready", data: disputes },
    } satisfies Waiting;
    return (
      <InboxPage
        chosen={item}
        items={inboxItems(
          waiting,
          { role: "admin", name: "Ada" },
          "2026-11-17T12:00:00.000Z"
        )}
        notLoaded={notLoaded}
      />
    );
  };
  inbox.update({ component: Inbox });
  const router = createRouter({
    routeTree: rootRoute.addChildren([inbox]),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        {/* The page draws the frame's bar, whose sidebar button needs its
            sidebar, and its panel goes where the frame seats it. */}
        <SidebarProvider>
          <PageWithPanel>
            <RouterProvider router={router} />
          </PageWithPanel>
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  return {
    /** The item in the address, as a link would carry it. */
    item: () => router.state.location.search.item,
    /** What core was told. */
    answered,
    /** The Brain questions core was asked to take an answer to. */
    tried,
  };
};

/** Lets what a press or a key started settle. */
const settle = async () => {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
};

/** Moves the test's clock on `ms`, letting what it set off settle. */
const passed = async (ms: number): Promise<void> => {
  await act(async () => {
    vi.advanceTimersByTime(ms);
    await Promise.resolve();
  });
  await settle();
};

const key = async (name: string) => {
  await act(async () => {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true })
    );
    await Promise.resolve();
  });
  await settle();
};

/** The button whose words are `words`. */
const buttonOf = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    each.textContent.trim().startsWith(words)
  );

/** Presses the button whose words are `words`, focused first as a press does. */
const press = async (words: string) => {
  const button = buttonOf(words);
  if (button === undefined) {
    throw new TypeError(`No ${words} button`);
  }
  await act(async () => {
    button.focus();
    button.click();
    await Promise.resolve();
  });
  await settle();
};

/** Whether the button can be pressed. */
const pressable = (button: HTMLButtonElement | undefined): boolean =>
  button !== undefined &&
  !button.disabled &&
  !button.matches(":disabled") &&
  button.getAttribute("aria-disabled") !== "true";

/** The words of what has focus. */
const focused = (): string => document.activeElement?.textContent ?? "";

/** Whether focus is on an item's heading. */
const onHeading = (): boolean =>
  (document.activeElement?.closest("[data-item-heading]") ?? null) !== null;

/** Presses the row of item `id`, as its link leads to it. */
const pressRow = async (id: string) => {
  await act(async () => {
    document
      .querySelector<HTMLAnchorElement>(
        `ul[aria-label='What waits on you'] a[href$='item=${encodeURIComponent(id)}']`
      )
      ?.click();
    await Promise.resolve();
  });
  await settle();
};

/** What the row of item `id` says. */
const rowText = (id: string): string =>
  document.querySelector(
    `ul[aria-label='What waits on you'] a[href$='item=${encodeURIComponent(id)}']`
  )?.textContent ?? "";

const asked = /Who [^?]+\?/u;
const placed = /\d of \d/u;

/** The item a panel shows and where the walk stands; nothing while there is none. */
const walkIn = (
  panel: Element | null
): { question: string; place: string } | undefined => {
  const said = panel?.textContent;
  return said === undefined
    ? undefined
    : {
        question: asked.exec(said)?.[0] ?? "",
        place: placed.exec(said)?.[0] ?? "",
      };
};

/** What the side panel shows, beside the list. */
const beside = () =>
  walkIn(document.querySelector("aside[aria-label='Asked of you']"));

/** What the sheet shows, on a phone. */
const sheet = () => walkIn(document.querySelector("[role='dialog']"));

/** The rows, in the list's order, by the item each leads to. */
const rows = (): string[] =>
  [...document.querySelectorAll("ul[aria-label='What waits on you'] a")].map(
    (row) =>
      new URL(row.getAttribute("href") ?? "", "http://x").searchParams.get(
        "item"
      ) ?? ""
  );

/** Email trigger `id`'s request to start workflow `title`, named by its title. */
const startRequestOf = (id: string, title: string): Permission => {
  const workflow = workflowResourceIdSchema.parse(
    `44444444-4444-4444-8444-44444444444${id}`
  );
  return {
    ...requestOf(id, "START"),
    subject: {
      type: "trigger",
      triggerId: triggerIdSchema.parse(
        `55555555-5555-4555-8555-55555555555${id}`
      ),
    },
    object: { type: "workflow", workflowId: workflow },
    actions: ["start"],
    trigger: {
      kind: "email",
      schedule: null,
      event: null,
      connection: null,
      source: null,
      eventAction: null,
      eventDescription: null,
    },
    workflowNames: { [workflow]: title },
  };
};

/**
 * Connection trigger `id`'s request to hear mail at connection `id`, as
 * core labelled that connection for the reader (none: connect didn't
 * answer).
 */
const eventsRequestOf = (id: string, label?: ConnectionLabel): Permission => {
  const connectionId = connectionIdSchema.parse(`connection-${id}`);
  const { connectionLabels: _invoices, ...request } = requestOf(id, "EVENTS");
  return {
    ...request,
    subject: {
      type: "trigger",
      triggerId: triggerIdSchema.parse(
        `55555555-5555-4555-8555-55555555555${id}`
      ),
    },
    object: { type: "connection", connectionId },
    actions: ["users.messages.list"],
    trigger: {
      kind: "connector",
      schedule: null,
      event: "m365.mail.received",
      connection: { connectionId, resource: null },
      source: null,
      eventAction: "users.messages.list",
      eventDescription: "New mail arrives in a mailbox",
    },
    ...(label === undefined
      ? {}
      : { connectionLabels: { [connectionId]: label } }),
  };
};

/**
 * The row and the question of a connection trigger's request to hear
 * mail, its connection read as `where` (and `on`, as its object).
 */
const hearingAsked = (where: string, on = where) => ({
  row: `Connection trigger (New mail arrives in a mailbox, at ${where})`,
  open: `Grant Connection trigger (New mail arrives in a mailbox, at ${where}): users.messages.list on ${on}?`,
});

/** Two permission requests, the newer first in the list. */
const twoRequests = (): Permission[] => [
  requestOf("1", "Ledger"),
  requestOf("2", "Payroll"),
];

/** A decision a run of Invoices waits on the person for, asking `description`. */
const decisionOf = (id: string, description: string): DecisionView => ({
  id,
  workflowResource: {
    id: workflowResourceIdSchema.parse("wr-1"),
    name: "Invoices",
  },
  workflow: workflowIdSchema.parse("invoices"),
  run: runIdSchema.parse(`run-${id}`),
  description,
  status: "open",
  expiresAt: "2026-11-20T09:00:00.000Z",
  revision: `revision-${id}`,
});

/** Core's reason for an answer to a request answered already. */
const stale = "Someone already answered this request.";

/** What the side panel says. */
const panelText = (): string =>
  document.querySelector("aside")?.textContent ?? "";

/** What the side panel's item asks. */
const panelTitle = (): string | undefined =>
  document.querySelector("aside [data-slot='approval-request'] h2")
    ?.textContent ?? undefined;

/** Whether both of the panel's answers can be pressed. */
const answersOn = (): boolean => {
  const answers = [
    ...document.querySelectorAll<HTMLButtonElement>(
      "aside [data-slot='approval-request'] [data-slot='button']"
    ),
  ];
  return (
    answers.length === 2 &&
    answers.every(
      (button) =>
        !button.disabled && button.getAttribute("aria-disabled") !== "true"
    )
  );
};

const read = async (id: string) => {
  await pressRow(`request:${id}`);
  return { row: rowText(`request:${id}`), open: panelTitle() };
};

/** A side of Acme's status, as the person may read it. */
const sideOf = (
  id: string,
  statement: string,
  more: Partial<BrainMemoryShown> = {}
): BrainMemoryShown => ({
  store: "shared",
  id,
  about: "e-acme",
  attribute: "status",
  object: null,
  value: null,
  type: "fact",
  statement,
  quote: null,
  source: { source: { producer: "upload", id: `u-${id}` }, version: 2 },
  yours: false,
  learnedAt: "2026-11-16T09:00:00.000Z",
  endedAt: null,
  confirmed: null,
  contested: true,
  validFrom: null,
  validUntil: null,
  ...more,
});

/** Sources disagree on Acme's status: renewing, or churned in someone's own word. */
const acmeStatus = (): BrainContestedFact => ({
  about: {
    entity: { store: "shared", id: "e-acme" },
    kind: "customer",
    name: "Acme",
    unreadable: false,
    borrowed: false,
  },
  attribute: "status",
  sides: [
    sideOf("m-renewing", "Acme renews in March", {
      quote: "They'll renew in March",
    }),
    sideOf("m-churned", "Acme churned", {
      source: null,
      learnedAt: "2026-11-15T09:00:00.000Z",
    }),
  ],
  more: false,
});

const acmeItem = "conflict:shared:e-acme#status";

/** The panel's sides: what each says, as a screen reader reads its words. */
const sidesShown = (): string[] =>
  [
    ...document.querySelectorAll(
      "aside ul[aria-label='What each source says'] > li"
    ),
  ].map((each) => each.textContent);

/** Answers the Brain question open in words of the person's own. */
const answerBrainQuestion = async () => {
  const box = document.querySelector("textarea");
  await act(async () => {
    if (box !== null) {
      box.value = "The sales lead.";
      box.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
  await press("Answer");
  await settle();
};

describe("the inbox", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("says once why nothing loaded, however many reads failed for that reason, with Try again", async () => {
    const offline: Loaded<unknown> = { state: "offline" };
    await shown({ notLoaded: [offline, offline, offline] });
    const said = "Grasp can't be reached right now. Try again in a moment.";
    expect({
      // On the page once: what is said to a screen reader as it appears stands apart.
      once: document.querySelector("[data-slot='empty-description']")
        ?.textContent,
      title: document.body.textContent.includes("The inbox didn't load"),
      retry: [...document.querySelectorAll("button")].some((button) =>
        button.textContent.includes("Try again")
      ),
    }).toStrictEqual({ once: said, title: true, retry: true });
  });

  it("shows the first item in the side panel beside the list, and J and K walk what waits", async () => {
    const page = await shown({ asked: three() });
    const first = beside();
    await key("j");
    const next = { ...beside(), item: page.item() };
    await key("k");
    const back = { ...beside(), item: page.item() };

    expect({ first, next, back }).toStrictEqual({
      first: { question: "Who approves a refund?", place: "1 of 3" },
      next: {
        question: "Who pays the invoices?",
        place: "2 of 3",
        item: "asked:2",
      },
      back: {
        question: "Who approves a refund?",
        place: "1 of 3",
        item: "asked:1",
      },
    });
  });

  it("puts a skipped item at the back of the list, and opens the one after it", async () => {
    await shown({ asked: three(), at: "/inbox?item=asked:1" });
    await press("Skip");

    expect({ rows: rows(), open: beside() }).toStrictEqual({
      rows: ["asked:2", "asked:3", "asked:1"],
      open: { question: "Who pays the invoices?", place: "1 of 3" },
    });
  });

  it("takes an answer in the person's own words, and opens the one after once it is answered", async () => {
    const page = await shown({ asked: three(), at: "/inbox?item=asked:2" });
    const box = document.querySelector("textarea");
    await act(async () => {
      if (box !== null) {
        box.value = "The sales lead.";
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await press("Answer");
    await settle();

    expect({
      answered: page.answered,
      open: beside(),
      said: document.querySelector("output")?.textContent,
      // The one after it holds its Answer back a moment, and says so.
      pause: panelText().includes("You can answer this in a moment"),
    }).toStrictEqual({
      answered: ["gap-2: The sales lead."],
      open: { question: "Who signs a quote?", place: "2 of 2" },
      said: "Answered: Who pays the invoices?",
      pause: true,
    });
  });

  it("puts the one that opens after an answer in the address, the first after the last", async () => {
    const middle = await shown({ asked: three(), at: "/inbox?item=asked:2" });
    await answerBrainQuestion();
    const afterMiddle = { open: beside(), item: middle.item() };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const last = await shown({ asked: three(), at: "/inbox?item=asked:3" });
    await answerBrainQuestion();

    expect({
      afterMiddle,
      afterLast: { open: beside(), item: last.item() },
    }).toStrictEqual({
      afterMiddle: {
        open: { question: "Who signs a quote?", place: "2 of 2" },
        item: "asked:3",
      },
      afterLast: {
        open: { question: "Who approves a refund?", place: "1 of 2" },
        item: "asked:1",
      },
    });
  });

  it("opens an item in a sheet on a phone once its row is pressed, and closing it leaves the item", async () => {
    const page = await shown({ asked: three(), width: 390 });
    const atFirst = { sheet: sheet(), beside: beside() };
    await pressRow("asked:2");
    const opened = sheet();
    await key("Escape");

    expect({ atFirst, opened }).toStrictEqual({
      atFirst: { sheet: undefined, beside: undefined },
      opened: { question: "Who pays the invoices?", place: "2 of 3" },
    });
    expect({ sheet: sheet(), item: page.item() }).toStrictEqual({
      sheet: undefined,
      item: undefined,
    });
  });

  it("goes round at the ends with J and K, as the arrows do, and leaves them to what is being typed", async () => {
    await shown({ asked: three(), at: "/inbox?item=asked:3" });
    await key("j");
    const pastTheEnd = beside();
    await key("k");
    const beforeTheFirst = beside();
    const box = document.querySelector("textarea");
    await act(async () => {
      box?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "j", bubbles: true })
      );
      await Promise.resolve();
    });
    await settle();

    expect({
      pastTheEnd,
      beforeTheFirst,
      typed: beside(),
    }).toStrictEqual({
      pastTheEnd: { question: "Who approves a refund?", place: "1 of 3" },
      beforeTheFirst: { question: "Who signs a quote?", place: "3 of 3" },
      typed: { question: "Who signs a quote?", place: "3 of 3" },
    });
  });

  it("grants a request, and the one after it opens with its answers held back a moment, so a second press can't answer it", async () => {
    // The pause, on the test's own clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const page = await shown({ requests: twoRequests() });
    await press("Grant it");
    const arrived = {
      open: panelTitle(),
      answers: answersOn(),
      // The button pressed went with its item: focus lands on the next one's heading.
      focus: focused(),
      // Its answers' pause is said, not only drawn.
      pause: panelText().includes("You can answer this in a moment"),
    };
    // Longer than the pause the arriving item's answers hold for.
    await passed(1100);

    expect({
      answered: page.answered,
      rows: rows(),
      arrived,
      later: answersOn(),
      said: document.querySelector("output")?.textContent,
    }).toStrictEqual({
      answered: ["grant 2"],
      rows: ["request:1"],
      arrived: {
        open: "Grant app-1: read on Connection invoices?",
        answers: false,
        focus: "Grant app-1: read on Connection invoices?",
        pause: true,
      },
      later: true,
      said: "Approved: Grant app-2: read on Connection invoices?",
    });
  });

  it.each([
    ["at once", "the heading of the next decision", false, "decision"],
    ["at once", "the heading of the next request", false, "request"],
    ["at once", "the title that says nothing waits", false, "nothing"],
    [
      "after the dialog has settled",
      "the heading of the next decision",
      true,
      "decision",
    ],
    [
      "after the dialog has settled",
      "the heading of the next request",
      true,
      "request",
    ],
    [
      "after the dialog has settled",
      "the title that says nothing waits",
      true,
      "nothing",
    ],
  ] as const)(
    "approves a decision once confirmed, the answer back %s, and focus goes on to %s",
    async (_when, _next, slow, after) => {
      // The confirmation's delay, and the kit's look at focus a moment
      // after the dialog closes, on the test's own clock.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      const { promise: recorded, resolve } = Promise.withResolvers<boolean>();
      if (!slow) {
        resolve(true);
      }
      const page = await shown({
        decisions: [
          decisionOf("decision-1", "Pay Globex?"),
          ...(after === "decision"
            ? [decisionOf("decision-2", "Pay Initech?")]
            : []),
        ],
        requests: after === "request" ? [requestOf("1", "Ledger")] : [],
        recorded,
      });
      await press("Approve");
      await act(async () => {
        vi.advanceTimersByTime(1000);
        await Promise.resolve();
      });
      await settle();
      // The kit's look comes when its timer does, which in a browser can
      // fall between the answered card leaving the page and what React
      // does after: here it runs the moment the card's heading is gone.
      const answeredHeading = document.querySelector(
        "aside [data-item-heading]"
      );
      const watch = new MutationObserver(() => {
        if (answeredHeading?.isConnected === false) {
          watch.disconnect();
          vi.advanceTimersByTime(0);
        }
      });
      watch.observe(document.body, { childList: true, subtree: true });
      await press("Confirm");
      // At once: recorded, read again and swapped before any timer runs.
      await settle();
      await settle();
      const onItsWay = focused();
      // The kit's look, a moment after the dialog closed.
      await act(async () => {
        vi.advanceTimersByTime(0);
        await Promise.resolve();
      });
      await act(async () => {
        resolve(true);
        await Promise.resolve();
      });
      await settle();
      await settle();
      await act(async () => {
        vi.advanceTimersByTime(0);
        await Promise.resolve();
      });
      watch.disconnect();
      const landing = {
        decision: "Pay Initech?",
        request: "Grant app-1: read on Connection invoices?",
        nothing: "Nothing waits for you",
      }[after];

      expect({
        answered: page.answered,
        onItsWay,
        focus: focused(),
      }).toStrictEqual({
        answered: ["approve decision-1"],
        onItsWay: slow ? "Pay Globex?" : landing,
        focus: landing,
      });
    }
  );

  it("lets focus be once a row is chosen while an answer is read back, and does not take it to the row's item", async () => {
    const { promise: reread, resolve } = Promise.withResolvers<boolean>();
    await shown({ asked: three(), at: "/inbox?item=asked:1", reread });
    await answerBrainQuestion();
    const answeredFirst = beside();
    // A link a press does not focus, as some browsers leave it.
    await pressRow("asked:3");
    const chosen = { open: beside(), onHeading: onHeading() };
    await act(async () => {
      resolve(true);
      await Promise.resolve();
    });
    await settle();
    await settle();

    expect({
      answeredFirst,
      chosen,
      readBack: { open: beside(), onHeading: onHeading() },
    }).toStrictEqual({
      answeredFirst: { question: "Who approves a refund?", place: "1 of 3" },
      chosen: {
        open: { question: "Who signs a quote?", place: "3 of 3" },
        onHeading: false,
      },
      readBack: {
        open: { question: "Who signs a quote?", place: "2 of 2" },
        onHeading: false,
      },
    });
  });

  it("asks a trigger's start as a workflow approval by the workflow's name, Allow its yes, the one after it held back a moment, and declines one still asked", async () => {
    // The pause, on the test's own clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const page = await shown({
      requests: [
        startRequestOf("1", "Invoice intake"),
        startRequestOf("2", "Email triage"),
      ],
    });
    const before = {
      rows: [
        ...document.querySelectorAll("ul[aria-label='What waits on you'] a"),
      ].map((row) => row.textContent.includes("Email trigger for")),
      open: document.querySelector("aside h2")?.textContent,
      binding: panelText().includes("as START"),
    };
    await press("Allow");
    const arrived = {
      open: document.querySelector("aside h2")?.textContent,
      focus: focused(),
      held: [...document.querySelectorAll<HTMLButtonElement>("aside button")]
        .filter(({ textContent }) => ["Allow", "Decline"].includes(textContent))
        .every(
          (button) =>
            button.disabled || button.getAttribute("aria-disabled") === "true"
        ),
      pause: panelText().includes("You can answer this in a moment"),
    };
    await passed(1100);
    await press("Decline");

    expect({ before, arrived, answered: page.answered }).toStrictEqual({
      before: {
        rows: [true, true],
        open: "Let Email triage start when an email arrives?",
        binding: false,
      },
      arrived: {
        open: "Let Invoice intake start when an email arrives?",
        focus: "Let Invoice intake start when an email arrives?",
        held: true,
        pause: true,
      },
      answered: ["grant 2", "decline 1"],
    });
  });

  it("names a connection trigger's connection as core labelled it, in its row and its question, and never by its ID", async () => {
    await shown({
      requests: [
        eventsRequestOf("1", { kind: "named", name: "sales@acme.test" }),
        eventsRequestOf("2", { kind: "personal", ownerUserId: "anna" }),
        eventsRequestOf("3", { kind: "personal", ownerUserId: null }),
        eventsRequestOf("4", { kind: "disconnected" }),
        eventsRequestOf("5"),
      ],
      people: new Map([["anna", "Anna de Vries"]]),
    });
    const seen = [];
    for (const id of ["1", "2", "3", "4", "5"]) {
      // oxlint-disable-next-line no-await-in-loop -- one row after another
      seen.push(await read(id));
    }
    expect(seen).toStrictEqual([
      hearingAsked("sales@acme.test", "Connection sales@acme.test"),
      hearingAsked("Anna de Vries's own account"),
      hearingAsked("someone's own account"),
      hearingAsked("a connection that was disconnected"),
      hearingAsked("a connection"),
    ]);
  });

  it("leads from a stopped source to its connection only where something there can help", async () => {
    const reasons = [
      "refused",
      "failed",
      "service_off",
      "org_blocked",
      "source_failed",
      "rate_limited",
    ] as const;
    await shown({ stopped: reasons.map(stoppedOf) });
    const offered: Record<string, string[]> = {};
    for (const reason of reasons) {
      // oxlint-disable-next-line no-await-in-loop -- one row after another
      await pressRow(`stoppedEvents:${reason}`);
      offered[reason] = [
        ...document.querySelectorAll("aside a[data-slot='button']"),
      ].map((link) => `${link.textContent} ${link.getAttribute("href")}`);
    }

    expect(offered).toStrictEqual({
      refused: [
        "Open the connection /connectors/native%3Amicrosoft?tab=account",
      ],
      failed: [
        "Open the connection /connectors/native%3Amicrosoft?tab=account",
      ],
      // Connecting again won't help: nothing to open there.
      service_off: [],
      org_blocked: [],
      source_failed: [],
      rate_limited: [],
    });
  });

  it.each(["Grant it", "Decline"])(
    "keeps a request answered elsewhere in place with core's reason when %s is refused, until the person moves on",
    async (answer) => {
      const page = await shown({
        requests: twoRequests(),
        answers: answeredElsewhere,
      });
      await press(answer);
      const kept = {
        open: panelTitle(),
        // Its answers went off: focus lands on its heading.
        focus: focused(),
        reason: panelText().includes(stale),
        head: panelText().includes("No longer waits for you"),
        answers: answersOn(),
        rows: rows(),
      };
      await act(async () => {
        document
          .querySelector<HTMLButtonElement>("button[aria-label='The next one']")
          ?.click();
        await Promise.resolve();
      });
      await settle();

      expect({
        answered: page.answered,
        kept,
        movedOn: { open: panelTitle(), answers: answersOn() },
      }).toStrictEqual({
        answered: [`${answer === "Decline" ? "decline" : "grant"} 2`],
        kept: {
          open: "Grant app-2: read on Connection invoices?",
          focus: "Grant app-2: read on Connection invoices?",
          reason: true,
          head: true,
          answers: false,
          rows: ["request:1"],
        },
        movedOn: {
          open: "Grant app-1: read on Connection invoices?",
          answers: true,
        },
      });
    }
  );

  it("keeps a Brain question answered elsewhere in place, with core's reason alone, its box and Answer off", async () => {
    const page = await shown({
      asked: three(),
      at: "/inbox?item=asked:2",
      gapClosed: true,
    });
    const box = document.querySelector("textarea");
    await act(async () => {
      if (box !== null) {
        box.value = "The sales lead.";
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await press("Answer");
    await settle();
    const kept = {
      focus: focused(),
      // Off as a disabled fieldset turns off what it holds (which happy-dom
      // doesn't carry to `:disabled` itself).
      box:
        document
          .querySelector("aside textarea")
          ?.closest("fieldset[disabled]") !== null,
      words:
        document.querySelector<HTMLTextAreaElement>("aside textarea")?.value,
      answer: pressable(buttonOf("Answer")),
    };
    // Pressed again, and Enter in the box: nothing more goes to core.
    await press("Answer");
    await act(async () => {
      document
        .querySelector("aside textarea")
        ?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
        );
      await Promise.resolve();
    });
    await settle();

    expect({
      tried: page.tried,
      open: beside()?.question,
      reason: panelText().includes("This question is already closed."),
      sendFailed: panelText().includes("Could not send"),
      alerts: document.querySelectorAll("aside [role='alert']").length,
      open_: buttonOf("Open") === undefined,
      head: panelText().includes("No longer waits for you"),
      rows: rows(),
      kept,
    }).toStrictEqual({
      tried: ["gap-2"],
      open: "Who pays the invoices?",
      reason: true,
      sendFailed: false,
      alerts: 1,
      open_: true,
      head: true,
      rows: ["asked:1", "asked:3"],
      kept: {
        // Focus left with the answer's button: it lands on the item's heading.
        focus: "Asked of you as the Head of finance",
        box: true,
        words: "The sales lead.",
        answer: false,
      },
    });
  });

  it("lets the item kept after a refused answer go once another row is pressed", async () => {
    const page = await shown({
      asked: three(),
      at: "/inbox?item=asked:2",
      gapClosed: true,
    });
    const box = document.querySelector("textarea");
    await act(async () => {
      if (box !== null) {
        box.value = "The sales lead.";
        box.dispatchEvent(new Event("input", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await press("Answer");
    await settle();
    const kept = beside();
    await pressRow("asked:3");

    expect({ kept, open: beside(), item: page.item() }).toStrictEqual({
      kept: { question: "Who pays the invoices?", place: "" },
      open: { question: "Who signs a quote?", place: "2 of 2" },
      item: "asked:3",
    });
  });

  it("keeps a request whose grant core refused while it still waits, and opens the one after it once a second grant is through", async () => {
    // How long the button says it failed, on the test's own clock.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const page = await shown({
      requests: twoRequests(),
      answers: refusedOnce,
    });
    await press("Grant it");
    const refused = {
      open: panelTitle(),
      place: panelText().includes("1 of 2"),
      answers: answersOn(),
    };
    // Past the time the button says it failed.
    await passed(1700);
    await press("Grant it");

    expect({
      answered: page.answered,
      refused,
      after: { open: panelTitle(), rows: rows() },
    }).toStrictEqual({
      answered: ["grant 2", "grant 2"],
      refused: {
        open: "Grant app-2: read on Connection invoices?",
        place: true,
        answers: true,
      },
      after: {
        open: "Grant app-1: read on Connection invoices?",
        rows: ["request:1"],
      },
    });
  });

  it("shows a fact sources disagree on with what each side says, where it came from and when, and the way to its document", async () => {
    await shown({ conflicts: [acmeStatus()], at: `/inbox?item=${acmeItem}` });
    expect({
      row: rowText(acmeItem),
      title: document.querySelector("aside h2")?.textContent,
      sides: sidesShown(),
      keeps: [...document.querySelectorAll("aside button")]
        .filter((each) => each.textContent === "Keep this one")
        .map((each) => each.getAttribute("aria-label")),
      open: [...document.querySelectorAll("aside a")]
        .find((each) => each.textContent === "Open in Memories")
        ?.getAttribute("href"),
    }).toStrictEqual({
      row: "Acme",
      title: "Which is right about Acme?",
      sides: [
        "Acme renews in March“They'll renew in March”From an upload, version 2·Learned Nov 16, 2026Keep this one",
        "Acme churnedSomeone's own word·Learned Nov 15, 2026Keep this one",
      ],
      keeps: [
        "Keep this one: Acme renews in March",
        "Keep this one: Acme churned",
      ],
      open: "/brain/memories?store=shared&entity=e-acme",
    });
  });

  it("keeps the side pressed, and the settled fact leaves the inbox", async () => {
    const page = await shown({
      conflicts: [acmeStatus()],
      at: `/inbox?item=${acmeItem}`,
    });
    await press("Keep this one");
    await settle();
    expect({
      answered: page.answered,
      said: document.querySelector("output")?.textContent,
      rows: rows(),
      nothing: document.body.textContent.includes("Nothing waits for you"),
    }).toStrictEqual({
      answered: ["keep shared m-renewing"],
      said: "Kept: Acme renews in March",
      rows: [],
      nothing: true,
    });
  });

  it("says so when a fact was settled elsewhere already, and keeps it in place until the person moves on", async () => {
    await shown({
      conflicts: [acmeStatus()],
      at: `/inbox?item=${acmeItem}`,
      confirmed: "nothing",
    });
    await press("Keep this one");
    await settle();
    expect({
      said: panelText().includes(
        "This was settled or changed elsewhere. Look at it again in Memories."
      ),
      kept: sidesShown().length,
      off: pressable(buttonOf("Keep this one")),
    }).toStrictEqual({ said: true, kept: 2, off: false });
  });

  it("keeps a fact whose side core couldn't keep, with why, to try again", async () => {
    const page = await shown({
      conflicts: [acmeStatus()],
      at: `/inbox?item=${acmeItem}`,
      confirmed: "refused",
    });
    await press("Keep this one");
    await settle();
    expect({
      said: panelText().includes("The connection dropped"),
      rows: rows(),
      again: pressable(buttonOf("Keep this one")),
      answered: page.answered,
    }).toStrictEqual({
      said: true,
      rows: [acmeItem],
      again: true,
      answered: ["keep shared m-renewing"],
    });
  });
});
