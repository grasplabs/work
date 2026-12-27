import type { DraftTold } from "@grasp-os/shared/drafts";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { guestRole } from "@grasp-os/shared/roles";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { DraftFollowers } from "../src/apps/drafts/followers.ts";
import { appPreview, workspace } from "../src/platform/durable-objects.ts";
import { personalWorkspaceId } from "../src/platform/personal-workspace.ts";
import { sessionEndedCloseCode, sessionExpiredCloseCode } from "../src/rpc.ts";
import { sessionRecheckMs } from "../src/rpc/session-check.ts";
import { reopenJitter } from "../src/rpc/upstream.ts";
import { newTeam } from "./admin-teams.ts";
import { heldClock } from "./held-clock.ts";
import { mockIdp } from "./idp.ts";
import { notesApp } from "./preview-drafts.ts";
import {
  callAuth,
  countingSessionReads,
  keepStaffOut,
  openRpc,
  outcome,
  signedIn,
  signedInApi,
  signedInWithRole,
  staffPerson,
  untilConnected,
  whoami,
} from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// What an open connection does as an admin changes who someone is: it
// hears it from the person's object (rpc/person-connections.ts), told by the
// change (rpc/identity-changes.ts), and reads its session at once. Each test
// holds the clock still, so nothing here is found by a reading running out
// (rpc/session-check.ts `sessionRecheckMs`): a removed person's idle tab
// closes, and a changed role or team answers from the next call. Starts
// from the ways it can fail: a removal, a role or team taken away, a guest
// removed, each reaching a tab that is open and idle, or one still
// following an App's draft for its preview's builds.

const idp = mockIdp();

const hour = 60 * 60 * 1000;

/** A build of an App's preview, as its object tells the pages that follow its draft. */
const built = (revision: number) => ({
  refresh: {
    revision,
    entry: "entry",
    modules: {},
    css: "",
    kit: [],
    kitOpened: 0,
    packages: {},
    pages: ["/"],
  },
});

/**
 * A page of `person`'s that follows App `app`'s draft as one that hosts
 * its preview's frame does, once it heard a build with its modules'
 * token: `nextBuild` has the App's preview build again, and answers the
 * revisions the page heard of it and whether its follow ended.
 */
const followingBuilds = async (
  person: Awaited<ReturnType<typeof signedInApi>>,
  app: AppId
): Promise<{
  nextBuild: () => Promise<{ heard: number[]; ended: boolean }>;
}> => {
  const page: { heard: DraftTold[]; ended: boolean } = {
    heard: [],
    ended: false,
  };
  const preview = appPreview(env, app);
  const tell = async (revision: number): Promise<void> => {
    await runInDurableObject(preview, (_instance, state) => {
      new DraftFollowers(state).tell(revision, built(revision));
    });
  };
  await person.api.drafts.watch(
    { kind: "app", id: app },
    Object.assign(
      (told: DraftTold) => {
        page.heard.push(told);
      },
      {
        [Symbol.dispose]: () => {
          page.ended = true;
        },
      }
    ),
    { builds: true }
  );
  await tell(90);
  await vi.waitFor(() => {
    expect(page.heard.at(-1)?.preview).toHaveProperty("refresh");
  });
  return {
    nextBuild: async () => {
      const before = page.heard.length;
      await tell(91);
      await vi.waitFor(() => {
        expect(page.ended || page.heard.length > before).toBeTruthy();
      });
      return {
        heard: page.heard.slice(before).map(({ revision }) => revision),
        ended: page.ended,
      };
    },
  };
};

