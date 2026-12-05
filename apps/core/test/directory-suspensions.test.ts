import { authErrors } from "@grasp-os/shared/errors";
import { authoritySchema } from "@grasp-os/shared/permissions";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { signedInSession } from "../src/auth/identity.ts";
import { shareAudiencesAs } from "../src/brain-next.ts";
import { sessionEndedCloseCode } from "../src/rpc.ts";
import { personalChatsOf, says } from "./agent-chat.ts";
import { grantReviewed } from "./apps.ts";
import { consentCode } from "./connect-providers.ts";
import { connectionIn, envOf, reached } from "./contexts.ts";
import { landingAt } from "./d1-landing.ts";
import {
  connectedDirectory,
  deletedFailAt,
  deletedLinksTo,
  directoryFailsAt,
  directoryHolds,
  directoryUser as user,
} from "./directory.ts";
import { mockIdp } from "./idp.ts";
import {
  endedRun,
  endLiveResourceRuns,
  greetingTasks,
  publishedWorkflow,
  startedBy,
} from "./json-workflow-apps.ts";
import type { Person } from "./json-workflow-apps.ts";
import { runClockTask } from "./maintenance.ts";
import { losingDb } from "./racing-db.ts";
import { finished, sleeping, woken } from "./runs.ts";
import { acmeTenant, entraClient } from "./sign-in-config.ts";
import {
  auditedDuring,
  callAuth,
  entraPerson,
  onlyAdmins,
  openRpc,
  outcome,
  routed,
  signIn,
  signedIn,
  unique,
  untilConnected,
  whoami,
  withSignIn,
} from "./sign-in.ts";
import {
  messageFrom,
  post,
  reached as teamsReached,
  teamsPerson,
  watched,
} from "./teams-door.ts";
import { connectDb } from "./test-env.ts";

// A member suspended once the directory lists their account as turned off,
// and lifted once it lists it on again (GRA-2056, slice 3a). It takes
// access away, so the tests start from the ways it could lock the wrong
// people out or let the wrong one in: everything that acts for someone,
// the company's last admin, an admin's own decision, a race mid-read, a
// read that failed. Only Microsoft Graph is faked.

const idp = mockIdp();
watched();
const dayMs = 24 * 60 * 60 * 1000;

let days = 0;
/** A time past every read so far by more than a day: a read is due then. */
const nextDay = (): Date => {
  days += 2;
  return new Date(Date.now() + days * dayMs);
};

/** The clock's daily read, run for the slot at `at`. */
const readAt = async (at: Date, changes: Partial<Env> = {}): Promise<void> => {
  await runClockTask("directory.people", changes, at);
};

/** Someone who signed in with Microsoft under `oid`, as a member in `role`. */
const memberWith = async (oid: string, role: Role = "user") => {
  const person = entraPerson(acmeTenant, "acme.test", { oid });
  const session = await signedIn(idp, "microsoft", person, {
    coreEnv: withSignIn({
      admins: [String(person.email)],
      entra: { tenantId: acmeTenant, clientId: entraClient.id },
    }),
  });
  const { userId } = await whoami(session);
  if (role !== "admin") {
    await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
      .bind(role, userId)
      .run();
  }
  return { oid, userId, name: String(person.name), person, session };
};

/**
 * `count` members signed in with Microsoft, each with a session, written
 * as their sign-ins would have left them: at once, for a read of many.
 */
const manyMembers = async (count: number) => {
  const now = Date.now();
  const people = Array.from({ length: count }, () => ({
    oid: crypto.randomUUID(),
    userId: crypto.randomUUID(),
  }));
  await env.DB.batch(
    people.flatMap(({ oid, userId }) => [
      env.DB.prepare(
        "INSERT INTO users (id, name, email, email_verified, created_at, updated_at) VALUES (?1, 'Many', ?1 || '@acme.test', 1, ?2, ?2)"
      ).bind(userId, now),
      env.DB.prepare(
        "INSERT INTO accounts (id, account_id, provider_id, user_id, oid, verified_tenant, created_at, updated_at) VALUES (?1, ?2, 'microsoft', ?3, ?2, lower(?4), ?5, ?5)"
      ).bind(crypto.randomUUID(), oid, userId, acmeTenant, now),
      env.DB.prepare(
        "INSERT INTO members (id, organization_id, user_id, role, created_at) VALUES (?, 'organization', ?, 'user', ?)"
      ).bind(crypto.randomUUID(), userId, now),
      env.DB.prepare(
        "INSERT INTO sessions (id, token, user_id, expires_at, created_at, updated_at) VALUES (?1, ?1, ?2, ?3, ?4, ?4)"
      ).bind(crypto.randomUUID(), userId, now + 60 * 60 * 1000, now),
    ])
  );
  return people;
};

/** `session`'s person, as the workflow fixtures take them. */
const workflowPerson = async (
  signed: Awaited<ReturnType<typeof memberWith>>,
  session = signed.session
): Promise<Person> => {
  const { core, closed } = await openRpc(session);
  const read = await signedInSession(env, new Headers({ cookie: session }));
  if (read === undefined) {
    throw new Error("The session isn't signed in");
  }
  return {
    session,
    userId: signed.userId,
    person: signed.person,
    core,
    closed,
    api: core.authenticate(),
    acting: read.person,
  };
};

/** Who `session` is now, or the code a new connection is refused with. */
const nowSignedIn = async (session: string): Promise<string> => {
  try {
    const { role } = await whoami(session);
    return role;
  } catch (error) {
    return authErrors.codeOf(error) ?? String(error);
  }
};

/** How many sessions `userId` holds. */
const sessionsOf = async (userId: string) =>
  await env.DB.prepare("SELECT count(*) AS n FROM sessions WHERE user_id = ?")
    .bind(userId)
    .first<number>("n");

