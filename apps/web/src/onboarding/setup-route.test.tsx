// @vitest-environment happy-dom
import { authErrors } from "@grasp-os/shared/errors";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { Route as SetupRoute } from "../routes/setup.tsx";
import { coreStandIn, tabOn } from "../test-core.ts";

// The setup's address (routes/setup.tsx), checked by the route's own
// `beforeLoad` on a fake core that says who is signed in: a screen no flow
// has any more goes home, never to a page of its own; anyone but an admin
// goes home too, and nobody signed in signs in first. The page itself and
// what it reads are left out: only where the address leads is tried.

/** Someone signed in, as `role`. */
const signedInAs = (role: Identity["role"]): Identity => ({
  userId: "one",
  email: "someone@acme.test",
  name: "Someone",
  role,
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
});

/** The tab's connection to a core that signs nobody in, as core refuses them. */
const nobodyOn = (): CoreConnection =>
  new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.reject(authErrors.create("auth.unauthenticated")),
      }).api,
    watchPage: () => {
      // The page never comes back here.
    },
    clock: { now: () => 0, visible: () => true },
  });

/** Where the router stands once `href` is opened, as `identity` (or nobody). */
const landedOn = async (
  href: string,
  identity: Identity | null
): Promise<string> => {
  const core =
    identity === null
      ? nobodyOn()
      : tabOn({ whoami: async () => await Promise.resolve(identity) });
  const root = createRootRouteWithContext<{ core: CoreConnection }>()();
  const { validateSearch, beforeLoad: check } = SetupRoute.options;
  const setup = createRoute({
    getParentRoute: () => root,
    path: "/setup",
    validateSearch,
    beforeLoad: async ({ context, location, search }): Promise<unknown> =>
      // SAFETY: what the setup's check reads of its options: the router's
      // context, where the person is going, and the step they asked for.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      await check?.({ context, location, search } as never),
    loader: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: "/" }),
      createRoute({ getParentRoute: () => root, path: "/sign-in" }),
      setup,
    ]),
    history: createMemoryHistory({ initialEntries: [href] }),
    context: { core },
  });
  await router.load();
  return router.state.location.pathname;
};

describe("the setup's address", () => {
  it.each(["listening", "review", "open"])(
    "sends an admin asking for the %s screen home",
    async (step) => {
      await expect(
        landedOn(`/setup?step=${step}`, signedInAs("admin"))
      ).resolves.toBe("/");
    }
  );

  it("keeps an admin on a screen the flow has", async () => {
    await expect(
      landedOn("/setup?step=team", signedInAs("admin"))
    ).resolves.toBe("/setup");
  });

  it("sends nobody signed in to sign in first, whatever screen is asked", async () => {
    await expect(landedOn("/setup?step=listening", null)).resolves.toBe(
      "/sign-in"
    );
  });

  it.each(["listening", "team"])(
    "sends a member asking for the %s screen home",
    async (step) => {
      await expect(
        landedOn(`/setup?step=${step}`, signedInAs("user"))
      ).resolves.toBe("/");
    }
  );
});
