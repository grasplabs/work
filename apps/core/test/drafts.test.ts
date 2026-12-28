import { definitionText } from "@grasp-os/runtime/definition";
import { listedCheckpoints } from "@grasp-os/shared/drafts";
import { appIdSchema, chatIdSchema } from "@grasp-os/shared/ids";
import type { AppId, ChatId } from "@grasp-os/shared/ids";
import { frameSocketCloseCodes } from "@grasp-os/shared/page-limits";
import { readOnlyRevision } from "@grasp-os/shared/previews";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  appDrafted,
  appDraftedAt,
  draftOf,
  saveDraft,
} from "../src/apps/drafts/drafted.ts";
import {
  fileOfObject,
  writeToObject,
} from "../src/apps/drafts/object-drafts.ts";
import { turnCheck } from "../src/chat/assistant/builds.ts";
import { chatAgentId } from "../src/chat/assistant/scope.ts";
import { personalWorkspaceId } from "../src/chat/rpc.ts";
import { appPreview } from "../src/platform/durable-objects.ts";
import { gatedFilesDuring } from "./agent-builds-harness.ts";
import type { FilesGate } from "./agent-builds-harness.ts";
import { changesOf, testApp, withFiles } from "./app-definitions.ts";
import type { TestApp, TestSource } from "./app-definitions.ts";
import { commitApp, release } from "./apps.ts";
import { allEvents } from "./audit-events.ts";
import { workedOf } from "./chat-follow.ts";
import { agentWriting, chatWriting } from "./draft-writers.ts";
import { mockIdp } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { closedWith, loadFrame, modulePartsOf } from "./page-frames.ts";
import type { AppFrame, Framed } from "./page-frames.ts";
import { failure } from "./sealed-apps.ts";
import { outcome, signedInApi } from "./sign-in.ts";
import { startedChat } from "./started-chats.ts";

// A draft is one per App, shared by every builder of the App and by the
// agents of their chats (apps/drafts/drafts.ts). Each agent turn's writes are
// one checkpoint, as the turn left the draft; a restore is one too. These
// tests start from the ways it can fail: two writers overwriting each
// other (two people's chats writing from the same read), a turn's writes
// split into checkpoints or folded into another's, a restore that
// rewrites history, a checkpoint's preview that runs anything, someone
// who doesn't build the App reading or changing the draft, and what a
// chat worked on told to anyone but its person.

const idp = mockIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/**
 * What a preview's frame runs, as `codeOf` says, and the frame as it
 * entered (`own`), if core served it.
 */
const framedOf = async (framed: Framed) => {
  const frame = await loadFrame(framed);
  return {
    code: JSON.stringify(
      Object.values(frame?.addresses ?? {})
        .map((address) => modulePartsOf(address).hash)
        .toSorted()
    ),
    own:
      frame === null
        ? undefined
        : {
            address: framed.frame.address,
            cookie: frame.cookie,
            build: frame.build,
          },
  };
};

/**
 * The code a preview's frame runs: each module's content address. Not its
 * frame's artifact, which a point opened read-only has of its own
 * (apps/pages/frame/staged.ts, `previewFrame`), whatever code it runs. Read
 * once per open: a frame opens with its code once.
 */
const codeOf = async (framed: Framed): Promise<string> => {
  const { code } = await framedOf(framed);
  return code;
};

/** The code `own`'s socket is closed with at once, as `closedWith` says. */
const socketClosedWith = async (own: AppFrame | undefined) => {
  if (own === undefined) {
    throw new Error("Core served no page for the preview.");
  }
  return await closedWith(own);
};

/** The Desk page, saying `marker`. */
const desk = (
  marker: string
): string => `import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "@grasp-os/sdk/app/react";
import { api } from "@server/_generated/api";

const Desk = () => {
  const titles = useQuery(api.notes.titles, {});
  return <main>${marker}: {titles?.join(", ")}</main>;
};

export const Route = createFileRoute("/")({ component: Desk });
`;

/** An App of spec 8's layout whose one page says `marker` and reads its notes. */
const deskFiles = (marker: string): TestApp =>
  testApp(
    {
      tables: {
        notes: {
          fields: { title: "v.string().min(1).max(200)" },
          access: { read: "appMembers", write: "appMembers" },
        },
      },
    },
    {
      "server/notes.ts": `import { v } from "@grasp-os/sdk/app";
import { query } from "@server/_generated/server";

export const titles = query({
  args: {},
  returns: v.array(v.string()),
  handler: async (ctx) => {
    const notes = await ctx.db.query("notes").take(100);
    return notes.map((note) => note.title);
  },
});
`,
      "src/routes/index.tsx": desk(marker),
    }
  );

/** A Desk App of `owner`'s, released at version 1. */
const deskOf = async (owner: Person): Promise<AppId> => {
  const { id } = await owner.api.apps.create({ name: "Desk" });
  await release(owner, id, deskFiles("Released"));
  return appIdSchema.parse(id);
};

/** A new chat of `person`'s. */
const chatOf = async (person: Person): Promise<ChatId> => {
  const chat = await startedChat(person, "Build");
  return chatIdSchema.parse(chat.id);
};

/**
 * Writes the Desk page saying `marker` into `app`'s draft as `person`'s
 * chat `chatId`'s agent does in turn `turnId`, over `revision` (the
 * draft's now when not named): its write refused with `draft.conflict`
 * once the draft moved past it.
 */
