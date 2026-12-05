import { guestRole } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { newTeam } from "./admin-teams.ts";
import { testApp, withoutDefinition } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { outlook, requestGranted } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { heldClock } from "./held-clock.ts";
import { mailConnection } from "./mail-connection.ts";
import { notesFiles, notesSpec, referenceTo } from "./notes-client-app.ts";
import {
  clientFor,
  eventually,
  memberOf,
  mockSessionIdp,
  openedApp,
  pageFollower,
  personApi,
  requestOf,
  titlesOf,
} from "./page-client.ts";
import type { Opened, Pages } from "./page-client.ts";
import {
  countedRevocations,
  followedList,
  refusedAndLetGo,
  revocationsClock,
  unreachableRevocations,
  untoldPeople,
  whenCleared,
} from "./page-revocation.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { callAuth, openRpc, outcome, routed, unique } from "./sign-in.ts";

// Revocation (spec 11.4) of what reaches an App otherwise than by whom it
// is shared with, each with the page idle (no write after the change) and
// the clock held (held-clock.ts), so what clears it is the change's
// revocation, never a session reading running out: a team its owner or an
// admin leaves (what a Brain grant recalled of the team, rows a table's
// team rule shows), the one way a team left revokes (access-revocations.ts
// `teamLeftRevocations`), kept for the clock when nothing can be told at
// once; a shared connection it read narrowed, erased or disconnected, and
// a lost race that narrows nothing; and a grant of a source those it is
// shared with can't read. Unsharing, roles and removals:
// page-client-revocation*.test.ts.

const idp = mockSessionIdp();

/** The Notes App with a desk whose rows only the team each names may read. */
const withTeamDesk = (): TestApp =>
  testApp(
    {
      ...notesSpec,
      tables: {
        ...notesSpec.tables,
        desk: {
          fields: { title: "v.string()", team: "v.string()" },
          access: {
            read: "appMembers",
            write: "appMembers",
            rows: {
              read: [{ kind: "team", field: "team" }],
              write: [{ kind: "team", field: "team" }],
            },
          },
        },
      },
    },
    {
      ...withoutDefinition(notesFiles),
      "server/desk.ts": `import { v } from "@grasp-os/sdk";
import { doc, mutation, query } from "@server/_generated/server";

export const list = query({
  args: {},
  returns: v.object({ items: v.array(doc("desk")) }),
  handler: async (ctx) => ({ items: await ctx.db.query("desk").take(10) }),
});

export const add = mutation({
  args: { title: v.string(), team: v.string() },
  returns: v.id("desk"),
  handler: async (ctx, args) => await ctx.db.insert("desk", args),
});
`,
    }
  );

/**
 * The App's owner's `pages`, on a connection opened now, which reads
 * their teams as they are.
 */
const ownersPages = async (opened: Opened): Promise<{ pages: Pages }> => {
  const { core } = await openRpc(opened.builder.session);
  return { pages: core.authenticate().pages };
};

/** The desk followed on `pages`, once it shows `titles`. */
const followedDesk = async (
  opened: Opened,
  pages: Pages,
  lease: string,
  titles: string[]
) => {
  const follower = pageFollower();
  await pages
    .frame(opened.app, lease)
    .watchQuery(
      requestOf(referenceTo(opened.release, "desk.list"), {}),
      follower.callback
    );
  await eventually(() => {
    expect(titlesOf(follower.received.at(-1))).toStrictEqual(titles);
  });
  return follower;
};

/** The owner's page of an App that recalled team `team`'s Brain content. */
const recalledTeam = async (opened: Opened, team: string) => {
  await requestGranted(idp, opened.builder, {
    subject: { type: "app", appId: opened.app },
    object: { type: "platform", teams: [team] },
    actions: ["brain"],
    binding: `BRAIN_${unique().toUpperCase().replaceAll("-", "_")}`,
  });
  // Shared with nobody: the App is its owner's alone.
  const { pages } = await ownersPages(opened);
  const { lease } = await pages.open(opened.app);
  return await followedList(opened, pages, lease);
};

