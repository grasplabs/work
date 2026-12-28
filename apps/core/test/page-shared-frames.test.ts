import type { FunctionReference, ReferenceKind } from "@grasp-os/runtime/app";
import { GraspClient } from "@grasp-os/runtime/host";
import type { ClientTransport } from "@grasp-os/runtime/host";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Role } from "@grasp-os/shared/roles";
import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vite-plus/test";
import { z } from "zod";

import { revokeRelease } from "../src/apps/versions/release-retention.ts";
import { loadRelease } from "../src/apps/versions/releases.ts";
import { withFiles } from "./app-definitions.ts";
import type { TestSource } from "./app-definitions.ts";
import { commitApp, pastAccessRecheck } from "./apps.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { apiOf, notesFiles } from "./notes-client-app.ts";
import {
  enteredFrame,
  frameCall,
  frameSocket,
  markedBuild,
} from "./page-frames.ts";
import type { AppFrame } from "./page-frames.ts";
import { person as actingPerson } from "./sealed-apps.ts";
import { auditedDuring, outcome, signedInApi } from "./sign-in.ts";

// A tab's App frames, each at its App's address over a socket of its own
// (spec 11.2), as the frames' runtimes open them, and the page asking how
// each one's build stands and relaying its decisions. Threat model, each
// tried below through core's real routes:
//
// - Frame A decided on frame B's build: two frames of one App, each on
//   its own version's build; the older version's release revoked stops
//   that frame only, and a frame with no mark of core's never borrows
//   another frame's.
// - One frame's revocation reaching another's pushes: each frame follows
//   the App's notes (`watchQuery`); after one frame's release is revoked,
//   only the other frame is pushed the App's changes.
// - A closed frame following on: two frames of the same build follow the
//   same live query; closing one's socket lets go of its callback at
//   once, and the other is still pushed every change.
//
// Each frame's calls carry its own document's mark
// (apps/pages/address-route.ts), so they can't borrow another frame's build:
// what is shared, and tried here, is the App and the person behind both.

const idp = mockIdp();

const personApi = async (role: Role) => await signedInApi(idp, role);

type Person = Awaited<ReturnType<typeof personApi>>;

/** A new App with `files` as its current version: nobody approves its pages. */
const currentApp = async (builder: Person, files: TestSource) => {
  const { id } = await builder.api.apps.create({ name: "Notes" });
  const { version } = await commitApp(builder.api, id, files);
  await makeLive(env, await builder.api.whoami(), id, version);
  return { app: id, version };
};

/**
 * Two pages, so two builds; and the App's `api`, as they call it.
 */
const twoPageApp = async (builder: Person) => {
  const notesPage = notesFiles.files["src/routes/index.tsx"] ?? "";
  const { app, version } = await currentApp(
    builder,
    withFiles(notesFiles, {
      "src/routes/other.tsx": notesPage.replace(">Add<", ">Other<"),
    })
  );
  return { app, version, api: apiOf(await loadRelease(env, app, version)) };
};

/**
 * The Notes App's next version, its page changed, made current; and the
 * App's `api` at it.
 */
const nextVersion = async (builder: Person, app: string) => {
  const notesPage = notesFiles.files["src/routes/index.tsx"] ?? "";
  const { version } = await commitApp(builder.api, app, {
    "src/routes/index.tsx": notesPage.replace(">Add<", ">Add a note<"),
  });
  await makeLive(env, await builder.api.whoami(), app, version);
  return {
    version,
    api: apiOf(await loadRelease(env, appIdSchema.parse(app), version)),
  };
};

/** Revokes the release of `version` of `app`, as an admin. */
const revoked = async (app: string, version: number): Promise<void> => {
  await revokeRelease(
    env,
    await actingPerson("admin"),
    { app: appIdSchema.parse(app), version },
    "Leaks data"
  );
};

/** The refusals among `events` for `app`, as what was refused where. */
const refusalsOf = (
  events: Awaited<ReturnType<typeof auditedDuring>>,
  app: string
): string[] =>
  events
    .filter(
      ({ action, target }) =>
        action === "app.artifact.refused" && target?.id === app
    )
    .map(
      ({ detail }) => `${detail.operation}/${detail.stage}: ${detail.reason}`
    )
    .toSorted();

/**
 * A live query's refusal of a build whose release was revoked, recorded
 * by whichever check meets it first: its read (`admission`) or the push
 * of what it read (`push`).
 */
const liveRefusal = /^watchQuery\/(?:admission|push): revoked$/u;

const pushSchema = z.object({
  revision: z.number(),
  result: z.union([
    z.object({ ok: z.literal(true), value: z.unknown() }),
    z.object({ ok: z.literal(false), error: z.object({ code: z.string() }) }),
  ]),
});

