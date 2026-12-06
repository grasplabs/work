import { DurableObject } from "cloudflare:workers";

// A Worker's clock (spec 43.5): one Durable Object per client deployment
// that runs the Worker's maintenance, repair and admission tasks on its own
// alarm, so they run without a platform cron (Workers for Platforms user
// Workers can't have one). Each task has its own durable state: when it is
// next due, whether it is running and since when, and how it last ended.
// The one alarm is set for the earliest time any task is due, so the clock
// wakes when a task needs it, not on every minute. One that fails, hangs or
// is slow holds up no other, a duplicate or late alarm runs nothing twice,
// and a run whose activation dies part way, evicted or crashed, is taken
// over once its lease is over, which the alarm is armed for meanwhile.
//
// When a task is due: at the latest, in the next slot of its period after
// the run that last started it, whatever that run said; sooner if the run
// resolved to an earlier time (a cleanup that left more, a schedule due
// before then), if it failed (again after 1, 2, 4, … minutes), or if code
// that stored work for it woke it (`wake`). The period is the task's
// safety net: nothing is ever longer than that from being looked at.
//
// One rule for every task that is woken: the code that stores the work
// wakes the task once the write has committed, for the time the stored
// work is due, and each run of the task says when what is stored is next
// due (a time, or nothing, for its period's next slot). A wake that never
// came (the writer died between its write and its wake, or the clock
// couldn't be reached) delays the work by at most the period, never loses
// it. A wake is kept until a run that starts at or after its time takes
// it: a run that started earlier, which may have read before the write,
// leaves the task due at the wake's time again, whatever it said.
//
// The alarm is set in one place (`#arm`), after every change of a due
// time, for the earliest time a task is due, one arming at a time, each
// worked out from the records as they are when it runs: no arming acts on
// a time read before another one set its alarm.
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