/** Whether `userId` is banned, and why: by the directory, or removed. */
const suspensionOf = async (userId: string) =>
  await env.DB.prepare(
    "SELECT banned AS suspended, ban_reason AS suspendedBy FROM users WHERE id = ?"
  )
    .bind(userId)
    .first<{ suspended: number; suspendedBy: string | null }>();

/** `a` before `b`, by text. */
const byText = (a: string, b: string): number => a.localeCompare(b);

/** The teams `userId` is in, with whether the read made each. */
const membershipsOf = async (userId: string) => {
  const { results } = await env.DB.prepare(
    `SELECT tm.team_id AS teamId,
        EXISTS (SELECT 1 FROM directory_memberships m WHERE m.membership_key = tm.membership_key) AS made
      FROM team_members tm WHERE tm.user_id = ?`
  )
    .bind(userId)
    .all<{ teamId: string; made: number }>();
  return results.toSorted((a, b) => byText(a.teamId, b.teamId));
};

/** The pins an admin put on `userId`. */
const pinsOf = async (userId: string) => {
  const { results } = await env.DB.prepare(
    "SELECT team_id AS teamId, kept FROM team_pins WHERE user_id = ? ORDER BY team_id"
  )
    .bind(userId)
    .all<{ teamId: string; kept: number }>();
  return results;
};

/** The teams `personId` may share with: those of three or more who may act. */
const teamsOf = async (personId: string): Promise<string[]> => {
  const audiences = await shareAudiencesAs(env, personId);
  return audiences.teams.map(({ id }) => id);
};

const idSchema = z.object({ id: z.string() });

/** A members' team an admin made, by name. */
const teamNamed = async (session: string, name: string): Promise<string> => {
  const made = await callAuth("/organization/create-team", session, { name });
  return idSchema.parse(await made.json()).id;
};

/** An admin's hand add of `userId` to `teamId`. */
const addByHand = async (
  session: string,
  teamId: string,
  userId: string
): Promise<void> => {
  const added = await callAuth("/organization/add-team-member", session, {
    teamId,
    userId,
  });
  await added.body?.cancel();
};

