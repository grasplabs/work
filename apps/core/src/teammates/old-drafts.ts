import { errorFields, log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";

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
//   wrote to them before.
// - One that taught a line of the playbook, or that such a line rests on:
//   its owner can still take that line back.

/** How long what is finished or dismissed is kept. */
export const keptMs = 365 * 86_400_000;
/** How many finished drafts of each address stay, however old. */
export const keptEach = 3;
/** How many are deleted in one transaction. */
const batch = 50;
/** How many rows are checked per page when unlisting from D1. */
const unlistPage = 100;
/** How many teammates delete at once. */
const clearedAtOnce = 8;

/** The settled drafts of `sql` whose time is up at `now`, a batch at a time. */
export const oldDrafts = (
  sql: SqlStorage,
  now: number,
  busy: readonly string[] = []
): string[] => {
  if (!Number.isFinite(now) || now <= keptMs) {
    return [];
  }
  return sql
    .exec<{ id: string }>(
      // One counts as later only where both its request and its last change
      // are, within the same contact, person, workflow and try/real bucket,
      // so workflow drafts or self-tries never evict real replies.
      `select d.id from drafts d join threads t on t.id=d.thread_id join messages m on m.id=d.message_id
      where d.state in ('done','dismissed') and (d.settled_at is not null)=1 and d.updated_at<=?1 and d.settled_at<=?1
      and d.sync_due is null and d.mail_due is null and d.lesson is null
      and d.id not in (select value from json_each(?2))
      and coalesce(json_extract(d.mail,'$.state'),'draft') in ('draft','refused','sent')
      and not exists(select 1 from drafts l,json_each(l.lesson,'$.from') f where l.lesson is not null and f.value=d.id)
      and (d.state='dismissed' or t.contact_hash is null or (
        select count(*) from threads o join drafts n on n.thread_id=o.id join messages nm on nm.id=n.message_id
        where o.contact_hash=t.contact_hash and o.person_id is t.person_id and nm.workflow is m.workflow
        and (nm.workflow is null and o.person_id is not null and o.person_id=nm.person_id)
          =(m.workflow is null and t.person_id is not null and t.person_id=m.person_id)
        and n.state='done' and n.created_at>=d.created_at and (n.updated_at,n.id)>(d.updated_at,d.id)
      )>=${keptEach})
      limit ${batch}`,
      now - keptMs,
      JSON.stringify(busy)
    )
    .toArray()
    .map(({ id }) => id);
};

/** Deletes `ids`, each with the request it answers and its thread, once nothing else is in that. */
export const deleteDrafts = (sql: SqlStorage, ids: string[]) => {
  for (const id of ids) {
    const { thread, message } = sql
      .exec<{ thread: string; message: string }>(
        "select thread_id thread,message_id message from drafts where id=?",
        id
      )
      .one();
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
 * Takes what `teammateId`'s object no longer has out of the lists of drafts
 * (`teammate_drafts`), of all past its time at `now`: also what a run before
 * this one deleted and then failed to take out, without removing any draft
 * still present in the object (such as one reopened before projection synced).
 */
export const unlistOldDrafts = async (
  db: D1Database,
  sql: SqlStorage,
  teammateId: string,
  now: number
) => {
  if (!Number.isFinite(now) || now <= keptMs) {
    return;
  }
  const cutoff = now - keptMs;
  let after = "";
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- paged cursor walk over D1
    const { results } = await db
      .prepare(
        "select draft_id id from teammate_drafts where teammate_id=? and state in ('dismissed','done') and updated_at<=? and draft_id>? order by draft_id limit ?"
      )
      .bind(teammateId, cutoff, after, unlistPage)
      .all<{ id: string }>();
    if (results.length === 0) {
      break;
    }
    const ids = results.map(({ id }) => id);
    after = ids.at(-1) ?? after;
    const present = new Set(
      sql
        .exec<{ id: string }>(
          "select id from drafts where id in (select value from json_each(?))",
          JSON.stringify(ids)
        )
        .toArray()
        .map(({ id }) => id)
    );
    const gone = ids.filter((id) => !present.has(id));
    if (gone.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- bounded delete per page
      await db
        .prepare(
          "delete from teammate_drafts where teammate_id=? and state in ('dismissed','done') and updated_at<=? and draft_id in (select value from json_each(?))"
        )
        .bind(teammateId, cutoff, JSON.stringify(gone))
        .run();
    }
    if (results.length < unlistPage) {
      break;
    }
  }
};

/**
 * Has each teammate with a draft past its time delete those. Answers how many
 * teammates couldn't: they are asked again at the next run.
 */
export const clearOldDrafts = async (env: Env, at: Date): Promise<number> => {
  const now = at.getTime();
  if (!Number.isFinite(now) || now <= keptMs) {
    return 0;
  }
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
        await teammateObject(env, id).clearOld(now);
        return true;
      } catch (error) {
        log.error("teammate.clear_old_failed", {
          teammateId: id,
          ...errorFields(error),
        });
        return false;
      }
    }
  );
  return cleared.filter((done) => !done).length;
};
