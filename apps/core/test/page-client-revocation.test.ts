import { GraspClient } from "@grasp-os/runtime/host";
import type { AppVersionPush } from "@grasp-os/shared/pages";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { appObject } from "../src/platform/durable-objects.ts";
import { reopenJitter } from "../src/rpc/upstream.ts";
import { newTeam } from "./admin-teams.ts";
import { requestGranted } from "./apps.ts";
import { apiOf, referenceTo } from "./notes-client-app.ts";
import {
  mockSessionIdp,
  personApi,
  openedApp,
  pageTransport,
  clientFor,
  reading,
  eventually,
  shown,
  requestOf,
  pageFollower,
  titlesOf,
  memberOf,
  withSecrets,
} from "./page-client.ts";
import { enteredFrame, frameApi } from "./page-frames.ts";
import {
  afterACommit,
  deliveryWait,
  followDelayMs,
  followedList,
  refusedAndLetGo,
  slowToFollow,
  whenLetGo,
  whenSignedOut,
} from "./page-revocation.ts";
import { callAuth, openRpc, outcome, unique } from "./sign-in.ts";

// Revocation (spec 11.4): when a write takes a person's role in an App
// away, their open pages are cleared without waiting for anything to
// commit to what they read, on every tab, and nothing more reaches them;
// anyone whose access holds keeps their page, whatever the event says.
// Here: what clears a page at once. The clock's part, failures to try
// again and a person who becomes only a user are in
// page-client-revocation-later.test.ts; a revocation for every App in
// page-client-revocation-every-app.test.ts; a team left that reached the
// App otherwise than by its sharing, a shared connection taken away and a
// grant in page-client-revocation-reach.test.ts.

const idp = mockSessionIdp();

