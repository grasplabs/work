// Sleeps and event waits through the run object's real boundary: a wait
// that isn't due suspends the run with no activation alive, and every
// alarm and event after replays to it. Process death and eviction while
// waiting are in test/process.
//
// Waits raced or awaited together; waits-replays.test.ts has the rest.
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";

import { readSettled } from "../src/journal.ts";
import {
  deliverAlarm,
  ended,
  journalOf,
  newId,
  runObject,
  suspendedOn,
  until,
  workflow,
} from "./helpers.ts";
import { effectsOf, hold } from "./outside.ts";
import { send, labels, witnessed } from "./waits.ts";

describe("waits raced or awaited together", () => {
  it("run sleeps awaited together, each to its own deadline", async () => {
    const id = newId();
    await workflow("naps").create({ id });

    const status = await ended("naps", id);

    const { steps } = await journalOf("naps", id);
    expect(status).toStrictEqual({ status: "complete", output: "slept" });
    expect(
      steps.map(({ name, state, type }) => ({ name, state, type }))
    ).toStrictEqual([
      { name: "first", state: "succeeded", type: "sleep" },
      { name: "second", state: "succeeded", type: "sleep" },
    ]);
  });

  it("park a wait raced against a sleep, suspend until the earlier, and let an event win the race", async () => {
    const id = newId();
    await workflow("races").create({ id });
    const { journal } = await suspendedOn("races", id, "give-up");
    const reply = journal.steps.find(({ name }) => name === "reply");
    const giveUp = journal.steps.find(({ name }) => name === "give-up");
    // Both journaled before the run let go, and it wakes at the earlier.
    expect({
      reply: reply?.state,
      wake: journal.run.wake_at,
      earlier: Math.min(reply?.deadline ?? 0, giveUp?.deadline ?? 0),
    }).toMatchObject({ reply: "waiting" });
    expect(journal.run.wake_at).toBe(
      Math.min(reply?.deadline ?? 0, giveUp?.deadline ?? 0)
    );
    // Nothing of the author's handlers ran while the race was undecided.
    expect(witnessed(id)).toStrictEqual([]);

    await send("races", id, { type: "reply", payload: "yes" });
    const status = await ended("races", id);

    expect(status).toMatchObject({ status: "complete" });
    expect(witnessed(id)).toStrictEqual(["finally"]);
  });

  it("hand a race the same winner on every replay, as its outcomes were first journaled, across a kill", async () => {
    const id = newId();
    await workflow("sleep-race").create({ id });
    // The short sleep won; the long one comes due while "after" waits.
    await until("the long sleep to be due and journaled", async () => {
      const { steps } = await journalOf("sleep-race", id);
      return steps.find(({ name }) => name === "long")?.state === "succeeded"
        ? true
        : undefined;
    });
    // Replays with both outcomes read back from the journal, then one
    // after the object is killed.
    await deliverAlarm("sleep-race", id);
    await deliverAlarm("sleep-race", id);
    await runInDurableObject(runObject("sleep-race", id), (_, state) => {
      state.abort("killed");
    }).catch(() => null);

    const status = await ended("sleep-race", id);

    const { activations } = await journalOf("sleep-race", id);
    expect(status).toStrictEqual({ status: "complete", output: "short" });
    expect(activations.length).toBeGreaterThanOrEqual(5);
    // One witness for every activation from the short sleep's wake on.
    expect(witnessed(id)).toStrictEqual(
      Array.from({ length: activations.length - 1 }, () => "short")
    );
  });

  it("number an outcome after the others in a long journal without reading the steps before it", async () => {
    const id = newId();
    const before = hold(id, "before lease");
    await workflow("leased").create({ id });
    await before.held;
    const reads: { rowsRead: number }[] = [];
    await runInDurableObject(runObject("leased", id), (_, state) => {
      const { sql } = state.storage;
      sql.exec(`WITH RECURSIVE past(n) AS (
        SELECT 1 UNION ALL SELECT n + 1 FROM past WHERE n < 5000
      ) INSERT INTO steps (type, name, occurrence, idempotency_key, state, attempt, settled)
        SELECT 'do', 'past', n, 'past-' || n, 'succeeded', 1, n FROM past`);
      const exec = sql.exec.bind(sql);
      Reflect.set(sql, "exec", (...args: Parameters<typeof exec>) => {
        const cursor = exec(...args);
        reads.push(cursor);
        return cursor;
      });
    });
    before.release();
    await ended("leased", id);
    const settled = await runInDurableObject(
      runObject("leased", id),
      (_, state) => {
        Reflect.deleteProperty(state.storage.sql, "exec");
        return readSettled(state.storage.sql, {
          type: "do",
          name: "lease",
          occurrence: 1,
        });
      }
    );
    const rows = reads.reduce((total, cursor) => total + cursor.rowsRead, 0);
    // The next number up, by the end of the index that holds the others.
    expect(settled).toBe(5001);
    expect(reads).not.toHaveLength(0);
    expect(rows).toBeLessThan(5000);
  });

  // The first run journals "a" first; a replay reaches "a" only after a
  // timer of its own, with "b" read back at once. "b" isn't held for a
  // call not yet made, and "a" is handed over once it is: nothing hangs.
  it.each([
    ["a timer before the earlier step", [0, 0]],
    ["host latency before both, longer before the earlier", [15, 5]],
    ["host latency before both, longer before the later", [5, 15]],
  ])(
    "hand over a sibling's saved outcome without holding it for an earlier one reached later: %s",
    async (_, lags) => {
      const id = newId();
      await workflow("late-branch").create({ id, params: { lags } });

      const status = await ended("late-branch", id);

      const { activations } = await journalOf("late-branch", id);
      expect(status).toStrictEqual({ status: "complete", output: ["a", "b"] });
      // Replayed past both steps: the sleep after them suspended the run.
      expect(activations.length).toBeGreaterThanOrEqual(2);
      // Each ran once, "a" first.
      expect(labels(id)).toStrictEqual(["a", "b"]);
    }
  );

  it.each([
    [true, 1],
    [false, 0],
  ])(
    "make a call the definition reaches after I/O of its own, said busy (%s), before suspending beside a sleep",
    async (busy, before) => {
      const id = newId();
      await workflow("busy-branch").create({ id, params: { busy } });

      const { journal } = await suspendedOn("busy-branch", id, "nap");

      // Said busy, the step runs before the run sleeps an hour; otherwise
      // it is left to the next activation.
      expect(effectsOf(id, "work")).toHaveLength(before);
      expect(journal.activations).toHaveLength(1);
    }
  );
});