describe("an open connection, as an admin changes who its person is", () => {
  it("closes at once when they are removed from the organization, idle as it is", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await member.api.whoami();
    await untilConnected(member.userId, 1);
    using _clock = heldClock();

    await admin.api.members.remove(member.userId);

    await expect(member.closed).resolves.toBe(sessionEndedCloseCode);
    await expect(outcome(whoami(member.session))).resolves.toBe(
      "auth.unauthenticated"
    );
  });

  it("closes at once when an admin ends their sessions", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await member.api.whoami();
    await untilConnected(member.userId, 1);
    using _clock = heldClock();

    await admin.api.members.revokeSessions(member.userId);

    await expect(member.closed).resolves.toBe(sessionEndedCloseCode);
  });

  it("answers as the new role from its next call, staying open", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "builder");
    await expect(member.api.whoami()).resolves.toMatchObject({
      role: "builder",
    });
    await untilConnected(member.userId, 1);
    using _clock = heldClock();

    await admin.api.members.setRole(member.userId, "user");

    await vi.waitFor(async () => {
      await expect(member.api.whoami()).resolves.toMatchObject({
        role: "user",
      });
    });
  });

  it("answers with the teams they are in now from its next call, joined or left", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    await expect(member.api.whoami()).resolves.toMatchObject({ teams: [] });
    await untilConnected(member.userId, 1);
    using _clock = heldClock();

    const team = await newTeam(admin, [member]);
    await vi.waitFor(async () => {
      await expect(member.api.whoami()).resolves.toMatchObject({
        teams: [expect.objectContaining({ id: team })],
      });
    });
    const left = await callAuth(
      "/organization/remove-team-member",
      admin.session,
      { teamId: team, userId: member.userId }
    );
    expect(left.ok).toBeTruthy();

    await vi.waitFor(async () => {
      await expect(member.api.whoami()).resolves.toMatchObject({ teams: [] });
    });
  });

  it("pushes no more of a draft's builds to a page of an App's owner lowered to a role that builds nothing, and ends its follow", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "builder");
    const app = await notesApp(owner);
    const page = await followingBuilds(owner, app);
    await untilConnected(owner.userId, 1);
    using _clock = heldClock();

    await admin.api.members.setRole(owner.userId, "user");
    await vi.waitFor(async () => {
      await expect(owner.api.whoami()).resolves.toMatchObject({
        role: "user",
      });
    });

    await expect(page.nextBuild()).resolves.toStrictEqual({
      heard: [],
      ended: true,
    });
  });

  it("pushes no more of a draft's builds to a page of someone taken out of the team that builds the App, and ends its follow", async () => {
    const admin = await signedInApi(idp, "admin");
    const owner = await signedInApi(idp, "builder");
    const member = await signedInApi(idp, "builder");
    const team = await newTeam(admin, [member]);
    const app = await notesApp(owner);
    await owner.api.apps.members.add(app, {
      type: "team",
      id: team,
      role: "builder",
    });
    const page = await followingBuilds(member, app);
    await untilConnected(member.userId, 1);
    using _clock = heldClock();

    const left = await callAuth(
      "/organization/remove-team-member",
      admin.session,
      { teamId: team, userId: member.userId }
    );
    expect(left.ok).toBeTruthy();
    await vi.waitFor(async () => {
      await expect(member.api.whoami()).resolves.toMatchObject({ teams: [] });
    });

    await expect(page.nextBuild()).resolves.toStrictEqual({
      heard: [],
      ended: true,
    });
  });

  it("closes a guest's at once when they are removed", async () => {
    const admin = await signedInApi(idp, "admin");
    const guest = await signedInWithRole(idp, "user");
    await env.DB.prepare("UPDATE members SET role = ? WHERE user_id = ?")
      .bind(guestRole, guest.userId)
      .run();
    const connection = await openRpc(guest.session);
    using session = connection.core.authenticate();
    await expect(session.whoami()).resolves.toMatchObject({ guest: true });
    await untilConnected(guest.userId, 1);
    using _clock = heldClock();

    await admin.api.members.remove(guest.userId);

    await expect(connection.closed).resolves.toBe(sessionEndedCloseCode);
  });

  it("tells nobody else's connection, whoever is removed: theirs reads nothing", async () => {
    const admin = await signedInApi(idp, "admin");
    const leaving = await signedInApi(idp, "user");
    const staying = await signedInApi(idp, "user");
    const reads = { sessions: 0 };
    const connection = await openRpc(staying.session, {
      coreEnv: { ...env, DB: countingSessionReads(env.DB, reads) },
    });
    await untilConnected(staying.userId, 2);
    using _clock = heldClock();
    const before = reads.sessions;

    await admin.api.members.remove(leaving.userId);
    await expect(leaving.closed).resolves.toBe(sessionEndedCloseCode);
    // Their own person's object was told: had theirs been, it would have
    // read by now.
    await workspace(env, personalWorkspaceId(leaving.userId)).identityChanged();

    expect({
      read: reads.sessions - before,
      open: await Promise.race([
        connection.closed.then(() => false),
        scheduler.wait(100).then(() => true),
      ]),
    }).toStrictEqual({ read: 0, open: true });
  });

  it("answers with their teams now from its next call when a team they were in is deleted", async () => {
    const admin = await signedInApi(idp, "admin");
    const member = await signedInApi(idp, "user");
    const team = await newTeam(admin, [member]);
    await expect(member.api.whoami()).resolves.toMatchObject({
      teams: [expect.objectContaining({ id: team })],
    });
    await untilConnected(member.userId, 1);
    using _clock = heldClock();

    const removed = await callAuth("/organization/remove-team", admin.session, {
      teamId: team,
    });
    expect(removed.ok).toBeTruthy();

    await vi.waitFor(async () => {
      await expect(member.api.whoami()).resolves.toMatchObject({ teams: [] });
    });
  });

  it("closes Grasp staff's at once when the company's admin turns their access off", async () => {
    const admin = await signedInApi(idp, "admin");
    const staffSession = await signedIn(idp, "grasp-staff", staffPerson());
    const staff = await openRpc(staffSession);
    const { userId } = await staff.core.authenticate().whoami();
    await untilConnected(userId, 1);
    using _clock = heldClock();

    await keepStaffOut(admin.api);

    await expect(staff.closed).resolves.toBe(sessionEndedCloseCode);
  });

  it("closes Grasp staff's as their working day's session ends, with nothing told", async () => {
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      shouldAdvanceTime: true,
    });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const staffSession = await signedIn(idp, "grasp-staff", staffPerson());
    const staff = await openRpc(staffSession);
    await staff.core.authenticate().whoami();

    await vi.advanceTimersByTimeAsync(8 * hour);

    // As run out, not ended: the page keeps what they typed for them.
    await expect(staff.closed).resolves.toBe(sessionExpiredCloseCode);
  });

  it("answers as a lowered role, and with a team left, once its reading is a few seconds old, the telling lost", async () => {
    const member = await signedInApi(idp, "builder");
    const team = await newTeam(await signedInApi(idp, "admin"), [member]);
    await untilConnected(member.userId, 1);
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await member.api.whoami();
    // Changed with nothing told, as tellings lost on their way.
    await env.DB.batch([
      env.DB.prepare("UPDATE members SET role = 'user' WHERE user_id = ?").bind(
        member.userId
      ),
      env.DB.prepare(
        "DELETE FROM team_members WHERE user_id = ? AND team_id = ?"
      ).bind(member.userId, team),
    ]);
    const within = await member.api.whoami();

    vi.setSystemTime(Date.now() + sessionRecheckMs);

    expect({
      within: { role: within.role, teams: within.teams.length },
      after: await member.api.whoami(),
    }).toMatchObject({
      within: { role: "builder", teams: 1 },
      after: { role: "user", teams: [] },
    });
  });

  it("keeps the connection open when its socket to the person's object can't open at first, and opens it once it can", async () => {
    const person = await signedInWithRole(idp, "user");
    const object = workspace(env, personalWorkspaceId(person.userId));
    const failing = { now: true };
    const { draw } = reopenJitter;
    reopenJitter.draw = () => 0;
    onTestFinished(() => {
      reopenJitter.draw = draw;
    });
    // The object refuses the socket at first, as one mid-deploy might.
    await runInDurableObject(object, (instance) => {
      // SAFETY: an object's prototype holds its methods.
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
      const methods = Object.getPrototypeOf(instance) as {
        fetch: (request: Request) => Response;
      };
      const original = methods.fetch;
      methods.fetch = function fetch(this: unknown, request: Request) {
        if (failing.now) {
          throw new Error("Overloaded for now.");
        }
        return Reflect.apply(original, this, [request]);
      };
      onTestFinished(() => {
        methods.fetch = original;
      });
    });
    const connection = await openRpc(person.session);
    using session = connection.core.authenticate();
    await expect(session.whoami()).resolves.toMatchObject({
      userId: person.userId,
    });

    failing.now = false;

    await untilConnected(person.userId, 1);
  });

  it("pushes nothing more of a followed draft or chat once the session ended with the telling lost and its reading aged", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chat = await startedChat(builder, "Followed");
    await untilConnected(builder.userId, 1);
    const drafts: number[] = [];
    const chats: unknown[] = [];
    await builder.api.drafts.watch({ kind: "app", id: app }, ({ revision }) => {
      drafts.push(revision);
    });
    await builder.api.chats.watch(chat.id, null, (update) => {
      chats.push(update);
    });
    /** Tells the draft's followers it is at `revision`, as a change landing does. */
    const tellDraft = async (revision: number): Promise<void> => {
      await runInDurableObject(
        appPreview(env, appIdSchema.parse(app)),
        (_instance, state) => {
          new DraftFollowers(state).tell(revision);
        }
      );
    };
    await tellDraft(98);
    await vi.waitFor(() => {
      expect(drafts).toContain(98);
      expect(chats.length).toBeGreaterThan(0);
    });
    vi.useFakeTimers({ toFake: ["Date"], shouldAdvanceTime: true });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const seen = { drafts: drafts.length, chats: chats.length };
    // Ended with nothing told, as a telling lost on its way.
    await env.DB.prepare("DELETE FROM sessions WHERE user_id = ?")
      .bind(builder.userId)
      .run();
    vi.setSystemTime(Date.now() + sessionRecheckMs);

    // The draft is written and the chat's agent starts working: both
    // would be pushed.
    await tellDraft(99);
    await runInDurableObject(
      workspace(env, personalWorkspaceId(builder.userId)),
      (instance) => {
        instance.chatChanged(
          {
            workspaceId: personalWorkspaceId(builder.userId),
            chatId: chatIdSchema.parse(chat.id),
          },
          null,
          [],
          { running: true }
        );
      }
    );
    // The first push reads the session and finds it gone; nothing can
    // reach the page once its connection closed.
    await expect(builder.closed).resolves.toBe(sessionEndedCloseCode);

    expect({ drafts: drafts.length, chats: chats.length }).toStrictEqual(seen);
  });
});
