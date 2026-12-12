// @vitest-environment happy-dom
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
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

import { tabOn } from "../test-core.ts";
import { setVoiceOn } from "../voice/voice.ts";
import { lookAgainMs, WaitingForGo } from "./waiting-for-go.tsx";

// The admin waiting for Grasp's go (waiting-for-go.tsx): what the page
// says, with and without the interviews; its way back to the setup's
// screens; and that it takes them in only
// on a look at which core says the go was given, never on one that fails
// or says it wasn't, nor on one that comes back once they left the page.
// The page's timer is faked: every look is a tick the test moves to.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
};

/** The page's next look, and what came of it. */
const nextLook = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(lookAgainMs);
  });
  await settled();
};

/**
 * The waiting page at /setup, its core answering each look with the next
 * of `answers` (a value, a failure, or a promise the test settles), with
 * the platform at / and the interviews' page beside it.
 */
const waiting = async (
  answers: (boolean | Error | Promise<boolean>)[],
  interviews = true
) => {
  const looks = { asked: 0 };
  const core = tabOn({
    onboarding: {
      behind: async () => {
        const answer = answers[looks.asked] ?? false;
        looks.asked += 1;
        if (answer instanceof Error) {
          throw answer;
        }
        return await answer;
      },
    },
  });
  const top = createRootRoute({ component: Outlet });
  const routes = [
    createRoute({
      getParentRoute: () => top,
      path: "/setup",
      component: () => {
        const navigate = useNavigate();
        return (
          <WaitingForGo
            interviews={interviews}
            onBack={() => {
              void navigate({ to: "/setup/about" });
            }}
            userId="one"
          />
        );
      },
    }),
    createRoute({
      getParentRoute: () => top,
      path: "/setup/about",
      component: () => <p>The last screen</p>,
    }),
    createRoute({
      getParentRoute: () => top,
      path: "/",
      component: () => <p>The platform</p>,
    }),
    createRoute({
      getParentRoute: () => top,
      path: "/onboarding/interviews",
      component: () => <p>The interviews</p>,
    }),
  ];
  const router = createRouter({
    routeTree: top.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/setup"] }),
    context: { core },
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
    looks,
    at: () => router.state.location.pathname,
    says: (words: string) => document.body.textContent?.includes(words),
    button: (name: string) =>
      [...document.querySelectorAll("button")].find(
        (each) =>
          each.textContent?.trim() === name ||
          each.getAttribute("aria-label") === name
      ),
  };
};

describe("an admin waiting for Grasp's go", () => {
  beforeEach(() => {
    // Stephen keeps quiet: nothing here asks core to say a line.
    setVoiceOn(false);
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("is told the setup is finished and the interviews are being processed, with their page a click away", async () => {
    const page = await waiting([]);
    expect({
      title: page.says("Your setup is finished"),
      body: page.says(
        "Grasp is now processing your team’s interviews as they come in. Grasp will let you know when you can start using it."
      ),
      interviews: page.button("See how the interviews are going") !== undefined,
    }).toStrictEqual({ title: true, body: true, interviews: true });
  });

  it("goes back to the setup's screens by the foot's Back, as on any of its screens", async () => {
    const page = await waiting([]);
    await act(async () => {
      page.button("Back")?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settled();
    expect({ at: page.at(), looks: page.looks.asked }).toStrictEqual({
      at: "/setup/about",
      looks: 0,
    });
  });

  it("is told only that Grasp will say when, with nothing to follow, where nobody is interviewed", async () => {
    const page = await waiting([], false);
    expect({
      body: page.says("Grasp will let you know when you can start using it."),
      processing: page.says("processing"),
      interviews: page.button("See how the interviews are going") !== undefined,
    }).toStrictEqual({ body: true, processing: false, interviews: false });
  });

  it("stays while core says the go wasn't given or can't be asked, and goes in at the look at which it says it was", async () => {
    const page = await waiting([
      new Error("The onboarding is out of reach."),
      false,
      true,
    ]);
    const before = { at: page.at(), looks: page.looks.asked };
    await nextLook();
    const failed = page.at();
    await nextLook();
    const notYet = page.at();
    await nextLook();

    expect({
      before,
      failed,
      notYet,
      given: page.at(),
      looks: page.looks.asked,
    }).toStrictEqual({
      before: { at: "/setup", looks: 0 },
      failed: "/setup",
      notYet: "/setup",
      given: "/",
      looks: 3,
    });
  });

  it("does nothing with a look that comes back once they left for the interviews' page", async () => {
    const answer = Promise.withResolvers<boolean>();
    const page = await waiting([answer.promise]);
    await nextLook();
    await act(async () => {
      page.button("See how the interviews are going")?.click();
      await vi.advanceTimersByTimeAsync(0);
    });
    await settled();
    const left = page.at();
    await act(async () => {
      answer.resolve(true);
      await vi.advanceTimersByTimeAsync(0);
    });
    await settled();
    await nextLook();

    expect({ left, after: page.at(), looks: page.looks.asked }).toStrictEqual({
      left: "/onboarding/interviews",
      after: "/onboarding/interviews",
      looks: 1,
    });
  });
});
