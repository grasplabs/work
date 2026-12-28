// @vitest-environment happy-dom
import { onboardingErrors } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { withSessionOn } from "../testing/test-core.ts";
import { ForgetTeams } from "./forget-teams.tsx";

// The welcome's erase of the company's teams from the Brain, against
// core's onboarding as the page reaches it over RPC, faked: it keeps
// whether the Brain holds the teams, and the page reads that again after
// each change, as the setup page does.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/**
 * Core's onboarding: the teams in the Brain until erased, back at the next
 * confirmed save. One that isn't `whole` answers before all of it is gone.
 */
const fakeOnboarding = (whole = true) => {
  let teamsInBrain: OnboardingView["teamsInBrain"] = "in";
  let ready: Promise<unknown> = Promise.resolve();
  return {
    api: {
      eraseTeamsFromBrain: async (): Promise<void> => {
        await Promise.resolve();
        teamsInBrain = whole ? null : "erasing";
        if (!whole) {
          throw onboardingErrors.create("onboarding.teams_unfinished");
        }
      },
    },
    /** The admin confirms the roster again, on the leads step. */
    confirmed: () => {
      teamsInBrain = "in";
    },
    /** Every read from now on waits for `until`. */
    readAfter: (until: Promise<unknown>) => {
      ready = until;
    },
    teamsInBrain: async () => {
      await ready;
      return teamsInBrain;
    },
  };
};

/** The step on what `onboarding` holds; its router, to read core again. */
const shown = async (onboarding: ReturnType<typeof fakeOnboarding>) => {
  const rootRoute = createRootRoute({
    loader: async () => await onboarding.teamsInBrain(),
    component: () => <ForgetTeams teamsInBrain={rootRoute.useLoaderData()} />,
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory(),
    context: {
      core: { withSession: withSessionOn({ onboarding: onboarding.api }) },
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
  return router;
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

/** What a button says aloud: its text without the layers hidden from assistive tech. */
const spoken = (element: Element): string => {
  const copy = element.cloneNode(true);
  if (!(copy instanceof Element)) {
    return "";
  }
  for (const hidden of copy.querySelectorAll('[aria-hidden="true"]')) {
    hidden.remove();
  }
  return copy.textContent?.trim() ?? "";
};

/** The button named `name`, by what it says, if the page shows it. */
const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => spoken(each) === name
  );

const press = async (name: string): Promise<void> => {
  const found = button(name);
  if (found === undefined) {
    throw new TypeError(`No button ${name}`);
  }
  await act(async () => {
    found.click();
    await Promise.resolve();
  });
  await settled();
};

/** What the page's live regions say now. */
const heard = (): string =>
  [...document.querySelectorAll("[data-ui-sdk-announcer]")]
    .map((region) => region.textContent.trim())
    .join("");

/** What the step says beside its button, and whether it offers the erase. */
const step = () => ({
  said: document.querySelector('[data-slot="text"]')?.textContent ?? null,
  offered: button("Erase your teams from your Brain") !== undefined,
});

describe("erasing the company's teams from the Brain", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says they are erased, and offers the erase again once a confirmed save gives them back", async () => {
    const onboarding = fakeOnboarding();
    const router = await shown(onboarding);
    const before = step();

    await press("Erase your teams from your Brain");
    await press("Erase them");
    const erased = step();

    // Confirmed again on the leads step: the Brain holds the teams again.
    onboarding.confirmed();
    await act(async () => {
      await router.invalidate();
    });
    await settled();

    expect({ before, erased, back: step() }).toStrictEqual({
      before: { said: null, offered: true },
      erased: {
        said: "Erased. Your Brain keeps nothing of your teams until you confirm them again.",
        offered: false,
      },
      back: { said: null, offered: true },
    });
  });

  it("offers no second erase while the page still reads what core has now", async () => {
    const onboarding = fakeOnboarding();
    await shown(onboarding);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    onboarding.readAfter(promise);
    await press("Erase your teams from your Brain");
    await press("Erase them");
    const reading = button("Erase your teams from your Brain")?.disabled;
    await act(async () => {
      resolve(true);
      await promise;
    });
    await settled();
    expect({ reading, offered: step().offered }).toStrictEqual({
      reading: true,
      offered: false,
    });
  });

  it.for([
    {
      name: "once all of it is gone",
      whole: true,
      words:
        "Erased. Your Brain keeps nothing of your teams until you confirm them again.",
    },
    {
      name: "when core finishes it by itself",
      whole: false,
      words:
        "I’m erasing your teams from your Brain. It isn’t finished yet, and I finish it by myself.",
    },
  ])(
    "tells a screen reader how the erase went, $name",
    async ({ whole, words }) => {
      await shown(fakeOnboarding(whole));
      await press("Erase your teams from your Brain");
      await press("Erase them");
      // The regions say one thing at a time, so first what an erase before
      // this one still had to say.
      await vi.waitFor(
        () => {
          expect({ heard: heard(), ...step() }).toStrictEqual({
            heard: words,
            said: words,
            offered: false,
          });
        },
        { timeout: 4000 }
      );
    }
  );
});
