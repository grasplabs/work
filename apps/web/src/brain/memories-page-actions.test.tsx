// @vitest-environment happy-dom
import type {
  BrainEntityListed,
  BrainEntityRef,
  BrainMemoryShown,
  BrainRemembering,
} from "@grasp-os/shared/brain-memories";
import { act } from "react";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Held } from "./memories-page-harness.tsx";
import {
  backButton,
  buttons,
  panelButtons,
  panelTitle,
  cardOf,
  closePage,
  field,
  held,
  link,
  lineOf,
  memoryOf,
  press,
  sendIn,
  sentence,
  settle,
  sharedEntity,
  showPage,
} from "./memories-page-harness.tsx";

// What the Memories page does with what its actions answer, against core's
// `brainMemories` faked, answers held back where order matters: a
// correction that finds nothing to correct says so and reads the page
// again; a reply for an entity no longer open, or for a list read again
// since, is dropped; the box is locked while a correction saves; a page
// of no cards that has more still offers them; an Undo or an add that
// finds the page changed says so. A fact of their own is shared exactly
// as the dialog shows it, with the audience they pick; one that changed
// meanwhile says so; what they may not share offers no share; and one
// they shared they can take back.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const acme = sharedEntity("e-acme", "Acme");
const globex = sharedEntity("e-globex", "Globex");

/** A memory about Acme, as core shows it. */
const memory = (
  id: string,
  value: string,
  more: Partial<BrainMemoryShown> = {}
): BrainMemoryShown =>
  memoryOf(id, "Acme", value, { about: "e-acme", ...more });

/** Acme's two sides of its status, which nobody settled. */
const sides = () => [
  memory("m-a", "Renewing", { contested: true }),
  memory("m-b", "Churned", { contested: true }),
];

/** Acme's document: `memories` as core reads them now. */
const acmeRead = (memories: () => BrainMemoryShown[]) => ({
  memories: async () =>
    await Promise.resolve({ entity: acme, memories: memories(), next: null }),
});

/** Where Acme's document is. */
const atAcme = { at: "/brain/memories?store=shared&entity=e-acme" };

/**
 * Presses the `nth` button `label` in a memory's footnote, opening the
 * footnote first as a person does.
 */
const pressInLine = async (label: string, nth = 0): Promise<void> => {
  const button = buttons(label)[nth];
  const opener = button
    ?.closest("li")
    ?.querySelector<HTMLButtonElement>(":scope > div > button");
  if (opener?.getAttribute("aria-expanded") !== "true") {
    await press(opener ?? undefined);
  }
  await press(button);
};

/** Opens the correction of the memory saying `statement`. */
const correcting = async (statement: string): Promise<void> => {
  await press(sentence(statement));
  await press(
    [...(lineOf(statement)?.querySelectorAll("button") ?? [])].find(
      (each) => each.textContent === "Correct"
    )
  );
};

/** Corrects the memory saying `statement`, as a change the person makes. */
const corrects = async (statement: string): Promise<void> => {
  await correcting(statement);
  await sendIn("What is right", "Paused");
};

/** Core takes a correction, after `meanwhile`. */
const correctedAfter =
  (meanwhile: () => void = () => {}) =>
  async () => {
    meanwhile();
    return await Promise.resolve({ memory: "m-new", entity: "e-own" });
  };

const changedText =
  "This memory has changed or is no longer yours to read. Look at it again first.";

