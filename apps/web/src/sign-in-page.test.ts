// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { CoreConnection } from "./core-connection.ts";
import { keptKey } from "./onboarding/kept.ts";
import { Route } from "./routes/sign-in.tsx";
import { coreStandIn } from "./test-core.ts";

// The sign-in page (`/sign-in`) as its route loads, on the tab's real
// connection to a stand-in core that says nobody is signed in, and core's
// own session read faked as `fetch` answers it. While the company's
// onboarding keeps Grasp closed, someone an interview went to who signs
// in here gets a session for their interview alone, which the connection
// never sees, as a guest nothing is shared with yet does: the page reads
// it, and keeps nobody's typed text for them, as an interview's own
// sign-in doesn't (core-connection.ts `forgetTyped`); the one with an
// interview goes to it, the page loaded anew there. Nobody signed in at
// all forgets none of it: it stays for the person whose session it was,
// until the next sign-in. A press on a way in starts a sign-in that asks
// the IdP for nothing more, and for its account picker once the page
// shows why the last one was refused, so the person can choose another
// account.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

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
  id: "/sign-in",
  path: "/sign-in",
  getParentRoute: () => top,
};
// SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);

/** The sign-in route alone, as the app's router has it, on `core`, opened at `at`. */
const routerOn = (core: CoreConnection, at = "/sign-in") =>
  createRouter({
    routeTree: top.addChildren([page]),
    history: createMemoryHistory({ initialEntries: [at] }),
    context: { core },
  });

const idp = "https://idp.test/authorize";

const startSchema = z.looseObject({ additionalParams: z.unknown().optional() });

const microsoftButton = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    each.textContent.includes("Continue with Microsoft")
  );

/**
 * The sign-in page opened at `at`, Microsoft's way in pressed: what each
 * start asked the IdP for beyond the sign-in itself, once the page left
 * for the IdP core named.
 */
const askedOfIdpAt = async (at: string): Promise<unknown[]> => {
  const asked: unknown[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
      async (input, init) => {
        await Promise.resolve();
        if (input !== "/api/auth/sign-in/sso") {
          return Response.json(null);
        }
        const body: unknown =
          typeof init?.body === "string" ? JSON.parse(init.body) : null;
        asked.push(startSchema.parse(body).additionalParams);
        return Response.json({ url: idp });
      }
    )
  );
  const left: string[] = [];
  vi.spyOn(window.location, "assign").mockImplementation((address) => {
    left.push(String(address));
  });
  const router = routerOn(signedOut(), at);
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      createElement(
        I18nProvider,
        { i18n },
        createElement(RouterProvider, { router })
      )
    );
    await router.load();
  });
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      if (microsoftButton() === undefined) {
        throw new Error(
          `Still waiting for the ways in: ${document.body.textContent}`
        );
      }
    },
    { timeout: 2000, interval: 5 }
  );
  await act(async () => {
    microsoftButton()?.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    expect(left).toStrictEqual([idp]);
  });
  act(() => {
    root.unmount();
  });
  host.remove();
  return asked;
};

/**
 * The sign-in page loaded, core's session read answering `session`: where
 * the page went, loaded anew, if it went anywhere.
 */
const loaded = async (session: unknown): Promise<string[]> => {
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string) => Promise<Response>>(async () => {
      await Promise.resolve();
      return Response.json(session);
    })
  );
  const went: string[] = [];
  vi.spyOn(window.location, "replace").mockImplementation((address) => {
    went.push(String(address));
  });
  vi.spyOn(window.location, "assign").mockImplementation((address) => {
    went.push(String(address));
  });
  await routerOn(signedOut()).load();
  return went;
};

describe("the sign-in page", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
  });

  it("sends someone signed in for their interview alone to it, loaded anew, keeping nobody's typed text", async () => {
    typed();

    const went = await loaded({
      session: { interview: true },
      user: { email: "noor@acme.test" },
    });

    expect({ went, typed: stillTyped() }).toStrictEqual({
      went: [interviewPagePath],
      typed: { draft: false, setup: false },
    });
  });

  it("keeps nobody's typed text once a guest is signed in that nothing is shared with yet", async () => {
    typed();

    await loaded({
      session: { guest: true },
      user: { email: "guest@partner.test" },
    });

    expect(stillTyped()).toStrictEqual({ draft: false, setup: false });
  });

  it("asks the IdP for its account picker on the sign-in after a refused one alone", async () => {
    const fresh = await askedOfIdpAt("/sign-in");
    const again = await askedOfIdpAt("/sign-in?error=guest_not_allowed");

    expect({ fresh, again }).toStrictEqual({
      fresh: [undefined],
      again: [{ prompt: "select_account" }],
    });
  });

  it("forgets no typed text with nobody signed in at all", async () => {
    typed();

    await loaded(null);

    expect(stillTyped()).toStrictEqual({ draft: true, setup: true });
  });
});
