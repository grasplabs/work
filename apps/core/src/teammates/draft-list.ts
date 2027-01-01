import type { Became } from "@grasp-os/shared/teammates";

import type { DraftAbout } from "../chat/assistant/history-access.ts";
import type { AskCheck, Parties } from "./access.ts";
import { mailOf } from "./delivery.ts";
import type { MailRow } from "./delivery.ts";
import { behind, joined, restsOf, stored } from "./draft.ts";
import type { Draft } from "./draft.ts";
import { became } from "./tally.ts";
import type { Proof } from "./writing.ts";

/**
 * Whom what a chat reads of a draft is about, `also` of whoever's access or
 * edit is in its text: erasing one of them takes it from the chat
 * (chat/assistant/history-access.ts `erasedDrafts`). An address only as its
 * keyed hash. With the workflow whose data is in it, which its reader may read.
 */
export const aboutOf = (
  draft: Parties & Pick<Draft, "workflow">,
  ...also: (string | null | undefined)[]
): DraftAbout => ({
  people: [...new Set([draft.author, draft.participant, ...also])].filter(
    (person) => typeof person === "string"
  ),
  address: draft.contact_hash,
  ...(draft.workflow !== null && { workflow: draft.workflow }),
});
/** The proof of a review draft that still asks something, to check before counting. */
export const asking =
  "case when d.state='review' and json_extract(d.proof,'$.missing') is not null then d.proof else null end";
export const summary = `select d.id,d.thread_id,d.message_id,d.state,d.revision,d.failure,d.body is not null written,d.lease_until is null queued,d.sync_version,d.updated_at,d.copied_at,d.copied_by,d.copied_edited,json_remove(d.mail,'$.edit','$.signature') mail,d.mail_due,d.decided_by,json_extract(d.proof,'$.reader') reader,json_extract(d.proof,'$.readers') readers,${asking} asking,${became} became,${joined}`;
/** How many distinct questions `missing` holds, matching the page's `questionsIn`. */
const missingCount = (missing: string | null): number =>
  missing === null
    ? 0
    : new Set(
        missing
          .split("; ")
          .map((question) => question.trim())
          .filter((question) => question !== "")
      ).size;
export const askCheckOf = (raw: string | null): AskCheck | null => {
  if (raw === null) {
    return null;
  }
  const proof = stored<Proof>(raw, "object");
  const asks = missingCount(proof.missing);
  if (asks === 0) {
    return null;
  }
  return {
    asks,
    pins: restsOf(proof),
    mailbox: proof.mailbox?.person ?? null,
    found: proof.found?.workflow ?? null,
    readers: behind(proof),
  };
};
/**
 * That the address, subject and request of a `summary` hold each word of a
 * JSON list between them, wherever each stands: "Jan Smit" is in
 * jan.smit@example.com too. SQLite knows no case beyond a to z.
 */
export const saysEach =
  "not exists(select 1 from json_each(?) where instr(lower(coalesce(t.contact,'')||' '||t.subject||' '||m.body),lower(value))=0)";
/** A draft as a list of them has it. */
export type Summary = Parties &
  MailRow &
  Pick<
    Draft,
    | "audience"
    | "contact"
    | "copied_at"
    | "copied_by"
    | "copied_edited"
    | "failure"
    | "id"
    | "message_id"
    | "revision"
    | "state"
    | "subject"
    | "sync_version"
    | "thread_id"
    | "updated_at"
    | "workflow"
  > & {
    ask: AskCheck | null;
    became: Became | null;
    waiting: boolean;
    written: number;
  };
export type SummaryRow = Omit<Summary, "ask" | "waiting"> &
  Record<string, SqlStorageValue> & {
    asking: string | null;
    queued: number;
    reader: string | null;
    readers: string | null;
  };
/** Those whose access or words are in a listed draft. */
export const behindRow = ({ reader, readers }: SummaryRow) => [
  reader,
  ...(readers === null ? [] : stored<string[]>(readers, "array")),
];
/** What became of `row`, once anyone whose work it rests on is `gone`. */
export const becameOf = (
  row: SummaryRow,
  gone: Set<string | null>
): Became | null => {
  if (row.became === null || row.became === "unwritten") {
    return row.became;
  }
  if (
    behindRow(row).some((id) => gone.has(id)) ||
    (gone.has(row.copied_by) &&
      row.state === "done" &&
      mailOf(row)?.state !== "sent")
  ) {
    return "unknown";
  }
  return row.became;
};
