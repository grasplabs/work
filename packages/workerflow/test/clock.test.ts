import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { clockLeaseMs, clockPeriods } from "../src/clock.ts";
import type { ClockTaskState } from "../src/clock.ts";
import { dailyPeriods, dailyReports, dailyRuns } from "./daily-clock.ts";

// The clock's engine (src/clock.ts) on a clock with daily tasks only, as
// a Worker's is once no task of it polls each minute: nothing else then
// brings its alarm round, so the one alarm must be at the earliest time
// a task is due after every change of one. Each test has a clock of its
// own and sets the time.
//
// How it can fail, and the case below that shows it doesn't:
// - A run settles and the alarm stays where the claim left it: at the
//   run's lease, ten minutes on, not when the task is next due.
// - A run that asks to run again soon, or failed, waits for that lease.
// - An alarm delivered a little early finds nothing due and runs nothing.
// - A run that resolves to a time that isn't one breaks the clock's record
//   and keeps the task claimed.
// - A task a release added waits for the alarm armed before it, a day.
// - A task a release removed stays in the record.
//
// - A release shortens a task's period, and the task still waits the
//   longer one an earlier release left.
// - Arming again while a task is due, before its alarm came, moves the
//   alarm later each time, so calls that come often enough keep it from
//   ever coming.
// - A squaring with a new release that fails part way leaves the clock
//   believing what storage rolled back, and is never tried again.
// - Runs that settle while their alarm runs set the alarm once each.
//
// And for a wake (`wake`), sent once the write of a task's work committed:
// - It waits for the task's period instead, or moves the task later.
// - A second wake for later, of work stored meanwhile, is lost behind an
//   earlier one: the run the earlier one starts never sees it as due.
// - It comes while the task runs, after the run read its work, and the
//   run's "nothing left" settles it away: the work waits a day.
// - An earlier alarm runs the task meanwhile and takes a wake still ahead.
// - The object restarts, or the run it woke dies with it: the wake is gone.
// - A clock a release before wakes left can't take one, or loses its schedule.

const minuteMs = clockPeriods.minute;
const dayMs = clockPeriods.day;

let clocks = 0;
/** A clock of the test's own, by its name. */
const freshClock = () => {
  clocks += 1;
  return env.DAILY_CLOCK.getByName(`clock-${String(clocks)}`);
};
/** The test's latest clock again, as a new request gets it. */
const sameClock = () => env.DAILY_CLOCK.getByName(`clock-${String(clocks)}`);
type Clock = ReturnType<typeof freshClock>;

/** Sets the time to `ms`: every later alarm sees that time. */
const at = (ms: number): void => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
};

/** When `clock`'s alarm is armed for; null when it isn't. */
const alarmAt = async (clock: Clock): Promise<number | null> =>
  await runInDurableObject(
    clock,
    async (_, state) => await state.storage.getAlarm()
  );

/** What `clock` records of task `name`: its runs, how the last ended, when it is due, and whether it runs now. */
const stateOf = async (
  clock: Clock,
  name: string
): Promise<Omit<ClockTaskState, "name"> | null> => {
  const tasks: ClockTaskState[] = await clock.tasks();
  const task = tasks.find((each) => each.name === name);
  return task === undefined
    ? null
    : {
        runs: task.runs,
        outcome: task.outcome,
        failures: task.failures,
        dueAt: task.dueAt,
        runningSince: task.runningSince,
        wakeAt: task.wakeAt,
      };
};

/** How many times `clock` ran each task, by name. */
const runsOf = async (clock: Clock): Promise<Record<string, number>> => {
  const tasks: ClockTaskState[] = await clock.tasks();
  return Object.fromEntries(tasks.map(({ name, runs }) => [name, runs]));
};

/**
 * Runs `clock`'s alarm, then waits until none of its tasks runs but
 * `running`, and its alarm is armed for no earlier than `now`: what a run
 * settling arms comes after the run.
 */
