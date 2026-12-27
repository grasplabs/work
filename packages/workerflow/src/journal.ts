// A run's journal: the SQLite tables of its Durable Object. They alone say
// where the run is and how it got there, so recovery after a crash, an
// eviction or a duplicate alarm reads them and nothing else.
//
//   run          one row: identity, params, status, the current generation
//                and execution, when a waiting run is next due, and when a
//                paused one was paused
//   activations  each time the run was executed, by generation, and how
//                that ended (no end: the process died or it was evicted)
//   steps        each step occurrence: identity, start order, outcome; a
//                sleep's or an event wait's absolute deadline; whether it
//                registered a rollback. A rollback that ran is a step too,
//                of type `rollback`, under its step's name and count
//   attempts     each attempt at a `do` step, by generation: its timeout's
//                absolute deadline, how it ended (no end: still out, or
//                cut off and not yet found so), and when a failed one's
//                retry is due
//   events       the inbox: each event the run accepted, in order, and the
//                wait that took it
//   history      what observers are shown: one row per change of the
//                above, written by triggers in the same statement
//                (history.ts)
//   notifications  the status changes the host hasn't taken yet, written
//                by a trigger in the same statement (notifications.ts)
//
// Beside the journal, and outliving it, `tombstones` keeps the start key
// of each removed run whose start can be delivered again (`admit`, a
// schedule), and when it was removed, nothing else: a start delivered
// again finds that, and creates no second run to repeat the first one's
// effects. A tombstone holds for the run object's tombstone horizon (30
// days by default, run.ts), then expires: a start delivered after that is
// a new start. A run `create` made leaves none: no one has its key.
//
// Values and errors are kept as codec text (codec.ts), never as live
// objects; a step's stream result as chunks beside them (streams.ts).
import { createHistory } from "./history.ts";
import { eventMatches } from "./identity.ts";
import type { JournaledMatch } from "./identity.ts";
import { createNotifications } from "./notifications.ts";
import { createStreamChunks } from "./streams.ts";

/**
 * A journal of a layout this engine doesn't read. It is refused as it is
 * read, before any of its other columns are: the run object answers with
 * this, and its alarm ends without an activation (run.ts).
 */
export class JournalSchemaError extends Error {
  override readonly name = "JournalSchemaError";
}

/**
 * The journal's own layout. A change to it is a new version; a journal of
 * any other version is refused as it is read, never upgraded.
 * Version 15 scopes nested keys to their parent. Earlier journals can't
 * identify which parent's effect a retry would repeat.
 */
export const journalSchemaVersion = 15;

/** The index each sender's share of the inbox is counted by. */
const senderIndex =
  "CREATE INDEX IF NOT EXISTS events_sender ON events (sender) WHERE sender IS NOT NULL AND reserved = 0";

/**
 * Numbers the definition's own steps (not a rollback, nor one called
 * from inside another step's attempt) in the order their outcomes were
 * journaled: `settled`, 1 up, set in the write that journals the outcome.
 * A replay hands outcomes back to the definition in this order
 * (activation.ts, `#inTurn`), so a race it ran (`Promise.race`, `any`,
 * the first of several to land) has the same winner on every replay,
 * however the outcomes are read back. Only an outcome the definition is
 * handed counts: a success or a failure, never a step's fatal end, which
 * ends the run.
 */
const createSettledOrder = (sql: SqlStorage): void => {
  sql.exec(`
    CREATE INDEX IF NOT EXISTS steps_settled
      ON steps (settled) WHERE settled IS NOT NULL;
    CREATE TRIGGER IF NOT EXISTS steps_settled_order
    AFTER UPDATE OF state ON steps
    WHEN new.state IN ('succeeded', 'failed')
      AND old.state NOT IN ('succeeded', 'failed')
      AND new.type <> 'rollback'
      AND new.nested = 0
    BEGIN
      UPDATE steps
        SET settled = (
          -- Says what the index holds, or SQLite reads every step instead.
          SELECT COALESCE(MAX(settled), 0) + 1 FROM steps
            WHERE settled IS NOT NULL
        )
        WHERE ordinal = new.ordinal;
    END;
  `);
};

/** The journal's version as stored, before any of its other columns are read. */
const storedSchema = (sql: SqlStorage): number | string | null | undefined =>
  sql
    .exec<{ schema: number | string | null }>("SELECT schema FROM run")
    .toArray()[0]?.schema;

/**
 * The largest event payload a run accepts, as the encoded text it keeps:
 * the most text the codec writes for any one value, which holds every
 * value within Cloudflare's 1 MiB limit that a journal value can hold.
 */
export { maxStoredTextBytes as maxEventPayloadBytes } from "./codec.ts";

