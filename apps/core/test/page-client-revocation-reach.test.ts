import type { AppVersionPush } from "@grasp-os/shared/pages";
import { guestRole } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vite-plus/test";

import { drainAuditOutboxes } from "../src/audit-drains.ts";
import { personOf } from "../src/connection-person.ts";
import { newTeam } from "./admin-teams.ts";
import { testApp, withFiles, withoutDefinition } from "./app-definitions.ts";
import type { TestApp } from "./app-definitions.ts";
import { grantReviewed, outlook, requestGranted } from "./apps.ts";
import { chooseAudience } from "./brain-audiences.ts";
import { connectMicrosoft, signInShared } from "./brain-sync-world.ts";
import { heldClock } from "./held-clock.ts";
import { appConnection } from "./mail-connection.ts";
import { notesFiles, notesSpec, referenceTo } from "./notes-client-app.ts";
import { eventsWaiting } from "./outside-fed.ts";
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
import type { Opened } from "./page-client.ts";
import {
  enteredFrame,
  frameCall,
  frameWatch,
  markedBuild,
} from "./page-frames.ts";
import {
  countedRevocations,
  flakyDb,
  followedList,
  refusedAndLetGo,
  revocationsClock,
  unreachableRevocations,
  untoldPeople,
  whenCleared,
} from "./page-revocation.ts";
import { clientOrigin } from "./sign-in-config.ts";
import { callAuth, openRpc, outcome, routed, unique } from "./sign-in.ts";
import { storedGrant, storedTrigger } from "./stored-grants.ts";
import { connectionOwnerOutage } from "./test-env.ts";
import { ended, published, started as runStarted } from "./workflow-calls.ts";

// Revocation (spec 11.4) of what reaches an App otherwise than by whom it
// is shared with, each with the page idle (no write after the change) and
// the clock held (held-clock.ts), so what clears it is the change's
// revocation, never a session reading running out: a team its owner or an
// admin leaves (what a Brain grant recalled of the team, rows a table's
// team rule shows), the one way a team left revokes (access-revocations.ts
// `teamLeftRevocations`), kept for the clock when nothing can be told at
// once; a shared connection narrowed or erased, a personal or shared
// connection disconnected or needing sign-in, a lost race that narrows
// nothing; and a grant of a source those it is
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
      "server/desk.ts": `import { v } from "@grasp-os/sdk/app";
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
 * The desk followed by the App's owner's frame, on a socket opened now,
 * which reads their teams as they are, once it shows `titles`.
 */
const followedDesk = async (opened: Opened, titles: string[]) => {
  const follower = pageFollower();
  await frameWatch(
    opened.frame,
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
  return await followedList(opened, opened.frame);
};

/** A shared connection only team `team` may use. */
const teamsConnection = async (team: string): Promise<string> => {
  const { id } = await appConnection([], ["mail.send"], {
    audience: "nobody",
  });
  const admin = await personApi("admin");
  await chooseAudience(admin.api, id, { kind: "team", teamId: team });
  return id;
};

/** A shared connection `audience` may use, granted to the opened App. */
const grantedConnection = async (
  opened: Opened,
  audience: "everyone" | { team: string }
): Promise<string> => {
  let id: string;
  if (audience === "everyone") {
    ({ id } = await appConnection([], ["mail.send"], {
      audience: "everyone",
    }));
  } else {
    id = await teamsConnection(audience.team);
  }
  await requestGranted(idp, opened.builder, {
    ...outlook(opened.app, `MAIL_${unique().toUpperCase()}`),
    object: { type: "connection", connectionId: id },
  });
  return id;
};

/** `subject`'s grant of `actions` on workflow `workflow`, active. */
const linked = async (
  subject: { type: "app" | "workflow" | "trigger"; id: string },
  workflow: string,
  actions: string[]
) =>
  await storedGrant(
    subject,
    { type: "workflow", id: workflow },
    actions,
    `RUNS_${unique().toUpperCase().replaceAll("-", "_")}`
  );

/** An action that recalls the Brain, declaring no permission to. */
const askCode = `import { v } from "@grasp-os/sdk/app";
import { action } from "@server/_generated/server";