const alarm = async (
  clock: Clock,
  running: readonly string[] = []
): Promise<void> => {
  await runDurableObjectAlarm(clock);
  await vi.waitFor(
    async () => {
      const tasks: ClockTaskState[] = await clock.tasks();
      expect(
        tasks
          .filter(
            ({ name, runningSince }) =>
              runningSince !== null && !running.includes(name)
          )
          .map(({ name }) => name)
      ).toStrictEqual([]);
    },
    { timeout: 10_000, interval: 20 }
  );
};

/** A time a few hours into a day, never at a slot's start. */
const morning = (): number =>
  (Math.floor(Date.now() / dayMs) + 2) * dayMs + 5 * 60 * minuteMs + 7000;

/** The next midnight UTC after `from`. */
const midnightAfter = (from: number): number =>
  (Math.floor(from / dayMs) + 1) * dayMs;

describe("a clock with daily tasks only", () => {
  afterEach(() => {
    dailyRuns.clear();
    dailyPeriods.clear();
    dailyReports.length = 0;
    vi.useRealTimers();
  });

  it("arms its alarm for the next day once its runs settle, not for their lease", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    // Due now: a new clock runs what it has never run at once.
    await expect(alarmAt(clock)).resolves.toBe(now + 1000);

    await alarm(clock);

    await expect(alarmAt(clock)).resolves.toBe(midnightAfter(now) + 1000);
  });

  it("runs a task again when its run said, a few seconds on, and the other at its day", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    dailyRuns.set("first", () => new Date(now + 10_000));
    await clock.ensure();
    await alarm(clock);
    const soon = await alarmAt(clock);

    at(now + 11_000);
    await alarm(clock);

    expect({
      soon,
      runs: await runsOf(clock),
      next: await alarmAt(clock),
    }).toStrictEqual({
      soon: now + 11_000,
      runs: { first: 2, second: 1 },
      next: midnightAfter(now) + 1000,
    });
  });

  it("tries a failed run again a minute on, then two minutes after that, and goes back to its day once it works", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    dailyRuns.set("first", () => {
      throw new Error("down");
    });
    await clock.ensure();
    await alarm(clock);
    const once = await alarmAt(clock);

    at(now + minuteMs + 1000);
    dailyRuns.set("first", () => {
      throw new Error("still down");
    });
    await alarm(clock);
    const twice = await alarmAt(clock);

    at(now + 3 * minuteMs + 2000);
    await alarm(clock);

    expect({
      reported: dailyReports,
      once,
      twice,
      recovered: await stateOf(clock, "first"),
      next: await alarmAt(clock),
    }).toStrictEqual({
      reported: ["clock.task_failed: first", "clock.task_failed: first"],
      once: now + minuteMs + 1000,
      twice: now + 3 * minuteMs + 2000,
      recovered: {
        runs: 3,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
        wakeAt: null,
      },
      next: midnightAfter(now) + 1000,
    });
  });

  it("waits twice as long after each failure in a row, never past its period's next slot", async () => {
    const clock = freshClock();
    const start = morning();
    let now = start;
    at(now);
    await clock.ensure();
    const waits: number[] = [];
    for (let failures = 1; failures <= 11; failures += 1) {
      dailyRuns.set("first", () => {
        throw new Error("down");
      });
      // oxlint-disable-next-line no-await-in-loop -- one failure after another
      await alarm(clock);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const first = await stateOf(clock, "first");
      const due = first?.dueAt ?? 0;
      waits.push((due - now) / minuteMs);
      now = due;
      at(now);
    }

    // 1, 2, 4, … minutes; the eleventh would pass midnight, so midnight,
    // the period's next slot.
    expect({ doubling: waits.slice(0, 10), last: now }).toStrictEqual({
      doubling: [1, 2, 4, 8, 16, 32, 64, 128, 256, 512],
      last: midnightAfter(start),
    });
  });

  it("waits for a run that goes on until its lease is over, and moves its alarm to the next day once it settles", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    const gate = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => await gate.promise);
    await clock.ensure();
    await alarm(clock, ["first"]);
    const whileRunning = await alarmAt(clock);

    gate.resolve(true);
    await vi.waitFor(async () => {
      await expect(alarmAt(clock)).resolves.toBe(midnightAfter(now) + 1000);
    });

    expect(whileRunning).toBe(now + clockLeaseMs + 1000);
  });

  it("runs what is due when its alarm comes a little early", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    const armed = (await alarmAt(clock)) ?? 0;

    // Delivered 999 ms before it was armed for.
    at(armed - 999);
    await alarm(clock);

    await expect(runsOf(clock)).resolves.toStrictEqual({
      first: 2,
      second: 2,
    });
  });

  it("takes a run that resolved to a time that isn't one for a run that said nothing", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    dailyRuns.set("first", () => new Date(Number.NaN));
    await clock.ensure();
    await alarm(clock);

    await expect(stateOf(clock, "first")).resolves.toStrictEqual({
      runs: 1,
      outcome: "ok",
      failures: 0,
      dueAt: midnightAfter(now),
      runningSince: null,
      wakeAt: null,
    });
  });

  it("runs a task a release added at its next activation, not when its alarm for tomorrow comes", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    // The release before had no `second`: the clock has no record of it,
    // and its alarm is armed for tomorrow, for `first`.
    await runInDurableObject(clock, (_, state) => {
      state.storage.sql.exec(
        "DELETE FROM clock_schedule WHERE name = 'second'"
      );
    });
    await runInDurableObject(clock, (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");
    const later = now + 30 * minuteMs;
    at(later);

    // The new release's first request, or its probe, ensures the clock:
    // the alarm comes now, and the new task runs.
    await sameClock().ensure();
    const armed = await alarmAt(sameClock());
    await alarm(sameClock());
    // Asked again, it moves nothing: tomorrow, as before.
    await sameClock().ensure();

    expect({
      armed,
      runs: await runsOf(sameClock()),
      next: await alarmAt(sameClock()),
    }).toStrictEqual({
      armed: later + 1000,
      runs: { first: 1, second: 1 },
      next: midnightAfter(now) + 1000,
    });
  });

  it("takes a period a release shortened at once, not after the longer wait an earlier release left", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    // The next release runs `first` each minute; it starts the clock anew.
    dailyPeriods.set("first", "minute");
    await runInDurableObject(clock, (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");

    const later = now + 10_000;
    at(later);
    await sameClock().ensure();
    const first = await stateOf(sameClock(), "first");

    expect({
      first: first?.dueAt,
      armed: await alarmAt(sameClock()),
    }).toStrictEqual({
      first: Math.floor(later / minuteMs) * minuteMs + minuteMs,
      armed: Math.floor(later / minuteMs) * minuteMs + minuteMs + 1000,
    });
  });

  it("keeps the next minute's alarm when a run of another task settles at once, saying a later time", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    dailyPeriods.set("first", "minute");
    // Both claimed by one alarm; `second` settles straight away, due in
    // five minutes, while the alarm itself still arms for `first`.
    dailyRuns.set("second", () => new Date(now + 5 * minuteMs));
    await clock.ensure();
    await alarm(clock);

    await expect(alarmAt(clock)).resolves.toBe(
      Math.floor(now / minuteMs) * minuteMs + minuteMs + 1000
    );
  });

  it("keeps the sooner of two times runs settling in one turn said", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    dailyRuns.set("first", () => new Date(now + 10_000));
    dailyRuns.set("second", () => new Date(now + 5 * minuteMs));
    await clock.ensure();
    await alarm(clock);

    await expect(alarmAt(clock)).resolves.toBe(now + 11_000);
  });

  it("keeps a due task's alarm where it is however often the clock is asked or woken, and runs the task at it", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    // `second`'s run goes on; `first` is woken for a minute on.
    const gate = Promise.withResolvers<boolean>();
    dailyRuns.set("second", async () => {
      await gate.promise;
    });
    await clock.ensure();
    await alarm(clock, ["second"]);
    at(now);
    await clock.wake("first", new Date(now + minuteMs));
    const armed = await alarmAt(clock);

    // Inside the second before the alarm, `second` settles; then, there
    // and past it, the clock is woken for later work and asked again.
    at(now + minuteMs + 500);
    gate.resolve(true);
    await vi.waitFor(async () => {
      await expect(stateOf(clock, "second")).resolves.toMatchObject({
        runningSince: null,
      });
    });
    const seen: (number | null)[] = [await alarmAt(clock)];
    for (const later of [500, 700, 900, 5000, 60_000]) {
      at(now + minuteMs + later);
      // oxlint-disable-next-line no-await-in-loop -- one call after another
      await clock.wake("second", new Date(now + 3 * 60 * minuteMs));
      // oxlint-disable-next-line no-await-in-loop -- as above
      await clock.ensure();
      // oxlint-disable-next-line no-await-in-loop -- as above
      seen.push(await alarmAt(clock));
    }
    await alarm(clock);
    const runs = await runsOf(clock);

    expect({ armed, seen, first: runs.first }).toStrictEqual({
      armed: now + minuteMs + 1000,
      seen: Array.from({ length: 6 }, () => now + minuteMs + 1000),
      first: 2,
    });
  });

  it("sets the alarm once for runs that settle while their alarm runs, not once each", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    // Every alarm the clock sets from here on, counted. While an alarm
    // runs, the runtime reads none armed until one is set: every arming
    // that read before another set would set its own.
    const set: number[] = [];
    await runInDurableObject(clock, (_, state) => {
      const { storage } = state;
      const setAlarm = storage.setAlarm.bind(storage);
      storage.setAlarm = async (time, options) => {
        set.push(Number(time));
        await setAlarm(time, options);
      };
    });

    // Both runs end at once, each due tomorrow, while the alarm runs.
    await alarm(clock);

    expect({ set, armed: await alarmAt(clock) }).toStrictEqual({
      set: [midnightAfter(now) + 1000],
      armed: midnightAfter(now) + 1000,
    });
  });

  it("squares with a new release again after a squaring that failed part way", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    // A release that added `second`, and storage that refuses its record
    // at first.
    await runInDurableObject(clock, (_, state) => {
      state.storage.sql.exec(
        "DELETE FROM clock_schedule WHERE name = 'second'"
      );
      state.storage.sql.exec(
        "CREATE TRIGGER refused BEFORE INSERT ON clock_schedule BEGIN SELECT RAISE(ABORT, 'refused'); END"
      );
    });
    await runInDurableObject(clock, (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");
    let refused = "woken";
    try {
      await sameClock().wake("first", new Date(now + 3 * 60 * minuteMs));
    } catch (error) {
      refused = String(error);
    }
    await runInDurableObject(sameClock(), (_, state) => {
      state.storage.sql.exec("DROP TRIGGER refused");
    });

    // Asked again, in the same activation, it adds the task, due now.
    const later = now + minuteMs;
    at(later);
    await sameClock().ensure();

    expect({
      refused: refused.includes("refused"),
      second: await stateOf(sameClock(), "second"),
      armed: await alarmAt(sameClock()),
    }).toMatchObject({
      refused: true,
      second: { runs: 0, dueAt: later },
      armed: later + 1000,
    });
  });

  it("forgets a task a release removed", async () => {
    const clock = freshClock();
    at(morning());
    await clock.ensure();
    await alarm(clock);
    // A task an earlier release ran, as it left it; the next activation
    // runs this release's code.
    await runInDurableObject(clock, (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO clock_schedule (name, due_at) VALUES ('removed', 0)"
      );
      state.abort("deploy");
    }).catch(() => "restarted");

    await expect(runsOf(sameClock())).resolves.toStrictEqual({
      first: 1,
      second: 1,
    });
  });
});