/**
 * What one run's inbox holds at most, taken and untaken events alike, so
 * no sender can fill a run's storage. Taken events aren't pruned: each is
 * what its wait returns on every replay, for as long as the run lives.
 * They go with the rest of the journal when retention (run.ts)
 * removes it; an ended run takes no events, so its inbox no longer grows.
 */
export const maxInboxEvents = 10_000;
export const maxInboxBytes = 32 * 1024 * 1024;

/**
 * What one sender's events may take of a run's inbox (`EventCommand.sender`,
 * run.ts): an eighth of its count and bytes, so no one sender (a page, a
 * mutation) fills it and leaves every other sender none. Events a sender
 * names no one for count only against the whole inbox.
 */
export const maxSenderEvents = maxInboxEvents / 8;
export const maxSenderBytes = maxInboxBytes / 8;

/**
 * `waitingForPause`: a pause was asked for while an activation ran; it
 * finishes the steps it has out and starts nothing new, then the run is
 * `paused`, with no activation and no alarm, until it is resumed.
 * `terminated`: ended by a command, not by its definition. `rollingBack`:
 * running its steps' rollbacks, after which it ends as `rollback_end`
 * says.
 */
export type RunState =
  | "queued"
  | "running"
  | "waiting"
  | "waitingForPause"
  | "paused"
  | "rollingBack"
  | "complete"
  | "errored"
  | "terminated";

export interface RunRow extends Record<string, SqlStorageValue> {
  schema: number;
  run_uid: string;
  definition: string;
  version: string | null;
  /**
   * The fingerprint of the definition's steps its journal's steps were
   * made on (contracts.ts, `WorkflowDefinition.fingerprint`), or null when
   * it had none: taken by an activation that finds no step journaled.
   */
  fingerprint: string | null;
  instance_id: string;
  start_key: string;
  params: string;
  created_at: number;
  status: RunState;
  /**
   * Bumped by every activation, and by every command that ends one's hold
   * on the run (terminate, a pause taken over from a dead one):
   * the fence against stale ones.
   */
  generation: number;
  /**
   * The execution of the run: drawn when it is created. A step's
   * idempotency key is drawn from it (identity.ts), so a retry goes out
   * under the same key, and a run created again under the same instance
   * ID under another.
   */
  execution_uid: string;
  /** When a paused run was paused; null otherwise. */
  paused_at: number | null;
  /**
   * About when the watchdog alarm is due while an activation runs: a lease
   * after the activation's start or its latest write for a step (a claim,
   * an outcome, a wait's end). The alarm is moved after each such write,
   * so it may come a little later than this. Null while the run waits and
   * once it has ended. A run object setting its shared alarm beside a
   * running activation keeps the watchdog by it (run.ts). An object gets
   * no alarm while its alarm handler still runs, so a step that hangs is
   * ended by its own timeout, in the activation, not by the watchdog.
   */
  lease_until: number | null;
  /**
   * When a waiting run is next due: the deadline of the wait it suspended
   * on, or the earliest time one of its parked steps is due (a retry, or
   * an attempt left for a fresh activation, due at once), or the time an
   * event its wait can take was accepted. Written with the alarm it sets,
   * in the same synchronous turn, and read to set that alarm again and to
   * tell whether the run is due (run.ts).
   */
  wake_at: number | null;
  /**
   * How many events the inbox holds, and their encoded payload bytes:
   * kept with each acceptance, in its write, so checking the limits costs
   * the same however many events there are.
   */
  event_count: number;
  event_bytes: number;
  /**
   * What the run's stream chunks hold in all, kept in the writes that add
   * and delete them (streams.ts), so a cap on it reads one row.
   */
  stream_bytes: number;
  output: string | null;
  error: string | null;
  ended_at: number | null;
  /**
   * Why the run rolls back, as error text: the error its definition
   * threw, or the termination's. Set when it starts rolling back.
   */
  rollback_trigger: string | null;
  /** What a run rolling back ends as. */
  rollback_end: "errored" | "terminated" | null;
  /** How its rolling back ended (a RollbackOutcome, as JSON). */
  rollback: string | null;
  /**
   * How many compensating replays in a row ended without getting back the
   * rollbacks still to run; reset by one that does.
   */
  rollback_replays: number;
  /**
   * The schedule occurrence that started the run (a Schedule, as JSON);
   * null for a run started otherwise.
   */
  schedule: string | null;
  /**
   * 1 when the start can be delivered again (`admit`, a schedule's
   * occurrence), so removing the run leaves its key as a tombstone; 0 for
   * a `create`, whose key no one else has.
   */
  redeliverable: number;
  /**
   * How long the run is kept once it has ended, in milliseconds: after it
   * completed or was terminated, and after it errored. Resolved by the
   * binding when it was created (its own setting, or the binding's
   * default), and never changed.
   */
  success_retention_ms: number;
  error_retention_ms: number;
  /**
   * When the ended run is purged: its end plus its retention, written in
   * the transaction that wrote the end, and moved on with the run's clock
   * by a test's `advanceClock`, so it stays when it was on the wall
   * clock. Null while it hasn't ended, so no run that runs, waits, is
   * paused or rolls back is ever purged.
   */
  purge_at: number | null;
  /**
   * The run's execution: 1 when it is created. Its host is told it with
   * each notification (notifications.ts).
   */
  executions: number;
  /**
   * When the notifications the host hasn't taken are next handed to it:
   * set by the write that adds the first of them, put off after the host
   * failed, null once it has taken them all. Every alarm the run object
   * sets is brought forward to it (shared-alarm.ts).
   */
  notify_at: number | null;
  /** How many deliveries in a row the host failed: the backoff's count. */
  notify_failures: number;
  /**
   * The newest fence a pause, resume or terminate came with (run.ts,
   * `ControlFence`), or null before any did: a control with an older one
   * is ignored, so a late command can't undo a newer one.
   */
  control_fence: number | null;
}

