// An attempt's lease (`WorkflowRun.attemptLease`), through the run's real
// boundary: what a host reads, from its attempt's own context, before it
// lets that attempt's code act. It holds while the attempt is the step's
// latest, not ended, of an activation that still holds the run; not once
// the attempt has its outcome, has timed out, or the run was taken over.
import { runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vite-plus/test";

import {
  journalSchemaVersion,
  nestedOccurrence,
  readAttemptLease,
} from "../src/journal.ts";
import { ended, newId, runObject, until, workflow } from "./helpers.ts";
import { hold, leasesOf } from "./outside.ts";
import type { LeaseReading } from "./outside.ts";

/** Once the run's attempt has read its lease at `at`. */
const readAt = async (id: string, at: string): Promise<LeaseReading> =>
  await until(`${id} reading its lease ${at}`, () =>
    leasesOf(id).find((reading) => reading.at === at)
  );

describe("an attempt's lease", () => {
  it("refuses a lease from the previous journal version", async () => {
    const id = newId();
    const before = hold(id, "before lease");
    const after = hold(id, "lease");
    await workflow("leased").create({ id });
    await before.held;
    const setSchema = async (version: number) => {
      await runInDurableObject(runObject("leased", id), (_, state) => {
        state.storage.sql.exec("UPDATE run SET schema = ?", version);
      });
    };
    await setSchema(journalSchemaVersion - 1);
    before.release();
    await after.held;
    await setSchema(journalSchemaVersion);
    after.release();
    await ended("leased", id);
    expect(
      leasesOf(id).map((reading) => reading.lease?.generation)
    ).toStrictEqual([undefined, 1, undefined]);
  });

  it("finds the live attempt by key in a long journal", async () => {
    const id = newId();
    const before = hold(id, "before lease");
    await workflow("leased").create({ id, params: { duration: "1 minute" } });
    await before.held;
    const lookups = await runInDurableObject(
      runObject("leased", id),
      (_, state) => {
        const { sql } = state.storage;
        sql.exec(`WITH RECURSIVE past(n) AS (
        SELECT 1 UNION ALL SELECT n + 1 FROM past WHERE n < 5000
      ) INSERT INTO steps (type, name, occurrence, idempotency_key, state, attempt)
        SELECT 'do', 'past', n, 'past-' || n, 'succeeded', 1 FROM past`);
        const { key } = sql
          .exec<{ key: string }>(
            "SELECT idempotency_key AS key FROM steps WHERE state = 'running'"
          )
          .one();
        const reads: { rowsRead: number }[] = [];
        const measured = new Proxy(sql, {
          get(target, property): unknown {
            if (property !== "exec") {
              return Reflect.get(target, property);
            }
            return (query: string, ...bindings: SqlStorageValue[]) => {
              const cursor = target.exec(query, ...bindings);
              reads.push(cursor);
              return cursor;
            };
          },
        });
        return {
          lease: readAttemptLease(measured, key, 1),
          expired: readAttemptLease(measured, "past-5000", 1),
          existing: nestedOccurrence(measured, "past-5000", "past", 0),
          next: nestedOccurrence(measured, "new", "past", 0),
          rows: reads.reduce((total, cursor) => total + cursor.rowsRead, 0),
        };
      }
    );
    before.release();
    await ended("leased", id);
    expect(
      leasesOf(id).map((reading) => reading.lease?.generation)
    ).toStrictEqual([1, 1, undefined]);
    expect(lookups).toMatchObject({
      lease: { generation: 1 },
      expired: undefined,
      existing: 5000,
      next: 5001,
    });
    expect(lookups.rows).toBeLessThan(20);
  });

  it("holds while the attempt runs, with its generation and deadline, and not once its outcome is journaled", async () => {
    const id = newId();
    const checkpoint = hold(id, "lease");
    const before = Date.now();
    await workflow("leased").create({ id, params: { duration: "1 minute" } });
    await checkpoint.held;
    checkpoint.release();
    await ended("leased", id);

    const [started, after, returned] = leasesOf(id);
    expect({
      started: started?.lease?.generation,
      after: after?.lease?.generation,
      deadline:
        (started?.lease?.deadline ?? 0) >= before + 60_000 &&
        (started?.lease?.deadline ?? Infinity) <= Date.now() + 60_000,
      returned: returned?.lease,
    }).toStrictEqual({
      started: 1,
      after: 1,
      deadline: true,
      returned: undefined,
    });
  });

  it("doesn't hold for an attempt that timed out, though its code still runs", async () => {
    const id = newId();
    const checkpoint = hold(id, "lease");
    await workflow("leased").create({ id, params: { duration: 50 } });
    await checkpoint.held;
    const status = await ended("leased", id);
    checkpoint.release();

    const started = await readAt(id, "started");
    const late = await readAt(id, "after the checkpoint");
    expect({
      status: status.status,
      started: started.lease?.generation,
      late: late.lease,
    }).toStrictEqual({ status: "errored", started: 1, late: undefined });
  });

  it("doesn't hold once the run is terminated while the attempt runs", async () => {
    const id = newId();
    const checkpoint = hold(id, "lease");
    await workflow("leased").create({ id, params: { duration: "1 minute" } });
    await checkpoint.held;
    const run = await workflow("leased").get(id);
    await run.terminate();
    checkpoint.release();

    const started = await readAt(id, "started");
    const late = await readAt(id, "after the checkpoint");
    const { status } = await run.status();
    expect({
      started: started.lease?.generation,
      late: late.lease,
      status,
    }).toStrictEqual({ started: 1, late: undefined, status: "terminated" });
  });

  it("holds while a pause waits for the attempt to finish", async () => {
    const id = newId();
    const checkpoint = hold(id, "lease");
    await workflow("leased").create({ id, params: { duration: "1 minute" } });
    await checkpoint.held;
    const run = await workflow("leased").get(id);
    await run.pause();
    // Still its activation's: a pause waits for the steps it has out.
    const { status: pausing } = await run.status();
    checkpoint.release();
    const after = await readAt(id, "after the checkpoint");

    expect({ pausing, after: after.lease?.generation }).toStrictEqual({
      pausing: "waitingForPause",
      after: 1,
    });
  });
});
