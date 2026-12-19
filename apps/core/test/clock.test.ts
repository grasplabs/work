import { routerSecretHeader } from "@grasp-os/shared/router";
import { clockLeaseMs, clockPeriods } from "@grasp-os/workerflow/clock";
import type { ClockTaskState } from "@grasp-os/workerflow/clock";
import {
  createExecutionContext,
  runDurableObjectAlarm,
  runInDurableObject,
  waitOnExecutionContext,
} from "cloudflare:test";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { clock, clockStarter } from "../src/clock-start.ts";
import { inJurisdiction } from "../src/durable-objects.ts";
import { questionEmbedderOf } from "../src/embedder.ts";
import worker from "../src/index.ts";
import { WorkflowClock, workflowClocks } from "../src/workflow-clock.ts";
import { everyTaskClock } from "./brain-held.ts";
import { deliver, invoiceMail } from "./email-triggers.ts";
import { clockTasks } from "./maintenance.ts";
import { seededWorkflows } from "./seeded-workflows.ts";

// The client's clock (src/clock.ts) runs core's maintenance on its own
// alarm: core has no cron. Tests run that alarm as Cloudflare does, and
// move the clock on by setting the time.
//
// How it can fail, and the case below that shows it doesn't:
// - Nothing ever arms it on a new deployment: a request, or the probe.
// - A duplicate or late alarm runs a task twice for one slot, or a long
//   outage makes it run every slot it missed.
// - A daily cleanup runs more often than once a day, or one that left
//   more than a run may clear waits a day for the rest.
// - One failing task holds up the rest, or leaves the clock unarmed; or
//   a failed task waits out its whole period (a day for a cleanup).
// - An alarm evicted or crashed part way leaves its tasks claimed forever,
//   or runs them again while that activation might still be running them.
// - A deployment upgraded from a clock that ran each task once a slot
//   (its record in `clock_tasks`) runs nothing, or keeps that record.

/**
 * Core's clock with every task, the Brain's work included: the one of
 * core's test Worker named for it (held-objects.ts), beside core's own
 * (`clock`), which holds the Brain's work. Its alarm is run below as
 * Cloudflare runs it.
 */
const stub = () => inJurisdiction(env, env.CLOCK).getByName(everyTaskClock);

/**
 * Runs the clock's alarms as Cloudflare does. Only `running`, the tasks
 * a test left leased, may still be unsettled at the end.
 */
const runArmed = async (running: readonly string[] = []): Promise<void> => {
  await Promise.all([
    runDurableObjectAlarm(stub()),
    ...workflowClocks(env, stub().id).map(
      async ({ stub: queue }) => await runDurableObjectAlarm(queue)
    ),
  ]);
  await vi.waitFor(
    async () => {
      const tasks: ClockTaskState[] = await stub().tasks();
      const going = tasks
        .filter(
          ({ name, runningSince }) =>
            runningSince !== null && !running.includes(name)
        )
        .map(({ name }) => name);
      expect(going).toStrictEqual([]);
    },
    { timeout: 20_000, interval: 50 }
  );
};

const alarm = async (running: readonly string[] = []): Promise<void> => {
  await stub().ensure();
  await runArmed(running);
};

/** What the clock records of task `name`. */
const stateOf = async (name: string): Promise<ClockTaskState | undefined> => {
  const tasks: ClockTaskState[] = await stub().tasks();
  return tasks.find((task) => task.name === name);
};

/** Each task's run count, by name. */
const runsByTask = async (): Promise<Record<string, number>> => {
  const tasks: ClockTaskState[] = await stub().tasks();
  return Object.fromEntries(tasks.map(({ name, runs }) => [name, runs]));
};

/** The tasks of `period`, by name. */
const namesOf = (period: keyof typeof clockPeriods): string[] =>
  clockTasks.filter((task) => task.period === period).map(({ name }) => name);

/** How many more runs each named task has in `after` than in `before`. */
const ranSince = (
  before: Record<string, number>,
  after: Record<string, number>,
  names: readonly string[]
): Record<string, number> =>
  Object.fromEntries(
    names.map((name) => [name, (after[name] ?? 0) - (before[name] ?? 0)])
  );

