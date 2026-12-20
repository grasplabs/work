import changelog from "@grasp-os/app-kit/CHANGELOG.md";
import { GraspClient } from "@grasp-os/runtime/host";
import type { PreviewBundle } from "@grasp-os/shared/chat";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppVersionPush } from "@grasp-os/shared/pages";
import {
  evictDurableObject,
  runDurableObjectAlarm,
  runInDurableObject,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { checkedDraft } from "../src/agent-builds.ts";
import { appDraftedAt } from "../src/app-drafted.ts";
import { loadRelease } from "../src/app-releases.ts";
import { sweepBuilds } from "../src/builds.ts";
import { eraseOwedDrafts } from "../src/draft-erasures.ts";
import { appPreview, inJurisdiction } from "../src/durable-objects.ts";
import { kitEntries } from "../src/kit-changes.ts";
import { frameKey, previewAccessMs } from "../src/page-frame.ts";
import { reopenJitter } from "../src/upstream.ts";
import { testApp, withFiles } from "./app-definitions.ts";
import {
  alarmOf,
  answer,
  approvedQuietly,
  atClock,
  callsAt,
  chartPackage,
  day,
  deskSaying,
  idp,
  keptOf,
  letGoOf,
  linesOf,
  manifestStaged,
  newApp,
  partsFiles,
  passed,
  passedByTheReleaseBefore,
  previewLanding,
  reconnected,
  releasedSince,
  renamedTitles,
  resealedNotes,
  revisionOf,
  stagedModules,
  sweptAllAt,
  titlesOf,
  titlesSaying,
  unreachableDeletes,
  until,
  withR2,
  writeDraft,
  writeDraftNow,
  writeDraftWhileHeld,
} from "./app-preview-harness.ts";
import type { Person } from "./app-preview-harness.ts";
import { commitApp, release } from "./apps.ts";
import { mockIdpWith } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { referenceTo } from "./notes-client-app.ts";
import { pageTransport, reading } from "./page-client.ts";
import { enteredFrame, loadFrame, servedAll } from "./page-frames.ts";
import { deskFiles, notesApp, notesFiles } from "./preview-drafts.ts";
import {
  failedWith,
  followBuilds,
  outcome,
  previewCall,
  previewOf,
  pushedBuild,
  refreshed,
  revisionsInto,
} from "./previews.ts";
import { withPageCompilesStopped, withSandbox } from "./sandbox-holds.ts";
import { followedVersion, openRpc, signedInApi } from "./sign-in.ts";

// The preview of an App's one shared draft (app-preview-harness.ts tells
// the ways it can fail these tests start from), and the builds it opens as
// the draft changes. What builds the draft again: app-preview-rebuilds
// .test.ts.

mockIdpWith(idp);

/**
 * Makes `version` of `app` current with no release its publish tested, as
 * a release before let it: past the trigger that otherwise refuses it
 * (`apps_current_published`), which is made again as it was.
 */
const forcedLive = async (app: string, version: number): Promise<void> => {
  const trigger = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = 'apps_current_published'"
  ).first<{ sql: string }>();
  if (trigger === null) {
    throw new Error("No trigger apps_current_published");
  }
  await env.DB.batch([
    env.DB.prepare("DROP TRIGGER apps_current_published"),
    env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
      version,
      app
    ),
    env.DB.prepare(trigger.sql),
  ]);
};

