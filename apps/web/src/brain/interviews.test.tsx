// @vitest-environment happy-dom
import { onboardingErrors } from "@grasp-os/shared/onboarding";
import type { LinkToSend, OnboardingView } from "@grasp-os/shared/onboarding";
import type {
  Campaign,
  CampaignTeam,
} from "@grasp-os/shared/onboarding-campaign";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { onceMoreIfDropped } from "../core-connection.ts";
import type { Repeat } from "../core-connection.ts";
import { CoreDroppedError } from "../core-dropped-error.ts";
import { formatDay } from "../format.ts";
import { Route } from "../routes/_shell.brain.interviews.tsx";
import { untilShown } from "../test-dom.ts";

// Brain › Interviews, on what core answers the company's admin
// (`onboarding.campaign`, `links` and `view`): where the interviews stand,
// per team in numbers, and what the admin does from here: a
// reminder to the teams ticked, a corrected address, a link marked as
// sent. Core is a fake that keeps what it was asked and answers as the
// real one would.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

let root: Root | undefined;

const team = (
  id: string,
  name: string,
  numbers: Partial<CampaignTeam> = {}
): CampaignTeam => ({
  id,
  name,
  led: true,
  leadTalked: true,
  asked: 10,
  talked: 6,
  inProgress: 1,
  notStarted: 3,
  byDay: [2, 4, 0, 0, 0],
  quiet: false,
  held: null,
  ...numbers,
});

/** Nobody in a team asked yet: its numbers, all none. */
const unasked = {
  asked: 0,
  talked: 0,
  inProgress: 0,
  notStarted: 0,
  byDay: [0, 0, 0, 0, 0],
};