const each = (names: readonly string[], value: number) =>
  Object.fromEntries(names.map((name) => [name, value]));

/** Sets the time to `ms`: every later alarm sees that time. */
const at = (ms: number): void => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(ms);
};

/**
 * When the clock's alarm is armed for; null when it isn't. Of `of`: the
 * clock a request and mail arm (CLOCK) for the tests of its arming.
 */
const alarmAt = async (
  of: DurableObjectStub = stub()
): Promise<number | null> =>
  await runInDurableObject(
    of,
    async (_, state) => await state.storage.getAlarm()
  );

/** Clears the clock's alarm, as anything that lost it would. */
const clearAlarm = async (of: DurableObjectStub = stub()): Promise<void> => {
  await runInDurableObject(of, async (_, state) => {
    await state.storage.deleteAlarm();
  });
};

/** When `period`'s next slot after `from` starts: when a task of it is due. */
const slotStart = (period: keyof typeof clockPeriods, from: number): number =>
  (Math.floor(from / clockPeriods[period]) + 1) * clockPeriods[period];

/** A second into `period`'s next slot after `from`: when its alarm comes. */
const nextSlot = (period: keyof typeof clockPeriods, from: number): number =>
  slotStart(period, from) + 1000;

// The tests share the one clock: each starts past every time one before
// it reached, a little into a slot.
let reached = Date.now();
/** A time in a quarter hour's slot no earlier test reached. */
const freshTime = (): number => {
  reached = nextSlot("quarterHour", reached + clockLeaseMs);
  return reached;
};
/** A time in a day no earlier test reached, a second past its midnight. */
const freshDay = (): number => {
  reached = nextSlot("day", reached + clockLeaseMs);
  return reached;
};

/** An onboarding store whose every call fails, as one that can't be reached. */
const down = (): never => {
  throw new Error("Onboarding unavailable");
};

/**
 * Runs `run` while every call to the onboarding's store does `call`
 * instead: only the clock's `onboarding.brain_erasures` reaches it.
 */
const whileOnboarding = async (
  call: () => unknown,
  run: () => Promise<void>
): Promise<void> => {
  const real = env.ONBOARDING.getByName.bind(env.ONBOARDING);
  const replaced = vi.spyOn(env.ONBOARDING, "getByName").mockImplementation(
    (name) =>
      new Proxy(real(name), {
        get: (target, property): unknown =>
          property === "then" ? undefined : async () => await call(),
      })
  );
  try {
    await run();
  } finally {
    replaced.mockRestore();
  }
};

const minutes = namesOf("minute");
const quarterHours = namesOf("quarterHour");
const days = namesOf("day");
const all = [...minutes, ...quarterHours, ...days];

/** Whether the question embedder has its model loaded, by its own record. */
const loaded = async (): Promise<boolean> =>
  await runInDurableObject(
    questionEmbedderOf(env),
    (_, state) =>
      state.storage.sql.exec("SELECT 1 FROM loaded_model").toArray().length > 0
  );

/** Evict the object and remove its load record so a fresh warm-up is observable. */
const evictQuestionEmbedder = async (): Promise<void> => {
  await runInDurableObject(questionEmbedderOf(env), (_, state) => {
    state.storage.sql.exec("DELETE FROM loaded_model");
  });
  await runInDurableObject(questionEmbedderOf(env), (_, state) => {
    state.abort("evicted");
  }).catch(() => "evicted");
};

/** The cleanups due next at the start of the day after `now`. */
const dueTomorrow = async (now: number): Promise<string[]> => {
  const tasks: ClockTaskState[] = await stub().tasks();
  return days.filter(
    (name) =>
      tasks.find((task) => task.name === name)?.dueAt === slotStart("day", now)
  );
};

/** When task `name` is next due, how its last run ended, and its failures in a row. */
const scheduleOf = async (
  name: string
): Promise<Pick<ClockTaskState, "dueAt" | "outcome" | "failures"> | null> => {
  const state = await stateOf(name);
  return state === undefined
    ? null
    : { dueAt: state.dueAt, outcome: state.outcome, failures: state.failures };
};

