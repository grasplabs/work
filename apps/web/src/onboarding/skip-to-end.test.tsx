// @vitest-environment happy-dom
import type { AiProvidersListing } from "@grasp-os/shared/ai-providers";
import type { OnboardingView, Roster } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { flowScreens, flowSteps } from "@grasp-os/shared/onboarding-flow";
import type {
  FlowStep,
  OnboardingFlow,
  SetupStepId,
} from "@grasp-os/shared/onboarding-flow";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRouteWithContext,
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
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type { CoreConnection } from "../core/core-connection.ts";
import { chooseLocale } from "../i18n.ts";
import { Route as SetupRoute } from "../routes/setup.tsx";
import { tabOn } from "../testing/test-core.ts";
import { setVoiceOn } from "../voice/voice.ts";
import { firstChoice } from "./send-plan.ts";
import { aiDraft, orgConfirmed, orgDraft, planDraft } from "./setup-drafts.ts";

// The setup's way straight to its end, once every screen is finished
// (routes/setup.tsx), on the page itself over a fake core: a change made
// on a step and not saved keeps it away, on that step and on any other
// the admin goes to, until the step's own Continue saves it. And a step's
// way on, pressed twice at once, goes one step on. And leads confirmed before
// on the page, which are sent again only once their teams were erased from
// the Brain. And Enter on the header's language menu, which is the menu's
// alone; the erasing offered under More on every screen; and a large
// company all in one team, searched as any other.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await SetupRoute.options.component?.preload?.();

let root: Root | undefined;

const roster: Roster = {
  teams: [
    { id: "sales", name: "Sales", lead: "ana", does: "", off: false },
    { id: "ops", name: "Ops", lead: "bo", does: "", off: false },
  ],
  people: [
    {
      id: "ana",
      name: "Ana",
      email: "ana@acme.test",
      team: "sales",
      title: "",
      away: false,
    },
    {
      id: "bo",
      name: "Bo",
      email: "bo@acme.test",
      team: "ops",
      title: "",
      away: false,
    },
  ],
};

const view: OnboardingView = {
  roster,
  plan: null,
  progress: null,
  agreed: true,
  paused: false,
  kickoff: null,
  teamsInBrain: null,
  sponsor: null,
  context: noContext,
  waiting: 0,
  mailSends: true,
  mailDomain: "mail.example.test",
  mailHeld: null,
};

/** A company that opens as its admin finishes, with the screens of `on`. */
const flowOf = (on: readonly FlowStep[]): OnboardingFlow => ({
  on: true,
  steps: flowSteps.map((id) => ({ id, on: on.includes(id) })),
  grasp: {
    kickoff: false,
    agreements: { processing: false, assessment: false, council: false },
  },
  opens: "finished",
});

/** The welcome, its staff list, the leads, the team, and the plan's story. */
const withTeam = flowOf(["welcome", "company", "leads", "interviews", "about"]);

