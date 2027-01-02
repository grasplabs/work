import { declaredBindings } from "@grasp-os/runtime/host";
import type {
  AppManifest,
  FunctionManifest,
  MutationStart,
} from "@grasp-os/runtime/host";
import { fileErrors } from "@grasp-os/shared/app-files";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { ErrorCategory } from "@grasp-os/shared/error-categories";
import { streamMaxEmits } from "@grasp-os/shared/function-limits";
import { jsonOf, functionErrors } from "@grasp-os/shared/functions";
import type { FunctionResult } from "@grasp-os/shared/functions";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { peopleAlias } from "@grasp-os/shared/notifications";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import type { ReadScope } from "@grasp-os/shared/store-queries";
import { commitMaxIntents, dataErrors } from "@grasp-os/shared/stores";
import type {
  Claimed,
  Commit,
  Committed,
  WriterRoles,
} from "@grasp-os/shared/stores";
import {
  idempotencyKeySchema,
  submissionErrors,
} from "@grasp-os/shared/submissions";

import { readConsistently, StoreReader } from "../../data-stores/reader.ts";
import { valueFiles } from "../../data-stores/references.ts";
import { callMaxDepth, queryMaxReruns } from "../../sandbox/call-limits.ts";
import { spendRead, runReads, callBudget, spendCall } from "./budgets.ts";
import { CallTree } from "./call-tree.ts";
import {
  compiledOf,
  admittedArgs,
  checkedProgress,
} from "./contract-values.ts";
import { readFor, carriedWithin, stagingFor } from "./data-access.ts";
import {
  hostError,
  trusted,
  sealed,
  categoryOfFailure,
  payloadOf,
  forCaller,
} from "./failures.ts";
import { admit, requireNotCancelled, unboundRefusal } from "./gates.ts";
import type {
  Invocation,
  SensitiveTally,
  HostedApp,
  CalledFunction,
  ProgressSink,
  CallOptions,
  Compiled,
  Told,
  Run,
} from "./invocation.ts";
import {
  refusingUse,
  refusedByStore,
  sealedName,
  declaresWorkflow,
  undeclaredUse,
  keepEvidence,
} from "./refused-uses.ts";
import { resourceCall } from "./resource-calls.ts";
import { staleRun, lostRun, runHandler } from "./run-handler.ts";
import {
  workflowStart,
  startCall,
  peopleArgs,
  notifyPeopleCall,
  workflowEventSend,
  sendEventFailure,
} from "./starts-and-sends.ts";