const agentWrites = async (
  person: Person,
  { app, chatId }: { app: AppId; chatId: ChatId },
  turnId: string,
  marker: string,
  revision?: number
): Promise<void> => {
  const now = await draftOf(env, app);
  await saveDraft(
    env,
    app,
    { ...now, base: 1, revision: revision ?? now.revision }.revision,
    { changes: { "src/routes/index.tsx": desk(marker) } },
    await chatWriting(person, chatId, { kind: "app", id: app }, turnId)
  );
  // The build of its preview the write starts (apps/drafts/drafts.ts
  // `preparePreview`), waited for: the test's next open finds it.
  await appPreview(env, app).prepare();
};

/** The revision `app`'s draft is at. */
const revisionOf = async (app: AppId): Promise<number> => {
  const { revision } = await draftOf(env, app);
  return revision;
};

/** How many of `app`'s checkpoints and contents its object keeps. */
const keptRows = async (app: AppId) =>
  await runInDurableObject(appPreview(env, app), (_object, state) =>
    Object.fromEntries(
      ["checkpoints", "blobs"].map((table) => [
        table,
        state.storage.sql
          .exec<{ n: number }>(`SELECT count(*) AS n FROM ${table}`)
          .one().n,
      ])
    )
  );

/** A builder of `app` of `owner`'s. */
const builderOf = async (owner: Person, app: AppId): Promise<Person> => {
  const builder = await signedInApi(idp, "builder");
  await owner.api.apps.members.add(app, {
    type: "person",
    id: builder.userId,
    role: "builder",
  });
  return builder;
};

const withField = (field: string): TestApp =>
  testApp(
    {
      tables: {
        notes: {
          fields: {
            title: "v.string().min(1).max(200)",
            [field]: "v.boolean().optional()",
          },
          access: { read: "appMembers", write: "appMembers" },
        },
      },
    },
    deskFiles("Released").files
  );

const deskPage = (marker: string) => ({ "src/routes/index.tsx": desk(marker) });

