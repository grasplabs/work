import { authErrors } from "@grasp-os/shared/errors";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished } from "vite-plus/test";

import { newTeam, teamsAs } from "./admin-teams.ts";
import { allEvents } from "./audit-events.ts";
import { landingAt } from "./d1-landing.ts";
import { mockIdp } from "./idp.ts";
import {
  runMinuteTasks,
  waitingInOutbox,
  whileLogDown,
} from "./maintenance.ts";
import {
  auditedDuring,
  callAuth,
  letSessionRecheckPass,
  openRpc,
  outcome,
  signedIn,
  signedInWithRole,
  staffPerson,
  whoami,
} from "./sign-in.ts";

const idp = mockIdp();

const signedInAs = async (role: Role) => await signedInWithRole(idp, role);

describe("roles and teams", () => {
  it("are read again within a few seconds, so changes apply without reconnecting", async () => {
    const admin = await signedInAs("admin");
    const person = await signedInAs("user");
    const { core } = await openRpc(person.session);
    using session = core.authenticate();
    await expect(session.whoami()).resolves.toMatchObject({
      role: "user",
      teams: [],
    });

    const { core: adminCore } = await openRpc(admin.session);
    using adminSession = adminCore.authenticate();
    await adminSession.members.setRole(person.userId, "builder");
    const team = await adminSession.members.createTeam("Finance");
    await adminSession.members.addTeamMember(team.id, person.userId);
    using _clock = letSessionRecheckPass();

    await expect(session.whoami()).resolves.toMatchObject({
      role: "builder",
      teams: [{ id: team.id, name: "Finance" }],
    });
  });

  it("can't be raised by anyone but an admin, not even their own", async () => {
    for (const role of ["user", "builder"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const person = await signedInAs(role);
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const { core } = await openRpc(person.session);
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const raised = await outcome(
        core.authenticate().members.setRole(person.userId, "admin")
      );
      expect(raised).toBe("role.forbidden");
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const team = await outcome(
        core.authenticate().members.createTeam(`${role}'s own team`)
      );
      expect(team).toBe("role.forbidden");
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await expect(whoami(person.session)).resolves.toMatchObject({ role });
    }
  });

  it("give no access with a role that isn't ours", async () => {
    const person = await signedInAs("user");
    await env.DB.prepare("UPDATE members SET role = 'owner' WHERE user_id = ?")
      .bind(person.userId)
      .run();
    const owner = await whoami(person.session).catch((error: unknown) => error);
    expect(authErrors.codeOf(owner)).toBe("auth.unauthenticated");
  });

  it("are given back when creating the membership failed, on the next sign-in", async () => {
    const person = await signedInAs("user");
    // As if the membership was never written on the first sign-in.
    await env.DB.prepare("DELETE FROM members WHERE user_id = ?")
      .bind(person.userId)
      .run();
    const lost = await whoami(person.session).catch((error: unknown) => error);
    expect(authErrors.codeOf(lost)).toBe("auth.unauthenticated");

    const again = await signedIn(idp, "microsoft", person.person);
    await expect(whoami(again)).resolves.toMatchObject({ role: "user" });
  });
});

describe("a removed member", () => {
  it("holds even when the membership row outlives it", async () => {
    const admin = await signedInAs("admin");
    // As if deleting the membership failed after the removal was recorded.
    await env.DB.prepare(
      "INSERT INTO member_removals (organization_id, user_id, removed_at) VALUES ('organization', ?, ?)"
    )
      .bind(admin.userId, Date.now())
      .run();

    const refusal = await whoami(admin.session).catch(
      (error: unknown) => error
    );
    expect(authErrors.codeOf(refusal)).toBe("auth.unauthenticated");
    const { core } = await openRpc(admin.session);
    const team = await outcome(
      core.authenticate().members.createTeam("Still here")
    );
    expect(team).toBe("auth.unauthenticated");
  });
});

describe("member and team changes", () => {
  it("are audited with who made them, and identifiers only", async () => {
    const admin = await signedInAs("admin");
    const person = await signedInAs("user");
    const teams = await teamsAs(admin.session);
    let teamId = "";
    const audited = await auditedDuring(async () => {
      ({ id: teamId } = await teams.createTeam("Finance"));
      await teams.addTeamMember(teamId, person.userId);
      await teams.removeTeamMember(teamId, person.userId);
      await teams.renameTeam(teamId, "Finance and legal");
      await teams.deleteTeam(teamId);
    });

    const actor = { type: "person", userId: admin.userId };
    expect(audited).toStrictEqual([
      expect.objectContaining({
        actor,
        action: "team.created",
        target: { type: "team", id: teamId },
      }),
      expect.objectContaining({
        actor,
        action: "team.member.added",
        target: { type: "team", id: teamId },
        detail: { userId: person.userId, pinned: "in" },
      }),
      expect.objectContaining({
        actor,
        action: "team.member.removed",
        target: { type: "team", id: teamId },
        detail: { userId: person.userId, pinned: "out" },
      }),
      expect.objectContaining({
        actor,
        action: "team.updated",
        target: { type: "team", id: teamId },
      }),
      expect.objectContaining({
        actor,
        action: "team.deleted",
        target: { type: "team", id: teamId },
      }),
    ]);
  });

  it("keep their audit event when the audit log is down, and append it later", async () => {
    const admin = await signedInAs("admin");
    const teams = await teamsAs(admin.session);
    const teamId = await whileLogDown(async () => {
      const { id } = await teams.createTeam("Finance");
      // It waits in the outbox while the log is down.
      await expect(waitingInOutbox(env.DB, "team.created", id)).resolves.toBe(
        1
      );
      return id;
    });

    await runMinuteTasks();
    const sent = await allEvents();
    expect(
      sent.filter(
        ({ action, target }) =>
          action === "team.created" && target?.id === teamId
      )
    ).toHaveLength(1);
  });

  it("aren't audited when refused", async () => {
    const person = await signedInAs("user");
    const teams = await teamsAs(person.session);
    const audited = await auditedDuring(async () => {
      await outcome(teams.createTeam("Mine"));
    });
    expect(audited).toStrictEqual([]);
  });
});

/** A team named `name`, made with `session`: its ID. */
const teamOf = async (session: string, name: string): Promise<string> =>
  await newTeam({ session }, [], name);

describe("teams, as admins manage them", () => {
  it("are listed with their members for admins, also teams they aren't in", async () => {
    const admin = await signedInAs("admin");
    const person = await signedInAs("user");
    const teamId = await teamOf(admin.session, "Sales");
    const emptyId = await teamOf(admin.session, "Legal");
    const { core } = await openRpc(admin.session);
    await core.authenticate().members.addTeamMember(teamId, person.userId);

    const listed = await core.authenticate().members.teams();

    expect(listed).toContainEqual({
      id: teamId,
      name: "Sales",
      memberIds: [person.userId],
    });
    expect(listed).toContainEqual({
      id: emptyId,
      name: "Legal",
      memberIds: [],
    });
  });

  it("aren't listed or changed by anyone but an admin", async () => {
    const admin = await signedInAs("admin");
    const teamId = await teamOf(admin.session, "Operations");
    for (const role of ["user", "builder"] as const) {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const person = await signedInAs(role);
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const { core } = await openRpc(person.session);
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await expect(outcome(core.authenticate().members.teams())).resolves.toBe(
        "role.forbidden"
      );
      const { members } = core.authenticate();
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      const refused = await Promise.all([
        outcome(members.createTeam("Mine")),
        outcome(members.renameTeam(teamId, "Mine")),
        outcome(members.addTeamMember(teamId, person.userId)),
        outcome(members.removeTeamMember(teamId, admin.userId)),
        outcome(members.deleteTeam(teamId)),
      ]);
      expect(refused).toStrictEqual(refused.map(() => "role.forbidden"));
    }
    const { core } = await openRpc(admin.session);
    await expect(core.authenticate().members.teams()).resolves.toContainEqual({
      id: teamId,
      name: "Operations",
      memberIds: [],
    });
  });

  it("can all be deleted, the last one too", async () => {
    const admin = await signedInAs("admin");
    const { core } = await openRpc(admin.session);
    using session = core.authenticate();
    await teamOf(admin.session, "Finance");
    for (const { id } of await session.members.teams()) {
      // oxlint-disable-next-line no-await-in-loop -- one team at a time
      await session.members.deleteTeam(id);
    }
    await expect(session.members.teams()).resolves.toStrictEqual([]);
  });
});

/** The teams as an admin reads them, by ID: each one's name and people. */
const teamsNow = async (session: string) => {
  const teams = await teamsAs(session);
  const listed = await teams.teams();
  return new Map(
    listed.map(({ id, name, memberIds }) => [
      id,
      { name, memberIds: memberIds.toSorted() },
    ])
  );
};

/** The people of team `teamId`, as an admin reads them. */
const membersOfTeam = async (
  session: string,
  teamId: string
): Promise<string[] | undefined> => {
  const teams = await teamsNow(session);
  return teams.get(teamId)?.memberIds;
};

describe("team changes, as core checks each one", () => {
  it("are refused to an admin demoted, or removed, and to Grasp's staff once they are turned away, as the change is made, past the session's check: nothing changes and nothing is audited", async () => {
    const keeper = await signedInAs("admin");
    const member = await signedInAs("user");
    const other = await signedInAs("user");
    const team = await newTeam(keeper, [member], `Kept ${crypto.randomUUID()}`);
    const before = await teamsNow(keeper.session);
    type Members = Awaited<ReturnType<typeof teamsAs>>;
    const changes: [RegExp, (members: Members) => Promise<unknown>][] = [
      [
        /insert into "teams"/u,
        async (members) =>
          await members.createTeam(`Theirs ${crypto.randomUUID()}`),
      ],
      [
        /update "teams" set "name"/u,
        async (members) => {
          await members.renameTeam(team, "Renamed");
        },
      ],
      [
        /insert into "team_members"/u,
        async (members) => {
          await members.addTeamMember(team, other.userId);
        },
      ],
      [
        /delete from "team_members"/u,
        async (members) => {
          await members.removeTeamMember(team, member.userId);
        },
      ],
      [
        /delete from "team_members"/u,
        async (members) => {
          await members.deleteTeam(team);
        },
      ],
    ];

    const asAdmin = async () => await signedInAs("admin");
    const asStaff = async () => {
      const session = await signedIn(idp, "grasp-staff", staffPerson());
      const { userId } = await whoami(session);
      return { session, userId };
    };
    // Each way of stopping being an admin, and who it happens to.
    const lost = [
      {
        who: asAdmin,
        losing: (userId: string) =>
          env.DB.prepare(
            "UPDATE members SET role = 'user' WHERE user_id = ?"
          ).bind(userId),
      },
      {
        who: asAdmin,
        losing: (userId: string) =>
          env.DB.prepare(
            "INSERT INTO member_removals (organization_id, user_id, removed_at) VALUES ('organization', ?, ?)"
          ).bind(userId, Date.now()),
      },
      // The company's admins turn Grasp's staff away.
      {
        who: asStaff,
        losing: () =>
          env.DB.prepare(
            `INSERT INTO org_settings (kind, value, updated_at) VALUES ('staff_access', '{"on":false}', ?)
             ON CONFLICT (kind) DO UPDATE SET value = excluded.value`
          ).bind(Date.now()),
      },
    ];
    onTestFinished(async () => {
      await env.DB.prepare(
        "DELETE FROM org_settings WHERE kind = 'staff_access'"
      ).run();
    });
    const tried = lost.flatMap(({ who, losing }) =>
      changes.map(([statement, change]) => ({ who, losing, statement, change }))
    );

    const answers: { answer: string; landed: boolean }[] = [];
    const audited = await auditedDuring(async () => {
      for (const { who, losing, statement, change } of tried) {
        // Staff come in again for the next change.
        // oxlint-disable-next-line no-await-in-loop -- one admin at a time
        await env.DB.prepare(
          "DELETE FROM org_settings WHERE kind = 'staff_access'"
        ).run();
        // oxlint-disable-next-line no-await-in-loop -- one admin at a time
        const admin = await who();
        // No longer an admin just before the change's batch, after the
        // session's check let the call in.
        const { coreEnv, landed } = landingAt(statement, "before", async () => {
          await losing(admin.userId).run();
        });
        // oxlint-disable-next-line no-await-in-loop -- one admin at a time
        const members = await teamsAs(admin.session, coreEnv);
        // oxlint-disable-next-line no-await-in-loop -- one admin at a time
        const answer = await outcome(change(members));
        answers.push({ answer, landed: landed() });
      }
    });

    expect({
      answers,
      // Signing staff in is on record; no change to a team is.
      audited: audited.filter(({ action }) => action.startsWith("team.")),
      after: await teamsNow(keeper.session),
    }).toStrictEqual({
      answers: tried.map(() => ({ answer: "role.forbidden", landed: true })),
      audited: [],
      after: before,
    });
  });

  it("record the hand pin on someone already in the team, so the pin is always explained", async () => {
    const admin = await signedInAs("admin");
    const person = await signedInAs("user");
    const teams = await teamsAs(admin.session);
    const team = await newTeam(
      admin,
      [person],
      `Pinned ${crypto.randomUUID()}`
    );
    await teams.releaseTeamPin(person.userId, team);

    const audited = await auditedDuring(async () => {
      await teams.addTeamMember(team, person.userId);
    });
    const pin = await env.DB.prepare(
      "SELECT kept FROM team_pins WHERE team_id = ? AND user_id = ?"
    )
      .bind(team, person.userId)
      .first<number>("kept");

    expect({
      audited: audited.map(({ action, target, detail }) => ({
        action,
        target,
        detail,
      })),
      pin,
      members: await membersOfTeam(admin.session, team),
    }).toStrictEqual({
      audited: [
        {
          action: "team.member.added",
          target: { type: "team", id: team },
          detail: { userId: person.userId, pinned: "in" },
        },
      ],
      pin: 1,
      members: [person.userId],
    });
  });

  it("take a name of up to 80 characters on one line, in any script and with emoji, and never one a bidi control turns around", async () => {
    const admin = await signedInAs("admin");
    const teams = await teamsAs(admin.session);
    const tag = crypto.randomUUID().slice(0, 8);
    const longest = `${tag} ${"x".repeat(80 - tag.length - 1)}`;

    expect({
      longest: await outcome(teams.createTeam(longest)),
      tooLong: await outcome(teams.createTeam(`${longest}x`)),
      blank: await outcome(teams.createTeam("   ")),
      // Persian with a zero-width non-joiner, and an emoji of joined ones.
      persian: await outcome(
        teams.createTeam(
          `\u0645\u06CC\u200C\u062E\u0648\u0627\u0647\u0645 ${tag}`
        )
      ),
      emoji: await outcome(
        teams.createTeam(`Ops \u{1F469}\u200D\u{1F4BB} ${tag}`)
      ),
      twoLines: await outcome(teams.createTeam(`Sales ${tag}\nLegal`)),
      override: await outcome(teams.createTeam(`Sales \u202Egel ${tag}`)),
      lineSeparator: await outcome(teams.createTeam(`Sales\u2028${tag}`)),
      paragraphSeparator: await outcome(teams.createTeam(`Sales\u2029${tag}`)),
      leftToRightMark: await outcome(teams.createTeam(`Sales\u200E ${tag}`)),
      isolate: await outcome(teams.createTeam(`Sales \u2067x\u2069 ${tag}`)),
    }).toStrictEqual({
      longest: "ok",
      tooLong: "team.name_invalid",
      blank: "team.name_invalid",
      persian: "ok",
      emoji: "ok",
      twoLines: "team.name_invalid",
      override: "team.name_invalid",
      lineSeparator: "team.name_invalid",
      paragraphSeparator: "team.name_invalid",
      leftToRightMark: "ok",
      isolate: "team.name_invalid",
    });
  });

  it("say a team is gone, someone isn't in it, or a request is malformed", async () => {
    const admin = await signedInAs("admin");
    const person = await signedInAs("user");
    const teams = await teamsAs(admin.session);
    const team = await newTeam(admin, [], `Empty ${crypto.randomUUID()}`);
    const gone = crypto.randomUUID();

    expect({
      gone: await Promise.all([
        outcome(teams.renameTeam(gone, "Renamed")),
        outcome(teams.deleteTeam(gone)),
        outcome(teams.addTeamMember(gone, person.userId)),
        outcome(teams.removeTeamMember(gone, person.userId)),
      ]),
      notIn: await outcome(teams.removeTeamMember(team, person.userId)),
      malformed: await Promise.all([
        outcome(teams.addTeamMember(team, "")),
        outcome(teams.removeTeamMember("", person.userId)),
      ]),
    }).toStrictEqual({
      gone: [
        "team.not_found",
        "team.not_found",
        "team.not_found",
        "team.not_found",
      ],
      notIn: "team.not_in_team",
      malformed: ["team.invalid", "team.invalid"],
    });
  });

  it("put nobody in a team who isn't one of the company's people who may act: someone suspended, or Grasp's staff", async () => {
    const admin = await signedInAs("admin");
    const suspended = await signedInAs("user");
    await env.DB.prepare(
      "UPDATE members SET suspended_at = ?, suspended_by = 'directory' WHERE user_id = ?"
    )
      .bind(Date.now(), suspended.userId)
      .run();
    const staff = await whoami(
      await signedIn(idp, "grasp-staff", staffPerson())
    );
    const teams = await teamsAs(admin.session);
    const team = await newTeam(admin, [], `Company ${crypto.randomUUID()}`);

    expect({
      suspended: await outcome(teams.addTeamMember(team, suspended.userId)),
      staff: await outcome(teams.addTeamMember(team, staff.userId)),
      members: await membersOfTeam(admin.session, team),
    }).toStrictEqual({
      suspended: "team.person_gone",
      staff: "team.person_gone",
      members: [],
    });
  });
});

describe("Better Auth routes", () => {
  it("only serves the ones core chose", async () => {
    const admin = await signedInAs("admin");
    const routes: [path: string, body?: unknown][] = [
      ["/sign-up/email", { email: "x@acme.test", password: "p", name: "x" }],
      ["/sign-in/email", { email: "x@acme.test", password: "p" }],
      ["/sign-in/social", { provider: "google" }],
      ["/sso/register", { providerId: "evil", issuer: "https://evil.example" }],
      ["/sso/providers"],
      ["/organization/create", { name: "Mine", slug: "mine" }],
      [
        "/organization/invite-member",
        { email: "x@evil.example", role: "admin" },
      ],
      ["/organization/leave", { organizationId: "organization" }],
      // Who is in the company comes from core's reads, which leave guests out.
      ["/organization/list-members"],
      ["/organization/get-full-organization"],
      ["/organization/delete", { organizationId: "organization" }],
      // Teams are core's to list and change (organization-teams.ts).
      ["/organization/list-teams"],
      ["/organization/list-team-members"],
      ["/organization/create-team", { name: "Mine" }],
      ["/organization/update-team", { teamId: "t", data: { name: "Mine" } }],
      ["/organization/remove-team", { teamId: "t" }],
      ["/organization/add-team-member", { teamId: "t", userId: "u" }],
      ["/organization/remove-team-member", { teamId: "t", userId: "u" }],
      ["/update-user", { name: "Someone else" }],
      ["/change-email", { newEmail: "x@evil.example" }],
      ["/delete-user", {}],
      ["/error"],
    ];
    const responses = await Promise.all(
      routes.map(
        async ([path, body]) => await callAuth(path, admin.session, body)
      )
    );
    expect(responses.map((response) => response.status)).toStrictEqual(
      routes.map(() => 404)
    );
  });
});
