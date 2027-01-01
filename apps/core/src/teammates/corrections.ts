import { teammateErrors } from "@grasp-os/shared/teammates";
import type { Key, Lesson } from "@grasp-os/shared/teammates";

import { refuse, requireTeammate } from "./access.ts";
import { editorsOf, messageOf, wentOut } from "./delivery.ts";
import {
  askedIn,
  draftOf,
  fields,
  filesOf,
  proofOf,
  restsOf,
  stored,
  writtenBy,
} from "./draft.ts";
import type { Draft } from "./draft.ts";
import { factsBy, stillNoted } from "./knowledge.ts";
import type { Corrected, Taught } from "./lessons.ts";
import { mayReadFound, requireReadable } from "./readable.ts";

/** What the teammate asks its owner now, one line at a time. */
export const openLineOf = (
  sql: SqlStorage
): (Lesson & Pick<Taught, "from"> & { draftId: string }) | undefined => {
  const [asked] = sql
    .exec<{ draftId: string; lesson: string }>(
      "select id draftId,lesson from drafts where lesson is not null and json_extract(lesson,'$.state')='open'"
    )
    .toArray();
  if (asked === undefined) {
    return undefined;
  }
  const { rule, replaces, from } = stored<Taught>(asked.lesson, "object");
  return { draftId: asked.draftId, rule, replaces, from };
};
/** How `draft` was corrected before it went out, or nothing where it wasn't or nobody knows. */
export const correctedOf = (
  sql: SqlStorage,
  draft: Draft
): Corrected | undefined => {
  const proof = proofOf(draft);
  const out = wentOut(draft, proof?.block ?? "");
  const asked = (proof?.asked ?? []).filter(({ text }) => text !== "");
  const typed = asked.flatMap(({ text, textGone }) => (textGone ? [] : [text]));
  if (
    proof === null ||
    !stillNoted(sql, proof.noted) ||
    // What came from a person's own mails can't be told from their own words.
    proof.mailbox !== undefined ||
    out === undefined ||
    draft.contact === null ||
    (!out.edited && typed.length === 0)
  ) {
    return undefined;
  }
  const { id, contact, subject } = draft;
  const { about, block } = proof;
  return {
    id,
    contact,
    subject,
    // What stood over a pasted mail may be the customer's too.
    task: askedIn(draft),
    files: filesOf(sql, draft),
    found: proof.found,
    pins: restsOf(proof),
    // Also what was told about them since it was written.
    noted: factsBy(sql, "contact_hash", draft.contact_hash).map(
      ({ text }) => text
    ),
    typed,
    textless: asked.flatMap(({ text, textGone }) => (textGone ? [text] : [])),
    out: asked.flatMap((each) => each.out ?? []),
    written: messageOf({ ...draft, block }).text,
    about: about && messageOf({ ...draft, body: about.text, block }).text,
    sent: out.text,
  };
};
/**
 * The teammate for `owner`, who is asked about a line that rests on
 * `replies`: refused once the text of one is gone with its evidence, or
 * what it was written from is erased and its text still has to go, or
 * somebody whose words are in one is erased, also while `cleanup` still has
 * to take them, and where they may not read what one was written from, of
 * each reply and not only of the one it is kept with. Who may is the last
 * thing asked.
 */
export const requireReplies = async (
  env: Env,
  sql: SqlStorage,
  key: Pick<Key, "teammateId"> & Partial<Key>,
  replies: Draft[],
  owner: string,
  active = false
) => {
  await Promise.all(
    replies.map(async (each) => {
      const found = await mayReadFound(env, owner, each);
      if (found !== "current") {
        refuse(found === "unavailable" ? "unavailable" : "not_found");
      }
      await requireReadable(env, key, each, owner, active);
    })
  );
  const { verifyCompanyEvidence } = await import("../home/company-evidence.ts");
  const state = await verifyCompanyEvidence(
    env,
    owner,
    replies.flatMap((each) => restsOf(proofOf(each)))
  );
  if (state !== "current" && state !== "changed") {
    refuse(state === "unavailable" ? "unavailable" : "not_found");
  }
  const row = await requireTeammate(
    env,
    owner,
    key,
    "owner",
    active ? "working" : "any",
    {
      wrote: replies.flatMap((each) => {
        const proof = proofOf(each);
        return [
          each.copied_by,
          each.decided_by,
          ...editorsOf(each),
          ...writtenBy(each),
          proof?.about?.by,
          ...(proof?.asked ?? []).map((wish) => wish.by),
        ];
      }),
    }
  );
  return row.gone.size > 0 ||
    replies.some(({ id }) => correctedOf(sql, draftOf(sql, id)) === undefined)
    ? refuse("not_found")
    : row;
};
/** Whether `user` may be shown a line that rests on the replies `from` (`requireReplies`); null where that can't be checked now. */
export const showsLine = async (
  env: Env,
  sql: SqlStorage,
  key: Pick<Key, "teammateId"> & Partial<Key>,
  from: readonly string[],
  user: string,
  active = false
): Promise<boolean | null> => {
  try {
    const replies = from.map((id) => draftOf(sql, id));
    await requireReplies(env, sql, key, replies, user, active);
    return true;
  } catch (error) {
    const code = teammateErrors.codeOf(error);
    if (code === undefined) {
      throw error;
    }
    return code === "teammate.unavailable" ? null : false;
  }
};
/** The latest replies to others than `draft` that were changed before they went out, one for each address, and that a line can rest on: of three months, as habits pass. */
export const changedToo = async (
  env: Env,
  sql: SqlStorage,
  key: Pick<Key, "teammateId">,
  { id, contact_hash: contact }: Draft,
  owner: string
): Promise<Draft[]> => {
  const rows = sql
    .exec<Draft>(
      `${fields} where (d.settled_at is not null) in (0,1) and d.updated_at>? and d.id<>? and t.contact is not null and t.contact_hash<>? and d.lesson is null and (d.copied_edited=1 or json_extract(d.mail,'$.edited')) order by d.updated_at desc,d.id desc limit 20`,
      Date.now() - 90 * 86_400_000,
      id,
      contact
    )
    .toArray();
  const contacts = rows.map((row) => row.contact_hash);
  const latest = rows
    .filter((row, at) => contacts.indexOf(row.contact_hash) === at)
    .slice(0, 4);
  const shown = await Promise.all(
    latest.map(
      async (row) => await showsLine(env, sql, key, [row.id], owner, true)
    )
  );
  return latest.filter((_, at) => shown[at] === true);
};
/** The latest lines its owner said no to. */
export const refusedLinesOf = (
  sql: SqlStorage
): (Taught & { draftId: string })[] =>
  sql
    .exec<{ draftId: string; lesson: string }>(
      "select id draftId,lesson from drafts where lesson is not null and json_extract(lesson,'$.state')='refused' order by updated_at desc limit 20"
    )
    .toArray()
    .map(({ draftId, lesson }) => ({
      ...stored<Taught>(lesson, "object"),
      draftId,
    }));
