// oxlint-disable max-classes-per-file -- one suite's host, and the session it opens for each test
import {
  appModuleName,
  isAppTestSuite,
  isUnderAppTests,
  strayTestFileMessage,
  strayTestFiles,
  kitModuleName,
  workflowSdkModules,
} from "@grasp-os/compiler";
import type { AppCodeBuild, Diagnostic } from "@grasp-os/compiler";
import { declaredPermission, manifestText } from "@grasp-os/runtime/host";
import {
  appTestTimeoutMs,
  maxAppTestName,
  maxAppTests,
} from "@grasp-os/runtime/testing";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import { functionRequestMaxBytes } from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";
import type { FunctionResult } from "@grasp-os/shared/functions";
import {
  appIdSchema,
  identifierSchema,
  storeIdSchema,
} from "@grasp-os/shared/ids";
import type { AppId, StoreId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { loweredLimit } from "@grasp-os/shared/lowered-limit";
import {
  serverPackageBytes,
  tooLargeTogetherSentence,
} from "@grasp-os/shared/packages";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { quietLoader } from "@grasp-os/shared/quiet-loader";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import { isolateArgumentDepth } from "@grasp-os/shared/stores";
import { waitUntil } from "cloudflare:workers";
import { eq, lt } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  publicFunctionOf,
  readFunctionRequest,
  refusalOf,
} from "./app-functions.ts";
import { checkedCode, withPackagesKept } from "./app-inspection.ts";
import { fixturePeople } from "./app-people.ts";
import { loadRelease, sealedSourceOf } from "./app-releases.ts";
import type { Release } from "./app-releases.ts";
import { releaseIdsOf } from "./apps.ts";
import { sweptBoth } from "./cleanup.ts";
import type { Swept } from "./cleanup.ts";
import { discardFixtureStore, openFixtureStore } from "./data-stores.ts";
import type { OpenStore } from "./data-stores.ts";
import { appTestFixtures } from "./db/core/schema.ts";
import { hostFunctionCall } from "./function-host.ts";
import type { Invocation } from "./function-host.ts";
import { buildAppTests } from "./pages.ts";
import type { WithManifest } from "./pages.ts";
import { platformPlaceWaitMs } from "./platform-sandbox.ts";
import { QuerySubscriptions } from "./query-subscriptions.ts";
import type {
  LiveRead,
  Reader,
  SnapshotCallback,
} from "./query-subscriptions.ts";
import {
  hostedRelease,
  noStore,
  testRunEnded,
  testRunStarted,
} from "./release-runner.ts";
import type { IsolateKind } from "./release-runner.ts";
import {
  capability,
  noPlaceOf,
  runInSession,
  sandboxVerdictOf,
} from "./sandbox-session.ts";
import type {
  SessionCall,
  SessionCapability,
  SessionOptions,
} from "./sandbox-session.ts";
import { sandbox } from "./sandbox.ts";
import {
  SandboxUnavailableError,
  sandboxWaitMs,
  sessionHost,
} from "./sandboxed.ts";
import type { SchemaIds } from "./schema-changes.ts";
import {
  loadPackages,
  packageFilesReader,
  packageRoomWaitMs,
  serverPackagesOf,
} from "./server-packages.ts";
import type { PackageLoad, PackageReader } from "./server-packages.ts";
import { Subscription } from "./subscription.ts";
import { openTestTransaction } from "./test-transactions.ts";
import type { TestTransaction } from "./test-transactions.ts";
import { fixtureModelRequests } from "./workflows/fixture-calls.ts";
import { answerFixtureDecision } from "./workflows/fixture-decisions.ts";
import {
  advanceFixtureClocks,
  discardFixtureRuns,
  fixtureRunOutcome,
  fixtureRunWaits,
  fixtureTaskCompletions,
  startFixtureRun,
  sweepFixtureRuns,
} from "./workflows/fixture-runs.ts";
import type { FixtureRunStarted } from "./workflows/fixture-runs.ts";

// The trusted test runner for an App's tests (spec 28.2): every suite in
// `tests/**.test.ts` runs whenever a version of the App is published,
// and a failing test refuses it (`requireAppTestsPass`, called by
// app-publish.ts), an older version restored and published included. The
// suites are
// App code, written with `appTest` (`@grasp-os/sdk/testing`); the host
// they call is core's, and real. Threat model, and how each is closed:
//
// - Test code reaches what it shouldn't: it runs in a Loader isolate with
//   no env and no network, as App code does, holding only the host below.
//   The compiler holds it to the SDK's root and testing modules, its own
//   files, the schema and the public `@server/_generated/api` references (app-code.ts):
//   never the App's handlers, so a test can't run a function except
//   through the host.
// - A test's calls skip what a real call goes through: each is resolved
//   against the App's release exactly as a page's is
//   (`publicFunctionOf`: public functions only, of this release and
//   contract), then run through the function host (`hostFunctionCall`) on
//   the release's own runner, isolate and store host. Only the principal
//   and the store are the fixture's. A principal's live query
//   (`subscribe`) is followed by the realtime manager a page's page
//   follows one through (query-subscriptions.ts), each principal as a
//   connection of its own: only who reads, the release and the store are
//   the fixture's, so its snapshots are read as that principal, gated and
//   ordered as a page's are.
// - Tests read or change the App's data: each test runs on a store of its
//   own, created empty for it with the release's schema and discarded
//   after it. A fixture store is never in the store inventory, so
//   nothing opens or binds it as a business store, and its object refuses
//   to be discarded once it is listed (`DataStore.discardFixture`). Its
//   principals are the fixture's (`fixture-<name>`), never a person of
//   the organization, and no resource (connection, Knowledge, model) is
//   bound for them: a function that reaches one is refused, as outside
//   systems aren't the tests' to touch.
// - A test run dies half-way and leaves its stores: each is recorded
//   (`app_test_fixtures`) before its object is first touched, and the row
//   goes only once the object is discarded, so the clock's daily cleanup
//   discards what a run left (`sweepTestFixtures`).
// - Test code spins, hangs or answers nonsense: its isolate has a CPU
//   limit; each test, each suite and the whole run a deadline (`limitsOf`),
//   and an App at most `maxAppTestSuites` suites; the report is read
//   through a bounded schema and must hold one result for each test the
//   suite opened, by name, in order, or the suite fails. A call on a
//   session that has ended is refused, and a store discarded refuses
//   every call after, so a test that ran past its deadline changes
//   nothing more.
// - Live queries outlive their test: a session releases every one its
//   test didn't before it discards its store, and its principals' reads
//   are refused from then on, which ends any read already under way.
// - App tests run where nothing bounds them: off Cloudflare each suite runs
//   in a sandbox session of its own (`sessionHost`, sandbox-session.ts),
//   its CPU time, memory and wall clock bounded by the supervisor, owned
//   by the App's tests (`appTestOwnerOf`), so the App holds at most that
//   owner's share of the pool for them, and its open runs (an owner of
//   their own) can't hold up its activation. Its code's failure is only what the sandbox
//   blames the code for (`codeSession`); a place not free (`busy`) is
//   asked for again for a while, then refused as the sandbox's, to try
//   again, and never read as the suite's pass or failure. Without the
//   sandbox host a version with App tests is refused
//   (`version.tests_unavailable`), saying so.
// - A suite in a session reaches core's host past what one session
//   passes: workerd sends no stub to another process, and a session
//   passes only the capabilities core names as arguments. So it gets one,
//   the suite's host by numbers (`NumberedFixtureHost`): each test's
//   session and live query is the number it was answered, kept in that
//   suite's host alone; the isolate builds the objects `runAppSuite` takes
//   from it (`sessionTestsMain`), which nothing in core relies on. The
//   functions its tests call run as children of the suite's session
//   (`parentSession`), in its process's reserve, ending with it.

