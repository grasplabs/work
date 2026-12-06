import changelog from "@grasp-os/app-kit/CHANGELOG.md";
import { graphsOfModules } from "@grasp-os/compiler";
import { definitionText } from "@grasp-os/runtime/definition";
import { GraspClient } from "@grasp-os/runtime/host";
import { shownAt } from "@grasp-os/shared/chat";
import type { PreviewAt, PreviewBundle } from "@grasp-os/shared/chat";
import type { DependencyRequest } from "@grasp-os/shared/dependencies";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import type { AppVersionPush } from "@grasp-os/shared/pages";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import { checkedDraft } from "../src/agent-builds.ts";
import { appDraftedAt, draftOf, saveDraft } from "../src/app-drafted.ts";
import { loadRelease } from "../src/app-releases.ts";
import { memberOf } from "../src/auth/identity.ts";
import { eraseOwedDrafts } from "../src/draft-erasures.ts";
import { appPreview, draftWatch } from "../src/durable-objects.ts";
import { kitEntries } from "../src/kit-changes.ts";
import { appPackageModules } from "../src/packages/build.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import {
  deleteExpired,
  frameKey,
  previewAccessMs,
  previewFrame,
} from "../src/page-frame.ts";
import { sweepBuilds } from "../src/pages.ts";
import { reopenJitter } from "../src/upstream.ts";
import { sourceParts, testApp, withFiles } from "./app-definitions.ts";
import type { TestSource } from "./app-definitions.ts";
import { commitApp, release } from "./apps.ts";
import { agentWriting } from "./draft-writers.ts";
import { createIdp } from "./fake-idp.ts";
import { mockIdpWith } from "./idp.ts";
import { makeLive } from "./live-version.ts";
import { referenceTo } from "./notes-client-app.ts";
import {
  named,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import { pageTransport, reading } from "./page-client.ts";
import { loadFrame, modulePartsOf, servedAll } from "./page-frames.ts";
import type { LoadedFrame } from "./page-frames.ts";
import { partedTests } from "./parted-tests.ts";
import type { PartedTests } from "./parted-tests.ts";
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
import { startedChat } from "./started-chats.ts";

// The preview of an App's one shared draft: the draft's pages and server
// code, run for whichever builder of the App calls, with no side effects.
// These tests start from the ways it can fail: the draft's code writes to
// the App's real storage or Knowledge, calls a connection or another App,
// records a statistic, reaches the network, or reads real data it could
// show; a name a permission asked for and not granted gives the preview
// reaches what only a grant allows; a preview keeps what an earlier draft
// wrote; someone who doesn't build the App previews it; and a preview with
// nothing to show while the App has a version: before the draft's first
// write, or once its changes went.

const idp = createIdp();

type Person = Awaited<ReturnType<typeof signedInApi>>;

/** A new App of `builder`'s, released. */
const newApp = async (
  builder: Person,
  name: string,
  files: TestSource
): Promise<AppId> => {
  const { id } = await builder.api.apps.create({ name });
  await release(builder, id, files);
  return appIdSchema.parse(id);
};

/** `person` on a connection of its own: another page of theirs. */
const reconnected = async (person: Person): Promise<Person> => {
  const { core, closed } = await openRpc(person.session);
  return { ...person, core, closed, api: core.authenticate() };
};

/** What a call answered, or the code of the error it failed with. */
const answer = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    return await promise;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : String(error);
  }
};

/** The notes App's desk page, saying `word` before its titles. */
const deskSaying = (word: string): string =>
  (notesFiles("drafted").files["src/routes/index.tsx"] ?? "").replace(
    'titles.join(", ")',
    `["${word} ", ...titles].join(", ")`
  );

/**
 * Writes `changes` into the draft of `app` over version `base`, at its
 * revision now, as the agent of `person`'s chat for the App writes it,
 * the build of the preview it starts (drafts.ts `preparePreview`) left
 * running. Answers the revision written.
 */
const writeDraftNow = async (
  person: Person,
  app: AppId,
  changes: TestSource,
  base: number | null = 1
): Promise<number> => {
  const { id: chatId } = await startedChat(person, "App changes");
  const { files, definition } = sourceParts(changes);
  const now = await draftOf(env, app);
  await saveDraft(
    env,
    app,
    { ...now, base }.revision,
    {
      changes: { ...files },
      ...(definition === undefined
        ? {}
        : { definition: definitionText(definition) }),
    },
    await agentWriting(person, chatId)
  );
  return now.revision + 1;
};

/**
 * `writeDraftNow` while a test holds the build it starts: the write's wait
 * for that build (pages.ts `withinBuildWait`) cut to a moment, through the
 * build wait's own setting, so it answers the build as still being
 * checked at once rather than after the whole wait.
 */
const writeDraftWhileHeld = async (
  person: Person,
  app: AppId,
  changes: TestSource,
  base: number | null = 1
): Promise<number> => {
  env.BUILD_WAIT_MS = "50";
  try {
    return await writeDraftNow(person, app, changes, base);
  } finally {
    delete env.BUILD_WAIT_MS;
  }
};

/**
 * `writeDraftNow`, and the build of the preview it starts waited for,
 * which the test's next open then finds.
 */
const writeDraft = async (
  person: Person,
  app: AppId,
  changes: TestSource,
  base: number | null = 1
): Promise<number> => {
  const written = await writeDraftNow(person, app, changes, base);
  await previewOf(app).prepare();
  return written;
};

/** The revision of `app`'s draft now. */
const revisionOf = async (person: Person, app: AppId): Promise<number> => {
  const { revision } = await person.api.drafts.get({ kind: "app", id: app });
  return revision;
};

/**
 * A call of `notes.titles`, as the page of the App's latest version
 * names it: by its path, whatever the draft calls its functions.
 */
