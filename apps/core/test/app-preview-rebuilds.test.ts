import type { DependencyRequest } from "@grasp-os/shared/dependencies";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { z } from "zod";

import {
  tookTooLong,
  tooLargeToBuild,
} from "../../../packages/builder/src/settings.ts";
import { GateStore } from "../src/app-gate.ts";
import { AppPreview } from "../src/app-preview.ts";
import { eraseOwedDrafts } from "../src/draft-erasures.ts";
import { builderHoldMs, packageTypesKept } from "../src/packages/build.ts";
import {
  packageFileKey,
  packageFilesKeepMs,
  packageFilesVouchMs,
} from "../src/packages/files.ts";
import { frameKey } from "../src/page-frame.ts";
import { PreviewResults } from "../src/preview-results.ts";
import {
  answer,
  approvedFor,
  atClock,
  approvedQuietly,
  chartPackage,
  deskCharting,
  deskSaying,
  graphsOf,
  idp,
  left,
  linesOf,
  manifestStaged,
  passed as passesSettled,
  previewsNoBuildReaches,
  releasedSince,
  resealedNotes,
  revisionOf,
  revokeUnheard,
  until,
  withHeldHead,
  withR2,
  writeDraft,
  writeDraftNow,
  writeDraftWhileHeld,
  writeStopped,
} from "./app-preview-harness.ts";
import { mockIdpWith } from "./idp.ts";
import {
  named as packageNamed,
  publish,
  reportToOsv,
  rescanDue,
  rescannedUntil,
} from "./npm.ts";
import {
  builderAsked,
  setBuilder,
  withBuilderHeld,
} from "./package-builder.ts";
import type { BuilderControls } from "./package-builder.ts";
import { fromFrame, loadFrame, modulePartsOf } from "./page-frames.ts";
import type { Framed } from "./page-frames.ts";
import { notesApp, notesFiles } from "./preview-drafts.ts";
import {
  failedWith,
  followBuilds,
  previewOf,
  pushedBuild,
  refreshed,
} from "./previews.ts";
import { withPageCompilesStopped, withSandbox } from "./sandbox-holds.ts";
import { signedInApi } from "./sign-in.ts";

// The preview of an App's draft as it changes (app-preview.test.ts), for
// what builds the draft again: the App's approved packages changing under
// it, and a build a limit stopped or a restart lost.

mockIdpWith(idp);

/** The builds the package builder was asked for that build entry `entry`, past `from`. */
const buildsOf = async (entry: string, from: number): Promise<number> => {
  const { entryBuilds } = await builderAsked({ entry });
  return entryBuilds - from;
};

/** What a check of the draft's pages said: its findings' messages, or its error, together. */
const saidOf = (
  checked: Awaited<ReturnType<ReturnType<typeof previewOf>["checked"]>>
) =>
  "builds" in checked
    ? [
        ...checked.builds.pages.diagnostics.flatMap(({ message, severity }) =>
          severity === "error" ? [message] : []
        ),
        ...(checked.builds.pages.error === undefined
          ? []
          : [checked.builds.pages.error]),
      ].join(" ") || undefined
    : undefined;

/**
 * Holds the preview's next pass until `release`: once it read the draft,
 * where it looks whether its kept frame still stands (R2's `head` of a
 * frame), before it builds; or, `at: "start"`, at its first read, of the
 * App's approved packages (D1). Released with `fail`, that look fails, as
 * R2 or D1 out of reach for a moment. And counts the reads of the gate's
 * verdict of a revision, a check's last step before it asks for the
 * build. In every isolate of the test's runtime, the preview object's
 * included.
 */
const holdPass = ({ at = "read" }: { at?: "read" | "start" } = {}) => {
  const { FILES: files, DB: db } = env;
  const state = { armed: true, reached: false, released: false, fail: false };
  /** Waits while the pass is held, at most once; fails as asked once let go. */
  const held = async (): Promise<void> => {
    if (!state.armed) {
      return;
    }
    state.armed = false;
    state.reached = true;
    while (!state.released) {
      // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
      await scheduler.wait(5);
    }
    if (state.fail) {
      throw new Error("Out of reach for a moment");
    }
  };
  if (at === "read") {
    env.FILES = new Proxy(files, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property);
        if (property !== "head" || typeof value !== "function") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return async (key: string): Promise<unknown> => {
          if (key.startsWith("page-frames/")) {
            await held();
          }
          const head: unknown = await Reflect.apply(value, target, [key]);
          return head;
        };
      },
    });
  } else {
    /** `statement`, its runs held while the pass is (`held`). */
    const heldStatement = (statement: object): object =>
      new Proxy(statement, {
        get: (target, property): unknown => {
          const value: unknown = Reflect.get(target, property);
          if (typeof value !== "function") {
            return value;
          }
          if (property === "bind") {
            return (...args: unknown[]): object => {
              const bound: unknown = Reflect.apply(value, target, args);
              return typeof bound === "object" && bound !== null
                ? heldStatement(bound)
                : target;
            };
          }
          return async (...args: unknown[]): Promise<unknown> => {
            await held();
            const ran: unknown = await Reflect.apply(value, target, args);
            return ran;
          };
        },
      });
    env.DB = new Proxy(db, {
      get: (target, property): unknown => {
        const value: unknown = Reflect.get(target, property);
        if (property !== "prepare" || typeof value !== "function") {
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (query: string): unknown => {
          const statement: unknown = Reflect.apply(value, target, [query]);
          return query.includes("dependency_requests") &&
            typeof statement === "object" &&
            statement !== null
            ? heldStatement(statement)
            : statement;
        };
      },
    });
  }
  // A check reads the gate's verdict of its revision, then asks for the
  // build (`#buildOf`) in the same moment when it finds none.
  const verdicts = vi.spyOn(GateStore.prototype, "verdict");
  onTestFinished(() => {
    state.released = true;
    env.FILES = files;
    env.DB = db;
    verdicts.mockRestore();
  });
  return {
    reached: () => state.reached,
    /** How often the gate's verdict of `revision` was read. */
    verdictsOf: (revision: number) =>
      verdicts.mock.calls.filter(([read]) => read === revision).length,
    release: ({ fail = false }: { fail?: boolean } = {}) => {
      state.fail = fail;
      state.released = true;
    },
  };
};

const hour = 60 * 60 * 1000;

/** The names `names`, a frame's import map or a push, serves its package files under. */
const namesOf = (names: Record<string, string>): string[] =>
  Object.values(names)
    .map((name) => name.split("/").at(-1)?.replace(/\.js$/u, "") ?? "")
    .toSorted();

/** Which R2 call, of which key, a hold or a failure of `watchedR2` is for. */
type R2Call = (
  call: "get" | "head" | "put" | "delete",
  key: unknown
) => boolean;

/** Whether `promise` has settled, read at once whenever asked. */
const settling = (promise: Promise<unknown>): (() => boolean) => {
  const state = { settled: false };
  const settled = () => {
    state.settled = true;
  };
  // Its own awaiting says how it failed.
  promise.then(settled).catch(settled);
  return () => state.settled;
};

// What happens in the preview's object is told to the test by flags it
// sets, which the test waits on with the suite's `until`: a promise made in
// the test can't be settled from the object's context, nor one of the
// object's awaited in the test's (workerd refuses I/O across contexts).

/**
 * R2 in every isolate of the test's runtime, as long as the test runs:
 * the first call each of `holds` matches held until that hold's
 * `release` (`at` answers once it is), the first each of `fails`
 * matches failing, and the calls under way counted, a held one only once
 * let go.
 */
