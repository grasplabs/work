// @vitest-environment happy-dom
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
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { SessionEnded } from "../core-connection.ts";
import { keptKey } from "../onboarding/kept.ts";
import { Route } from "../routes/interview.tsx";
import { keepWhileSigningIn } from "./signing-in.ts";

// The page of an interview link that opens nothing (`/interview#<secret>`),
// through its route, against core's interview route faked as `fetch`
// answers it: a link nobody made, or one made for another account than the
// one signed in, which core refuses alike (`interview.link_invalid`), so
// the page tells nothing about whose it is. It says the interview can't be
// opened, in core's words, and offers the way out to sign in as someone
// else: signing out. A link with no secret at all needs no way out. Back
// from signing in for it, what anyone typed in Grasp on this browser and
// didn't send is forgotten: the page never learns who signed in. A core
// that is busy or failing for a moment is no link that opens nothing: the
// page says to wait a moment, and asks again.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await Route.options.component?.preload?.();

let root: Root | undefined;

/**
 * Waits until `ready` says so, React's updates flushed at each look. Fails
 * with `what` when it doesn't come.
 */
const until = async (ready: () => boolean, what: string): Promise<void> => {
  await vi.waitFor(
    async () => {
      await act(async () => {
        await Promise.resolve();
      });
      if (!ready()) {
        throw new Error(`Still waiting for ${what}`);
      }
    },
    { timeout: 2000, interval: 5 }
  );
};

const text = (): string => document.body.textContent ?? "";

/** Core refusing the link to whoever is signed in. */
const linkInvalid = (): Response =>
  Response.json(
    {
      code: "interview.link_invalid",
      // Core's own words, in English: the page says it in theirs.
      message: "No interview opens on this link.",
    },
    { status: 404 }
  );

/**
 * The link's page opened with `secret`, core answering it as `answer`
 * does (by default refusing it to whoever is signed in), once the page
 * says `showing`: every address the page asked, and how the tab's
 * session was ended.
 */
const shown = async (
  secret: string,
  answer: () => Response = linkInvalid,
  showing = "This interview can't be opened"
) => {
  const posted: string[] = [];
  const ended: SessionEnded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string) => Promise<Response>>(async (input) => {
      await Promise.resolve();
      posted.push(input);
      return input === "/api/auth/sign-out" ? Response.json({}) : answer();
    })
  );
  window.history.replaceState(null, "", `/interview#${secret}`);
  const core = {
    signOutPressed: () => () => {
      // Core signs out every sign-out in these tests.
    },
    end: (why: SessionEnded) => {
      ended.push(why);
    },
  };
  const top = createRootRoute({ component: Outlet });
  const pageAt = {
    id: "/interview",
    path: "/interview",
    getParentRoute: () => top,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/interview"] }),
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
  await until(() => text().includes(showing), showing);
  return { posted, ended };
};

const signOut = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === "Sign out"
  );

/** Takes the page away, and what it stubbed. */
const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
  window.history.replaceState(null, "", "/");
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
};

describe("an interview link that opens nothing", () => {
  afterEach(unmounted);

  it("says the interview can't be opened, in their language from core's code, and signs out whoever is signed in for another account", async () => {
    const { posted, ended } = await shown("s".repeat(43));
    const refused = {
      said:
        text().includes(
          "This link doesn't work. Ask whoever sent it for a new one."
        ) && !text().includes("No interview opens on this link."),
      wayOut: signOut() !== undefined,
    };
    await act(async () => {
      signOut()?.click();
      await Promise.resolve();
    });
    await until(() => ended.length > 0, "the sign-out");

    expect({ refused, signedOut: posted.at(-1), ended }).toStrictEqual({
      refused: { said: true, wayOut: true },
      signedOut: "/api/auth/sign-out",
      ended: ["signed-out"],
    });
  });

  it("forgets what anyone typed in Grasp on this browser and didn't send once back from signing in for the link, whoever signed in", async () => {
    const draft = "grasp.chat.draft.ada.chat-1";
    localStorage.setItem(draft, JSON.stringify({ text: "Who owes us?" }));
    localStorage.setItem(keptKey("ada"), JSON.stringify({ message: "Hi" }));
    // Away signing in: the sign-in sends the page back without its `#`.
    keepWhileSigningIn("s".repeat(43));

    await shown("");

    expect({
      draft: localStorage.getItem(draft),
      setup: localStorage.getItem(keptKey("ada")),
    }).toStrictEqual({ draft: null, setup: null });
  });

  it("says to wait a moment while core is busy or failing, never that the link opens nothing, and asks again on a press", async () => {
    const { posted } = await shown(
      "s".repeat(43),
      () => Response.json({ message: "Busy." }, { status: 503 }),
      "One moment"
    );
    const said = {
      busy: text().includes(
        "Grasp is busy for a moment. Your interview opens by itself shortly."
      ),
      deadEnd: text().includes("This interview can't be opened"),
    };
    const asked = posted.length;
    const again = [...document.querySelectorAll("button")].find(
      (each) => each.textContent === "Try again"
    );
    await act(async () => {
      again?.click();
      await Promise.resolve();
    });
    await until(() => posted.length > asked, "the next ask");

    expect({ said, askedAgain: posted.at(-1) === posted[0] }).toStrictEqual({
      said: { busy: true, deadEnd: false },
      askedAgain: true,
    });
  });

  it("says a link with no secret doesn't work, and asks core nothing", async () => {
    const { posted } = await shown("");

    expect({
      said: text().includes(
        "This link doesn't work. Ask whoever sent it for a new one."
      ),
      wayOut: signOut() !== undefined,
      posted,
    }).toStrictEqual({ said: true, wayOut: false, posted: [] });
  });
});