describe("a wake of a clock's task", () => {
  afterEach(() => {
    dailyRuns.clear();
    dailyPeriods.clear();
    dailyReports.length = 0;
    vi.useRealTimers();
  });

  it("runs the task at the wake's time instead of its next day, and the same wake twice is one", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);

    const woken = new Date(now + 5 * minuteMs);
    await clock.wake("first", woken);
    await clock.wake("first", woken);
    const armed = await alarmAt(clock);
    at(now + 5 * minuteMs + 1000);
    await alarm(clock);

    expect({
      armed,
      runs: await runsOf(clock),
      first: await stateOf(clock, "first"),
      next: await alarmAt(clock),
    }).toStrictEqual({
      armed: now + 5 * minuteMs + 1000,
      runs: { first: 2, second: 1 },
      first: {
        runs: 2,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
        wakeAt: null,
      },
      next: midnightAfter(now) + 1000,
    });
  });

  it("runs the task at once for work due already, and never moves a task later", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    at(now);

    // Work stored a moment ago, due at once: the alarm is for a time
    // past, which the runtime runs at once.
    await clock.wake("first", new Date(now - 1000));
    // Work due in two days: the task is due sooner already.
    await clock.wake("first", new Date(now + 2 * dayMs));

    expect({
      first: await stateOf(clock, "first"),
      armed: await alarmAt(clock),
    }).toMatchObject({
      first: { dueAt: now - 1000, wakeAt: now - 1000 },
      armed: now,
    });
  });

  it("starts the work a second wake stored behind an earlier one, when the run the earlier one starts says it is due", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    // The task's stored work: each run does what is due by its time and
    // says when the rest is due.
    const stored: number[] = [];
    const done: number[] = [];
    const worked = () => {
      dailyRuns.set("first", () => {
        const runAt = Date.now();
        done.push(...stored.filter((due) => due <= runAt));
        const left = stored.filter((due) => due > runAt);
        stored.length = 0;
        stored.push(...left);
        return left.length === 0 ? undefined : new Date(Math.min(...left));
      });
    };
    // Work A, due in a minute, then woken for.
    stored.push(now + minuteMs);
    await clock.wake("first", new Date(now + minuteMs));
    // A moment before A's time, work B, due in five minutes, committed and
    // woken for: the earlier wake stands.
    at(now + minuteMs - 100);
    stored.push(now + 5 * minuteMs);
    await clock.wake("first", new Date(now + 5 * minuteMs));

    at(now + minuteMs + 1000);
    worked();
    await alarm(clock);
    const afterA = await stateOf(clock, "first");
    at(now + 5 * minuteMs + 1000);
    worked();
    await alarm(clock);

    expect({
      dueAfterA: afterA?.dueAt,
      done,
      after: await stateOf(clock, "first"),
    }).toStrictEqual({
      dueAfterA: now + 5 * minuteMs,
      done: [now + minuteMs, now + 5 * minuteMs],
      after: {
        runs: 3,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
        wakeAt: null,
      },
    });
  });

  it("runs the task again at a wake that came while it ran, though the run said nothing was left", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    // The run read its work, found none, and is held there: the write the
    // wake is for committed after that read.
    const gate = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => {
      await gate.promise;
    });
    await clock.ensure();
    await alarm(clock, ["first"]);
    at(now + 1000);

    await clock.wake("first", new Date(now + 1000));
    gate.resolve(true);
    await vi.waitFor(async () => {
      await expect(stateOf(clock, "first")).resolves.toMatchObject({
        runningSince: null,
      });
    });
    const settled = await stateOf(clock, "first");
    at(now + 2000);
    await alarm(clock);

    expect({
      settled: settled?.dueAt,
      runs: await runsOf(clock),
      after: await stateOf(clock, "first"),
    }).toStrictEqual({
      settled: now + 1000,
      runs: { first: 2, second: 1 },
      after: {
        runs: 2,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
        wakeAt: null,
      },
    });
  });

  it("is kept when an earlier alarm runs the task meanwhile, and runs it at its time", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    dailyRuns.set("first", () => {
      throw new Error("down");
    });
    await clock.ensure();
    await alarm(clock);
    // Due again in a minute, to try the failed run again; woken for later.
    await clock.wake("first", new Date(now + 10 * minuteMs));

    at(now + minuteMs + 1000);
    await alarm(clock);
    const retried = await stateOf(clock, "first");
    at(now + 10 * minuteMs + 1000);
    await alarm(clock);

    expect({
      retried: { runs: retried?.runs, dueAt: retried?.dueAt },
      after: await stateOf(clock, "first"),
    }).toStrictEqual({
      retried: { runs: 2, dueAt: now + 10 * minuteMs },
      after: {
        runs: 3,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
        wakeAt: null,
      },
    });
  });

  it("outlives a restart of the clock, and the run it came during dying with it", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    // The run never ends: the object dies under it.
    const gate = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => {
      await gate.promise;
    });
    await clock.ensure();
    await alarm(clock, ["first"]);
    at(now);
    await clock.wake("first", new Date(now + minuteMs));
    await runInDurableObject(clock, (_, state) => {
      state.abort("evicted");
    }).catch(() => "evicted");
    const restarted = await alarmAt(sameClock());

    // The alarm comes when the dead run's lease is over, as nothing may
    // start the task again before then: the wake's time passing meanwhile
    // runs nothing. Then it runs, and the wake is taken.
    at(now + minuteMs + 1000);
    await alarm(sameClock(), ["first"]);
    const leased = await stateOf(sameClock(), "first");
    at(now + clockLeaseMs);
    await alarm(sameClock());

    expect({
      restarted,
      leased: { runs: leased?.runs, wakeAt: leased?.wakeAt },
      after: await stateOf(sameClock(), "first"),
    }).toStrictEqual({
      restarted: now + clockLeaseMs + 1000,
      leased: { runs: 0, wakeAt: now + minuteMs },
      after: {
        runs: 1,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
        wakeAt: null,
      },
    });
    gate.resolve(true);
  });

  it("is taken by a clock a release before wakes left, which keeps its schedule", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    // The clock as that release left it: its schedule, with no wakes.
    await runInDurableObject(clock, (_, state) => {
      state.storage.sql.exec(
        "CREATE TABLE before_wakes AS SELECT name, due_at, runs, outcome, failures, running_since FROM clock_schedule"
      );
      state.storage.sql.exec("DROP TABLE clock_schedule");
      state.storage.sql.exec(
        "ALTER TABLE before_wakes RENAME TO clock_schedule"
      );
      state.abort("deploy");
    }).catch(() => "restarted");

    await sameClock().wake("first", new Date(now + 5 * minuteMs));

    expect({
      first: await stateOf(sameClock(), "first"),
      second: await stateOf(sameClock(), "second"),
    }).toStrictEqual({
      first: {
        runs: 1,
        outcome: "ok",
        failures: 0,
        dueAt: now + 5 * minuteMs,
        runningSince: null,
        wakeAt: now + 5 * minuteMs,
      },
      second: {
        runs: 1,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
        wakeAt: null,
      },
    });
  });

  it("arms for what a new release made due when a wake is the restarted clock's first call", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    await clock.ensure();
    await alarm(clock);
    // The next release runs `second` each minute; nothing has asked the
    // restarted clock anything before the wake.
    dailyPeriods.set("second", "minute");
    await runInDurableObject(clock, (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");

    await sameClock().wake("first", new Date(now + 3 * 60 * minuteMs));

    await expect(alarmAt(sameClock())).resolves.toBe(
      Math.floor(now / minuteMs) * minuteMs + minuteMs + 1000
    );
  });

  it("is refused for a task the clock doesn't run", async () => {
    const clock = freshClock();
    at(morning());
    // Awaited in a promise of its own: the stub's promise would answer
    // the matcher's every look at it with a call of its own, each refused.
    const woken = async (): Promise<void> => {
      await clock.wake("unknown", new Date());
    };

    await expect(woken()).rejects.toThrow("No clock task unknown");
  });
});
