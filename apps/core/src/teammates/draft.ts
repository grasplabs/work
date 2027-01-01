import type { Card, Key, Reason } from "@grasp-os/shared/teammates";
import { z } from "zod";

import { refuse } from "./access.ts";
import type { Row } from "./access.ts";
import { editorsOf, mailOf, signerOf } from "./delivery.ts";
import type { MailRow } from "./delivery.ts";
import type { Taught } from "./lessons.ts";
import type { Proof, Reference, WrittenFrom } from "./writing.ts";

// These columns are written only after validating the corresponding model result
// or bounded extraction. The SQLite schema also enforces JSON validity.
export const stored = <
  T extends Proof | Reference[] | Reason[] | string[] | Taught,
>(
  text: string,
  shape: T extends unknown[] ? "array" : "object"
): T =>
  z
    .custom<T>(
      (value) =>
        value !== null &&
        typeof value === "object" &&
        Array.isArray(value) === (shape === "array")
    )
    .parse(JSON.parse(text));
/** What a draft is being written for, kept until it is. */
const jobSchema = z.strictObject({
  /** Who asked for it; nobody once they are erased. */
  by: z.string().nullable(),
  generation: z.int(),
  /** How often it was begun; not there until it first is. */
  tries: z.int().optional(),
  /** Cut off more than once: it may be what ends the object, so it is written with nothing beside it. */
  alone: z.literal(true).optional(),
  redraft: z
    .strictObject({
      instruction: z.string().nullable(),
      /** What was written before still held, all its files too, so it may be written on. */
      keeps: z.boolean(),
      /** Workflow whose lookup the prior version rested on, kept even when `keeps` is false or a file was removed. */
      found: z.string().optional(),
    })
    .nullable(),
});
export type Job = z.infer<typeof jobSchema>;
export const jobOf = ({ job }: Pick<Draft, "job">): Job =>
  jobSchema.parse(JSON.parse(job ?? "null"));
export interface Draft extends Record<string, SqlStorageValue>, MailRow {
  id: string;
  thread_id: string;
  revision: number;
  state: Card["state"];
  job: string | null;
  lease_until: number | null;
  copied_by: string | null;
  copied_at: number | null;
  copied_edited: number | null;
  settled_at: number | null;
  created_at: number;
  message_id: string;
  body: string | null;
  proof: string | null;
  reasons: string;
  failure: Card["failure"];
  failure_code: string | null;
  updated_at: number;
  contact: string | null;
  /** Null once whom it went to is erased; of one whose mail said no address, a key no address has (`unaddressed`). */
  contact_hash: string | null;
  subject: string;
  task: string;
  /** What whoever asked said of the mail that `task` holds, in their own words (`keptWith`). */
  note: string | null;
  audience: "member" | "former" | "outside";
  suggest_times: number;
  author: string | null;
  /** The workflow that asked for it, for its author. */
  workflow: string | null;
  participant: string | null;
  sync_version: number;
  lesson: string | null;
}
export const iso = (ms: number) => new Date(ms).toISOString();
/** What a draft was written from beside the request's files, for its card. */
export type Sources = Omit<WrittenFrom, "files">;
export const noSources: Sources = {
  evidence: [],
  noted: [],
  found: null,
  skill: null,
};
/** What a card says of a draft nothing was written for. */
export const unwritten = {
  block: "",
  matches: [],
  questions: [],
  uncounted: [],
  unmatched: [],
  priceFiles: [],
  unreadableFiles: [],
  missing: null,
  noReplyReason: null,
  notes: [],
  slots: [],
  timesUntil: null,
};
export const proofOf = ({ proof }: Draft): Proof | null =>
  proof === null ? null : stored<Proof>(proof, "object");
/** All that has to stand for what was written to stand. */
export const restsOf = (proof: Proof | null) => [
  ...(proof?.pins ?? []),
  ...(proof?.rests ?? []),
];
/** Those whose work a draft holds who were erased, also before the clean-up ran (`requireTeammate`). */
export type Gone = ReadonlySet<string | null>;
/** Whether `draft` may still be written again under `row`'s current rights and policy. */
export const canRedraft = (row: Row, draft: Draft): boolean =>
  row.state === "active" &&
  draft.author !== null &&
  draft.contact_hash !== null &&
  (draft.audience !== "outside" || row.outside_mail === "review");
/** With whom what was written goes: whoever's access found what it rests on, who said a fact it was told, and those whose own rewriting it was made from. */
export const behind = (proof: Proof | null) =>
  [
    proof?.reader,
    ...(proof?.readers ?? []),
    ...(proof?.asked ?? []).flatMap(({ by, added }) => (added ? [by] : [])),
  ].filter((person) => typeof person === "string");
export const writtenBy = (draft: Draft) => behind(proofOf(draft));
/** Who said what they wanted changed in `draft`; nobody for whoever is erased. */
export const askersOf = (draft: Draft) =>
  (proofOf(draft)?.asked ?? []).flatMap(({ by, text }) =>
    text === "" ? [] : [by]
  );
/** Whose work is in `draft`, for `requireTeammate` to say who of them is erased. */
export const wroteOf = (draft: Draft) => [
  ...writtenBy(draft),
  ...askersOf(draft),
  ...editorsOf(draft),
  signerOf(draft),
];
/** Whether one of those `draft` was written by is `gone`: what was written is, with them. */
export const ownerGone = (draft: Draft, gone: Gone) =>
  writtenBy(draft).some((person) => gone.has(person));
/** Whether `draft` has an edit, and one whose words may be in it is `gone`. */
export const editorGone = (draft: Draft, gone: Gone) =>
  mailOf(draft)?.edit !== undefined &&
  editorsOf(draft).some((editor) => gone.has(editor));
/** All that was asked for with `draft`: the mail, below what stood over it. */
export const askedIn = ({ note, task }: Draft) =>
  note === null ? task : `${note}\n\n${task}`;
export const isClosed = ({ state }: Draft) =>
  state === "done" || state === "dismissed";
/**
 * Who a draft of thread `t` goes to. One whose mail said no address goes, for
 * all anybody knows, outside: stored as nobody's, as one erased is, whose
 * `contact_hash` went too.
 */
export const audience =
  "iif(t.contact is null and t.contact_hash is not null,'outside',t.audience) audience";
export const joined = `t.contact,t.contact_hash,t.subject,${audience},t.person_id participant,m.person_id author,m.workflow from drafts d join threads t on d.thread_id=t.id join messages m on m.id=d.message_id`;
// Never the request's files, up to 512 KB of text: who shows or writes from
// them reads them (`filesOf`).
export const fields = `select d.*,m.suggest_times,m.body task,(select value->>'text' from json_each(m.files) where value->>'note') note,${joined}`;
export const teammateIdOf = (sql: SqlStorage) =>
  sql
    .exec<{ teammate_id: Key["teammateId"] }>("select teammate_id from meta")
    .one().teammate_id;
export const draftOf = (sql: SqlStorage, id: string) => {
  const [row] = sql.exec<Draft>(`${fields} where d.id=?`, id).toArray();
  return row ?? refuse("not_found");
};
/** The files of the request a draft answers. */
export const filesOf = (
  sql: SqlStorage,
  { message_id }: Pick<Draft, "message_id">
) => {
  const { files } = sql
    .exec<{ files: string }>(
      "select files from messages where id=?",
      message_id
    )
    .one();
  return stored<Reference[]>(files, "array").filter(({ note }) => !note);
};
