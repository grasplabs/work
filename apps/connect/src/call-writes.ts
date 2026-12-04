import { isWriteMethod } from "@grasp-os/runtime/connector";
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
// Connect opens the run before its isolate is loaded; a request of a run
// that isn't open is refused, so is one after the run ended, when connect
// had its connector's answer (code still running after it answered sends
// nothing). A run nobody ended (its opener failed before it read the
// answer) is cleared a minute after its egress window closed, by alarm.

/** How long a run is kept past its egress window, in ms. */
const keptPastWindowMs = 60_000;

/** Where the run is kept in its object's storage. */
const runKey = "run";

interface Run {
  /** When its egress window closes, in ms since the epoch. */
  expiresAt: number;
  /** Its requests let out whose answer's headers aren't back yet. */
  out: string[];
  /** A write was let out: nothing else of the run may go out now. */
  wrote: boolean;
  /** A request was refused after a write was let out. */
  brokeAfterWrite: boolean;
}

/**
 * A request let out (its ticket, to say when its headers are back), or
 * why it is refused: no open run (`no_call`), or the rule (`one_write`).
 */
export type Admission = { ticket: string } | "no_call" | "one_write";

/** The writes of one run of a connector's code. */
export class CallWrites extends DurableObject<Env> {
  /** Opens the run, whose egress window closes at `expiresAt`. */
  async open(expiresAt: number): Promise<void> {
    const run: Run = {
      expiresAt,
      out: [],
      wrote: false,
      brokeAfterWrite: false,
    };
    this.ctx.storage.kv.put(runKey, run);
    await this.ctx.storage.setAlarm(expiresAt + keptPastWindowMs);
  }

  /**
   * Checks a request of the run against the one-write rule and, if it may
   * go out, counts it, in one step: of two requests arriving together, the
   * second sees the first. A write may go out only while nothing else of
   * the run is out and none went before it; nothing goes out after a
   * write, whether it was sent or not.
   */
  admit(write: boolean): Admission {
    const run = this.ctx.storage.kv.get<Run>(runKey);
    if (run === undefined) {
      return "no_call";
    }
    if (run.wrote || (write && run.out.length > 0)) {
      if (run.wrote && !run.brokeAfterWrite) {
        this.ctx.storage.kv.put(runKey, { ...run, brokeAfterWrite: true });
      }
      return "one_write";
    }
    const ticket = crypto.randomUUID();
    this.ctx.storage.kv.put(runKey, {
      ...run,
      out: [...run.out, ticket],
      wrote: write,
    });
    return { ticket };
  }

  /** The request `ticket` let out has its answer's headers, or failed. */
  back(ticket: string): void {
    const run = this.ctx.storage.kv.get<Run>(runKey);
    if (run !== undefined) {
      this.ctx.storage.kv.put(runKey, {
        ...run,
        out: run.out.filter((each) => each !== ticket),
      });
    }
  }

  /**
   * Ends the run, and says whether a request of it was refused after its
   * write went out: its connector broke the rule, so its own word on what
   * the call did can't be taken. A run that isn't open (cleared past its
   * window) says so too, failing closed.
   */
  async end(): Promise<boolean> {
    const run = this.ctx.storage.kv.get<Run>(runKey);
    await this.ctx.storage.deleteAlarm();
    await this.ctx.storage.deleteAll();
    return run?.brokeAfterWrite ?? true;
  }

  /** A minute past the run's window: cleared, ended or not. */
  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

/**
 * The object of run `run`, in the EU unless turned off: as connect's
 * clock (clock.ts), workerd and on-prem pass
 * `DURABLE_OBJECT_JURISDICTION=none`.
 */
const callWrites = (
  env: Pick<Env, "CALL_WRITES" | "DURABLE_OBJECT_JURISDICTION">,
  run: string
): DurableObjectStub<CallWrites> =>
  (env.DURABLE_OBJECT_JURISDICTION === "none"
    ? env.CALL_WRITES
    : env.CALL_WRITES.jurisdiction("eu")
  ).getByName(run);

/** Whether a run held to `routes` can write, and so is counted. */
export const writesIn = (routes: readonly { method: string }[]): boolean =>
  routes.some(({ method }) => isWriteMethod(method));

/** Opens run `run`, whose egress window closes at `expiresAt`. */
export const openRun = async (
  env: Env,
  run: string,
  expiresAt: number
): Promise<void> => {
  await callWrites(env, run).open(expiresAt);
};

/**
 * Checks a request of `run` and counts it (`CallWrites.admit`): how to
 * say its answer's headers are back, or why it is refused. Saying so
 * never throws: one not recorded leaves the request out, refusing a
 * later write (failing closed) until the run ends.
 */
export const admit = async (
  env: Env,
  run: string,
  write: boolean
): Promise<(() => Promise<void>) | "no_call" | "one_write"> => {
  const admitted = await callWrites(env, run).admit(write);
  if (typeof admitted === "string") {
    return admitted;
  }
  return async () => {
    try {
      // A stub of its own: one the object was evicted through is broken.
      await callWrites(env, run).back(admitted.ticket);
    } catch (error) {
      log.warn("egress.back_unrecorded", errorFields(error));
    }
  };
};

/**
 * Ends `run` (`CallWrites.end`): whether its connector broke the rule
 * after its write went out, so the call is of unknown outcome. True too
 * when that can't be read, failing closed.
 */
export const endRun = async (env: Env, run: string): Promise<boolean> => {
  try {
    return await callWrites(env, run).end();
  } catch (error) {
    log.warn("call.writes_unread", errorFields(error));
    return true;
  }
};
