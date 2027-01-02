import { onlyNames } from "@grasp-os/shared/pasted-mail";

import { wentOut } from "./delivery.ts";
import { fields, filesOf, proofOf, restsOf, wroteOf } from "./draft.ts";
import type { Draft } from "./draft.ts";
import { stillNoted } from "./knowledge.ts";
import { goneOf } from "./readable.ts";
import type { Earlier, Proof } from "./writing.ts";

// A lookup or personal mail is private to the original reply. Cleanup
// keeps a record of each erased remark but removes its author and words.
const reusableReply = (proof: Proof | null) =>
  proof?.found === undefined &&
  proof?.mailbox === undefined &&
  proof?.asked?.some(({ by }) => by === null) !== true;
/** Whose work is in what went out of `row`. */
const whose = (row: Draft) => [...wroteOf(row), row.copied_by];
/**
 * The newest that came in before `draft` for the same person at the same
 * address, and what went out to them. What a workflow asked for is only in
 * its own drafts, as not every reader may read its data. What its reviewer
 * turned away tells nothing: it may be forged. What somebody asked for to
 * their own address is a try, as one customer and then another, so it is
 * given nothing and given to nobody. A pasted mail whose sender doesn't
 * clearly match `draft.contact` is neither given earlier mails nor passed
 * on to later ones. A reply that rests on what an app said that day is left
 * out: it may say otherwise now, and not everyone may read it; so is one
 * that rests on its reviewer's own mails. Whoever is erased is left out,
 * also before the clean-up ran.
 */
export const historyOf = async (
  env: Env,
  sql: SqlStorage,
  draft: Draft
): Promise<Earlier[]> => {
  if (
    draft.contact === null ||
    (draft.workflow === null && draft.participant === draft.author) ||
    onlyNames(draft.task, draft.contact)
  ) {
    return [];
  }
  const rows: Draft[] = [];
  for (const row of sql.exec<Draft>(
    `${fields} where t.contact_hash=? and t.person_id is ? and ((m.workflow is null and (t.person_id is null or t.person_id is not m.person_id)) or m.workflow=?) and d.state!='dismissed' and m.body not in ('',?) and d.created_at<? order by d.created_at desc`,
    draft.contact_hash,
    draft.participant,
    draft.workflow,
    draft.task,
    draft.created_at
  )) {
    if (onlyNames(row.task, draft.contact)) {
      continue;
    }
    rows.push(row);
    if (rows.length === 3) {
      break;
    }
  }
  const gone = await goneOf(
    env,
    ...rows.flatMap((row) => [row.author, ...whose(row)])
  );
  return rows
    .filter(({ author }) => !gone.has(author))
    .map((row) => {
      const proof = proofOf(row);
      const out =
        row.state === "done" &&
        reusableReply(proof) &&
        stillNoted(sql, proof?.noted) &&
        !whose(row).some((id) => gone.has(id))
          ? wentOut(row, proof?.block ?? "")
          : undefined;
      return {
        at: row.created_at,
        subject: row.subject,
        request: row.task,
        claims: [
          row.subject,
          row.task,
          ...filesOf(sql, row).flatMap(({ added, name, text }) =>
            added ? [] : [name, text]
          ),
        ],
        reply: out?.text ?? null,
        pins: out === undefined ? [] : restsOf(proof),
        noted: out === undefined ? [] : (proof?.noted ?? []),
        author: row.author,
        people: out === undefined ? [] : whose(row),
      };
    });
};