/**
 * `running`: a `do` step's latest attempt is out, or was cut off.
 * `retrying`: its latest attempt failed, and the next is due at that
 * attempt's `retry_at`. `waiting`: a sleep or an event wait that hasn't
 * come to its outcome. `fatal`: a `do` step returned what it can't keep,
 * and the run ends with it; unlike `failed`, no replay hands it to the
 * definition.
 */
export type StepState =
  | "running"
  | "retrying"
  | "waiting"
  | "succeeded"
  | "failed"
  | "fatal";

/**
 * What kind of step a row is; part of its identity. A `rollback` row is
 * the rollback of the `do` step of the same name and count.
 */
export type StepType = "do" | "sleep" | "waitForEvent" | "rollback";

export interface StepRow extends Record<string, SqlStorageValue> {
  /** The order steps were first started in. */
  ordinal: number;
  type: StepType;
  name: string;
  occurrence: number;
  idempotency_key: string;
  state: StepState;
  /** The latest attempt, from 1; a sleep or a wait only ever has one. */
  attempt: number;
  value: string | null;
  error: string | null;
  /**
   * A sleep's or a wait's absolute deadline, journaled when the step was
   * first reached. Nothing a replay, an alarm or an event does moves it;
   * only `resume` does, by the time the run was paused (run.ts).
   */
  deadline: number | null;
  /** The event type a `waitForEvent` takes. */
  event_type: string | null;
  /** What a `waitForMatch` takes, as `eventMatchOf` journals it. */
  event_match: string | null;
  /**
   * A sleep's duration or a wait's timeout as first given, which every
   * replay must give again; null for `sleepUntil`.
   */
  duration_ms: number | null;
  /**
   * A `do` step's config as first given (config.ts), in milliseconds, its
   * sensitivity with it, which every replay must give again; null for a
   * sleep or a wait.
   */
  config: string | null;
  /** 1 when the step registered a rollback when it started. */
  has_rollback: number;
  /**
   * 1 when the step was called from inside another step's attempt: a
   * replay that returns that step's outcome never calls it again.
   */
  nested: number;
}

/**
 * How an attempt ended. `succeeded` / `failed`: its outcome is journaled
 * (a failure with a retry left has its `retry_at`). `timed_out`: it ran
 * past its deadline and failed as it did; whatever it answers later is
 * ignored. `superseded`: cut off, its activation over before it journaled
 * an outcome (the process died, the object was evicted, or a later
 * generation took over), and anything it came back with ignored: written
 * by its own activation as its answer or timeout came back, or, for one
 * with no end, in the write that claims the step's next attempt
 * (activation.ts, `#endCutOffIn`). One whose own activation saw
 * it run past its deadline is judged timed out, over this; every other
 * stays `superseded`, a cut-off, which spends none of the step's retries.
 */
export type AttemptEnd = "succeeded" | "failed" | "timed_out" | "superseded";

/**
 * How an activation ended. `settled`: it journaled the run's end.
 * `superseded`: a later generation took over. `suspended`: it reached a
 * wait that isn't due, or every step it had out was parked, and let go of
 * the run until its alarm. `paused`: a pause was asked for, and it let go
 * of the run once nothing it had out was still out. `faulted`: one of the engine's own storage
 * calls failed, and the watchdog alarm brings the run back. No end: the
 * process died, or the object was evicted.
 */