// Core's function host (spec 7.4, 7.5, 9.2, 9.5, 32.1): runs one of an
// App's server functions for one caller, through the trusted host, and
// answers what it returned or why it failed, as an `FunctionResult`.
// App code runs where the runner puts it (`Runner`; the SDK's
// `runFunction`) and holds nothing but its invocation's channel
// (channel.ts); everything that decides what the call may do is
// here and in the files this one calls, by job:
//
// - invocation.ts: what a call is made of. Types alone.
// - contract-values.ts: arguments, returns and progress, by the App's
//   contract.
// - gates.ts: whether the call may still go on.
// - budgets.ts: how much of what it may ask is left.
// - data-access.ts: what it reads and stages in the App's store.
// - resource-calls.ts: what an action asks of a bound resource.
// - starts-and-sends.ts: workflows started, events and people told.
// - refused-uses.ts: the evidence of a use it was refused.
// - failures.ts: which errors are the platform's own, and what a caller
//   and App code get of any failure. Nothing else can brand an error but by
//   what it exports (`hostError`, `trust`, `trusted`, and of what a run
//   threw `failureOf` and `sandboxFailureOf`).
// - run-handler.ts: one handler run in its isolate, to its end.
//
// Threat model, and how each is closed:
//
// - A caller names a function it can't call: only the App's public tree
//   is reachable from outside, by path and kind; an internal path, an
//   unknown one and one of another kind are refused the same way
//   (`function.not_found`, `function.kind_mismatch`), before anything
//   runs.
// - A caller sends too much, or what isn't JSON: the input is read as
//   JSON and measured (128 KiB of UTF-8, `functionArgsMaxBytes`) before
//   it is validated; then validated by the descriptor the App's
//   inspection recorded, never by App code, and the handler gets the
//   normalized value.
// - A caller or App code picks whom the call is for: the read scope
//   (principal, role flags, consumer) comes only from the invocation core
//   resolved (`Invocation`), and the schema hash from the App's pinned
//   manifest, hashed by core (contract-values.ts); no channel method takes any of them.
// - A query writes, a mutation reaches outside, an action holds the
//   database: each kind's channel has only its capabilities, whatever the
//   App code sends (channel.ts): an action reaches data only
//   through the App's queries and mutations, each an invocation of its
//   own, and a mutation runs only the App's queries.
// - App code reaches past what the App declares: the App's permissions,
//   sealed in its manifest, are the one list, as in Convex, where every
//   function of an app may use what the app may. A resource request names
//   an alias the App declares as a permission an action reaches
//   (`actionBinding`), a start or sent event a workflow it declares,
//   a nested call a function it registers, internal ones included
//   (`permission.not_allowed`, `function.not_found` otherwise), each then
//   bound and granted by an admin. No function narrows what the App holds:
//   the App is one unit of review and of grants, its functions written
//   together, so a list per function bounded nothing its author couldn't
//   widen.
// - A table is read or written past its access: every read and staged
//   write is checked against what the function's kind may do to a table
//   whose access isn't `none` (`mayUse`), and the store checks every read
//   and commit against the pinned schema's own access and row rules for
//   the caller's roles, so neither check alone decides. A nested function
//   runs as the same caller, under the same rules.
// - A mutation writes what its schema doesn't allow: every staged write is
//   validated against the pinned table's fields (an insert with its
//   defaults, a patch never with them, managed fields and unknown fields
//   refused), and its record ID, for an insert, is minted by core
//   (data-access.ts).
// - A mutation commits on authority it lost while it ran: the caller is
//   authorized again just before its commit, and the commit carries the
//   roles found then, which the store enforces in the commit's
//   transaction.
// - A mutation commits on stale reads: its commit carries its read set
//   (the generation of every table it read), and the store refuses it
//   once any moved on, which runs the mutation again (`queryMaxReruns`
//   times, then the retryable `mutation.concurrent_change`). Writes to a
//   record it never read take no such fence: of two, the later commit
//   wins, and the record's history keeps the earlier.
// - A submission is repeated or forged: its receipt is claimed under a
//   key core makes from the caller's idempotency key and a scope it
//   resolved (the store derives the receipt's ID; nobody names one), and
//   its outcome, what the mutation returned included, is answered again
//   to the same key and input.
// - A function answers what its contract doesn't allow: the return is
//   read as JSON, measured, validated, and must already be in its
//   normalized form (`contract.invalid_return`), so the caller gets
//   exactly what the contract says.
// - A caller who lost the right keeps reaching outside: every resource
//   request is admitted by the same `authorize` a mutation's commit is
//   (`admit`), whatever it checks (the release not revoked, the caller's
//   roles, what admitted the caller), so the two gates can't drift apart.
// - A streaming action's progress (spec 10.7.6) is a way out of its
//   contract: a streaming action runs only through the streaming path,
//   and any other only through the single-answer one, refused the other
//   way round (`function.mode_mismatch`), nested calls included; each
//   snapshot is read as JSON, measured (`streamProgressMaxBytes`),
//   validated by the action's `stream` descriptor and must already be
//   normalized, as a return is (`contract.invalid_progress`), and one
//   invocation emits at most `streamMaxEmits`. Only the invocation the
//   caller named emits: a streaming action can't be nested, and the
//   channel of anything it calls has no `emit`.
// - A cancelled stream goes on acting: cancellation stops the run as its
//   deadline does (its channel ends, so nothing more it starts is
//   admitted, and nothing it staged commits) and refuses every later
//   emit; every mutation it runs checks for it just before its commit,
//   and every resource request just before it is sent. What it already
//   committed or dispatched stays, and its derived keys answer those again
//   to a call under the same key, never twice.
// - A cancel claims an outcome it can't know: one that lands while an
//   effect the run started is still under way (a nested mutation
//   committing, a request out) answers the uncertain
//   `function.outcome_unknown`, never a definite `function.cancelled`
//   that would invite running it again under a new key.
// - A failure leaks what it shouldn't: a caller gets an `AppErrorPayload`
//   and nothing more. A `KnownError` App code threw keeps its code (never
//   a platform one), message and bounded details; a platform error
//   counts only if this invocation's channel raised it (App code can't
//   pass a made-up `data.conflict` off as the store's); anything else is
//   `internal.unexpected` with the request ID, its cause logged.
// - App code starts a workflow it didn't declare, or one some other App
//   binds: a start names an alias the App declares as a workflow
//   (`permission.not_allowed` otherwise);
//   core starts only what the App binds under that alias, through the
//   App's own `start` permission, for the call's principal
//   (`WorkflowStarts`). App code names neither the workflow, its version,
//   the person nor the key.
// - A mutation's start outlives a mutation that didn't commit: a mutation
//   only stages its starts, which commit as outbox entries in the same
//   transaction as its records, or not at all (a rerun for stale reads
//   stages them again from nothing), and are dispatched from there once
//   each (workflows/start-intents.ts).
// - A start is made twice: an action's start takes a key derived from
//   the action's call key and its place among the action's starts, and a
//   mutation's is its outbox entry's ID, so the same start made again
//   answers the receipt it already has.
// - A mutation spins on starts to make core read without end: a start
//   takes its place among the commit's starts before it is admitted, so
//   one past the bound is refused before anything is read.
// - A mutation sends a run an event it didn't declare, or one of
//   another App's: a sent event names a workflow the App declares, and
//   the event its generated reference names (its alias, type and
//   fingerprint, the contract it was generated for), which core stages
//   only as workflows/event-sends.ts admits it against the release it
//   runs, as an intent of the commit, in the commit's bound with its
//   starts.
// - App code tells people it shouldn't, or floods them: a send to people
//   (`peopleAlias`, an alias no App can declare) goes through
//   `Invocation.notifyPeople` alone, after the one gate (`admit`), which decides
//   whom it reaches and holds the App's limits (apps/notifications.ts); a
//   call with none is refused. A mutation's is
//   staged as an intent of its commit, in the commit's bound with its
//   starts; an action's is keyed by its place among its sends, so a call
//   made again under the same key tells nobody twice.

