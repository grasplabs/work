// @vitest-environment happy-dom
import { noTeamId } from "@grasp-os/shared/onboarding";
import type {
  OnboardingView,
  Roster,
  RosterPerson,
  RosterTeam,
} from "@grasp-os/shared/onboarding";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { setVoiceOn, useVoice } from "../voice/voice.ts";
import { SetupFrame } from "./setup-frame.tsx";
import { SetupStepBody } from "./setup-steps.tsx";
import type { SetupData } from "./setup-steps.tsx";
import { steps } from "./setup.ts";

// Who Stephen talks to (leads-step.tsx) in the real setup frame: keyboard
// selection inside the header menus never triggers the step's footer button,
// and a large roster keeps search, Everyone and adding unlisted addresses
// available from 30 people on, including when everyone lands in one team.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** `count` people in `team`, numbered cleanly so searches can isolate one. */
const peopleIn = (team: string, count: number, start = 1): RosterPerson[] =>
  Array.from({ length: count }, (_, index) => {
    const number = start + index;
    const tag = String(number).padStart(3, "0");
    return {
      id: `p-${team}-${tag}`,
      name: `Person ${tag}`,
      email: `person-${tag}@acme.test`,
      team,
      title: "",
      away: false,
    };
  });

const teamOf = (id: string, name: string): RosterTeam => ({
  id,
  name,
  lead: null,
  does: "",
  off: false,
});

const rosterOf = (teams: RosterTeam[], people: RosterPerson[]): Roster => ({
  teams,
  people,
});

const dataOf = (roster: Roster): SetupData => {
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
  return {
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
      expiresAt: "2026-10-15T00:00:00Z",
    },
  };
};

let root: Root | undefined;

/** Lets React effects, menu state and pending microtasks settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** Sets an input's value as a person typing into it does. */
const typeInto = async (
  input: HTMLInputElement,
  value: string
): Promise<void> => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await settled();
};

