import { roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { hasNotLoaded } from "../load-from-core.tsx";
import { Route } from "../routes/_shell.workflows.$workflow.tsx";
import { coreStandIn } from "../test-core.ts";

// A workflow's page, read through the tab's real connection: every read
// leaves at once, those of its builders and admins too. Core refuses a
// draft and kept state to someone who only uses the workflow; the page
// reads that as none, never as the person's role changed under it, so the
// connection doesn't ask core who they are again, and the page shows no
// failure.

const workflow = "wf-invoices";

const member: Identity = {
  userId: "max",
  email: "max@acme.test",
  name: "Max",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

const refused = async (): Promise<never> => {
  await Promise.resolve();
  throw roleErrors.create("role.forbidden");
};

/**
 * Core answering the page's reads for someone who uses `workflow`, each
 * once `open` resolves, and what it was asked, in order.
 */
const coreFor = (open: Promise<boolean>) => {
  const asked: string[] = [];
  const answer =
    <T>(name: string, value: () => Promise<T>) =>
    async (): Promise<T> => {
      asked.push(name);
      await open;
      return await value();
    };
  const session = {
    whoami: async () => {
      asked.push("whoami");
      return await Promise.resolve(member);
    },
    workflowResources: {
      get: answer(
        "get",
        async () => await Promise.resolve({ id: workflow, role: "user" })
      ),
      draft: answer("draft", refused),
      state: answer("state", refused),
      params: answer("params", async () => await Promise.resolve({})),
      runs: answer("runs", async () => await Promise.resolve([])),
      askable: answer("askable", async () => await Promise.resolve(false)),
      activity: answer("activity", async () => await Promise.resolve([])),
      triggers: {
        list: answer("triggers.list", async () => await Promise.resolve([])),
      },
    },
    versions: {
      list: answer("versions.list", async () => await Promise.resolve([])),
    },
    decisions: {
      waiting: answer(
        "decisions.waiting",
        async () => await Promise.resolve([])
      ),
    },
    members: {
      list: answer("members.list", async () => await Promise.resolve([])),
    },
    workflows: {
      overview: answer(
        "workflows.overview",
        async () => await Promise.resolve([])
      ),
    },
  };
  const core = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({ authenticate: async () => await Promise.resolve(session) })
        .api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });
  return { core, asked };
};

/** Lets everything sent so far go out: one task, no answer yet given. */
const nextTask = async (): Promise<void> => {
  const { promise, resolve } = Promise.withResolvers<boolean>();
  setTimeout(() => {
    resolve(true);
  }, 0);
  await promise;
};

describe("a workflow's page", () => {
  it("reads everything in one round for someone who only uses it, refused its draft and kept state without a failure or a second ask of who they are", async () => {
    const { promise: open, resolve } = Promise.withResolvers<boolean>();
    const { core, asked } = coreFor(open);
    let roleRefusals = 0;
    core.onRoleRefused(() => {
      roleRefusals += 1;
    });
    // The tab's connection, open and signed in before the page reads.
    await core.person();
    const signedIn = asked.length;
    const top = createRootRoute();
    const shell = createRoute({
      getParentRoute: () => top,
      id: "_shell",
      beforeLoad: () => ({ identity: member }),
    });
    const pageAt = {
      id: "/workflows/$workflow",
      path: "/workflows/$workflow",
      getParentRoute: () => shell,
    };
    // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    const placed = pageAt as Parameters<typeof Route.update>[0];
    const router = createRouter({
      routeTree: top.addChildren([shell.addChildren([Route.update(placed)])]),
      history: createMemoryHistory({
        initialEntries: [`/workflows/${workflow}`],
      }),
      context: { core },
    });
    const loading = router.load();
    await nextTask();
    // Everything the page reads has gone out before core answered any of it.
    const beforeAnswers = asked.slice(signedIn).toSorted();
    resolve(true);
    await loading;
    const page: unknown = router.state.matches.at(-1)?.loaderData;
    const field = (key: string): unknown =>
      typeof page === "object" && page !== null && key in page
        ? Reflect.get(page, key)
        : "not read";

    expect({
      beforeAnswers,
      afterwards: asked.slice(signedIn + beforeAnswers.length),
      roleRefusals,
      whoami: asked.filter((name) => name === "whoami").length,
      draft: field("draft"),
      state: field("state"),
      failure: hasNotLoaded(page),
    }).toStrictEqual({
      beforeAnswers: [
        "activity",
        "askable",
        "decisions.waiting",
        "draft",
        "get",
        "members.list",
        "params",
        "runs",
        "state",
        "triggers.list",
        "versions.list",
        "workflows.overview",
      ],
      afterwards: [],
      roleRefusals: 0,
      whoami: 1,
      draft: undefined,
      state: undefined,
      failure: false,
    });
  });
});
