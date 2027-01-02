import { playbookSays } from "@grasp-os/shared/playbook";
import { cleanTeammateText } from "@grasp-os/shared/teammates";

import type { Fact, Proof } from "./writing.ts";

export interface Book extends Record<string, SqlStorageValue> {
  version: number;
  body: string;
  created_at: number;
}
export const bookOf = (sql: SqlStorage) =>
  sql
    .exec<Book>("select * from playbook_versions order by version desc limit 1")
    .one();
/**
 * Whether `playbook` holds `message`, what its owner gave it as its work
 * (teammate.ts `takeWork`), whole and as they said it: from the start of a
 * paragraph to the end of a line, so also with more written under it. Not where
 * it is an item under a line of theirs, which may say never to do that. Asked
 * before it is written and wherever it is said to be kept, so the two agree.
 */
export const holdsWhole = (playbook: string, message: string): boolean => {
  const said = cleanTeammateText(message);
  return said !== "" && `\n\n${playbook}\n`.includes(`\n\n${said}\n`);
};
/** Whether any playbook so far held `rule`: read one by one, as there may be many. */
export const everHeld = (sql: SqlStorage, rule: string): boolean => {
  for (const { body } of sql.exec<Pick<Book, "body">>(
    "select body from playbook_versions"
  )) {
    if (playbookSays(body, rule)) {
      return true;
    }
  }
  return false;
};
/** The facts of one person, the oldest first, or the one of an ID. */
export const factsBy = (
  sql: SqlStorage,
  by: "contact_hash" | "id",
  value: string | null
): Fact[] =>
  sql
    .exec<Fact & Record<string, SqlStorageValue>>(
      `select id,person_id "by",created_at at,body text from facts where ${by}=? order by created_at,id`,
      value
    )
    .toArray();
/** Whether what a draft was given of whom it goes to is still kept. */
export const stillNoted = (sql: SqlStorage, given: string[] = []) =>
  given.every((id) => factsBy(sql, "id", id).length > 0);
/**
 * Whether what was written from `version` of the playbook still stands. A
 * learned line never takes that away, only what its owner typed since, or
 * a line they took back; not where that left it at words it stood by
 * before: its own, or those with the lines learned right after it.
 */
export const bookStands = (
  sql: SqlStorage,
  version: number | undefined
): boolean =>
  sql
    .exec(
      "select 1 from playbook_versions p,(select version,body from playbook_versions where learned=0 order by version desc limit 1) typed where p.version>=?1 and (p.version>=typed.version or p.body=typed.body) and not exists(select 1 from playbook_versions where learned=0 and version>?1 and version<=p.version) limit 1",
      version ?? null
    )
    .toArray().length > 0;
/** Whether what was written with `proof` still stands by the playbook and by what is kept of whom it goes to. */
export const proofHolds = (sql: SqlStorage, proof: Proof | null) =>
  bookStands(sql, proof?.bookVersion) && stillNoted(sql, proof?.noted);
