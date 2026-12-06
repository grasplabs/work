// @vitest-environment happy-dom
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, beforeAll, describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.brain.opportunities.tsx";
import { untilShown } from "../test-dom.ts";

// The admin's Opportunities page, against core's `opportunities` as the
// page reaches it over RPC, faked: each opportunity proposed as a
// workflow, an App or a skill is drafted through what a builder already
// has (Make something's chat, or Skills), and picking one only leads
// there, asking core nothing more.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending call settle. */
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 12; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

/** The routine `id` proposed as `form`, named `name`. */
const proposed = (
  id: number,
  name: string,
  form: Opportunity["form"],
  hoursPerWeek: number
): Opportunity => ({
  routine: `work-${id}`,
  evidence: `drawing-${id}`,
  name,
  team: "team-1",
  steps: ["Read it", "Do it"],
  casesPerWeek: 10,
  hoursPerWeek,
  basis: "described",
  seen: null,
  differs: null,
  form,
  covers: null,
  setup: [],
  personApproves: [],
  dismissed: false,
});

/**
 * Shows the page on a faked core listing `listed` (or what `listed` says
 * at each read), and hiding or showing one again as `onChange` has core
 * keep it; the calls it gets. Until core answers, the page stands as its
 * route's pending view, which shows at once (`defaultPendingMs` 0).
 */
const shown = async (
  listed: Opportunity[] | Promise<Opportunity[]> | (() => Opportunity[]),
  onChange: (routine: string, hide: boolean) => void = () => {
    // Core keeps nothing else here.
  }
) => {
  const calls: string[] = [];
  const opportunities = {
    list: async () => {
      await Promise.resolve();
      calls.push("list");
      return typeof listed === "function" ? listed() : await listed;
    },
    dismiss: async ({ routine }: { routine: string }) => {
      calls.push(`dismiss ${routine}`);
      onChange(routine, true);
      await Promise.resolve();
    },
    restore: async ({ routine }: { routine: string }) => {
      calls.push(`restore ${routine}`);
      onChange(routine, false);
      await Promise.resolve();
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { opportunities: typeof opportunities }) => Promise<T>
    ): Promise<T> => await action({ opportunities }),
  };
  const top = createRootRoute();
  // The shell's part: an admin signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
  });
  const pageAt = {
    id: "/brain/opportunities",
    path: "/brain/opportunities",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({
      initialEntries: ["/brain/opportunities"],
    }),
    context: { core },
    // Its skeleton at once while core hasn't answered, never in between.
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  // The page's load, which ends once core answered and the page shows;
  // until then the page stands as its route's pending view.
  let loaded: Promise<void> = Promise.resolve();
  act(() => {
    loaded = router.load();
  });
  // Core holding its answer back: the skeleton, as it shows. Otherwise
  // the page once read.
  await (listed instanceof Promise
    ? untilShown('[aria-busy="true"]')
    : act(async () => {
        await loaded;
      }));
  await settle();
  return { calls, router, loaded };
};

/** Each card's title, with where its Draft it leads; none when it has none. */
const drafts = (): Record<string, string | null> =>
  Object.fromEntries(
    [...document.querySelectorAll("li")].flatMap((card) => {
      const title = card.querySelector("h2")?.textContent;
      if (title === undefined || title === null) {
        return [];
      }
      const link = [...card.querySelectorAll("a")].find(
        (each) => each.textContent === "Draft it"
      );
      return [[title, link?.getAttribute("href") ?? null]];
    })
  );

/** Whether the page stands busy, and whether it says it has nothing yet. */
const emptyState = () => ({
  busy: document.querySelector('[aria-busy="true"]') !== null,
  empty: document.body.textContent.includes("Nothing to automate yet"),
});