/** A shared connection `audience` may use, granted to the opened App. */
const grantedConnection = async (
  opened: Opened,
  audience: "everyone" | { team: string }
): Promise<string> => {
  const { id } = await mailConnection([], ["mail.send"], {
    audience: audience === "everyone" ? "everyone" : "nobody",
  });
  if (audience !== "everyone") {
    const admin = await personApi("admin");
    await chooseAudience(admin.api, id, {
      kind: "team",
      teamId: audience.team,
    });
  }
  await requestGranted(idp, opened.builder, {
    ...outlook(opened.app, `MAIL_${unique().toUpperCase()}`),
    object: { type: "connection", connectionId: id },
  });
  return id;
};

/** The notes list followed by someone new the opened App is shared with. */
const memberFollows = async (opened: Opened) => {
  const { lease, member } = await memberOf(opened);
  return await followedList(opened, member.api.pages, lease);
};

/** Someone made a guest, the opened App shared with them, following its notes. */
const guestFollows = async (opened: Opened) => {
  const guest = await personApi("user");
  await env.DB.batch([
    env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?").bind(
      guestRole,
      guest.userId
    ),
    env.DB.prepare("UPDATE users SET name = '' WHERE id = ?").bind(
      guest.userId
    ),
  ]);
  await opened.builder.api.apps.members.add(opened.app, {
    type: "person",
    id: guest.userId,
    role: "user",
  });
  const { core } = await openRpc(guest.session);
  const { pages } = core.authenticate();
  const { lease } = await pages.open(opened.app);
  return await followedList(opened, pages, lease);
};

/**
 * Core's database, with `change` landing once just before the first
 * batch holding a statement `writing` matches: another admin's change that
 * beats it to the database.
 */