/** An App's files at one version, by path. */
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

type AppFiles = Readonly<Record<string, string>>;

/** How an App's tests run: as App code, with more CPU than one call. */
const testSandbox = {
  ...sandbox,
  limits: { cpuMs: 30_000 },
} satisfies Omit<WorkerLoaderWorkerCode, "mainModule" | "modules">;

/** How long a test, a suite and a version's whole test run may take. */
interface TestLimits {
  testMs: number;
  suiteMs: number;
  runMs: number;
  /** How long a suite's cleanup may take: discarding its stores. */
  cleanupMs: number;
  /** The CPU time a suite's isolate may use. */
  cpuMs: number;
}

/**
 * The limits on an App's tests: one test the SDK's `appTestTimeoutMs`,
 * one suite 2 minutes, and all of a version's suites 10 minutes, checked
 * before each suite starts; after each suite, discarding its stores 10
 * seconds, so at most 20 suites add 200 s to the run; a suite's isolate
 * its sandbox's CPU time. `APP_TEST_LIMITS_MS` (tests only) lowers them.
 */
const defaultLimits: TestLimits = {
  testMs: appTestTimeoutMs,
  suiteMs: 120_000,
  runMs: 10 * 60_000,
  cleanupMs: 10_000,
  cpuMs: testSandbox.limits.cpuMs,
};

/**
 * How long ago a fixture store must have been recorded for the sweep to
 * discard it: well past the longest a version's test run may take
 * (`defaultLimits.runMs`), so the sweep never discards the store of a
 * test still running. Raise it with the run's limit.
 */
const fixtureLeftAfterMs = 60 * 60_000;

/** The most workflow runs one test may start (`FixtureSession.start`). */
const maxRunsPerTest = 10;

/** The limits in force: the defaults, or lower ones where tests set them. */
const limitsOf = (env: Pick<Env, "APP_TEST_LIMITS_MS">): TestLimits => {
  const [testMs, suiteMs, runMs, cleanupMs, cpuMs] = (
    env.APP_TEST_LIMITS_MS ?? ""
  )
    .split("/")
    .map(Number);
  return {
    testMs: loweredLimit(testMs, defaultLimits.testMs),
    suiteMs: loweredLimit(suiteMs, defaultLimits.suiteMs),
    runMs: loweredLimit(runMs, defaultLimits.runMs),
    cleanupMs: loweredLimit(cleanupMs, defaultLimits.cleanupMs),
    cpuMs: loweredLimit(cpuMs, defaultLimits.cpuMs),
  };
};

/** Most leftover fixture stores one sweep discards. */
const sweepPage = 50;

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
  async run(host) {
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
  run: (host: FixtureHost) => Promise<unknown>;
}

/** What the suite's isolate answers, as far as core reads it. */
const outcomeSchema = z.union([
  z.object({
    ok: z.literal(true),
    value: z.object({
      results: z
        .array(
          z.object({
            name: z.string().max(200),
            failures: z.array(z.string()).max(maxFailures),
          })
        )
        .max(maxAppTests),
    }),
  }),
  z.object({ ok: z.literal(false), message: z.string() }),
]);

/** The most JSON one run's model answers hold (`TestStartOptions.models`). */
const maxModelAnswers = 256 * 1024;

/** The most people one test acts as (`t.withIdentity`). */
const maxIdentitiesPerTest = 20;

/** A binding's alias, as a workflow declares it. */
const aliasSchema = z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/u);

/**
 * How a test's identity is named: as a workflow's decision names its
 * recipients (`person:<name>`, resource-decisions.ts), so any identity
 * can be asked one.
 */
const identityNamePattern = /^[\w-]{1,64}$/u;

/** Who a test acts as, as `t.withIdentity` registers them (`identify`). */
const identitySchema = z.strictObject({
  /** Their name: the same name in one test is the same person. */
  name: z.string().regex(identityNamePattern, {
    message:
      "A name is letters, digits, _ and -, at most 64: as a decision's recipients name someone.",
  }),
  role: z.enum(["user", "builder"]),
  /** The teams they are in (team IDs, as a table's `team` rules match them). */
  teams: z.array(identifierSchema).max(20),
});

/** Someone a test acts as, as its session knows them. */
interface TestIdentity {
  readonly name: string;
  /** Who core runs their calls for: `fixture-<name>`, never a person's ID. */
  readonly principal: string;
  readonly role: "user" | "builder";
  readonly teams: readonly string[];
}

/**
 * What a test gives a run it starts (`TestStartOptions`, deciders by
 * name): its parameter values, a parameter not named taking its declared
 * default, never the organization's own; who may answer its decisions, by
 * the decision binding's alias, as the test's identities
 * (workflows/fixture-decisions.ts); what each of its model bindings
 * answers, by alias, so no model is asked (workflows/fixture-calls.ts);
 * and a fault, the task after whose step the run is restarted.
 */
const startOptionsSchema = z.strictObject({
  params: z.record(z.string(), z.json()).optional(),
  deciders: z
    .record(aliasSchema, z.array(z.string().regex(identityNamePattern)).max(20))
    .optional(),
  models: z
    .record(aliasSchema, z.json())
    // Kept with each run the test starts: well within a row.
    .refine((models) => JSON.stringify(models).length <= maxModelAnswers, {
      message: `A run's model answers are at most ${maxModelAnswers / 1024} KiB of JSON.`,
    })
    .optional(),
  restartAfterStep: z
    .string()
    .regex(/^[A-Za-z][A-Za-z0-9_-]{0,127}$/u)
    .optional(),
});

