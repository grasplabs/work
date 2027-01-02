// @vitest-environment happy-dom
import { dayOf } from "@grasp-os/shared/admin/org-record";
import type { OnboardingView, PlanInput } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { i18n } from "@lingui/core";
import type { Messages } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, useState } from "react";
import type { ComponentProps } from "react";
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

import { TopErrorBar } from "../frame/top-error.tsx";
import { messages as dutch } from "../locales/nl/messages.po";
import { firstChoice, momentOf, todayInUtc } from "./send-plan.ts";
import { SetupCard } from "./setup-card.tsx";
import { planDraft } from "./setup-drafts.ts";
import { SetupStepBody } from "./setup-steps.tsx";
import type { SetupData } from "./setup-steps.tsx";
import { steps } from "./setup.ts";
import type { SetupStep } from "./setup.ts";

// The team step's plan: the day is picked from a week's tiles, none of them
// a day core refuses, and what the step says comes of it is what core is
// asked to save, on any clock; the message to the team names that day; and
// the leads and team steps' confirmations, pressed once. Core's answer is
// faked.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A Monday: the first links go out tomorrow, Tuesday 24 November. */
const today = "2026-11-23";

const view: OnboardingView = {
  roster: {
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
  },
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

const data: SetupData = {
  admin: "Ada",
  company: null,
  view,
  links: [],
  documents: [],
  onGo: false,
  directory: null,
  suites: [],
  choices: noChoices,
  signIn: ["microsoft"],
  ai: null,
  identity: {
    userId: "ada",
    email: "ada@acme.test",
    name: "Ada",
    role: "admin",
    teams: [],
    staff: false,
    expiresAt: "2026-11-24T00:00:00Z",
  },
};

let root: Root | undefined;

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

/** The step with the message to the team as the page keeps it. */
const WithMessage = (
  props: Omit<ComponentProps<typeof SetupStepBody>, "message" | "onMessage">
) => {
  const [message, setMessage] = useState<string | null>(null);
  return <SetupStepBody {...props} message={message} onMessage={setMessage} />;
};

/**
 * The team step (or `step`), on a page in `language`, showing `given`; what core is asked to save, and how often the
 * leads are confirmed. Read again after a change, core answers once
 * `reread` settles.
 */
const shown = async (
  language: string,
  {
    step = "team",
    given = data,
    reread,
    on = today,
    messages = {},
  }: {
    step?: SetupStep;
    given?: SetupData;
    reread?: Promise<unknown>;
    on?: string;
    /** The page's catalog: none reads the English in the code. */
    messages?: Messages;
  } = {}
): Promise<{
  saved: PlanInput[];
  confirmed: () => number;
  wentOn: () => number;
}> => {
  i18n.loadAndActivate({ locale: language, messages });
  const saved: PlanInput[] = [];
  let confirms = 0;
  let onwards = 0;
  let loads = 0;
  const core = {
    withSession: async <T,>(
      action: (session: {
        onboarding: {
          savePlan: (plan: PlanInput) => Promise<OnboardingView>;
          confirmRoster: () => Promise<OnboardingView>;
        };
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        onboarding: {
          savePlan: async (plan) => {
            saved.push(plan);
            return await Promise.resolve(view);
          },
          confirmRoster: async () => {
            confirms += 1;
            return await Promise.resolve(view);
          },
        },
      }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      loader: async () => {
        loads += 1;
        if (loads > 1) {
          await reread;
        }
      },
      component: () => (
        <SetupCard back={false} place="beside">
          <WithMessage
            data={given}
            askedFor={0}
            go={() => {}}
            onward={async () => {
              onwards += 1;
              await Promise.resolve();
            }}
            path={steps}
            step={step}
            today={on}
          />
        </SetupCard>
      ),
    }),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
        <TopErrorBar />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return { saved, confirmed: () => confirms, wentOn: () => onwards };
};

/** Every day the week shows, by its name, and whether it can be picked. */
const days = (): Record<string, boolean> =>
  Object.fromEntries(
    [
      ...document.querySelectorAll<HTMLButtonElement>(
        "fieldset button[aria-label]"
      ),
    ].map((each) => [each.getAttribute("aria-label") ?? "", !each.disabled])
  );

/** The day that is picked, by its name. */
const picked = (): string | null =>
  document
    .querySelector("fieldset button[aria-label][aria-pressed=true]")
    ?.getAttribute("aria-label") ?? null;

const sendButton = (): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === "Continue"
  );
  if (found === undefined) {
    throw new TypeError("No Continue");
  }
  return found;
};

