import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { shareWorkflowResource } from "../src/workflows/members.ts";
import { newTeam } from "./admin-teams.ts";
import { allEvents } from "./audit-events.ts";
import { mockIdp } from "./idp.ts";
import { appConnection, mailWithSearch } from "./mail-connection.ts";
import { planOf, recordedQueries } from "./query-plans.ts";
import { racingDb } from "./racing-db.ts";
import { seededWorkflows } from "./seeded-workflows.ts";
import { callAuth, outcome, signedInApi, unique } from "./sign-in.ts";
import { storedGrant, storedTrigger } from "./stored-grants.ts";

// Sharing an independent workflow from its page (GRA-1304), over the
// session RPC its Share dialog uses: whom it may be shared with, sharing
// it, and unsharing it. From the ways it can fail: someone who may not
// share it learning who is in the organization, or that it exists; a
// share by someone who may not share; a share saying more of a person
// than their name; a person or team keeping access once unshared.

const idp = mockIdp();

const personApi = async (role: Role) => await signedInApi(idp, role);

type Person = Awaited<ReturnType<typeof personApi>>;

/** A workflow `owner` creates. */
const workflowOf = async (owner: Person): Promise<string> => {
  const created = await owner.api.workflowResources.create(
    `shared-${unique()}`
  );
  return created.id;
};

/** The tables of statistics core's database has: none until ANALYZE runs. */
const statistics = async (): Promise<string[]> => {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE name LIKE 'sqlite_stat%'"
  ).all<{ name: string }>();
  return results.map(({ name }) => name);
};

