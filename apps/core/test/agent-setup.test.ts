import type { CompanyToolClass } from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { personalWorkspaceId } from "../src/chats-rpc.ts";
import { workspace } from "../src/durable-objects.ts";
import { newTeam } from "./admin-teams.ts";
import {
  askIn,
  model,
  readResult,
  says,
  toolResults,
  toolStep,
} from "./agent-chat.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { fakeProvider } from "./model-provider.ts";
import { outcome, signedInApi, unique } from "./sign-in.ts";
import { startedChat, startedThrough } from "./started-chats.ts";

// Making an agent by talking (agent-setup.ts), through real turns of a chat
// started from New agent. From the ways it can fail: the agent given more
// than its person switched on; another agent changed; an ordinary chat
// making one; a member making a company agent, or their own where that is
// off; a half-made agent left behind; an ended run still writing.

const idp = mockIdp();

const slow = { timeout: 60_000 };

type Person = Awaited<ReturnType<typeof signedInApi>>;
type Step = ReturnType<typeof toolStep>;

/**
 * `person`'s chat from New agent, with `toolClasses` switched on, in which
 * the model calls `steps` one after another; with what each answered.
 */
const setUp = async (
  person: Person,
  toolClasses: CompanyToolClass[],
  ...steps: Step[]
) => {
  const stub = workspace(env, personalWorkspaceId(person.userId));
  const chat = await startedChat(person, "New agent", {
    make: { kind: "agent", toolClasses },
  });
  const run = async (...next: Step[]) => {
    const before = await toolResults(stub, chat.id);
    await fakeProvider(...next, says("Done."));
    await askIn(stub, chat.id, { text: "Handle my invoices.", model });
    const results = await toolResults(stub, chat.id);
    return results.slice(before.length).map(({ text, isError }) => ({
      isError,
      ...readResult(isError ? "{}" : text),
      text,
    }));
  };
  return { chat, run, results: await run(...steps) };
};

const said = (name: string, more: Record<string, unknown> = {}) => ({
  kind: "company",
  name,
  job: "Chases overdue invoices.",
  palette: "amber",
  instructions: "## Goal\n\nKeep invoices under 30 days.\n",
  ...more,
});

const agentNamed = async (person: Person, name: string) => {
  const listed = await person.api.connections.agents();
  return listed.find((agent) => agent.name === name);
};

/** The classes an agent has for anyone. */
const classesOn = (agent: Awaited<ReturnType<typeof agentNamed>>) =>
  agent?.settings?.classes
    .filter(({ audience }) => audience.who !== "nobody")
    .map(({ toolClass, audience }) => [toolClass, audience.who]);

const told = async (person: Person, agentId: string) => {
  const file = await person.api.instructions.read({ scope: "agent", agentId });
  return file?.text;
};

/** What an agent is, as its own page shows it. */
const shown = async (
  person: Person,
  agent: Awaited<ReturnType<typeof agentNamed>>
) => {
  if (agent === undefined) {
    return null;
  }
  const apps = await person.api.connections.agentApps(agent.id);
  return {
    id: agent.id,
    face: agent.face,
    job: agent.job,
    audience: agent.settings?.audience,
    classes: classesOn(agent),
    wakes: agent.wakes.map(({ cron, personId }) => ({ cron, personId })),
    apps: apps.filter(({ state }) => state === "on").map(({ app }) => app),
    told: await told(person, agent.id),
  };
};

/** Agents of people's own, on as a company starts. */
const ownOn = async () => {
  await env.DB.prepare(
    "DELETE FROM org_settings WHERE kind = 'own_agents'"
  ).run();
};

