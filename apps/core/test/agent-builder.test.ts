import { paletteOfFace } from "@grasp-os/shared/agents";
import { companyToolClasses } from "@grasp-os/shared/connect";
import { env } from "cloudflare:workers";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import { chatAgentId } from "../src/agent-scope.ts";
import { readAgent } from "../src/agents.ts";
import orbLooks from "../src/db/core/migrations/0353_agent_orb_looks.sql";
import { mockIdp } from "./idp.ts";
import { saveInstructions } from "./instruction-saves.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";

// The agent builder over `/rpc`, as an admin's page reaches it. These
// start from the ways it can fail: an agent made for anyone before an
// admin gave it anyone; someone who isn't the company's own admin making
// or changing one; two agents under one name; the first agent's reach
// changed here, around Settings › Stephen; a change to an agent the
// company doesn't have; a change left unaudited, or one that keeps an
// agent's instructions in the log; a deleted agent that still has an
// audience or a wake-up; the first agent deleted; an agent given a model
// the organization never chose.

const idp = mockIdp();

/** Signing people in can be slow on CI. */
const setUpTime = { timeout: 60_000 };

/** What an admin says of an agent, with `over` its own. */
const said = (over: Record<string, unknown> = {}) => ({
  name: "Claire",
  face: "orb-evergreen",
  job: "Chases unpaid invoices.",
  modelRole: null,
  ...over,
});

/** A team of the company's, with `userIds` in it. */
const teamOf = async (...userIds: string[]): Promise<string> => {
  const team = crypto.randomUUID();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO teams (id, name, organization_id, created_at) VALUES (?, 'Finance', 'organization', ?)"
    ).bind(team, Date.now()),
    ...userIds.map((userId) =>
      env.DB.prepare(
        "INSERT INTO team_members (id, team_id, user_id, created_at) VALUES (?, ?, ?, ?)"
      ).bind(crypto.randomUUID(), team, userId, Date.now())
    ),
  ]);
  return team;
};

/** For whom `agentId` has each class, as core keeps it. */
const classesOf = async (agentId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT tool_class, who FROM agent_tool_classes WHERE agent_id = ? ORDER BY tool_class"
  )
    .bind(agentId)
    .all<{ tool_class: string; who: string }>();
  return Object.fromEntries(results.map((row) => [row.tool_class, row.who]));
};

/** Whom the agent `agentId` is for, and whether it is on, as an admin's page reads it. */
const reachOf = async (
  admin: Awaited<ReturnType<typeof signedInApi>>,
  agentId: string
) => {
  const { settings } = await admin.api.connections.agent(agentId);
  return { on: settings?.on, audience: settings?.audience };
};

