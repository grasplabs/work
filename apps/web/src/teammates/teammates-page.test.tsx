// @vitest-environment happy-dom
import { setTimeout } from "node:timers/promises";

import { internalErrors } from "@grasp-os/shared/errors";
import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import { blueprintIdSchema, connectionIdSchema } from "@grasp-os/shared/ids";
import type { BlueprintId } from "@grasp-os/shared/ids";
import type { Routine } from "@grasp-os/shared/routines";
import type {
  Card,
  Input,
  List,
  Mailbox,
  Profile,
  Public,
  Request,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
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
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { SoulBar } from "../chat/soul-bar.tsx";
import { typeInPrompt } from "../chat/test-typing.ts";
import { PageWithPanel } from "../frame/page-panel.tsx";
import { person } from "../home/home-fixtures.ts";
import { Route as teammatesRoute } from "../routes/_shell.teammates.tsx";
import { tabOn } from "../test-core.ts";
import { forget } from "./kept.ts";
import { tellDesks } from "./sync.ts";

// Teammates at its address, over the tab's connection to a fake core at its
// RPC session, which keeps two drafts as core does: what a draft says of
// the clipboard, who copied it and what may be done with it then, whose
// words an undo brings back, and what each page reads, one of its lists
// failing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's code comes as the page is first opened, as long as that takes:
// before the tests, not on the first one's time.
await teammatesRoute.options.component?.preload?.();

const teammateId =
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  "tm_0b5d2bd2-7b07-402d-8000-000000000001" as Public["teammateId"];
const idOf = (n: number) => `tmdraft_0b5d2bd2-7b07-402d-8000-00000000000${n}`;
const at = "2026-12-19T20:00:00.000Z";
const later = "2026-12-19T20:05:00.000Z";
const anna = { userId: person.userId, name: person.name };
const olga = { userId: "user-2", name: "Olga Park" };

const ada: Public = {
  teammateId,
  name: "Ada",
  role: "Customer questions",
  hue: "leaf",
  shape: "oval",
  variant: null,
  starter: "answers",
  ownerId: anna.userId,
  ownerName: anna.name,
  offersTimes: false,
  state: "active",
  shared: null,
};
const editionId = (n: number): BlueprintId =>
  blueprintIdSchema.parse(`0b5d2bd2-7b07-402d-8000-00000000000${n}`);
/** A colleague's, beside the person's own, which everyone can get their own copy of. */
const finn: Public = {
  ...ada,
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  teammateId: "tm_0b5d2bd2-7b07-402d-8000-000000000002" as Public["teammateId"],
  name: "Finn",
  ownerId: olga.userId,
  ownerName: olga.name,
  shared: {
    id: editionId(1),
    description: "Finds the answer in your own words",
  },
};
/** Another of hers. */
const another = (n: number, name: string): Public => ({
  ...finn,
  teammateId: teammateIdSchema.parse(
    `tm_0b5d2bd2-7b07-402d-8000-00000000001${n}`
  ),
  name,
});
const profile: Profile = {
  ...ada,
  generation: 1,
  rights: ["threads", "playbook", "assign", "erase"],
  calendar: null,
  management: {
    blueprintId: null,
    backupId: null,
    backupName: null,
    outsideMail: "review",
  },
};

const draftOf = (n: number, who: string): Card => ({
  teammateId,
  generation: 1,
  draftId: idOf(n),
  revision: 3,
  threadId: `thread-${n}`,
  state: "review",
  to: `${who.toLowerCase()}@client.example`,
  subject: `${who}’s question`,
  task: `${who} asks`,
  body: `Hello ${who}`,
  block: "",
  lines: [],
  questions: [],
  uncounted: [],
  unmatched: [],
  priceFiles: [],
  unreadableFiles: [],
  missing: null,
  noReplyReason: null,
  reasons: [],
  failure: null,
  failureCode: null,
  sources: [],
  slots: [],
  notes: [],
  timesUntil: null,
  actions: ["dismissDraft", "finishDraft", "redraft", "copyDraft"],
  updatedAt: at,
  outside: false,
  requester: anna,
  requestedAt: at,
  copied: null,
  settled: null,
});

/** What may be done with one that can be sent from here. */
const sendable: Card["actions"] = [...draftOf(1, "").actions, "approveSend"];
/** Anna's own mailboxes. */
const boxes: Mailbox[] = ["anna@acme.test", "sales@acme.test"].map(
  (from, n) => ({
    connectionId: connectionIdSchema.parse(
      `0b5d2bd2-7b07-402d-8000-00000000002${n}`
    ),
    provider: "google",
    from,
  })
);

/** What waits on Anna: the draft to `who`, as Home's feed gives it. */
const waitingOn = (n: number, who: string): WaitingFeed => {
  const { to: contact, state: _, ...card } = draftOf(n, who);
  return {
    readAt: at,
    items: [
      {
        kind: "teammateDraft",
        id: `teammateDraft:${card.draftId}`,
        at,
        urgent: false,
        waitsOn: { type: "person", userId: anna.userId },
        verdicts: [],
        draft: {
          ...ada,
          ...card,
          contact,
          outside: false,
          state: "review",
          reviewerRole: "owner",
        },
      },
    ],
    itemStates: {},
    unread: [],
    unreadNotifications: 0,
  };
};

/** A piece of work the person asked of `soul`, which it writes. */
const requestOf = (soul: Public, n: number): Request => ({
  ...soul,
  id: `${soul.name}-${n}`,
  to: "kim@client.example",
  subject: `${soul.name}’s piece ${n}`,
  at,
  state: "writing",
  checker: null,
});

const listOf = <T,>(items: T[]): List<T> => ({ items, next: null });

type Call = keyof TeammatesApi;

/** Core's teammates, with Jess's draft and Liv's, and what was asked of it. */
const fakeCore = () => {
  const cards = new Map(
    [draftOf(1, "Jess"), draftOf(2, "Liv")].map((card) => [card.draftId, card])
  );
  const asked: Call[] = [];
  const failing = new Set<Call>();
  /** What a call waits for before it answers, where a test holds it. */
  const held = new Map<Call, Promise<null>>();
  const redrafts: Pick<
    Parameters<TeammatesApi["redraft"]>[0],
    "draftId" | "files" | "removeFiles"
  >[] = [];
  /** The person's own mailboxes, off where none may send, and what they had core send. */
  let own: readonly Mailbox[] | "off" = boxes;
  const sends: Input<"approveSend">[] = [];
  const updates: Input<"update">[] = [];
  const called = async (call: Call) => {
    asked.push(call);
    await held.get(call);
    if (failing.has(call)) {
      throw internalErrors.create("internal.unexpected");
    }
  };
  const cardOf = (draftId: Card["draftId"]): Card => {
    const card = cards.get(draftId);
    if (card === undefined) {
      throw new Error("No such draft");
    }
    return card;
  };
  const change = (draftId: Card["draftId"], changed: Partial<Card>): Card => {
    const card = { ...cardOf(draftId), ...changed };
    cards.set(draftId, card);
    return card;
  };
  /** Refuses where someone else copied it since the copy the person saw. */
  const unseen = (draftId: Card["draftId"], seen: string | null) => {
    const { copied } = cardOf(draftId);
    if (
      copied !== null &&
      copied.by.userId !== anna.userId &&
      copied.at !== seen
    ) {
      throw teammateErrors.create("teammate.copied_by_other");
    }
  };
  /** Finished by `by`, or opened again: a revision on, either way. */
  const settle = (draftId: Card["draftId"], by: typeof anna | null): Card => {
    const { revision } = cardOf(draftId);
    return change(draftId, {
      revision: revision + 1,
      state: by === null ? "review" : "done",
      settled: by === null ? null : { by, at },
      actions: by === null ? draftOf(1, "").actions : ["undoDraft"],
    });
  };
  /** The person's own routines, whichever teammate they ask. */
  const routines: Routine[] = [];
  /** Refuses what was decided of another version than the one there is. */
  const fresh = (draftId: Card["draftId"], revision: number): Card => {
    const card = cardOf(draftId);
    if (card.revision !== revision) {
      throw teammateErrors.create("teammate.conflict");
    }
    return card;
  };
  /** Where an approved reply is by now: a revision on. */
  const move = (
    draftId: Card["draftId"],
    delivery: Card["delivery"],
    changed: Partial<Card> = {}
  ): Card => {
    const { delivery: _, ...card } = cardOf(draftId);
    cards.set(draftId, card);
    return change(draftId, {
      revision: card.revision + 1,
      approvedBy: anna,
      actions: [],
      ...(delivery === undefined ? {} : { delivery }),
      ...changed,
    });
  };
  const { promise: never } = Promise.withResolvers<never>();
  const blueprints: TeammatesApi["blueprints"] = {
    mark: async () => await never,
    unmark: async () => await never,
    create: async () => await never,
  };
  const teammates: Partial<TeammatesApi> &
    Pick<TeammatesApi, "blueprints" | "routines"> = {
    blueprints,
    routines: {
      // A copy, as core answers over the wire.
      list: async () => await Promise.resolve(structuredClone(routines)),
      save: async (input) => {
        await called("routines");
        const before = routines.findIndex(({ id }) => id === input.id);
        const { on = true, lastChatId = null } = routines[before] ?? {};
        const kept = { ...input, on, lastChatId };
        if (before === -1) {
          routines.push(kept);
        } else {
          routines[before] = kept;
        }
      },
      switch: async ({ id, on }) => {
        await Promise.resolve();
        const its = routines.find((routine) => routine.id === id);
        if (its !== undefined) {
          its.on = on;
        }
      },
      remove: async ({ id }) => {
        await Promise.resolve();
        routines.splice(
          routines.findIndex((routine) => routine.id === id),
          1
        );
      },
    },
    capabilities: async () => {
      await called("capabilities");
      return { canCreate: true };
    },
    list: async ({ view }) => {
      await called("list");
      return listOf(view === "mine" ? [ada] : [ada, finn]);
    },
    people: async () => {
      await called("people");
      return listOf([]);
    },
    requests: async () => {
      await called("requests");
      return listOf([]);
    },
    get: async () => {
      await called("get");
      return profile;
    },
    threads: async ({ state }) => {
      await called("threads");
      return listOf(
        [...cards.values()]
          .filter((card) => (card.state === "done") === (state === "closed"))
          .map(({ to, ...card }) => ({
            ...card,
            contact: to,
            ...(card.state === "writing" && card.failureCode !== null
              ? { waiting: true as const }
              : {}),
          }))
      );
    },
    playbook: async () => {
      await called("playbook");
      return listOf([{ version: 1, body: "Be kind.", createdAt: at }]);
    },
    draft: async ({ draftId }) => {
      await called("draft");
      return cardOf(draftId);
    },
    copyDraft: async ({ draftId, revision, body, seenCopy }) => {
      await called("copyDraft");
      fresh(draftId, revision);
      unseen(draftId, seenCopy);
      return { text: body, seenCopy: cardOf(draftId).copied?.at ?? null };
    },
    confirmCopy: async ({ draftId, text, seenCopy }) => {
      await called("confirmCopy");
      const { body, block, copied, subject } = cardOf(draftId);
      if ((copied?.at ?? null) !== seenCopy) {
        throw teammateErrors.create("teammate.copied_by_other");
      }
      const edited = text !== [body, block].filter(Boolean).join("\n\n");
      return change(draftId, {
        copied: { by: anna, at, edited },
        edit: edited ? { subject, text, copied: true } : undefined,
      });
    },
    finishDraft: async ({ draftId }) => {
      await called("finishDraft");
      return settle(draftId, anna);
    },
    redraft: async ({ draftId, files, removeFiles }) => {
      await called("redraft");
      redrafts.push({ draftId, files, removeFiles });
      const { revision } = cardOf(draftId);
      return change(draftId, {
        state: "writing",
        revision: revision + 1,
        copied: null,
        edit: undefined,
      });
    },
    dismissDraft: async ({ draftId }) => {
      await called("dismissDraft");
      return change(draftId, {
        state: "dismissed",
        settled: { by: anna, at },
        actions: ["undoDraft"],
      });
    },
    undoDraft: async ({ draftId }) => {
      await called("undoDraft");
      return settle(draftId, null);
    },
    mailboxes: async () => {
      await called("mailboxes");
      if (own === "off") {
        throw homePreferencesErrors.create("home.sending_off");
      }
      return [...own];
    },
    approveSend: async (input) => {
      const { draftId, revision, seenCopy, subject, text } = input;
      await called("approveSend");
      const card = fresh(draftId, revision);
      if ((card.copied?.at ?? null) !== seenCopy) {
        throw teammateErrors.create("teammate.copied_by_other");
      }
      sends.push(input);
      return move(
        draftId,
        { state: "queued", sendAt: "2026-12-19T20:00:05.000Z" },
        { edit: { subject, text }, actions: ["undoSend"] }
      );
    },
    undoSend: async ({ draftId, revision }) => {
      await called("undoSend");
      fresh(draftId, revision);
      return move(draftId, undefined, { actions: sendable });
    },
    resolveSend: async ({ draftId, revision, outcome }) => {
      await called("resolveSend");
      const { delivery } = fresh(draftId, revision);
      if (outcome === "not_sent") {
        throw teammateErrors.create("teammate.send_unknown");
      }
      return move(
        draftId,
        { ...(delivery?.edited ? { edited: true } : {}), state: "sent" },
        { state: "done", settled: { by: anna, at } }
      );
    },
    update: async (input) => {
      await called("update");
      updates.push(input);
      return profile;
    },
  };
  return {
    teammates,
    routines,
    asked,
    failing,
    held,
    redrafts,
    sends,
    updates,
    change,
    settle,
    move,
    cardOf,
    connect: (mailboxes: readonly Mailbox[] | "off") => {
      own = mailboxes;
    },
  };
};

let root: Root | undefined;
/** The tab's connection to core, which what a person writes is kept by. */
let tab: ReturnType<typeof tabOn> | undefined;
const pageText = (): string => document.body.textContent;
/** Once `shown` holds: React shows what came in as each `act` ends. */
const until = async (shown: () => void): Promise<void> => {
  await vi.waitFor(async () => {
    await act(async () => {
      await Promise.resolve();
    });
    shown();
  });
};
const buttonsNamed = (name: string): HTMLButtonElement[] =>
  [...document.querySelectorAll("button")].filter(
    (button) => button.textContent.trim() === name
  );
/** Whether Send is there and can be pressed. */
const canSend = (): boolean =>
  buttonsNamed("Send").some(
    (button) => button.getAttribute("aria-disabled") !== "true"
  );
/** Whether Send anyway waits. */
const anywayWaits = (): boolean =>
  buttonsNamed("Send anyway")[0]?.getAttribute("aria-disabled") === "true";
/** What each that `selector` finds is called. */
const namesOf = (selector: string): string[] =>
  [...document.querySelectorAll(selector)].map(
    (each) => each.getAttribute("aria-label") ?? each.textContent
  );
const press = async (name: string): Promise<void> => {
  await act(async () => {
    buttonsNamed(name)[0]?.click();
    await Promise.resolve();
  });
};
/** Presses the page's one switch. */
const flip = async (): Promise<void> => {
  await act(async () => {
    document.querySelector<HTMLElement>('[role="switch"]')?.click();
    await Promise.resolve();
  });
};
/** What is said once the reply to `who` is on the clipboard. */
const said = (who: string): string => `Copied for ${who}@client.example.`;
const field = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="The reply"]'
  );
