// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
} from "@tanstack/react-router";
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "./core-connection.ts";
import { keptKey } from "./onboarding/kept.ts";
import { Route } from "./routes/sign-in.tsx";
import { coreStandIn } from "./test-core.ts";

// The sign-in page (`/sign-in`) as its route loads, on the tab's real
// connection to a stand-in core that says nobody is signed in, and core's
// own session read faked as `fetch` answers it. While the company's
// onboarding keeps Grasp closed, someone an interview link went to who
// signs in here gets a session for their interview alone, which the
// connection never sees, as a guest nothing is shared with yet does: the
// page reads it, and keeps nobody's typed text for them, as an
// interview's own sign-in doesn't (core-connection.ts
// `forgetTyped`). Nobody signed in at all forgets none of it: it stays
// for the person whose session it was, until the next sign-in.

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

/** The sign-in route alone, as the app's router has it, on `core`. */
const routerOn = (core: CoreConnection) =>
  createRouter({
    routeTree: top.addChildren([page]),
    history: createMemoryHistory({ initialEntries: ["/sign-in"] }),
    context: { core },
  });

/** The sign-in page loaded, core's session read answering `session`. */
const loaded = async (session: unknown): Promise<void> => {
  vi.stubGlobal(
    "fetch",
    vi.fn<(input: string) => Promise<Response>>(async () => {
      await Promise.resolve();
      return Response.json(session);
    })
  );
  await routerOn(signedOut()).load();
};

describe("the sign-in page", () => {
  // The page's code is a chunk of its own (the router plugin splits each
  // route's component), which the first load imports: loaded once here,
  // before any test's clock starts, as the app loads it ahead.
  beforeAll(async () => {
    await routerOn(signedOut()).loadRouteChunk(page);
  }, 60_000);

  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it("keeps nobody's typed text once someone is signed in for their interview alone", async () => {
    typed();

    await loaded({
      session: { interview: true },
      user: { email: "noor@acme.test" },
    });

    expect(stillTyped()).toStrictEqual({ draft: false, setup: false });
  });

  it("keeps nobody's typed text once a guest is signed in that nothing is shared with yet", async () => {
    typed();

    await loaded({
      session: { guest: true },
      user: { email: "guest@partner.test" },
    });

    expect(stillTyped()).toStrictEqual({ draft: false, setup: false });
  });

  it("forgets no typed text with nobody signed in at all", async () => {
    typed();

    await loaded(null);

    expect(stillTyped()).toStrictEqual({ draft: true, setup: true });
  });
});
