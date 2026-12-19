import { primaryBusyRead, isWriteMethod } from "@grasp-os/runtime/connector";
import { errorFields, log } from "@grasp-os/shared/log";
import { DurableObject } from "cloudflare:workers";

// The writes of one run of a native connector's code, so that it sends at
// most one write, as its last request, whether its code goes through the
// SDK's `api` or calls `fetch` itself (GRA-2335). Connect's "nothing was
// done" and "outcome unknown" rest on that: a 429 to the one write is a
// call that did nothing only because nothing of the call went out after
// it or beside it.
//
// A run is one isolate of a connector (connectors.ts `serverWith`). Its
// requests reach connect's egress (egress.ts) as fresh entrypoint
// instances, which Cloudflare may run in any isolate of connect, so what
// they share is kept in an object of its own, one per run: single-
// threaded, so checking a request and counting it are one step, and in
// its storage, so an object evicted mid-call forgets nothing. Only a run
// whose routes include a write has one: one that only reads can't break
// the rule, and its requests go out without the round trip.
//
// Connect opens the run before its isolate is called; a request of a run
// that isn't open is refused, so is one after the run ended, when connect
// had its connector's answer (code still running after it answered sends
// nothing). The run is kept, ended, until a minute after its egress
// window closed, when an alarm clears it, ended or not.
//
// Each call to the object is tried once more on a fresh stub when its
// error is marked retryable and not overloaded, as Cloudflare's error
// handling asks (developers.cloudflare.com/durable-objects/best-practices/
// error-handling/), after a jittered wait of up to its example's base
// backoff; the runtime has retried some failures by then itself. Such an
// error may come after the call reached the object, so every call is
// safe to repeat. `open` takes the run it opened
// already, `admit` is keyed by its request's ticket and lets out a
// request it counted once more, `back` sets what it set, and `end` reads
// back the ending it stored.

/** How long a run is kept past its egress window, in ms. */
const keptPastWindowMs = 60_000;

/** Where the run is kept in its object's storage. */
const runKey = "run";

/**
 * How a request of the run came back, as its write's ending needs it: its
 * answer's status; no answer (it failed after it left, or was cut off);
 * or never sent (let out, but its window had passed, or its connection was
 * disconnected or connected again elsewhere since the call began:
 * egress.ts `sentWithSession`).
 */
export type Back = number | "unanswered" | "unsent";

/**
 * How a run ended, as connect reads its call's answer: of unknown outcome
 * whatever its connector says (`unknown`); with no write sent
 * (`no_write`); or with its write answered, and the answer's status.
 */
export type Ending = "unknown" | "no_write" | { wrote: number };

interface Run {
  /** When its egress window closes, in ms since the epoch. */
  expiresAt: number;
  /** Its requests let out whose answer's headers aren't back yet. */
  out: string[];
  /**
   * Its write, once let out (nothing else of the run may go out then),
   * and how it came back, null while it is out.
   */
  write: { ticket: string; back: Back | null } | null;
  /** A request was refused after a write was let out. */
  brokeAfterWrite: boolean;
  /**
   * How it ended, once connect had its connector's answer: nothing more
   * of it goes out, and a second `end` reads the same.
   */
  ended: Ending | null;
}

/** A run as `open` stores it. */
const opened = (expiresAt: number): Run => ({
  expiresAt,
  out: [],
  write: null,
  brokeAfterWrite: false,
  ended: null,
});

/**
 * Whether a request may go out (`let_out`), or why it is refused: no open
 * run (`no_call`), a write let out before it (`one_write`), or, for a
 * write while no write was let out, another request of the run still out
 * (`busy`).
 */
export type Admission = "let_out" | "no_call" | "one_write" | "busy";

/** The ending of `run`, as its connector's answer finds it. */
const endingOf = ({ brokeAfterWrite, write }: Run): Ending => {
  if (brokeAfterWrite) {
    return "unknown";
  }
  if (write === null || write.back === "unsent") {
    return "no_write";
  }
  return typeof write.back === "number" ? { wrote: write.back } : "unknown";
};

/** The writes of one run of a connector's code. */
export class CallWrites extends DurableObject<Env> {
  /**
   * Opens the run, whose egress window closes at `expiresAt`. A run
   * already here is refused, unless it is this one just as it was opened
   * (a retry of this call): a run is never opened again.
   */
  async open(expiresAt: number): Promise<void> {
    const run = this.ctx.storage.kv.get<Run>(runKey);
    if (run === undefined) {
      this.ctx.storage.kv.put(runKey, opened(expiresAt));
    } else if (JSON.stringify(run) !== JSON.stringify(opened(expiresAt))) {
      throw new Error("This run was opened already");
    }
    await this.ctx.storage.setAlarm(expiresAt + keptPastWindowMs);
  }

  /**
   * Checks request `ticket` of the run against the one-write rule and, if
   * it may go out, counts it, in one step: of two requests arriving
   * together, the second sees the first. A write may go out only while
   * nothing else of the run is out and none went before it; nothing goes
   * out after a write, whether it was sent or not. A request already let
   * out (a retry of this call, after the object counted it) is let out
   * again, counted once.
   */
  admit(ticket: string, write: boolean): Admission {
    const run = this.ctx.storage.kv.get<Run>(runKey);
    if (run === undefined || run.ended !== null) {
      return "no_call";
    }
    if (run.out.includes(ticket)) {
      return "let_out";
    }
    if (run.write !== null) {
      if (!run.brokeAfterWrite) {
        this.ctx.storage.kv.put(runKey, { ...run, brokeAfterWrite: true });
      }
      return "one_write";
    }
    if (write && run.out.length > 0) {
      return "busy";
    }
    this.ctx.storage.kv.put(runKey, {
      ...run,
      out: [...run.out, ticket],
      write: write ? { ticket, back: null } : null,
    } satisfies Run);
    return "let_out";
  }