const watchedR2 = <Held extends string>({
  holds = {},
  fails = [],
}: {
  holds?: Partial<Record<Held, R2Call>>;
  fails?: R2Call[];
}) => {
  const { FILES: files } = env;
  const held = Object.entries<R2Call | undefined>(holds).map(
    ([name, matches]) => ({ name, matches, reached: false, released: false })
  );
  const state = { underWay: 0, failed: new Set<number>() };
  const holdOf = (name: Held) => held.find((each) => each.name === name);
  env.FILES = new Proxy(files, {
    get: (target, property): unknown => {
      const value: unknown = Reflect.get(target, property);
      if (typeof value !== "function") {
        return value;
      }
      if (
        property !== "get" &&
        property !== "head" &&
        property !== "put" &&
        property !== "delete"
      ) {
        return value.bind(target);
      }
      return async (...args: unknown[]): Promise<unknown> => {
        const hold = held.find(
          (each) => !each.reached && each.matches?.(property, args[0]) === true
        );
        if (hold !== undefined) {
          hold.reached = true;
          while (!hold.released) {
            // oxlint-disable-next-line no-await-in-loop -- until the test lets it go
            await scheduler.wait(5);
          }
        }
        const failing = fails.findIndex(
          (matches, at) => !state.failed.has(at) && matches(property, args[0])
        );
        state.underWay += 1;
        try {
          if (failing !== -1) {
            state.failed.add(failing);
            throw new Error("R2 failed the call.");
          }
          const done: unknown = await Reflect.apply(value, target, args);
          return done;
        } finally {
          state.underWay -= 1;
        }
      };
    },
  });
  onTestFinished(() => {
    for (const hold of held) {
      hold.released = true;
    }
    env.FILES = files;
  });
  return {
    files,
    /** Answers once the call `name` holds was made, held. */
    at: async (name: Held): Promise<void> => {
      await until(() => holdOf(name)?.reached === true);
    },
    reached: (name: Held) => holdOf(name)?.reached === true,
    released: (name: Held) => holdOf(name)?.released === true,
    release: (name: Held) => {
      const hold = holdOf(name);
      if (hold !== undefined) {
        hold.released = true;
      }
    },
    /**
     * Once no call is under way but those held, and a turn of App
     * `app`'s preview object found none begun: whatever the object does
     * without waiting for a held call has run to its end by then.
     */
    quiet: async (app: AppId): Promise<void> => {
      for (;;) {
        // oxlint-disable-next-line no-await-in-loop -- until nothing more began
        await until(() => state.underWay === 0);
        // A turn of the object: what the last call let go of runs to its
        // next call, or to its end, before it.
        // oxlint-disable-next-line no-await-in-loop -- see above
        await runInDurableObject(previewOf(app), () => {
          // Nothing: the turn itself.
        });
        if (state.underWay === 0) {
          return;
        }
      }
    },
  };
};

/**
 * `PreviewResults`' `method` called from now on, each call made as it
 * was: a build beginning (`begin`), or keeping what it built or not
 * (`keep`). `called(count)` answers once it was `count` times; `calls`
 * says how many so far.
 */
const resultsCalled = (method: "begin" | "keep") => {
  const state = { calls: 0 };
  // oxlint-disable-next-line typescript/unbound-method -- called with its results below
  const { begin, keep } = PreviewResults.prototype;
  const spy =
    method === "begin"
      ? vi
          .spyOn(PreviewResults.prototype, "begin")
          .mockImplementation(function begun(this: PreviewResults<unknown>) {
            const generation = begin.call(this);
            state.calls += 1;
            return generation;
          })
      : vi
          .spyOn(PreviewResults.prototype, "keep")
          .mockImplementation(function kept(
            this: PreviewResults<unknown>,
            ...args: Parameters<PreviewResults<unknown>["keep"]>
          ) {
            keep.apply(this, args);
            state.calls += 1;
          });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return {
    called: async (count: number): Promise<void> => {
      await until(() => state.calls >= count);
    },
    calls: () => state.calls,
  };
};

/**
 * The asks of an App's preview object for `method` from now, each
 * answered as it was: `entered(count)` answers once `count` of them came
 * to it, and `settled(at)` says whether the ask `at` answered.
 */
const previewAsked = (method: "dropKeptFrame" | "opened") => {
  const asks: (() => boolean)[] = [];
  // oxlint-disable-next-line typescript/unbound-method -- called with its preview below
  const { dropKeptFrame, opened } = AppPreview.prototype;
  const spy =
    method === "dropKeptFrame"
      ? vi
          .spyOn(AppPreview.prototype, "dropKeptFrame")
          .mockImplementation(async function asked(
            this: AppPreview,
            ...args: Parameters<AppPreview["dropKeptFrame"]>
          ) {
            const said = dropKeptFrame.apply(this, args);
            asks.push(settling(said));
            await said;
          })
      : vi
          .spyOn(AppPreview.prototype, "opened")
          .mockImplementation(async function asked(this: AppPreview) {
            const said = opened.call(this);
            asks.push(settling(said));
            return await said;
          });
  onTestFinished(() => {
    spy.mockRestore();
  });
  return {
    entered: async (count: number): Promise<void> => {
      await until(() => asks.length >= count);
    },
    settled: (at: number) => asks[at]?.() === true,
  };
};

/** A package of two files: its entry, and the part it imports when asked. */
const twoFilePackage = async (): Promise<string> => {
  const name = packageNamed("parted");
  await publish({
    name,
    version: "1.0.0",
    manifest: {
      type: "module",
      license: "MIT",
      exports: { ".": "./index.js" },
    },
    files: {
      "index.js":
        'export const part = async () => (await import("./part.js")).part;',
      "part.js": 'export const part = "the part";',
    },
  });
  return name;
};

/** The notes App's desk page, importing package `parted`, whose part is a file of its own, saying `words` beside it. */
const deskParted = (parted: string, words = ""): string =>
  `import { createFileRoute } from "@tanstack/react-router";
import { part } from ${JSON.stringify(parted)};

export const Route = createFileRoute("/")({ component: () => <p>{typeof part}${words}</p> });
`;

/**
 * An App's preview whose page loads both files of a package
 * (`twoFilePackage`), opened once, both files then gone from where the
 * builder keeps them, as the sweep takes them (`sweep`, which takes them
 * again): the frame's asks for them (`ask`), the manifest of packages its
 * build read, and the frame an open answers (`loaded`), with whether
 * every file of it is served.
 */
const sweptPreview = async () => {
  const builder = await signedInApi(idp, "builder");
  const app = await notesApp(builder);
  const parted = await twoFilePackage();
  // The approval's own work in the background reaches no preview
  // (`approvedQuietly`): none of it lands as the test holds a recovery.
  // The write after builds the draft against the approval.
  await approvedQuietly(builder, app, [parted]);
  const revision = await writeDraft(builder, app, {
    "src/routes/index.tsx": deskParted(parted),
  });
  const opened = await builder.api.apps.preview.open(app);
  const staged = await env.FILES.get(frameKey(opened.artifact));
  const { packagesManifest } = z
    .object({ packagesManifest: z.string() })
    .parse(await staged?.json());
  const frame = await loadFrame(opened);
  const files = Object.keys(frame?.packages ?? {});
  const sweep = async () => {
    await env.FILES.delete(
      files.map((file) =>
        packageFileKey(file.split("/").at(-1)?.split(".")[0] ?? "")
      )
    );
  };
  await sweep();
  return {
    builder,
    sweep,
    app,
    revision,
    parted,
    artifact: opened.artifact,
    packagesManifest,
    files,
    ask: async (file = ""): Promise<number> => {
      const response = await fromFrame(file, frame?.cookie ?? "");
      await response.body?.cancel();
      return response.status;
    },
    /** The frame an open answers once `opening` does: every file of it served, and how many. */
    loaded: async (opening: Promise<Framed>) => {
      const fresh = await loadFrame(await opening);
      return {
        served: Object.values(fresh?.packages ?? {}).every(
          (code) => code !== "Not found"
        ),
        files: Object.keys(fresh?.packages ?? {}).length,
      };
    },
  };
};

