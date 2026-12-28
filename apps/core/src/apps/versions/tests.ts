import {
  appModuleName,
  isAppTestSuite,
  isUnderAppTests,
  strayTestFileMessage,
  strayTestFiles,
  kitModuleName,
  workflowSdkModules,
} from "@grasp-os/compiler";
import { maxAppTestName, maxAppTests } from "@grasp-os/runtime/testing";
import { versionErrors } from "@grasp-os/shared/app-releases";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { tracing } from "cloudflare:workers";
import { z } from "zod";

import type { SchemaIds } from "../../data-stores/schema-changes.ts";
import {
  refsOf,
  SandboxUnavailableError,
  sandboxWaitMs,
  sessionHost,
  storedOnHost,
} from "../../sandbox/host-client.ts";
import {
  noPlaceOf,
  runInSession,
  sandboxVerdictOf,
} from "../../sandbox/session.ts";
import type { SessionCall, SessionOptions } from "../../sandbox/session.ts";
import { releaseIdsOf } from "../apps.ts";
import { loadRelease, sealedTests } from "./releases.ts";
import type { Release } from "./releases.ts";
import { packageFilesOf } from "./server-packages.ts";
import type { PackageFiles } from "./server-packages.ts";
import type { FixtureHost } from "./test-host.ts";
import { fixtureHostFor, suiteCapability } from "./test-host.ts";
import { testSandbox, limitsOf, within } from "./test-limits.ts";
import type { TestLimits } from "./test-limits.ts";

// The trusted test runner for an App's tests (spec 28.2): every suite in
// `tests/**.test.ts` runs whenever a version of the App is published, and a
// failing test refuses it (`requireAppTestsPass`, called by publish.ts), an
// older version restored and published included. The suites are App code,
// written with `appTest` (`@grasp-os/sdk/app/testing`); the host they call
// is core's, and real (test-host.ts). Threat model, and how each is closed:
//
// - Test code reaches what it shouldn't: it runs in a Loader isolate with
//   no env and no network, as App code does, holding only core's host (test-host.ts).
//   The compiler holds it to the App SDK and its testing module, its own
//   files, the schema and the public `@server/_generated/api` references (app-code.ts):
//   never the App's handlers, so a test can't run a function except
//   through the host.
// - Test code spins, hangs or answers nonsense: its isolate has a CPU
//   limit; each test, each suite and the whole run a deadline (`limitsOf`),
//   and an App at most `maxAppTestSuites` suites; the report is read
//   through a bounded schema and must hold one result for each test the
//   suite opened, by name, in order, or the suite fails. A call on a
//   session that has ended is refused, and a store discarded refuses
//   every call after, so a test that ran past its deadline changes
//   nothing more.
// - App tests run where nothing bounds them: off Cloudflare each suite runs
//   in a sandbox session of its own (`sessionHost`, sandbox/session.ts),
//   its CPU time, memory and wall clock bounded by the supervisor, owned
//   by the App's tests (`appTestOwnerOf`), so the App holds at most that
//   owner's share of the pool for them, and its open runs (an owner of
//   their own) can't hold up its build. Its code's failure is only what
//   the sandbox blames the code for (`codeSession`); a place not free
//   (`busy`) is asked for again for a while, then refused as the sandbox's, to try
//   again, and never read as the suite's pass or failure. Without the
//   sandbox host a version with App tests is refused
//   (`version.tests_unavailable`), saying so.

/**
 * The sandbox's verdicts that are the suite's own doing: anything else it
 * says (its owner at its share, its call over) is the platform's, to try
 * again (`codeSession`).
 */
const codesVerdicts: ReadonlySet<string> = new Set([
  "deadline",
  "cpu",
  "memory",
  "crashed",
  "refused",
]);

/**
 * What `call` answers in a sandbox session of App code: what the code
 * threw, or why the sandbox ended it, as the code's failure only for
 * {@link codesVerdicts}. Any other verdict (its owner at its share,
 * `busy`; its call over) is thrown as a {@link SandboxUnavailableError},
 * the platform's, to try again, its verdict on its `cause` (`noPlaceOf`).
 */