/** Day 3 of 5: Sales well under way, Ops quiet, nobody in Legal asked yet. */
const campaign: Campaign = {
  start: "2026-11-23",
  days: 5,
  closes: "2026-11-27",
  today: "2026-11-25",
  asked: 16,
  talked: 6,
  leads: 3,
  leadsTalked: 2,
  teams: [
    team("sales", "Sales"),
    team("ops", "Ops", {
      leadTalked: false,
      asked: 6,
      talked: 0,
      inProgress: 0,
      notStarted: 6,
      byDay: [0, 0, 0, 0, 0],
      quiet: true,
      // The rest of Ops waits for Lea, at most until the plan's fourth day.
      held: { why: "lead", until: "2026-11-26" },
    }),
    team("legal", "Legal", unasked),
  ],
  asks: [
    { kind: "quiet", team: "ops", name: "Ops", waiting: 6, nudged: false },
    {
      kind: "mail",
      person: "ben",
      name: "Ben Bos",
      team: "Sales",
      email: "ben@acme.tset",
    },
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
      { id: "legal", name: "Legal", lead: "lou", does: "", off: false },
    ],
    people: [
      {
        id: "lea",
        name: "Lea Smit",
        email: "lea@acme.test",
        team: "ops",
        title: "",
        away: false,
      },
    ],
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

const link = (
  person: string,
  name: string,
  more: Partial<LinkToSend> = {}
): LinkToSend => ({
  person,
  name,
  team: "Sales",
  email: `${person}@acme.test`,
  path: interviewPagePath,
  // Emailed by Grasp, unless a test says it went out without mail.
  fresh: false,
  mailFailed: false,
  ...more,
});

/** What the fake core holds, and what it was asked to do. */
interface Fake {
  campaign: Campaign | null;
  view: OnboardingView;
  links: LinkToSend[];
  /** How core answers a reminder for a team: how many it mailed, or the refusal it throws. */
  nudge: (team: string) => number;
  /** How core answers a team's links sent now: nothing, or the refusal it throws. */
  open?: () => void;
  /** How core answers a corrected address: nothing, or the refusal it throws. */
  correct?: () => void;
  /** How core answers links marked as sent: nothing, or the refusal it throws. */
  taken?: () => void;
  /** How often the interviews were read. */
  reads: number;
  /** Whether core can't be reached: every read fails as a dropped connection does. */
  down?: boolean;
  asked: string[];
}

const fakeOf = (over: Partial<Fake> = {}): Fake => ({
  campaign,
  view,
  links: [],
  nudge: () => 4,
  reads: 0,
  asked: [],
  ...over,
});

/** Core's connection dropping under a change. */
const dropped = (): never => {
  throw new CoreDroppedError(new Error("The socket closed"));
};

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

/**
 * The page, on a core that answers from `fake`, its reads once
 * `answered` resolves. Until core answers, the page stands as its
 * route's pending view, which shows at once (`defaultPendingMs` 0).
 * `loaded` ends once the page is read.
 */
const opened = (
  fake: Fake,
  answered: Promise<boolean> = Promise.resolve(true)
) => {
  const read = async <T,>(value: () => T): Promise<T> => {
    await answered;
    if (fake.down === true) {
      throw new CoreDroppedError(new Error("The socket closed"));
    }
    return value();
  };
  const session = {
    onboarding: {
      view: async () => await read(() => fake.view),
      campaign: async () =>
        await read(() => {
          fake.reads += 1;
          return fake.campaign;
        }),
      links: async () => await read(() => fake.links),
      nudge: async (id: string) => {
        fake.asked.push(`nudge ${id}`);
        return await Promise.resolve({ mailed: fake.nudge(id) });
      },
      openTeamLinks: async (id: string) => {
        fake.asked.push(`open ${id}`);
        fake.open?.();
        return await Promise.resolve(2);
      },
      correctAddress: async (person: string, email: string) => {
        fake.asked.push(`correct ${person} ${email}`);
        fake.correct?.();
        // Sent again: the mail is no longer one that failed.
        if (fake.campaign !== null) {
          fake.campaign = {
            ...fake.campaign,
            asks: fake.campaign.asks.filter(
              (ask) => ask.kind !== "mail" || ask.person !== person
            ),
          };
        }
        await Promise.resolve();
      },
      linksTaken: async (people: string[]) => {
        fake.asked.push(`taken ${people.join(",")}`);
        fake.taken?.();
        fake.links = fake.links.map((each) =>
          people.includes(each.person) ? { ...each, fresh: false } : each
        );
        await Promise.resolve();
      },
    },
  };
  const core = {
    withSession: async <T,>(
      run: (reached: typeof session) => Promise<T>,
      _onReady?: unknown,
      repeat: Repeat = {}
    ): Promise<T> =>
      await onceMoreIfDropped(async () => await run(session), repeat),
    // Out of reach until asked again by hand: no connection comes back.
    connected: false,
    onConnected: () => () => {
      // Nothing to stop listening to.
    },
  };
  const top = createRootRoute();
  // The shell's part: an admin signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin" } }),
  });
  const pageAt = {
    id: "/brain/interviews",
    path: "/brain/interviews",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/brain/interviews"] }),
    context: { core },
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  let loaded: Promise<void> = Promise.resolve();
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
        <Toaster />
      </I18nProvider>
    );
    loaded = router.load();
  });
  /** The page read again, as the route does after a change: once it has. */
  const readAgain = async (): Promise<boolean> => {
    const resolved = Promise.withResolvers<boolean>();
    const stop = router.subscribe("onResolved", () => {
      stop();
      resolved.resolve(true);
    });
    return await resolved.promise;
  };
  return { loaded, router, readAgain };
};

/** The page on a core that answers from `fake`, once read. */
const shown = async (fake: Fake): Promise<void> => {
  const { loaded } = opened(fake);
  await act(async () => {
    await loaded;
  });
  await settled();
};

/** An element's words as a screen reader hears them: what is hidden from it left out. */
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

/** Whether the page has a button with these words, or this name. */
const hasButton = (words: string): boolean =>
  [...document.querySelectorAll("button")].some(
    (each) =>
      wordsOf(each) === words || each.getAttribute("aria-label") === words
  );

const click = async (element: HTMLElement): Promise<void> => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** What the section of this name says. */
const groupText = (name: string): string => {
  const heading = [...document.querySelectorAll("section")].find((section) => {
    const id = section.getAttribute("aria-labelledby");
    const title =
      id === null ? null : document.querySelector(`#${CSS.escape(id)}`);
    return title !== null && wordsOf(title) === name;
  });
  if (heading === undefined) {
    throw new TypeError(`No section ${name}`);
  }
  return wordsOf(heading);
};

/** The whole page's words. */
const pageText = (): string => wordsOf(document.body);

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

/** The table of this name. */
const tableOf = (name: string): HTMLElement => found("table", name);

/** What each row of a table's body says, in order. */
const rowsOf = (name: string): string[] =>
  [...tableOf(name).querySelectorAll("tbody tr")].map((row) => wordsOf(row));