/** What the clock reads of a task to claim it and arm its alarm. */
interface Recorded extends Record<string, SqlStorageValue> {
  due_at: number;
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

/**
 * When the alarm should next run, for tasks as recorded: a second after
 * the earliest time one is due; none with no task. A task whose run is
 * going is due no sooner than its run's lease is over, as no alarm before
 * then may start it again. A time of the records alone, never of when it
 * is worked out: however often the clock arms, it arms for the same time,
 * so asking and waking it can't move its alarm on. A time past is no
 * different: the runtime runs an alarm set for a time past at once.
 */
const earliestAlarm = (
  rows: readonly { due_at: number; running_since: number | null }[]
): number | undefined => {
  const times = rows.map(({ due_at: dueAt, running_since: running }) =>
    running === null ? dueAt : Math.max(dueAt, running + clockLeaseMs)
  );
  return times.length === 0
    ? undefined
    : Math.min(...times) + clockSlotOffsetMs;
};

/**
 * `promise` once it settled, either way: what the next arming waits for,
 * whose own caller hears how it ended.
 */
const settledOf = async (promise: Promise<void>): Promise<void> => {
  try {
    await promise;
  } catch {
    // Its own caller is told.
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
    const { sql } = ctx.storage;
    // The record of a clock that ran each task once per slot of its
    // period (`clock_tasks`, by the slot each last ran for) is dropped:
    // what a task owes lives in its own tables, never here, so a clock
    // with no record of a task runs it at its first alarm and goes on from
    // there. The drop is removed in the release that ends the clock's move
    // to due times (no task left polling each minute); a deployment that
    // skipped this one then keeps the old table, unread.
    sql.exec("DROP TABLE IF EXISTS clock_tasks");
    sql.exec(`CREATE TABLE IF NOT EXISTS clock_schedule (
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
    // writes the rest as it did, and leaves a wake unread.
    const columns = sql
      .exec<{ name: string }>(
        "SELECT name FROM pragma_table_info('clock_schedule')"
      )
      .toArray()
      .map(({ name }) => name);
    if (!columns.includes("wake_at")) {
      sql.exec("ALTER TABLE clock_schedule ADD COLUMN wake_at INTEGER");
    }
  }

  /**
   * Each task's record as this activation knows it, by name: read from
   * storage as the activation starts and at each alarm's claim, and kept
   * in step by every write to the record, all of which are this object's
   * own (`#reconcile`, `#claim`, `#settle`, `wake`). What the alarm is
   * armed from. Undefined until first read.
   */
  #records: Map<string, Recorded> | undefined;

  /** The arming in progress or last done (`#arm`); every arming waits for it. */
  #arming: Promise<void> = Promise.resolve();

  /**
   * Arms the alarm for the earliest time a task is due (`earliestAlarm`),
   * from the records as they are when it runs: the one place the alarm is
   * set, after every change of a due time, and only when that time isn't
   * the one armed already. One arming runs at a time, each after the one
   * asked for before it has set its alarm or found it set, so runs that
   * settle together set the alarm once for the time they leave, not once
   * each: every one of them read before any set would find it unset or
   * stale. The time is the records' alone, so the order changes nothing
   * else.
   */
  async #arm(): Promise<void> {
    const before = this.#arming;
    const arming = (async () => {
      await before;
      const armed = await this.ctx.storage.getAlarm();
      const next = earliestAlarm([...this.#known().values()]);
      if (next !== undefined && next !== armed) {
        await this.ctx.storage.setAlarm(next);
      }
    })();
    this.#arming = settledOf(arming);
    await arming;
  }

  /** The records, read from storage if this activation hasn't yet. */
  #known(): Map<string, Recorded> {
    this.#records ??= this.#read();
    return this.#records;
  }

  /** Every task's record from storage, by its name: the one read of all of them. */
  #read(): Map<string, Recorded> {
    return new Map(
      this.ctx.storage.sql
        .exec<Recorded & { name: string }>(
          "SELECT name, due_at, running_since, wake_at FROM clock_schedule"
        )
        .toArray()
        .map(({ name, ...row }) => [name, row])
    );
  }

  /** Whether this activation squared the record with its tasks (`#reconcile`). */
  #reconciled = false;

  /**
   * Squares the record with this release's tasks, once per activation (a
   * release always starts a new one), at `now`: a task it has no record
   * of is due now, as one never run; the record of a task it no longer
   * runs is deleted; and a task due later than its period's next slot is
   * due then, so a period a release shortened, or a rollback to a release
   * with shorter periods, holds at once, never after a longer wait an
   * earlier release left. It writes only what differs, and the records
   * and the flag change only once storage committed; whoever calls it
   * arms next, from the records it leaves.
   */
  #reconcile(now: number): void {
    if (this.#reconciled) {
      return;
    }
    const { sql } = this.ctx.storage;
    const records = new Map(this.#known());
    const names = new Set(this.clockTasks.map(({ name }) => name));
    this.ctx.storage.transactionSync(() => {
      for (const name of records.keys()) {
        if (!names.has(name)) {
          sql.exec("DELETE FROM clock_schedule WHERE name = ?", name);
          records.delete(name);
        }
      }
      for (const task of this.clockTasks) {
        const row = records.get(task.name);
        const latest = nextSlotAfter(task.period, now);
        if (row === undefined) {
          sql.exec(
            "INSERT INTO clock_schedule (name, due_at) VALUES (?, ?)",
            task.name,
            now
          );
          records.set(task.name, {
            due_at: now,
            running_since: null,
            wake_at: null,
          });
        } else if (row.due_at > latest) {
          sql.exec(
            "UPDATE clock_schedule SET due_at = ? WHERE name = ?",
            latest,
            task.name
          );
          records.set(task.name, { ...row, due_at: latest });
        }
      }
    });
    // Only once storage holds it: one that failed part way changed
    // nothing, and is tried again by the next call.
    this.#records = records;
    this.#reconciled = true;
  }

  /**
   * Tells the clock that task `name` has work due at `at`, which is
   * already stored (see the header comment): the task runs at `at`, or
   * at once for a time past, unless it is due sooner anyway. A wake never
   * moves a task later, and the same wake twice is one. Throws for a task
   * this clock doesn't run, or a time that isn't one.
   */
  async wake(name: string, at: Date): Promise<void> {
    if (!this.clockTasks.some((task) => task.name === name)) {
      throw new Error(`No clock task ${name}`);
    }
    const wakeAt = at.getTime();
    if (!Number.isFinite(wakeAt)) {
      throw new TypeError(`A wake of clock task ${name} needs a time`);
    }
    this.#reconcile(Date.now());
    const records = this.#known();
    const row = records.get(name);
    if (row !== undefined) {
      this.ctx.storage.sql.exec(
        `UPDATE clock_schedule SET due_at = min(due_at, ?1),
           wake_at = min(coalesce(wake_at, ?1), ?1)
         WHERE name = ?2`,
        wakeAt,
        name
      );
      records.set(name, {
        ...row,
        due_at: Math.min(row.due_at, wakeAt),
        wake_at: row.wake_at === null ? wakeAt : Math.min(row.wake_at, wakeAt),
      });
    }
    await this.#arm();
  }

  /**
   * Arms the alarm for the earliest time a task is due, from the record
   * read anew: a new clock, one whose alarm something cleared, or one a
   * release gave a task it has never run catches up with what's due
   * straight away.
   */
  async ensure(): Promise<void> {
    this.#records = this.#read();
    this.#reconcile(Date.now());
    await this.#arm();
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
   * its own, then arms the alarm for the earliest task due next: for a
   * claimed task, its lease's end at the latest, which is the watchdog.
   * An activation that dies after its claim and before that arming ends
   * its alarm unfinished, and the runtime runs the alarm again: its tasks
   * are then claimed and leased, and the arming is done.
   */
  override async alarm(): Promise<void> {
    const now = Date.now();
    const claimed = this.#claim(now);
    startClaimed(
      this.env,
      claimed,
      now,
      async (task, ending) => {
        this.#settle(task, now, ending);
        await this.#arm();
      },
      this.report,
      (promise) => {
        this.ctx.waitUntil(promise);
      }
    );
    await this.#arm();
  }

  /** What the clock records of each task, for diagnostics and tests. */
  tasks(): ClockTaskState[] {
    this.#reconcile(Date.now());
    return this.ctx.storage.sql
      .exec<Row>("SELECT * FROM clock_schedule")
      .toArray()
      .map((row) => ({
        name: row.name,
        dueAt: row.due_at,
        runs: row.runs,
        outcome: row.outcome,
        failures: row.failures,
        runningSince: row.running_since,
        wakeAt: row.wake_at,
      }));
  }

  /**
   * Claims, in one transaction, each task due at `now` that no live
   * activation runs, from the record read anew. A claimed task is due
   * next at its period's next slot, or once its lease is over if that is
   * sooner, until its run settles and says otherwise: so the alarm armed
   * meanwhile is for the next slot, and a run that dies unsettled is
   * taken over at its lease's end, not its period's. The claim takes
   * every wake whose time has come, as the run reads the work they
   * announced; a wake for later stays, and the task stays due by it.
   */
  #claim(now: number): ClockTask<E>[] {
    this.#records = this.#read();
    this.#reconcile(now);
    const records = new Map(this.#known());
    const { sql } = this.ctx.storage;
    const claimed = this.ctx.storage.transactionSync(() =>
      this.clockTasks.filter((task) => {
        const row = records.get(task.name);
        if (
          row === undefined ||
          row.due_at > now ||
          (row.running_since !== null && now - row.running_since < clockLeaseMs)
        ) {
          return false;
        }
        const held = Math.min(
          nextSlotAfter(task.period, now),
          now + clockLeaseMs
        );
        const wakeAt =
          row.wake_at !== null && row.wake_at > now ? row.wake_at : null;
        const dueAt = wakeAt === null ? held : Math.min(held, wakeAt);
        sql.exec(
          "UPDATE clock_schedule SET due_at = ?, running_since = ?, wake_at = ? WHERE name = ?",
          dueAt,
          now,
          wakeAt,
          task.name
        );
        records.set(task.name, {
          due_at: dueAt,
          running_since: now,
          wake_at: wakeAt,
        });
        return true;
      })
    );
    // Only once storage holds the claims: one that failed part way
    // changed nothing.
    this.#records = records;
    return claimed;
  }

  /**
   * Records how a run of `task` claimed at `started` ended, and when it is
   * due next, unless a later claim took it over: the next slot of its
   * period after `started`; sooner when the run said so, or when it failed
   * (after 1 minute, then 2, 4, … as failures follow in a row); and never
   * later than a wake no run has taken, whatever the run said: one that
   * came while it ran announced work it may have read too soon.
   */
  #settle(task: ClockTask<E>, started: number, ending: Ending): void {
    const slot = nextSlotAfter(task.period, started);
    const said = ending.failed ? undefined : ending.said;
    const [settled] = this.ctx.storage.sql
      .exec<{ due_at: number; wake_at: number | null }>(
        `UPDATE clock_schedule SET running_since = NULL, runs = runs + 1,
           outcome = ?1,
           failures = CASE WHEN ?2 THEN failures + 1 ELSE 0 END,
           due_at = min(
             coalesce(wake_at, ?3),
             CASE WHEN ?2 THEN min(?4, ?5 + ?6 * (1 << min(failures, 20))) ELSE ?3 END
           )
         WHERE name = ?7 AND running_since = ?8
         RETURNING due_at, wake_at`,
        ending.failed ? "failed" : "ok",
        ending.failed ? 1 : 0,
        said === undefined ? slot : Math.min(slot, said),
        slot,
        Date.now(),
        minuteMs,
        task.name,
        started
      )
      .toArray();
    if (settled !== undefined) {
      this.#known().set(task.name, {
        due_at: settled.due_at,
        running_since: null,
        wake_at: settled.wake_at,
      });
    }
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
