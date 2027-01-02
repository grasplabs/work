import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  clockLeaseMs,
  clockPeriods,
  clockSoonGapMs,
  failingTasks,
} from "../src/clock.ts";
import type { ClockTaskState } from "../src/clock.ts";
import {
  dailyEnsureCalls,
  dailyPeriods,
  dailyReports,
  dailyRuns,
} from "./daily-clock.ts";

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
// - A run that dies with its object keeps its task claimed for ever, or
//   an alarm before its lease is over runs it again.
// - A run that outlived its lease settles over the run that took over,
//   ending that run's claim and recording an outcome that isn't its.
// - Work noted for a task (`runSoon`) waits for its slot; a burst of it runs
//   the task once for each, over and over, or beside itself; what is noted
//   as it runs is forgotten; or asking cuts short a failed task's wait, or
//   the time a run said, also one past its slot.
// - A release that shortens a task's period leaves it waiting the longer
//   one: a day's task made a minute's waits up to a day.
// - A task that fails after running past its period is tried again a
//   second later, and again, instead of after its wait.
// - A task whose every run dies with its object never shows as failing.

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

/** A task's record: its failures in a row, and when it is due. */
const taskOf = (
  name: string,
  failures: number,
  dueAt: number
): ClockTaskState => ({
  name,
  dueAt,
  failures,
  runs: 9,
  outcome: failures === 0 ? "ok" : "failed",
  runningSince: null,
});

describe("the tasks that don't do their work", () => {
  const now = Date.UTC(2026, 9, 14, 9);

  it("are those that failed five times in a row, and those due longer ago than a run may take", () => {
    expect(
      failingTasks(
        [
          taskOf("works", 0, now + minuteMs),
          taskOf("bad-minutes", 4, now + minuteMs),
          taskOf("fails", 5, now + minuteMs),
          taskOf("late", 0, now - clockLeaseMs),
          taskOf("overdue", 0, now - clockLeaseMs - 1),
        ],
        now
      ).map(({ name }) => name)
    ).toStrictEqual(["fails", "overdue"]);
  });
});

/** The start of a slot of a minute, where a clock whose first task is a minute's has run both of its tasks. */
const minuteClock = async () => {
  const now = midnightAfter(Date.now()) + 5 * 60 * minuteMs;
  at(now);
  dailyPeriods.set("first", "minute");
  const clock = freshClock();
  await clock.ensure();
  await alarm(clock);
  return { clock, now };
};