export type ActivationEnd =
  | "settled"
  | "superseded"
  | "suspended"
  | "paused"
  | "faulted";

export interface AttemptRow extends Record<string, SqlStorageValue> {
  ordinal: number;
  attempt: number;
  generation: number;
  started_at: number;
  /** When its timeout ends it: journaled before its callback is called. */
  deadline: number;
  ended_at: number | null;
  ended: AttemptEnd | null;
  /** What a failed or timed-out attempt threw, as error text. */
  error: string | null;
  /**
   * When the next attempt is due, for a failed attempt with a retry left:
   * an absolute time, journaled in the write that ended this one, and
   * never computed again.
   */
  retry_at: number | null;
}

export interface ActivationRow extends Record<string, SqlStorageValue> {
  generation: number;
  started_at: number;
  ended_at: number | null;
  ended: ActivationEnd | null;
}

export interface EventRow extends Record<string, SqlStorageValue> {
  /** The order the run accepted events in. */
  seq: number;
  type: string;
  /** The payload, as codec text. */
  payload: string;
  /** The sender's delivery key: the same key again is the same event. */
  key: string | null;
  /** What it was sent with, as `eventAttributesOf` keeps them. */
  attributes: string | null;
  accepted_at: number;
  /** The wait (its step's ordinal) that took the event. */
  consumed_by: number | null;
}

/** The whole journal, as plain data: what a run's recovery is read from. */
export interface Journal {
  run: RunRow;
  activations: ActivationRow[];
  steps: StepRow[];
  attempts: AttemptRow[];
  events: EventRow[];
}

/**
 * The order the outcome of the step `step` was journaled in among the
 * definition's own (`createSettledOrder`), or null: none journaled yet,
 * or not one of the definition's own steps, or journaled before outcomes
 * were numbered.
 */
export const readSettled = (
  sql: SqlStorage,
  step: { type: StepType; name: string; occurrence: number }
): number | null =>
  sql
    .exec<{ settled: number | null }>(
      "SELECT settled FROM steps WHERE type = ? AND name = ? AND occurrence = ?",
      step.type,
      step.name,
      step.occurrence
    )
    .toArray()[0]?.settled ?? null;