/** The first cell's words of each row of a table's body: who the rows are, in order. */
const namesOf = (name: string, column = 0): string[] =>
  [...tableOf(name).querySelectorAll("tbody tr")].map((row) =>
    wordsOf(row.querySelectorAll("th, td")[column] ?? row)
  );

/** The checkbox its label names, in the links' table. */
const tickOf = (name: string): HTMLElement => {
  const tick = found("label", name)
    .closest("td")
    ?.querySelector<HTMLElement>('[role="checkbox"]');
  if (tick === null || tick === undefined) {
    throw new TypeError(`No checkbox ${name}`);
  }
  return tick;
};

/** A row's menu, opened, and the item of these words pressed. */
const chosen = async (person: string, item: string): Promise<void> => {
  await click(found("button", `Actions for ${person}`));
  await click(found('[role="menuitem"]', item));
};

/** What the open menu offers. */
const menuItems = (): string[] =>
  [...document.querySelectorAll('[role="menuitem"]')].map((item) =>
    wordsOf(item)
  );

/** Forty people whose links are out, to send by hand. */
const manyLinks = (count: number): LinkToSend[] =>
  Array.from({ length: count }, (_, index) =>
    link(`p${index}`, `Person ${String(index).padStart(2, "0")}`, {
      fresh: true,
    })
  );

/** A company that sends its links by hand, with nothing failed. */
const byHand = (links: LinkToSend[]): Fake =>
  fakeOf({
    campaign: { ...campaign, asks: [] },
    view: { ...view, mailSends: false, mailDomain: null },
    links,
  });

const reasonOf = (name: string): string | null | undefined => {
  const why = found('[role="checkbox"]', `Select ${name}`).getAttribute(
    "aria-describedby"
  );
  return why === null
    ? null
    : document.querySelector(`#${CSS.escape(why)}`)?.textContent;
};

const sortedBy = (): string[] =>
  [...tableOf("Teams").querySelectorAll("th[aria-sort]")]
    .filter((head) => head.getAttribute("aria-sort") !== "none")
    .map((head) => `${wordsOf(head)} ${head.getAttribute("aria-sort")}`);

const mailHeldWords = async (mailHeld: OnboardingView["mailHeld"]) => {
  await shown(fakeOf({ view: { ...view, mailHeld } }));
  const text = pageText();
  act(() => {
    root?.unmount();
  });
  return {
    paused: text.includes(
      "Email from Grasp is paused. No links or reminders go out by email for now. You can still copy each link and send it yourself."
    ),
    limit: text.includes("Today’s email limit is reached."),
    perDay: text.includes(
      "Grasp sends up to 1,000 emails a day for your organization. The rest go out over the coming days."
    ),
  };
};

/** Ops's row, with core saying `held` of it. */
const opsRow = async (held: CampaignTeam["held"]) => {
  await shown(
    fakeOf({
      campaign: {
        ...campaign,
        // Two teams: one alone stands as everyone.
        teams: [
          team("sales", "Sales"),
          team("ops", "Ops", { leadTalked: true, held }),
        ],
      },
    })
  );
  const row = rowsOf("Teams").find((each) => each.startsWith("Ops"));
  const offered = hasButton("Send their links now");
  act(() => {
    root?.unmount();
  });
  document.body.innerHTML = "";
  return { row, offered };
};