/**
 * What comes first: the open `opening` answering (`opened`), or the build
 * after a recovery keeping the builder's answer of the manifest of its
 * packages anew, which `r2` holds there (`built`).
 */
const firstOf = async (
  opening: Promise<unknown>,
  r2: { reached: (name: "keeping") => boolean }
): Promise<"opened" | "built"> => {
  const opened = settling(opening);
  await until(() => opened() || r2.reached("keeping"));
  return r2.reached("keeping") ? "built" : "opened";
};

/** `address` as a frame's second visit loads it: under `1/`. */
const visited = (address: string): string =>
  address.replace(/\/(?<hash>[0-9a-f]{64}\.js)$/u, "/1/$<hash>");

describe("opening an App's draft as it changes", { timeout: 180_000 }, () => {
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

  it("keeps showing the last build that built while the package builder can't build a change of the draft's imports now, tells the agent why each time it asks, and shows the change once it builds", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const [chart, more] = [await chartPackage(), await chartPackage()];
    await approvedFor(builder, app, [chart, more]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const good = await apps.preview.open(app);
    /**
     * What the agent's explicit check of a change drawing `more`'s bars
     * instead says, a minute after the last refusal, while the builder
     * answers its build with `build`, and whether an open after it still
     * shows the good build.
     */
    const changed = async (marker: string, build: BuilderControls["build"]) => {
      await setBuilder({ build });
      vi.setSystemTime(Date.now() + builderHoldMs);
      const revision = await writeDraft(builder, app, {
        "src/routes/index.tsx": `${deskCharting(more)}// ${marker}\n`,
      });
      const checked = await previewOf(app).checked(revision, true);
      const opened = await apps.preview.open(app);
      return {
        said: saidOf(checked),
        shown: opened.artifact === good.artifact ? "good" : "changed",
      };
    };

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const slow = await changed("slow", {
      status: 422,
      body: { refusal: tookTooLong, final: false },
    });
    const busy = await changed("busy", {
      status: 503,
      body: { unavailable: true },
    });
    const built = await changed("built", null);

    expect({
      slow: { ...slow, said: slow.said?.includes(tookTooLong) },
      busy: {
        ...busy,
        said: busy.said?.includes(
          dependencyErrors.create("dependency.unchecked").message
        ),
      },
      built,
    }).toStrictEqual({
      slow: { said: true, shown: "good" },
      busy: { said: true, shown: "good" },
      built: { said: undefined, shown: "changed" },
    });
  });

  it("asks the package builder once for a change it refuses for now, a version gone from the registry or too many requests: reloads, the write's and the turn's checks, the draft's data model and a restart ask nothing more but once, the preview keeps its last build, and an explicit check asks again once its refusal is a minute old, building it once the registry is back", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const [chart, gonePackage, limitedPackage] = [
      await chartPackage(),
      await chartPackage(),
      await chartPackage(),
    ];
    const request = await approvedQuietly(builder, app, [
      chart,
      gonePackage,
      limitedPackage,
    ]);
    await previewOf(app).packagesApproved(request.graphHash);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    /** What `count` opens showed, one after another, as a person reloads, of the last good build `good`. */
    const reloads = async (good: string, count: number) => {
      const shown: string[] = [];
      for (let at = 0; at < count; at += 1) {
        // oxlint-disable-next-line no-await-in-loop -- one open after another
        const open = await apps.preview.open(app);
        shown.push(
          open.artifact === good && open.fallback === true
            ? "good, fixing"
            : "other"
        );
      }
      return shown;
    };
    /**
     * A change drawing `more`'s bars while the builder answers its build
     * with `build`, then once it builds: how often each step asked the
     * builder, what the opens showed, and what the checks said.
     */
    const refusedFor = async (
      more: string,
      build: BuilderControls["build"]
    ) => {
      const asked = async (from: number) => await buildsOf(more, from);
      const { artifact: good } = await apps.preview.open(app);
      await setBuilder({ build });
      const start = await asked(0);
      const revision = await writeDraft(builder, app, {
        "src/routes/index.tsx": deskCharting(more),
      });
      const written = await asked(start);
      const reloaded = await reloads(good, 5);
      await apps.dataModel(app);
      await apps.dataModel(app);
      // The write's own check, and the turn's: no explicit ask.
      await previewOf(app).checked(revision);
      await previewOf(app).checked(revision);
      const passive = (await asked(start)) - written;
      await runInDurableObject(previewOf(app), (_instance, state) => {
        state.abort("Restarted by the test");
      }).catch(() => {
        // Aborting fails the call that aborted: that is the restart.
      });
      // Its next pass, as a page that follows it asks for one.
      await previewOf(app).prepare();
      const restarted = await reloads(good, 3);
      const afterRestart = (await asked(start)) - written - passive;
      // Asked explicitly within a minute of the refusal: answered as held.
      const checked = await previewOf(app).checked(revision, true);
      const checkedAsks =
        (await asked(start)) - written - passive - afterRestart;
      await setBuilder({ build: null });
      const back = await reloads(good, 2);
      const beforeRetry = await asked(0);
      // A minute on, the same explicit ask asks again.
      vi.setSystemTime(Date.now() + builderHoldMs);
      const retried = await previewOf(app).checked(revision, true);
      const retryAsks = await asked(beforeRetry);
      const shown = await apps.preview.open(app);
      return {
        written,
        passive,
        afterRestart,
        checkedAsks,
        retryAsks,
        opened: [...reloaded, ...restarted, ...back],
        said: saidOf(checked),
        checked: checked.outcome,
        retried: retried.outcome,
        shown: shown.artifact === good ? "good" : "changed",
      };
    };

    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const gone = await refusedFor(gonePackage, {
      status: 422,
      body: {
        refusal: `${gonePackage}@1.0.0 is no longer available.`,
        final: false,
      },
    });
    const limited = await refusedFor(limitedPackage, {
      status: 429,
      body: "Too many requests.",
    });

    // Its pages alone import a package: one target, one build an ask.
    const journey = {
      written: 1,
      passive: 0,
      afterRestart: 1,
      checkedAsks: 0,
      retryAsks: 1,
      opened: Array.from({ length: 10 }, () => "good, fixing"),
      said: true,
      checked: "refused",
      retried: "passed",
      shown: "changed",
    };
    expect({
      gone: {
        ...gone,
        said: gone.said?.includes(
          `${gonePackage}@1.0.0 is no longer available.`
        ),
      },
      limited: {
        ...limited,
        said: limited.said?.includes(
          dependencyErrors.create("dependency.unchecked").message
        ),
      },
    }).toStrictEqual({ gone: journey, limited: journey });
  });

  it("asks the package builder no more often while it is down as the draft's imports of a package change, and builds the last change once it is back a minute on, unasked", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const [chart, more] = [await chartPackage(), await chartPackage()];
    const request = await approvedQuietly(builder, app, [chart, more]);
    await previewOf(app).packagesApproved(request.graphHash);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const { artifact: good } = await apps.preview.open(app);
    await setBuilder({ build: { status: 503, body: { unavailable: true } } });
    const start = await buildsOf(more, 0);
    // The same package taken by name, then whole, then beside another.
    const changes = [
      deskCharting(more),
      `import { createFileRoute } from "@tanstack/react-router";
import * as charts from ${JSON.stringify(more)};

export const Route = createFileRoute("/")({ component: () => <charts.Bars /> });
`,
      `import { createFileRoute } from "@tanstack/react-router";
import { Bars } from ${JSON.stringify(chart)};
import * as charts from ${JSON.stringify(more)};

export const Route = createFileRoute("/")({
  component: () => (
    <>
      <Bars />
      <charts.Bars />
    </>
  ),
});
`,
    ];
    let revision = 0;
    for (const change of changes) {
      // oxlint-disable-next-line no-await-in-loop -- one change after another, as the agent writes them
      revision = await writeDraft(builder, app, {
        "src/routes/index.tsx": change,
      });
      // oxlint-disable-next-line no-await-in-loop -- see above
      await previewOf(app).checked(revision);
    }
    const down = await buildsOf(more, start);
    const shownDown = await apps.preview.open(app);
    vi.setSystemTime(Date.now() + builderHoldMs);
    await setBuilder({ build: null });
    // The turn's own check, no explicit ask.
    const back = await previewOf(app).checked(revision);
    const shownBack = await apps.preview.open(app);

    expect({
      down,
      shownDown: shownDown.artifact === good ? "good" : "changed",
      back: back.outcome,
      asked: (await buildsOf(more, start)) - down,
      shownBack: shownBack.artifact === good ? "good" : "changed",
    }).toStrictEqual({
      down: 1,
      shownDown: "good",
      back: "passed",
      asked: 1,
      shownBack: "changed",
    });
  });

  it("finds a final refusal in the package cache alone until an explicit check or a new builder version: a check, a restart and reloads read it there, asking nothing, each of those asks again once", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const [chart, more] = [await chartPackage(), await chartPackage()];
    const request = await approvedQuietly(builder, app, [chart, more]);
    await previewOf(app).packagesApproved(request.graphHash);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const asked = async (from: number) => {
      const { entryBuilds } = await builderAsked({ entry: more });
      return entryBuilds - from;
    };
    await setBuilder({
      build: { status: 422, body: { refusal: tooLargeToBuild, final: true } },
    });
    const start = await asked(0);
    const revision = await writeDraft(builder, app, {
      "src/routes/index.tsx": `${deskCharting(more)}// too large\n`,
    });
    const written = await asked(start);
    const checked = await previewOf(app).checked(revision);
    await runInDurableObject(previewOf(app), (_instance, state) => {
      state.abort("Restarted by the test");
    }).catch(() => {
      // Aborting fails the call that aborted: that is the restart.
    });
    // Its next pass, as a page that follows it asks for one, then reloads.
    await previewOf(app).prepare();
    await apps.preview.open(app);
    await apps.preview.open(app);
    const kept = (await asked(start)) - written;
    // The agent's explicit check asks again, then reads the refusal kept
    // anew, as every check after it does.
    const explicit = await previewOf(app).checked(revision, true);
    await previewOf(app).checked(revision, true);
    await previewOf(app).checked(revision);
    const checkedAgain = (await asked(start)) - written - kept;
    await setBuilder({ version: "next" });
    const next = await previewOf(app).checked(revision);
    const upgraded = (await asked(start)) - written - kept - checkedAgain;

    expect({
      written,
      kept,
      checkedAgain,
      upgraded,
      said: saidOf(checked)?.includes(tooLargeToBuild),
      outcomes: [checked.outcome, explicit.outcome, next.outcome],
    }).toStrictEqual({
      written: 1,
      kept: 0,
      checkedAgain: 2,
      upgraded: 1,
      said: true,
      outcomes: ["refused", "refused", "refused"],
    });
  });

  it("answers every check of a draft that reached no verdict, never as unbuilt: server code that throws as it is inspected, alone and beside a page whose package the builder can't build now", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const [chart] = [await chartPackage()];
    const request = await approvedQuietly(builder, app, [chart]);
    await previewOf(app).packagesApproved(request.graphHash);
    const throwing = {
      "server/extra.ts": 'throw new Error("broken");\nexport {};\n',
    };
    /** Two checks of a change to `files`: their outcomes, or what they threw. */
    const checkedTwice = async (files: Record<string, string>) => {
      const revision = await writeDraft(builder, app, files);
      const outcomes: string[] = [];
      for (let at = 0; at < 2; at += 1) {
        outcomes.push(
          // oxlint-disable-next-line no-await-in-loop -- one check after another
          await previewOf(app)
            .checked(revision)
            .then(({ outcome }) => outcome)
            .catch((error: unknown) =>
              error instanceof Error ? error.message : "thrown"
            )
        );
      }
      return outcomes;
    };

    const alone = await checkedTwice(throwing);
    await setBuilder({ build: { status: 503, body: { unavailable: true } } });
    const beside = await checkedTwice({
      ...throwing,
      "src/routes/index.tsx": deskCharting(chart),
    });

    expect({ alone, beside }).toStrictEqual({
      alone: ["refused", "refused"],
      beside: ["refused", "refused"],
    });
  });

  it("checks a draft again once the package builder is another version: never answering what the version before passed", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    const request = await approvedQuietly(builder, app, [chart]);
    await previewOf(app).packagesApproved(request.graphHash);
    const revision = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const passed = await previewOf(app).checked(revision);
    // Released: it refuses what the version before built.
    await setBuilder({
      version: "released",
      build: { status: 422, body: { refusal: tooLargeToBuild, final: true } },
    });
    const released = await previewOf(app).checked(revision);

    expect({
      passed: passed.outcome,
      released: released.outcome,
    }).toStrictEqual({ passed: "passed", released: "refused" });
  });

  it("keeps the verdict of a check whose packages' types couldn't be made, asking for them no more on reloads, checks, a change of the draft or an explicit ask within the minute, and makes them in the background a minute on, unasked", async () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.now() });
    onTestFinished(() => {
      vi.useRealTimers();
    });
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    await setBuilder({
      typesAnswer: { status: 503, body: { unavailable: true } },
    });
    const chart = await chartPackage();
    const request = await approvedQuietly(builder, app, [chart]);
    await previewOf(app).packagesApproved(request.graphHash);
    const revision = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const first = await previewOf(app).checked(revision);
    // Whatever asked for the types meanwhile, done: the approval's and the
    // check's own, shared, or one of this test's.
    await previewOf(app).prepareTypes(request.graphHash);
    const before = await builderAsked({ entry: chart });
    for (let at = 0; at < 3; at += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one after another, as a person reloads and the agent checks
      await apps.preview.open(app);
      // oxlint-disable-next-line no-await-in-loop -- see above
      await previewOf(app).checked(revision);
    }
    const changed = await writeDraft(builder, app, {
      "src/routes/index.tsx": `${deskCharting(chart)}// changed\n`,
    });
    await previewOf(app).checked(changed);
    await previewOf(app).prepareTypes(request.graphHash);
    const after = await builderAsked({ entry: chart });
    // Asked explicitly within a minute: answered as held.
    await previewOf(app).checked(changed, true);
    const held = await builderAsked({ entry: chart });
    // A minute on, the builder back: the background making asks by itself.
    vi.setSystemTime(Date.now() + builderHoldMs);
    await setBuilder({ typesAnswer: null });
    await previewOf(app).prepareTypes(request.graphHash);
    const asked = await builderAsked({ entry: chart });

    expect({
      first: first.outcome,
      types: after.entryTypes - before.entryTypes,
      held: held.entryTypes - after.entryTypes,
      asked: asked.entryTypes - held.entryTypes,
      kept: await packageTypesKept(env, app, request.graphHash),
    }).toStrictEqual({
      first: "passed",
      types: 0,
      held: 0,
      asked: 1,
      kept: true,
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
      await withBuilderHeld(async (sandbox) => {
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
        await sandbox.release();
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
      await withBuilderHeld(async (sandbox) => {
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
        await sandbox.release();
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

  it.each(["start", "read"] as const)(
    "answers a write's check that comes while its pass stands before its build (held at %s) from that pass: a build stopped at a limit is built again its few times, once",
    async (at) => {
      const builder = await signedInApi(idp, "builder");
      const app = await notesApp(builder);
      const following = await followBuilds(builder, app);
      const logged = vi.spyOn(console, "info");
      onTestFinished(() => {
        logged.mockRestore();
      });
      // Whatever opening the App started is done: the next pass is the write's.
      await previewOf(app).prepare();
      const held = holdPass({ at });
      const { pushed, builds, checked } = await withPageCompilesStopped(
        async () => {
          const stopped = await writeDraftWhileHeld(builder, app, {
            "src/routes/index.tsx": deskSaying("Stopped"),
          });
          await vi.waitFor(() => {
            expect(held.reached()).toBeTruthy();
          });
          const read = held.verdictsOf(stopped);
          const checking = previewOf(app).checked(stopped);
          // A check read the gate's verdict of that revision, found none,
          // and asked for its build while the pass stood before it.
          await vi.waitFor(() => {
            expect(held.verdictsOf(stopped)).toBeGreaterThan(read);
          });
          held.release();
          const told = await following.at(stopped);
          const answered = await checking;
          return {
            pushed: told,
            checked: answered.revision === stopped,
            builds: linesOf(logged, {
              event: "preview.prepare",
              outcome: "unchecked",
              appId: app,
            }),
          };
        }
      );
      await following.release();

      expect({ pushed: failedWith(pushed), checked, builds }).toStrictEqual({
        pushed: "page.build_slow",
        // Answered by the build of the pass that stood for its revision.
        checked: true,
        // That pass's build, and three more: no second round.
        builds: 4,
      });
    }
  );

  it("builds a write that lands while a pass stands between its read of the draft and its build, once that pass ended", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await previewOf(app).prepare();
    const held = holdPass();
    await writeDraftWhileHeld(builder, app, {
      "src/routes/index.tsx": deskSaying("First"),
    });
    await vi.waitFor(() => {
      expect(held.reached()).toBeTruthy();
    });
    // Written while that pass, of the first, waits before its build.
    const second = await writeDraftWhileHeld(builder, app, {
      "src/routes/index.tsx": deskSaying("Second"),
    });
    held.release();
    const answered = await previewOf(app).checked(second);
    await previewOf(app).prepare();

    expect({
      revision: answered.revision,
      outcome: answered.outcome,
    }).toStrictEqual({ revision: second, outcome: "passed" });
  });

  it("answers a check whose pass failed before its build, R2 out of reach for a moment, from the next pass", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    await previewOf(app).prepare();
    const held = holdPass();
    const written = await writeDraftWhileHeld(builder, app, {
      "src/routes/index.tsx": deskSaying("Written"),
    });
    await vi.waitFor(() => {
      expect(held.reached()).toBeTruthy();
    });
    const read = held.verdictsOf(written);
    const checking = answer(previewOf(app).checked(written));
    await vi.waitFor(() => {
      expect(held.verdictsOf(written)).toBeGreaterThan(read);
    });
    // Its look at the kept frame fails: the pass ends with no build.
    held.release({ fail: true });
    const answered = await checking;
    await previewOf(app).prepare();

    expect(answered).toMatchObject({ revision: written, outcome: "passed" });
  });

  it("answers a check whose pass found what it read changed under it (the App's packages approved), from the next pass", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const built = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskSaying("Built"),
    });
    const held = holdPass();
    const dropped = vi.spyOn(GateStore.prototype, "dropVerdicts");
    onTestFinished(() => {
      dropped.mockRestore();
    });
    // A pass of the draft as it is, built: it read its verdict, and stands
    // before it finds the build kept.
    const passing = previewOf(app).prepare();
    await vi.waitFor(() => {
      expect(held.reached()).toBeTruthy();
    });
    // The App's packages approved meanwhile: what it read no longer holds.
    const approving = answer(previewOf(app).packagesApproved("0".repeat(64)));
    await vi.waitFor(() => {
      expect(dropped).toHaveBeenCalledWith();
    });
    const read = held.verdictsOf(built);
    const checking = answer(previewOf(app).checked(built));
    await vi.waitFor(() => {
      expect(held.verdictsOf(built)).toBeGreaterThan(read);
    });
    held.release();
    const answered = await checking;
    await passing;
    await approving;
    await previewOf(app).prepare();

    expect(answered).toMatchObject({ revision: built, outcome: "passed" });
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
    const { stopped, builtBefore } = await withPageCompilesStopped(async () => {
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
    });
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

  it("refuses a frame's ask for a file of its packages gone from where the builder keeps it, and builds the draft again at the next open, the builder putting the file again: served as it was", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const before = await loadFrame(await builder.api.apps.preview.open(app));
    const [file = ""] = Object.keys(before?.packages ?? {});
    // Kept by the SHA-256 of its bytes, which its name starts with.
    const [sha256 = ""] = file.split("/").at(-1)?.split(".") ?? [];
    // Swept from where the builder keeps it, as a frame open for long
    // could find it.
    await env.FILES.delete(packageFileKey(sha256));
    const asked = await fromFrame(file, before?.cookie ?? "");
    await asked.body?.cancel();
    const after = await loadFrame(await builder.api.apps.preview.open(app));

    expect({
      asked: asked.status,
      putAgain: (await env.FILES.head(packageFileKey(sha256))) !== null,
      served: Object.values(after?.packages ?? {}),
    }).toStrictEqual({
      asked: 404,
      putAgain: true,
      served: Object.values(before?.packages ?? {}),
    });
  });

  it("builds the draft again once for a frame asking for its package files at once, every one gone: the asks after the first join its recovery, never dropping the build it began", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const first = await loadFrame(await builder.api.apps.preview.open(app));
    const [file = ""] = Object.keys(first?.packages ?? {});
    const [sha256 = ""] = file.split("/").at(-1)?.split(".") ?? [];
    await env.FILES.delete(packageFileKey(sha256));
    // Each drop of the draft's verdicts has it built once more.
    const drops = vi.spyOn(GateStore.prototype, "dropVerdicts");
    onTestFinished(() => {
      drops.mockRestore();
    });
    // As a browser asks for a page's files: six at once.
    const asked = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const response = await fromFrame(file, first?.cookie ?? "");
        await response.body?.cancel();
        return response.status;
      })
    );
    const dropped = drops.mock.calls.length;
    const again = await loadFrame(await builder.api.apps.preview.open(app));

    expect({
      asked,
      dropped,
      served: Object.values(again?.packages ?? {}).every(
        (code) => code !== "Not found"
      ),
    }).toStrictEqual({
      asked: Array.from({ length: 6 }, () => 404),
      dropped: 1,
      served: true,
    });
  });

  it("answers a report of a package file gone that joins the recovery under way only once its forgetting is done: a check asked then gets the build after it, the file put again", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const opened = await builder.api.apps.preview.open(app);
    const staged = await env.FILES.get(frameKey(opened.artifact));
    const { packagesManifest, packages } = z
      .object({
        packagesManifest: z.string(),
        packages: z.record(z.string(), z.object({ sha256: z.string() })),
      })
      .parse(await staged?.json());
    const [sha256 = ""] = Object.values(packages).map((each) => each.sha256);
    await env.FILES.delete(packageFileKey(sha256));
    // The first report's forgetting of the manifest, held until let go.
    const r2 = watchedR2<"forgetting">({
      holds: {
        forgetting: (call, key) =>
          call === "delete" && key === packagesManifest,
      },
    });
    const reported = previewOf(app).packageFilesGone([packagesManifest]);
    await r2.at("forgetting");
    const joining: { answered?: () => boolean } = {};
    const joined = runInDurableObject(previewOf(app), async (preview) => {
      const answering = preview.packageFilesGone([packagesManifest]);
      joining.answered = settling(answering);
      await answering;
      // Whether the forgetting was done as it answered, and what a check
      // asked then gets.
      const forgotten = r2.released("forgetting");
      await preview.prepare();
      return {
        forgotten,
        putAgain: (await r2.files.head(packageFileKey(sha256))) !== null,
      };
    });
    await until(() => joining.answered !== undefined);
    await r2.quiet(app);
    const whileForgetting = joining.answered?.();
    r2.release("forgetting");
    await reported;

    expect({ whileForgetting, ...(await joined) }).toStrictEqual({
      whileForgetting: false,
      forgotten: true,
      putAgain: true,
    });
  });

  it("answers a frame's ask for another file of its packages gone, while the recovery the first ask began still forgets, only once that forgetting is done", async () => {
    const swept = await sweptPreview();
    const asks = previewAsked("dropKeptFrame");
    const r2 = watchedR2<"forgetting">({
      holds: {
        forgetting: (call, key) =>
          call === "delete" && key === swept.packagesManifest,
      },
    });
    const first = swept.ask(swept.files[0]);
    await r2.at("forgetting");
    const other = swept.ask(swept.files[1]);
    await asks.entered(2);
    await r2.quiet(swept.app);
    const whileForgetting = asks.settled(1);
    r2.release("forgetting");

    expect({
      files: swept.files.length,
      whileForgetting,
      first: await first,
      other: await other,
    }).toStrictEqual({
      files: 2,
      whileForgetting: false,
      first: 404,
      other: 404,
    });
    // The build the recovery asked for, ended.
    await previewOf(swept.app).prepare();
  });

  it("opens on a frame whose every file is served when the browser opens it afresh at the first 404, its other asks still under way", async () => {
    const swept = await sweptPreview();
    const asked = previewAsked("dropKeptFrame");
    const r2 = watchedR2<"forgetting">({
      holds: {
        forgetting: (call, key) =>
          call === "delete" && key === swept.packagesManifest,
      },
    });
    // The frame's asks for its files, as its document loads them.
    const asks = swept.files.map(swept.ask);
    await r2.at("forgetting");
    // The page starts the frame afresh at the first 404 it hears.
    const again = (async () => {
      await Promise.race(asks);
      return await swept.loaded(swept.builder.api.apps.preview.open(swept.app));
    })();
    // Both asks came to the object, and whatever it does without the
    // forgetting is done.
    await asked.entered(2);
    await r2.quiet(swept.app);
    r2.release("forgetting");

    expect({
      asked: await Promise.all(asks),
      ...(await again),
    }).toStrictEqual({ asked: [404, 404], served: true, files: 2 });
  });

  it("opens on a frame whose every file is served when an open comes while the recovery a frame's 404 began still forgets: the open waits for that forgetting", async () => {
    const swept = await sweptPreview();
    const opens = previewAsked("opened");
    const r2 = watchedR2<"forgetting">({
      holds: {
        forgetting: (call, key) =>
          call === "delete" && key === swept.packagesManifest,
      },
    });
    const asked = swept.ask(swept.files[0]);
    await r2.at("forgetting");
    const begins = resultsCalled("begin");
    const opening = swept.builder.api.apps.preview.open(swept.app);
    await opens.entered(1);
    await r2.quiet(swept.app);
    const whileForgetting = {
      answered: opens.settled(0),
      built: begins.calls(),
    };
    r2.release("forgetting");

    expect({
      whileForgetting,
      asked: await asked,
      ...(await swept.loaded(opening)),
    }).toStrictEqual({
      whileForgetting: { answered: false, built: 0 },
      asked: 404,
      served: true,
      files: 2,
    });
  });

  it("answers a pass and a check asked for while a report of a file its server code loads gone still forgets with the build after that forgetting, never as built already", async () => {
    const swept = await sweptPreview();
    const r2 = watchedR2<"forgetting">({
      holds: {
        forgetting: (call, key) =>
          call === "delete" && key === swept.packagesManifest,
      },
    });
    // As the seal's reader reports a call's 404 (draft-seals.ts).
    const reported = previewOf(swept.app).packageFilesGone([
      swept.packagesManifest,
    ]);
    await r2.at("forgetting");
    const asking: {
      prepared?: () => boolean;
      checked?: () => boolean;
    } = {};
    const asked = runInDurableObject(previewOf(swept.app), async (preview) => {
      const prepared = preview.prepare();
      const checked = preview.checked(swept.revision);
      asking.prepared = settling(prepared);
      asking.checked = settling(checked);
      const [built, answered] = await Promise.all([prepared, checked]);
      return { prepared: built?.answer.outcome, checked: answered.outcome };
    });
    await until(() => asking.checked !== undefined);
    await r2.quiet(swept.app);
    const whileForgetting = {
      prepared: asking.prepared?.(),
      checked: asking.checked?.(),
    };
    r2.release("forgetting");
    await reported;

    expect({
      whileForgetting,
      ...(await asked),
      ...(await swept.loaded(swept.builder.api.apps.preview.open(swept.app))),
    }).toStrictEqual({
      whileForgetting: { prepared: false, checked: false },
      prepared: "passed",
      checked: "passed",
      served: true,
      files: 2,
    });
  });

  it("opens on a frame whose every file is served when a frame of the build kept finds a file of its packages gone as an edit's build, which read the manifest naming it, stages a frame of its own", async () => {
    const swept = await sweptPreview();
    const keeps = resultsCalled("keep");
    const r2 = watchedR2<"staging" | "forgetting" | "keeping">({
      holds: {
        // The edit's build as it writes its frame's manifest: past its
        // read of the manifest of its packages, as it still was.
        staging: (call, key) =>
          call === "put" && String(key).startsWith("page-frames/"),
        forgetting: (call, key) =>
          call === "delete" && key === swept.packagesManifest,
        // The builder's answer kept again: the build after the recovery.
        keeping: (call, key) =>
          call === "put" && key === swept.packagesManifest,
      },
    });
    const writing = writeDraftNow(swept.builder, swept.app, {
      "src/routes/index.tsx": deskParted(swept.parted, " edited"),
    });
    await r2.at("staging");
    const asked = swept.ask(swept.files[0]);
    await r2.at("forgetting");
    // The edit's build goes on to keep what it built, or not.
    r2.release("staging");
    await keeps.called(1);
    r2.release("forgetting");
    const status = await asked;
    // The page starts its frame afresh at the 404.
    const opening = swept.builder.api.apps.preview.open(swept.app);
    const first = await firstOf(opening, r2);
    r2.release("keeping");

    expect({
      asked: status,
      first,
      ...(await swept.loaded(opening)),
    }).toStrictEqual({ asked: 404, first: "built", served: true, files: 2 });
    await writing;
  });

  it("opens on a frame whose every file is served when a frame of the build kept finds a file of its packages gone as a build of the same pages, which read the manifest naming it, is about to stage them", async () => {
    const swept = await sweptPreview();
    // The build below begins, then the one after it.
    const begins = resultsCalled("begin");
    const r2 = watchedR2<"staging" | "forgetting" | "keeping">({
      holds: {
        // The build, begun, as it looks whether its frame is staged.
        staging: (call, key) =>
          begins.calls() > 0 &&
          call === "head" &&
          key === frameKey(swept.artifact),
        forgetting: (call, key) =>
          call === "delete" && key === swept.packagesManifest,
        keeping: (call, key) =>
          call === "put" && key === swept.packagesManifest,
      },
    });
    // The draft built again as it is, the App's package types made anew.
    const building = previewOf(swept.app).prepare({ types: true });
    await r2.at("staging");
    const asked = swept.ask(swept.files[0]);
    await r2.at("forgetting");
    r2.release("forgetting");
    const status = await asked;
    // The build goes on to stage its frame, which the recovery let go
    // of, or not, and ends: the build after it begins.
    r2.release("staging");
    await begins.called(2);
    const opening = swept.builder.api.apps.preview.open(swept.app);
    const first = await firstOf(opening, r2);
    r2.release("keeping");

    expect({
      asked: status,
      first,
      ...(await swept.loaded(opening)),
    }).toStrictEqual({ asked: 404, first: "built", served: true, files: 2 });
    await building;
  });

  it("hands out the build kept as it was, building nothing, when the manifest of its packages couldn't be forgotten, to an open as it failed and one after, and forgets it at the frame's next 404", async () => {
    const swept = await sweptPreview();
    const begins = resultsCalled("begin");
    const opens = previewAsked("opened");
    const isManifest = (call: string, key: unknown) =>
      call === "delete" && key === swept.packagesManifest;
    // Its forgetting held, then failing.
    const r2 = watchedR2<"forgetting">({
      holds: { forgetting: isManifest },
      fails: [isManifest],
    });
    const asked = swept.ask(swept.files[0]);
    await r2.at("forgetting");
    // An open as it fails, and one after: the build as it was, no build
    // begun for either. The first waits for the forgetting: nothing else
    // under way, it hasn't answered.
    const during = swept.builder.api.apps.preview.open(swept.app);
    await opens.entered(1);
    await r2.quiet(swept.app);
    const waited = !opens.settled(0);
    r2.release("forgetting");
    const status = await asked;
    const { artifact: duringFrame } = await during;
    const framed = await swept.builder.api.apps.preview.open(swept.app);
    const built = begins.calls();
    // Its frame's asks find the files gone again, and recover now.
    const once = await swept.loaded(Promise.resolve(framed));
    const twice = await swept.loaded(
      swept.builder.api.apps.preview.open(swept.app)
    );

    expect({
      asked: status,
      waited,
      during: duringFrame === swept.artifact,
      built,
      once,
      twice,
    }).toStrictEqual({
      asked: 404,
      waited: true,
      during: true,
      built: 0,
      once: { served: false, files: 2 },
      twice: { served: true, files: 2 },
    });
  });

  it("forgets the manifest of a frame's packages again when a file of the build its recovery kept is found gone too, as that recovery's build still ends", async () => {
    const swept = await sweptPreview();
    const keeps = resultsCalled("keep");
    const r2 = watchedR2<"telling">({
      holds: {
        // The recovery's build, its build kept, as it looks whether its
        // frame is staged to tell the pages: that build not ended yet.
        telling: (call, key) =>
          keeps.calls() > 0 &&
          call === "head" &&
          key === frameKey(swept.artifact),
      },
    });
    const asked = await swept.ask(swept.files[0]);
    await r2.at("telling");
    // The files the builder put again for it, gone again.
    await swept.sweep();
    const again = await swept.ask(swept.files[1]);
    r2.release("telling");

    expect({
      asked,
      again,
      ...(await swept.loaded(swept.builder.api.apps.preview.open(swept.app))),
    }).toStrictEqual({ asked: 404, again: 404, served: true, files: 2 });
  });

  it("forgets the manifest of a frame's packages at its next 404 when it couldn't be forgotten at the first: the open after serves every file", async () => {
    const swept = await sweptPreview();
    watchedR2({
      fails: [
        (call, key) => call === "delete" && key === swept.packagesManifest,
      ],
    });
    const asked = [
      await swept.ask(swept.files[0]),
      await swept.ask(swept.files[1]),
    ];

    expect({
      asked,
      ...(await swept.loaded(swept.builder.api.apps.preview.open(swept.app))),
    }).toStrictEqual({ asked: [404, 404], served: true, files: 2 });
  });

  it("hands out the build kept no more once a file of its packages was found gone, even when its frame couldn't be deleted: the open waits for the build after the recovery", async () => {
    const swept = await sweptPreview();
    const r2 = watchedR2<"keeping">({
      holds: {
        keeping: (call, key) =>
          call === "put" && key === swept.packagesManifest,
      },
      fails: [
        (call, key) => call === "delete" && key === frameKey(swept.artifact),
      ],
    });
    const asked = await swept.ask(swept.files[0]);
    const opening = swept.builder.api.apps.preview.open(swept.app);
    const first = await firstOf(opening, r2);
    r2.release("keeping");

    expect({
      asked,
      first,
      ...(await swept.loaded(opening)),
    }).toStrictEqual({ asked: 404, first: "built", served: true, files: 2 });
  });

  it("opens a preview afresh, once its frame's first open found a file of its packages gone, on the build that 404 began, every file served under the names its first open and the draft's watch named: a telling replayed asks for no other start", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    const revision = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const following = await followBuilds(builder, app);
    // What the tab was told of the revision, which it keeps.
    const told = refreshed(await following.at(revision));
    const opened = await builder.api.apps.preview.open(app);
    // Swept between its staging and the frame asking for it.
    const staged = await env.FILES.get(frameKey(opened.artifact));
    const manifest: unknown = await staged?.json();
    const { packages } = z
      .object({
        packages: z.record(z.string(), z.object({ sha256: z.string() })),
      })
      .parse(manifest);
    await env.FILES.delete(
      Object.values(packages).map(({ sha256 }) => packageFileKey(sha256))
    );
    const first = await loadFrame(opened);
    // The frame's fresh start, at once (the web's page-host.ts): its open
    // waits for the build the 404 began.
    const again = await loadFrame(await builder.api.apps.preview.open(app));
    await previewOf(app).prepare();
    await following.release();

    expect({
      firstServed: Object.values(first?.packages ?? {}).every(
        (code) => code !== "Not found"
      ),
      again: {
        names: namesOf(again?.packageMap ?? {}),
        served: Object.values(again?.packages ?? {}).every(
          (code) => code !== "Not found"
        ),
      },
      told: namesOf(told.packages),
      // Every build of the revision told since: what a tab replays.
      toldSince: following.told
        .filter((each) => each.revision === revision)
        .every(
          ({ preview }) =>
            namesOf(refreshed(preview).packages).join(",") ===
            namesOf(told.packages).join(",")
        ),
    }).toStrictEqual({
      firstServed: false,
      again: { names: namesOf(first?.packageMap ?? {}), served: true },
      told: namesOf(first?.packageMap ?? {}),
      toldSince: true,
    });
  });

  it("opens a refused draft's preview afresh, once its frame found a file of its packages gone, on its last good build staged again, fixing, every file served under the names it had", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    const good = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    await previewOf(app).opened();
    await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    const opened = await builder.api.apps.preview.open(app);
    const staged = await env.FILES.get(frameKey(opened.artifact));
    const manifest: unknown = await staged?.json();
    const { packages } = z
      .object({
        packages: z.record(z.string(), z.object({ sha256: z.string() })),
      })
      .parse(manifest);
    await env.FILES.delete(
      Object.values(packages).map(({ sha256 }) => packageFileKey(sha256))
    );
    const first = await loadFrame(opened);
    const again = await previewOf(app).opened();
    const loaded = await loadFrame(await builder.api.apps.preview.open(app));

    expect({
      firstServed: Object.values(first?.packages ?? {}).every(
        (code) => code !== "Not found"
      ),
      state: again.state,
      revision: again.result.revision,
      shows: again.result.refresh.appVersion,
      names: namesOf(loaded?.packageMap ?? {}),
      served: Object.values(loaded?.packages ?? {}).every(
        (code) => code !== "Not found"
      ),
    }).toStrictEqual({
      firstServed: false,
      state: "fixing",
      revision: good,
      shows: undefined,
      names: namesOf(first?.packageMap ?? {}),
      served: true,
    });
  });

  it("stages the last good build of a draft again once its frame is too old to load the builder's files of its packages, while a newer revision is refused: the preview shows it, fixing, never the App's version", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    const good = await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const before = await previewOf(app).opened();
    await writeDraft(builder, app, {
      "src/routes/index.tsx": "export default function Desk( {",
    });
    // Its frame staged long enough ago that it is trusted no more to
    // load them, until it is staged again.
    const key = frameKey(before.result.artifact);
    const aged = { restaged: false };
    const opened = await withR2(
      {
        put: async (put, done) => {
          if (put === key) {
            aged.restaged = true;
          }
          return await done();
        },
        head: async (head, done) => {
          const kept = await done();
          if (head !== key || aged.restaged || !(kept instanceof Object)) {
            return kept;
          }
          const uploaded = new Date(Date.now() - packageFilesVouchMs - hour);
          return new Proxy(kept, {
            get: (target, property): unknown =>
              property === "uploaded"
                ? uploaded
                : Reflect.get(target, property),
          });
        },
      },
      async () => await previewOf(app).opened()
    );

    expect({
      state: opened.state,
      revision: opened.result.revision,
      shows: opened.result.refresh.appVersion,
      frame: opened.result.artifact === before.result.artifact,
      restaged: aged.restaged,
    }).toStrictEqual({
      state: "fixing",
      revision: good,
      shows: undefined,
      frame: true,
      restaged: true,
    });
  });

  it("asks the package builder again for a draft's build once its answer is too old for a frame opened on it to keep loading the files it names as long as a frame is trusted, which puts them again", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    // Nothing of the approval's own work left to ask the builder meanwhile.
    const request = await approvedQuietly(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const frame = await loadFrame(await builder.api.apps.preview.open(app));
    // Kept by the SHA-256 of the bytes its frame is served.
    const [code = ""] = Object.values(frame?.packages ?? {});
    const sha256 = await sha256HexOfBytes(new TextEncoder().encode(code));
    // Every pass the write and the open started, settled before the clock moves.
    await passesSettled(app);
    /** The builder's asks for builds so far, and the version of the file it put. */
    const seenNow = async () => {
      const [{ entryBuilds: builds }, kept] = await Promise.all([
        builderAsked({ entry: chart }),
        env.FILES.head(packageFileKey(sha256)),
      ]);
      return { asked: builds, put: kept?.version };
    };
    const last = await seenNow();
    const start = Date.now();
    /** Whether a build of the draft `since` past `start` asked the builder, and put the file again. */
    const builtAt = async (since: number) => {
      // Its packages found clean then, as the clock's scan records it, so
      // they still build.
      await env.DB.prepare(
        "UPDATE dependency_requests SET malware_checked_at = ? WHERE id = ?"
      )
        .bind(start + since, request.id)
        .run();
      const prepared = await atClock(
        start + since,
        async () => await previewOf(app).prepare({ packages: true })
      );
      const now = await seenNow();
      const seen = {
        outcome: prepared?.answer?.outcome,
        asked: now.asked - last.asked,
        putAgain: now.put !== last.put,
      };
      Object.assign(last, now);
      return seen;
    };
    // Too old once a frame opened on one staged with it, at the last moment
    // that is trusted (`packageFilesVouchMs`), would have less than as long
    // again before the sweep takes its files, `packageFilesKeepMs` after they
    // were put: half of that.
    const tooOld = packageFilesKeepMs - 2 * packageFilesVouchMs;
    const young = await builtAt(tooOld - hour);
    const old = await builtAt(tooOld + hour);
    expect({ young, old }).toStrictEqual({
      young: { outcome: "passed", asked: 0, putAgain: false },
      old: { outcome: "passed", asked: 1, putAgain: true },
    });
  });

  it("serves a preview's package file only at the name its frame's import map points its address at, whose integrity it names: the address itself, a visit's, or a query, where the browser would check nothing, is refused, nothing dropped, the draft's own module still served at a visit's", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const opened = await builder.api.apps.preview.open(app);
    const frame = await loadFrame(opened);
    const [address, file] = Object.entries(frame?.packageMap ?? {})[0] ?? [
      "",
      "",
    ];
    const own = frame?.page.entry ?? "";
    /** What core answers the frame asking for `at`. */
    const status = async (at: string): Promise<number> => {
      const response = await fromFrame(at, frame?.cookie ?? "");
      await response.body?.cancel();
      return response.status;
    };
    expect({
      named: Object.hasOwn(frame?.integrity ?? {}, file),
      file: await status(file),
      address: await status(address),
      visited: await status(visited(address)),
      queried: await status(`${file}?again`),
      emptyQuery: await status(`${file}?`),
      ownVisited: await status(visited(own)),
      kept: (await env.FILES.head(frameKey(opened.artifact))) !== null,
    }).toStrictEqual({
      named: true,
      file: 200,
      address: 404,
      visited: 404,
      queried: 404,
      emptyQuery: 404,
      ownVisited: 200,
      kept: true,
    });
  });

  it("opens a draft whose page takes a package bundle of 40 MiB: each of its files served from the App's address as the builder made it, its route importing the entry there, the App's object the same one throughout", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const { apps } = builder.api;
    const large = await chartPackage();
    const bytes = 40 * 1024 * 1024;
    // Every build answered with a bundle this large: two files of half of
    // it, and the entry's, which exports their length.
    await setBuilder({ large: { bytes } });
    const object = await runInDurableObject(
      previewOf(app),
      (instance) => instance
    );
    await approvedFor(builder, app, [large]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": `import { createFileRoute } from "@tanstack/react-router";
import size from ${JSON.stringify(large)};

export const Route = createFileRoute("/")({ component: () => <p>{size}</p> });
`,
    });
    const frame = await loadFrame(await apps.preview.open(app));
    const packages = Object.entries(frame?.packages ?? {});
    /** Whether the code served at `at` is the bytes the import map's SHA-256 for it names. */
    const asNamed = async ([at, code]: [string, string]): Promise<boolean> => {
      const digest = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(code)
      );
      const named = Object.entries(frame?.integrity ?? {}).find(
        ([address]) => new URL(address, at).href === at
      )?.[1];
      return (
        named ===
        `sha256-${btoa(String.fromCodePoint(...new Uint8Array(digest)))}`
      );
    };
    const entry = packages.find(([, code]) =>
      code.includes("export const size")
    );
    // The address its import map points at the entry's file.
    const entryAddress =
      Object.entries(frame?.packageMap ?? {})
        .find(([, at]) => at === entry?.[0])?.[0]
        .split("/")
        .at(-1) ?? "none";
    const same = await runInDurableObject(
      previewOf(app),
      (instance) => instance === object
    );

    expect({
      whole: packages.reduce((sum, [, code]) => sum + code.length, 0) > bytes,
      files: packages.length,
      asNamed: await Promise.all(packages.map(asNamed)),
      // The page's route imports the entry beside it, by its address.
      pageImportsEntry: Object.values(frame?.modules ?? {}).some((code) =>
        code.includes(`./${entryAddress}`)
      ),
      sameObject: same,
    }).toStrictEqual({
      whole: true,
      files: 3,
      asNamed: [true, true, true],
      pageImportsEntry: true,
      sameObject: true,
    });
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
      // The held build, removed before it staged, stages nothing.
      frames: { staged: false, left: false },
      sealed: 0,
      kept: 0,
    });
  });
});
