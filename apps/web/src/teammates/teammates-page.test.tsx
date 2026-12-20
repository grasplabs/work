// @vitest-environment happy-dom
import { internalErrors } from "@grasp-os/shared/errors";
import type {
  Card,
  List,
  Profile,
  Public,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { teammateErrors } from "@grasp-os/shared/teammates";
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

import { typeInPrompt } from "../chat/test-typing.ts";
import { person } from "../home/home-fixtures.ts";
import { Route as teammatesRoute } from "../routes/_shell.teammates.tsx";
import { tabOn } from "../test-core.ts";

// Teammates at its address, over the tab's connection to a fake core at its
// RPC session, which keeps two drafts as core does: what a draft says of
// the clipboard, who copied it and what may be done with it then, whose
// words an undo brings back, and what each page reads, one of its lists
// failing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const teammateId =
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  "tm_0b5d2bd2-7b07-402d-8000-000000000001" as Public["teammateId"];
const idOf = (n: number) => `tmdraft_0b5d2bd2-7b07-402d-8000-00000000000${n}`;
const at = "2026-12-19T20:00:00.000Z";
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
};
/** A colleague's, beside the person's own. */
const finn: Public = {
  ...ada,
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  teammateId: "tm_0b5d2bd2-7b07-402d-8000-000000000002" as Public["teammateId"],
  name: "Finn",
  ownerId: olga.userId,
  ownerName: olga.name,
};
const profile: Profile = {
  ...ada,
  generation: 1,
  rights: ["threads", "playbook", "assign", "erase"],
  calendar: null,
  management: { backupId: null, backupName: null, outsideMail: "review" },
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
  unmatched: [],
  unreadableFiles: [],
  missing: null,
  noReplyReason: null,
  reviewReason: "missing",
  reasons: [],
  failure: null,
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

const listOf = <T,>(items: T[]): List<T> => ({ items, next: null });

type Call = keyof TeammatesApi;

/** Core's teammates, with Jess's draft and Liv's, and what was asked of it. */
const fakeCore = () => {
  const cards = new Map(
    [draftOf(1, "Jess"), draftOf(2, "Liv")].map((card) => [card.draftId, card])
  );
  const asked: Call[] = [];
  const failing = new Set<Call>();
  const redrafts: Pick<
    Parameters<TeammatesApi["redraft"]>[0],
    "draftId" | "files" | "removeFiles"
  >[] = [];
  const assigned: Parameters<TeammatesApi["assign"]>[0][] = [];
  const called = async (call: Call) => {
    asked.push(call);
    await Promise.resolve();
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
  let copies = 0;
  /** The mark of the next copy, each its own. */
  const next = (): string => {
    copies += 1;
    return new Date(Date.parse(at) + copies).toISOString();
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
  const teammates: Partial<TeammatesApi> = {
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
      return change(draftId, { copied: { by: anna, at: next(), edited } });
    },
    finishDraft: async ({ draftId, seenCopy }) => {
      await called("finishDraft");
      if (cardOf(draftId).copied?.at !== seenCopy) {
        throw teammateErrors.create("teammate.copied_by_other");
      }
      return settle(draftId, anna);
    },
    assign: async (request) => {
      await called("assign");
      assigned.push(request);
      return { id: request.key, draftId: idOf(1), existing: false };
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
  };
  return {
    teammates,
    asked,
    assigned,
    failing,
    redrafts,
    change,
    settle,
    next,
    cardOf,
  };
};

let root: Root | undefined;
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
const press = async (name: string): Promise<void> => {
  await act(async () => {
    buttonsNamed(name)[0]?.click();
    await Promise.resolve();
  });
};
/** Presses it with the mouse, which counts its presses. */
const click = async (name: string) => {
  await act(async () => {
    buttonsNamed(name)[0]?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, detail: 1 })
    );
    await Promise.resolve();
  });
};
/** What is said once the reply to `who` is on the clipboard. */
const said = (who: string): string => `Copied for ${who}@client.example.`;
const field = (): HTMLTextAreaElement | null =>
  document.querySelector<HTMLTextAreaElement>(
    'textarea[aria-label="The reply"]'
  );