describe(
  "a member the directory lists as turned off",
  { timeout: 60_000 },
  () => {
    afterEach(endLiveResourceRuns);

    it("fails the next step of a workflow run acting for them, and starts runs again once lifted", async () => {
      await connectedDirectory(idp);
      const signed = await memberWith(crypto.randomUUID(), "builder");
      const { oid } = signed;
      const builder = await workflowPerson(signed);
      const { id } = await publishedWorkflow(builder, greetingTasks("1 day"));
      const runId = await startedBy(builder, id);
      await sleeping(runId, "hold:task");
      await directoryHolds([user({ id: oid, accountEnabled: false })]);
      // Suspended while the run waits: its next step doesn't run.
      await readAt(nextDay());
      await woken(runId, "hold:task");
      await finished(runId);
      await directoryHolds([user({ id: oid })]);
      await readAt(nextDay());
      const again = await workflowPerson(
        signed,
        await signedIn(idp, "microsoft", signed.person)
      );
      const suspendedRun = await endedRun(again, id, runId);
      const { id: next } = await publishedWorkflow(again, greetingTasks());
      const nextRun = await endedRun(again, next, await startedBy(again, next));

      expect({
        suspended: {
          status: suspendedRun.status,
          code: suspendedRun.error?.code,
        },
        lifted: nextRun.status,
      }).toStrictEqual({
        suspended: { status: "failed", code: "permission.person_inactive" },
        lifted: "completed",
      });
    });

    it("is suspended at once, everywhere they act, with everything of theirs kept, and lifted when the directory lists them on again", async () => {
      const { admin } = await connectedDirectory(idp);
      const team = await teamNamed(admin.session, `Kept ${unique()}`);
      const ida = await memberWith(crypto.randomUUID(), "builder");
      const [ann, bob] = [
        await memberWith(crypto.randomUUID()),
        await memberWith(crypto.randomUUID()),
      ];
      for (const each of [ida, ann, bob]) {
        // oxlint-disable-next-line no-await-in-loop -- one hand add at a time
        await addByHand(admin.session, team, each.userId);
      }
      // An App of hers, with a binding granted, and its stub acting for her.
      const { core } = await openRpc(ida.session);
      const api = core.authenticate();
      const { id: appId } = await api.apps.create({ name: `App ${unique()}` });
      const app = { type: "app" as const, appId };
      const { id: asked } = await api.permissions.request({
        subject: app,
        object: { type: "connection", connectionId: "connection-outlook" },
        actions: ["mail.list"],
        binding: "OUTLOOK",
      });
      await grantReviewed(admin.api, asked);
      const authority = authoritySchema.parse({
        subject: app,
        onBehalfOf: ida.userId,
        mode: "workflow",
        appVersion: 1,
      });
      const stub = async () => {
        const held = await envOf(authority).catch(() => {});
        return await outcome(
          (held === undefined
            ? undefined
            : connectionIn(held, "OUTLOOK")
          )?.call("mail.list", {}) ?? envOf(authority)
        );
      };
      // Her own Microsoft connection.
      const { url } = await api.connections.start({
        provider: "microsoft",
        scope: "personal",
      });
      const authorization = new URL(url);
      await routed(
        `/api/connections/callback?${new URLSearchParams({
          code: consentCode(authorization, acmeTenant, ida.oid),
          state: authorization.searchParams.get("state") ?? "",
        }).toString()}`,
        { headers: { cookie: ida.session } }
      );
      const tokens = async () =>
        await connectDb()
          .prepare(
            "SELECT count(*) AS n FROM connection_tokens t JOIN connections c ON c.id = t.connection_id WHERE c.account_id = ?"
          )
          .bind(ida.oid)
          .first<number>("n");
      // Her own agent, in a chat of hers.
      const chats = await personalChatsOf(
        ida.userId,
        says("Answered."),
        says("Answered.")
      );
      const { ask } = await chats.newChat();
      const agent = async () => await outcome(ask("Anything new?"));
      const before = {
        agent: await agent(),
        memberships: await membershipsOf(ida.userId),
        pins: await pinsOf(ida.userId),
        stub: await stub(),
        audience: await teamsOf(ann.userId),
      };
      await directoryHolds([
        user({ id: ida.oid, accountEnabled: false }),
        user({ id: ann.oid }),
        user({ id: bob.oid }),
      ]);

      const events = await auditedDuring(async () => {
        await readAt(nextDay());
      });
      const teamsPersonOfIda = teamsPerson(ida.oid);
      await post(messageFrom(teamsPersonOfIda, { text: "Hello?" }));
      const { activities } = await teamsReached(teamsPersonOfIda.conversation);
      const signInAgain = await signIn(idp, "microsoft", ida.person);
      const suspended = {
        session: await nowSignedIn(ida.session),
        sessions: await sessionsOf(ida.userId),
        signIn: signInAgain.session,
        stub: await stub(),
        agent: await agent(),
        teams: activities.some((each) =>
          JSON.stringify(each).includes("no longer have access")
        ),
        audience: await teamsOf(ann.userId),
        memberships: await membershipsOf(ida.userId),
        pins: await pinsOf(ida.userId),
        app: await env.DB.prepare("SELECT count(*) AS n FROM apps WHERE id = ?")
          .bind(appId)
          .first<number>("n"),
        tokens: await tokens(),
        recorded: events
          .filter(({ action }) => action === "member.suspended")
          .map(({ actor, detail }) => ({ actor, detail })),
      };
      await directoryHolds([
        user({ id: ida.oid }),
        user({ id: ann.oid }),
        user({ id: bob.oid }),
      ]);
      const liftEvents = await auditedDuring(async () => {
        await readAt(nextDay());
      });
      const again = await signedIn(idp, "microsoft", ida.person);

      expect({
        suspended,
        lifted: {
          session: await nowSignedIn(again),
          stub: await stub(),
          agent: await agent(),
          audience: await teamsOf(ann.userId),
          memberships: await membershipsOf(ida.userId),
          pins: await pinsOf(ida.userId),
          recorded: liftEvents.filter(
            ({ action }) => action === "member.unsuspended"
          ).length,
        },
      }).toStrictEqual({
        suspended: {
          session: "auth.unauthenticated",
          sessions: 0,
          signIn: undefined,
          stub: "permission.person_inactive",
          agent: "permission.person_inactive",
          teams: true,
          audience: [],
          memberships: before.memberships,
          pins: before.pins,
          app: 1,
          tokens: 1,
          recorded: [
            {
              actor: { type: "system" },
              detail: { userId: ida.userId, via: "directory" },
            },
          ],
        },
        lifted: {
          session: "builder",
          stub: before.stub,
          agent: "ok",
          audience: before.audience,
          memberships: before.memberships,
          pins: before.pins,
          recorded: 1,
        },
      });
      expect({ stub: before.stub, agent: before.agent }).toStrictEqual({
        stub: reached,
        agent: "ok",
      });
      expect(before.audience).toStrictEqual([team]);
    });

    it("never leaves the company without an admin: two admins turned off in one read both stay, and that is recorded", async () => {
      await connectedDirectory(idp);
      const [ada, ben, cas] = [
        await memberWith(crypto.randomUUID(), "admin"),
        await memberWith(crypto.randomUUID(), "admin"),
        await memberWith(crypto.randomUUID()),
      ];
      await onlyAdmins(ada.userId, ben.userId);
      await directoryHolds([
        user({ id: ada.oid, accountEnabled: false }),
        user({ id: ben.oid, accountEnabled: false }),
        user({ id: cas.oid, accountEnabled: false }),
      ]);

      const events = await auditedDuring(async () => {
        await readAt(nextDay());
      });

      expect({
        ada: await suspensionOf(ada.userId),
        ben: await suspensionOf(ben.userId),
        cas: await suspensionOf(cas.userId),
        withheld: events
          .filter(({ action }) => action === "member.suspension_withheld")
          .map(({ detail }) => String(detail?.userId))
          .toSorted(byText),
      }).toStrictEqual({
        ada: { suspended: 0, suspendedBy: null },
        ben: { suspended: 0, suspendedBy: null },
        cas: { suspended: 1, suspendedBy: "directory" },
        withheld: [ada.userId, ben.userId].toSorted(byText),
      });
    });

    it("suspends an admin turned off while another admin stays, and not once that admin is removed just before the read's batch", async () => {
      await connectedDirectory(idp);
      const [dan, eve] = [
        await memberWith(crypto.randomUUID(), "admin"),
        await memberWith(crypto.randomUUID(), "admin"),
      ];
      await onlyAdmins(dan.userId, eve.userId);
      await directoryHolds([
        user({ id: dan.oid, accountEnabled: false }),
        user({ id: eve.oid }),
      ]);
      const { core } = await openRpc(dan.session);
      const danApi = core.authenticate();
      // Eve goes as the read runs: Dan is then the company's last admin.
      const { coreEnv, landed } = landingAt(
        /insert into "directory_reads"/u,
        "before",
        async () => {
          await danApi.members.remove(eve.userId);
        }
      );

      await readAt(nextDay(), { DB: coreEnv.DB });
      const lastAdmin = await suspensionOf(dan.userId);
      // With another admin who stays, he is suspended.
      const fay = await memberWith(crypto.randomUUID(), "admin");
      await directoryHolds([
        user({ id: dan.oid, accountEnabled: false }),
        user({ id: fay.oid }),
      ]);
      await readAt(nextDay());

      expect({
        landed: landed(),
        lastAdmin,
        withAnother: await suspensionOf(dan.userId),
      }).toStrictEqual({
        landed: true,
        lastAdmin: { suspended: 0, suspendedBy: null },
        withAnother: { suspended: 1, suspendedBy: "directory" },
      });
    });

    it("goes on reading the directory with the connection of an admin it suspended, and lifts them", async () => {
      // GRA-2143: the directory connection is the company's, not theirs.
      const [dan, eve] = [
        await memberWith(crypto.randomUUID(), "admin"),
        await memberWith(crypto.randomUUID(), "admin"),
      ];
      const { core, closed } = await openRpc(dan.session);
      await connectedDirectory(idp, {
        ...dan,
        core,
        closed,
        api: core.authenticate(),
      });
      await onlyAdmins(dan.userId, eve.userId);
      await directoryHolds([
        user({ id: dan.oid, accountEnabled: false }),
        user({ id: eve.oid }),
      ]);
      await readAt(nextDay());
      const suspended = await suspensionOf(dan.userId);
      await directoryHolds([user({ id: dan.oid }), user({ id: eve.oid })]);
      await readAt(nextDay());

      expect({
        suspended,
        lifted: await suspensionOf(dan.userId),
      }).toStrictEqual({
        suspended: { suspended: 1, suspendedBy: "directory" },
        lifted: { suspended: 0, suspendedBy: null },
      });
    });

    it("doesn't count on an admin it suspended earlier whom the directory no longer lists, nor lift them", async () => {
      await connectedDirectory(idp);
      const [gil, dan] = [
        await memberWith(crypto.randomUUID(), "admin"),
        await memberWith(crypto.randomUUID(), "admin"),
      ];
      await onlyAdmins(gil.userId, dan.userId);
      await directoryHolds([
        user({ id: gil.oid, accountEnabled: false }),
        user({ id: dan.oid }),
      ]);
      await readAt(nextDay());
      const first = await suspensionOf(gil.userId);
      // Gil is gone from the directory; Dan is turned off.
      await directoryHolds([user({ id: dan.oid, accountEnabled: false })]);

      const events = await auditedDuring(async () => {
        await readAt(nextDay());
      });

      expect({
        first,
        gil: await suspensionOf(gil.userId),
        dan: await suspensionOf(dan.userId),
        withheld: events
          .filter(({ action }) => action === "member.suspension_withheld")
          .map(({ detail }) => detail?.userId),
      }).toStrictEqual({
        first: { suspended: 1, suspendedBy: "directory" },
        gil: { suspended: 1, suspendedBy: "directory" },
        dan: { suspended: 0, suspendedBy: null },
        withheld: [dan.userId],
      });
    });

    it("lifts only the suspensions the read made, never an admin's removal of someone suspended", async () => {
      const { admin } = await connectedDirectory(idp);
      const [gus, hal] = [
        await memberWith(crypto.randomUUID()),
        await memberWith(crypto.randomUUID()),
      ];
      await directoryHolds([
        user({ id: gus.oid, accountEnabled: false }),
        user({ id: hal.oid, accountEnabled: false }),
      ]);
      await readAt(nextDay());
      await admin.api.members.remove(hal.userId);
      await directoryHolds([user({ id: gus.oid }), user({ id: hal.oid })]);

      await readAt(nextDay());
      const halSignsIn = await signIn(idp, "microsoft", hal.person);

      expect({
        gus: await suspensionOf(gus.userId),
        hal: await suspensionOf(hal.userId),
        halSignsIn: halSignsIn.session,
      }).toStrictEqual({
        gus: { suspended: 0, suspendedBy: null },
        hal: { suspended: 1, suspendedBy: "removed" },
        halSignsIn: undefined,
      });
    });

    it("stays in an admin's hands: listed as any member, their role changed, and removed", async () => {
      const { admin } = await connectedDirectory(idp);
      const una = await memberWith(crypto.randomUUID());
      await directoryHolds([user({ id: una.oid, accountEnabled: false })]);
      await readAt(nextDay());
      const listed = async () => {
        const all = await admin.api.members.list();
        const entry = all.find(({ userId }) => userId === una.userId);
        // Times as their type: they are the test's own.
        return (
          entry && {
            ...entry,
            joinedAt: typeof entry.joinedAt,
            suspension: entry.suspension && {
              ...entry.suspension,
              since: typeof entry.suspension.since,
            },
          }
        );
      };

      const whileSuspended = await listed();
      const roleChanged = await outcome(
        admin.api.members.setRole(una.userId, "builder")
      );
      const afterRoleChange = await listed();
      const removed = await outcome(admin.api.members.remove(una.userId));

      expect({
        whileSuspended,
        roleChanged,
        role: afterRoleChange?.role,
        removed,
        afterRemoval: await listed(),
        suspension: await suspensionOf(una.userId),
      }).toStrictEqual({
        // As any member, with their suspension and its reason.
        whileSuspended: {
          userId: una.userId,
          name: una.name,
          email: String(una.person.email),
          role: "user",
          joinedAt: "string",
          suspension: { since: "string", reason: "disabled" },
        },
        roleChanged: "ok",
        role: "builder",
        removed: "ok",
        afterRemoval: undefined,
        suspension: { suspended: 1, suspendedBy: "removed" },
      });
    });

    it("can't be erased while merely suspended, and is removed and erased as anyone else", async () => {
      const { admin } = await connectedDirectory(idp);
      const ivy = await memberWith(crypto.randomUUID());
      await directoryHolds([user({ id: ivy.oid, accountEnabled: false })]);
      await readAt(nextDay());

      const erasedFirst = await outcome(
        admin.api.members.erase(ivy.userId, ivy.name)
      );
      await admin.api.members.remove(ivy.userId);
      const erased = await admin.api.members.erase(ivy.userId, ivy.name);

      expect({
        erasedFirst,
        completed: erased.completedAt !== null,
      }).toStrictEqual({
        erasedFirst: "member.erase_not_removed",
        completed: true,
      });
    });

    it("can't be lifted by the member, nor by an admin, through Better Auth's API", async () => {
      const { admin } = await connectedDirectory(idp);
      const jan = await memberWith(crypto.randomUUID());
      await directoryHolds([user({ id: jan.oid, accountEnabled: false })]);
      await readAt(nextDay());

      const statuses: number[] = [];
      for (const [session, path] of [
        [admin.session, "/admin/unban-user"],
        [admin.session, "/admin/update-user"],
        [admin.session, "/admin/set-role"],
        [admin.session, "/update-user"],
      ] as const) {
        // oxlint-disable-next-line no-await-in-loop -- one call at a time
        const response = await callAuth(path, session, {
          userId: jan.userId,
          role: "admin",
          banned: false,
          banReason: null,
          data: { banned: false, banReason: null },
        });
        // oxlint-disable-next-line no-await-in-loop -- one call at a time
        await response.body?.cancel();
        statuses.push(response.status);
      }

      expect({
        statuses,
        jan: await suspensionOf(jan.userId),
      }).toStrictEqual({
        statuses: [404, 404, 404, 404],
        jan: { suspended: 1, suspendedBy: "directory" },
      });
    });

    it("is removed, not suspended, when an admin removes them just before the read's batch, and a sign-in landing there is ended by it", async () => {
      const { admin } = await connectedDirectory(idp);
      const [kim, lou] = [
        await memberWith(crypto.randomUUID()),
        { oid: crypto.randomUUID() },
      ];
      await directoryHolds([
        user({ id: kim.oid, accountEnabled: false }),
        user({ id: lou.oid, accountEnabled: false }),
      ]);
      let louSession = "";
      let louId = "";
      const { coreEnv, landed } = landingAt(
        /insert into "directory_reads"/u,
        "before",
        async () => {
          await admin.api.members.remove(kim.userId);
          const signed = await memberWith(lou.oid);
          louSession = signed.session;
          louId = signed.userId;
        }
      );

      await readAt(nextDay(), { DB: coreEnv.DB });

      expect({
        landed: landed(),
        kim: await suspensionOf(kim.userId),
        lou: await suspensionOf(louId),
        louSession: await nowSignedIn(louSession),
        louSessions: await sessionsOf(louId),
      }).toStrictEqual({
        landed: true,
        kim: { suspended: 1, suspendedBy: "removed" },
        lou: { suspended: 1, suspendedBy: "directory" },
        louSession: "auth.unauthenticated",
        louSessions: 0,
      });
    });

    it("keeps an admin's removal that lands just before the read lifts a suspension or makes one", async () => {
      const { admin } = await connectedDirectory(idp);
      const [kai, lia] = [
        await memberWith(crypto.randomUUID()),
        await memberWith(crypto.randomUUID()),
      ];
      await directoryHolds([
        user({ id: kai.oid, accountEnabled: false }),
        user({ id: lia.oid }),
      ]);
      await readAt(nextDay());
      // Kai listed on again, Lia turned off: each removed by an admin as
      // the read's batch, which lifts and bans, is about to land.
      await directoryHolds([
        user({ id: kai.oid }),
        user({ id: lia.oid, accountEnabled: false }),
      ]);
      const { coreEnv, landed } = landingAt(
        /^update "users" set/u,
        "before",
        async () => {
          await admin.api.members.remove(kai.userId);
          await admin.api.members.remove(lia.userId);
        }
      );

      const events = await auditedDuring(async () => {
        await readAt(nextDay(), { DB: coreEnv.DB });
      });
      const [kaiSignsIn, liaSignsIn] = [
        await signIn(idp, "microsoft", kai.person),
        await signIn(idp, "microsoft", lia.person),
      ];

      expect({
        landed: landed(),
        kai: await suspensionOf(kai.userId),
        lia: await suspensionOf(lia.userId),
        directory: events
          .filter(({ action }) =>
            ["member.unsuspended", "member.suspended"].includes(action)
          )
          .map(({ detail }) => detail?.userId),
        signIns: [kaiSignsIn.session, liaSignsIn.session],
      }).toStrictEqual({
        landed: true,
        kai: { suspended: 1, suspendedBy: "removed" },
        lia: { suspended: 1, suspendedBy: "removed" },
        directory: [],
        signIns: [undefined, undefined],
      });
    });

    it("suspends and lifts once, sessions ended, when the answer to the read's batch was lost and the next read comes", async () => {
      await connectedDirectory(idp);
      const [max, nia] = [
        await memberWith(crypto.randomUUID()),
        await memberWith(crypto.randomUUID()),
      ];
      await directoryHolds([
        user({ id: max.oid }),
        user({ id: nia.oid, accountEnabled: false }),
      ]);
      await readAt(nextDay());
      // Max turned off, Nia on again: the read's batch lands, its answer lost.
      await directoryHolds([
        user({ id: max.oid, accountEnabled: false }),
        user({ id: nia.oid }),
      ]);
      const { db, lost } = losingDb(/^update "users" set/u);

      let landedRead = "";
      const events = await auditedDuring(async () => {
        landedRead = await outcome(readAt(nextDay(), { DB: db }));
        await readAt(nextDay());
      });
      const count = (action: string, userId: string) =>
        events.filter(
          (event) => event.action === action && event.detail?.userId === userId
        ).length;

      expect({
        lost: lost(),
        landedRead,
        max: await suspensionOf(max.userId),
        maxSessions: await sessionsOf(max.userId),
        nia: await suspensionOf(nia.userId),
        suspended: count("member.suspended", max.userId),
        lifted: count("member.unsuspended", nia.userId),
      }).toStrictEqual({
        lost: 1,
        landedRead: "Error: Network connection lost.",
        max: { suspended: 1, suspendedBy: "directory" },
        maxSessions: 0,
        nia: { suspended: 0, suspendedBy: null },
        suspended: 1,
        lifted: 1,
      });
    });

    it("suspends three hundred people turned off in one read, in that read, each signed out and recorded", async () => {
      await connectedDirectory(idp);
      const people = await manyMembers(300);
      await directoryHolds(
        people.map(({ oid }) => user({ id: oid, accountEnabled: false }))
      );

      const events = await auditedDuring(async () => {
        await readAt(nextDay());
      });
      const ids = new Set(people.map(({ userId }) => userId));
      const ofThem = async (query: string) =>
        await env.DB.prepare(query)
          .bind(JSON.stringify([...ids]))
          .first<number>("n");

      expect({
        banned: await ofThem(
          "SELECT count(*) AS n FROM users WHERE banned AND ban_reason = 'directory' AND id IN (SELECT value FROM json_each(?))"
        ),
        sessions: await ofThem(
          "SELECT count(*) AS n FROM sessions WHERE user_id IN (SELECT value FROM json_each(?))"
        ),
        recorded: events.filter(
          ({ action, detail }) =>
            action === "member.suspended" && ids.has(String(detail?.userId))
        ).length,
      }).toStrictEqual({ banned: 300, sessions: 0, recorded: 300 });
    });

    it("suspends nobody when a page of the read fails", async () => {
      await connectedDirectory(idp);
      const mia = await memberWith(crypto.randomUUID());
      await directoryHolds([
        user({ id: mia.oid, accountEnabled: false }),
        ...Array.from({ length: 120 }, () => user()),
      ]);
      await directoryFailsAt(100);

      await readAt(nextDay());

      await expect(suspensionOf(mia.userId)).resolves.toStrictEqual({
        suspended: 0,
        suspendedBy: null,
      });
    });

    it("leaves a suspended member's teams as they are when their department moves", async () => {
      const { admin } = await connectedDirectory(idp);
      const [from, to] = [
        await teamNamed(admin.session, `From ${unique()}`),
        await teamNamed(admin.session, `To ${unique()}`),
      ];
      const names = await env.DB.prepare(
        "SELECT id, name FROM teams WHERE id IN (?, ?)"
      )
        .bind(from, to)
        .all<{ id: string; name: string }>();
      const nameOf = (id: string) =>
        names.results.find((team) => team.id === id)?.name ?? "";
      const ned = await memberWith(crypto.randomUUID());
      await directoryHolds([user({ id: ned.oid, department: nameOf(from) })]);
      await readAt(nextDay());
      // Already in the team their department moves to, by an admin's hand:
      // only the suspension keeps the read from taking them out of the other.
      await addByHand(admin.session, to, ned.userId);
      const placed = await membershipsOf(ned.userId);
      // Turned off, and moved: suspended, and left where they are.
      await directoryHolds([
        user({ id: ned.oid, department: nameOf(to), accountEnabled: false }),
      ]);
      await readAt(nextDay());
      const whileSuspended = await membershipsOf(ned.userId);
      // Back on, in the new department: moved as anyone is.
      await directoryHolds([user({ id: ned.oid, department: nameOf(to) })]);
      await readAt(nextDay());

      expect({
        placed,
        whileSuspended,
        lifted: await membershipsOf(ned.userId),
      }).toStrictEqual({
        placed,
        whileSuspended: placed,
        lifted: [{ teamId: to, made: 0 }],
      });
      expect(placed).toStrictEqual(
        [
          { teamId: from, made: 1 },
          { teamId: to, made: 0 },
        ].toSorted((a, b) => byText(a.teamId, b.teamId))
      );
    });
  }
);