describe("the agent builder", setUpTime, () => {
  beforeEach(async () => {
    // Every test starts with the company's first agent alone.
    await env.DB.batch([
      env.DB.prepare("DELETE FROM agents"),
      env.DB.prepare("DELETE FROM agent_reach"),
      env.DB.prepare("DELETE FROM agent_tool_classes"),
      env.DB.prepare("DELETE FROM agent_wakes"),
    ]);
  });

  it("makes an agent that reaches nobody and has every class for nobody, until an admin says otherwise", async () => {
    const admin = await signedInApi(idp, "admin");
    const made = await admin.api.connections.makeAgent(said());

    expect(made).toMatchObject({ ...said(), state: "on" });
    await expect(reachOf(admin, made.id)).resolves.toStrictEqual({
      on: true,
      audience: { who: "nobody" },
    });
    await expect(classesOf(made.id)).resolves.toStrictEqual(
      Object.fromEntries(
        companyToolClasses.toSorted().map((toolClass) => [toolClass, "nobody"])
      )
    );
  });

  it("lists the first agent first, then the others by name, each under an ID of its own", async () => {
    const admin = await signedInApi(idp, "admin");
    const pat = await admin.api.connections.makeAgent(said({ name: "pat" }));
    const claire = await admin.api.connections.makeAgent(said());
    const listed = await admin.api.connections.agents();
    expect(listed.map(({ id, name }) => ({ id, name }))).toStrictEqual([
      { id: chatAgentId, name: "Stephen" },
      { id: claire.id, name: "Claire" },
      { id: pat.id, name: "pat" },
    ]);
    expect(new Set([chatAgentId, claire.id, pat.id]).size).toBe(3);
  });

  it("names who made an agent, whoever changes it since, and nobody for the first agent", async () => {
    const maker = await signedInApi(idp, "admin");
    const other = await signedInApi(idp, "admin");
    const made = await maker.api.connections.makeAgent(said());
    expect(made).toMatchObject({
      madeBy: maker.userId,
      changedBy: maker.userId,
    });

    await other.api.connections.changeAgent(made.id, said({ job: "More." }));
    await other.api.connections.setAgentPaused(made.id, true);
    // The first agent's row is made by its first change: still nobody's.
    await other.api.connections.changeAgent(chatAgentId, said({ name: "Ada" }));
    const listed = await maker.api.connections.agents();
    expect(
      listed.map(({ id, madeBy, changedBy }) => ({ id, madeBy, changedBy }))
    ).toStrictEqual([
      { id: chatAgentId, madeBy: null, changedBy: other.userId },
      { id: made.id, madeBy: maker.userId, changedBy: other.userId },
    ]);
  });

  it("keeps a company agent, naming its maker by their ID alone, once its maker is erased", async () => {
    const maker = await signedInApi(idp, "admin");
    const admin = await signedInApi(idp, "admin");
    const made = await maker.api.connections.makeAgent(said());
    await admin.api.members.remove(maker.userId);
    await admin.api.members.erase(maker.userId, String(maker.person.name));

    // The company's record of who made and changed it, as every company
    // record names someone erased: their ID, which `users` keeps with
    // their name and nothing else.
    const listed = await admin.api.connections.agents();
    expect(listed.find(({ id }) => id === made.id)).toMatchObject({
      name: "Claire",
      madeBy: maker.userId,
      changedBy: maker.userId,
    });
  });

  it("is the company's own admins' alone: never a member's", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const made = await admin.api.connections.makeAgent(said());
    const everyone = { who: "everyone" } as const;

    const tried = async (api: typeof member.api.connections) => ({
      reads: await outcome(api.agents()),
      read: await outcome(api.agent(made.id)),
      makes: await outcome(api.makeAgent(said({ name: "Mallory" }))),
      changes: await outcome(api.changeAgent(made.id, said({ job: "Mine." }))),
      pauses: await outcome(api.setAgentPaused(made.id, true)),
      reach: await outcome(api.setAgentReach(made.id, true, everyone)),
      classes: await outcome(
        api.setAgentToolClass(made.id, "read-own", everyone)
      ),
    });
    const refused = "role.forbidden";
    await expect(tried(member.api.connections)).resolves.toStrictEqual({
      reads: refused,
      read: refused,
      makes: refused,
      changes: refused,
      pauses: refused,
      reach: refused,
      classes: refused,
    });
    // Nothing of theirs was kept.
    const listed = await admin.api.connections.agents();
    expect(
      listed.map(({ name, job, state }) => ({ name, job, state }))
    ).toStrictEqual([
      { name: "Stephen", job: listed[0]?.job, state: "on" },
      { name: "Claire", job: "Chases unpaid invoices.", state: "on" },
    ]);
    await expect(reachOf(admin, made.id)).resolves.toStrictEqual({
      on: true,
      audience: { who: "nobody" },
    });
  });

  it("gives no two agents one name, however it is written, and takes only what is an agent's", async () => {
    const admin = await signedInApi(idp, "admin");
    const { makeAgent, changeAgent } = admin.api.connections;
    const claire = await admin.api.connections.makeAgent(said());
    expect({
      same: await outcome(makeAgent(said())),
      otherCase: await outcome(makeAgent(said({ name: "CLAIRE" }))),
      firstAgents: await outcome(makeAgent(said({ name: "stephen" }))),
      renamedOnto: await outcome(
        changeAgent(chatAgentId, said({ name: "claire" }))
      ),
      // Its own name is its own.
      keptName: await outcome(changeAgent(claire.id, said({ job: "More." }))),
      noName: await outcome(makeAgent(said({ name: "  " }))),
      longName: await outcome(makeAgent(said({ name: "x".repeat(61) }))),
      // A field an agent doesn't have, as a page could send it.
      extra: await outcome(makeAgent(said({ name: "Pat", state: "paused" }))),
      // A look is an Orb's colour; the figures' looks are gone.
      oldLook: await outcome(
        makeAgent(said({ name: "Pat", face: "figure-orb-moon" }))
      ),
      noColour: await outcome(makeAgent(said({ name: "Pat", face: "pen" }))),
      noSuchAgent: await outcome(changeAgent("payroll", said({ name: "Pat" }))),
    }).toStrictEqual({
      same: "agent.name_taken",
      otherCase: "agent.name_taken",
      firstAgents: "agent.name_taken",
      renamedOnto: "agent.name_taken",
      keptName: "ok",
      noName: "agent.record_invalid",
      longName: "agent.record_invalid",
      extra: "agent.record_invalid",
      oldLook: "agent.record_invalid",
      noColour: "agent.record_invalid",
      noSuchAgent: "agent.unknown",
    });
  });

  it("gives every agent an Orb's colour: its figure's, or one of its own, and keeps it through a rename", async () => {
    const admin = await signedInApi(idp, "admin");
    const { makeAgent, changeAgent, setAgentPaused } = admin.api.connections;
    const moon = await makeAgent(said({ name: "Moon" }));
    const plain = await makeAgent(said({ name: "Plain" }));
    const blank = await makeAgent(said({ name: "Blank" }));
    // The first agent's row, made by its first change.
    await setAgentPaused(chatAgentId, true);
    // As the release before kept them: a figure's shape and palette, a
    // figure's name with no colour, no look at all, and the first agent's
    // dotted head.
    const kept: [id: string, face: string][] = [
      [moon.id, "figure-orb-moon"],
      [plain.id, "pen"],
      [blank.id, ""],
      [chatAgentId, "stephen"],
    ];
    await env.DB.batch(
      kept.map(([id, face]) =>
        env.DB.prepare("UPDATE agents SET face = ? WHERE id = ?").bind(face, id)
      )
    );
    await env.DB.prepare(orbLooks).run();
    const [moonNow, plainNow, blankNow, firstNow] = await Promise.all(
      kept.map(async ([id]) => await readAgent(env, id))
    );
    await changeAgent(moon.id, said({ name: "Luna", face: moonNow?.face }));
    await changeAgent(plain.id, said({ name: "Quill", face: plainNow?.face }));
    expect({
      moon: moonNow?.face,
      plain: paletteOfFace(plainNow?.face ?? "") === undefined,
      blank: paletteOfFace(blankNow?.face ?? "") === undefined,
      first: firstNow?.face,
      renamed: await Promise.all(
        [moon.id, plain.id].map(async (id) => await readAgent(env, id))
      ),
    }).toMatchObject({
      moon: "orb-moon",
      plain: false,
      blank: false,
      first: "orb-evergreen",
      renamed: [
        { name: "Luna", face: "orb-moon" },
        { name: "Quill", face: plainNow?.face },
      ],
    });
  });

  it("counts a name once however its accents and capitals are written", async () => {
    const admin = await signedInApi(idp, "admin");
    const { makeAgent } = admin.api.connections;
    await makeAgent(said({ name: "Élodie" }));
    expect({
      lowerCase: await outcome(makeAgent(said({ name: "élodie" }))),
      // The same name with its accent as a mark of its own.
      decomposed: await outcome(makeAgent(said({ name: "E\u0301lodie" }))),
      another: await outcome(makeAgent(said({ name: "Elodie" }))),
    }).toStrictEqual({
      lowerCase: "agent.name_taken",
      decomposed: "agent.name_taken",
      another: "ok",
    });
  });

  it("writes and records nothing for a change that leaves the first agent as Grasp ships it", async () => {
    const admin = await signedInApi(idp, "admin");
    const shipped = await readAgent(env, chatAgentId);
    if (shipped === undefined) {
      throw new Error("Expected the first agent");
    }
    const events = await auditedDuring(async () => {
      await admin.api.connections.setAgentPaused(chatAgentId, false);
      await admin.api.connections.changeAgent(chatAgentId, {
        name: shipped.name,
        face: shipped.face,
        job: shipped.job,
        modelRole: shipped.modelRole,
      });
    });
    expect(
      events.filter(({ action }) => action.startsWith("agent."))
    ).toStrictEqual([]);
    // Still as shipped: no row was written for it.
    await expect(readAgent(env, chatAgentId)).resolves.toMatchObject({
      changedBy: null,
      changedAt: null,
    });
  });

  it("changes and pauses the first agent under the ID it always had", async () => {
    const admin = await signedInApi(idp, "admin");
    await admin.api.connections.changeAgent(
      chatAgentId,
      said({ name: "Ada", job: "Be brief." })
    );
    await admin.api.connections.setAgentPaused(chatAgentId, true);
    await expect(readAgent(env, chatAgentId)).resolves.toMatchObject({
      id: chatAgentId,
      name: "Ada",
      job: "Be brief.",
      state: "paused",
      changedBy: admin.userId,
    });
    await admin.api.connections.setAgentPaused(chatAgentId, false);
    await expect(readAgent(env, chatAgentId)).resolves.toMatchObject({
      name: "Ada",
      state: "on",
    });
  });

  it("lets an admin say whom an agent reaches and for whom it has a class, and leaves the first agent's to Settings › Stephen", async () => {
    const admin = await signedInApi(idp, "admin");
    const inTeam = await signedInApi(idp, "user");
    const team = await teamOf(inTeam.userId);
    const { setAgentReach, setAgentToolClass } = admin.api.connections;
    const made = await admin.api.connections.makeAgent(said());
    const theTeam = { who: "teams" as const, teams: [team] };
    const everyone = { who: "everyone" } as const;

    await setAgentReach(made.id, true, theTeam);
    await setAgentToolClass(made.id, "read-own", { who: "asClass" });
    await expect(classesOf(made.id)).resolves.toMatchObject({
      "read-own": "asClass",
      "change-own": "nobody",
    });
    // As an admin's page reads it, by itself and in the list.
    const { settings } = await admin.api.connections.agent(made.id);
    const listed = await admin.api.connections.agents();
    expect(listed.find(({ id }) => id === made.id)?.settings).toStrictEqual(
      settings
    );
    expect({
      on: settings?.on,
      audience: settings?.audience,
      readOwn: settings?.classes.find((each) => each.toolClass === "read-own"),
      changeOwn: settings?.classes.find(
        (each) => each.toolClass === "change-own"
      ),
    }).toStrictEqual({
      on: true,
      audience: { who: "teams", teams: [team] },
      readOwn: { toolClass: "read-own", audience: { who: "asClass" } },
      changeOwn: { toolClass: "change-own", audience: { who: "nobody" } },
    });

    const first = await admin.api.connections.agent(chatAgentId);
    expect({
      // The first agent's are Settings › Stephen's: it has none here.
      firstRead: first.settings,
      firstReach: await outcome(setAgentReach(chatAgentId, false, everyone)),
      firstClass: await outcome(
        setAgentToolClass(chatAgentId, "read-own", { who: "nobody" })
      ),
      noSuchAgent: await outcome(setAgentReach("payroll", true, everyone)),
      noSuchTeam: await outcome(
        setAgentReach(made.id, true, {
          who: "teams",
          teams: [crypto.randomUUID()],
        })
      ),
      // @ts-expect-error -- not a class, as a page could send it
      noSuchClass: await outcome(setAgentToolClass(made.id, "never", everyone)),
    }).toStrictEqual({
      firstRead: null,
      firstReach: "agent.settings_elsewhere",
      firstClass: "agent.settings_elsewhere",
      noSuchAgent: "agent.unknown",
      noSuchTeam: "connection.invalid",
      noSuchClass: "agent.record_invalid",
    });
    // The refused changes changed nothing.
    await expect(reachOf(admin, made.id)).resolves.toStrictEqual({
      on: true,
      audience: { who: "teams", teams: [team] },
    });
  });

  it("records each change in the audit log, never an agent's instructions, and nothing for a change to nothing", async () => {
    const admin = await signedInApi(idp, "admin");
    const secret = `instructions-${crypto.randomUUID()}`;
    let id = "";
    const events = await auditedDuring(async () => {
      const made = await admin.api.connections.makeAgent(said());
      ({ id } = made);
      // What it is told is its instruction file's, saved on its page.
      await saveInstructions(
        admin.api,
        { scope: "agent", agentId: id },
        secret
      );
      await admin.api.connections.changeAgent(id, said({ job: "More." }));
      // The same again changes nothing.
      await admin.api.connections.changeAgent(id, said({ job: "More." }));
      await admin.api.connections.setAgentPaused(id, true);
      await admin.api.connections.setAgentPaused(id, true);
      await admin.api.connections.setAgentReach(id, true, { who: "everyone" });
      await admin.api.connections.setAgentReach(id, true, { who: "everyone" });
      await admin.api.connections.setAgentToolClass(id, "read-own", {
        who: "asClass",
      });
    });

    const ours = events.filter(({ action }) => action.startsWith("agent."));
    expect(
      ours.map(({ action, actor, target }) => ({ action, actor, target }))
    ).toStrictEqual(
      [
        ["agent.made", { type: "agent", id }],
        ["agent.changed", { type: "agent", id }],
        ["agent.paused", { type: "agent", id }],
        ["agent.reach.changed", { type: "agent", id }],
        ["agent.class.changed", { type: "tool_class", id: `${id}/read-own` }],
      ].map(([action, target]) => ({
        action,
        actor: { type: "person", userId: admin.userId },
        target,
      }))
    );
    expect(ours[0]?.detail).toMatchObject({ name: "Claire" });
    expect(JSON.stringify(events)).not.toContain(secret);
  });

  it("deletes an agent for good: nobody reached, no wake-up left, its name free", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { id } = await admin.api.connections.makeAgent(said());
    await admin.api.connections.setAgentReach(id, true, { who: "everyone" });
    await admin.api.connections.setAgentToolClass(id, "read-own", {
      who: "asClass",
    });
    await admin.api.connections.makeAgentWake(id, {
      cron: "0 9 * * 1-5",
      personId: member.userId,
      opening: "Look.",
    });

    const events = await auditedDuring(async () => {
      await admin.api.connections.deleteAgent(id);
    });

    await expect(
      Promise.all([
        env.DB.prepare('SELECT "on", who FROM agent_reach WHERE agent_id = ?')
          .bind(id)
          .first(),
        readAgent(env, id),
        classesOf(id),
        env.DB.prepare("SELECT count(*) AS left FROM agent_wakes").first(),
        admin.api.connections.agents(),
      ])
    ).resolves.toMatchObject([
      { on: 0, who: "nobody" },
      undefined,
      { "read-own": "nobody" },
      { left: 0 },
      [{ id: chatAgentId }],
    ]);
    expect(
      events
        .filter(({ action }) => action === "agent.deleted")
        .map(({ target, detail }) => ({ target, detail }))
    ).toStrictEqual([
      { target: { type: "agent", id }, detail: { name: "Claire" } },
    ]);
    // The name is free, and the one deleted is no agent any more.
    await expect(
      Promise.all([
        outcome(admin.api.connections.makeAgent(said())),
        outcome(admin.api.connections.deleteAgent(id)),
        outcome(admin.api.connections.setAgentPaused(id, false)),
      ])
    ).resolves.toStrictEqual(["ok", "agent.unknown", "agent.unknown"]);
  });

  it("never deletes the company's first agent, and lets only the company's own admin delete any", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const { id } = await admin.api.connections.makeAgent(said());
    await expect(
      Promise.all([
        outcome(admin.api.connections.deleteAgent(chatAgentId)),
        outcome(member.api.connections.deleteAgent(id)),
      ])
    ).resolves.toStrictEqual(["agent.first_stays", "role.forbidden"]);
    await expect(readAgent(env, id)).resolves.toMatchObject({ id });
  });

  it("keeps an agent deleted whatever is changed of it as it is deleted", async () => {
    const admin = await signedInApi(idp, "admin");
    const { connections } = admin.api;
    // In every order the writes can land in, the agent ends deleted and
    // its name free: a write that read it before the delete changes
    // nothing after it.
    const settled = await Promise.all(
      ["Ada", "Bea", "Cas", "Dee"].map(async (name) => {
        const { id } = await connections.makeAgent(said({ name }));
        await Promise.all([
          outcome(connections.deleteAgent(id)),
          outcome(connections.setAgentPaused(id, true)),
          outcome(connections.changeAgent(id, said({ name, job: "More." }))),
          outcome(connections.setAgentReach(id, true, { who: "everyone" })),
          outcome(
            connections.setAgentToolClass(id, "read-own", { who: "asClass" })
          ),
        ]);
        return {
          agent: await readAgent(env, id),
          reach: await env.DB.prepare(
            'SELECT "on", who FROM agent_reach WHERE agent_id = ?'
          )
            .bind(id)
            .first(),
          classes: await classesOf(id),
          nameFree: await outcome(connections.makeAgent(said({ name }))),
        };
      })
    );
    expect(settled).toStrictEqual(
      ["Ada", "Bea", "Cas", "Dee"].map(() => ({
        agent: undefined,
        reach: { on: 0, who: "nobody" },
        classes: Object.fromEntries(
          companyToolClasses
            .toSorted()
            .map((toolClass) => [toolClass, "nobody"])
        ),
        nameFree: "ok",
      }))
    );
  });
});