/** How many of the links a test made stale are left. */
const staleLinksLeft = async (): Promise<number> => {
  const row = await env.DB.prepare(
    "SELECT count(*) AS n FROM channel_links WHERE secret_hash LIKE 'stale-%'"
  ).first<{ n: number }>();
  return row?.n ?? 0;
};

describe("the client's clock", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("is armed by a request when nothing has armed it, for straight away", async () => {
    const now = freshTime();
    at(now);
    await clearAlarm(clock(env));

    // A fresh isolate's first request arms it, in the background.
    const ctx = createExecutionContext();
    clockStarter()(env, ctx);
    await waitOnExecutionContext(ctx);

    await vi.waitFor(async () => {
      await expect(alarmAt(clock(env))).resolves.not.toBeNull();
    });
    // Due now, not a period on: the tasks it missed run at once.
    expect(((await alarmAt(clock(env))) ?? 0) - now).toBeLessThanOrEqual(1000);
  });

  it("arms maintenance and every workflow queue on a deployment that receives only mail", async () => {
    at(freshTime());
    const maintenance = clock(env);
    const clocks = [
      maintenance,
      ...workflowClocks(env, maintenance.id).map(({ stub: queue }) => queue),
    ];
    await Promise.all(clocks.map(clearAlarm));

    await deliver(
      "nobody@grasp.test",
      invoiceMail({ to: "nobody@grasp.test" })
    );

    await vi.waitFor(async () => {
      const alarms = await Promise.all(clocks.map(alarmAt));
      expect(alarms).not.toContain(null);
    });
  });

  it("runs each task once a slot of its period, the cleanups once a day, however often or late its alarm comes", async () => {
    let now = freshDay();
    at(now);
    await clearAlarm();
    const before = await runsByTask();
    await stub().ensure();
    await alarm();
    // A duplicate alarm at the same time, as Cloudflare may deliver one.
    await alarm();
    const first = await runsByTask();
    expect(ranSince(before, first, all)).toStrictEqual(each(all, 1));
    // Armed for the next minute's slot; the cleanups, which found nothing
    // to clear, are due tomorrow.
    const caughtUp = await dueTomorrow(now);
    expect({ armed: await alarmAt(), caughtUp }).toStrictEqual({
      armed: nextSlot("minute", now),
      caughtUp: days,
    });

    // A late alarm, two minutes on: the minute tasks once more, the
    // quarter hour's and the cleanups' not yet.
    now += 2 * clockPeriods.minute;
    at(now);
    await alarm();
    const late = await runsByTask();
    expect(
      ranSince(first, late, [...minutes, ...quarterHours, ...caughtUp])
    ).toStrictEqual({
      ...each(minutes, 1),
      ...each(quarterHours, 0),
      ...each(caughtUp, 0),
    });

    // Three hours with no alarm at all: each task of a shorter period
    // once, not once for each slot it missed; no cleanup.
    now += 3 * 60 * clockPeriods.minute;
    at(now);
    await alarm();
    const hoursOn = await runsByTask();
    expect(ranSince(late, hoursOn, all)).toStrictEqual({
      ...each(minutes, 1),
      ...each(quarterHours, 1),
      ...each(days, 0),
    });

    // The next day's first alarm runs every one of them again.
    now = nextSlot("day", now);
    reached = now;
    at(now);
    await alarm();
    expect(ranSince(hoursOn, await runsByTask(), all)).toStrictEqual(
      each(all, 1)
    );
  });

  it("resumes the live schedule when a deploy retires a task due at the armed alarm", async () => {
    const due = slotStart("quarterHour", freshDay());
    at(due - clockPeriods.minute + 1000);
    await alarm();
    const before = await runsByTask();
    await expect(alarmAt()).resolves.toBe(due + 1000);
    await runInDurableObject(stub(), (_, state) => {
      state.storage.sql.exec(
        "INSERT INTO clock_schedule (name, due_at, runs) VALUES ('signals.daily', ?, 3)",
        due
      );
    });
    await runInDurableObject(stub(), (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");

    // The alarm survives the deploy. No request calls ensure first.
    at(due + 1000);
    await runArmed();
    const after = await runsByTask();
    expect(ranSince(before, after, Object.keys(after))).toStrictEqual({
      ...each(minutes, 1),
      ...each(quarterHours, 1),
      ...each(days, 0),
    });
    await expect(alarmAt()).resolves.toBe(nextSlot("minute", due));
    reached = due + 1000;
  });

  it("runs a cleanup that left more again a minute on, and once it caught up not before the next day", async () => {
    const now = freshDay();
    at(now);
    // One link more than a run deletes, each expired days ago.
    const stale = now - 3 * 24 * 60 * clockPeriods.minute;
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 501)
       INSERT INTO channel_links (secret_hash, platform, platform_user_id, name, email_hash, created_at, expires_at)
       SELECT 'stale-' || i, 'slack', 'U' || i, 'Stale ' || i, 'hash-' || i, ?1, ?1 FROM n`
    )
      .bind(stale)
      .run();

    await alarm();
    const caughtUp = await dueTomorrow(now);
    expect({
      left: await staleLinksLeft(),
      links: await scheduleOf("channels.links"),
    }).toStrictEqual({
      left: 1,
      links: { dueAt: slotStart("minute", now), outcome: "ok", failures: 0 },
    });

    // A minute on, the rest: then due again only tomorrow. The cleanups
    // that had caught up don't run.
    const before = await runsByTask();
    at(now + clockPeriods.minute);
    await alarm();
    expect({
      left: await staleLinksLeft(),
      links: await scheduleOf("channels.links"),
      ran: ranSince(before, await runsByTask(), [
        "channels.links",
        ...caughtUp,
      ]),
    }).toStrictEqual({
      left: 0,
      links: { dueAt: slotStart("day", now), outcome: "ok", failures: 0 },
      ran: { ...each(caughtUp, 0), "channels.links": 1 },
    });
  });

  it("runs the rest when one task fails, keeps its alarm armed and runs the failed one again at its next slot", async () => {
    const now = freshTime();
    at(now);
    await whileOnboarding(down, async () => {
      await alarm();
    });
    const tasks = await stub().tasks();
    const failed = tasks
      .filter(({ outcome }) => outcome !== "ok")
      .map(({ name }) => name);
    expect({
      failed,
      armed: await alarmAt(),
      erasures: await scheduleOf("onboarding.brain_erasures"),
    }).toStrictEqual({
      failed: ["onboarding.brain_erasures"],
      armed: nextSlot("minute", now),
      erasures: {
        dueAt: slotStart("minute", now),
        outcome: "failed",
        failures: 1,
      },
    });

    // The next minute's alarm runs it again, and it recovers.
    at(nextSlot("minute", now));
    await alarm();
    await expect(
      scheduleOf("onboarding.brain_erasures")
    ).resolves.toStrictEqual({
      dueAt: slotStart("minute", nextSlot("minute", now)),
      outcome: "ok",
      failures: 0,
    });
  });

  it("waits out a still-running task's lease rather than come back every second", async () => {
    const now = freshTime();
    at(now);
    // Every task ran; one minute task is still running, started by an
    // alarm that may still be going.
    await stub().ensure();
    await alarm();
    const [first = ""] = minutes;
    await runInDurableObject(stub(), (_, state) => {
      state.storage.sql.exec(
        "UPDATE clock_schedule SET running_since = ?, due_at = ? WHERE name = ?",
        now,
        now,
        first
      );
    });

    // Past the next slots it's still running: the alarm runs the rest and
    // comes back at the next slot, not a second later.
    const later = now + 5 * clockPeriods.minute;
    at(later);
    await alarm([first]);
    await expect(alarmAt()).resolves.toBe(nextSlot("minute", later));
  });

  it("leaves an armed alarm where it is, however often it's asked", async () => {
    at(freshTime());
    await alarm();
    const armed = await alarmAt();

    await stub().ensure();
    await stub().ensure();

    await expect(alarmAt()).resolves.toBe(armed);
  });

  it("keeps all minute tasks running through a hung cleanup and eviction, then recovers it at lease expiry", async () => {
    const now = freshDay();
    at(now);
    // The spoken lines' cleanup hangs on reading where it stopped, until
    // the test lets it go.
    const name = "speech.spoken_lines";
    const gate = Promise.withResolvers<boolean>();
    const reading = Promise.withResolvers<boolean>();
    const read = env.FILES.get.bind(env.FILES);
    const hung = vi
      .spyOn(env.FILES, "get")
      .mockImplementation(async (key, options) => {
        if (key === "spoken-lines-sweep.json") {
          reading.resolve(true);
          await gate.promise;
        }
        return await read(key, options);
      });
    try {
      await alarm([name]);
      await reading.promise;
      const before = await runsByTask();
      await expect(alarmAt()).resolves.toBe(nextSlot("minute", now));
      at(nextSlot("minute", now));
      await runArmed([name]);
      expect(ranSince(before, await runsByTask(), minutes)).toStrictEqual(
        each(minutes, 1)
      );
      await expect(alarmAt()).resolves.toBe(
        nextSlot("minute", now + clockPeriods.minute)
      );
      // Its object dies with the run in flight, as an eviction or a
      // restart ends it: nothing settles the run.
      await runInDurableObject(stub(), (_, state) => {
        state.abort("evicted");
      }).catch(() => "evicted");
    } finally {
      gate.resolve(true);
      hung.mockRestore();
    }
    const died = await runsByTask();

    // The durable alarm survives eviction without another ensure.
    await expect(alarmAt()).resolves.toBe(
      nextSlot("minute", now + clockPeriods.minute)
    );
    // A minute on, an alarm leaves it to the run that died while its
    // lease holds...
    at(nextSlot("minute", now + clockPeriods.minute));
    await runArmed([name]);
    const leased = await runsByTask();

    // ...and once the lease is over, not tomorrow, runs it again: then
    // it's due tomorrow.
    at(now + clockLeaseMs);
    await runArmed();
    expect({
      leased: ranSince(died, leased, [name]),
      after: ranSince(leased, await runsByTask(), [name]),
      schedule: await scheduleOf(name),
    }).toStrictEqual({
      leased: { [name]: 0 },
      after: { [name]: 1 },
      schedule: { dueAt: slotStart("day", now), outcome: "ok", failures: 0 },
    });
    reached = now + clockLeaseMs;
  });

  it("repairs empty queues periodically across eviction and immediately once a workflow exists", async () => {
    const now = freshTime();
    at(now);
    const name = crypto.randomUUID();
    const parent = () => inJurisdiction(env, env.CLOCK).getByName(name);
    const queues = workflowClocks(env, parent().id);
    const first = queues[0]?.stub;
    if (!first) {
      throw new Error("Missing workflow clock");
    }
    const repair = vi.spyOn(WorkflowClock.prototype, "ensureQueue");
    const tick = async (minute: number) => {
      // Alarm delivery can be a little later in one slot than the next.
      at(now + minute * clockPeriods.minute + (minute === 0 ? 500 : 0));
      await runInDurableObject(parent(), async (instance, state) => {
        const work = vi.spyOn(state, "waitUntil");
        try {
          await instance.alarm();
          await Promise.all(work.mock.calls.flat());
        } finally {
          work.mockRestore();
        }
      });
    };
    try {
      await tick(0);
      expect(repair).toHaveBeenCalledTimes(queues.length);
      await clearAlarm(first);
      await runInDurableObject(parent(), (_, state) => {
        state.abort("evicted");
      }).catch(() => "evicted");
      for (const minute of [1, 2, 3, 4]) {
        // oxlint-disable-next-line no-await-in-loop -- successive maintenance alarms
        await tick(minute);
      }
      expect(repair).toHaveBeenCalledTimes(queues.length);
      await tick(5);
      await expect(alarmAt(first)).resolves.not.toBeNull();
      await clearAlarm(first);
      const prepare = env.DB.prepare.bind(env.DB);
      let probes = 0;
      const database = vi
        .spyOn(env.DB, "prepare")
        .mockImplementation((query) => {
          if (query.includes('EXISTS (SELECT 1 FROM "workflow_resources")')) {
            probes += 1;
            if (probes === 1) {
              throw new Error("Cannot check for workflows");
            }
          }
          return prepare(query);
        });
      try {
        await tick(6);
        await expect(alarmAt(first)).resolves.not.toBeNull();
        await clearAlarm(first);
        await tick(7);
        await expect(alarmAt(first)).resolves.toBeNull();
        await seededWorkflows("owner", [{ live: null }]);
        await tick(8);
        await expect(alarmAt(first)).resolves.not.toBeNull();
        await clearAlarm(first);
        await tick(9);
        await expect(alarmAt(first)).resolves.not.toBeNull();
        expect(probes).toBe(3);
      } finally {
        database.mockRestore();
      }
    } finally {
      repair.mockRestore();
      await clearAlarm(parent());
      await Promise.all(
        queues.map(async ({ stub: queue }) => {
          await clearAlarm(queue);
        })
      );
    }
  });

  it("reports an unarmed queue even when maintenance is armed", async () => {
    at(freshTime());
    const queue = vi
      .spyOn(WorkflowClock.prototype, "ensureQueue")
      .mockResolvedValueOnce({
        armed: false,
        tasks: ["workflows.schedule_triggers"],
      });
    try {
      await expect(stub().ensureRegistered()).resolves.toMatchObject({
        armed: false,
      });
      await expect(alarmAt()).resolves.not.toBeNull();
    } finally {
      queue.mockRestore();
    }
  });

  it("cannot arm an unassigned workflow clock as a maintenance clock", async () => {
    const queue = inJurisdiction(env, env.WORKFLOW_CLOCKS).getByName(
      crypto.randomUUID()
    );
    await expect(queue.tasks()).resolves.toStrictEqual([]);
    await expect(Promise.resolve(queue.ensure())).rejects.toThrow(
      "Unassigned workflow clock"
    );
    await expect(alarmAt(queue)).resolves.toBeNull();
  });

  it("starts isolated queues with fresh schedules and keeps their assignments across eviction", async () => {
    const now = freshTime();
    at(now);
    const parent = inJurisdiction(env, env.CLOCK).getByName(
      crypto.randomUUID()
    );
    const queues = workflowClocks(env, parent.id);
    const [first, second] = queues;
    if (!first || !second) {
      throw new Error("Missing workflow clocks");
    }
    try {
      await runInDurableObject(parent, (_, state) => {
        state.storage.sql.exec(
          `INSERT INTO clock_schedule (name, due_at, runs, running_since)
           VALUES (?, ?, 3, ?)`,
          first.name,
          slotStart("minute", now),
          now
        );
      });
      const registration = await parent.ensureRegistered();
      expect(registration.armed).toBeTruthy();
      expect(registration.tasks).toContain(first.name);
      await expect(
        Promise.resolve(first.stub.ensureQueue(second.name))
      ).rejects.toThrow("Unknown workflow clock");
      await Promise.all(
        queues.map(async ({ stub: queue }) => {
          await expect(alarmAt(queue)).resolves.toBe(now + 1000);
          await runDurableObjectAlarm(queue);
        })
      );
      await vi.waitFor(async () => {
        await Promise.all(
          queues.map(async ({ name, stub: queue }) => {
            await expect(queue.tasks()).resolves.toMatchObject([
              { name, runs: 1, runningSince: null },
            ]);
          })
        );
      });
      await runDurableObjectAlarm(parent);
      const former = await runInDurableObject(parent, (_, state) =>
        state.storage.sql
          .exec("SELECT name FROM clock_schedule WHERE name = ?", first.name)
          .toArray()
      );
      expect(former).toStrictEqual([]);
      await runInDurableObject(first.stub, (_, state) => {
        state.abort("evicted");
      }).catch(() => "evicted");
      at(nextSlot("minute", now));
      const [recovered] = workflowClocks(env, parent.id);
      if (!recovered) {
        throw new Error("Missing workflow clock");
      }
      await expect(alarmAt(recovered.stub)).resolves.toBe(Date.now());
      await runDurableObjectAlarm(recovered.stub);
      await vi.waitFor(async () => {
        await expect(recovered.stub.tasks()).resolves.toMatchObject([
          { name: first.name, runs: 2, runningSince: null },
        ]);
      });
    } finally {
      await Promise.all([
        clearAlarm(parent),
        ...workflowClocks(env, parent.id).map(async ({ stub: queue }) => {
          await clearAlarm(queue);
        }),
      ]);
    }
  });

  it("warms the hosted primary again on the next minute after eviction", async () => {
    const profile = env.RUNTIME_PROFILE;
    const now = freshTime();
    at(now);
    try {
      env.RUNTIME_PROFILE = "cloudflare";
      await evictQuestionEmbedder();
      await alarm();
      await expect(loaded()).resolves.toBeTruthy();
      await expect(scheduleOf("embed.warm")).resolves.toMatchObject({
        dueAt: slotStart("minute", now),
        outcome: "ok",
      });

      await evictQuestionEmbedder();
      await expect(loaded()).resolves.toBeFalsy();
      at(nextSlot("minute", now));
      await runArmed();
      await expect(loaded()).resolves.toBeTruthy();
    } finally {
      Reflect.set(env, "RUNTIME_PROFILE", profile);
      await evictQuestionEmbedder();
    }
  });

  it("warms the on-prem question embedder at its first alarm each time it starts, and no request does", async () => {
    at(freshTime());
    await evictQuestionEmbedder();

    // A request warms nothing.
    const ctx = createExecutionContext();
    const response = await worker.fetch(
      new Request("https://core/health", {
        headers: { [routerSecretHeader]: env.ROUTER_SECRET },
      }),
      env,
      ctx
    );
    await response.body?.cancel();
    await waitOnExecutionContext(ctx);
    const afterRequest = await loaded();

    // The clock starts again, as a deploy restarts it; its first alarm
    // warms it.
    await runInDurableObject(stub(), (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");
    await alarm();

    expect(afterRequest).toBeFalsy();
    await vi.waitFor(async () => {
      await expect(loaded()).resolves.toBeTruthy();
    });
  });

  it("runs every task at its first alarm after an upgrade from a clock that ran each once a slot, and drops that clock's record", async () => {
    const now = freshTime();
    at(now);
    // The clock as the release before left it: each task's record by the
    // slot it last ran for, all of them this one, and its alarm armed.
    await runInDurableObject(stub(), async (_, state) => {
      await state.storage.setAlarm(now);
      state.storage.sql.exec("DROP TABLE clock_schedule");
      state.storage.sql.exec(`CREATE TABLE clock_tasks (
        name TEXT PRIMARY KEY,
        last_slot INTEGER NOT NULL DEFAULT -1,
        runs INTEGER NOT NULL DEFAULT 0,
        outcome TEXT,
        failures INTEGER NOT NULL DEFAULT 0,
        running_since INTEGER
      )`);
      for (const task of clockTasks) {
        state.storage.sql.exec(
          "INSERT INTO clock_tasks (name, last_slot, runs, outcome) VALUES (?, ?, 1, 'ok')",
          task.name,
          Math.floor(now / clockPeriods[task.period])
        );
      }
    });
    await Promise.all(
      workflowClocks(env, stub().id).map(async ({ stub: queue }) => {
        await runInDurableObject(queue, async (_, state) => {
          await state.storage.deleteAll();
        });
        await runInDurableObject(queue, (_, state) => {
          state.abort("deploy");
        }).catch(() => "restarted");
      })
    );
    // The deploy restarts the object; this release's code wakes it.
    await runInDurableObject(stub(), (_, state) => {
      state.abort("deploy");
    }).catch(() => "restarted");

    // No request or provisioning probe calls ensure on this deployment.
    await runDurableObjectAlarm(stub());
    await vi.waitFor(async () => {
      const armed = await Promise.all(
        workflowClocks(env, stub().id).map(
          async ({ stub: queue }) => await alarmAt(queue)
        )
      );
      expect(armed.every((time) => time === now + 1000)).toBeTruthy();
    });
    await runArmed();

    const tables = await runInDurableObject(stub(), (_, state) =>
      state.storage.sql
        .exec<{ name: string }>(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'clock_%' ORDER BY name"
        )
        .toArray()
        .map(({ name }) => name)
    );
    expect({
      tables,
      ran: await runsByTask(),
      armed: await alarmAt(),
    }).toStrictEqual({
      tables: ["clock_schedule"],
      ran: each(all, 1),
      armed: nextSlot("minute", now),
    });
  });
});
