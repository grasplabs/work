import { roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { describe, expect, it } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { hasNotLoaded } from "../load-from-core.tsx";
import { Route } from "../routes/_shell.workflows.$workflow.tsx";
import { coreStandIn } from "../test-core.ts";

// A workflow's page, its route's loader read through the tab's real
// connection: every read leaves at once, those of its builders and admins
// too, and the drawing of its live version beside them, with the catalog
// that names each step's app. Core refuses a draft (its definition, and
// the draft its builders share with where its set-up stands) and kept state to
// someone who only uses the workflow; the page reads that as none, never
// as the person's role changed under it, so the connection doesn't ask
// core who they are again, and the page shows no failure. They keep the
// live version's drawing, for its Steps.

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
 * Lets every promise already on its way take its next steps: a bounded
 * number of turns, as a read that leaves at once has left by then.
 */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await Promise.resolve();
  }
};

/** The live version as core draws it for someone who uses it. */
const live = {
  version: 2,
  diagram: {
    tasks: [
      {
        id: "approve",
        pointer: "/steps/0",
        kind: "decide",
        label: "Approve the invoice",
        detail: "approval",
        guarded: false,
        app: null,
        next: { kind: "continue" },
        scopes: [],
      },
    ],
  },
};

/**
 * Core answering the page's reads for someone who uses `workflow`, each
 * once `open` resolves, what waits on them as `waiting` answers; and what
 * it was asked, in order.
 */
const coreFor = (
  open: Promise<boolean>,
  waiting: () => Promise<unknown[]> = async () => await Promise.resolve([])
) => {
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
      published: answer("published", async () => await Promise.resolve(live)),
      state: answer("state", refused),
      params: answer("params", async () => await Promise.resolve({})),
      runs: answer("runs", async () => await Promise.resolve([])),
      askable: answer("askable", async () => await Promise.resolve(false)),
      activity: answer("activity", async () => await Promise.resolve([])),
      triggers: {
        list: answer("triggers.list", async () => await Promise.resolve([])),
      },
    },
    // Its draft as its builders share it, with where its set-up stands.
    drafts: {
      get: answer("drafts.get", refused),
    },
    versions: {
      list: answer("versions.list", async () => await Promise.resolve([])),
    },
    decisions: {
      waiting: answer("decisions.waiting", waiting),
    },
    members: {
      list: answer("members.list", async () => await Promise.resolve([])),
    },
    connections: {
      catalog: answer(
        "connections.catalog",
        async () => await Promise.resolve({ entries: [] })
      ),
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

/**
 * The page's loader, as the router runs it for `identity` on `core`: its
 * reads, never the page's code, which a test of what it reads has no need
 * to load.
 */
const pageRead = async (
  core: CoreConnection,
  identity: Identity
): Promise<unknown> => {
  const { loader } = Route.options;
  if (typeof loader !== "function") {
    throw new TypeError("The workflow page has no loader");
  }
  const given = { context: { core, identity }, params: { workflow } };
  // SAFETY: the page's loader reads only its context's `core` and
  // `identity` and its `workflow` param, all given here.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const read: unknown = await loader(given as Parameters<typeof loader>[0]);
  return read;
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
    const reading = pageRead(core, member);
    // What the page asked before core answered anything: its first round.
    await settled();
    const beforeAnswers = asked.slice(signedIn).toSorted();
    resolve(true);
    const page: unknown = await reading;
    const field = (key: string): unknown =>
      typeof page === "object" && page !== null && key in page
        ? Reflect.get(page, key)
        : "not read";
    // Read beside the page, not waited for by it: settled here all the same.
    const [people, catalog] = await Promise.all([
      field("people"),
      field("catalog"),
    ]);

    expect({
      beforeAnswers,
      afterwards: asked.slice(signedIn + beforeAnswers.length),
      roleRefusals,
      whoami: asked.filter((name) => name === "whoami").length,
      draft: field("draft"),
      shared: field("shared"),
      published: field("published"),
      state: field("state"),
      people,
      catalog,
      failure: hasNotLoaded(page),
    }).toStrictEqual({
      beforeAnswers: [
        "activity",
        "askable",
        "connections.catalog",
        "decisions.waiting",
        "draft",
        "drafts.get",
        "get",
        "members.list",
        "params",
        "published",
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
      shared: undefined,
      published: { state: "ready", data: live },
      state: undefined,
      people: {
        state: "ready",
        data: { people: new Map(), workflows: new Map() },
      },
      catalog: { state: "ready", data: new Map() },
      failure: false,
    });
  });

  it("keeps a read of what waits on the reader that failed as a failure, not as nothing waiting", async () => {
    const { core } = coreFor(Promise.resolve(true), async () => {
      await Promise.resolve();
      throw roleErrors.create("role.forbidden");
    });
    await core.person();
    const page: unknown = await pageRead(core, member);
    const decisions: unknown =
      typeof page === "object" && page !== null
        ? Reflect.get(page, "decisions")
        : undefined;
    const state: unknown =
      typeof decisions === "object" && decisions !== null
        ? Reflect.get(decisions, "state")
        : decisions;

    expect({ decisions: state, failure: hasNotLoaded(page) }).toStrictEqual({
      decisions: "refused",
      failure: true,
    });
  });
});