describe("sharing an independent workflow", { timeout: 60_000 }, () => {
  it("shares only with people and whole teams in the audience of a trigger's connection", async () => {
    const [admin, owner, member, other] = await Promise.all([
      personApi("admin"),
      personApi("builder"),
      personApi("user"),
      personApi("user"),
    ]);
    const workflow = await workflowOf(owner);
    const audience = await newTeam(admin, [owner, member]);
    const mixed = await newTeam(admin, [member, other]);
    const mail = await appConnection([], mailWithSearch, {
      audience: { teamId: audience },
    });
    const trigger = {
      type: "trigger",
      id: await storedTrigger("connector"),
    } as const;
    await storedGrant(
      trigger,
      { type: "connection", id: mail.id },
      ["mail.search"],
      "MAIL"
    );
    await storedGrant(
      trigger,
      { type: "workflow", id: workflow },
      ["start"],
      "START"
    );
    const { members } = owner.api.workflowResources;
    const add = async (type: "person" | "team", id: string) =>
      await outcome(members.add(workflow, { type, id, role: "user" }));
    expect({
      admin: await add("person", admin.userId),
      mixed: await add("team", mixed),
      member: await add("person", member.userId),
      team: await add("team", audience),
      shared: await members.list(workflow),
    }).toMatchObject({
      admin: "workflow.share_unreadable",
      mixed: "workflow.share_unreadable",
      member: "ok",
      team: "ok",
      shared: [{ id: member.userId }, { id: audience }],
    });
    // A team gaining a person after the check must not get the share.
    const growing = await newTeam(admin, [member]);
    let changed = false;
    const racing = racingDb(async () => {
      if (changed) {
        return;
      }
      changed = true;
      const joined = await callAuth(
        "/organization/add-team-member",
        admin.session,
        {
          teamId: growing,
          userId: other.userId,
        }
      );
      expect(joined.ok).toBeTruthy();
    });
    await expect(
      shareWorkflowResource(
        { ...env, DB: racing },
        await owner.api.whoami(),
        workflow,
        {
          type: "team",
          id: growing,
          role: "user",
        }
      )
    ).rejects.toMatchObject({ code: "workflow.share_unreadable" });
    await expect(members.list(workflow)).resolves.toHaveLength(2);
    const events = await allEvents();
    expect(
      events
        .filter(
          ({ action, target }) =>
            action === "workflow.member.refused" && target?.id === workflow
        )
        .map(({ provenance }) => provenance)
    ).toStrictEqual([
      [`connection:${mail.id}`],
      [`connection:${mail.id}`],
      [`connection:${mail.id}`],
    ]);
  });

  it("offers whoever may share it the organization's people and teams, by name alone, and nobody else", async () => {
    const admin = await personApi("admin");
    // A builder, not an admin: the owner this is for.
    const owner = await personApi("builder");
    const [colleague, user, stranger] = await Promise.all([
      personApi("user"),
      personApi("user"),
      personApi("builder"),
    ]);
    const team = await newTeam(admin, [colleague]);
    const workflow = await workflowOf(owner);
    await owner.api.workflowResources.members.add(workflow, {
      type: "person",
      id: user.userId,
      role: "user",
    });

    const offered =
      await owner.api.workflowResources.members.candidates(workflow);
    const person = offered.people.find(({ id }) => id === colleague.userId);
    const offeredTeam = offered.teams.find(({ id }) => id === team);

    expect({
      // Its name and ID, and nothing more: no address, no role, no members.
      person: person === undefined ? null : Object.keys(person).toSorted(),
      team:
        offeredTeam === undefined ? null : Object.keys(offeredTeam).toSorted(),
      // Shared with as a user, who may not share it on.
      byUser: await outcome(
        user.api.workflowResources.members.candidates(workflow)
      ),
      // Without a role in it: told it doesn't exist.
      byStranger: await outcome(
        stranger.api.workflowResources.members.candidates(workflow)
      ),
    }).toStrictEqual({
      person: ["id", "name"],
      team: ["id", "name"],
      byUser: "role.forbidden",
      byStranger: "workflow.resource_unavailable",
    });
  });

  it("lets a builder who isn't an admin share it with a person and a team, who then open it and find it in their list, until it is unshared", async () => {
    const admin = await personApi("admin");
    const owner = await personApi("builder");
    const [ada, teammate, outsider] = await Promise.all([
      personApi("user"),
      personApi("user"),
      personApi("user"),
    ]);
    const team = await newTeam(admin, [teammate]);
    const workflow = await workflowOf(owner);
    // Whether they may open it, and whether their Workflows list shows it.
    const sees = async (who: Person) => {
      const opens = await outcome(who.api.workflowResources.get(workflow));
      const list = await who.api.workflowResources.list();
      return { opens, listed: list.some(({ id }) => id === workflow) };
    };

    const before = { ada: await sees(ada), teammate: await sees(teammate) };
    // Another share moves the generation between this check and the write.
    const racing = racingDb(async () => {
      await owner.api.workflowResources.members.add(workflow, {
        type: "person",
        id: ada.userId,
        role: "user",
      });
    });
    await shareWorkflowResource(
      { ...env, DB: racing },
      await owner.api.whoami(),
      workflow,
      { type: "team", id: team, role: "user" }
    );
    const listed = await ada.api.workflowResources.members.list(workflow);
    const shared = {
      owner: await sees(owner),
      ada: await sees(ada),
      teammate: await sees(teammate),
      outsider: await sees(outsider),
      members: listed.map(({ type, id, role }) => ({ type, id, role })),
      // A user of it shares it with nobody.
      shareOn: await outcome(
        ada.api.workflowResources.members.add(workflow, {
          type: "person",
          id: outsider.userId,
          role: "user",
        })
      ),
      // Nobody without a builder's organization role builds it.
      asBuilder: await outcome(
        owner.api.workflowResources.members.add(workflow, {
          type: "person",
          id: outsider.userId,
          role: "builder",
        })
      ),
    };
    await owner.api.workflowResources.members.remove(workflow, {
      type: "person",
      id: ada.userId,
    });
    await owner.api.workflowResources.members.remove(workflow, {
      type: "team",
      id: team,
    });

    expect({
      before,
      shared,
      after: { ada: await sees(ada), teammate: await sees(teammate) },
    }).toStrictEqual({
      before: {
        ada: { opens: "workflow.resource_unavailable", listed: false },
        teammate: { opens: "workflow.resource_unavailable", listed: false },
      },
      shared: {
        owner: { opens: "ok", listed: true },
        ada: { opens: "ok", listed: true },
        teammate: { opens: "ok", listed: true },
        outsider: { opens: "workflow.resource_unavailable", listed: false },
        members: [
          { type: "person", id: ada.userId, role: "user" },
          { type: "team", id: team, role: "user" },
        ],
        shareOn: "role.forbidden",
        asBuilder: "workflow.resource_invalid",
      },
      after: {
        ada: { opens: "workflow.resource_unavailable", listed: false },
        teammate: { opens: "workflow.resource_unavailable", listed: false },
      },
    });
  });

  it("lists the workflows shared with someone from their own and their team's shares, never by reading every workflow, with statistics or without", async () => {
    const admin = await personApi("admin");
    const owner = await personApi("builder");
    const teammate = await personApi("user");
    const team = await newTeam(admin, [teammate]);
    // Others' workflows and their shares, which their list must not read
    // through: 300, of 12 owners, as a company's builders own them.
    const seeded = await Promise.all(
      Array.from(
        { length: 12 },
        async (_, builder) =>
          await seededWorkflows(
            `builder-${builder}-${unique()}`,
            Array.from({ length: 25 }, () => ({}))
          )
      )
    );
    const others = seeded.flatMap(({ workflows }) => workflows);
    await env.DB.batch(
      others.flatMap(({ id }) =>
        [1, 2].map((share) =>
          env.DB.prepare(
            "INSERT INTO workflow_resource_members (workflow_resource_id, member_type, member_id, role, added_by, added_at) VALUES (?, 'person', ?, 'user', ?, 0)"
          ).bind(id, `someone-${share}-${id}`, admin.userId)
        )
      )
    );
    const workflow = await workflowOf(owner);
    await owner.api.workflowResources.members.add(workflow, {
      type: "team",
      id: team,
      role: "user",
    });
    /**
     * How many of the list's statements read workflows or their shares,
     * and each step of theirs that reads one of those tables whole.
     */
    const wholeReads = async () => {
      const queries = await recordedQueries(
        async () => await teammate.api.workflowResources.list()
      );
      const plans = await Promise.all(
        queries
          .filter(({ query }) => query.includes('"workflow_resource'))
          .map(async (recorded) => await planOf(recorded))
      );
      return {
        read: plans.length > 0,
        whole: plans
          .flat()
          .filter((step) =>
            /^SCAN workflow_resource(?:s|_members)\b/u.test(step)
          ),
      };
    };
    const listed = await teammate.api.workflowResources.list();
    const without = await wholeReads();
    // Statistics, as a database that ran ANALYZE has them: SQLite then
    // weighs an index against the table's real size.
    await env.DB.prepare("ANALYZE").run();
    let analyzed: string[];
    let withStatistics: Awaited<ReturnType<typeof wholeReads>>;
    try {
      analyzed = await statistics();
      withStatistics = await wholeReads();
    } finally {
      await env.DB.batch([
        env.DB.prepare("DROP TABLE IF EXISTS sqlite_stat1"),
        env.DB.prepare("DROP TABLE IF EXISTS sqlite_stat4"),
      ]);
    }

    expect({
      listed: listed.map(({ id }) => id),
      without,
      analyzed: analyzed.length > 0,
      withStatistics,
      left: await statistics(),
    }).toStrictEqual({
      listed: [workflow],
      without: { read: true, whole: [] },
      analyzed: true,
      withStatistics: { read: true, whole: [] },
      left: [],
    });
  });

  it("lists a workflow shared with one of someone's many teams, and none shared with a team they aren't in", async () => {
    const admin = await personApi("admin");
    const owner = await personApi("builder");
    const person = await personApi("user");
    // More teams than are named one by one in a query of their shares.
    const theirs: string[] = [];
    for (let made = 0; made < 11; made += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one team at a time
      theirs.push(await newTeam(admin, [person]));
    }
    const notTheirs = await newTeam(admin, [owner]);
    const [shared, unshared] = await Promise.all([
      workflowOf(owner),
      workflowOf(owner),
    ]);
    await owner.api.workflowResources.members.add(shared, {
      type: "team",
      id: theirs.at(-1) ?? "",
      role: "user",
    });
    await owner.api.workflowResources.members.add(unshared, {
      type: "team",
      id: notTheirs,
      role: "user",
    });
    const listed = await person.api.workflowResources.list();

    expect(
      listed
        .filter(({ id }) => id === shared || id === unshared)
        .map(({ id, role }) => ({ id, role }))
    ).toStrictEqual([{ id: shared, role: "user" }]);
  });
});
