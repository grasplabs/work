// @vitest-environment happy-dom
import { onboardingErrors } from "@grasp-os/shared/onboarding";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@grasp-os/ui/components/dropdown-menu";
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

import { TopErrorBar } from "../frame/top-error.tsx";
import { withSessionOn } from "../testing/test-core.ts";
import { useWhatIsKept } from "./what-is-kept.tsx";

// The setup's menu with what Grasp keeps that can be erased, here the
// company's teams in the Brain and the window that asks first, against
// core's onboarding as the page reaches it over RPC, faked: it keeps
// whether the Brain holds the teams, and the page reads that again after
// each change, as the setup page does.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/**
 * Core's onboarding: the teams in the Brain until erased, back at the next
 * confirmed save. One that isn't `whole` answers before all of it is gone;
 * one that `fails` erases nothing.
 */
const fakeOnboarding = (whole = true, { fails }: { fails?: Error } = {}) => {
  let teamsInBrain: OnboardingView["teamsInBrain"] = "in";
  let ready: Promise<unknown> = Promise.resolve();
  let erases = 0;
  return {
    /** How often core was asked to erase them. */
    erases: () => erases,
    api: {
      eraseTeamsFromBrain: async (): Promise<void> => {
        erases += 1;
        await Promise.resolve();
        if (fails !== undefined) {
          throw fails;
        }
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

const Menu = ({ teamsInBrain }: Pick<OnboardingView, "teamsInBrain">) => {
  const { items, windows } = useWhatIsKept({ kickoff: null, teamsInBrain });
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger>More</DropdownMenuTrigger>
        <DropdownMenuContent>{items}</DropdownMenuContent>
      </DropdownMenu>
      {windows}
      <TopErrorBar />
    </>
  );
};

/** The menu on what `onboarding` holds; its router, to read core again. */
const shown = async (onboarding: ReturnType<typeof fakeOnboarding>) => {
  const rootRoute = createRootRoute({
    loader: async () => await onboarding.teamsInBrain(),
    component: () => <Menu teamsInBrain={rootRoute.useLoaderData()} />,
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

/** The menu's item `name`, while the menu is open. */
const menuItem = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
    (each) => spoken(each) === name
  );

const openMenu = async (): Promise<void> => {
  const trigger = button("More");
  await act(async () => {
    trigger?.focus();
    trigger?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
};

/** What the page's live regions say now. */
const heard = (): string =>
  [...document.querySelectorAll("[data-ui-sdk-announcer]")]
    .map((region) => region.textContent.trim())
    .join("");

/** What the window says, or null while none is open. */
const said = (): string | null =>
  document.querySelector('[data-slot="alert-dialog-description"]')
    ?.textContent ?? null;

/** The bar at the top that says what went wrong, or null while all is well. */
const topError = (): Element | null =>
  document.querySelector('[data-slot="top-error"]:not([inert])');

const escape = async (): Promise<void> => {
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
};

const offer = "Erase your teams from your Brain";

/** Whether the menu, opened, offers the erase; shut again after. */
const offered = async (): Promise<boolean> => {
  await openMenu();
  const found = menuItem(offer) !== undefined;
  await escape();
  return found;
};

const askToErase = async (): Promise<void> => {
  await openMenu();
  await act(async () => {
    menuItem(offer)?.click();
    await Promise.resolve();
  });
  await settled();
};

describe("erasing the company's teams from the Brain", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("says in its window they are erased, and offers the erase again once a confirmed save gives them back", async () => {
    const onboarding = fakeOnboarding();
    const router = await shown(onboarding);
    await askToErase();
    await press("Erase them");
    const erased = said();
    await press("Done");
    const after = await offered();

    // Confirmed again on the leads step: the Brain holds the teams again.
    onboarding.confirmed();
    await act(async () => {
      await router.invalidate();
    });
    await settled();

    expect({ erased, after, back: await offered() }).toStrictEqual({
      erased:
        "Erased. Your Brain keeps nothing of your teams until you confirm them again.",
      after: false,
      back: true,
    });
  });

  it("takes no second erase while the page still reads what core has now", async () => {
    const onboarding = fakeOnboarding();
    await shown(onboarding);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    onboarding.readAfter(promise);
    await askToErase();
    await press("Erase them");
    await press("Erase them");
    const reading = onboarding.erases();
    await act(async () => {
      resolve(true);
      await promise;
    });
    await settled();
    expect({ reading, again: button("Erase them") }).toStrictEqual({
      reading: 1,
      again: undefined,
    });
  });

  it("closes its window when the erase fails, so that the reason over the page can be reached, and forgets it for the next try", async () => {
    await shown(fakeOnboarding(true, { fails: new Error("Core is away") }));
    await askToErase();
    await press("Erase them");
    const failed = { window: said(), why: topError() !== null };
    await askToErase();
    const again = { window: said() !== null, why: topError() !== null };
    await press("Cancel");

    expect({
      failed,
      again,
      left: { window: said(), why: topError() !== null },
    }).toStrictEqual({
      failed: { window: null, why: true },
      again: { window: true, why: false },
      left: { window: null, why: false },
    });
  });

  it("keeps its window while it erases, whatever is pressed", async () => {
    const onboarding = fakeOnboarding();
    await shown(onboarding);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    onboarding.readAfter(promise);
    await askToErase();
    await press("Erase them");
    await escape();
    const erasing = said() !== null;
    await act(async () => {
      resolve(true);
      await promise;
    });
    await settled();
    await escape();

    expect({ erasing, after: said() }).toStrictEqual({
      erasing: true,
      after: null,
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
      await askToErase();
      await press("Erase them");
      // The regions say one thing at a time, so first what an erase before
      // this one still had to say.
      await vi.waitFor(
        () => {
          expect({ heard: heard(), said: said() }).toStrictEqual({
            heard: words,
            said: words,
          });
        },
        { timeout: 4000 }
      );
    }
  );
});