const codeSession = async (
  host: Fetcher,
  call: SessionCall,
  options: SessionOptions = {}
): Promise<unknown> => {
  try {
    return await runInSession(host, call, options);
  } catch (error) {
    const verdict = sandboxVerdictOf(error);
    if (verdict !== undefined && !codesVerdicts.has(verdict)) {
      throw new SandboxUnavailableError(
        error instanceof Error ? error.message : "The sandbox is busy.",
        { cause: error, started: verdict !== "busy" }
      );
    }
    throw error;
  }
};

/** The most of why an isolate didn't start that a failure keeps. */
const maxLoadFailure = 500;

/**
 * workerd's "Failed to start Worker" message: first line, and what threw.
 * Should workerd word it otherwise, a start failure no longer matches, and
 * shows as the platform's error (`internal.unexpected`), never as passing.
 */
const failedStart = /^Failed to start Worker:\n(?:Uncaught )?(?<cause>.*)/u;

/**
 * What threw as an isolate's code loaded, without the stack, when `error`
 * is workerd's "Failed to start Worker"; nothing for any other error.
 */
const startFailure = (error: unknown): string | undefined => {
  const cause =
    error instanceof Error
      ? failedStart.exec(error.message)?.groups?.cause
      : undefined;
  return cause?.slice(0, maxLoadFailure);
};

/** An App's files at one version, by path. */
type AppFiles = Readonly<Record<string, string>>;

/** Most failures core keeps of one version's tests. */
const maxFailures = 50;

/** The most of one failure's text core keeps. */
const maxFailureLength = 2000;

const mainModule = "grasp-app-tests.js";

/** The main module that runs suite `path` over core's host. */
const testsMain = (
  path: string,
  testMs: number
): string => `import { WorkerEntrypoint } from "cloudflare:workers";
import { runAppSuite } from ${JSON.stringify(kitModuleName("@grasp-os/runtime/testing"))};
import suite from ${JSON.stringify(appModuleName(path))};
export class AppTests extends WorkerEntrypoint {
  async run(host, started) {
    // Started: core gives back the slot its packages were loaded in,
    // before the suite calls the App's own server code, which needs it.
    try {
      await started();
    } catch {
      // Its slot ends by itself then.
    }
    try {
      return { ok: true, value: JSON.parse(JSON.stringify(await runAppSuite(suite, host, { testTimeoutMs: ${testMs} }))) };
    } catch (error) {
      return { ok: false, message: String(error?.message ?? error) };
    }
  }
}
`;

/**
 * The main module that runs suite `path` in a sandbox session, over core's
 * host by numbers (`NumberedFixtureHost`): the objects `runAppSuite` takes
 * are made here, in the isolate, each method a call of that host.
 */
const sessionTestsMain = (
  path: string,
  testMs: number
): string => `import { WorkerEntrypoint } from "cloudflare:workers";
import { runAppSuite } from ${JSON.stringify(kitModuleName("@grasp-os/runtime/testing"))};
import suite from ${JSON.stringify(appModuleName(path))};
const hostOf = (numbered) => ({
  open: async (name) => {
    const session = await numbered.open(name);
    return {
      identify: async (request) => await numbered.identify(session, request),
      call: async (who, request) => await numbered.call(session, who, request),
      subscribe: async (who, request, onSnapshot, onLost) => {
        const answer = await numbered.subscribe(session, who, request, onSnapshot, onLost);
        return "subscription" in answer
          ? { subscription: { release: async () => await numbered.release(answer.subscription) } }
          : answer;
      },
      begin: async (who) => await numbered.begin(session, who),
      read: async (transaction, request) => await numbered.read(session, transaction, request),
      write: async (transaction, request) => await numbered.write(session, transaction, request),
      end: async (transaction, commit) => await numbered.end(session, transaction, commit),
      start: async (who, request, options) => await numbered.start(session, who, request, options),
      runOutcome: async (run) => await numbered.runOutcome(session, run),
      runWaits: async (run) => await numbered.runWaits(session, run),
      completedCount: async (run, task) => await numbered.completedCount(session, run, task),
      modelRequestCount: async (run, task) => await numbered.modelRequestCount(session, run, task),
      advanceClock: async (ms) => await numbered.advanceClock(session, ms),
      respond: async (who, run, request) => await numbered.respond(session, who, run, request),
      close: async () => await numbered.close(session),
    };
  },
});
export class AppTests extends WorkerEntrypoint {
  async run(numbered) {
    try {
      return { ok: true, value: JSON.parse(JSON.stringify(await runAppSuite(suite, hostOf(numbered), { testTimeoutMs: ${testMs} }))) };
    } catch (error) {
      return { ok: false, message: String(error?.message ?? error) };
    }
  }
}
`;