  /**
   * Request `ticket` is back, as `back` says. Nothing changes once the
   * run ended: its ending is read already.
   */
  back(ticket: string, back: Back): void {
    const run = this.ctx.storage.kv.get<Run>(runKey);
    if (run === undefined || run.ended !== null || !run.out.includes(ticket)) {
      return;
    }
    this.ctx.storage.kv.put(runKey, {
      ...run,
      out: run.out.filter((each) => each !== ticket),
      write: run.write?.ticket === ticket ? { ticket, back } : run.write,
    } satisfies Run);
  }

  /**
   * Ends the run: nothing more of it goes out. How it ended: unknown,
   * whatever its connector says, when a request of it was refused after
   * its write was let out (it broke the rule), or its write was still out
   * when it answered, or came back with no answer, so it answered without
   * knowing what its write did; and when the run isn't here (cleared past
   * its window), failing closed.
   */
  end(): Ending {
    const run = this.ctx.storage.kv.get<Run>(runKey);
    if (run === undefined) {
      return "unknown";
    }
    if (run.ended !== null) {
      return run.ended;
    }
    const ended = endingOf(run);
    this.ctx.storage.kv.put(runKey, { ...run, ended } satisfies Run);
    return ended;
  }

  /** A minute past the run's window: cleared, ended or not. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/**
 * The runs' objects, in the EU unless turned off: as connect's clock
 * (clock.ts), workerd and on-prem pass `DURABLE_OBJECT_JURISDICTION=none`.
 * The provisioning probe asks it too (probe.ts).
 */
export const callWritesNamespace = (
  env: Pick<Env, "CALL_WRITES" | "DURABLE_OBJECT_JURISDICTION">
): DurableObjectNamespace<CallWrites> =>
  env.DURABLE_OBJECT_JURISDICTION === "none"
    ? env.CALL_WRITES
    : env.CALL_WRITES.jurisdiction("eu");

/** The object of run `run`. */
const callWrites = (
  env: Pick<Env, "CALL_WRITES" | "DURABLE_OBJECT_JURISDICTION">,
  run: string
): DurableObjectStub<CallWrites> => callWritesNamespace(env).getByName(run);

/** Whether an error of the object's says so of itself (`retryable`). */
const says = (error: unknown, property: string): boolean =>
  typeof error === "object" &&
  error !== null &&
  Reflect.get(error, property) === true;

/**
 * The longest wait before the retry, in ms: the base backoff of
 * Cloudflare's example, whose first wait is up to it, jittered.
 */
const retryWaitMs = 100;

/**
 * `ask` of run `run`'s object, tried once more on a fresh stub (one that
 * threw may be broken) after a jittered wait, when its error is retryable
 * and not overloaded: retrying an overloaded object only adds to its load.
 */
const ofRun = async <T>(
  env: Env,
  run: string,
  ask: (stub: DurableObjectStub<CallWrites>) => Promise<T>
): Promise<T> => {
  try {
    return await ask(callWrites(env, run));
  } catch (error) {
    if (!says(error, "retryable") || says(error, "overloaded")) {
      throw error;
    }
    log.warn("call_writes.retried", errorFields(error));
    await scheduler.wait(retryWaitMs * Math.random());
    return await ask(callWrites(env, run));
  }
};

/** Whether a run held to `routes` can write, and so is counted. */
export const writesIn = (
  routes: readonly { method: string; host: string; path: string }[]
): boolean =>
  !primaryBusyRead(routes) &&
  routes.some(({ method }) => isWriteMethod(method));

/** Opens run `run`, whose egress window closes at `expiresAt`. */
export const openRun = async (
  env: Env,
  run: string,
  expiresAt: number
): Promise<void> => {
  await ofRun(env, run, async (stub) => {
    await stub.open(expiresAt);
  });
};

/**
 * Checks a request of `run` and counts it (`CallWrites.admit`): how to
 * say it is back, or why it is refused. Saying so never throws: one not
 * recorded leaves the request out, holding back a later write and leaving
 * a write's call of unknown outcome (failing closed).
 */
export const admit = async (
  env: Env,
  run: string,
  write: boolean
): Promise<((back: Back) => Promise<void>) | Exclude<Admission, "let_out">> => {
  const ticket = crypto.randomUUID();
  const admitted = await ofRun(
    env,
    run,
    async (stub) => await stub.admit(ticket, write)
  );
  if (admitted !== "let_out") {
    return admitted;
  }
  return async (back) => {
    try {
      await ofRun(env, run, async (stub) => {
        await stub.back(ticket, back);
      });
    } catch (error) {
      log.warn("egress.back_unrecorded", errorFields(error));
    }
  };
};

/**
 * Ends `run` (`CallWrites.end`): how it ended. Unknown too when that
 * can't be read, failing closed.
 */
export const endRun = async (env: Env, run: string): Promise<Ending> => {
  try {
    return await ofRun(env, run, async (stub) => await stub.end());
  } catch (error) {
    log.warn("call.writes_unread", errorFields(error));
    return "unknown";
  }
};