const beatenTo = (writing: RegExp, change: D1PreparedStatement): D1Database => {
  let beaten = false;
  return new Proxy(env.DB, {
    get: (target, property) => {
      if (property === "batch") {
        return async (statements: D1PreparedStatement[]) => {
          if (
            !beaten &&
            statements.some((statement) =>
              writing.test(String(Reflect.get(statement, "statement")))
            )
          ) {
            beaten = true;
            await change.run();
          }
          return await target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, property);
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
};

describe(
  "live queries when what reaches an App is taken away",
  { timeout: 180_000 },
  () => {
    it("clears the idle page of the App's owner once leaving a team leaves them unable to read what it recalled of the team", async () => {
      const opened = await openedApp();
      const admin = await personApi("admin");
      const team = await newTeam(admin, [opened.builder]);
      const follower = await recalledTeam(opened, team);
      using _clock = heldClock();

      await callAuth("/organization/remove-team-member", admin.session, {
        teamId: team,
        userId: opened.builder.userId,
      });

      await expect(whenCleared(follower)).resolves.toStrictEqual(
        refusedAndLetGo
      );
    });

    it("drops the rows a team rule showed the App's owner, idle, once they leave the team, or it is deleted", async () => {
      const opened = await openedApp(withTeamDesk());
      const admin = await personApi("admin");
      const [left, deleted] = [
        await newTeam(admin, [opened.builder]),
        await newTeam(admin, [opened.builder]),
      ];
      const { pages } = await ownersPages(opened);
      const { lease } = await pages.open(opened.app);
      const { client } = clientFor({ ...opened, lease }, pages);
      const add = referenceTo<
        { title: string; team: string },
        unknown,
        "mutation"
      >(opened.release, "desk.add");
      await client.mutation(add, { title: "Left", team: left });
      await client.mutation(add, { title: "Deleted", team: deleted });
      const both = await followedDesk(opened, pages, lease, [
        "Left",
        "Deleted",
      ]);
      using _clock = heldClock();

      await callAuth("/organization/remove-team-member", admin.session, {
        teamId: left,
        userId: opened.builder.userId,
      });
      const afterLeaving = await whenCleared(both);
      const one = await followedDesk(opened, pages, lease, ["Deleted"]);
      const removed = await callAuth(
        "/organization/remove-team",
        admin.session,
        {
          teamId: deleted,
        }
      );
      expect(removed.status).toBe(200);

      expect({
        afterLeaving,
        afterDeletion: await whenCleared(one),
      }).toStrictEqual({
        afterLeaving: { last: "page.access_changed", released: true },
        afterDeletion: { last: "page.access_changed", released: true },
      });
    });

    it("clears the idle page of the App's owner who leaves a team from the clock, when neither their connections nor the App's host can be told at once", async () => {
      const opened = await openedApp();
      const admin = await personApi("admin");
      const team = await newTeam(admin, [opened.builder]);
      const follower = await recalledTeam(opened, team);
      using _clock = heldClock();

      // The admin's request, on a core that reaches no person's object and no
      // App's host.
      const removed = await routed(
        "/api/auth/organization/remove-team-member",
        {
          method: "POST",
          headers: {
            origin: clientOrigin,
            cookie: admin.session,
            "content-type": "application/json",
          },
          body: JSON.stringify({ teamId: team, userId: opened.builder.userId }),
        },
        {
          ...env,
          APPS: unreachableRevocations(env.APPS),
          WORKSPACES: untoldPeople(env.WORKSPACES),
        }
      );
      await removed.body?.cancel();
      const kept = await env.DB.prepare(
        "select count(*) as n from access_revocations where app_id = ?"
      )
        .bind(opened.app)
        .first<number>("n");
      const before = follower.state.released;
      await revocationsClock({});

      expect({ status: removed.status, kept, before }).toStrictEqual({
        status: 200,
        kept: 1,
        before: false,
      });
      await expect(whenCleared(follower)).resolves.toStrictEqual(
        refusedAndLetGo
      );
    });

    it("clears the idle page of someone the App is shared with once a shared connection it read is narrowed, or what the Brain kept of one is erased", async () => {
      const opened = await openedApp();
      const admin = await personApi("admin");
      const mail = await grantedConnection(opened, "everyone");
      const narrowed = await memberFollows(opened);

      {
        using _clock = heldClock();
        await chooseAudience(admin.api, mail, { kind: "nobody" });
        await expect(whenCleared(narrowed)).resolves.toStrictEqual(
          refusedAndLetGo
        );
      }

      await chooseAudience(admin.api, mail, { kind: "everyone" });
      const erased = await memberFollows(opened);
      using _clock = heldClock();
      await admin.api.connections.eraseBrainReads(mail);
      await expect(whenCleared(erased)).resolves.toStrictEqual(refusedAndLetGo);
    });

    it("clears the idle page of someone the App is shared with once a shared connection it read is disconnected", async () => {
      const opened = await openedApp();
      const admin = await personApi("admin");
      const mail = await grantedConnection(opened, "everyone");
      const follower = await memberFollows(opened);
      using _clock = heldClock();

      await admin.api.connections.disconnect(mail);

      await expect(whenCleared(follower)).resolves.toStrictEqual(
        refusedAndLetGo
      );
    });

    it("tells no App's host of an audience change another admin's change beat to the database, and changes nothing", async () => {
      const opened = await openedApp();
      const admin = await personApi("admin");
      const mail = await grantedConnection(opened, "everyone");
      const team = await newTeam(admin, []);
      const told = { count: 0 };
      // Another admin's change lands between this one's read and its write.
      const { core } = await openRpc(admin.session, {
        coreEnv: {
          ...env,
          DB: beatenTo(
            /^(?:update|delete from|insert into) "connection_brain_audiences"/u,
            env.DB.prepare(
              "update connection_brain_audiences set team_id = ? where connection_id = ?"
            ).bind(team, mail)
          ),
          APPS: countedRevocations(env.APPS, told),
        },
      });

      const answered = await outcome(
        core
          .authenticate()
          .connections.setAudience(
            mail,
            { kind: "nobody" },
            { kind: "everyone" },
            { kind: "nobody" }
          )
      );
      const now = await env.DB.prepare(
        "select team_id as teamId from connection_brain_audiences where connection_id = ?"
      )
        .bind(mail)
        .first<string | null>("teamId");

      expect({ answered, now, told: told.count }).toStrictEqual({
        answered: "connection.audience_changed",
        now: team,
        told: 0,
      });
    });

    it("clears the idle pages of those the App is shared with who can't read a source it is granted: someone outside the source's team, and a guest", async () => {
      const opened = await openedApp();
      const admin = await personApi("admin");
      const team = await newTeam(admin, []);
      const [outside, guest] = [
        await memberFollows(opened),
        await guestFollows(opened),
      ];
      using _clock = heldClock();

      await grantedConnection(opened, { team });

      await expect(
        Promise.all([whenCleared(outside), whenCleared(guest)])
      ).resolves.toStrictEqual([refusedAndLetGo, refusedAndLetGo]);
    });
  }
);