/** Who a test acts as, read from `t.withIdentity`'s request. */
const identityOf = (
  request: unknown
): z.infer<typeof identitySchema> | { error: string } => {
  let data: unknown;
  try {
    data = typeof request === "string" ? JSON.parse(request) : undefined;
  } catch {
    data = undefined;
  }
  const parsed = identitySchema.safeParse(data);
  return parsed.success
    ? parsed.data
    : {
        error: `t.withIdentity takes { name, role?: "user" | "builder", teams?: ["<team ID>"] }: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      };
};

/**
 * Creates fixture store `id` for a test of `release`: recorded first, so
 * the sweep finds it whatever happens next, then its tables defined with
 * the release's schema, for the release, as a seal defines them.
 */
const createFixtureStore = async (
  env: Env,
  release: Release,
  ids: SchemaIds
): Promise<OpenStore> => {
  // A release's resource ID is the App it was sealed for.
  const app = appIdSchema.parse(release.manifest.resourceId);
  const id = storeIdSchema.parse(crypto.randomUUID());
  await drizzle(env.DB).insert(appTestFixtures).values({
    storeId: id,
    appId: app,
    version: release.manifest.resourceVersion,
    createdAt: new Date(),
  });
  const store = openFixtureStore(env, id);
  await store.applySchema({
    manifest: manifestText(release.app.schema),
    ids,
    actor: { type: "app", appId: app, part: "server" },
  });
  return store;
};

/**
 * Discards fixture store `id`, then forgets it: whether it went. Failing,
 * it is left recorded, for the sweep.
 */
const discardFixture = async (env: Env, id: StoreId): Promise<boolean> => {
  try {
    await discardFixtureStore(env, id);
    await drizzle(env.DB)
      .delete(appTestFixtures)
      .where(eq(appTestFixtures.storeId, id));
    return true;
  } catch (error) {
    log.error("app_tests.discard_failed", { store: id, ...errorFields(error) });
    return false;
  }
};

/**
 * What an untrusted test isolate reaches of core: every argument within
 * the bounds of one call's request, however it was sent.
 */
const TestTarget = boundedRpcTarget({
  depth: isolateArgumentDepth,
  size: functionRequestMaxBytes,
});

/** What ends a test's call or live read once its session closed. */
const sessionEnded = (): Error =>
  new Error("This test has ended: its calls change nothing more.");

/** Releases `stub` when it is an RPC stub; anything else holds nothing. */
const disposeStub = (stub: object): void => {
  const dispose: unknown = Reflect.get(stub, Symbol.dispose);
  if (typeof dispose === "function") {
    Reflect.apply(dispose, stub, []);
  }
};

/**
 * `given`, a test isolate's callback, kept past the call that passed it:
 * an RPC stub is let go of when that call returns unless it is
 * duplicated.
 */
const keptCallback = (given: object): object => {
  const dup: unknown = Reflect.get(given, "dup");
  const kept: unknown =
    typeof dup === "function" ? Reflect.apply(dup, given, []) : given;
  if (typeof kept !== "function") {
    throw new TypeError("A live query's callback is a function.");
  }
  return kept;
};

/** How long a test's `onLost` may take before its stubs are let go of anyway. */
const lostNoticeMs = 10_000;

/** Calls `kept`, a test's callback (`keptCallback`), with `args`. */
const callBack = async (kept: object, ...args: unknown[]): Promise<void> => {
  if (typeof kept === "function") {
    await Reflect.apply(kept, undefined, args);
  }
};

/**
 * A test's two callbacks as the realtime manager holds a page's
 * (`SnapshotCallback`): each push goes to `onSnapshot`, and once the
 * manager lets go of the last hold it took (`dup`), `onLost` is told, as
 * a page is when core lets go of its stub; then both of the test's stubs
 * are released. They are kept only once the manager takes its hold, in
 * the call that passed them: a subscription refused before then holds
 * nothing. Once its test has `ended`, nothing more is sent to the test's
 * isolate: nobody there listens, and the isolate may be done with its run.
 */
const testCallback = (
  onSnapshot: object,
  onLost: object,
  ended: () => boolean
): SnapshotCallback => {
  let kept: { readonly snapshot: object; readonly lost: object } | undefined;
  let holds = 0;
  const lost = async (): Promise<void> => {
    if (kept === undefined) {
      return;
    }
    const { snapshot, lost: toLost } = kept;
    const { promise: noticed, resolve } = Promise.withResolvers<null>();
    // Waited for `lostNoticeMs` at most: a test that never answers still
    // has both of its stubs let go of.
    const timer = setTimeout(() => {
      resolve(null);
    }, lostNoticeMs);
    const notice = async (): Promise<void> => {
      try {
        if (!ended()) {
          await callBack(toLost);
        }
      } catch {
        // The test's isolate is gone already.
      }
      resolve(null);
    };
    try {
      void notice();
      await noticed;
    } finally {
      clearTimeout(timer);
      disposeStub(snapshot);
      disposeStub(toLost);
    }
  };
  const hold = (): SnapshotCallback => {
    holds += 1;
    let held = true;
    return Object.assign(
      async (push: QuerySnapshotPush): Promise<void> => {
        if (!held || ended() || kept === undefined) {
          throw new Error("This live query was let go of.");
        }
        await callBack(kept.snapshot, push);
      },
      {
        dup: (): SnapshotCallback => {
          if (kept === undefined) {
            const snapshot = keptCallback(onSnapshot);
            try {
              kept = { snapshot, lost: keptCallback(onLost) };
            } catch (error) {
              // Neither is kept: the one already duplicated is let go of.
              disposeStub(snapshot);
              throw error;
            }
          }
          return hold();
        },
        [Symbol.dispose]: (): void => {
          if (!held) {
            return;
          }
          held = false;
          holds -= 1;
          if (holds === 0) {
            // Past the release, which may end the request that made it:
            // left to it, the test's stubs would never be let go of.
            waitUntil(lost());
          }
        },
      }
    );
  };
  return hold();
};

/** One principal's live queries: a connection of its own, and who it is. */
interface PrincipalQueries {
  readonly queries: QuerySubscriptions<Reader>;
  readonly reader: Reader;
}

/**
 * What `work` answers, or a rejection once `ms` have passed, saying
 * `overran` (by default that it didn't finish within them).
 */
const within = async <T>(
  work: Promise<T>,
  ms: number,
  overran = `didn't finish within ${ms / 1000} seconds`
): Promise<T> => {
  const limit = deadline(ms);
  try {
    return await Promise.race([work, whenAborted(limit.signal)]);
  } catch (error) {
    if (limit.stopped() === "timeout") {
      throw new Error(overran, { cause: error });
    }
    throw error;
  } finally {
    limit.clear();
  }
};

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

/** What a suite's sessions are opened with. */
interface SessionContext {
  readonly env: Env;
  readonly release: Release;
  /**
   * The isolate its functions run in: one of this suite's run alone, so no
   * run finds what an earlier one, of an earlier publish too, left in the
   * App's module state (release-runner.ts `IsolateKind`).
   */
  readonly isolate: IsolateKind;
  /** The stable IDs its version's definition gives its schema. */
  readonly ids: SchemaIds;
  /** How long discarding a session's store may take (`TestLimits`). */
  readonly cleanupMs: number;
  /**
   * On-prem, the suite's sandbox session (its call ID), whose child each
   * function a test calls runs in; undefined elsewhere.
   */
  readonly parent: () => string | undefined;
  /**
   * Set once the sandbox refused a function a test called for its own
   * reasons, not its code's (`sandboxRefusals`): how the suite went may be
   * the sandbox's doing then.
   */
  readonly sandbox: { refused: boolean };
  /** How long one test may run: its session's calls wait no longer. */
  readonly testMs: number;
  /**
   * On-prem, what runs the suite's calls one at a time (`OneAtATime`);
   * undefined where they run as they come.
   */
  readonly calls: OneAtATime | undefined;
}

/** A call that waited for the test's calls before it past the test's time. */
const waitedTooLong = (): Error =>
  functionErrors.create("function.deadline_exceeded");

/**
 * Runs a suite's calls one at a time, in the order they came: on-prem,
 * where each runs in a child session of the suite's, and the sandbox runs
 * one child of a session and lets one more wait, refusing any past them
 * (scripts/workerd-sandbox.ts, `#childRoom`). A test that makes three at
 * once (`Promise.all`, or a live query read again meanwhile) would have
 * the third refused for the sandbox's reasons, not its own.
 */
class OneAtATime {
  #last: Promise<void> = Promise.resolve();

  /**
   * What `work` answers, run once every call that came before it has
   * settled; refused (`function.deadline_exceeded`) once `until` (a time
   * in milliseconds) passes while it waits.
   */
  async run<T>(until: number, work: () => Promise<T>): Promise<T> {
    const before = this.#last;
    const done = Promise.withResolvers<null>();
    this.#last = (async (): Promise<void> => {
      await before;
      await done.promise;
    })();
    try {
      const left = until - Date.now();
      if (left <= 0) {
        throw waitedTooLong();
      }
      try {
        await within(before, left);
      } catch {
        throw waitedTooLong();
      }
      return await work();
    } finally {
      done.resolve(null);
    }
  }
}

/**
 * What a function's call is refused with when the sandbox, not its code,
 * stopped it (function-host.ts, `sandboxFailureOf`): its owner at its share,
 * the sandbox down or lost, or the call it ran in over.
 */
const sandboxRefusals: ReadonlySet<string> = new Set([
  "function.sandbox_busy",
  "function.sandbox_unavailable",
  "function.sandbox_lost",
  "function.ended",
]);

/** The furthest a test moves its runs' clock on, in all: a year. */
const maxClockAdvanceMs = 366 * 24 * 60 * 60 * 1000;

