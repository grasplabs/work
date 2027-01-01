import { errorFields, log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";

import type { Swept } from "../clock/cleanup.ts";
import { teammateObject } from "../platform/durable-objects.ts";

// What a teammate wrote is kept for a year after it was finished or
// dismissed, and then deleted with the request it answered: the mail somebody
// pasted, its files, the reply and what that was written from. A reply that
// went out stays in the mailbox it was sent from, and the audit log keeps its
// own time. Never deleted, however old:
//
// - One still open, or whose mail may be on its way or may have gone out:
//   nobody can say yet what became of it.
// - The latest few finished for each address, which say how the teammate
//   wrote to them before: not one whose words were erased, which says nothing.
// - One that taught a line of the playbook, or that such a line rests on:
//   its owner can still take that line back.
//
// The key of the request stays, so that the same one asked again is refused
// instead of answered anew.

/** How long what is finished or dismissed is kept. */
export const keptMs = 365 * 86_400_000;
/** How many finished drafts of each address stay, however old. */
export const keptEach = 3;
/** How many a teammate deletes a run. */
export const batch = 50;
/** How many teammates delete at once. */
const clearedAtOnce = 8;
/** What `erasure_cleanup` says these deletions are of, as it names an erasure. */
const operation = "retention";

/** The oldest settled drafts of `sql` whose time is up at `now`, but what is `busy`. */
export const oldDrafts = (
  sql: SqlStorage,
  now: number,
  busy: readonly string[] = []
): string[] =>
  sql
    .exec<{ id: string }>(
      // One counts as later only where both its request and its last change
      // are, within the same contact, person, workflow and try/real bucket,
      // so workflow drafts or self-tries never evict real replies. Left to
      // itself SQLite reads all threads of nobody known (`person_id`) for
      // each, so the index is named; the count stops once there are enough.
      `select d.id from drafts d join threads t on t.id=d.thread_id join messages m on m.id=d.message_id
      where (d.settled_at is not null)=1 and d.updated_at<=?1 and d.settled_at<=?1
      and d.sync_due is null and d.mail_due is null and d.lesson is null
      and d.id not in (select value from json_each(?2))
      and coalesce(json_extract(d.mail,'$.state'),'draft') in ('draft','refused','sent')
      and d.id not in (select f.value from drafts l,json_each(l.lesson,'$.from') f where l.lesson is not null and f.value is not null)
      and (d.state='dismissed' or t.contact is null or d.body is null or m.person_id is null or (
        select count(*) from (
          select 1 from threads o indexed by threads_contact_hash_id_idx cross join drafts n on n.thread_id=o.id cross join messages nm on nm.id=n.message_id
          where o.contact_hash=t.contact_hash and o.person_id is t.person_id and nm.workflow is m.workflow
          and (nm.workflow is null and o.person_id is not null and o.person_id=nm.person_id)
            =(m.workflow is null and t.person_id is not null and t.person_id=m.person_id)
          and n.body is not null and nm.person_id is not null
          and n.state='done' and n.created_at>=d.created_at and (n.updated_at,n.id)>(d.updated_at,d.id)
          limit ${keptEach}
        )
      )>=${keptEach})
      order by d.updated_at,d.id limit ${batch}`,
      now - keptMs,
      JSON.stringify(busy)
    )
    .toArray()
    .map(({ id }) => id);

/**
 * Deletes `ids`, each with the request it answers and its thread, once
 * nothing else is in that. What is left of each is the key of its request,
 * and, until `unlistDeleted` took it out of them, that the lists have it.
 */
export const deleteDrafts = (sql: SqlStorage, ids: string[]) => {
  for (const id of ids) {
    const { thread, message, request } = sql
      .exec<{ thread: string; message: string; request: string }>(
        "select d.thread_id thread,m.id message,m.request_key request from drafts d join messages m on m.id=d.message_id where d.id=?",
        id
      )
      .one();
    sql.exec(
      "insert or ignore into erasure_cleanup(kind,lookup,operation_id) values('projection',?1,?3),('request',?2,?3)",
      id,
      request,
      operation
    );
    // Preserve thread-to-contact links for drafts that started unaddressed so
    // later contact or person erasure still erases chat pins keyed by thread ID.
    sql.exec(
      `insert or replace into addressed_threads(thread_id,contact_hash,person_id)
      select t.id,t.contact_hash,t.person_id
      from threads t join drafts d on d.thread_id=t.id
      where d.id=? and json_extract(d.mail,'$.addressed')
        and (t.contact_hash is not null or t.person_id is not null)`,
      id
    );
    sql.exec("delete from messages where id=?", message);
    sql.exec(
      "delete from threads where id=?1 and not exists(select 1 from messages where thread_id=?1)",
      thread
    );
  }
};

/**
 * Takes what `teammateId`'s object deleted out of the lists of drafts
 * (`teammate_drafts`), also what a run before this one couldn't. Answers how
 * many those were.
 */
export const unlistDeleted = async (
  db: D1Database,
  sql: SqlStorage,
  teammateId: string
): Promise<number> => {
  const gone = JSON.stringify(
    sql
      .exec<{ id: string }>(
        `select lookup id from erasure_cleanup where kind='projection' and operation_id=? limit ${batch}`,
        operation
      )
      .toArray()
      .map(({ id }) => id)
  );
  await db
    .prepare(
      "delete from teammate_drafts where teammate_id=? and draft_id in (select value from json_each(?))"
    )
    .bind(teammateId, gone)
    .run();
  return sql
    .exec(
      "delete from erasure_cleanup where kind='projection' and lookup in (select value from json_each(?)) returning 1",
      gone
    )
    .toArray().length;
};

/**
 * Has each teammate with a draft past its time delete a batch of those. One
 * that can't is logged, and asked again at the next run.
 */
export const clearOldDrafts = async (env: Env, at: Date): Promise<Swept> => {
  const now = at.getTime();
  const { results } = await env.DB.prepare(
    "select id from teammates where state!='erased' and exists(select 1 from teammate_drafts d where d.teammate_id=teammates.id and d.state in ('dismissed','done') and d.updated_at<=?)"
  )
    .bind(now - keptMs)
    .all<{ id: string }>();
  const cleared = await mapConcurrently(
    results,
    clearedAtOnce,
    async ({ id }) => {
      try {
        return await teammateObject(env, id).clearOld(now);
      } catch (error) {
        log.error("teammate.clear_old_failed", {
          teammateId: id,
          ...errorFields(error),
        });
        return 0;
      }
    }
  );
  return {
    done: cleared.reduce((sum, n) => sum + n, 0),
    full: cleared.some((n) => n >= batch),
  };
};
