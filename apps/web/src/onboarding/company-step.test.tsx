// @vitest-environment happy-dom

import { rosterSchema } from "@grasp-os/shared/onboarding";
import type { OnboardingView, RosterInput } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { wait as waitMs } from "../core/core.ts";
import { TopErrorBar } from "../frame/top-error.tsx";
import { stopSpeaking, useVoice } from "../voice/voice.ts";
import { wait } from "./pixel-cursor.tsx";
import { SetupCard } from "./setup-card.tsx";
import { SetupStepBody } from "./setup-steps.tsx";
import type { SetupData } from "./setup-steps.tsx";
import { steps } from "./setup.ts";

// What Stephen says on the staff step, on the page's clock: the line it
// opens with as it arrives, once, and when a staff list is kept before he
// gets to it, only that he has it, before the step goes on. The voice is
// refused, as when it can't be reached, so each line is read silently, in
// the time it takes; core's answers are faked.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const gotIt = "Good, now I have a clear picture of who works where.";

const view: OnboardingView = {
  roster: null,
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
  company: "Acme",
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

/** Every line Stephen began saying, in order, as the voice shows it. */
const said: string[] = [];

/** Notes each line the voice begins. */
const Heard = () => {
  const { line } = useVoice();
  useEffect(() => {
    if (line !== null) {
      said.push(line.text);
    }
  }, [line]);
  return null;
};

let root: Root | undefined;

/**
 * The staff step, showing `given`, on the page's clock (faked, so the test
 * goes on it); what core was asked to keep, how often the step went on,
 * and a way to read the page again, which draws the step anew.
 */
const shown = async (
  given: SetupData,
  {
    at = "/",
    readDirectory = async () =>
      await Promise.reject(new Error("No directory here")),
    connect = async () => await Promise.reject(new Error("No sign-in here")),
    speechMs = 0,
    saveRoster = async (roster) =>
      await Promise.resolve({ ...view, roster: rosterSchema.parse(roster) }),
  }: {
    /** Where the page opens: back from a sign-in, the connection in its address. */
    at?: string;
    /** What core answers when asked to read the directory. */
    readDirectory?: () => Promise<never>;
    /** What core answers when asked for a directory sign-in's address, by its suite. */
    connect?: (suite: string) => Promise<{ url: string }>;
    /** How long the voice takes to answer. */
    speechMs?: number;
    /** What core answers when asked to keep a staff list. */
    saveRoster?: (roster: RosterInput) => Promise<OnboardingView>;
  } = {}
): Promise<{
  kept: RosterInput[];
  onward: () => number;
  drawAgain: () => Promise<void>;
  address: () => string;
  held: () => number;
}> => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
  });
  // The voice refused, as when it can't be reached: each line read silently.
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      await waitMs(speechMs);
      return Response.json(
        { code: "speech.failed", message: "Not here" },
        { status: 503 }
      );
    })
  );
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const kept: RosterInput[] = [];
  let onwards = 0;
  let held = 0;
  const core = {
    holdHeartbeat: () => {
      held += 1;
      return () => {
        held -= 1;
      };
    },
    withSession: async <T,>(
      action: (session: {
        onboarding: {
          saveRoster: (roster: RosterInput) => Promise<OnboardingView>;
          readDirectory: () => Promise<never>;
          readDirectoryAccount: (connection: string) => Promise<never>;
          connectDirectory: (suite: string) => Promise<{ url: string }>;
          connectOtherDirectory: (suite: string) => Promise<{ url: string }>;
        };
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        onboarding: {
          saveRoster: async (roster) => {
            kept.push(roster);
            return await saveRoster(roster);
          },
          readDirectory,
          readDirectoryAccount: async () => await readDirectory(),
          connectDirectory: connect,
          connectOtherDirectory: connect,
        },
      }),
  };
  const page = () => (
    <SetupCard back={false} place="beside">
      <SetupStepBody
        data={given}
        askedFor={0}
        go={() => {}}
        message={null}
        onMessage={() => {}}
        onward={async () => {
          onwards += 1;
          await Promise.resolve();
        }}
        path={steps}
        step="company"
        today="2026-11-23"
      />
    </SetupCard>
  );
  const router = createRouter({
    routeTree: createRootRoute({ component: page }),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { core },
  });
  const tree = () => (
    <I18nProvider i18n={i18n}>
      {/* The bar at the top, as the setup's frame shows it, with what went wrong. */}
      <TopErrorBar />
      <RouterProvider router={router} />
      <Heard />
    </I18nProvider>
  );
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(tree());
    await router.load();
  });
  return {
    kept,
    onward: () => onwards,
    // Read again from core, as the page does after a change: the step drawn anew.
    drawAgain: async () => {
      await act(async () => {
        await router.invalidate();
      });
    },
    address: () => router.state.location.href,
    held: () => held,
  };
};