/** A page's callback for a frame's live query, and whether core let go of it. */
const follower = () => {
  const titles: string[][] = [];
  const refused: string[] = [];
  const state = { released: false };
  const callback = Object.assign(
    (push: unknown): void => {
      const { result } = pushSchema.parse(push);
      if (result.ok) {
        titles.push(
          z
            .object({ items: z.array(z.object({ title: z.string() })) })
            .parse(result.value)
            .items.map(({ title }) => title)
        );
      } else {
        refused.push(result.error.code);
      }
    },
    {
      [Symbol.dispose]: (): void => {
        state.released = true;
      },
    }
  );
  return { titles, refused, state, callback };
};

/** A query's call as the client sends it. */
const requestOf = (
  reference: FunctionReference<ReferenceKind>,
  input: unknown,
  kind: ReferenceKind = "query"
): string =>
  JSON.stringify({
    reference: { name: reference.name, kind },
    args: input,
  });

/** A session client whose calls go over `frame`'s own sockets. */
const callingClient = (frame: AppFrame): GraspClient => {
  const transport: ClientTransport = {
    watch: async () => {
      await Promise.resolve();
      throw new Error("This client only calls.");
    },
    call: async (request) => await frameCall(frame, request),
  };
  return new GraspClient(transport);
};

/** How long a push may take to arrive, and how often to look. */
const pushWait = { timeout: 20_000, interval: 50 };

/** `person`'s page of `app` opened, and its frame entered at the App's address. */
const openFrame = async (person: Person, app: string): Promise<AppFrame> =>
  await enteredFrame(await person.api.pages.open(app));

