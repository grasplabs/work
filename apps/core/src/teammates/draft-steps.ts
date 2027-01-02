import type { Reason } from "@grasp-os/shared/teammates";

import { addedIn } from "./draft-facts.ts";
import { draftOf, filesOf, proofOf, unwritten } from "./draft.ts";
import type { Draft } from "./draft.ts";
import { factsBy } from "./knowledge.ts";
import type { withTakenOut as WithTakenOut } from "./lessons.ts";
import type { Proof } from "./writing.ts";

/**
 * How long a change waits for the projection right after it (`projectDraft`)
 * before the alarm makes it: due at once, the alarm would race it.
 */
export const projectGraceMs = 5000;
/** What stays of `proof` once a file it rests on is taken away: what reviewers said, and the figures that stood in it. */
const withoutText = ({
  bookVersion,
  role,
  reader,
  readers,
  asked,
  stood,
}: Proof): Proof => ({
  ...unwritten,
  body: "",
  cited: [],
  pins: [],
  grantIds: [],
  bookVersion,
  role,
  reader,
  readers,
  asked: asked?.map((each) => ({ ...each, textGone: true })),
  stood,
});
export const nextVersion = (sql: SqlStorage) =>
  sql
    .exec<{ n: number }>(
      "update meta set next_version=next_version+1 where terminal=0 returning next_version n"
    )
    .one().n;
/**
 * What every step of a draft writes besides, in the step's own
 * transaction: a revision, so whoever acts on the one before finds it
 * changed, and its place in the lists of drafts, told anew (`projectDraft`).
 * A step that tells them itself once it is kept leaves the alarm to do
 * it a moment later (`projectGraceMs`), for when it couldn't; one that
 * doesn't passes `now` as `due`, and the alarm does.
 */
export const draftMoved = (
  sql: SqlStorage,
  id: string,
  now = Date.now(),
  due = now + projectGraceMs
) => {
  sql.exec(
    "update drafts set revision=revision+1,sync_version=?,sync_due=?,updated_at=? where id=?",
    nextVersion(sql),
    due,
    now,
    id
  );
};
/** Takes back what it asks its owner now. */
export const unask = (sql: SqlStorage) => {
  sql.exec(
    "update drafts set lesson=null where lesson is not null and json_extract(lesson,'$.state')='open'"
  );
};
/**
 * Takes back the lines that rest on the reply `id`, also where one is kept
 * with another: the one it asks, and those its owner said no to, which the
 * model is told with each next look. One they said yes to is theirs.
 */
export const forgetLines = (sql: SqlStorage, id: string) => {
  sql.exec(
    "update drafts set lesson=null where lesson is not null and json_extract(lesson,'$.state')<>'kept' and exists(select 1 from json_each(lesson,'$.from') where value=?)",
    id
  );
};
/**
 * Removes what a teammate wrote, with the pins it rests on, and nothing a
 * person made but their edit of it: the request stays, to write it again
 * from, and so do who copied or settled it, and when. With `keepWriting`,
 * a turn someone else already started keeps going afresh without the old
 * text. Runs in the caller's transaction.
 */
export const removeText = (
  sql: SqlStorage,
  draft: Pick<Draft, "id" | "audience">,
  why: Reason,
  keepWriting = false
) => {
  forgetLines(sql, draft.id);
  const reasons = JSON.stringify([
    why,
    draft.audience === "outside" ? "outside" : "internal",
  ]);
  if (keepWriting) {
    sql.exec(
      "update drafts set body=null,proof=null,lesson=null,failure=null,failure_code=null,mail=json_remove(mail,'$.edit','$.signature'),lease_until=null,job=json_set(iif(json_extract(job,'$.redraft') is null,job,json_set(job,'$.redraft.keeps',json('false'))),'$.tries',max(0,coalesce(json_extract(job,'$.tries'),0)-iif(lease_until is not null,1,0))),reasons=? where id=?",
      reasons,
      draft.id
    );
  } else {
    sql.exec(
      "update drafts set body=null,proof=null,lesson=null,failure=null,failure_code=null,mail=json_remove(mail,'$.edit','$.signature'),state=case when state='writing' then 'review' else state end,job=null,lease_until=null,reasons=? where id=?",
      reasons,
      draft.id
    );
  }
  const now = Date.now();
  draftMoved(sql, draft.id, now, now);
};
/**
 * Keeps what `by` asked to have changed, and the reply as they had
 * `rewritten` it, beside what was written, also where writing it again
 * fails. Of the figures in it, theirs are those that stood nowhere yet: not
 * in the customer's words, a file or what is kept about the reader, and not in
 * this reply, a version before it or what was looked up for one. One that
 * stood over the mail is theirs once they write it in the reply themselves.
 * Of a figure that only the company's sources or such a fact gave nothing is
 * kept: it has to go when its source does.
 */
export const keepAsked = (
  sql: SqlStorage,
  id: string,
  { by, text, now }: { by: string; text: string; now?: string },
  rewritten: string | undefined,
  {
    linesOf,
    withTakenOut,
  }: {
    linesOf: (found: NonNullable<Proof["found"]>) => string;
    withTakenOut: typeof WithTakenOut;
  }
) => {
  const draft = draftOf(sql, id);
  const proof = proofOf(draft);
  if (proof) {
    const body = draft.body ?? "";
    const looked = proof.found ? [linesOf(proof.found)] : [];
    const files = filesOf(sql, draft).flatMap(({ name, text: said }) => [
      name,
      said,
    ]);
    const marked = (proof.notes ?? []).flatMap(({ why, shown }) =>
      why === "nowhere" ? [shown] : []
    );
    const given = addedIn([...looked, ...files, ...marked], [body]);
    const stood = [
      ...new Set([
        ...(proof.stood ?? []),
        ...addedIn(given, [...looked, body]),
      ]),
    ];
    const added =
      rewritten === undefined
        ? undefined
        : addedIn(
            [
              body,
              ...looked,
              draft.subject,
              draft.task,
              ...files,
              ...stood,
              // Never in `stood`: what is kept about the reader goes once forgotten.
              ...factsBy(sql, "contact_hash", draft.contact_hash).map(
                (fact) => fact.text
              ),
            ],
            [rewritten]
          );
    const asked = withTakenOut(
      [...(proof.asked ?? []), { by, text, added }],
      body,
      now ?? body
    );
    const about =
      proof.about ??
      ((text === "" && rewritten === undefined) || draft.body === null
        ? undefined
        : { by, text: draft.body });
    sql.exec(
      "update drafts set proof=? where id=?",
      JSON.stringify({
        ...proof,
        asked,
        stood,
        about,
        rewritten: rewritten ?? proof.rewritten,
      }),
      id
    );
  }
};
/**
 * Takes what was written for `draft` as its reviewer removes a file: neither
 * a new prompt nor a failed redraft may reuse content derived from it.
 */
export const dropWritten = (sql: SqlStorage, draft: Draft) => {
  const { id } = draft;
  const proof = proofOf(draftOf(sql, id));
  sql.exec(
    "update drafts set body=null,proof=?,reasons=? where id=?",
    proof && JSON.stringify(withoutText(proof)),
    JSON.stringify([draft.audience === "outside" ? "outside" : "internal"]),
    id
  );
};