/** What the step says happens next, under the plan: each line's when, and what. */
const nextSaid = (): string[] =>
  [...document.querySelectorAll("output li")].map((each) =>
    [...each.children].map((part) => part.textContent ?? "").join(": ")
  );

const send = async (): Promise<void> => {
  await act(async () => {
    sendButton().click();
    await Promise.resolve();
  });
  await settled();
};

/** The text of the error the bar at the top says, if it says one: every error in the setup is said there. */
const error = (): string | undefined =>
  document
    .querySelector(
      '[data-slot="top-error"]:not([inert]) [data-slot="alert-description"]'
    )
    ?.textContent?.trim();

/** A button, by its name or the words it starts with (busy, it holds them for each state it can show). */
const button = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === words ||
      each.textContent?.trim().startsWith(words)
  );

const press = async (words: string): Promise<void> => {
  const found = button(words);
  if (found === undefined) {
    throw new Error(`No button "${words}"`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settled();
};

/** The message to the team, opened from the step and closed again. */
const note = async (): Promise<string> => {
  await press("Tell your team first");
  const written = document.querySelector("textarea")?.value ?? "";
  await press("Done");
  return written;
};

describe("the team step's day", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    i18n.loadAndActivate({ locale: "en", messages: {} });
    // What one test chose is no draft of the next one's.
    planDraft.keep("forgotten", firstChoice(today));
  });

  it("starts on the next working day, and saves and says the one picked instead", async () => {
    const { saved } = await shown("en");
    const before = { picked: picked(), said: nextSaid(), note: await note() };
    await press("Thursday, November 26");
    const said = nextSaid();
    const told = await note();
    await send();
    expect({
      before: {
        picked: before.picked,
        said: before.said,
        note: before.note.includes("on Tuesday, November 24 the first of you"),
      },
      said,
      // The message to the team names the day as it is picked.
      note: told.includes("on Thursday, November 26 the first of you"),
      saved: saved.map((plan) => plan.start),
    }).toStrictEqual({
      before: {
        picked: "Tuesday, November 24",
        said: ["Tuesday, November 24 at 09:00: 2 team leads get their link"],
        note: true,
      },
      said: ["Thursday, November 26 at 09:00: 2 team leads get their link"],
      note: true,
      saved: ["2026-11-26"],
    });
  });

  it("names the day picked last wherever it stands in a message they changed themselves", async () => {
    await shown("en");
    await press("Tell your team first");
    const field = document.querySelector("textarea");
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLTextAreaElement.prototype,
        "value"
      )?.set?.call(
        field,
        `${field?.value ?? ""} See you then!\uE000 So Tuesday, November 24 it is.`
      );
      field?.dispatchEvent(new Event("input", { bubbles: true }));
      await Promise.resolve();
    });
    await settled();
    await press("Done");
    await press("Thursday, November 26");
    const told = await note();
    expect({
      day: told.includes("on Thursday, November 26 the first of you"),
      before: told.includes("November 24"),
      theirs: told.includes("See you then! So Thursday, November 26 it is."),
    }).toStrictEqual({ day: true, before: false, theirs: true });
  });

  it("offers a later week, its year only when it isn't this one, and never a week gone", async () => {
    const { saved } = await shown("en");
    const first = button("A week earlier")?.disabled;
    for (const _ of [1, 2, 3, 4, 5, 6]) {
      // oxlint-disable-next-line no-await-in-loop -- one press after another, as a person does
      await press("A week later");
    }
    const week = days();
    await press("Monday, January 4, 2027");
    await send();
    expect({
      first,
      week,
      back: button("A week earlier")?.disabled,
      saved: saved.map((plan) => plan.start),
    }).toStrictEqual({
      first: true,
      week: {
        "Monday, January 4, 2027": true,
        "Tuesday, January 5, 2027": true,
        "Wednesday, January 6, 2027": true,
        "Thursday, January 7, 2027": true,
        "Friday, January 8, 2027": true,
      },
      back: false,
      saved: ["2027-01-04"],
    });
  });

  it("opens on the week of the day picked before", async () => {
    await shown("en", {
      given: {
        ...data,
        view: { ...view, plan: { start: "2026-12-16", days: 14 } },
      },
    });
    expect({
      picked: picked(),
      back: button("A week earlier")?.disabled,
    }).toStrictEqual({ picked: "Wednesday, December 16", back: false });
  });

  it("shows the days that have passed, out of reach", async () => {
    await shown("en", { on: "2026-11-25" });
    expect(days()).toStrictEqual({
      "Monday, November 23": false,
      "Tuesday, November 24": false,
      "Wednesday, November 25": true,
      "Thursday, November 26": true,
      "Friday, November 27": true,
    });
  });
});