const write = async (text: string): Promise<void> => {
  await act(async () => {
    const into = field();
    if (into !== null) {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(into, text);
      into.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
/** Puts `text` in the box in place of what stood there, as a paste over all of it does. */
const paste = async (text: string): Promise<void> => {
  await act(async () => {
    const into = document.querySelector<HTMLElement>('[role="textbox"]');
    into?.focus();
    if (into !== null) {
      into.replaceChildren();
      typeInPrompt(into, text);
    }
    await Promise.resolve();
  });
};
const toField = (): HTMLInputElement | null =>
  document.querySelector<HTMLInputElement>('input[inputmode="email"]');
/** Writes whom the reply goes to, in place of what stood there. */
const sendTo = async (address: string): Promise<void> => {
  await act(async () => {
    const into = toField();
    into?.focus();
    if (into !== null) {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(into, address);
      into.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
const addFiles = async (...names: string[]): Promise<void> => {
  await act(async () => {
    const into = document.querySelector<HTMLInputElement>(
      'input[type="file"][aria-label="Add files"]'
    );
    if (into !== null) {
      Object.defineProperty(into, "files", {
        configurable: true,
        value: names.map((name) => new File([name], name)),
      });
      into.dispatchEvent(new Event("change", { bubbles: true }));
    }
    await Promise.resolve();
  });
};
/** The files that go along, by the button that removes each. */
const along = () =>
  [...document.querySelectorAll('button[aria-label^="Remove "]')].map(
    (button) => button.getAttribute("aria-label")
  );
/** Gives what is in the box to Ada. */
const ask = async (): Promise<void> => {
  await act(async () => {
    document
      .querySelector<HTMLElement>('button[aria-label="Ask Ada for a draft"]')
      ?.click();
    await Promise.resolve();
  });
};

/** Teammates at `search`, over `core`. */
const open = async (
  { teammates }: Pick<ReturnType<typeof fakeCore>, "teammates">,
  search: string
) => {
  const core = tabOn({ teammates });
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
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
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
          <RouterProvider router={router} />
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
    readAgain: async () => {
      await act(async () => {
        window.dispatchEvent(new Event("focus"));
        await Promise.resolve();
      });
    },
  };
};
const at1 = `?item=${teammateId}&draft=${idOf(1)}`;
const at2 = `?item=${teammateId}&draft=${idOf(2)}`;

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

  it("takes the second press of a double one on Copy for no other button's", async () => {
    const now = vi.spyOn(performance, "now").mockReturnValue(10_000);
    const core = fakeCore();
    core.change(idOf(1), {
      copied: { by: olga, at: core.next(), edited: false },
    });
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });

    await click("Copy");
    await click("Copy anyway");
    expect(core.asked).not.toContain("copyDraft");
    now.mockReturnValue(11_000);
    await click("Copy anyway");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });

    await click("Done");
    expect(core.asked).not.toContain("finishDraft");
    now.mockReturnValue(12_000);
    await click("Done");
    await until(() => {
      expect(core.cardOf(idOf(1)).state).toBe("done");
    });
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
    await press("Copy");
    expect(pageText()).toContain("Olga Park copied this already.");
    await press("Cancel");
    expect(copies()).toHaveLength(1);
    await press("Copy");
    await press("Copy anyway");
    await until(() => {
      expect(pageText()).toContain("Copied for jess@client.example.");
    });
    expect(copies()).toHaveLength(2);

    // Once more, as the page hasn't heard of it yet: core refuses, and it is asked the same.
    core.change(idOf(1), {
      copied: { by: olga, at: core.next(), edited: true },
    });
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

  it("finishes only with the copy the person saw, and with the earlier version only when they say so", async () => {
    const core = fakeCore();
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Copy");
    await until(() => {
      expect(buttonsNamed("Done")).toHaveLength(1);
    });
    const state = () => core.cardOf(idOf(1)).state;

    // Copied again since, by someone else or by this person in another tab: neither is on this screen.
    for (const [by, words] of [
      [olga, "Olga Park copied this since."],
      [anna, "You copied this again in another tab."],
    ] as const) {
      core.change(idOf(1), {
        copied: { by, at: core.next(), edited: false },
      });
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await press("Done");
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await until(() => {
        expect({
          asks: pageText().includes(words),
          state: state(),
        }).toStrictEqual({
          asks: true,
          state: "review",
        });
      });
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await press("Cancel");
    }

    // Copied in the person's words, then changed back to what it said at first: that isn't what was copied.
    await write("Dear Jess");
    await press("Copy");
    await until(() => {
      expect(buttonsNamed("Done")).toHaveLength(1);
    });
    await write("Hello Jess");
    expect(buttonsNamed("Done")).toHaveLength(0);
    expect(pageText()).toContain("This text differs from the last copy.");
    await press("Finish with the earlier version");
    await until(() => {
      expect(state()).toBe("done");
    });
  });

  it("keeps what the person writes while the clipboard is busy", async () => {
    const gate = Promise.withResolvers<null>();
    vi.spyOn(navigator.clipboard, "write").mockImplementationOnce(async () => {
      await gate.promise;
    });
    const core = fakeCore();
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await write("Dear Jess");
    await press("Copy");
    await until(() => {
      expect(field()).toHaveProperty("readOnly", false);
    });
    await write("Dear Jess, on Tuesday");
    await act(async () => {
      gate.resolve(null);
      await gate.promise;
    });
    await until(() => {
      expect(pageText()).toContain("This text differs from the last copy.");
    });

    expect(field()?.value).toBe("Dear Jess, on Tuesday");
    expect(buttonsNamed("Done")).toHaveLength(0);
  });

  it("asks for a fresh copy where the person copied it in another tab while the clipboard was busy", async () => {
    const gate = Promise.withResolvers<null>();
    vi.spyOn(navigator.clipboard, "write").mockImplementationOnce(async () => {
      await gate.promise;
    });
    const core = fakeCore();
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Copy");
    await until(() => {
      expect(core.asked).toContain("copyDraft");
    });
    const newer = { by: anna, at: core.next(), edited: true };
    core.change(idOf(1), { copied: newer });
    await act(async () => {
      gate.resolve(null);
      await gate.promise;
    });
    await until(() => {
      expect(pageText()).toContain("You also copied this in another tab.");
    });
    expect(core.cardOf(idOf(1)).copied).toStrictEqual(newer);
    expect(pageText()).not.toContain(said("jess"));
    expect(buttonsNamed("Done")).toHaveLength(0);

    await press("Copy again");
    await until(() => {
      expect(pageText()).toContain(said("jess"));
    });
    expect(core.cardOf(idOf(1)).copied).toMatchObject({ edited: false });
  });

  it("says not to use a copy of a reply that was written again meanwhile, and shows the new one", async () => {
    const core = fakeCore();
    core.teammates.confirmCopy = async () => {
      const { revision } = core.cardOf(idOf(1));
      core.change(idOf(1), { body: "Good day Jess", revision: revision + 2 });
      await Promise.resolve();
      throw teammateErrors.create("teammate.conflict");
    };
    await open(core, at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    await press("Copy");
    await until(() => {
      expect(field()?.value).toBe("Good day Jess");
    });

    expect(pageText()).toContain(
      "This reply changed while you copied it. Don’t use what you copied."
    );
    expect(pageText()).not.toContain("Copied for");
    expect(pageText()).not.toContain("Copy it again in a moment.");
  });

  it.each([
    ["From: Nora <nora@client.example>\n\nCan you help me?", true],
    ["From:\nNora <nora@client.example>\n\nCan you help me?", false],
    ["Subject: Help\nFrom: Nora <nora@client.example>\n\nCan you help?", false],
  ])(
    "asks who gets the reply once the message is another's than the address the person wrote: %j",
    async (message, isRead) => {
      const core = fakeCore();
      await open(core, `?item=${teammateId}`);
      await paste("Can I move my account?");
      await sendTo("chris@client.example");
      await paste(message);
      expect(toField()?.value).toBe("chris@client.example");
      await ask();

      expect(pageText()).toContain("Who gets the reply?");
      expect(core.assigned).toHaveLength(0);
      const other = isRead ? "nora@client.example" : "Someone else";
      await press(other);
      expect(toField()?.value).toBe(isRead ? other : "");
      expect(buttonsNamed("chris@client.example")).toHaveLength(0);
    }
  );

  it("asks nothing where the message can be from the address the person wrote", async () => {
    const core = fakeCore();
    await open(core, `?item=${teammateId}`);
    await paste("Can I move my account?");
    await sendTo("chris@client.example");
    await paste("From:\nChris <chris@client.example>\n\nCan you help me?");
    expect(pageText()).not.toContain("Who gets the reply?");
    await ask();
    await until(() => {
      expect(core.assigned).toMatchObject([{ to: "chris@client.example" }]);
    });
  });

  it("leaves files out while the request goes to another address than they were added for", async () => {
    const core = fakeCore();
    await open(core, `?item=${teammateId}`);
    await paste("Can I get a quote?");
    await addFiles("prices.csv", "terms.txt");
    // Half an address is nobody's yet.
    await sendTo("rosa@client.co");
    await sendTo("rosa@client.com");
    expect(along()).toStrictEqual(["Remove prices.csv", "Remove terms.txt"]);

    // Another in its place at once, and back.
    await sendTo("louise@client.example");
    expect(along()).toStrictEqual([]);
    await sendTo("rosa@client.com");
    expect(along()).toStrictEqual(["Remove prices.csv", "Remove terms.txt"]);
  });

  it("leaves files out where someone else is to get the reply, until the person adds them again", async () => {
    const core = fakeCore();
    await open(core, `?item=${teammateId}`);
    await paste("Can I get a quote?");
    await sendTo("rosa@client.example");
    await addFiles("prices.csv", "terms.txt");
    await paste("From:\nNora <nora@client.example>\n\nAnd for me?");
    await press("Someone else");
    expect(toField()?.value).toBe("");
    expect(pageText()).not.toContain("Who gets the reply?");

    // It is read from the next message.
    await paste("From: Louise <louise@client.example>\n\nAnd for me?");
    expect(along()).toStrictEqual([]);
    await press("Add prices.csv again");
    expect(along()).toStrictEqual(["Remove prices.csv"]);
    await ask();
    await until(() => {
      expect(core.assigned).toMatchObject([
        { to: "louise@client.example", files: [{ name: "prices.csv" }] },
      ]);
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

  it("reads for a page only what that page shows", async () => {
    const core = fakeCore();
    const { go } = await open(core, "?view=directory");
    await until(() => {
      expect(pageText()).toContain("Finn");
    });
    expect(core.asked.toSorted()).toStrictEqual([
      "capabilities",
      "list",
      "list",
    ]);

    core.asked.length = 0;
    await go(at1);
    await until(() => {
      expect(field()?.value).toBe("Hello Jess");
    });
    expect(core.asked).not.toContain("requests");
  });

  it("shows the rest of a page where one of its lists can't be read", async () => {
    const core = fakeCore();
    core.failing.add("requests");
    await open(core, "");
    await until(() => {
      expect(pageText()).toContain("Finn");
    });
    expect(pageText()).toContain("This couldn’t be read just now.");

    core.failing.delete("requests");
    await press("Try again");
    await until(() => {
      expect(pageText()).not.toContain("This couldn’t be read just now.");
    });
  });
});