/** Grasp's AI with no model answering yet, its own system offered. */
const noModel: AiProvidersListing = {
  access: { organization: true, personal: false },
  source: "own",
  grasp: {
    available: true,
    model: { model: "anthropic/claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    small: { model: "openai/gpt-6-luna", name: "GPT-6 Luna" },
    whereItRuns: "Anthropic, United States",
    month: { spentUsd: 0, limitUsd: 100, reached: false },
    chatsBlocked: null,
  },
  providers: [],
  offered: [],
  choice: null,
  small: { chosen: null, usable: false, automatic: null },
  platform: [],
};

const admin: Identity = {
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role: "admin",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

/** A company of `count` people, all in one team. */
const allInOne = (count: number): OnboardingView => ({
  ...view,
  roster: {
    teams: [{ id: "all", name: "All", lead: "p0", does: "", off: false }],
    people: Array.from({ length: count }, (_, at) => ({
      id: `p${at}`,
      name: `Person ${at}`,
      email: `p${at}@acme.test`,
      team: "all",
      title: "",
      away: false,
    })),
  },
});

/** One turn of the page's timers, and what it renders. */
const turn = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** Lets every pending promise and render settle: a read of core, a fade, and the screen it brings. */
const settled = async (): Promise<void> => {
  await turn();
  await turn();
  await turn();
  await turn();
  await turn();
};

/**
 * The setup at `/setup?step=…` (`at`), every screen of `flow` finished,
 * on a core that keeps the leads confirmed and reads them back, with no
 * model answering where it says so (`ai`): how often it was asked to,
 * and where the page is.
 */
const opened = async (
  flow: OnboardingFlow,
  at: SetupStepId,
  ai?: AiProvidersListing,
  start = view
) => {
  let current = start;
  const asked = { confirms: 0, plans: 0 };
  const core = tabOn({
    whoami: async () => await Promise.resolve(admin),
    ...(ai === undefined
      ? {}
      : {
          aiProviders: { list: async () => await Promise.resolve(ai) },
          chats: { offered: async () => await Promise.resolve({ models: [] }) },
        }),
    onboarding: {
      view: async () => await Promise.resolve(current),
      links: async () => await Promise.resolve([]),
      documents: async () => await Promise.resolve([]),
      choices: async () => await Promise.resolve(noChoices),
      directory: async () => await Promise.resolve(null),
      directoryAccounts: async () => await Promise.resolve([]),
      place: async () => await Promise.resolve({ done: flowScreens(flow) }),
      flow: async () => await Promise.resolve(flow),
      behind: async () => await Promise.resolve(true),
      finishSteps: async (done: string[]) => await Promise.resolve({ done }),
      confirmRoster: async (picks: Roster) => {
        asked.confirms += 1;
        current = { ...current, roster: picks, teamsInBrain: "in" };
        return await Promise.resolve(current);
      },
      eraseTeamsFromBrain: async () => {
        current = { ...current, teamsInBrain: null };
        await Promise.resolve();
      },
      savePlan: async () => {
        asked.plans += 1;
        return await Promise.resolve(current);
      },
    },
  });
  const top = createRootRouteWithContext<{ core: CoreConnection }>()({
    component: Outlet,
  });
  // SAFETY: what the generated route tree does to place the setup's route
  // under the root (routeTree.gen.ts).
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const setup = SetupRoute.update({
    id: "/setup",
    path: "/setup",
    getParentRoute: () => top,
  } as never);
  const router = createRouter({
    routeTree: top.addChildren([
      setup,
      createRoute({
        getParentRoute: () => top,
        path: "/",
        component: () => <p>The platform</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [`/setup?step=${at}`] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  // Within this test's own page only: nothing of another reaches it.
  const button = (name: string): HTMLButtonElement | undefined =>
    [...host.querySelectorAll("button")].find(
      (each) =>
        (each.getAttribute("aria-label") ?? each.textContent?.trim()) === name
    );
  return {
    asked,
    step: () =>
      new URLSearchParams(router.state.location.searchStr).get("step"),
    /** The button named `name`, by its label or its words. */
    button,
    /** Whether the foot offers the way straight to the end. */
    offered: () => button("Skip to the end") !== undefined,
    press: async (name: string): Promise<void> => {
      await act(async () => {
        button(name)?.click();
        await Promise.resolve();
      });
      await settled();
    },
    /** The words on the page. */
    words: () => host.textContent,
    /** Whether there is a field named `name`. */
    field: (name: string) =>
      host.querySelector(`input[aria-label="${name}"]`) !== null,
    /** Types `text` in the field named `name`. */
    type: async (name: string, text: string): Promise<void> => {
      const field = host.querySelector<HTMLInputElement>(
        `input[aria-label="${name}"]`
      );
      await act(async () => {
        if (field !== null) {
          Object.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set?.call(field, text);
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
        await Promise.resolve();
      });
      await settled();
    },
    /** What the header's More offers, opened and shut again; with `pick`, that one of it pressed. */
    more: async (pick?: string): Promise<string[]> => {
      await act(async () => {
        const more = button("More");
        more?.focus();
        more?.dispatchEvent(
          new KeyboardEvent("keydown", { bubbles: true, key: "ArrowDown" })
        );
        await Promise.resolve();
      });
      await settled();
      const items = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ];
      const names = items.map((each) => each.textContent ?? "");
      await act(async () => {
        if (pick === undefined) {
          document.activeElement?.dispatchEvent(
            new KeyboardEvent("keydown", { bubbles: true, key: "Escape" })
          );
        } else {
          items.find((each) => each.textContent === pick)?.click();
        }
        await Promise.resolve();
      });
      await settled();
      return names;
    },
    /** Enter on the item named `name` of the menu that is open. */
    enterOn: async (name: string): Promise<void> => {
      const item = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
      ].find((each) => each.textContent === name);
      await act(async () => {
        item?.focus();
        item?.dispatchEvent(
          new KeyboardEvent("keydown", {
            bubbles: true,
            cancelable: true,
            key: "Enter",
          })
        );
        await Promise.resolve();
      });
      await settled();
    },
    /** Looks into the team `id` on the leads step. */
    openTeam: async (id: string): Promise<void> => {
      await act(async () => {
        host.querySelector<HTMLElement>(`[data-team="${id}"]`)?.click();
        await Promise.resolve();
      });
      await settled();
    },
    /** A person's double click where the button named `name` stands: the page settles in between. */
    doubleClick: async (name: string): Promise<void> => {
      for (const detail of [1, 2]) {
        // oxlint-disable-next-line no-await-in-loop -- one press after the other
        await act(async () => {
          button(name)?.dispatchEvent(
            new MouseEvent("click", { bubbles: true, cancelable: true, detail })
          );
          await Promise.resolve();
        });
        // oxlint-disable-next-line no-await-in-loop -- one press after the other
        await settled();
      }
    },
    /** Enter on the page itself, held down long enough to repeat once. */
    holdEnter: async (): Promise<void> => {
      for (const repeat of [false, true]) {
        // oxlint-disable-next-line no-await-in-loop -- one key after the other
        await act(async () => {
          document.body.dispatchEvent(
            new KeyboardEvent("keydown", {
              bubbles: true,
              cancelable: true,
              key: "Enter",
              repeat,
            })
          );
          await Promise.resolve();
        });
        // oxlint-disable-next-line no-await-in-loop -- one key after the other
        await settled();
      }
    },
    /** Picks the AI step's way at `index`: our own system first, then a key of their own. */
    pick: async (index: number): Promise<void> => {
      await act(async () => {
        host.querySelectorAll<HTMLElement>('[role="radio"]')[index]?.click();
        await Promise.resolve();
      });
      await settled();
    },
    /** Says yes in the dialog that asks first. */
    agree: async (): Promise<void> => {
      await act(async () => {
        [
          ...document.querySelectorAll<HTMLElement>(
            '[role="alertdialog"] button'
          ),
        ]
          .at(-1)
          ?.click();
        await Promise.resolve();
      });
      await settled();
    },
    goTo: async (step: "ai" | "leads" | "welcome") => {
      await act(async () => {
        await router.navigate({ to: "/setup", search: { step } });
      });
      await settled();
    },
  };
};

/**
 * Leaves nothing of a test for the next, before it and after it alike: its
 * page, what the setup keeps in this browser (how far they went), and every
 * draft of the visit (setup-drafts.ts), each made against what no core has.
 */
const forgetAll = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
  localStorage.clear();
  orgDraft.keep("forgotten", roster);
  orgConfirmed.keep("forgotten", true);
  planDraft.keep("forgotten", firstChoice("2026-11-23"));
  aiDraft.keep("forgotten", "grasp");
};

describe("the way straight to the end of a finished setup", () => {
  beforeEach(() => {
    forgetAll();
    // Stephen keeps quiet: nothing here asks core to say a line.
    setVoiceOn(false);
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(forgetAll);

  it("stays away while a lead changed is not confirmed, on the step and on the one before it, and is back once Continue confirms it", async () => {
    const page = await opened(withTeam, "leads");
    const before = page.offered();
    await page.openTeam("sales");
    await page.press("Ana leads the team");
    const changed = { step: page.step(), offered: page.offered() };
    // Out of the team first, to the list of teams; then a step back.
    await page.press("Back");
    const list = page.step();
    await page.press("Back");
    const back = { step: page.step(), offered: page.offered() };
    await page.goTo("leads");
    await page.openTeam("sales");
    const again = {
      lead: page.button("Ana leads the team")?.getAttribute("aria-pressed"),
      offered: page.offered(),
    };
    await page.press("Done");
    await page.press("Continue");
    expect({
      before,
      changed,
      list,
      back,
      again,
      confirmed: { step: page.step(), offered: page.offered() },
      confirms: page.asked.confirms,
    }).toStrictEqual({
      before: true,
      changed: { step: "leads", offered: false },
      list: "leads",
      back: { step: "company", offered: false },
      again: { lead: "false", offered: false },
      confirmed: { step: "team", offered: true },
      confirms: 1,
    });
  });

  it("is not offered on the AI step the setup holds them on while no model answers, nor on the one before once a way is picked there", async () => {
    const page = await opened(
      flowOf(["welcome", "ai", "about"]),
      "ai",
      noModel
    );
    const held = page.offered();
    await page.press("Back");
    const untouched = { step: page.step(), offered: page.offered() };
    await page.goTo("ai");
    // Our own system, picked again: it is no model answering yet.
    await page.pick(1);
    await page.pick(0);
    await page.press("Back");
    expect({
      held,
      untouched,
      picked: { step: page.step(), offered: page.offered() },
    }).toStrictEqual({
      held: false,
      untouched: { step: "welcome", offered: true },
      picked: { step: "welcome", offered: false },
    });
  });
});

describe("the leads confirmed before on the page", () => {
  beforeEach(() => {
    forgetAll();
    // Stephen keeps quiet: nothing here asks core to say a line.
    setVoiceOn(false);
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(forgetAll);

  it("are not sent again as they stand, but are once their teams were erased from the Brain", async () => {
    const page = await opened(withTeam, "leads");
    await page.press("Continue");
    await page.goTo("leads");
    await page.press("Continue");
    const unchanged = page.asked.confirms;
    await page.goTo("welcome");
    await page.more("Erase your teams from your Brain");
    await page.agree();
    await page.goTo("leads");
    await page.press("Continue");
    expect({
      unchanged,
      erased: page.asked.confirms,
      step: page.step(),
    }).toStrictEqual({ unchanged: 1, erased: 2, step: "team" });
  });
});

describe("a step's way on, pressed twice at once", () => {
  beforeEach(() => {
    forgetAll();
    setVoiceOn(false);
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(forgetAll);

  it("goes one step on and plans nothing on the step after, by a double click or Enter held down", async () => {
    const page = await opened(withTeam, "leads");
    await page.doubleClick("Continue");
    const clicked = { step: page.step(), plans: page.asked.plans };
    await page.press("Back");
    await page.holdEnter();
    const held = { step: page.step(), plans: page.asked.plans };
    // Pressed on its own, the plan's Continue saves the day and goes on.
    await page.press("Continue");
    expect({
      clicked,
      held,
      pressed: { step: page.step(), plans: page.asked.plans },
    }).toStrictEqual({
      clicked: { step: "team", plans: 0 },
      held: { step: "team", plans: 0 },
      pressed: { step: "about", plans: 1 },
    });
  });
});

describe("Enter in the header's language menu", () => {
  beforeEach(() => {
    forgetAll();
    setVoiceOn(false);
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(async () => {
    await chooseLocale("en");
    forgetAll();
  });

  it("chooses the language and leaves the step, and the leads on it, as they are", async () => {
    const page = await opened(withTeam, "leads");
    await page.press("Language: English");
    await page.enterOn("Nederlands");
    await vi.waitFor(() => {
      expect(i18n.locale).toBe("nl");
    });
    await settled();
    expect({
      step: page.step(),
      confirms: page.asked.confirms,
    }).toStrictEqual({ step: "leads", confirms: 0 });
  });
});

/** What of it can be erased, by the items of More. */
const offers = (names: string[]) => ({
  kickoff: names.includes("Forget our first conversation"),
  teams: names.includes("Erase your teams from your Brain"),
});

describe("the erasing offered under More", () => {
  beforeEach(() => {
    forgetAll();
    setVoiceOn(false);
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(forgetAll);

  it("is there on every screen, says how it went, and is gone for what was erased", async () => {
    const page = await opened(withTeam, "welcome", undefined, {
      ...view,
      kickoff: "in",
      teamsInBrain: "in",
    });
    await page.press("English");
    await page.press("Let’s start");
    const before = await page.more("Erase your teams from your Brain");
    await page.agree();
    const said = document.body.textContent?.includes(
      "Your Brain keeps nothing of your teams"
    );
    // Shut again, on the button that says so.
    await page.agree();
    expect({
      before: offers(before),
      said,
      after: offers(await page.more()),
    }).toStrictEqual({
      before: { kickoff: true, teams: true },
      said: true,
      after: { kickoff: true, teams: false },
    });
  });
});

describe("a large company all in one team", () => {
  beforeEach(() => {
    forgetAll();
    setVoiceOn(false);
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  afterEach(forgetAll);

  it("is searched from 30 people on, and not before", async () => {
    const few = await opened(withTeam, "leads", undefined, allInOne(29));
    const before = few.field("Search people");
    forgetAll();
    const many = await opened(withTeam, "leads", undefined, allInOne(30));
    expect({ before, from30: many.field("Search people") }).toStrictEqual({
      before: false,
      from30: true,
    });
  });

  it("stands everyone together above the search, as what is typed there narrows who that is", async () => {
    await opened(withTeam, "leads", undefined, allInOne(30));
    expect(
      [
        ...document.querySelectorAll(
          '[aria-label="Everyone"], [aria-label="Search people"]'
        ),
      ].map((each) => each.getAttribute("aria-label"))
    ).toStrictEqual(["Everyone", "Search people"]);
  });

  it("finds someone by name, and offers to add an address that isn't there", async () => {
    const page = await opened(withTeam, "leads", undefined, allInOne(300));
    const lead = page.button("Person 0 leads the team") !== undefined;
    await page.type("Search people", "Person 217");
    const found = {
      wanted: page.button("Person 217 leads the team") !== undefined,
      others: page.button("Person 0 leads the team") !== undefined,
    };
    await page.type("Search people", "new@acme.test");
    expect({
      lead,
      found,
      offered: page.words().includes("Not on the list yet"),
      add: page.button("Add") !== undefined,
    }).toStrictEqual({
      lead: true,
      found: { wanted: true, others: false },
      offered: true,
      add: true,
    });
  });
});