describe("the leads step's confirmation", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("stays busy until every step reads what core now has, so a second press confirms nothing more", async () => {
    const { promise: reread, resolve: answered } =
      Promise.withResolvers<boolean>();
    const { confirmed } = await shown("en", {
      step: "leads",
      given: data,
      reread,
    });
    await press("Continue");
    expect({
      busy: button("Continue")?.getAttribute("aria-busy"),
      confirmed: confirmed(),
    }).toStrictEqual({ busy: "true", confirmed: 1 });
    await press("Continue");
    expect(confirmed()).toBe(1);
    await act(async () => {
      answered(true);
      await Promise.resolve();
    });
    await settled();
    expect(confirmed()).toBe(1);
  });
});

/** The setup with Ana's link out, under a plan from `start` that holds Ops back with no day. */
const toldFrom = (start: string): SetupData => ({
  ...data,
  view: { ...view, plan: { start, days: 14, later: { ops: null } } },
  links: [
    {
      person: "ana",
      name: "Ana",
      team: "Sales",
      email: "ana@acme.test",
      path: "/interview",
      fresh: false,
      mailFailed: false,
      resends: false,
    },
  ],
});

/** Nine in the morning on `day`, on this device's clock. */
const moment = (day: string) => momentOf(day, "09:00") ?? "";

/** Whether the step offers a day to pick. */
const dayOffered = () => Object.keys(days()).length > 0;