const titlesRequest = JSON.stringify({
  reference: { name: "notes.titles", kind: "query" },
  args: {},
});

/**
 * What a call of `notes.titles` in the preview of `app` answers: on the
 * draft as it is, whatever build the frame shows.
 */
const titlesOf = async (person: Person, app: AppId): Promise<unknown> =>
  outcome(await previewCall(person, app, titlesRequest));

/** What the calls of a frame opened on `bundle` name, as the page has them. */
const callsAt = (bundle: PreviewBundle): PreviewAt =>
  bundle.refresh === undefined ? bundle.revision : shownAt(bundle.refresh);

/** How long a test waits for what the draft's preview builds in the background. */
const previewLanding = { timeout: 60_000, interval: 100 };

/** The notes App's server code with `notes.titles` answering `title` alone. */
const titlesSaying = (title: string): string =>
  (notesFiles("drafted").files["server/notes.ts"] ?? "").replace(
    'async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title).sort()',
    `() => ${JSON.stringify([title])}`
  );

/** The notes App's server code with `notes.titles` renamed `notes.allTitles`. */
const renamedTitles = (
  notesFiles("drafted").files["server/notes.ts"] ?? ""
).replace("export const titles = query(", "export const allTitles = query(");

/** The notes App's server code, the same but for a comment: another seal. */
const resealedNotes = (): string =>
  `${notesFiles("drafted").files["server/notes.ts"] ?? ""}\n// ${crypto.randomUUID()}\n`;

/**
 * The App's preview objects as no build of core's reaches them, as if
 * each were lost on its way: a `prepare` that builds nothing, and an
 * `opened` or `prepared` that fails; the rest as they are. A test asks
 * for each build itself, on a stub taken before.
 */
const previewsNoBuildReaches = (previews: Env["APP_PREVIEWS"]) =>
  new Proxy(previews, {
    get: (target, property) => {
      const value: unknown = Reflect.get(target, property);
      if (property === "getByName" && typeof value === "function") {
        return (name: string): unknown =>
          new Proxy(Reflect.apply(value, target, [name]), {
            get: (stub, method): unknown => {
              const answered: unknown = Reflect.get(stub, method);
              if (method === "prepare" || method === "packagesApproved") {
                return async (): Promise<void> => {
                  await Promise.resolve();
                };
              }
              return method === "opened" || method === "prepared"
                ? async (): Promise<never> => {
                    await Promise.resolve();
                    throw new TypeError(`Lost on its way: ${method}`);
                  }
                : answered;
            },
          });
      }
      return typeof value === "function"
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });

/** R2 as `withHeldHead` holds it. */
interface HeldHead {
  /** Holds the first `head` of a key put since. */
  readonly arm: () => void;
  /** Answers once a `head` of `key` since `arm` was answered. */
  readonly answered: (key: string) => Promise<void>;
  /** Answers once the held `head` was asked. */
  readonly reached: () => Promise<void>;
  /** Lets the held `head` go on. */
  readonly release: () => void;
}

/** Answers once `done` holds, as the object it waits on gets on. */
const until = async (done: () => boolean): Promise<void> => {
  await vi.waitFor(
    () => {
      expect(done()).toBeTruthy();
    },
    { timeout: 120_000 }
  );
};

/**
 * Runs `test` with R2's `head`s noted, and the first of a key put since
 * `arm` held until `release`: a look whether a frame just staged still
 * is. In every isolate of the test's runtime, the preview object's
 * included; released and put back however it ends.
 */
const withHeldHead = async <T>(
  test: (r2: HeldHead) => Promise<T>
): Promise<T> => {
  const { FILES: files } = env;
  const put = new Set<string>();
  const answered = new Set<string>();
  const state = { armed: false, reached: false, released: false };
  env.FILES = new Proxy(files, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      if (property === "put") {
        return async (key: string, ...rest: unknown[]): Promise<unknown> => {
          const done: unknown = await Reflect.apply(value, target, [
            key,
            ...rest,
          ]);
          if (state.armed) {
            put.add(key);
          }
          return done;
        };
      }
      if (property === "head") {
        return async (key: string): Promise<unknown> => {
          if (put.has(key) && !state.reached) {
            state.reached = true;
            while (!state.released) {
              // oxlint-disable-next-line no-await-in-loop -- one look after the other
              await scheduler.wait(5);
            }
          }
          const head: unknown = await Reflect.apply(value, target, [key]);
          if (state.armed) {
            answered.add(key);
          }
          return head;
        };
      }
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, target, args);
    },
  });
  try {
    return await test({
      arm: () => {
        state.armed = true;
      },
      answered: async (key) => {
        await until(() => answered.has(key));
      },
      reached: async () => {
        await until(() => state.reached);
      },
      release: () => {
        state.released = true;
      },
    });
  } finally {
    state.released = true;
    env.FILES = files;
  }
};

/** A package for a page: a component on the kit's React. */
const chartPackage = async (): Promise<string> => {
  const name = named("chart");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      license: "MIT",
      exports: { ".": "./index.js" },
      peerDependencies: { react: "*" },
      peerDependenciesMeta: { react: { optional: true } },
    },
    files: {
      "index.js":
        'import { createElement } from "react";\nexport const Bars = () => createElement("svg", { "aria-label": "bars" });',
    },
  });
  return name;
};

/** The notes App's desk page, drawing the bars of package `chart`. */
const deskCharting = (chart: string): string =>
  `import { createFileRoute } from "@tanstack/react-router";
import { Bars } from ${JSON.stringify(chart)};

export const Route = createFileRoute("/")({ component: () => <Bars /> });
`;

/**
 * `packages` asked for App `app` by `builder`, and approved by them: the
 * build of the preview the approval starts left running.
 */
