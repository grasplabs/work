// @vitest-environment happy-dom
import type {
  BrainCorrection,
  BrainEntityListed,
  BrainEntityRef,
  BrainMemoryPageNext,
  BrainMemoryShown,
  BrainRemembering,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import { act } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  backButton,
  buttons,
  cardOf,
  closePage,
  field,
  goBack,
  held,
  pushChats,
  link,
  lineOf,
  memoryOf,
  press,
  sendIn,
  sentence,
  settle,
  sharedEntity,
  showPage,
  submit,
  typeInto,
  panelButtons,
  panelTitle,
} from "./memories-page-harness.tsx";
import { MemoriesPage } from "./memories-page.tsx";

// The Brain's Memories page, against core's `brainMemories` as the page
// reaches it over RPC, faked: a shelf of cards, the person themselves
// first, a page at a time, searched; and a card's document: its memories
// as sentences, a footnote under each, a fact sources disagree on settled
// there by whoever settles it, To check listing what waits on the person
// and settling it one after another, a correction made in place, a memory
// of their own forgotten and saved again, one added, and the history;
// and a refusal said.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const acme = sharedEntity("e-acme", "Acme");
const later = sharedEntity("e-later", null);
const globex: BrainEntityListed = {
  entity: { store: "own", id: "e-globex" },
  kind: "customer",
  name: "Globex",
  unreadable: false,
  borrowed: false,
};
/** The person themselves, in their own store: no name of its own. */
const me: BrainEntityListed = {
  entity: { store: "own", id: "e-me" },
  kind: "person",
  name: null,
  unreadable: false,
  borrowed: false,
};
/** One a correction made, whose shared entity they may no longer read. */
const lost: BrainEntityListed = {
  entity: { store: "own", id: "e-lost" },
  kind: "customer",
  name: null,
  unreadable: true,
  borrowed: true,
};

/** Acme's sides of its status, which nobody settled. */
const sides = (): BrainMemoryShown[] => [
  memoryOf("m-renewing", "Acme", "Renewing", {
    about: "e-acme",
    contested: true,
  }),
  memoryOf("m-churned", "Acme", "Churned", {
    about: "e-acme",
    contested: true,
    source: { source: { producer: "chat", id: "c-1" }, version: 1 },
  }),
];

/**
 * A faked core with the shelf above, Acme's document, the person's own,
 * and calls listed; the first `failing` corrections and adds fail after
 * core took them in.
 */