describe("live queries when access is revoked", { timeout: 180_000 }, () => {
  it("clears a page as soon as the person is unshared, with no commit after, and sends nothing more", async () => {
    const opened = await openedApp();
    const { them, frame } = await memberOf(opened);
    const follower = await followedList(opened, frame);

    await opened.builder.api.apps.members.remove(opened.app, them);

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
    await expect(afterACommit(opened, follower)).resolves.toStrictEqual([]);
  });

  it("clears a page as soon as the person is unshared after the App's host slept, its socket kept", async () => {
    const opened = await openedApp();
    const { them, frame } = await memberOf(opened);
    const follower = await followedList(opened, frame);

    // Hibernated, as an idle host is: its memory gone, the sockets kept.
    await evictDurableObject(appObject(env, opened.app));
    await opened.builder.api.apps.members.remove(opened.app, them);

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("clears the page of someone who leaves the team the App is shared with", async () => {
    const opened = await openedApp();
    const admin = await personApi("admin");
    const member = await personApi("user");
    const team = await newTeam(admin, [member]);
    await admin.api.apps.members.add(opened.app, {
      type: "team",
      id: team,
      role: "user",
    });
    const memberFrame = await enteredFrame(
      await member.api.pages.open(opened.app)
    );
    const follower = await followedList(opened, memberFrame);

    await callAuth("/organization/remove-team-member", admin.session, {
      teamId: team,
      userId: member.userId,
    });

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("clears the page of someone whose team, the App's way to them, is deleted", async () => {
    const opened = await openedApp();
    const admin = await personApi("admin");
    const member = await personApi("user");
    const team = await newTeam(admin, [member]);
    await admin.api.apps.members.add(opened.app, {
      type: "team",
      id: team,
      role: "user",
    });
    const memberFrame = await enteredFrame(
      await member.api.pages.open(opened.app)
    );
    const follower = await followedList(opened, memberFrame);
    // The organization keeps a team: this one is never its last.
    await newTeam(admin, []);

    const removed = await callAuth("/organization/remove-team", admin.session, {
      teamId: team,
    });
    expect(removed.status).toBe(200);

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("clears the page of someone the App was shared with directly, once leaving a team leaves them unable to read what it read", async () => {
    const opened = await openedApp();
    const admin = await personApi("admin");
    const member = await personApi("user");
    const team = await newTeam(admin, [member, opened.builder]);
    // What the App recalls of the team's Brain only its people may read.
    await requestGranted(idp, opened.builder, {
      subject: { type: "app", appId: opened.app },
      object: { type: "platform", teams: [team] },
      actions: ["brain"],
      binding: `BRAIN_${unique().toUpperCase().replaceAll("-", "_")}`,
    });
    // Connections opened since they joined the team: each reads them in it.
    const [asBuilder, asMember] = await Promise.all([
      openRpc(opened.builder.session),
      openRpc(member.session),
    ]);
    // Shared with them as a person, never with the team.
    await asBuilder.core.authenticate().apps.members.add(opened.app, {
      type: "person",
      id: member.userId,
      role: "user",
    });
    const memberFrame = await enteredFrame(
      await asMember.core.authenticate().pages.open(opened.app)
    );
    const follower = await followedList(opened, memberFrame);

    await callAuth("/organization/remove-team-member", admin.session, {
      teamId: team,
      userId: member.userId,
    });

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("clears an admin's page once they are demoted out of the App, on a session read just before", async () => {
    const opened = await openedApp();
    const admin = await personApi("admin");
    const demoted = await personApi("admin");
    const demotedFrame = await enteredFrame(
      await demoted.api.pages.open(opened.app)
    );
    const follower = await followedList(opened, demotedFrame);

    await admin.api.members.setRole(demoted.userId, "user");

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("keeps the pages of everyone whose access holds, when others of the App lose theirs", async () => {
    const opened = await openedApp();
    const admin = await personApi("admin");
    const leaving = await personApi("user");
    const team = await newTeam(admin, [leaving]);
    const unshared = { type: "team", id: team } as const;
    await admin.api.apps.members.add(opened.app, { ...unshared, role: "user" });
    const leavingFrame = await enteredFrame(
      await leaving.api.pages.open(opened.app)
    );
    const theirs = await followedList(opened, leavingFrame);
    const staying = await memberOf(opened);
    const kept = await followedList(opened, staying.frame);

    // Everyone the App's host knows of looks again.
    await admin.api.apps.members.remove(opened.app, unshared);
    await expect(whenLetGo(theirs)).resolves.toStrictEqual(refusedAndLetGo);
    await staying.client.mutation(apiOf(opened.release).create, {
      title: "Still mine",
    });

    await eventually(() => {
      expect(titlesOf(kept.received.at(-1))).toStrictEqual(["Still mine"]);
    });
    expect({
      released: kept.state.released,
      refused: kept.received.some(({ result }) => !result.ok),
    }).toStrictEqual({ released: false, refused: false });
  });

  it("changes nothing for someone whose access holds, whoever says it was revoked", async () => {
    const opened = await openedApp();
    const { frame, member, client } = await memberOf(opened);
    const follower = await followedList(opened, frame);

    await appObject(env, opened.app).accessRevoked([member.userId]);
    await appObject(env, opened.app).accessRevoked(null);
    await scheduler.wait(1500);
    await client.mutation(apiOf(opened.release).create, { title: "Mine" });

    await eventually(() => {
      expect(titlesOf(follower.received.at(-1))).toStrictEqual(["Mine"]);
    });
    expect({
      released: follower.state.released,
      refused: follower.received.some(({ result }) => !result.ok),
    }).toStrictEqual({ released: false, refused: false });
  });

  it("clears every tab of the person, each on its own connection", async () => {
    const opened = await openedApp();
    const { them, frame, member } = await memberOf(opened);
    const otherTab = await enteredFrame(
      await member.api.pages.open(opened.app)
    );
    const first = await followedList(opened, frame);
    const second = await followedList(opened, otherTab);

    await opened.builder.api.apps.members.remove(opened.app, them);

    await expect(whenLetGo(first)).resolves.toStrictEqual(refusedAndLetGo);
    await expect(whenLetGo(second)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("clears what a frame of the tab follows through its own handle", async () => {
    const opened = await openedApp();
    const { them, frame: own } = await memberOf(opened);
    const frame = await frameApi(own);
    const follower = pageFollower();
    await frame.watchQuery(
      requestOf(apiOf(opened.release).list, { pagination: {} }),
      follower.callback
    );
    await eventually(() => {
      expect(follower.received.at(-1)?.result.ok).toBeTruthy();
    });

    await opened.builder.api.apps.members.remove(opened.app, them);

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("never shows a query followed right after the revocation, on a session read before it", async () => {
    const opened = await openedApp();
    const admin = await personApi("admin");
    const demoted = await personApi("admin");
    const demotedFrame = await enteredFrame(
      await demoted.api.pages.open(opened.app)
    );
    // The frame's socket reads the session now, and follows nothing of
    // the App yet.
    const frame = await frameApi(demotedFrame);

    await admin.api.members.setRole(demoted.userId, "user");
    // The App's host is slow to take the tab on: the event went out
    // before, and the tab's reads must wait for it either way.
    const undo = await slowToFollow(opened);
    try {
      const follower = pageFollower();
      // Refused as it asks, once the role change told the tab's
      // connection to read its session again (rpc/identity-changes.ts), or
      // followed and then refused: either way, nothing of the App shows.
      const asked = await outcome(
        frame.watchQuery(
          requestOf(apiOf(opened.release).list, { pagination: {} }),
          follower.callback
        )
      );
      const letGo = async (): Promise<void> => {
        await vi.waitFor(
          () => {
            expect(follower.state.released).toBeTruthy();
          },
          { ...deliveryWait, timeout: deliveryWait.timeout + followDelayMs }
        );
      };
      if (asked !== "app.not_found") {
        await letGo();
      }

      expect(follower.received.filter(({ result }) => result.ok)).toStrictEqual(
        []
      );
    } finally {
      undo();
    }
  });

  it("follows again once the App's host restarted, so a revocation after still clears the page", async () => {
    // The pause before core opens the socket again (rpc/upstream.ts), its
    // jitter's draw fixed at none: the test waits on no draw.
    const { draw } = reopenJitter;
    reopenJitter.draw = () => 0;
    onTestFinished(() => {
      reopenJitter.draw = draw;
    });
    const opened = await openedApp();
    const admin = await personApi("admin");
    const demoted = await personApi("admin");
    const demotedFrame = await enteredFrame(
      await demoted.api.pages.open(opened.app)
    );
    const follower = await followedList(opened, demotedFrame);
    await runInDurableObject(appObject(env, opened.app), (_app, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    // Once the connection follows the new host: the event below must reach
    // it there. (Telling it, while its access holds, changes nothing.)
    await vi.waitFor(
      async () => {
        await expect(
          appObject(env, opened.app).accessRevoked([demoted.userId])
        ).resolves.toBeGreaterThan(0);
      },
      { timeout: 10_000, interval: 100 }
    );

    // A demotion tells the host and restarts nothing.
    await admin.api.members.setRole(demoted.userId, "user");

    await expect(whenLetGo(follower)).resolves.toStrictEqual(refusedAndLetGo);
  });

  it("looks at the person's access once as its socket to the App's host first opens, and at nothing else", async () => {
    const opened = await openedApp();
    const pushes: AppVersionPush[] = [];
    await opened.pages.watchVersion(opened.app, (push) => {
      pushes.push(push);
    });
    // Its first push, then the look as the socket to the host opens.
    await vi.waitFor(() => {
      expect(pushes).toHaveLength(2);
    }, deliveryWait);

    // A look told after: it comes after anything the first open set off.
    await appObject(env, opened.app).accessRevoked([opened.userId]);
    await vi.waitFor(() => {
      expect(pushes.length).toBeGreaterThanOrEqual(3);
    }, deliveryWait);

    expect(
      pushes.map((push) => (push.type === "current" ? push.recheck : null))
    ).toStrictEqual([false, true, true]);
  });

  it("clears the page of someone removed from the organization", async () => {
    const opened = await openedApp();
    const admin = await personApi("admin");
    const { frame, member } = await memberOf(opened);
    const follower = await followedList(opened, frame);

    const before = follower.received.length;
    await admin.api.members.remove(member.userId);

    await expect(whenSignedOut(follower, before)).resolves.toStrictEqual({
      last: "auth.unauthenticated",
      released: true,
      dataAfter: 0,
    });
  });

  it("clears what a query kept while it waits to follow again, once the person is only a user", async () => {
    const opened = await openedApp(withSecrets());
    const tell = referenceTo<{ text: string }, unknown, "mutation">(
      opened.release,
      "notes.tell"
    );
    const secrets = referenceTo<Record<never, never>, unknown, "query">(
      opened.release,
      "notes.secrets"
    );
    await clientFor(opened.frame).client.mutation(tell, {
      text: "Builders only",
    });
    const member = await personApi("builder");
    const them = { type: "person", id: member.userId } as const;
    await opened.builder.api.apps.members.add(opened.app, {
      ...them,
      role: "builder",
    });
    const memberFrame = await enteredFrame(
      await member.api.pages.open(opened.app)
    );
    const page = pageTransport(memberFrame);
    const isSecrets = (request: string): boolean =>
      z
        .object({ reference: z.object({ name: z.string() }) })
        .parse(JSON.parse(request)).reference.name === secrets.name;
    // The secrets are followed once, then lost after their first push, and
    // followed again only once the test is over: meanwhile the query
    // waits to follow again, showing what it kept.
    const held = Promise.withResolvers<null>();
    let secretsFollows = 0;
    const client = new GraspClient({
      call: page.call,
      watch: async (request, onSnapshot, onLost) => {
        if (!isSecrets(request)) {
          return await page.watch(request, onSnapshot, onLost);
        }
        secretsFollows += 1;
        if (secretsFollows > 1) {
          await held.promise;
          return await page.watch(request, onSnapshot, onLost);
        }
        const handle: { release: (() => void) | undefined } = {
          release: undefined,
        };
        let pushed = false;
        const followed = await page.watch(
          request,
          (push) => {
            onSnapshot(push);
            if (!pushed) {
              pushed = true;
              setTimeout(() => {
                handle.release?.();
                onLost();
              }, 100);
            }
          },
          () => {
            // Told by the test.
          }
        );
        handle.release = followed.release;
        return followed;
      },
    });
    const waiting = reading(client, secrets, {});
    const followed = reading(client, apiOf(opened.release).list, {
      pagination: {},
    });
    await eventually(() => {
      expect({
        secrets: JSON.stringify(waiting.now().value).includes("Builders only"),
        lost: secretsFollows > 1,
        list: shown(followed.now()),
      }).toStrictEqual({ secrets: true, lost: true, list: [] });
    });

    try {
      await opened.builder.api.apps.members.add(opened.app, {
        ...them,
        role: "user",
      });

      await vi.waitFor(() => {
        expect(followed.now().error?.code).toBe("page.access_changed");
      }, deliveryWait);
      expect(waiting.now().value).toBeUndefined();
    } finally {
      held.resolve(null);
    }
  });
});