describe("Opportunities", () => {
  // The page's own code, which its route's component brings in a file of
  // its own: fetched before the tests, never in the time one is given.
  beforeAll(async () => {
    await Route.options.component?.preload?.();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("stands busy until core answers, then says there is nothing to automate yet", async () => {
    const { promise, resolve } = Promise.withResolvers<Opportunity[]>();
    const { loaded } = await shown(promise);
    const waiting = emptyState();
    resolve([]);
    await act(async () => {
      await loaded;
    });

    expect({ waiting, answered: emptyState() }).toStrictEqual({
      waiting: { busy: true, empty: false },
      answered: { busy: false, empty: true },
    });
  });

  it("hides one for every admin, then shows it as core lists it read again: open again once its evidence changed", async () => {
    let core = [proposed(1, "closing the month", "workflow", 9)];
    const { calls, router } = await shown(
      () => core,
      (routine, hide) => {
        // Core keeps it hidden, then its evidence changes: open again.
        core = core.map((each) =>
          each.routine === routine ? { ...each, dismissed: !hide } : each
        );
      }
    );
    // The page read again, as the route does after the change.
    const readAgain = Promise.withResolvers<boolean>();
    const stop = router.subscribe("onResolved", () => {
      stop();
      readAgain.resolve(true);
    });
    act(() => {
      [...document.querySelectorAll("button")]
        .find((button) => button.textContent === "Hide for every admin")
        ?.click();
    });
    await act(async () => {
      await readAgain.promise;
    });

    expect({
      calls,
      open: Object.keys(drafts()),
      hiddenSaid: document.body.textContent.includes(
        "is hidden for every admin until its evidence changes"
      ),
    }).toStrictEqual({
      calls: ["list", "dismiss work-1", "list"],
      open: ["Closing the month"],
      hiddenSaid: true,
    });
  });

  it("drafts a workflow or an App in Make something's chat and a skill on Skills, and nothing else", async () => {
    const { calls } = await shown([
      proposed(1, "closing the month", "workflow", 9),
      proposed(2, "tracking tenders", "app", 8),
      proposed(3, "answering how-to questions", "skill", 7),
      proposed(4, "filing receipts", "connection", 6),
      proposed(5, "waiting for a model", null, 5),
    ]);

    expect({ drafts: drafts(), calls }).toStrictEqual({
      drafts: {
        "Closing the month": "/?make=workflow&opportunity=work-1",
        "Tracking tenders": "/?make=app&opportunity=work-2",
        "Answering how-to questions": "/brain/skills?opportunity=work-3",
        "Filing receipts": null,
        "Waiting for a model": null,
      },
      // Read once; picking makes nothing and asks no model.
      calls: ["list"],
    });
  });

  it("says what a range of cases a week runs between: people's own counts, or an older drawing's quiet and busy week", async () => {
    await shown([
      {
        ...proposed(1, "answering tickets", "workflow", 9),
        casesRange: { low: 140, high: 280, between: "people" },
      },
      {
        ...proposed(2, "planning the rota", "workflow", 8),
        casesRange: { low: 20, high: 40, between: "weeks" },
      },
    ]);
    const text = document.body.textContent;

    expect({
      people: text.includes(
        "140–280, going by the quietest to the busiest person"
      ),
      weeks: text.includes("20–40, quiet to busy week"),
    }).toStrictEqual({ people: true, weeks: true });
  });

  it("offers no Draft it on an opportunity only seen in activity while nothing is proposed for it", async () => {
    await shown([
      {
        ...proposed(1, "exact invoices.read → sheets rows.add", null, 0),
        steps: [],
        casesPerWeek: null,
        hoursPerWeek: null,
        basis: "observed",
        seen: {
          steps: [
            {
              system: "exact",
              step: "invoices.read",
              hoursAfter: null,
              copied: false,
            },
            { system: "sheets", step: "rows.add", hoursAfter: 1, copied: true },
          ],
          variants: [],
        },
      },
    ]);

    expect(drafts()).toStrictEqual({
      "Exact invoices.read → sheets rows.add": null,
    });
  });

  it("says described and seen use the same systems only once a proposal says which the description names", async () => {
    const both = (id: number, toldOnly: string[] | null): Opportunity => ({
      ...proposed(id, `routine ${id}`, "workflow", id),
      basis: "both",
      seen: {
        steps: [
          {
            system: "zendesk",
            step: "tickets.read",
            hoursAfter: null,
            copied: false,
          },
        ],
        variants: [],
      },
      differs: { seenOnly: [], toldOnly },
    });
    await shown([both(2, []), both(1, null)]);
    const same = "What was described and what was seen use the same systems.";

    expect(
      [...document.querySelectorAll("li")].flatMap((card) => {
        const title = card.querySelector("h2")?.textContent;
        return title === undefined || title === null
          ? []
          : [[title, card.textContent?.includes(same) ?? false]];
      })
    ).toStrictEqual([
      ["Routine 2", true],
      ["Routine 1", false],
    ]);
  });

  it("names each Draft it for its opportunity, so a list of links tells them apart", async () => {
    await shown([
      proposed(1, "closing the month", "workflow", 9),
      proposed(2, "answering how-to questions", "skill", 7),
    ]);

    expect(
      [...document.querySelectorAll("a")]
        .filter((each) => each.textContent === "Draft it")
        .map((each) => each.getAttribute("aria-label"))
    ).toStrictEqual([
      "Draft it for “Closing the month”",
      "Draft it for “Answering how-to questions”",
    ]);
  });

  it("opens Make something's chat for the opportunity when Draft it is picked", async () => {
    const { calls, router } = await shown([
      proposed(1, "closing the month", "workflow", 9),
    ]);
    const link = [...document.querySelectorAll("a")].find(
      (each) => each.textContent === "Draft it"
    );

    await act(async () => {
      link?.click();
      await Promise.resolve();
    });
    await settle();

    expect({
      at: router.state.location.href,
      calls,
    }).toStrictEqual({
      at: "/?make=workflow&opportunity=work-1",
      calls: ["list"],
    });
  });
});
