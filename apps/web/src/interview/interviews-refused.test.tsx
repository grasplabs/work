// @vitest-environment happy-dom
import type { InterviewApi } from "@grasp-os/shared/interview-links";
import { interviewPagePath } from "@grasp-os/shared/page-paths";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import type { SessionEnded } from "../core-connection.ts";
import { Route as rootRoute } from "../routes/__root.tsx";
import { coreStandIn } from "../test-core.ts";
import { interviewsRoute } from "./route.tsx";
import {
  askedNames,
  coreFailing,
  fakeInterview,
  refusedWith,
} from "./test-interview.ts";

// The interviews' page (`/interviews`) opening nothing, through its route,
// on the tab's real connection to a stand-in core whose interview is faked
// (test-interview.ts). An account no interview went to is refused alike
// whoever it is (`interview.not_found`), so the page tells nothing about
// whose an interview is: it says the interview can't be opened, in their
// language from core's code, and offers the way out to sign in as someone
// else: signing out. A core that is busy or failing for a moment is no
// refusal: the page says to wait a moment, and asks again.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === name
  );

/** Core refusing the interview to whoever is signed in: they have none. */
const noneForThem: Partial<InterviewApi> = {
  open: async () => {
    await Promise.resolve();
    throw refusedWith("interview.not_found");
  },
};

/**
 * The page opened at `/interviews`, someone signed in, core's interview
 * answering as `answers` does, once the page says `showing`: what the
 * interview was asked, what the page sent over the network, how the
 * tab's session was ended, how often core was asked for the interview,
 * and how often the page let go of it.
 */
const shown = async (
  answers: Partial<InterviewApi> = noneForThem,
  showing = "This interview can't be opened"
) => {
  const posted: string[] = [];
  const ended: SessionEnded[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string) => Promise<Response>>(async (input) => {
      await Promise.resolve();
      posted.push(input);
      return Response.json({});
    })
  );
  const { api, asked, released } = fakeInterview(answers);
  const interviews: { asked: number; links: (string | undefined)[] } = {
    asked: 0,
    links: [],
  };
  const core = new CoreConnection({
    onSessionEnded: (why) => {
      ended.push(why);
    },
    connect: () => {
      const { api: coreApi, standIn } = coreStandIn({
        authenticate: async () =>
          await Promise.resolve({
            whoami: async () => await Promise.resolve({ userId: "one" }),
          }),
      });
      Reflect.set(standIn, "interview", (link?: string) => {
        interviews.asked += 1;
        interviews.links.push(link);
        return api;
      });
      return coreApi;
    },
    watchPage: () => {
      // The page never comes back to the tab in these tests.
    },
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([interviewsRoute]),
    history: createMemoryHistory({ initialEntries: [interviewPagePath] }),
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
  return { asked, posted, ended, interviews, released };
};

/** Takes the page away, and what it stubbed. */
const unmounted = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  localStorage.clear();
};

describe("the interviews' page for an account no interview went to", () => {
  afterEach(unmounted);

  it("says the interview can't be opened, in their language from core's code, and signs out whoever is signed in", async () => {
    const { posted, ended } = await shown();
    const refused = {
      said: text().includes(
        "No interview is waiting for this account. Sign in with the work account your invitation was sent to."
      ),
      wayOut: button("Sign out") !== undefined,
    };
    await act(async () => {
      button("Sign out")?.click();
      await Promise.resolve();
    });
    await until(() => ended.length > 0, "the sign-out");

    expect({ refused, signedOut: posted.at(-1), ended }).toStrictEqual({
      refused: { said: true, wayOut: true },
      signedOut: "/api/auth/sign-out",
      ended: ["signed-out"],
    });
  });

  it("says to wait a moment while core is busy or failing, never that the interview can't be opened, and asks again on a press, of the interview it has, let go of as the page goes", async () => {
    const { asked, interviews, released } = await shown(
      {
        open: async () => {
          await Promise.resolve();
          throw coreFailing();
        },
      },
      "One moment"
    );
    const said = {
      busy: text().includes(
        "Grasp is busy for a moment. Your interview opens by itself shortly."
      ),
      deadEnd: text().includes("This interview can't be opened"),
    };
    const askedBefore = asked.length;
    await act(async () => {
      button("Try again")?.click();
      await Promise.resolve();
    });
    await until(() => asked.length > askedBefore, "the next ask");
    const heldOn = released.count;
    act(() => {
      root?.unmount();
    });
    root = undefined;
    await Promise.resolve();

    expect({
      said,
      asked: askedNames(asked),
      interviews: interviews.asked,
      heldOn,
      released: released.count,
    }).toStrictEqual({
      said: { busy: true, deadEnd: false },
      asked: ["open", "open"],
      interviews: 1,
      heldOn: 0,
      released: 1,
    });
  });
});

describe("the interviews' page where a link's secret alone opens an interview", () => {
  afterEach(unmounted);

  it("takes the secret from after the address's `#`, out of the address at once, and opens the interview with it", async () => {
    const secret = "b".repeat(43);
    window.history.replaceState(null, "", `${interviewPagePath}#${secret}`);
    const { interviews } = await shown();
    expect({
      address: `${window.location.pathname}${window.location.search}${window.location.hash}`,
      links: interviews.links,
    }).toStrictEqual({ address: interviewPagePath, links: [secret] });
  });
});
