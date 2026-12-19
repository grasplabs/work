// @vitest-environment happy-dom
import { dayOf } from "@grasp-os/shared/admin/org-record";
import type { OnboardingView, PlanInput } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { media } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import type { Messages } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as stylex from "@stylexjs/stylex";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { datePattern, parseDate } from "@ui-sdk/react/date";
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

import { TopErrorBar } from "../frame/top-error.tsx";
import { messages as dutch } from "../locales/nl/messages.po";
import { dateLocale } from "./date-locale.ts";
import { firstChoice, todayInUtc } from "./send-plan.ts";
import { SetupStepBody } from "./setup-steps.tsx";
import type { SetupData } from "./setup-steps.tsx";
import { steps } from "./setup.ts";
import type { SetupStep } from "./setup.ts";
import { planDraft } from "./visit.ts";

// The team step's plan, as a person in a region of their own types its
// day: read in their order, or refused in words, and what "What happens
// next" says is what core is asked to save, on any clock; and the leads
// and team steps' confirmations, pressed once. Core's answer is faked.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** A Monday: the first links go out tomorrow, Tuesday 24 November. */
const today = "2026-11-23";

/** The year the picker's example is in: this one, on the clock the test runs by. */
const thisYear = new Date().getFullYear();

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
  sendingDomain: "mail.example.test",
  onGo: false,
  review: { differences: [], mapped: 0 },
  directory: null,
  suites: [],
  places: null,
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

