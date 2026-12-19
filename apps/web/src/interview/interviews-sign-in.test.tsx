// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import type {
  InterviewApi,
  InterviewSession,
} from "@grasp-os/shared/interview-links";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import { z } from "zod";

import { CoreConnection } from "../core-connection.ts";
import { keptKey } from "../onboarding/kept.ts";
import { Route as rootRoute } from "../routes/__root.tsx";
import { coreStandIn } from "../test-core.ts";
import { releaseInterview } from "./kept.ts";
import { stopLoop } from "./loop.ts";
import { interviewsRoute } from "./route.tsx";
import { askedNames, fakeInterview, refusedWith } from "./test-interview.ts";

// The interviews' page (`/interviews`), through its route, on the tab's
// real connection to a stand-in core whose interview is faked
// (test-interview.ts), and core's sign-in start faked as `fetch` answers
// it. Signed out, it asks to sign in with the company's sign-in alone
// (Grasp's staff open nobody's interview), coming back to the page. The
// page never learns who signs in, so as they leave to sign in, what
// anyone typed in Grasp on this browser and didn't send goes; a sign-in
// merely shown forgets nothing. Signed in, the interview opens, at its
// first screen.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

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
/** What the page asked core's sign-in to start with. */
const started: unknown[] = [];

const text = (): string => document.body.textContent ?? "";

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.textContent === name
  );

/** Core's interview to whoever is signed out: sign in first. */
const signInFirst: Partial<InterviewApi> = {
  open: async () => {
    await Promise.resolve();
    throw refusedWith("interview.sign_in");
  },
};

/** Their interview, not begun yet. */
const session: InterviewSession = {
  state: "open",
  name: "Oli",
  team: "Ops",
  lead: null,
  kind: "own",
  closes: "2026-12-31",
  closed: false,
  reminds: false,
  readOnly: false,
  progress: null,
  feedback: null,
  version: 0,
  withdrawn: false,
  removing: false,
};

/**
 * The tab's connection to a stand-in core, someone signed in or not, that
 * offers the company's sign-in and Grasp's staff's, its interview
 * answering as `answers` does.
 */
const coreOn = (
  signedIn: boolean,
  answers: Partial<InterviewApi>
): {
  core: CoreConnection;
  asked: ReturnType<typeof fakeInterview>["asked"];
} => {
  const { api, asked } = fakeInterview(answers);
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () => {
      const { api: coreApi, standIn } = coreStandIn({
        authenticate: async () => {
          await Promise.resolve();
          if (!signedIn) {
            throw authErrors.create("auth.unauthenticated");
          }
          return {
            whoami: async () => await Promise.resolve({ userId: "one" }),
          };
        },
        signInOptions: async () =>
          await Promise.resolve([
            { providerId: "microsoft", label: "Microsoft", staff: false },
            { providerId: "grasp-staff", label: "Grasp", staff: true },
          ]),
      });
      Reflect.set(standIn, "interview", () => api);
      return coreApi;
    },
    watchPage: () => {
      // The page never comes back to the tab in these tests.
    },
  });
  return { core, asked };
};

/** The page opened at `at` (`/interviews`) on `core`, until `ready` says so. */
const opened = async (
  core: CoreConnection,
  ready: () => boolean,
  what: string,
  at = interviewPagePath
): Promise<void> => {
  const router = createRouter({
    routeTree: rootRoute.addChildren([interviewsRoute]),
    history: createMemoryHistory({ initialEntries: [at] }),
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

/** Signed out, at `at`, until the page asks to sign in. */
const openedSignedOut = async (at?: string): Promise<void> => {
  await opened(
    coreOn(false, signInFirst).core,
    () => button("Sign in with Microsoft") !== undefined,
    "the sign-in",
    at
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

const startSchema = z.looseObject({
  callbackURL: z.string(),
  additionalParams: z.unknown().optional(),
});

describe("the interviews' page", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(
        async (input, init) => {
          await Promise.resolve();
          if (input !== "/api/auth/sign-in/sso") {
            return new Response(null, { status: 404 });
          }
          started.push(
            JSON.parse(typeof init?.body === "string" ? init.body : "{}")
          );
          return Response.json({ url: "https://idp.test/authorize" });
        }
      )
    );
    vi.spyOn(window.location, "assign").mockImplementation((address) => {
      left.push(String(address));
    });
  });

  afterEach(() => {
    unmounted();
    i18n.loadAndActivate({ locale: "en", messages: {} });
    stopLoop();
    releaseInterview();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    localStorage.clear();
    left.length = 0;
    started.length = 0;
  });

  it("asks someone signed out to sign in with the company's sign-in alone, coming back to it", async () => {
    await openedSignedOut();
    const offered = {
      company: button("Sign in with Microsoft") !== undefined,
      staff: button("Sign in with Grasp") !== undefined,
    };
    await act(async () => {
      button("Sign in with Microsoft")?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(left).toStrictEqual(["https://idp.test/authorize"]);
    });

    expect({
      offered,
      backTo: started.map((body) => startSchema.parse(body).callbackURL),
      askedOfIdp: started.map(
        (body) => startSchema.parse(body).additionalParams
      ),
    }).toStrictEqual({
      offered: { company: true, staff: false },
      backTo: [interviewPagePath],
      askedOfIdp: [undefined],
    });
  });

  it("asks the IdP for its account picker on the sign-in after a refused one", async () => {
    await openedSignedOut(`${interviewPagePath}?error=guest_not_allowed`);
    await act(async () => {
      button("Sign in with Microsoft")?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(left).toStrictEqual(["https://idp.test/authorize"]);
    });

    expect(
      started.map((body) => startSchema.parse(body).additionalParams)
    ).toStrictEqual([{ prompt: "select_account" }]);
  });

  it("forgets nothing anyone typed when its sign-in is only shown, and the page opened again", async () => {
    typed();

    await openedSignedOut();
    unmounted();
    await openedSignedOut();

    expect(stillTyped()).toStrictEqual({ draft: true, setup: true });
  });

  it("forgets what anyone typed in Grasp and didn't send as they leave to sign in", async () => {
    typed();
    await openedSignedOut();
    await act(async () => {
      button("Sign in with Microsoft")?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(left).toStrictEqual(["https://idp.test/authorize"]);
    });

    expect(stillTyped()).toStrictEqual({ draft: false, setup: false });
  });

  it("opens their interview once they are signed in", async () => {
    const { core, asked } = coreOn(true, {
      open: async () => await Promise.resolve(session),
    });

    // Its first screen: the language they talk in.
    await opened(
      core,
      () => text().includes("Pick your language"),
      "their interview"
    );

    expect({
      asked: askedNames(asked),
      signIn: button("Sign in with Microsoft") !== undefined,
    }).toStrictEqual({ asked: ["open"], signIn: false });

    // Another language is the same visit: nothing of it is let go of and opened anew.
    await act(async () => {
      i18n.loadAndActivate({ locale: "nl", messages: {} });
      await Promise.resolve();
    });
    expect({
      asked: askedNames(asked),
      there: text().includes("Pick your language"),
    }).toStrictEqual({ asked: ["open"], there: true });
  });
});