export const createJournal = (sql: SqlStorage): void => {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS run (
      singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
      schema INTEGER NOT NULL,
      run_uid TEXT NOT NULL,
      definition TEXT NOT NULL,
      version TEXT,
      fingerprint TEXT,
      instance_id TEXT NOT NULL,
      start_key TEXT NOT NULL,
      params TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'waiting', 'waitingForPause', 'paused', 'rollingBack', 'complete', 'errored', 'terminated')),
      generation INTEGER NOT NULL,
      execution_uid TEXT NOT NULL,
      paused_at INTEGER,
      lease_until INTEGER,
      wake_at INTEGER,
      event_count INTEGER NOT NULL DEFAULT 0,
      event_bytes INTEGER NOT NULL DEFAULT 0,
      stream_bytes INTEGER NOT NULL DEFAULT 0,
      output TEXT,
      error TEXT,
      ended_at INTEGER,
      rollback_trigger TEXT,
      rollback_end TEXT CHECK (rollback_end IN ('errored', 'terminated')),
      rollback TEXT,
      rollback_replays INTEGER NOT NULL DEFAULT 0,
      schedule TEXT,
      redeliverable INTEGER NOT NULL,
      success_retention_ms INTEGER NOT NULL,
      error_retention_ms INTEGER NOT NULL,
      purge_at INTEGER,
      executions INTEGER NOT NULL DEFAULT 1,
      notify_at INTEGER,
      notify_failures INTEGER NOT NULL DEFAULT 0,
      control_fence INTEGER
    );
    CREATE TABLE IF NOT EXISTS activations (
      generation INTEGER PRIMARY KEY,
      started_at INTEGER NOT NULL,
      ended_at INTEGER,
      ended TEXT CHECK (ended IN ('settled', 'superseded', 'suspended', 'paused', 'faulted'))
    );
    -- AUTOINCREMENT: an ordinal is never used again, so nothing a stale
    -- activation does by ordinal reaches another step's rows.
    CREATE TABLE IF NOT EXISTS steps (
      ordinal INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL CHECK (type IN ('do', 'sleep', 'waitForEvent', 'rollback')),
      name TEXT NOT NULL,
      occurrence INTEGER NOT NULL,
      idempotency_key TEXT NOT NULL,
      state TEXT NOT NULL CHECK (state IN ('running', 'retrying', 'waiting', 'succeeded', 'failed', 'fatal')),
      attempt INTEGER NOT NULL,
      value TEXT,
      error TEXT,
      deadline INTEGER,
      event_type TEXT,
      duration_ms INTEGER,
      event_match TEXT,
      config TEXT,
      has_rollback INTEGER NOT NULL DEFAULT 0,
      nested INTEGER NOT NULL DEFAULT 0,
      settled INTEGER,
      UNIQUE (type, name, occurrence)
    );
    CREATE TABLE IF NOT EXISTS attempts (
      ordinal INTEGER NOT NULL REFERENCES steps (ordinal),
      attempt INTEGER NOT NULL,
      generation INTEGER NOT NULL,
      started_at INTEGER NOT NULL,
      deadline INTEGER NOT NULL,
      ended_at INTEGER,
      ended TEXT CHECK (ended IN ('succeeded', 'failed', 'timed_out', 'superseded')),
      error TEXT,
      retry_at INTEGER,
      PRIMARY KEY (ordinal, attempt)
    );
    CREATE TABLE IF NOT EXISTS events (
      seq INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL,
      payload TEXT NOT NULL,
      key TEXT UNIQUE,
      accepted_at INTEGER NOT NULL,
      consumed_by INTEGER UNIQUE REFERENCES steps (ordinal),
      attributes TEXT,
      reserved INTEGER NOT NULL DEFAULT 0,
      sender TEXT
    );
    CREATE INDEX IF NOT EXISTS events_unconsumed
      ON events (type, seq) WHERE consumed_by IS NULL;
    ${senderIndex};
    -- Only the waits waiting now: the lookups by state stay a few rows
    -- deep however long the run's history grows.
    CREATE INDEX IF NOT EXISTS steps_waiting
      ON steps (type, event_type) WHERE state = 'waiting';
    CREATE INDEX IF NOT EXISTS steps_do_key
      ON steps (idempotency_key) WHERE type = 'do';
    -- The waits and retries a run suspended on: a handful at most.
    CREATE INDEX IF NOT EXISTS steps_pending
      ON steps (state) WHERE state IN ('waiting', 'retrying');
  `);
  createSettledOrder(sql);
  createStreamChunks(sql);
  createHistory(sql);
  createNotifications(sql);
};

/**
 * Whether this object has a journal: one that was only looked up (a status
 * of an instance that doesn't exist) keeps no tables.
 */
export const hasJournal = (sql: SqlStorage): boolean =>
  sql
    .exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'run'")
    .toArray().length > 0;

/**
 * The journal's tables, those that refer to others first, so dropping
 * them in this order never leaves a reference dangling.
 */
const journalTables = [
  "history",
  "notifications",
  "stream_chunks",
  "attempts",
  "events",
  "steps",
  "activations",
  "run",
];

/** Tables that aren't the journal's: SQLite's and the host's own. */
const internalTable = /^(?:sqlite_|_cf_)/u;

/**
 * Removes the run's journal (every table of it, its stream chunks and
 * history too) and, for a start that can be delivered again, leaves its
 * key as a tombstone, in the caller's transaction: there is never a moment
 * with neither. The tombstone holds the key and when it was left, nothing
 * else: no params, no outputs, nothing a deletion should have taken.
 * `null`: no tombstone (a `create`'s start, never delivered again).
 * Tombstones left before stay, each until it expires.
 */
export const removeJournal = (
  sql: SqlStorage,
  tombstone: { key: string; at: number } | null
): void => {
  const present = new Set(
    sql
      .exec<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table'"
      )
      .toArray()
      .map((table) => table.name)
      .filter((name) => !internalTable.test(name) && name !== "tombstones")
  );
  // Any table a later layout adds goes too, after the known ones.
  const order = [
    ...journalTables.filter((name) => present.has(name)),
    ...[...present].filter((name) => !journalTables.includes(name)),
  ];
  for (const name of order) {
    sql.exec(`DROP TABLE "${name.replaceAll('"', '""')}"`);
  }
  if (tombstone === null) {
    return;
  }
  sql.exec(
    "CREATE TABLE IF NOT EXISTS tombstones (start_key TEXT PRIMARY KEY, removed_at INTEGER NOT NULL)"
  );
  sql.exec(
    "INSERT OR REPLACE INTO tombstones (start_key, removed_at) VALUES (?, ?)",
    tombstone.key,
    tombstone.at
  );
};

/**
 * Starts the run's retention clock, in the transaction that wrote its end
 * (`ended_at` and the status it ended with): it is purged its retention
 * after that, the success retention for a run that completed or was
 * terminated, the error retention for one that errored, as on the
 * reference. Returns when, for the alarm set in the same turn.
 */