/** The browser's own languages, as the page reads them. */
const browserIn = (languages: string[]): void => {
  Object.defineProperty(navigator, "languages", {
    configurable: true,
    get: () => languages,
  });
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
 * The team step (or `step`), on a page in `language` in a browser set to
 * `browser`, showing `given`; what core is asked to save, and how often the
 * leads are confirmed. Read again after a change, core answers once
 * `reread` settles.
 */
const shown = async (
  language: string,
  browser: string[],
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
  browserIn(browser);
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
        <SetupStepBody
          data={given}
          askedFor={0}
          go={() => {}}
          message={null}
          onMessage={() => {}}
          onSettle={() => {}}
          onward={async () => {
            onwards += 1;
            await Promise.resolve();
          }}
          path={steps}
          settled={[]}
          step={step}
          today={on}
        />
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

/** The field named `name`. */
const field = (name: string): HTMLInputElement => {
  const found = document.querySelector(`input[aria-label="${name}"]`);
  if (!(found instanceof HTMLInputElement)) {
    throw new TypeError(`No field ${name}`);
  }
  return found;
};

/** Presses "Other day" under the day's tiles, so the field to type a day in shows. */
const otherDay = async (): Promise<void> => {
  if (document.querySelector('input[aria-label="Other day"]') !== null) {
    return;
  }
  const button = [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === "Other day"
  );
  await act(async () => {
    button?.click();
    await Promise.resolve();
  });
  await settled();
};

/** Types `typed` into the first day's field and leaves it, as a person does. */
const typeDay = async (typed: string): Promise<void> => {
  await otherDay();
  const day = field("Other day");
  await act(async () => {
    day.focus();
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(day, typed);
    day.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    day.blur();
    day.dispatchEvent(new FocusEvent("focusout", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

const sendButton = (): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => each.textContent?.trim() === "Continue"
  );
  if (found === undefined) {
    throw new TypeError("No Continue");
  }
  return found;
};

/** What the step says happens next, under the plan. */
const nextSaid = (): string =>
  [...document.querySelectorAll("output")]
    .map((each) => each.textContent ?? "")
    .find(
      (each) => each.startsWith("Leads get") || each.startsWith("The lead")
    ) ?? "";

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

// Browsers whose first language counts in another calendar. Safari writes
// "en-SA" in the Islamic one ("22/07/1448 AH"), which the picker reads as no day.
const calendars = [["ar-SA"], ["fa-IR"], ["th-TH"], ["ja-JP-u-ca-japanese"]];
const languages = ["en", "nl", "de", "fr", "es"];

describe("the locale a day is typed in", () => {
  it("is the page's language in the browser's region, else its first language's", () => {
    expect({
      uk: dateLocale("en", ["en-GB", "en"]),
      us: dateLocale("en", ["en-US"]),
      onlyEnglish: dateLocale("en", ["en"]),
      dutchFirst: dateLocale("en", ["nl-NL", "en-US"]),
      dutchOnly: dateLocale("en", ["nl-NL"]),
      regionless: dateLocale("en", ["nl"]),
      dutch: dateLocale("nl", ["en-GB", "nl-BE"]),
      german: dateLocale("de", ["de-AT"]),
      nothing: dateLocale("fr", []),
      broken: dateLocale("es", ["not a tag", "es-MX"]),
    }).toStrictEqual({
      uk: "en-GB-u-ca-gregory-nu-latn",
      us: "en-US-u-ca-gregory-nu-latn",
      onlyEnglish: "en-US-u-ca-gregory-nu-latn",
      dutchFirst: "en-US-u-ca-gregory-nu-latn",
      dutchOnly: "en-NL-u-ca-gregory-nu-latn",
      regionless: "en-NL-u-ca-gregory-nu-latn",
      dutch: "nl-BE-u-ca-gregory-nu-latn",
      german: "de-AT-u-ca-gregory-nu-latn",
      nothing: "fr-u-ca-gregory-nu-latn",
      broken: "es-MX-u-ca-gregory-nu-latn",
    });
  });

  it.each(calendars)(
    "is Gregorian in Latin digits with %s first, and its example is read as the day it shows",
    (first) => {
      const read = languages.map((language) => {
        const locale = dateLocale(language, [first, "en-US"]);
        // Named in the locale itself: Node's own data writes "en-SA" in the Gregorian calendar, Safari's doesn't.
        const { calendar, numberingSystem } = new Intl.Locale(locale);
        const { example } = datePattern(locale);
        return { calendar, numberingSystem, day: parseDate(example, locale) };
      });
      expect(read).toStrictEqual(
        languages.map(() => ({
          calendar: "gregory",
          numberingSystem: "latn",
          day: `${thisYear}-12-31`,
        }))
      );
    }
  );
});

// Each region's own order, day first or month first, as typed and as the field writes it back.
const regions = [
  {
    language: "en",
    browser: "en-GB",
    dayFirst: "12/01/2027",
    monthFirst: "01/12/2027",
    reads: "dayFirst",
    hint: `For example 31/12/${thisYear}`,
    // As "What happens next" says it, in the page's language.
    said: "12 Jan 2027",
  },
  {
    language: "en",
    browser: "en-US",
    dayFirst: "12/01/2027",
    monthFirst: "01/12/2027",
    reads: "monthFirst",
    hint: `For example 12/31/${thisYear}`,
    // As "What happens next" says it, in the page's language.
    said: "12 Jan 2027",
  },
  {
    language: "nl",
    browser: "nl-NL",
    dayFirst: "12-01-2027",
    monthFirst: "01-12-2027",
    reads: "dayFirst",
    hint: `For example 31-12-${thisYear}`,
    // As "What happens next" says it, in the page's language.
    said: "12 jan 2027",
  },
  {
    language: "de",
    browser: "de-DE",
    dayFirst: "12.01.2027",
    monthFirst: "01.12.2027",
    reads: "dayFirst",
    hint: `For example 31.12.${thisYear}`,
    // As "What happens next" says it, in the page's language.
    said: "12. Jan. 2027",
  },
  {
    language: "fr",
    browser: "fr-FR",
    dayFirst: "12/01/2027",
    monthFirst: "01/12/2027",
    reads: "dayFirst",
    hint: `For example 31/12/${thisYear}`,
    // As "What happens next" says it, in the page's language.
    said: "12 janv. 2027",
  },
  {
    language: "es",
    browser: "es-ES",
    dayFirst: "12/01/2027",
    monthFirst: "01/12/2027",
    reads: "dayFirst",
    hint: `For example 31/12/${thisYear}`,
    // As "What happens next" says it, in the page's language.
    said: "12 ene 2027",
  },
] as const;

describe("the team step's day, typed", () => {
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

  it.each(regions)(
    "reads $browser's order, says the format, and saves what it says",
    async (region) => {
      const { saved } = await shown(region.language, [region.browser]);
      // Typed in a form it can't read, it says the form it reads.
      await typeDay("soon");
      expect(error()).toContain(region.hint.replace(/^For example /u, ""));
      // 12 January 2027 in this region's order; the other order is 1 December.
      await typeDay(region[region.reads]);
      const said = nextSaid();
      await send();
      expect({
        field: field("Other day").value,
        saved: saved.map((plan) => plan.start),
        said: said.includes(region.said),
      }).toStrictEqual({
        field: region[region.reads],
        saved: ["2027-01-12"],
        said: true,
      });
    }
  );

  it("takes the other order only where it is a day too: 01/12 in the UK is 1 December", async () => {
    const { saved } = await shown("en", ["en-GB"]);
    await typeDay("01/12/2026");
    expect(nextSaid()).toContain("on 1 Dec at 9:00");
    await send();
    expect(saved.map((plan) => plan.start)).toStrictEqual(["2026-12-01"]);
  });

  it("says the day it saves, its year only when it isn't this one", async () => {
    await shown("en", ["en-GB"]);
    expect(nextSaid()).toContain("on 24 Nov at 9:00");
    await typeDay("04/01/2027");
    expect(nextSaid()).toContain("on 4 Jan 2027 at 9:00");
  });

  it("refuses a day typed in another order, says why, and sends nothing until it is put right", async () => {
    const { saved } = await shown("en", ["en-US"]);
    await typeDay("31/12/2026");
    expect({
      error: error(),
      marked: field("Other day").getAttribute("aria-invalid"),
      disabled: sendButton().disabled,
      // What it would have said is still the day before, so it can't be sent with it.
      next: nextSaid().includes("on 24 Nov at 9:00"),
    }).toStrictEqual({
      error: `I can’t plan that day. Type one like 12/31/${thisYear}, from 23 Nov to 23 Nov 2028.`,
      marked: "true",
      disabled: true,
      next: true,
    });
    // Said too: the bar at the top is an alert, which a screen reader says as it appears.
    expect(
      document.querySelector('[data-slot="alert"]')?.getAttribute("role")
    ).toBe("alert");
    await send();
    expect(saved).toStrictEqual([]);

    await typeDay("12/31/2026");
    expect({ error: error(), disabled: sendButton().disabled }).toStrictEqual({
      error: undefined,
      disabled: false,
    });
    await send();
    expect(saved.map((plan) => plan.start)).toStrictEqual(["2026-12-31"]);
  });

  it.each(calendars)(
    "with %s first, shows an example that is taken as typed",
    async (first) => {
      const { saved } = await shown("en", [first]);
      await typeDay("soon");
      const hint = /like (?<example>\S+),/u.exec(error() ?? "")?.groups
        ?.example;
      await typeDay(hint ?? "");
      expect(error()).toBeUndefined();
      await send();
      expect(saved.map((plan) => plan.start)).toStrictEqual([
        `${thisYear}-12-31`,
      ]);
    }
  );

  it("refuses a day more than two years ahead, and says which days it takes", async () => {
    const { saved } = await shown("en", ["en-GB"]);
    await typeDay("24/11/2028");
    expect({
      error: error(),
      disabled: sendButton().disabled,
    }).toStrictEqual({
      error: `I can’t plan that day. Type one like 31/12/${thisYear}, from 23 Nov to 23 Nov 2028.`,
      disabled: true,
    });
    await typeDay("23/11/2028");
    expect(error()).toBeUndefined();
    await send();
    expect(saved.map((plan) => plan.start)).toStrictEqual(["2028-11-23"]);
  });

  it("refuses a day before today, and text that is no day at all", async () => {
    await shown("en", ["en-GB"]);
    await typeDay("20/11/2026");
    expect(sendButton().disabled).toBeTruthy();
    await typeDay("soon");
    expect(sendButton().disabled).toBeTruthy();
    await typeDay("25/11/2026");
    expect(sendButton().disabled).toBeFalsy();
  });
});

/** The step's main button, by its words (busy, it holds them for each state it can show). */
const button = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    each.textContent?.trim().startsWith(words)
  );

const press = async (words: string): Promise<void> => {
  await act(async () => {
    button(words)?.click();
    await Promise.resolve();
  });
  await settled();
};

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
    const { confirmed } = await shown("en", ["en-GB"], {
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
    },
  ],
});

/** Whether the step offers a day to pick. */
const dayOffered = () =>
  button("Other day") !== undefined ||
  document.querySelector('input[aria-label="Other day"]') !== null;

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
    const { saved } = await shown("en", ["en-GB"], { given: withLegal });
    const offered = ["Sales", "Ops", "Legal"].map(
      (name) => button(name) !== undefined
    );
    await press("Ops");
    const said = nextSaid();
    await press("Continue");

    expect({
      offered,
      said: said.endsWith("Ops gets no link yet."),
      later: saved[0]?.later,
    }).toStrictEqual({
      offered: [true, true, false],
      said: true,
      later: { ops: null },
    });
  });

  it("goes on saving nothing where the plan is as it was saved, though its first day has passed", async () => {
    // Saved last week, its links held back by the agreements: core refuses a first day in the past.
    const planned: SetupData = {
      ...data,
      view: { ...view, plan: { start: "2026-11-16", days: 14 } },
    };
    const { saved, wentOn } = await shown("en", ["en-GB"], {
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
    const { saved, wentOn } = await shown("en", ["en-GB"], {
      given: toldFrom("2026-11-16"),
    });
    const says = document.body.textContent?.includes(
      "The interview links have gone out, so their day can’t be changed anymore. You can still copy your message to the team. Ops follows later, on a day you plan with Grasp’s team."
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

  it("still offers the day on the first day itself, links out, as core takes a plan from today", async () => {
    await shown("en", ["en-GB"], { given: toldFrom(today) });
    expect({
      offered: dayOffered(),
      fixed: document.body.textContent?.includes("can’t be changed anymore"),
    }).toStrictEqual({ offered: true, fixed: false });
  });

  it("stays busy until every step reads what core now has, so a second press sends nothing more", async () => {
    const { promise: reread, resolve: answered } =
      Promise.withResolvers<boolean>();
    const { saved } = await shown("en", ["en-GB"], { reread });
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
// day the field takes is one core takes, and "What happens next" says the
// day that is sent.
const clocks = [
  {
    zone: "America/Los_Angeles",
    // 17:21 on Monday 23 November there; the 24th in UTC.
    at: "2026-11-24T01:21:00Z",
    browser: "en-US",
    before: "11/23/2026",
    earliest: "11/24/2026",
    day: "2026-11-24",
    said: "on 24 Nov at 9:00",
  },
  {
    zone: "Pacific/Auckland",
    // 9:00 on Wednesday 25 November there; still the 24th in UTC.
    at: "2026-11-24T20:00:00Z",
    browser: "en-NZ",
    before: "23/11/2026",
    earliest: "24/11/2026",
    day: "2026-11-24",
    said: "on 24 Nov at 9:00",
  },
  {
    zone: "Europe/Amsterdam",
    // Midday on Monday 23 November there and in UTC.
    at: "2026-11-23T11:00:00Z",
    browser: "nl-NL",
    before: "22-11-2026",
    earliest: "23-11-2026",
    day: "2026-11-23",
    said: "on 23 Nov at 9:00",
  },
] as const;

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
    "in $zone, is one core takes, and is said as the day sent",
    async (clock) => {
      process.env.TZ = clock.zone;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(clock.at));
      const { saved } = await shown("en", [clock.browser], {
        on: todayInUtc(),
      });
      await typeDay(clock.before);
      const refused = sendButton().disabled;
      await typeDay(clock.earliest);
      const said = nextSaid();
      await send();
      expect({
        refused,
        error: error(),
        said: said.includes(clock.said),
        saved: saved.map((plan) => plan.start),
        // Core's own rule (onboarding/rpc.ts, savePlan): no start before today in UTC.
        taken: saved.every(
          (plan) => plan.start >= dayOf(new Date().toISOString())
        ),
      }).toStrictEqual({
        refused: true,
        error: undefined,
        said: true,
        saved: [clock.day],
        taken: true,
      });
    }
  );

  // As the admin's journey types it (e2e/admin-journey.e2e.ts): a person in
  // the UK types the page's today, day first. Taken at every hour of the
  // 24th, the merge queue's 03:08 among them, wherever the device is: the
  // field's first day and the day typed are both the UTC day.
  const hours = [
    "UTC",
    "Europe/London",
    "America/Los_Angeles",
    "Pacific/Auckland",
  ].flatMap((where) =>
    Array.from({ length: 24 }, (_, hour) => ({
      zone: where,
      at: `2026-11-24T${String(hour).padStart(2, "0")}:08:00Z`,
    }))
  );

  it.each(hours)(
    "in $zone at $at, takes today typed as in the UK",
    async (clock) => {
      process.env.TZ = clock.zone;
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(new Date(clock.at));
      const on = todayInUtc();
      const { saved } = await shown("en", ["en-GB"], { on });
      const [year, month, date] = on.split("-");
      await typeDay(`${date}/${month}/${year}`);
      const said = nextSaid();
      await send();
      expect({
        on,
        error: error(),
        marked: field("Other day").getAttribute("aria-invalid"),
        said: said.includes("on 24 Nov at 9:00"),
        saved: saved.map((plan) => plan.start),
      }).toStrictEqual({
        on: "2026-11-24",
        error: undefined,
        marked: null,
        said: true,
        saved: ["2026-11-24"],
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

/** What "What happens next" says under the plan. */
const summary = (): string =>
  document.querySelector("output")?.textContent?.trim() ?? "";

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

  it("says everyone taking part gets their link on the day, never that leads go first", async () => {
    await shown("en", ["en-GB"], { given: leaderless(data) });
    const everyone = summary();
    await press("Ops");
    const held = summary();
    expect({ everyone, held }).toStrictEqual({
      everyone: "Everyone taking part gets their link on 24 Nov at 9:00.",
      held: "Everyone taking part in 1 team gets their link on 24 Nov at 9:00. Ops gets no link yet.",
    });
  });

  it("still says the leads go first where a team that goes has one", async () => {
    await shown("en", ["en-GB"]);
    expect(summary()).toBe(
      "Leads get their link on 24 Nov at 9:00. Everyone else right after their lead has talked to me."
    );
  });
});

// The classes StyleX gives a Lead mark resting quieter, and one hidden under a pointer that hovers:
// atomic, so the same whichever file asks for them.
const resting = stylex.create({
  quiet: { opacity: 0.6 },
  hidden: { opacity: { default: null, [media.hover]: { default: 0 } } },
});
const quietClass = stylex.props(resting.quiet).className ?? "";
const hiddenClass = stylex.props(resting.hidden).className ?? "";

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

  it("counts who takes part in Dutch as one person or many, and calls a lead a teamleider throughout", async () => {
    await shown("nl", ["nl-NL"], {
      step: "leads",
      given: justAna,
      messages: dutch,
    });
    const text = document.body.textContent ?? "";
    expect({
      one: text.includes("1 van 1 doet mee"),
      many: text.includes("1 van 1 doen mee"),
      teamleider: text.includes(
        "Markeer per team de teamleider: teamleiders worden eerst geïnterviewd."
      ),
      leidinggevende: text.includes("leidinggevende"),
    }).toStrictEqual({
      one: true,
      many: false,
      teamleider: true,
      leidinggevende: false,
    });
  });

  it("shows an unmarked Lead at rest, quieter, with a pointer that hovers or without", async () => {
    await shown("en", ["en-GB"], { step: "leads", given: justAna });
    const mark = document.querySelector('[aria-label="Ana leads the team"]');
    const classes = mark?.parentElement?.classList;
    expect({
      quiet: classes?.contains(quietClass),
      hidden: classes?.contains(hiddenClass),
    }).toStrictEqual({ quiet: true, hidden: false });
  });
});