const approvedFor = async (
  builder: Person,
  app: AppId,
  packages: string[]
): Promise<DependencyRequest> => {
  const by = await memberOf(env, builder.userId);
  if (by === undefined) {
    throw new Error("No such member.");
  }
  const request = await resolveDependencies(env, by, {
    app,
    purpose: "Chart the notes.",
    dependencies: packages.map((name) => ({ name, range: "^1.0.0" })),
  });
  await decideDependency(env, by, request.id, {
    approved: true,
    graphHash: request.graphHash,
  });
  return request;
};

/** The approved package graphs the build `frame` runs bundles, by its modules' names. */
const graphsOf = (frame: LoadedFrame | null): string[] =>
  graphsOfModules(Object.keys(frame?.addresses ?? {}));

/** How many objects R2 holds under `prefix`. */
const left = async (prefix: string): Promise<number> => {
  const listed = await env.FILES.list({ prefix });
  return listed.objects.length;
};

/**
 * Package `chart`'s approval `request` revoked as malware by a rescan
 * whose build of the App's preview never reached it: the preview never
 * hears of it.
 */
const revokeUnheard = async (
  chart: string,
  request: DependencyRequest
): Promise<void> => {
  const { APP_PREVIEWS: previews } = env;
  env.APP_PREVIEWS = previewsNoBuildReaches(previews);
  try {
    await reportToOsv(chart, "1.0.0", "MAL-2026-50101");
    await rescannedUntil(request.id, rescanDue());
  } finally {
    env.APP_PREVIEWS = previews;
  }
};

/**
 * `app`'s preview as a release left it: its verdicts the release before's,
 * none for this one, and its object restarted by the deploy.
 */
const releasedSince = async (app: AppId): Promise<void> => {
  await runInDurableObject(previewOf(app), (_instance, state) => {
    state.storage.sql.exec("DELETE FROM gate_results");
  });
  await evictDurableObject(previewOf(app));
};

/** How many lines `logged` logged with every field of `fields`, as `log` writes them. */
const linesOf = (
  logged: { mock: { calls: unknown[][] } },
  fields: Record<string, string>
): number => {
  const line = z.object(
    Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, z.literal(value)])
    )
  );
  return logged.mock.calls.filter(
    ([written]) => line.safeParse(written).success
  ).length;
};

/**
 * `writeDraftWhileHeld` with the compiler stopped at its limit until the
 * build it starts of `app` stopped there, then `whileStopped`: what a pass
 * then pauses to build again while a page follows.
 */
const writeStopped = async (
  person: Person,
  app: AppId,
  changes: TestSource,
  {
    base = 1,
    whileStopped,
  }: { base?: number | null; whileStopped?: () => Promise<void> } = {}
): Promise<number> => {
  const logged = vi.spyOn(console, "info");
  try {
    return await withPageCompilesStopped(async () => {
      const at = await writeDraftWhileHeld(person, app, changes, base);
      await vi.waitFor(() => {
        expect(
          linesOf(logged, {
            event: "preview.prepare",
            outcome: "unchecked",
            appId: app,
          })
        ).toBeGreaterThan(0);
      });
      await whileStopped?.();
      return at;
    });
  } finally {
    logged.mockRestore();
  }
};

/**
 * The draft of `app` at `revision` as the release before left it: passed
 * by that release's gate and built, the build kept the last good one, and
 * the object restarted by the deploy. This release has judged nothing of
 * it: a verdict of the release before is none for this one.
 */
const passedByTheReleaseBefore = async (
  app: AppId,
  revision: number
): Promise<void> => {
  await runInDurableObject(previewOf(app), (_instance, state) => {
    const kept = z.looseObject({}).parse(state.storage.kv.get("built"));
    state.storage.kv.put("built", { ...kept, revision });
  });
  await releasedSince(app);
};

const day = 24 * 60 * 60 * 1000;

/** The build `app`'s preview keeps: its frame's artifact and App modules' addresses. */
const keptOf = async (
  app: AppId
): Promise<{ artifact: string; modules: string[] }> => {
  const kept = await runInDurableObject(previewOf(app), (_instance, state) =>
    state.storage.kv.get("built")
  );
  const { artifact, refresh } = z
    .object({
      artifact: z.string(),
      refresh: z.object({ modules: z.record(z.string(), z.number()) }),
    })
    .parse(kept);
  return { artifact, modules: Object.keys(refresh.modules).toSorted() };
};

/** The builds `app`'s preview let go of and hasn't deleted yet: each one's App modules' addresses. */
const letGoOf = async (app: AppId): Promise<string[][]> => {
  const noted = await runInDurableObject(previewOf(app), (_instance, state) =>
    state.storage.kv.get("let-go")
  );
  return (
    z
      .array(z.object({ modules: z.array(z.string()) }))
      .optional()
      .parse(noted)
      ?.map(({ modules }) => modules) ?? []
  );
};

/** The modules staged in `app`'s preview's scope, by address. */
const stagedModules = async (app: AppId): Promise<string[]> => {
  const { scope } = await previewFrame(app, "", { updates: true });
  const prefix = `page-modules/${scope}/`;
  const listed = await env.FILES.list({ prefix });
  return listed.objects
    .map(({ key }) => key.slice(prefix.length).replace(/\.js$/u, ""))
    .toSorted();
};

/** Whether the manifest of the frame of `artifact` is staged. */
const manifestStaged = async (artifact: string): Promise<boolean> =>
  (await env.FILES.head(frameKey(artifact))) !== null;

/** What `run` answers with core's clock at `at`. */
const atClock = async <T>(at: number, run: () => Promise<T>): Promise<T> => {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
};

/**
 * Runs the clock's sweep of staged frames (page-frame.ts
 * `sweepPageFrames`) over everything it reads, as of `at`.
 */
