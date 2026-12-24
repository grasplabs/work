import { workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { maxLiveRunsPerPrincipal } from "@grasp-os/shared/workflow-resources";
import { env } from "cloudflare:workers";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Acting } from "../src/auth/identity.ts";
import { shareWorkflowResource } from "../src/workflow-members.ts";
import { deleteWorkflowResource } from "../src/workflow-resources.ts";
import { startWorkflow } from "../src/workflow-starts.ts";
import { runEngine } from "../src/workflows/engine.ts";
import {
  listResourceRuns,
  repairResourceStarts,
  resourceRunFor,
  stopRunsFor,
  terminateResourceRun,
} from "../src/workflows/resource-runs.ts";
import { allEvents } from "./audit-events.ts";
import { endLiveResourceRuns } from "./json-workflow-apps.ts";
import { whileEngineRefuses } from "./runs.ts";
import { outcome, refusal, unique } from "./sign-in.ts";
import { idleStep } from "./workflow-publishing.ts";
import {
  builder,
  definitionOf,
  published,
  start,
  ended,
  runColumn,
  engineStatus,
  settledInEngine,
  waitingWorkflow,
  runEvents,
} from "./workflow-resource-runs-harness.ts";

// Runs of independent workflows (workflows/resource-runs.ts and
// sealed-run.ts), from their threat model: a start's receipt admits a
// run of exactly the version's sealed build, which runs with the
// parameters the start froze, carries the definition's text only as
// data, refuses a build that isn't the one it was admitted for, and
// keeps its workflow from being deleted until it ends.
//
// Here: the bounds on runs; the rest in the other
// workflow-resource-run*.test.ts files.

/** Core's environment, with `before` run ahead of each batch it sends its database. */
const beforeEachBatch = (before: () => Promise<void>): Env => ({
  ...env,
  DB: {
    prepare: (statement) => env.DB.prepare(statement),
    batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
      await before();
      return await env.DB.batch<T>(statements);
    },
    exec: async (statement) => await env.DB.exec(statement),
    // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
    dump: async () => await env.DB.dump(),
    withSession: (constraint) => env.DB.withSession(constraint),
  },
});

/** Once run `runId`'s row says it is running, as the engine has it. */
const running = async (runId: string): Promise<void> => {
  await settledInEngine(runId);
  await vi.waitFor(
    async () => {
      await expect(runColumn(runId, "status")).resolves.toBe("running");
    },
    { timeout: 10_000, interval: 50 }
  );
};

/** Who the audit log has for each `action` of run `runId`. */
const actorsOf = async (runId: string, action: string) => {
  const events = await runEvents(runId, action);
  return events.map(({ actor }) => actor);
};

