import type { AuditActor } from "@grasp-os/shared/audit";
import { errorFields, log } from "@grasp-os/shared/log";
import type {
  DefinitionIdentity,
  WorkflowDefinition,
} from "@grasp-os/workerflow/contracts";
import { WorkflowRun } from "@grasp-os/workerflow/run";
import type { RunNotification } from "@grasp-os/workerflow/run";
import { z } from "zod";

import { objectEnv, withOwnObject } from "../durable-objects.ts";
import { watcherHandlers } from "../socket-watchers.ts";
import { projectCandidateRun } from "./candidate-runs.ts";
import { runPinned } from "./dispatcher.ts";
import { pinOf } from "./engine.ts";
import type { RunPin } from "./engine.ts";
import { newAiCalls } from "./host.ts";
import type { AiCalls } from "./host.ts";
import { sharesReleased } from "./quotas.ts";
import { projectResourceRun, settleResourceControls } from "./resource-runs.ts";
import { acceptRunFollower, tellRunFollowers } from "./run-followers.ts";
import type { EngineStatus } from "./runs.ts";
import type { StepError } from "./sealed-isolate.ts";
import type { RunModelCalls, SentCalls } from "./sealed-run.ts";

/** Whether the run's own table is there: a run removed keeps nothing. */
const runIsThere = (sql: SqlStorage): boolean =>
  sql
    .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'run'")
    .toArray().length > 0;

/**
 * Where a sealed build's run keeps the task whose step's failure it ended
 * with, as its host named it (resource-runs.ts, `keepFailedTask`): a
 * table of its object's SQLite, dropped with the run by the engine's
 * removal of it. Written as the run fails, before the engine records the
 * failure, and read as its end is told (`notify`).
 */
const failedTaskTable = "grasp_run_failed_task";

/**
 * Keeps `task` as the one the run in `sql` failed at, while it is there;
 * none (`null`) forgets any an earlier activation kept, so only the end
 * the run is failing with now names one.
 */