const faked = (failing = 0) => {
  let failures = failing;
  const calls: string[] = [];
  const corrections: BrainCorrection[] = [];
  const remembered: BrainRemembering[] = [];
  const forgotten: string[] = [];
  const failOnce = () => {
    if (failures > 0) {
      failures -= 1;
      throw new Error("The connection dropped");
    }
  };
  const api = {
    shelf: async (
      search?: string | null,
      next?: BrainMemoryPageNext | null
    ) => {
      calls.push(
        `shelf${search === undefined || search === null ? "" : ` ${search}`}${next ? ` ${next.store}` : ""}`
      );
      await Promise.resolve();
      if (search === "acme") {
        return { entities: [cardOf(acme, { count: 4 })], next: null };
      }
      if (search !== undefined && search !== null) {
        return { entities: [], next: null };
      }
      return next
        ? { entities: [cardOf(later), cardOf(lost)], next: null }
        : {
            entities: [
              cardOf(me, {
                you: true,
                preview: ["Keep answers short"],
              }),
              cardOf(globex, { preview: ["Globex pays monthly"] }),
              cardOf(acme, {
                count: 4,
                preview: ["Acme is Renewing", "Acme is Churned"],
                contested: true,
              }),
            ],
            next: { store: "shared" as const, after: { entity: "e-acme" } },
          };
    },
    memories: async (
      entity: BrainEntityRef,
      next?: BrainStoreCursor | null
    ) => {
      calls.push(`memories ${entity.id}${next ? " next" : ""}`);
      await Promise.resolve();
      if (entity.id === "e-me") {
        return {
          entity: me,
          memories: [
            memoryOf("m-short", "e-me", "", {
              store: "own",
              attribute: null,
              value: null,
              type: "preference",
              statement: "Keep answers short",
              quote: null,
              source: null,
              yours: true,
            }),
          ],
          next: null,
        };
      }
      return next
        ? {
            entity: acme,
            memories: [
              memoryOf("m-old", "Acme", "Prospect", {
                about: "e-acme",
                endedAt: "2026-11-01T09:00:00.000Z",
              }),
            ],
            next: null,
          }
        : {
            entity: acme,
            memories: [
              ...sides(),
              // Drawn from what an agent fetched from a connection.
              memoryOf("m-fetched", "Acme", "Expanding", {
                about: "e-acme",
                attribute: "industry",
                statement: "Acme is growing into logistics",
                source: {
                  source: { producer: "capture", id: "cap-1" },
                  version: 3,
                },
              }),
              // A relation: it names another entity, so it isn't corrected.
              memoryOf("m-contact", "Acme", "", {
                about: "e-acme",
                attribute: "contact",
                object: { id: "e-ben", name: "Ben" },
                value: null,
                statement: "Ben is Acme's contact",
              }),
            ],
            next: { memory: "m-contact" },
          };
    },
    correct: async (correction: BrainCorrection) => {
      calls.push(`correct ${correction.wrong.memory}`);
      corrections.push(correction);
      await Promise.resolve();
      failOnce();
      return { memory: "m-new", entity: "e-own-acme" };
    },
    confirm: async ({ store, memory }: { store: string; memory: string }) => {
      calls.push(`confirm ${store} ${memory}`);
      return await Promise.resolve("done" as const);
    },
    forget: async (memory: string) => {
      calls.push(`forget ${memory}`);
      forgotten.push(memory);
      return await Promise.resolve("done" as const);
    },
    remember: async (remembering: BrainRemembering) => {
      calls.push(`remember ${remembering.about.id}`);
      remembered.push(remembering);
      await Promise.resolve();
      failOnce();
      return {
        memory: "m-added",
        entity: remembering.about.store === "own" ? "e-me" : "e-own-acme",
      };
    },
  };
  return { api, calls, corrections, remembered, forgotten };
};

/** The text of the page's main part: what a person reads. */
const pageText = (): string => document.body.textContent;

/** Opens the footnote of the memory saying `statement`. */
const openLine = async (statement: string): Promise<void> => {
  await press(sentence(statement));
};

/** The button `label` in the footnote of the memory saying `statement`. */
const actionIn = (
  statement: string,
  label: string
): HTMLButtonElement | undefined =>
  [...(lineOf(statement)?.querySelectorAll("button") ?? [])].find(
    (each) => each.textContent === label
  );

const uuid = /^[\da-f-]{36}$/u;

/** What `element` says to a screen reader: its text, less what is hidden from one. */
const spoken = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent;
};

/** The cards on the shelf, as a screen reader reads them: each from its name's link. */
const cards = (): string[] =>
  [...document.querySelectorAll("h2 > a")].map((each) =>
    spoken(each.closest("li") ?? each)
  );

/** The shelf's kinds, as their tabs read. */
const tabs = (): string[] =>
  [...document.querySelectorAll('[role="tab"]')].map(
    (each) => each.textContent
  );

/** Whether the footnote of the memory saying `statement` is open. */
const expanded = (statement: string): string | null | undefined =>
  sentence(statement)?.getAttribute("aria-expanded");

/** The correction box. */
const box = () => field("What is right");

/** A read core refuses, with a code as core does. */
const refused = async (): Promise<never> => {
  await Promise.resolve();
  throw Object.assign(new Error("Core's own words"), {
    code: "auth.unauthenticated",
  });
};

/** The line of facts under the open memory's name. */
const headLine = () => panelTitle()?.nextElementSibling?.textContent;

/** A fact of the person's own store about `about`, two sides of it. */
const ownFact = (about: BrainEntityListed, id: string) => ({
  about,
  attribute: "status" as const,
  sides: [
    memoryOf(`${id}-1`, "", "One", {
      store: "own",
      about: about.entity.id,
      contested: true,
    }),
    memoryOf(`${id}-2`, "", "Two", {
      store: "own",
      about: about.entity.id,
      contested: true,
    }),
  ],
  more: false,
});