describe("a clock with daily tasks only", () => {
  afterEach(() => {
    dailyRuns.clear();
    dailyPeriods.clear();
    dailyReports.length = 0;
    dailyEnsureCalls.length = 0;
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

  it("reads the schedule once for a minute of tasks that finish before their next slot", async () => {
    const now = morning();
    at(now);
    dailyPeriods.set("first", "minute");
    dailyPeriods.set("second", "minute");
    const clock = freshClock();
    await clock.ensure();
    await alarm(clock);
    at(now + minuteMs);

    const rows = await runInDurableObject(clock, async (instance, state) => {
      const measured = vi.spyOn(state.storage.sql, "exec");
      const work = vi.spyOn(state, "waitUntil");
      try {
        await instance.alarm();
        await Promise.all(work.mock.calls.flat());
        // Count only read-only queries, apart from the claims and settlements.
        let count = 0;
        for (const result of measured.mock.results) {
          if (result.type === "return" && result.value.rowsWritten === 0) {
            count += result.value.rowsRead;
          }
        }
        return count;
      } finally {
        measured.mockRestore();
        work.mockRestore();
      }
    });

    await expect(runsOf(clock)).resolves.toStrictEqual({ first: 2, second: 2 });
    await expect(alarmAt(clock)).resolves.toBe(
      Math.floor(now / minuteMs) * minuteMs + 2 * minuteMs + 1000
    );
    expect(rows).toBe(2);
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

  it("catches up as soon as a minute task finishes after missing its next slot", async () => {
    const now = morning();
    at(now);
    dailyPeriods.set("first", "minute");
    const clock = freshClock();
    const gate = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => await gate.promise);
    await clock.ensure();
    await alarm(clock, ["first"]);
    at(now + minuteMs);
    await alarm(clock, ["first"]);
    await expect(alarmAt(clock)).resolves.toBe(now + clockLeaseMs + 1000);

    const finished = now + minuteMs + 5000;
    at(finished);
    gate.resolve(true);
    // Keep the fake clock still while waiting for the overdue run to settle.
    await vi.waitFor(
      async () => {
        await expect(alarmAt(clock)).resolves.toBe(finished + 1000);
      },
      { interval: 0 }
    );
    await alarm(clock);
    await expect(runsOf(clock)).resolves.toStrictEqual({ first: 2, second: 1 });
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

  it("leaves a run that died with its object to its lease, then takes it over and goes on to the next day", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    // `first`'s run never ends: its object dies under it.
    const gate = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => await gate.promise);
    await clock.ensure();
    await alarm(clock, ["first"]);
    await runInDurableObject(clock, (_, state) => {
      state.abort("evicted");
    }).catch(() => "evicted");
    const restarted = await alarmAt(sameClock());

    // Before the lease is over, an alarm leaves it be.
    at(now + 5 * minuteMs);
    await alarm(sameClock(), ["first"]);
    const leased = await stateOf(sameClock(), "first");

    // Once it is over, the run is taken over, and the task goes on: its
    // alarm armed once its run settled, so waited for.
    at(now + clockLeaseMs);
    await alarm(sameClock());
    await vi.waitFor(async () => {
      await expect(alarmAt(sameClock())).resolves.toBe(
        midnightAfter(now) + 1000
      );
    });

    expect({
      restarted,
      leased: { runs: leased?.runs, runningSince: leased?.runningSince },
      after: await stateOf(sameClock(), "first"),
    }).toStrictEqual({
      restarted: now + clockLeaseMs + 1000,
      leased: { runs: 0, runningSince: now },
      after: {
        runs: 1,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
      },
    });
    gate.resolve(true);
  });

  it("counts a run that never settled as failed, so a task that dies every time is seen to fail", async () => {
    const clock = freshClock();
    let now = morning();
    const gate = Promise.withResolvers<boolean>();
    at(now);
    await clock.ensure();
    for (let died = 0; died <= 5; died += 1) {
      at(now);
      dailyRuns.set("first", async () => await gate.promise);
      // oxlint-disable-next-line no-await-in-loop -- one take-over after another
      await alarm(clock, ["first"]);
      now += clockLeaseMs;
    }

    const tasks: ClockTaskState[] = await clock.tasks();
    expect(
      failingTasks(tasks, Date.now()).map(({ name, failures }) => ({
        name,
        failures,
      }))
    ).toStrictEqual([{ name: "first", failures: 5 }]);
    gate.resolve(true);
  });

  it("records nothing of a run that settles after another took it over, and the newer run's outcome once it settles", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    // The first run outlives its lease and then fails.
    const late = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => {
      await late.promise;
      throw new Error("late");
    });
    await clock.ensure();
    await alarm(clock, ["first"]);
    // Its lease over, a second run takes the task over.
    const takeover = now + clockLeaseMs;
    at(takeover);
    const second = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => await second.promise);
    await alarm(clock, ["first"]);

    // The first run settles now: its failure is reported, but recorded
    // over nothing.
    late.resolve(true);
    await vi.waitFor(() => {
      expect(dailyReports).toStrictEqual(["clock.task_failed: first"]);
    });
    const afterLate = await stateOf(clock, "first");
    second.resolve(true);
    await vi.waitFor(async () => {
      await expect(stateOf(clock, "first")).resolves.toMatchObject({
        runningSince: null,
      });
    });

    expect({
      afterLate,
      after: await stateOf(clock, "first"),
    }).toStrictEqual({
      afterLate: {
        runs: 0,
        outcome: null,
        // The run it took over.
        failures: 1,
        dueAt: takeover + clockLeaseMs,
        runningSince: takeover,
      },
      after: {
        runs: 1,
        outcome: "ok",
        failures: 0,
        dueAt: midnightAfter(now),
        runningSince: null,
      },
    });
  });

  it("runs a task a release gave a shorter period at once, not after the longer wait the release before left", async () => {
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
    const armed = await alarmAt(sameClock());
    await alarm(sameClock());
    const first = await stateOf(sameClock(), "first");

    expect({
      armed,
      runs: await runsOf(sameClock()),
      first: first?.dueAt,
    }).toStrictEqual({
      armed: later + 1000,
      runs: { first: 2, second: 1 },
      first: Math.floor(later / minuteMs) * minuteMs + minuteMs,
    });
  });

  it("tries a minute's task that failed after running past its minute again at the next minute, not a second later", async () => {
    const clock = freshClock();
    const now = morning();
    at(now);
    dailyPeriods.set("first", "minute");
    // The run goes on for three minutes, then fails.
    const gate = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => {
      await gate.promise;
      throw new Error("down");
    });
    await clock.ensure();
    await alarm(clock, ["first"]);

    const failedAt = now + 3 * minuteMs + 5000;
    at(failedAt);
    gate.resolve(true);

    // Its outcome is recorded first, its alarm armed after: both waited for.
    const nextMinute = Math.floor(failedAt / minuteMs) * minuteMs + minuteMs;
    await vi.waitFor(async () => {
      const first = await stateOf(clock, "first");
      expect({
        outcome: first?.outcome,
        first: first?.dueAt,
        armed: await alarmAt(clock),
      }).toStrictEqual({
        outcome: "failed",
        first: nextMinute,
        armed: nextMinute + 1000,
      });
    });
  });

  it("runs a task asked for soon in a second, once however often it is asked, and again only some seconds after", async () => {
    const { clock, now } = await minuteClock();
    const first = now + 20_000;
    at(first);
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        await clock.runSoon("first");
      })
    );
    // Asked later on, it stays where the first call put it.
    at(first + 500);
    await clock.runSoon("first");
    const armed = await alarmAt(clock);

    const ran = first + 1000;
    at(ran);
    await alarm(clock);
    const runs = await runsOf(clock);
    // Asked right after: not before the gap is over.
    await clock.runSoon("first");

    expect({ armed, runs, next: await alarmAt(clock) }).toStrictEqual({
      armed: ran,
      runs: { first: 2, second: 1 },
      next: ran + clockSoonGapMs + 1000,
    });
  });

  it("runs a task asked for while it ran again some seconds after that run, never beside it", async () => {
    const { clock, now } = await minuteClock();
    const started = now + minuteMs + 1000;
    at(started);
    const going = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => {
      await going.promise;
    });
    await alarm(clock, ["first"]);
    at(started + 3000);
    await clock.runSoon("first");
    const running = await stateOf(clock, "first");
    const during = { due: running?.dueAt, armed: await alarmAt(clock) };

    going.resolve(true);
    const after = await vi.waitFor(async () => {
      const settled = await stateOf(clock, "first");
      expect(settled?.runningSince).toBeNull();
      return settled?.dueAt;
    });

    expect(during).toStrictEqual({
      due: now + 2 * minuteMs,
      armed: now + 2 * minuteMs + 1000,
    });
    // Waiting for it to settle moves the time on a little.
    const gap = (after ?? 0) - (started + 3000);
    expect(gap).toBeGreaterThanOrEqual(clockSoonGapMs);
    expect(gap).toBeLessThan(clockSoonGapMs + 2000);
  });

  it("keeps what was asked for during a run that took over when the run it took over from ends", async () => {
    const { clock, now } = await minuteClock();
    const started = now + minuteMs + 1000;
    at(started);
    const old = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => {
      await old.promise;
      throw new Error("late");
    });
    await alarm(clock, ["first"]);
    const takeover = started + clockLeaseMs;
    at(takeover);
    const going = Promise.withResolvers<boolean>();
    dailyRuns.set("first", async () => {
      await going.promise;
    });
    await alarm(clock, ["first"]);
    await clock.runSoon("first");

    old.resolve(true);
    await vi.waitFor(() => {
      expect(dailyReports).toStrictEqual(["clock.task_failed: first"]);
    });
    going.resolve(true);
    await vi.waitFor(async () => {
      await expect(stateOf(clock, "first")).resolves.toMatchObject({
        runningSince: null,
      });
    });
    const settled = await stateOf(clock, "first");

    const gap = (settled?.dueAt ?? 0) - takeover;
    expect(gap).toBeGreaterThanOrEqual(clockSoonGapMs);
    expect(gap).toBeLessThan(clockSoonGapMs + 2000);
  });

  it("never puts off a run about to start when another task is asked for soon", async () => {
    dailyPeriods.set("second", "minute");
    const { clock, now } = await minuteClock();
    at(now + 20_000);
    await clock.runSoon("first");
    at(now + 20_900);
    await clock.runSoon("second");

    await expect(alarmAt(clock)).resolves.toBe(now + 21_000);
  });

  it("leaves a task that failed early in its minute its wait, asked for ten seconds later", async () => {
    const { clock, now } = await minuteClock();
    const failed = now + minuteMs + 1000;
    at(failed);
    dailyRuns.set("first", () => {
      throw new Error("Failed");
    });
    await alarm(clock);
    const before = await stateOf(clock, "first");

    at(failed + 10_000);
    await clock.runSoon("first");

    expect(before).toMatchObject({ failures: 1, dueAt: now + 2 * minuteMs });
    await expect(stateOf(clock, "first")).resolves.toStrictEqual(before);
  });

  it("keeps the time a run said it next needs to run, asked for soon meanwhile or after", async () => {
    const { clock, now } = await minuteClock();
    const started = now + minuteMs + 1000;
    at(started);
    const said = started + 30_000;
    const going = Promise.withResolvers<Date>();
    dailyRuns.set("first", async () => await going.promise);
    await alarm(clock, ["first"]);
    await clock.runSoon("first");
    going.resolve(new Date(said));
    await vi.waitFor(async () => {
      await expect(stateOf(clock, "first")).resolves.toMatchObject({
        runningSince: null,
      });
    });
    at(started + 10_000);
    await clock.runSoon("first");

    await expect(stateOf(clock, "first")).resolves.toMatchObject({
      dueAt: said,
    });
  });

  it("leaves a task whose run said a time past its slot in that slot, asked for soon after", async () => {
    const { clock, now } = await minuteClock();
    at(now + 44_000);
    await clock.runSoon("first");
    const ran = now + 45_000;
    at(ran);
    dailyRuns.set("first", () => new Date(ran + 20_000));
    await alarm(clock);
    at(now + 52_000);
    await clock.runSoon("first");

    await expect(stateOf(clock, "first")).resolves.toMatchObject({
      runs: 2,
      dueAt: now + minuteMs,
    });
  });

  it("only arms the alarm for a task that is due already, asked for soon after a release gave it a shorter period", async () => {
    const clock = freshClock();
    const now = midnightAfter(Date.now()) + 5 * 60 * minuteMs + 7000;
    at(now);
    await clock.ensure();
    await alarm(clock);
    const before = await stateOf(clock, "first");
    dailyPeriods.set("first", "minute");
    await runInDurableObject(clock, (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");
    at(now + 10_000);
    const again = sameClock();
    await again.runSoon("first");

    expect(before?.dueAt).toBe(midnightAfter(now));
    await expect(stateOf(again, "first")).resolves.toStrictEqual(before);
    await expect(alarmAt(again)).resolves.toBe(now + 11_000);
  });

  it("arms only this clock on runSoon without calling a subclass ensure override", async () => {
    const { clock, now } = await minuteClock();
    dailyEnsureCalls.length = 0;
    at(now + 20_000);
    await clock.runSoon("first");
    const moved = await alarmAt(clock);
    const afterMove = [...dailyEnsureCalls];

    // Also on the shortened-period path where the task is due already.
    const shortened = freshClock();
    const start = midnightAfter(Date.now()) + 5 * 60 * minuteMs + 7000;
    at(start);
    await shortened.ensure();
    await alarm(shortened);
    dailyPeriods.set("first", "minute");
    await runInDurableObject(shortened, (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");
    dailyEnsureCalls.length = 0;
    at(start + 10_000);
    const again = sameClock();
    await again.runSoon("first");

    expect({
      moved,
      afterMove,
      shortenedAlarm: await alarmAt(again),
      afterShortened: dailyEnsureCalls,
    }).toStrictEqual({
      moved: now + 21_000,
      afterMove: [],
      shortenedAlarm: start + 11_000,
      afterShortened: [],
    });
  });

  it("leaves a task whose slot comes before the gap is over, and one it doesn't know, when asked for soon", async () => {
    const { clock, now } = await minuteClock();
    const ran = now + minuteMs - 4000;
    at(ran - 1000);
    await clock.runSoon("first");
    at(ran);
    await alarm(clock);
    await clock.runSoon("first");
    await clock.runSoon("unknown");

    await expect(clock.tasks()).resolves.toHaveLength(2);
    await expect(stateOf(clock, "first")).resolves.toMatchObject({
      runs: 2,
      dueAt: now + minuteMs,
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
