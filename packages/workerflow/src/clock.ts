import { DurableObject } from "cloudflare:workers";

// A Worker's clock (spec 43.5): a Durable Object
// that runs the Worker's maintenance, repair and admission tasks on its own
// alarm, so they run without a platform cron (Workers for Platforms user
// Workers can't have one). Each task has its own durable state: when it is
// next due, whether it is running and since when, and how it last ended.
// The one alarm is set for the earliest time any task is due, so the clock
// wakes when a task needs it, not on every minute. One that fails, hangs or
// is slow holds up no other, a duplicate or late alarm runs nothing twice,
// and an activation that dies part way, evicted or crashed, is picked up by
// the watchdog alarm it armed before it started anything.
//
// When a task is due: at the latest, in the next slot of its period after
// the run that last started it, whatever that run said; sooner if the run
// resolved to an earlier time (a cleanup that left more), or if it failed
// (again after 1, 2, 4, … minutes). The period is the task's safety net:
// nothing is ever longer than that from being looked at. Whoever notes work
// for a task may ask for it sooner (`runSoon`), and loses nothing but time
// where that call fails.
//
// A task that outlives its lease (`clockLeaseMs`) is taken for dead and
// may be started again while it still runs: every task must tolerate two
// runs of itself at once, as they had to when crons could overlap: each
// claims what it works on, or writes conditionally.
//
// A clock is armed by its alarm or by `ensure`. Requests, mail and the
// provisioning probe arm core's maintenance clock and its workflow queues.
// Maintenance periodically repairs the workflow queues' alarms.
// The provisioning probe and core's minute task both arm connect's clock.
//
// Nothing of a task's own work is here: a Worker gives the clock its tasks
// (`ClockObject.clockTasks`) and how a failure is reported.

const minuteMs = 60_000;

/**
 * The periods a task may have: the longest it goes without running. Its
 * slots start at whole multiples of the period since the epoch, so the
 * tasks of one period, and the slots of shorter periods that start with
 * them, share one alarm.
 */
export const clockPeriods = {
  minute: minuteMs,
  quarterHour: 15 * minuteMs,
  day: 24 * 60 * minuteMs,
} as const;

export type ClockPeriod = keyof typeof clockPeriods;

/** One task a clock runs, at least once per slot of its period. */
export interface ClockTask<E> {
  name: string;
  period: ClockPeriod;
  /**
   * Does what is due at `at`. It may resolve to a `Date`: when it next
   * needs to run, if that is before its period's next slot (a cleanup
   * that left more than one run may clear says "in a minute"). On
   * anything else it runs in that slot.
   */
  run: (env: E, at: Date) => Promise<unknown>;
}

/** How a Worker reports a task that failed, or whose outcome couldn't be recorded. */
export type ClockReport = (
  event: "clock.task_failed" | "clock.settle_failed",
  task: string,
  error: unknown
) => void;

/**
 * How long a task that started counts as running: an alarm in that
 * time leaves it to the activation that started it. After it, that
 * activation is taken for dead, and the task runs again.
 */
export const clockLeaseMs = 10 * minuteMs;

/**
 * How long after a run of a task ended it may run again in the same slot:
 * what a run asked for with `runSoon` waits at least, and the least a run
 * that left work for another should say. So a burst is a run every few seconds,
 * not one after the other.
 */
export const clockSoonGapMs = 5000;

/** What the clock records of a task. */
export interface ClockTaskState {
  name: string;
  /** When it is next due: once its run settles, a time ahead. */
  dueAt: number;
  runs: number;
  /** How its latest run ended; null while it hasn't. */
  outcome: "ok" | "failed" | null;
  /** Its failures in a row, runs that never settled included. */
  failures: number;
  /** When its running activation started it; null when none runs it. */
  runningSince: number | null;
}

/** From how many failures in a row a task counts as failing, not as having had a bad minute. */
const failingFrom = 5;

/**
 * Which of `tasks` don't do their work at `now`: those that failed several
 * times in a row, and those long past due, whose clock doesn't come.
 */
export const failingTasks = (
  tasks: readonly ClockTaskState[],
  now: number
): ClockTaskState[] =>
  tasks.filter(
    ({ dueAt, failures }) =>
      failures >= failingFrom || now - dueAt > clockLeaseMs
  );

/** A clock as a probe finds it: whether its alarm is armed, and the tasks it runs, by name. */
export interface ClockRegistration {
  armed: boolean;
  tasks: string[];
}

interface Row extends Record<string, SqlStorageValue> {
  name: string;
  due_at: number;
  runs: number;
  outcome: "ok" | "failed" | null;
  failures: number;
  running_since: number | null;
}