/**
 * The function `reference` names in the App's public tree, of its kind:
 * refused the same way whether it is internal or doesn't exist.
 */
const publicFunction = (
  manifest: AppManifest,
  reference: CalledFunction,
  streaming: boolean
): FunctionManifest => {
  const { path, kind } = reference;
  const fn =
    typeof path === "string" && Object.hasOwn(manifest.functions, path)
      ? manifest.functions[path]
      : undefined;
  if (fn === undefined || fn.visibility !== "public") {
    throw functionErrors.create("function.not_found");
  }
  if (fn.kind !== kind) {
    throw functionErrors.create("function.kind_mismatch");
  }
  // A streaming action runs only where its progress has somewhere to go,
  // and any other only where it answers once (spec 10.7.6).
  if ((fn.stream !== null) !== streaming) {
    throw functionErrors.create("function.mode_mismatch");
  }
  return fn;
};

/** A role reading's teams, in one order, for comparing. */
const teamsKey = (roles: WriterRoles): string =>
  JSON.stringify((roles.teams ?? []).toSorted());

/**
 * Whether two role readings differ: in role, or in the teams a table's
 * row rules read.
 */
const rolesDiffer = (one: WriterRoles, other: WriterRoles): boolean =>
  one.appMember !== other.appMember ||
  one.appBuilder !== other.appBuilder ||
  teamsKey(one) !== teamsKey(other);

/** The read scope of an invocation: core's, and the pinned schema's hash. */
const scopeOf = async (
  compiled: Compiled,
  invocation: Invocation,
  roles: WriterRoles
): Promise<ReadScope> => ({
  schemaHash: await compiled.hash,
  principal: invocation.principal,
  appMember: roles.appMember,
  appBuilder: roles.appBuilder,
  ...(roles.teams === undefined ? {} : { teams: [...roles.teams] }),
  ...(roles.unrestricted === true ? { unrestricted: true } : {}),
  consumer: { ...invocation.consumer },
});

/**
 * A query a mutation runs: its handler over the mutation's own reader, so
 * it sees the staged writes and its reads count in the mutation's read
 * set, as the same caller under the same access and row rules.
 */
const stagedQuery = async (
  run: Run,
  /** The mutation that runs it, whose staged writes it sees. */
  mutation: FunctionManifest,
  callee: FunctionManifest,
  args: Json,
  reader: StoreReader,
  spend: () => void,
  start: Promise<MutationStart>
): Promise<Json> => {
  // A mutation runs queries only (inspection and `nestedCall` see to it):
  // checked again here, where anything else would see its staged state.
  if (callee.kind !== "query") {
    throw functionErrors.create("function.kind_mismatch");
  }
  return await runHandler(
    run,
    callee,
    args,
    {
      read: async (request) => {
        spend();
        try {
          return await readFor(run, callee, reader, request);
        } catch (error) {
          // A write the store refuses as it shows the query the staged
          // writes is the mutation's, which staged it: kept as its own.
          if (dataErrors.codeOf(error) === "data.write_denied") {
            await keepEvidence(run, mutation, error);
          }
          throw error;
        }
      },
    },
    undefined,
    await start
  );
};

/**
 * Runs the function at `path` that `fn` calls with `args`, as
 * `kind` (`runQuery`, `runMutation`, `runAction`): one the App registers,
 * public or internal, of that kind, within the call's depth, under the
 * call's principal and the tables' access and row rules. A mutation's
 * query runs in the mutation's staged state, its reads through `reader`;
 * an action's calls are invocations of their own, each
 * authorized again and each mutation committed on its own under a
 * receipt derived from the action's key (`derived`).
 */
const startNested = async (
  run: Run,
  fn: FunctionManifest,
  request: { kind: unknown; path: unknown; args: unknown },
  within:
    | {
        readonly type: "mutation";
        readonly reader: StoreReader;
        /** Spends one of the mutation's reads (`spendRead`). */
        readonly spend: () => void;
        /** The nested query's time and seed, from the mutation's. */
        readonly start: Promise<MutationStart>;
      }
    | {
        readonly type: "action";
        readonly derived: () => Promise<readonly string[]>;
      }
): Promise<Json> => {
  const { kind, path, args } = request;
  const callee =
    typeof path === "string" && Object.hasOwn(run.app.manifest.functions, path)
      ? run.app.manifest.functions[path]
      : undefined;
  if (callee === undefined) {
    throw refusingUse(functionErrors.create("function.not_found"), {
      use: {
        kind: "function",
        name: sealedName(run.app.manifest.functions, path),
      },
      reason: "use_undeclared",
    });
  }
  if (callee.kind !== kind) {
    throw functionErrors.create("function.kind_mismatch");
  }
  if (run.depth + 1 > callMaxDepth) {
    throw functionErrors.create("function.depth_exceeded", {
      maxDepth: callMaxDepth,
    });
  }
  // A streaming action runs only for a page following it (spec 10.7.6):
  // nested, its progress would have no one to go to.
  if (callee.stream !== null) {
    throw functionErrors.create("function.mode_mismatch");
  }
  spendCall(run.budget, "nested");
  const admitted = admittedArgs(run.compiled, callee, args);
  // Cancelled with the call, but never emitting: its progress would be
  // another function's to send.
  const { progress: _progress, ...inherited } = run;
  const nested: Run = { ...inherited, depth: run.depth + 1 };
  try {
    if (within.type === "mutation") {
      return await stagedQuery(
        nested,
        fn,
        callee,
        admitted,
        within.reader,
        within.spend,
        within.start
      );
    }
    // oxlint-disable-next-line no-use-before-define -- an action's calls run functions of every kind, actions among them
    return await execute(
      nested,
      callee,
      admitted,
      // A query needs no key: only what changes something holds a place.
      callee.kind === "query" ? [] : await within.derived(),
      args
    );
  } catch (error) {
    throw forCaller(error, run);
  }
};

