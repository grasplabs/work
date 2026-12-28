import { definitionText } from "@grasp-os/runtime/definition";
import type { DependencyRequest } from "@grasp-os/shared/dependencies";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { shownAt } from "@grasp-os/shared/previews";
import type { PreviewAt, PreviewBundle } from "@grasp-os/shared/previews";
import { evictDurableObject, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, vi } from "vite-plus/test";
import { z } from "zod";

import { draftOf, saveDraft } from "../src/apps/drafts/drafted.ts";
import { frameKey, previewScope } from "../src/apps/pages/frame/staged.ts";
import { deleteExpired } from "../src/apps/pages/frame/staging.ts";
import { memberOf } from "../src/auth/identity.ts";
import { decideDependency } from "../src/packages/requests.ts";
import { resolveDependencies } from "../src/packages/resolve.ts";
import { sourceParts } from "./app-definitions.ts";
import type { TestSource } from "./app-definitions.ts";
import { release } from "./apps.ts";
import { agentWriting } from "./draft-writers.ts";
import { createIdp } from "./fake-idp.ts";
import {
  named,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import type { LoadedFrame } from "./page-frames.ts";
import { notesFiles } from "./preview-drafts.ts";
import { outcome, previewCall, previewOf } from "./previews.ts";
import { withPageCompilesStopped } from "./sandbox-holds.ts";
import type { signedInApi } from "./sign-in.ts";
import { openRpc } from "./sign-in.ts";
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

export const idp = createIdp();

export type Person = Awaited<ReturnType<typeof signedInApi>>;

/** A new App of `builder`'s, released. */
export const newApp = async (
  builder: Person,
  name: string,
  files: TestSource
): Promise<AppId> => {
  const { id } = await builder.api.apps.create({ name });
  await release(builder, id, files);
  return appIdSchema.parse(id);
};

/** `person` on a connection of its own: another page of theirs. */
export const reconnected = async (person: Person): Promise<Person> => {
  const { core, closed } = await openRpc(person.session);
  return { ...person, core, closed, api: core.authenticate() };
};

/** What a call answered, or the code of the error it failed with. */
export const answer = async (promise: Promise<unknown>): Promise<unknown> => {
  try {
    return await promise;
  } catch (error) {
    return typeof error === "object" && error !== null && "code" in error
      ? error.code
      : String(error);
  }
};

/** The notes App's desk page, saying `word` before its titles. */
export const deskSaying = (word: string): string =>
  (notesFiles("drafted").files["src/routes/index.tsx"] ?? "").replace(
    'titles.join(", ")',
    `["${word} ", ...titles].join(", ")`
  );

/**
 * Writes `changes` into the draft of `app` over version `base`, at its
 * revision now, as the agent of `person`'s chat for the App writes it,
 * the build of the preview it starts (apps/drafts/drafts.ts `preparePreview`)
 * left running. Answers the revision written.
 */
export const writeDraftNow = async (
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
 * for that build (apps/versions/builds.ts `withinBuildWait`) cut to a moment,
 * through the build wait's own setting, so it answers the build as still being
 * checked at once rather than after the whole wait.
 */
export const writeDraftWhileHeld = async (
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
export const writeDraft = async (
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
export const revisionOf = async (
  person: Person,
  app: AppId
): Promise<number> => {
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
export const titlesOf = async (person: Person, app: AppId): Promise<unknown> =>
  outcome(await previewCall(person, app, titlesRequest));

/** What the calls of a frame opened on `bundle` name, as the page has them. */
export const callsAt = (bundle: PreviewBundle): PreviewAt =>
  bundle.refresh === undefined ? bundle.revision : shownAt(bundle.refresh);

/** How long a test waits for what the draft's preview builds in the background. */
export const previewLanding = { timeout: 60_000, interval: 100 };

/** The notes App's server code with `notes.titles` answering `title` alone. */
export const titlesSaying = (title: string): string =>
  (notesFiles("drafted").files["server/notes.ts"] ?? "").replace(
    'async (ctx) => (await ctx.db.query("notes").take(100)).map((note) => note.title).sort()',
    `() => ${JSON.stringify([title])}`
  );

/** The notes App's server code with `notes.titles` renamed `notes.allTitles`. */
export const renamedTitles = (
  notesFiles("drafted").files["server/notes.ts"] ?? ""
).replace("export const titles = query(", "export const allTitles = query(");

/** The notes App's server code, the same but for a comment: another seal. */
export const resealedNotes = (): string =>
  `${notesFiles("drafted").files["server/notes.ts"] ?? ""}\n// ${crypto.randomUUID()}\n`;

/**
 * The App's preview objects as no build of core's reaches them, as if
 * each were lost on its way: a `prepare` that builds nothing, and an
 * `opened` or `prepared` that fails; the rest as they are. A test asks
 * for each build itself, on a stub taken before.
 */
export const previewsNoBuildReaches = (previews: Env["APP_PREVIEWS"]) =>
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
export const until = async (done: () => boolean): Promise<void> => {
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
export const withHeldHead = async <T>(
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
export const chartPackage = async (): Promise<string> => {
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
export const deskCharting = (chart: string): string =>
  `import { createFileRoute } from "@tanstack/react-router";
import { Bars } from ${JSON.stringify(chart)};

export const Route = createFileRoute("/")({ component: () => <Bars /> });
`;

/**
 * `packages` asked for App `app` by `builder`, and approved by them: the
 * build of the preview the approval starts left running.
 */
export const approvedFor = async (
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

/**
 * `packages` approved for `app` (`approvedFor`), the approval's own work
 * on its preview in the background (packages/requests.ts) reaching
 * nothing (`previewsNoBuildReaches`): the test runs it itself, awaited,
 * so none of it lands while the test counts what it builds, or after.
 */
export const approvedQuietly = async (
  ...args: Parameters<typeof approvedFor>
): Promise<DependencyRequest> => {
  const { APP_PREVIEWS: previews } = env;
  env.APP_PREVIEWS = previewsNoBuildReaches(previews);
  try {
    return await approvedFor(...args);
  } finally {
    env.APP_PREVIEWS = previews;
  }
};

/** The approved package graphs the build `frame` runs bundles, as its manifest names them. */
export const graphsOf = (frame: LoadedFrame | null): string[] =>
  frame?.packageGraph === null || frame === null ? [] : [frame.packageGraph];

/** How many objects R2 holds under `prefix`. */
export const left = async (prefix: string): Promise<number> => {
  const listed = await env.FILES.list({ prefix });
  return listed.objects.length;
};

/**
 * Package `chart`'s approval `request` revoked as malware by a rescan
 * whose build of the App's preview never reached it: the preview never
 * hears of it.
 */
export const revokeUnheard = async (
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
export const releasedSince = async (app: AppId): Promise<void> => {
  await runInDurableObject(previewOf(app), (_instance, state) => {
    state.storage.sql.exec("DELETE FROM gate_results");
  });
  await evictDurableObject(previewOf(app));
};

/** How many lines `logged` logged with every field of `fields`, as `log` writes them. */
export const linesOf = (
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
export const writeStopped = async (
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
export const passedByTheReleaseBefore = async (
  app: AppId,
  revision: number
): Promise<void> => {
  await runInDurableObject(previewOf(app), (_instance, state) => {
    const kept = z.looseObject({}).parse(state.storage.kv.get("built"));
    state.storage.kv.put("built", { ...kept, revision });
  });
  await releasedSince(app);
};

export const day = 24 * 60 * 60 * 1000;

/** The build `app`'s preview keeps: its frame's artifact and App modules' addresses. */
export const keptOf = async (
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
export const letGoOf = async (app: AppId): Promise<string[][]> => {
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

/**
 * When `app`'s preview's alarm is set for, and when the first build it
 * let go of may go: null for none.
 */
export const alarmOf = async (
  app: AppId
): Promise<{ alarm: number | null; due: number | null }> =>
  await runInDurableObject(previewOf(app), async (_instance, state) => {
    const noted =
      z
        .array(z.object({ until: z.number() }))
        .optional()
        .parse(state.storage.kv.get("let-go")) ?? [];
    return {
      alarm: await state.storage.getAlarm(),
      due:
        noted.length === 0
          ? null
          : Math.min(...noted.map((note) => note.until)),
    };
  });

/** The modules staged in `app`'s preview's scope, by address. */
export const stagedModules = async (app: AppId): Promise<string[]> => {
  const scope = await previewScope(app);
  const prefix = `page-modules/${scope}/`;
  const listed = await env.FILES.list({ prefix });
  return listed.objects
    .map(({ key }) => key.slice(prefix.length).replace(/\.js$/u, ""))
    .toSorted();
};

/** Whether the manifest of the frame of `artifact` is staged. */
export const manifestStaged = async (artifact: string): Promise<boolean> =>
  (await env.FILES.head(frameKey(artifact))) !== null;

/** What `run` answers with core's clock at `at`. */
export const atClock = async <T>(
  at: number,
  run: () => Promise<T>
): Promise<T> => {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
  try {
    return await run();
  } finally {
    vi.useRealTimers();
  }
};

/**
 * Runs the clock's sweep of staged frames (apps/pages/frame/staging.ts
 * `sweepPageFrames`) over everything it reads, as of `at`.
 */
export const sweptAllAt = async (at: Date): Promise<void> => {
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
export const withR2 = async <T>(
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
export const unreachableDeletes = {
  delete: async (): Promise<never> => {
    await Promise.resolve();
    throw new Error("R2 is out of reach.");
  },
};

/**
 * A pass of `app`'s preview, and what runs after it: a second ask waits
 * for the first pass's deletes (apps/drafts/preview.ts `#deleteDue`).
 */
export const passed = async (app: AppId): Promise<void> => {
  await previewOf(app).prepare();
  await previewOf(app).prepare();
};

/** A page of `count` parts, each a module of its own, the one at `changed` saying so. */
export const partsFiles = (
  count: number,
  changed = -1
): Record<string, string> => ({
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