describe("making an agent by talking", slow, () => {
  beforeEach(ownOn);
  afterEach(ownOn);

  it("makes the agent as said, with exactly the tools its person switched on, and changes it in the same chat", async () => {
    const admin = await signedInApi(idp, "admin");
    const finance = await newTeam(admin, []);
    const name = `Scout ${unique()}`;
    const { run, results } = await setUp(
      admin,
      ["read-own", "change-own"],
      toolStep("listAgentSetupOptions", {}),
      toolStep(
        "createAgent",
        said(name, {
          audience: { who: "teams", teams: [finance] },
          apps: ["native:google"],
          schedule: { cron: "0 9 * * 1-5", opening: "Check the invoices." },
        })
      )
    );
    const made = await agentNamed(admin, name);
    const asMade = await shown(admin, made);

    expect(results[0]?.returned).toMatchObject({
      kinds: ["company", "personal"],
      canSchedule: true,
      toolClasses: ["read-own", "change-own"],
    });
    expect(results[1]?.returned).toMatchObject({
      agentId: made?.id,
      name,
      palette: "amber",
      kind: "company",
      toolClasses: ["read-own", "change-own"],
    });
    expect(asMade).toStrictEqual({
      id: made?.id,
      face: "orb-amber",
      job: "Chases overdue invoices.",
      audience: { who: "teams", teams: [finance] },
      classes: [
        ["read-own", "asClass"],
        ["change-own", "asClass"],
      ],
      wakes: [{ cron: "0 9 * * 1-5", personId: admin.userId }],
      apps: ["native:google"],
      told: "## Goal\n\nKeep invoices under 30 days.\n",
    });

    const renamed = `Billing ${unique()}`;
    const changes = await run(
      toolStep("updateAgentSetup", {
        name: renamed,
        palette: "ocean",
        instructions: "## Goal\n\nTrack billing.\n",
        audience: { who: "everyone" },
        apps: [],
        schedule: null,
      }),
      // One chat makes one agent.
      toolStep("createAgent", said(`Second ${unique()}`))
    );
    const asChanged = await shown(admin, await agentNamed(admin, renamed));

    expect(
      changes.map(({ isError, error }) => isError || error !== undefined)
    ).toStrictEqual([false, true]);
    expect(asChanged).toStrictEqual({
      ...asMade,
      face: "orb-ocean",
      audience: { who: "everyone" },
      wakes: [],
      apps: [],
      told: "## Goal\n\nTrack billing.\n",
    });
  });

  it("starts with access to nothing and its maker alone when nothing was switched on or said", async () => {
    const admin = await signedInApi(idp, "admin");
    const name = `Quiet ${unique()}`;
    await setUp(admin, [], toolStep("createAgent", said(name)));
    const made = await agentNamed(admin, name);

    expect({
      audience: made?.settings?.audience,
      classes: classesOn(made),
      wakes: made?.wakes,
    }).toStrictEqual({ audience: { who: "maker" }, classes: [], wakes: [] });
  });

  it("makes a member's own agent, never a company one nor one on a schedule, and keeps its name out of the audit log", async () => {
    const member = await signedInApi(idp, "user");
    const name = `Private ${unique()}`;
    const refusedName = `Refused ${unique()}`;
    const schedule = { cron: "0 9 * * *", opening: "Look." };
    const { results } = await setUp(
      member,
      ["read-own"],
      toolStep("listAgentSetupOptions", {}),
      toolStep("createAgent", said(refusedName)),
      toolStep(
        "createAgent",
        said(refusedName, { kind: "personal", schedule })
      ),
      toolStep("createAgent", said(name, { kind: "personal" }))
    );
    const own = await member.api.connections.ownAgents();
    const events = await allEvents();
    const calls = events.filter(
      ({ action, detail, target }) =>
        action === "agent.call" &&
        detail?.method === "agentSetup.create" &&
        target?.id === own[0]?.id
    );

    expect(results[0]?.returned).toMatchObject({
      kinds: ["personal"],
      canSchedule: false,
    });
    expect(own.map((agent) => agent.name)).toStrictEqual([name]);
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain(name);
  });

  it("leaves nothing behind of a making that failed, and makes it when asked again", async () => {
    const admin = await signedInApi(idp, "admin");
    const name = `Again ${unique()}`;
    const { run } = await setUp(
      admin,
      [],
      toolStep("createAgent", said(name, { apps: ["native:no-such-app"] }))
    );
    const failed = await agentNamed(admin, name);
    await run(toolStep("createAgent", said(name)));
    const made = await agentNamed(admin, name);

    expect(failed).toBeUndefined();
    expect(made?.state).toBe("on");
  });

  it("changes no agent but the one its chat made", async () => {
    const admin = await signedInApi(idp, "admin");
    const name = `Other ${unique()}`;
    const other = await admin.api.connections.makeAgent({
      name,
      job: "Set up by hand.",
      face: "orb-moon",
      modelRole: null,
    });
    await setUp(
      admin,
      [],
      toolStep("updateAgentSetup", { agentId: other.id, job: "Taken over." }),
      toolStep("updateAgentSetup", { job: "Taken over." })
    );

    await expect(admin.api.connections.agent(other.id)).resolves.toMatchObject({
      name,
      job: "Set up by hand.",
    });
  });

  it("has no such tools in any other chat, and refuses them there", async () => {
    const admin = await signedInApi(idp, "admin");
    const stub = workspace(env, personalWorkspaceId(admin.userId));
    const names = [`Plain ${unique()}`, `App ${unique()}`];
    const chats = [
      await startedChat(admin, "Questions"),
      await startedChat(admin, "New app", { make: { kind: "app" } }),
    ];
    const offered: string[] = [];
    for (const [index, chat] of chats.entries()) {
      // oxlint-disable-next-line no-await-in-loop -- one chat at a time
      const provider = await fakeProvider(
        toolStep("createAgent", said(names[index] ?? "")),
        says("Done.")
      );
      // oxlint-disable-next-line no-await-in-loop -- one chat at a time
      await askIn(stub, chat.id, { text: "Make me an agent.", model });
      offered.push(JSON.stringify(provider.requests[0]));
    }
    const listed = await admin.api.connections.agents();
    // Every call asks the chat's own record too, whatever the turn offered.
    const kept = await Promise.all(
      chats.map(async ({ id }) => await stub.agentSetupOf(id, admin.userId))
    );

    expect(
      offered.filter((sent) => sent.includes("updateAgentSetup"))
    ).toStrictEqual([]);
    expect(listed.filter(({ name }) => names.includes(name))).toStrictEqual([]);
    expect(kept).toStrictEqual([null, null]);
  });

  it("makes none where people may have none of their own", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const make = { kind: "agent" as const, toolClasses: [] };
    // A builder isn't needed for one of their own.
    const before = await outcome(
      startedThrough(member.api.chats, "New agent", { make })
    );
    await admin.api.orgSettings.updateOwnAgents({ on: false });
    const started = await outcome(
      startedThrough(member.api.chats, "New agent", { make })
    );
    // A chat that was there before it was turned off.
    await setUp(
      member,
      [],
      toolStep("createAgent", said("Late", { kind: "personal" }))
    );

    expect({
      before,
      started,
      own: await member.api.connections.ownAgents(),
    }).toStrictEqual({ before: "ok", started: "agent.own_off", own: [] });
  });
});