/** Renders the leads step inside the real SetupFrame, returning spies for core confirmation and advancing. */
const shown = async (roster: Roster) => {
  const confirmRoster = vi.fn<(picks: Roster) => Promise<OnboardingView>>(
    async (picks) =>
      await Promise.resolve({ ...dataOf(picks).view, roster: picks })
  );
  const onward = vi.fn<() => Promise<void>>(async () => {
    await Promise.resolve();
  });
  let voiceOn = false;
  const VoiceSpy = () => {
    const { on } = useVoice();
    useEffect(() => {
      voiceOn = on;
    }, [on]);
    return null;
  };
  const page = () => (
    <SetupFrame screen="leads" ways={{}}>
      <VoiceSpy />
      <SetupStepBody
        askedFor={0}
        data={dataOf(roster)}
        go={() => {}}
        message={null}
        onMessage={() => {}}
        onward={onward}
        path={steps}
        step="leads"
        today="2026-10-14"
      />
    </SetupFrame>
  );
  const router = createRouter({
    routeTree: createRootRoute({ component: page }),
    history: createMemoryHistory(),
    context: {
      core: {
        withSession: async <T,>(
          action: (session: {
            onboarding: {
              confirmRoster: (picks: Roster) => Promise<OnboardingView>;
            };
          }) => Promise<T>
        ): Promise<T> => await action({ onboarding: { confirmRoster } }),
      },
    },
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
  return { confirmRoster, onward, voiceOn: () => voiceOn };
};

describe("leads step and header menu keyboard handling", () => {
  beforeEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    setVoiceOn(false);
    // Avoid network speech fetches if a test turns Stephen's voice on via the menu.
    vi.stubGlobal(
      "fetch",
      vi.fn<() => Promise<Response>>(
        async () =>
          await Promise.resolve(
            Response.json(
              { code: "speech.failed", message: "Not here" },
              { status: 503 }
            )
          )
      )
    );
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    setVoiceOn(false);
    vi.unstubAllGlobals();
  });

  it("does not confirm the roster when selecting an item in the header menu with Enter", async () => {
    const roster = rosterOf([teamOf("sales", "Sales")], peopleIn("sales", 2));
    const step = await shown(roster);

    const more = document.querySelector<HTMLButtonElement>(
      'button[aria-label="More"]'
    );
    if (more === null) {
      throw new TypeError("No More menu trigger");
    }
    await act(async () => {
      more.focus();
      more.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    await settled();

    const voiceItem = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ].find((each) => each.textContent?.includes("Turn my voice on"));
    if (voiceItem === undefined) {
      throw new TypeError("No voice menuitem");
    }
    expect(voiceItem.tagName).toBe("DIV");

    await act(async () => {
      voiceItem.focus();
      voiceItem.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      voiceOn: step.voiceOn(),
      confirmed: step.confirmRoster.mock.calls.length,
      onward: step.onward.mock.calls.length,
    }).toStrictEqual({ voiceOn: true, confirmed: 0, onward: 0 });

    // Choosing a language in the header flag menu with Enter (menuitemradio div) also stays put.
    const language = document.querySelector<HTMLButtonElement>(
      'button[aria-label^="Language:"]'
    );
    if (language === null) {
      throw new TypeError("No language menu trigger");
    }
    await act(async () => {
      language.focus();
      language.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "ArrowDown",
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    await settled();

    const radioItem = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ].find((each) => each.textContent?.includes("English"));
    if (radioItem === undefined) {
      throw new TypeError("No language menuitemradio");
    }
    expect(radioItem.tagName).toBe("DIV");

    await act(async () => {
      radioItem.focus();
      radioItem.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      confirmed: step.confirmRoster.mock.calls.length,
      onward: step.onward.mock.calls.length,
    }).toStrictEqual({ confirmed: 0, onward: 0 });

    // Pressing Enter outside a control or menu still triggers the step's main button.
    await act(async () => {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          bubbles: true,
          cancelable: true,
        })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      confirmed: step.confirmRoster.mock.calls.length,
      onward: step.onward.mock.calls.length,
    }).toStrictEqual({ confirmed: 1, onward: 1 });
  });

  it("keeps search, Everyone and adding unlisted addresses for a single populated team from 30 people", async () => {
    const roster = rosterOf(
      [teamOf(noTeamId, "Other")],
      peopleIn(noTeamId, 30)
    );
    await shown(roster);

    const search = document.querySelector<HTMLInputElement>(
      'input[aria-label="Search people"]'
    );
    const everyone = document.querySelector<HTMLButtonElement>(
      'button[role="checkbox"][aria-label="Everyone"]'
    );
    expect({
      hasSearch: search !== null,
      hasEveryone: everyone !== null,
    }).toStrictEqual({ hasSearch: true, hasEveryone: true });
    if (search === null) {
      throw new TypeError("No search input");
    }

    // Searching filters the flat list and lets Everyone found untick only the match.
    await typeInto(search, "Person 030");
    const foundBox = document.querySelector<HTMLButtonElement>(
      'button[role="checkbox"][aria-label="Everyone found"]'
    );
    expect({
      foundText: document.body.textContent?.includes("1 person found"),
      foundBox: foundBox?.getAttribute("aria-checked"),
    }).toStrictEqual({ foundText: true, foundBox: "true" });

    await act(async () => {
      foundBox?.click();
      await Promise.resolve();
    });
    await settled();

    expect({
      foundAfter: foundBox?.getAttribute("aria-checked"),
      total: document.body.textContent?.includes("I’ll interview 29 people"),
    }).toStrictEqual({ foundAfter: "false", total: true });

    // Searching an unlisted email offers to add it and opens Add people pre-filled.
    await typeInto(search, "newcomer@acme.test");
    const addButton = [
      ...document.querySelectorAll<HTMLButtonElement>("button"),
    ].find((each) => each.textContent?.trim() === "Add");
    expect({
      notListed: document.body.textContent?.includes("Not on the list yet"),
      hasAdd: addButton !== undefined,
    }).toStrictEqual({ notListed: true, hasAdd: true });

    await act(async () => {
      addButton?.click();
      await Promise.resolve();
    });
    await settled();

    const textarea = document.querySelector<HTMLTextAreaElement>(
      '[role="dialog"] textarea'
    );
    expect(textarea?.value).toBe("newcomer@acme.test");
  });

  it("starts search and Everyone at 30 people across teams, not at 29", async () => {
    const below = rosterOf(
      [teamOf("sales", "Sales"), teamOf("ops", "Ops")],
      [...peopleIn("sales", 15, 1), ...peopleIn("ops", 14, 16)]
    );
    await shown(below);
    const at29 =
      document.querySelector('input[aria-label="Search people"]') !== null;

    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();

    const atThreshold = rosterOf(
      [teamOf("sales", "Sales"), teamOf("ops", "Ops")],
      [...peopleIn("sales", 15, 1), ...peopleIn("ops", 15, 16)]
    );
    await shown(atThreshold);
    const at30 =
      document.querySelector('input[aria-label="Search people"]') !== null;

    expect({ at29, at30 }).toStrictEqual({ at29: false, at30: true });
  });
});
