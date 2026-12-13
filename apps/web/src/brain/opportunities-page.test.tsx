// @vitest-environment happy-dom
import type { ChatQuestion } from "@grasp-os/shared/chat";
import type { Opportunity } from "@grasp-os/shared/opportunities";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { durations } from "@grasp-os/ui/lib/tokens.values";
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
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { forgetActiveChats } from "../chat/active-chat.ts";
import { newAppSlot } from "../chat/chat-subject.ts";
import { draftFor } from "../chat/drafts.ts";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { Route as newApp } from "../routes/_shell.apps.new.tsx";
import { Route } from "../routes/_shell.brain.opportunities.tsx";
import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { untilShown } from "../test-dom.ts";
import { wordsOf } from "../test-words.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The admin's Opportunities page, against core's `opportunities` as the
// page reaches it over RPC, faked: each opportunity proposed as a
// workflow starts a chat, an App opens New app and a skill opens Skills.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code and its layout's, which each route's component brings in
// a file of its own (the router plugin's code splitting): fetched while this
// file loads, before any hook or test runs, so none of the time one is given
// goes to it, however busy the machine is.
await Promise.all([
  Route.options.component?.preload?.(),
  newApp.options.component?.preload?.(),
  brainRoute.options.component?.preload?.(),
]);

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
 * Shows the page, under the Brain, on a faked core listing `listed` (or
 * what `listed` answers at each read, which may refuse), and hiding or
 * showing one again as `onChange` has core keep it; the calls it gets,
 * and how many times the Brain itself was read. Until core answers, the
 * page stands as its route's pending view, which shows at once
 * (`defaultPendingMs` 0).
 */
