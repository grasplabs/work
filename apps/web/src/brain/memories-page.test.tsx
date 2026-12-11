// @vitest-environment happy-dom
import type {
  BrainContestedFact,
  BrainCorrection,
  BrainEntityListed,
  BrainEntityRef,
  BrainMemoryPageNext,
  BrainMemoryPlace,
  BrainMemoryShown,
  BrainRemembering,
  BrainStoreCursor,
} from "@grasp-os/shared/brain-memories";
import { act } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  buttons,
  cardOf,
  closePage,
  field,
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
} from "./memories-page-harness.tsx";
import { MemoriesPage } from "./memories-page.tsx";

// The Brain's Memories page, against core's `brainMemories` as the page
// reaches it over RPC, faked: a shelf of cards, the person themselves
// first, a page at a time, searched; the disagreements nobody settled;
// and a card's document: its memories as sentences, a footnote under
// each, a fact sources disagree on settled with a click, a correction
// made in place, a memory of their own forgotten and saved again, one
// added, and the history; and a refusal said.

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

/** Acme's sides of its status, confirmed by the person once `confirmed`. */
const sides = (confirmed: boolean): BrainMemoryShown[] => [
  memoryOf("m-renewing", "Acme", "Renewing", {
    about: "e-acme",
    contested: true,
    confirmed: confirmed
      ? { at: "2026-11-11T09:00:00.000Z", byYou: true }
      : null,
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
  let confirmed = false;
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
                contested: !confirmed,
              }),
            ],
            next: { store: "shared" as const, after: { entity: "e-acme" } },
          };
    },
    contested: async () => {
      calls.push("contested");
      const fact: BrainContestedFact = {
        about: acme,
        attribute: "status",
        sides: sides(confirmed),
        more: false,
      };
      return await Promise.resolve({ facts: [fact], next: null });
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
              ...sides(confirmed),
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
    confirm: async ({ store, memory }: BrainMemoryPlace) => {
      calls.push(`confirm ${store} ${memory}`);
      confirmed = true;
      return await Promise.resolve("done" as const);
    },
    correct: async (correction: BrainCorrection) => {
      calls.push(`correct ${correction.wrong.memory}`);
      corrections.push(correction);
      await Promise.resolve();
      failOnce();
      return { memory: "m-new", entity: "e-own-acme" };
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

describe(MemoriesPage, () => {
  afterEach(() => {
    closePage();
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
      calls: ["shelf", "contested", "shelf shared"],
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
      after: [],
    });
  });

  it("whispers the disagreements nobody settled, each a link to its document, and nothing once settled", async () => {
    const { api } = faked();
    await showPage(api);
    const [whisper] = buttons("1 disagreement to settle");
    const factLink = [...document.querySelectorAll("a")].find(
      (each) => each.textContent === "Acme"
    );
    await press(factLink);
    await press(buttons("This one is right")[0]);
    await press(link("Memories"));

    expect({
      whisper: whisper !== undefined,
      fact: factLink?.closest("li")?.textContent,
      // Nothing shared, so no list of it either.
      shared: pageText().includes("What you shared"),
      after: pageText().includes("to settle"),
    }).toStrictEqual({
      whisper: true,
      fact: "AcmeStatus",
      shared: false,
      after: false,
    });
  });

  it("opens a card's document: its name, kind and count, its memories as sentences, one footnote open at a time, and its history", async () => {
    const { api, calls } = faked();
    await showPage(api);
    await press(link("Acme"));
    const heading = document.querySelector("h1")?.textContent;
    const meta = document.querySelector("h1")?.nextElementSibling?.textContent;
    await openLine("Acme is growing into logistics");
    const fetched = lineOf("Acme is growing into logistics")?.textContent ?? "";
    await openLine("Ben is Acme's contact");
    const historyBefore = buttons("History").length;
    await press(buttons("Show more")[0]);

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
      historyBefore,
      history: (
        buttons("History")[0]?.closest("div")?.textContent ?? ""
      ).includes("Acme is Prospect"),
      calls: calls.slice(2),
    }).toStrictEqual({
      heading: "Acme",
      meta: "Customer·4 memories",
      fetched: [true, true, true, true],
      open: ["false", "true"],
      historyBefore: 0,
      history: true,
      calls: ["memories e-acme", "memories e-acme next"],
    });
  });

  it("names the person themselves as You, opened from the address, theirs alone", async () => {
    const { api } = faked();
    await showPage(api, { at: "/brain/memories?store=own&entity=e-me" });

    expect({
      heading: document.querySelector("h1")?.textContent,
      meta: document.querySelector("h1")?.nextElementSibling?.textContent,
    }).toStrictEqual({ heading: "You", meta: "Only you·1 memory" });
  });

  it("asks which side of a disagreement is right, settles it with one click, and then shows who confirmed it", async () => {
    const { api, calls } = faked();
    await showPage(api, { at: "/brain/memories?store=shared&entity=e-acme" });
    const asked = pageText().includes("Sources disagree — which one is right?");
    const label = buttons("This one is right")[0]?.getAttribute("aria-label");
    await press(buttons("This one is right")[0]);
    await openLine("Acme is Renewing");

    expect({
      asked,
      label,
      askedAfter: pageText().includes("which one is right?"),
      confirmedBy:
        lineOf("Acme is Renewing")?.textContent.includes("Confirmed by you"),
      calls: calls.slice(1),
    }).toStrictEqual({
      asked: true,
      label: "Say this one is right: Acme is Renewing",
      askedAfter: false,
      confirmedBy: true,
      calls: ["confirm shared m-renewing", "memories e-acme"],
    });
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
      calls: calls.slice(1),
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
      calls: ["correct m-churned", "correct m-churned", "memories e-acme"],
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
    await showPage({ shelf: refused, contested: refused, shared: refused });
    expect(pageText()).toContain("Sign in to continue.");
  });
});
