import type { FunctionManifest, MutationStart } from "@grasp-os/runtime/host";
import { deadline as timeLimit, whenAborted } from "@grasp-os/shared/deadline";
import { functionErrors } from "@grasp-os/shared/functions";
import type { Json } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";

import { answerPeople } from "../people.ts";
import { openChannel } from "./channel.ts";
import { checkedReturn } from "./contract-values.ts";
import {
  hostError,
  trust,
  sealed,
  tellerOf,
  failureOf,
  sandboxFailureOf,
} from "./failures.ts";
import { admit } from "./gates.ts";
import type { Run, Capabilities } from "./invocation.ts";
import { keepingEvidence } from "./refused-uses.ts";

// Runs one handler of an App's function in its isolate, with the channel it
// is handed, until it answers, fails, is cancelled or is out of time
// (threat model in host.ts).

/**
 * What a runner throws when the runtime ended the isolate a run was in,
 * rather than the run answering (release-runner.ts): never App code's
 * answer, which always comes back as data.
 */
export class IsolateLostError extends Error {
  constructor(cause: unknown) {
    super("The isolate the run was in ended", { cause });
    this.name = "IsolateLostError";
  }
}

/**
 * A run's own copy of the admitted arguments: App code can change what it
 * is handed, and a run that comes again (a stale read set, a role change)
 * must get them as admitted, as their hash in the receipt says.
 */
const fresh = (args: Json): Json => structuredClone(args);

/** Settles `promise`, without throwing: what it answered or threw. */
const settle = async (
  promise: Promise<unknown>
): Promise<{ value: unknown } | { thrown: unknown }> => {
  try {
    return { value: await promise };
  } catch (error) {
    return { thrown: error };
  }
};

/**
 * `capabilities`, each use tracked while it runs: once the handler has
 * settled (`settle`), a new use is refused (`function.ended`), and
 * `settle` waits for those still running, at most until `deadline`
 * (past which the store refuses whatever they would commit). It answers
 * the failure of the first that was still running when the handler
 * settled and then failed: one the handler never waited for, so it could
 * neither handle it nor report it. One the handler waited for is its own
 * to have handled, and doesn't fail the run again. One stopped at the
 * deadline (`function.deadline_exceeded`, nested calls sharing it) is
 * answered as unfinished, the handler's own failure.
 */
const trackedCalls = (
  capabilities: Capabilities,
  deadline: number
): {
  capabilities: Capabilities;
  settle: () => Promise<unknown>;
  /**
   * Settles once every call still under way has, however each ended: what
   * a run stopped at its deadline or cancelled left running in the host
   * (a mutation it called committing, a request's refusal recorded), which
   * `letGo` keeps alive a little longer.
   */
  inFlight: () => Promise<unknown>;
} => {
  let handlerSettled = false;
  const running = new Set<Promise<unknown>>();
  let unfinished: { error: unknown } | undefined;
  let pastDeadline = false;
  const track = <Args extends unknown[]>(
    use: ((...args: Args) => Promise<unknown>) | undefined
  ) =>
    use === undefined
      ? undefined
      : async (...args: Args): Promise<unknown> => {
          if (handlerSettled) {
            throw functionErrors.create("function.ended");
          }
          const call = use(...args);
          const watched = (async () => {
            try {
              await call;
            } catch (error) {
              if (!handlerSettled) {
                return;
              }
              // Left running and stopped at the deadline: the handler's
              // own failure is that it left the call unfinished, as when
              // the wait for it runs out (the host's error, never one to
              // read as App code's).
              if (
                functionErrors.codeOf(error) === "function.deadline_exceeded"
              ) {
                pastDeadline = true;
              } else {
                unfinished ??= { error };
              }
            }
          })();
          running.add(watched);
          try {
            return await call;
          } finally {
            running.delete(watched);
          }
        };
  return {
    capabilities: {
      read: track(capabilities.read),
      write: track(capabilities.write),
      call: track(capabilities.call),
      permission: track(capabilities.permission),
      emit: track(capabilities.emit),
      people: track(capabilities.people),
    },
    inFlight: async () => await Promise.allSettled(running),
    settle: async () => {
      handlerSettled = true;
      while (running.size > 0) {
        const left = deadline - Date.now();
        if (left <= 0) {
          throw hostError(functionErrors.create("function.unfinished_call"));
        }
        // The timer is cleared once the calls settle first, so no wait is
        // left pending past the run.
        const timer = new AbortController();
        // oxlint-disable-next-line no-await-in-loop -- until none is left
        await Promise.race([
          Promise.allSettled(running),
          scheduler.wait(left, { signal: timer.signal }).catch(() => null),
        ]);
        timer.abort();
      }
      if (pastDeadline) {
        throw hostError(functionErrors.create("function.unfinished_call"));
      }
      return unfinished?.error;
    },
  };
};

