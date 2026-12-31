import { actorOf, auditProvenanceMaxItems } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { StoreId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { cascadeJobMaxRecords } from "@grasp-os/shared/store-limits";
import { commitMaxCascade, dataErrors } from "@grasp-os/shared/stores";
import {
  and,
  asc,
  count,
  eq,
  isNotNull,
  isNull,
  lte,
  min,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import {
  cascadeJobs,
  cascadeMembers,
  recordRefs,
} from "../db/data-store/schema.ts";
import type { records } from "../db/data-store/schema.ts";
import { recordChangesIn, storedActorOf } from "./changes.ts";
import type { ChangeInput } from "./changes.ts";
import { fieldsOf, keyOf, storedText } from "./staged-records.ts";
import type { Staged } from "./staged-records.ts";
import { keepStoreEvent } from "./store-events.ts";

// The deletions that follow a commit's own: every record that refers to a
// deleted one through fields declared `onDelete: "cascade"`. A few go in
// the commit itself; past `commitMaxCascade` they become a cascade job,
// planned and recorded with the commit, whose batches the store's alarm
// deletes after it.

/** A record a cascade job deletes. */
interface CascadeMember {
  readonly tableId: string;
  readonly recordId: string;
}

/** A cascade past one commit's bound, as its commit plans it (`cascade`). */
export interface CascadePlan {
  /** The first record the commit itself deleted. */
  readonly root: CascadeMember;
  /** Every record it deletes, the commit's own deletions included, by key. */
  readonly members: ReadonlyMap<string, CascadeMember>;
}

/** Who starts a cascade job, from which commit, and when. */
interface CascadeStart {
  readonly receiptId: string;
  readonly principal: string;
  /**
   * The resource the commit came through, as its receipt's scope names it:
   * the App whose release committed, or the consumer that called.
   */
  readonly resourceId: string | null;
  /** The workflow run the commit was made in, if any. */
  readonly runId: string | null;
  /** Who made the commit: whom its deletions' change history names. */
  readonly actor: AuditActor;
  readonly now: number;
}

/** A cascade job's row. */
type CascadeJob = typeof cascadeJobs.$inferSelect;

/** A member of a cascade batch, with its record's owner; null once gone. */
interface CascadeBatchMember extends Record<string, SqlStorageValue> {
  tableId: string;
  recordId: string;
  ownerId: string | null;
}

/**
 * The records whose deletion follows that of record `target` (each refers
 * to it through fields that all say `onDelete: "cascade"`), past `after`
 * in the order of their IDs. Read from an index alone.
 */
export const cascadingInto = (
  db: DrizzleSqliteDODatabase,
  target: { tableId: string; recordId: string },
  after?: { tableId: string; recordId: string }
) =>
  db
    .select({ tableId: recordRefs.tableId, recordId: recordRefs.recordId })
    .from(recordRefs)
    .where(
      and(
        eq(recordRefs.toTableId, target.tableId),
        eq(recordRefs.toRecordId, target.recordId),
        eq(recordRefs.cascade, true),
        after === undefined
          ? undefined
          : sql`(${recordRefs.tableId}, ${recordRefs.recordId}) > (${after.tableId}, ${after.recordId})`
      )
    );

/**
 * Whom a cascade job's events name: the person its commit was made for,
 * one of Grasp's staff named so, as the commit's `actor` named them. A
 * teammate acts in its own name, never its owner's, who did nothing.
 */
const cascadeActorOf = (principal: string, actor: AuditActor): AuditActor =>
  actor.type === "teammate"
    ? actor
    : actorOf({ userId: principal, staff: actor.type === "staff" });

/**
 * Whether another record refers to cascade member `m`, as SQL: a member
 * that is no leaf yet (`#batchOf`).
 */
const referredSql = `EXISTS (SELECT 1 FROM sdk_record_refs r
  WHERE r.to_table_id = m.table_id AND r.to_record_id = m.record_id
    AND NOT (r.table_id = m.table_id AND r.record_id = m.record_id))`;

/**
 * The stored record a cascade batch deletes, as far as a deletion reads
 * it (host.ts, `#flush`; file-host.ts, `index`): that it is there, and
 * whose it is. Its document is never loaded, and a deletion never reads it.
 */
const deletedBase = (
  tableId: string,
  recordId: string,
  ownerId: string
): typeof records.$inferSelect => ({
  tableId,
  recordId,
  ownerId,
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  valueJson: "{}",
  schemaHash: "",
});

/**
 * The fewest leaves a cascade batch takes alone: below it, the batch is
 * filled up by cutting cycles and chains (`#batchOf`).
 */
const cascadeLeavesAtLeast = 25;

/** How long one alarm goes on deleting cascade jobs' batches. */
const cascadeBudgetMs = 5000;

/**
 * The most cascade batches one alarm deletes: the alarm comes again at
 * once for the rest, so other work (the outbox, the sweeps) is never held
 * up for long.
 */
const cascadeBatchesPerAlarm = 10;

/**
 * How often in a row a cascade job's batch may fail before the job fails:
 * audited (`store.cascade_failed`), set aside while the store's other jobs
 * go on, and tried again `cascadeFailedRetryMs` later (never, for a job
 * whose commit's actor no longer reads: `#failed`). Its records stay
 * deleting meanwhile: a batch may have cut references among them
 * (`#batchOf`), which only finishing the job makes whole again.
 */
const cascadeJobMaxAttempts = 3;

/** Most referring records a cascade job's plan reads at a time. */
const cascadePlanPage = 1000;

/** How long a failed cascade job is set aside before it is tried again. */
const cascadeFailedRetryMs = 24 * 60 * 60 * 1000;

/** What the cascades use of the store's host. */
interface CascadeHost {
  /** The ID of the store the object holds. */
  readonly storeId: () => StoreId;
  /** The name of the store's table `tableId`, for what a refusal says. */
  readonly tableName: (tableId: string) => string;
  /**
   * Deletes `deleted` for `principal` as a commit deletes: the records,
   * their references and their files, with the live queries told.
   */
  readonly deleteRecords: (
    deleted: readonly Staged[],
    principal: string
  ) => void;
}

/** A store's cascading deletions. */
export class Cascades {
  readonly #storage: DurableObjectStorage;
  readonly #db: DrizzleSqliteDODatabase;
  readonly #host: CascadeHost;

  constructor(
    storage: DurableObjectStorage,
    db: DrizzleSqliteDODatabase,
    host: CascadeHost
  ) {
    this.#storage = storage;
    this.#db = db;
    this.#host = host;
  }

  /**
   * Deletes, with the records `staged` deletes, every record that refers to
   * one of them through fields that all say `onDelete: "cascade"`, and so
   * on from those, as the schema each was written under declared it
   * (`sdk_record_refs`). The policy is the schema's, declared by the App's
   * builders: it deletes a referring record whatever the writer could
   * write, as the record it refers to is gone. A referring record this
   * commit writes itself is left to its write: if it still refers to a
   * deleted record, the commit is refused as restrict refuses it
   * (host.ts, `#indexReferences`).
   *
   * At most `commitMaxCascade` records in the commit itself. Past that,
   * the commit deletes nothing: its deletions, and everything they reach,
   * are planned as a cascade job instead (`#plan`), which the
   * store's alarm deletes after the commit, in batches. Answers the plan,
   * if there is one. A `preview` plans none: past the bound, its
   * deletions are left pending, as its commit leaves them at once.
   */
  cascade(
    staged: Map<string, Staged>,
    stage: (table: string, tableId: string, recordId: string) => Staged,
    preview: boolean
  ): CascadePlan | undefined {
    const pending = [...staged.values()].filter(
      ({ base, fields }) => base !== undefined && fields === null
    );
    const added: string[] = [];
    let cascaded = 0;
    for (let gone = pending.pop(); gone !== undefined; gone = pending.pop()) {
      // One more than the bound has room for is enough to plan a job: no
      // more is read here. (Records already staged are among them, but
      // are never more than the commit's own writes and what it cascaded.)
      const referring = cascadingInto(this.#db, gone)
        .limit(commitMaxCascade - cascaded + staged.size + 1)
        .all();
      for (const { tableId, recordId } of referring) {
        const key = keyOf(tableId, recordId);
        if (staged.has(key)) {
          continue;
        }
        cascaded += 1;
        if (cascaded > commitMaxCascade) {
          // What this commit cascaded so far is the job's now.
          for (const staging of added) {
            staged.delete(staging);
          }
          if (preview) {
            // A preview plans no job: it shows what its commit leaves at
            // once, the deletions pending, their records as they are. A
            // record a job is deleting already is refused, as its commit's
            // plan refuses it (`#plan`).
            const deletions = [...staged.values()].filter(
              (entry) => entry.base !== undefined && entry.fields === null
            );
            this.requireNotDeleting(deletions);
            for (const entry of deletions) {
              if (entry.base !== undefined) {
                entry.fields = fieldsOf(entry.base);
              }
            }
            return undefined;
          }
          return this.#plan(staged);
        }
        const entry = stage(this.#host.tableName(tableId), tableId, recordId);
        entry.fields = null;
        entry.cascaded = true;
        added.push(key);
        pending.push(entry);
      }
    }
    return undefined;
  }

  /**
   * The cascade job of a commit whose deletions reach more than one
   * commit may delete (`cascade`): those deletions (taken back from the
   * commit, which leaves them where they are), and every record they
   * reach through cascading references, at every level, read in this
   * transaction. Past `cascadeJobMaxRecords` in all, refused
   * (`data.cascade_limit`); a record another job is deleting already,
   * refused too (`data.deleting`). A referring record the commit writes
   * itself is no member: if it still refers to one once written, the
   * commit is refused (`requireClosed`). Nothing is written here.
   */
  #plan(staged: Map<string, Staged>): CascadePlan {
    const members = new Map<string, CascadeMember>();
    const pending: CascadeMember[] = [];
    const add = (member: CascadeMember): void => {
      const key = keyOf(member.tableId, member.recordId);
      if (members.has(key)) {
        return;
      }
      if (this.isDeleting(member.tableId, member.recordId)) {
        throw dataErrors.create("data.deleting");
      }
      members.set(key, member);
      if (members.size > cascadeJobMaxRecords) {
        throw dataErrors.create("data.cascade_limit", {
          limit: cascadeJobMaxRecords,
        });
      }
      pending.push(member);
    };
    let root: CascadeMember | undefined;
    for (const entry of staged.values()) {
      if (entry.base !== undefined && entry.fields === null) {
        // Deleted by the job instead, after the commit: the commit leaves
        // the record as it was.
        entry.fields = fieldsOf(entry.base);
        const member = { tableId: entry.tableId, recordId: entry.recordId };
        root ??= member;
        add(member);
      }
    }
    if (root === undefined) {
      throw new Error("A cascade job planned without a deletion");
    }
    for (let gone = pending.pop(); gone !== undefined; gone = pending.pop()) {
      // Every record referring to it, a page at a time in the order of
      // their IDs: records the job has already are skipped, never counted
      // against a page, so none it still needs is missed. Past the bound,
      // `add` refuses at once.
      let after: { tableId: string; recordId: string } | undefined;
      for (;;) {
        const referring = cascadingInto(this.#db, gone, after)
          .orderBy(asc(recordRefs.tableId), asc(recordRefs.recordId))
          .limit(cascadePlanPage)
          .all();
        for (const { tableId, recordId } of referring) {
          // Left to the commit's own write (`requireClosed`).
          const written = staged.get(keyOf(tableId, recordId));
          if (written !== undefined && written.fields !== null) {
            continue;
          }
          add({ tableId, recordId });
        }
        after = referring.at(-1);
        if (referring.length < cascadePlanPage) {
          break;
        }
      }
    }
    return { root, members };
  }

  /**
   * Refuses (`data.referenced`, naming nothing, as a cascaded restrict is)
   * the cascade job `jobId` if a record outside it refers to any of its
   * members, after the commit's own writes (call it inside the commit's
   * transaction, after host.ts's `#indexReferences` and `start`, whose
   * writes the refusal rolls back): a restricting reference, or a
   * cascading one the commit's own write kept. So the job never meets a
   * reference it can't delete, and nothing is deleted at all.
   */
  requireClosed(jobId: string): void {
    // The first reference into the job from a record outside it, if any:
    // at most one row read, whatever the job's size.
    const outsider = this.#storage.sql
      .exec(
        `SELECT 1 FROM sdk_cascade_members m
         JOIN sdk_record_refs r
           ON r.to_table_id = m.table_id AND r.to_record_id = m.record_id
         WHERE m.job_id = ?
           AND NOT EXISTS (SELECT 1 FROM sdk_cascade_members o
             WHERE o.job_id = m.job_id
               AND o.table_id = r.table_id AND o.record_id = r.record_id)
         LIMIT 1`,
        jobId
      )
      .toArray();
    if (outsider.length > 0) {
      throw dataErrors.create("data.referenced");
    }
  }

  /**
   * Records `plan` as a cascade job of the commit holding receipt
   * `receiptId` (call it inside the commit's transaction): the job, every
   * member, and its `store.cascade_started` event. Answers the job's ID.
   * The alarm deletes its members after the commit (`run`).
   */
  start(
    plan: CascadePlan,
    { receiptId, principal, resourceId, runId, actor, now }: CascadeStart
  ): string {
    const jobId = crypto.randomUUID();
    this.#db
      .insert(cascadeJobs)
      .values({
        jobId,
        receiptId,
        principal,
        resourceId,
        runId,
        actor: JSON.stringify(actor),
        rootTableId: plan.root.tableId,
        rootRecordId: plan.root.recordId,
        planned: plan.members.size,
        createdAt: now,
      })
      .run();
    for (const { tableId, recordId } of plan.members.values()) {
      this.#db
        .insert(cascadeMembers)
        .values({ tableId, recordId, jobId })
        .run();
    }
    this.#event("store.cascade_started", cascadeActorOf(principal, actor), {
      job: jobId,
      table: this.#host.tableName(plan.root.tableId),
      id: plan.root.recordId,
      members: plan.members.size,
      app: resourceId,
      run: runId,
    });
    return jobId;
  }

  /**
   * Records a cascade job's audit event, `action` by `by`
   * (`cascadeActorOf`), in the transaction the caller runs: handed to core
   * with the store's other events (`FileHost.flushEvents`). Identifiers
   * and counts only.
   */
  #event(
    action: string,
    by: AuditActor,
    detail: Record<string, string | number | null>,
    provenance: readonly string[] = []
  ): void {
    keepStoreEvent(this.#db, by, action, {
      target: { type: "store", id: this.#host.storeId() },
      detail,
      provenance,
    });
  }

  /**
   * The cascade job whose batch is next: unfinished, and not failed (or
   * set aside long enough, `cascadeFailedRetryMs`), the
   * one whose batches failed least first, then the oldest; none of
   * `skipped`. So a job whose batches keep failing goes behind the others,
   * which go on.
   */
  #next(skipped: ReadonlySet<string>): CascadeJob | undefined {
    return this.#db
      .select()
      .from(cascadeJobs)
      .where(
        and(
          isNull(cascadeJobs.finishedAt),
          or(
            isNull(cascadeJobs.failedAt),
            lte(cascadeJobs.failedAt, Date.now() - cascadeFailedRetryMs)
          ),
          notInArray(cascadeJobs.jobId, [...skipped])
        )
      )
      .orderBy(asc(cascadeJobs.attempts), asc(cascadeJobs.createdAt))
      .limit(1)
      .get();
  }

  /**
   * The next members of `job` to delete, at most `commitMaxCascade`: those
   * no remaining record refers to, so the records referring to a member go
   * before it, the root last, and a reader never meets a reference to a
   * record that's gone. Only their IDs and owners are read.
   *
   * Members that refer to each other in a cycle are never such leaves, and
   * a long chain has one at a time. So when fewer than
   * `cascadeLeavesAtLeast` are found, the batch is filled up with other
   * members, picked at random, and the references other members of the
   * job hold to them are dropped, so they are leaves too: a cycle or chain
   * of any length is cut into many, each ending in a leaf, and goes a
   * batch at a time. Nothing outside the job refers to a member
   * (`requireClosed`, and new references to one are refused), so
   * only members still due for deletion can meet a reference to a record
   * that's gone: records already deleting (`data.deleting`), deleted in a
   * later batch.
   */
  #batchOf(job: CascadeJob): {
    members: CascadeBatchMember[];
    cut: number;
  } {
    const leaves = this.#storage.sql
      .exec<CascadeBatchMember>(
        `SELECT m.table_id AS tableId, m.record_id AS recordId,
           rec.owner_id AS ownerId
         FROM sdk_cascade_members m
         LEFT JOIN sdk_records rec
           ON rec.table_id = m.table_id AND rec.record_id = m.record_id
         WHERE m.job_id = ? AND NOT ${referredSql}
         LIMIT ?`,
        job.jobId,
        commitMaxCascade
      )
      .toArray();
    if (leaves.length >= cascadeLeavesAtLeast) {
      return { members: leaves, cut: 0 };
    }
    const cut = this.#storage.sql
      .exec<CascadeBatchMember>(
        `SELECT m.table_id AS tableId, m.record_id AS recordId,
           rec.owner_id AS ownerId
         FROM sdk_cascade_members m
         LEFT JOIN sdk_records rec
           ON rec.table_id = m.table_id AND rec.record_id = m.record_id
         WHERE m.job_id = ? AND ${referredSql}
         ORDER BY random()
         LIMIT ?`,
        job.jobId,
        commitMaxCascade - leaves.length
      )
      .toArray();
    for (const { tableId, recordId } of cut) {
      this.#storage.sql.exec(
        `DELETE FROM sdk_record_refs
         WHERE to_table_id = ? AND to_record_id = ?
           AND EXISTS (SELECT 1 FROM sdk_cascade_members o
             WHERE o.job_id = ?
               AND o.table_id = sdk_record_refs.table_id
               AND o.record_id = sdk_record_refs.record_id)`,
        tableId,
        recordId,
        job.jobId
      );
    }
    // The cut first: the batch deletes all of them, whatever its deadline.
    return { members: [...cut, ...leaves], cut: cut.length };
  }

  /**
   * Deletes the next batch of cascade job `job` (`#batchOf`), in
   * one transaction, stopping early once `deadline` passes with some of it
   * deleted. Each record goes as a commit's deletion goes (host.ts, `#flush`,
   * its references, its files), its member row with it; `store.cascade_batch`
   * events name them, per table and owner, at most `auditProvenanceMaxItems`
   * an event. The job finishes with its last member; a batch done clears its
   * failures. A throw changes nothing: the transaction rolls back. A job
   * whose commit's actor this release can't read (`storedActorOf`) is refused
   * before anything is read or written: its deletions would name nobody, or
   * somebody else, in the history.
   */
  #deleteBatch(job: CascadeJob, deadline: number): void {
    const actor = storedActorOf(job.actor);
    if (actor === undefined) {
      throw new Error("A cascade job's actor is in a format no longer read");
    }
    const by = cascadeActorOf(job.principal, actor);
    this.#storage.transactionSync((): void => {
      const deleted: Staged[] = [];
      const batch = this.#batchOf(job);
      for (const [
        at,
        { tableId, recordId, ownerId },
      ] of batch.members.entries()) {
        // Never before the cut members are gone: what refers to them no
        // longer says so in the index (`#batchOf`).
        if (at >= batch.cut && deleted.length > 0 && Date.now() >= deadline) {
          break;
        }
        if (ownerId !== null) {
          deleted.push({
            table: this.#host.tableName(tableId),
            tableId,
            recordId,
            // A deletion reads no more of the record than that it is there
            // and whose it is: its document is never loaded.
            base: deletedBase(tableId, recordId, ownerId),
            fields: null,
            cascaded: true,
          });
        }
        this.#db
          .delete(cascadeMembers)
          .where(
            and(
              eq(cascadeMembers.tableId, tableId),
              eq(cascadeMembers.recordId, recordId)
            )
          )
          .run();
      }
      this.#host.deleteRecords(deleted, job.principal);
      this.#batchEvents(job, by, deleted);
      // In the history too, as the commit's actor's: a deletion that never
      // read the record's fields keeps none of them.
      recordChangesIn(
        this.#db,
        deleted.map(({ tableId, table, recordId }): ChangeInput => ({
          tableId,
          tableName: table,
          recordId,
          before: {},
          after: null,
          unread: true,
          sensitive: false,
        })),
        {
          source: "cascade",
          actor,
          principal: job.principal,
          commit: null,
        },
        Date.now()
      );
      const done = job.deleted + deleted.length;
      const left = this.#db
        .select({ one: sql`1` })
        .from(cascadeMembers)
        .where(eq(cascadeMembers.jobId, job.jobId))
        .get();
      this.#db
        .update(cascadeJobs)
        .set({
          deleted: done,
          attempts: 0,
          failedAt: null,
          ...(left === undefined ? { finishedAt: Date.now() } : {}),
        })
        .where(eq(cascadeJobs.jobId, job.jobId))
        .run();
      if (left === undefined) {
        this.#event("store.cascade_finished", by, {
          job: job.jobId,
          deleted: done,
          app: job.resourceId,
          run: job.runId,
        });
      }
    });
  }

  /**
   * The `store.cascade_batch` events of `deleted`, a batch of `job`: one
   * per table and owner, each naming at most `auditProvenanceMaxItems`
   * records.
   */
  #batchEvents(
    job: CascadeJob,
    by: AuditActor,
    deleted: readonly Staged[]
  ): void {
    const groups = new Map<
      string,
      { table: string; owner: string; ids: string[] }
    >();
    for (const { table, recordId, base } of deleted) {
      const owner = base?.ownerId ?? "";
      const key = `${table}\u0000${owner}`;
      const group = groups.get(key) ?? { table, owner, ids: [] };
      group.ids.push(recordId);
      groups.set(key, group);
    }
    for (const { table, owner, ids } of groups.values()) {
      for (let at = 0; at < ids.length; at += auditProvenanceMaxItems) {
        const named = ids.slice(at, at + auditProvenanceMaxItems);
        this.#event(
          "store.cascade_batch",
          by,
          {
            job: job.jobId,
            table,
            owner,
            count: named.length,
            app: job.resourceId,
            run: job.runId,
          },
          named
        );
      }
    }
  }

  /**
   * Counts a failed batch of `job`, in a transaction of its own (the
   * batch's rolled back). Its `cascadeJobMaxAttempts`th in a row fails the
   * job, audited (`store.cascade_failed`, with how far it got): set aside,
   * its records still deleting, and tried again `cascadeFailedRetryMs`
   * later. Its members are never released: references among them may have
   * been cut (`#batchOf`), and records written again would then
   * disagree with the index.
   *
   * A job whose commit's actor this release can't read (`storedActorOf`)
   * fails every batch alike, as no later try changes: it is set aside for
   * good (`finishedAt`, with `stopped` in its event), and by the platform,
   * as its event says, naming no one the commit may not have been. Its
   * records stay deleting until a person decides whose deletion finishes
   * them, or the store is deleted.
   */
  #failed(job: CascadeJob): void {
    const actor = storedActorOf(job.actor);
    const by: AuditActor =
      actor === undefined
        ? { type: "system" }
        : cascadeActorOf(job.principal, actor);
    this.#storage.transactionSync(() => {
      const attempts = job.attempts + 1;
      const failing = attempts >= cascadeJobMaxAttempts;
      const stopped = failing && actor === undefined;
      const now = Date.now();
      this.#db
        .update(cascadeJobs)
        .set({
          attempts,
          ...(failing ? { failedAt: now } : {}),
          ...(stopped ? { finishedAt: now } : {}),
        })
        .where(eq(cascadeJobs.jobId, job.jobId))
        .run();
      if (!failing) {
        return;
      }
      const left = this.#db
        .select({ count: count() })
        .from(cascadeMembers)
        .where(eq(cascadeMembers.jobId, job.jobId))
        .get();
      this.#event("store.cascade_failed", by, {
        job: job.jobId,
        table: this.#host.tableName(job.rootTableId),
        id: job.rootRecordId,
        deleted: job.deleted,
        left: left?.count ?? 0,
        app: job.resourceId,
        run: job.runId,
        ...(stopped ? { stopped: "actor_unreadable" } : {}),
      });
    });
  }

  /**
   * The alarm's turn at the store's cascade jobs: batch after batch
   * (`#deleteBatch`), each its own transaction, until none is left,
   * `cascadeBatchesPerAlarm` are done or `cascadeBudgetMs` is spent; the
   * next alarm, due at once (`schedule`), goes on from there. A batch that
   * fails is counted against its job (`#failed`), which this alarm
   * then leaves: the next batch is another job's, if there is one.
   */
  run(): void {
    const deadline = Date.now() + cascadeBudgetMs;
    const failed = new Set<string>();
    for (
      let batches = 0;
      batches < cascadeBatchesPerAlarm && Date.now() < deadline;
      batches += 1
    ) {
      const job = this.#next(failed);
      if (job === undefined) {
        return;
      }
      try {
        this.#deleteBatch(job, deadline);
      } catch (error) {
        log.error("store.cascade_batch_failed", {
          job: job.jobId,
          ...errorFields(error),
        });
        this.#failed(job);
        failed.add(job.jobId);
      }
    }
  }

  /**
   * Refuses (`data.deleting`) a commit that changes or deletes a record a
   * cascade job is deleting: it is left as it is until the job deletes it.
   */
  requireNotDeleting(staged: readonly Staged[]): void {
    for (const { tableId, recordId, base, fields } of staged) {
      const changes =
        base !== undefined &&
        (fields === null || storedText(fields) !== base.valueJson);
      if (changes && this.isDeleting(tableId, recordId)) {
        throw dataErrors.create("data.deleting");
      }
    }
  }

  /** Whether a cascade job is deleting record `recordId` of `tableId`. */
  isDeleting(tableId: string, recordId: string): boolean {
    return (
      this.#db
        .select({ jobId: cascadeMembers.jobId })
        .from(cascadeMembers)
        .where(
          and(
            eq(cascadeMembers.tableId, tableId),
            eq(cascadeMembers.recordId, recordId)
          )
        )
        .get() !== undefined
    );
  }

  /**
   * When the alarm next has a cascade job to work on: now for one with
   * members left, or once a failed one has been set aside long enough.
   */
  nextDue(): number | null {
    const due = this.#db
      .select({ jobId: cascadeJobs.jobId })
      .from(cascadeJobs)
      .where(and(isNull(cascadeJobs.finishedAt), isNull(cascadeJobs.failedAt)))
      .get();
    if (due !== undefined) {
      return Date.now();
    }
    const failed = this.#db
      .select({ at: min(cascadeJobs.failedAt) })
      .from(cascadeJobs)
      .where(
        and(isNull(cascadeJobs.finishedAt), isNotNull(cascadeJobs.failedAt))
      )
      .get();
    return typeof failed?.at === "number"
      ? failed.at + cascadeFailedRetryMs
      : null;
  }
}