/**
 * How long after a task is due its alarm comes, and how soon after now an
 * alarm may come at the earliest: an alarm delivered a little early still
 * finds what it is for due. Added only where the alarm is set; due times
 * are exact.
 */
const clockSlotOffsetMs = 1000;

/** When `period`'s slot after the one `at` falls in starts. */
export const nextSlotAfter = (period: ClockPeriod, at: number): number =>
  (Math.floor(at / clockPeriods[period]) + 1) * clockPeriods[period];

/**
 * When a task of `period` recorded as due at `recorded` is due, at
 * `now`: as recorded, unless that is later than its period's next slot,
 * which no due time this release records ever is. Such a time is left by
 * a release that gave the task a longer period: the task is due now, so a
 * shortened period holds from the first activation that runs it.
 */
const dueBy = (period: ClockPeriod, recorded: number, now: number): number =>
  recorded > nextSlotAfter(period, now) ? now : recorded;

/** The slot or lease deadline recorded before a task starts. */
const claimedDueAt = (period: ClockPeriod, started: number): number =>
  Math.min(nextSlotAfter(period, started), started + clockLeaseMs);

type Schedule = Map<string, Pick<ClockTaskState, "dueAt" | "runningSince">>;

/**
 * How a run of a task ended: failed, or done and saying when it next
 * needs to run (a finite time) or not.
 */
type Ending = { failed: true } | { failed: false; said: number | undefined };

/** The time a run resolved to, if it is a `Date` of a real time. */
const timeSaid = (said: unknown): number | undefined =>
  said instanceof Date && Number.isFinite(said.getTime())
    ? said.getTime()
    : undefined;

/**
 * Starts `tasks` on `env` for time `at`, each on its own, and returns at
 * once: `settle` is called as each ends, kept alive by `waitUntil`. The
 * alarm doesn't wait for them, so a slow one delays no other task's next
 * run: it keeps its lease, and the alarms after it leave it be until it
 * settles or its lease is over.
 */
const startClaimed = <E>(
  env: E,
  tasks: readonly ClockTask<E>[],
  at: number,
  settle: (task: ClockTask<E>, ending: Ending) => unknown,
  report: ClockReport,
  waitUntil: (promise: Promise<unknown>) => void
): void => {
  for (const task of tasks) {
    const run = async (): Promise<void> => {
      let ending: Ending;
      try {
        ending = {
          failed: false,
          said: timeSaid(await task.run(env, new Date(at))),
        };
      } catch (error) {
        ending = { failed: true };
        report("clock.task_failed", task.name, error);
      }
      try {
        await settle(task, ending);
      } catch (error) {
        report("clock.settle_failed", task.name, error);
      }
    };
    waitUntil(run());
  }
};

/** A Worker's clock (see the header comment): it extends this with its tasks. */
export abstract class ClockObject<E> extends DurableObject<E> {
  /** Every task, in the order each alarm starts the ones due. */
  protected abstract readonly clockTasks: readonly ClockTask<E>[];

  /** How the alarm's runs report a failure. */
  protected abstract report: ClockReport;