/** The read's own failure, if its last read failed, and why its last applied one went without the deleted users. */
const readStatus = async () =>
  await env.DB.prepare(
    "SELECT failure, deleted_failure AS deletedFailure FROM directory_reads WHERE provider = 'microsoft-directory'"
  ).first<{ failure: string | null; deletedFailure: string | null }>();

/** Whether the directory keeps a row for `oid`, and whether it is on. */
const rowOf = async (oid: string) =>
  await env.DB.prepare(
    "SELECT enabled FROM directory_people WHERE account_id = ?"
  )
    .bind(oid)
    .first<number>("enabled");

// Slice 3b: missing from the read, and in Entra's deleted users, is a
// leaver; missing alone is nobody's proof.
describe("a member whose directory account was deleted", () => {
  it("is suspended, and lifted once restored; missing alone, listed too, or a guest suspends nobody", async () => {
    await connectedDirectory(idp);
    const [ada, bea, cy, dee] = [
      await memberWith(crypto.randomUUID()),
      await memberWith(crypto.randomUUID()),
      await memberWith(crypto.randomUUID()),
      await memberWith(crypto.randomUUID()),
    ];
    // Ada deleted; Bea missing, not deleted; Cy deleted yet listed (the
    // lists disagree for a while, and Graph's case with them); Dee
    // deleted, as a guest.
    await directoryHolds(
      [user({ id: cy.oid })],
      [
        { id: ada.oid.toUpperCase(), userType: "Member" },
        { id: cy.oid.toUpperCase(), userType: "Member" },
        { id: dee.oid, userType: "Guest" },
      ]
    );

    const events = await auditedDuring(async () => {
      await readAt(nextDay());
    });
    const deleted = {
      ada: await suspensionOf(ada.userId),
      bea: await suspensionOf(bea.userId),
      cy: await suspensionOf(cy.userId),
      dee: await suspensionOf(dee.userId),
      adaSession: await nowSignedIn(ada.session),
      status: await readStatus(),
      read: events.find(({ action }) => action === "directory.people_read")
        ?.detail,
    };
    // Restored: listed again, turned on.
    await directoryHolds([user({ id: ada.oid }), user({ id: cy.oid })]);
    await readAt(nextDay());

    expect({
      deleted,
      restored: await suspensionOf(ada.userId),
    }).toStrictEqual({
      deleted: {
        ada: { suspended: 1, suspendedBy: "directory" },
        bea: { suspended: 0, suspendedBy: null },
        cy: { suspended: 0, suspendedBy: null },
        dee: { suspended: 0, suspendedBy: null },
        adaSession: "auth.unauthenticated",
        status: { failure: null, deletedFailure: null },
        read: {
          provider: "microsoft-directory",
          people: 1,
          disabled: 0,
          deleted: 1,
          tied: 2,
        },
      },
      restored: { suspended: 0, suspendedBy: null },
    });
  });

  it("closes a suspended member's open connection as the read lands, told by their object", async () => {
    await connectedDirectory(idp);
    const ada = await memberWith(crypto.randomUUID());
    const connection = await openRpc(ada.session);
    await connection.core.authenticate().whoami();
    await untilConnected(ada.userId, 1);
    await directoryHolds(
      [],
      [{ id: ada.oid.toUpperCase(), userType: "Member" }]
    );

    await readAt(nextDay());

    await expect(connection.closed).resolves.toBe(sessionEndedCloseCode);
  });

  it("keeps no row for the many deleted accounts nobody signed in with, and still suspends the one a member did", async () => {
    await connectedDirectory(idp);
    const mo = await memberWith(crypto.randomUUID());
    const strangers = Array.from({ length: 250 }, () => crypto.randomUUID());
    await directoryHolds(
      [],
      [...strangers.map((id) => ({ id })), { id: mo.oid }]
    );

    const events = await auditedDuring(async () => {
      await readAt(nextDay());
    });
    const { results } = await env.DB.prepare(
      "SELECT account_id AS id FROM directory_people WHERE enabled = 0"
    ).all<{ id: string }>();

    expect({
      kept: results.map(({ id }) => id),
      deleted: events.find(({ action }) => action === "directory.people_read")
        ?.detail?.deleted,
      mo: await suspensionOf(mo.userId),
    }).toStrictEqual({
      kept: [mo.oid],
      deleted: 1,
      mo: { suspended: 1, suspendedBy: "directory" },
    });
  });

  it("never leaves the company without an admin when every admin is deleted", async () => {
    await connectedDirectory(idp);
    const [eve, fin] = [
      await memberWith(crypto.randomUUID(), "admin"),
      await memberWith(crypto.randomUUID(), "admin"),
    ];
    await onlyAdmins(eve.userId, fin.userId);
    await directoryHolds([], [{ id: eve.oid }, { id: fin.oid }]);

    const events = await auditedDuring(async () => {
      await readAt(nextDay());
    });

    expect({
      eve: await suspensionOf(eve.userId),
      fin: await suspensionOf(fin.userId),
      withheld: events.filter(
        ({ action }) => action === "member.suspension_withheld"
      ).length,
    }).toStrictEqual({
      eve: { suspended: 0, suspendedBy: null },
      fin: { suspended: 0, suspendedBy: null },
      withheld: 2,
    });
  });

  it("applies nothing, people included, when a later page of the deleted users fails, even refused, or links elsewhere", async () => {
    await connectedDirectory(idp);
    const gus = await memberWith(crypto.randomUUID());
    // Someone the read would list, to show its people part isn't kept either.
    const ivo = crypto.randomUUID();
    const deleted = [
      { id: gus.oid },
      ...Array.from({ length: 120 }, () => ({ id: crypto.randomUUID() })),
    ];
    const attempt = async (fail: () => Promise<void>) => {
      await directoryHolds([user({ id: ivo })], deleted);
      await fail();
      await readAt(nextDay());
      return {
        status: await readStatus(),
        gus: await suspensionOf(gus.userId),
        ivo: await rowOf(ivo),
      };
    };

    expect({
      serverError: await attempt(async () => {
        await deletedFailAt(100);
      }),
      refusedLater: await attempt(async () => {
        await deletedFailAt(100, 403);
      }),
      emptyLater: await attempt(async () => {
        await deletedFailAt(100, 200, "");
      }),
      notJsonLater: await attempt(async () => {
        await deletedFailAt(100, 200, "<html>Sign in</html>");
      }),
      elsewhere: await attempt(async () => {
        await deletedLinksTo(
          "https://graph.example.test/v1.0/users?$skiptoken=1"
        );
      }),
    }).toStrictEqual({
      serverError: {
        status: { failure: "directory.provider_failed", deletedFailure: null },
        gus: { suspended: 0, suspendedBy: null },
        ivo: null,
      },
      refusedLater: {
        status: { failure: "directory.deleted_refused", deletedFailure: null },
        gus: { suspended: 0, suspendedBy: null },
        ivo: null,
      },
      emptyLater: {
        status: {
          failure: "directory.deleted_unsupported",
          deletedFailure: null,
        },
        gus: { suspended: 0, suspendedBy: null },
        ivo: null,
      },
      notJsonLater: {
        status: {
          failure: "directory.deleted_unsupported",
          deletedFailure: null,
        },
        gus: { suspended: 0, suspendedBy: null },
        ivo: null,
      },
      elsewhere: {
        status: { failure: "directory.provider_failed", deletedFailure: null },
        gus: { suspended: 0, suspendedBy: null },
        ivo: null,
      },
    });
  });

  it("goes on without them when their first page came but isn't a list, empty or not JSON, and says so", async () => {
    await connectedDirectory(idp);
    const attempt = async (body: string) => {
      const [jan, kai, lee] = [
        await memberWith(crypto.randomUUID()),
        await memberWith(crypto.randomUUID()),
        await memberWith(crypto.randomUUID()),
      ];
      await directoryHolds(
        [user({ id: jan.oid, accountEnabled: false }), user({ id: lee.oid })],
        [{ id: kai.oid }]
      );
      await deletedFailAt(0, 200, body);
      await readAt(nextDay());
      return {
        status: await readStatus(),
        jan: await suspensionOf(jan.userId),
        kai: await suspensionOf(kai.userId),
        lee: await rowOf(lee.oid),
      };
    };
    // The read as before 3b: people, ties and 3a's suspensions.
    const asBefore = {
      status: {
        failure: null,
        deletedFailure: "directory.deleted_unsupported",
      },
      jan: { suspended: 1, suspendedBy: "directory" },
      kai: { suspended: 0, suspendedBy: null },
      lee: 1,
    };

    expect({
      empty: await attempt(""),
      notJson: await attempt("<html>Sign in</html>"),
    }).toStrictEqual({ empty: asBefore, notJson: asBefore });
  });

  it("goes on without them when the deleted users are refused outright, says so, and reads them again next day", async () => {
    await connectedDirectory(idp);
    const [jan, kai, lee] = [
      await memberWith(crypto.randomUUID()),
      await memberWith(crypto.randomUUID()),
      await memberWith(crypto.randomUUID()),
    ];
    // Jan turned off, Kai deleted (and so missing), Lee listed.
    const holds = async () => {
      await directoryHolds(
        [user({ id: jan.oid, accountEnabled: false }), user({ id: lee.oid })],
        [{ id: kai.oid }]
      );
    };
    await holds();
    await deletedFailAt(0, 403);

    const events = await auditedDuring(async () => {
      await readAt(nextDay());
    });
    const refused = {
      status: await readStatus(),
      jan: await suspensionOf(jan.userId),
      kai: await suspensionOf(kai.userId),
      lee: await rowOf(lee.oid),
      deleted: events.find(({ action }) => action === "directory.people_read")
        ?.detail?.deleted,
    };
    // The next day's read is answered: Kai's deletion is read then.
    await holds();
    await readAt(nextDay());

    expect({
      refused,
      nextDay: {
        status: await readStatus(),
        kai: await suspensionOf(kai.userId),
      },
    }).toStrictEqual({
      refused: {
        // The read as before 3b: people, ties and 3a's suspensions.
        status: { failure: null, deletedFailure: "directory.deleted_refused" },
        jan: { suspended: 1, suspendedBy: "directory" },
        kai: { suspended: 0, suspendedBy: null },
        lee: 1,
        deleted: 0,
      },
      nextDay: {
        status: { failure: null, deletedFailure: null },
        kai: { suspended: 1, suspendedBy: "directory" },
      },
    });
  });

  it("keeps nothing of an erased person the deleted users still hold", async () => {
    const { admin } = await connectedDirectory(idp);
    const hal = await memberWith(crypto.randomUUID());
    await admin.api.members.remove(hal.userId);
    await admin.api.members.erase(hal.userId, hal.name);
    await directoryHolds([], [{ id: hal.oid }]);

    await readAt(nextDay());

    expect({
      status: await readStatus(),
      row: await rowOf(hal.oid),
    }).toStrictEqual({
      status: { failure: null, deletedFailure: null },
      row: null,
    });
  });
});