describe("the team step's confirmation", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    planDraft.keep("forgotten", firstChoice(today));
  });

  it("offers to hold back only the teams that take part, and sends a team held back with no moment of its own, saying it gets no link yet", async () => {
    const withLegal: SetupData = {
      ...data,
      view: {
        ...view,
        roster: {
          teams: [
            ...(view.roster?.teams ?? []),
            // Doesn't take part.
            { id: "legal", name: "Legal", lead: null, does: "", off: true },
          ],
          people: [
            ...(view.roster?.people ?? []),
            {
              id: "kai",
              name: "Kai",
              email: "kai@acme.test",
              team: "legal",
              title: "",
              away: false,
            },
          ],
        },
      },
    };
    const { saved } = await shown("en", { given: withLegal });
    await press("Start with some of the teams");
    const offered = ["Sales", "Ops", "Legal"].map(
      (name) => button(name) !== undefined
    );
    await press("Ops");
    const said = nextSaid();
    await press("Continue");

    expect({
      offered,
      said: said.at(-1),
      later: saved[0]?.later,
    }).toStrictEqual({
      offered: [true, true, false],
      said: "Later: Ops, on a day you plan with Grasp’s team",
      later: { ops: null },
    });
  });

  it("goes on saving nothing where the plan is as it was saved, though its first day has passed", async () => {
    // Saved last week, its links held back by the agreements: core refuses a first day in the past.
    const planned: SetupData = {
      ...data,
      view: { ...view, plan: { start: "2026-11-16", days: 14 } },
    };
    const { saved, wentOn } = await shown("en", {
      given: planned,
    });
    await press("Continue");
    expect({ saved, wentOn: wentOn(), error: error() }).toStrictEqual({
      saved: [],
      wentOn: 1,
      error: undefined,
    });
  });

  it("says the day can't change once a link went out and the day passed, that a team held back gets its day with Grasp, offers none to pick, and goes on saving nothing", async () => {
    const { saved, wentOn } = await shown("en", {
      given: toldFrom("2026-11-16"),
    });
    const says = document.body.textContent?.includes(
      "The first invitations went out on Monday, November 16 at 09:00, so that day can’t be changed anymore. Ops follows later, on a day you plan with Grasp’s team."
    );
    const offered = dayOffered();
    await press("Continue");
    expect({ says, offered, saved, wentOn: wentOn() }).toStrictEqual({
      says: true,
      offered: false,
      saved: [],
      wentOn: 1,
    });
  });

  it("keeps the day fixed without claiming delivery when issued links are still unsent, preserving holds and saving nothing", async () => {
    const told = toldFrom("2026-11-16");
    const { saved, wentOn } = await shown("en", {
      given: {
        ...told,
        links: told.links.map((link) => ({
          ...link,
          fresh: true,
          mailFailed: true,
        })),
      },
    });
    const text = document.body.textContent ?? "";
    const offered = dayOffered();
    await press("Continue");
    expect({
      claimedSent: text.includes("went out"),
      explains: text.includes(
        "The first invitations were already prepared for Monday, November 16 at 09:00, so that day can’t be changed anymore. Send any outstanding links or fix failed email addresses on the Interviews page. Ops follows later, on a day you plan with Grasp’s team."
      ),
      offered,
      saved,
      wentOn: wentOn(),
    }).toStrictEqual({
      claimedSent: false,
      explains: true,
      offered: false,
      saved: [],
      wentOn: 1,
    });
  });

  it("offers the next working day where the one picked passed and its links go again, at the same hour, the teams held back still held", async () => {
    const told = toldFrom("2026-11-16");
    const at = momentOf("2026-11-16", "14:30") ?? undefined;
    const { saved } = await shown("en", {
      given: {
        ...told,
        view: {
          ...told.view,
          plan: { start: "2026-11-16", days: 14, at, later: { ops: null } },
        },
        links: told.links.map((link) => ({
          ...link,
          fresh: true,
          mailFailed: true,
          resends: true,
        })),
      },
    });
    const says = document.body.textContent?.includes(
      "Your day has passed and nothing was sent. Pick a new one."
    );
    const offered = picked();
    await press("Continue");
    expect({ says, offered, saved }).toStrictEqual({
      says: true,
      offered: "Tuesday, November 24",
      saved: [
        {
          start: "2026-11-24",
          days: 14,
          at: momentOf("2026-11-24", "14:30"),
          later: { ops: null },
        },
      ],
    });
  });

  it("says which links are still theirs to send where some go again on a new day, the day still offered", async () => {
    const told = toldFrom("2026-11-16");
    const [ana] = told.links;
    if (ana === undefined) {
      throw new Error("No link");
    }
    const failed = { ...ana, fresh: true, mailFailed: true };
    await shown("en", {
      given: {
        ...told,
        links: [
          { ...failed, resends: true },
          // The address refused it.
          { ...failed, person: "bo", name: "Bo", team: "Ops" },
        ],
      },
    });
    const words =
      "Your day has passed and nothing was sent. Pick a new one. A few links are yours to send, on the Interviews page.";
    expect({
      says: document.body.textContent?.includes(words),
      offered: dayOffered(),
    }).toStrictEqual({ says: true, offered: true });
  });

  it("shows each team held back at its own moment, and moves along only the one a later first day comes after", async () => {
    const given: SetupData = {
      ...data,
      view: {
        ...view,
        plan: {
          start: "2026-11-24",
          days: 14,
          at: moment("2026-11-24"),
          later: { ops: moment("2026-11-25") },
        },
      },
    };
    const { saved } = await shown("en", { given });
    const before = nextSaid().at(-1);
    await press("Thursday, November 26");
    const after = nextSaid().at(-1);
    await press("Continue");
    expect({ before, after, later: saved[0]?.later }).toStrictEqual({
      before: "Wednesday, November 25 at 09:00: Ops",
      after: "Friday, November 27 at 09:00: Ops",
      later: { ops: moment("2026-11-27") },
    });
  });

  it("preserves held teams and the chosen hour when picking a new day for a past plan with no links", async () => {
    const at = momentOf("2026-11-16", "14:30") ?? undefined;
    const planned: SetupData = {
      ...data,
      view: {
        ...view,
        plan: { start: "2026-11-16", days: 14, at, later: { ops: null } },
      },
      links: [],
    };
    const { saved } = await shown("en", { given: planned });
    await press("Thursday, November 26");
    await press("Continue");
    expect({
      start: saved[0]?.start,
      at: saved[0]?.at,
      later: saved[0]?.later,
    }).toStrictEqual({
      start: "2026-11-26",
      at: momentOf("2026-11-26", "14:30"),
      later: { ops: null },
    });
  });

  it("still offers the day on the first day itself, links out, as core takes a plan from today", async () => {
    await shown("en", { given: toldFrom(today) });
    expect({
      offered: dayOffered(),
      fixed: document.body.textContent?.includes("can’t be changed anymore"),
    }).toStrictEqual({ offered: true, fixed: false });
  });

  it("stays busy until every step reads what core now has, so a second press sends nothing more", async () => {
    const { promise: reread, resolve: answered } =
      Promise.withResolvers<boolean>();
    const { saved } = await shown("en", { reread });
    await press("Continue");
    expect({
      busy: button("Continue")?.getAttribute("aria-busy"),
      saved: saved.length,
    }).toStrictEqual({ busy: "true", saved: 1 });
    await press("Continue");
    expect(saved).toHaveLength(1);
    await act(async () => {
      answered(true);
      await Promise.resolve();
    });
    await settled();
    expect({
      busy: button("Continue")?.getAttribute("aria-busy") ?? null,
      saved: saved.length,
    }).toStrictEqual({ busy: null, saved: 1 });
  });
});