describe("previewing an App's draft", { timeout: 120_000 }, () => {
  it("shows the App's latest version, its functions running, while nobody has written the draft, then takes its first write", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps, drafts } = builder.api;

    const before = await apps.preview.open(app);
    const frame = await loadFrame(before);
    const unwritten = await drafts.get({ kind: "app", id: app });
    const latest = {
      changed: unwritten.changed,
      revision: before.revision,
      appVersion: before.refresh?.appVersion,
      titles: await titlesOf(builder, app),
    };
    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Drafted"),
    });
    const draft = await drafts.get({ kind: "app", id: app });
    // The frame opened before the write takes it, at the draft's revision.
    const update = refreshed(await pushedBuild(builder, app, written));
    // As the frame imports it: under the token it opened with.
    const served = await servedAll(frame, update);

    expect({
      latest,
      draft: { changed: draft.changed, revision: draft.revision },
      update: {
        revision: update.revision,
        appVersion: update.appVersion,
        served: served.status,
        drafted: /["`]Drafted ["`]/u.test(served.code),
      },
    }).toStrictEqual({
      latest: {
        changed: [],
        revision: unwritten.revision,
        appVersion: 1,
        titles: [],
      },
      draft: {
        changed: ["src/routes/index.tsx"],
        revision: unwritten.revision + 1,
      },
      update: {
        revision: unwritten.revision + 1,
        appVersion: undefined,
        served: 200,
        drafted: true,
      },
    });
  });

  it("previews the draft for every builder of the App, and for nobody else", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const colleague = await signedInApi(idp, "builder");
    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Drafted"),
    });
    const outside = await answer(colleague.api.apps.preview.open(app));
    await builder.api.apps.members.add(app, {
      type: "person",
      id: colleague.userId,
      role: "builder",
    });
    const shared = await colleague.api.apps.preview.open(app);
    const served = await servedAll(
      await loadFrame(shared),
      shared.refresh ?? { modules: {} }
    );

    expect({
      outside,
      shared: shared.revision,
      drafted: /["`]Drafted ["`]/u.test(served.code),
    }).toStrictEqual({
      outside: "app.not_found",
      shared: written,
      drafted: true,
    });
  });

  it("tells every page that follows the draft of each write, whoever made it", async () => {
    const builder = await signedInApi(idp, "builder");
    const other = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    // What a page is told as it follows: the latest build, of the draft
    // as the App was made.
    const before = await revisionOf(builder, app);
    const heard = new Map<string, number[]>();
    const follow = async (page: string, person: Person): Promise<void> => {
      const into: number[] = [];
      await person.api.drafts.watch(subject, revisionsInto(into));
      heard.set(page, into);
    };
    // A page hears the latest write as it follows: it may have read the
    // draft before it.
    await follow("mine", builder);
    await follow("also mine", await reconnected(builder));
    // Someone who doesn't build the App follows nothing of its draft.
    const outsider = await answer(follow("theirs", other));

    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Drafted"),
    });

    await vi.waitFor(() => {
      expect({ heard: Object.fromEntries(heard), outsider }).toStrictEqual({
        heard: { mine: [before, written], "also mine": [before, written] },
        outsider: "app.not_found",
      });
    });
  });

  it("logs one line for each change of the draft, every stage of it timed, naming the App and the revision and nothing of its code", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });
    const said = `Gated ${crypto.randomUUID()}`;

    // A builder's own write: tidied as it is saved, as a chat's is.
    const { revision } = await builder.api.drafts.write(
      subject,
      await revisionOf(builder, app),
      { "src/routes/index.tsx": deskSaying(said) }
    );

    const line = await vi.waitFor(() => {
      const found = logged.mock.calls
        .map(
          ([fields]: unknown[]) =>
            z.record(z.string(), z.unknown()).safeParse(fields).data
        )
        .find(
          (fields) =>
            fields?.event === "build.gate" &&
            fields.appId === app &&
            fields.revision === revision
        );
      if (found === undefined) {
        throw new Error("No line of the change yet");
      }
      return found;
    }, previewLanding);
    const timed = [
      "tidyMs",
      "writeMs",
      "draftMs",
      "sealMs",
      "pagesCompileMs",
      "pagesTypeCheckMs",
      "serverMs",
      "lintMs",
      "stageMs",
      "buildMs",
      "ms",
    ];
    expect({
      outcome: line.outcome,
      check: line.pagesTypeCheck,
      untimed: timed.filter((stage) => typeof line[stage] !== "number"),
      // Words and numbers alone: no file, path or text of the App's.
      values: Object.values(line).every(
        (value) =>
          typeof value === "number" ||
          (typeof value === "string" && value.length <= 64)
      ),
      code: JSON.stringify(line).includes(said),
    }).toStrictEqual({
      outcome: "passed",
      check: "full",
      untimed: [],
      values: true,
      code: false,
    });
  });

  it("saves a write while a page that follows the draft never answers, and tells the others", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    // What a page is told as it follows: the latest build, of the draft
    // as the App was made.
    const before = await revisionOf(builder, app);
    const heard: number[] = [];
    // The page never answers: its callback's promise never settles.
    await builder.api.drafts.watch(
      subject,
      // oxlint-disable-next-line typescript/no-misused-promises, typescript/strict-void-return -- see above
      async () => await Promise.withResolvers<never>().promise
    );
    const other = await reconnected(builder);
    await other.api.drafts.watch(subject, revisionsInto(heard));

    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Drafted"),
    });
    const saved = await revisionOf(builder, app);

    await vi.waitFor(() => {
      expect({ saved, heard }).toStrictEqual({
        saved: written,
        heard: [before, written],
      });
    });
  });

  it("never tells a page what a workflow's draft object kept of an App's draft before it moved, and tells it the next write", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    // What a page is told as it follows: the latest build, of the draft
    // as the App was made.
    const before = await revisionOf(builder, app);
    // What the object that followed an App's draft before kept: a telling
    // of a revision far past the App's own object's.
    const followedBefore = inJurisdiction(env, env.DRAFT_WATCHES).getByName(
      `app:${app}`
    );
    await runInDurableObject(followedBefore, (_instance, state) => {
      state.storage.kv.put("told", { seq: 80, revision: 57 });
    });
    const heard: number[] = [];
    await builder.api.drafts.watch(subject, revisionsInto(heard));

    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Next"),
    });

    await vi.waitFor(() => {
      expect({ heard, below: written < 57 }).toStrictEqual({
        heard: [before, written],
        below: true,
      });
    });
  });

  it("tells a page of a write once the draft's object slept with its page still following, from what the page's socket carries", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    // What a page is told as it follows: the latest build, of the draft
    // as the App was made.
    const before = await revisionOf(builder, app);
    const heard: number[] = [];
    await builder.api.drafts.watch(subject, revisionsInto(heard));
    const first = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("First"),
    });
    await vi.waitFor(() => {
      expect(heard).toStrictEqual([before, first]);
    });

    // Hibernated: its memory gone, the page's socket kept.
    await evictDurableObject(appPreview(env, app));
    const second = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Second"),
    });

    await vi.waitFor(() => {
      expect(heard).toStrictEqual([before, first, second]);
    });
  });

  it("tells a page of a write made while the draft's object reset, once, as its socket opens again, and of the next write live", async () => {
    // The pause before the Worker opens the socket again (upstream.ts),
    // its jitter's draw fixed at none: the test waits on no draw.
    const { draw } = reopenJitter;
    reopenJitter.draw = () => 0;
    onTestFinished(() => {
      reopenJitter.draw = draw;
    });
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    // What a page is told as it follows: the latest build, of the draft
    // as the App was made.
    const before = await revisionOf(builder, app);
    const heard: number[] = [];
    await builder.api.drafts.watch(subject, revisionsInto(heard));
    const first = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("First"),
    });
    await vi.waitFor(() => {
      expect(heard).toStrictEqual([before, first]);
    });

    // Reset: memory and sockets gone; the write lands at once, whether
    // before the page's socket opens again or after.
    await evictDurableObject(appPreview(env, app), {
      webSockets: "close",
    });
    const second = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Second"),
    });
    await vi.waitFor(() => {
      expect(heard).toStrictEqual([before, first, second]);
    });
    const third = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Third"),
    });

    await vi.waitFor(() => {
      expect(heard).toStrictEqual([before, first, second, third]);
    });
  });

  it("stops telling a page that let go of the draft, and tells the page that follows it after", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    // What a page is told as it follows: the latest build, of the draft
    // as the App was made.
    const before = await revisionOf(builder, app);
    const left: number[] = [];
    const later: number[] = [];
    const subscription = await builder.api.drafts.watch(
      subject,
      revisionsInto(left)
    );
    await subscription.release();
    await builder.api.drafts.watch(subject, revisionsInto(later));

    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Drafted"),
    });

    await vi.waitFor(() => {
      expect(later).toStrictEqual([before, written]);
    });
    // Only the telling it heard as it followed.
    expect(left.length <= 1).toBeTruthy();
  });

  it("pushes out a person's oldest follow past the most of one draft, saying it was displaced, and nobody else's", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    // Ten follows a connection, as core allows: three tabs of theirs.
    const tabs = [
      builder,
      await reconnected(builder),
      await reconnected(builder),
    ];
    const released: boolean[] = [];
    const holds: Awaited<ReturnType<Person["api"]["drafts"]["watch"]>>[] = [];
    for (let follow = 0; follow < 21; follow += 1) {
      const tab = tabs[Math.floor(follow / 10)] ?? builder;
      const at = released.length;
      released.push(false);
      // oxlint-disable-next-line no-await-in-loop -- one after the other, the oldest first
      const hold = await tab.api.drafts.watch(
        subject,
        Object.assign(
          () => {
            // Hears nothing here.
          },
          {
            [Symbol.dispose]: () => {
              released[at] = true;
            },
          }
        )
      );
      holds.push(hold);
    }

    await vi.waitFor(() => {
      expect(released.indexOf(true)).toBe(0);
    });
    expect({
      released: released.filter(Boolean).length,
      endedBy: await Promise.all(
        [holds[0], holds[1], holds[20]].map(
          async (hold) => await hold?.endedBy()
        )
      ),
    }).toStrictEqual({ released: 1, endedBy: ["displaced", null, null] });
  });

  it("lets go of a closed connection's follows: the draft's object holds none of its sockets", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const subject = { kind: "app" as const, id: app };
    const tab = await openRpc(builder.session);
    await tab.core.authenticate().drafts.watch(subject, () => {
      // Hears nothing here.
    });
    const sockets = async (): Promise<number> =>
      await runInDurableObject(
        appPreview(env, app),
        (_instance, state) => state.getWebSockets().length
      );
    await vi.waitFor(async () => {
      await expect(sockets()).resolves.toBe(1);
    });

    tab.socket.close();

    await vi.waitFor(async () => {
      await expect(sockets()).resolves.toBe(0);
    });
  });

  it("pushes a page the build of a version that went live under a draft that changes nothing while nobody followed it, once it follows again", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    const { version: madeWith } = await commitApp(
      builder.api,
      app,
      deskFiles()
    );
    const { version } = await commitApp(builder.api, app, deskFiles("Later"));
    const { revision } = await builder.api.drafts.get({ kind: "app", id: app });
    const before = await followBuilds(builder, app);
    const first = refreshed(await before.at(revision));
    // The page's socket down: the object holds none.
    await before.release();
    await vi.waitFor(async () => {
      await expect(
        runInDurableObject(
          previewOf(app),
          (_instance, state) => state.getWebSockets().length
        )
      ).resolves.toBe(0);
    });

    // The later one goes live meanwhile: the draft, never written,
    // changing nothing, is over it.
    await makeLive(env, await builder.api.whoami(), app, version);
    // The page follows again.
    const again = await followBuilds(builder, app);
    await vi.waitFor(
      () => {
        const latest = again.told.at(-1)?.preview;
        expect(
          latest !== undefined && "refresh" in latest
            ? latest.refresh.appVersion
            : undefined
        ).toBe(version);
      },
      { timeout: 60_000, interval: 20 }
    );
    await again.release();
    expect(first.appVersion).toBe(madeWith);
  });

  it("pushes the builders' pages the build of a version that goes live under a draft that changes nothing, so they show the App live", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    const { version: madeWith } = await commitApp(
      builder.api,
      app,
      deskFiles()
    );
    const { version } = await commitApp(builder.api, app, deskFiles("Later"));
    const before = await builder.api.drafts.get({ kind: "app", id: app });
    // A page follows it: it is pushed the build of the version the draft,
    // never written, is over, the one the App was made with.
    const following = await followBuilds(builder, app);
    const first = refreshed(await following.at(before.revision));

    // The later one: the draft, changing nothing, is over it then.
    await makeLive(env, await builder.api.whoami(), app, version);
    const after = await builder.api.drafts.get({ kind: "app", id: app });
    await vi.waitFor(
      () => {
        const latest = following.told.at(-1)?.preview;
        expect(
          latest !== undefined && "refresh" in latest
            ? latest.refresh.appVersion
            : undefined
        ).toBe(version);
      },
      { timeout: 60_000, interval: 20 }
    );
    await following.release();

    expect({
      first: first.appVersion,
      draft: { changed: before.changed, base: after.base },
    }).toStrictEqual({
      first: madeWith,
      draft: { changed: [], base: version },
    });
  });

  it("opens a draft whose page doesn't build on the App's latest version, its calls on that version's server code, then takes the next write that builds", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    // The draft renames the function the latest version's page calls.
    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
      "server/notes.ts": renamedTitles,
    });

    const broken = await apps.preview.open(app);
    // The latest version's build, under a token of its own frame's.
    const frame = await loadFrame(broken);
    const opened = {
      fallback: broken.fallback,
      loaded: frame?.status,
      revision: broken.revision,
      refresh: {
        revision: broken.refresh?.revision,
        appVersion: broken.refresh?.appVersion,
      },
      // It shows that version, and its calls run that version's server
      // code, not the draft's, which renamed the function.
      callsAt: callsAt(broken),
      titles: await titlesOf(builder, app),
      // The draft's page still doesn't build, as its push says.
      update: failedWith(await pushedBuild(builder, app, written)),
    };
    // A call of the version is nothing of the draft's: its check hears
    // nothing of it.
    const reports = await previewOf(app).reports(written, 0);
    // Its page fixed, and its server code as the page calls it: the
    // gate type-checks the one against the other.
    const fixedAt = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Fixed"),
      "server/notes.ts": notesFiles("released").files["server/notes.ts"] ?? "",
    });
    const refresh = refreshed(await pushedBuild(builder, app, fixedAt));
    const fixed = await servedAll(frame, refresh);

    expect({
      opened,
      reports: { seen: reports.seen, problems: reports.problems.length },
      fixed: {
        revision: refresh.revision,
        appVersion: refresh.appVersion,
        served: fixed.status,
        says: /["`]Fixed ["`]/u.test(fixed.code),
      },
    }).toStrictEqual({
      // The last build that built: the latest version's, as the draft
      // showed it before the write.
      opened: {
        fallback: true,
        loaded: 200,
        revision: written - 1,
        refresh: { revision: written - 1, appVersion: 1 },
        callsAt: { appVersion: 1 },
        titles: [],
        update: "page.build_failed",
      },
      reports: { seen: false, problems: 0 },
      fixed: {
        revision: fixedAt,
        appVersion: undefined,
        served: 200,
        says: true,
      },
    });
  });

  it("opens a draft whose server code doesn't build on the App's latest version, being fixed, and one that deletes every page on that version too", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "server/notes.ts": "export const titles = query({ (",
    });
    const server = await apps.preview.open(app);
    const serverTitles = await titlesOf(builder, app);
    await writeDraft(builder, app, {
      // The released server code back, every page gone.
      "server/notes.ts": notesFiles("released").files["server/notes.ts"] ?? "",
      "src/routes/index.tsx": null,
    });
    const deleted = await apps.preview.open(app);

    // The draft's server code doesn't build: its gate refuses it, and
    // with no build of the draft that passed, the App's latest version
    // stands in, being fixed, its calls on that version's server code.
    // With no page left, the frame shows that version too.
    expect({
      server: {
        fallback: server.fallback,
        appVersion: server.refresh?.appVersion,
        titles: serverTitles,
      },
      deleted: {
        fallback: deleted.fallback,
        appVersion: deleted.refresh?.appVersion,
      },
    }).toStrictEqual({
      server: {
        fallback: true,
        appVersion: 1,
        titles: [],
      },
      deleted: { fallback: true, appVersion: 1 },
    });
  });

  it("runs the shown build's server code and data model once a change that passes deletes every page, never the draft's", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const shown = await apps.preview.open(app);
    const released = notesFiles("released");
    // Server code that passes, answering what the shown build never
    // would, over a table the shown build lacks, and no page left.
    const passing = testApp(
      {
        tables: {
          notes: {
            fields: { title: "v.string().min(1).max(200)" },
            access: { read: "appMembers", write: "appMembers" },
          },
          extras: {
            fields: { label: "v.string().max(200)" },
            access: { read: "appMembers", write: "appMembers" },
          },
        },
        bindings: ["binding.model({ maxOutputTokens: 100 })"],
      },
      {
        ...released.files,
        "server/notes.ts": (released.files["server/notes.ts"] ?? "").replace(
          `  // oxlint-disable-next-line unicorn/no-await-expression-member, unicorn/no-array-sort -- as the tests rewrite it
  handler: async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title).sort(),`,
          `  handler: async () => await Promise.resolve(["From the draft"]),`
        ),
      }
    );
    const revision = await writeDraft(builder, app, {
      ...passing,
      files: { ...passing.files, "src/routes/index.tsx": null },
    });
    const checked = await previewOf(app).checked(revision);
    const deleted = await apps.preview.open(app);
    const tables = await apps.preview.tables(app);

    expect({
      drafted: passing.files["server/notes.ts"]?.includes("From the draft"),
      checked: checked.outcome,
      frame: deleted.artifact === shown.artifact,
      titles: await titlesOf(builder, app),
      tables: tables.map(({ name }) => name).toSorted(),
    }).toStrictEqual({
      drafted: true,
      checked: "passed",
      frame: true,
      titles: [],
      tables: ["notes"],
    });
  });

  it("refuses a draft that doesn't build only for an App with no version that does", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Unbuilt" });
    const app = appIdSchema.parse(id);
    await writeDraft(
      builder,
      app,
      withFiles(notesFiles("unbuilt"), {
        "src/routes/index.tsx": "export default function Desk( {",
      }),
      null
    );

    await expect(answer(builder.api.apps.preview.open(app))).resolves.toBe(
      "page.build_failed"
    );
  });

  it("says the server code doesn't build, and where, when no server code of the App's builds, never that it has none", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Unbuilt" });
    const app = appIdSchema.parse(id);
    const files = notesFiles("unbuilt");
    await writeDraft(
      builder,
      app,
      withFiles(files, {
        "server/notes.ts": (files.files["server/notes.ts"] ?? "").replace(
          'ctx.db.query("notes").take(100)',
          // A count that isn't a number: it fails its type check.
          'ctx.db.query("notes").take("all")'
        ),
      }),
      null
    );
    let refused: unknown;
    try {
      await builder.api.apps.preview.open(app);
    } catch (error) {
      refused = error;
    }
    const details = z
      .object({
        code: z.string(),
        details: z.object({
          diagnostics: z.array(
            z.object({ file: z.string().nullable(), message: z.string() })
          ),
        }),
      })
      .parse(refused);

    // Its gate refused it, the type error saying what the count must be.
    expect({
      code: details.code,
      files: details.details.diagnostics.map(({ file }) => file),
      namesType: details.details.diagnostics.some(({ message }) =>
        message.includes("'number'")
      ),
    }).toStrictEqual({
      code: "page.build_failed",
      files: ["server/notes.ts"],
      namesType: true,
    });
  });

  it("shows the App's latest version again once the draft is discarded", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps, drafts } = builder.api;
    const written = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Drafted"),
    });

    await drafts.discard({ kind: "app", id: app }, written);
    // The build of the preview it starts, waited for.
    await previewOf(app).prepare();
    const discarded = await drafts.get({ kind: "app", id: app });
    const after = await apps.preview.open(app);

    expect({
      discarded: { changed: discarded.changed, revision: discarded.revision },
      after: {
        revision: after.revision,
        appVersion: after.refresh?.appVersion,
      },
      titles: await titlesOf(builder, app),
    }).toStrictEqual({
      discarded: { changed: [], revision: written + 1 },
      after: { revision: written + 1, appVersion: 1 },
      titles: [],
    });
  });

  it("tells the open preview of the version published from the draft, and opens on it", async () => {
    const builder = await signedInApi(idp, "builder");
    // An App whose drafts pass their checks to be published.
    const app = await newApp(builder, "Desk", deskFiles("Released"));
    const { apps, drafts } = builder.api;
    const opened = await apps.preview.open(app);
    // A chat's agent writes the draft, over the version live (a draft is
    // published only over that one), and it is published.
    const written = await writeDraft(builder, app, {
      "src/routes/elsewhere.tsx": `import { createFileRoute } from "@tanstack/react-router";

const Elsewhere = () => <main>Published elsewhere</main>;

export const Route = createFileRoute("/elsewhere")({ component: Elsewhere });
`,
    });
    // Followed as the open frame follows the App's version, past its first
    // push and those that only ask the page to check its access again.
    const followed = await followedVersion(
      async (onVersion) => await builder.api.pages.watchVersion(app, onVersion)
    );
    await followed.next();
    await drafts.publish({ kind: "app", id: app }, written);
    let published: AppVersionPush = await followed.next();
    while (published.type === "current" && published.recheck) {
      // oxlint-disable-next-line no-await-in-loop -- one push after the other
      published = await followed.next();
    }
    await followed.release();
    // The build of the preview the publish started, waited for.
    await previewOf(app).prepare();
    const afterPublish = await apps.preview.open(app);

    expect({
      opened: opened.refresh?.appVersion,
      pushed: published.type,
      afterPublish: afterPublish.refresh?.appVersion,
    }).toStrictEqual({ opened: 1, pushed: "current", afterPublish: 2 });
  });

  it("pushes the build of another version of the App once it goes live under a draft that changes nothing, which a frame of the one before starts afresh on", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps, drafts } = builder.api;
    const opened = await apps.preview.open(app);
    // Version 2, published, names the page `board`: the draft, changing
    // nothing, is over it.
    await release(builder, app, {
      "src/routes/index.tsx": null,
      "src/routes/board.tsx":
        notesFiles("board").files["src/routes/index.tsx"] ?? "",
    });
    const { revision } = await drafts.get({ kind: "app", id: app });
    const pushed = refreshed(await pushedBuild(builder, app, revision));
    const reopened = await apps.preview.open(app);

    expect({
      opened: opened.refresh?.appVersion,
      pushed: pushed.appVersion,
      reopened: callsAt(reopened),
    }).toStrictEqual({
      opened: 1,
      pushed: 2,
      reopened: { appVersion: 2 },
    });
  });

  it("shows an older version restored and published, never the one it replaced, and in place of a draft over it that doesn't build", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await release(builder, app, {
      "server/notes.ts": titlesSaying("from version 2"),
    });

    // Version 1's code as a new version, as restoring and publishing it
    // leaves it (its fixture is no lint's, which a publish checks).
    const first = await builder.api.versions.files({ kind: "app", id: app }, 1);
    const version = await release(builder, app, {
      "server/notes.ts": first["server/notes.ts"] ?? "",
    });
    // The build of the preview it starts, waited for.
    await previewOf(app).prepare();
    const restored = await apps.preview.open(app);
    const restoredTitles = await titlesOf(builder, app);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    const broken = await apps.preview.open(app);

    expect({
      restored: { callsAt: callsAt(restored), titles: restoredTitles },
      broken: { fallback: broken.fallback, callsAt: callsAt(broken) },
    }).toStrictEqual({
      restored: { callsAt: { appVersion: version }, titles: [] },
      broken: { fallback: true, callsAt: { appVersion: version } },
    });
  });

  it("has nothing to show of an App with no version before the draft's first write, and shows its first version once there is one", async () => {
    const builder = await signedInApi(idp, "builder");
    const { id } = await builder.api.apps.create({ name: "Empty" });
    const app = appIdSchema.parse(id);

    const before = await answer(builder.api.apps.preview.open(app));
    // Its first version: the draft, never written, is over it.
    await commitApp(builder.api, app, deskFiles("Committed"));
    const after = await builder.api.apps.preview.open(app);

    expect({
      before,
      after: { appVersion: after.refresh?.appVersion },
    }).toStrictEqual({
      before: "app.not_running",
      after: { appVersion: 1 },
    });
  });
});

describe("opening an App's draft as it changes", { timeout: 180_000 }, () => {
  it("logs why each of the preview's frames started, as its page says, and refuses a start that doesn't say", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });

    await builder.api.apps.preview.started(app, {
      why: "kit",
      outcome: "running",
      openMs: 120,
    });
    const unsaid = await answer(
      builder.api.apps.preview.started(
        app,
        // SAFETY: core checks every start a page reports
        // (`previewStartSchema`); this one says no why, as no page of
        // this release would.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        { outcome: "running" } as never
      )
    );

    expect({
      kit: linesOf(logged, {
        event: "preview.started",
        appId: app,
        why: "kit",
        outcome: "running",
      }),
      unsaid,
    }).toStrictEqual({ kit: 1, unsaid: "page.invalid" });
  });

  it("opens at once on the last build that built while the draft's newest change builds, and hands an open frame the newest once built", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const built = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("First"),
    });

    const { opened, newest, updated } = await withSandbox(
      { hold: "inspection" },
      async (sandbox) => {
        // A change of its server code and page: its build waits on the
        // seal, held at the inspection of its code.
        const written = await writeDraftWhileHeld(builder, app, {
          "src/routes/index.tsx": deskSaying("Newest"),
          "server/notes.ts": resealedNotes(),
        });
        await sandbox.reached();
        // While it is held: an open answers, so it waited for nothing.
        const open = await apps.preview.open(app);
        const asked = pushedBuild(builder, app, written);
        sandbox.release();
        return {
          opened: open,
          newest: written,
          updated: refreshed(await asked),
        };
      }
    );
    const frame = await loadFrame(opened);
    const shown = await servedAll(frame, opened.refresh ?? { modules: {} });
    const took = await servedAll(frame, updated);
    const reopened = await apps.preview.open(app);

    expect({
      opened: {
        revision: opened.revision,
        fallback: opened.fallback,
        waited: opened.cold,
        says: /["`]First ["`]/u.test(shown.code),
      },
      updated: {
        revision: updated.revision,
        says: /["`]Newest ["`]/u.test(took.code),
      },
      reopened: { revision: reopened.revision, waited: reopened.cold },
    }).toStrictEqual({
      opened: {
        revision: built,
        fallback: undefined,
        waited: undefined,
        says: true,
      },
      updated: { revision: newest, says: true },
      reopened: { revision: newest, waited: undefined },
    });
  });

  it("shows the version live now for a draft that changes nothing once its object followed a version gone live with no write of the draft", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const before = await apps.preview.open(app);
    const { version } = await commitApp(builder.api, app, {
      "server/notes.ts": titlesSaying("from version 2"),
    });
    // Version 2 goes live with no write of the draft, and the draft's
    // object follows it, as after a publish (publish.ts `followLive`): the
    // draft over it, one revision on.
    await forcedLive(app, version);
    const drafted = await appDraftedAt(env, app);
    await drafted.object().activated(drafted.live);
    await previewOf(app).prepare();
    const after = await apps.preview.open(app);

    expect({
      before: before.refresh?.appVersion,
      after: after.refresh?.appVersion,
      revisions: after.revision - before.revision,
    }).toStrictEqual({ before: 1, after: version, revisions: 1 });
  });

  it("runs the App's version's server code and data model while the draft's change of both is refused", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const released = notesFiles("released");
    // Notes need a body now, and the page doesn't build: refused.
    await writeDraft(
      builder,
      app,
      testApp(
        {
          tables: {
            notes: {
              fields: {
                title: "v.string().min(1).max(200)",
                body: "v.string()",
              },
              access: { read: "appMembers", write: "appMembers" },
            },
          },
          bindings: ["binding.model({ maxOutputTokens: 100 })"],
        },
        {
          ...released.files,
          "server/notes.ts": (released.files["server/notes.ts"] ?? "").replace(
            "args: { title: v.string().min(1).max(200) },",
            "args: { title: v.string().min(1).max(200), body: v.string() },"
          ),
          "src/routes/index.tsx": "export default function Desk( {",
        }
      )
    );
    const opened = await builder.api.apps.preview.open(app);
    // The version's `create` takes a title alone, into its own notes.
    const created = outcome(
      await previewCall(
        builder,
        app,
        JSON.stringify({
          reference: { name: "notes.create", kind: "mutation" },
          args: { title: "Kept" },
        })
      )
    );

    expect({
      appVersion: opened.refresh?.appVersion,
      fallback: opened.fallback,
      created: typeof created,
      titles: await titlesOf(builder, app),
    }).toStrictEqual({
      appVersion: 1,
      fallback: true,
      created: "string",
      titles: ["Kept"],
    });
  });

  it("keeps the shown build's server code past the build cache's sweep, and deletes it once the build is let go of", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
      "server/notes.ts": resealedNotes(),
    });
    const sealOf = async (): Promise<string> =>
      await runInDurableObject(
        previewOf(app),
        (_instance, state) =>
          z
            .object({ run: z.object({ seal: z.string() }) })
            .parse(state.storage.kv.get("built")).run.seal
      );
    const seal = await sealOf();
    // A later pass holds it (the step after each pass).
    await previewOf(app).prepare();
    await previewOf(app).prepare();
    // The clock's sweep of the build cache, two months on, read through.
    await env.FILES.delete("build-cache-sweep.json");
    const later = new Date(Date.now() + 61 * day);
    const sweptThrough = async (): Promise<boolean> => {
      await sweepBuilds(env, later);
      const state = await env.FILES.get("build-cache-sweep.json");
      const read: unknown = await state?.json();
      const { cursor } = z
        .object({ cursor: z.string().optional() })
        .parse(read);
      return cursor === undefined;
    };
    for (let through = false; !through;) {
      // oxlint-disable-next-line no-await-in-loop -- one page after another, as the clock runs it
      through = await sweptThrough();
    }
    const afterSweep = (await env.FILES.head(seal)) !== null;
    // Other server code passes: the build before is let go of, and gone
    // once no frame handed it can load it.
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Later"),
      "server/notes.ts": resealedNotes(),
    });
    const replaced = await sealOf();
    await atClock(Date.now() + previewAccessMs + 60_000, async () => {
      await passed(app);
    });

    expect({
      afterSweep,
      replaced: replaced !== seal,
      letGo: (await env.FILES.head(seal)) !== null,
      kept: (await env.FILES.head(replaced)) !== null,
    }).toStrictEqual({
      afterSweep: true,
      replaced: true,
      letGo: false,
      kept: true,
    });
  });

  it("deletes the server code of a build replaced by one of other server code under the same pages, once no frame handed it can call it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const keptNow = async () =>
      await runInDurableObject(previewOf(app), (_instance, state) =>
        z
          .object({ artifact: z.string(), run: z.object({ seal: z.string() }) })
          .parse(state.storage.kv.get("built"))
      );
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
      "server/notes.ts": resealedNotes(),
    });
    const before = await keptNow();
    // Only its server code changes: the same pages, other server code.
    await writeDraft(builder, app, { "server/notes.ts": resealedNotes() });
    const after = await keptNow();
    await atClock(Date.now() + previewAccessMs + 60_000, async () => {
      await passed(app);
    });

    expect({
      samePages: after.artifact === before.artifact,
      replaced: after.run.seal !== before.run.seal,
      letGo: (await env.FILES.head(before.run.seal)) !== null,
      kept: (await env.FILES.head(after.run.seal)) !== null,
    }).toStrictEqual({
      samePages: true,
      replaced: true,
      letGo: false,
      kept: true,
    });
  });

  it("opens the last good build however long ago it was built: neither an age nor the clock's sweep takes it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const good = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const before = await apps.preview.open(app);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // Two months on: past the sweep's 30 days, and the 7.5 an open once
    // trusted a staging for.
    const later = Date.now() + 61 * day;
    await sweptAllAt(new Date(later));
    const opened = await atClock(
      later,
      async () => await previewOf(app).opened()
    );
    const reopened = await apps.preview.open(app);
    const frame = await loadFrame(reopened);
    const shown = await servedAll(frame, reopened.refresh ?? { modules: {} });

    expect({
      opened: {
        state: opened.state,
        waited: opened.waited,
        revision: opened.result.revision,
        frame: opened.result.artifact === before.artifact,
      },
      reopened: {
        frame: reopened.artifact === before.artifact,
        loaded: frame?.status,
        served: shown.status,
        says: /["`]Good ["`]/u.test(shown.code),
      },
    }).toStrictEqual({
      opened: { state: "fixing", waited: false, revision: good, frame: true },
      reopened: { frame: true, loaded: 200, served: 200, says: true },
    });
  });

  it("deletes a replaced build at the object's alarm once no frame handed it can load it, with no change after it, not before, only what the build kept doesn't use, and again a while after a delete that failed", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Alpha"),
    });
    const alpha = await keptOf(app);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Beta"),
    });
    const beta = await keptOf(app);
    const { length: noted } = await letGoOf(app);
    // The App's last change: its alarm is set for when the build it
    // replaced may go, once the draft's audit is handed on.
    const due = await vi.waitFor(async () => {
      const { alarm, due: first } = await alarmOf(app);
      expect(first).not.toBeNull();
      expect(alarm).toBe(first);
      return first ?? 0;
    });
    const woken = async (): Promise<boolean> =>
      await runDurableObjectAlarm(previewOf(app));
    const justBefore = await atClock(due - 1000, async () => {
      const woke = await woken();
      const { alarm } = await alarmOf(app);
      return {
        woken: woke,
        manifest: await manifestStaged(alpha.artifact),
        alarm,
      };
    });
    const failedAt = due + 1000;
    const failed = await withR2(
      unreachableDeletes,
      async () =>
        await atClock(failedAt, async () => {
          const woke = await woken();
          const { alarm } = await alarmOf(app);
          const notes = await letGoOf(app);
          return {
            woken: woke,
            manifest: await manifestStaged(alpha.artifact),
            noted: notes.length,
            // Tried again a while later, not at once and again.
            later: alarm !== null && alarm > failedAt,
          };
        })
    );
    const { alarm: retry } = await alarmOf(app);
    const again = await atClock(retry ?? 0, woken);
    const { due: left } = await alarmOf(app);
    const opened = await apps.preview.open(app);
    const frame = await loadFrame(opened);

    expect({
      shared: alpha.modules.some((address) => beta.modules.includes(address)),
      justBefore,
      failed,
      again,
      deleted: {
        manifest: await manifestStaged(alpha.artifact),
        staged: await stagedModules(app),
        noted: await letGoOf(app),
        due: left,
      },
      opened: {
        frame: opened.artifact === beta.artifact,
        loaded: frame?.status,
      },
    }).toStrictEqual({
      shared: true,
      justBefore: { woken: true, manifest: true, alarm: due },
      failed: { woken: true, manifest: true, noted, later: true },
      again: true,
      // The modules the kept build shares with it stay.
      deleted: {
        manifest: false,
        staged: beta.modules,
        noted: [],
        due: null,
      },
      opened: { frame: true, loaded: 200 },
    });
  });

  it("notes of each replaced build only the modules the build kept doesn't use, so many changes keep its notes small and the preview current", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await newApp(builder, "Parts", testApp({}, partsFiles(60)));
    for (const changed of [1, 2, 3, 4, 5, 6]) {
      // oxlint-disable-next-line no-await-in-loop -- one change after another
      await writeDraft(builder, app, partsFiles(60, changed));
    }
    await passed(app);
    const kept = await keptOf(app);
    const noted = await letGoOf(app);
    const opened = await previewOf(app).opened();

    expect({
      kept: kept.modules.length > 60,
      replaced: noted.length >= 6,
      // The part changed and what imports it, up to the route tree.
      noted: noted.every((modules) => modules.length <= 4),
      state: opened.state,
    }).toStrictEqual({
      kept: true,
      replaced: true,
      noted: true,
      state: "current",
    });
  });

  it("deletes once the next pass ended what a pass staged and never noted as kept, however it ended", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    // A pass that stages its frame and then dies, at every try: R2's put
    // of its manifest lands, and the pass never hears it did.
    const staged: string[] = [];
    await withR2(
      {
        put: async (key, done) => {
          const put = await done();
          if (key.startsWith("page-frames/") && staged.length === 0) {
            staged.push(key);
          }
          if (key === staged[0]) {
            throw new Error("The object went as it staged.");
          }
          return put;
        },
      },
      async () => {
        await writeDraftNow(builder, app, {
          "src/routes/index.tsx": deskSaying("Lost"),
        });
        await until(() => staged.length > 0);
        // The draft moves on.
        await writeDraft(builder, app, {
          "src/routes/index.tsx": deskSaying("Next"),
        });
        await passed(app);
      }
    );
    const [key = ""] = staged;

    expect({
      staged: staged.length,
      left: (await env.FILES.head(key)) !== null,
    }).toStrictEqual({ staged: 1, left: false });
  });

  it("waits for every write of a staging that failed before its clean-up, so no write lands after it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    await passed(app);
    // Of the change's new modules, R2 refuses one at once, and holds the
    // put of another until the clean-up deleted, or a while passed.
    const keys: { refused?: string; held?: string } = {};
    const hold = Promise.withResolvers<null>();
    const deleted = Promise.withResolvers<null>();
    await withR2(
      {
        put: async (key, done) => {
          if (
            key.startsWith("page-modules/") &&
            key === (keys.refused ??= key)
          ) {
            throw new Error("R2 refused the write.");
          }
          if (key.startsWith("page-modules/") && keys.held === undefined) {
            keys.held = key;
            await hold.promise;
          }
          return await done();
        },
        delete: async (done) => {
          deleted.resolve(null);
          return await done();
        },
      },
      async () => {
        await writeDraftWhileHeld(builder, app, {
          "src/routes/index.tsx": deskSaying("Lost"),
        });
        await until(() => keys.held !== undefined);
        await Promise.race([deleted.promise, scheduler.wait(2000)]);
        hold.resolve(null);
        // The draft moves on.
        await writeDraft(builder, app, {
          "src/routes/index.tsx": deskSaying("Next"),
        });
        await passed(app);
      }
    );

    expect({
      held:
        keys.held === undefined ? undefined : await env.FILES.head(keys.held),
      refused:
        keys.refused === undefined
          ? undefined
          : await env.FILES.head(keys.refused),
    }).toStrictEqual({ held: null, refused: null });
  });

  it("stages nothing of a build it can't note first, answers its pass unchecked, and builds the next pass", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const good = await keptOf(app);
    const before = await stagedModules(app);
    // The object's storage refuses its notes of builds to delete.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const { kv } = state.storage;
      const put = kv.put.bind(kv);
      kv.put = (key: string, value: unknown): void => {
        if (key === "let-go") {
          throw new Error("The storage is full.");
        }
        put(key, value);
      };
    });
    const framed: string[] = [];
    const refused = await withR2(
      {
        put: async (key, done) => {
          if (key.startsWith("page-frames/")) {
            framed.push(key);
          }
          return await done();
        },
      },
      async () => {
        const revision = await writeDraft(builder, app, {
          "src/routes/index.tsx": deskSaying("Unnoted"),
        });
        return await previewOf(app).checked(revision);
      }
    );
    const stagedThen = await stagedModules(app);
    // A restart puts the storage back as it is.
    await evictDurableObject(previewOf(app));
    const next = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Next"),
    });
    const after = await previewOf(app).checked(next);
    const kept = await keptOf(app);

    expect({
      refused: refused.outcome,
      framed,
      staged: stagedThen,
      kept: kept.artifact === good.artifact,
      after: after.outcome,
    }).toStrictEqual({
      refused: "unchecked",
      framed: [],
      staged: before,
      kept: false,
      after: "passed",
    });
  });

  it("deletes nothing the build kept uses once a package approval rebuilt it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const before = await keptOf(app);
    // Approved, never imported: the same code, built again.
    const request = await approvedQuietly(builder, app, [await chartPackage()]);
    await previewOf(app).packagesApproved(request.graphHash);
    await passed(app);
    const rebuilt = await keptOf(app);
    await atClock(Date.now() + previewAccessMs + 60_000, async () => {
      await passed(app);
    });
    const opened = await apps.preview.open(app);
    const frame = await loadFrame(opened);

    expect({
      same: rebuilt.artifact === before.artifact,
      noted: await letGoOf(app),
      opened: {
        frame: opened.artifact === before.artifact,
        loaded: frame?.status,
      },
    }).toStrictEqual({
      same: true,
      noted: [],
      opened: { frame: true, loaded: 200 },
    });
  });

  it("keeps a build let go of that a restore makes the build kept again, and deletes the one it replaced", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps, drafts } = builder.api;
    const subject = { kind: "app" as const, id: app };
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Alpha"),
    });
    const alpha = await keptOf(app);
    const [alphaPoint] = await drafts.checkpoints(subject);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Beta"),
    });
    const beta = await keptOf(app);
    await drafts.restore(
      subject,
      alphaPoint?.number ?? 0,
      await revisionOf(builder, app)
    );
    await passed(app);
    const restored = await keptOf(app);
    await atClock(Date.now() + previewAccessMs + 60_000, async () => {
      await passed(app);
    });
    const opened = await apps.preview.open(app);
    const frame = await loadFrame(opened);

    expect({
      restored: restored.artifact === alpha.artifact,
      alpha: await manifestStaged(alpha.artifact),
      beta: await manifestStaged(beta.artifact),
      staged: await stagedModules(app),
      loaded: frame?.status,
    }).toStrictEqual({
      restored: true,
      alpha: true,
      beta: false,
      staged: alpha.modules,
      loaded: 200,
    });
  });

  it("deletes at once a build its gate staged and refused, leaving the build kept", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const good = await keptOf(app);
    // The App's version, built before the first write, let go of since.
    const replaced = await letGoOf(app);
    // Its page compiles, so it is staged; its type check refuses it.
    const refused = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Typed").replace(
        'titles].join(", ")',
        "titles].join(1)"
      ),
    });
    await passed(app);
    const checked = await previewOf(app).checked(refused);

    expect({
      checked: checked.outcome,
      kept: await keptOf(app),
      staged: await stagedModules(app),
      noted: await letGoOf(app),
    }).toStrictEqual({
      checked: "refused",
      kept: good,
      staged: [...new Set([...good.modules, ...replaced.flat()])].toSorted(),
      noted: replaced,
    });
  });

  it("keeps the last good build running while a refused draft's packages are approved, the rebuild refused all the same", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const good = await apps.preview.open(app);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // A package approved for the App, which the draft's error is not about.
    const request = await approvedQuietly(builder, app, [await chartPackage()]);
    await previewOf(app).packagesApproved(request.graphHash);
    const approved = await apps.preview.open(app);

    expect({
      frame: approved.artifact === good.artifact,
      fallback: approved.fallback,
    }).toStrictEqual({ frame: true, fallback: true });
  });

  it("shows the App's version as fixing when the first change after a deploy, with nothing kept, is refused for code the version has too", async () => {
    const builder = await signedInApi(idp, "builder");
    const { apps } = builder.api;
    const { id } = await apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    // A version whose code this release's gate refuses: a promise made by
    // hand, which the lint refuses.
    const desk = `import { createFileRoute } from "@tanstack/react-router";

const wait = () => new Promise((resolve) => setTimeout(resolve, 1));

const Desk = () => <main>Released {String(typeof wait)}</main>;

export const Route = createFileRoute("/")({ component: Desk });
`;
    const { version } = await commitApp(builder.api, app, {
      "src/routes/index.tsx": desk,
    });
    await makeLive(env, await builder.api.whoami(), app, version);
    // The deploy kept nothing of the App's preview.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("built");
    });
    // An agent's change of that file that keeps that code: refused all
    // the same, as the lint reads what the draft changes.
    const refused = await writeDraft(
      builder,
      app,
      { "src/routes/index.tsx": `${desk}// Changed.\n` },
      version
    );
    const checked = await previewOf(app).checked(refused);
    const opened = await apps.preview.open(app);
    const frame = await loadFrame(opened);

    expect({
      checked: checked.outcome,
      fallback: opened.fallback,
      appVersion: opened.refresh?.appVersion,
      loaded: frame?.status,
    }).toStrictEqual({
      checked: "refused",
      fallback: true,
      appVersion: version,
      loaded: 200,
    });
  });

  it("opens the App's version kept for a refused change as behind, never current, once restarted with its refusal not kept", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    // Nothing kept (a deploy), so the refused change keeps the version.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("built");
    });
    await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // A refusal not kept (one that couldn't conclude), and a restart.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM gate_results");
    });
    await evictDurableObject(previewOf(app));
    const opened = await apps.preview.open(app);
    // The pass the open started, waited for.
    await previewOf(app).prepare();
    const reopened = await apps.preview.open(app);

    expect({
      opened: {
        behind: opened.behind,
        fallback: opened.fallback,
        appVersion: opened.refresh?.appVersion,
      },
      reopened: {
        fallback: reopened.fallback,
        appVersion: reopened.refresh?.appVersion,
      },
    }).toStrictEqual({
      opened: { behind: true, fallback: undefined, appVersion: 1 },
      reopened: { fallback: true, appVersion: 1 },
    });
  });

  it("tells a page that follows a refused change why, never the App's version kept for it, once restarted with its refusal not kept", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    // Nothing kept (a deploy), so the refused change keeps the version.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("built");
    });
    const refused = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // Restarted, with what it told before gone too: what the page hears
    // is what the object started again builds.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.sql.exec("DELETE FROM gate_results");
      state.storage.kv.delete("told");
    });
    await evictDurableObject(previewOf(app), { webSockets: "close" });

    expect(failedWith(await pushedBuild(builder, app, refused))).toBe(
      "page.build_failed"
    );
  });

  it("says a refused change doesn't build when the App's version doesn't compile either, at each open", async () => {
    const builder = await signedInApi(idp, "builder");
    const { apps } = builder.api;
    const { id } = await apps.create({ name: "Desk" });
    const app = appIdSchema.parse(id);
    const { version } = await commitApp(builder.api, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // Gone live as a release before let it, whose gate took that page.
    await forcedLive(app, version);
    await writeDraft(
      builder,
      app,
      { "src/routes/index.tsx": "export default function Desk( {\n" },
      version
    );
    const first = await answer(apps.preview.open(app));
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });
    const again = await answer(apps.preview.open(app));
    // What a later open does: the version's gate, once, the draft's not.
    const compiles = linesOf(logged, { event: "build.compile" });

    expect({ first, again, compiles }).toStrictEqual({
      first: "page.build_failed",
      again: "page.build_failed",
      compiles: 1,
    });
  });

  it("runs the App's version's server code for a refused change while this release's gate refuses the version too", async () => {
    const builder = await signedInApi(idp, "builder");
    const { apps } = builder.api;
    const { id } = await apps.create({ name: "Notes" });
    const app = appIdSchema.parse(id);
    // Notes whose page compiles but doesn't type-check: refused by this
    // release's gate, its frame staged all the same.
    const desk = `import { createFileRoute } from "@tanstack/react-router";

const count: number = "many";

const Desk = () => <main>Released {count}</main>;

export const Route = createFileRoute("/")({ component: Desk });
`;
    const { version } = await commitApp(
      builder.api,
      app,
      withFiles(notesFiles("released"), { "src/routes/index.tsx": desk })
    );
    // Gone live as a release before let it, whose gate took that page.
    await forcedLive(app, version);
    // The deploy kept nothing of the App's preview.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("built");
    });
    // A change that keeps that code: refused, so the version is kept,
    // refused too.
    await writeDraft(
      builder,
      app,
      { "src/routes/index.tsx": `${desk}// Changed.\n` },
      version
    );
    const opened = await apps.preview.open(app);
    const created = outcome(
      await previewCall(
        builder,
        app,
        JSON.stringify({
          reference: { name: "notes.create", kind: "mutation" },
          args: { title: "Kept" },
        })
      )
    );

    expect({
      fallback: opened.fallback,
      appVersion: opened.refresh?.appVersion,
      created: typeof created,
      titles: await titlesOf(builder, app),
    }).toStrictEqual({
      fallback: true,
      appVersion: version,
      created: "string",
      titles: ["Kept"],
    });
  });

  it("says why the App's version doesn't build when its server code doesn't seal under this release, never keeping pages whose calls can't run", async () => {
    const builder = await signedInApi(idp, "builder");
    const { apps } = builder.api;
    const { id } = await apps.create({ name: "Notes" });
    const app = appIdSchema.parse(id);
    const released = notesFiles("released");
    // Server code that throws as it registers, so nothing of it seals,
    // under a page that calls none of it, which compiles.
    const { version } = await commitApp(
      builder.api,
      app,
      withFiles(released, {
        "server/notes.ts": `${released.files["server/notes.ts"] ?? ""}\nthrow new Error("The notes don't register.");\n`,
        "src/routes/index.tsx":
          deskFiles("Static").files["src/routes/index.tsx"] ?? "",
      })
    );
    // Gone live as a release before let it, whose gate took that code.
    await forcedLive(app, version);

    await expect(answer(apps.preview.open(app))).resolves.toBe(
      "page.build_failed"
    );
  });

  it("keeps the App's version itself for a refused change of the draft's data model, never the draft's definition", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    // Nothing kept (a deploy), so the refused change keeps the version.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("built");
    });
    // The same files, with no table for the notes they read: refused.
    await writeDraft(builder, app, testApp({}, notesFiles("released").files));
    const opened = await apps.preview.open(app);

    expect({
      fallback: opened.fallback,
      appVersion: opened.refresh?.appVersion,
    }).toStrictEqual({ fallback: true, appVersion: 1 });
  });

  it("tells a page that follows a change this release refused why once restarted, never the build a release before kept of it", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const refused = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    await passedByTheReleaseBefore(app, refused);
    // This release's gate runs as the draft is checked, and refuses it.
    await previewOf(app).checked(refused);
    // Restarted, with what it told before gone too: what the page hears
    // is what the object started again finds.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("told");
    });
    await evictDurableObject(previewOf(app), { webSockets: "close" });

    expect(failedWith(await pushedBuild(builder, app, refused))).toBe(
      "page.build_failed"
    );
  });

  it("lets go of a build kept in an older format as a newer one replaces it, and as the App is removed", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Old"),
    });
    const old = await keptOf(app);
    const inOldFormat = async (): Promise<void> => {
      await runInDurableObject(previewOf(app), (_instance, state) => {
        const kept = z.looseObject({}).parse(state.storage.kv.get("built"));
        state.storage.kv.put("built", { ...kept, format: 3 });
      });
    };
    await inOldFormat();
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("New"),
    });
    const replacedAt = Date.now();
    await atClock(replacedAt + previewAccessMs + 1000, async () => {
      await passed(app);
    });
    const replaced = await manifestStaged(old.artifact);
    const removedOne = await keptOf(app);
    await inOldFormat();
    await apps.archive(app);
    await apps.remove(app);
    await eraseOwedDrafts(env);

    expect({
      replaced,
      removed: await manifestStaged(removedOne.artifact),
    }).toStrictEqual({ replaced: false, removed: false });
  });

  it("records a refused change's refusal when building the App's version in its place fails, and says why", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const refused = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // Nothing kept any more (a lost frame), and a restart: the refusal
    // stored, the version to build in its place.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("built");
    });
    await evictDurableObject(previewOf(app));
    // The version's files can't be read now.
    const opened = await withR2(
      {
        get: async (key, done) => {
          if (key.startsWith(`apps/${app}/trees/`)) {
            throw new Error("R2 is out of reach.");
          }
          return await done();
        },
      },
      async () => await answer(apps.preview.open(app))
    );

    const checked = await previewOf(app).checked(refused);

    expect({ opened, checked: checked.outcome }).toStrictEqual({
      opened: "page.build_failed",
      checked: "refused",
    });
  });

  it("records a refused change's refusal when looking up the build kept throws as the App's version would be built", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const refused = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    await passedByTheReleaseBefore(app, refused);
    await previewOf(app).checked(refused);
    await evictDurableObject(previewOf(app));
    // The second look at the build kept in the pass the open starts: the
    // one before the App's version would be built in its place.
    let looks = 0;
    const opened = await withR2(
      {
        head: async (key, done) => {
          if (key.startsWith("page-frames/")) {
            looks += 1;
            if (looks === 2) {
              throw new Error("R2 is out of reach.");
            }
          }
          return await done();
        },
      },
      async () => await apps.preview.open(app)
    );

    expect({ looks: looks >= 2, fallback: opened.fallback }).toStrictEqual({
      looks: true,
      fallback: true,
    });
  });

  it("deletes nothing an older format's build kept uses as a refused change staged beside it goes", async () => {
    const builder = await signedInApi(idp, "builder");
    const { apps } = builder.api;
    // An App with no version: nothing stands in for a refused change.
    const { id } = await apps.create({ name: "First" });
    const app = appIdSchema.parse(id);
    await writeDraft(
      builder,
      app,
      withFiles(notesFiles("drafted"), {
        "src/routes/index.tsx": deskSaying("Good"),
      }),
      null
    );
    const old = await keptOf(app);
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z.looseObject({}).parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", { ...kept, format: 3 });
    });
    // Its page compiles, so it is staged; its type check refuses it.
    await writeDraft(
      builder,
      app,
      {
        "src/routes/index.tsx": deskSaying("Typed").replace(
          'titles].join(", ")',
          "titles].join(1)"
        ),
      },
      null
    );
    await passed(app);
    const staged = await stagedModules(app);

    expect(
      old.modules.filter((address) => !staged.includes(address))
    ).toStrictEqual([]);
  });

  it("keeps a live query of an open frame working once nothing is kept: never failed while still being prepared, it reads again by itself and shows the build once kept", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const frame = await enteredFrame(await builder.api.apps.preview.open(app));
    const released = await loadRelease(env, app, 1);
    // What core answered the page's client so far: each push, each let-go,
    // each read, as it settles; and each failure pushed as the query's.
    let settled = 0;
    const failed: unknown[] = [];
    const transport = pageTransport(frame);
    const client = new GraspClient({
      watch: async (request, onSnapshot, onLost) =>
        await transport.watch(
          request,
          (push) => {
            settled += 1;
            const pushed = z
              .object({ result: z.looseObject({ ok: z.boolean() }) })
              .safeParse(push);
            if (pushed.success && !pushed.data.result.ok) {
              failed.push(pushed.data.result);
            }
            onSnapshot(push);
          },
          () => {
            settled += 1;
            onLost();
          }
        ),
      call: async (request) => {
        try {
          return await transport.call(request);
        } finally {
          settled += 1;
        }
      },
    });

    const titles = await withSandbox(
      { hold: "inspection" },
      async (sandbox) => {
        // As a deploy that reads no build kept leaves the preview, its
        // frame still open: nothing kept, the draft unchanged, so no
        // update comes; and its build again held at its seal, gone too.
        const seal = await runInDurableObject(
          previewOf(app),
          (_instance, state) => {
            const { run } = z
              .object({ run: z.object({ seal: z.string() }) })
              .parse(state.storage.kv.get("built"));
            state.storage.kv.delete("built");
            return run.seal;
          }
        );
        await env.FILES.delete(seal);
        await evictDurableObject(previewOf(app));
        const read = reading(
          client,
          referenceTo<Record<string, never>, string[], "query">(
            released,
            "notes.titles"
          ),
          {}
        );
        onTestFinished(() => {
          read.stop();
        });
        await sandbox.reached();
        // Answered while nothing is kept: still being prepared.
        await vi.waitFor(() => {
          expect(settled).toBeGreaterThan(0);
        }, previewLanding);
        sandbox.release();
        return read;
      }
    );

    await vi.waitFor(() => {
      const { value, error } = titles.now();
      expect({ value, error: error?.code }).toStrictEqual({
        value: [],
        error: undefined,
      });
    }, previewLanding);
    // Never pushed as a failure of the query: let go of, and followed
    // again, as nothing ran.
    expect(failed).toStrictEqual([]);
  });

  it("builds again at the next call once nothing is kept and the last build ended unchecked, and a live query of an open frame shows it once kept", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const frame = await enteredFrame(await builder.api.apps.preview.open(app));
    // Nothing kept, as after a deploy, and the build of the draft's next
    // change stopped at the compiler's limit: unchecked, not the draft's
    // own failure, and nobody building it again.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.storage.kv.delete("built");
    });
    await evictDurableObject(previewOf(app));
    await withPageCompilesStopped(
      async () =>
        await writeDraft(builder, app, {
          "src/routes/index.tsx": deskSaying("Stopped"),
        })
    );
    // The next call: still being prepared, and it starts the build, which
    // nothing else asks for.
    const called = await answer(previewOf(app).run());
    await vi.waitFor(async () => {
      await expect(
        runInDurableObject(previewOf(app), (_instance, state) => ({
          kept: state.storage.kv.get("built") !== undefined,
        }))
      ).resolves.toStrictEqual({ kept: true });
    }, previewLanding);
    const client = new GraspClient(pageTransport(frame));
    const titles = reading(
      client,
      referenceTo<Record<string, never>, string[], "query">(
        await loadRelease(env, app, 1),
        "notes.titles"
      ),
      {}
    );
    onTestFinished(() => {
      titles.stop();
    });

    await vi.waitFor(() => {
      const { value, error } = titles.now();
      expect({ value, error: error?.code }).toStrictEqual({
        value: [],
        error: undefined,
      });
    }, previewLanding);
    expect(called).toBe("page.build_slow");
  });

  it("opens nothing of a build kept in an older format: built again once", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    // A release before kept the App's version in the draft's place.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z.looseObject({}).parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", { ...kept, format: 3, fallback: true });
    });
    const opened = await apps.preview.open(app);

    expect(opened.cold).toBeTruthy();
  });

  it("builds afresh, once, a preview the release before kept whole: the page runtime in its frame takes what a draft has no sample of for a mistake", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const kept = await apps.preview.open(app);
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const built = z.looseObject({}).parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", { ...built, format: 12 });
    });
    await evictDurableObject(previewOf(app));
    const reopened = await apps.preview.open(app);
    const again = await apps.preview.open(app);

    expect({
      kept: kept.cold,
      reopened: reopened.cold,
      again: again.cold,
    }).toStrictEqual({ kept: undefined, reopened: true, again: undefined });
  });

  it("is still fixing once restarted on a build of the release before that this release refused", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const good = await apps.preview.open(app);
    const refused = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    await passedByTheReleaseBefore(app, refused);
    // This release's gate runs as the draft is checked, and refuses it.
    const checked = await previewOf(app).checked(refused);
    await evictDurableObject(previewOf(app));
    const opened = await apps.preview.open(app);

    expect({
      checked: checked.outcome,
      frame: opened.artifact === good.artifact,
      fallback: opened.fallback,
    }).toStrictEqual({ checked: "refused", frame: true, fallback: true });
  });

  it("keeps the last build that built running while the newest doesn't build, tells its pages why, and pushes the next that builds", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const good = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const broken = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });

    const opened = await apps.preview.open(app);
    const frame = await loadFrame(opened);
    const shown = await servedAll(frame, opened.refresh ?? { modules: {} });
    const asked = failedWith(await pushedBuild(builder, app, broken));
    // The last good build's frame goes (a module not as core staged it):
    // the App's version stands, built as the next open asks.
    await env.FILES.delete(frameKey(opened.artifact));
    const lost = await apps.preview.open(app);
    const fixedAt = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Fixed"),
    });
    const fixed = refreshed(await pushedBuild(builder, app, fixedAt));

    expect({
      opened: {
        revision: opened.revision,
        appVersion: opened.refresh?.appVersion,
        fallback: opened.fallback,
        says: /["`]Good ["`]/u.test(shown.code),
      },
      asked,
      lost: {
        waited: lost.cold,
        fallback: lost.fallback,
        appVersion: lost.refresh?.appVersion,
      },
      fixed: fixed.revision,
    }).toStrictEqual({
      // The draft's own last build, not the App's version.
      opened: {
        revision: good,
        appVersion: undefined,
        fallback: true,
        says: true,
      },
      asked: "page.build_failed",
      lost: { waited: true, fallback: true, appVersion: 1 },
      fixed: fixedAt,
    });
  });

  it("builds as it opens only a build nobody keeps, one whose frame went, once; opens at once after a deploy, and after a release, building nothing again", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;

    const first = await apps.preview.open(app);
    // The sweep took its frame.
    await env.FILES.delete(frameKey(first.artifact));
    const swept = await apps.preview.open(app);
    const after = await apps.preview.open(app);
    // A deploy that changes nothing of the toolchain.
    const { CF_VERSION_METADATA: version } = env;
    env.CF_VERSION_METADATA = {
      id: crypto.randomUUID(),
      tag: "",
      timestamp: "",
    };
    let deployed: PreviewBundle;
    try {
      deployed = await apps.preview.open(app);
    } finally {
      env.CF_VERSION_METADATA = version;
    }
    // A release of another compiler or kit: the last build opens as it
    // is, and nothing is built again until the draft changes.
    await releasedSince(app);
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });
    const released = await apps.preview.open(app);
    // A page that follows the draft again hears the build of the revision
    // it shows: nothing is built again.
    const rebuilt = refreshed(
      await pushedBuild(builder, app, released.revision)
    );
    const frame = await loadFrame(released);
    const builds = linesOf(logged, { event: "preview.prepare", appId: app });

    expect({
      first: first.cold,
      swept: { waited: swept.cold, frame: swept.artifact === first.artifact },
      after: after.cold,
      deployed: {
        waited: deployed.cold,
        frame: deployed.artifact === first.artifact,
      },
      released: {
        waited: released.cold,
        behind: released.behind,
        frame: released.artifact === first.artifact,
        loaded: frame?.status,
        same: rebuilt.revision === released.revision,
        builds,
      },
    }).toStrictEqual({
      first: undefined,
      swept: { waited: true, frame: true },
      after: undefined,
      deployed: { waited: undefined, frame: true },
      released: {
        waited: undefined,
        behind: undefined,
        frame: true,
        loaded: 200,
        same: true,
        builds: 0,
      },
    });
  });

  it("names what the kit's changelog added since the last good build to a refusal after a release changed the kit, and nothing while the kit is the same", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await builder.api.apps.preview.open(app);
    const broken = {
      "src/routes/index.tsx": "export default function Desk( {",
    };
    // Refused on the kit the last good build was built with.
    const sameKit = await previewOf(app).checked(
      await writeDraft(builder, app, broken)
    );
    // As a release before left it: built when the kit's changelog had
    // one entry fewer than this release's.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z.looseObject({}).parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", { ...kept, kitEntries: kitEntries - 1 });
    });
    await evictDurableObject(previewOf(app));
    // A valid page from the previous release imports hooks at the old path.
    const page = deskSaying("Fixed");
    const revision = await writeDraft(builder, app, {
      "src/routes/index.tsx": page.replace(
        "@grasp-os/sdk/app/react",
        "@grasp-os/sdk/react"
      ),
    });
    const afterRelease = await previewOf(app).checked(revision);
    const checked = await checkedDraft(env, app, revision);
    const newest = changelog
      .split(/^(?=## )/mu)
      .find((part) => part.startsWith("## "))
      ?.trim();
    const fixed = await previewOf(app).checked(
      await writeDraft(builder, app, {
        "src/routes/index.tsx": page,
      })
    );

    expect({
      sameKit: {
        outcome: sameKit.outcome,
        kitChanges: "kitChanges" in sameKit,
      },
      afterRelease: {
        outcome: afterRelease.outcome,
        kitChanges: "kitChanges" in afterRelease && afterRelease.kitChanges,
      },
      checked: checked.kitChanges,
      fixed: { outcome: fixed.outcome, kitChanges: "kitChanges" in fixed },
    }).toStrictEqual({
      sameKit: { outcome: "refused", kitChanges: false },
      // The entry this release added.
      afterRelease: { outcome: "refused", kitChanges: newest },
      checked: newest,
      fixed: { outcome: "passed", kitChanges: false },
    });
  });

  it("keeps the draft's last good build of the release before running while this release's gate refuses the draft as it was, says why, and takes the next build that passes; with that build's frame gone, opens on the App's version", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Good"),
    });
    const good = await apps.preview.open(app);
    const refused = await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // The release before passed the draft as it is and built it; this
    // release's gate refuses the same code (a kit it no longer fits).
    await passedByTheReleaseBefore(app, refused);
    // The first open after the release: the last good build at once, as
    // it is; this release's gate runs as the draft is checked.
    const released = await apps.preview.open(app);
    await previewOf(app).prepare();
    const fixing = await apps.preview.open(app);
    const frame = await loadFrame(fixing);
    const shown = await servedAll(frame, fixing.refresh ?? { modules: {} });
    const asked = failedWith(await pushedBuild(builder, app, refused));
    const checked = await previewOf(app).checked(refused);
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });
    // Restarted: what it found is gone from memory, the verdict and the
    // build kept are not. "Fixing" again, built nothing.
    await evictDurableObject(previewOf(app));
    await apps.preview.open(app);
    await previewOf(app).prepare();
    const restarted = await apps.preview.open(app);
    const restartAsked = failedWith(await pushedBuild(builder, app, refused));
    const restartBuilds = linesOf(logged, {
      event: "preview.prepare",
      appId: app,
    });
    // That build's frame goes (a module not as core staged it): the App's
    // version stands, built as the next open asks.
    await env.FILES.delete(frameKey(good.artifact));
    logged.mockClear();
    const lost = await apps.preview.open(app);
    const pageChecks = linesOf(logged, {
      event: "build.type_check",
      stage: "pages",
    });
    const fixedAt = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Fixed"),
    });
    const fixed = refreshed(await pushedBuild(builder, app, fixedAt));
    const reopened = await apps.preview.open(app);

    expect({
      released: {
        frame: released.artifact === good.artifact,
        behind: released.behind,
        waited: released.cold,
      },
      fixing: {
        frame: fixing.artifact === good.artifact,
        fallback: fixing.fallback,
        behind: fixing.behind,
        loaded: frame?.status,
        says: /["`]Good ["`]/u.test(shown.code),
      },
      asked,
      checked: checked.outcome,
      restarted: {
        frame: restarted.artifact === good.artifact,
        fallback: restarted.fallback,
        builds: restartBuilds,
        asked: restartAsked,
      },
      lost: {
        waited: lost.cold,
        fallback: lost.fallback,
        appVersion: lost.refresh?.appVersion,
      },
      pageChecks,
      fixed: fixed.revision,
      reopened: {
        revision: reopened.revision,
        fallback: reopened.fallback,
        behind: reopened.behind,
      },
    }).toStrictEqual({
      released: { frame: true, behind: undefined, waited: undefined },
      // The draft's last good build, of the release before, never the
      // App's version: the refusal is the draft's to fix.
      fixing: {
        frame: true,
        fallback: true,
        behind: undefined,
        loaded: 200,
        says: true,
      },
      asked: "page.build_failed",
      checked: "refused",
      restarted: {
        frame: true,
        fallback: true,
        builds: 0,
        asked: "page.build_failed",
      },
      lost: { waited: true, fallback: true, appVersion: 1 },
      // The version alone, gated as a draft that changes nothing is: the
      // draft's refused verdict says all of it.
      pageChecks: 1,
      fixed: fixedAt,
      reopened: { revision: fixedAt, fallback: undefined, behind: undefined },
    });
  });

  it("names what a release added to the kit's changelog to every check of a draft that changes nothing whose pages this release refuses, though its refused build is kept", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await builder.api.apps.preview.open(app);
    // The last good build, as the release before built it: when the
    // kit's changelog had one entry fewer than this release's.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z.looseObject({}).parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", { ...kept, kitEntries: kitEntries - 1 });
    });
    // A version gone live with no write of the draft, which follows it
    // changing nothing: its page compiles, and fails this release's type
    // check, so its refused build is kept all the same.
    const { version } = await commitApp(builder.api, app, {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";

const count: number = "many";

const Desk = () => <main>Released {count}</main>;

export const Route = createFileRoute("/")({ component: Desk });
`,
    });
    await forcedLive(app, version);
    const drafted = await appDraftedAt(env, app);
    await drafted.object().activated(drafted.live);
    await previewOf(app).prepare();
    const revision = await revisionOf(builder, app);
    const first = await previewOf(app).checked(revision);
    const second = await previewOf(app).checked(revision);
    const newest = changelog
      .split(/^(?=## )/mu)
      .find((part) => part.startsWith("## "))
      ?.trim();

    expect({
      first: "kitChanges" in first ? first.kitChanges : first.outcome,
      second: "kitChanges" in second ? second.kitChanges : second.outcome,
    }).toStrictEqual({ first: newest, second: newest });
  });

  it("keeps the last good build running for a draft that changes nothing while this release's gate refuses the App's version, and builds nothing again once restarted", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const good = await apps.preview.open(app);
    // A version gone live with no write of the draft, which follows it
    // changing nothing (publish.ts `followLive`).
    const { version } = await commitApp(builder.api, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    await forcedLive(app, version);
    const drafted = await appDraftedAt(env, app);
    await drafted.object().activated(drafted.live);
    await previewOf(app).prepare();
    const revision = await revisionOf(builder, app);
    // The release before passed that version and built it; this release's
    // gate refuses its page.
    await passedByTheReleaseBefore(app, revision);
    await previewOf(app).prepare();
    const fixing = await apps.preview.open(app);
    const logged = vi.spyOn(console, "info");
    onTestFinished(() => {
      logged.mockRestore();
    });
    await evictDurableObject(previewOf(app));
    await apps.preview.open(app);
    await previewOf(app).prepare();
    const restarted = await apps.preview.open(app);
    const builds = linesOf(logged, { event: "preview.prepare", appId: app });
    const checked = await previewOf(app).checked(revision);

    expect({
      fixing: {
        frame: fixing.artifact === good.artifact,
        fallback: fixing.fallback,
      },
      restarted: {
        frame: restarted.artifact === good.artifact,
        fallback: restarted.fallback,
      },
      builds,
      checked: checked.outcome,
    }).toStrictEqual({
      fixing: { frame: true, fallback: true },
      restarted: { frame: true, fallback: true },
      // Its refused verdict and the build kept say all: no gate again.
      builds: 0,
      checked: "refused",
    });
  });

  it("invalidates and rebuilds on open when a kept build is of an earlier format or release format, or its server seal no longer loads", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;

    // Seed a note so live queries against the rebuilt server code prove it runs.
    const first = await apps.preview.open(app);
    expect(first.cold).toBeUndefined();

    // 1) Pre-bump kept build (format 11, no releaseFormat / contractsFormat)
    //    pointing at an unreadable seal: discarded immediately on open.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z
        .looseObject({
          releaseFormat: z.number(),
          contractsFormat: z.number(),
          run: z.looseObject({ seal: z.string() }),
        })
        .parse(state.storage.kv.get("built"));
      const { releaseFormat: _r, contractsFormat: _c, run, ...rest } = kept;
      state.storage.kv.put("built", {
        ...rest,
        format: 11,
        run: {
          ...run,
          seal: `build-cache/draft-seal/${app}/stale-format-11.json`,
        },
      });
    });
    await evictDurableObject(previewOf(app));
    const fromOldFormat = await apps.preview.open(app);
    const titlesAfterOldFormat = await titlesOf(builder, app);

    // 2) Current format, but mismatched releaseFormat (simulating a future
    //    releaseFormatVersion bump): discarded immediately on open.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z
        .looseObject({ releaseFormat: z.number() })
        .parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", {
        ...kept,
        releaseFormat: kept.releaseFormat - 1,
      });
    });
    await evictDurableObject(previewOf(app));
    const fromOldRelease = await apps.preview.open(app);
    const titlesAfterOldRelease = await titlesOf(builder, app);

    // 3) Current format & releaseFormat, but mismatched contractsFormat:
    //    discarded immediately on open.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z
        .looseObject({ contractsFormat: z.number() })
        .parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", {
        ...kept,
        contractsFormat: kept.contractsFormat - 1,
      });
    });
    await evictDurableObject(previewOf(app));
    const fromOldContracts = await apps.preview.open(app);
    const titlesAfterOldContracts = await titlesOf(builder, app);

    // 4) Current format & release/contracts formats, but the server seal no
    //    longer loads in R2: invalidated in `#kept()` and rebuilt cleanly.
    await runInDurableObject(previewOf(app), (_instance, state) => {
      const kept = z
        .looseObject({ run: z.looseObject({ seal: z.string() }) })
        .parse(state.storage.kv.get("built"));
      state.storage.kv.put("built", {
        ...kept,
        run: {
          ...kept.run,
          seal: `build-cache/draft-seal/${app}/missing-seal.json`,
        },
      });
    });
    await evictDurableObject(previewOf(app));
    const fromMissingSeal = await apps.preview.open(app);
    const titlesAfterMissingSeal = await titlesOf(builder, app);

    expect({
      fromOldFormat: {
        cold: fromOldFormat.cold,
        titles: titlesAfterOldFormat,
      },
      fromOldRelease: {
        cold: fromOldRelease.cold,
        titles: titlesAfterOldRelease,
      },
      fromOldContracts: {
        cold: fromOldContracts.cold,
        titles: titlesAfterOldContracts,
      },
      fromMissingSeal: {
        cold: fromMissingSeal.cold,
        titles: titlesAfterMissingSeal,
      },
    }).toStrictEqual({
      fromOldFormat: { cold: true, titles: [] },
      fromOldRelease: { cold: true, titles: [] },
      fromOldContracts: { cold: true, titles: [] },
      fromMissingSeal: { cold: true, titles: [] },
    });
  });

  it("preserves the kept build when R2 throws transiently while verifying its server seal", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;

    const first = await apps.preview.open(app);
    const sealKey = await runInDurableObject(
      previewOf(app),
      (_instance, state) =>
        z
          .object({ run: z.object({ seal: z.string() }) })
          .parse(state.storage.kv.get("built")).run.seal
    );
    await evictDurableObject(previewOf(app));

    // A transient R2 I/O failure during `#kept()`'s seal verification must
    // fail the open rather than wipe the valid kept build.
    let failedDuringOutage = false;
    await withR2(
      {
        get: async (key, done) => {
          if (key === sealKey) {
            throw new Error("R2 temporarily unreachable.");
          }
          return await done();
        },
      },
      async () => {
        try {
          await apps.preview.open(app);
        } catch {
          failedDuringOutage = true;
        }
      }
    );

    const stillKept = await runInDurableObject(
      previewOf(app),
      (_instance, state) => state.storage.kv.get("built") !== undefined
    );
    // Once R2 recovers, the preserved build opens at once without rebuilding.
    const recovered = await apps.preview.open(app);
    const titles = await titlesOf(builder, app);

    expect({
      failedDuringOutage,
      stillKept,
      recoveredCold: recovered.cold,
      sameArtifact: recovered.artifact === first.artifact,
      titles,
    }).toStrictEqual({
      failedDuringOutage: true,
      stillKept: true,
      recoveredCold: undefined,
      sameArtifact: true,
      titles: [],
    });
  });
});