/**
 * What a test's request (its JSON text, within a call's bounds) holds;
 * nothing for any other value, which what reads it refuses.
 */
const jsonRequestOf = (request: unknown): unknown => {
  if (typeof request !== "string" || request.length > functionRequestMaxBytes) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(request);
    return parsed;
  } catch {
    return undefined;
  }
};

/** The most of an answer's JSON text a test sends (`respond`). */
const maxAnswerLength = 64 * 1024;

/** The answer `request` (its JSON text) is; nothing for any other value. */
const answerOf = (request: unknown): unknown => {
  if (typeof request !== "string" || request.length > maxAnswerLength) {
    return undefined;
  }
  try {
    const parsed: unknown = JSON.parse(request);
    return parsed;
  } catch {
    return undefined;
  }
};

/** One test's session: its principals' calls, on a fixture store of its own. */
class FixtureSession extends TestTarget {
  readonly #env: Env;
  readonly #release: Release;
  readonly #isolate: IsolateKind;
  readonly #ids: SchemaIds;
  readonly #cleanupMs: number;
  readonly #parent: () => string | undefined;
  readonly #sandbox: { refused: boolean };
  readonly #calls: OneAtATime | undefined;
  /** When the test's time is up: its calls wait for others no longer. */
  readonly #endsAt: number;
  /** Who the test acts as, by name (`identify`). */
  readonly #identities = new Map<string, TestIdentity>();
  /** The transactions it opened (`begin`), by number; ended ones undefined. */
  readonly #transactions: (TestTransaction | undefined)[] = [];
  /** How far its runs' clock is moved on, in ms (`advanceClock`). */
  #clockMs = 0;
  /**
   * The starts and clock moves under way, one after another: a start
   * reads the clock and joins `#runs` before a move takes the runs to
   * move, so a run started alongside a move is never left behind it.
   */
  #clockTurn: Promise<null> = Promise.resolve(null);