describe("the Memories page's actions", () => {
  afterEach(() => {
    closePage();
  });

  it("drops a reply for an entity no longer open", async () => {
    const replies = new Map<string, Held<unknown>>();
    await showPage({
      shelf: async () =>
        await Promise.resolve({
          entities: [cardOf(acme), cardOf(globex)],
          next: null,
        }),
      memories: async ({ id }: BrainEntityRef) => {
        const reply = held<unknown>();
        replies.set(id, reply);
        return await reply.promise;
      },
    });
    await press(link("Acme"));
    await press(backButton());
    await press(link("Globex"));
    await act(async () => {
      replies.get("e-globex")?.release({
        entity: globex,
        memories: [memoryOf("m-g", "Globex", "Paying")],
        next: null,
      });
      replies.get("e-acme")?.release({
        entity: acme,
        memories: [memory("m-x", "Renewing")],
        next: null,
      });
      await Promise.resolve();
    });
    await settle();
    const text = document.body.textContent;
    expect({
      globex: text.includes("Globex is Paying"),
      acme: text.includes("Acme is Renewing"),
    }).toStrictEqual({ globex: true, acme: false });
  });

  it("locks the box while a correction saves, and puts the footnote back once saved", async () => {
    const reply = held<unknown>();
    await showPage(
      {
        ...acmeRead(() => sides()),
        correct: async () => await reply.promise,
      },
      // Beside the page, as at 1440px: Escape there is the box's alone,
      // where in a sheet it would close the sheet.
      { ...atAcme, card: 1188 }
    );
    await correcting("Acme is Renewing");
    await sendIn("What is right", "Paused");
    const locked = field("What is right")?.disabled;
    // Escape while it saves leaves it as it is.
    await act(async () => {
      field("What is right")?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settle();
    const kept = field("What is right") !== null;
    await act(async () => {
      reply.release({ memory: "m-new", entity: "e-own" });
      await Promise.resolve();
    });
    await settle();
    expect({ locked, kept, closed: field("What is right") }).toStrictEqual({
      locked: true,
      kept: true,
      closed: null,
    });
  });

  it("says so, closes and reads the page again when a correction finds nothing to correct", async () => {
    const calls: string[] = [];
    await showPage(
      {
        memories: async () => {
          calls.push("memories");
          return await Promise.resolve({
            entity: acme,
            memories: sides(),
            next: null,
          });
        },
        correct: async () => {
          calls.push("correct");
          return await Promise.resolve(null);
        },
      },
      atAcme
    );
    await correcting("Acme is Renewing");
    await sendIn("What is right", "Paused");
    expect({
      said: document.body.textContent.includes(changedText),
      open: field("What is right") !== null,
      calls,
    }).toStrictEqual({
      said: true,
      open: false,
      calls: ["memories", "correct", "memories"],
    });
  });

  it("names the open entity as the page reads it again", async () => {
    let lost = false;
    const own: BrainEntityListed = {
      entity: { store: "own", id: "e-own" },
      kind: "customer",
      name: "Acme",
      unreadable: false,
      borrowed: false,
    };
    await showPage(
      {
        memories: async () =>
          await Promise.resolve({
            entity: lost ? { ...own, name: null, unreadable: true } : own,
            memories: [
              memoryOf("m-mine", "e-own", "Churned", {
                store: "own",
                statement: "Churned",
                source: null,
                yours: true,
              }),
            ],
            next: null,
          }),
        // Meanwhile, the shared entity it stands for went out of reach.
        correct: correctedAfter(() => {
          lost = true;
        }),
      },
      { at: "/brain/memories?store=own&entity=e-own" }
    );
    const before = panelTitle()?.textContent;
    await corrects("Churned");
    expect({
      before,
      after: panelTitle()?.textContent,
    }).toStrictEqual({
      before: "Acme",
      after: "Something you corrected, which you can no longer read",
    });
  });

  it("names a shared entity no longer readable while open as one there is nothing to read of", async () => {
    let lost = false;
    await showPage(
      {
        memories: async () =>
          await Promise.resolve(
            lost
              ? { entity: null, memories: [], next: null }
              : { entity: acme, memories: sides(), next: null }
          ),
        correct: correctedAfter(() => {
          lost = true;
        }),
      },
      atAcme
    );
    const before = panelTitle()?.textContent;
    await corrects("Acme is Renewing");
    expect({
      before,
      after: panelTitle()?.textContent,
      // Nothing to add to either.
      adds: field("Add something to remember"),
    }).toStrictEqual({
      before: "Acme",
      after: "Nothing you can read",
      adds: null,
    });
  });

  it("names an entity whose every memory was forgotten while open as forgotten, its history still shown", async () => {
    let forgotten = false;
    await showPage(
      {
        memories: async () =>
          await Promise.resolve({
            entity: forgotten ? null : acme,
            memories: forgotten
              ? [
                  memory("m-x", "Renewing", {
                    endedAt: "2026-11-12T09:00:00.000Z",
                  }),
                ]
              : sides(),
            next: null,
          }),
        correct: correctedAfter(() => {
          forgotten = true;
        }),
      },
      atAcme
    );
    await corrects("Acme is Renewing");
    expect({
      heading: panelTitle()?.textContent,
      history: sentence("Acme is Renewing")?.textContent.includes(
        "No longer held since"
      ),
    }).toStrictEqual({
      heading: "Forgotten, kept as history",
      history: true,
    });
  });

  it("offers more of a shelf page that holds no card but has more after it", async () => {
    await showPage({
      shelf: async () =>
        await Promise.resolve({ entities: [], next: { store: "shared" } }),
    });
    expect({
      nothing: document.body.textContent.includes("Nothing remembered yet"),
      more: buttons("Show more").length,
    }).toStrictEqual({ nothing: false, more: 1 });
  });

  it("sends one call for two clicks in one tick", async () => {
    let mores = 0;
    let forgets = 0;
    await showPage(
      {
        memories: async (_entity: BrainEntityRef, next?: unknown) => {
          if (next !== undefined && next !== null) {
            mores += 1;
            return await Promise.resolve({
              entity: acme,
              memories: [],
              next: null,
            });
          }
          return await Promise.resolve({
            entity: { ...acme, entity: { store: "own", id: "e-own" } },
            memories: [
              memoryOf("m-mine", "e-own", "Paying", {
                store: "own",
                source: null,
                yours: true,
              }),
            ],
            next: { memory: "m-mine" },
          });
        },
        forget: async () => {
          forgets += 1;
          return await Promise.resolve("done");
        },
      },
      { at: "/brain/memories?store=own&entity=e-own" }
    );
    await press(sentence("e-own is Paying"));
    await act(async () => {
      const [button] = buttons("Forget");
      button?.click();
      button?.click();
      await Promise.resolve();
    });
    await settle();
    // Its rest read once for each read of it: as it opened, and after the forget.
    expect({ mores, forgets }).toStrictEqual({ mores: 2, forgets: 1 });
  });

  it("saves a forgotten memory again by the name the page showed, and opens the entity it is on", async () => {
    const sent: BrainRemembering[] = [];
    const asked: string[] = [];
    await showPage(
      {
        memories: async (entity: BrainEntityRef) => {
          asked.push(entity.id);
          return await Promise.resolve({
            entity: { ...acme, entity: { store: "own", id: entity.id } },
            memories: [
              memoryOf("m-mine", entity.id, "Paying", {
                store: "own",
                source: null,
                yours: true,
              }),
            ],
            next: null,
          });
        },
        forget: async () => await Promise.resolve("done"),
        remember: async (remembering: BrainRemembering) => {
          sent.push(remembering);
          return await Promise.resolve({ memory: "m-again", entity: "e-new" });
        },
      },
      { at: "/brain/memories?store=own&entity=e-own" }
    );
    await pressInLine("Forget");
    await press(buttons("Undo")[0]);
    expect({
      shown: sent.map(({ shown }) => shown),
      opened: asked.at(-1),
    }).toStrictEqual({
      shown: [{ kind: "customer", name: "Acme" }],
      opened: "e-new",
    });
  });

  it("saves a forgotten memory about one named by a shared entity again on that one by its id, never about the shared entity nor by its name", async () => {
    const sent: BrainRemembering[] = [];
    let forgotten = false;
    await showPage(
      {
        memories: async () =>
          await Promise.resolve({
            entity: {
              ...acme,
              entity: { store: "own", id: "e-own" },
              borrowed: true,
              standsFor: "e-shared",
            },
            memories: forgotten
              ? []
              : [
                  memoryOf("m-mine", "e-own", "Paying", {
                    store: "own",
                    source: null,
                    yours: true,
                  }),
                ],
            next: null,
          }),
        forget: async () => {
          forgotten = true;
          return await Promise.resolve("done");
        },
        // As core answers: by its id, once its last memory is forgotten too.
        remember: async (remembering: BrainRemembering) => {
          sent.push(remembering);
          return await Promise.resolve({ memory: "m-again", entity: "e-own" });
        },
      },
      { at: "/brain/memories?store=own&entity=e-own" }
    );
    await pressInLine("Forget");
    await press(buttons("Undo")[0]);
    expect({
      // Its name is the shared entity's, never copied into their own; and
      // by the time of the Undo the card may stand for it no more.
      sent: sent.map(({ about, shown }) => ({ about, shown })),
      offered: buttons("Undo").length,
    }).toStrictEqual({
      sent: [{ about: { store: "own", id: "e-own" }, shown: undefined }],
      offered: 0,
    });
  });

  it("says so when a forgotten memory can no longer be saved again, and keeps its words to add again", async () => {
    await showPage(
      {
        memories: async () =>
          await Promise.resolve({
            entity: {
              ...acme,
              entity: { store: "own", id: "e-own" },
              borrowed: true,
              unreadable: true,
              name: null,
            },
            memories: [
              memoryOf("m-mine", "e-own", "Paying", {
                store: "own",
                source: null,
                yours: true,
              }),
            ],
            next: null,
          }),
        forget: async () => await Promise.resolve("done"),
        remember: async () => await Promise.resolve(null),
      },
      { at: "/brain/memories?store=own&entity=e-own" }
    );
    await pressInLine("Forget");
    await press(buttons("Undo")[0]);
    const text = document.body.textContent;
    expect({
      said: text.includes(
        "This can no longer be saved again here. Add it again from what you know."
      ),
      kept: text.includes("Forgotten: e-own is Paying"),
    }).toStrictEqual({ said: true, kept: true });
  });

  it("says so when an add finds the page changed, and keeps what was typed", async () => {
    await showPage(
      {
        ...acmeRead(() => [memory("m-x", "Renewing")]),
        remember: async () => await Promise.resolve(null),
      },
      atAcme
    );
    await sendIn("Add something to remember", "Acme pays late");
    expect({
      said: document.body.textContent.includes(
        "You can no longer add to this. Look at it again first."
      ),
      kept: field("Add something to remember")?.value,
    }).toStrictEqual({ said: true, kept: "Acme pays late" });
  });
});

/** The version a further page's cursor was read at. */
const versionOf = (next: unknown): string => {
  const cursor =
    typeof next === "object" && next !== null && "after" in next
      ? next.after
      : next;
  const version =
    typeof cursor === "object" && cursor !== null && "v" in cursor
      ? cursor.v
      : undefined;
  return typeof version === "string" ? version : "";
};

/**
 * A faked core whose shelf and Acme's document are read anew at each
 * version: every row and every cursor carries the version it was read
 * at, and each has a second page. Each further page asked for records its
 * cursor's version; a correction moves the version on.
 */
const versioned = () => {
  const cursors: string[] = [];
  const state = { version: 1, cursors };
  const api = {
    shelf: async (_search: unknown, next?: unknown) => {
      if (next !== undefined && next !== null) {
        const v = versionOf(next);
        state.cursors.push(v);
        return await Promise.resolve({
          entities: [cardOf(sharedEntity(`e-v${v}-p2`, `Shelf v${v} p2`))],
          next: null,
        });
      }
      return await Promise.resolve({
        entities: [
          cardOf(acme),
          cardOf(
            sharedEntity(`e-v${state.version}`, `Shelf v${state.version} p1`)
          ),
        ],
        next: { store: "shared", after: { v: String(state.version) } },
      });
    },
    memories: async (_entity: BrainEntityRef, next?: unknown) => {
      if (next !== undefined && next !== null) {
        const v = versionOf(next);
        state.cursors.push(v);
        return await Promise.resolve({
          entity: acme,
          memories: [memory(`m-v${v}-p2`, `Memory v${v} p2`)],
          next: null,
        });
      }
      return await Promise.resolve({
        entity: acme,
        memories: [
          ...sides(),
          memory(`m-v${state.version}-p1`, `Memory v${state.version} p1`, {
            attribute: "industry",
          }),
        ],
        next: { v: String(state.version) },
      });
    },
    correct: correctedAfter(() => {
      state.version += 1;
    }),
  };
  return { state, api };
};

/**
 * Each paged list on the page, as a person uses it: load more, change
 * something, come back. `open` and `back` act on the page.
 */
const pagedLists: {
  name: string;
  stale: string;
  fresh: [string, string];
  open?: () => Promise<void>;
  change: () => Promise<void>;
  back: () => Promise<void>;
}[] = [
  {
    name: "the shelf, after a change made in a document",
    stale: "Shelf v1 p2",
    fresh: ["Shelf v2 p1", "Shelf v2 p2"],
    change: async () => {
      await press(link("Acme"));
      await corrects("Acme is Renewing");
    },
    back: async () => {
      await press(backButton());
    },
  },
];

/** A fact of the person's own about Initech, with `more`. */
const ownFact = (
  id: string,
  more: Partial<BrainMemoryShown> = {}
): BrainMemoryShown =>
  memoryOf(id, "e-initech", "Renewing", {
    store: "own",
    statement: "Initech renews in March",
    source: null,
    yours: true,
    ...more,
  });

/** The open dialog's form: what it shows of a share. */
const dialogForm = (): HTMLFormElement | null =>
  document.querySelector('[role="dialog"] form');

/** Opens the select in `within`. */
const openSelect = async (
  within: ParentNode | null | undefined
): Promise<void> => {
  const trigger = within?.querySelector<HTMLElement>('[role="combobox"]');
  if (!trigger) {
    throw new TypeError("No select");
  }
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  await act(async () => {
    await Promise.resolve();
  });
};

/** Presses the open select's option `value`. */
const pressOption = async (value: string): Promise<void> => {
  const option = document.querySelector<HTMLElement>(
    `[role="option"][id$="-option-${value}"]`
  );
  if (!option) {
    throw new TypeError(`No option ${value}`);
  }
  await act(async () => {
    option.click();
    await Promise.resolve();
  });
  await settle();
};

/** Chooses `value` in the select in `within`. */
const choose = async (
  within: ParentNode | null | undefined,
  value: string
): Promise<void> => {
  await openSelect(within);
  await pressOption(value);
};

/**
 * What the select in `within` offers, each option's value and words, as
 * its list shows them once opened; then closed again on the value it holds.
 */
const optionsIn = async (
  within: ParentNode | null | undefined
): Promise<string[][]> => {
  await openSelect(within);
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ].map((each) => [
    each.id.slice(each.id.lastIndexOf("-option-") + "-option-".length),
    each.textContent,
  ]);
  const chosen = within?.querySelector<HTMLInputElement>(
    '[data-slot="select-form-input"]'
  )?.value;
  if (chosen !== undefined && chosen !== "") {
    await pressOption(chosen);
  }
  return options;
};

/** The values the select in `within` offers. */
const valuesIn = async (
  within: ParentNode | null | undefined
): Promise<(string | undefined)[]> => {
  const options = await optionsIn(within);
  return options.map(([value]) => value);
};

/** Picks `value` in the dialog's audience and shares. */
const shareWith = async (value: string): Promise<void> => {
  const form = dialogForm();
  if (!form) {
    throw new TypeError("No share dialog");
  }
  await choose(form, value);
  await act(async () => {
    form.requestSubmit();
    await Promise.resolve();
  });
  await settle();
};

/** How many shares the document of `open` offers for its one fact of the person's own. */
const shareOffers = async (open: BrainEntityListed) => {
  await showPage(
    {
      memories: async () =>
        await Promise.resolve({
          entity: open,
          memories: [ownFact("m-own", { about: open.entity.id })],
          next: null,
        }),
    },
    {
      at: `/brain/memories?store=${open.entity.store}&entity=${open.entity.id}`,
    }
  );
  const offered = buttons("Share…").length;
  closePage();
  return offered;
};

/** The audiences the open share dialog offers, by value, and whether Share can be pressed. */
const dialogState = async () => {
  const share = buttons("Share").find(
    (each) => each.textContent === "Share" && each.type === "submit"
  );
  const shareDisabled = share?.disabled;
  return {
    options: await valuesIn(share?.closest('[role="dialog"]')),
    shareDisabled,
  };
};

describe("the Memories page's paged lists, read again", () => {
  afterEach(() => {
    closePage();
  });

  it("reads the rest of a document again from its fresh read after a change, so no page lands after the wrong one", async () => {
    const { state, api } = versioned();
    await showPage(api, atAcme);
    const stale = document.body.textContent.includes("Acme is Memory v1 p2");
    await corrects("Acme is Renewing");
    await settle();
    const now = document.body.textContent;
    expect({
      stale,
      staleNow: now.includes("Acme is Memory v1 p2"),
      fresh: now.includes("Acme is Memory v2 p2"),
      goesOnFrom: state.cursors.at(-1),
      more: panelButtons("Show more").length,
    }).toStrictEqual({
      stale: true,
      staleNow: false,
      fresh: true,
      goesOnFrom: "2",
      more: 0,
    });
  });

  it.each(pagedLists)(
    "shows only a fresh read of $name, going on from the fresh read",
    async ({ stale, fresh, open, change, back }) => {
      const { state, api } = versioned();
      await showPage(api);
      await open?.();
      await press(buttons("Show more")[0]);
      const loaded = document.body.textContent.includes(stale);
      await change();
      await back();
      const returned = document.body.textContent;
      // More is offered from the fresh read: pressed when it is.
      const offered = buttons("Show more");
      for (const more of offered.slice(0, 1)) {
        // oxlint-disable-next-line no-await-in-loop -- at most one
        await press(more);
      }
      expect({
        loaded,
        offeredOnReturn: offered.length,
        staleOnReturn: returned.includes(stale),
        freshOnReturn: returned.includes(fresh[0]),
        goesOnFrom: state.cursors.at(-1),
        freshMore: document.body.textContent.includes(fresh[1]),
      }).toStrictEqual({
        loaded: true,
        offeredOnReturn: 1,
        staleOnReturn: false,
        freshOnReturn: true,
        goesOnFrom: "2",
        freshMore: true,
      });
    }
  );
});

describe("sharing a memory of the person's own", () => {
  afterEach(() => {
    closePage();
  });

  /** The person's own entity, Initech. */
  const initech: BrainEntityListed = {
    entity: { store: "own", id: "e-initech" },
    kind: "customer",
    name: "Initech",
    unreadable: false,
    borrowed: false,
  };

  /** Shows Initech's document, its memories `memories`, on `api` besides. */
  const initechOpen = async (
    memories: BrainMemoryShown[],
    api: Readonly<Record<string, unknown>> = {},
    teams = [{ id: "t-sales", name: "Sales" }]
  ) => {
    await showPage(
      {
        memories: async () =>
          await Promise.resolve({ entity: initech, memories, next: null }),
        ...api,
      },
      { at: "/brain/memories?store=own&entity=e-initech", teams }
    );
  };

  it("shares a fact of the person's own exactly as the dialog shows it, with the audience they pick, and reads the page again", async () => {
    const sent: Readonly<Record<string, unknown>>[] = [];
    let reads = 0;
    const statement = "Initech renews\u200B in March";
    await initechOpen([ownFact("m-own", { statement })], {
      memories: async () => {
        reads += 1;
        return await Promise.resolve({
          entity: initech,
          memories: [ownFact("m-own", { statement })],
          next: null,
        });
      },
      publish: async (share: Readonly<Record<string, unknown>>) => {
        sent.push(share);
        return await Promise.resolve({ memory: "m-copy", entity: "e-copy" });
      },
    });
    const before = reads;
    await pressInLine("Share…");
    const dialog = dialogForm();
    const dialogText = dialog?.textContent ?? "";
    const options = await optionsIn(dialog);
    await shareWith("everyone");
    const [share] = sent;
    expect({
      shows: [
        "About Initech",
        "Status: Renewing",
        "Initech renews\\u{200B} in March",
      ].map((text) => dialogText.includes(text)),
      raw: dialogText.includes(statement),
      options,
      // Its id is the opening's own: any text.
      share: { ...share, change: typeof share?.change },
      sharedOnce: sent.length,
      closed: dialogForm() === null,
      readAgain: reads > before,
      said: document.body.textContent.includes("Shared."),
    }).toStrictEqual({
      shows: [true, true, true],
      raw: false,
      options: [
        ["t-sales", "Team Sales"],
        ["everyone", "Everyone"],
      ],
      share: {
        memory: { entity: "e-initech", memory: "m-own" },
        shown: {
          about: "Initech",
          attribute: "status",
          type: "fact",
          value: "Renewing",
          statement,
          validFrom: null,
          validUntil: null,
        },
        audience: "company",
        change: "string",
      },
      sharedOnce: 1,
      closed: true,
      readAgain: true,
      said: true,
    });
  });

  it("says so when a share finds the memory changed, and shares again under a new id with another audience after a failure", async () => {
    const changes: string[] = [];
    let tries = 0;
    await initechOpen([ownFact("m-own")], {
      publish: async ({ change }: { change: string }) => {
        changes.push(change);
        tries += 1;
        if (tries === 1) {
          throw Object.assign(new Error("The store failed"), {
            code: "brain.store_failed",
          });
        }
        return await Promise.resolve(null);
      },
    });
    await pressInLine("Share…");
    await shareWith("t-sales");
    const failed = document.body.textContent.includes("The store failed");
    await shareWith("everyone");
    expect({
      failed,
      newId: changes.length === 2 && changes[0] !== changes[1],
      said: document.body.textContent.includes(
        "This memory has changed or is no longer yours to share. Look at it again first."
      ),
      closed: dialogForm() === null,
    }).toStrictEqual({ failed: true, newId: true, said: true, closed: true });
  });

  it("offers no share of what the person may not share, and takes back one they shared", async () => {
    const takenBack: string[] = [];
    await initechOpen(
      [
        ownFact("m-pref", {
          type: "preference",
          statement: "I call on Mondays",
        }),
        ownFact("m-instr", { type: "instruction", statement: "Copy me in" }),
        ownFact("m-ended", { endedAt: "2026-11-12T09:00:00.000Z" }),
        memoryOf("m-team", "e-initech", "Paused", { store: "shared" }),
        memoryOf("m-copy", "e-initech", "Renewing", {
          store: "shared",
          source: null,
          yours: true,
        }),
      ],
      {
        unpublish: async (id: string) => {
          takenBack.push(id);
          return await Promise.resolve("done");
        },
      }
    );
    const offered = buttons("Share…").length;
    await pressInLine("Take back");
    expect({
      offered,
      takeBacks: buttons("Take back").length,
      takenBack,
    }).toStrictEqual({ offered: 0, takeBacks: 1, takenBack: ["m-copy"] });
  });

  it("shows the dates a time-bound fact is true as part of what is shared, and sends them back as shown", async () => {
    const sent: Readonly<Record<string, unknown>>[] = [];
    const until = "2026-11-21T17:00:00.000Z";
    await initechOpen([ownFact("m-leave", { validUntil: until })], {
      publish: async (share: Readonly<Record<string, unknown>>) => {
        sent.push(share);
        return await Promise.resolve({ memory: "m-copy", entity: "e-copy" });
      },
    });
    await pressInLine("Share…");
    const dialogText = dialogForm()?.textContent ?? "";
    await shareWith("everyone");
    expect({
      showsUntil: dialogText.includes("True until"),
      shown: sent[0]?.shown,
    }).toStrictEqual({
      showsUntil: true,
      shown: {
        about: "Initech",
        attribute: "status",
        type: "fact",
        value: "Renewing",
        statement: "Initech renews in March",
        validFrom: null,
        validUntil: until,
      },
    });
  });

  it("offers no share of a memory about a person or about something without a name", async () => {
    expect([
      await shareOffers({ ...initech, kind: "person", name: "Ben Jansen" }),
      await shareOffers({
        ...initech,
        kind: "employee",
        personalIdentifier: true,
      }),
      await shareOffers({ ...initech, name: null }),
      // Named by the shared entity it stands for (a correction made it).
      await shareOffers({ ...initech, borrowed: true }),
      await shareOffers(initech),
    ]).toStrictEqual([0, 0, 0, 0, 1]);
  });

  it("lists what the person shared, saying nothing of one they can no longer read, and takes it back", async () => {
    const takenBack: string[] = [];
    await showPage(
      {
        shared: async () =>
          await Promise.resolve({
            memories: [
              {
                id: "m-left",
                audience: { team: "t-gone" },
                sharedAt: "2026-11-15T09:00:00.000Z",
                memory: null,
              },
              {
                id: "m-sales",
                audience: { team: "t-sales" },
                sharedAt: "2026-11-16T09:00:00.000Z",
                memory: memoryOf("m-sales", "e-copy", "Renewing", {
                  source: null,
                  yours: true,
                }),
              },
            ],
            next: null,
          }),
        unpublish: async (id: string) => {
          takenBack.push(id);
          return await Promise.resolve("done");
        },
      },
      { teams: [{ id: "t-sales", name: "Sales" }] }
    );
    await press(buttons("What you shared")[0]);
    const text = document.body.textContent;
    await press(buttons("Take back")[0]);
    expect({
      lines: [
        "You can no longer read this memory.",
        "Shared with a team you are no longer in.",
        "e-copy is Renewing",
        "Shared with team Sales.",
      ].map((line) => text.includes(line)),
      takenBack,
    }).toStrictEqual({
      lines: [true, true, true, true],
      takenBack: ["m-left"],
    });
  });

  it("offers only the teams core lets the person share with, never a team of two", async () => {
    await initechOpen(
      [ownFact("m-own")],
      {
        shareAudiences: async () =>
          await Promise.resolve({
            company: true,
            teams: [{ id: "t-sales", name: "Sales" }],
          }),
      },
      [
        { id: "t-sales", name: "Sales" },
        { id: "t-pair", name: "Pair" },
      ]
    );
    await pressInLine("Share…");
    const options = await valuesIn(dialogForm());
    expect(options).toStrictEqual(["t-sales", "everyone"]);
  });

  it("offers nobody and keeps Share off, saying why, when it can't read whom the person may share with", async () => {
    let asked = 0;
    await initechOpen([ownFact("m-own")], {
      shareAudiences: async () => {
        await Promise.resolve();
        throw Object.assign(new Error("The connection dropped"), {
          code: "internal.unexpected",
        });
      },
      publish: async () => {
        asked += 1;
        return await Promise.resolve(null);
      },
    });
    await pressInLine("Share…");
    expect({
      ...(await dialogState()),
      // A failure nobody planned for: its title alone, never the error's words.
      said:
        document.body.textContent.includes("This didn't load") &&
        !document.body.textContent.includes("The connection dropped"),
      asked,
    }).toStrictEqual({
      options: [],
      shareDisabled: true,
      said: true,
      asked: 0,
    });
  });

  it("offers no Everyone in a company too small to share with, and says so when there is nobody", async () => {
    await initechOpen([ownFact("m-own")], {
      shareAudiences: async () =>
        await Promise.resolve({ company: false, teams: [] }),
    });
    await pressInLine("Share…");
    expect({
      ...(await dialogState()),
      hint: document.body.textContent.includes(
        "once it has three people or more"
      ),
    }).toStrictEqual({ options: [], shareDisabled: true, hint: true });
  });

  it("shows in the dialog every text a share copies, in every combination the store allows, escaped as it shows them", async () => {
    // What `publishAs` copies of a memory: its entity's name, its
    // attribute, value and statement, and its dates (never its quote).
    // Each text holds a character nobody sees, which the dialog must show
    // as its escape (`shownVisibly`).
    const hidden = "\u200B";
    const statementText = `Initech renews${hidden} in March`;
    const valueText = `Renewing${hidden} soon`;
    const values = [null, valueText, statementText] as const;
    const attributes = [null, "status"] as const;
    const datings = [
      { validFrom: null, validUntil: null },
      {
        validFrom: "2026-11-02T09:00:00.000Z",
        validUntil: "2026-11-30T17:00:00.000Z",
      },
    ] as const;
    const missing: string[] = [];
    for (const attribute of attributes) {
      for (const value of values) {
        for (const dates of datings) {
          const memoryShown = ownFact("m-own", {
            attribute,
            value,
            statement: statementText,
            quote: `what she said${hidden}`,
            ...dates,
          });
          // oxlint-disable-next-line no-await-in-loop -- one dialog at a time
          await initechOpen([memoryShown]);
          // oxlint-disable-next-line no-await-in-loop -- one dialog at a time
          await pressInLine("Share…");
          const dialog = dialogForm()?.textContent ?? "";
          const escaped = (text: string) =>
            text.replaceAll(hidden, "\\u{200B}");
          const copied = [
            ["name", "About Initech"],
            ["statement", escaped(statementText)],
            ...(value === null ? [] : [["value", escaped(value)]]),
            ...(attribute === null ? [] : [["attribute", "Status"]]),
            ...(dates.validFrom === null ? [] : [["start", "True from"]]),
            ...(dates.validUntil === null ? [] : [["end", "True until"]]),
          ];
          for (const [part, text] of copied) {
            if (!dialog.includes(text ?? "")) {
              missing.push(
                `${part} of ${JSON.stringify({ attribute, value, dates })}`
              );
            }
          }
          // Nothing it doesn't copy, and nothing unescaped.
          if (dialog.includes("what she said") || dialog.includes(hidden)) {
            missing.push(
              `more than copied: ${JSON.stringify({ attribute, value })}`
            );
          }
          closePage();
        }
      }
    }
    expect(missing).toStrictEqual([]);
  });

  it("shows every text of a memory on its line and in its footnote, in every combination of attribute, value and statement", async () => {
    const statementText = "Initech renews in March";
    const valueText = "Renewing soon";
    const values = [null, valueText, statementText] as const;
    const attributes = [null, "status"] as const;
    const missing: string[] = [];
    for (const attribute of attributes) {
      for (const value of values) {
        // oxlint-disable-next-line no-await-in-loop -- one page at a time
        await initechOpen([
          ownFact("m-own", { attribute, value, statement: statementText }),
        ]);
        const line = lineOf(statementText)?.textContent ?? "";
        const expected = [
          ["statement", statementText],
          ...(value === null ? [] : [["value", value]]),
          ...(attribute === null ? [] : [["attribute", "Status"]]),
        ];
        for (const [part, text] of expected) {
          if (!line.includes(text ?? "")) {
            missing.push(`${part} of ${JSON.stringify({ attribute, value })}`);
          }
        }
        // Each text once: the statement isn't repeated beside the value.
        if (line.split(statementText).length - 1 !== 1) {
          missing.push(
            `statement not once: ${JSON.stringify({ attribute, value })}`
          );
        }
        closePage();
      }
    }
    expect(missing).toStrictEqual([]);
  });
});