export const startRetentionIn = (sql: SqlStorage): number =>
  sql
    .exec<{ purge_at: number }>(
      "UPDATE run SET purge_at = ended_at + CASE status WHEN 'errored' THEN error_retention_ms ELSE success_retention_ms END RETURNING purge_at"
    )
    .one().purge_at;

const hasTombstones = (sql: SqlStorage): boolean =>
  sql
    .exec(
      "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'tombstones'"
    )
    .toArray().length > 0;

/**
 * Whether a run started under `key` was here and was removed after
 * `since`: a tombstone left at or before it has expired, and holds no
 * longer, whether or not it has been dropped yet.
 */
export const isTombstoned = (
  sql: SqlStorage,
  key: string,
  since: number
): boolean =>
  hasTombstones(sql) &&
  sql
    .exec(
      "SELECT 1 FROM tombstones WHERE start_key = ? AND removed_at > ?",
      key,
      since
    )
    .toArray().length > 0;

/**
 * When the oldest tombstone expires, `horizon` after it was left, or null
 * when there is none.
 */
export const nextTombstoneExpiry = (
  sql: SqlStorage,
  horizon: number
): number | null => {
  if (!hasTombstones(sql)) {
    return null;
  }
  const [oldest] = sql
    .exec<{ at: number | null }>("SELECT MIN(removed_at) AS at FROM tombstones")
    .toArray();
  return oldest?.at === null || oldest === undefined
    ? null
    : oldest.at + horizon;
};

/**
 * Drops the tombstones left at or before `since`, in the caller's
 * transaction, and the table once none is left. Returns when the oldest
 * left was left, or null when none is.
 */
export const expireTombstones = (
  sql: SqlStorage,
  since: number
): number | null => {
  if (!hasTombstones(sql)) {
    return null;
  }
  sql.exec("DELETE FROM tombstones WHERE removed_at <= ?", since);
  const [oldest] = sql
    .exec<{ at: number | null }>("SELECT MIN(removed_at) AS at FROM tombstones")
    .toArray();
  if (oldest?.at === null || oldest === undefined) {
    sql.exec("DROP TABLE tombstones");
    return null;
  }
  return oldest.at;
};

/** Whether the object holds a run's journal in the layout this engine reads. */
export const hasCurrentJournal = (sql: SqlStorage): boolean =>
  hasJournal(sql) && storedSchema(sql) === journalSchemaVersion;

/**
 * When the run's notifications are next due for its host, or null when it
 * has taken them all, or there is no run, or one of a layout this engine
 * doesn't read (which notifies no one).
 */
export const notifyDue = (sql: SqlStorage): number | null => {
  if (!hasCurrentJournal(sql)) {
    return null;
  }
  return sql
    .exec<{ notify_at: number | null }>("SELECT notify_at FROM run")
    .one().notify_at;
};

/**
 * Who holds the run and where it is, for a fence: checked several times a
 * step, so without the run's params and output. Undefined once the run is
 * deleted, its tables with it. For an activation, whose run `readRun` read.
 */
export const readFence = (
  sql: SqlStorage
): Pick<RunRow, "generation" | "run_uid" | "status"> | undefined =>
  hasJournal(sql)
    ? sql
        .exec<Pick<RunRow, "generation" | "run_uid" | "status">>(
          "SELECT generation, run_uid, status FROM run"
        )
        .toArray()[0]
    : undefined;

export const readRun = (sql: SqlStorage): RunRow | undefined => {
  // A run deleted (its tables with it) is no run: a stale activation of it
  // reads that, and is fenced, rather than fail on a missing table.
  if (!hasJournal(sql)) {
    return undefined;
  }
  // The version first, on its own: another layout's columns may not be
  // the ones read below.
  const schema = storedSchema(sql);
  if (schema === undefined) {
    return undefined;
  }
  if (schema !== journalSchemaVersion) {
    // Outside what this engine reads (`journalSchemaVersion`).
    throw new JournalSchemaError(
      `This run's journal has schema ${String(schema)}, where this engine reads only schema ${journalSchemaVersion}`
    );
  }
  return sql
    .exec<RunRow>(
      "SELECT schema, run_uid, definition, version, fingerprint, instance_id, start_key, params, created_at, status, generation, execution_uid, paused_at, lease_until, wake_at, event_count, event_bytes, stream_bytes, output, error, ended_at, rollback_trigger, rollback_end, rollback, rollback_replays, schedule, redeliverable, success_retention_ms, error_retention_ms, purge_at, executions, notify_at, notify_failures, control_fence FROM run"
    )
    .toArray()[0];
};

const stepColumns =
  "ordinal, type, name, occurrence, idempotency_key, state, attempt, value, error, deadline, event_type, event_match, duration_ms, config, has_rollback, nested";