  /** `work`, once every start and clock move before it has settled. */
  async #inClockTurn<T>(work: () => Promise<T>): Promise<T> {
    const before = this.#clockTurn;
    const { promise: done, resolve } = Promise.withResolvers<null>();
    this.#clockTurn = done;
    try {
      await before;
      return await work();
    } finally {
      resolve(null);
    }
  }
  #store: Promise<OpenStore> | undefined;
  #closed = false;
  /** Each principal's live queries, by name (`subscribe`). */
  readonly #queries = new Map<string, PrincipalQueries>();
  /** The live queries not released yet, which `close` releases. */
  readonly #following = new Set<Subscription>();
  /**
   * The workflow runs its principals started, by the number each start
   * answered (`start`): the test asks of these alone, and `close` removes
   * them.
   */
  readonly #runs: FixtureRunStarted[] = [];
  /**
   * The starts admitted against `maxRunsPerTest`, under way or done: one
   * is counted before it awaits anything, so starts at once can't each
   * find room for one more.
   */
  #starts = 0;

  constructor(context: SessionContext) {
    super();
    this.#env = context.env;
    this.#release = context.release;
    this.#isolate = context.isolate;
    this.#ids = context.ids;
    this.#cleanupMs = context.cleanupMs;
    this.#parent = context.parent;
    this.#sandbox = context.sandbox;
    this.#calls = context.calls;
    this.#endsAt = Date.now() + context.testMs;
  }

  /** Identity `name`, whom the test named (`identify`); throws for anyone else. */
  #identityOf(name: unknown): TestIdentity {
    const identity =
      typeof name === "string" ? this.#identities.get(name) : undefined;
    if (identity === undefined) {
      throw new Error(
        `The test has no identity named ${JSON.stringify(name)}: name them with t.withIdentity first.`
      );
    }
    return identity;
  }

  /** The session's store, created on first use. */
  async #storeOf(): Promise<OpenStore> {
    if (this.#release.store === null) {
      return noStore();
    }
    // Closed meanwhile (a test past its deadline): no store is made that
    // nothing would discard but the sweep.
    if (this.#closed) {
      throw sessionEnded();
    }
    this.#store ??= createFixtureStore(this.#env, this.#release, this.#ids);
    return await this.#store;
  }

  /**
   * Registers who the test acts as (`t.withIdentity`, `request` its JSON
   * text): why they can't be, nothing when they can. Answered, never
   * thrown, so the session stays whole and only the test fails. The same
   * name is the same person, so naming them again with another role or
   * other teams is refused.
   */
  // oxlint-disable-next-line require-await
  async identify(request: unknown): Promise<string | undefined> {
    if (this.#closed) {
      throw sessionEnded();
    }
    const read = identityOf(request);
    if ("error" in read) {
      return read.error;
    }
    const teams = [...new Set(read.teams)].toSorted();
    const known = this.#identities.get(read.name);
    if (known !== undefined) {
      return known.role === read.role &&
        canonicalJson(known.teams) === canonicalJson(teams)
        ? undefined
        : `${JSON.stringify(read.name)} is already someone with role ${known.role} in ${known.teams.length === 0 ? "no team" : `teams ${known.teams.join(", ")}`}: the same name is the same person.`;
    }
    if (this.#identities.size >= maxIdentitiesPerTest) {
      return `A test acts as at most ${maxIdentitiesPerTest} people.`;
    }
    this.#identities.set(read.name, {
      name: read.name,
      principal: `fixture-${read.name}`,
      role: read.role,
      teams,
    });
    return undefined;
  }

  /**
   * Calls a function as principal `name`, as a page's call is resolved
   * and run, and answers its result's JSON text. Never throws for the
   * call: a refusal is its result, as the caller would get it.
   */
  async call(name: unknown, request: unknown): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    const identity = this.#identityOf(name);
    return JSON.stringify(await this.#invoke(identity, request));
  }

  /**
   * What a call of `identity`'s on `store` runs as: the test's person,
   * with their role and teams, which nothing changes while the test runs,
   * on a store only the test reaches, until its wall-clock limit.
   */
  #invocationOf(
    identity: TestIdentity,
    store: OpenStore,
    requestId: string
  ): Invocation {
    return {
      principal: identity.principal,
      origin: "test",
      // The test's person calling, and nobody else to read.
      people: fixturePeople(
        identity.principal,
        identity.name,
        identity.role,
        declaredPermission(this.#release.app, "people", "people") !== undefined
      ),
      actor: { type: "person", userId: identity.principal },
      // The test's store holds no one's data: nothing to record.
      sensitiveReads: null,
      consumer: {
        resourceId: this.#release.manifest.resourceId,
        resourceVersion: this.#release.manifest.resourceVersion,
      },
      store,
      requestId,
      deadline: Date.now() + platformLimits.serverInvocationWallMs,
      runId: null,
      authorize: async () =>
        await Promise.resolve({
          appMember: true,
          appBuilder: identity.role === "builder",
          teams: [...identity.teams],
        }),
    };
  }

  /**
   * Runs the call `request` names as `identity`, as a page's call is
   * resolved and run: its result, a refusal included.
   * A live read (`live`) runs only a query, by its deadline, and is told
   * what the query read of the session's store.
   */
  async #invoke(
    identity: TestIdentity,
    request: unknown,
    live?: {
      readonly deadline: number;
      readonly observe: (
        storeId: StoreId,
        readSet: Record<string, number>
      ) => void;
    }
  ): Promise<FunctionResult> {
    const requestId = crypto.randomUUID();
    try {
      const call = readFunctionRequest(request);
      // A live query follows a query only, as a page's does.
      if (live !== undefined && call.reference.kind !== "query") {
        throw functionErrors.create("contract.invalid_request");
      }
      const path = publicFunctionOf(this.#release, call.reference);
      const store = await this.#storeOf();
      // On-prem, after the suite's calls before it: its time starts then.
      const run = async (): Promise<FunctionResult> => {
        const wallEnd = Date.now() + platformLimits.serverInvocationWallMs;
        const invocation: Invocation = {
          ...this.#invocationOf(identity, store, requestId),
          deadline: Math.min(wallEnd, live?.deadline ?? wallEnd),
          // No resources: outside systems aren't the tests' to reach.
          ...(live === undefined || this.#release.store === null
            ? {}
            : {
                observeReads: (readSet: Record<string, number>) => {
                  live.observe(store.id, readSet);
                },
              }),
        };
        // On-prem, in the suite's session's process: a child of it.
        const parentSession = this.#parent();
        const result = await hostFunctionCall(
          hostedRelease(this.#env, this.#release, this.#isolate),
          invocation,
          { path, kind: call.reference.kind },
          call.args,
          {
            ...(call.idempotencyKey === undefined
              ? {}
              : { idempotencyKey: call.idempotencyKey }),
            ...(parentSession === undefined ? {} : { parentSession }),
          }
        );
        // Only while the test runs: a call it didn't wait for, refused as
        // the suite's session ends, tells nothing of how the tests went.
        if (
          !result.ok &&
          sandboxRefusals.has(result.error.code) &&
          !this.#closed
        ) {
          this.#sandbox.refused = true;
        }
        return result;
      };
      return this.#calls === undefined
        ? await run()
        : await this.#calls.run(
            Math.min(this.#endsAt, live?.deadline ?? this.#endsAt),
            run
          );
    } catch (error) {
      return { ok: false, error: refusalOf(error, requestId) };
    }
  }

  /**
   * The options a start is given (`TestStartOptions`, deciders by name),
   * as JSON text; refused (`contract.invalid_args`) unless each decider is
   * someone the test named.
   */
  #startOptionsOf(options: unknown): z.infer<typeof startOptionsSchema> {
    let data: unknown;
    try {
      data = typeof options === "string" ? JSON.parse(options) : undefined;
    } catch {
      data = undefined;
    }
    const given = functionErrors.parse(
      "contract.invalid_args",
      startOptionsSchema,
      data
    );
    for (const names of Object.values(given.deciders ?? {})) {
      for (const decider of names) {
        this.#identityOf(decider);
      }
    }
    return given;
  }

  /**
   * Starts, as identity `name`, the workflow `request` names (a call of
   * its reference's `start` mutation): the run, a real one of the workflow version the
   * release under test binds, with nothing of the organization's around it
   * (fixture-runs.ts). Answers the JSON text of an `FunctionResult`: the
   * run's number in this session, or why it was refused.
   */
  async start(
    name: unknown,
    request: unknown,
    options: unknown
  ): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    const identity = this.#identityOf(name);
    const requestId = crypto.randomUUID();
    let result: FunctionResult;
    try {
      // A test holds at most `maxRunsPerTest` runs: each is real work.
      if (this.#starts >= maxRunsPerTest) {
        throw functionErrors.create("function.call_limit");
      }
      const given = this.#startOptionsOf(options);
      this.#starts += 1;
      let recorded = false;
      let number: number;
      try {
        number = await this.#inClockTurn(async () => {
          // Closed while it waited its turn: nothing to start.
          if (this.#closed) {
            throw sessionEnded();
          }
          const run = await startFixtureRun(
            this.#env,
            this.#release,
            identity.principal,
            request,
            {
              params: given.params ?? {},
              deciders: given.deciders ?? {},
              models: given.models ?? {},
              ...(given.restartAfterStep === undefined
                ? {}
                : { restartAfterStep: given.restartAfterStep }),
              clockMs: this.#clockMs,
              deadline: this.#endsAt,
              recorded: () => {
                recorded = true;
              },
            }
          );
          // Among the runs a clock move after it moves, unless it was
          // closed meanwhile: what started goes then, as nothing else
          // would remove it but the sweep.
          if (this.#closed) {
            await discardFixtureRuns(this.#env, [run.runId]);
            throw sessionEnded();
          }
          // Its number in the session, taken as it joins.
          return this.#runs.push(run) - 1;
        });
      } catch (error) {
        // Refused before it was recorded: its room goes back. One recorded
        // was a run, removed again (`startFixtureRun`): its room stays
        // taken, so failing starts can't add up past the limit.
        if (!recorded) {
          this.#starts -= 1;
        }
        throw error;
      }
      result = { ok: true, value: { run: number } };
    } catch (error) {
      result = { ok: false, error: refusalOf(error, requestId) };
    }
    return JSON.stringify(result);
  }

  /** Run `run`, which `start` answered; throws for any other. */
  #runOf(run: unknown): FixtureRunStarted {
    const id =
      typeof run === "number" && Number.isSafeInteger(run)
        ? this.#runs[run]
        : undefined;
    if (id === undefined) {
      throw new Error("No run of this test has that number.");
    }
    return id;
  }

  /**
   * How run `run` ended (fixture-runs.ts, `FixtureRunOutcome`), waiting
   * for its end until the test's own: as JSON text, `null` when it hadn't
   * ended by then.
   */
  async runOutcome(run: unknown): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    // Asked until the test's time is up, or its session closes.
    const outcome = await fixtureRunOutcome(this.#env, this.#runOf(run), {
      until: this.#endsAt,
      stopped: () => this.#closed,
    });
    return JSON.stringify(outcome ?? null);
  }

  /**
   * Whether run `run` waits for something (a sleep, a wait, a decision)
   * or has ended, asking the engine until the test's own time: false when
   * neither by then.
   */
  async runWaits(run: unknown): Promise<boolean> {
    if (this.#closed) {
      throw sessionEnded();
    }
    return await fixtureRunWaits(this.#env, this.#runOf(run), {
      until: this.#endsAt,
      stopped: () => this.#closed,
    });
  }

  /**
   * How many times run `run`'s task `task` completed its step, as the
   * engine recorded it: once, however often the run was replayed.
   */
  async completedCount(run: unknown, task: unknown): Promise<number> {
    if (this.#closed) {
      throw sessionEnded();
    }
    return await fixtureTaskCompletions(
      this.#env,
      this.#runOf(run).runId,
      task
    );
  }

  /**
   * Answers, as principal `name`, the decision run `run` waits for, as
   * `request` names it (`{ task, approved, value? }`), once the run asks
   * it, waiting until the test's own time (fixture-decisions.ts). Answers
   * the JSON text of an `FunctionResult`: nothing, or why it was refused.
   */
  async respond(
    name: unknown,
    run: unknown,
    request: unknown
  ): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    this.#identityOf(name);
    const requestId = crypto.randomUUID();
    let result: FunctionResult;
    try {
      await answerFixtureDecision(
        this.#env,
        this.#runOf(run).runId,
        String(name),
        answerOf(request),
        { until: this.#endsAt, stopped: () => this.#closed }
      );
      result = { ok: true, value: null };
    } catch (error) {
      result = { ok: false, error: refusalOf(error, requestId) };
    }
    return JSON.stringify(result);
  }

  /**
   * Opens a transaction on the test's store (`t.run`), as identity `name`
   * or, for `null`, the test itself (`test-run`, which no identity's
   * principal is), with the App's access rules lifted
   * (test-transactions.ts). Answers the JSON text of an
   * `FunctionResult` holding its number (`{ transaction }`), or why it
   * was refused.
   */
  async begin(name: unknown): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    const requestId = crypto.randomUUID();
    let result: FunctionResult;
    try {
      const identity: TestIdentity =
        name === null
          ? { name: "test", principal: "test-run", role: "builder", teams: [] }
          : this.#identityOf(name);
      const store = await this.#storeOf();
      const opened = await openTestTransaction(this.#release.app, {
        ...this.#invocationOf(identity, store, requestId),
        // Until the test's own end: a transaction is as long as its test.
        deadline: this.#endsAt,
      });
      if ("refused" in opened) {
        result = opened.refused;
      } else if (this.#closed) {
        // Closed meanwhile: nothing would end it but its deadline.
        await opened.transaction.end(false);
        throw sessionEnded();
      } else {
        this.#transactions.push(opened.transaction);
        result = {
          ok: true,
          value: { transaction: this.#transactions.length - 1 },
        };
      }
    } catch (error) {
      result = { ok: false, error: refusalOf(error, requestId) };
    }
    return JSON.stringify(result);
  }

  /** Transaction `transaction`, which `begin` answered, unless it ended. */
  #transactionOf(transaction: unknown): TestTransaction {
    const open =
      typeof transaction === "number" && Number.isSafeInteger(transaction)
        ? this.#transactions[transaction]
        : undefined;
    if (open === undefined) {
      throw new Error("No open transaction of this test has that number.");
    }
    return open;
  }

  /** One read in transaction `transaction`, as the JSON text of its result. */
  async read(transaction: unknown, request: unknown): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    return JSON.stringify(
      await this.#transactionOf(transaction).read(jsonRequestOf(request))
    );
  }

  /** One write in transaction `transaction`, as the JSON text of its result. */
  async write(transaction: unknown, request: unknown): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    return JSON.stringify(
      await this.#transactionOf(transaction).write(jsonRequestOf(request))
    );
  }

  /**
   * Ends transaction `transaction`: commits it (`commit`) or drops it.
   * Answers the JSON text of its result.
   */
  async end(transaction: unknown, commit: unknown): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    const open = this.#transactionOf(transaction);
    this.#transactions[Number(transaction)] = undefined;
    return JSON.stringify(await open.end(commit === true));
  }

  /**
   * How many model requests run `run`'s task `task` made, as the test's
   * model provider counted them (workflows/fixture-calls.ts).
   */
  async modelRequestCount(run: unknown, task: unknown): Promise<number> {
    if (this.#closed) {
      throw sessionEnded();
    }
    return await fixtureModelRequests(this.#env, this.#runOf(run).runId, task);
  }

  /**
   * Moves the clock of the test's runs `ms` on: those under way now, whose
   * sleeps, waits and retries come due by then run at once, and those it
   * starts later, which start at the time it moved to. Answers the JSON
   * text of an `FunctionResult` holding nothing.
   */
  async advanceClock(ms: unknown): Promise<string> {
    if (this.#closed) {
      throw sessionEnded();
    }
    const requestId = crypto.randomUUID();
    let result: FunctionResult;
    try {
      const by = functionErrors.parse(
        "contract.invalid_args",
        z.number().int().min(0).max(maxClockAdvanceMs),
        ms
      );
      // After the starts before it, which it moves too, and before those
      // after it, which start at the time it moved to.
      await this.#inClockTurn(async () => {
        if (this.#clockMs + by > maxClockAdvanceMs) {
          throw functionErrors.create("contract.invalid_args");
        }
        await advanceFixtureClocks(
          this.#env,
          this.#runs.map(({ runId }) => runId),
          by
        );
        this.#clockMs += by;
      });
      result = { ok: true, value: null };
    } catch (error) {
      result = { ok: false, error: refusalOf(error, requestId) };
    }
    return JSON.stringify(result);
  }

  /**
   * Identity `name`'s live queries: a connection of its own to the
   * realtime manager, as a page's page has (query-subscriptions.ts),
   * read as the principal, with its role, on the session's store, until
   * the session closes. Its reads are the test's own and bounded by its
   * deadline, so none is charged to a budget.
   */
  #queriesOf(identity: TestIdentity): PrincipalQueries {
    const known = this.#queries.get(identity.name);
    if (known !== undefined) {
      return known;
    }
    // One object for the session's life: the manager's gate is keyed by it.
    const reader: Reader = Object.freeze({ userId: identity.principal });
    const roles = canonicalJson({
      appMember: true,
      appBuilder: identity.role === "builder",
      teams: [...identity.teams],
    });
    const queries = new QuerySubscriptions<Reader>(this.#env, {
      check: async () => {
        if (this.#closed) {
          throw sessionEnded();
        }
        return await Promise.resolve(reader);
      },
      access: async () =>
        await Promise.resolve({
          access: this.#closed ? ("role" as const) : ("open" as const),
          roles,
        }),
      admit: async () => await Promise.resolve(true),
      revocable: false,
      forget: () => {
        // The reader is fixed for the session's life.
      },
      evaluate: async (
        _by,
        _app,
        _artifact,
        request,
        readBy
      ): Promise<LiveRead> => {
        let reads: LiveRead["reads"];
        const result = await this.#invoke(identity, request, {
          deadline: readBy,
          observe: (storeId, readSet) => {
            reads = { storeId, readSet };
          },
        });
        return { result, reads };
      },
    });
    const made = { queries, reader };
    this.#queries.set(identity.name, made);
    return made;
  }

  /**
   * Follows a public query as principal `name`: `request` is the call's
   * JSON text, as `call` takes it. Each push of core's (`{ revision,
   * result }`) goes to `onSnapshot`, and `onLost` is called once core lets
   * go of the subscription. Answers what releases it, or the refusal's
   * result as JSON text, such as `page.too_many_queries`; the session
   * releases whatever its test didn't as it closes. A refusal is
   * answered, never thrown: workerd takes a call that rejects once it was
   * passed callbacks for one that hung, and cancels it.
   */
  // oxlint-disable-next-line require-await
  async subscribe(
    name: unknown,
    request: unknown,
    onSnapshot: unknown,
    onLost: unknown
  ): Promise<{ subscription: Subscription } | { refusal: string }> {
    try {
      if (this.#closed) {
        throw sessionEnded();
      }
      const identity = this.#identityOf(name);
      if (
        typeof request !== "string" ||
        request.length > functionRequestMaxBytes ||
        typeof onSnapshot !== "function" ||
        typeof onLost !== "function"
      ) {
        throw new Error(
          "A live query is followed with its request and two callbacks."
        );
      }
      const { queries, reader } = this.#queriesOf(identity);
      const callback = testCallback(onSnapshot, onLost, () => this.#closed);
      // Refused (`page.too_many_queries`), it throws before it holds the
      // callback, which then holds nothing of the test's.
      const held = queries.subscribe(
        reader,
        appIdSchema.parse(this.#release.manifest.resourceId),
        undefined,
        request,
        callback
      );
      // The manager holds a callback of its own; this one is let go of.
      callback[Symbol.dispose]();
      const subscription: Subscription = new Subscription(async () => {
        this.#following.delete(subscription);
        await held.release();
      });
      this.#following.add(subscription);
      return { subscription };
    } catch (error) {
      const refused: FunctionResult = {
        ok: false,
        error: refusalOf(error, crypto.randomUUID()),
      };
      return { refusal: JSON.stringify(refused) };
    }
  }

  /**
   * Ends the session, discarding its store within the cleanup's deadline:
   * a store or D1 that stalls holds the test no longer, and the store
   * stays recorded (`app_test_fixtures`), for the sweep. That alone fails
   * no test.
   */
  async close(): Promise<void> {
    this.#closed = true;
    // Its open transactions, dropped: nothing they staged commits.
    await Promise.all(
      this.#transactions.splice(0).map(async (open) => {
        await open?.end(false);
      })
    );
    // Its runs first: nothing of them runs on against a store discarded.
    const runs = this.#runs.splice(0).map(({ runId }) => runId);
    if (runs.length > 0) {
      await within(discardFixtureRuns(this.#env, runs), this.#cleanupMs).catch(
        (error: unknown) => {
          log.warn("app_tests.run_discard_unfinished", errorFields(error));
        }
      );
    }
    // Its live queries first: nothing follows a store being discarded.
    await Promise.all(
      [...this.#following].map(async (subscription) => {
        await subscription.release();
      })
    );
    const store = this.#store;
    this.#store = undefined;
    if (store === undefined) {
      return;
    }
    let id: StoreId;
    try {
      ({ id } = await store);
    } catch {
      // Never created: whatever was recorded, the sweep discards.
      return;
    }
    await within(discardFixture(this.#env, id), this.#cleanupMs).catch(
      (error: unknown) => {
        log.warn("app_tests.discard_unfinished", {
          store: id,
          ...errorFields(error),
        });
      }
    );
  }
}