describe("the bounds on runs of JSON workflows", () => {
  afterEach(endLiveResourceRuns);

  it("refuses a person's start past their live runs of the workflow, audited as refused", async () => {
    const ada = await builder();
    const reader = await builder("user");
    const workflow = await waitingWorkflow(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    for (let index = 0; index < maxLiveRunsPerPrincipal; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one start after another
      await start(reader, workflow.id);
    }
    const refused = await refusal(start(reader, workflow.id));
    // The cap is each person's: Ada's start still runs.
    const own = await start(ada, workflow.id);
    const logged = await allEvents();
    const events = logged.filter(({ target }) => target?.id === workflow.id);
    expect({
      refused,
      own: own.runId === null ? "none" : "run",
      admitted: events.filter(
        ({ action }) => action === "workflow.start.admitted"
      ).length,
      refusals: events
        .filter(({ action }) => action === "workflow.start.refused")
        .map(({ detail }) => detail?.reason),
    }).toMatchObject({
      refused: {
        code: "workflow.run_limit",
        details: { limit: maxLiveRunsPerPrincipal },
      },
      own: "run",
      admitted: maxLiveRunsPerPrincipal + 1,
      refusals: ["workflow.run_limit"],
    });
  });

  it("says a start refused at the cap on live runs as such, whatever ends after", async () => {
    const ada = await builder();
    const workflow = await waitingWorkflow(ada);
    const runs: (string | null)[] = [];
    for (let index = 0; index < maxLiveRunsPerPrincipal; index += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one start after another
      const started = await start(ada, workflow.id);
      runs.push(started.runId);
    }
    const real = env.DB;
    const seen = { admitting: false, admitted: false };
    // One of Ada's runs ends just after the refused admission commits (the
    // batch that writes its receipt), as anything asked afterwards would
    // read it.
    const db: D1Database = {
      prepare: (statement) => {
        seen.admitting ||= /insert into "workflow_start_receipts"/iu.test(
          statement
        );
        return real.prepare(statement);
      },
      batch: async <T = unknown>(statements: D1PreparedStatement[]) => {
        const results = await real.batch<T>(statements);
        if (seen.admitting && !seen.admitted) {
          seen.admitted = true;
          await real
            .prepare(
              "UPDATE workflow_resource_runs SET status = 'completed', ended_at = ? WHERE id = ?"
            )
            .bind(Date.now(), runs[0] ?? "")
            .run();
        }
        return results;
      },
      exec: async (statement) => await real.exec(statement),
      // oxlint-disable-next-line typescript/no-deprecated -- D1Database still has it
      dump: async () => await real.dump(),
      withSession: (constraint) => real.withSession(constraint),
    };
    const refused = await refusal(
      startWorkflow(
        { ...env, DB: db },
        { type: "person", person: ada },
        workflow.id,
        {
          expected: 1,
          args: { who: "Ada" },
          key: unique(),
        }
      )
    );
    expect(refused).toMatchObject({ code: "workflow.run_limit" });
  });

  it("lets a builder stop a run, audited under them, and the workflow go after", async () => {
    const ada = await builder();
    const reader = await builder("user");
    const workflow = await waitingWorkflow(ada);
    await shareWorkflowResource(env, ada, workflow.id, {
      type: "person",
      id: reader.userId,
      role: "user",
    });
    const { runId } = await start(ada, workflow.id);
    await running(runId);
    const byReader = await outcome(
      terminateResourceRun(env, reader, workflow.id, runId)
    );
    const stopped = await terminateResourceRun(env, ada, workflow.id, runId);
    const again = await outcome(
      terminateResourceRun(env, ada, workflow.id, runId)
    );
    expect({
      byReader,
      status: stopped.status,
      ended: stopped.endedAt !== null,
      again,
      asked: await actorsOf(runId, "workflow.run.stop_requested"),
      cancelled: await actorsOf(runId, "workflow.run.cancelled"),
      deleted: await outcome(deleteWorkflowResource(env, ada, workflow.id)),
    }).toMatchObject({
      byReader: "role.forbidden",
      status: "cancelled",
      ended: true,
      again: "workflow.run_ended",
      asked: [{ type: "person", userId: ada.userId }],
      cancelled: [{ type: "system" }],
      deleted: "ok",
    });
  });

  it("says who stopped a run, though the database fails once the engine took the stop", async () => {
    const ada = await builder();
    const workflow = await waitingWorkflow(ada);
    const { runId } = await start(ada, workflow.id);
    await running(runId);
    // Whether the call itself fails isn't fixed: the engine may have told
    // core of the end before core's own write of it.
    await outcome(
      terminateResourceRun(
        beforeEachBatch(async () => {
          if ((await engineStatus(runId)) === "terminated") {
            throw new Error("The database is unavailable");
          }
        }),
        ada,
        workflow.id,
        runId
      )
    );
    // Its end reaches core all the same, as the engine tells it.
    const run = await ended(ada, workflow.id, runId);
    expect({
      status: run.status,
      asked: await actorsOf(runId, "workflow.run.stop_requested"),
      cancelled: await actorsOf(runId, "workflow.run.cancelled"),
    }).toStrictEqual({
      status: "cancelled",
      asked: [{ type: "person", userId: ada.userId }],
      cancelled: [{ type: "system" }],
    });
  });

  it("audits a stop the engine took, though it couldn't say where the run is after", async () => {
    const ada = await builder();
    const workflow = await waitingWorkflow(ada);
    const { runId } = await start(ada, workflow.id);
    await running(runId);
    // The engine takes the terminate, then can't answer the lookup.
    const stopped = await whileEngineRefuses(
      (method) => method === "status",
      async () =>
        await outcome(terminateResourceRun(env, ada, workflow.id, runId))
    );
    await settledInEngine(runId);
    expect({
      stopped,
      inEngine: await engineStatus(runId),
      asked: await actorsOf(runId, "workflow.run.stop_requested"),
    }).toStrictEqual({
      stopped: "ok",
      inEngine: "terminated",
      asked: [{ type: "person", userId: ada.userId }],
    });
  });

  it("stops what still runs for an erased person in one pass, though runs end while it goes and a stop fails", async () => {
    const ada = await builder();
    const workflow = await waitingWorkflow(ada);
    const first = await start(ada, workflow.id);
    const second = await start(ada, workflow.id);
    const third = await start(ada, workflow.id);
    const runIds = [first, second, third].map(({ runId }) => runId);
    await Promise.all(runIds.map(running));
    // As the pass asks the first to stop, having listed all three, the
    // first and second end and the database fails once.
    let failed = false;
    const stopped = await stopRunsFor(
      beforeEachBatch(async () => {
        if (failed) {
          return;
        }
        failed = true;
        await Promise.all(
          [first, second].map(async ({ runId }) => {
            await runEngine(env).terminate(runId);
            await ended(ada, workflow.id, runId);
          })
        );
        throw new Error("The database is unavailable");
      }),
      { type: "person", userId: "an-admin" },
      ada.userId
    );
    await ended(ada, workflow.id, third.runId);
    expect({
      stopped,
      asked: await Promise.all(
        runIds.map(
          async (runId) => await actorsOf(runId, "workflow.run.stop_requested")
        )
      ),
    }).toStrictEqual({
      stopped: { asked: 1, unasked: 0 },
      asked: [[], [], [{ type: "person", userId: "an-admin" }]],
    });
  });

  it("stops a run the engine refuses to terminate from the stop on: it runs nothing more, and ends cancelled with no repair", async () => {
    const ada = await builder();
    // Its wait is over well before a minute's repair would come.
    const workflow = await published(
      ada,
      definitionOf([{ id: "pause", type: "wait", for: "2 seconds" }])
    );
    const { runId } = await start(ada, workflow.id);
    await running(runId);
    const stopped = await whileEngineRefuses(
      (method) => method === "terminate",
      async () =>
        await outcome(terminateResourceRun(env, ada, workflow.id, runId))
    );
    const meanwhile = await engineStatus(runId);
    // No repair of core's runs: the run's own object ends it.
    const run = await ended(ada, workflow.id, runId);
    // And past its wait again: it never comes back.
    await scheduler.wait(2500);
    const after = await resourceRunFor(env, ada, workflow.id, runId);
    expect({
      stopped,
      meanwhile,
      status: run.status,
      after: after.status,
      inEngine: await engineStatus(runId),
      completed: await runEvents(runId, "workflow.run.completed"),
      asked: await actorsOf(runId, "workflow.run.stop_requested"),
      cancelled: await actorsOf(runId, "workflow.run.cancelled"),
    }).toStrictEqual({
      // Answered: the stop is the run's, whatever the engine said.
      stopped: "ok",
      meanwhile: "waiting",
      status: "cancelled",
      after: "cancelled",
      inEngine: "terminated",
      completed: [],
      // The stop audited as asked, under Ada; the end as it happened,
      // when the run's object ended it.
      asked: [{ type: "person", userId: ada.userId }],
      cancelled: [{ type: "system" }],
    });
  });

  it("shows a person's run to them and the workflow's builders, never to its other users", async () => {
    const ada = await builder();
    const reader = await builder("user");
    const other = await builder("user");
    const workflow = await waitingWorkflow(ada);
    for (const person of [reader, other]) {
      // oxlint-disable-next-line no-await-in-loop -- one share after another
      await shareWorkflowResource(env, ada, workflow.id, {
        type: "person",
        id: person.userId,
        role: "user",
      });
    }
    const { runId } = await start(reader, workflow.id);
    expect({
      own: await outcome(resourceRunFor(env, reader, workflow.id, runId)),
      builder: await outcome(resourceRunFor(env, ada, workflow.id, runId)),
      other: await outcome(resourceRunFor(env, other, workflow.id, runId)),
    }).toStrictEqual({
      own: "ok",
      builder: "ok",
      other: "workflow.run_unavailable",
    });
  });

  it("lists a workflow's runs newest first: every run to its builders, a user's own to them, none to anyone without a role, and never what one returned", async () => {
    const ada = await builder();
    const reader = await builder("user");
    const other = await builder("user");
    const outsider = await builder("user");
    const workflow = await published(ada, definitionOf([idleStep]));
    for (const person of [reader, other]) {
      // oxlint-disable-next-line no-await-in-loop -- one share after another
      await shareWorkflowResource(env, ada, workflow.id, {
        type: "person",
        id: person.userId,
        role: "user",
      });
    }
    const first = await start(reader, workflow.id);
    const second = await start(ada, workflow.id);
    const third = await start(reader, workflow.id);
    // Ended with an output, which the list never carries.
    await vi.waitFor(
      async () => {
        const run = await resourceRunFor(env, reader, workflow.id, third.runId);
        expect(run.result).toStrictEqual({ status: "done" });
      },
      { timeout: 30_000, interval: 100 }
    );
    const idsOf = async (by: Acting) => {
      const runs = await listResourceRuns(env, by, workflow.id);
      return runs.map(({ id }) => id);
    };
    const listed = await listResourceRuns(env, ada, workflow.id);

    expect({
      builder: listed.map(({ id }) => id),
      reader: await idsOf(reader),
      other: await idsOf(other),
      outsider: await outcome(listResourceRuns(env, outsider, workflow.id)),
      details: listed.some((run) => "output" in run || "error" in run),
    }).toStrictEqual({
      builder: [third.runId, second.runId, first.runId],
      reader: [third.runId, first.runId],
      other: [],
      outsider: "workflow.resource_unavailable",
      details: false,
    });
  });

  it("sends a start the engine refused again, backing off, then fails the run and lets the workflow go", async () => {
    const by = await builder();
    const workflow = await waitingWorkflow(by);
    const { runId } = await whileEngineRefuses(
      () => true,
      async () => await start(by, workflow.id)
    );
    const createdAt = Number(await runColumn(runId, "created_at"));
    const at = (minutes: number) => new Date(createdAt + minutes * 60_000);
    // The engine still refuses every start; it only says it has no run.
    const attemptsAt = async (minutes: number) =>
      await whileEngineRefuses(
        (method) => method !== "status",
        async () => {
          await repairResourceStarts(env, at(minutes));
          return await runColumn(runId, "start_attempts");
        }
      );
    const attempts = [
      await attemptsAt(2),
      // Within the minute it backs off for after its first try.
      await attemptsAt(2.5),
      await attemptsAt(3.1),
    ];
    // Six hours on, it hasn't started: failed, and its workflow free to go.
    await attemptsAt(7 * 60);
    const failed = await runEvents(runId, "workflow.run.failed");
    // A start that was on its way all along reaches the engine after, and
    // its instance fails on the ended row: the row's reason stands.
    await runEngine(env).createResource({
      id: runId ?? "",
      pinned: {
        workflow: workflowResourceIdSchema.parse(workflow.id),
        version: 1,
        manifest: String(await runColumn(runId, "manifest_hash")),
      },
      input: { who: "Ada" },
    });
    await settledInEngine(runId);
    // Its person reads why, though the engine never had it.
    const read = await resourceRunFor(env, by, workflow.id, runId);
    expect({
      attempts,
      status: read.status,
      code: read.error?.code,
      reason: failed.map(({ detail }) => detail?.reason),
      deleted: await outcome(deleteWorkflowResource(env, by, workflow.id)),
    }).toStrictEqual({
      attempts: [1, 1, 2],
      status: "failed",
      code: "workflow.start_unconfirmed",
      reason: ["workflow.start_unconfirmed"],
      deleted: "ok",
    });
  });

  it("keeps an ended run as it ended", async () => {
    const by = await builder();
    const workflow = await published(by, definitionOf([idleStep]));
    const { runId } = await start(by, workflow.id);
    await ended(by, workflow.id, runId);
    const reopened = await outcome(
      env.DB.prepare(
        "UPDATE workflow_resource_runs SET status = 'running', ended_at = NULL WHERE id = ?"
      )
        .bind(runId)
        .run()
    );
    expect({
      reopened: reopened.includes("an ended run stays ended"),
      status: await runColumn(runId, "status"),
    }).toStrictEqual({ reopened: true, status: "completed" });
  });
});
