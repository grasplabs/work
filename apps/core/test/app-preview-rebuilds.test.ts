import type { DependencyRequest } from "@grasp-os/shared/dependencies";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { appIdSchema } from "@grasp-os/shared/ids";
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import {
  tookTooLong,
  tooLargeToBuild,
} from "../../../packages/builder/src/settings.ts";
import { GateStore } from "../src/app-gate.ts";
import { eraseOwedDrafts } from "../src/draft-erasures.ts";
import { builderHoldMs, packageTypesKept } from "../src/packages/build.ts";
import { packageFilesPrefix } from "../src/packages/files.ts";
import { frameKey } from "../src/page-frame.ts";
import {
  answer,
  approvedFor,
  chartPackage,
  deskCharting,
  deskSaying,
  graphsOf,
  idp,
  left,
  linesOf,
  manifestStaged,
  previewsNoBuildReaches,
  releasedSince,
  resealedNotes,
  revisionOf,
  revokeUnheard,
  withHeldHead,
  withR2,
  writeDraft,
  writeDraftNow,
  writeDraftWhileHeld,
  writeStopped,
} from "./app-preview-harness.ts";
import { mockIdpWith } from "./idp.ts";
import { reportToOsv, rescanDue, rescannedUntil } from "./npm.ts";
import {
  builderAsked,
  setBuilder,
  withBuilderHeld,
} from "./package-builder.ts";
import type { BuilderControls } from "./package-builder.ts";
import {
  fromFrame,
  loadFrame,
  moduleKeyOf,
  modulePartsOf,
} from "./page-frames.ts";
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

/**
 * `packages` approved for `app` (`approvedFor`), the approval's own work
 * on its preview in the background (packages/requests.ts) reaching
 * nothing (`previewsNoBuildReaches`): the test runs it itself, awaited,
 * so none of it lands while the test counts what the builder is asked.
 */
const approvedQuietly = async (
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

  it("builds and stages the draft again in the same pass where a file of its packages was gone as it was staged: the pass passes, never a problem of the App's own being fixed", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const opened = await builder.api.apps.preview.open(app);
    const before = await loadFrame(opened);
    // Its frame gone with what it staged of its packages, so the next
    // pass stages them again: the first file of its packages it reads is
    // gone, as a sweep between a build and its staging would leave it.
    await env.FILES.delete([
      frameKey(opened.artifact),
      ...Object.keys(before?.packages ?? {}).map((at) => moduleKeyOf(at)),
    ]);
    const gone: string[] = [];
    // A pass no check asks for: what an approval's change starts.
    const prepared = await withR2(
      {
        get: async (key, done) => {
          if (
            key.startsWith(packageFilesPrefix) &&
            key.endsWith(".js") &&
            gone.length === 0
          ) {
            gone.push(key);
            await env.FILES.delete(key);
            return null;
          }
          return await done();
        },
      },
      async () => await previewOf(app).prepare({ packages: true })
    );
    const after = await loadFrame(await builder.api.apps.preview.open(app));

    expect({
      gone: gone.length,
      outcome: prepared?.answer?.outcome,
      packages: Object.values(after?.packages ?? {}).map((code) =>
        code.includes("aria-label")
      ),
    }).toStrictEqual({ gone: 1, outcome: "passed", packages: [true] });
  });

  it("serves a preview's package file only at the address its frame's import map names the integrity of: a later visit's address or a query, where the browser would check nothing, is refused, the draft's own module still served at a visit's", async () => {
    const builder = await signedInApi(idp, "builder");
    const app = await notesApp(builder);
    const chart = await chartPackage();
    await approvedFor(builder, app, [chart]);
    await writeDraft(builder, app, {
      "src/routes/index.tsx": deskCharting(chart),
    });
    const frame = await loadFrame(await builder.api.apps.preview.open(app));
    const [file = ""] = Object.keys(frame?.packages ?? {});
    const own = frame?.page.entry ?? "";
    /** What core answers the frame asking for `address`. */
    const status = async (address: string): Promise<number> => {
      const response = await fromFrame(address, frame?.cookie ?? "");
      await response.body?.cancel();
      return response.status;
    };
    expect({
      named: Object.hasOwn(frame?.integrity ?? {}, file),
      file: await status(file),
      visited: await status(visited(file)),
      queried: await status(`${file}?again`),
      emptyQuery: await status(`${file}?`),
      ownVisited: await status(visited(own)),
    }).toStrictEqual({
      named: true,
      file: 200,
      visited: 404,
      queried: 404,
      emptyQuery: 404,
      ownVisited: 200,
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
    const entryAddress = entry?.[0].split("/").at(-1) ?? "none";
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
      frames: { staged: true, left: false },
      sealed: 0,
      kept: 0,
    });
  });
});
