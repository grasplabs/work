// @vitest-environment happy-dom
import { agentErrors } from "@grasp-os/shared/agent";
import { firstAgentId } from "@grasp-os/shared/agents";
import type { AgentDetails } from "@grasp-os/shared/agents";
import { roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import type { StephenReach } from "@grasp-os/shared/stephen-reach";
import { isRedirect } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.agents.$agent.tsx";
import { Route as AgentsRoute } from "../routes/_shell.agents.index.tsx";
import { saveFirstInstructions } from "./unsaved-instructions.ts";

// One agent's page and the Agents page as their routes read them from
// core, at the session the pages read over RPC (faked: each call answered
// a round trip later). These start from the ways they can fail: a page
// that waits on one read before it sends the next, or reads once per
// agent, or every agent of the company to show one; someone shown an
// agent that isn't theirs; an agent that isn't there shown as something
// else; a page that fails for a read it doesn't need.

const claire: AgentDetails = {
  id: "agent-claire",
  name: "Claire",
  face: "orb-evergreen",
  job: "Chases invoices.",
  modelRole: null,
  model: null,
  state: "on",
  ownerId: null,
  offeredAt: null,
  madeBy: "user-admin",
  changedBy: null,
  changedAt: null,
  settings: { on: true, audience: { who: "nobody" }, classes: [] },
  wakes: [],
};

const reach: StephenReach = {
  on: true,
  audience: { who: "everyone" },
  changedBy: null,
  changedAt: null,
  places: [],
  apps: [],
  teams: [{ teamId: "team-sales", name: "Sales" }],
};

const person = (role: Identity["role"]): Identity => ({
  userId: "user-ann",
  email: "ann@acme.test",
  name: "Ann",
  role,
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
});

/** What core answers each call with, by its path; what it refuses throws. */
type Answers = Record<string, (...args: unknown[]) => unknown>;

const answers = (
  agent: (agentId: unknown) => AgentDetails,
  over: Answers = {}
): Answers => ({
  "connections.agent": agent,
  "connections.stephenReach": () => reach,
  "connections.toolClasses": () => [],
  "connections.agentDocuments": () => [],
  "connections.agentApps": () => [],
  "connections.catalog": () => ({ entries: [] }),
  "connections.list": () => [],
  "chats.offered": () => ({ models: [], efforts: [] }),
  "members.list": () => [],
  "instructions.read": () => null,
  "stephenRequests.week": () => null,
  "workflowResources.askableWorkflows": () => [],
  "connections.ownAgents": () => [],
  "orgSettings.ownAgents": () => ({ on: true }),
  "connections.agents": () => [
    { ...claire, id: firstAgentId, settings: null },
    claire,
    { ...claire, id: "agent-milan", name: "Milan" },
  ],
  "connections.agentsUsage": () => [],
  "connections.offeredAgents": () => [],
  ...over,
});

/** What core refuses someone who may not read it. */
const forbidden = () => {
  throw roleErrors.create("role.forbidden");
};

/**
 * Core's session, each call answered a round trip after it is sent: the
 * calls sent together share one, and a call sent once another came back
 * is in the next. `rounds` holds each round trip's calls.
 */
const fakeCore = (answered: Answers) => {
  const rounds: string[][] = [];
  let open: string[] | undefined;
  const call = async (path: string, args: unknown[]): Promise<unknown> => {
    if (open === undefined) {
      const round: string[] = [];
      open = round;
      rounds.push(round);
      setTimeout(() => {
        open = undefined;
      }, 0);
    }
    open.push(path);
    const { promise, resolve, reject } = Promise.withResolvers<unknown>();
    setTimeout(() => {
      try {
        resolve(answered[path]?.(...args));
      } catch (error) {
        reject(error);
      }
    }, 0);
    return await promise;
  };
  const namespace = (name: string) =>
    new Proxy(
      {},
      {
        get:
          (_target, method) =>
          async (...args: unknown[]) =>
            await call(`${name}.${String(method)}`, args),
      }
    );
  const session = new Proxy(
    {},
    { get: (_target, name) => namespace(String(name)) }
  );
  const core = {
    withSession: async <T>(read: (asked: never) => Promise<T>): Promise<T> =>
      // SAFETY: a stand-in for the parts of core's API the route reads.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      await read(session as never),
  };
  return { core, rounds };
};

/** What `loader` reads for `identity` with `params`, or where it leads. */
const read = async (
  loader: typeof Route.options.loader | typeof AgentsRoute.options.loader,
  answered: Answers,
  identity: Identity,
  params: Record<string, string>
) => {
  const { core, rounds } = fakeCore(answered);
  if (typeof loader !== "function") {
    throw new TypeError("The route reads nothing.");
  }
  try {
    const page: unknown = await loader(
      // SAFETY: the parts of a loader's context the routes read: core,
      // the person and the address's parameters.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      { context: { core, identity }, params } as never
    );
    return { page, rounds };
  } catch (error) {
    const to: unknown = isRedirect(error) ? error.options.to : error;
    return { page: to, rounds };
  }
};

/** What the agent's route reads of the agent `agentId` for `identity`, or where it leads. */
const opened = async (answered: Answers, identity: Identity, agentId: string) =>
  await read(Route.options.loader, answered, identity, { agent: agentId });

describe("an agent's page's read", () => {
  it("asks core for everything it shows at once: one round trip, for an admin, the agent's owner and the first agent alike", async () => {
    const admin = await opened(
      answers(() => claire),
      person("admin"),
      claire.id
    );
    const owner = await opened(
      answers(() => ({ ...claire, ownerId: "user-ann", settings: null })),
      person("user"),
      claire.id
    );
    const first = await opened(
      answers(() => ({ ...claire, id: firstAgentId, settings: null })),
      person("admin"),
      firstAgentId
    );
    expect({
      admin: admin.rounds.length,
      owner: owner.rounds.length,
      first: first.rounds.length,
      // Each read once: never every agent of the company to show one.
      once: [admin, owner, first].every(
        ({ rounds }) => new Set(rounds.flat()).size === rounds.flat().length
      ),
      shown: admin.page,
      firstAccess: first.page,
    }).toMatchObject({
      admin: 1,
      owner: 1,
      first: 1,
      once: true,
      shown: { state: "ready", data: { agent: claire, teams: reach.teams } },
      firstAccess: {
        state: "ready",
        data: { firstAccess: { reach }, teams: reach.teams },
      },
    });
  });

  it("sends someone who isn't the agent's owner or the company's admin to the Agents page", async () => {
    const { page } = await opened(
      answers(forbidden),
      person("user"),
      claire.id
    );
    expect(page).toBe("/agents");
  });

  it("shows an admin their own agent when Settings › Stephen can't be read, which it doesn't need", async () => {
    const { page } = await opened(
      answers(() => ({ ...claire, ownerId: "user-ann", settings: null }), {
        "connections.stephenReach": () => {
          throw new Error("Grasp can't be reached. Try again.");
        },
      }),
      person("admin"),
      claire.id
    );
    expect(page).toMatchObject({
      state: "ready",
      data: { agent: { id: claire.id }, teams: [] },
    });
  });

  it("sends an admin who no longer is one to the Agents page, as core now refuses them", async () => {
    const { page } = await opened(
      answers(forbidden, {
        "connections.stephenReach": forbidden,
        "connections.agentDocuments": forbidden,
        "connections.agentApps": forbidden,
      }),
      person("admin"),
      claire.id
    );
    expect(page).toBe("/agents");
  });

  it("keeps what a New agent page couldn't save through a read of the agent's page that failed, and offers it on the next", async () => {
    const owned = { ...claire, ownerId: "user-ann", settings: null };
    const typed = "Chase every invoice a week overdue.";
    const { core } = fakeCore({
      "instructions.save": () => {
        throw new Error("The Brain can't be reached. Try again.");
      },
    });
    await core.withSession(
      async (session) => await saveFirstInstructions(session, claire.id, typed)
    );
    const failed = await opened(
      answers(() => {
        throw new Error("Grasp can't be reached. Try again.");
      }),
      person("user"),
      claire.id
    );
    const again = await opened(
      answers(() => owned),
      person("user"),
      claire.id
    );
    expect({ failed: failed.page, again: again.page }).toMatchObject({
      failed: { state: "offline" },
      again: { state: "ready", data: { unsaved: { text: typed } } },
    });
  });

  it("says an agent the company doesn't have isn't there", async () => {
    const { page } = await opened(
      answers(() => {
        throw agentErrors.create("agent.unknown");
      }),
      person("admin"),
      "agent-gone"
    );
    expect(page).toStrictEqual({ state: "missing" });
  });
});

describe("the Agents page's read", () => {
  it("asks core for every agent with all its cards show at once: one round trip, never a call per agent", async () => {
    const admin = await read(
      AgentsRoute.options.loader,
      answers(() => claire),
      person("admin"),
      {}
    );
    const member = await read(
      AgentsRoute.options.loader,
      answers(() => claire),
      person("user"),
      {}
    );
    expect({
      admin: admin.rounds.map((round) => round.toSorted()),
      member: member.rounds.map((round) => round.toSorted()),
      shown: admin.page,
    }).toMatchObject({
      admin: [
        [
          "connections.agents",
          "connections.agentsUsage",
          "connections.offeredAgents",
          "connections.ownAgents",
          "connections.stephenReach",
          "members.list",
          "orgSettings.ownAgents",
        ],
      ],
      member: [["connections.ownAgents", "orgSettings.ownAgents"]],
      shown: {
        state: "ready",
        data: {
          managed: {
            agents: [{ id: firstAgentId }, claire, { id: "agent-milan" }],
            teams: reach.teams,
          },
        },
      },
    });
  });
});
