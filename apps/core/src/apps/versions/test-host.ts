// oxlint-disable max-classes-per-file -- one suite's host, and the session it opens for each test
import { declaredBinding } from "@grasp-os/runtime/host";
import { maxAppTestName, maxAppTests } from "@grasp-os/runtime/testing";
import {
  functionRequestMaxBytes,
  resourceAliasPattern,
} from "@grasp-os/shared/function-limits";
import { functionErrors } from "@grasp-os/shared/functions";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { appIdSchema, identifierSchema } from "@grasp-os/shared/ids";
import type { StoreId } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import type { QuerySnapshotPush } from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { jsonOf } from "@grasp-os/shared/request-body";
import { boundedRpcTarget } from "@grasp-os/shared/rpc-target";
import { isolateArgumentDepth } from "@grasp-os/shared/stores";
import { waitUntil } from "cloudflare:workers";
import { z } from "zod";

import type { OpenStore } from "../../data-stores/data-stores.ts";
import type { SchemaIds } from "../../data-stores/schema-changes.ts";
import { Subscription } from "../../rpc/subscription.ts";
import { capability } from "../../sandbox/session.ts";
import type { SessionCapability } from "../../sandbox/session.ts";
import { fixtureModelRequests } from "../../workflows/fixture-calls.ts";
import {
  answerFixtureDecision,
  taskIdSchema,
} from "../../workflows/fixture-decisions.ts";
import {
  advanceFixtureClocks,
  discardFixtureRuns,
  fixtureRunOutcome,
  fixtureRunWaits,
  fixtureTaskCompletions,
  startFixtureRun,
} from "../../workflows/fixture-runs.ts";
import type { FixtureRunStarted } from "../../workflows/fixture-runs.ts";
import {
  publicFunctionOf,
  readFunctionRequest,
  refusalOf,
} from "../functions/functions.ts";
import { hostFunctionCall } from "../functions/host.ts";
import type { Invocation } from "../functions/invocation.ts";
import { hostedRelease, noStore } from "../functions/release-runner.ts";
import type { IsolateKind } from "../functions/release-runner.ts";
import { QuerySubscriptions } from "../pages/query-subscriptions.ts";
import type {
  LiveRead,
  Reader,
  SnapshotCallback,
} from "../pages/query-subscriptions.ts";
import { fixturePeople } from "../people.ts";
import type { Release } from "./releases.ts";
import { createFixtureStore, discardFixture } from "./test-fixtures.ts";
import { defaultLimits, within } from "./test-limits.ts";
import { openTestTransaction } from "./test-transactions.ts";
import type { TestTransaction } from "./test-transactions.ts";

// The host an App's tests call (`AppTestHost`): each test's session, its
// people, calls, live queries, workflow runs and clock, on a store of its
// own. The suites run in tests.ts. Threat model, and how each is closed:
//
// - A test's calls skip what a real call goes through: each is resolved
//   against the App's release exactly as a page's is
//   (`publicFunctionOf`: public functions only, of this release and
//   contract), then run through the function host (`hostFunctionCall`) on
//   the release's own runner, isolate and store host. Only the principal
//   and the store are the fixture's. A principal's live query
//   (`subscribe`) is followed by the realtime manager a page's page
//   follows one through (apps/pages/query-subscriptions.ts), each principal as
//   a connection of its own: only who reads, the release and the store are
//   the fixture's, so its snapshots are read as that principal, gated and
//   ordered as a page's are.
// - Tests read or change the App's data: each test runs on a store of its
//   own, created empty for it with the release's schema and discarded
//   after it. A fixture store is never in the store inventory, so
//   nothing opens or binds it as a data store, and its object refuses
//   to be discarded once it is listed (`DataStore.discardFixture`). Its
//   principals are the fixture's (`fixture-<name>`), never a person of
//   the organization, and no resource (connection, Knowledge, model) is
//   bound for them: a function that reaches one is refused, as outside
//   systems aren't the tests' to touch.
// - Live queries outlive their test: a session releases every one its
//   test didn't before it discards its store, and its principals' reads
//   are refused from then on, which ends any read already under way.
// - A suite in a session reaches core's host past what one session
//   passes: workerd sends no stub to another process, and a session
//   passes only the capabilities core names as arguments. So it gets one,
//   the suite's host by numbers (`NumberedFixtureHost`): each test's
//   session and live query is the number it was answered, kept in that
//   suite's host alone; the isolate builds the objects `runAppSuite` takes
//   from it (`sessionTestsMain`), which nothing in core relies on. The
//   functions its tests call run as children of the suite's session
//   (`parentSession`), in its process's reserve, ending with it.

/** The most workflow runs one test may start (`FixtureSession.start`). */
const maxRunsPerTest = 10;

/** The most JSON one run's model answers hold (`TestStartOptions.models`). */
const maxModelAnswers = 256 * 1024;

/** The most people one test acts as (`t.withIdentity`). */
const maxIdentitiesPerTest = 20;

/** A binding's alias, as a workflow declares it. */
const aliasSchema = z.string().regex(resourceAliasPattern);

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
  restartAfterStep: taskIdSchema.optional(),
});

/** Who a test acts as, read from `t.withIdentity`'s request. */
const identityOf = (
  request: unknown
): z.infer<typeof identitySchema> | { error: string } => {
  const parsed = identitySchema.safeParse(
    typeof request === "string" ? jsonOf(request) : undefined
  );
  return parsed.success
    ? parsed.data
    : {
        error: `t.withIdentity takes { name, role?: "user" | "builder", teams?: ["<team ID>"] }: ${parsed.error.issues[0]?.message ?? "invalid"}`,
      };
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

/** What a suite's sessions are opened with. */
interface SessionContext {
  readonly env: Env;
  readonly release: Release;
  /**
   * The isolate its functions run in: one of this suite's run alone, so no
   * run finds what an earlier one, of an earlier publish too, left in the
   * App's module state (apps/functions/release-runner.ts `IsolateKind`).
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
 * (packages/sandbox/src/pool.ts, `#childRoom`). A test that makes three at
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
 * stopped it (apps/functions/failures.ts, `sandboxFailureOf`): its owner at
 * its share, the sandbox down or lost, or the call it ran in over.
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
const jsonRequestOf = (
  request: unknown,
  maxLength: number = functionRequestMaxBytes
): unknown =>
  typeof request === "string" && request.length <= maxLength
    ? jsonOf(request)
    : undefined;

/** The most of an answer's JSON text a test sends (`respond`). */
const maxAnswerLength = 64 * 1024;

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
        declaredBinding(this.#release.app, "people", "people") !== undefined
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
    const data = typeof options === "string" ? jsonOf(options) : undefined;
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
   * its reference's `start` mutation): the run, a real one of the workflow
   * version the release under test binds, with nothing of the organization's
   * around it (fixture-runs.ts). Answers the JSON text of an
   * `FunctionResult`: the run's number in this session, or why it was
   * refused.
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
        jsonRequestOf(request, maxAnswerLength),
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
   * realtime manager, as a page's page has
   * (apps/pages/query-subscriptions.ts), read as the principal, with its
   * role, on the session's store, until the session closes. Its reads are the
   * test's own and bounded by its deadline, so none is charged to a budget.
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
export class FixtureHost extends TestTarget {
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
 * IDs its schema is applied by (`ids`, apps/apps.ts's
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