interface AppTestsEntrypoint extends Rpc.WorkerEntrypointBranded {
  /** Runs the suite, telling core first, by `started`, that its isolate started: the Loader has read its modules. */
  run: (host: FixtureHost, started: () => void) => Promise<unknown>;
}

/** What the suite's isolate answers, as far as core reads it. */
const outcomeSchema = z.union([
  z.object({
    ok: z.literal(true),
    value: z.object({
      results: z
        .array(
          z.object({
            name: z.string().max(maxAppTestName),
            failures: z.array(z.string()).max(maxFailures),
          })
        )
        .max(maxAppTests),
    }),
  }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);

/**
 * How long a suite started now may run, and what it is told once past
 * that: its own limit (`suiteMs`), or what is left of the version's run
 * (ending at `runEndsAt`), whichever ends first. The message names the
 * limit that stopped it as configured, never the time that happened to be
 * left when it started, so it reads the same on a slow host.
 */
const suiteDeadline = ({
  suiteMs,
  runMs,
  runEndsAt,
}: {
  suiteMs: number;
  runMs: number;
  runEndsAt: number;
}): { ms: number; overran: string } => {
  const left = runEndsAt - Date.now();
  return suiteMs <= left
    ? { ms: suiteMs, overran: `didn't finish within ${suiteMs / 1000} seconds` }
    : {
        ms: left,
        overran: `the version's tests ran past their ${runMs / 1000} seconds`,
      };
};

/**
 * How long a suite waits, at most, for a place in the sandbox its App
 * holds no more of (`busy`), asking again with a growing wait in between:
 * past it, the build is refused as the sandbox's, to try again.
 */
const placeWaitMs = 60_000;

/** The longest one wait between asks for a place. */
const placeRetryMs = 10_000;

/**
 * The longest one ask for a suite's session may wait in the supervisor
 * before it is refused: for its owner's place, then for a process.
 */
const suiteAskMs = 2 * sandboxWaitMs;

/**
 * Whose an App's test suites are in the sandbox: an owner of their own,
 * apart from the App's interactive calls. Not the runs of the workflows it
 * binds, whose loads hold their places for as long as their steps take,
 * so open runs never hold up its build. Not its
 * interactive calls' either: the functions its tests call run as the App's
 * own calls do, in sessions of the App's that are children of the suite's
 * (`parentSession`), and the sandbox counts a child against its owner's
 * share as any session: owned by the App too, a suite would take the very
 * place its tests' calls wait for.
 */
export const appTestOwnerOf = (app: string): string => `tests:${app}`;

/** Whether `error` says no place was free for the suite, before it ran. */
const noPlaceFor = (error: unknown): boolean =>
  noPlaceOf(error) ||
  (error instanceof SandboxUnavailableError && noPlaceOf(error.cause));

/**
 * What suite `path` answers, run over `host` in a sandbox session of its
 * own on `sandboxHost`, owned by the App, within `suiteMs` of wall clock
 * and its CPU time; given up on, its process freed, once it's past them.
 */
const runInSuiteSession = async (
  sandboxHost: Fetcher,
  host: FixtureHost,
  {
    owner,
    path,
    modules,
    testMs,
    suiteMs,
    runMs,
    cpuMs,
    runEndsAt,
    opened,
    packages,
  }: {
    owner: string;
    path: string;
    /** The suite's modules, but for its packages' files. */
    modules: Readonly<Record<string, string>>;
    /** Its packages' files, stored on the sandbox host before its session opens. */
    packages: PackageFiles;
    testMs: number;
    suiteMs: number;
    cpuMs: number;
    /** The version's whole test run's limit, for what an overrun says. */
    runMs: number;
    /** When the version's test run is over: the suite runs no later. */
    runEndsAt: number;
    opened: (callId: string) => void;
  }
): Promise<unknown> => {
  // Its packages' files where the sandbox host keeps them, before it asks
  // for a place: only those it lacks are sent.
  await storedOnHost(sandboxHost, packages);
  const giveUp = new AbortController();
  // Its time runs from when the sandbox gave it a place, not while it
  // waits for one: a wait that runs out is the sandbox's (`busy`, asked
  // for again, then unavailable), never the suite's failure.
  const overrun = Promise.withResolvers<never>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      codeSession(
        sandboxHost,
        {
          mainModule,
          modules: { ...modules, [mainModule]: sessionTestsMain(path, testMs) },
          packages: refsOf(packages.files),
          entrypoint: "AppTests",
          method: "run",
          args: [{ capability: suiteCapability(host) }],
          owner,
          cpuMs,
          wallMs: Math.min(suiteMs, runEndsAt - Date.now()),
        },
        {
          signal: giveUp.signal,
          opened: (callId) => {
            opened(callId);
            // Within what is left of the run once it has its place: a wait
            // for a place that took the rest is the sandbox's.
            const left = runEndsAt - Date.now();
            if (left <= 0) {
              overrun.reject(
                new SandboxUnavailableError(
                  `${path}: the version's tests waited for a place in the sandbox past their time: try again.`
                )
              );
              giveUp.abort();
              return;
            }
            const { ms, overran } = suiteDeadline({
              suiteMs,
              runMs,
              runEndsAt,
            });
            timer = setTimeout(() => {
              overrun.reject(new Error(overran));
            }, ms);
          },
        }
      ),
      overrun.promise,
    ]);
  } finally {
    clearTimeout(timer);
    giveUp.abort();
  }
};