// What an admin sees of a suspension, and that only the directory lifts
// one (GRA-2141: the owner's decision, 19 Nov).
describe("a suspension as an admin sees it", () => {
  it("lists why each member is suspended: turned off, deleted, or no longer in the directory", async () => {
    const { admin } = await connectedDirectory(idp);
    const [mia, ned, oz] = [
      await memberWith(crypto.randomUUID()),
      await memberWith(crypto.randomUUID()),
      await memberWith(crypto.randomUUID()),
    ];
    // Mia turned off; Ned turned off, then deleted; Oz turned off, then
    // gone from the directory altogether (purged): all still suspended.
    await directoryHolds([
      user({ id: mia.oid, accountEnabled: false }),
      user({ id: ned.oid, accountEnabled: false }),
      user({ id: oz.oid, accountEnabled: false }),
    ]);
    await readAt(nextDay());
    await directoryHolds(
      [user({ id: mia.oid, accountEnabled: false })],
      [{ id: ned.oid }]
    );
    await readAt(nextDay());

    const everyone = await admin.api.members.list();
    const reasons = Object.fromEntries(
      everyone.flatMap(({ userId, suspension }) =>
        [mia, ned, oz].some((each) => each.userId === userId)
          ? [[userId, suspension?.reason]]
          : []
      )
    );

    expect(reasons).toStrictEqual({
      [mia.userId]: "disabled",
      [ned.userId]: "deleted",
      [oz.userId]: "unlisted",
    });
  });

  it("is lifted by nothing an admin can call, only by the directory", async () => {
    const { admin } = await connectedDirectory(idp);
    const una = await memberWith(crypto.randomUUID());
    await directoryHolds([user({ id: una.oid, accountEnabled: false })]);
    await readAt(nextDay());
    // Every way an admin can change a member, and the names a lift by
    // hand would have: none lifts the suspension.
    const call = async (name: string, ...args: unknown[]) => {
      const method: unknown = Reflect.get(admin.api.members, name);
      if (typeof method !== "function") {
        return "absent";
      }
      const answer: unknown = Reflect.apply(method, admin.api.members, args);
      return (await outcome(Promise.resolve(answer))) === "ok"
        ? "ok"
        : "refused";
    };
    const tried = {
      setRole: await call("setRole", una.userId, "builder"),
      revokeSessions: await call("revokeSessions", una.userId),
      liftSuspension: await call("liftSuspension", una.userId),
      letDirectoryDecide: await call("letDirectoryDecide", una.userId),
      unsuspend: await call("unsuspend", una.userId),
    };
    const whileSuspended = await suspensionOf(una.userId);
    // The directory turns the account on again: its next read lifts it.
    await directoryHolds([user({ id: una.oid })]);
    await readAt(nextDay());

    expect({
      tried,
      whileSuspended,
      lifted: await suspensionOf(una.userId),
    }).toStrictEqual({
      tried: {
        setRole: "ok",
        revokeSessions: "ok",
        liftSuspension: "refused",
        letDirectoryDecide: "refused",
        unsuspend: "refused",
      },
      whileSuspended: { suspended: 1, suspendedBy: "directory" },
      lifted: { suspended: 0, suspendedBy: null },
    });
  });
});