const keepFailedTaskIn = (sql: SqlStorage, task: string | null): void => {
  if (!runIsThere(sql)) {
    return;
  }
  if (task === null) {
    sql.exec(`DROP TABLE IF EXISTS ${failedTaskTable}`);
    return;
  }
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${failedTaskTable} (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), task TEXT NOT NULL)`
  );
  sql.exec(
    `INSERT INTO ${failedTaskTable} (singleton, task) VALUES (1, ?) ON CONFLICT (singleton) DO UPDATE SET task = excluded.task`,
    task
  );
};

/** The task the run in `sql` failed at (`keepFailedTaskIn`), if kept. */
const failedTaskIn = (sql: SqlStorage): string | null => {
  const there =
    sql
      .exec(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        failedTaskTable
      )
      .toArray().length > 0;
  if (!there) {
    return null;
  }
  const [row] = sql
    .exec<{ task: string }>(`SELECT task FROM ${failedTaskTable}`)
    .toArray();
  return row?.task ?? null;
};

/** A kept failure, as the host kept it: a step's error, or nothing. */
const keptFailureSchema = z.object({
  name: z.string(),
  message: z.string(),
  code: z.string().optional(),
});

/** A failure as `keptFailureSchema` keeps it, read back; none if unreadable. */
const keptFailureOf = (failure: string): StepError | undefined => {
  const kept = keptFailureSchema.safeParse(JSON.parse(failure)).data;
  return kept === undefined
    ? undefined
    : {
        name: kept.name,
        message: kept.message,
        ...(kept.code === undefined ? {} : { code: kept.code }),
      };
};

/**
 * Where a sealed build's run keeps the attempts of its steps that sent a
 * call tried once, and what each failed with (sealed-run.ts, `SentCalls`):
 * a table of its object's SQLite beside the engine's journal, dropped with
 * it by the engine's removal of the run. Only the host writes it, never the run's
 * code. Marked before the call goes out: the object's output gate holds
 * the call until the write is durable, so an activation that dies after
 * the call left, and every one after it, finds the mark.
 */
const sentCallsTable = "grasp_sent_calls";

/** One row of `sentCallsTable`, if the table and the row are there. */
const sentCallRow = (
  sql: SqlStorage,
  key: string,
  attempt: number
): { sent: number; failure: string | null } | undefined => {
  const there =
    sql
      .exec(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        sentCallsTable
      )
      .toArray().length > 0;
  if (!there) {
    return undefined;
  }
  const [row] = sql
    .exec<{ sent: number; failure: string | null }>(
      `SELECT sent, failure FROM ${sentCallsTable} WHERE key = ? AND attempt = ?`,
      key,
      attempt
    )
    .toArray();
  return row;
};

/** Writes an attempt's row of `sentCallsTable`, while the run is there. */
const writeSentCall = (
  sql: SqlStorage,
  key: string,
  attempt: number,
  values: { sent: 0 | 1 } | { failure: string }
): void => {
  if (!runIsThere(sql)) {
    return;
  }
  sql.exec(
    `CREATE TABLE IF NOT EXISTS ${sentCallsTable} (key TEXT NOT NULL, attempt INTEGER NOT NULL, sent INTEGER NOT NULL DEFAULT 0, failure TEXT, PRIMARY KEY (key, attempt))`
  );
  if ("sent" in values) {
    sql.exec(
      `INSERT INTO ${sentCallsTable} (key, attempt, sent) VALUES (?, ?, ?) ON CONFLICT (key, attempt) DO UPDATE SET sent = excluded.sent`,
      key,
      attempt,
      values.sent
    );
    return;
  }
  sql.exec(
    `INSERT INTO ${sentCallsTable} (key, attempt, failure) VALUES (?, ?, ?) ON CONFLICT (key, attempt) DO UPDATE SET failure = excluded.failure`,
    key,
    attempt,
    values.failure
  );
};

/** A sealed run's sent calls, kept with it (`sentCallsTable`). */
export const sentCallsIn = (sql: SqlStorage): SentCalls => ({
  markSent: (key, attempt) => {
    writeSentCall(sql, key, attempt, { sent: 1 });
  },
  unmarkSent: (key, attempt) => {
    writeSentCall(sql, key, attempt, { sent: 0 });
  },
  sent: (key, attempt) => sentCallRow(sql, key, attempt)?.sent === 1,
  keepFailure: (key, attempt, error) => {
    writeSentCall(sql, key, attempt, { failure: JSON.stringify(error) });
  },
  failureOf: (key, attempt) => {
    const failure = sentCallRow(sql, key, attempt)?.failure ?? null;
    return failure === null ? undefined : keptFailureOf(failure);
  },
});

/**
 * Where a run keeps the model calls it made (sealed-run.ts, `RunModelCalls`; GRA-700): a table of its object's
 * SQLite beside the engine's journal, dropped with it by the engine's
 * removal of the run. Only the host writes it, never the run's code. Written before the
 * call goes out: the object's output gate holds the call until the write
 * is durable, so a call made always counts.
 */
const modelCallsTable = "grasp_action_model_calls";

/** Whether `modelCallsTable` is there: none before the run's first call. */
const modelCallsThere = (sql: SqlStorage): boolean =>
  sql
    .exec(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
      modelCallsTable
    )
    .toArray().length > 0;

/** The model calls the run made, kept with it (`modelCallsTable`). */
export const modelCallsIn = (sql: SqlStorage): RunModelCalls => ({
  count: () => {
    if (!modelCallsThere(sql)) {
      return 0;
    }
    const [row] = sql
      .exec<{ made: number }>(`SELECT count(*) AS made FROM ${modelCallsTable}`)
      .toArray();
    return row?.made ?? 0;
  },
  keep: (key) => {
    if (!runIsThere(sql)) {
      return;
    }
    // A row each time, never merged: a call kept twice was made twice.
    sql.exec(
      `CREATE TABLE IF NOT EXISTS ${modelCallsTable} (id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL)`
    );
    sql.exec(`INSERT INTO ${modelCallsTable} (key) VALUES (?)`, key);
  },
  release: (key) => {
    if (modelCallsThere(sql)) {
      sql.exec(`DELETE FROM ${modelCallsTable} WHERE key = ?`, key);
    }
  },
});

/**
 * Where a run's object keeps that the run was stopped (`markStopped`):
 * a table of its SQLite beside the engine's journal, which the engine's
 * removal of the run drops with it.
 */
const cancelTable = "grasp_run_cancelled";

/**
 * The newest generation of the run whose attempts' shares this object has
 * given back (`WorkflowRuns.#sharesReleased`): a table the engine drops
 * with the run, as `cancelTable`.
 */