  constructor(ctx: DurableObjectState, env: E) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS clock_schedule (
      name TEXT PRIMARY KEY,
      due_at INTEGER NOT NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      outcome TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      running_since INTEGER
    )`);
  }

  /**
   * Arms the alarm for the earliest time a task is due, if nothing is
   * armed or it is armed for later: a new clock, one whose alarm
   * something cleared, or one a release gave a task it has never run
   * catches up with what's due straight away. It never moves the alarm
   * later, so asking often moves nothing.
   */
  async ensure(): Promise<void> {
    await this.#armIfEarlier();
  }

  /**
   * Arms this clock's own alarm for the earliest time a task is due, if
   * nothing is armed or it is armed for later. Kept apart from `ensure` so
   * `runSoon` arms only this clock and never runs a subclass's `ensure`
   * (such as arming other clocks beside it).
   */
  async #armIfEarlier(): Promise<void> {
    const armed = await this.ctx.storage.getAlarm();
    const next = this.#nextAlarm(Date.now());
    if (armed === null || next < armed) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  /**
   * Arms the alarm as `ensure` does, then reports what a deploy's probe
   * checks: whether an alarm is armed, and the tasks this clock runs.
   */
  async ensureRegistered(): Promise<ClockRegistration> {
    await this.ensure();
    return {
      armed: (await this.ctx.storage.getAlarm()) !== null,
      tasks: this.clockTasks.map(({ name }) => name),
    };
  }

  /**
   * Makes task `name` due now rather than in its next slot: work for it was
   * just noted. However often it is asked, it is one run: the first call
   * moves the due time, and the rest write nothing. It never runs beside
   * itself, nor within `clockSoonGapMs` of its last run's end: asked while
   * it runs, it runs again that long after. Only a task that waits for its
   * slot is moved: one that failed keeps its wait, one whose run said when
   * it next needs to run keeps that, or its slot if that comes first, so a
   * task can set a longer gap, and one never run is `ensure`'s to start.
   */
  async runSoon(name: string): Promise<void> {
    const task = this.clockTasks.find((each) => each.name === name);
    const [known] = this.ctx.storage.sql
      .exec<Pick<Row, "due_at" | "failures" | "running_since">>(
        "SELECT due_at, failures, running_since FROM clock_schedule WHERE name = ?",
        name
      )
      .toArray();
    if (task === undefined || known === undefined) {
      return;
    }
    if (known.running_since !== null) {
      this.#askedMeanwhile.add(name);
      return;
    }
    const now = Date.now();
    const slot = nextSlotAfter(task.period, now);
    if (known.due_at > slot) {
      // Due now already (`dueBy`), though its alarm may be set for later.
      await this.#armIfEarlier();
      return;
    }
    const dueAt = Math.max(now, this.#notBefore.get(name) ?? 0);
    if (known.failures > 0 || known.due_at < slot || dueAt >= slot) {
      return;
    }
    this.ctx.storage.sql.exec(
      "UPDATE clock_schedule SET due_at = ? WHERE name = ?",
      dueAt,
      name
    );
    // Never later than it is armed: that run may be about to start.
    await this.#armIfEarlier();
  }

  /**
   * The tasks `runSoon` was asked for while they ran, and the earliest it may
   * have each run again: the gap after its last run ended, or when that run
   * said, if later. The record keeps no time past the slot, so this does.
   * Only in memory: with the object gone, a task asked for meanwhile waits
   * for its slot, and one may run once before that time.
   */
  readonly #askedMeanwhile = new Set<string>();
  readonly #notBefore = new Map<string, number>();

  /**
   * Claim all due tasks and arm the earliest wake before starting them
   * independently. The alarm covers both leases and unrelated work.
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const { claimed, state } = this.#claim(now);
    // Persist the next wake alongside the claims, before starting any I/O.
    await this.ctx.storage.setAlarm(this.#nextAlarm(now, state));
    startClaimed(
      this.env,
      claimed,
      now,
      async (task, ending) => {
        if (this.#settle(task, now, ending)) {
          await this.#armEarliest();
        }
      },
      this.report,
      (promise) => {
        this.ctx.waitUntil(promise);
      }
    );
  }

  /**
   * Arms the alarm for the earliest time a task is due, unless it is
   * armed for that already: after every change of a due time (a claim, a
   * run settled), so the one alarm always comes when the first task needs
   * it, not when an earlier guess of that said. The armed time is read
   * first and the earliest due time worked out after it, with nothing
   * awaited in between, so what is set is never older than what another
   * activation has written since.
   */
  async #armEarliest(): Promise<void> {
    const armed = await this.ctx.storage.getAlarm();
    const next = this.#nextAlarm(Date.now());
    if (armed !== next) {
      await this.ctx.storage.setAlarm(next);
    }
  }

  /**
   * Local diagnostics read synchronously. A clock that also reports on
   * other objects can await their records. RPC callers await either.
   */
  tasks(): ClockTaskState[] | Promise<ClockTaskState[]> {
    this.#forgetUnknown();
    return [...this.#states().values()];
  }

  /**
   * Deletes the record of every task this clock no longer runs (a release
   * removed it), once per activation: nothing reads it, and its tasks
   * would show it.
   */
  #forgetUnknown(): void {
    if (this.#forgot) {
      return;
    }
    this.#forgot = true;
    this.ctx.storage.sql.exec(
      "DELETE FROM clock_schedule WHERE name NOT IN (SELECT value FROM json_each(?))",
      JSON.stringify(this.clockTasks.map(({ name }) => name))
    );
  }

  /** Whether this activation deleted the records of unknown tasks. */
  #forgot = false;

  #states(): Map<string, ClockTaskState> {
    const rows = this.ctx.storage.sql
      .exec<Row>("SELECT * FROM clock_schedule")
      .toArray();
    return new Map(
      rows.map((row) => [
        row.name,
        {
          name: row.name,
          dueAt: row.due_at,
          runs: row.runs,
          outcome: row.outcome,
          failures: row.failures,
          runningSince: row.running_since,
        },
      ])
    );
  }

  /**
   * Claims, in one transaction, each task due at `now` that no live
   * activation runs: one the clock has no record of is due. A claimed
   * task is due next at its period's next slot, or once its lease is
   * over if that is sooner, until its run settles and says otherwise: so
   * the alarm armed meanwhile is for the next slot, and a run that dies
   * unsettled is taken over at its lease's end, not its period's, and
   * counted as failed.
   */
  #claim(now: number): { claimed: ClockTask<E>[]; state: Schedule } {
    this.#forgetUnknown();
    return this.ctx.storage.transactionSync(() => {
      const state: Schedule = this.#states();
      const claimed = this.clockTasks.filter((task) => {
        const known = state.get(task.name);
        const running = known?.runningSince ?? null;
        if (
          (known !== undefined && dueBy(task.period, known.dueAt, now) > now) ||
          (running !== null && now - running < clockLeaseMs)
        ) {
          return false;
        }
        const dueAt = claimedDueAt(task.period, now);
        this.ctx.storage.sql.exec(
          `INSERT INTO clock_schedule (name, due_at, running_since) VALUES (?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET due_at = excluded.due_at, running_since = excluded.running_since,
             failures = failures + (running_since IS NOT NULL)`,
          task.name,
          dueAt,
          now
        );
        state.set(task.name, { dueAt, runningSince: now });
        return true;
      });
      return { claimed, state };
    });
  }

  /**
   * Records how a run of `task` claimed at `started` ended, and when it is
   * due next, unless a later claim took it over: the next slot of its
   * period after `started`; when the run said, if that is sooner; if it said
   * nothing and `runSoon` was asked meanwhile, soon; or when it failed
   * (after 1 minute, then 2, 4, … as failures follow in a row, never later
   * than its period's next slot after the run ended: a failed run that went
   * on past its slot waits as one that didn't, never just a second).
   * Returns whether the earliest wake may have moved.
   */
  #settle(task: ClockTask<E>, started: number, ending: Ending): boolean {
    const now = Date.now();
    const slot = nextSlotAfter(task.period, started);
    const asked = this.#askedMeanwhile.has(task.name);
    const said = ending.failed ? undefined : ending.said;
    const soonest = now + clockSoonGapMs;
    const dueAt = Math.min(slot, said ?? (asked ? soonest : slot));
    const settled = this.ctx.storage.sql.exec(
      `UPDATE clock_schedule SET running_since = NULL, runs = runs + 1, outcome = ?,
         due_at = CASE WHEN ? THEN min(?, ? + ? * (1 << min(failures, 20))) ELSE ? END,
         failures = CASE WHEN ? THEN failures + 1 ELSE 0 END
       WHERE name = ? AND running_since = ?
       RETURNING name`,
      ending.failed ? "failed" : "ok",
      ending.failed ? 1 : 0,
      nextSlotAfter(task.period, Math.max(started, now)),
      now,
      minuteMs,
      dueAt,
      ending.failed ? 1 : 0,
      task.name,
      started
    );
    if (settled.toArray().length === 0) {
      // The run that took it over keeps what was asked meanwhile.
      return false;
    }
    this.#askedMeanwhile.delete(task.name);
    this.#notBefore.set(task.name, Math.max(soonest, said ?? 0));
    // An on-time task keeping its claimed deadline cannot change the
    // earliest alarm. A late one may have moved it to the end of its lease.
    return (
      ending.failed ||
      dueAt <= now ||
      dueAt !== claimedDueAt(task.period, started)
    );
  }

  /**
   * When the alarm should next run: a second after the earliest time a
   * task is due, and a second from now at the earliest. A task still
   * running past its due time is due once its run's lease is over: not
   * before then, or the alarm would come every second.
   */
  #nextAlarm(now: number, state: Schedule = this.#states()): number {
    const due = this.clockTasks.map((task) => {
      const known = state.get(task.name);
      if (known === undefined) {
        return now;
      }
      const running = known.runningSince;
      const dueAt = dueBy(task.period, known.dueAt, now);
      return running !== null && now - running < clockLeaseMs && dueAt <= now
        ? running + clockLeaseMs
        : dueAt;
    });
    return Math.max(now, Math.min(...due)) + clockSlotOffsetMs;
  }
}

/**
 * Arms a clock once per isolate, in the background: the repair path that
 * starts it on a deployment's first request, and again after anything
 * cleared its alarm. A failure goes to `failed` and is tried again by the
 * next request.
 */
export const clockStarter = <E>(
  clockOf: (env: E) => { ensure: () => Promise<void> },
  failed: (error: unknown) => void
) => {
  const isolate = { started: false };
  return (env: E, ctx: Pick<ExecutionContext, "waitUntil">): void => {
    if (isolate.started) {
      return;
    }
    isolate.started = true;
    const start = async (): Promise<void> => {
      try {
        await clockOf(env).ensure();
      } catch (error) {
        isolate.started = false;
        failed(error);
      }
    };
    ctx.waitUntil(start());
  };
};