/** Goes on the page's clock by `ms`, letting what it sets off settle. */
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/** The step's way on, as its button reads, if it shows one. */
const ways = () =>
  [...document.querySelectorAll("button")]
    .map((each) => each.textContent?.trim())
    .filter((words) => words === "Continue" || words === "Skip for now");

/** Chooses a staff list of two people in one team, as a person does. */
const chooseList = async (): Promise<void> => {
  const input = document.querySelector<HTMLInputElement>('input[type="file"]');
  if (input === null) {
    throw new Error("No file input");
  }
  Object.defineProperty(input, "files", {
    configurable: true,
    value: [
      new File(
        [
          "Name,Email,Team,Job title,Team lead\nLea Bakker,lea@acme.test,Sales,Head of sales,yes\nSam Visser,sam@acme.test,Sales,Account manager,",
        ],
        "staff.csv",
        { type: "text/csv" }
      ),
    ],
  });
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Google connected, its directory still to be read. */
const backFromGoogle: SetupData = {
  ...data,
  suites: ["google"],
  directoryAccounts: [
    {
      id: "connection-1",
      suite: "google",
      tenant: "acme-tenant",
      own: true,
      status: "active",
    },
  ],
};

/** A directory that takes five seconds to say it can't be read. */
const unreadable = async (): Promise<never> => {
  await wait(5000, new AbortController().signal);
  throw new Error("No directory here");
};

/** A staff list that takes five seconds to go out, and isn't kept. */
const notKept = async (): Promise<never> => {
  await wait(5000, new AbortController().signal);
  throw new Error("Not kept");
};

/** The admin leaves the step. */
const leave = (): void => {
  act(() => {
    root?.unmount();
  });
};

describe("the staff step's voice", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      // A line still being read when the test ends is no line of the next test's.
      stopSpeaking();
    });
    root = undefined;
    document.body.replaceChildren();
    said.length = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("says only that he has the list when it is kept before he gets to the step's own line, then goes on", async () => {
    const step = await shown(data);
    await after(50);
    await chooseList();
    await after(10_000);

    expect({
      kept: step.kept.map(({ people }) => people.length),
      said,
      onward: step.onward(),
    }).toStrictEqual({ kept: [2], said: [gotIt], onward: 1 });
  });

  it("goes on once the list is kept though the voice takes a minute to answer, its line read silently", async () => {
    const step = await shown(data, { speechMs: 60_000 });
    await after(50);
    await chooseList();
    await after(20_000);
    const onward = step.onward();
    // The answer comes, for nobody.
    await after(60_000);

    expect({ said, onward }).toStrictEqual({ said: [gotIt], onward: 1 });
  });

  it("brings its way on back when going on from it didn't leave, as on a last screen whose finish wasn't kept, and stays silent", async () => {
    const step = await shown(data);
    await after(50);
    await chooseList();
    await after(10_000);
    const back = ways();
    await act(async () => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent?.trim() === "Continue")
        ?.click();
      await Promise.resolve();
    });
    await after(10_000);

    expect({ back, said, onward: step.onward() }).toStrictEqual({
      back: ["Continue"],
      said: [gotIt],
      onward: 2,
    });
  });

  it("says the step's own line once as it arrives, the page read again neither starting its wait over nor saying it twice", async () => {
    const step = await shown({ ...data, suites: ["microsoft"] });
    await after(100);
    await step.drawAgain();
    await after(100);
    await step.drawAgain();
    await after(60);
    const byItsTime = [...said];
    for (let again = 0; again < 5; again += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one reading at a time
      await step.drawAgain();
      // oxlint-disable-next-line no-await-in-loop -- on the page's clock
      await after(1000);
    }

    expect({ byItsTime, said, onward: step.onward() }).toStrictEqual({
      byItsTime: [
        "Who works at your company? I need to know that, because I’m going to interview them about their work. Connect your Microsoft account and I’ll read the names, email addresses, teams, job titles and managers. Nothing else. A staff list works too. Nobody hears from me until you’ve picked a day.",
      ],
      said: [
        "Who works at your company? I need to know that, because I’m going to interview them about their work. Connect your Microsoft account and I’ll read the names, email addresses, teams, job titles and managers. Nothing else. A staff list works too. Nobody hears from me until you’ve picked a day.",
      ],
      onward: 0,
    });
  });

  it("shows what went wrong back from a sign-in whose directory can't be read, and never says the step's own line after it", async () => {
    // Google's: a line Stephen said on arrival isn't said again in the visit, and the test
    // before has him say Microsoft's.
    const step = await shown(backFromGoogle, {
      at: "/?connection=connection-1",
    });
    await after(10_000);
    await step.drawAgain();
    await after(10_000);

    expect({
      shows: document.body.textContent?.includes(
        "I could not read Google just now."
      ),
      said,
      onward: step.onward(),
    }).toStrictEqual({ shows: true, said: [], onward: 0 });
  });

  it("offers no way on while the directory is being read, and brings it back when it can't be", async () => {
    await shown(backFromGoogle, {
      at: "/?connection=connection-1",
      readDirectory: unreadable,
    });
    await after(1000);
    const reading = ways();
    await after(5000);

    expect({ reading, failed: ways() }).toStrictEqual({
      reading: [],
      failed: ["Skip for now"],
    });
  });

  it("holds the connection's check off while the list goes out, however that ends", async () => {
    const step = await shown(data, { saveRoster: notKept });
    await after(50);
    await chooseList();
    await after(1000);
    const sending = step.held();
    await after(5000);

    expect({ sending, after: step.held() }).toStrictEqual({
      sending: 1,
      after: 0,
    });
  });

  it("moves an admin who left the step nowhere: not once the list is kept, nor when the directory can't be read", async () => {
    const list = await shown(data);
    await after(50);
    await chooseList();
    leave();
    await after(10_000);
    const directory = await shown(backFromGoogle, {
      at: "/?connection=connection-1",
      readDirectory: unreadable,
    });
    await after(1000);
    const before = directory.address();
    leave();
    await after(5000);

    expect({
      kept: list.kept.length,
      onward: list.onward(),
      moved: directory.address() !== before,
    }).toStrictEqual({ kept: 1, onward: 0, moved: false });
  });
});