const sweptAllAt = async (at: Date): Promise<void> => {
  for (const prefix of ["page-frames/", "page-modules/"]) {
    let cursor: string | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- one page after another, as the sweep reads them
      const listed = await env.FILES.list({
        prefix,
        include: ["customMetadata"],
        ...(cursor === undefined ? {} : { cursor }),
      });
      // oxlint-disable-next-line no-await-in-loop -- see above
      await deleteExpired(env, listed.objects, at);
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor !== undefined);
  }
};

/**
 * R2 as `hooks` answer its puts, gets, heads and deletes, each given the call R2 would
 * make (`done`), in every isolate of the test's runtime, the preview
 * object's included; put back however `run` ends.
 */
const withR2 = async <T>(
  hooks: {
    put?: (key: string, done: () => Promise<unknown>) => Promise<unknown>;
    get?: (key: string, done: () => Promise<unknown>) => Promise<unknown>;
    head?: (key: string, done: () => Promise<unknown>) => Promise<unknown>;
    delete?: (done: () => Promise<unknown>) => Promise<unknown>;
  },
  run: () => Promise<T>
): Promise<T> => {
  const { FILES: files } = env;
  env.FILES = new Proxy(files, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      const done = (args: unknown[]) => async (): Promise<unknown> =>
        await Promise.resolve(Reflect.apply(value, target, args));
      if (property === "put" && hooks.put !== undefined) {
        const { put } = hooks;
        return async (...args: unknown[]): Promise<unknown> =>
          await put(String(args[0]), done(args));
      }
      if (property === "get" && hooks.get !== undefined) {
        const { get } = hooks;
        return async (...args: unknown[]): Promise<unknown> =>
          await get(String(args[0]), done(args));
      }
      if (property === "head" && hooks.head !== undefined) {
        const { head } = hooks;
        return async (...args: unknown[]): Promise<unknown> =>
          await head(String(args[0]), done(args));
      }
      if (property === "delete" && hooks.delete !== undefined) {
        const { delete: deleted } = hooks;
        return async (...args: unknown[]): Promise<unknown> =>
          await deleted(done(args));
      }
      return (...args: unknown[]): unknown =>
        Reflect.apply(value, target, args);
    },
  });
  try {
    return await run();
  } finally {
    env.FILES = files;
  }
};

/** R2 out of reach for deletes, as long as `run` runs. */
const unreachableDeletes = {
  delete: async (): Promise<never> => {
    await Promise.resolve();
    throw new Error("R2 is out of reach.");
  },
};

/**
 * A pass of `app`'s preview, and what runs after it: a second ask waits
 * for the first pass's deletes (app-preview.ts `#deleteLetGo`).
 */
const passed = async (app: AppId): Promise<void> => {
  await previewOf(app).prepare();
  await previewOf(app).prepare();
};