const sharesTable = "grasp_run_shares";

/** What `sharesTable` holds: 0 before the object gave anything back. */
const releasedThrough = (sql: SqlStorage): number => {
  const known =
    sql
      .exec(
        "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
        sharesTable
      )
      .toArray().length > 0;
  if (!known) {
    return 0;
  }
  return (
    sql
      .exec<{ released: number }>(`SELECT released FROM ${sharesTable}`)
      .toArray()[0]?.released ?? 0
  );
};

/** How long a cancel's request has to finish it before the object does. */
const cancelRepairMs = 5000;

/** Whether the run in `sql` was marked stopped (`markStopped`). */
const cancelledIn = (sql: SqlStorage): boolean =>
  sql
    .exec(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?",
      cancelTable
    )
    .toArray().length > 0;

/**
 * The stop a run is marked with (`markStopped`): whether the object has
 * terminated the run (`settled`), and when it next tries if it hasn't
 * (`due`).
 */
interface CancelMark {
  settled: boolean;
  due: number;
}

/** The stop kept in `sql`, if any (`markStopped`). */
const cancelMarkIn = (sql: SqlStorage): CancelMark | undefined => {
  if (!cancelledIn(sql)) {
    return undefined;
  }
  const [row] = sql
    .exec<{
      settled: number;
      due: number;
    }>(`SELECT settled, due FROM ${cancelTable} LIMIT 1`)
    .toArray();
  return row === undefined
    ? undefined
    : { settled: row.settled === 1, due: row.due };
};

/** Whether `mark` leaves the object something to do (`alarm`). */
const unfinished = (mark: CancelMark | undefined): mark is CancelMark =>
  mark !== undefined && !mark.settled;

// The object every workflow run lives in (`WORKFLOW_RUNS`): Workerflow's
// run object, one per run, which core reaches only through engine.ts. It
// is the only authority on a run's execution: its steps, waits, attempts
// and lifecycle. Core gives it one thing, the definition a run executes,
// resolved afresh on every activation from the version the run was
// created with (engine.ts, `pinOf`): the dispatcher loads the run's row,
// its authority and its code at the pinned version (dispatcher.ts).
//
// It tells core of each status a run takes, through its durable outbox, in
// order and at least once (`notify`): core's record of the run follows the
// engine, and only the engine (resource-runs.ts, `projectResourceRun`).
//
// It tells the pages that follow the run that it changed (run-followers.ts):
// after each write of its journal commits, and again once core's record
// of it caught up with a status (`notify`), so a page never reads a
// change before core has it.
//
// No route reaches it: it is registered privately, its namespace bound to
// core alone.