export const ask = action({
  args: {},
  returns: v.number(),
  handler: async (ctx) => {
    const pack = await ctx.brain.recall({ question: "What does the company do?", budget: { tokens: 500 } });
    return pack.items.length;
  },
});
`;

/** A workflow's recall of the Brain by the Brain's own alias. */
const recallStep = {
  id: "recalled",
  type: "call",
  brain: "brain",
  action: "recall",
  args: {
    question: "What does the company do?",
    budget: { tokens: 500 },
  },
};

/** A workflow's ID, of no workflow: what a grant names is all the walk reads. */
const workflowId = (): string => `workflow_${unique().replaceAll("-", "")}`;

/** The notes list followed by someone new the opened App is shared with. */
const memberFollows = async (opened: Opened) => {
  const { frame } = await memberOf(opened);
  return await followedList(opened, frame);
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
  return await followedList(
    opened,
    await enteredFrame(await guest.api.pages.open(opened.app))
  );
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

/**
 * The App hosts' namespace as a connection sees it that runs `meanwhile`
 * as it tells a host of a revocation, before telling it.
 */
const duringTelling = (
  namespace: Env["APPS"],
  meanwhile: () => Promise<void>
): Env["APPS"] =>
  new Proxy(namespace, {
    get: (target, property): unknown => {
      if (property === "getByName") {
        return (name: string) =>
          new Proxy(target.getByName(name), {
            get: (stub, method): unknown => {
              const value: unknown = Reflect.get(stub, method);
              if (typeof value !== "function") {
                return value;
              }
              // Called through, never bound (page-revocation.ts).
              return async (...args: unknown[]): Promise<unknown> => {
                if (method === "accessRevoked") {
                  await meanwhile();
                }
                return await Reflect.apply(value, stub, args);
              };
            },
          });
      }
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const bound: unknown = value.bind(target);
      return bound;
    },
  });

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
      const { client } = clientFor(opened.frame);
      const add = referenceTo<
        { title: string; team: string },
        unknown,
        "mutation"
      >(opened.release, "desk.add");
      await client.mutation(add, { title: "Left", team: left });
      await client.mutation(add, { title: "Deleted", team: deleted });
      const both = await followedDesk(opened, ["Left", "Deleted"]);
      using _clock = heldClock();

      await callAuth("/organization/remove-team-member", admin.session, {
        teamId: left,
        userId: opened.builder.userId,
      });
      const afterLeaving = await whenCleared(both);
      const one = await followedDesk(opened, ["Deleted"]);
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

    it("refuses an open page and its next delivery when Connect cannot verify a new source", async () => {
      const opened = await openedApp();
      const { core } = await openRpc(opened.cookie, {
        coreEnv: connectionOwnerOutage(),
      });
      const { pages } = core.authenticate();
      const pushes: AppVersionPush[] = [];
      await pages.watchVersion(opened.app, (push) => {
        pushes.push(push);
      });
      // The socket has opened and rechecked the initial version.
      await eventually(() => {
        expect(pushes.at(-1)).toMatchObject({ type: "current", recheck: true });
      });
      using _clock = heldClock();
      await grantedConnection(opened, "everyone");
      await expect(
        outcome(pages.delivery(opened.app, markedBuild(opened.frame)))
      ).resolves.toBe("app.unreadable");
      await eventually(() => {
        expect(pushes.at(-1)).toMatchObject({
          type: "refused",
          error: { code: "app.unreadable" },
        });
      });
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

    it("clears the owner's idle page on a personal disconnect, even before Connect's outbox drains", async () => {
      const opened = await openedApp();
      const { id } = await appConnection([], ["mail.send"], {
        owner: opened.userId,
      });
      await requestGranted(idp, opened.builder, {
        ...outlook(opened.app),
        object: { type: "connection", connectionId: id },
      });
      const follower = await followedList(opened, opened.frame);
      using _clock = heldClock();

      await opened.builder.api.connections.disconnect(id);
      await expect(whenCleared(follower)).resolves.toStrictEqual(
        refusedAndLetGo
      );
    });

    it("clears shared reads when Connect requires sign-in again and personal reads only once disconnected", async () => {
      const own = await openedApp();
      const shared = await openedApp();
      const { connectionId } = await connectMicrosoft(own.builder);
      const { id } = await signInShared(shared.admin, `shared-${unique()}`);
      await chooseAudience(shared.admin.api, id, { kind: "everyone" });
      await requestGranted(idp, own.builder, {
        ...outlook(own.app),
        object: { type: "connection", connectionId },
      });
      await requestGranted(idp, shared.builder, {
        ...outlook(shared.app),
        object: { type: "connection", connectionId: id },
      });
      await drainAuditOutboxes(env);
      const personal = await followedList(own, own.frame);
      const member = await memberFollows(shared);
      using _clock = heldClock();

      await env.CONNECT.requireClassRights({ classes: ["read-others"] });
      await expect(
        env.CONNECT.connectionOwners([connectionId])
      ).resolves.toMatchObject([{ status: "needs_reauth" }]);
      // A drain that can't keep the recheck leaves it for the next one.
      const unavailable = flakyDb(/insert into "access_revocations"/u);
      unavailable.fail();
      await drainAuditOutboxes(unavailable.env);
      expect(member.state.released).toBeFalsy();
      await drainAuditOutboxes(env);
      await expect(whenCleared(member)).resolves.toStrictEqual(refusedAndLetGo);
      expect(personal.state.released).toBeFalsy();

      // Disconnect directly in Connect, without core's immediate recheck.
      await env.CONNECT.disconnect({
        person: await personOf(env, await own.builder.api.whoami()),
        connectionId,
      });
      await drainAuditOutboxes(env);
      await expect(whenCleared(personal)).resolves.toStrictEqual(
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

    it("keeps another admin's audience change made while its own narrowing is told, and answers its own as done", async () => {
      const opened = await openedApp();
      const admin = await personApi("admin");
      const mail = await grantedConnection(opened, "everyone");
      const team = await newTeam(admin, []);
      // Another admin opens it to a team while this change's revocation is
      // told, once.
      let raced = false;
      const { core } = await openRpc(admin.session, {
        coreEnv: {
          ...env,
          APPS: duringTelling(env.APPS, async () => {
            if (!raced) {
              raced = true;
              await env.DB.prepare(
                "insert into connection_brain_audiences (connection_id, team_id, changed_by, changed_at) values (?, ?, 'another-admin', ?)"
              )
                .bind(mail, team, Date.now())
                .run();
            }
          }),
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

      expect({ raced, answered, now }).toStrictEqual({
        raced: true,
        answered: "ok",
        now: team,
      });
    });

    it("clears the idle pages of those an App is shared with once a grant reaches it through workflows, whatever their link: read, a link revoked since, another App starting the same workflow, or a trigger", async () => {
      const team = await newTeam(await personApi("admin"), []);
      const admin = await personApi("admin");
      /** Grants `subject` the team's connection, as an admin grants a request. */
      const granted = async (subject: {
        type: "app" | "workflow" | "trigger";
        id: string;
      }) => {
        const id = await storedGrant(
          subject,
          { type: "connection", id: await teamsConnection(team) },
          ["mail.list"],
          `MAIL_${unique().toUpperCase().replaceAll("-", "_")}`,
          "requested"
        );
        await grantReviewed(admin.api, id);
      };
      const [readsIt, linkedOnce, startsIt, triggered] = [
        await openedApp(),
        await openedApp(),
        await openedApp(),
        await openedApp(),
      ];
      // The App follows a workflow's runs, the workflow is granted.
      const read = workflowId();
      await linked({ type: "app", id: readsIt.app }, read, ["read"]);
      // The App once started a workflow, its link revoked since.
      const once = workflowId();
      const revoked = await linked({ type: "app", id: linkedOnce.app }, once, [
        "start",
      ]);
      await env.DB.prepare(
        "update permissions set status = 'revoked', revoked_at = ? where id = ?"
      )
        .bind(Date.now(), revoked)
        .run();
      // Another App starts the workflow this one starts, and is granted.
      const shared = workflowId();
      const other = await openedApp();
      await linked({ type: "app", id: startsIt.app }, shared, ["start"]);
      await linked({ type: "app", id: other.app }, shared, ["start"]);
      // A trigger starts the workflow whose runs the App follows.
      const started = workflowId();
      const trigger = await storedTrigger("connector");
      await linked({ type: "trigger", id: trigger }, started, ["start"]);
      await linked({ type: "app", id: triggered.app }, started, ["read"]);
      const pages = [
        await memberFollows(readsIt),
        await memberFollows(linkedOnce),
        await memberFollows(startsIt),
        await memberFollows(triggered),
      ];
      using _clock = heldClock();

      await granted({ type: "workflow", id: read });
      await granted({ type: "workflow", id: once });
      await granted({ type: "app", id: other.app });
      await granted({ type: "trigger", id: trigger });

      await expect(Promise.all(pages.map(whenCleared))).resolves.toStrictEqual(
        pages.map(() => refusedAndLetGo)
      );
    });

    it("clears the idle page of a guest once the App or a workflow whose runs it follows first reads the Brain by default, or the workflow is approved events from outside", async () => {
      const admin = await personApi("admin");
      const adminIdentity = await admin.api.whoami();
      const [reads, followsReading, followsFed] = [
        await openedApp(withFiles(notesFiles, { "server/brain.ts": askCode })),
        await openedApp(),
        await openedApp(),
      ];
      // Declaring no permission, it recalls the Brain by the Brain's alias.
      const { workflow: reading } = await published(adminIdentity, {
        steps: [recallStep],
      });
      await linked({ type: "app", id: followsReading.app }, reading.id, [
        "read",
      ]);
      const { workflow: fed, approval } = await eventsWaiting(
        adminIdentity,
        "source"
      );
      await linked({ type: "app", id: followsFed.app }, fed, ["read"]);
      const pages = [
        await guestFollows(reads),
        await guestFollows(followsReading),
        await guestFollows(followsFed),
      ];
      using _clock = heldClock();

      // Its builder's page asks: the App's first read of the Brain.
      await frameCall(
        reads.frame,
        requestOf(referenceTo(reads.release, "brain.ask"), {}, "action")
      );
      await ended(
        adminIdentity,
        reading.id,
        await runStarted(adminIdentity, reading.id)
      );
      await admin.api.bindingApprovals.approve(
        { type: "workflow", id: fed },
        approval
      );

      await expect(Promise.all(pages.map(whenCleared))).resolves.toStrictEqual(
        pages.map(() => refusedAndLetGo)
      );
    });
  }
);
