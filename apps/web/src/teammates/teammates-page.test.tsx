// @vitest-environment happy-dom
import { setTimeout } from "node:timers/promises";

import { internalErrors } from "@grasp-os/shared/errors";
import { blueprintIdSchema } from "@grasp-os/shared/ids";
import type { BlueprintId } from "@grasp-os/shared/ids";
import type { Routine } from "@grasp-os/shared/routines";
import type {
  Card,
  List,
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
  reviewReason: "missing",
  reasons: [],
  failure: null,
  failureCode: null,
  sources: [],
  slots: [],
  timesUntil: null,
  actions: ["dismissDraft", "finishDraft", "redraft", "copyDraft"],
  updatedAt: at,
  requester: anna,
  requestedAt: at,
  copied: null,
  settled: null,
});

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
      list: async () => await Promise.resolve([...routines]),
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
      return { available: true, canCreate: true };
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
          .map(({ to, ...card }) => ({ ...card, contact: to }))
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
    copyDraft: async ({ draftId, body, seenCopy }) => {
      await called("copyDraft");
      unseen(draftId, seenCopy);
      return { text: body, seenCopy: cardOf(draftId).copied?.at ?? null };
    },
    confirmCopy: async ({ draftId, edited, seenCopy }) => {
      await called("confirmCopy");
      if ((cardOf(draftId).copied?.at ?? null) !== seenCopy) {
        throw teammateErrors.create("teammate.copied_by_other");
      }
      return change(draftId, { copied: { by: anna, at, edited } });
    },
    finishDraft: async ({ draftId }) => {
      await called("finishDraft");
      return settle(draftId, anna);
    },
    redraft: async ({ draftId, files, removeFiles }) => {
      await called("redraft");
      redrafts.push({ draftId, files, removeFiles });
      const { revision } = cardOf(draftId);
      return change(draftId, { state: "writing", revision: revision + 1 });
    },
    undoDraft: async ({ draftId }) => {
      await called("undoDraft");
      return settle(draftId, null);
    },
    update: async () => {
      await called("update");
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
    change,
    settle,
    cardOf,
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
    const { readAgain } = await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");
    await press("Copy");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    const copies = () => core.asked.filter((call) => call === "copyDraft");

    // Olga copied hers since: that is said, whatever this person copied.
    core.change(idOf(1), { copied: { by: olga, at, edited: true } });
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
    core.change(idOf(1), { copied: { by: olga, at: later, edited: true } });
    await press("Copy again");
    await until(() => {
      expect(pageText()).toContain("Olga Park copied this already.");
    });
    await press("Copy anyway");
    await until(() => {
      expect(core.cardOf(idOf(1)).copied?.by).toStrictEqual(anna);
    });

    // Olga has the last word, and finishes it.
    core.change(idOf(1), { copied: { by: olga, at, edited: true } });
    core.settle(idOf(1), olga);
    await readAgain();
    await until(() => {
      expect(pageText()).toContain(
        "Olga Park copied an edited version. The final wording isn’t saved."
      );
    });
    expect(
      [
        "This is what you wrote in it:Dear Jess",
        "This is what Ada wrote:Hello Jess",
      ].filter((words) => !pageText().includes(words))
    ).toStrictEqual([]);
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

    core.teammates.confirmCopy = confirm;
    await press("I’ll send it");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    expect(core.cardOf(idOf(1)).copied?.by).toStrictEqual(anna);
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
      await Promise.resolve({ available: true, canCreate });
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
