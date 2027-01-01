// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import type { LinkToSend, OnboardingView } from "@grasp-os/shared/onboarding";
import type { Campaign } from "@grasp-os/shared/onboarding-campaign";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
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
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core/core-connection.ts";
import { Route } from "../routes/onboarding.interviews.tsx";
import { coreStandIn, tabOn } from "../testing/test-core.ts";
import { setVoiceOn } from "../voice/voice.ts";

// The interviews' page alone (routes/onboarding.interviews.tsx), for an
// admin while the company's onboarding isn't behind them: on a fake core
// that answers who is signed in, whether the onboarding is behind them,
// and the interviews (`onboarding.view`, `campaign`, `links`). What the
// admin does there, with the way back to the setup, and where the
// address leads anyone else, or the admin once it is behind them.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, a file of its own (the router plugin's code
// splitting): fetched before any test, so none of a test's time goes to it.
await Route.options.component?.preload?.();

let root: Root | undefined;

const signedInAs = (role: Identity["role"]): Identity => ({
  userId: "one",
  email: "someone@acme.test",
  name: "Someone",
  role,
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
});

/** Day 3 of 5: Sales under way, Ops quiet. */
const campaign: Campaign = {
  start: "2026-11-23",
  days: 5,
  closes: "2026-11-27",
  today: "2026-11-25",
  asked: 16,
  talked: 6,
  leads: 2,
  leadsTalked: 1,
  teams: [
    {
      id: "sales",
      name: "Sales",
      led: true,
      leadTalked: true,
      asked: 10,
      talked: 6,
      inProgress: 1,
      notStarted: 3,
      byDay: [2, 4, 0, 0, 0],
      quiet: false,
      held: null,
    },
    {
      id: "ops",
      name: "Ops",
      led: true,
      leadTalked: false,
      asked: 6,
      talked: 0,
      inProgress: 0,
      notStarted: 6,
      byDay: [0, 0, 0, 0, 0],
      quiet: true,
      held: null,
    },
  ],
  asks: [
    { kind: "quiet", team: "ops", name: "Ops", waiting: 6, nudged: false },
  ],
  known: 75,
  threshold: 80,
  ready: false,
};

const view: OnboardingView = {
  roster: {
    teams: [
      { id: "sales", name: "Sales", lead: "sam", does: "", off: false },
      { id: "ops", name: "Ops", lead: "lea", does: "", off: false },
    ],
    people: [],
  },
  plan: { start: "2026-11-23", days: 5 },
  progress: null,
  agreed: true,
  paused: false,
  kickoff: null,
  teamsInBrain: null,
  sponsor: null,
  context: noContext,
  waiting: 0,
  mailSends: true,
  mailDomain: "mail.grasp.test",
  mailHeld: null,
};

const link = (person: string, name: string, team: string): LinkToSend => ({
  person,
  name,
  team,
  email: `${person}@acme.test`,
  path: interviewPagePath,
  fresh: false,
  mailFailed: false,
  resends: false,
});

const links = [
  link("ada", "Ada Lund", "Ops"),
  link("cas", "Cas Visser", "Sales"),
];

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The tab's connection to a core that signs nobody in, as core refuses them. */
const nobodyOn = (): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.reject(authErrors.create("auth.unauthenticated")),
      }).api,
    watchPage: () => {
      // The page never comes back here.
    },
    clock: { now: () => 0, visible: () => true },
  });

/**
 * The page's address opened as `who` (nobody signed in for null), on a
 * core that says whether the onboarding is `behind` them, with the setup,
 * the Brain's page, the wait, the guests' page, sign-in and home beside
 * it. `asked` is what the page asked of core, as it was asked.
 */
const opened = async (who: Identity | null, behind: boolean) => {
  const asked: string[] = [];
  const answering =
    <T,>(name: string, value: T) =>
    async (): Promise<T> => {
      asked.push(name);
      return await Promise.resolve(value);
    };
  const core =
    who === null
      ? nobodyOn()
      : tabOn({
          whoami: async () => await Promise.resolve(who),
          onboarding: {
            behind: answering("onboarding.behind", behind),
            view: answering("onboarding.view", view),
            campaign: answering("onboarding.campaign", campaign),
            links: answering("onboarding.links", links),
            nudge: async (team: string) => {
              asked.push(`onboarding.nudge ${team}`);
              return await Promise.resolve({ mailed: 6 });
            },
          },
        });
  const top = createRootRouteWithContext<{ core: CoreConnection }>()({
    component: Outlet,
  });
  const beside = (path: string, words: string) =>
    createRoute({
      getParentRoute: () => top,
      path,
      component: () => <p>{words}</p>,
    });
  const pageAt = {
    id: "/onboarding/interviews",
    path: "/onboarding/interviews",
    getParentRoute: () => top,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([
      page,
      beside("/", "Home"),
      beside("/setup", "The setup"),
      beside("/brain/interviews", "The Brain's interviews"),
      beside("/waiting", "Waiting"),
      beside("/guest", "Shared with you"),
      beside("/sign-in", "Sign in"),
    ]),
    history: createMemoryHistory({
      initialEntries: ["/onboarding/interviews"],
    }),
    context: { core },
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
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
  return {
    asked,
    at: () => router.state.location.pathname,
    search: () => router.state.location.search,
  };
};

/** An element's words, as a screen reader hears them. */
const wordsOf = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent?.replaceAll(/\s+/gu, " ").trim() ?? "";
};