/** Core's side of one suite's run: its sessions, one per test. */
class FixtureHost extends TestTarget {
  readonly #context: SessionContext;
  readonly #sessions = new Set<FixtureSession>();
  /** The tests the suite opened, by name, in order: what it must report. */
  readonly opened: string[] = [];
  #closed = false;

  constructor(context: SessionContext) {
    super();
    this.#context = context;
  }

  /** Whether the sandbox refused a function a test called, not its code. */
  get sandboxRefused(): boolean {
    return this.#context.sandbox.refused;
  }

  /** A session for the test named `name`. */
  // oxlint-disable-next-line require-await
  async open(name: unknown): Promise<FixtureSession> {
    // A suite past its deadline opens nothing more, and no suite opens
    // more sessions than it may have tests: each may make a store.
    if (this.#closed || this.opened.length >= maxAppTests) {
      throw new Error("This suite may open no more tests.");
    }
    if (typeof name !== "string" || name.length > maxAppTestName) {
      throw new Error("A test is opened by its name.");
    }
    this.opened.push(name);
    const session = new FixtureSession(this.#context);
    this.#sessions.add(session);
    return session;
  }

  /** Closes every session still open, such as a test's that ran past its deadline. */
  async closeAll(): Promise<void> {
    this.#closed = true;
    // Its run's isolates are done with: what their starts failed with goes.
    testRunEnded(this.#context.isolate);
    await Promise.all(
      [...this.#sessions].map(async (s) => {
        await s.close();
      })
    );
    this.#sessions.clear();
  }
}

/** No session to be a child of: a suite in core's own Loader. */
const noParent = (): string | undefined => undefined;

/**
 * Core's side of one suite's run of `release`'s tests, with the stable
 * IDs its schema is applied by (`ids`, apps.ts's
 * `releaseIdsOf`): the host the suite's isolate calls (`AppTestHost`),
 * each session's store discarded within `cleanupMs`.
 */
export const fixtureHostFor = (
  env: Env,
  release: Release,
  ids: SchemaIds,
  {
    cleanupMs = defaultLimits.cleanupMs,
    testMs = defaultLimits.testMs,
    parent,
  }: {
    cleanupMs?: number;
    testMs?: number;
    /**
     * On-prem, the suite's session (its call ID) once it's open: each of
     * the tests' calls runs in a child of it, one at a time.
     */
    parent?: () => string | undefined;
  } = {}
): FixtureHost => {
  const isolate: IsolateKind = `tests:${crypto.randomUUID()}`;
  testRunStarted(isolate);
  return new FixtureHost({
    env,
    release,
    isolate,
    ids,
    cleanupMs,
    testMs,
    parent: parent ?? noParent,
    sandbox: { refused: false },
    calls: parent === undefined ? undefined : new OneAtATime(),
  });
};

/**
 * One suite's host as a sandbox session passes it: a capability of plain
 * calls, since no stub of core's crosses to the sandbox's process. Each
 * test's session and live query is the number `open` and `subscribe`
 * answered, kept here, for this suite alone: a number it wasn't answered
 * is refused. Every call is `FixtureHost`'s or `FixtureSession`'s own,
 * with their checks.
 */
class NumberedFixtureHost extends TestTarget {
  readonly #host: FixtureHost;
  readonly #sessions = new Map<number, FixtureSession>();
  readonly #subscriptions = new Map<number, Subscription>();