/**
 * Runs `attempt`, asking again while the sandbox has no place for it
 * (`noPlaceFor`: refused before any of it ran), backing off up to
 * {@link placeRetryMs}, for up to {@link placeWaitMs} or `leftMs`,
 * whichever is less; past it, throws what the sandbox last said, its own
 * unavailability. No ask starts that could still be waiting past that
 * (its backoff and `askMs`, the longest one ask waits, together), and
 * nothing is queued in core: the supervisor's waiting room is the one
 * queue, as for builds (sandbox/platform-sandbox.ts).
 */
const askingForPlace = async <T>(
  attempt: () => Promise<T>,
  { leftMs, askMs }: { leftMs: number; askMs: number }
): Promise<T> => {
  const until = Date.now() + Math.min(placeWaitMs, leftMs);
  for (let wait = 1000; ; wait = Math.min(wait * 2, placeRetryMs)) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one ask at a time
      return await attempt();
    } catch (error) {
      if (!noPlaceFor(error) || Date.now() + wait + askMs > until) {
        throw error;
      }
    }
    // oxlint-disable-next-line no-await-in-loop -- one ask at a time
    await scheduler.wait(wait);
  }
};

/**
 * Why suite `path` fails, one line per failing test: run in an isolate of
 * its own, which loads the suite and runs it over a host of its own:
 * on-prem in a sandbox session on `sandboxHost`, elsewhere in a Loader
 * isolate of core's own.
 */