/**
 * A function nested in `run`'s, started: counted by the call it runs in
 * from now (`CallTree`), so a session that call's functions share stays
 * open for it while it's still authorized or claimed.
 */
const nestedCall = async (
  ...args: Parameters<typeof startNested>
): Promise<Json> => {
  const work = startNested(...args);
  args[0].call.track(work);
  return await work;
};

/** Runs a query: its reads one state of the store (`readConsistently`). */
const runQuery = async (
  run: Run,
  fn: FunctionManifest,
  args: Json
): Promise<Json> => {
  const { invocation, compiled } = run;
  const scope = await trusted(
    async () => await scopeOf(compiled, invocation, await admit(invocation))
  );
  const read = async (): Promise<Json> =>
    await trusted(
      async () =>
        await readConsistently(
          invocation.store,
          scope,
          async (reader) => {
            const budget = runReads(run);
            return await runHandler(run, fn, args, {
              read: async (request) => {
                spendRead(budget, 0);
                return await readFor(run, fn, reader, request);
              },
            });
          },
          run.depth === 0 ? invocation.observeReads : undefined
        )
    );
  try {
    return await read();
  } catch (error) {
    // Its isolate lost under it: once more (`lostRun`).
    if (error === lostRun) {
      return await read();
    }
    throw error;
  }
};

/** The aliases of the App's files resources that declare `use`. */
const resourcesDeclaring = (
  manifest: AppManifest,
  use: "attach" | "read"
): string[] =>
  declaredBindings(manifest, "files").flatMap((resource) =>
    resource.operations.includes(use) ? [resource.alias] : []
  );

/**
 * The failures of a mutation's own work, which what its reads saw may
 * have caused: the App's (`domain`), its code's (`source`) and its
 * contract's (a return or a staged write it doesn't allow). Never a
 * refusal of who calls (`authorization`), nor the platform's
 * (`operational`, `uncertain`).
 */
const ownWork: ReadonlySet<ErrorCategory> = new Set([
  "domain",
  "source",
  "contract",
]);

/**
 * Runs a mutation under its receipt (`key`): claimed first (a submission
 * that committed already answers its outcome), run, its return checked,
 * the caller authorized again, then committed with its read set; run
 * again when a commit finds its reads stale.
 */