// Where it is already another day than in UTC, or the same one: the first
// day offered is one core takes, and the step says the day that is sent.
// Either side of the UTC day's ends, and of midnight where the device is.
const clocks = [
  { where: "UTC", at: [0, 3, 23] },
  { where: "Europe/Amsterdam", at: [0, 3, 23] },
  { where: "America/Los_Angeles", at: [0, 3, 7, 8, 23] },
  { where: "Pacific/Auckland", at: [0, 3, 10, 11, 23] },
].flatMap(({ where, at }) =>
  at.map((hour) => ({
    zone: where,
    at: `2026-11-24T${String(hour).padStart(2, "0")}:08:00Z`,
  }))
);

describe("the team step's first day, on the device's clock", () => {
  const zone = process.env.TZ;

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
    if (zone === undefined) {
      delete process.env.TZ;
    } else {
      process.env.TZ = zone;
    }
    planDraft.keep("forgotten", firstChoice(today));
  });

  it.each(clocks)(
    "in $zone at $at, is one core takes, and is said as the day sent",
    async (clock) => {
      process.env.TZ = clock.zone;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(clock.at));
      const { saved } = await shown("en", { on: todayInUtc() });
      const offered = days();
      await press("Tuesday, November 24");
      const said = nextSaid();
      await send();
      expect({
        before: offered["Monday, November 23"],
        said: said[0]?.startsWith("Tuesday, November 24 at 09:00: "),
        saved: saved.map((plan) => plan.start),
        // Core's own rule (onboarding/rpc.ts, savePlan): no start before today in UTC.
        taken: saved.every(
          (plan) => plan.start >= dayOf(new Date().toISOString())
        ),
      }).toStrictEqual({
        before: false,
        said: true,
        saved: ["2026-11-24"],
        taken: true,
      });
    }
  );
});