  constructor(host: FixtureHost) {
    super();
    this.#host = host;
  }

  /** Session `id`, which `open` answered; throws for any other. */
  #session(id: unknown): FixtureSession {
    const session = typeof id === "number" ? this.#sessions.get(id) : undefined;
    if (session === undefined) {
      throw new Error("No test of this suite was opened as that session.");
    }
    return session;
  }

  /** A session for one test (`FixtureHost.open`), by its number. */
  async open(name: unknown): Promise<number> {
    const session = await this.#host.open(name);
    const id = this.#sessions.size;
    this.#sessions.set(id, session);
    return id;
  }

  async identify(id: unknown, request: unknown): Promise<string | undefined> {
    return await this.#session(id).identify(request);
  }

  async begin(id: unknown, name: unknown): Promise<string> {
    return await this.#session(id).begin(name);
  }

  async read(
    id: unknown,
    transaction: unknown,
    request: unknown
  ): Promise<string> {
    return await this.#session(id).read(transaction, request);
  }

  async write(
    id: unknown,
    transaction: unknown,
    request: unknown
  ): Promise<string> {
    return await this.#session(id).write(transaction, request);
  }

  async end(
    id: unknown,
    transaction: unknown,
    commit: unknown
  ): Promise<string> {
    return await this.#session(id).end(transaction, commit);
  }

  async modelRequestCount(
    id: unknown,
    run: unknown,
    task: unknown
  ): Promise<number> {
    return await this.#session(id).modelRequestCount(run, task);
  }

  async advanceClock(id: unknown, ms: unknown): Promise<string> {
    return await this.#session(id).advanceClock(ms);
  }

  async call(id: unknown, name: unknown, request: unknown): Promise<string> {
    return await this.#session(id).call(name, request);
  }

  /** A live query (`FixtureSession.subscribe`), its subscription by number. */
  async subscribe(
    id: unknown,
    name: unknown,
    request: unknown,
    onSnapshot: unknown,
    onLost: unknown
  ): Promise<{ subscription: number } | { refusal: string }> {
    const answer = await this.#session(id).subscribe(
      name,
      request,
      onSnapshot,
      onLost
    );
    if ("refusal" in answer) {
      return answer;
    }
    const subscription = this.#subscriptions.size;
    this.#subscriptions.set(subscription, answer.subscription);
    return { subscription };
  }

  /** Releases live query `id`, which `subscribe` answered. */
  async release(id: unknown): Promise<void> {
    const subscription =
      typeof id === "number" ? this.#subscriptions.get(id) : undefined;
    if (subscription === undefined) {
      throw new Error("No live query of this suite has that number.");
    }
    await subscription.release();
  }

  async start(
    id: unknown,
    name: unknown,
    request: unknown,
    options: unknown
  ): Promise<string> {
    return await this.#session(id).start(name, request, options);
  }

  async runOutcome(id: unknown, run: unknown): Promise<string> {
    return await this.#session(id).runOutcome(run);
  }

  async runWaits(id: unknown, run: unknown): Promise<boolean> {
    return await this.#session(id).runWaits(run);
  }

  async completedCount(
    id: unknown,
    run: unknown,
    task: unknown
  ): Promise<number> {
    return await this.#session(id).completedCount(run, task);
  }

  async respond(
    id: unknown,
    name: unknown,
    run: unknown,
    request: unknown
  ): Promise<string> {
    return await this.#session(id).respond(name, run, request);
  }

  async close(id: unknown): Promise<void> {
    await this.#session(id).close();
  }
}

/** The calls of `NumberedFixtureHost` a suite's session passes. */
const numberedMethods = [
  "open",
  "identify",
  "call",
  "subscribe",
  "release",
  "begin",
  "read",
  "write",
  "end",
  "start",
  "runOutcome",
  "runWaits",
  "completedCount",
  "modelRequestCount",
  "advanceClock",
  "respond",
  "close",
] as const;

