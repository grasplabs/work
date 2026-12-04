// @vitest-environment happy-dom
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

import { TopErrorBar } from "../frame/top-error.tsx";
import { stopSpeaking, useVoice } from "../voice/voice.ts";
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
  sendingDomain: "mail.example.test",
  gate: {
    open: false,
    closedSince: null,
    threshold: 80,
    known: 10,
    parts: [],
    ready: false,
    over: false,
    openedAt: null,
  },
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
  }: {
    /** Where the page opens: back from a sign-in, the connection in its address. */
    at?: string;
    /** What core answers when asked to read the directory. */
    readDirectory?: () => Promise<never>;
  } = {}
): Promise<{
  kept: RosterInput[];
  onward: () => number;
  drawAgain: () => Promise<void>;
}> => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "performance", "Date"],
  });
  // The voice refused, as when it can't be reached: each line read silently.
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
  i18n.loadAndActivate({ locale: "en", messages: {} });
  const kept: RosterInput[] = [];
  let onwards = 0;
  const core = {
    withSession: async <T,>(
      action: (session: {
        onboarding: {
          saveRoster: (roster: RosterInput) => Promise<OnboardingView>;
          readDirectory: () => Promise<never>;
          readDirectoryAccount: (connection: string) => Promise<never>;
        };
      }) => Promise<T>
    ): Promise<T> =>
      await action({
        onboarding: {
          saveRoster: async (roster) => {
            kept.push(roster);
            return await Promise.resolve(view);
          },
          readDirectory,
          readDirectoryAccount: async () => await readDirectory(),
        },
      }),
  };
  const page = () => (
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
      step="company"
      today="2026-11-23"
    />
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
  };
};

/** Goes on the page's clock by `ms`, letting what it sets off settle. */
const after = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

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
        "Next, let’s bring in your company directory. Connect your Microsoft account so I can see who works where—that way I’ll know who to reach out to later.",
      ],
      said: [
        "Next, let’s bring in your company directory. Connect your Microsoft account so I can see who works where—that way I’ll know who to reach out to later.",
      ],
      onward: 0,
    });
  });

  it("shows what went wrong back from a sign-in whose directory can't be read, and never says the step's own line after it", async () => {
    // Google's: a line Stephen said on arrival isn't said again in the visit, and the test
    // before has him say Microsoft's.
    const step = await shown(
      {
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
      },
      { at: "/?connection=connection-1" }
    );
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
});