describe("an App's draft", { timeout: 180_000 }, () => {
  it("is one for every builder's chat: a write over a revision another moved past is refused, and the writer reads again", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await deskOf(owner);
    const other = await builderOf(owner, app);
    const mine = { app, chatId: await chatOf(owner) };
    const theirs = { app, chatId: await chatOf(other) };

    await agentWrites(owner, mine, "turn-a1", "Mine");
    const read = await draftOf(env, app);
    await agentWrites(owner, mine, "turn-a2", "Mine again");
    // Their agent writes from what it read before: refused, nothing lost.
    const stale = await failure(async () => {
      await agentWrites(other, theirs, "turn-b1", "Theirs", read.revision);
    });
    const afterStale = await draftOf(env, app);
    // It reads again, and writes over the draft as it is now.
    await agentWrites(other, theirs, "turn-b1", "Theirs");
    // Two writes from one read, at once: one lands, the other is refused.
    const both = await Promise.all([
      failure(async () => {
        await agentWrites(owner, mine, "turn-a3", "Race A");
      }),
      failure(async () => {
        await agentWrites(other, theirs, "turn-b2", "Race B");
      }),
    ]);
    const draft = await owner.api.drafts.get({ kind: "app", id: app });
    const seen = await other.api.drafts.get({ kind: "app", id: app });
    const mineWorked = await workedOf(owner.api.chats, mine.chatId);
    const theirsWorked = await workedOf(other.api.chats, theirs.chatId);

    expect({
      stale,
      kept: afterStale.changes["src/routes/index.tsx"],
      landed: both.filter((ended) => ended === "ok").length,
      refused: both.filter((ended) => ended === "draft.conflict").length,
      revision: draft.revision,
      shared: seen,
      mine: mineWorked.map(({ id }) => id),
      theirs: theirsWorked.map(({ id }) => id),
    }).toStrictEqual({
      stale: "draft.conflict",
      kept: desk("Mine again"),
      landed: 1,
      refused: 1,
      revision: 4,
      shared: draft,
      mine: [app],
      theirs: [app],
    });
  });

  it("lists with each checkpoint the files it touched, against the checkpoint before it, and how many it changes", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const chatId = await chatOf(builder);
    const writes = async (
      turnId: string,
      changes: Record<string, string | null>
    ): Promise<void> => {
      await saveDraft(
        env,
        app,
        await revisionOf(app),
        { changes },
        await agentWriting(builder, chatId, { turnId })
      );
    };

    await writes("turn-1", { "src/routes/index.tsx": desk("One") });
    await writes("turn-2", { "src/routes/about.tsx": desk("About") });
    await writes("turn-3", {
      "src/routes/index.tsx": desk("Two"),
      "src/routes/about.tsx": null,
    });
    const listed = async (before?: number) => {
      const points = await builder.api.drafts.checkpoints(
        { kind: "app", id: app },
        before
      );
      return points.map(({ number, touched, changes }) => ({
        number,
        touched,
        changes,
      }));
    };

    expect({
      newest: await listed(),
      // The page before point 3: its newest still against the point
      // before it.
      older: await listed(3),
    }).toStrictEqual({
      newest: [
        {
          number: 3,
          touched: ["src/routes/about.tsx", "src/routes/index.tsx"],
          // about.tsx deleted again is no change over the base, which
          // hasn't it: one change left.
          changes: 1,
        },
        { number: 2, touched: ["src/routes/about.tsx"], changes: 2 },
        { number: 1, touched: ["src/routes/index.tsx"], changes: 1 },
      ],
      older: [
        { number: 2, touched: ["src/routes/about.tsx"], changes: 2 },
        { number: 1, touched: ["src/routes/index.tsx"], changes: 1 },
      ],
    });
  });

  it("lists the newest 50 checkpoints, the oldest of them still against the checkpoint before it, and the rest page by page", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const chatId = await chatOf(builder);
    const pointsMade = 52;
    for (let turn = 1; turn <= pointsMade; turn += 1) {
      const changes: Record<string, string> =
        turn === 1 ? { "notes/a.md": "A\n" } : { "notes/b.md": `${turn}\n` };
      // oxlint-disable-next-line no-await-in-loop -- one turn after the other
      await saveDraft(
        env,
        app,
        // oxlint-disable-next-line no-await-in-loop -- read as each turn writes
        await revisionOf(app),
        { changes }, // oxlint-disable-next-line no-await-in-loop -- as each turn writes
        await agentWriting(builder, chatId, { turnId: `turn-${turn}` })
      );
    }

    const newest = await builder.api.drafts.checkpoints({
      kind: "app",
      id: app,
    });
    const oldest = newest.at(-1);
    const rest = await builder.api.drafts.checkpoints(
      { kind: "app", id: app },
      oldest?.number
    );

    expect({
      newest: newest.length,
      oldest: { number: oldest?.number, touched: oldest?.touched },
      rest: rest.map(({ number, touched }) => ({ number, touched })),
    }).toStrictEqual({
      newest: 50,
      oldest: { number: 3, touched: ["notes/b.md"] },
      rest: [
        { number: 2, touched: ["notes/b.md"] },
        { number: 1, touched: ["notes/a.md"] },
      ],
    });
  });

  it("keeps one checkpoint per agent turn, as the turn left the draft, and each restore as a new one", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const chat = { app, chatId: await chatOf(builder) };
    const { apps, drafts } = builder.api;
    const numbers = async () => {
      const points = await drafts.checkpoints({ kind: "app", id: app });
      return points.map(({ number }) => number);
    };

    // One turn, three writes: one point, the last.
    await agentWrites(builder, chat, "turn-1", "One");
    await agentWrites(builder, chat, "turn-1", "Two");
    await agentWrites(builder, chat, "turn-1", "Three");
    const [first] = await drafts.checkpoints({ kind: "app", id: app });
    const firstPreview = await apps.preview.open(app);
    const afterFirst = await keptRows(app);
    // A turn cut short after one write: what it wrote is its point.
    await agentWrites(builder, chat, "turn-2", "Cut");
    await agentWrites(builder, chat, "turn-3", "Four");
    // A restore while a turn writes: its next write is a point of its own.
    await agentWrites(builder, chat, "turn-4", "Five");
    const before = await drafts.get({ kind: "app", id: app });
    const restored = await drafts.restore(
      { kind: "app", id: app },
      1,
      before.revision
    );
    // The build of the preview the restore starts, waited for.
    await appPreview(env, app).prepare();
    const restoredPreview = await apps.preview.open(app);
    await agentWrites(builder, chat, "turn-4", "Six");
    const points = await drafts.checkpoints({ kind: "app", id: app });
    // A turn that writes what an earlier point holds, then writes over
    // it: the earlier point still reads it.
    await agentWrites(builder, chat, "turn-5", "Three");
    await agentWrites(builder, chat, "turn-5", "Seven");
    const firstAfter = await apps.preview.open(app, 1);

    // A frame opens once with what it was handed: the first's code read once.
    const firstCode = await codeOf(firstPreview);
    expect({
      first: {
        number: first?.number,
        revision: first?.revision,
        personId: first?.personId,
        chatId: first?.chatId,
        callId: first?.callId,
      },
      // What the turn wrote over is no checkpoint: one file, kept once.
      afterFirst,
      restored: {
        number: restored.number,
        restoredFrom: restored.restoredFrom,
        chatId: restored.chatId,
        sameContent: restored.contentHash === first?.contentHash,
      },
      restoredIsFirst: (await codeOf(restoredPreview)) === firstCode,
      numbers: points.map(({ number }) => number),
      kept: points.at(-1),
      after: await numbers(),
      earlierHeld: (await codeOf(firstAfter)) === firstCode,
    }).toStrictEqual({
      first: {
        number: 1,
        revision: 3,
        personId: builder.userId,
        chatId: chat.chatId,
        callId: "call-turn-1",
      },
      // Its three writes amend one checkpoint: what each wrote over goes
      // as it is written over, nothing else holding it (apps/drafts/store.ts).
      afterFirst: {
        checkpoints: 1,
        blobs: 1,
      },
      restored: {
        number: 5,
        restoredFrom: 1,
        chatId: null,
        sameContent: true,
      },
      restoredIsFirst: true,
      numbers: [6, 5, 4, 3, 2, 1],
      kept: first,
      after: [7, 6, 5, 4, 3, 2, 1],
      earlierHeld: true,
    });
  });

  it("previews a checkpoint as it was, read-only, whatever today's checks say of it, and refuses one there isn't", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const chat = { app, chatId: await chatOf(builder) };
    const { apps } = builder.api;
    await agentWrites(builder, chat, "turn-1", "One");
    await agentWrites(builder, chat, "turn-2", "Two");

    const now = await apps.preview.open(app);
    const first = await apps.preview.open(app, 1);
    const second = await apps.preview.open(app, 2);

    const framed = await Promise.all(
      [now, first, second].map(async (bundle) => await framedOf(bundle))
    );
    const [nowCode, firstCode, secondCode] = framed.map(({ code }) => code);
    // A turn whose page writes a class nothing makes CSS of: the design
    // system's checks refuse it (packages/compiler/src/classes.ts), as
    // they would refuse a page written before they held it to that.
    await agentWrites(
      builder,
      chat,
      "turn-3",
      `<span className="no-such-class">Three</span>`
    );
    const gated = await appPreview(env, app).checked(await revisionOf(app));
    const third = await apps.preview.open(app, 3);
    const thirdFramed = await framedOf(third);

    expect({
      first: first.revision,
      differs: firstCode !== nowCode,
      secondIsNow: secondCode === nowCode,
      // A point's page, the latest's (the draft as it is now) too, gets
      // no draft's build's mark: nothing a point opened read-only calls
      // runs.
      marked: framed.map(({ own }) => own?.build !== undefined),
      // Shown as it was written: history never waits on today's checks.
      third: {
        refusedBy:
          gated.outcome === "refused"
            ? gated.builds.pages.diagnostics.map(({ rule }) => rule)
            : gated.outcome,
        revision: third.revision,
        own: thirdFramed.code !== secondCode,
        socket: await socketClosedWith(thirdFramed.own),
      },
      missing: await failure(async () => await apps.preview.open(app, 9)),
    }).toStrictEqual({
      first: readOnlyRevision,
      differs: true,
      secondIsNow: true,
      marked: [true, false, false],
      third: {
        refusedBy: ["design/no-unknown-classes"],
        revision: readOnlyRevision,
        own: true,
        socket: frameSocketCloseCodes.noBuild,
      },
      missing: "draft.checkpoint_not_found",
    });
  });

  it("previews a published version as it is, read-only, and refuses one there isn't", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const chat = { app, chatId: await chatOf(builder) };
    const { apps } = builder.api;
    // The draft's preview with no changes shows version 1.
    const released = await apps.preview.open(app);
    // The draft moves on from version 1, so its preview isn't it any more.
    await agentWrites(builder, chat, "turn-1", "One");

    const now = await apps.preview.open(app);
    const version = await apps.preview.open(app, undefined, 1);
    const [releasedCode, nowCode, versionFramed] = await Promise.all([
      codeOf(released),
      codeOf(now),
      framedOf(version),
    ]);
    const versionCode = versionFramed.code;

    expect({
      revision: version.revision,
      released: versionCode === releasedCode,
      differs: versionCode !== nowCode,
      // Opened read-only: no draft's build's mark, so it calls nothing.
      socket: await socketClosedWith(versionFramed.own),
      missing: await failure(
        async () => await apps.preview.open(app, undefined, 9)
      ),
    }).toStrictEqual({
      revision: readOnlyRevision,
      released: true,
      differs: true,
      socket: frameSocketCloseCodes.noBuild,
      missing: "app.version_not_found",
    });
  });

  it("keeps its checkpoints when a builder discards it, which a write that read it before can't undo", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const chat = { app, chatId: await chatOf(builder) };
    const { drafts } = builder.api;
    await agentWrites(builder, chat, "turn-1", "One");
    await agentWrites(builder, chat, "turn-2", "Two");
    const { revision } = await drafts.get({ kind: "app", id: app });
    const before = await drafts.checkpoints({ kind: "app", id: app });

    // Over a revision it moved past: refused, nothing discarded.
    const staleDiscard = await failure(async () => {
      await drafts.discard({ kind: "app", id: app }, revision - 1);
    });
    await drafts.discard({ kind: "app", id: app }, revision);
    const discarded = await drafts.get({ kind: "app", id: app });
    // The agent's write that read the draft before it was discarded.
    const stale = await failure(async () => {
      await agentWrites(builder, chat, "turn-3", "Three", revision);
    });
    const restored = await drafts.restore(
      { kind: "app", id: app },
      2,
      revision + 1
    );
    const back = await drafts.get({ kind: "app", id: app });
    const after = await drafts.checkpoints({ kind: "app", id: app });
    const logged = await allEvents();

    expect({
      staleDiscard,
      discarded: {
        changed: discarded.changed,
        revision: discarded.revision,
      },
      // The restore's, then the discard's own (an empty checkpoint), then
      // every one before it, kept.
      discardPoint: after[1]?.changes,
      pointsKept: after.slice(2),
      stale,
      restored: restored.restoredFrom,
      back: { changed: back.changed, revision: back.revision },
      audited: logged
        .filter(
          ({ action, target }) =>
            action === "draft.discarded" && target?.id === app
        )
        .map(({ actor }) =>
          actor.type === "person" ? actor.userId : actor.type
        ),
    }).toStrictEqual({
      staleDiscard: "draft.conflict",
      discarded: { changed: [], revision: revision + 1 },
      discardPoint: 0,
      pointsKept: before,
      stale: "draft.conflict",
      restored: 2,
      back: { changed: ["src/routes/index.tsx"], revision: revision + 2 },
      audited: [builder.userId],
    });
  });

  it("lists in History the checkpoints from before a discard, each restoring its content, until a publish", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    const { drafts } = builder.api;
    await drafts.write(subject, await revisionOf(app), deskPage("One"));
    await drafts.write(subject, await revisionOf(app), deskPage("Two"));
    await drafts.discard(subject, await revisionOf(app));
    const listed = listedCheckpoints(await drafts.checkpoints(subject));
    const [two, one] = listed.listed;
    if (one === undefined || two === undefined) {
      throw new Error("A checkpoint before the discard isn't listed");
    }

    await drafts.restore(subject, one.number, await revisionOf(app));
    const restored = await drafts.files(subject);
    const published = await drafts.publish(subject, await revisionOf(app));
    const after = listedCheckpoints(await drafts.checkpoints(subject));

    expect({
      listed: listed.listed.map(({ changes, discarded }) => ({
        changes,
        discarded,
      })),
      // The first write's page, as the write formatted it.
      restored: restored["src/routes/index.tsx"]?.includes("<main>One:"),
      published: published.version,
      after,
    }).toStrictEqual({
      listed: [
        { changes: 1, discarded: false },
        { changes: 1, discarded: false },
      ],
      restored: true,
      published: 2,
      after: { listed: [], complete: true },
    });
  });

  it("reads one file alone, from the draft's changes or its base, and says which paths there are for one it hasn't", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    await builder.api.drafts.write(subject, await revisionOf(app), {
      "notes.md": "Notes\n",
      "src/routes/index.tsx": null,
    });
    const drafted = await appDraftedAt(env, app);
    const whole = await builder.api.drafts.files(subject);
    const revision = await revisionOf(app);

    const [changed, based, deleted, missing] = await Promise.all(
      ["notes.md", "server/notes.ts", "src/routes/index.tsx", "nope.ts"].map(
        async (path) => await fileOfObject(drafted, path)
      )
    );

    expect({ changed, based, deleted, missing }).toStrictEqual({
      changed: {
        revision,
        content: "Notes\n",
        changed: true,
        paths: null,
      },
      based: {
        revision,
        content: whole["server/notes.ts"],
        changed: false,
        paths: null,
      },
      deleted: {
        revision,
        content: null,
        changed: true,
        paths: Object.keys(whole).toSorted(),
      },
      missing: {
        revision,
        content: null,
        changed: false,
        paths: Object.keys(whole).toSorted(),
      },
    });
  });

  it("lists in History, past a restore of the version it is over and a write back to its base, every change since the publish", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    const { drafts, versions } = builder.api;
    await drafts.write(subject, await revisionOf(app), deskPage("One"));
    await drafts.write(subject, await revisionOf(app), deskPage("Two"));
    // Back to the version live: the usual way to throw changes away.
    await versions.restore(subject, 1, await revisionOf(app));
    const afterRestore = listedCheckpoints(await drafts.checkpoints(subject));
    await drafts.write(subject, await revisionOf(app), {
      "notes.md": "Notes\n",
    });
    // A write that takes the draft back to its base.
    await drafts.write(subject, await revisionOf(app), { "notes.md": null });
    const afterUndo = listedCheckpoints(await drafts.checkpoints(subject));
    const { changed } = await drafts.get(subject);

    expect({
      afterRestore: afterRestore.listed.length,
      afterUndo: afterUndo.listed.map(({ touched }) => touched),
      changed,
    }).toStrictEqual({
      afterRestore: 2,
      afterUndo: [
        ["notes.md"],
        ["src/routes/index.tsx"],
        ["src/routes/index.tsx"],
      ],
      changed: [],
    });
  });

  it("carries onto a version published elsewhere only what the draft itself changed, lists nothing published, and lets go of the checkpoints before it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    const chatId = await chatOf(builder);
    // The chat's agent's change, a file the other publish never touches.
    await saveDraft(
      env,
      app,
      await revisionOf(app),
      { changes: { "notes.md": "Notes\n" } },
      await chatWriting(builder, chatId, subject, "turn-1")
    );
    // Another publish, made outside this draft: a version whose page says
    // something else, never this draft's.
    const { version } = await commitApp(builder.api, app, deskFiles("Theirs"));
    await makeLive(env, await builder.api.whoami(), app, version);

    const draft = await builder.api.drafts.get(subject);
    const files = await builder.api.drafts.files(subject);
    const listed = listedCheckpoints(
      await builder.api.drafts.checkpoints(subject)
    );

    expect({
      draft: { base: draft.base, changed: draft.changed },
      // Theirs as published: never changed back to the page before.
      page: files["src/routes/index.tsx"]?.includes("Theirs"),
      listed: listed.listed.map(({ published, changes }) => ({
        published,
        changes,
      })),
      kept: await keptRows(app),
      worked: await workedOf(builder.api.chats, chatId),
    }).toStrictEqual({
      draft: { base: version, changed: ["notes.md"] },
      page: true,
      // The draft carried onto it, the draft now; nothing older.
      listed: [{ published: true, changes: 1 }],
      kept: { checkpoints: 1, blobs: 1 },
      // The chat still among those that worked on it.
      worked: [expect.objectContaining({ kind: "app", id: app })],
    });
  });

  it("keeps what went live where a publish made elsewhere changed a file the draft changed too, the draft as it was kept to restore", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    await builder.api.drafts.write(subject, await revisionOf(app), {
      "src/routes/index.tsx": desk("Mine"),
      "notes.md": "Notes\n",
    });
    const { version } = await commitApp(builder.api, app, deskFiles("Theirs"));
    await makeLive(env, await builder.api.whoami(), app, version);

    const files = await builder.api.drafts.files(subject);
    const { changed } = await builder.api.drafts.get(subject);
    const points = await builder.api.drafts.checkpoints(subject);
    const { listed } = listedCheckpoints(points);
    const kept = listed.find((point) => point.kept);
    const [carried] = points;
    await builder.api.drafts.restore(
      subject,
      kept?.number ?? 0,
      await revisionOf(app)
    );
    const restored = await builder.api.drafts.files(subject);

    expect({
      page: files["src/routes/index.tsx"]?.includes("Theirs"),
      changed,
      setAside: carried?.setAside,
      listed: listed.map((point) => ({
        published: point.published,
        kept: point.kept,
      })),
      restored: restored["src/routes/index.tsx"]?.includes("Mine"),
    }).toStrictEqual({
      // What went live stays; the draft's own other change is carried.
      page: true,
      changed: ["notes.md"],
      setAside: ["src/routes/index.tsx"],
      listed: [
        { published: true, kept: false },
        { published: false, kept: true },
      ],
      // Nothing lost: the draft as it was, restored.
      restored: true,
    });
  });

  it("keeps the data model that went live where a publish made elsewhere changed it as the draft did", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const drafted = await appDraftedAt(env, app);
    await writeToObject(drafted, await builder.api.whoami(), {
      revision: await revisionOf(app),
      changes: {},
      definition: definitionText(withField("due").definition),
      detail: {},
    });
    const { version } = await commitApp(builder.api, app, withField("done"));
    await makeLive(env, await builder.api.whoami(), app, version);

    const draft = await draftOf(env, app);
    const [carried] = await builder.api.drafts.checkpoints({
      kind: "app",
      id: app,
    });

    expect({
      definition: draft.definition,
      setAside: carried?.setAside,
    }).toStrictEqual({ definition: null, setAside: ["definition"] });
  });

  it("keeps a file a publish made elsewhere edited, which the draft deleted, and one it deleted, which the draft edited", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    const by = await builder.api.whoami();
    const notes = (text: string) =>
      withFiles(deskFiles("Released"), { "notes.md": text });
    /** Commits `source` and makes it live, as a publish made elsewhere. */
    const liveElsewhere = async (source: TestSource): Promise<void> => {
      const { version } = await commitApp(builder.api, app, source);
      await makeLive(env, by, app, version);
    };
    await liveElsewhere(notes("One\n"));
    // The draft deletes it; the publish edits it.
    await builder.api.drafts.write(subject, await revisionOf(app), {
      "notes.md": null,
    });
    await liveElsewhere(notes("Two\n"));
    const edited = await builder.api.drafts.files(subject);
    // The draft edits it; the publish deletes it.
    await builder.api.drafts.write(subject, await revisionOf(app), {
      "notes.md": "Mine\n",
    });
    await liveElsewhere(changesOf(deskFiles("Released"), { "notes.md": null }));
    const deleted = await builder.api.drafts.files(subject);
    const [carried] = await builder.api.drafts.checkpoints(subject);

    expect({
      edited: edited["notes.md"],
      deleted: deleted["notes.md"],
      setAside: carried?.setAside,
    }).toStrictEqual({
      edited: "Two\n",
      deleted: undefined,
      setAside: ["notes.md"],
    });
  });

  it("keeps at most a hundred checkpoints since the last publish, and only the contents they hold", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    const drafted = await appDraftedAt(env, app);
    const by = await builder.api.whoami();
    for (let at = 0; at < 105; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await writeToObject(drafted, by, {
        // oxlint-disable-next-line no-await-in-loop -- in order
        revision: await revisionOf(app),
        changes: { "notes.md": `Note ${at}\n` },
        detail: {},
      });
    }

    const points = await builder.api.drafts.checkpoints(subject);

    expect({
      kept: await keptRows(app),
      newest: points[0]?.touched,
    }).toStrictEqual({
      // The newest hundred, the oldest five let go with their contents.
      kept: { checkpoints: 100, blobs: 100 },
      newest: ["notes.md"],
    });
  });

  it("lists what a write after a discard changed against the discard, never against what was discarded", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    const { drafts } = builder.api;
    await drafts.write(subject, await revisionOf(app), { "a.md": "A\n" });
    await drafts.discard(subject, await revisionOf(app));
    await drafts.write(subject, await revisionOf(app), { "b.md": "B\n" });
    const [onlyB] = await drafts.checkpoints(subject);
    await drafts.discard(subject, await revisionOf(app));
    // The same content as before the discard, written again.
    await drafts.write(subject, await revisionOf(app), { "b.md": "B\n" });
    const { listed } = listedCheckpoints(await drafts.checkpoints(subject));

    expect({
      onlyB: onlyB?.touched,
      again: listed[0]?.touched,
    }).toStrictEqual({ onlyB: ["b.md"], again: ["b.md"] });
  });

  it("reads the draft kept aside by a publish made elsewhere with the page that reaches that publish", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    await builder.api.drafts.write(subject, await revisionOf(app), {
      "src/routes/index.tsx": desk("Mine"),
    });
    const { version } = await commitApp(builder.api, app, deskFiles("Theirs"));
    await makeLive(env, await builder.api.whoami(), app, version);
    const drafted = await appDraftedAt(env, app);
    const by = await builder.api.whoami();
    // 49 more: the publish's checkpoint is the last of the first page.
    for (let at = 0; at < 49; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- in order
      await writeToObject(drafted, by, {
        // oxlint-disable-next-line no-await-in-loop -- in order
        revision: await revisionOf(app),
        changes: { "notes.md": `Note ${at}\n` },
        detail: {},
      });
    }

    const page = await builder.api.drafts.checkpoints(subject);
    const { listed, complete } = listedCheckpoints(page);

    expect({
      complete,
      kept: listed.filter((point) => point.kept).length,
    }).toStrictEqual({ complete: true, kept: 1 });
  });

  it("lands a write let in just before an archive, as its last check allowed, and refuses the next at its check", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const by = await builder.api.whoami();
    const { revision } = await draftOf(env, app);
    // Checked last, then the App archived before the call reaches its
    // object: the window decided on, which a write a moment earlier had.
    const checked = await appDrafted(env, by, app, { writes: true });
    await builder.api.apps.archive(app);

    const late = await outcome(
      writeToObject(checked, by, {
        revision,
        changes: { "notes.md": "Late\n" },
        detail: {},
      })
    );
    const next = await outcome(
      saveDraft(
        env,
        app,
        revision + 1,
        { changes: { "notes.md": "Next\n" } },
        {
          by,
          detail: {},
        }
      )
    );
    const { changes } = await draftOf(env, app);

    expect({ late, next, changes }).toStrictEqual({
      late: "ok",
      next: "app.archived",
      changes: { "notes.md": "Late\n" },
    });
  });

  it("restores a version only for a builder still, checked again after the version's slow read", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await deskOf(owner);
    const builder = await builderOf(owner, app);
    const subject = { kind: "app", id: app } as const;
    await owner.api.drafts.write(subject, await revisionOf(app), {
      "notes.md": "Kept\n",
    });
    const revision = await revisionOf(app);
    const gate: FilesGate = { reached: false, released: false };
    let restored = "";
    await gatedFilesDuring(
      (key) => key.startsWith(`apps/${app}/trees/`),
      gate,
      async () => {
        const restoring = outcome(
          builder.api.versions.restore(subject, 1, revision)
        );
        await vi.waitFor(
          () => {
            expect(gate.reached).toBeTruthy();
          },
          { timeout: 15_000, interval: 20 }
        );
        await owner.api.apps.members.remove(app, {
          type: "person",
          id: builder.userId,
        });
        gate.released = true;
        restored = await restoring;
      }
    );

    const { changes } = await draftOf(env, app);

    expect({ restored, changes }).toStrictEqual({
      restored: "app.not_found",
      changes: { "notes.md": "Kept\n" },
    });
  });

  it("refuses a write over a base that moved between the write's compare and its commit, never landing it on the other base", async () => {
    const owner = await signedInApi(idp, "builder");
    const { id } = await owner.api.apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    // What is live of the App as read before its version 1 was committed:
    // a draft never written reads as no version.
    const { live: before } = await appDraftedAt(env, app);
    await commitApp(owner.api, app, deskFiles("One"));
    const writer = await agentWriting(owner, crypto.randomUUID());
    const gate: FilesGate = { reached: false, released: false };
    let written = "";
    await gatedFilesDuring(
      (key) => key.startsWith(`apps/${app}/trees/`),
      gate,
      async () => {
        // The page as version 1 has it, compared against version 1's files
        // as they are read: no change over them.
        const writing = outcome(
          saveDraft(env, app, 0, { changes: deskPage("One") }, writer)
        );
        await vi.waitFor(
          () => {
            expect(gate.reached).toBeTruthy();
          },
          { timeout: 15_000, interval: 20 }
        );
        // A call that read what is live before follows it meanwhile: the
        // draft, never written, is over no version again.
        const drafted = await appDraftedAt(env, app);
        await drafted.object().activated(before);
        gate.released = true;
        written = await writing;
      }
    );

    expect({ written, draft: await draftOf(env, app) }).toStrictEqual({
      written: "draft.conflict",
      draft: { base: 1, changes: {}, definition: null, revision: 0 },
    });
  });

  it("is erased with its App, and no write lands on it after", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await deskOf(builder);
    const subject = { kind: "app", id: app } as const;
    await builder.api.drafts.write(subject, await revisionOf(app), {
      "notes.md": "Secret\n",
    });
    const { revision } = await draftOf(env, app);
    await builder.api.apps.archive(app);
    await builder.api.apps.remove(app);

    const late = await outcome(
      writeToObject(await appDraftedAt(env, app), await builder.api.whoami(), {
        revision,
        changes: { "notes.md": "Late\n" },
        detail: {},
      })
    );

    expect({ late, kept: await keptRows(app) }).toStrictEqual({
      late: "draft.conflict",
      kept: { checkpoints: 0, blobs: 0 },
    });
  });

  it("is only for the App's builders, while they build it", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await deskOf(owner);
    const [builder, outsider] = await Promise.all([
      builderOf(owner, app),
      signedInApi(idp, "builder"),
    ]);
    await agentWrites(owner, { app, chatId: await chatOf(owner) }, "t", "One");
    /** How each way in to the draft went for `person`. */
    const outcomes = async (person: Person) => {
      const { apps, drafts } = person.api;
      return {
        get: await failure(
          async () => await drafts.get({ kind: "app", id: app })
        ),
        points: await failure(
          async () => await drafts.checkpoints({ kind: "app", id: app })
        ),
        preview: await failure(async () => await apps.preview.open(app, 1)),
        restore: await failure(
          async () => await drafts.restore({ kind: "app", id: app }, 1, 1)
        ),
      };
    };

    const another = await outcomes(builder);
    const notMember = await outcomes(outsider);
    await owner.api.apps.members.add(app, {
      type: "person",
      id: builder.userId,
      role: "user",
    });
    const demoted = await outcomes(builder);

    expect({ another, notMember, demoted }).toStrictEqual({
      another: { get: "ok", points: "ok", preview: "ok", restore: "ok" },
      notMember: {
        get: "app.not_found",
        points: "app.not_found",
        preview: "app.not_found",
        restore: "app.not_found",
      },
      demoted: {
        get: "role.forbidden",
        points: "role.forbidden",
        preview: "role.forbidden",
        restore: "role.forbidden",
      },
    });
  });

  it("commits nothing of a builder taken off the App before their write is let in, and records each write it commits as the writer's", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await deskOf(owner);
    const builder = await builderOf(owner, app);
    const write = async (marker: string) =>
      await failure(async () => {
        await builder.api.drafts.write(
          { kind: "app", id: app },
          await revisionOf(app),
          { "src/routes/index.tsx": desk(marker) }
        );
      });

    const kept = await write("Kept");
    // Taken off the App's builders: checked last before each write is
    // made (a write let in just before may still land, as it would a
    // moment earlier).
    await owner.api.apps.members.add(app, {
      type: "person",
      id: builder.userId,
      role: "user",
    });
    const demoted = await write("Lost");
    const draft = await draftOf(env, app);
    const events = await allEvents();

    expect({
      kept,
      demoted,
      page: draft.changes["src/routes/index.tsx"]?.includes("Kept"),
      revision: draft.revision,
      recorded: events
        .filter(
          ({ action, target }) => action === "draft.saved" && target?.id === app
        )
        .map(({ actor, detail }) => ({ actor, detail })),
    }).toMatchObject({
      kept: "ok",
      demoted: "role.forbidden",
      page: true,
      revision: 1,
      recorded: [
        { actor: { userId: builder.userId }, detail: { revision: 1 } },
      ],
    });
  });

  it("tells a chat's own person alone what its agent worked on, the latest first", async () => {
    const owner = await signedInApi(idp, "builder");
    const first = await deskOf(owner);
    const other = await deskOf(owner);
    const builder = await builderOf(owner, first);
    const chatId = await chatOf(owner);
    const quiet = await chatOf(owner);

    await agentWrites(owner, { app: first, chatId }, "turn-1", "One");
    await agentWrites(owner, { app: other, chatId }, "turn-2", "Other");
    const worked = await workedOf(owner.api.chats, chatId);

    expect({
      worked: worked.map(({ kind, id, callId }) => ({ kind, id, callId })),
      quiet: await workedOf(owner.api.chats, quiet),
      someoneElse: await failure(
        async () => await workedOf(builder.api.chats, chatId)
      ),
    }).toStrictEqual({
      worked: [
        { kind: "app", id: other, callId: "call-turn-2" },
        { kind: "app", id: first, callId: "call-turn-1" },
      ],
      quiet: [],
      someoneElse: "agent.chat_not_found",
    });
  });

  it("is told of at its chat's turn's answer though another App's check can't run", async () => {
    const owner = await signedInApi(idp, "builder");
    const broken = await deskOf(owner);
    const unchecked = await deskOf(owner);
    const chatId = await chatOf(owner);
    await agentWrites(
      owner,
      { app: broken, chatId },
      "turn-1",
      "{undeclaredName}"
    );
    await agentWrites(owner, { app: unchecked, chatId }, "turn-1", "Other");
    const warned = vi.spyOn(console, "warn").mockReturnValue();
    onTestFinished(() => {
      warned.mockRestore();
    });
    const down: Env = {
      ...env,
      APP_PREVIEWS: new Proxy(env.APP_PREVIEWS, {
        get: (previews, key): unknown =>
          key === "getByName"
            ? (name: string) => {
                const preview = previews.getByName(name);
                return name === unchecked
                  ? new Proxy(preview, {
                      get: (object, method): unknown =>
                        method === "checked"
                          ? () => {
                              throw new Error("down");
                            }
                          : Reflect.get(object, method),
                    })
                  : preview;
              }
            : Reflect.get(previews, key),
      }),
    };

    const check = await turnCheck(
      down,
      {
        workspaceId: personalWorkspaceId(owner.userId),
        chatId,
        agentId: chatAgentId,
        personId: owner.userId,
      },
      "turn-1"
    );

    expect({
      told: check?.notice?.includes(broken),
      other: check?.notice?.includes(unchecked),
      logged: warned.mock.calls.flat(),
    }).toMatchObject({
      told: true,
      other: false,
      logged: [{ event: "agent.draft_check_failed", app: unchecked }],
    });
  });

  it("is checked at its chat's turn's answer while it stands, and no more once removed, beside the turn's other App, its ID all that is left of it in the chat", async () => {
    const owner = await signedInApi(idp, "builder");
    const app = await deskOf(owner);
    const other = await deskOf(owner);
    const chatId = await chatOf(owner);
    await agentWrites(owner, { app, chatId }, "turn-1", "Mine");
    await agentWrites(owner, { app: other, chatId }, "turn-1", "Other");
    const scope = {
      workspaceId: personalWorkspaceId(owner.userId),
      chatId,
      agentId: chatAgentId,
      personId: owner.userId,
    };
    const standing = await turnCheck(env, scope, "turn-1");
    // Both drafts at their revisions, in the order of their IDs, as the
    // check names them.
    const both = [app, other].toSorted();
    const bothAt = await Promise.all(
      both.map(async (id) => [id, await revisionOf(id)])
    );

    await owner.api.apps.archive(app);
    await owner.api.apps.remove(app);
    const removed = await turnCheck(env, scope, "turn-1");
    const worked = await workedOf(owner.api.chats, chatId);
    const listed = await owner.api.apps.list();

    expect({
      standing: standing?.drafts,
      removed: removed?.drafts,
      worked: worked.map(({ id }) => id),
      fields: worked.map((work) => Object.keys(work).toSorted()),
      named: listed.some(({ id }) => id === app),
    }).toStrictEqual({
      standing: JSON.stringify(bothAt),
      // The removed App left out, the other still checked.
      removed: JSON.stringify([[other, await revisionOf(other)]]),
      worked: [other, app],
      // Its ID alone: its name only ever comes from what the person may
      // see, which no longer holds it.
      fields: [
        ["callId", "id", "kind", "updatedAt"],
        ["callId", "id", "kind", "updatedAt"],
      ],
      named: false,
    });
  });
});