const runMutation = async (
  run: Run,
  fn: FunctionManifest,
  args: Json,
  key: readonly string[],
  inputHash: string
): Promise<Json> => {
  const { invocation, compiled } = run;
  const { store } = invocation;
  let roles = await admit(invocation);
  const claim = async (): Promise<Claimed> =>
    await trusted(
      async () =>
        await store.claim({
          scope: {
            principal: invocation.principal,
            resource: invocation.consumer.resourceId,
            binding: null,
            // The function's path alone, not its contract or the App's
            // version: a page's call runs in whatever release is current,
            // so a retry after a publish, even one that changed the
            // function's arguments, finds the receipt and runs nothing
            // again. Other input under the key is refused by its hash. A
            // caller naming the function by its stable ID scopes it by
            // that, so a retry after a rename finds it too.
            contractId:
              run.depth === 0 && run.receiptScope !== undefined
                ? run.receiptScope
                : fn.path,
            contractVersion: 1,
            functionKind: "mutation",
          },
          key: [...key],
          inputHash,
          runId: invocation.runId,
          deadline: invocation.deadline,
        })
    );
  /** What another attempt of this submission committed, as answered. */
  const answered = (outcome: Committed): Json => {
    if (run.depth === 0) {
      invocation.observeCommit?.(outcome.generations);
    }
    return outcome.result;
  };
  // A failure of this attempt's own work, unless another attempt of the
  // submission committed meanwhile: then its outcome. The claim is a read
  // taken before this run's reads, which may have seen that commit (a
  // resend while the first attempt ran, which committed before this one
  // read): a failure computed on it must not pass for the submission's.
  // Only the work's own (`ownWork`): a refusal of who calls, or of the
  // platform, stands whatever was committed, and an outcome is answered
  // only past the gate a commit passes, so it never reaches someone who
  // may no longer have it. One that commits after this look leaves the
  // failure standing, computed on the store as it was before that
  // commit, as any transaction that read before another committed would
  // be. A look that fails itself leaves the failure as it was.
  const failedUnlessCommitted = async (error: unknown): Promise<Json> => {
    if (!ownWork.has(categoryOfFailure(error))) {
      throw error;
    }
    let again: Claimed;
    try {
      again = await claim();
    } catch {
      throw error;
    }
    if (!("outcome" in again)) {
      throw error;
    }
    await admit(invocation);
    return answered(again.outcome);
  };
  const claimed = await claim();
  if ("outcome" in claimed) {
    return answered(claimed.outcome);
  }
  if (run.depth === 0) {
    await run.filesAdmitted?.();
  }
  // What its commit carries for its caller, once, whatever reruns it takes.
  const carried =
    run.depth === 0 ? run.commitIntent?.(claimed.startedAt) : undefined;
  for (let attempt = 0; attempt <= queryMaxReruns; attempt += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one run after the other
    const scope = await scopeOf(compiled, invocation, roles);
    const staging = stagingFor(run, fn, Date.now());
    // Each query it runs answers as it does from the mutation's start and
    // a seed of its own, by the order this run calls them: the same in
    // every run of the mutation, never the mutation's own seed again.
    let nestedCalls = 0;
    const nestedStart = async (): Promise<MutationStart> => {
      nestedCalls += 1;
      return {
        startedAt: claimed.startedAt,
        seed: await sha256Hex(`${claimed.seed}:${nestedCalls}`),
      };
    };
    // What it does past the store once it commits, staged by this run
    // alone: a run again for stale reads stages its own from nothing.
    const intents: NonNullable<Commit["intents"]> = [];
    let placed = 0;
    /**
     * Stages an intent of `kind`, `data` what core makes of it. Its place
     * is taken first, synchronously, so one past the bound is refused
     * before the gate reads anything; and taken for good, the intent
     * refused or not: what bounds the gate's reads is how often App code
     * asks, whatever it catches. Then the one gate, as for a resource
     * request: staged only while the caller may still act (its commit is
     * admitted again, and it once more as it is dispatched). Last its
     * room in the commit's bound with the writes, refused here, where the
     * handler may catch it, never by the commit.
     */
    const stageIntent = async (
      kind: NonNullable<Commit["intents"]>[number]["kind"],
      data: () => Json | Promise<Json>
    ): Promise<null> => {
      if (placed >= commitMaxIntents) {
        throw functionErrors.create("function.call_limit", {
          maxIntents: commitMaxIntents,
        });
      }
      placed += 1;
      await admit(invocation);
      const intent = { kind, data: await data() };
      staging.reserve(intent);
      intents.push(intent);
      return null;
    };
    const reader = new StoreReader(store, scope, staging.preview);
    const budget = runReads(run);
    const spend = () => {
      spendRead(budget, staging.bytes());
    };
    let value: Json;
    try {
      // One run after the other: a rerun exists only because the last
      // one's reads went stale.
      // oxlint-disable-next-line no-await-in-loop -- see above
      value = await runHandler(
        run,
        fn,
        args,
        {
          read: async (request) => {
            spend();
            return await readFor(run, fn, reader, request);
          },
          write: staging.stage,
          // Any write refused, at the channel's boundary or in staging,
          // fails the mutation (`refused`); calls and resources stay
          // catchable.
          onRefused: (name, error) => {
            if (name === "write") {
              staging.remember(error);
            }
          },
          call: async (kind, path, callArgs) =>
            await nestedCall(
              run,
              fn,
              { kind, path, args: callArgs },
              { type: "mutation", reader, spend, start: nestedStart() }
            ),
          // Its only reach past the store: starts of the workflows it
          // lists, events to their runs and sends to people, each staged
          // for its commit as the handler calls it, in that order, and
          // made from its outbox after. Any other resource is refused as
          // a mutation's always is.
          permission: async (alias, method, callArgs) => {
            if (alias === peopleAlias) {
              const { notifyPeople: people } = invocation;
              if (people === undefined) {
                throw unboundRefusal(invocation);
              }
              const [to, notification] = peopleArgs(method, callArgs);
              return await stageIntent("app.notify", () =>
                people.intent(to, notification)
              );
            }
            if (method === "sendEvent") {
              const asked = workflowEventSend(run, fn, {
                alias,
                args: callArgs,
              });
              const { eventSends } = invocation;
              if (eventSends === undefined) {
                throw unboundRefusal(invocation);
              }
              return await stageIntent("workflow.send_event", async () => {
                try {
                  return await eventSends.intent(
                    asked.workflow,
                    asked.event,
                    asked.runId,
                    asked.data
                  );
                } catch (error) {
                  const failure = sendEventFailure(error, invocation.requestId);
                  // An event the release doesn't resolve for the workflow
                  // (another, or a stale reference's) is kept as evidence.
                  throw functionErrors.codeOf(failure) ===
                    "permission.not_allowed"
                    ? refusingUse(failure, {
                        use: { kind: "workflow", name: asked.workflow },
                        reason: "request_not_allowed",
                      })
                    : failure;
                }
              });
            }
            if (!declaresWorkflow(run, alias)) {
              // Any resource but one of the App's workflows: a mutation
              // reaches nothing else.
              throw refusingUse(
                functionErrors.create("function.no_permissions"),
                { use: undeclaredUse(run, alias), reason: "use_undeclared" }
              );
            }
            const start = workflowStart(run, fn, {
              alias,
              method,
              args: callArgs,
            });
            const starts = invocation.workflows;
            if (starts === undefined) {
              throw unboundRefusal(invocation);
            }
            // Its key is its outbox entry's ID, given as it commits.
            return await stageIntent("workflow.start", () =>
              starts.intent(start.alias, start.input)
            );
          },
        },
        // A failure torn reads may have caused is a stale run too.
        async () => !(await trusted(async () => await reader.isCurrent())),
        // The same for every run of this attempt: a run again for stale
        // reads computes what the first did.
        { startedAt: claimed.startedAt, seed: claimed.seed }
      );
    } catch (error) {
      if (error === staleRun || error === lostRun) {
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop -- it ends the loop
      return await failedUnlessCommitted(error);
    }
    const refusedWrite = staging.refused();
    if (refusedWrite !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- it ends the loop
      return await failedUnlessCommitted(sealed(hostError(refusedWrite)));
    }
    // The gate, then the commit: a revocation or a membership ended
    // between the two doesn't stop this commit; the next protected step
    // is refused. It can't be
    // atomic with it: what the gate reads lives in core's D1 and the write
    // in the store's own Durable Object, with no transaction across the
    // two. The window is bounded to a call already admitted (accepted on
    // GRA-500).
    // oxlint-disable-next-line no-await-in-loop -- see above
    const current = await admit(invocation);
    // Its reads were scoped for roles the caller no longer has: run again
    // under the roles they have, so nothing read under the old ones is
    // committed or kept with the receipt.
    if (rolesDiffer(current, roles)) {
      roles = current;
      continue;
    }
    // Cancelled meanwhile: nothing it staged commits.
    requireNotCancelled(run);
    try {
      // oxlint-disable-next-line no-await-in-loop -- see above
      const committed = await trusted(
        async () =>
          await store.commit({
            principal: { userId: invocation.principal },
            actor: invocation.actor,
            roles: current,
            schemaHash: scope.schemaHash,
            receipt: claimed.held,
            stagedAt: staging.stagedAt,
            readSet: reader.readSet(),
            writes: staging.writes(),
            intents:
              carried === undefined
                ? intents
                : [...intents, carriedWithin(staging, carried)],
            result: value,
            attachable: resourcesDeclaring(run.app.manifest, "attach"),
          })
      );
      if (run.depth === 0) {
        invocation.observeCommit?.(committed.generations);
      }
      return committed.result;
    } catch (error) {
      if (dataErrors.codeOf(error) !== "data.reads_changed") {
        // A write the store refuses by the table's access and row rules
        // surfaces here, past the mutation's code: kept now, before an
        // action that called it hears of it (`refusedByStore`).
        // oxlint-disable-next-line no-await-in-loop -- it ends the loop
        await keepEvidence(run, fn, refusedByStore(run.compiled.tables, error));
        throw error;
      }
    }
  }
  throw hostError(
    functionErrors.create("mutation.concurrent_change", { retryable: true })
  );
};

/**
 * A streaming action's `emit` (`ctx.emit`): the snapshot checked
 * (`checkedProgress`) and handed to `sink`, unless the call is cancelled
 * or has emitted `streamMaxEmits` already. It waits for nothing: the sink
 * keeps the latest snapshot only, so an action emitting faster than its
 * page reads costs it nothing more than that one snapshot.
 */
const emitProgress = async (
  compiled: Compiled,
  fn: FunctionManifest,
  sink: ProgressSink,
  {
    emitted,
    progress,
    cancelled,
  }: { emitted: number; progress: unknown; cancelled?: AbortSignal }
): Promise<null> => {
  await Promise.resolve();
  if (cancelled?.aborted === true) {
    throw functionErrors.create("function.cancelled");
  }
  if (emitted > streamMaxEmits) {
    throw functionErrors.create("function.emit_limit", {
      maxEmits: streamMaxEmits,
    });
  }
  sink.publish(checkedProgress(compiled, fn, progress));
  return null;
};

/**
 * The refusals that came before anything was sent: a function the caller
 * can't call this way (`mode_mismatch`), a sandbox busy or not there, a
 * model budget held by requests under way, a provider's rate. None is an
 * effect of an action (`runAction`), and a run that ended with one and
 * made no effect keeps no receipt (action-invocation.ts, `keepsReceipt`):
 * kept, it would answer a retryable refusal to the same key for 15
 * minutes.
 */
export const nothingSentCodes: ReadonlySet<string> = new Set([
  "function.mode_mismatch",
  "function.sandbox_busy",
  "function.sandbox_unavailable",
  "permission.budget_busy",
  "permission.rate_limited",
]);

/**
 * Runs an action: authorized as the call starts, with no database, its
 * calls of the App's functions each an invocation of its own and its
 * resources each one call of the binding core resolved (`resourceCall`).
 * Not one transaction, and never retried whole: a mutation it ran stays
 * committed whatever it does next. `key` is the call's own key, which
 * each mutation it runs, and each resource request it makes, derives its
 * own from by order, so the same call made again under the same key
 * answers what those already did rather than doing it twice.
 */
const runAction = async (
  run: Run,
  fn: FunctionManifest,
  args: Json,
  key: readonly string[],
  inputHash: string
): Promise<Json> => {
  const { invocation, compiled, progress: sink } = run;
  await admit(invocation);
  // What every key this action derives is bound to: who calls it, through
  // which App, which action's contract with which input, under the call's
  // key. Two callers, Apps, actions or inputs with one key never share a
  // derived key, and the same call made again derives the same ones.
  const scope = await sha256Hex(
    canonicalJson({
      principal: invocation.principal,
      resource: invocation.consumer.resourceId,
      // Its path, as a mutation's receipt is scoped: the same call
      // retried after a publish derives the same keys.
      contract: fn.path,
      inputHash,
      key: [...key],
    })
  );
  // Places count only what changes something (mutations and actions it
  // calls, resource requests), so a query that runs or not, as the data
  // has it, moves no later place.
  let changes = 0;
  let requests = 0;
  let emitted = 0;
  // Effects under way: mutations and actions it called, resource requests.
  let inFlight = 0;
  const effect = async <Answer>(
    work: () => Promise<Answer>
  ): Promise<Answer> => {
    inFlight += 1;
    try {
      const answer = await work();
      run.onEffect?.();
      return answer;
    } catch (error) {
      // Refused before it was sent (`nothingSentCodes`), or a call
      // cancelled meanwhile: nothing went out. Anything else may have.
      const code = functionErrors.codeOf(error);
      if (
        code !== "function.cancelled" &&
        (code === undefined || !nothingSentCodes.has(code))
      ) {
        run.onEffect?.();
      }
      throw error;
    } finally {
      inFlight -= 1;
    }
  };
  let starts = 0;
  let sends = 0;
  const derived = async (
    what: "call" | "resource" | "start" | "notify",
    count: number
  ): Promise<readonly string[]> => [
    "derived",
    await sha256Hex(canonicalJson([scope, what, count])),
  ];
  const callNested = async (
    kind: unknown,
    path: unknown,
    callArgs: unknown
  ): Promise<Json> =>
    await nestedCall(
      run,
      fn,
      { kind, path, args: callArgs },
      {
        type: "action",
        derived: async () => {
          changes += 1;
          return await derived("call", changes);
        },
      }
    );
  return await runHandler(run, fn, args, {
    // A query changes nothing: only what may is an effect under way.
    call: async (kind, path, callArgs) =>
      kind === "query"
        ? await callNested(kind, path, callArgs)
        : await effect(async () => await callNested(kind, path, callArgs)),
    permission: async (alias, method, callArgs) => {
      spendCall(run.budget, "requests");
      // People it tells: its own place among its sends.
      if (alias === peopleAlias) {
        sends += 1;
        const sendKey = await derived("notify", sends);
        return await notifyPeopleCall(
          run,
          { method, args: callArgs },
          sendKey,
          effect
        );
      }
      // A workflow it starts: its own place among its starts.
      if (declaresWorkflow(run, alias)) {
        starts += 1;
        const startKey = await derived("start", starts);
        // A start is an effect under way like any other, from when it is
        // sent: its gate, before, starts nothing.
        return await startCall(
          run,
          fn,
          { alias, method, args: callArgs },
          startKey,
          effect
        );
      }
      requests += 1;
      const resourceKey = await derived("resource", requests);
      return await resourceCall(
        run,
        fn,
        { alias, method, args: callArgs },
        resourceKey,
        effect
      );
    },
    effectsInFlight: () => inFlight > 0,
    ...(sink === undefined
      ? {}
      : {
          emit: async (progress) => {
            emitted += 1;
            return await emitProgress(compiled, fn, sink, {
              emitted,
              progress,
              ...(run.cancelled === undefined
                ? {}
                : { cancelled: run.cancelled }),
            });
          },
        }),
  });
};

/**
 * The hash a receipt binds a call's key to: of the input as the caller
 * sent it, not as the release normalized it, so the same input sent again
 * under the key after a publish that adds or changes a default still
 * finds its receipt. `admitted` stands in only for input JSON can't hold,
 * which the release's validator took.
 */
const submittedHash = async (input: unknown, admitted: Json): Promise<string> =>
  await sha256Hex(canonicalJson(jsonOf(input) ?? admitted));

/**
 * Runs `fn` with `args` (`submitted` as the caller sent them), by
 * its kind, under the call key `key`.
 */
const execute = async (
  run: Run,
  fn: FunctionManifest,
  args: Json,
  key: readonly string[],
  submitted: unknown
): Promise<Json> => {
  if (fn.kind === "query") {
    return await runQuery(run, fn, args);
  }
  const inputHash = await submittedHash(submitted, args);
  if (fn.kind === "mutation") {
    return await runMutation(run, fn, args, key, inputHash);
  }
  return await runAction(run, fn, args, key, inputHash);
};

/**
 * The latest deadline a call may have: a server invocation's wall time
 * (spec 18.1) from now. A caller may give less (a page's call, an
 * agent's, a step's attempt), never more: a later deadline is held to it.
 */
const invocationDeadline = (asked: number): number => {
  const latest = Date.now() + platformLimits.serverInvocationWallMs;
  // Not a time at all (NaN, or no end): the latest a call may have.
  return Number.isFinite(asked) ? Math.min(asked, latest) : latest;
};

/**
 * Checks the files a caller passes a public function (spec 32.5): each
 * one the caller may use now, through its own resource, which must
 * declare the use (`attach` for a mutation, `read` otherwise): published,
 * and theirs while nothing holds it or held by a record they may read.
 * `file.operation_denied` when no resource declares the use at all,
 * `file.not_found` otherwise, the same however it isn't usable. Before
 * the function runs, so a handler that returns early (an attachment that
 * is there already) can't acknowledge a file its caller can't use. What
 * a commit then writes is checked again in its transaction
 * (data-stores/file-host.ts).
 */
const admitFiles = async (
  app: HostedApp,
  compiled: Compiled,
  invocation: Invocation,
  fn: FunctionManifest,
  args: Json
): Promise<void> => {
  const held = valueFiles(fn.args, args);
  if (held.size === 0) {
    return;
  }
  const resources = resourcesDeclaring(
    app.manifest,
    fn.kind === "mutation" ? "attach" : "read"
  );
  if (resources.length === 0) {
    throw fileErrors.create("file.operation_denied");
  }
  const roles = await admit(invocation);
  await invocation.store.filesUsable(
    {
      principal: invocation.principal,
      roles,
      schemaHash: await compiled.hash,
    },
    [...held],
    resources
  );
};

/**
 * Tells an App's preview what its draft's code threw (`draftFailure`),
 * once the call failed with it: the last attempt's (`tellerOf`).
 */
const tellDraft = (invocation: Invocation, told: Told): void => {
  if (invocation.draftFailure === undefined || told.failure === undefined) {
    return;
  }
  try {
    invocation.draftFailure(told.failure);
  } catch (error) {
    log.error("function.draft_failure_unkept", errorFields(error));
  }
};

/**
 * `hostFunctionCall`'s answer, what the call read of sensitive tables counted
 * into `sensitive`. Never throws.
 */
const answer = async (
  app: HostedApp,
  asked: Invocation,
  reference: CalledFunction,
  args: unknown,
  options: CallOptions,
  sensitive: SensitiveTally
): Promise<FunctionResult> => {
  const path = typeof reference.path === "string" ? reference.path : "";
  const invocation: Invocation = {
    ...asked,
    deadline: invocationDeadline(asked.deadline),
  };
  const told: Told = { nested: new Map() };
  try {
    const { compiled, fn, admitted, key } = await trusted(() => {
      const known = compiledOf(app.manifest);
      const found = publicFunction(
        app.manifest,
        reference,
        options.progress !== undefined
      );
      return {
        compiled: known,
        fn: found,
        admitted: admittedArgs(known, found, args),
        key:
          options.idempotencyKey === undefined
            ? crypto.randomUUID()
            : submissionErrors.parse(
                "submission.key_invalid",
                idempotencyKeySchema,
                options.idempotencyKey
              ),
      };
    });
    const { progress, cancelled } = options;
    if (cancelled?.aborted === true) {
      throw hostError(functionErrors.create("function.cancelled"));
    }
    const filesAdmitted = async (): Promise<void> => {
      await trusted(async () => {
        await admitFiles(app, compiled, invocation, fn, admitted);
      });
    };
    // A mutation's files are checked once its receipt says it hasn't run
    // yet (`runMutation`): a submission that committed answers its outcome
    // whatever the caller may use now. Anything else, before it runs.
    if (fn.kind !== "mutation") {
      await filesAdmitted();
    }
    const value = await execute(
      {
        app,
        compiled,
        invocation,
        depth: 0,
        budget: callBudget(),
        evidence: { kept: false },
        sensitive,
        told,
        call: new CallTree(options.parentSession),
        ...(progress === undefined ? {} : { progress }),
        ...(cancelled === undefined ? {} : { cancelled }),
        ...(options.onEffect === undefined
          ? {}
          : { onEffect: options.onEffect }),
        ...(options.commitIntent === undefined
          ? {}
          : { commitIntent: options.commitIntent }),
        ...(options.receiptScope === undefined
          ? {}
          : { receiptScope: options.receiptScope }),
        filesAdmitted,
      },
      fn,
      admitted,
      ["call", key],
      args
    );
    return { ok: true, value };
  } catch (error) {
    const payload = payloadOf(error, invocation.requestId, path);
    if (payload.code === "internal.unexpected") {
      tellDraft(invocation, told);
    }
    return { ok: false, error: payload };
  }
};

/**
 * Calls the public function `reference` names of `app` for `invocation`,
 * with `args`: what it returned, or why it failed, as its caller may see
 * it (see the header), once what it read of sensitive tables is kept
 * (`Invocation.sensitiveReads`): one record a function and table for the
 * whole call, however many reads and records, so a read stays one store
 * call and a function reading a thousand records writes one record, not
 * a thousand. Kept here, past everything App code runs, so no answer or
 * failure of its own (a throw, a timeout, a cancel) leaves it out. Never
 * throws.
 */
export const hostFunctionCall = async (
  app: HostedApp,
  asked: Invocation,
  reference: CalledFunction,
  args: unknown,
  options: CallOptions = {}
): Promise<FunctionResult> => {
  const sensitive: SensitiveTally = new Map();
  const result = await answer(app, asked, reference, args, options, sensitive);
  if (sensitive.size > 0) {
    try {
      await asked.sensitiveReads?.([...sensitive.values()]);
    } catch (error) {
      log.error("function.sensitive_reads_unkept", errorFields(error));
    }
  }
  return result;
};
