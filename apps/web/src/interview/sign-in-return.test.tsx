// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { keptKey } from "../onboarding/kept.ts";
import { Route } from "../routes/interview.tsx";
import { coreStandIn } from "../test-core.ts";

// An interview link opened signed out (`/interview#<secret>`), through its
// route, on the tab's real connection to a stand-in core and core's routes
// faked as `fetch` answers them. The page never learns who signs in, so
// back from a sign-in started on it, it forgets what anyone typed in Grasp
// on this browser and didn't send (interview/api.ts `linkSecret`). Only a
// sign-in started there counts: a page that merely showed its sign-in, and
// was opened again, forgets nothing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

let root: Root | undefined;

const secret = "s".repeat(43);
const draft = "grasp.chat.draft.ada.chat-1";

/** What someone typed in Grasp on this browser and didn't send. */
const typed = (): void => {
  localStorage.setItem(draft, JSON.stringify({ text: "Who owes us?" }));
  localStorage.setItem(keptKey("ada"), JSON.stringify({ message: "Hi" }));
};

/** What of it this browser still keeps. */
const stillTyped = () => ({
  draft: localStorage.getItem(draft) !== null,
  setup: localStorage.getItem(keptKey("ada")) !== null,
});

/** Where the page left for to sign in. */
const left: string[] = [];

const button = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === "Sign in with Microsoft"
  );

/** The tab's connection to a stand-in core where nobody is signed in. */
const signedOut = (): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody is signed in to end.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () => {
          await Promise.resolve();
          throw authErrors.create("auth.unauthenticated");
        },
        signInOptions: async () =>
          await Promise.resolve([
            { providerId: "microsoft", label: "Microsoft", staff: false },
          ]),
      }).api,
    watchPage: () => {
      // The page never comes back to the tab in these tests.
    },
  });

const top = createRootRoute({ component: Outlet });
const pageAt = {
  id: "/interview",
  path: "/interview",
  getParentRoute: () => top,
};
// SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);

/** The interview's route alone, as the app's router has it, on `core`. */
const routerOn = (core: CoreConnection) =>
  createRouter({
    routeTree: top.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/interview"] }),
    context: { core },
  });

/** The page opened at `address`, nobody signed in, until it asks to sign in. */
const opened = async (address: string): Promise<void> => {
  window.history.replaceState(null, "", address);
  const router = routerOn(signedOut());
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
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      if (button() === undefined) {
        throw new Error("Still waiting for the sign-in");
      }
    },
    { timeout: 2000, interval: 5 }
  );
};

/** Takes the page away, as a reload does. */
const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
};

describe("an interview link opened signed out", () => {
  beforeAll(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn<(input: string) => Promise<Response>>(async (input) => {
        await Promise.resolve();
        return input === "/api/auth/sign-in/sso"
          ? Response.json({ url: "https://idp.test/authorize" })
          : Response.json(
              { code: "interview.sign_in", message: "Sign in first." },
              { status: 401 }
            );
      })
    );
    vi.spyOn(window.location, "assign").mockImplementation((address) => {
      left.push(String(address));
    });
  });

  afterEach(() => {
    unmounted();
    window.history.replaceState(null, "", "/");
    localStorage.clear();
    sessionStorage.clear();
    left.length = 0;
  });

  afterAll(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("forgets nothing when its sign-in is only shown, and the page opened again", async () => {
    typed();

    await opened(`/interview#${secret}`);
    unmounted();
    await opened(`/interview#${secret}`);

    expect(stillTyped()).toStrictEqual({ draft: true, setup: true });
  });

  it("forgets what anyone typed in Grasp and didn't send once back from a sign-in started there", async () => {
    typed();
    await opened(`/interview#${secret}`);
    await act(async () => {
      button()?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(left).toStrictEqual(["https://idp.test/authorize"]);
    });
    unmounted();

    // Back from the sign-in, without what followed the `#`.
    await opened("/interview");

    expect(stillTyped()).toStrictEqual({ draft: false, setup: false });
  });
});
