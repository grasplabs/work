import { draftMoved, forgetLines, removeText, unask } from "./draft-steps.ts";
import { audience } from "./draft.ts";
import type { Draft } from "./draft.ts";

/**
 * Takes the words and names of one person, or of whoever has an address, out
 * of up to 50 drafts and versions of the playbook; someone who never worked
 * here (`employee`) goes with all their drafts. Answers whose writer has to
 * stop, and whether there may be `more`. Runs in the caller's transaction.
 */
export const forgetPerson = (
  sql: SqlStorage,
  {
    lookup,
    operation,
    floor,
    person,
    employee,
    now,
  }: {
    lookup: string;
    operation: string;
    floor: number;
    person: boolean;
    employee: boolean;
    now: number;
  }
): { more: boolean; stopped: string[] } => {
  const stopped: string[] = [];
  // What it asks may come from their words, also where it stands with a reply to another.
  unask(sql);
  sql.exec(
    `delete from facts where ${person ? "person_id=?1 or about_id=?1" : "contact_hash=?1"}`,
    lookup
  );
  sql.exec(
    `delete from addressed_threads where ${person ? "person_id=?1" : "contact_hash=?1"}`,
    lookup
  );
  const affected = sql
    .exec<{
      id: string;
      thread_id: string;
      state: Draft["state"];
      request_key: string;
      author: string | null;
      target: string | null;
      behind: number;
      job_by: string | null;
      audience: Draft["audience"];
    }>(
      `select d.id,d.thread_id,d.state,m.request_key,m.person_id author,t.person_id target,json_extract(d.proof,'$.reader') is ?1 or exists(select 1 from json_each(d.proof,'$.readers') where value=?1) or exists(select 1 from json_each(d.proof,'$.asked') where json_extract(value,'$.by')=?1 and json_extract(value,'$.added') is not null) behind,json_extract(d.job,'$.by') job_by,${audience} from drafts d join messages m on m.id=d.message_id join threads t on d.thread_id=t.id where ${person ? "m.person_id=?1 or t.person_id=?1 or d.decided_by=?1 or d.copied_by=?1 or json_extract(d.job,'$.by')=?1 or json_extract(d.proof,'$.reader')=?1 or json_extract(d.proof,'$.about.by')=?1 or exists(select 1 from json_each(d.mail,'$.editors') where value=?1) or exists(select 1 from json_each(d.proof,'$.readers') where value=?1) or exists(select 1 from json_each(d.proof,'$.asked') where json_extract(value,'$.by')=?1)" : "t.contact_hash=?1"} limit 50`,
      lookup
    )
    .toArray();
  let more = affected.length === 50;
  for (const item of affected) {
    forgetLines(sql, item.id);
    if (!employee) {
      sql.exec(
        "insert or ignore into erasure_cleanup(kind,lookup,operation_id,floor) values('projection',?,?,?),('request',?,?,?)",
        item.id,
        operation,
        floor,
        item.request_key,
        operation,
        floor
      );
      stopped.push(item.id);
      sql.exec("delete from threads where id=?", item.thread_id);
      continue;
    }
    if (person) {
      sql.exec(
        // What they approved and still waits is refused as it is due, by nobody; what may have gone out stays locked.
        // What was copied are the words of whoever copied it.
        `update drafts set decided_by=null,mail=iif(json_extract(mail,'$.copied'),mail,case json_extract(mail,'$.state')
         when 'queued' then json_set(json_remove(mail,'$.edit','$.signature'),'$.mailbox',null)
         when 'sending' then json_set(json_remove(mail,'$.edit','$.signature'),'$.receipt',null)
         when 'unknown' then json_set(json_remove(mail,'$.edit','$.signature'),'$.receipt',null)
         else json_remove(mail,'$.edit','$.signature') end) where id=? and decided_by=?`,
        item.id,
        lookup
      );
      // Their words and name go; `copied` stays so the page still knows an edited version was copied.
      sql.exec(
        "update drafts set copied_by=null,copied_at=null,copied_edited=null,mail=iif(json_extract(mail,'$.copied'),json_remove(mail,'$.edit'),mail) where id=? and copied_by=?",
        item.id,
        lookup
      );
      // Their words may be in what was edited after them: that goes too, and
      // is refused where it waits. That somebody else edited it stays.
      sql.exec(
        "update drafts set mail=json_set(iif(json_extract(mail,'$.state')='queued' and json_extract(mail,'$.edit') is not null,json_set(json_remove(mail,'$.edit'),'$.mailbox',null),json_remove(mail,'$.edit')),'$.editors',json((select json_group_array(iif(value=?1,null,value)) from json_each(mail,'$.editors')))) where id=?2 and exists(select 1 from json_each(mail,'$.editors') where value=?1)",
        lookup,
        item.id
      );
      // That a change was asked for stays, and counts; the words were theirs, and what those were about goes with them.
      sql.exec(
        "update drafts set proof=json_remove(proof,'$.about') where id=?2 and json_extract(proof,'$.about.by')=?1",
        lookup,
        item.id
      );
      sql.exec(
        "update drafts set proof=json_set(proof,'$.asked',json((select json_group_array(json(iif(json_extract(value,'$.by')=?1,'{\"by\":null,\"text\":\"\"}',value))) from json_each(proof,'$.asked')))) where id=?2 and exists(select 1 from json_each(proof,'$.asked') where json_extract(value,'$.by')=?1)",
        lookup,
        item.id
      );
      // Nobody asks for it any more, so its turn ends without a reply.
      const { rowsWritten } = sql.exec(
        "update drafts set lease_until=null,job=json_set(job,'$.by',null,'$.redraft.instruction',null) where id=? and json_extract(job,'$.by')=?",
        item.id,
        lookup
      );
      if (rowsWritten > 0) {
        stopped.push(item.id);
      }
      if (item.author !== lookup && item.target !== lookup) {
        // Written with their access, it rests on what they could read;
        // made from their own rewriting, it has their words.
        if (item.behind === 1) {
          removeText(
            sql,
            item,
            "erased",
            item.state === "writing" &&
              item.job_by !== null &&
              item.job_by !== lookup
          );
          stopped.push(item.id);
        }
        continue;
      }
      sql.exec(
        "update messages set person_id=null,body='',files='[]' where thread_id=? and person_id=?",
        item.thread_id,
        lookup
      );
      sql.exec(
        "update threads set subject='' where id=? and exists(select 1 from messages where thread_id=? and person_id is null)",
        item.thread_id,
        item.thread_id
      );
    }
    stopped.push(item.id);
    sql.exec(
      `update threads set audience='former',contact=null,contact_hash=null,person_id=null where id=? and ${person ? "person_id" : "contact_hash"}=?`,
      item.thread_id,
      lookup
    );
    sql.exec(
      "update drafts set mail=json_remove(mail,'$.edit','$.signature'),state=case when state='writing' then 'review' else state end,job=null,lease_until=null,body=null,proof=null,lesson=null,failure=null,failure_code=null,copied_by=null,copied_at=null,copied_edited=null,reasons=? where id=?",
      JSON.stringify([
        "changed",
        item.audience === "outside" ? "outside" : "internal",
      ]),
      item.id
    );
    draftMoved(sql, item.id, now, now);
  }
  if (person) {
    const n = sql
      .exec(
        "update playbook_versions set updated_by=null where version in (select version from playbook_versions where updated_by=? limit ?) returning version",
        lookup,
        50 - affected.length
      )
      .toArray().length;
    more ||= n + affected.length === 50;
  }
  return { more, stopped };
};