export class WorkflowRuns extends WorkflowRun<Env> {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, objectEnv(env, ctx));
  }

  /**
   * The run's AI calls, kept in memory across its activations (host.ts,
   * `AiCalls`): an activation that starts after another gave up on an
   * attempt finds the call that attempt still has out. Gone with the
   * object, as the call is.
   */
  readonly #aiCalls: AiCalls = newAiCalls();

  /**
   * The run's status as the object reads it for itself, from its own
   * journal. `status` is the RPC entry point core's lookups call
   * (engine.ts), and the object never goes through it.
   */
  #live(): ReturnType<WorkflowRun<Env>["status"]> {
    return super.status();
  }

  // The engine's abstract hook, which a subclass can only override as it
  // is declared. Only core holds this namespace, and a definition built
  // for a caller runs nothing: the engine runs a run's definition itself.
  // oxlint-disable-next-line grasp/no-unbounded-rpc-target -- see above
  protected definition(
    identity: DefinitionIdentity
  ): WorkflowDefinition | undefined {
    const pin = pinOf(identity);
    if (pin === undefined) {
      return undefined;
    }
    return {
      run: async (event, step) => {
        // The activation this execution runs in: an older one taken over
        // runs nothing more (`current`).
        const generation = this.generation();
        // Marked stopped: an activation that starts now (an event came,
        // a wait's alarm fired) runs nothing of the run, and finishes the
        // stop instead (`#finishCancel`).
        const mark = cancelMarkIn(this.ctx.storage.sql);
        if (mark !== undefined) {
          await this.#finishCancel(mark);
          return null;
        }
        // Its own work reaches the object in process, never through a
        // stub of itself (durable-objects.ts `withOwnObject`): any call a
        // run's code makes to its own object, a later one included, runs
        // in process rather than failing as a call to itself would.
        return await runPinned(
          withOwnObject(this.env, this.ctx, this),
          pin,
          event,
          step,
          {
            modelCalls: modelCallsIn(this.ctx.storage.sql),
            sentCalls: sentCallsIn(this.ctx.storage.sql),
            keepFailedTask: (task) => {
              keepFailedTaskIn(this.ctx.storage.sql, task);
            },
            aiCalls: this.#aiCalls,
            leaseOf: (key, attempt) => this.#leaseOf(key, attempt),
            ...(this.#activation === undefined
              ? {}
              : { over: this.#activation.signal }),
            // Cancelled (its mark written), or taken over by a newer
            // activation: read from the object's own storage, no await.
            current: () =>
              !cancelledIn(this.ctx.storage.sql) &&
              this.generation() === generation,
            // The run's time, which only an App's test moves (`advanceClock`).
            now: () => this.runTime(),
            // Only a run an App's test started is ever restarted
            // (fixture-runs.ts).
            ...(pin.type === "fixture"
              ? {
                  restart: async () => {
                    await this.restartActivation();
                  },
                }
              : {}),
          }
        );
      },
    };
  }

  /**
   * Marks the run stopped in its object (`markStopped`), with who stopped
   * it and when, kept with the run until the object terminated it. From
   * then on no attempt of the run holds (`#leaseOf`), so every fenced call
   * of it is refused at once, in this object, with no read of core's
   * database, whatever happens to the rest of the stop. A second stop
   * finds the first's mark. Should the stop's request not terminate the
   * run, the object does on its next alarm (`alarm`), which is armed
   * here.
   */
  async #markCancelled(
    runId: string,
    actor: AuditActor,
    at: number
  ): Promise<void> {
    const { sql } = this.ctx.storage;
    sql.exec(
      `CREATE TABLE IF NOT EXISTS ${cancelTable} (run_id TEXT NOT NULL, actor TEXT NOT NULL, at INTEGER NOT NULL, settled INTEGER NOT NULL DEFAULT 0, due INTEGER NOT NULL)`
    );
    if (cancelMarkIn(sql) === undefined) {
      sql.exec(
        `INSERT INTO ${cancelTable} (run_id, actor, at, due) VALUES (?, ?, ?, ?)`,
        runId,
        JSON.stringify(actor),
        at,
        Date.now() + cancelRepairMs
      );
    }
    const mark = cancelMarkIn(sql);
    if (mark === undefined) {
      throw new Error(`Run ${runId}'s stop wasn't kept`);
    }
    // Armed for the stop's repair, should its request not finish it; the
    // engine's own alarms keep it (`extraAlarm`).
    await this.#armRepair(mark.due);
  }

  /**
   * Marks an independent workflow's run stopped by `actor` (resource-runs.ts,
   * `stopResourceRun`) (`#markCancelled`): from then on no attempt of it
   * holds, and should its request not terminate
   * it, the object does on its next alarm, seconds on. Unless the run is
   * rolling back, which a stop doesn't cut short (spec 10.7.3): then
   * nothing is marked. Decided and marked from the run's own journal with
   * no await between, so no rollback starts in between. `ended` for a run
   * that has ended, `missing` for one the engine has no journal of: neither
   * is marked.
   */
  async markStopped(
    runId: string,
    actor: AuditActor,
    at: number
  ): Promise<"marked" | "rolling_back" | "ended" | "missing"> {
    const live = this.#live();
    if (live === undefined) {
      return "missing";
    }
    if (live.status === "rollingBack") {
      return "rolling_back";
    }
    if (
      live.status === "complete" ||
      live.status === "errored" ||
      live.status === "terminated"
    ) {
      return "ended";
    }
    await this.#markCancelled(runId, actor, at);
    return "marked";
  }

  /**
   * Finishes the stop `mark` records, as its request does: the run
   * terminated and the mark settled.
   */
  async #finishCancel(mark: CancelMark): Promise<void> {
    if (mark.settled) {
      return;
    }
    await this.terminate({ rollback: false });
    this.ctx.storage.sql.exec(`UPDATE ${cancelTable} SET settled = 1`);
  }

  /** Moves the cancel's next repair a while on, and arms it. */
  async #repairLater(): Promise<void> {
    const due = Date.now() + cancelRepairMs;
    this.ctx.storage.sql.exec(`UPDATE ${cancelTable} SET due = ?`, due);
    await this.#armRepair(due);
  }

  /** Brings the object's alarm forward to `due`, if it is later. */
  async #armRepair(due: number): Promise<void> {
    const armed = await this.ctx.storage.getAlarm();
    if (armed === null || armed > due) {
      await this.ctx.storage.setAlarm(due);
    }
  }

  /**
   * When the cancel the run is marked with next needs the object's alarm,
   * while any of it is left to do (`alarm`): kept whatever alarm the
   * engine sets or deletes for the run (a heartbeat, a sleep's wake, a
   * suspended run's none).
   */
  // oxlint-disable-next-line grasp/no-unbounded-rpc-target -- the engine's hook, as `definition`
  protected override extraAlarm(): number | null {
    const mark = cancelMarkIn(this.ctx.storage.sql);
    return unfinished(mark) ? mark.due : null;
  }

  /**
   * Moves the clock of a run an App's test started `ms` on (workerflow's
   * `advanceClock`, `t.clock.advance`). Refused for any other run: no
   * run of the organization's has its time moved. A run not created yet
   * (its test moved its clock before it started) is the test's to create
   * next, and starts at that time.
   */
  async advanceFixtureClock(ms: number): Promise<void> {
    await this.advanceClock(ms);
  }

  /**
   * Whether the run waits for something now, its wake not due (workerflow's
   * `waitsNow`): what an App's test waits for before moving its clock
   * past a sleep (`t.runs.untilWaiting`).
   */
  async fixtureWaits(): Promise<boolean> {
    return await this.waitsNow();
  }

  /**
   * The time now as the run measures it (workerflow's `runTime`): what an
   * App's test's answer to its decision is timed by (fixture-decisions.ts).
   */
  fixtureNow(): number {
    return this.runTime();
  }

  /**
   * Whether this is a run an App's test started, the only kind whose clock
   * moves or whose activation is restarted (workerflow's `testsRun`). One
   * not created yet is the test's to create next: its test moved its
   * clock before it started (engine.ts, `createFixture`), under an ID core
   * minted for it: an object that never held a run, never one whose run
   * was removed.
   */
  // oxlint-disable-next-line grasp/no-unbounded-rpc-target -- the engine's hook, as `definition`
  protected override testsRun(): boolean {
    const identity = this.runIdentity();
    return identity === undefined
      ? this.neverRan()
      : pinOf(identity)?.type === "fixture";
  }

  /**
   * Aborts once the alarm running the run's activation returns
   * (`RunMemory.over`): only an alarm runs one.
   */
  #activation: AbortController | undefined;

  /**
   * Finishes a stop its request didn't (`markStopped`), terminating the
   * run, then does what the engine's alarm does.
   */
  override async alarm(): Promise<void> {
    const mark = cancelMarkIn(this.ctx.storage.sql);
    if (unfinished(mark)) {
      try {
        await this.#finishCancel(mark);
      } catch (error) {
        // Tried again a while on (`extraAlarm`), whatever the engine does
        // with the alarm meanwhile.
        log.error("workflow.cancel_repair_failed", {
          runId: this.instanceId(),
          ...errorFields(error),
        });
        await this.#repairLater();
      }
    }
    // The engine runs a run's activations in its alarm alone: once it
    // returns, the activation it ran, if any, is over, its definition's
    // call settled or left to never settle (a wait suspended it).
    const activation = new AbortController();
    this.#activation = activation;
    try {
      await super.alarm();
    } finally {
      this.#activation = undefined;
      activation.abort(new Error("The run's activation is over."));
    }
  }

  /**
   * The engine's lease of an attempt (`attemptLease`), unless the run was
   * marked stopped (`markStopped`): then no attempt of it holds.
   */
  #leaseOf(key: string, attempt: number) {
    return cancelledIn(this.ctx.storage.sql)
      ? undefined
      : this.attemptLease(key, attempt);
  }

  /**
   * Takes the run's status changes: the newest of each batch is all core's
   * record needs, as a later status replaces an earlier one. A run of
   * core's own (an upload's extraction, a build), or one an App's test
   * started, has no row to follow it.
   * A failure is thrown, so the engine hands the batch over again.
   */
  // oxlint-disable-next-line grasp/no-unbounded-rpc-target -- the engine's hook, as `definition`
  protected override async notify(
    notifications: readonly RunNotification[]
  ): Promise<void> {
    const latest = notifications.at(-1);
    if (latest === undefined) {
      return;
    }
    const pin = pinOf({
      definition: latest.workflow,
      version: latest.version,
    });
    if (pin?.type === "resource" || pin?.type === "candidate") {
      await this.#independentNotified(pin, latest);
      // Core's record has the status now: a page reads it.
      tellRunFollowers(this.ctx);
    }
  }

  /**
   * A change core made of the run alone, which this object never wrote
   * (engine.ts, `tellRunFollowersOf`): the pages that follow it read it
   * again.
   */
  tellFollowers(): void {
    tellRunFollowers(this.ctx);
  }

  /** Each write of the run's journal: the pages that follow it read it again. */
  // oxlint-disable-next-line grasp/no-unbounded-rpc-target -- the engine's hook, as `definition`
  protected override committed(): void {
    tellRunFollowers(this.ctx);
  }

  /**
   * A page of the person the request names follows the run
   * (run-followers.ts): core's Worker's socket, once core checked they may
   * read it (workflow-resources-rpc.ts).
   */
  override fetch(request: Request): Response {
    return acceptRunFollower(this.ctx, request);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketMessage(socket: WebSocket): void {
    watcherHandlers.message(socket);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketClose(socket: WebSocket, code: number): void {
    watcherHandlers.close(socket, code);
  }

  // oxlint-disable-next-line class-methods-use-this -- the Hibernation API's handler
  override webSocketError(socket: WebSocket): void {
    watcherHandlers.error(socket);
  }

  /**
   * Takes the status of an independent workflow's run, or a test run of
   * its draft (`notify`): its row follows the engine's status; a page's
   * controls of an independent run settle from the engine's own word on
   * them, below.
   */
  async #independentNotified(
    pin: Extract<RunPin, { type: "resource" | "candidate" }>,
    latest: RunNotification
  ): Promise<void> {
    const { type } = pin;
    // Why it failed, from its own journal: kept on its row, so the code
    // outlives the engine's record of the run.
    const live = this.#live();
    // A run marked stopped (`markStopped`) that fails before its
    // termination lands, its attempts refused from the stop on, ended
    // by the stop: cancelled, not failed. Unless
    // its journal says it rolled back: then how its compensation went is
    // what it ended with (spec 10.7.3), a failed one
    // `workflow.compensation_failed`, never masked as a cancel. No
    // definition Grasp builds registers a compensation yet (GRA-984), so
    // no real path reaches that case to test it.
    const marked = cancelMarkIn(this.ctx.storage.sql) !== undefined;
    const rolledBack =
      live !== undefined && "rollback" in live && live.rollback !== undefined;
    const stoppedEnd = marked && latest.status === "errored" && !rolledBack;
    const engine = {
      status: stoppedEnd ? "terminated" : latest.status,
      at: latest.timestamp,
      sequence: latest.sequence,
      ...this.#compensationOf(latest.status),
    } as const;
    // Its notification of its end, the once its failure is read: a later
    // one (how a rollback went) finds its row ended, and changes nothing.
    const failure =
      latest.status === "errored" && live?.status === "errored" && !stoppedEnd
        ? live.error
        : undefined;
    const failureCode = failure?.code ?? null;
    await (pin.type === "resource"
      ? projectResourceRun(
          this.env,
          latest.instanceId,
          engine,
          failureCode,
          async () =>
            await Promise.resolve(
              failure === undefined ? null : failedTaskIn(this.ctx.storage.sql)
            )
        )
      : projectCandidateRun(this.env, latest.instanceId, engine, failureCode));
    // A page's pause or resume of it settles from where the engine has
    // the run now, and which controls it took, read together here from
    // its journal (resource-runs.ts).
    if (type === "resource") {
      await settleResourceControls(
        this.env,
        latest.instanceId,
        this.controlState()
      );
    }
    // Then what its fenced attempts still hold of the client's shares
    // comes back: after its row, so a run that
    // ended cancelled has its attempts charged up to their deadlines
    // (quotas.ts, `sharesReleased`).
    const run = this.instanceId();
    if (run !== undefined) {
      await this.#sharesReleased(run, marked);
    }
  }

  /**
   * The run's compensation as its journal has it now (spec 10.7.3): while
   * it rolls back, why (its failure and the code it failed with, or a
   * cancellation); once it ended having rolled back, how that went. Read
   * from the run's own journal, and given only with a notification of the
   * same state (`notified`): a rollback's end only with an end, its cause
   * only while it rolls back, so a late notification never carries what a
   * newer state says.
   */
  #compensationOf(
    notified: RunNotification["status"]
  ): Pick<EngineStatus, "rollback" | "compensation"> {
    const live = this.#live();
    if (live?.status !== notified) {
      return {};
    }
    const rollback =
      live !== undefined && "rollback" in live ? live.rollback : undefined;
    const cause = this.rollbackCause();
    return {
      ...(rollback === undefined ? {} : { rollback: rollback.status }),
      ...(cause === undefined
        ? {}
        : {
            compensation:
              cause.cause === "terminated"
                ? { cause: "cancellation", code: null }
                : { cause: "failure", code: cause.error.code ?? null },
          }),
    };
  }

  /**
   * Gives back what run `run`'s attempts the engine has fenced still hold
   * (quotas.ts, `sharesReleased`): paused, ended, cancelled, suspended or
   * taken over by a command. By the fence as the run stands now, read
   * from its own journal, never from a notification: one late or handed
   * over again frees nothing a newer activation's attempt holds, since the
   * fence only grows. Written only when the fence grew since the last
   * release this object made (`sharesTable`): an attempt of a generation
   * released takes no share again, so nothing is left to give back for
   * it. A cancelled run's attempts are charged up to their deadlines.
   */
  async #sharesReleased(run: string, cancelled: boolean): Promise<void> {
    const over = this.generationOver();
    if (over === undefined || over <= releasedThrough(this.ctx.storage.sql)) {
      return;
    }
    await sharesReleased(this.env, run, over, { cancelled });
    const { sql } = this.ctx.storage;
    sql.exec(
      `CREATE TABLE IF NOT EXISTS ${sharesTable} (singleton INTEGER PRIMARY KEY CHECK (singleton = 1), released INTEGER NOT NULL)`
    );
    sql.exec(
      `INSERT INTO ${sharesTable} (singleton, released) VALUES (1, ?) ON CONFLICT (singleton) DO UPDATE SET released = max(released, excluded.released)`,
      over
    );
  }
}