/** The voice refused, as when it can't be reached: no line goes out to be spoken. */
const voiceRefused = (): void => {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        await Promise.resolve(
          Response.json(
            { code: "speech.failed", message: "Not here" },
            { status: 503 }
          )
        )
    )
  );
};

/** `given` with no team's lead marked: every team taking part, nobody leading it. */
const leaderless = (given: SetupData): SetupData => ({
  ...given,
  view: {
    ...given.view,
    roster: {
      teams: (given.view.roster?.teams ?? []).map((team) => ({
        ...team,
        lead: null,
      })),
      people: given.view.roster?.people ?? [],
    },
  },
});

describe("the team step's next, with no lead marked", () => {
  beforeEach(voiceRefused);

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    planDraft.keep("forgotten", firstChoice(today));
    vi.unstubAllGlobals();
  });

  it("says everyone taking part gets their link on the day, never that leads go first, and updates the message when a team is held", async () => {
    await shown("en", { given: leaderless(data) });
    const everyone = nextSaid();
    const noteAll = await note();
    await press("Start with some of the teams");
    await press("Ops");
    const held = nextSaid();
    const noteHeld = await note();
    expect({
      everyone,
      held,
      allOnDayOne: noteAll.includes(
        "on Tuesday, November 24 you’ll get a personal link"
      ),
      firstWaveOnly: noteHeld.includes(
        "on Tuesday, November 24 the first of you will get a personal link"
      ),
    }).toStrictEqual({
      everyone: ["Tuesday, November 24 at 09:00: 2 people get their link"],
      held: [
        "Tuesday, November 24 at 09:00: 1 person gets their link",
        "Later: Ops, on a day you plan with Grasp’s team",
      ],
      allOnDayOne: true,
      firstWaveOnly: true,
    });
  });

  it("still says the leads go first where a team that goes has one", async () => {
    await shown("en");
    expect(nextSaid()).toStrictEqual([
      "Tuesday, November 24 at 09:00: 2 team leads get their link",
    ]);
  });
});

/** One team of one, Ana, with no lead marked. */
const justAna: SetupData = {
  ...data,
  view: {
    ...view,
    roster: {
      teams: [{ id: "sales", name: "Sales", lead: null, does: "", off: false }],
      people: (view.roster?.people ?? []).filter(({ id }) => id === "ana"),
    },
  },
};

describe("the leads step's list", () => {
  beforeEach(voiceRefused);

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    i18n.loadAndActivate({ locale: "en", messages: {} });
    vi.unstubAllGlobals();
  });

  it("counts who it talks to in Dutch as one person or many, and calls a lead a teamleider", async () => {
    await shown("nl", { step: "leads", given: justAna, messages: dutch });
    const one = document.body.textContent?.includes(
      "Ik ga 1 persoon interviewen"
    );
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown("nl", { step: "leads", given: data, messages: dutch });
    expect({
      one,
      many: document.body.textContent?.includes("Ik ga 2 mensen interviewen"),
    }).toStrictEqual({ one: true, many: true });
  });
});