const subjectField = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('input[aria-label="Subject"]');
const writeIn = async (
  into: HTMLInputElement | HTMLTextAreaElement | null,
  text: string
): Promise<void> => {
  await act(async () => {
    if (into !== null) {
      Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(into),
        "value"
      )?.set?.call(into, text);
      into.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
const write = async (text: string): Promise<void> => {
  await writeIn(field(), text);
};
/** Adds a file called `name` to the box that gives a teammate work. */
const addFile = async (name: string): Promise<void> => {
  await act(async () => {
    const picker = document.querySelector('input[aria-label="Add files"]');
    if (picker !== null) {
      Object.defineProperty(picker, "files", {
        configurable: true,
        value: [new File(["Oak desk"], name)],
      });
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
/** Whether it says what a price list looks like. */
const saysColumns = (): boolean =>
  pageText().includes("Each line of a price list has");
/** Opens what is behind the teammate, beside its page. */
const openDetails = async (): Promise<void> => {
  await until(() => {
    expect(document.querySelector('[aria-label="Details"]')).not.toBeNull();
  });
  await act(async () => {
    document
      .querySelector<HTMLElement>('button[aria-label="Details"]')
      ?.click();
    await Promise.resolve();
  });
};
/** The field a label with these words names. */
const labelled = (words: string): Element | null => {
  const label = [...document.querySelectorAll("label")].find(
    ({ textContent }) => textContent.trim() === words
  );
  return label === undefined
    ? null
    : document.querySelector(`[id="${label.htmlFor}"]`);
};
const inputOf = (words: string): HTMLInputElement | null => {
  const found = labelled(words);
  return found instanceof HTMLInputElement ? found : null;
};
const areaOf = (words: string): HTMLTextAreaElement | null => {
  const found = labelled(words);
  return found instanceof HTMLTextAreaElement ? found : null;
};
/** Whether the browser would ask before this page goes. */
const asksToLeave = (): boolean =>
  !window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
/** Writes `text` in the box that gives a teammate work. */
const give = async (text: string): Promise<void> => {
  await until(() => {
    expect(document.querySelector('[role="textbox"]')).not.toBeNull();
  });
  await act(async () => {
    const box = document.querySelector('[role="textbox"]');
    if (box !== null) {
      typeInPrompt(box, text);
    }
    await Promise.resolve();
  });
};

/** The bar over the person's chat with Finn. */
const FinnsBar = () => (
  <SoulBar
    soul={finn}
    sourceNames={new Map()}
    sources={[]}
    summary={undefined}
  />
);

/** Teammates at `search`, over `core`, with what `waits` on the person if core says. */
const open = async (
  { teammates }: Pick<ReturnType<typeof fakeCore>, "teammates">,
  search: string,
  waits?: WaitingFeed
) => {
  const core = tabOn({
    teammates,
    ...(waits === undefined
      ? {}
      : { waiting: { list: async () => await Promise.resolve(waits) } }),
  });
  tab = core;
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: person }),
    component: Outlet,
  });
  // SAFETY: Teammates' place in the tree, as routeTree.gen.ts gives it.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = teammatesRoute.update({
    id: "/teammates",
    path: "/teammates",
    getParentRoute: () => shell,
  } as never) as AnyRoute;
  const chat = createRoute({
    getParentRoute: () => shell,
    path: "/teammates/chat",
    component: FinnsBar,
  });
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page, chat])]),
    history: createMemoryHistory({ initialEntries: [`/teammates${search}`] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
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
    address: () => router.state.location.href,
    go: async (to: string) => {
      await act(async () => {
        await router.navigate({ href: `/teammates${to}` });
      });
    },
    /** The person comes back to the window after a while, nothing being read as they do. */
    readAgain: async () => {
      await act(async () => {
        await setTimeout(0);
      });
      const back = Date.now() + 15_000;
      vi.spyOn(Date, "now").mockReturnValue(back);
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });
    },
  };
};
const at1 = `?item=${teammateId}&draft=${idOf(1)}`;
const at2 = `?item=${teammateId}&draft=${idOf(2)}`;