/** A page of `count` parts, each a module of its own, the one at `changed` saying so. */
const partsFiles = (count: number, changed = -1): Record<string, string> => ({
  ...Object.fromEntries(
    Array.from({ length: count }, (_, at) => [
      `src/parts/part${at}.tsx`,
      `export const Part${at} = () => <p>Part ${at}${at === changed ? " changed" : ""}</p>;\n`,
    ])
  ),
  "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
${Array.from({ length: count }, (_, at) => `import { Part${at} } from "../parts/part${at}.tsx";`).join("\n")}

const Desk = () => (
  <main>
${Array.from({ length: count }, (_, at) => `    <Part${at} />`).join("\n")}
  </main>
);

export const Route = createFileRoute("/")({ component: Desk });
`,
});

/** The run's tests, written once, its parts' files each running part of them (parted-tests.ts). */
export const appPreviewTests: PartedTests = ({ describe, it }) => {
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
      await runInDurableObject(draftWatch(env, subject), (_instance, state) => {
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
      const leftWatching: number[] = [];
      const later: number[] = [];
      const subscription = await builder.api.drafts.watch(
        subject,
        revisionsInto(leftWatching)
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
      expect(leftWatching.length <= 1).toBeTruthy();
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
      const { revision } = await builder.api.drafts.get({
        kind: "app",
        id: app,
      });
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
        "server/notes.ts":
          notesFiles("released").files["server/notes.ts"] ?? "",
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
        "server/notes.ts":
          notesFiles("released").files["server/notes.ts"] ?? "",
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
          name: "Notes",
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
          permissions: ["permission.ai({ maxOutputTokens: 100 })"],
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
        async (onVersion) =>
          await builder.api.pages.watchVersion(app, onVersion)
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
      const first = await builder.api.versions.files(
        { kind: "app", id: app },
        1
      );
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
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE app_versions SET status = 'published' WHERE app_id = ? AND version = ?"
        ).bind(app, version),
        env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
          version,
          app
        ),
      ]);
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
            name: "Notes",
            tables: {
              notes: {
                fields: {
                  title: "v.string().min(1).max(200)",
                  body: "v.string()",
                },
                access: { read: "appMembers", write: "appMembers" },
              },
            },
            permissions: ["permission.ai({ maxOutputTokens: 100 })"],
          },
          {
            ...released.files,
            "server/notes.ts": (
              released.files["server/notes.ts"] ?? ""
            ).replace(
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
            .object({
              artifact: z.string(),
              run: z.object({ seal: z.string() }),
            })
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

    it("deletes a replaced build once no frame handed it can load it, not before, only what the build kept doesn't use, and again after a delete that failed", async () => {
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
      const replaced = Date.now();
      const justBefore = await atClock(
        replaced + previewAccessMs - 1000,
        async () => {
          await passed(app);
          return await manifestStaged(alpha.artifact);
        }
      );
      const failed = await withR2(
        unreachableDeletes,
        async () =>
          await atClock(replaced + previewAccessMs + 1000, async () => {
            await passed(app);
            const notes = await letGoOf(app);
            return {
              manifest: await manifestStaged(alpha.artifact),
              noted: notes.length,
            };
          })
      );
      // The next pass tries again.
      await atClock(replaced + previewAccessMs + 2000, async () => {
        await passed(app);
      });
      const opened = await apps.preview.open(app);
      const frame = await loadFrame(opened);

      expect({
        shared: alpha.modules.some((address) => beta.modules.includes(address)),
        justBefore,
        failed,
        deleted: {
          manifest: await manifestStaged(alpha.artifact),
          staged: await stagedModules(app),
          noted: await letGoOf(app),
        },
        opened: {
          frame: opened.artifact === beta.artifact,
          loaded: frame?.status,
        },
      }).toStrictEqual({
        shared: true,
        justBefore: true,
        failed: { manifest: true, noted },
        // The modules the kept build shares with it stay.
        deleted: { manifest: false, staged: beta.modules, noted: [] },
        opened: { frame: true, loaded: 200 },
      });
    });

    it("notes of each replaced build only the modules the build kept doesn't use, so many changes keep its notes small and the preview current", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await newApp(
        builder,
        "Parts",
        testApp({ name: "Parts" }, partsFiles(60))
      );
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
      await approvedFor(builder, app, [await chartPackage()]);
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
      await approvedFor(builder, app, [await chartPackage()]);
      await previewOf(app).prepare();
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
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE app_versions SET status = 'published' WHERE app_id = ? AND version = ?"
        ).bind(app, version),
        env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
          version,
          app
        ),
      ]);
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
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE app_versions SET status = 'published' WHERE app_id = ? AND version = ?"
        ).bind(app, version),
        env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
          version,
          app
        ),
      ]);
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
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE app_versions SET status = 'published' WHERE app_id = ? AND version = ?"
        ).bind(app, version),
        env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
          version,
          app
        ),
      ]);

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
      await writeDraft(
        builder,
        app,
        testApp({ name: "Notes" }, notesFiles("released").files)
      );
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
      const { lease } = await builder.api.apps.preview.open(app);
      if (lease === undefined) {
        throw new Error("The preview opened with no lease.");
      }
      const released = await loadRelease(env, app, 1);
      // What core answered the page's client so far: each push, each let-go,
      // each read, as it settles; and each failure pushed as the query's.
      let settled = 0;
      const failed: unknown[] = [];
      const transport = pageTransport({ app, lease }, builder.api.pages);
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
      const { lease } = await builder.api.apps.preview.open(app);
      if (lease === undefined) {
        throw new Error("The preview opened with no lease.");
      }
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
      const client = new GraspClient(
        pageTransport({ app, lease }, builder.api.pages)
      );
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
      const builds = linesOf(logged, { event: "preview.prepare" });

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

    it("pushes an open frame, and hands a new open, nothing of a build that bundles a package revoked by a rescan whose build of the preview was lost: the draft is built again", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { apps } = builder.api;
      const chart = await chartPackage();
      const request = await approvedFor(builder, app, [chart]);
      const charted = await writeDraft(builder, app, {
        "src/routes/index.tsx": deskCharting(chart),
      });
      const opened = await apps.preview.open(app);
      const bundled = graphsOf(await loadFrame(opened));
      await revokeUnheard(chart, request);
      // A new open finds the build no longer approved, and builds the
      // draft again: the open frame is told how that went.
      const reopened = await apps.preview.open(app);
      const updated = failedWith(await pushedBuild(builder, app, charted));

      expect({
        opened: { revision: opened.revision, bundled },
        updated,
        reopened: {
          fallback: reopened.fallback,
          appVersion: reopened.refresh?.appVersion,
          bundled: graphsOf(await loadFrame(reopened)),
        },
      }).toStrictEqual({
        opened: { revision: charted, bundled: [request.graphHash] },
        // Its page imports what is no longer approved: it doesn't build.
        updated: "page.build_failed",
        // Nothing of it opens: the App's version, "fixing", bundling none.
        reopened: { fallback: true, appVersion: 1, bundled: [] },
      });
    });

    it("never answers a check with a verdict built against approvals since changed by a rescan whose build of the preview was lost: built again", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const chart = await chartPackage();
      const request = await approvedFor(builder, app, [chart]);
      const charted = await writeDraft(builder, app, {
        "src/routes/index.tsx": deskCharting(chart),
      });
      const approved = await previewOf(app).checked(charted);
      await revokeUnheard(chart, request);
      const revoked = await previewOf(app).checked(charted);

      expect({
        approved: approved.outcome,
        revoked: revoked.outcome,
      }).toStrictEqual({
        approved: "passed",
        // Its page imports what is no longer approved: it doesn't build.
        revoked: "refused",
      });
    });

    it("builds the draft again when the App's approved packages change under the same revision: an approval, and a rescan's revocation as malware", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { apps } = builder.api;
      const chart = await chartPackage();
      const charted = await writeDraft(builder, app, {
        "src/routes/index.tsx": deskCharting(chart),
      });
      const unapproved = await apps.preview.open(app);
      const request = await approvedFor(builder, app, [chart]);
      // The build the approval started (packages/requests.ts), waited for.
      await previewOf(app).prepare();
      const approved = await apps.preview.open(app);
      await reportToOsv(chart, "1.0.0", "MAL-2026-50102");
      await rescannedUntil(request.id, rescanDue());
      // The build the revocation started (packages/rescan.ts), waited for.
      await previewOf(app).prepare();
      // The build that bundles it no longer opens: the App's version does,
      // "fixing", the draft importing what is no longer approved.
      const revoked = await apps.preview.open(app);

      expect({
        unapproved: {
          fallback: unapproved.fallback,
          appVersion: unapproved.refresh?.appVersion,
        },
        approved: {
          revision: approved.revision,
          fallback: approved.fallback,
          waited: approved.cold,
        },
        revoked: {
          fallback: revoked.fallback,
          appVersion: revoked.refresh?.appVersion,
        },
      }).toStrictEqual({
        unapproved: { fallback: true, appVersion: 1 },
        // Built as the approval came, not as it opened.
        approved: { revision: charted, fallback: undefined, waited: undefined },
        revoked: { fallback: true, appVersion: 1 },
      });
    });

    it("keeps nothing of a build under way as the App's approved packages change: the build after it builds again, with the packages approved now", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { apps } = builder.api;
      const [chart, more] = [await chartPackage(), await chartPackage()];
      // Its stub, before the preview objects are wrapped below.
      const preview = previewOf(app);
      const { APP_PREVIEWS: previews } = env;
      // The writes' and approvals' own builds of the preview reach nothing:
      // the test asks for each as the race needs it.
      env.APP_PREVIEWS = previewsNoBuildReaches(previews);
      let first: DependencyRequest;
      let second: DependencyRequest | undefined;
      let answered: { outcome: unknown; waited: boolean } | undefined;
      try {
        first = await approvedFor(builder, app, [chart]);
        // Its server code's packages built already, which take nothing of
        // either: the first package build of the draft's build is its pages'.
        await appPackageModules(env, app, "worker", {});
        await withSandbox({ hold: "package build" }, async (sandbox) => {
          // The write's own build of the draft, its gate, held as it builds
          // the packages its pages import: it read the App's approval as it
          // was. The write waits for it.
          const writing = writeDraftNow(builder, app, {
            "src/routes/index.tsx": deskCharting(chart),
          });
          await sandbox.reached();
          // An ask that joins it.
          const building = preview.prepare();
          second = await approvedFor(builder, app, [chart, more]);
          // What the approval tells the preview, and a call after it on the
          // same stub, answered once the object heard it.
          const told = preview.prepare({ packages: true });
          await preview.reports(0, 0);
          sandbox.release();
          await writing;
          // The ask before the change is answered by the build after it,
          // which kept what it built: an open then waits for nothing.
          const said = await building;
          const { waited } = await preview.opened();
          answered = { outcome: said?.line.outcome, waited };
          await told;
        });
      } finally {
        env.APP_PREVIEWS = previews;
      }
      const opened = await apps.preview.open(app);

      expect({
        graphs: first.graphHash === second?.graphHash,
        bundled: graphsOf(await loadFrame(opened)),
        waited: opened.cold,
        answered,
      }).toStrictEqual({
        graphs: false,
        bundled: [second?.graphHash],
        waited: undefined,
        answered: { outcome: "passed", waited: false },
      });
    });

    it("answers what waits for a build under way as the App's approved packages change with the build after it: a package revoked as malware as the write built refuses the write", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const chart = await chartPackage();
      // Its stub, before the preview objects are wrapped below.
      const preview = previewOf(app);
      const { APP_PREVIEWS: previews } = env;
      // The approval's and the rescan's own builds of the preview reach
      // nothing: the test asks for each as the race needs it.
      env.APP_PREVIEWS = previewsNoBuildReaches(previews);
      let gated: unknown;
      let said: unknown;
      try {
        const request = await approvedFor(builder, app, [chart]);
        // Its server code's packages built already, which take nothing of
        // it: the first package build of the draft's build is its pages'.
        await appPackageModules(env, app, "worker", {});
        await withSandbox({ hold: "package build" }, async (sandbox) => {
          // The write's own build of the draft, its gate, held as it builds
          // the package its pages import, approved as it read it. The write
          // waits for it, as does the check of its revision.
          const writing = writeDraftNow(builder, app, {
            "src/routes/index.tsx": deskCharting(chart),
          });
          await sandbox.reached();
          const written = await revisionOf(builder, app);
          const checking = preview.checked(written);
          await reportToOsv(chart, "1.0.0", "MAL-2026-50103");
          await rescannedUntil(request.id, rescanDue());
          // What the rescan tells the preview, after the check on the same
          // stub, answered once the object heard it.
          const told = preview.prepare({ packages: true });
          await preview.reports(0, 0);
          sandbox.release();
          await writing;
          const checked = await checking;
          const prepared = await told;
          gated = checked.outcome;
          said = prepared?.answer.outcome;
        });
      } finally {
        env.APP_PREVIEWS = previews;
      }

      // Never the verdict of the build the revocation overtook.
      expect({ gated, said }).toStrictEqual({
        gated: "refused",
        said: "refused",
      });
    });

    it("answers a pass asked for as a build ran with the build after a change of the App's approved packages that came as that build looked at its frame, never the one it dropped", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      await builder.api.apps.preview.open(app);
      const preview = previewOf(app);
      let written = 0;
      const { taken, said } = await withSandbox(
        { hold: "inspection" },
        async (sandbox) =>
          await withHeldHead(async (r2) => {
            // The write, its own build of the draft (the App's object's, its
            // gate, which the write waits for) held at the inspection of its
            // server code.
            const writing = writeDraftNow(builder, app, {
              "src/routes/index.tsx": deskSaying("Newest"),
              "server/notes.ts": resealedNotes(),
            });
            await sandbox.reached();
            written = await revisionOf(builder, app);
            r2.arm();
            // A pass asked for while it runs: it joins the build under way.
            const asked = preview.prepare();
            await preview.reports(0, 0);
            sandbox.release();
            // Once that build staged its frame, it looks whether the frame
            // is staged, to tell the pages: the packages change as it looks.
            await r2.reached();
            const told = preview.prepare({ packages: true });
            await preview.reports(0, 0);
            r2.release();
            await writing;
            return { taken: await asked, said: await told };
          })
      );

      // The build after the change, never the one it dropped.
      expect({
        taken: [taken?.answer.revision, taken?.line.outcome],
        said: said?.line.outcome,
      }).toStrictEqual({ taken: [written, "passed"], said: "passed" });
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
      const revision = await writeDraft(builder, app, {
        "src/routes/index.tsx": "export default function Desk( {\n",
      });
      const afterRelease = await previewOf(app).checked(revision);
      const checked = await checkedDraft(env, app, revision);
      const newest = changelog
        .split(/^(?=## )/mu)
        .find((part) => part.startsWith("## "))
        ?.trim();
      const fixed = await previewOf(app).checked(
        await writeDraft(builder, app, {
          "src/routes/index.tsx": deskSaying("Fixed"),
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
      const restartBuilds = linesOf(logged, { event: "preview.prepare" });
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
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE app_versions SET status = 'published' WHERE app_id = ? AND version = ?"
        ).bind(app, version),
        env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
          version,
          app
        ),
      ]);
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
      await env.DB.batch([
        env.DB.prepare(
          "UPDATE app_versions SET status = 'published' WHERE app_id = ? AND version = ?"
        ).bind(app, version),
        env.DB.prepare("UPDATE apps SET current_version = ? WHERE id = ?").bind(
          version,
          app
        ),
      ]);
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
      const builds = linesOf(logged, { event: "preview.prepare" });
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

    it("builds again a draft whose pages the compiler was stopped on at a limit right after a release, never pinning the App's version, or a failure, in its place", async () => {
      const builder = await signedInApi(idp, "builder");
      const { apps } = builder.api;
      // An App with a version: its preview of that version built once.
      const versioned = await notesApp(builder);
      await apps.preview.open(versioned);
      await writeDraft(builder, versioned, {
        "src/routes/index.tsx": deskSaying("Good"),
      });
      await releasedSince(versioned);
      const better = await withPageCompilesStopped(
        async () =>
          await writeDraft(builder, versioned, {
            "src/routes/index.tsx": deskSaying("Better"),
          })
      );
      // Opened after the stop: the last build, while the draft builds again.
      const stopped = await apps.preview.open(versioned);
      await previewOf(versioned).prepare();
      const built = await apps.preview.open(versioned);

      // An App with no version.
      const { id } = await apps.create({ name: "First" });
      const fresh = appIdSchema.parse(id);
      await writeDraft(builder, fresh, notesFiles("drafted"), null);
      await releasedSince(fresh);
      // A page follows it, as an open preview does: the build stopped at a
      // limit is built again by itself, and the page told that one.
      const following = await followBuilds(builder, fresh);
      const first = await writeStopped(
        builder,
        fresh,
        { "src/routes/index.tsx": deskSaying("First") },
        { base: null }
      );
      const asked = refreshed(await following.at(first));
      await following.release();
      const opened = await apps.preview.open(fresh);

      expect({
        versioned: {
          stopped: {
            fallback: stopped.fallback,
            behind: stopped.behind,
            appVersion: stopped.refresh?.appVersion,
          },
          built: {
            revision: built.refresh?.revision,
            fallback: built.fallback,
            behind: built.behind,
            appVersion: built.refresh?.appVersion,
          },
        },
        fresh: {
          asked: asked.revision,
          opened: { revision: opened.refresh?.revision, behind: opened.behind },
        },
      }).toStrictEqual({
        versioned: {
          stopped: { fallback: undefined, behind: true, appVersion: undefined },
          built: {
            revision: better,
            fallback: undefined,
            behind: undefined,
            appVersion: undefined,
          },
        },
        fresh: {
          asked: first,
          opened: { revision: first, behind: undefined },
        },
      });
    });

    it("builds again a write whose build a restart lost, once a page follows the draft again, and pushes it there", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const written = await withSandbox(
        { hold: "inspection" },
        async (sandbox) => {
          // The write's build, held at the inspection of its server code.
          const at = await writeDraftWhileHeld(builder, app, {
            "src/routes/index.tsx": deskSaying("Lost"),
            "server/notes.ts": resealedNotes(),
          });
          await sandbox.reached();
          // Restarted with it under way: what the object told last is the
          // write's revision alone.
          await runInDurableObject(previewOf(app), (_instance, state) => {
            state.abort("Restarted by the test");
          }).catch(() => {
            // Aborting fails the call that aborted: that is the restart.
          });
          sandbox.release();
          return at;
        }
      );

      // The page follows again, as it does once its socket went.
      const pushed = refreshed(await pushedBuild(builder, app, written));
      expect(pushed.revision).toBe(written);
    });

    it("builds again a build stopped at a limit that a restart lost the retry of, with the page still following, and pushes it", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const following = await followBuilds(builder, app);
      // Its build stopped, so its pass pauses before building it again;
      // restarted in the pause, which closes the page's socket: the page
      // follows again.
      const stopped = await writeStopped(
        builder,
        app,
        { "src/routes/index.tsx": deskSaying("Stopped") },
        {
          whileStopped: async () => {
            await runInDurableObject(previewOf(app), (_instance, state) => {
              state.abort("Restarted by the test");
            }).catch(() => {
              // Aborting fails the call that aborted: that is the restart.
            });
          },
        }
      );

      const pushed = refreshed(await following.at(stopped));
      await following.release();
      expect(pushed.revision).toBe(stopped);
    });

    it("tells the page a build keeps stopping at a limit only once it was built again a few times, each after a longer pause", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const following = await followBuilds(builder, app);
      const logged = vi.spyOn(console, "info");
      onTestFinished(() => {
        logged.mockRestore();
      });
      const { pushed, builds } = await withPageCompilesStopped(async () => {
        const stopped = await writeDraftNow(builder, app, {
          "src/routes/index.tsx": deskSaying("Stopped"),
        });
        const told = await following.at(stopped);
        return {
          pushed: told,
          builds: linesOf(logged, {
            event: "preview.prepare",
            outcome: "unchecked",
            appId: app,
          }),
        };
      });
      await following.release();
      // What the write's check asked for meanwhile, built and settled.
      await previewOf(app).prepare();

      expect({
        pushed: failedWith(pushed),
        // The write's build, and three more.
        builds,
      }).toStrictEqual({ pushed: "page.build_slow", builds: 4 });
    });

    it("builds a stopped build again once for every page, another page following in its pause hearing how it ended", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const first = await followBuilds(builder, app);
      const logged = vi.spyOn(console, "info");
      onTestFinished(() => {
        logged.mockRestore();
      });
      const builds = await withPageCompilesStopped(async () => {
        const stopped = await writeDraftNow(builder, app, {
          "src/routes/index.tsx": deskSaying("Stopped"),
        });
        // In the pause before it is built again, another page follows.
        const second = await followBuilds(builder, app);
        const told = failedWith(await second.at(stopped));
        await first.release();
        await second.release();
        await vi.waitFor(async () => {
          await expect(
            runInDurableObject(
              previewOf(app),
              (_instance, state) => state.getWebSockets().length
            )
          ).resolves.toBe(0);
        });
        // Settled, nobody following: one more build, built once.
        await previewOf(app).prepare();
        return {
          told,
          count: linesOf(logged, {
            event: "preview.prepare",
            outcome: "unchecked",
            appId: app,
          }),
        };
      });

      // The write's build and three more, then the one asked for.
      expect(builds).toStrictEqual({ told: "page.build_slow", count: 5 });
    });

    it("answers a write whose build stopped at a limit once that build ended, never waiting out the pauses before it is built again", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const following = await followBuilds(builder, app);
      const logged = vi.spyOn(console, "info");
      onTestFinished(() => {
        logged.mockRestore();
      });
      const { stopped, builtBefore } = await withPageCompilesStopped(
        async () => {
          const at = await writeDraftNow(builder, app, {
            "src/routes/index.tsx": deskSaying("Stopped"),
          });
          return {
            stopped: at,
            builtBefore: linesOf(logged, {
              event: "preview.prepare",
              appId: app,
            }),
          };
        }
      );
      // Its pass builds it again once the pause is over, the compiler back.
      const pushed = refreshed(await following.at(stopped));
      await following.release();

      expect({ builtBefore, pushed: pushed.revision }).toStrictEqual({
        builtBefore: 1,
        pushed: stopped,
      });
    });

    it("pushes a newer write's build while the write before it waits to be built again, and nothing of that one after", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const following = await followBuilds(builder, app);
      // Its build stopped: its pass pauses before building it again.
      const stopped = await writeStopped(builder, app, {
        "src/routes/index.tsx": deskSaying("Stopped"),
      });
      // A newer write ends the pause at once.
      const newer = await writeDraft(builder, app, {
        "src/routes/index.tsx": deskSaying("Newer"),
      });
      const pushed = refreshed(await following.at(newer));
      // The pass after it, settled.
      await previewOf(app).prepare();
      await following.release();

      expect({
        pushed: pushed.revision,
        since: following.told
          .filter(({ revision }) => revision >= stopped)
          .map(({ revision, preview }) => [
            revision,
            "failed" in preview ? preview.failed : preview.refresh.revision,
          ]),
      }).toStrictEqual({ pushed: newer, since: [[newer, newer]] });
    });

    it("is removed with its App without waiting long for a build under way, which keeps nothing and leaves none of its code staged once the clock tried again", async () => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const { apps } = builder.api;
      const opened = await apps.preview.open(app);
      const frame = await loadFrame(opened);
      const { scope } = modulePartsOf(frame?.page.entry ?? "");
      // Every frame staged from here on, the held build's among them.
      const staged: string[] = [];
      await withR2(
        {
          put: async (key, done) => {
            if (key.startsWith("page-frames/")) {
              staged.push(key);
            }
            return await done();
          },
        },
        async () => {
          await withSandbox({ hold: "inspection" }, async (sandbox) => {
            // A change whose build waits on its seal, held at the inspection.
            const writing = writeDraftNow(builder, app, {
              "src/routes/index.tsx": deskSaying("Late"),
              "server/notes.ts": resealedNotes(),
            });
            await sandbox.reached();
            await apps.archive(app);
            // Answers while the build is held: past a while, the rest is the
            // clock's.
            await apps.remove(app);
            sandbox.release();
            await writing;
          });
          // The build under way, once it ended, and the clock's next try.
          await previewOf(app).prepare();
          await eraseOwedDrafts(env);
        }
      );
      const framesLeft = await Promise.all(
        staged.map(async (key) => (await env.FILES.head(key)) !== null)
      );
      // What its gate kept in the App's object: none of the App's code.
      const kept = await runInDurableObject(
        previewOf(app),
        (_instance, state) =>
          state.storage.sql
            .exec<{ rows: number }>(
              "SELECT (SELECT count(*) FROM build_records) + (SELECT count(*) FROM gate_results) AS rows"
            )
            .one().rows
      );

      expect({
        staged: await left(`page-modules/${scope}/`),
        // Its frames' manifests too, which no age takes: the held build's
        // among them.
        manifest: await manifestStaged(opened.artifact),
        frames: { staged: staged.length > 0, left: framesLeft.includes(true) },
        sealed: await left(`build-cache/draft-seal/${app}/`),
        kept,
      }).toStrictEqual({
        staged: 0,
        manifest: false,
        frames: { staged: true, left: false },
        sealed: 0,
        kept: 0,
      });
    });
  });
};

/**
 * The part of the run's tests the file `file` (its `import.meta.url`)
 * names, app-preview-<part>-of-<parts>.test.ts, with the hooks every file of
 * the run registers for itself.
 */
export const appPreviewFile = (file: string): void => {
  mockIdpWith(idp);
  partedTests(file, appPreviewTests);
};