describe("frames of one App in a tab", { timeout: 120_000 }, () => {
  it("decides each frame on its own build, whatever another frame of the App runs", async () => {
    const builder = await personApi("builder");
    const { app, version, api } = await twoPageApp(builder);
    const request = requestOf(api.list, { pagination: { pageSize: 10 } });
    const { pages } = builder.api;
    const notes = await openFrame(builder, app);
    const { api: notesFrame } = await frameSocket(notes);
    const beforeFollower = follower();
    const before = await outcome(
      notesFrame.watchQuery(request, beforeFollower.callback)
    );
    await vi.waitFor(() => {
      expect(beforeFollower.titles).toStrictEqual([[]]);
    }, pushWait);
    // The next version current, and a frame of it: made last, the one an
    // App-wide build would have followed.
    const second = await nextVersion(builder, app);
    const otherRequest = requestOf(second.api.list, {
      pagination: { pageSize: 10 },
    });
    const other = await openFrame(builder, app);
    const { api: otherFrame } = await frameSocket(other);
    const { api: unmarked } = await frameSocket(notes, {
      build: `${markedBuild(notes).artifact}.forged`,
    });

    await revoked(app, version);
    // The revocation ends the live query it already had, once the App's
    // open pages are told to look again (GRA-668), which happens after
    // the revocation answers: refused, and recorded as a push refusal, at
    // a moment of its own. Waited for here, so what follows records only
    // what each frame then asks, whatever the timing.
    await vi.waitFor(() => {
      expect(beforeFollower.refused).toStrictEqual(["page.revoked"]);
    }, pushWait);

    let after: Record<string, unknown> = {};
    const events = await auditedDuring(async () => {
      after = {
        notes: await outcome(
          notesFrame.watchQuery(request, follower().callback)
        ),
        notesDecision: await outcome(
          pages.reviewDecision(app, markedBuild(notes), "run-1", "review", {
            approved: true,
          })
        ),
        notesDelivery: await pages.delivery(app, markedBuild(notes)),
        other: await outcome(
          otherFrame.watchQuery(otherRequest, follower().callback)
        ),
        otherDelivery: await pages.delivery(app, markedBuild(other)),
        unmarked: await outcome(
          unmarked.watchQuery(otherRequest, follower().callback)
        ),
      };
    });

    expect({
      before,
      // Nothing reached it after its release was revoked.
      beforePushed: beforeFollower.titles,
      after,
      refused: refusalsOf(events, app),
    }).toStrictEqual({
      before: "ok",
      beforePushed: [[]],
      after: {
        notes: "page.revoked",
        notesDecision: "page.revoked",
        notesDelivery: "revoked",
        other: "ok",
        otherDelivery: "open",
        unmarked: "page.unreviewed",
      },
      // Each refused by the gate, as its own frame's build.
      refused: [
        "reviewDecision/admission: revoked",
        "watchQuery/admission: revoked",
        "watchQuery/admission: unreviewed",
      ],
    });
  });

  it("stops the pushes of a frame whose release was revoked, and only that frame's", async () => {
    const builder = await personApi("builder");
    const { app, version, api } = await twoPageApp(builder);
    const request = requestOf(api.list, { pagination: { pageSize: 10 } });
    const notes = await openFrame(builder, app);
    const { api: notesFrame } = await frameSocket(notes);
    const second = await nextVersion(builder, app);
    const otherRequest = requestOf(second.api.list, {
      pagination: { pageSize: 10 },
    });
    const other = await openFrame(builder, app);
    const { api: otherFrame } = await frameSocket(other);
    const toNotes = follower();
    const toOther = follower();
    await notesFrame.watchQuery(request, toNotes.callback);
    await otherFrame.watchQuery(otherRequest, toOther.callback);
    // Both first reads in before anything changes, so what each is pushed
    // is known exactly.
    await vi.waitFor(() => {
      expect([toNotes.titles, toOther.titles]).toStrictEqual([[[]], [[]]]);
    }, pushWait);
    const client = callingClient(other);
    await client.mutation(second.api.create, { title: "Before" });
    // Both frames are pushed the App's change while neither is revoked.
    await vi.waitFor(() => {
      expect([toNotes.titles.at(-1), toOther.titles.at(-1)]).toStrictEqual([
        ["Before"],
        ["Before"],
      ]);
    }, pushWait);

    const events = await auditedDuring(async () => {
      await revoked(app, version);
      await client.mutation(second.api.create, { title: "After" });
      await vi.waitFor(() => {
        expect([toNotes.refused, toOther.titles.at(-1)]).toStrictEqual([
          ["page.revoked"],
          ["After", "Before"],
        ]);
      }, pushWait);
    });

    expect({
      toNotes: toNotes.titles,
      toNotesReleased: toNotes.state.released,
      toOther: toOther.titles,
      toOtherRefused: toOther.refused,
      refused: refusalsOf(events, app),
    }).toStrictEqual({
      // Never the change made after its release was revoked.
      toNotes: [[], ["Before"]],
      toNotesReleased: true,
      toOther: [[], ["Before"], ["After", "Before"]],
      toOtherRefused: [],
      // Refused by the gate, as the frame's build was.
      refused: [expect.stringMatching(liveRefusal)],
    });
  });

  it("lets go of what a closed frame followed, while another frame of the same build goes on", async () => {
    const builder = await personApi("builder");
    const { app, api } = await twoPageApp(builder);
    const request = requestOf(api.list, { pagination: { pageSize: 10 } });
    const notes = await openFrame(builder, app);
    const closing = await frameSocket(notes);
    // The same build in another frame: closing one is not closing both.
    const { api: staying } = await frameSocket(await openFrame(builder, app));
    const toClosing = follower();
    const toStaying = follower();
    await closing.api.watchQuery(request, toClosing.callback);
    await staying.watchQuery(request, toStaying.callback);
    await vi.waitFor(() => {
      expect([toClosing.titles, toStaying.titles]).toStrictEqual([[[]], [[]]]);
    }, pushWait);

    // The frame goes, and its socket with it.
    closing.socket.close(1000, "Gone");
    await vi.waitFor(() => {
      expect(toClosing.state.released).toBeTruthy();
    }, pushWait);
    await callingClient(notes).mutation(api.create, {
      title: "After the close",
    });

    await vi.waitFor(() => {
      expect(toStaying.titles.at(-1)).toStrictEqual(["After the close"]);
    }, pushWait);
    expect({
      toClosing: toClosing.titles,
      stayingReleased: toStaying.state.released,
    }).toStrictEqual({ toClosing: [[]], stayingReleased: false });
  });

  it("follows nothing for a frame that closed while core admitted its live query", async () => {
    const builder = await personApi("builder");
    const { app, api } = await twoPageApp(builder);
    const request = requestOf(api.list, { pagination: { pageSize: 10 } });
    const notes = await openFrame(builder, app);
    const closing = await frameSocket(notes);
    const toClosed = follower();

    // Sent one after the other: the close arrives while core still
    // admits the live query, which it lets go of as it is made.
    const following = outcome(
      closing.api.watchQuery(request, toClosed.callback)
    );
    closing.socket.close(1000, "Gone");
    await following;

    await vi.waitFor(() => {
      expect(toClosed.state.released).toBeTruthy();
    }, pushWait);
    // A change after it: nothing follows it for the closed frame, while
    // an open frame's live query is pushed it.
    const toOpen = follower();
    const { api: open } = await frameSocket(notes);
    await open.watchQuery(request, toOpen.callback);
    await callingClient(notes).mutation(api.create, {
      title: "After the close",
    });
    await vi.waitFor(() => {
      expect(toOpen.titles.at(-1)).toStrictEqual(["After the close"]);
    }, pushWait);
    expect(toClosed.titles.flat().includes("After the close")).toBeFalsy();
  });

  it("answers a frame's delivery only to someone who still has a role in the App", async () => {
    const builder = await personApi("builder");
    const member = await personApi("builder");
    const { app } = await twoPageApp(builder);
    const them = { type: "person", id: member.userId } as const;
    await builder.api.apps.members.add(app, { ...them, role: "user" });
    const build = markedBuild(await openFrame(member, app));
    const before = await member.api.pages.delivery(app, build);

    await builder.api.apps.members.remove(app, them);

    expect({
      before,
      after: await pastAccessRecheck(
        async () => await outcome(member.api.pages.delivery(app, build))
      ),
    }).toStrictEqual({ before: "open", after: "app.not_found" });
  });
});