/** `host` as the one capability a suite's session passes (`NumberedFixtureHost`). */
export const suiteCapability = (host: FixtureHost): SessionCapability =>
  capability(new NumberedFixtureHost(host), numberedMethods);

/**
 * How long a suite waits, at most, for a place in the sandbox its App
 * holds no more of (`busy`), asking again with a growing wait in between:
 * past it, the activation is refused as the sandbox's, to try again.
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
 * so open runs never hold up its activation. Not its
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
    /** Loads its packages' files as its session opens, handed over as they go to it. */
    packages: () => Promise<PackageLoad>;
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
          packages,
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
 * queue, as for builds (platform-sandbox.ts).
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
  files: AppFiles,
  ids: SchemaIds,
  path: string,
  {
    modules,
    packages,
  }: {
    /** The suite's modules, but for its packages' files. */
    modules: Readonly<Record<string, string>>;
    /** Loads its packages' files as its isolate starts (server-packages.ts). */
    packages: () => Promise<PackageLoad>;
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
      // Its packages' texts loaded only as the Loader starts its isolate,
      // and let go of once they are the Loader's: its own copy.
      const entry = quietLoader(env.LOADER)
        .get(null, async () => {
          const load = await packages();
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
      answer = await within(entry.run(host), ms, overran);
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
    // the activation no longer. Whatever it didn't discard stays recorded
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

/** The tests and server code of a release's revision, compiled again; or why its tests don't build. */
type Built =
  | {
      readonly tests: Extract<WithManifest<AppCodeBuild>, { ok: true }>;
      readonly code: Awaited<ReturnType<typeof checkedCode>>;
    }
  | { readonly failed: readonly Diagnostic[] };

/**
 * Why a version's tests don't run where its code compiles otherwise now
 * than as it was sealed (`sameAsSealed`), as Grasp's compiler changed
 * since: its tests would check other code than the version runs.
 */
export const notAsSealedMessage =
  "this version's code builds differently with Grasp as it is now than when it was sealed, so its tests can't check it: publish the App again as a new version.";

/**
 * Whether `code`, a release's revision compiled again, is the release's
 * own server code: the same modules, byte for byte, but for the names
 * of their packages' files, which are the package builder's.
 */
const sameAsSealed = (
  release: Pick<Release, "modules" | "packages">,
  code: Pick<Awaited<ReturnType<typeof checkedCode>>, "modules" | "packages">
): boolean => {
  const names = [...release.packages, ...code.packages].map(({ name }) => name);
  const plain = (text: string): string => {
    let made = text;
    for (const name of names) {
      made = made.replaceAll(name, "\u0000package");
    }
    return made;
  };
  const sealed = Object.keys(release.modules).toSorted();
  const now = Object.keys(code.modules).toSorted();
  return (
    sealed.length === now.length &&
    sealed.every(
      (name, at) =>
        name === now[at] &&
        plain(release.modules[name] ?? "") === plain(code.modules[name] ?? "")
    )
  );
};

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
  // The release's revision compiled again, its server code and its tests
  // from the same files, so both take one set of packages, of one
  // request to the package builder as it is now: the set the builder
  // holds to its cap, whatever builder the release was sealed with. On
  // the sandbox, asked for again while the App's builds hold its part of
  // the builder's share past what one build waits (platform-sandbox.ts):
  // a refused build ran nothing, and is never read as failing tests.
  const source = await sealedSourceOf(env, app, release, files);
  const buildBoth = async (): Promise<Built> => {
    const tests = await buildAppTests(env, source, app);
    return tests.ok
      ? { tests, code: await checkedCode(env, source, app, "production") }
      : { failed: tests.diagnostics };
  };
  const built = await (sandboxHost === undefined
    ? buildBoth()
    : askingForPlace(buildBoth, {
        leftMs: limits.runMs,
        askMs: platformPlaceWaitMs,
      }));
  if ("failed" in built) {
    return built.failed
      .slice(0, maxFailures)
      .map(({ file, line, message }) =>
        `${file ?? "tests"}${line === undefined ? "" : `:${line}`}: ${message}`.slice(
          0,
          maxFailureLength
        )
      );
  }
  const { tests, code } = built;
  // What runs is what was sealed: the same modules, but for the names of
  // their packages' files. Code compiled otherwise now runs no test.
  if (!sameAsSealed(release, code)) {
    return [`tests: ${notAsSealedMessage}`];
  }
  // The files of the approved packages its server code and its tests
  // import, one set, where the builder keeps them.
  const packages = [
    ...new Map(
      [...code.packages, ...serverPackagesOf(tests.packages)].map((file) => [
        file.name,
        file,
      ])
    ).values(),
  ];
  if (
    [
      ...new Map(packages.map((file) => [file.sha256, file.bytes])).values(),
    ].reduce((sum, bytes) => sum + bytes, 0) > serverPackageBytes
  ) {
    return [`tests: ${tooLargeTogetherSentence("server")}`];
  }
  const codeFiles = packageFilesReader(env, code.packagesManifest);
  const testFiles = packageFilesReader(env, tests.packagesManifest);
  const ofCode = new Set(code.packages.map(({ sha256 }) => sha256));
  const readPackages: PackageReader = async (sha256, bytes) =>
    ofCode.has(sha256)
      ? await codeFiles(sha256, bytes)
      : await testFiles(sha256, bytes);
  const sdk = await workflowSdkModules(env.ASSETS);
  const ids = release.store === null ? {} : await releaseIdsOf(env, release);
  // The platform's modules last: no App module takes one's name. The
  // test harness's own build last of all: the root the suite's schema is
  // defined with is the one the harness reads it by (imports.ts,
  // `sdkImports`).
  const modules = {
    ...tests.modules,
    ...code.modules,
    ...release.sdk,
    ...sdk.modules,
  };
  // In hand for each suite only as its isolate starts, in a slot of the
  // App's, and let go of once handed over (server-packages.ts).
  const loaded = async (): Promise<PackageLoad> => {
    const room = deadline(packageRoomWaitMs);
    try {
      return await loadPackages(readPackages, packages, app, room.signal);
    } finally {
      room.clear();
    }
  };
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
        return await withPackagesKept(
          env,
          async () =>
            await suiteFailures(
              env,
              sandboxHost,
              release,
              files,
              ids,
              path,
              { modules, packages: loaded },
              { ...limits, runEndsAt: started + limits.runMs }
            )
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
 * as a version is made current. A version without tests passes.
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

/**
 * Discards the fixture stores test runs left: recorded longer ago than
 * any run takes, at most a page at a time. From the clock's daily
 * cleanup.
 */
export const sweepTestFixtures = async (
  env: Env,
  now: Date
): Promise<Swept> => {
  // The runs dead tests left first, past their tests' deadlines: nothing of
  // them runs on against a store discarded below, nor waits behind it.
  const runs = await sweepFixtureRuns(env, now);
  const left = await drizzle(env.DB)
    .select({ storeId: appTestFixtures.storeId })
    .from(appTestFixtures)
    .where(
      lt(
        appTestFixtures.createdAt,
        new Date(now.getTime() - fixtureLeftAfterMs)
      )
    )
    .limit(sweepPage)
    .all();
  let discarded = 0;
  for (const { storeId } of left) {
    // One at a time: each is a store object's whole storage.
    // oxlint-disable-next-line no-await-in-loop -- see above
    if (await discardFixture(env, storeIdSchema.parse(storeId))) {
      discarded += 1;
    }
  }
  return sweptBoth(runs, {
    done: discarded,
    full: left.length === sweepPage,
  });
};