const shown = async (
  listed:
    | Opportunity[]
    | Promise<Opportunity[]>
    | (() => Opportunity[] | Promise<Opportunity[]>),
  onChange: (routine: string, hide: boolean) => void = () => {
    // Core keeps nothing else here.
  },
  start = "/brain/opportunities",
  models: Promise<string[]> = Promise.resolve(["openai/gpt-5"])
) => {
  const calls: string[] = [];
  const opportunities = {
    list: async () => {
      await Promise.resolve();
      calls.push("list");
      return typeof listed === "function" ? await listed() : await listed;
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
  const sent: { id: string; question: ChatQuestion }[] = [];
  const session = {
    opportunities,
    chats: {
      offered: async () => ({ models: await models, efforts: {} }),
      send: async (id: string, question: ChatQuestion) => {
        sent.push({ id, question });
        await Promise.resolve();
      },
      watch: async () => await Promise.withResolvers<never>().promise,
      summary: async () => await Promise.withResolvers<never>().promise,
    },
  };
  const core = {
    withSession: async <T,>(
      action: (current: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
    // Out of reach until asked again by hand: no connection comes back.
    connected: false,
    onConnected: () => () => {
      // Nothing to stop listening to.
    },
  };
  let brainReads = 0;
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: an admin signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
    component: () => (
      <GlobalChatProvider>
        <Outlet />
      </GlobalChatProvider>
    ),
  });
  // The Brain the page is part of, its own reads counted.
  const workspace = testWorkspace();
  const brainAt = {
    path: "brain",
    getParentRoute: () => shell,
    loader: () => {
      brainReads += 1;
      return {
        state: "ready" as const,
        data: { workspace, brain: buildBrain(workspace) },
      };
    },
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const brainPlaced = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(brainPlaced);
  const place = (
    path: string,
    getParentRoute: () => typeof shell | typeof brain
  ) =>
    // SAFETY: places in the tree, as routeTree.gen.ts gives each route.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    ({ path, getParentRoute }) as never;
  const page = Route.update(place("opportunities", () => brain));
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        newApp.update(place("/apps/new", () => shell)),
        createRoute({
          getParentRoute: () => shell,
          path: "/chats/$chatId",
          component: () => <p data-page="Chat">Chat</p>,
        }),
        brain.addChildren([page]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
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
  /** Resolves once the router has read the page again, as after a change. */
  const readAgain = async (): Promise<boolean> => {
    const resolved = Promise.withResolvers<boolean>();
    const stop = router.subscribe("onResolved", () => {
      stop();
      resolved.resolve(true);
    });
    return await resolved.promise;
  };
  return {
    calls,
    sent,
    router,
    loaded,
    readAgain,
    brainReads: () => brainReads,
  };
};

const openTooltip = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')].find(
    (each) => !each.hasAttribute("hidden") && each.dataset.open !== undefined
  );

const descriptionOf = (element: HTMLElement): string =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map(
      (id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? ""
    )
    .join(" ");

/** The button saying `words`, as people hear it. */
const button = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === words
  );

/** Presses the button saying `words`. */
const press = (words: string): void => {
  act(() => {
    button(words)?.click();
  });
};

/** Whether the page says one was just hidden for every admin. */
const saysHidden = (): boolean =>
  document.body.textContent.includes(
    "is hidden for every admin until its evidence changes"
  );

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

describe("Opportunities", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    forgetActiveChats();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("stands busy until core answers, then says there is nothing to automate yet", async () => {
    const { promise, resolve } = Promise.withResolvers<Opportunity[]>();
    const { loaded, router } = await shown(promise);
    // The route's own skeleton: the router waits for the page's read.
    const waiting = { ...emptyState(), router: router.state.status };
    resolve([]);
    await act(async () => {
      await loaded;
    });

    expect({
      waiting,
      answered: { ...emptyState(), router: router.state.status },
    }).toStrictEqual({
      waiting: { busy: true, empty: false, router: "pending" },
      answered: { busy: false, empty: true, router: "idle" },
    });
  });

  it("hides one for every admin, then shows it as core lists it read again: open again once its evidence changed, with nothing said of hiding it", async () => {
    let core = [proposed(1, "closing the month", "workflow", 9)];
    const { calls, readAgain, brainReads } = await shown(
      () => core,
      (routine, hide) => {
        // Core keeps it hidden, then its evidence changes: open again.
        core = core.map((each) =>
          each.routine === routine ? { ...each, dismissed: !hide } : each
        );
      }
    );
    const read = readAgain();
    press("Hide for every admin");
    await act(async () => {
      await read;
    });

    expect({
      calls,
      open: Object.keys(drafts()),
      saysHidden: saysHidden(),
      brainReads: brainReads(),
    }).toStrictEqual({
      calls: ["list", "dismiss work-1", "list"],
      open: ["Closing the month"],
      saysHidden: false,
      // The page alone was read again, not the Brain.
      brainReads: 1,
    });
  });

  it("waits for the read after a change before it takes another, then shows one hidden again with Undo", async () => {
    let core = [proposed(1, "closing the month", "workflow", 9)];
    const held = Promise.withResolvers<boolean>();
    const askedAgain = Promise.withResolvers<boolean>();
    let holding = false;
    const { calls, readAgain, brainReads } = await shown(
      async () => {
        // The read after the change waits until the test lets it through.
        if (holding) {
          askedAgain.resolve(true);
          await held.promise;
        }
        return core;
      },
      (routine, hide) => {
        core = core.map((each) =>
          each.routine === routine ? { ...each, dismissed: hide } : each
        );
      }
    );
    holding = true;
    const hiding = readAgain();
    press("Hide for every admin");
    await act(async () => {
      await askedAgain.promise;
    });
    // Read again, not yet answered: Undo waits.
    const whileReading = {
      saysHidden: saysHidden(),
      undo: button("Undo")?.disabled,
    };
    held.resolve(true);
    await act(async () => {
      await hiding;
    });
    const hidden = {
      saysHidden: saysHidden(),
      undo: button("Undo")?.disabled,
      open: Object.keys(drafts()),
    };
    const showing = readAgain();
    press("Undo");
    await act(async () => {
      await showing;
    });

    expect({
      whileReading,
      hidden,
      shown: { saysHidden: saysHidden(), open: Object.keys(drafts()) },
      calls,
      brainReads: brainReads(),
    }).toStrictEqual({
      whileReading: { saysHidden: true, undo: true },
      hidden: { saysHidden: true, undo: false, open: [] },
      shown: { saysHidden: false, open: ["Closing the month"] },
      calls: ["list", "dismiss work-1", "list", "restore work-1", "list"],
      brainReads: 1,
    });
  });

  it("forgets the one hidden last once core lists it open again: another admin hiding it later shows no Undo", async () => {
    let core = [proposed(1, "closing the month", "workflow", 9)];
    const keep = (dismissed: boolean): void => {
      core = core.map((each) => ({ ...each, dismissed }));
    };
    const { router, readAgain } = await shown(
      () => core,
      (_routine, hide) => {
        keep(hide);
      }
    );
    const hiding = readAgain();
    press("Hide for every admin");
    await act(async () => {
      await hiding;
    });
    const hidden = saysHidden();
    // Another admin shows it again, then hides it again; the page reads it each time.
    for (const dismissed of [false, true]) {
      keep(dismissed);
      // oxlint-disable-next-line no-await-in-loop -- one read after another
      await act(async () => {
        await router.invalidate({ sync: true });
      });
    }

    expect({ hidden, later: saysHidden() }).toStrictEqual({
      hidden: true,
      later: false,
    });
  });

  it("reads the Brain and its opportunities once, when a link read them ahead and is then followed", async () => {
    const { calls, router, brainReads } = await shown(
      [proposed(1, "closing the month", "workflow", 9)],
      undefined,
      "/"
    );
    // Pointed at: the link reads the page ahead, as the router does.
    await act(async () => {
      await router.preloadRoute({ to: "/brain/opportunities" });
    });
    const ahead = { calls: [...calls], brainReads: brainReads() };
    await act(async () => {
      await router.navigate({ to: "/brain/opportunities" });
    });
    await untilShown("li h2");

    expect({
      ahead,
      followed: { calls, brainReads: brainReads() },
    }).toStrictEqual({
      ahead: { calls: ["list"], brainReads: 1 },
      followed: { calls: ["list"], brainReads: 1 },
    });
  });

  it("says when core couldn't be read, and lists them once Try again reads them", async () => {
    let refuses = true;
    const { readAgain } = await shown(() => {
      if (refuses) {
        throw new Error("Core is down");
      }
      return [proposed(1, "closing the month", "workflow", 9)];
    });
    const failed = button("Try again") !== undefined;
    refuses = false;
    const read = readAgain();
    press("Try again");
    await act(async () => {
      await read;
    });
    await untilShown("li h2");

    expect({ failed, open: Object.keys(drafts()) }).toStrictEqual({
      failed: true,
      open: ["Closing the month"],
    });
  });

  it("links only App and skill drafts to their editors", async () => {
    const { calls } = await shown([
      proposed(1, "closing the month", "workflow", 9),
      proposed(2, "tracking tenders", "app", 8),
      proposed(3, "answering how-to questions", "skill", 7),
      proposed(4, "filing receipts", "connection", 6),
      proposed(5, "waiting for a model", null, 5),
    ]);

    expect({ drafts: drafts(), calls }).toStrictEqual({
      drafts: {
        "Closing the month": null,
        "Tracking tenders": "/apps/new?opportunity=work-2",
        "Answering how-to questions": "/brain/skills?opportunity=work-3",
        "Filing receipts": null,
        "Waiting for a model": null,
      },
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

  it("names each action for its opportunity", async () => {
    await shown([
      proposed(1, "closing the month", "workflow", 9),
      proposed(2, "answering how-to questions", "skill", 7),
    ]);

    expect(
      [...document.querySelectorAll("button, a")]
        .filter((each) => ["Draft it", "Start chat"].includes(wordsOf(each)))
        .map((each) => each.getAttribute("aria-label"))
    ).toStrictEqual([
      "Start chat about “Closing the month”",
      "Draft it for “Answering how-to questions”",
    ]);
  });

  it("opens a workflow chat with the steps and approvals from the selected opportunity", async () => {
    const { sent, router } = await shown([
      {
        ...proposed(1, "closing the month", "workflow", 9),
        personApproves: [2],
      },
    ]);
    press("Start chat");
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.question.start?.make).toStrictEqual({ kind: "workflow" });
    expect(sent[0]?.question.text).toContain(
      "2. Do it (a person approves this step)"
    );
    expect(router.state.location.pathname).toBe(`/chats/${sent[0]?.id}`);
  });

  it("opens New app with the selected opportunity as an editable draft", async () => {
    const { sent, router } = await shown([
      proposed(1, "tracking tenders", "app", 8),
    ]);
    const link = [...document.links].find(
      (each) => wordsOf(each) === "Draft it"
    );
    await act(async () => {
      link?.click();
      await Promise.resolve();
    });
    await settle();
    expect(router.state.location.pathname).toBe("/apps/new");
    expect(draftFor("me", undefined, newAppSlot).text).toContain(
      "Draft an App for the opportunity “Tracking tenders”."
    );
    expect(sent).toHaveLength(0);
  });

  it("disables Start chat visually while keeping it focusable with a tooltip when no AI provider is connected", async () => {
    const models = Promise.withResolvers<string[]>();
    const { sent } = await shown(
      [proposed(1, "closing the month", "workflow", 9)],
      undefined,
      "/brain/opportunities",
      models.promise
    );
    await settle();
    const startChat = button("Start chat");
    if (startChat === undefined) {
      throw new Error("Missing Start chat button");
    }
    const blockedClass = startChat.className;
    await act(async () => {
      models.resolve([]);
      await models.promise;
    });
    await settle();
    const reason = "No AI provider connected.";

    expect({
      ariaDisabled: startChat.getAttribute("aria-disabled"),
      ariaDescription: startChat.getAttribute("aria-description"),
      nativeDisabled: startChat.disabled,
      tabIndex: startChat.tabIndex,
    }).toStrictEqual({
      ariaDisabled: "true",
      ariaDescription: reason,
      nativeDisabled: false,
      tabIndex: 0,
    });

    await act(async () => {
      startChat.click();
      for (const key of ["Enter", " "]) {
        startChat.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
        );
        startChat.dispatchEvent(
          new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true })
        );
      }
      await Promise.resolve();
    });
    expect(sent).toHaveLength(0);

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
      startChat.focus();
      await Promise.resolve();
    });
    expect({
      focused: document.activeElement === startChat,
      tooltip: openTooltip()?.textContent,
      description: descriptionOf(startChat),
    }).toStrictEqual({
      focused: true,
      tooltip: reason,
      description: reason,
    });

    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await act(async () => {
      startChat.blur();
      vi.advanceTimersByTime(durations.tooltipLeave + 50);
      await Promise.resolve();
    });
    expect(openTooltip()).toBeUndefined();

    await act(async () => {
      startChat.dispatchEvent(
        new PointerEvent("pointerenter", { pointerType: "mouse" })
      );
      vi.advanceTimersByTime(durations.tooltipDelay + 50);
      await Promise.resolve();
    });
    expect({
      tooltip: openTooltip()?.textContent,
      description: descriptionOf(startChat),
      sameNode: button("Start chat") === startChat,
      sameBlockedStyle: button("Start chat")?.className === blockedClass,
    }).toStrictEqual({
      tooltip: reason,
      description: reason,
      sameNode: true,
      sameBlockedStyle: true,
    });
    vi.useRealTimers();
  });

  it("keeps focus on Start chat without remounting it and switches to enabled styling when models finish loading", async () => {
    const models = Promise.withResolvers<string[]>();
    await shown(
      [proposed(1, "closing the month", "workflow", 9)],
      undefined,
      "/brain/opportunities",
      models.promise
    );
    await settle();
    const startChat = button("Start chat");
    if (startChat === undefined) {
      throw new Error("Missing Start chat button");
    }
    const blockedClass = startChat.className;
    act(() => {
      startChat.focus();
    });
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settle();
    const after = button("Start chat");

    expect({
      sameNode: after === startChat,
      stillFocused: document.activeElement === startChat,
      stylingChanged: after?.className !== blockedClass,
      ariaDisabled: after?.getAttribute("aria-disabled"),
      ariaDescription: after?.getAttribute("aria-description"),
    }).toStrictEqual({
      sameNode: true,
      stillFocused: true,
      stylingChanged: true,
      ariaDisabled: null,
      ariaDescription: null,
    });
  });
});