const suiteFailures = async (
  env: Env,
  sandboxHost: Fetcher | undefined,
  release: Release,
  ids: SchemaIds,
  path: string,
  {
    modules,
    packages,
  }: {
    /** The suite's modules, but for its packages' files. */
    modules: Readonly<Record<string, string>>;
    /** Its packages' files, loaded as its isolate starts, or on-prem stored on the sandbox host. */
    packages: PackageFiles;
  },
  {
    testMs,
    suiteMs,
    runMs,
    cleanupMs,
    cpuMs,
    runEndsAt,
  }: TestLimits & {
    /** When the version's whole test run is over (a time in milliseconds). */
    runEndsAt: number;
  }
): Promise<string[]> => {
  let parent: string | undefined;
  const host = fixtureHostFor(env, release, ids, {
    cleanupMs,
    testMs,
    ...(sandboxHost === undefined ? {} : { parent: () => parent }),
  });
  // Once the sandbox refused a function a test called, for its own
  // reasons, how the tests went isn't known, failed or passed (a test may
  // have caught the refusal), stopped or not: the sandbox's, to try
  // again, never read as the code's failure or its pass.
  const known = (failures: string[]): string[] => {
    if (host.sandboxRefused) {
      throw new SandboxUnavailableError(
        `${path}: the sandbox refused a function its tests called, for want of a place or as it was lost, so whether they pass isn't known: try again.`
      );
    }
    return failures;
  };
  const failed = (failure: string): string[] =>
    known([`${path}: ${failure}`.slice(0, maxFailureLength)]);
  let answer: unknown;
  try {
    if (sandboxHost === undefined) {
      // Its packages' texts loaded before the Loader is asked, so a busy
      // load is told as such, let go of once they are the Loader's (its
      // own copy), their slot held until its isolate started: its first
      // call (`started`), before the suite, whose tests start the App's
      // own server code, which needs the App's slot.
      const load = await packages.load();
      try {
        const entry = quietLoader(env.LOADER, { tracing, purpose: "appTest" })
          .get(null, () => {
            try {
              return {
                ...testSandbox,
                limits: { cpuMs },
                mainModule,
                modules: {
                  ...load.modulesWith({
                    ...modules,
                    [mainModule]: testsMain(path, testMs),
                  }),
                },
                env: {},
              };
            } finally {
              load.handOver();
            }
          })
          .getEntrypoint<AppTestsEntrypoint>("AppTests");
        const { ms, overran } = suiteDeadline({ suiteMs, runMs, runEndsAt });
        answer = await within(
          entry.run(host, () => {
            load.giveBack();
          }),
          ms,
          overran
        );
      } finally {
        load.giveBack();
      }
    } else {
      answer = await runInSuiteSession(sandboxHost, host, {
        owner: appTestOwnerOf(release.manifest.resourceId),
        path,
        modules,
        packages,
        testMs,
        suiteMs,
        runMs,
        cpuMs,
        runEndsAt,
        opened: (callId) => {
          parent = callId;
        },
      });
    }
  } catch (error) {
    // The sandbox's own unavailability, a place not free among it: never
    // the suite's failure, nor its pass.
    if (error instanceof SandboxUnavailableError) {
      throw error;
    }
    const cause = startFailure(error);
    if (cause !== undefined) {
      return failed(`its code doesn't load: ${cause}`);
    }
    // Past its deadline, or (on-prem) its CPU time, memory or wall clock,
    // its process gone, what it sent refused: the suite's failure.
    return failed(
      `it stopped: ${error instanceof Error ? error.message : String(error)}`
    );
  } finally {
    // Cleanup has a deadline of its own: a store or D1 that stalls holds
    // the build no longer. Whatever it didn't discard stays recorded
    // (`app_test_fixtures`), for the sweep; that alone fails no test.
    await within(host.closeAll(), cleanupMs).catch((error: unknown) => {
      log.warn("app_tests.cleanup_unfinished", errorFields(error));
    });
  }
  const outcome = outcomeSchema.safeParse(answer);
  if (!outcome.success) {
    return failed("it didn't report as appTest does");
  }
  if (!outcome.data.ok) {
    return failed(outcome.data.message);
  }
  // One result for each test the suite opened, by name, in order: a report
  // that leaves one out, or adds one, isn't the run's, and fails closed.
  const { results } = outcome.data.value;
  const reported = results.map(({ name }) => name);
  if (
    reported.length === 0 ||
    reported.length !== host.opened.length ||
    reported.some((name, index) => name !== host.opened[index])
  ) {
    return failed(
      `its report doesn't hold one result for each of the ${host.opened.length} tests it ran`
    );
  }
  return known(
    results.flatMap(({ name, failures: of }) =>
      of.map((failure) =>
        `${path}, "${name}": ${failure}`.slice(0, maxFailureLength)
      )
    )
  );
};

/**
 * Why a version's tests don't run where its release was sealed without
 * them: sealed before releases held their tests.
 */
const unsealedTestsMessage =
  "This version was built before tests were saved with it, so its tests can't run. Publish the App again as a new version.";

/**
 * Runs the App tests in `files` (release `release`'s version) and says
 * what fails, one line each: nothing when all pass, or there are none.
 * One suite after another, each in an isolate of its own with no name,
 * which goes once it is done.
 */