describe("Brain › Interviews", () => {
  afterEach(() => {
    act(() => {
      toast.dismiss();
      root?.unmount();
    });
    root = undefined;
    document.body.innerHTML = "";
  });

  it("stands as its figures' skeleton until core answers, then says where the interviews stand", async () => {
    const { promise: answered, resolve } = Promise.withResolvers<boolean>();
    const { loaded, router } = opened(fakeOf(), answered);
    // The page's skeleton, as it shows: the router waits for its reads.
    await untilShown('[aria-busy="true"]');
    const waiting = {
      figures: pageText().includes("Colleagues talked"),
      counted: pageText().includes("6 of 16"),
      router: router.state.status,
    };
    resolve(true);
    await act(async () => {
      await loaded;
    });

    expect({
      waiting,
      answered: {
        busy: document.querySelector('[aria-busy="true"]') !== null,
        counted: pageText().includes("Colleagues talked6 of 16"),
        router: router.state.status,
      },
    }).toStrictEqual({
      waiting: { figures: true, counted: false, router: "pending" },
      answered: { busy: false, counted: true, router: "idle" },
    });
  });

  it("says when core can't be reached, then where the interviews stand once Try again reads them", async () => {
    const fake = fakeOf({ down: true });
    const { loaded, readAgain } = opened(fake);
    await act(async () => {
      await loaded;
    });
    const failed = found("button", "Try again") !== undefined;
    fake.down = false;
    const read = readAgain();
    await click(found("button", "Try again"));
    await act(async () => {
      await read;
    });

    expect({
      failed,
      counted: pageText().includes("Colleagues talked6 of 16"),
    }).toStrictEqual({ failed: true, counted: true });
  });

  it("says where the interviews stand: who talked, the day and the close, and nothing of a go", async () => {
    await shown(fakeOf());
    const text = pageText();

    expect({
      colleagues: text.includes("Colleagues talked6 of 16"),
      leads: text.includes("Team leads talked2 of 3"),
      day: text.includes("Day3 of 5"),
      closes: text.includes("Closes Nov 27, 2026"),
      known: text.includes("Grasp knows"),
      go: text.includes("Grasp opens from"),
      bars: [...document.querySelectorAll('[role="progressbar"]')]
        .map((bar) => bar.getAttribute("aria-label"))
        .filter(
          (name) => name === "Colleagues talked" || name === "Grasp knows"
        ),
    }).toStrictEqual({
      colleagues: true,
      leads: true,
      day: true,
      closes: true,
      known: false,
      go: false,
      bars: ["Colleagues talked"],
    });
  });

  it("says in one line what needs the admin, each part a way to its table", async () => {
    await shown(fakeOf());
    const parts = [...found("ul", "What needs you").querySelectorAll("a")].map(
      (part) => `${wordsOf(part)} ${part.getAttribute("href")}`
    );

    expect(parts).toStrictEqual([
      "1 email didn’t arrive #interview-links",
      "1 team lead hasn’t talked #interview-teams",
      "1 quiet team #interview-teams",
    ]);
  });

  it("says calmly that nothing needs the admin when nothing does", async () => {
    await shown(
      fakeOf({
        campaign: {
          ...campaign,
          teams: [team("sales", "Sales")],
          asks: [],
        },
      })
    );

    expect({
      calm: pageText().includes("Nothing needs you right now."),
      line: document.querySelector('ul[aria-label="What needs you"]'),
    }).toStrictEqual({ calm: true, line: null });
  });

  it("shows the links that need the admin again when the line's part is followed", async () => {
    const fake = fakeOf({ links: [link("ada", "Ada Lund")] });
    await shown(fake);
    await click(found("button", "All"));
    const all = namesOf("Links");

    await click(found("a", "1 email didn’t arrive"));

    expect({ all, after: namesOf("Links") }).toStrictEqual({
      all: ["Ben Bos", "Ada Lund"],
      after: ["Ben Bos"],
    });
  });

  it("lists every team once with its lead, its numbers and one status", async () => {
    await shown(fakeOf());

    // Most waiting first, as the table starts: Ops's six before Sales's four.
    expect(rowsOf("Teams")).toStrictEqual([
      `OpsLea SmitHasn’t talked yetThe rest of the team gets their links once the lead has talked, on ${formatDay("2026-11-26")} at the latest.Send their links now606Quiet`,
      "Sales1064",
      "Nobody has been asked yet.Legal000",
    ]);
  });

  it("shows a team where nobody was asked yet with its numbers, and lets nobody tick it, with why", async () => {
    await shown(fakeOf());
    const tick = found('[role="checkbox"]', "Select Legal");
    const why = tick.getAttribute("aria-describedby");

    expect({
      row: rowsOf("Teams").at(-1)?.endsWith("Legal000"),
      off:
        tick.hasAttribute("disabled") ||
        tick.getAttribute("aria-disabled") === "true",
      why:
        why === null
          ? null
          : document.querySelector(`#${CSS.escape(why)}`)?.textContent,
    }).toStrictEqual({
      row: true,
      off: true,
      why: "Nobody has been asked yet.",
    });
  });

  it("sends the reminder to the teams ticked, one after the other, and says how many were mailed", async () => {
    const fake = fakeOf({ nudge: (id) => (id === "sales" ? 4 : 6) });
    await shown(fake);
    const before = hasButton("Send reminder");

    await click(found('[role="checkbox"]', "Select Sales"));
    await click(found('[role="checkbox"]', "Select Ops"));
    await click(found("button", "Send reminder to 2 teams"));

    expect({
      before,
      asked: fake.asked,
      said: groupText("Teams").includes(
        "Your reminder went to 10 people in 2 teams."
      ),
      cleared: hasButton("Send reminder"),
      reminded: rowsOf("Teams").filter((row) => row.includes("Reminded today"))
        .length,
    }).toStrictEqual({
      before: true,
      asked: ["nudge sales", "nudge ops"],
      said: true,
      cleared: true,
      reminded: 2,
    });
  });

  it("says why the rest of a team waits for its lead, and offers to send their links for as long as core holds them", async () => {
    const day = formatDay("2026-11-26");
    expect({
      // The lead counts as having talked, and the rest still waits: the map isn't drawn yet.
      map: await opsRow({ why: "map", until: "2026-11-26" }),
      // Paused, or the agreements not in: the page says so above, and no link goes.
      stopped: await opsRow({ why: "stopped" }),
      out: await opsRow(null),
    }).toStrictEqual({
      map: {
        row: `OpsLea SmitThe lead has talked, and Grasp is preparing the team’s interviews. Their links go out on ${day} at the latest.Send their links now1064`,
        offered: true,
      },
      stopped: { row: "OpsLea Smit1064", offered: false },
      out: { row: "OpsLea Smit1064", offered: false },
    });
  });

  it("sends a team's links at the admin's press, once confirmed", async () => {
    const fake = fakeOf();
    await shown(fake);
    await click(found("button", "Send their links now"));
    // Asked first: nothing goes before the admin confirms.
    const before = [...fake.asked];
    await click(found("button", "Send links"));
    expect({ before, after: fake.asked }).toStrictEqual({
      before: [],
      after: ["open ops"],
    });
  });

  it("says per team why core sent it no reminder, beside the teams it did mail", async () => {
    const fake = fakeOf({
      nudge: (id) => {
        if (id === "ops") {
          throw onboardingErrors.create("onboarding.nudged_today");
        }
        return 4;
      },
    });
    await shown(fake);

    await click(
      found('[role="checkbox"]', "Select every team a reminder can go to")
    );
    await click(found("button", "Send reminder to 2 teams"));
    const teams = groupText("Teams");

    expect({
      asked: fake.asked,
      mailed: teams.includes("Your reminder went to 4 people in 1 team."),
      refused: teams.includes(
        "Ops got no reminder. This team got your reminder today already. You can remind it again tomorrow."
      ),
    }).toStrictEqual({
      asked: ["nudge sales", "nudge ops"],
      mailed: true,
      refused: true,
    });
  });

  it("lets no reminder go to a team reminded today, where everyone talked, or outside the plan's days", async () => {
    await shown(
      fakeOf({
        campaign: {
          ...campaign,
          teams: [
            team("sales", "Sales", {
              talked: 10,
              inProgress: 0,
              notStarted: 0,
            }),
            team("ops", "Ops", { quiet: true }),
          ],
          asks: [
            {
              kind: "quiet",
              team: "ops",
              name: "Ops",
              waiting: 4,
              nudged: true,
            },
          ],
        },
      })
    );
    const running = { sales: reasonOf("Sales"), ops: reasonOf("Ops") };
    const statuses = rowsOf("Teams");
    act(() => {
      root?.unmount();
    });
    document.body.innerHTML = "";

    await shown(fakeOf({ campaign: { ...campaign, today: "2026-11-30" } }));

    expect({
      running,
      statuses,
      over: reasonOf("Sales"),
    }).toStrictEqual({
      running: {
        sales: "Everyone in this team has talked.",
        ops: "This team got your reminder today. The next one can go tomorrow.",
      },
      statuses: [
        "This team got your reminder today. The next one can go tomorrow.OpsLea Smit1064Reminded today",
        "Everyone in this team has talked.Sales10100Everyone talked",
      ],
      over: "A reminder goes only on the days the interviews run.",
    });
  });

  it("starts with the team with most still to talk, and sorts by a column pressed", async () => {
    const fake = fakeOf({
      campaign: {
        ...campaign,
        teams: [
          team("legal", "Legal", unasked),
          team("sales", "Sales"),
          team("finance", "Finance", { asked: 20, talked: 5 }),
        ],
      },
    });
    await shown(fake);
    const first = namesOf("Teams", 1);
    const firstSort = sortedBy();

    await click(found("table th button", "Team"));

    expect({
      first,
      firstSort,
      byName: namesOf("Teams", 1),
      nameSort: sortedBy(),
    }).toStrictEqual({
      first: ["Finance", "Sales", "Legal"],
      firstSort: ["Still to talk descending"],
      byName: ["Finance", "Legal", "Sales"],
      nameSort: ["Team ascending"],
    });
  });

  it("shows the links that need the admin first, everyone on All (whose link isn't out yet too), and narrows them by a search", async () => {
    const fake = fakeOf({
      links: [
        link("ada", "Ada Lund", { team: "Ops" }),
        link("cas", "Cas Visser"),
        link("eli", "Eli Maas", { path: null }),
      ],
    });
    await shown(fake);
    const first = rowsOf("Links");

    await click(found("button", "All"));
    const all = rowsOf("Links");
    await typed('input[aria-label="Search links"]', "ops");

    expect({ first, all, found: namesOf("Links") }).toStrictEqual({
      first: ["Ben BosSalesben@acme.tsetDidn’t arrive"],
      all: [
        "Ben BosSalesben@acme.tsetDidn’t arrive",
        "Ada LundOpsada@acme.testSent",
        "Cas VisserSalescas@acme.testSent",
        // Not out yet, still listed: the admin finds everyone, not only the leads.
        "Eli MaasSaleseli@acme.testNot out yet",
      ],
      found: ["Ada Lund"],
    });
  });

  it("says core's refusal at the address being corrected, and keeps the mail on the list", async () => {
    const fake = fakeOf({
      correct: () => {
        throw onboardingErrors.create("onboarding.invalid");
      },
    });
    await shown(fake);

    await chosen("Ben Bos", "Correct the address");
    await typed('form input[type="email"]', "ben@acme.test");
    await click(found("button", "Send again"));

    expect({
      asked: fake.asked,
      refused: wordsOf(
        found("form", "Correct the address of Ben Bos")
      ).includes("That isn't something the onboarding takes."),
      listed: namesOf("Links"),
    }).toStrictEqual({
      asked: ["correct ben ben@acme.test"],
      refused: true,
      listed: ["Ben Bos"],
    });
  });

  it("sends a corrected address, and the mail leaves what needs the admin", async () => {
    const fake = fakeOf();
    await shown(fake);
    const before = namesOf("Links");

    await chosen("Ben Bos", "Correct the address");
    await typed('form input[type="email"]', "ben@acme.test");
    await click(found("button", "Send again"));
    const links = groupText("Links");

    expect({
      before,
      asked: fake.asked,
      table: document.querySelector('table[aria-label="Links"]'),
      calm: links.includes("Every invitation was delivered."),
      form: document.querySelector('form input[type="email"]'),
    }).toStrictEqual({
      before: ["Ben Bos"],
      asked: ["correct ben ben@acme.test"],
      table: null,
      calm: true,
      form: null,
    });
  });

  it("offers each link only what can be done with it", async () => {
    const fake = byHand([
      link("ada", "Ada Lund", { fresh: true }),
      link("dee", "Dee Koch"),
    ]);
    await shown(fake);
    await click(found("button", "All"));
    await click(found("button", "Actions for Ada Lund"));
    const toSend = menuItems();
    await click(found('[role="menuitem"]', "Copy link"));
    await click(found("button", "Actions for Dee Koch"));

    expect({ toSend, sent: menuItems() }).toStrictEqual({
      toSend: ["Copy link", "Mark as sent"],
      sent: ["Copy link"],
    });
  });

  it("lists the links to send by hand where Grasp sends no mail, and takes one off once marked as sent", async () => {
    const fake = byHand([
      link("ada", "Ada Lund", { fresh: true }),
      link("cas", "Cas Visser", { fresh: true }),
      link("dee", "Dee Koch"),
      link("eli", "Eli Maas", { path: null }),
    ]);
    await shown(fake);
    const before = namesOf("Links", 1);

    await chosen("Ada Lund", "Mark as sent");

    expect({
      before,
      out: groupText("Links").includes("3 of 4 links are out."),
      needs: wordsOf(found("ul", "What needs you")).includes("2 links to send"),
      asked: fake.asked,
      after: namesOf("Links", 1),
    }).toStrictEqual({
      before: ["Ada Lund", "Cas Visser"],
      out: true,
      needs: false,
      asked: ["taken ada"],
      after: ["Cas Visser"],
    });
  });

  it("marks the links ticked as sent in one press", async () => {
    const fake = byHand([
      link("ada", "Ada Lund", { fresh: true }),
      link("cas", "Cas Visser", { fresh: true }),
      link("fay", "Fay Smit", { fresh: true }),
    ]);
    await shown(fake);
    const before = hasButton("Mark selected as sent");

    await click(tickOf("Choose Ada Lund"));
    await click(tickOf("Choose Fay Smit"));
    await click(found("button", "Mark selected as sent"));

    expect({
      before,
      asked: fake.asked,
      after: namesOf("Links", 1),
    }).toStrictEqual({
      before: false,
      asked: ["taken ada,fay"],
      after: ["Cas Visser"],
    });
  });

  it("keeps the links ticked when marking them as sent fails, with why", async () => {
    const fake: Fake = {
      ...byHand([
        link("ada", "Ada Lund", { fresh: true }),
        link("cas", "Cas Visser", { fresh: true }),
      ]),
      taken: () => {
        throw onboardingErrors.create("onboarding.invalid");
      },
    };
    await shown(fake);

    await click(tickOf("Choose Ada Lund"));
    await click(found("button", "Mark selected as sent"));

    expect({
      ticked: tickOf("Choose Ada Lund").getAttribute("aria-checked"),
      again: hasButton("Mark selected as sent"),
      why: groupText("Links").includes(
        "That isn't something the onboarding takes."
      ),
      after: namesOf("Links", 1),
    }).toStrictEqual({
      ticked: "true",
      again: true,
      why: true,
      after: ["Ada Lund", "Cas Visser"],
    });
  });

  it("says a change may have gone through when the connection drops under it: a reminder, a team's links, a corrected address, and reads the page again", async () => {
    const words = "It may have gone through: check before you try again.";
    const fake = fakeOf({ nudge: dropped, open: dropped, correct: dropped });
    await shown(fake);
    const { reads } = fake;

    await click(found('[role="checkbox"]', "Select Sales"));
    await click(found("button", "Send reminder to 1 team"));
    const teams = groupText("Teams");
    const reminder =
      teams.includes(words) && !teams.includes("Sales got no reminder");
    await click(found("button", "Send their links now"));
    await click(found("button", "Send links"));
    const links = wordsOf(await untilShown('[data-slot="toast"]')).includes(
      words
    );
    await chosen("Ben Bos", "Correct the address");
    await typed('form input[type="email"]', "ben@acme.test");
    await click(found("button", "Send again"));

    expect({
      reminder,
      links,
      address: wordsOf(
        found("form", "Correct the address of Ben Bos")
      ).includes(words),
      again: fake.reads - reads,
    }).toStrictEqual({ reminder: true, links: true, address: true, again: 3 });
  });

  it("marks links as sent once more when the connection drops under it, as that is safe twice", async () => {
    let drops = 1;
    const fake: Fake = {
      ...byHand([
        link("ada", "Ada Lund", { fresh: true }),
        link("cas", "Cas Visser", { fresh: true }),
      ]),
      taken: () => {
        if (drops > 0) {
          drops -= 1;
          dropped();
        }
      },
    };
    await shown(fake);

    await chosen("Ada Lund", "Mark as sent");

    expect({ asked: fake.asked, after: namesOf("Links", 1) }).toStrictEqual({
      asked: ["taken ada", "taken ada"],
      after: ["Cas Visser"],
    });
  });

  it("offers no reminder where Grasp sends no email: no ticks to choose teams, and says the reminders are the admin's", async () => {
    await shown(byHand(manyLinks(3)));

    expect({
      send: hasButton("Send reminder"),
      ticks: tableOf("Teams").querySelectorAll('[role="checkbox"]').length,
      said: groupText("Teams").includes(
        "Grasp sends no email here, so you send any reminder yourself."
      ),
      reminder: groupText("Activity").includes("Grasp’s reminder"),
    }).toStrictEqual({ send: false, ticks: 0, said: true, reminder: false });
  });

  it("keeps a link that went out without mail the admin's to send once Grasp sends email, and emails it at their word", async () => {
    const fake = fakeOf({
      campaign: { ...campaign, asks: [] },
      links: [
        link("ada", "Ada Lund", { fresh: true }),
        link("dee", "Dee Koch"),
      ],
    });
    await shown(fake);
    await click(found("button", "All"));
    const statuses = rowsOf("Links");
    // Still to send, so it can be ticked and marked sent, as without mail.
    const tick = tickOf("Choose Ada Lund") instanceof HTMLElement;
    const csv = hasButton("Download CSV");

    await chosen("Ada Lund", "Email their link");
    const said = wordsOf(
      found("form", "Email the link to Ada Lund").closest('[role="dialog"]') ??
        document.body
    );
    await click(found("button", "Send"));

    expect({
      statuses,
      tick,
      csv,
      said: said.includes(
        "Grasp emails their link to this address. Already sent it yourself? Mark it as sent instead."
      ),
      asked: fake.asked,
    }).toStrictEqual({
      statuses: [
        "Choose Ada LundAda LundSalesada@acme.testTo send",
        "Choose Dee KochDee KochSalesdee@acme.testSent",
      ],
      tick: true,
      csv: true,
      said: true,
      asked: ["correct ada ada@acme.test"],
    });
  });

  it("says, where Grasp sends no email, that an address added is only saved and the link goes from the admin", async () => {
    const fake = byHand([link("ada", "Ada Lund", { fresh: true, email: "" })]);
    await shown(fake);

    await chosen("Ada Lund", "Add an address");
    const said = wordsOf(
      found("form", "Add the address of Ada Lund").closest('[role="dialog"]') ??
        document.body
    );
    const save = hasButton("Save");

    expect({
      said: said.includes(
        "Grasp puts it on the staff list. Grasp sends no email here, so their link goes to them from you."
      ),
      save,
      emails: said.includes("emails their link"),
    }).toStrictEqual({ said: true, save: true, emails: false });
  });

  it("pages the links past 25 of them", async () => {
    await shown(byHand(manyLinks(40)));
    const first = namesOf("Links", 1);
    const pages = document.querySelector('nav[aria-label="Pages of links"]');

    expect({
      first: first.length,
      last: first.at(-1),
      pages: pages !== null,
    }).toStrictEqual({ first: 25, last: "Person 24", pages: true });
  });

  it("shows no pages for a short list of links", async () => {
    await shown(byHand(manyLinks(3)));

    expect({
      rows: namesOf("Links", 1).length,
      pages: document.querySelector('nav[aria-label="Pages of links"]'),
    }).toStrictEqual({ rows: 3, pages: null });
  });

  it("says that every invitation was delivered, in place of an empty table, where Grasp emails the links and none failed", async () => {
    await shown(
      fakeOf({
        campaign: { ...campaign, asks: [] },
        links: [link("ada", "Ada Lund")],
      })
    );
    const all = namesOf("Links");

    await click(found("button", "Needs attention"));

    expect({
      all,
      calm: groupText("Links").includes("Every invitation was delivered."),
      table: document.querySelector('table[aria-label="Links"]'),
    }).toStrictEqual({ all: ["Ada Lund"], calm: true, table: null });
  });

  it("shows the plan's facts, and no way to a campaign page", async () => {
    await shown(fakeOf());
    const activity = groupText("Activity");

    expect({
      first: activity.includes("First dayNov 23, 2026"),
      last: activity.includes("Last dayNov 27, 2026"),
      links: activity.includes("LinksEmailed by Grasp, from mail.grasp.test"),
      reminder: activity.includes("Grasp’s reminderOnce, after 3 working days"),
      way: document.querySelector('a[href*="step=listening"]'),
    }).toStrictEqual({
      first: true,
      last: true,
      links: true,
      reminder: true,
      way: null,
    });
  });

  it("says what keeps the links in: the interviews paused, the agreements not in place", async () => {
    await shown(fakeOf({ view: { ...view, paused: true, agreed: false } }));
    const text = pageText();

    expect({
      paused: text.includes("Grasp paused the interviews"),
      agreements: text.includes(
        "Grasp is still putting the agreements in place."
      ),
    }).toStrictEqual({ paused: true, agreements: true });
  });

  it("says when Grasp's email is paused, or today's limit is reached and the rest go tomorrow, and nothing of either otherwise", async () => {
    expect({
      stopped: await mailHeldWords({ kind: "stopped" }),
      limit: await mailHeldWords({ kind: "limit", limit: 1000 }),
      neither: await mailHeldWords(null),
    }).toStrictEqual({
      stopped: { paused: true, limit: false, perDay: false },
      limit: { paused: false, limit: true, perDay: true },
      neither: { paused: false, limit: false, perDay: false },
    });
  });

  it("says there are no interviews yet before the list and the plan are in, with the way to the onboarding", async () => {
    await shown(fakeOf({ campaign: null }));

    expect({
      said: pageText().includes("No interviews yet"),
      way: found("a", "Open the onboarding").getAttribute("href"),
    }).toStrictEqual({ said: true, way: "/setup" });
  });
});