export const readStep = (
  sql: SqlStorage,
  step: { type: StepType; name: string; occurrence: number }
): StepRow | undefined =>
  sql
    .exec<StepRow>(
      `SELECT ${stepColumns} FROM steps WHERE type = ? AND name = ? AND occurrence = ?`,
      step.type,
      step.name,
      step.occurrence
    )
    .toArray()[0];

// A parent retry reaches its own children again. New children take a fresh
// slot among all steps of that name, even when parents run side by side.
export const nestedOccurrence = (
  sql: SqlStorage,
  key: string,
  name: string,
  reserved: number
): number =>
  sql
    .exec<{ occurrence: number }>(
      `SELECT COALESCE(
       (SELECT occurrence FROM steps WHERE type = 'do' AND idempotency_key = ?),
       (SELECT MAX(?, COALESCE(MAX(occurrence), 0)) + 1 FROM steps WHERE type = 'do' AND name = ?)
     ) AS occurrence`,
      key,
      reserved,
      name
    )
    .one().occurrence;

const attemptColumns =
  "ordinal, attempt, generation, started_at, deadline, ended_at, ended, error, retry_at";

/** An attempt at a `do` step. */
export const readAttempt = (
  sql: SqlStorage,
  ordinal: number,
  attempt: number
): AttemptRow | undefined =>
  sql
    .exec<AttemptRow>(
      `SELECT ${attemptColumns} FROM attempts WHERE ordinal = ? AND attempt = ?`,
      ordinal,
      attempt
    )
    .toArray()[0];

/**
 * How the attempts at the step `ordinal` before attempt `before` ended:
 * how many failed or timed out, which the step's retries count, and how
 * many were cut off (`superseded`), which `maxCutOffs` bounds
 * (activation.ts).
 */
export const readAttemptEnds = (
  sql: SqlStorage,
  ordinal: number,
  before: number
): { failed: number; cutOff: number } =>
  sql
    .exec<{ failed: number; cutOff: number }>(
      "SELECT COUNT(*) FILTER (WHERE ended IN ('failed', 'timed_out')) AS failed, COUNT(*) FILTER (WHERE ended = 'superseded') AS cutOff FROM attempts WHERE ordinal = ? AND attempt < ?",
      ordinal,
      before
    )
    .one();

/**
 * What holds a `do` step's attempt while it may still act: the generation
 * of the activation that claimed it, and its deadline. Only the step's
 * latest attempt, not yet ended, of an activation that still holds the
 * run and hasn't ended, has one.
 */
export interface AttemptLease {
  readonly generation: number;
  readonly deadline: number;
}

/**
 * The lease of attempt `attempt` at the `do` step whose idempotency key is
 * `key`, if it still holds: none once the attempt has ended (its outcome
 * journaled, timed out, or superseded), once a newer attempt was claimed,
 * and once its activation is over or the run has been taken over (a
 * command, a newer activation, its deletion).
 */
export const readAttemptLease = (
  sql: SqlStorage,
  key: string,
  attempt: number
): AttemptLease | undefined =>
  sql
    .exec<{ generation: number; deadline: number }>(
      `SELECT attempts.generation AS generation, attempts.deadline AS deadline
       FROM steps
       JOIN attempts ON attempts.ordinal = steps.ordinal
         AND attempts.attempt = steps.attempt
       JOIN run ON run.generation = attempts.generation AND run.schema = ?
       JOIN activations ON activations.generation = attempts.generation
       WHERE steps.idempotency_key = ? AND steps.type = 'do'
         AND steps.state = 'running' AND steps.attempt = ?
         AND attempts.ended_at IS NULL AND activations.ended_at IS NULL`,
      journalSchemaVersion,
      key,
      attempt
    )
    .toArray()[0];

/** The run's generation now: the activation that holds it, if one does. */
export const readGeneration = (sql: SqlStorage): number | undefined =>
  sql.exec<{ generation: number }>("SELECT generation FROM run").toArray()[0]
    ?.generation;

/**
 * The newest generation none of whose attempts holds a lease any more
 * (`readAttemptLease`), whatever its code still does: the run's
 * generation once no activation of it is open (it suspended, paused or
 * ended, or a command took the run, leaving it none), one less while one
 * is. It never goes back: a generation only grows, and an activation over
 * never opens again. An activation that died is open until another takes
 * the run over: only the watchdog tells a dead one from a slow one.
 */
export const readGenerationOver = (sql: SqlStorage): number | undefined => {
  const [row] = sql
    .exec<{ generation: number; open: number }>(
      "SELECT generation, EXISTS (SELECT 1 FROM activations WHERE activations.generation = run.generation AND activations.ended_at IS NULL) AS open FROM run"
    )
    .toArray();
  return row === undefined ? undefined : row.generation - row.open;
};

