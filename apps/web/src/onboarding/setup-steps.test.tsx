// @vitest-environment happy-dom
import { directoryErrors } from "@grasp-os/shared/directory";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { noChoices } from "@grasp-os/shared/onboarding-choices";
import type { SetupChoices } from "@grasp-os/shared/onboarding-choices";
import { noContext } from "@grasp-os/shared/onboarding-context";
import type { OnboardingContext } from "@grasp-os/shared/onboarding-context";
import type { OnboardingDocument } from "@grasp-os/shared/onboarding-documents";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act } from "react";
import type { ReactElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { setVoiceOn } from "../voice/voice.ts";
import { SetupCard } from "./setup-card.tsx";
import { SetupStepBody, directoryProblemOf } from "./setup-steps.tsx";
import type { SetupData } from "./setup-steps.tsx";
import { steps } from "./setup.ts";
import type { AiReadiness, SetupStep } from "./setup.ts";

// What the setup's steps tell the company's admin, from what they render.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Stephen keeps quiet: nothing here asks core to say a line.
setVoiceOn(false);

const today = "2026-10-14";

/** What the page's one route shows next. */
const onRoute: { node: ReactElement | null } = { node: null };

// Drawn once, a step asks core nothing: what it shows comes from what it is given.
const router = createRouter({
  routeTree: createRootRoute({ component: () => onRoute.node }),
  history: createMemoryHistory(),
  context: {
    core: {
      withSession: async () =>
        await Promise.reject(new Error("Not asked while drawn")),
    },
  },
});
await router.load();

/** Drawn as the page draws it: in the page's language, on its route. */
const page = (children: ReactElement): string => {
  onRoute.node = children;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => {
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  const markup = host.innerHTML;
  act(() => {
    root.unmount();
  });
  host.remove();
  return markup;
};

const view = (
  paused: boolean,
  sponsor: string | null,
  context: OnboardingContext,
  mailSends: boolean,
  kickoff: OnboardingView["kickoff"],
  teamsInBrain: OnboardingView["teamsInBrain"]
): OnboardingView => ({
  roster: null,
  plan: { start: "2026-10-12", days: 14 },
  progress: null,
  agreed: true,
  paused,
  kickoff,
  teamsInBrain,
  sponsor,
  context,
  waiting: 0,
  mailSends,
  mailDomain: "mail.example.test",
  mailHeld: null,
});

interface Shown {
  paused?: boolean;
  sponsor?: string | null;
  choices?: SetupChoices;
  documents?: OnboardingDocument[];
  context?: OnboardingContext;
  /** Whether Grasp sends mail where it runs: it does unless said. */
  mailSends?: boolean;
  /** What Grasp's AI has to call: one provider, ready, unless said; null when core can't say. */
  ai?: AiReadiness | null;
  /** The kickoff: in when it named a sponsor, unless said. */
  kickoff?: OnboardingView["kickoff"];
  /** Whether the Brain holds the company's teams: it doesn't unless said. */
  teamsInBrain?: OnboardingView["teamsInBrain"];
}

/** What Grasp's AI has to call: Anthropic offered, and connected once a model is `ready`. */
const aiOf = ({ ready }: { ready: boolean }): AiReadiness => {
  const anthropic = {
    provider: "anthropic" as const,
    label: "Anthropic",
    whereItRuns: "Anthropic, United States",
    models: [
      { model: "anthropic/claude-sonnet-5-5", name: "Claude Sonnet 5.5" },
    ],
  };
  return {
    ready,
    listing: {
      access: { organization: true, personal: false },
      source: "own",
      grasp: {
        available: false,
        model: {
          model: "anthropic/claude-sonnet-5-5",
          name: "Claude Sonnet 5.5",
        },
        small: { model: "openai/gpt-6-luna", name: "GPT-6 Luna" },
        whereItRuns: "Anthropic, United States",
        month: { spentUsd: 0, limitUsd: 100, reached: false },
        chatsBlocked: null,
      },
      providers: ready
        ? [
            {
              ...anthropic,
              id: "00000000-0000-4000-8000-000000000001",
              revision: "00000000-0000-4000-8000-000000000011",
              mask: "…a3f2",
              baseUrl: null,
              addedAt: 0,
              updatedAt: 0,
              status: null,
            },
          ]
        : [],
      offered: [anthropic],
      choice: null,
      small: { chosen: null, usable: false, automatic: null },
      platform: [],
    },
  };
};

/** A step as it is drawn as it arrives, its markup and all. */
const drawn = (
  step: SetupStep,
  {
    paused = false,
    sponsor = null,
    context = noContext,
    choices = noChoices,
    documents = [],
    mailSends = true,
    ai = aiOf({ ready: true }),
    kickoff = sponsor === null ? null : "in",
    teamsInBrain = null,
  }: Shown
): string => {
  const data: SetupData = {
    admin: "Ada",
    company: null,
    view: view(paused, sponsor, context, mailSends, kickoff, teamsInBrain),
    links: [],
    documents,
    onGo: false,
    directory: null,
    suites: [],
    choices,
    signIn: ["microsoft"],
    ai,
    identity: {
      userId: "ada",
      email: "ada@acme.test",
      name: "Ada",
      role: "admin",
      teams: [],
      staff: false,
      expiresAt: "2026-10-15T00:00:00Z",
    },
  };
  return page(
    <SetupCard back={false} place="beside">
      <SetupStepBody
        data={data}
        askedFor={0}
        go={() => {}}
        message={null}
        onMessage={() => {}}
        onward={async () => {}}
        path={steps}
        step={step}
        today={today}
      />
    </SetupCard>
  );
};

/** What a step says, as text without its markup. */
const said = (step: SetupStep, shown: Shown): string =>
  drawn(step, shown)
    .replaceAll(/<[^>]+>/gu, " ")
    .replaceAll(/\s+/gu, " ");

describe("a setup without a staff list", () => {
  it("asks who to talk to, by email or with a staff list, and lets the admin skip it for Grasp's staff", () => {
    const leads = said("leads", {});
    expect({
      said: leads.includes(
        "I don’t know anyone yet. Add the people I should interview."
      ),
      add: leads.includes("Add people"),
      skip: leads.includes("Skip for now"),
    }).toStrictEqual({ said: true, add: true, skip: true });
  });

  it("never holds the admin at the company step: they share a list, or skip it for Grasp's staff to sort out", () => {
    const company = said("company", {});
    expect({
      share: company.includes("See an example"),
      skip: company.includes("Skip for now"),
    }).toStrictEqual({ share: true, skip: true });
  });

  it("says on the team step why no day can be picked yet, and how it can: add people, or plan it with Grasp's staff", () => {
    const team = said("team", {});
    expect({
      plans: team.includes(
        "There’s nobody to invite yet. Add your people first and you can pick the day here. Or plan it with Grasp’s team."
      ),
      day: team.includes("Tomorrow"),
      sent: team.includes("Continue"),
    }).toStrictEqual({ plans: true, day: false, sent: true });
  });
});

describe("the AI step", () => {
  it("asks for a key until a model is ready for calls, with Continue to send it, and goes on once one is or core can't say", () => {
    const asked = said("ai", { ai: aiOf({ ready: false }) });
    const ready = said("ai", {});
    const unknown = said("ai", { ai: null });
    expect({
      // Asked for a key: the step says so (the providers stand on the page, with no card titled for it).
      asked: [asked.includes("Paste an API key"), asked.includes("Continue")],
      ready: [
        ready.includes("Your API key is connected"),
        ready.includes("Continue"),
      ],
      unknown: [
        unknown.includes("Paste an API key"),
        unknown.includes("Continue"),
      ],
    }).toStrictEqual({
      asked: [true, true],
      ready: [true, true],
      unknown: [false, true],
    });
  });

  it("asks before switching to Grasp AI when access to organization keys was revoked", () => {
    const own = aiOf({ ready: false });
    const shown = said("ai", {
      ai: {
        ...own,
        listing: {
          ...own.listing,
          access: { organization: false, personal: false },
          grasp: { ...own.listing.grasp, available: true },
        },
      },
    });
    expect(shown).toContain(
      "Company AI is disabled. Switch to Grasp AI, or contact Grasp support to restore it."
    );
    // The button's own words, apart from the sentence's.
    expect(shown).toMatch(/Switch to Grasp AI(?!,)/u);
  });

  it("offers our own system first where this deployment has it, so Continue goes on with no key", () => {
    const own = aiOf({ ready: false });
    const offered: AiReadiness = {
      ...own,
      listing: {
        ...own.listing,
        grasp: { ...own.listing.grasp, available: true },
      },
    };
    const shown = said("ai", { ai: offered });
    const notOffered = said("ai", { ai: own });
    expect({
      offered: [
        shown.includes("Grasp AI"),
        shown.includes("Your own key"),
        shown.includes("Continue"),
      ],
      notOffered: notOffered.includes("Grasp AI"),
    }).toStrictEqual({
      offered: [true, true, true],
      notOffered: false,
    });
  });
});

/** What the welcome says of the company's teams in the Brain. */
const teamsOnWelcome = (teamsInBrain: OnboardingView["teamsInBrain"]) => {
  const markup = drawn("welcome", { teamsInBrain });
  return {
    offer: markup.includes("Erase your teams from your Brain"),
    erasing: markup.includes("I’m erasing your teams from your Brain"),
  };
};

describe("the welcome", () => {
  it("offers to forget the kickoff while it is in, and says when its erasure finishes by itself", () => {
    const offer = "Forget our first conversation";
    const erasing = "I’m still clearing what I learned from it";
    const shown = (kickoff: OnboardingView["kickoff"]) => {
      const markup = drawn("welcome", { kickoff });
      return {
        offer: markup.includes(offer),
        erasing: markup.includes(erasing),
      };
    };
    expect({
      in: shown("in"),
      erasing: shown("erasing"),
      none: shown(null),
    }).toStrictEqual({
      in: { offer: true, erasing: false },
      erasing: { offer: false, erasing: true },
      none: { offer: false, erasing: false },
    });
  });

  it("offers to erase the company's teams from the Brain while it holds them, and says when that finishes by itself", () => {
    expect({
      in: teamsOnWelcome("in"),
      erasing: teamsOnWelcome("erasing"),
      none: teamsOnWelcome(null),
    }).toStrictEqual({
      in: { offer: true, erasing: false },
      erasing: { offer: false, erasing: true },
      none: { offer: false, erasing: false },
    });
  });

  it("keeps both erasure controls reachable when returning to the welcome after picking a language", async () => {
    const data: SetupData = {
      admin: "Ada",
      company: null,
      view: view(false, "Sam", noContext, true, "in", "in"),
      links: [],
      documents: [],
      onGo: false,
      directory: null,
      suites: [],
      choices: noChoices,
      signIn: ["microsoft"],
      ai: aiOf({ ready: true }),
      identity: {
        userId: "ada",
        email: "ada@acme.test",
        name: "Ada",
        role: "admin",
        teams: [],
        staff: false,
        expiresAt: "2026-10-15T00:00:00Z",
      },
    };
    onRoute.node = (
      <SetupCard back={false} place="beside">
        <SetupStepBody
          askedFor={0}
          data={data}
          go={() => {}}
          message={null}
          onMessage={() => {}}
          onward={async () => {}}
          path={steps}
          step="welcome"
          today={today}
        />
      </SetupCard>
    );
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    try {
      act(() => {
        root.render(
          <I18nProvider i18n={i18n}>
            <RouterProvider router={router} />
          </I18nProvider>
        );
      });
      const english = [...host.querySelectorAll("button")].find((each) =>
        each.textContent?.includes("English")
      );
      if (english === undefined) {
        throw new TypeError("No English language button");
      }
      await act(async () => {
        english.click();
        await vi.waitFor(() => {
          expect(host.textContent).toContain("Hi Ada, shall we set up Grasp?");
        });
      });
    } finally {
      act(() => {
        root.unmount();
      });
      host.remove();
    }

    // Returning to the welcome step later in the same visit shows the greeting, not the language picker.
    const returned = drawn("welcome", { kickoff: "in", teamsInBrain: "in" });
    const erasing = drawn("welcome", {
      kickoff: "erasing",
      teamsInBrain: "erasing",
    });
    expect({
      greeting: returned.includes("Hi Ada, shall we set up Grasp?"),
      kickoff: returned.includes("Forget our first conversation"),
      teams: returned.includes("Erase your teams from your Brain"),
      kickoffErasing: erasing.includes(
        "I’m still clearing what I learned from it"
      ),
      teamsErasing: erasing.includes("I’m erasing your teams from your Brain"),
    }).toStrictEqual({
      greeting: true,
      kickoff: true,
      teams: true,
      kickoffErasing: true,
      teamsErasing: true,
    });
  });
});

describe("the documents and places the admin comes back to", () => {
  it("lists the documents shared before, each one the admin can remove", () => {
    const handbook: OnboardingDocument = {
      id: "handbook",
      name: "Handbook.pdf",
      at: "2026-10-13T09:00:00Z",
      reading: {
        about: "How claims are handled, start to end.",
        tools: [],
        teams: [],
        unclear: [],
      },
    };
    const again = drawn("documents", { documents: [handbook] });
    expect({
      listed: again.includes("Handbook.pdf"),
      removable: again.includes('aria-label="Remove Handbook.pdf"'),
    }).toStrictEqual({ listed: true, removable: true });
  });
});

describe("a directory the company step couldn't read", () => {
  it("asks for an admin's account where the account that connected it can't read it, as for one that needs connecting again", () => {
    const problems = Object.fromEntries(
      (
        [
          "directory.not_admin",
          "directory.inactive",
          "directory.not_connected",
          "directory.too_large",
          "directory.provider_failed",
        ] as const
      ).map((code) => [code, directoryProblemOf(directoryErrors.create(code))])
    );

    expect(problems).toStrictEqual({
      "directory.not_admin": "inactive",
      "directory.inactive": "inactive",
      "directory.not_connected": "inactive",
      "directory.too_large": "large",
      "directory.provider_failed": "failed",
    });
  });
});