/** The element matching `selector` with these words, or this name. */
const found = (selector: string, words: string): HTMLElement => {
  const element = [...document.querySelectorAll<HTMLElement>(selector)].find(
    (each) =>
      wordsOf(each) === words || each.getAttribute("aria-label") === words
  );
  if (element === undefined) {
    throw new TypeError(`No ${selector} ${words}`);
  }
  return element;
};

const click = async (element: HTMLElement): Promise<void> => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** Words typed into the one field matching `selector`. */
const typed = async (selector: string, words: string): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>(selector);
  await act(async () => {
    if (input !== null) {
      Reflect.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(input, words);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
  await settled();
};

/** Who each row of the table of this name is: its first cell's words. */
const namesOf = (table: string): string[] =>
  [...found("table", table).querySelectorAll("tbody tr")].map((row) =>
    wordsOf(row.querySelectorAll("th, td")[0] ?? row)
  );

describe("the interviews' page alone, while the onboarding isn't behind the admin", () => {
  beforeEach(() => {
    // Stephen keeps quiet: nothing here asks core to say a line.
    setVoiceOn(false);
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows a held admin the interviews, reads nothing else of core's, and lets them remind a team and find a link", async () => {
    const page = await opened(signedInAs("admin"), false);
    const read = [...new Set(page.asked)].toSorted();

    await click(found('[role="checkbox"]', "Select Ops"));
    await click(found("button", "Send reminder to 1 team"));
    await click(found("button", "All"));
    await typed('input[aria-label="Search links"]', "ops");

    expect({
      at: page.at(),
      read,
      reminded: page.asked.filter((each) =>
        each.startsWith("onboarding.nudge")
      ),
      said: document.body.textContent?.includes(
        "Your reminder went to 6 people in 1 team."
      ),
      links: namesOf("Links"),
    }).toStrictEqual({
      at: "/onboarding/interviews",
      read: [
        "onboarding.behind",
        "onboarding.campaign",
        "onboarding.links",
        "onboarding.view",
      ],
      reminded: ["onboarding.nudge ops"],
      said: true,
      links: ["Ada Lund"],
    });
  });

  it("takes the admin back to the setup, and offers the setup's own way out", async () => {
    const page = await opened(signedInAs("admin"), false);
    const leave = found("button", "Leave for now");

    await click(found("button", "Back"));

    expect({ leave: leave.tagName, at: page.at() }).toStrictEqual({
      leave: "BUTTON",
      at: "/setup",
    });
  });

  it("leads an admin to the Brain's page once the onboarding is behind them", async () => {
    const page = await opened(signedInAs("admin"), true);

    expect(page.at()).toBe("/brain/interviews");
  });

  it("leads anyone but an admin to the wait, never to the interviews", async () => {
    const page = await opened(signedInAs("user"), false);

    expect({
      at: page.at(),
      read: page.asked.filter((each) => each !== "onboarding.behind"),
    }).toStrictEqual({ at: "/waiting", read: [] });
  });

  it("sends nobody signed in to sign in first, and back here after", async () => {
    const page = await opened(null, false);

    expect({
      at: page.at(),
      search: { ...page.search() },
      read: page.asked,
    }).toStrictEqual({
      at: "/sign-in",
      search: { returnTo: "/onboarding/interviews" },
      read: [],
    });
  });

  it("leads a guest to what is shared with them, never to the interviews", async () => {
    const page = await opened({ ...signedInAs("user"), guest: true }, false);

    expect({
      at: page.at(),
      read: page.asked.filter((each) => each !== "onboarding.behind"),
    }).toStrictEqual({ at: "/guest", read: [] });
  });

  it("leads a member to the Brain's page once the onboarding is behind them, which holds the interviews from them as ever", async () => {
    const page = await opened(signedInAs("user"), true);

    expect({
      at: page.at(),
      read: page.asked.filter((each) => each !== "onboarding.behind"),
    }).toStrictEqual({ at: "/brain/interviews", read: [] });
  });
});
