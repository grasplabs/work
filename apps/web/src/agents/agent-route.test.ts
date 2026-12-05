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

// One agent's page as its route reads it from core, at the session the
// page reads over RPC (faked: each call answered a round trip later). These
// start from the ways it can fail: a page that waits on one read before it
// sends the next, or reads every agent of the company to show one; someone
// shown an agent that isn't theirs; an agent that isn't there shown as
// something else.

const claire: AgentDetails = {
  id: "agent-claire",
  name: "Claire",
  face: "pen",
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

const answers = (agent: (agentId: unknown) => AgentDetails): Answers => ({
  "connections.agent": agent,
  "connections.stephenReach": () => reach,
  "connections.toolClasses": () => [],
  "connections.agentDocuments": () => [],
  "connections.agentApps": () => [],
  "connections.catalog": () => ({ entries: [] }),
  "connections.list": () => [],
  "chats.models": () => [],
  "members.list": () => [],
  "instructions.read": () => null,
  "stephenRequests.week": () => null,
  "workflowResources.askableWorkflows": () => [],
});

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

/** What the route reads of the agent `agentId` for `identity`, or where it leads. */
const opened = async (
  answered: Answers,
  identity: Identity,
  agentId: string
) => {
  const { core, rounds } = fakeCore(answered);
  const { loader } = Route.options;
  if (typeof loader !== "function") {
    throw new TypeError("The agent's route reads nothing.");
  }
  try {
    const page: unknown = await loader(
      // SAFETY: the parts of a loader's context the route reads: core,
      // the person and the agent's ID.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      { context: { core, identity }, params: { agent: agentId } } as never
    );
    return { page, rounds };
  } catch (error) {
    const to: unknown = isRedirect(error) ? error.options.to : error;
    return { page: to, rounds };
  }
};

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
      answers(() => {
        throw roleErrors.create("role.forbidden");
      }),
      person("user"),
      claire.id
    );
    expect(page).toBe("/agents");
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