/** To check's lines, as they read. */
const checkLines = (): string[] =>
  [...document.querySelectorAll("[data-check]")].map(
    (each) => each.textContent
  );

/** To check's line about `name`. */
const checkLine = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll<HTMLButtonElement>("[data-check]")].find(
    (each) => each.textContent.includes(`about ${name}?`)
  );

/** The line of To check open now. */
const openCheck = () =>
  document.querySelector('[data-check][aria-expanded="true"]')?.textContent;

/** How many ways to download Acme's document are offered. */
const download = () =>
  document.querySelectorAll('button[aria-label="Download Acme"]').length;

const beginOpeningChat = async () => {
  const { api } = faked();
  const chat = held<string>();
  await showPage({
    ...api,
    repeatedRequest: async () =>
      await Promise.resolve({
        key: "evidence",
        opening: "Summarize weekly orders",
        chats: 2,
      }),
    exploreRequest: async () => await chat.promise,
  });
  await press(buttons("Open chat")[0]);
  return chat;
};

describe(MemoriesPage, () => {
  afterEach(() => {
    closePage();
  });

  it("opens only the private chat core selects", async () => {
    await showPage({
      repeatedRequest: async () =>
        await Promise.resolve({
          key: "evidence",
          opening: "Summarize weekly orders",
          chats: 2,
        }),
      exploreRequest: async (key: string) =>
        await Promise.resolve(key === "evidence" ? "private-chat" : null),
    });
    await press(buttons("Open chat")[0]);
    expect(document.body.textContent).toContain("/chats/private-chat");
  });

  it("drops the request and ignores outstanding reads when chats disappear elsewhere or the list reconnects", async () => {
    const request = {
      key: "evidence",
      opening: "Summarize weekly orders",
      chats: 2,
    };
    const chat = held<string>();
    const stale = held<typeof request>();
    const current = held<typeof request>();
    const reads = [Promise.resolve(request), stale.promise, current.promise];
    await showPage({
      repeatedRequest: async () => await reads.shift(),
      exploreRequest: async () => await chat.promise,
    });
    expect(pageText()).toContain(request.opening);
    await press(buttons("Open chat")[0]);
    await pushChats(["first", "second"]);
    expect(pageText()).not.toContain(request.opening);
    await pushChats();
    act(() => {
      chat.release("deleted-chat");
      stale.release(request);
    });
    await settle();
    expect(pageText()).not.toContain(request.opening);
    act(() => {
      current.release({
        ...request,
        key: "next",
        opening: "Compare this month’s orders",
      });
    });
    await settle();
    expect(pageText()).toContain("Compare this month’s orders");
  });

  it.each(["Customers", "Only you"])(
    "stays on %s when a previous request to open a chat returns",
    async (shelf) => {
      const chat = await beginOpeningChat();
      await press(buttons(shelf)[0]);
      const selectedCards = cards();
      expect(selectedCards).toHaveLength(2);
      act(() => {
        chat.release("private-chat");
      });
      await settle();
      expect(cards()).toStrictEqual(selectedCards);
    }
  );

  it("keeps an unfinished correction when a previous request to open a chat returns", async () => {
    const chat = await beginOpeningChat();
    await press(link("Acme"));
    await openLine("Acme is Churned");
    await press(actionIn("Acme is Churned", "Correct"));
    await typeInto(box(), "Paused for now");
    act(() => {
      chat.release("private-chat");
    });
    await settle();
    expect(box()?.value).toBe("Paused for now");
  });

  it("shows a private request as plain text and checks its key before exploring or dismissing", async () => {
    const calls: string[] = [];
    let shown = true;
    const opening = "Summarize <strong>weekly orders</strong>";
    await showPage({
      repeatedRequest: async () =>
        await Promise.resolve(
          shown ? { key: "evidence", opening, chats: 3 } : null
        ),
      exploreRequest: async (key: string) => {
        calls.push(`explore ${key}`);
        return await Promise.resolve(null);
      },
      dismissRequest: async (key: string) => {
        calls.push(`dismiss ${key}`);
        shown = false;
        await Promise.resolve();
      },
    });
    expect(document.body.textContent).toContain(
      "You made this request in 3 private chats"
    );
    expect(document.body.textContent).toContain(opening);
    await press(buttons("Open chat")[0]);
    expect(document.body.textContent).toContain(
      "This suggestion is no longer available."
    );
    await press(buttons("Dismiss")[0]);
    expect(calls).toStrictEqual(["explore evidence", "dismiss evidence"]);
    expect(document.body.textContent).not.toContain(opening);
  });

  it("shows a card for each thing the person may read, themselves first, with its kind, count and what it holds, a page at a time", async () => {
    const { api, calls } = faked();
    await showPage(api);
    const first = cards();
    await press(buttons("Show more")[0]);

    expect({
      first,
      more: cards().slice(3),
      acmeHref: link("Acme")?.getAttribute("href"),
      calls,
    }).toStrictEqual({
      first: [
        "YouKeep answers shortOnly you1 memory",
        "GlobexGlobex pays monthlyOnly you1 memory",
        "AcmeSources disagree on something hereAcme is Renewing Acme is ChurnedCustomer4 memories",
      ],
      more: [
        "Without a nameCustomer1 memory",
        "Something you corrected, which you can no longer readOnly you1 memory",
      ],
      acmeHref: "/brain/memories?store=shared&entity=e-acme",
      calls: ["shelf", "shelf shared"],
    });
  });

  it("searches the shelf for what is typed, at once on Enter, and says when nothing matches", async () => {
    const { api, calls } = faked();
    await showPage(api);
    await sendIn("Search memories", "  acme ");
    const found = cards();
    await sendIn("Search memories", "zzz");

    expect({
      found,
      nothing: pageText().includes("Nothing matches zzz"),
      calls: calls.filter((call) => call.startsWith("shelf")),
    }).toStrictEqual({
      found: ["AcmeCustomer4 memories"],
      nothing: true,
      calls: ["shelf", "shelf acme", "shelf zzz"],
    });
  });

  it("includes custom kinds alongside products and terms", async () => {
    const vessel = sharedEntity("e-ship", "Aurora", { kind: "vessel" });
    await showPage({
      shelf: async () =>
        await Promise.resolve({
          entities: [cardOf(acme), cardOf(vessel)],
          next: null,
        }),
    });
    expect(cards()).toHaveLength(2);
    await press(buttons("Products & terms")[0]);
    expect(cards()).toStrictEqual([expect.stringContaining("Aurora")]);
  });

  it("sorts the shelf by kind, offering only the kinds it holds, and shows all again once a search leaves one kind", async () => {
    const { api } = faked();
    await showPage(api);
    const offered = tabs();
    await press(buttons("Only you")[0]);
    const own = cards();
    await sendIn("Search memories", "acme");

    expect({ offered, own, found: cards(), after: tabs() }).toStrictEqual({
      offered: ["All", "Only you", "People", "Customers"],
      own: [
        "YouKeep answers shortOnly you1 memory",
        "GlobexGlobex pays monthlyOnly you1 memory",
      ],
      found: ["AcmeCustomer4 memories"],
      after: ["All"],
    });
  });

  it("keeps the shelf calm: no list of disagreements over the cards, only the card's own quiet mark", async () => {
    const { api, calls } = faked();
    await showPage(api);

    expect({
      list: pageText().includes("Which is right"),
      mark: pageText().includes("Sources disagree on something here"),
      calls,
    }).toStrictEqual({
      list: false,
      mark: true,
      calls: ["shelf"],
    });
  });

  it("settles a disagreement in the open memory, for whoever settles it, with Home's card and its call, its sides among the rest", async () => {
    const { api, calls } = faked();
    const acmeAt = "/brain/memories?store=shared&entity=e-acme";
    // A member who wrote neither side: told of it, not asked.
    await showPage(api, { at: acmeAt });
    const member = { meta: headLine(), keep: buttons("Keep this one").length };
    closePage();
    // An admin settles what the company's sources disagree on.
    await showPage(api, { at: acmeAt, decides: true });
    const admin = { meta: headLine(), keep: buttons("Keep this one").length };
    await openLine("Acme is Churned");
    const noted = lineOf("Acme is Churned")?.textContent.includes(
      "Sources disagree on this"
    );
    const quiet = lineOf(
      "Acme is growing into logistics"
    )?.textContent.includes("Sources disagree");
    const before = calls.length;
    await press(buttons("Keep this one")[1]);

    expect({
      member,
      admin,
      noted,
      quiet,
      // Kept, and the memory read again.
      after: calls.slice(before),
      // Said under the panel's title, which takes focus from the card.
      focus: document.activeElement?.textContent,
    }).toStrictEqual({
      member: { meta: "Customer4 memories1 disagreement", keep: 0 },
      admin: { meta: "Customer4 memories1 disagreement", keep: 2 },
      noted: true,
      quiet: false,
      after: [
        "confirm shared m-churned",
        "memories e-acme",
        "shelf",
        "memories e-acme next",
      ],
      focus: "Kept: Acme is Churned",
    });
  });

  it("says when a side was settled or changed elsewhere, in the open memory and under To check, and keeps nothing", async () => {
    const { api, calls } = faked();
    const elsewhere = {
      ...api,
      contested: async () =>
        await Promise.resolve({
          facts: [
            {
              about: acme,
              attribute: "status" as const,
              sides: sides(),
              more: false,
            },
          ],
          next: null,
        }),
      confirm: async ({ memory }: { store: string; memory: string }) => {
        calls.push(`confirm ${memory}`);
        return await Promise.resolve("nothing" as const);
      },
    };
    await showPage(elsewhere, {
      at: "/brain/memories?store=shared&entity=e-acme",
      decides: true,
    });
    await press(buttons("Keep this one")[0]);
    const panel = document.activeElement?.textContent;
    closePage();
    await showPage(elsewhere, {
      at: "/brain/memories?view=check",
      decides: true,
    });
    await press(checkLine("Acme"));
    await press(buttons("Keep this one")[0]);

    expect({
      panel,
      check: {
        said: pageText().includes("This was settled or changed elsewhere."),
        // Said once, by To check's line, not again by the card.
        alerts: document.querySelectorAll('[role="alert"]').length,
        toMemories: pageText().includes("Look at it again in Memories"),
        lines: checkLines(),
        focus: document.activeElement?.textContent,
      },
      kept: calls.filter((call) => call.startsWith("confirm")),
    }).toStrictEqual({
      panel: "This was settled or changed elsewhere.",
      check: {
        said: true,
        alerts: 0,
        toMemories: false,
        lines: ["Which is right about Acme?Status"],
        focus: "Memories",
      },
      kept: ["confirm m-renewing", "confirm m-renewing"],
    });
  });

  it("says when what waits to be checked didn't load, and reads it again on Try again", async () => {
    const { api } = faked();
    let failing = true;
    await showPage(
      {
        ...api,
        contested: async () => {
          await Promise.resolve();
          if (failing) {
            throw new Error("Not now");
          }
          return {
            facts: [
              {
                about: acme,
                attribute: "status" as const,
                sides: sides(),
                more: false,
              },
            ],
            next: null,
          };
        },
      },
      { at: "/brain/memories?view=check", decides: true }
    );
    const failed = {
      said: pageText().includes("What sources disagree on didn't load"),
      lines: checkLines(),
    };
    failing = false;
    await press(buttons("Try again")[0]);

    expect({ failed, lines: checkLines() }).toStrictEqual({
      failed: { said: true, lines: [] },
      lines: ["Which is right about Acme?Status"],
    });
  });

  it("asks about the person themselves, and one they can no longer read, in sentences of their own", async () => {
    const { api } = faked();
    await showPage(
      {
        ...api,
        contested: async () =>
          await Promise.resolve({
            facts: [ownFact(me, "m-me"), ownFact(lost, "m-lost")],
            next: null,
          }),
      },
      { at: "/brain/memories?view=check" }
    );

    expect(checkLines()).toStrictEqual([
      "Which is right about you?Status",
      "Which is right about something you corrected, which you can no longer read?Status",
    ]);
  });

  it("keeps the pill and the open memory in the address: read again on reload, closed and opened again with Back", async () => {
    const { api } = faked();
    await showPage(
      {
        ...api,
        contested: async () =>
          await Promise.resolve({
            facts: [
              {
                about: acme,
                attribute: "status" as const,
                sides: sides(),
                more: false,
              },
            ],
            next: null,
          }),
      },
      {
        at: "/brain/memories?view=check&store=shared&entity=e-acme",
        decides: true,
      }
    );
    const reloaded = {
      pill: document.querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent,
      open: panelTitle()?.textContent,
    };
    await press(backButton());
    const closed = {
      pill: document.querySelector('[role="tab"][aria-selected="true"]')
        ?.textContent,
      open: panelTitle()?.textContent,
    };
    await goBack();

    expect({
      reloaded,
      closed,
      back: panelTitle()?.textContent,
    }).toStrictEqual({
      reloaded: { pill: "To check1", open: "Acme" },
      closed: { pill: "To check1", open: undefined },
      back: "Acme",
    });
  });

  it("opens an entity the address names that isn't there as nothing to read", async () => {
    const { api } = faked();
    await showPage(
      {
        ...api,
        memories: async () =>
          await Promise.resolve({ entity: null, memories: [], next: null }),
      },
      { at: "/brain/memories?store=shared&entity=e-gone" }
    );

    expect({
      title: panelTitle()?.textContent,
      said: pageText().includes(
        "You can't read anything the Brain remembers about this."
      ),
      keep: buttons("Keep this one").length,
    }).toStrictEqual({ title: "Nothing you can read", said: true, keep: 0 });
  });

  it("lists what waits to be checked under To check, one line each, with its count, and settles them one after another in place", async () => {
    const { api, calls } = faked();
    let waiting = [
      {
        about: acme,
        attribute: "status" as const,
        sides: sides(),
        more: false,
      },
      {
        about: globex,
        attribute: "status" as const,
        sides: [
          memoryOf("m-monthly", "Globex", "Monthly", {
            store: "own",
            about: "e-globex",
            contested: true,
          }),
          memoryOf("m-yearly", "Globex", "Yearly", {
            store: "own",
            about: "e-globex",
            contested: true,
          }),
        ],
        more: false,
      },
    ];
    await showPage(
      {
        ...api,
        contested: async () =>
          await Promise.resolve({ facts: waiting, next: null }),
        confirm: async ({ memory }: { store: string; memory: string }) => {
          calls.push(`confirm ${memory}`);
          waiting = waiting.filter(({ sides: each }) =>
            each.every(({ id }) => id !== memory)
          );
          return await Promise.resolve("done" as const);
        },
      },
      { at: "/brain/memories?view=check", decides: true }
    );
    const pill = tabs().at(-1);
    const lines = checkLines();
    await press(checkLine("Acme"));
    const opened = { open: openCheck(), keep: buttons("Keep this one").length };
    await press(buttons("Keep this one")[0]);
    // The next opens under its line, focus on it, the settled one gone.
    const next = {
      lines: checkLines(),
      open: openCheck(),
      focus: document.activeElement?.textContent,
    };
    const said = pageText().includes("Kept: Acme is Renewing");
    const count = tabs().at(-1);
    await press(buttons("Keep this one")[0]);

    expect({
      pill,
      lines,
      opened,
      next,
      said,
      count,
      // The last kept, focus goes to the page's heading; the line says
      // what was kept and that nothing is left, the pill no count.
      last: {
        lines: checkLines(),
        focus: document.activeElement?.textContent,
        said: document.querySelector("output[aria-live]")?.textContent,
        pill: tabs().at(-1),
      },
      kept: calls.filter((call) => call.startsWith("confirm")),
    }).toStrictEqual({
      pill: "To check2",
      lines: [
        "Which is right about Acme?Status",
        "Which is right about Globex?Status",
      ],
      opened: { open: "Which is right about Acme?Status", keep: 2 },
      next: {
        lines: ["Which is right about Globex?Status"],
        open: "Which is right about Globex?Status",
        focus: "Which is right about Globex?Status",
      },
      said: true,
      count: "To check1",
      last: {
        lines: [],
        focus: "Memories",
        said: "Nothing is left to check. Kept: Globex is Monthly",
        pill: "To check",
      },
      kept: ["confirm m-renewing", "confirm m-monthly"],
    });
  });

  it("offers To check only while something waits on the person, and says so calmly when nothing does", async () => {
    const { api } = faked();
    await showPage(api);
    const offered = tabs();
    closePage();
    await showPage(api, { at: "/brain/memories?view=check" });

    expect({
      offered,
      chosen: tabs(),
      said: pageText().includes(
        "Nothing to check. Sources agree on everything that is yours to settle."
      ),
    }).toStrictEqual({
      offered: ["All", "Only you", "People", "Customers"],
      chosen: ["All", "Only you", "People", "Customers", "To check"],
      said: true,
    });
  });

  it("opens a card's document: its name, kind and count, its memories as sentences, one footnote open at a time, and its history", async () => {
    const { api, calls } = faked();
    await showPage(api);
    await press(link("Acme"));
    const heading = panelTitle()?.textContent;
    const meta = panelTitle()?.nextElementSibling?.textContent;
    await openLine("Acme is growing into logistics");
    const fetched = lineOf("Acme is growing into logistics")?.textContent ?? "";
    await openLine("Ben is Acme's contact");

    expect({
      heading,
      meta,
      fetched: [
        "“Expanding”",
        "Fetched from a connection, version 3",
        "Industry: Expanding",
        "Learned",
      ].map((text) => fetched.includes(text)),
      open: [
        expanded("Acme is growing into logistics"),
        expanded("Ben is Acme's contact"),
      ],
      // Every page read on its own: the history of the second one too.
      more: panelButtons("Show more").length,
      history: (
        [...document.querySelectorAll("section")].find(
          (each) =>
            each.querySelector("h3")?.textContent.startsWith("History") === true
        )?.textContent ?? ""
      ).includes("Acme is Prospect"),
      calls: calls.slice(1),
    }).toStrictEqual({
      heading: "Acme",
      meta: "Customer4 memories1 disagreement",
      fetched: [true, true, true, true],
      open: ["false", "true"],
      more: 0,
      history: true,
      calls: ["memories e-acme", "memories e-acme next"],
    });
  });

  it("reads every page of a document before it judges what disagrees or offers it to download, and offers the rest again when a page fails", async () => {
    let failing = true;
    const pages = (next?: BrainStoreCursor | null) => {
      if (!next) {
        return {
          entity: acme,
          memories: [sides()[0]],
          next: { store: "shared" as const, memory: "m-renewing" },
        };
      }
      if (failing) {
        failing = false;
        throw new Error("The Brain could not be reached.");
      }
      return { entity: acme, memories: [sides()[1]], next: null };
    };
    await showPage(
      {
        memories: async (_entity: BrainEntityRef, next?: BrainStoreCursor) => {
          await Promise.resolve();
          return pages(next);
        },
      },
      { at: "/brain/memories?store=shared&entity=e-acme" }
    );
    const partial = {
      meta: headLine(),
      download: download(),
      more: panelButtons("Show more").length,
    };
    await press(panelButtons("Show more")[0]);

    expect({
      partial,
      whole: {
        meta: headLine(),
        download: download(),
        more: panelButtons("Show more").length,
      },
    }).toStrictEqual({
      // One side read: no disagreement claimed, no part offered as the whole.
      partial: { meta: "Customer1+ memory", download: 0, more: 1 },
      whole: {
        meta: "Customer2 memories1 disagreement",
        download: 1,
        more: 0,
      },
    });
  });

  it("names the person themselves as You, opened from the address, theirs alone", async () => {
    const { api } = faked();
    await showPage(api, { at: "/brain/memories?store=own&entity=e-me" });

    expect({
      heading: panelTitle()?.textContent,
      meta: panelTitle()?.nextElementSibling?.textContent,
    }).toStrictEqual({ heading: "You", meta: "Only you1 memory" });
  });

  it("corrects a memory in place: Escape puts it back, Enter saves it under one id a retry keeps, new words get a new one", async () => {
    const { api, corrections, calls } = faked(1);
    await showPage(api, { at: "/brain/memories?store=shared&entity=e-acme" });
    await openLine("Ben is Acme's contact");
    // A relation names another entity: the person's own word can't.
    const onRelation = lineOf("Ben is Acme's contact")?.querySelector(
      '[aria-label^="Correct"]'
    );
    await openLine("Acme is Churned");
    await press(actionIn("Acme is Churned", "Correct"));
    await act(async () => {
      box()?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settle();
    const putBack = box() === null;
    await press(actionIn("Acme is Churned", "Correct"));
    await typeInto(box(), "  Paused for now  ");
    await submit(box());
    const failed = pageText().includes("The connection dropped");
    await submit(box());
    const [first, retry] = corrections;

    expect({
      onRelation: onRelation ?? null,
      putBack,
      failed,
      sameOnRetry: first?.change === retry?.change,
      minted: uuid.test(first?.change ?? ""),
      sent: corrections.map(({ wrong, right }) => ({ wrong, right })),
      closed: box() === null,
      calls: calls.filter((call) => !call.startsWith("shelf")).slice(1),
    }).toStrictEqual({
      onRelation: null,
      putBack: true,
      failed: true,
      sameOnRetry: true,
      minted: true,
      sent: [
        {
          wrong: { store: "shared", entity: "e-acme", memory: "m-churned" },
          right: "Paused for now",
        },
        {
          wrong: { store: "shared", entity: "e-acme", memory: "m-churned" },
          right: "Paused for now",
        },
      ],
      closed: true,
      // Each read of the document goes on to its next page on its own.
      calls: [
        "memories e-acme next",
        "correct m-churned",
        "correct m-churned",
        "memories e-acme",
        "memories e-acme next",
      ],
    });
  });

  it("gives new words a new correction after one failed", async () => {
    const { api, corrections } = faked(1);
    await showPage(api, { at: "/brain/memories?store=shared&entity=e-acme" });
    await openLine("Acme is Churned");
    await press(actionIn("Acme is Churned", "Correct"));
    await sendIn("What is right", "Paused");
    await sendIn("What is right", "Paused for now");

    expect({
      rights: corrections.map(({ right }) => right),
      newOnEdit: corrections[0]?.change !== corrections[1]?.change,
    }).toStrictEqual({ rights: ["Paused", "Paused for now"], newOnEdit: true });
  });

  it("forgets a memory of the person's own, and saves it again as it was on Undo, under one id a retry keeps", async () => {
    const { api, forgotten, remembered } = faked();
    await showPage(api, { at: "/brain/memories?store=own&entity=e-me" });
    await openLine("Keep answers short");
    await press(buttons("Forget")[0]);
    const offered = pageText().includes("Forgotten: Keep answers short");
    await press(buttons("Undo")[0]);

    expect({
      forgotten,
      offered,
      remembered: remembered.map(({ change, ...rest }) => ({
        ...rest,
        change: uuid.test(change),
      })),
      gone: buttons("Undo").length,
    }).toStrictEqual({
      forgotten: ["m-short"],
      offered: true,
      remembered: [
        {
          about: { store: "own", id: "e-me" },
          statement: "Keep answers short",
          type: "preference",
          change: true,
        },
      ],
      gone: 0,
    });
  });

  it("adds something the person knows, theirs alone, under one id a retry keeps, and says where it is kept", async () => {
    const { api, remembered } = faked(1);
    await showPage(api, { at: "/brain/memories?store=shared&entity=e-acme" });
    await sendIn("Add something to remember", " Acme wants invoices by post ");
    const failed = pageText().includes("The connection dropped");
    await submit(field("Add something to remember"));
    const [first, retry] = remembered;

    expect({
      failed,
      sameOnRetry: first?.change === retry?.change,
      sent: remembered.map(({ about, statement }) => ({ about, statement })),
      cleared: field("Add something to remember")?.value,
      kept: link("See your own notes on it")?.getAttribute("href"),
      said: pageText().includes("Saved for you alone."),
    }).toStrictEqual({
      failed: true,
      sameOnRetry: true,
      sent: [
        {
          about: { store: "shared", id: "e-acme" },
          statement: "Acme wants invoices by post",
        },
        {
          about: { store: "shared", id: "e-acme" },
          statement: "Acme wants invoices by post",
        },
      ],
      cleared: "",
      kept: "/brain/memories?store=own&entity=e-own-acme",
      said: true,
    });
  });

  it("says why core refused, in the page's words for its code", async () => {
    await showPage({ shelf: refused, shared: refused });
    expect(pageText()).toContain("Sign in to continue.");
  });
});
