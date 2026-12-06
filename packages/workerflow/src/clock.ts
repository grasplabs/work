import { DurableObject } from "cloudflare:workers";

// A Worker's clock (spec 43.5): one Durable Object per client deployment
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
// resolved to an earlier time (a cleanup that left more, a schedule due
// before then), if it failed (again after 1, 2, 4, … minutes), or if code
// that makes work for it woke it (`wake`). The period is the task's safety
// net: nothing is ever longer than that from being looked at, so a wake
// that never came (a writer that died before it, a writer that forgot)
// delays work by at most the period, never loses it.
//
// A wake is sent before the write that makes the work, for a time by which
// that write has surely landed or failed (`clockWriteLandsMs`): the work
// lives in the Worker's own database, the wake here, and the two can't
// commit together, so the one that goes first is the wake. A writer that
// dies after it costs one run that finds nothing. A wake is kept until a
// run that starts at or after its time takes it, so neither a run that was
// already going when it came (and may have read its work before the write
// landed) nor one that an earlier time started settles it away: each of
// those leaves the task due at the wake's time again.
//
// A task that outlives its lease (`clockLeaseMs`) is taken for dead and
// may be started again while it still runs: every task must tolerate two
// runs of itself at once, as they had to when crons could overlap: each
// claims what it works on, or writes conditionally.
//
// Nothing arms the clock but its own alarm, `ensure` and `wake`: a
// deployment's first request or mail, its provisioning probe, and (for
// connect's) core's clock every minute call `ensure`, so the clock never
// depends on already running.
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
  hour: 60 * minuteMs,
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
 * How long after it is begun a write that a wake announces has surely
 * landed or failed: well past D1's own limit on a query (30 s) and a
 * batch's tries again. A wake is never for sooner than this, so a run it
 * starts finds the work written.
 */
export const clockWriteLandsMs = minuteMs;