/** Presses the element that says `words`, as a person does. */
const pressWords = async (words: string): Promise<void> => {
  // A row's press is its title's words, stretched over the whole row: a button either way.
  const found = [...document.querySelectorAll("button")].find((each) =>
    each.textContent?.trim().startsWith(words)
  );
  if (!(found instanceof HTMLElement)) {
    throw new TypeError(`Nothing says ${words}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
};

/** A sign-in whose address takes core a second. */
const signIn = async (): Promise<{ url: string }> => {
  await wait(1000, new AbortController().signal);
  return { url: "https://sign-in.test/" };
};

describe("the staff step's sign-in", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      stopSpeaking();
    });
    root = undefined;
    document.body.replaceChildren();
    said.length = 0;
    sessionStorage.clear();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("takes the admin there once core has its address, unless they left the step meanwhile", async () => {
    const assign = vi
      .spyOn(window.location, "assign")
      .mockImplementation(() => {});
    const company = { ...data, suites: ["google" as const] };
    await shown(company, { connect: signIn });
    await after(50);
    await pressWords("Continue with Google");
    leave();
    await after(2000);
    const left = assign.mock.calls.length;
    document.body.replaceChildren();
    await shown(company, { connect: signIn });
    await after(50);
    await pressWords("Continue with Google");
    await after(2000);
    const went = assign.mock.calls;
    assign.mockRestore();

    expect({ left, went }).toStrictEqual({
      left: 0,
      went: [["https://sign-in.test/"]],
    });
  });

  it("back refused, names the suite the admin went to, not the company's own, and tries that one again", async () => {
    // A Microsoft company; the admin goes to sign in to Google.
    const asked: string[] = [];
    // Each sign-in's address is still on its way until the test ends; then none comes.
    const ending = new AbortController();
    const connect = async (suite: string): Promise<{ url: string }> => {
      asked.push(suite);
      await wait(60_000, ending.signal);
      throw new Error("Gone");
    };
    const microsoftCompany = { ...data, suites: ["microsoft" as const] };
    await shown(microsoftCompany, { connect });
    await after(50);
    await pressWords("Continue with Google");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    // Back from Google's sign-in, refused.
    await shown(microsoftCompany, {
      at: "/?connectionError=connection.provider_refused",
      connect,
    });
    await after(50);
    const text = document.body.textContent ?? "";
    await pressWords("Try again");
    const tried = [...asked];
    await act(async () => {
      ending.abort();
      await Promise.resolve();
    });

    expect({
      google: text.includes("Google didn't connect"),
      microsoft: text.includes("Microsoft didn't connect"),
      tried,
    }).toStrictEqual({
      google: true,
      microsoft: false,
      tried: ["google", "google"],
    });
  });

  it("forgets a sign-in left with the browser's Back, so a later refusal names the company's own suite", async () => {
    // Gone to Google's sign-in on an earlier visit, and come back with Back: no answer from Google.
    sessionStorage.setItem("grasp.setup.directory-sign-in", "google");
    const microsoftCompany = { ...data, suites: ["microsoft" as const] };
    await shown(microsoftCompany);
    await after(50);
    const kept = sessionStorage.getItem("grasp.setup.directory-sign-in");
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();

    // Later, a Microsoft sign-in comes back refused.
    await shown(microsoftCompany, {
      at: "/?connectionError=connection.provider_refused",
    });
    await after(50);
    const text = document.body.textContent ?? "";
    expect({
      kept,
      microsoft: text.includes("Microsoft didn't connect"),
      google: text.includes("Google didn't connect"),
    }).toStrictEqual({ kept: null, microsoft: true, google: false });
  });

  it("says a refused sign-in with no suite to name, and offers nothing to try again", async () => {
    await shown(data, { at: "/?connectionError=connection.provider_refused" });
    await after(50);
    const text = document.body.textContent ?? "";
    expect({
      said: text.includes("The sign-in didn’t connect"),
      tryAgain: [...document.querySelectorAll("button")].some(
        (each) => each.textContent?.trim() === "Try again"
      ),
    }).toStrictEqual({ said: true, tryAgain: false });
  });
});

const title = () => document.querySelector("h1")?.textContent;
const has = (words: string) => document.body.textContent?.includes(words);

describe("the staff step with a list in", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
      stopSpeaking();
    });
    root = undefined;
    document.body.replaceChildren();
    said.length = 0;
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("asks whether that is everyone, and opens a team to show who is in it", async () => {
    const listed: SetupData = {
      ...data,
      view: {
        ...view,
        roster: rosterSchema.parse({
          teams: [
            { id: "sales", name: "Sales", lead: "lea" },
            { id: "ops", name: "Ops", lead: null },
          ],
          people: [
            {
              id: "lea",
              name: "Lea Bakker",
              email: "lea@acme.test",
              team: "sales",
              title: "Head of sales",
            },
            {
              id: "sam",
              name: "Sam Visser",
              email: "sam@acme.test",
              team: "sales",
              title: "",
            },
            {
              id: "bo",
              name: "Bo Smit",
              email: "bo@acme.test",
              team: "ops",
              title: "",
            },
          ],
        }),
      },
    };
    await shown(listed);
    await after(500);
    const asked = {
      title: title(),
      openHint: has("Open a team to see who’s in it."),
      spokenOpenHint: said.some((line) =>
        line.includes("Open a team to see who’s in it.")
      ),
      sam: has("Sam Visser"),
      ways: ways(),
    };
    await act(async () => {
      document.querySelector<HTMLButtonElement>("[data-team]")?.click();
      await Promise.resolve();
    });
    const opened = { title: title(), sam: has("Sam Visser") };
    await pressWords("Done");
    expect({ asked, opened, back: title() }).toStrictEqual({
      asked: {
        title: "Is this everyone?",
        openHint: true,
        spokenOpenHint: true,
        sam: false,
        ways: ["Continue"],
      },
      opened: { title: "Sales", sam: true },
      back: "Is this everyone?",
    });
  });

  it("omits the open-a-team instruction when the only team is already expanded, and pluralizes adding to one person", async () => {
    const onePerson: SetupData = {
      ...data,
      view: {
        ...view,
        roster: rosterSchema.parse({
          teams: [{ id: "sales", name: "Sales", lead: "lea" }],
          people: [
            {
              id: "lea",
              name: "Lea Bakker",
              email: "lea@acme.test",
              team: "sales",
              title: "Head of sales",
            },
          ],
        }),
      },
    };
    await shown(onePerson);
    await after(500);
    const expanded = {
      title: title(),
      lea: has("Lea Bakker"),
      teamRow: document.querySelector("[data-team]") !== null,
      openHint: has("Open a team"),
      spoken: [...said],
    };
    await pressWords("Add people");
    const addingOne = has("They join the person I already have.");
    expect({ expanded, addingOne }).toStrictEqual({
      expanded: {
        title: "Is this everyone?",
        lea: true,
        teamRow: false,
        openHint: false,
        spoken: [
          "These are the people I have. Is someone missing? Then add them here.",
        ],
      },
      addingOne: true,
    });
  });
});