/** How often the desk says that some of it couldn't be read, its ways to what came before, and whether its work is there. */
const deskShown = () => ({
  unread: pageText().split("This couldn’t be read just now.").length - 1,
  earlier: buttonsNamed("Show earlier").length,
  work: ["Jess", "Liv"].every((who) => pageText().includes(who)),
});

describe("teammates", () => {
  beforeEach(() => {
    vi.spyOn(navigator.clipboard, "write").mockResolvedValue();
    vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  });
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    // What a test wrote and gave nobody would have the browser ask in the next.
    if (tab !== undefined) {
      forget(tab, teammateId);
      forget(tab, finn.teammateId);
    }
    document.body.replaceChildren();
    vi.restoreAllMocks();
  });

  it("says what was copied is on the clipboard only while that is sure", async () => {
    const { go } = await open(fakeCore(), at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    const copyAgain = async () => {
      await press("Copy again");
      await until(() => {
        expect(pageText()).toContain(said("jess"));
      });
    };
    const isPast = () => {
      expect(pageText()).not.toContain(said("jess"));
      expect(pageText()).toContain("You copied this earlier.");
    };
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });

    // The person left the tab, and may have copied anything there.
    await act(async () => {
      window.dispatchEvent(new Event("blur"));
      await Promise.resolve();
    });
    isPast();

    // Words of the page copied by hand.
    await copyAgain();
    await act(async () => {
      document.dispatchEvent(new Event("copy"));
      await Promise.resolve();
    });
    isPast();

    // Another reply.
    await copyAgain();
    await go(at2);
    await until(() => {
      expect(field()?.value).toBe("Hello Liv");
    });
    expect(pageText()).not.toContain("Copied for");
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("liv"));
    });
    await go(at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    isPast();
  });

  it("asks before a second person copies a reply, and never gives one's own words for what was sent", async () => {
    const core = fakeCore();
    const { go, readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    const copies = () => core.asked.filter((call) => call === "copyDraft");
    const { subject } = core.cardOf(idOf(1));
    const olgas = {
      copied: { by: olga, at, edited: true },
      edit: { subject, text: "Hi Jess", copied: true as const },
    };

    // Olga copied hers since: that is said, whatever this person copied.
    core.change(idOf(1), olgas);
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("Olga Park copied an edited version");
    });
    expect(pageText()).not.toContain("You copied this earlier.");
    await press("Copy again");
    expect(pageText()).toContain("Olga Park copied this already.");
    await press("Cancel");
    expect(copies()).toHaveLength(1);
    await press("Copy again");
    await press("Copy anyway");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    expect(copies()).toHaveLength(2);

    // Once more, as the page hasn't heard of it yet: core refuses, and it is asked the same.
    core.change(idOf(1), { ...olgas, copied: { ...olgas.copied, at: later } });
    await press("Copy again");
    await until(() => {
      expect(pageText()).toContain("Olga Park copied this already.");
    });
    await press("Copy anyway");
    await until(() => {
      expect(core.cardOf(idOf(1)).copied?.by).toStrictEqual(anna);
    });

    const mine = "This is what you wrote in it:Dear Jess";
    const adas = "This is what Ada wrote:Hello Jess";
    const whose = [mine, "Hi Jess", adas];
    const shownOf = (words: string[]) =>
      words.filter((each) => pageText().includes(each));

    // Olga has the last word, and finishes it.
    core.change(idOf(1), olgas);
    core.settle(idOf(1), olga);
    await readAgain();
    await until(() => {
      expect(shownOf(whose)).toStrictEqual([mine, "Hi Jess"]);
    });

    // When this viewer may no longer read what it rests on, her wording is withheld, not unsaved.
    core.change(idOf(1), {
      body: null,
      edit: undefined,
      reasons: ["withdrawn"],
    });
    await go(at2);
    await go(at1);
    await until(() => {
      expect(pageText()).toContain("This text isn’t shown to you");
    });
    const withheld = {
      who: pageText().includes("Olga Park copied an edited version"),
      unsaved: pageText().includes("The final wording isn’t saved."),
    };

    // Olga is erased since: neither her name nor her words stay, and what stands here isn’t what went out.
    core.change(idOf(1), {
      body: "Hello Jess",
      reasons: [],
      copied: null,
      edit: undefined,
      copiedEdited: true,
      settled: { by: null, at },
    });
    await go(at2);
    await go(at1);
    await until(() => {
      expect(pageText()).toContain(
        "An edited version was copied. Its wording isn’t kept."
      );
    });
    expect({ withheld, shown: shownOf(whose) }).toStrictEqual({
      withheld: { who: true, unsaved: false },
      shown: [mine, adas],
    });
  });

  it("treats a copied edit on reload or from a colleague as what stands there, not unsaved changes", async () => {
    const core = fakeCore();
    const { subject } = core.cardOf(idOf(1));
    core.change(idOf(1), {
      copied: { by: anna, at, edited: true },
      edit: { subject, text: "Dear Jess", copied: true },
    });
    core.change(idOf(2), {
      copied: { by: olga, at, edited: true },
      edit: { subject: "Liv’s question", text: "Hi Liv", copied: true },
    });
    const state = () => ({
      behind: pageText().includes("Your changes haven’t been copied."),
      order: [...document.querySelectorAll("button")]
        .map((button) => button.textContent.trim())
        .filter((name) => name === "Done" || name === "Copy"),
    });

    const { go, readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });
    const reloaded = {
      said: pageText().includes("You copied an edited version"),
      ...state(),
    };

    // Editing it further makes it unsaved changes until copied or put back.
    await write("Dear Jess!");
    const edited = state();
    await write("Dear Jess");
    const restored = state();

    // Redrafting after a reload keeps the person's own copied words a press away.
    await press("Redraft");
    await press("Write it again");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    const firstRevision = core.cardOf(idOf(1)).revision;
    core.change(idOf(1), {
      state: "review",
      revision: firstRevision + 1,
      body: "Good day Jess",
      copied: null,
      edit: undefined,
    });
    await readAgain();
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });
    const ownPutBack = buttonsNamed("Put my text back").length;
    await press("Put my text back");
    const putBackValue = field()?.value;

    // A colleague's copied edit is neither unsaved nor offered as this person's text after a redraft.
    await go(at2);
    await until(() => {
      expect(field()?.value).toBe("Hi Liv");
    });
    const colleague = {
      said: pageText().includes("Olga Park copied an edited version"),
      ...state(),
    };
    await press("Redraft");
    await press("Write it again");
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    const { revision } = core.cardOf(idOf(2));
    core.change(idOf(2), {
      state: "review",
      revision: revision + 1,
      body: "Good day Liv",
      copied: null,
      edit: undefined,
    });
    await readAgain();
    await until(() => {
      expect(field()?.value).toBe("Good day Liv");
    });

    expect({
      reloaded,
      edited,
      restored,
      ownPutBack,
      putBackValue,
      colleague,
      putBack: buttonsNamed("Put my text back").length,
    }).toStrictEqual({
      reloaded: { said: true, behind: false, order: ["Done", "Copy"] },
      edited: { behind: true, order: ["Copy", "Done"] },
      restored: { behind: false, order: ["Done", "Copy"] },
      ownPutBack: 1,
      putBackValue: "Dear Jess",
      colleague: { said: true, behind: false, order: ["Done", "Copy"] },
      putBack: 0,
    });
  });

  it("asks who sends a reply that two copied at one moment, and never says all is well", async () => {
    const core = fakeCore();
    const confirm = core.teammates.confirmCopy;
    core.teammates.confirmCopy = async (input) => {
      // Olga's is written down first.
      core.change(idOf(1), { copied: { by: olga, at, edited: false } });
      return (await confirm?.(input)) ?? core.cardOf(idOf(1));
    };
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain("Olga Park copied this just before you.");
    });
    expect(pageText()).not.toContain("Copied for");

    // Somebody may be sending it right now: whatever shows it reads that.
    expect(core.asked.slice(core.asked.lastIndexOf("confirmCopy"))).toContain(
      "threads"
    );

    core.teammates.confirmCopy = confirm;
    await press("I’ll send it");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    expect(core.cardOf(idOf(1)).copied?.by).toStrictEqual(anna);
  });

  it("sends what stands here once, and gives the words back with an undo", async () => {
    const core = fakeCore();
    const block = "Oak desk × 2 = €900.00";
    core.change(idOf(1), { block, actions: sendable, outside: true });
    const answer = Promise.withResolvers<null>();
    core.held.set("approveSend", answer.promise);
    await open(core, at1);
    await until(() => {
      expect(canSend()).toBeTruthy();
      expect(field()?.value).toBe("Hello Jess");
      expect(pageText()).toContain(
        "To jess@client.example · Outside the company"
      );
    });
    // There is more than one to send it from.
    expect(namesOf('[role="combobox"]')).toContain("From");
    await write("Dear Jess");
    await writeIn(subjectField(), "Your desks");
    await act(async () => {
      const [send] = buttonsNamed("Send");
      send?.click();
      send?.click();
      await Promise.resolve();
    });
    // The second press did nothing at all: the first is on its way still.
    expect({
      busy: document.querySelectorAll('button[aria-busy="true"]').length,
      since: core.asked.slice(core.asked.indexOf("approveSend")),
    }).toStrictEqual({ busy: 1, since: ["approveSend"] });
    await act(async () => {
      answer.resolve(null);
      await answer.promise;
    });
    await until(() => {
      expect(pageText()).toContain("Sending to jess@client.example");
    });
    const { from, connectionId } = boxes[0] ?? {};
    const sent = {
      teammateId,
      generation: 1,
      draftId: idOf(1),
      revision: 3,
      seenCopy: null,
      connectionId,
      from,
      to: "jess@client.example",
      subject: "Your desks",
      text: `Dear Jess\n\n${block}`,
    };
    expect(core.sends).toStrictEqual([sent]);
    expect({
      field: field(),
      left: ["Send", "Copy", "Redraft", "Done"].flatMap(buttonsNamed),
      heard: document.activeElement?.textContent,
      asks: asksToLeave(),
    }).toStrictEqual({
      field: null,
      left: [],
      heard:
        "Sending to jess@client.example It goes out in 5 seconds. You can undo it.",
      asks: false,
    });

    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });
    // The prices stand under the words still, and are not in them twice.
    expect({
      subject: subjectField()?.value,
      blocks: pageText().split(block).length - 1,
    }).toStrictEqual({ subject: "Your desks", blocks: 1 });
    await press("Send");
    await until(() => {
      expect(core.sends).toStrictEqual([sent, { ...sent, revision: 5 }]);
    });
  });

  it("sends only from the mailbox it said, and asks for another once that one is gone", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(canSend()).toBeTruthy();
    });
    expect(pageText()).not.toContain("Outside the company");
    core.connect(boxes.slice(1));
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("Choose a mailbox first.");
    });
    expect(namesOf('[role="combobox"]')).toContain("From");
    await press("Send");
    expect(core.sends).toStrictEqual([]);

    // The only one there is, and the one it said: there is nothing to choose.
    core.connect(boxes.slice(0, 1));
    await readAgain();
    await until(() => {
      expect(canSend()).toBeTruthy();
    });
    expect(pageText()).toContain("Fromanna@acme.test");
    expect(namesOf('[role="combobox"]')).not.toContain("From");
  });

  it("says of one whose approver left whom to ask, and that it was sent only once somebody says so", async () => {
    const core = fakeCore();
    core.move(
      idOf(1),
      { state: "unknown", edited: true },
      { approvedBy: null, actions: ["resolveSend"] }
    );
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Ask the person it went to whether it arrived."
      );
    });
    expect(pageText()).not.toContain("An edited version was sent.");
    await press("It was sent");
    await until(() => {
      expect(pageText()).toContain("An edited version was sent.");
    });
    // On from the button, which is gone.
    expect(document.activeElement?.textContent).toBe("Sent");
  });

  it("goes on to the words of a reply that turns out not to have been sent", async () => {
    const core = fakeCore();
    core.move(idOf(1), { state: "unknown" }, { actions: ["resolveSend"] });
    core.teammates.resolveSend = async ({ draftId }) =>
      await Promise.resolve(
        core.move(
          draftId,
          { state: "refused", code: "teammate.send_refused" },
          { actions: sendable }
        )
      );
    await open(core, at1);
    await until(() => {
      expect(buttonsNamed("It wasn’t")).toHaveLength(1);
    });
    await press("It wasn’t");
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    expect(document.activeElement?.contains(field())).toBeTruthy();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("asks whether one went out that nobody can know of, and offers nothing else for it", async () => {
    const core = fakeCore();
    core.move(
      idOf(1),
      { state: "unknown" },
      {
        actions: ["resolveSend"],
        edit: { subject: "Your desks", text: "Dear Jess" },
      }
    );
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Look for it in your sent mail.");
    });
    const offered = ["Send", "Copy", "Undo", "Dismiss"].flatMap(buttonsNamed);
    // Core knows better than to send it twice, whatever the person saw.
    await press("It wasn’t");
    await until(() => {
      expect(pageText()).toContain("Grasp can’t rule out that it was sent");
    });
    await press("It was sent");
    await until(() => {
      expect(namesOf("output")).toContain("Sent");
    });
    expect(pageText()).toContain("Your desks");
    expect([...offered, ...buttonsNamed("Undo"), ...core.sends]).toStrictEqual(
      []
    );
  });

  it("sends nothing that changed since it was read, and keeps what the person wrote", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
      expect(canSend()).toBeTruthy();
    });
    await write("Dear Jess, [date]");
    expect(canSend()).toBeFalsy();
    await write("Dear Jess");

    // Its Soul changes, and the page still says who it was, however often this is read.
    const { draft, get } = core.teammates;
    let refused = 0;
    let told = false;
    core.teammates.draft = async (input) => {
      const card = await draft?.(input);
      if (card === undefined || input.generation !== 2) {
        refused += 1;
        told = false;
        throw teammateErrors.create("teammate.conflict");
      }
      return { ...card, generation: 2 };
    };
    core.teammates.get = async (input) => {
      const now = { ...profile, ...(await get?.(input)) };
      const generation = refused > 0 && !told ? 2 : 1;
      told = true;
      return { ...now, generation };
    };
    for (const _ of [1, 2, 3]) {
      // oxlint-disable-next-line no-await-in-loop -- each look follows the one before
      await act(async () => {
        await tellDesks();
      });
    }
    const followed = [refused, field()?.value];
    Object.assign(core.teammates, { draft, get });

    // Written again meanwhile, as this page hasn't heard.
    core.change(idOf(1), { body: "Good day Jess", revision: 5 });
    await press("Send");
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });
    expect(pageText()).toContain("This changed just now.");
    await press("Put my text back");
    expect(field()?.value).toBe("Dear Jess");

    // Copied by a colleague meanwhile: two answers may be on their way.
    core.change(idOf(1), { copied: { by: olga, at, edited: false } });
    await press("Send");
    await until(() => {
      expect(pageText()).toContain("Olga Park copied this already.");
    });
    expect(core.sends).toHaveLength(0);

    // Core has it, but the answer never came: that is read, not sent again.
    const { approveSend } = core.teammates;
    core.teammates.approveSend = async (input) => {
      await approveSend?.(input);
      throw internalErrors.create("internal.unexpected");
    };
    await press("Send anyway");
    await until(() => {
      expect(pageText()).toContain("Sending to jess@client.example");
    });
    // Core has the person's words: nothing would be lost, and they are here once.
    const twice = pageText().includes("This is what you wrote in it:");
    const asks = asksToLeave();
    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });
    const back = buttonsNamed("Put my text back");
    expect({
      followed,
      sends: core.sends.length,
      twice,
      asks,
      back,
    }).toStrictEqual({
      followed: [1, "Dear Jess"],
      sends: 1,
      twice: false,
      asks: false,
      back: [],
    });
  });

  it("shows that someone else sent it as this person copies it, and what they had written in it to the end", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");

    // Olga sends it as she has it, as this page hasn't heard.
    const theirs = {
      approvedBy: olga,
      edit: { subject: "Desks", text: "Hi from Olga" },
    };
    core.move(
      idOf(1),
      { state: "queued", sendAt: later },
      { ...theirs, actions: ["undoSend"] }
    );
    await press("Copy");
    const shows = async (words: string) => {
      await until(() => {
        expect(pageText()).toContain(words);
      });
      return {
        field: field(),
        mine: pageText().includes("This is what you wrote in it:Dear Jess"),
        theirs: pageText().includes("Hi from Olga"),
      };
    };
    const both = { field: null, mine: true, theirs: true };
    await expect(shows("Approved by Olga Park")).resolves.toStrictEqual(both);
    core.move(idOf(1), { state: "sending" }, theirs);
    await readAgain();
    await expect(shows("Sending…")).resolves.toStrictEqual(both);
    core.move(
      idOf(1),
      { state: "sent" },
      { ...theirs, state: "done", settled: { by: olga, at } }
    );
    await readAgain();
    await expect(shows("Olga Park, ")).resolves.toStrictEqual(both);
  });

  it("has Send anyway wait, and says why, once the reply can't go out as it stands", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      actions: sendable,
      copied: { by: olga, at, edited: false },
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(canSend()).toBeTruthy();
    });
    await press("Send");
    const before = anywayWaits();
    core.connect(boxes.slice(1));
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("Choose a mailbox first.");
    });
    const without = anywayWaits();
    core.connect(boxes);
    await readAgain();
    await until(() => {
      expect(anywayWaits()).toBeFalsy();
    });
    await write("");
    expect(pageText()).toContain("Write your message first.");
    expect({ before, without, empty: anywayWaits() }).toStrictEqual({
      before: false,
      without: true,
      empty: true,
    });
    await write("Dear Jess");
    await press("Send anyway");
    await until(() => {
      expect(core.sends).toHaveLength(1);
    });
  });

  it("names who approved a reply, and says why one wasn't sent, to be sent again", async () => {
    const core = fakeCore();
    core.move(
      idOf(1),
      { state: "sending" },
      { approvedBy: olga, edit: { subject: "Desks", text: "Hi from Olga" } }
    );
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Approved by Olga Park");
    });
    expect(pageText()).toContain("Hi from Olga");
    expect(
      ["Undo", "Send", "Copy", "Dismiss"].flatMap(buttonsNamed)
    ).toStrictEqual([]);

    core.move(
      idOf(1),
      { state: "refused", code: "teammate.changed" },
      { actions: sendable }
    );
    await readAgain();
    await until(() => {
      expect(pageText()).toContain(
        "This wasn’t sent. Something changed since this was written."
      );
    });
    expect(field()?.value).toBe("Hi from Olga");
    // Whoever approved it may no longer send it: that is said of nobody else.
    core.move(
      idOf(1),
      { state: "refused", code: "teammate.forbidden" },
      { actions: sendable }
    );
    await readAgain();
    await until(() => {
      expect(namesOf('[role="alert"]')).toContain("This wasn’t sent.");
    });
    buttonsNamed("Send")[0]?.focus();
    await press("Send");
    await until(() => {
      expect(core.sends).toHaveLength(1);
    });

    // Out by now: that is what focus is on, in place of the line before it.
    core.move(
      idOf(1),
      { state: "sent" },
      { state: "done", settled: { by: anna, at } }
    );
    await readAgain();
    await until(() => {
      expect(document.activeElement?.textContent).toBe("Sent");
    });
  });

  it.each([
    { state: "sending", says: "Sending…", waits: false },
    { state: "unknown", says: "Check if sent", waits: true },
  ] as const)(
    "says $says on the first page of a reply that is $state",
    async ({ state, says, waits }) => {
      const feed = waitingOn(1, "Jess");
      const { address } = await open(fakeCore(), "", {
        ...feed,
        items: feed.items.map((item) =>
          item.kind === "teammateDraft"
            ? { ...item, draft: { ...item.draft, delivery: { state } } }
            : item
        ),
      });
      await until(() => {
        expect(pageText()).toContain(says);
      });
      expect(address()).toBe("/teammates");
      // On its way out it waits on no one.
      expect(pageText().includes("1 ready for you")).toBe(waits);
    }
  );

  it("has Copy come first, with the way to a mailbox, for who has none to send from", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    core.connect([]);
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Connect your mailbox to send this.");
    });
    expect(buttonsNamed("Send")).toHaveLength(0);
    expect(subjectField()).toBeNull();
    const way = [...document.querySelectorAll("a")].find(
      ({ textContent }) => textContent === "Connect your mailbox"
    );
    expect(way?.getAttribute("href")).toBe("/connectors");
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });
  });

  it("has Copy come first, and says why, where the company keeps Grasp from sending", async () => {
    const core = fakeCore();
    core.change(idOf(1), { actions: sendable });
    core.connect("off");
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Your company hasn't turned on sending mail from Grasp."
      );
    });
    expect(pageText()).not.toContain("Connect your mailbox");
    expect(buttonsNamed("Send")).toHaveLength(0);
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });
  });

  it("says what a reply that isn't written yet waits for, and lets it be dismissed", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      state: "writing",
      body: null,
      actions: ["dismissDraft"],
      failureCode: "model.provider_unavailable",
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("The AI model isn’t answering right now.");
    });
    core.change(idOf(1), { failureCode: "teammate.paused" });
    await readAgain();
    await until(() => {
      expect(pageText()).toContain("This Soul is paused.");
    });
    expect(pageText()).not.toContain("Ada is writing…");
    await press("Dismiss");
    await until(() => {
      expect(namesOf("output")).toContain("Dismissed");
    });
  });

  it("says why a reply failed for good, using the words for its code", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      state: "review",
      body: null,
      failure: "writing",
      failureCode: "model.provider_out_of_credit",
      actions: ["dismissDraft", "redraft"],
    });
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(pageText()).toContain("Ada couldn’t write this one.");
    });
    expect(pageText()).toContain(
      "Your company's AI account has reached its limit."
    );
    core.change(idOf(1), { failureCode: null });
    await readAgain();
    await until(() => {
      expect(pageText()).not.toContain(
        "Your company's AI account has reached its limit."
      );
    });
    expect(pageText()).toContain("Ada couldn’t write this one.");
  });

  it("names what in a reply the company never gave the Soul, by why it needs a look", async () => {
    const core = fakeCore();
    core.change(idOf(1), {
      notes: [
        { why: "nowhere", shown: "€1,150" },
        { why: "done", shown: "I refunded you today" },
        { why: "outsider", shown: "40%" },
        { why: "nowhere", shown: "5 working" },
      ],
    });
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(
        "Not in anything Ada was given: €1,150 and 5 working. Check it before you use it."
      );
    });
    expect(pageText()).toContain(
      "Only someone outside your company says this: 40%. Check it before you use it."
    );
    expect(pageText()).toContain(
      "It says “I refunded you today”. Ada only writes, so make sure that really happened."
    );
  });

  it("lets no one finish a quote on a copy of what it said before", async () => {
    const core = fakeCore();
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Copy");
    await until(() => {
      expect(buttonsNamed("Done")).toHaveLength(1);
    });

    // Written again, with the same words and no prices this time.
    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), {
      revision: revision + 2,
      copied: null,
      failure: "prices",
      reasons: ["missing"],
      task: "Jess asks for 2 desks",
      unmatched: ["2 desks"],
    });
    await readAgain();
    await until(() => {
      expect(buttonsNamed("Copy text only")).toHaveLength(1);
    });
    expect(buttonsNamed("Done")).toHaveLength(0);
    expect(pageText()).not.toContain("You copied this earlier.");
  });

  it("offers for the next quote only the files that gave the last one its prices", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({ ...profile, starter: "quotes" });
    const source = { kind: "reference" as const, cited: true };
    core.change(idOf(1), {
      block: "Oak desk × 2 × €450.00 = €900.00\nTotal: €900.00",
      sources: [
        {
          ...source,
          index: 1,
          name: "jess-home.pdf",
          excerpt: "Jess, 1 Main St\nOak desk",
        },
        {
          ...source,
          index: 2,
          name: "prices.csv",
          excerpt: "Oak desk,EUR,450",
        },
      ],
    });
    const { go } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });

    await go(`?item=${teammateId}`);
    await act(async () => {
      document.querySelector<HTMLElement>('[role="textbox"]')?.focus();
      await Promise.resolve();
    });
    await until(() => {
      expect(buttonsNamed("Use prices.csv again")).toHaveLength(1);
    });
  });

  it("names the reply that opens by itself in the address, so a bookmark finds it again", async () => {
    const core = fakeCore();
    const { address } = await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(address()).toBe(`/teammates${at2}`);
    });
  });

  it("brings the person's words back with an undo only in the version they wrote them in", async () => {
    const core = fakeCore();
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");

    // Finished by someone else as it was: the words belong to it still.
    core.settle(idOf(1), olga);
    await readAgain();
    await until(() => {
      expect(buttonsNamed("Undo")).toHaveLength(1);
    });
    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Dear Jess");
    });

    // Written again and finished by someone else: theirs comes back, and the person's is a press away.
    const { revision } = core.cardOf(idOf(1));
    core.change(idOf(1), { body: "Good day Jess", revision: revision + 2 });
    core.settle(idOf(1), olga);
    await readAgain();
    await until(() => {
      expect(buttonsNamed("Undo")).toHaveLength(1);
    });
    expect(pageText()).toContain("Good day Jess");
    expect(pageText()).not.toContain("Dear Jess");
    await press("Undo");
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });
    await press("Put my text back");
    expect(field()?.value).toBe("Dear Jess");
  });

  it.each([
    [
      "the person it ran for, a way to it",
      { requester: anna, workflow: { id: "wf-1", name: "Checks orders" } },
      "A workflow asked on your behalf · Checks orders",
      ["/workflows/wf-1"],
    ],
    [
      "someone who can't open it, whose it is",
      { requester: olga, workflow: null },
      "A workflow asked on behalf of Olga Park",
      [],
    ],
  ])("says a workflow asked, and to %s", async (_, by, asked, ways) => {
    const core = fakeCore();
    core.change(idOf(1), by);
    await open(core, at1);
    await until(() => {
      expect(pageText()).toContain(asked);
    });
    expect(
      [...document.querySelectorAll('a[href^="/workflows/"]')].map((link) =>
        link.getAttribute("href")
      )
    ).toStrictEqual(ways);
  });

  it("has the same request written again with another price list in place of the unclear one", async () => {
    const core = fakeCore();
    const source = { index: 1, excerpt: "", cited: false };
    core.change(idOf(1), {
      failure: "prices",
      reasons: ["missing"],
      requester: olga,
      task: "Jess asks for 2 desks",
      unmatched: ["2 desks"],
      unreadableFiles: ["drawing.pdf", "prices.csv"],
      sources: [
        { ...source, name: "drawing.pdf", kind: "reference" },
        { ...source, name: "prices.csv", kind: "reference" },
      ],
    });
    await open(core, at1);
    await until(() => {
      expect(buttonsNamed("Use another price list")).toHaveLength(1);
    });
    const picker = document.querySelector<HTMLInputElement>(
      'input[type="file"][aria-label="Price list"]'
    );
    Object.defineProperty(picker, "files", {
      value: [new File(["Desk,EUR,450"], "new.csv")],
    });
    await act(async () => {
      picker?.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    expect(core.redrafts).toStrictEqual([
      {
        draftId: idOf(1),
        removeFiles: [1],
        files: [
          { name: "new.csv", bytes: new TextEncoder().encode("Desk,EUR,450") },
        ],
      },
    ]);
    expect(core.asked).not.toContain("assign");
    expect(core.asked).not.toContain("dismissDraft");
  });

  it("adds files to the request that is there already once, however often it is pressed", async () => {
    const core = fakeCore();
    await open(core, at1);
    await give("Jess asks");
    await writeIn(inputOf("To"), "jess@client.example");
    await writeIn(inputOf("Subject"), "Jess’s question");
    const picker = document.querySelector<HTMLInputElement>(
      'input[type="file"][aria-label="Add files"]'
    );
    Object.defineProperty(picker, "files", {
      value: [new File(["Desk,EUR,450"], "new.csv")],
    });
    await act(async () => {
      picker?.dispatchEvent(new Event("change", { bubbles: true }));
      await Promise.resolve();
    });
    const { promise, resolve } = Promise.withResolvers<null>();
    core.held.set("draft", promise);
    core.asked.length = 0;
    const send = document.querySelector<HTMLElement>(
      'button[aria-label="Ask Ada for a draft"]'
    );
    await act(async () => {
      send?.click();
      send?.click();
      await Promise.resolve();
    });
    expect(core.asked).toStrictEqual(["draft"]);
    resolve(null);
    await until(() => {
      expect(buttonsNamed("Add new.csv to it")).toHaveLength(1);
    });
    const [add] = buttonsNamed("Add new.csv to it");
    await act(async () => {
      add?.click();
      add?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("Ada is writing…");
    });
    expect(core.redrafts.map(({ draftId }) => draftId)).toStrictEqual([
      idOf(1),
    ]);
    expect(core.asked).not.toContain("assign");
  });

  it("keeps who was chosen as backup while core can't save it", async () => {
    const core = fakeCore();
    core.teammates.people = async () =>
      await Promise.resolve(listOf([{ ...olga, email: null, teamNames: [] }]));
    core.failing.add("update");
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(
        document.querySelector(`option[value="${olga.userId}"]`)
      ).not.toBeNull();
    });
    await act(async () => {
      const select = labelled("Backup");
      if (select instanceof HTMLSelectElement) {
        select.value = olga.userId;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await press("Let Olga Park check");
    await until(() => {
      expect(core.asked).toContain("update");
      expect(buttonsNamed("Let Olga Park check")[0]?.disabled).toBeFalsy();
    });
    expect(labelled("Backup")).toMatchObject({ value: olga.userId });

    core.failing.delete("update");
    await press("Let Olga Park check");
    await until(() => {
      expect(buttonsNamed("Let Olga Park check")).toHaveLength(0);
    });
  });

  it("keeps the figure a Soul was made with as it is renamed, until another shape is chosen", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({ ...profile, variant: 7 });
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(inputOf("Name")?.value).toBe("Ada");
    });
    await writeIn(inputOf("Name"), "Mira");
    await press("Save");
    await until(() => {
      expect(core.updates).toHaveLength(1);
    });
    await act(async () => {
      document
        .querySelector<HTMLElement>('input[type="radio"][aria-label="Cloud"]')
        ?.click();
      await Promise.resolve();
    });
    await press("Save");
    await until(() => {
      expect(core.updates).toHaveLength(2);
    });
    expect(core.updates).toMatchObject([
      { profile: { name: "Mira", shape: "oval", variant: 7 } },
      { profile: { shape: "cloud", variant: null } },
    ]);
  });

  it("asks before leaving only while a name or look is changed", async () => {
    await open(fakeCore(), at1);
    await openDetails();
    await until(() => {
      expect(inputOf("Name")?.value).toBe("Ada");
    });
    await writeIn(inputOf("Name"), "Ada ");
    expect([asksToLeave(), inputOf("Name")?.value]).toStrictEqual([
      true,
      "Ada ",
    ]);
    await writeIn(inputOf("Name"), "Ada");
    expect(asksToLeave()).toBeFalsy();
  });

  it("says what a price list looks like once one is asked for, or was no good", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({ ...profile, starter: "quotes" });
    core.teammates.threads = async () => await Promise.resolve(listOf([]));
    await open(core, `?item=${teammateId}`);
    await until(() => {
      expect(buttonsNamed("Add a price list")).toHaveLength(1);
    });
    expect(saysColumns()).toBeFalsy();
    await addFile("prices.xlsx");
    expect(saysColumns()).toBeTruthy();
    await addFile("prices.csv");
    expect(saysColumns()).toBeFalsy();
    await act(async () => {
      document
        .querySelector<HTMLElement>('[aria-label="Remove prices.csv"]')
        ?.click();
      await Promise.resolve();
    });
    await press("Add a price list");
    expect(saysColumns()).toBeTruthy();
  });

  it("lets a colleague have a teammate do something at set times: make it, change it, switch it off and delete it", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(buttonsNamed("New routine")).toHaveLength(1);
    });

    // Nothing to make of a name alone.
    await press("New routine");
    await writeIn(inputOf("Name"), "Morning inbox");
    await press("Create");
    expect(core.routines).toStrictEqual([]);

    // Refused, it says so for as long as it is open.
    await writeIn(areaOf("What should Finn do?"), "Sum up my mail.");
    core.failing.add("routines");
    await press("Create");
    await until(() => {
      expect(pageText()).toContain("Something went wrong.");
    });
    await press("Cancel");
    expect(pageText()).not.toContain("Something went wrong.");

    core.failing.delete("routines");
    await press("New routine");
    await writeIn(inputOf("Name"), "Morning inbox");
    await writeIn(areaOf("What should Finn do?"), "Sum up my mail.");
    await press("Create");
    await until(() => {
      expect(pageText()).toContain("Morning inbox Weekdays at 08:00");
    });
    const made = structuredClone(core.routines);

    // Another window switches it on again as this one switches it off: it
    // shows what core has.
    const its = core.teammates.routines;
    const { switch: turn } = its;
    its.switch = async () => {
      await Promise.resolve();
    };
    await flip();
    await until(() => {
      expect(
        document.querySelector('[role="switch"][aria-checked="true"]')
      ).not.toBeNull();
    });
    its.switch = turn;

    // Made at home, then on a journey: it says whose time it is, and keeps it.
    Object.assign(core.routines[0] ?? {}, { timeZone: "Pacific/Kiritimati" });
    await flip();
    await until(() => {
      expect(core.routines).toMatchObject([{ on: false }]);
    });

    await press("Morning inbox Weekdays at 08:00 · Line Islands Time");
    await writeIn(inputOf("Time"), "17:30");
    await press("Save");
    await until(() => {
      expect(pageText()).toContain("Morning inbox Weekdays at 17:30");
    });
    const changed = structuredClone(core.routines);

    await press("Morning inbox Weekdays at 17:30 · Line Islands Time");
    await press("Delete");
    await until(() => {
      expect(pageText()).not.toContain("Morning inbox");
    });
    expect({ made, changed, left: core.routines }).toMatchObject({
      made: [
        {
          teammateId: finn.teammateId,
          name: "Morning inbox",
          task: "Sum up my mail.",
          days: "weekdays",
          time: "08:00",
          on: true,
        },
      ],
      changed: [
        {
          id: made[0]?.id,
          time: "17:30",
          timeZone: "Pacific/Kiritimati",
          on: false,
        },
      ],
      left: [],
    });
  });

  it("says what a Soul works on: all of it to who checks it, and to a colleague what they asked of it", async () => {
    const core = fakeCore();
    const seenBy = (rights: Profile["rights"]) => async () =>
      await Promise.resolve({ ...profile, ...finn, rights, management: null });
    core.teammates.get = seenBy(["assign", "threads"]);
    const { go } = await open(core, "/chat");
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Liv’s question");
    });

    // A colleague's own come after much they asked of others.
    const requests = [
      ...Array.from({ length: 30 }, (_, n) => requestOf(ada, n)),
      requestOf(finn, 1),
      { ...requestOf(finn, 2), state: "done" as const },
    ];
    core.teammates.requests = async ({ limit = 50 }) =>
      await Promise.resolve(listOf(requests.slice(0, limit)));
    core.teammates.get = seenBy(["assign"]);
    await go("");
    await go("/chat");
    await press("Finn");
    await until(() => {
      expect(pageText()).toContain("Finn’s piece 1");
    });
    expect(pageText()).not.toMatch(/Ada’s piece|Finn’s piece 2|Liv’s/u);
  });

  it("offers its backup no details of a Soul that has none for them", async () => {
    const core = fakeCore();
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ownerId: olga.userId,
        ownerName: olga.name,
        rights: ["assign", "draft", "threads", "mailboxes"],
        management: null,
      });
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    expect(namesOf('[aria-label="Details"]')).toStrictEqual([]);
  });

  it("names nobody as who checks a request where its teammate has lost its owner", async () => {
    const core = fakeCore();
    const { ownerId: _, ...nobodys } = finn;
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...nobodys,
        ownerId: null,
        ownerName: null,
        rights: ["assign"],
        management: null,
      });
    core.teammates.assign = async () =>
      await Promise.withResolvers<never>().promise;
    await open(core, `?item=${finn.teammateId}`);
    await give("Please answer jess@client.example about desks");
    await act(async () => {
      document
        .querySelector<HTMLElement>('button[aria-label="Ask Finn for a draft"]')
        ?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("Finn is writing…");
    });
    expect(pageText()).not.toContain("will check it");
  });

  it("reads for a page only what that page shows", async () => {
    const core = fakeCore();
    const { go } = await open(core, "?view=company");
    await until(() => {
      expect(pageText()).toContain("Finn");
    });
    expect(core.asked.toSorted()).toStrictEqual(["capabilities", "list"]);

    core.asked.length = 0;
    await go(at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    expect(core.asked).not.toContain("requests");
  });

  it("reads how a teammate works, and whom to choose from, only while its details are open", async () => {
    const core = fakeCore();
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    const behind = () =>
      core.asked.filter((call) => call === "playbook" || call === "people");
    await readAgain();
    expect(behind()).toStrictEqual([]);

    await openDetails();
    await until(() => {
      expect(pageText()).toContain("Be kind.");
    });
    expect(behind().toSorted()).toStrictEqual(["people", "playbook"]);

    // Closed again, what was read is kept, and nothing more is asked.
    await openDetails();
    await readAgain();
    expect(behind()).toHaveLength(2);
  });

  it("offers to read how a teammate works again where it couldn't be", async () => {
    const core = fakeCore();
    core.failing.add("playbook");
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(pageText()).toContain("This couldn’t be read just now.");
    });
    core.failing.delete("playbook");
    await press("Try again");
    await until(() => {
      expect(pageText()).toContain("Be kind.");
    });
  });

  it("leads from a teammate with a reply to check straight to that reply", async () => {
    const { go } = await open(fakeCore(), "", waitingOn(2, "Liv"));
    const theirs = 'a[aria-label="Ada, 1 ready for you"]';
    await until(() => {
      expect(document.querySelector(theirs)).not.toBeNull();
    });
    const href = document.querySelector(theirs)?.getAttribute("href") ?? "";
    await go(href.replace("/teammates", ""));
    await until(() => {
      expect(field()?.value).toBe("Hello Liv");
    });
  });

  it("introduces a few of the company's Souls and lists every one, which only who may have their own can get", async () => {
    const core = fakeCore();
    const nobodys: Public = {
      ...another(4, "Juno"),
      ownerId: null,
      ownerName: null,
      state: "paused",
      shared: null,
    };
    const theirs = ["Mila", "Otis", "Noor"].map((name, n) => another(n, name));
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ada, finn, ...theirs, nobodys]));
    let canCreate = false;
    core.teammates.capabilities = async () =>
      await Promise.resolve({ canCreate });
    const { readAgain } = await open(core, "?view=company");
    await until(() => {
      expect(namesOf('section[aria-label="Get to know them"] a')).toStrictEqual(
        ["Finn", "Mila", "Otis", "Noor"]
      );
    });
    expect(pageText()).toContain("JunoNo owner");
    const get = 'button[aria-label^="Get "]';
    expect(namesOf(get)).toStrictEqual([]);

    canCreate = true;
    await readAgain();
    await until(() => {
      // On the four cards, then in the list: never the person's own.
      const four = ["Get Finn", "Get Mila", "Get Otis", "Get Noor"];
      expect(namesOf(get)).toStrictEqual([...four, ...four]);
    });
  });

  it("says once what a Soul does: in the role someone wrote, or in its job's words", async () => {
    const core = fakeCore();
    const mira = { ...ada, teammateId: another(4, "Mira").teammateId };
    core.teammates.list = async ({ view }) =>
      await Promise.resolve(
        listOf(
          view === "mine"
            ? [ada, { ...mira, name: "Mira", role: "Answer Writer" }]
            : []
        )
      );
    await open(core, "");
    await until(() => {
      expect(pageText()).toContain("AdaCustomer questionsChat");
      expect(pageText()).toContain(
        "MiraAnswer WriterAnswers customer questionsChat"
      );
    });
  });

  it("has a colleague's Soul say and offer the same on My Souls as on Company", async () => {
    const core = fakeCore();
    core.teammates.list = async ({ view }) =>
      await Promise.resolve(listOf(view === "mine" ? [] : [finn]));
    const row = "FinnOlga ParkFinds the answer in your own wordsGet";
    const { go } = await open(core, "");
    await until(() => {
      expect(pageText()).toContain(`From your companySee all${row}`);
    });
    await go("?view=company");
    await until(() => {
      expect(pageText()).toContain(`All Souls1${row}`);
    });
  });

  it("gets a person their own copy of a colleague's Soul, as its owner shares it by then", async () => {
    const core = fakeCore();
    const copy = another(3, "Finn").teammateId;
    let { shared } = finn;
    core.teammates.list = async () =>
      await Promise.resolve(listOf([ada, { ...finn, shared }]));
    const made: Parameters<TeammatesApi["blueprints"]["create"]>[0][] = [];
    core.teammates.blueprints.create = async (input) => {
      made.push(input);
      if (made.length === 1) {
        // Its owner changed it a moment before.
        shared = {
          id: editionId(2),
          description: "Finds the answer, and where it stands",
        };
        throw teammateErrors.create("teammate.not_found");
      }
      return await Promise.resolve({ ...profile, teammateId: copy });
    };
    core.teammates.get = async (which) =>
      await Promise.resolve({ ...profile, ...which });
    const { address } = await open(core, "?view=company");
    const get = 'button[aria-label="Get Finn"]:not(:disabled)';
    const pressGet = async () => {
      await until(() => {
        expect(document.querySelectorAll(get)).toHaveLength(1);
      });
      await act(async () => {
        document.querySelector<HTMLElement>(get)?.click();
        await Promise.resolve();
      });
    };
    await until(() => {
      expect(pageText()).toContain("Finds the answer in your own words");
    });
    await pressGet();
    await until(() => {
      expect(pageText()).toContain("Finds the answer, and where it stands");
    });
    expect(address()).toBe("/teammates?view=company");
    await pressGet();
    await until(() => {
      expect(address()).toContain(`item=${copy}`);
    });
    expect(made).toStrictEqual([
      { blueprint: editionId(1), key: made[0]?.key },
      { blueprint: editionId(2), key: made[0]?.key },
    ]);
  });

  it("shows what else a colleague shares until the person asked their Soul something", async () => {
    const core = fakeCore();
    const own: Public = { ...another(2, "Otis"), shared: null };
    core.teammates.list = async ({ ownerId }) =>
      await Promise.resolve(
        listOf(
          [ada, finn, another(1, "Zoe"), own].filter(
            (each) => each.ownerId === ownerId
          )
        )
      );
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign"],
        management: null,
      });
    core.teammates.assign = async () =>
      await Promise.withResolvers<never>().promise;
    await open(core, `?item=${finn.teammateId}`);
    await until(() => {
      expect(pageText()).toContain("More from Olga Park");
    });
    expect(namesOf("[data-soul-row] a")).toStrictEqual(["Zoe"]);
    expect(pageText()).toContain("ZoeFinds the answer in your own wordsGet");

    await give("Please answer jess@client.example about desks");
    await act(async () => {
      document
        .querySelector<HTMLElement>('button[aria-label="Ask Finn for a draft"]')
        ?.click();
      await Promise.resolve();
    });
    await until(() => {
      expect(pageText()).toContain("Finn is writing");
    });
    expect(pageText()).not.toContain("More from Olga Park");
  });

  it("shares a Soul in the words its owner read over, and takes it back", async () => {
    const core = fakeCore();
    let blueprintId: BlueprintId | null = null;
    const marked: Parameters<TeammatesApi["blueprints"]["mark"]>[0][] = [];
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        management: {
          backupId: null,
          backupName: null,
          outsideMail: "review",
          blueprintId,
        },
      });
    core.teammates.blueprints.mark = async (input) => {
      marked.push(input);
      blueprintId = editionId(1);
      return await Promise.resolve({ id: blueprintId });
    };
    core.teammates.blueprints.unmark = async () => {
      blueprintId = null;
      await Promise.resolve();
    };
    await open(core, at1);
    await openDetails();
    await until(() => {
      expect(buttonsNamed("Share Ada")).toHaveLength(1);
    });
    await press("Share Ada");
    await until(() => {
      expect(inputOf("What colleagues see")?.value).toBe("Customer questions");
    });
    expect(marked).toStrictEqual([]);
    await writeIn(inputOf("What colleagues see"), "Answers customers");
    await press("Share");
    await until(() => {
      expect(pageText()).toContain("Colleagues can get their own Ada.");
    });
    expect(marked).toStrictEqual([
      {
        teammateId,
        generation: 1,
        description: "Answers customers",
        playbook: "Be kind.",
      },
    ]);
    await press("Stop sharing");
    await until(() => {
      expect(buttonsNamed("Share Ada")).toHaveLength(1);
    });
  });

  it("lets an admin take back what a colleague shares, and share nothing in their name", async () => {
    const core = fakeCore();
    let blueprintId: BlueprintId | null = editionId(1);
    core.teammates.get = async () =>
      await Promise.resolve({
        ...profile,
        ...finn,
        rights: ["assign", "update", "erase", "unmarkBlueprint"],
        management: {
          backupId: null,
          backupName: null,
          outsideMail: "review",
          blueprintId,
        },
      });
    core.teammates.blueprints.unmark = async ({ blueprint }) => {
      if (blueprint === blueprintId) {
        blueprintId = null;
      }
      await Promise.resolve();
    };
    await open(core, `?item=${finn.teammateId}`);
    await openDetails();
    await until(() => {
      expect(buttonsNamed("Stop sharing")).toHaveLength(1);
    });
    await press("Stop sharing");
    await until(() => {
      expect(buttonsNamed("Stop sharing")).toHaveLength(0);
    });
    expect(blueprintId).toBeNull();
    expect(buttonsNamed("Share Finn")).toHaveLength(0);
  });

  it("shows the rest of a page where one of its lists can't be read", async () => {
    const core = fakeCore();
    core.failing.add("requests");
    await open(core, "");
    await until(() => {
      expect(pageText()).toContain("Finn");
    });
    expect(pageText()).toContain("This couldn’t be read just now.");
    // Here core doesn't say what waits either: that is told, not taken for nothing.
    expect(pageText()).toContain("What waits couldn’t be read just now.");

    core.failing.delete("requests");
    await press("Try again");
    await until(() => {
      expect(pageText()).not.toContain("This couldn’t be read just now.");
    });
  });

  it("says once that some of a Soul's work couldn't be read, on any page of it, beside the way to what came before", async () => {
    const core = fakeCore();
    core.settle(idOf(2), anna);
    const answers = core.teammates.threads;
    let out = true;
    // The open work has two pages, and so has the closed.
    core.teammates.threads = async (input) => {
      const page = await answers?.(input);
      const { cursor, state } = input;
      return {
        items: cursor === undefined ? (page?.items ?? []) : [],
        next: cursor === undefined ? (state ?? "open") : null,
        ...(out && cursor === "open" ? { unread: true as const } : {}),
      };
    };
    await open(core, at1);
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 0, earlier: 1, work: true });
    });
    await press("Show earlier");
    // The open work ends there, some of it unread; the closed goes on.
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 1, earlier: 1, work: true });
    });
    await press("Show earlier");
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 1, earlier: 0, work: true });
    });
    out = false;
    await press("Try again");
    await until(() => {
      expect(deskShown()).toStrictEqual({ unread: 0, earlier: 0, work: true });
    });
  });
});