/** What the clock records of a task. */
export interface ClockTaskState {
  name: string;
  /** When it is next due: once its run settles, a time ahead. */
  dueAt: number;
  runs: number;
  /** How its latest run ended; null while it hasn't. */
  outcome: "ok" | "failed" | null;
  /** Its failures in a row. */
  failures: number;
  /** When its running activation started it; null when none runs it. */
  runningSince: number | null;
  /** The earliest wake no run has taken yet; null when there is none. */
  wakeAt: number | null;
}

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
  wake_at: number | null;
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
    // The record of a clock that ran each task once per slot of its
    // period (`clock_tasks`, by the slot each last ran for) is dropped:
    // what a task owes lives in its own tables, never here, so a clock
    // with no record of a task runs it at its first alarm and goes on from
    // there. The drop is removed in the release that ends the clock's move
    // to due times (no task left polling each minute); a deployment that
    // skipped this one then keeps the old table, unread.
    ctx.storage.sql.exec("DROP TABLE IF EXISTS clock_tasks");
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS clock_schedule (
      name TEXT PRIMARY KEY,
      due_at INTEGER NOT NULL,
      runs INTEGER NOT NULL DEFAULT 0,
      outcome TEXT,
      failures INTEGER NOT NULL DEFAULT 0,
      running_since INTEGER,
      wake_at INTEGER
    )`);
    // A clock a release before wakes made has no `wake_at`: added, null,
    // which is no wake. A release before this one rolled back to reads and
    // writes the rest as it did, and leaves a wake unread until a run of
    // this one takes it.
    const columns = ctx.storage.sql
      .exec<{ name: string }>(
        "SELECT name FROM pragma_table_info('clock_schedule')"
      )
      .toArray()
      .map(({ name }) => name);
    if (!columns.includes("wake_at")) {
      ctx.storage.sql.exec(
        "ALTER TABLE clock_schedule ADD COLUMN wake_at INTEGER"
      );
    }
  }

  /**
   * Tells the clock that task `name` has work due at `at`, before the
   * write that makes it (see the header comment): the task runs at `at`,
   * or once a write begun now has surely landed (`clockWriteLandsMs`) if
   * that is later, unless it is due sooner anyway. A wake never moves a
   * task later, and the same wake twice is one. Throws for a task this
   * clock doesn't run, or a time that isn't one: a writer that names its
   * task wrong learns it from its first request, not from work that waits
   * for the task's period.
   */
  async wake(name: string, at: Date): Promise<void> {
    if (!this.clockTasks.some((task) => task.name === name)) {
      throw new Error(`No clock task ${name}`);
    }
    const now = Date.now();
    const wakeAt = Math.max(at.getTime(), now + clockWriteLandsMs);
    if (!Number.isFinite(wakeAt)) {
      throw new TypeError(`A wake of clock task ${name} needs a time`);
    }
    // A task with no record yet is due now, as one the clock never ran.
    this.ctx.storage.sql.exec(
      `INSERT INTO clock_schedule (name, due_at, wake_at) VALUES (?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET
         due_at = min(due_at, excluded.wake_at),
         wake_at = min(coalesce(wake_at, excluded.wake_at), excluded.wake_at)`,
      name,
      now,
      wakeAt
    );
    await this.#armEarliest();
  }

  /**
   * Arms the alarm for the earliest time a task is due, if nothing is
   * armed or it is armed for later: a new clock, one whose alarm
   * something cleared, or one a release gave a task it has never run
   * catches up with what's due straight away. It never moves the alarm
   * later, so asking often moves nothing.
   */
  async ensure(): Promise<void> {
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
   * Starts every task that is due and no live activation runs, each on
   * its own, then arms the alarm for the earliest task due next. The
   * watchdog is armed first: an activation that dies, evicted or crashed,
   * before it arms the next is followed by another once its lease is
   * over, and that one runs what's due then.
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    await this.ctx.storage.setAlarm(now + clockLeaseMs);
    try {
      startClaimed(
        this.env,
        this.#claim(now),
        now,
        async (task, ending) => {
          this.#settle(task, now, ending);
          await this.#armEarliest();
        },
        this.report,
        (promise) => {
          this.ctx.waitUntil(promise);
        }
      );
    } finally {
      // Armed for the next before any task ends: the claimed ones hold
      // their leases, so it doesn't run them again meanwhile.
      await this.#armEarliest();
    }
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

  /** What the clock records of each task, for diagnostics and tests. */
  tasks(): ClockTaskState[] {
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
          wakeAt: row.wake_at,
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
   * unsettled is taken over at its lease's end, not its period's. The
   * claim takes every wake whose time has come, as the run reads the work
   * they announced; a wake for later stays, and the task stays due by it.
   */
  #claim(now: number): ClockTask<E>[] {
    this.#forgetUnknown();
    return this.ctx.storage.transactionSync(() => {
      const state = this.#states();
      return this.clockTasks.filter((task) => {
        const known = state.get(task.name);
        const running = known?.runningSince ?? null;
        if (
          (known !== undefined && known.dueAt > now) ||
          (running !== null && now - running < clockLeaseMs)
        ) {
          return false;
        }
        this.ctx.storage.sql.exec(
          `INSERT INTO clock_schedule (name, due_at, running_since) VALUES (?, ?, ?)
           ON CONFLICT (name) DO UPDATE SET
             due_at = CASE WHEN wake_at > excluded.running_since
               THEN min(excluded.due_at, wake_at) ELSE excluded.due_at END,
             running_since = excluded.running_since,
             wake_at = CASE WHEN wake_at > excluded.running_since
               THEN wake_at END`,
          task.name,
          Math.min(nextSlotAfter(task.period, now), now + clockLeaseMs),
          now
        );
        return true;
      });
    });
  }

  /**
   * Records how a run of `task` claimed at `started` ended, and when it is
   * due next, unless a later claim took it over: the next slot of its
   * period after `started`; sooner when the run said so, or when it failed
   * (after 1 minute, then 2, 4, … as failures follow in a row); and never
   * later than a wake no run has taken, whatever the run said: one that
   * came while it ran announced work it may not have read.
   */
  #settle(task: ClockTask<E>, started: number, ending: Ending): void {
    const slot = nextSlotAfter(task.period, started);
    const said = ending.failed ? undefined : ending.said;
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      sql.exec(
        `UPDATE clock_schedule SET running_since = NULL, runs = runs + 1, outcome = ?,
           due_at = CASE WHEN ? THEN min(?, ? + ? * (1 << min(failures, 20))) ELSE ? END,
           failures = CASE WHEN ? THEN failures + 1 ELSE 0 END
         WHERE name = ? AND running_since = ?`,
        ending.failed ? "failed" : "ok",
        ending.failed ? 1 : 0,
        slot,
        Date.now(),
        minuteMs,
        said === undefined ? slot : Math.min(slot, said),
        ending.failed ? 1 : 0,
        task.name,
        started
      );
      sql.exec(
        "UPDATE clock_schedule SET due_at = wake_at WHERE name = ? AND wake_at < due_at",
        task.name
      );
    });
  }

  /**
   * When the alarm should next run: a second after the earliest time a
   * task is due, and a second from now at the earliest. A task still
   * running past its due time is due once its run's lease is over: not
   * before then, or the alarm would come every second.
   */
  #nextAlarm(now: number): number {
    const state = this.#states();
    const due = this.clockTasks.map((task) => {
      const known = state.get(task.name);
      if (known === undefined) {
        return now;
      }
      const running = known.runningSince;
      return running !== null &&
        now - running < clockLeaseMs &&
        known.dueAt <= now
        ? running + clockLeaseMs
        : known.dueAt;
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

/**
 * Runs every task of `period` once on `env` for time `at`, outside any
 * clock, and waits for them all: what a test runs to see a period's tasks
 * do their work on an env of its own. A task's failure goes to `report`,
 * as the clock's alarm reports it, and stops no other.
 */
export const runClockTasks = async <E>(
  env: E,
  tasks: readonly ClockTask<E>[],
  period: ClockPeriod,
  at: number,
  report: ClockReport
): Promise<void> => {
  await Promise.all(
    tasks
      .filter((task) => task.period === period)
      .map(async (task) => {
        try {
          await task.run(env, new Date(at));
        } catch (error) {
          report("clock.task_failed", task.name, error);
        }
      })
  );
};