const eventColumns =
  "seq, type, payload, key, attributes, accepted_at, consumed_by";

/** The event a wait took, if it took one. */
export const readConsumedEvent = (
  sql: SqlStorage,
  ordinal: number
): EventRow | undefined =>
  sql
    .exec<EventRow>(
      `SELECT ${eventColumns} FROM events WHERE consumed_by = ?`,
      ordinal
    )
    .toArray()[0];

/**
 * The oldest event of `type` no wait has taken, if the run accepted it
 * before `deadline`: the one a wait with that deadline takes. Events are
 * taken in the order they were accepted, so when the oldest came too late
 * none can be on time; reading just that one keeps the lookup one index
 * row deep, however many events wait behind it.
 */
export const readNextEvent = (
  sql: SqlStorage,
  type: string,
  deadline: number
): EventRow | undefined => {
  const [oldest] = sql
    .exec<EventRow>(
      `SELECT ${eventColumns} FROM events WHERE type = ? AND consumed_by IS NULL ORDER BY seq LIMIT 1`,
      type
    )
    .toArray();
  return oldest !== undefined && oldest.accepted_at < deadline
    ? oldest
    : undefined;
};

/**
 * The oldest event no wait has taken that matches any entry of `match`
 * (identity.ts, `eventMatches`), if the run accepted it before
 * `deadline`: the one a `waitForMatch` with that deadline takes. The query
 * narrows by type alone, one bound value per distinct type (16 at most,
 * well within SQLite's bound-parameter limit however many attributes the
 * entries name); the attributes are compared as the rows are read, in the
 * order the run accepted them, stopping at the first that matches.
 */
export const readMatchingEvent = (
  sql: SqlStorage,
  match: readonly JournaledMatch[],
  deadline: number
): EventRow | undefined => {
  const types = [...new Set(match.map((entry) => entry.type))];
  const rows = sql.exec<Pick<EventRow, "seq" | "type" | "attributes">>(
    `SELECT seq, type, attributes FROM events WHERE consumed_by IS NULL AND accepted_at < ? AND type IN (${types.map(() => "?").join(", ")}) ORDER BY seq`,
    deadline,
    ...types
  );
  for (const row of rows) {
    if (eventMatches(match, row.type, row.attributes)) {
      return sql
        .exec<EventRow>(
          `SELECT ${eventColumns} FROM events WHERE seq = ?`,
          row.seq
        )
        .one();
    }
  }
  return undefined;
};

/** A step whose rollback is still to run, or ended the rolling back. */
export interface RollbackItem extends Record<string, SqlStorageValue> {
  /** The step's own ordinal, name, count and key. */
  ordinal: number;
  name: string;
  occurrence: number;
  idempotency_key: string;
  /** Its rollback's row's state; null if its rollback hasn't started. */
  rollback_state: StepState | null;
  rollback_error: string | null;
}

/**
 * The rollbacks still to run, in the order they run: every `do` step that
 * registered one when it started (whether it succeeded, failed or never
 * answered), latest started first, but those whose rollback succeeded.
 */
export const readRollbackWorklist = (sql: SqlStorage): RollbackItem[] =>
  sql
    .exec<RollbackItem>(
      "SELECT f.ordinal, f.name, f.occurrence, f.idempotency_key, r.state AS rollback_state, r.error AS rollback_error FROM steps AS f LEFT JOIN steps AS r ON r.type = 'rollback' AND r.name = f.name AND r.occurrence = f.occurrence WHERE f.type = 'do' AND f.has_rollback = 1 AND (r.state IS NULL OR r.state <> 'succeeded') ORDER BY f.ordinal DESC"
    )
    .toArray();

export const readJournal = (sql: SqlStorage): Journal | undefined => {
  const run = readRun(sql);
  if (run === undefined) {
    return undefined;
  }
  return {
    run,
    activations: sql
      .exec<ActivationRow>(
        "SELECT generation, started_at, ended_at, ended FROM activations ORDER BY generation"
      )
      .toArray(),
    steps: sql
      .exec<StepRow>(`SELECT ${stepColumns} FROM steps ORDER BY ordinal`)
      .toArray(),
    attempts: sql
      .exec<AttemptRow>(
        `SELECT ${attemptColumns} FROM attempts ORDER BY ordinal, attempt`
      )
      .toArray(),
    events: sql
      .exec<EventRow>(`SELECT ${eventColumns} FROM events ORDER BY seq`)
      .toArray(),
  };
};