export const appTestFailures = async (
  env: Env,
  app: AppId,
  release: Release,
  files: AppFiles
): Promise<string[]> => {
  // What under tests/ is no suite, helper or fixture is refused by its
  // path alone, with no runtime: nothing there is passed over.
  const strays = strayTestFiles(files);
  if (strays.length > 0) {
    return strays
      .slice(0, maxFailures)
      .map((file) => `${file}: ${strayTestFileMessage(file)}`);
  }
  // Only suites need the runtime: fixtures and helpers alone run nothing.
  const suites = Object.keys(files).filter(isAppTestSuite).toSorted();
  if (suites.length === 0) {
    return [];
  }
  // Only where the runtime bounds App code's CPU, a sandbox host does, or
  // a deployment accepts that nothing does.
  let sandboxHost: Fetcher | undefined;
  try {
    sandboxHost = sessionHost(env);
  } catch (error) {
    if (error instanceof SandboxUnavailableError) {
      throw versionErrors.create("version.tests_unavailable", {
        remedy:
          "App tests run only where a sandbox bounds them: bind SANDBOX_HOST to the sandbox supervisor on this deployment.",
      });
    }
    throw error;
  }
  const limits = limitsOf(env);
  // Its tests as the release sealed them, with its server code and of the
  // same packages: never built again, so what they check is what it runs.
  const sealed = await sealedTests(env, release);
  if (sealed === undefined) {
    return [`tests: ${unsealedTestsMessage}`];
  }
  if ("diagnostics" in sealed) {
    return sealed.diagnostics
      .slice(0, maxFailures)
      .map(({ file, line, message }) =>
        `${file ?? "tests"}${line === undefined ? "" : `:${line}`}: ${message}`.slice(
          0,
          maxFailureLength
        )
      );
  }
  // The files of the approved packages its server code and its tests
  // load, as the release keeps them.
  const packages = [...release.packages, ...release.testPackages];
  const sdk = await workflowSdkModules(env.ASSETS);
  const ids = release.store === null ? {} : await releaseIdsOf(env, release);
  // The platform's modules last: no App module takes one's name. The
  // test harness's own build last of all: the root the suite's schema is
  // defined with is the one the harness reads it by (imports.ts,
  // `sdkImports`).
  const modules = {
    ...sealed.modules,
    ...release.modules,
    ...release.sdk,
    ...sdk.modules,
  };
  // In hand for each suite only as its isolate starts, in a slot of the
  // App's, and let go of once handed over (server-packages.ts); on-prem
  // stored on the sandbox host and named in its call (sandbox/host-client.ts
  // `storedOnHost`).
  const loaded = packageFilesOf(release.readPackages, packages, app);
  const failures: string[] = [];
  // The suites' time: the build is the compiler's, bounded on its own, its
  // waits for a place by {@link placeWaitMs}.
  const started = Date.now();
  for (const path of suites) {
    // Within the run's deadline, checked before each suite, which gets
    // what is left of it at most: a suite that can't start fails.
    const left = limits.runMs - (Date.now() - started);
    if (left <= 0) {
      failures.push(
        `${path}: didn't run: the version's tests ran past their ${limits.runMs / 1000} seconds`
      );
    } else {
      // What is left of the run once it has a place: a wait for one
      // takes from it.
      const runSuite = async (): Promise<string[]> => {
        const now = limits.runMs - (Date.now() - started);
        if (now <= 0) {
          throw new SandboxUnavailableError(
            `${path}: the version's tests waited for a place in the sandbox past their ${limits.runMs / 1000} seconds: try again.`,
            { started: false }
          );
        }
        return await suiteFailures(
          env,
          sandboxHost,
          release,
          ids,
          path,
          { modules, packages: loaded },
          { ...limits, runEndsAt: started + limits.runMs }
        );
      };
      failures.push(
        // One suite at a time: each runs its own isolate and stores; on
        // the sandbox, asked for again while it has no place for it.
        // oxlint-disable-next-line no-await-in-loop -- see above
        ...(await (sandboxHost === undefined
          ? runSuite()
          : askingForPlace(runSuite, { leftMs: left, askMs: suiteAskMs })))
      );
    }
  }
  return failures.slice(0, maxFailures);
};

/**
 * Refuses version `version` of App `app` (with its `files`) while any of
 * its App tests fails (`version.tests_failed`, with the failures): run
 * as a version is built. A version without tests passes.
 */
export const requireAppTestsPass = async (
  env: Env,
  app: AppId,
  version: number,
  files: AppFiles
): Promise<void> => {
  if (!Object.keys(files).some(isUnderAppTests)) {
    return;
  }
  const release = await loadRelease(env, app, version);
  const failures = await appTestFailures(env, app, release, files);
  if (failures.length > 0) {
    throw versionErrors.create("version.tests_failed", { version, failures });
  }
};