/**
 * `work`, or "expired" once `deadline` (ms since the epoch) passes first:
 * the sandbox limits CPU, not time, so a handler awaiting a long timer
 * would otherwise hold its call and channel open. Nested calls share their
 * caller's invocation, so they run to the same deadline. It stops waiting,
 * not the isolate: a busy loop runs on until the CPU limit ends it
 * (sandbox/isolate-settings.ts).
 */
const untilDeadline = async <Answer>(
  work: Promise<Answer>,
  at: number,
  cancelled?: AbortSignal
): Promise<Answer | "expired" | "cancelled"> => {
  const limit = timeLimit(Math.max(0, at - Date.now()));
  try {
    return await Promise.race([
      work,
      whenAborted(limit.signal).catch(() => "expired" as const),
      ...(cancelled === undefined
        ? []
        : [whenAborted(cancelled).catch(() => "cancelled" as const)]),
    ]);
  } finally {
    limit.clear();
  }
};

/** `work`'s value, or "cancelled" once `cancelled` aborts first. */
const untilCancelled = async <Answer>(
  work: Promise<Answer>,
  cancelled: AbortSignal | undefined
): Promise<{ readonly value: Answer } | "cancelled"> => {
  // Never rejecting: a failure that comes after the cancel won is dropped,
  // not left unhandled.
  const settled = (async () => {
    try {
      return { value: await work };
    } catch (error) {
      return { error };
    }
  })();
  const first = await Promise.race([
    settled,
    ...(cancelled === undefined
      ? []
      : [whenAborted(cancelled).catch(() => "cancelled" as const)]),
  ]);
  if (first === "cancelled") {
    return first;
  }
  if ("error" in first) {
    throw first.error;
  }
  return first;
};

/** Thrown by a run whose failure came from stale reads: run it again. */
export const staleRun = new Error("A run's reads went stale");

/**
 * Thrown in place of a query's or a mutation's failure, the one its caller
 * named, when the runtime ended its isolate under it (`IsolateLostError`, a
 * neighbour's memory or CPU, an eviction): run once more, as nothing of it
 * was answered or committed. An action's effects may have happened, so it
 * fails as it is.
 */
export const lostRun = new Error("A run's isolate was lost");

/** The runs `lostRun` ran again: once each. */
const ranAgainAfterLoss = new WeakSet<Run>();

/**
 * Whether `thrown`, what a run of `fn` failed with, is its isolate lost
 * under it, to run once more (`lostRun`): only the function its caller
 * named, never an action, and once.
 */
const toRunAgainAfterLoss = (
  run: Run,
  fn: FunctionManifest,
  thrown: unknown
): boolean => {
  if (
    !(thrown instanceof IsolateLostError) ||
    run.depth !== 0 ||
    fn.kind === "action" ||
    ranAgainAfterLoss.has(run)
  ) {
    return false;
  }
  ranAgainAfterLoss.add(run);
  log.warn("function.isolate_lost", {
    requestId: run.invocation.requestId,
    kind: fn.kind,
  });
  return true;
};

/** Why each kind's channel refuses what it hasn't. */
const refusalsOf = {
  query: {
    write: "function.read_only",
    call: "function.read_only",
    permission: "function.no_permissions",
    emit: "function.no_stream",
  },
  mutation: {
    permission: "function.no_permissions",
    emit: "function.no_stream",
  },
  action: {
    read: "function.no_database",
    write: "function.no_database",
    emit: "function.no_stream",
  },
} as const;

/**
 * Why a run stopped early: its deadline, or a cancel. A cancel that lands
 * while an effect it started is still under way (a mutation committing, a
 * request out) can't say whether that effect happened: uncertain, never
 * a definite `function.cancelled` that would invite running it again.
 */
const stoppedCode = (
  outcome: "expired" | "cancelled",
  capabilities: Capabilities
):
  | "function.deadline_exceeded"
  | "function.cancelled"
  | "function.outcome_unknown" => {
  if (outcome === "expired") {
    return "function.deadline_exceeded";
  }
  return capabilities.effectsInFlight?.() === true
    ? "function.outcome_unknown"
    : "function.cancelled";
};

/** How long a run stopped at its deadline gets to let go of what it held. */
const letGoMs = 1000;

/**
 * Waits, a little, for a run stopped at its deadline or cancelled to let go
 * of what it holds (an on-prem sandbox process, which its runner frees when
 * the run's signal aborts), and for what it left under way in the host to
 * settle (`inFlight`: a mutation's commit, a request's refusal recorded;
 * a call its handler started and didn't wait for). Past the answer, the
 * request that frees or finishes them may itself be cancelled, its object
 * evicted: kept alive this long, they finish rather than being cut off
 * (GRA-701). Never longer, so a call that hangs can't hold the answer.
 */
const letGo = async (
  ran: Promise<unknown>,
  inFlight: () => Promise<unknown>
): Promise<void> => {
  const timer = new AbortController();
  await Promise.race([
    Promise.allSettled([ran, inFlight()]),
    scheduler.wait(letGoMs, { signal: timer.signal }).catch(() => null),
  ]);
  timer.abort();
};

