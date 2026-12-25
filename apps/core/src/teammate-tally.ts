import type { Became, Tally } from "@grasp-os/shared/teammates";

// What people did with a teammate's work. It is read from the drafts each
// time and kept nowhere: what is erased counts no more, and no number
// outlives what it counts. None is split by person: it is about the
// teammate, never about who asked or checked. That nobody changed a draft
// says that it was used as written, not that it was right.

const dayMs = 86_400_000;

/**
 * Of drafts `d` and the messages `m` that asked for them: those a colleague
 * asked for, or one of the workflows in a JSON list did.
 */
export const ofWorkflows =
  "(m.workflow is null or m.workflow in (select value from json_each(?)))";

/**
 * What became of draft `d`, as one thing, so that counts add up: null while
 * it is open. Nobody can say any more (`unknown`) once its text was erased,
 * as an owner's leaving does, or whoever copied it was, and with them
 * whether they had changed it.
 */
export const became = `case
  when d.settled_at is null then null
  when d.body is null and d.failure is 'writing' then 'unwritten'
  when d.proof is null then 'unknown'
  when d.state='dismissed' then iif(json_extract(d.proof,'$.noReplyReason') is null,'unused','noAnswer')
  when json_extract(d.mail,'$.state') is not 'sent' and d.copied_edited is null then 'unknown'
  when iif(json_extract(d.mail,'$.state')='sent',json_extract(d.mail,'$.edited'),d.copied_edited) then 'changed'
  when exists(select 1 from json_each(d.proof,'$.asked') where json_extract(value,'$.text')<>'' or json_extract(value,'$.by') is null) then 'askedAgain'
  else 'asWritten' end`;

/**
 * What became of the drafts settled in the last `days`, of those
 * `ofWorkflows` lets through; of all of them where `workflows` is null,
 * for who reads no more than the numbers.
 */
export const tallyOf = (
  sql: SqlStorage,
  workflows: string[] | null,
  days: number
): Tally => {
  const since = Date.now() - days * dayMs;
  const tally: Tally = {
    days,
    asWritten: 0,
    askedAgain: 0,
    changed: 0,
    unused: 0,
    noAnswer: 0,
    unwritten: 0,
    unknown: 0,
  };
  // Whatever was settled since has changed since too, which the index goes by.
  for (const { became: what, n } of sql.exec<{
    became: Became;
    n: number;
  }>(
    `select ${became} became,count(*) n from drafts d join messages m on m.id=d.message_id
    where (d.settled_at is not null)=1 and d.updated_at>=? and d.settled_at>=?${workflows === null ? "" : ` and ${ofWorkflows}`} group by 1`,
    since,
    since,
    ...(workflows === null ? [] : [JSON.stringify(workflows)])
  )) {
    tally[what] = n;
  }
  return tally;
};

/**
 * Of the open drafts changed in the last `days`, how many were written and
 * wait for somebody to use them, and how many couldn't be. One not written
 * yet is neither, also while it waits days for the AI provider: the staff
 * page says beside these numbers whether that answers.
 */
export const openOf = (sql: SqlStorage, days: number) =>
  sql
    .exec<{ waiting: number; stuck: number }>(
      `select count(*) filter (where body is not null or (proof is not null and failure is not 'writing')) waiting,
      count(*) filter (where body is null and failure='writing') stuck
      from drafts where (settled_at is not null)=0 and updated_at>=?`,
      Date.now() - days * dayMs
    )
    .one();