/**
 * Runs `fn`'s handler with `args` over a channel of `capabilities`,
 * ended once it settles, and answers its checked return; a failure as the
 * host decides it (`failureOf`). `stale` says, for a failure, whether the
 * run's reads went stale, which makes it a run to repeat rather than a
 * failure: thrown as `Stale`.
 */
export const runHandler = async (
  run: Run,
  fn: FunctionManifest,
  args: Json,
  capabilities: Capabilities,
  stale?: () => Promise<boolean>,
  start?: MutationStart
): Promise<Json> => {
  if (run.depth === 0) {
    // A new attempt: what an earlier one's nested calls threw isn't why
    // this one fails.
    run.told.failure = undefined;
    run.told.nested.clear();
  }
  const { people } = run.invocation;
  const calls = trackedCalls(
    {
      ...keepingEvidence(run, fn, capabilities),
      // Every kind's: who calls, and the directory, as core resolved them
      // for the invocation, nested calls' included. Each directory read is
      // admitted first, as a resource request is (`admit`): a person
      // removed, a release revoked or an agent's permission withdrawn
      // while the call runs reads nothing more. Who calls is not admitted
      // again: it is the call's own person, read once for the invocation
      // when App code first asks (apps/people.ts).
      ...(people === undefined
        ? {}
        : {
            people: async (read: unknown, readArgs: unknown) => {
              if (read !== "user") {
                await admit(run.invocation);
              }
              return await answerPeople(people, read, readArgs);
            },
          }),
    },
    run.invocation.deadline
  );
  const open = openChannel({
    requestId: run.invocation.requestId,
    path: fn.path,
    ...calls.capabilities,
    trust,
    ...(capabilities.onRefused === undefined
      ? {}
      : { refused: capabilities.onRefused }),
    refusals: refusalsOf[fn.kind],
  });
  // One line a function run: how many runs come from where, and of which
  // kind. Nothing of the App or the person.
  log.info("function.ran", {
    requestId: run.invocation.requestId,
    origin: run.invocation.origin,
    kind: fn.kind,
    depth: run.depth,
  });
  const stopped = new AbortController();
  const ran = settle(
    run.app.run(
      fn.path,
      fresh(args),
      open.channel,
      stopped.signal,
      {
        tree: run.call,
        nested: run.depth > 0,
        deadline: run.invocation.deadline,
      },
      start
    )
  );
  try {
    const outcome = await untilDeadline(
      ran,
      run.invocation.deadline,
      run.cancelled
    );
    if (outcome === "expired" || outcome === "cancelled") {
      // Stopped at its deadline, or cancelled: its channel ends as this
      // returns (the `finally` below), so nothing it still does reaches
      // the store, and what it staged never commits.
      throw hostError(
        functionErrors.create(stoppedCode(outcome, capabilities))
      );
    }
    // What it started and didn't wait for still runs: the run ends once
    // that has settled, and fails with what failed of it. A cancel stops
    // that wait too, saying what is known of what still ran.
    const left = await untilCancelled(calls.settle(), run.cancelled);
    if (left === "cancelled") {
      throw hostError(
        functionErrors.create(stoppedCode("cancelled", capabilities))
      );
    }
    const unfinished = left.value;
    if ("thrown" in outcome && toRunAgainAfterLoss(run, fn, outcome.thrown)) {
      throw lostRun;
    }
    if ("thrown" in outcome) {
      if (stale !== undefined && (await stale())) {
        throw staleRun;
      }
      const sandboxed = sandboxFailureOf(outcome.thrown, {
        requestId: run.invocation.requestId,
        path: fn.path,
        depth: run.depth,
      });
      if (sandboxed !== undefined) {
        throw sandboxed;
      }
      throw failureOf(
        outcome.thrown,
        open,
        run.invocation.requestId,
        fn.path,
        tellerOf(run)
      );
    }
    if (unfinished !== undefined) {
      // A call it left running may have failed on reads a commit made
      // stale, as its handler may: then it is a run to repeat too.
      if (stale !== undefined && (await stale())) {
        throw staleRun;
      }
      throw failureOf(
        unfinished,
        open,
        run.invocation.requestId,
        fn.path,
        tellerOf(run)
      );
    }
    return checkedReturn(run.compiled, fn, outcome.value);
  } catch (error) {
    if (error === staleRun || error === lostRun) {
      throw error;
    }
    throw sealed(error);
  } finally {
    // Past its deadline or done, the run is over: what still runs of it
    // ends with its channel.
    stopped.abort();
    open.end();
    // Stopped at its deadline or cancelled, or ended with calls it left
    // still out (`function.unfinished_call`): kept alive a little longer.
    // A run that settled with nothing left out waits for nothing here.
    await letGo(ran, calls.inFlight);
    // Its session, on-prem, which the function its caller named opened and
    // which went on after it answered: it ends now, as the run is over, and
    // is waited for a little, so it asks the supervisor to free its process
    // while this request still can.
    if (run.depth === 0) {
      await run.call.sessionEnded(letGoMs);
    }
  }
};
