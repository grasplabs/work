import type { SkillLookup } from "@grasp-os/brain/skill-needs";
import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor, AuditEvent } from "@grasp-os/shared/audit";
import { connectErrors } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import { unresolvedPlaceholdersOf } from "@grasp-os/shared/home-skills";
import { teammateActorSchema } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { onlyNames } from "@grasp-os/shared/pasted-mail";
import { playbookSays } from "@grasp-os/shared/playbook";
import type { Identity } from "@grasp-os/shared/rpc";
import {
  cleanTeammateText,
  factsMax,
  replyTextMax,
  teammateErrors,
  teammateInputs,
} from "@grasp-os/shared/teammates";
import type {
  Became,
  Card,
  Decision,
  Input,
  Key,
  Lesson,
  Mailbox,
  Profile,
  Reason,
  Receipt,
  TeammatesApi,
} from "@grasp-os/shared/teammates";
import { workflowResourceErrors } from "@grasp-os/shared/workflow-resources";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { mayReadWorkflowData } from "../apps/provenance.ts";
import { ObjectOutbox } from "../audit/object-outbox.ts";
import {
  emailHashOf,
  emailKeyVersion,
  normalizedEmail,
} from "../auth/erased-people.ts";
import type { DraftAbout } from "../chat/assistant/history-access.ts";
import { memberOf } from "../connections/person.ts";
import { migrateOnWake } from "../db/migrate.ts";
import migrations from "../db/teammate/migrations/migrations.js";
import type { Check, Evidence } from "../home/company-evidence.ts";
import { wakeFor } from "../platform/alarms.ts";
import { CoreObject } from "../platform/durable-objects.ts";
import { allInOrder } from "../platform/in-order.ts";
import {
  checkAddresses,
  changeProfile,
  asksOf,
  copyOf,
  edgesOf,
  mayActSql,
  requestDigest,
  eraseProfile,
  erasing,
  eventFor,
  requireTeammate,
  lookupGone,
  permitted,
  personEdges,
  personIn,
  refuse,
  reviewsTeammate,
  draftVisibility,
  touchEdges,
  visibleAsks,
  workflowSeenBy,
  workflowsShown,
} from "./access.ts";
import type { AskCheck, Edge, Parties, People, Row } from "./access.ts";
import {
  copiedMail,
  copyIn,
  deliveryOf,
  editBy,
  editOf,
  editorsIn,
  editorsOf,
  signatureOf,
  signerOf,
  isLocked,
  mailOf,
  messageOf,
  rewrittenBy,
  wentOut,
} from "./delivery.ts";
import type { Mail, MailRow, Outcome } from "./delivery.ts";
import { addedIn } from "./draft-facts.ts";
import { edgesTo, isOutside, pageOf, targetOf, unaddressed } from "./input.ts";
import type { Target } from "./input.ts";
import type {
  Corrected,
  Taught,
  withTakenOut as WithTakenOut,
} from "./lessons.ts";
import { deleteDrafts, oldDrafts, unlistDeleted } from "./old-drafts.ts";
import { became, ofWorkflows, openOf, tallyOf } from "./tally.ts";
import {
  failureCodeOf,
  nextTry,
  patiently,
  quarterMs,
  triesMost,
} from "./tries.ts";
import type { Hold } from "./tries.ts";
import type {
  Earlier,
  previews,
  Fact,
  Proof,
  Reference,
  Writing,
  WrittenFrom,
} from "./writing.ts";

// These columns are written only after validating the corresponding model result
// or bounded extraction. The SQLite schema also enforces JSON validity.
const stored = <T extends Proof | Reference[] | Reason[] | string[] | Taught>(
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
type Job = z.infer<typeof jobSchema>;
const jobOf = ({ job }: Pick<Draft, "job">): Job =>
  jobSchema.parse(JSON.parse(job ?? "null"));
/** How long one draft may take to write: past it its writer hangs, and it is begun again. */
const leaseMs = 300_000;
/** How soon the alarm looks whether a restart left drafts nobody writes. */
const beatMs = 60_000;
/** How many are written at once, however many wait. */
const writingMost = 8;
/**
 * How many bytes of files those may hold together: each has them several
 * times over in the object's 128 MB.
 */
const writingFilesMost = 1024 * 1024;
/** Where the object keeps its `Hold`. */
const holdKey = "hold";
/**
 * How long a change waits for the projection right after it (`#project`)
 * before the alarm makes it: due at once, the alarm would race it.
 */
const projectGraceMs = 5000;
/** How long an approved reply waits before it is sent, for its reviewer to undo it. */
const undoMs = 5000;
/** How long an approved reply that nobody could check, or ask after, is tried again. */
const sendMostMs = 15 * 60_000;
interface Draft extends Record<string, SqlStorageValue>, MailRow {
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
interface Book extends Record<string, SqlStorageValue> {
  version: number;
  body: string;
  created_at: number;
}
interface Cleanup {
  kind: string;
  lookup: string;
  operation_id: string;
  teammate_id: string;
}
const iso = (ms: number) => new Date(ms).toISOString();
/** What a card says of a draft that its own row doesn't hold. */
interface Around {
  previews: typeof previews;
  proof: Proof | null;
  /** What it was written from still holds. */
  fresh: boolean;
  /** How the teammate works is still what it was written by. */
  sameWays: boolean;
  /** What the teammate waits for before it writes on (`Hold`). */
  waitsFor: string | null;
  people: People;
  workflow?: Card["workflow"];
  /** Whom it goes to is outside the company. */
  outside: boolean;
  /** Who it is shown to. */
  user: string;
}
/** What a draft was written from beside the request's files, for its card. */
type Sources = Omit<WrittenFrom, "files">;
const noSources: Sources = {
  evidence: [],
  noted: [],
  found: null,
  skill: null,
};
/** What a card says of a draft nothing was written for. */
const unwritten = {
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
const proofOf = ({ proof }: Draft): Proof | null =>
  proof === null ? null : stored<Proof>(proof, "object");
// A lookup or personal mail is private to the original reply. Cleanup
// keeps a record of each erased remark but removes its author and words.
const reusableReply = (proof: Proof | null) =>
  proof?.found === undefined &&
  proof?.mailbox === undefined &&
  proof?.asked?.some(({ by }) => by === null) !== true;
/** All that has to stand for what was written to stand. */
const restsOf = (proof: Proof | null) => [
  ...(proof?.pins ?? []),
  ...(proof?.rests ?? []),
];
/**
 * `draft` without what was written, for whoever may not read what it was
 * written from. It stays stored, for whoever may.
 */
const withheld = (draft: Draft, ...why: Reason[]): Draft => ({
  ...draft,
  body: null,
  proof: null,
  reasons: JSON.stringify([
    ...why,
    ...stored<Reason[]>(draft.reasons, "array"),
  ]),
});
/** Those whose work a draft holds who were erased, also before the clean-up ran (`requireTeammate`). */
type Gone = ReadonlySet<string | null>;
/** What `#look` returns: whose work in a draft is erased, and whether its lookup may still be read. */
interface Look {
  gone: Gone;
  found: Check;
}
/** Whether `draft` may still be written again under `row`'s current rights and policy. */
const canRedraft = (row: Row, draft: Draft): boolean =>
  row.state === "active" &&
  draft.author !== null &&
  draft.contact_hash !== null &&
  (draft.audience !== "outside" || row.outside_mail === "review");

/**
 * What `by` asks to have changed in `draft`. Asked while it is being written,
 * it starts again with that and what they asked before it; not over what
 * somebody else asked, whose words are theirs to have erased. Once `draft`
 * already has a proof, `#keepAsked` stores each remark in `proof.asked` and
 * `writtenOn` hands earlier ones to the model in `earlier`, so only the new
 * instruction goes on the job.
 */
const withAsked = (
  draft: Draft,
  by: string,
  instruction: string | undefined
): string | null => {
  if (draft.state !== "writing") {
    return instruction ?? null;
  }
  const { by: asker, redraft } = jobOf(draft);
  if (redraft && asker !== by) {
    refuse("conflict");
  }
  if (draft.proof !== null) {
    return instruction ?? null;
  }
  const combined =
    [redraft?.instruction, instruction].filter(Boolean).join("\n") || null;
  if (
    combined !== null &&
    !teammateInputs.redraft.shape.instruction.safeParse(combined).success
  ) {
    refuse("invalid");
  }
  return combined;
};
/** Refuses to have `read` written again where it can't be, or while nobody can say who may read what was looked up (`found`), as what was written would be lost. Answers whether it still holds, to be written on. */
const requireRedraft = (
  row: Row,
  draft: Draft,
  read: { card: Card; fresh: boolean } | undefined,
  found: Check
): boolean => {
  if (
    !canRedraft(row, draft) ||
    (read?.card.state !== "writing" &&
      read?.card.actions.includes("redraft") !== true)
  ) {
    refuse("changed");
  }
  if (found === "unavailable") {
    refuse("unavailable");
  }
  return read?.fresh === true && found === "current";
};
/** With whom what was written goes: whoever's access found what it rests on, who said a fact it was told, and those whose own rewriting it was made from. */
const behind = (proof: Proof | null) =>
  [
    proof?.reader,
    ...(proof?.readers ?? []),
    ...(proof?.asked ?? []).flatMap(({ by, added }) => (added ? [by] : [])),
  ].filter((person) => typeof person === "string");
const writtenBy = (draft: Draft) => behind(proofOf(draft));
/** Who said what they wanted changed in `draft`; nobody for whoever is erased. */
const askersOf = (draft: Draft) =>
  (proofOf(draft)?.asked ?? []).flatMap(({ by, text }) =>
    text === "" ? [] : [by]
  );
/** Whose work is in `draft`, for `requireTeammate` to say who of them is erased. */
const wroteOf = (draft: Draft) => [
  ...writtenBy(draft),
  ...askersOf(draft),
  ...editorsOf(draft),
  signerOf(draft),
];
/**
 * What reviewers asked to have changed in `draft`, for its card as `user` has
 * it: no word of whoever is `gone`. One of a text that is gone may quote what
 * that rested on, and nobody can say any more who may read that: only whoever
 * wrote it still sees it.
 */
const remarksOf = (
  draft: Draft,
  { people, user }: Pick<Around, "people" | "user">,
  gone: Gone
): Pick<Card, "remarks"> => {
  const remarks = (proofOf(draft)?.asked ?? []).flatMap(
    ({ by, text, textGone }) =>
      text === "" || gone.has(by) || (textGone && by !== user)
        ? []
        : [{ by: personIn(people, by), text }]
  );
  return remarks.length === 0 ? {} : { remarks };
};
/** Whether one of those `draft` was written by is `gone`: what was written is, with them. */
const ownerGone = (draft: Draft, gone: Gone) =>
  writtenBy(draft).some((person) => gone.has(person));
/** What `by` asked for with `redraft`, where nothing was asked before. */
const firstAsked = (
  by: string | null,
  redraft: Job["redraft"]
): NonNullable<Proof["asked"]> =>
  redraft ? [{ by, text: redraft.instruction ?? "" }] : [];
/** The reply the first remark on `draft` was about, while `next` rests on all that did: it is written on from it, with the same looked up, pinned and granted. */
const aboutStill = (draft: Draft, next: Proof) => {
  const last = proofOf(draft);
  return last !== null &&
    draft.body !== null &&
    JSON.stringify(last.found) === JSON.stringify(next.found) &&
    last.grantIds.every((id) => next.grantIds.includes(id)) &&
    last.pins.every((pin) =>
      next.pins.some((each) => JSON.stringify(each) === JSON.stringify(pin))
    )
    ? last.about
    : undefined;
};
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
/**
 * What `user` made of `draft` themselves, where they did. Not once a colleague
 * edited any version of it: their words may be in it, and have to go when they
 * do.
 */
const rewritingOf = (draft: Draft, user: string, { body }: Input<"redraft">) =>
  editorsOf(draft).some((editor) => editor !== user) ||
  draft.body === null ||
  body === draft.body
    ? undefined
    : body;
const keepsPrior = (
  draft: Draft,
  goesOn: boolean,
  removed: readonly number[]
): boolean =>
  (goesOn || draft.proof === null) &&
  removed.length === 0 &&
  !(
    draft.state === "writing" &&
    draft.job !== null &&
    jobOf(draft).redraft?.keeps === false
  );

const redraftJobOf = (
  draft: Draft,
  by: string,
  key: Pick<Input<"redraft">, "generation" | "instruction">,
  redraft: boolean,
  keeps: boolean
): string | null => {
  if (!redraft) {
    return null;
  }
  const found =
    proofOf(draft)?.found?.workflow ??
    (draft.job === null ? undefined : jobOf(draft).redraft?.found);
  const job: Job = {
    by,
    generation: key.generation,
    redraft: {
      instruction: withAsked(draft, by, key.instruction),
      keeps,
      ...(found === undefined ? {} : { found }),
    },
  };
  return JSON.stringify(job);
};

const previousFoundOf = (
  proof: Proof | null,
  redraft: Job["redraft"]
): { workflow: string } | undefined =>
  proof?.found ??
  (redraft?.found === undefined ? undefined : { workflow: redraft.found });

/**
 * What of `draft` the next version is written on. What was written with the
 * access of someone erased is no text to go on with, and no word of theirs is
 * said again. Where another reviewer reads the reply, remarks whose text went
 * away are kept out of the prompt too so they never return through the body.
 */
const writtenOn = (
  draft: Draft,
  redraft: Job["redraft"],
  gone: Gone,
  reviewers: readonly string[]
): Pick<
  Writing,
  "added" | "earlier" | "previous" | "previousFound" | "readers" | "rewritten"
> & { soleOnly?: true } => {
  const proof = proofOf(draft);
  const previousFound = previousFoundOf(proof, redraft);
  if (proof === null || redraft === null || ownerGone(draft, gone)) {
    return previousFound === undefined ? {} : { previousFound };
  }
  const { asked = [], reader, readers = [], rewritten } = proof;
  const otherReads = (by: string | null) =>
    reviewers.some((reviewer) => reviewer !== by);
  const hidden = (each: (typeof asked)[number]) =>
    gone.has(each.by) ||
    (otherReads(each.by) && (each.textGone === true || !redraft.keeps));
  const usedPrivate = asked.some(
    (each) =>
      !hidden(each) &&
      (each.textGone === true || !redraft.keeps) &&
      (each.text !== "" || (each.added?.length ?? 0) > 0)
  );
  // The last is what this one is written for.
  const earlier = asked
    .slice(0, -1)
    .flatMap((each) => (each.text === "" || hidden(each) ? [] : [each.text]));
  return {
    // Also where its text went: the remarks were made of it.
    readers: [...new Set([reader, ...readers])],
    ...(previousFound !== undefined && { previousFound }),
    ...(earlier.length > 0 && { earlier }),
    ...(usedPrivate && { soleOnly: true as const }),
    added: asked.flatMap((each) => (hidden(each) ? [] : (each.added ?? []))),
    ...(redraft.keeps &&
      draft.body !== null && {
        previous: { ...proof, body: rewritten ?? draft.body },
        ...(rewritten !== undefined && { rewritten: true }),
      }),
  };
};
/** Whether `draft` has an edit, and one whose words may be in it is `gone`. */
const editorGone = (draft: Draft, gone: Gone) =>
  mailOf(draft)?.edit !== undefined &&
  editorsOf(draft).some((editor) => gone.has(editor));
/** `draft` without its edit where that goes with an erased editor, and its signature where whoever it is of is `gone`, as the clean-up leaves it. */
const unedited = (draft: Draft, gone: Gone): Draft => {
  const mail = mailOf(draft);
  if (mail === null) {
    return draft;
  }
  const { edit, signature, ...rest } = mail;
  return {
    ...draft,
    mail: JSON.stringify({
      ...rest,
      ...(editorGone(draft, gone) ? {} : { edit }),
      ...(gone.has(signerOf(draft)) ? {} : { signature }),
    }),
  };
};
/**
 * Whom what a chat reads of a draft is about, `also` of whoever's access or
 * edit is in its text: erasing one of them takes it from the chat
 * (chat/assistant/history-access.ts `erasedDrafts`). An address only as its
 * keyed hash. With the workflow whose data is in it, which its reader may read.
 */
const aboutOf = (
  draft: Parties & Pick<Draft, "workflow">,
  ...also: (string | null | undefined)[]
): DraftAbout => ({
  people: [...new Set([draft.author, draft.participant, ...also])].filter(
    (person) => typeof person === "string"
  ),
  address: draft.contact_hash,
  ...(draft.workflow !== null && { workflow: draft.workflow }),
});
/**
 * What a person says in a chat of the mail in `task`: a note to follow, from
 * whoever checks the teammate's drafts. Anyone else may ask, but not say how
 * it answers: their words stay with the mail, as in the form.
 */
const notedOf = (own: string, task: string, checks: boolean) => {
  if (own === "") {
    return { note: null, asked: task };
  }
  return checks
    ? { note: own, asked: task }
    : { note: null, asked: `${own}\n\n${task}` };
};
/** All that was asked for with `draft`: the mail, below what stood over it. */
const askedIn = ({ note, task }: Draft) =>
  note === null ? task : `${note}\n\n${task}`;
const isClosed = ({ state }: Draft) =>
  state === "done" || state === "dismissed";
const actor = (row: Row) =>
  teammateActorSchema.parse({
    type: "teammate",
    teammateId: row.id,
    ownerId: row.owner_id,
    generation: row.generation,
  });
/** Who checks what `row`'s teammate writes. */
const reviewersOf = ({ owner_id: owner, backup_id: backup }: Row) =>
  [owner, backup].filter((id) => id !== null);
/**
 * Who a draft of thread `t` goes to. One whose mail said no address goes, for
 * all anybody knows, outside: stored as nobody's, as one erased is, whose
 * `contact_hash` went too.
 */
const audience =
  "iif(t.contact is null and t.contact_hash is not null,'outside',t.audience) audience";
const joined = `t.contact,t.contact_hash,t.subject,${audience},t.person_id participant,m.person_id author,m.workflow from drafts d join threads t on d.thread_id=t.id join messages m on m.id=d.message_id`;
// Never the request's files, up to 512 KB of text: who shows or writes from
// them reads them (`#files`).
const fields = `select d.*,m.suggest_times,m.body task,(select value->>'text' from json_each(m.files) where value->>'note') note,${joined}`;
/** The proof of a review draft that still asks something, to check before counting. */
const asking =
  "case when d.state='review' and json_extract(d.proof,'$.missing') is not null then d.proof else null end";
const summary = `select d.id,d.thread_id,d.message_id,d.state,d.revision,d.failure,d.body is not null written,d.lease_until is null queued,d.sync_version,d.updated_at,d.copied_at,d.copied_by,d.copied_edited,json_remove(d.mail,'$.edit','$.signature') mail,d.mail_due,d.decided_by,json_extract(d.proof,'$.reader') reader,json_extract(d.proof,'$.readers') readers,${asking} asking,${became} became,${joined}`;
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
const askCheckOf = (raw: string | null): AskCheck | null => {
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
const saysEach =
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
type SummaryRow = Omit<Summary, "ask" | "waiting"> &
  Record<string, SqlStorageValue> & {
    asking: string | null;
    queued: number;
    reader: string | null;
    readers: string | null;
  };
/** Those whose access or words are in a listed draft. */
const behindRow = ({ reader, readers }: SummaryRow) => [
  reader,
  ...(readers === null ? [] : stored<string[]>(readers, "array")),
];
/** What became of `row`, once anyone whose work it rests on is `gone`. */
const becameOf = (row: SummaryRow, gone: Set<string | null>): Became | null => {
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
export class Teammate extends CoreObject {
  readonly #sql = this.ctx.storage.sql;
  readonly #outbox: ObjectOutbox;
  #tail = Promise.resolve(true);
  /** Who writes which draft now; one that is stopped keeps nothing of its answer. */
  readonly #writers = new Map<string, AbortController>();
  /** What each of them writes from, once it is known. A restart forgets it, as it does the writer. */
  readonly #reading = new WeakMap<AbortSignal, readonly Evidence[]>();
  /** The replies it looks at now for what they teach (`#learn`); a restart ends the look and forgets it here. */
  readonly #looks = new Set<{ draftId: string }>();
  /**
   * The revision of a draft whose text someone was last shown, its evidence
   * checked for them. An answer to what they do with it repeats that text to
   * them alone: it asks for no evidence itself. A restart forgets it, and
   * their next read shows the text again.
   */
  readonly #shown = new Map<string, number>();
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    migrateOnWake(ctx, migrations);
    this.#outbox = new ObjectOutbox(ctx, this.env, () => {
      this.#wake();
    });
    // Nobody writes yet in an object that only just began (`#expire`).
    this.#sql.exec(
      "update drafts set lease_until=0 where state='writing' and lease_until>0"
    );
  }
  async #serial<T>(run: () => Promise<T> | T): Promise<T> {
    const before = this.#tail;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    this.#tail = promise;
    await before;
    try {
      return await run();
    } finally {
      resolve(true);
    }
  }
  #wake() {
    const now = Date.now();
    const beat = now + beatMs;
    const hold = this.#hold();
    // While somebody writes, stay a minute from now so a restart is noticed
    // without spinning on a hold whose moment already passed. Otherwise a
    // waiting draft's moment is fixed, so other work on the Soul can't push it.
    const waiting = this.#writers.size > 0 ? beat : (hold?.until ?? now);
    wakeFor(this.ctx, [
      () => this.#outbox.nextWake(),
      () =>
        this.#sql
          .exec<{ at: number | null }>(
            "select min(at) at from (select min(sync_due) at from drafts union all select min(mail_due) from drafts union all select min(case when lease_until is not null then min(lease_until,?1) when ?2=0 and body is not null and ?4 is not null then min(?3,max(updated_at,?4)+?5) else ?3 end) from drafts where state='writing' union all select prepare_until from meta)",
            beat,
            this.#writers.size,
            waiting,
            hold?.since ?? null,
            quarterMs
          )
          .one().at,
    ]);
  }
  /** What the teammate waits for. One nobody asked after for long is over: a new failure starts afresh. */
  #hold() {
    const hold = this.ctx.storage.kv.get<Hold>(holdKey);
    return hold !== undefined && hold.until + quarterMs > Date.now()
      ? hold
      : undefined;
  }
  #commit<T>(event: AuditEvent, write: () => T): T {
    this.#outbox.refuseWhenFull();
    const result = this.ctx.storage.transactionSync(() => {
      const value = write();
      this.#outbox.add(event);
      return value;
    });
    this.#outbox.deliverSoon();
    this.#wake();
    return result;
  }
  #version() {
    return this.#sql
      .exec<{ n: number }>(
        "update meta set next_version=next_version+1 where terminal=0 returning next_version n"
      )
      .one().n;
  }
  /**
   * What every step of a draft writes besides, in the step's own
   * transaction: a revision, so whoever acts on the one before finds it
   * changed, and its place in the lists of drafts, told anew (`#project`).
   * A step that tells them itself once it is kept leaves the alarm to do
   * it a moment later (`projectGraceMs`), for when it couldn't; one that
   * doesn't passes `now` as `due`, and the alarm does.
   */
  #moved(id: string, now = Date.now(), due = now + projectGraceMs) {
    this.#sql.exec(
      "update drafts set revision=revision+1,sync_version=?,sync_due=?,updated_at=? where id=?",
      this.#version(),
      due,
      now,
      id
    );
  }
  #book() {
    return this.#sql
      .exec<Book>(
        "select * from playbook_versions order by version desc limit 1"
      )
      .one();
  }
  #id() {
    return this.#sql
      .exec<{ teammate_id: Key["teammateId"] }>("select teammate_id from meta")
      .one().teammate_id;
  }
  #draft(id: string) {
    const [row] = this.#sql.exec<Draft>(`${fields} where d.id=?`, id).toArray();
    return row ?? refuse("not_found");
  }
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
  async #history(draft: Draft): Promise<Earlier[]> {
    if (
      draft.contact === null ||
      (draft.workflow === null && draft.participant === draft.author) ||
      onlyNames(draft.task, draft.contact)
    ) {
      return [];
    }
    const rows: Draft[] = [];
    for (const row of this.#sql.exec<Draft>(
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
    const whose = (row: Draft) => [...wroteOf(row), row.copied_by];
    const gone = await this.#gone(
      ...rows.flatMap((row) => [row.author, ...whose(row)])
    );
    return rows
      .filter(({ author }) => !gone.has(author))
      .map((row) => {
        const proof = proofOf(row);
        const out =
          row.state === "done" &&
          reusableReply(proof) &&
          this.#stillNoted(proof?.noted) &&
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
            ...this.#files(row).flatMap(({ added, name, text }) =>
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
  }
  /** The files of the request a draft answers. */
  #files({ message_id }: Pick<Draft, "message_id">) {
    const { files } = this.#sql
      .exec<{ files: string }>(
        "select files from messages where id=?",
        message_id
      )
      .one();
    return stored<Reference[]>(files, "array").filter(({ note }) => !note);
  }
  prepare(id: string, body: string, until: number) {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec(
        "insert into meta(singleton,teammate_id,next_version,prepare_until) values(1,?,0,?)",
        id,
        until
      );
      this.#sql.exec(
        "insert into playbook_versions(version,body,created_at) values(1,?,?)",
        body,
        Date.now()
      );
    });
    this.#wake();
  }
  async calendar(by: Identity, input: Input<"calendar">): Promise<Profile> {
    const { changeCalendar } = await import("./calendar.ts");
    return await this.#serial(
      async () => await changeCalendar(this.env, by, input)
    );
  }
  async update(by: Identity, input: Input<"update">): Promise<Profile> {
    return await this.#serial(async () => {
      const { profile, interrupt } = await changeProfile(this.env, by, input);
      // What it waited for may be over: a pause, an owner it didn't have.
      if (interrupt) {
        this.ctx.storage.kv.delete(holdKey);
        this.#interrupt();
      } else {
        this.#writeWaiting();
      }
      return profile;
    });
  }
  async erase(by: Identity, input: Key, address?: string): Promise<Receipt> {
    return await this.#serial(
      async () => await eraseProfile(this.env, by, input, address)
    );
  }
  async playbook(
    user: string,
    key: Input<"playbook">
  ): ReturnType<TeammatesApi["playbook"]> {
    const page = pageOf(key);
    const rows = this.#sql
      .exec<Book>(
        "select * from playbook_versions where version<? order by version desc limit ?",
        page.at ?? Number.MAX_SAFE_INTEGER,
        page.limit + 1
      )
      .toArray();
    const result = page.finish(
      rows.map(({ version, body, created_at }) => ({
        version,
        body: cleanTeammateText(body),
        createdAt: iso(created_at),
      })),
      (item) => [item.version, ""]
    );
    await requireTeammate(this.env, user, key, "playbook");
    return result;
  }
  /**
   * The playbook as it stands, for a chat with it of someone who may read
   * it (chat/teammate.ts): read with nothing awaited after the check of
   * their right to it.
   */
  async instructions(
    user: string,
    key: Pick<Key, "teammateId">
  ): Promise<string> {
    await requireTeammate(this.env, user, key, "playbook");
    return this.#book().body;
  }
  async savePlaybook(by: Identity, key: Input<"savePlaybook">) {
    return await this.#serial(async () => {
      await requireTeammate(this.env, by.userId, key, "owner");
      if (this.#book().version !== key.version) {
        return refuse("conflict");
      }
      const version = this.#saveBook(by, key, key.body, false);
      this.#interrupt();
      return { version };
    });
  }
  /** Refuses `user` a draft while they may not read what the workflow that asked for it may have read. */
  async #workflowShown({ workflow }: Pick<Draft, "workflow">, user: string) {
    if (workflow !== null) {
      const { shown, unchecked } = await workflowsShown(this.env, user, [
        workflow,
      ]);
      if (shown.length === 0) {
        refuse(unchecked ? "unavailable" : "not_found");
      }
    }
  }
  /**
   * All that lets `user` look at `draft`: they may read what the workflow
   * behind it did and what was looked up for it, they check the teammate's
   * replies (`active`: of one that works now), and nobody the draft is about
   * was erased. `acting`: whoever takes part in it may still act too.
   * Workflows take several questions, so they go first: who may is the last
   * thing asked, and in one. This is asked right before what it allows.
   * Whoever doesn't check its replies was refused before (`requireTeammate`),
   * and heard nothing of the draft. Answers whose work in it is gone, and whether
   * `user` may still read what was looked up for it.
   */
  async #look(
    user: string,
    key: Key,
    draft: Draft,
    active = false,
    acting = active
  ): Promise<Look> {
    await this.#workflowShown(draft, user);
    const found = await this.#mayReadFound(user, draft);
    const { gone } = await requireTeammate(
      this.env,
      user,
      key,
      "review",
      active ? "working" : "any",
      {
        parties: draft,
        acting,
        wrote: wroteOf(draft),
      }
    );
    return { gone, found };
  }
  /** Takes back what it asks its owner now. */
  #unask() {
    this.#sql.exec(
      "update drafts set lesson=null where lesson is not null and json_extract(lesson,'$.state')='open'"
    );
  }
  /**
   * Takes back the lines that rest on the reply `id`, also where one is kept
   * with another: the one it asks, and those its owner said no to, which the
   * model is told with each next look. One they said yes to is theirs.
   */
  #forget(id: string) {
    this.#sql.exec(
      "update drafts set lesson=null where lesson is not null and json_extract(lesson,'$.state')<>'kept' and exists(select 1 from json_each(lesson,'$.from') where value=?)",
      id
    );
  }
  /**
   * Saves the playbook as its owner has it now, as its next version.
   * `learned`: what was written from the one before still stands (`#stands`).
   * `settle` settles what it asks its owner: it was asked of the one before.
   */
  #saveBook(
    by: Identity,
    key: Key,
    body: string,
    learned: boolean,
    settle = () => {
      this.#unask();
    }
  ) {
    const version = this.#book().version + 1;
    this.#commit(
      eventFor(actorOf(by), key, "playbook.saved", {
        version,
        ...(learned && { learned }),
      }),
      () => {
        this.#sql.exec(
          "insert into playbook_versions(version,body,updated_by,created_at,learned) values(?,?,?,?,?)",
          version,
          body,
          by.userId,
          Date.now(),
          Number(learned)
        );
        settle();
      }
    );
    return version;
  }
  /**
   * What `by` tells it for good (chat/teammate-notes.ts), in the words they
   * were shown: a line of the playbook, or a fact about one person.
   */
  async tell(by: Identity, { about, ...note }: Input<"tell">): Promise<void> {
    await (about === null
      ? this.#tellAll(by, note)
      : this.#tellAbout(by, about, note));
  }
  /**
   * Changes one line of the playbook. As with a learned one (`learn`), what
   * waits to be checked stands, unless a line is taken out, or one comes back
   * that any playbook before held (an undo, or told again).
   */
  async #tellAll(
    by: Identity,
    { teammateId, says, replaces }: Omit<Input<"tell">, "about">
  ) {
    const { toldTo } = await import("./lessons.ts");
    await this.#serial(async () => {
      const { generation } = await requireTeammate(
        this.env,
        by.userId,
        { teammateId },
        "owner"
      );
      const book = this.#book();
      const body = toldTo(book.body, { says, replaces }) ?? refuse("conflict");
      if (body === book.body) {
        return;
      }
      const typed = says === null || this.#everHeld(says);
      this.#saveBook(by, { teammateId, generation }, body, !typed);
      if (typed) {
        this.#interrupt();
      }
    });
  }
  /** Whether any playbook so far held `rule`: read one by one, as there may be many. */
  #everHeld(rule: string): boolean {
    for (const { body } of this.#sql.exec<Pick<Book, "body">>(
      "select body from playbook_versions"
    )) {
      if (playbookSays(body, rule)) {
        return true;
      }
    }
    return false;
  }
  /**
   * Keeps a fact about the one person `about` writes from, or forgets the one
   * that `replaces` holds: forgetting asks for no more than the right to
   * check its replies, also while it is paused.
   */
  async #tellAbout(
    by: Identity,
    about: string,
    { teammateId, says, replaces }: Omit<Input<"tell">, "about">
  ) {
    const key = { teammateId };
    const check = async () =>
      await requireTeammate(
        this.env,
        by.userId,
        key,
        "review",
        says === null ? "any" : "working"
      );
    const row = await check();
    const target =
      says === null ? null : await targetOf(this.env, about, row.outside_mail);
    const edges =
      target === null
        ? []
        : [
            ...(await personEdges(this.env, by.userId)),
            ...(await edgesTo(this.env, target)),
          ];
    const hash = target?.hash ?? (await emailHashOf(this.env, about));
    await this.#serial(async () => {
      const { generation } = await check();
      const kept = this.#facts("contact_hash", hash);
      const old = kept.find(({ text }) => text === replaces);
      const fresh =
        says !== null &&
        target !== null &&
        !kept.some(({ text }) => text === says);
      if (old === undefined && !fresh) {
        return;
      }
      if (fresh) {
        if (kept.length >= factsMax) {
          throw teammateErrors.create("teammate.fact_limit");
        }
        await checkAddresses(this.env, teammateId, edges);
        await this.#reach({ teammateId, generation }, target, edges);
      }
      this.#commit(
        eventFor(actorOf(by), { teammateId, generation }, "fact.changed", {
          kept: fresh,
        }),
        () => {
          if (old !== undefined) {
            this.#sql.exec("delete from facts where id=?", old.id);
          }
          if (fresh) {
            this.#sql.exec(
              "insert into facts(id,contact_hash,about_id,person_id,body,created_at) values(?,?,?,?,?,?)",
              `tmfact_${crypto.randomUUID()}`,
              hash,
              target.person,
              by.userId,
              says,
              Date.now()
            );
          }
        }
      );
    });
  }
  /**
   * What it keeps about one person, the oldest first, for `user`, who checks
   * its replies: their right to it is asked after it was read, and before
   * whether that person was erased, which is no colleague's to learn. An
   * erasure hides at once what `cleanup` still has to delete: all of it with
   * whom it is about, and with who said it what they did.
   */
  async facts(
    user: string,
    { teammateId, about }: Input<"facts">
  ): Promise<Fact[]> {
    const hash = await emailHashOf(this.env, about);
    const kept = this.#facts("contact_hash", hash);
    const { gone } = await requireTeammate(
      this.env,
      user,
      { teammateId },
      "review",
      "any",
      {
        parties: { author: null, participant: null, contact_hash: hash },
        acting: false,
        wrote: kept.map(({ by }) => by),
      }
    );
    return kept.filter(({ by }) => !gone.has(by));
  }
  /** The facts of one person, the oldest first, or the one of an ID. */
  #facts(by: "contact_hash" | "id", value: string | null): Fact[] {
    return this.#sql
      .exec<Fact & Record<string, SqlStorageValue>>(
        `select id,person_id "by",created_at at,body text from facts where ${by}=? order by created_at,id`,
        value
      )
      .toArray();
  }
  /** Whether what a draft was given of whom it goes to is still kept. */
  #stillNoted(given: string[] = []) {
    return given.every((id) => this.#facts("id", id).length > 0);
  }
  /**
   * Whether what was written from `version` of the playbook still stands. A
   * learned line never takes that away, only what its owner typed since, or
   * a line they took back; not where that left it at words it stood by
   * before: its own, or those with the lines learned right after it.
   */
  #stands(version: number | undefined): boolean {
    return (
      this.#sql
        .exec(
          "select 1 from playbook_versions p,(select version,body from playbook_versions where learned=0 order by version desc limit 1) typed where p.version>=?1 and (p.version>=typed.version or p.body=typed.body) and not exists(select 1 from playbook_versions where learned=0 and version>?1 and version<=p.version) limit 1",
          version ?? null
        )
        .toArray().length > 0
    );
  }
  /** Whether what was written with `proof` still stands by the playbook and by what is kept of whom it goes to. */
  #holds(proof: Proof | null) {
    return this.#stands(proof?.bookVersion) && this.#stillNoted(proof?.noted);
  }
  /** What the teammate asks its owner now, one line at a time. */
  #asks(): (Lesson & Pick<Taught, "from"> & { draftId: string }) | undefined {
    const [asked] = this.#sql
      .exec<{ draftId: string; lesson: string }>(
        "select id draftId,lesson from drafts where lesson is not null and json_extract(lesson,'$.state')='open'"
      )
      .toArray();
    if (asked === undefined) {
      return undefined;
    }
    const { rule, replaces, from } = stored<Taught>(asked.lesson, "object");
    return { draftId: asked.draftId, rule, replaces, from };
  }
  /** How `draft` was corrected before it went out, or nothing where it wasn't or nobody knows. */
  #corrected(draft: Draft): Corrected | undefined {
    const proof = proofOf(draft);
    const out = wentOut(draft, proof?.block ?? "");
    const asked = (proof?.asked ?? []).filter(({ text }) => text !== "");
    const typed = asked.flatMap(({ text, textGone }) =>
      textGone ? [] : [text]
    );
    if (
      proof === null ||
      !this.#stillNoted(proof.noted) ||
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
      files: this.#files(draft),
      found: proof.found,
      pins: restsOf(proof),
      // Also what was told about them since it was written.
      noted: this.#facts("contact_hash", draft.contact_hash).map(
        ({ text }) => text
      ),
      typed,
      textless: asked.flatMap(({ text, textGone }) => (textGone ? [text] : [])),
      out: asked.flatMap((each) => each.out ?? []),
      written: messageOf({ ...draft, block }).text,
      about: about && messageOf({ ...draft, body: about.text, block }).text,
      sent: out.text,
    };
  }
  /** The latest replies to others than `draft` that were changed before they went out, one for each address, and that a line can rest on: of three months, as habits pass. */
  async #changedToo(
    key: Pick<Key, "teammateId">,
    { id, contact_hash: contact }: Draft,
    owner: string
  ): Promise<Draft[]> {
    const rows = this.#sql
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
      latest.map(async (row) => await this.#shows(key, [row.id], owner, true))
    );
    return latest.filter((_, at) => shown[at] === true);
  }
  /**
   * The teammate for `owner`, who is asked about a line that rests on
   * `replies`: refused once the text of one is gone with its evidence, or
   * what it was written from is erased and its text still has to go, or
   * somebody whose words are in one is erased, also while `cleanup` still has
   * to take them, and where they may not read what one was written from, of
   * each reply and not only of the one it is kept with. Who may is the last
   * thing asked.
   */
  async #restsOn(
    key: Pick<Key, "teammateId"> & Partial<Key>,
    replies: Draft[],
    owner: string,
    active = false
  ) {
    await Promise.all(
      replies.map(async (each) => {
        const found = await this.#mayReadFound(owner, each);
        if (found !== "current") {
          refuse(found === "unavailable" ? "unavailable" : "not_found");
        }
        await this.#allowed(key, each, owner, active);
      })
    );
    const { verifyCompanyEvidence } =
      await import("../home/company-evidence.ts");
    const state = await verifyCompanyEvidence(
      this.env,
      owner,
      replies.flatMap((each) => restsOf(proofOf(each)))
    );
    if (state !== "current" && state !== "changed") {
      refuse(state === "unavailable" ? "unavailable" : "not_found");
    }
    const row = await requireTeammate(
      this.env,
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
      replies.some(({ id }) => this.#corrected(this.#draft(id)) === undefined)
      ? refuse("not_found")
      : row;
  }
  /** Whether `user` may be shown a line that rests on the replies `from` (`#restsOn`); null where that can't be checked now. */
  async #shows(
    key: Pick<Key, "teammateId"> & Partial<Key>,
    from: readonly string[],
    user: string,
    active = false
  ): Promise<boolean | null> {
    try {
      const replies = from.map((id) => this.#draft(id));
      await this.#restsOn(key, replies, user, active);
      return true;
    } catch (error) {
      const code = teammateErrors.codeOf(error);
      if (code === undefined) {
        throw error;
      }
      return code === "teammate.unavailable" ? null : false;
    }
  }
  /** The latest lines its owner said no to. */
  #refused(): (Taught & { draftId: string })[] {
    return this.#sql
      .exec<{ draftId: string; lesson: string }>(
        "select id draftId,lesson from drafts where lesson is not null and json_extract(lesson,'$.state')='refused' order by updated_at desc limit 20"
      )
      .toArray()
      .map(({ draftId, lesson }) => ({
        ...stored<Taught>(lesson, "object"),
        draftId,
      }));
  }
  /** Looks what the reply `id`, which just went out, teaches (`#lessonOf`). A look that a restart cuts off isn't made up for. */
  #learn(id: string, by: string | null) {
    if (by === null) {
      return;
    }
    const look = { draftId: id };
    this.#looks.add(look);
    this.ctx.waitUntil(
      (async () => {
        try {
          await this.#lessonOf(id, by);
        } catch (error) {
          log.warn("teammate.lesson_failed", {
            draftId: id,
            ...errorFields(error),
          });
        } finally {
          this.#looks.delete(look);
        }
      })()
    );
  }
  /**
   * Keeps the line that corrections of `id` and others like it teach, for the
   * owner to be asked about: one at a time, in the place of one they may not
   * be shown any more.
   */
  async #lessonOf(id: string, by: string) {
    const draft = this.#draft(id);
    const latest = this.#corrected(draft);
    if (latest === undefined || draft.lesson !== null) {
      return;
    }
    const key = { teammateId: this.#id() };
    const { owner_id: owner } = await requireTeammate(
      this.env,
      by,
      key,
      "review",
      "working"
    );
    if (owner === null) {
      return;
    }
    /** Whether it asks them something already: a line they may be shown, or may be for all it can tell now. */
    const asks = async () => {
      const open = this.#asks();
      return (
        open !== undefined &&
        (await this.#shows(key, open.from, owner)) !== false
      );
    };
    if (await asks()) {
      return;
    }
    const others = await this.#changedToo(key, draft, owner);
    const corrected = [
      latest,
      ...others.flatMap((other) => this.#corrected(other) ?? []),
    ] as const;
    const no = this.#refused();
    const shown = await Promise.all(
      no.map(async ({ from }) => await this.#shows(key, from, owner, true))
    );
    const refused = no.filter((_, at) => shown[at] === true);
    const check = async (from: string[]) => {
      const replies = from.map((each) => this.#draft(each));
      return await this.#restsOn(key, replies, owner, true);
    };
    const row = await check([id]);
    const book = this.#book();
    const { lessonFrom } = await import("./lessons.ts");
    const lesson = await lessonFrom(this.env, {
      owner,
      corrected,
      role: row.role,
      playbook: book.body,
      refused: no.map(({ rule }) => rule),
      told: refused.map(({ rule }) => rule),
      trigger: actor(row),
      provenance: [key.teammateId, id],
      check: async (from) => {
        // Somebody may be erased since they were read.
        await Promise.all(refused.map(async (each) => await check(each.from)));
        const currentRow = await check(from);
        // Cleanup can erase a refused rule or a single remark while
        // leaving a valid correction by somebody else, and a role or
        // playbook edit can make pending instructions stale. Check these
        // snapshots together after the last permission read, including on
        // retries.
        const current = this.#refused();
        const used = corrected.filter((each) => from.includes(each.id));
        const now = used.map(({ id: source }) =>
          this.#corrected(this.#draft(source))
        );
        if (
          currentRow.role !== row.role ||
          this.#book().version !== book.version
        ) {
          refuse("conflict");
        }
        if (
          refused.some(
            (each) =>
              !current.some(
                (entry) =>
                  entry.draftId === each.draftId && entry.rule === each.rule
              )
          ) ||
          JSON.stringify(now) !== JSON.stringify(used)
        ) {
          refuse("not_found");
        }
      },
    });
    if (lesson === null) {
      return;
    }
    await this.#serial(async () => {
      if (await asks()) {
        return;
      }
      const currentRow = await check(lesson.from);
      const rests = corrected.filter((each) => lesson.from.includes(each.id));
      const drafts = rests.map((each) => this.#draft(each.id));
      const now = drafts.map((each) => this.#corrected(each));
      if (
        // One that taught a line meanwhile was answered for already.
        drafts.some((each) => each.lesson !== null) ||
        JSON.stringify(now) !== JSON.stringify(rests) ||
        currentRow.role !== row.role ||
        this.#book().version !== book.version ||
        // They said no to something since, which the model wasn't told.
        this.#refused().some(({ draftId }) =>
          no.every((each) => each.draftId !== draftId)
        )
      ) {
        return;
      }
      this.#unask();
      this.#sql.exec(
        "update drafts set lesson=? where id=? and lesson is null",
        JSON.stringify({ ...lesson, state: "open" } satisfies Taught),
        id
      );
    });
  }
  /**
   * Its owner's answer to the line it asked about, or the taking back of one
   * they kept: only of that very line. With a yes, what waits stays as it is.
   * A question that rests on a line taken back goes with it, no other does.
   */
  async learn(
    by: Identity,
    { draftId, rule, replaces, keep, ...key }: Input<"learn">
  ) {
    const { learned, unlearned } = await import("./lessons.ts");
    await this.#serial(async () => {
      await this.#allowed(key, this.#draft(draftId), by.userId);
      const taught = this.#draft(draftId).lesson;
      if (keep && taught !== null) {
        const { from } = stored<Taught>(taught, "object");
        await this.#restsOn(
          key,
          from.map((id) => this.#draft(id)),
          by.userId
        );
      } else {
        await requireTeammate(this.env, by.userId, key, "owner");
      }
      const { lesson } = this.#draft(draftId);
      const {
        state,
        from: _,
        ...line
      } = lesson === null
        ? refuse("conflict")
        : stored<Taught>(lesson, "object");
      const answer = keep ? "kept" : "refused";
      if (
        line.rule !== rule ||
        line.replaces !== replaces ||
        (state === "refused" && keep)
      ) {
        refuse("conflict");
      }
      const answered = () => {
        this.#sql.exec(
          "update drafts set lesson=json_set(lesson,'$.state',?) where id=?",
          answer,
          draftId
        );
      };
      // The playbook changes with a yes, and with taking one back.
      if (keep === (state === "kept")) {
        answered();
      } else {
        const book = this.#book();
        const body =
          (keep ? learned : unlearned)(book.body, line) ?? refuse("conflict");
        // Taking one back is as if they typed the playbook without it.
        this.#saveBook(by, key, body, keep, () => {
          answered();
          const asked = keep ? undefined : this.#asks();
          if (asked !== undefined && learned(body, asked) === null) {
            // It would take the place of what just went: no yes can count.
            this.#unask();
          }
        });
        if (!keep) {
          this.#interrupt();
        }
      }
    });
  }
  /**
   * Refuses `draft` once somebody it is about is erased, and to `user`, who
   * looks at it, while they may not read what the workflow that asked for it
   * may have read. Nobody looks while it is written, nor as a run asks again.
   */
  async #allowed(
    key: Pick<Key, "teammateId">,
    draft: Parties & Pick<Draft, "workflow">,
    user: string | null,
    active = false
  ) {
    const edges = edgesOf(draft);
    if (
      edges.length &&
      (await drizzle(this.env.DB).get<{ ok: number }>(
        sql`select 1 ok where ${permitted(key.teammateId, edges, active)}`
      )) === undefined
    ) {
      refuse("not_found");
    }
    if (user !== null) {
      await this.#workflowShown(draft, user);
    }
  }
  /**
   * The draft that `request` made, or an open one that `twinOf` asked for in
   * the very same words (`hash`).
   */
  async #madeFor(
    teammateId: Key["teammateId"],
    request: string,
    hash: string,
    twinOf: string | null
  ) {
    const [prior] = this.#sql
      .exec<{
        id: string;
        input_hash: string;
        draftId: string;
        request_key: string;
      }>(
        "select m.id,m.input_hash,d.id draftId,m.request_key from messages m join drafts d on d.message_id=m.id where m.request_key=?1 or (m.person_id=?2 and m.workflow is null and m.input_hash=?3 and (d.state='writing' or (d.state='review' and d.failure is null))) order by m.request_key=?1 desc limit 1",
        request,
        twinOf,
        hash
      )
      .toArray();
    if (prior === undefined) {
      return null;
    }
    const { id, draftId } = prior;
    const existing = prior.request_key !== request;
    if (!existing && prior.input_hash !== hash) {
      return refuse("conflict");
    }
    await this.#allowed({ teammateId }, this.#draft(draftId), null);
    return { id, draftId, existing };
  }
  /**
   * `by`'s work for the teammate, or, with `run`, a workflow run's for them
   * (workflows/teammate-calls.ts): the draft its step asked for, once for
   * each key, never one someone asked for beside it. A run looked at no form,
   * so it gives no generation and takes the teammate as it is. Nor did a chat
   * (chat/teammate-tools.ts), whose files are read already, whose mail may
   * say no address (`to`), and where the person may say of it, in words of
   * their `own`, how to answer.
   */
  async assign(
    by: Pick<Identity, "userId" | "staff">,
    input: Omit<Input<"assign">, "generation" | "to"> &
      Partial<Key> & { to: string | null },
    run?: { workflow: string; run: string },
    chat?: { own: string; files: Reference[] }
  ): ReturnType<TeammatesApi["assign"]> {
    const { teammateId, subject, task, suggestTimes } = input;
    const seen = { teammateId, generation: input.generation };
    const check = async () =>
      await requireTeammate(this.env, by.userId, seen, "public", "working");
    const request = await requestDigest(this.env, [
      "assign",
      by.userId,
      teammateId,
      input.key,
    ]);
    const hashOf = async (files: readonly Reference[]) =>
      await requestDigest(this.env, [
        input.to === null ? null : normalizedEmail(input.to),
        subject,
        task,
        files.map((file) => [file.name, file.digest]),
        suggestTimes,
        ...(chat ? [chat.own] : []),
      ]);
    if (run !== undefined) {
      // What its step made already stands, whatever the teammate takes now.
      await requireTeammate(this.env, by.userId, seen);
      const made = await this.#madeFor(
        teammateId,
        request,
        await hashOf([]),
        null
      );
      if (made !== null) {
        return made;
      }
    }
    const row = await check();
    if (suggestTimes && row.starter !== "demos") {
      return refuse("invalid");
    }
    const thread = `tmthread_${crypto.randomUUID()}`;
    const target =
      input.to === null
        ? unaddressed(thread, row.outside_mail)
        : await targetOf(this.env, input.to, row.outside_mail);
    const { keptWith, references, validateReferences } =
      await import("./writing.ts");
    const files =
      chat?.files ??
      (await references(this.env, input.files, async () => {
        await check();
      }));
    validateReferences(files);
    const { note, asked } = notedOf(
      chat?.own ?? "",
      task,
      reviewsTeammate(row, by.userId)
    );
    const hash = await hashOf(files);
    const edges = [
      ...(await personEdges(this.env, by.userId)),
      ...(await edgesTo(this.env, target)),
    ];
    const job = await this.#serial(async () => {
      // Pin `row.generation` so `outside_mail`, `notedOf` and `draftId` stay as checked.
      const {
        generation,
        owner_id: owner,
        backup_id: backup,
      } = await requireTeammate(
        this.env,
        by.userId,
        { teammateId, generation: row.generation },
        "public",
        "working"
      );
      await checkAddresses(this.env, teammateId, edges);
      // Before an open one in the same words is taken for it: that is another request's.
      if (
        this.#sql
          .exec(
            "select 1 from erasure_cleanup where kind='request' and lookup=?",
            request
          )
          .toArray().length
      ) {
        return refuse("excluded");
      }
      const made = await this.#madeFor(
        teammateId,
        request,
        hash,
        run === undefined ? by.userId : null
      );
      if (made !== null) {
        return { ...made, fresh: false };
      }
      if (run !== undefined) {
        // What the run hands over is read by whoever checks the draft. These
        // are of `generation`, which the write below still finds or refuses.
        const may = await Promise.all(
          [owner, backup].map(
            async (person) =>
              person === null ||
              (await mayReadWorkflowData(this.env, run.workflow, person))
          )
        );
        if (may.includes(false)) {
          throw workflowResourceErrors.create("workflow.teammate_may_not_read");
        }
      }
      await this.#reach({ teammateId, generation }, target, edges);
      const id = `tmmsg_${crypto.randomUUID()}`;
      const draftId = `tmdraft_${crypto.randomUUID()}`;
      const now = Date.now();
      this.#commit(
        eventFor(actorOf(by), { teammateId, generation }, "assigned", {
          draftId,
          ...(run === undefined
            ? { origin: chat === undefined ? "form" : "chat" }
            : { origin: "workflow", ...run }),
        }),
        () => {
          this.#sql.exec(
            "insert into threads(id,contact,contact_hash,person_id,audience,subject) values(?,?,?,?,?,?)",
            thread,
            target.address,
            target.hash,
            target.person,
            target.audience,
            subject
          );
          this.#sql.exec(
            "insert into messages(id,thread_id,request_key,input_hash,person_id,workflow,run,body,files,suggest_times) values(?,?,?,?,?,?,?,?,?,?)",
            id,
            thread,
            request,
            hash,
            by.userId,
            run?.workflow ?? null,
            run?.run ?? null,
            asked,
            JSON.stringify(keptWith(files, note)),
            Number(suggestTimes)
          );
          this.#sql.exec(
            "insert into drafts(id,thread_id,message_id,state,revision,job,reasons,sync_version,sync_due,created_at,updated_at) values(?,?,?,'writing',1,?,?,?,?,?,?)",
            draftId,
            thread,
            id,
            JSON.stringify({
              by: by.userId,
              generation,
              redraft: null,
            } satisfies Job),
            JSON.stringify([target.person === null ? "outside" : "internal"]),
            this.#version(),
            now + projectGraceMs,
            now,
            now
          );
        }
      );
      return { id, draftId, fresh: true, existing: false };
    });
    if (job.fresh) {
      this.#writeWaiting();
      await this.#project(job.draftId);
    }
    if (run === undefined) {
      await requireTeammate(this.env, by.userId, seen);
    }
    return {
      id: job.id,
      existing: job.existing,
      // A run is told which it asked for, whatever became of the teammate
      // since; the ID opens nothing by itself.
      draftId:
        run !== undefined || reviewsTeammate(row, by.userId)
          ? job.draftId
          : null,
    };
  }
  /**
   * Begins what waits: other words for a reply first, which somebody sits in
   * front of, then what people asked for before what a workflow did, the
   * longest waiting first. While the teammate holds nothing begins, and
   * after that one, until one is written: then each has its turn, whoever
   * asked, or one that always fails would keep all others from being tried.
   */
  #writeWaiting() {
    const hold = this.#hold();
    const most = hold === undefined ? writingMost : 1;
    while (this.#writers.size < most && (hold?.until ?? 0) <= Date.now()) {
      const [next] = this.#sql
        .exec<{ id: string; files: number }>(
          `with w as (select d.*,m.workflow,iif(json_extract(d.job,'$.alone'),?1+1,octet_length(m.files)) files from drafts d join messages m on m.id=d.message_id where d.state='writing')
           select id,files+(select coalesce(sum(files),0) from w where lease_until is not null) files from w where lease_until is null
           order by ?2 or json_extract(job,'$.redraft') is null,?2 or workflow is not null,sync_version limit 1`,
          writingFilesMost,
          hold === undefined ? 0 : 1
        )
        .toArray();
      // One with many files waits for room rather than let the next go
      // before it, or it would never have its turn.
      if (
        next === undefined ||
        (next.files > writingFilesMost && this.#writers.size > 0)
      ) {
        break;
      }
      this.#sql.exec(
        "update drafts set lease_until=?,job=json_set(job,'$.tries',coalesce(json_extract(job,'$.tries'),0)+1) where id=?",
        Date.now() + leaseMs,
        next.id
      );
      const writer = new AbortController();
      this.#writers.set(next.id, writer);
      this.ctx.waitUntil(this.#writeWith(next.id, writer));
    }
    this.#wake();
  }
  async #writeWith(id: string, writer: AbortController) {
    try {
      await this.#write(id, writer.signal);
    } catch (error) {
      log.error("teammate.writing_unsettled", {
        draftId: id,
        ...errorFields(error),
      });
    } finally {
      if (this.#writers.get(id) === writer) {
        this.#writers.delete(id);
      }
      this.#writeWaiting();
    }
  }
  /** Has whoever writes the draft `id` stop, and gives their place to the next. */
  #stop(id: string) {
    this.#writers.get(id)?.abort();
    return this.#writers.delete(id);
  }
  /** Whether `draft` is still being written as it was when its turn came. */
  #underWay({ id, revision }: Draft, signal: AbortSignal) {
    return (
      !signal.aborted &&
      this.#sql
        .exec(
          "select 1 from drafts where id=? and revision=? and state='writing'",
          id,
          revision
        )
        .toArray().length > 0
    );
  }
  async #write(id: string, signal: AbortSignal) {
    const draft = this.#draft(id);
    const { by, generation, redraft } = jobOf(draft);
    const teammateId = this.#id();
    const key = { teammateId, generation };
    const book = this.#book();
    const known = this.#facts("contact_hash", draft.contact_hash);
    const wrote = [
      ...writtenBy(draft),
      ...askersOf(draft),
      ...known.map((fact) => fact.by),
    ];
    const authority = async (people: (string | null)[]) => {
      // It holds that the owner, whom this is written for, may act too.
      const row = await requireTeammate(
        this.env,
        by ?? refuse("changed"),
        { teammateId },
        redraft ? "review" : "public",
        "working",
        { parties: draft, acting: true, wrote: people }
      );
      if (draft.audience === "outside" && row.outside_mail !== "review") {
        refuse("outside_off");
      }
      return row;
    };
    let trigger: AuditActor = { type: "system" };
    try {
      const row = await authority(wrote);
      const { owner_id: reader } = row;
      if (reader === null) {
        throw teammateErrors.create("teammate.no_owner");
      }
      if (
        by === null ||
        draft.contact_hash === null ||
        draft.audience === "former" ||
        draft.author === null
      ) {
        throw teammateErrors.create("teammate.changed");
      }
      const noted = known.filter((fact) => !row.gone.has(fact.by));
      const history = await this.#history(draft);
      const factIds = [
        ...noted.map((fact) => fact.id),
        ...history.flatMap((earlier) => earlier.noted),
      ];
      const address = draft.contact;
      const reviewers = reviewersOf(row);
      const { soleOnly, ...carried } = writtenOn(
        draft,
        redraft && {
          ...redraft,
          // Forgotten since it was asked for, it is no text to go on with either.
          keeps: redraft.keeps && this.#stillNoted(proofOf(draft)?.noted),
        },
        row.gone,
        reviewers
      );
      const look = this.#mailboxFor(draft, row, by);
      // Only a mail that was read keeps a new backup out: without one, nothing
      // in the reply is its owner's alone. The text it goes on from may rest on one.
      let readMail = carried.previous?.mailbox !== undefined;
      const mailbox =
        look &&
        (async () => {
          const looked = await look();
          readMail ||= looked.mails.length > 0;
          return looked;
        });
      // All whose words are used now: one erased while this is written stops it,
      // and the next try starts without theirs.
      const told = [
        ...wrote.filter((person) => !row.gone.has(person)),
        ...history.flatMap(({ author, people }) => [author, ...people]),
      ];
      const check = async () => {
        const current = await authority(told);
        if (
          // Erased or forgotten while this is written: the next try starts without it.
          current.gone.size > 0 ||
          !this.#stillNoted(factIds) ||
          current.owner_id !== reader ||
          ((soleOnly === true || readMail) &&
            current.backup_id !== row.backup_id) ||
          current.role !== row.role ||
          !this.#underWay(draft, signal) ||
          !this.#stands(book.version)
        ) {
          refuse("conflict");
        }
      };
      const writer = actor(row);
      trigger = writer;
      const { writeDraft } = await import("./writing.ts");
      const written = await writeDraft(this.env, {
        reader,
        initiator: by,
        note: draft.note ?? undefined,
        instruction: redraft?.instruction ?? undefined,
        ...carried,
        noted,
        trigger: writer,
        provenance: [teammateId, id],
        setup: {
          name: row.name,
          role: row.role,
          hue: row.hue,
          shape: row.shape,
          variant: row.variant,
          starter: row.starter,
          playbook: book.body,
          outsideMail: row.outside_mail,
        },
        to: address,
        subject: draft.subject,
        task: draft.task,
        audience: draft.audience,
        files: this.#files(draft),
        history,
        mailbox,
        suggestTimes: draft.suggest_times === 1,
        // A workflow that asks for a draft hands over what it found itself.
        lookUp:
          draft.workflow === null && address !== null
            ? async (lookup) => await this.#lookUp(row, address, lookup, signal)
            : null,
        sample: false,
        reviewers,
        check,
        onReading: (evidence) => {
          this.#reading.set(signal, evidence);
        },
        signal,
        bookVersion: book.version,
      });
      // The answer is paid for, so it outlives a moment of our own database's.
      // What it rests on was asked before that; whoever opens it asks again.
      await patiently(async () => {
        await this.#serial(async () => {
          // Never install an answer after authority or inputs changed.
          await check();
          this.#settle(draft, trigger, key, {
            ...written,
            goesOn: carried.readers !== undefined,
          });
          const hold = this.#hold();
          // One the provider let through says nothing of the wait it asked of the next.
          if (hold?.code !== "model.rate_limited" || hold.until <= Date.now()) {
            this.ctx.storage.kv.delete(holdKey);
          }
        });
      }, signal);
    } catch (error) {
      await this.#serial(() => {
        // A newer decision, an expiry or an erasure stays as it is.
        if (this.#underWay(draft, signal)) {
          this.#failed(draft, trigger, key, error);
        }
      });
    }
    await this.#project(id);
  }
  /** Has `draft` wait for another try after `error`, or ends it where none would help. */
  #failed(
    draft: Draft,
    trigger: AuditActor,
    key: Pick<Key, "teammateId" | "generation">,
    error: unknown
  ) {
    const next = nextTry(
      error,
      {
        tries: jobOf(draft).tries ?? 1,
        askedAt: draft.updated_at,
        kept: draft.body !== null,
      },
      this.#hold(),
      Date.now()
    );
    log.warn("teammate.writing_failed", {
      draftId: draft.id,
      outcome: next === undefined ? "ends" : "waits",
      ...errorFields(error),
    });
    if (next === undefined) {
      this.#settle(draft, trigger, key, null, failureCodeOf(error));
      return;
    }
    if (next.hold !== undefined) {
      this.ctx.storage.kv.put(holdKey, next.hold);
    }
    // At the back, so that one that keeps failing never stops the others.
    this.#sql.exec(
      "update drafts set lease_until=null,sync_version=?,job=json_set(job,'$.tries',?) where id=?",
      this.#version(),
      next.tries,
      draft.id
    );
  }
  /**
   * Keeps what was written for `draft`, or why nothing was. `goesOn`: what was
   * said of the versions before it still counts (`writtenOn`).
   */
  #settle(
    { id, revision }: Draft,
    trigger: AuditActor,
    key: Pick<Key, "teammateId" | "generation">,
    written: { proof: Proof; reasons: Reason[]; goesOn: boolean } | null,
    failureCode: string | null = null
  ) {
    this.#commit(
      eventFor(trigger, key, "draft.written", {
        draftId: id,
        revision: revision + 1,
        outcome: written ? "written" : "writing",
      }),
      () => {
        let failure: Card["failure"] = "writing";
        if (written) {
          const current = this.#draft(id);
          if (current.revision !== revision || current.state !== "writing") {
            refuse("conflict");
          }
          const { by, redraft } = jobOf(current);
          const { proof, reasons, goesOn } = written;
          // Read now: who asked for a change may have been erased while it
          // was made. It is there already, unless nothing was that it could
          // stand beside, or that goes with an owner erased meanwhile.
          const was = proofOf(current);
          const before = goesOn ? was : null;
          const asked = before?.asked ?? firstAsked(by, redraft);
          const textGone =
            redraft?.keeps === false ||
            !this.#stillNoted(was?.noted) ||
            before !== was ||
            lookupGone(previousFoundOf(was, redraft), proof.found);
          failure =
            proof.unmatched.length > 0 || proof.unreadableFiles.length > 0
              ? "prices"
              : null;
          this.#sql.exec(
            "update drafts set body=?,proof=?,reasons=? where id=?",
            proof.body || null,
            JSON.stringify({
              ...proof,
              asked: textGone
                ? asked.map((each) => ({ ...each, textGone }))
                : asked,
              stood: before?.stood,
              about: textGone ? undefined : aboutStill(current, proof),
            }),
            JSON.stringify(reasons),
            id
          );
        }
        const { rowsWritten } = this.#sql.exec(
          "update drafts set state='review',job=null,lease_until=null,failure=?,failure_code=? where id=? and revision=? and state='writing'",
          failure,
          failureCode,
          id,
          revision
        );
        if (rowsWritten === 0) {
          refuse("conflict");
        }
        this.#moved(id);
      }
    );
  }
  /** Those of `people` who were erased, also while the clean-up still has to take their words. */
  async #gone(
    ...people: (string | null | undefined)[]
  ): Promise<Set<string | null>> {
    const asked = people.filter((id) => typeof id === "string");
    if (asked.length === 0) {
      return new Set();
    }
    const erased = await drizzle(this.env.DB).all<{ id: string }>(
      sql`select user_id id from person_erasures where user_id in (select value from json_each(${JSON.stringify(asked)}))`
    );
    return new Set(erased.map(({ id }) => id));
  }
  /**
   * Looks at the last mails `by` had with whom `draft` goes to, where they
   * handed its request in themselves and nobody else checks it: whoever
   * does would read that mailbox in the reply.
   */
  #mailboxFor({ contact, task, ...draft }: Draft, row: Row, by: string) {
    return contact !== null &&
      draft.workflow === null &&
      draft.audience === "outside" &&
      draft.participant === null &&
      draft.author === by &&
      reviewersOf(row).every((id) => id === by)
      ? async () => {
          const { lastMailsWith } = await import("./last-mails.ts");
          return await lastMailsWith(this.env, by, contact, task);
        }
      : undefined;
  }
  /** What `lookup` finds now of `address`, whom a draft goes to. */
  async #lookUp(
    row: Row,
    address: string,
    lookup: SkillLookup,
    signal?: AbortSignal
  ) {
    const { lookUp } = await import("./lookup.ts");
    return await lookUp(this.env, {
      actor: actor(row),
      reviewers: reviewersOf(row),
      address,
      lookup,
      signal,
    });
  }
  /** Refuses `draft` once what was looked up for it says something else. */
  async #requireFound(row: Row, draft: Draft) {
    const found = proofOf(draft)?.found;
    if (found === undefined) {
      return;
    }
    const now = await this.#lookUp(
      row,
      draft.contact ?? refuse("changed"),
      found
    );
    if (now === "silent") {
      refuse("unavailable");
      return;
    }
    const { sameFound } = await import("./lookup.ts");
    if (now === "refused" || !sameFound(now, found)) {
      refuse("changed");
    }
  }
  /** The names of those of `ids` who may still act, by id. */
  async #people(ids: (string | null)[]): Promise<People> {
    const asked = [...new Set(ids)].filter((id) => id !== null);
    if (asked.length === 0) {
      return new Map();
    }
    const found = await drizzle(this.env.DB).all<{ id: string; name: string }>(
      sql`select id,name from users where id in (select value from json_each(${JSON.stringify(asked)})) and ${mayActSql(sql`users.id`)}`
    );
    return new Map(found.map(({ id, name }) => [id, name]));
  }
  /** What the teammate currently waits for, while that wait hasn't elapsed. */
  #waitsFor() {
    const hold = this.#hold();
    return hold !== undefined && hold.until > Date.now() ? hold.code : null;
  }
  /** Whether a queued draft is waiting on a hold that names why. */
  #waiting({ state, queued }: Pick<SummaryRow, "state" | "queued">) {
    return state === "writing" && queued === 1 && this.#waitsFor() !== null;
  }
  /** Those of `ids` that are still there. Whoever asks says who may see them (`draftVisibility`). */
  summaries(ids: string[]): Summary[] {
    return this.#sql
      .exec<SummaryRow>(
        `${summary} where d.id in (select value from json_each(?))`,
        JSON.stringify(ids)
      )
      .toArray()
      .map(
        ({
          queued,
          reader: _reader,
          readers: _readers,
          asking: raw,
          ...row
        }) => ({
          ...row,
          ask: askCheckOf(raw),
          waiting: this.#waiting({ state: row.state, queued }),
        })
      );
  }
  async #threads(
    user: string,
    key: Input<"threads">,
    days?: number,
    about = ""
  ) {
    await requireTeammate(this.env, user, key, "review");
    const page = pageOf(key);
    const settled = Number(key.state === "closed");
    // First which of them `user` may see, so that a page is full of those.
    const { shown, unchecked } = await workflowsShown(
      this.env,
      user,
      this.#sql
        .exec<Pick<Draft, "workflow">>(
          // The `+` finds each message's own draft, not every settled one.
          "select distinct m.workflow from messages m where m.workflow is not null and exists(select 1 from drafts d where d.message_id=m.id and +(d.settled_at is not null)=?)",
          settled
        )
        .toArray()
        .map(({ workflow }) => workflow)
    );
    const rows = this.#sql
      .exec<SummaryRow>(
        `${summary} where (d.settled_at is not null)=? and ${ofWorkflows} and ${saysEach} and (d.updated_at,d.id)<(?,?) order by d.updated_at desc,d.id desc limit ?`,
        settled,
        JSON.stringify(shown),
        // Signs alone are looked for as they are, never taken for everything.
        JSON.stringify(about.match(/[\p{L}\p{M}\p{N}]+/gu) ?? [about]),
        page.at ?? Number.MAX_SAFE_INTEGER,
        page.id,
        page.limit + 1
      )
      .toArray();
    const { items, next } = page.finish(rows, (row) => [
      row.updated_at,
      row.id,
    ]);
    // Only count once no erasure still has to clean this store: anything
    // erased before this check has either cleaned it already or is seen here,
    // and anything erased after was still there when asked.
    const tally =
      key.state === "closed" &&
      days !== undefined &&
      (await drizzle(this.env.DB).get<{ ok: number }>(
        sql`select 1 ok where ${erasing(key.teammateId)}`
      )) === undefined
        ? tallyOf(this.#sql, shown, days)
        : undefined;
    const [{ hidden, people }, gone] = await allInOrder([
      draftVisibility(
        this.env,
        user,
        items.map((row) => ({ ...row, teammateId: key.teammateId })),
        items.flatMap((row) => [row.author, row.copied_by, row.decided_by])
      ),
      key.state === "closed"
        ? this.#gone(
            ...items.flatMap((row) => [...behindRow(row), row.copied_by])
          )
        : new Set<string | null>(),
      requireTeammate(this.env, user, key, "review"),
    ]);
    const visible = items.filter((row) => !hidden.has(row.id));
    const asks = await visibleAsks(
      this.env,
      user,
      visible.map((row) => ({
        id: row.id,
        state: row.state,
        ask: askCheckOf(row.asking),
      }))
    );
    return {
      next,
      ...(unchecked && { unread: true as const }),
      ...(tally !== undefined && { tally }),
      items: visible.map((row) => ({
        about: aboutOf(row),
        became: becameOf(row, gone),
        byWorkflow: row.workflow !== null,
        item: {
          state: row.state,
          ...(this.#waiting(row) ? { waiting: true as const } : {}),
          ...asksOf(asks.get(row.id)),
          failure: row.failure,
          requester: personIn(people, row.author),
          copied: copyOf(row, people),
          ...deliveryOf(row, people),
          threadId: row.thread_id,
          subject: row.subject,
          contact: row.contact,
          draftId: row.id,
          updatedAt: iso(row.updated_at),
        },
      })),
    };
  }
  async threads(
    user: string,
    key: Input<"threads">
  ): ReturnType<TeammatesApi["threads"]> {
    const { items, ...list } = await this.#threads(user, key);
    return {
      ...list,
      items: items.map(({ item }) => item),
      ...(key.state !== "closed" &&
        key.cursor === undefined &&
        (await this.#asked(user, key))),
    };
  }
  /** What stands beside the work: the line the teammate asks its owner about, or that it is looking for one. */
  async #asked(user: string, key: Pick<Key, "teammateId">) {
    // Before the line: a look that ends meanwhile has kept what it found.
    const looks = [...this.#looks];
    const asked = this.#asks();
    if (
      asked !== undefined &&
      // It can hold a line of the playbook, which is its owner's alone.
      (await this.#shows(key, asked.from, user)) === true &&
      this.#asks()?.draftId === asked.draftId
    ) {
      const { from: _, ...lesson } = asked;
      return { lesson };
    }
    // Told to whom the line would be shown, and to nobody else.
    const shown = await Promise.all(
      looks.map(async ({ draftId }) => await this.#shows(key, [draftId], user))
    );
    return shown.includes(true) ? { learning: true as const } : {};
  }
  /**
   * `threads` for a chat of `user`'s, each with whom it is about, what became
   * of it and whether a workflow asked for it: those that say each word of
   * `about` where it is given, and otherwise beside the closed ones what
   * became of all closed in the last `days`. For core alone.
   */
  async threadsForChat(
    user: string,
    key: Input<"threads">,
    days = 7,
    about?: string
  ) {
    return await this.#threads(
      user,
      key,
      about === undefined ? days : undefined,
      about
    );
  }
  /**
   * What became of its drafts in the last `days`, in all since `longer`
   * days ago, and how its open ones stand: numbers alone, so of every
   * workflow's too. For core alone.
   */
  fares(days: number, longer: number) {
    return {
      lately: tallyOf(this.#sql, null, days),
      all: tallyOf(this.#sql, null, longer),
      open: openOf(this.#sql, days),
    };
  }
  async #covered(proof: Proof | null, key: Key, row: Row) {
    const { stillCovered } = await import("./calendar.ts");
    if (proof === null || proof.grantIds.length === 0) {
      return proof;
    }
    if (
      proof.slots.every((slot) => Date.parse(slot.start) > Date.now()) &&
      (await stillCovered(this.env, key, row.owner_id, proof.grantIds))
    ) {
      return proof;
    }
    // A reply asking for availability can stand without its calendar window.
    return proof.slots.length ? null : { ...proof, timesUntil: null };
  }
  async draft(user: string, key: Input<"draft">): Promise<Card> {
    await requireTeammate(this.env, user, key, "review");
    // Before the card, whose read says last whether they may see it at all.
    const reading = await this.#readingOf(user, key.draftId);
    const { card } = await this.#read(user, key, true);
    return card.state === "writing" ? { ...card, reading } : card;
  }
  /** What the draft `id` is being written from now, by name: only what `user` may open themselves. */
  async #readingOf(user: string, id: string): Promise<string[]> {
    const writer = this.#writers.get(id);
    const given = writer && this.#reading.get(writer.signal);
    if (given === undefined) {
      return [];
    }
    const { headingOf, verifyCompanyEvidenceOfEach } =
      await import("../home/company-evidence.ts");
    const states = await verifyCompanyEvidenceOfEach(
      this.env,
      user,
      given.map(({ pin }) => [pin])
    );
    const names = given
      .filter((_, at) => states[at] === "current")
      .map(headingOf);
    return [...new Set(names)].filter((name) => name !== null);
  }
  /**
   * `draft` for a chat of `user`'s, its evidence checked but not read, with
   * what went out of it, whom it is about and what the text it shows rests
   * on. For core alone.
   */
  async draftForChat(user: string, key: Input<"draft">) {
    const { card, shown } = await this.#read(user, key);
    const proof = proofOf(shown);
    return {
      card,
      out: wentOut(shown, card.block),
      about: aboutOf(
        // Nothing is looked up for what a workflow asked for, so one at most.
        {
          ...shown,
          workflow: shown.workflow ?? proof?.found?.workflow ?? null,
        },
        ...writtenBy(shown),
        ...(card.remarks === undefined ? [] : askersOf(shown)),
        ...(card.edit === undefined ? [] : editorsOf(shown))
      ),
      pins: restsOf(proof),
    };
  }
  /**
   * Removes what a teammate wrote, with the pins it rests on, and nothing a
   * person made but their edit of it: the request stays, to write it again
   * from, and so do who copied or settled it, and when. With `keepWriting`,
   * a turn someone else already started keeps going afresh without the old
   * text. Runs in the caller's transaction.
   */
  #removeText(
    draft: Pick<Draft, "id" | "audience">,
    why: Reason,
    keepWriting = false
  ) {
    this.#forget(draft.id);
    const reasons = JSON.stringify([
      why,
      draft.audience === "outside" ? "outside" : "internal",
    ]);
    if (keepWriting) {
      this.#sql.exec(
        "update drafts set body=null,proof=null,lesson=null,failure=null,failure_code=null,mail=json_remove(mail,'$.edit','$.signature'),lease_until=null,job=json_set(iif(json_extract(job,'$.redraft') is null,job,json_set(job,'$.redraft.keeps',json('false'))),'$.tries',max(0,coalesce(json_extract(job,'$.tries'),0)-iif(lease_until is not null,1,0))),reasons=? where id=?",
        reasons,
        draft.id
      );
    } else {
      this.#sql.exec(
        "update drafts set body=null,proof=null,lesson=null,failure=null,failure_code=null,mail=json_remove(mail,'$.edit','$.signature'),state=case when state='writing' then 'review' else state end,job=null,lease_until=null,reasons=? where id=?",
        reasons,
        draft.id
      );
    }
    const now = Date.now();
    this.#moved(draft.id, now, now);
  }
  /** Removes what was written from evidence that is erased for good. */
  async #erased(user: string, key: Key, draft: Draft) {
    await this.#serial(async () => {
      await requireTeammate(this.env, user, key, "review");
      if (this.#draft(draft.id).revision !== draft.revision) {
        return;
      }
      this.#commit(
        eventFor({ type: "system" }, key, "draft.erased", {
          draftId: draft.id,
          revision: draft.revision + 1,
        }),
        () => {
          this.#removeText(draft, "erased");
        }
      );
      this.#stop(draft.id);
      this.#writeWaiting();
    });
  }
  /**
   * Removes what was written for `owner`, who left: their access found what
   * it rests on. What a later owner had written on from it stays, as their
   * own access found it too. Answers whether more is left.
   */
  async #ownerLeft(owner: string): Promise<boolean> {
    const drafts = this.#sql
      .exec<
        Pick<Draft, "id" | "audience" | "state"> & { job_by: string | null }
      >(
        `select d.id,d.state,json_extract(d.job,'$.by') job_by,${audience} from drafts d join threads t on t.id=d.thread_id where json_extract(d.proof,'$.reader')=? limit 50`,
        owner
      )
      .toArray();
    if (drafts.length === 0) {
      return false;
    }
    const teammateId = this.#id();
    const generation = await this.env.DB.prepare(
      "select generation from teammates where id=?"
    )
      .bind(teammateId)
      .first<number>("generation");
    this.#commit(
      eventFor(
        { type: "system" },
        { teammateId, generation: generation ?? 1 },
        "drafts.erased",
        { count: drafts.length }
      ),
      () => {
        for (const draft of drafts) {
          this.#removeText(
            draft,
            "erased",
            draft.state === "writing" &&
              draft.job_by !== null &&
              draft.job_by !== owner
          );
        }
      }
    );
    for (const draft of drafts) {
      this.#stop(draft.id);
    }
    this.#writeWaiting();
    return drafts.length === 50;
  }
  /**
   * A draft as its reviewer sees it. What was written stays to be read
   * while its evidence may be, changed or not; `fresh` is whether what it
   * was written from still holds, which only using it asks for. Only
   * evidence that is erased takes the text with it. With `sources` its card
   * holds what it was written from; without, only whether that still stands
   * is asked, and no file is read.
   */
  async #read(
    user: string,
    key: Input<"draft">,
    sources = false
  ): Promise<{ card: Card; fresh: boolean; shown: Draft }> {
    const [draft] = this.#sql
      .exec<Draft>(`${fields} where d.id=?`, key.draftId)
      .toArray();
    if (draft === undefined) {
      await requireTeammate(this.env, user, key, "review");
      return refuse("not_found");
    }
    const row = await requireTeammate(this.env, user, key, "review", "any", {
      parties: draft,
      acting: false,
    });
    await this.#workflowShown(draft, user);
    const [{ state: stands, from }, around] = await allInOrder([
      this.#evidenceOf(user, draft, sources),
      this.#around(key, row, draft, user),
    ]);
    const { stateOf } = await import("../home/company-evidence.ts");
    const { gone, found } = await this.#look(user, key, draft);
    const left = ownerGone(draft, gone);
    const checked = stands === null ? null : stateOf([stands, found]);
    const state = left ? "erased" : checked;
    if (state === "unavailable") {
      return refuse("unavailable");
    }
    // Written again after its owner was erased, it is only hidden meanwhile:
    // taking the old text, which it goes on without, would stop that.
    if (state === "erased" && !(left && draft.state === "writing")) {
      await this.#erased(user, key, draft);
      return await this.#read(user, key, sources);
    }
    if (this.#draft(draft.id).revision !== draft.revision) {
      // It changed meanwhile: what it is now is read, as whoever acts on it compares its revision.
      return await this.#read(user, key, sources);
    }
    const fresh = state === "current" && around.fresh;
    const hidden = state === "withdrawn" || state === "erased";
    if (hidden) {
      this.#shown.delete(`${user} ${draft.id}`);
    } else {
      this.#shown.set(`${user} ${draft.id}`, draft.revision);
    }
    const shown = hidden ? withheld(draft, state) : unedited(draft, gone);
    return {
      fresh,
      shown,
      card: Teammate.#card(
        row,
        shown,
        { ...around, fresh, gone },
        sources ? this.#files(draft) : [],
        hidden ? noSources : from
      ),
    };
  }
  /**
   * How the evidence `draft` rests on stands for `user`, with its text and
   * its skill's only for `sources`. A skill that is gone or changed since
   * takes nothing from what was written by it.
   */
  async #evidenceOf(
    user: string,
    draft: Draft,
    sources: boolean
  ): Promise<{ state: Check | null; from: Sources }> {
    const proof = proofOf(draft);
    if (proof === null) {
      return { state: null, from: noSources };
    }
    const { checkCompanyEvidence, verifyCompanyEvidence } =
      await import("../home/company-evidence.ts");
    if (!sources) {
      return {
        state: await verifyCompanyEvidence(this.env, user, restsOf(proof)),
        from: noSources,
      };
    }
    const { skillShown } = await import("./skill.ts");
    const [{ state, evidence }, skill] = await Promise.all([
      checkCompanyEvidence(this.env, user, proof.pins, proof.rests),
      skillShown(this.env, user, proof.skill),
    ]);
    return {
      state,
      from: {
        evidence,
        noted: (proof.noted ?? []).map(
          (id) => this.#facts("id", id)[0] ?? null
        ),
        found: proof.found ?? null,
        skill,
      },
    };
  }
  /** Whether `user` may read, now, what was looked up for `draft`: in a workflow, or in a mailbox, which is its person's alone. */
  async #mayReadFound(user: string, draft: Draft): Promise<Check> {
    const { found, mailbox } = proofOf(draft) ?? {};
    if (mailbox !== undefined && mailbox.person !== user) {
      return "withdrawn";
    }
    if (found === undefined) {
      return "current";
    }
    const { shown, unchecked } = await workflowsShown(this.env, user, [
      found.workflow,
    ]);
    if (shown.length > 0) {
      return "current";
    }
    return unchecked ? "unavailable" : "withdrawn";
  }
  async #around(
    key: Key,
    row: Row,
    draft: Draft,
    user: string,
    closed = isClosed(draft)
  ): Promise<Around> {
    const writing = await import("./writing.ts");
    const proof = proofOf(draft);
    const covered = closed ? proof : await this.#covered(proof, key, row);
    const sameWays =
      this.#stands(proof?.bookVersion) && proof?.role === row.role;
    return {
      previews: writing.previews,
      proof: covered ?? proof,
      fresh: covered !== null && sameWays && this.#stillNoted(covered.noted),
      sameWays,
      waitsFor: this.#waitsFor(),
      people: await this.#people([
        draft.author,
        draft.copied_by,
        draft.decided_by,
        ...askersOf(draft),
        user,
      ]),
      ...(draft.workflow === null
        ? {}
        : { workflow: await workflowSeenBy(this.env, user, draft.workflow) }),
      outside: isOutside(this.env, draft),
      user,
    };
  }
  /**
   * The answer to what `user` did with a draft that was at `revision`: with
   * its text only where they had been shown it, nothing of whoever is `gone`,
   * and nothing where what was looked up for it may no longer be read.
   */
  #answered(
    user: string,
    row: Row,
    { id, revision }: Pick<Draft, "id" | "revision">,
    around: Around,
    { gone, found }: Look
  ): Card {
    const draft = this.#draft(id);
    const key = `${user} ${id}`;
    const erased = ownerGone(draft, gone);
    const hidden = erased || found !== "current";
    const seen = !hidden && this.#shown.get(key) === revision;
    if (hidden) {
      this.#shown.delete(key);
    } else if (seen) {
      this.#shown.set(key, draft.revision);
    }
    let why: Reason[] = [];
    if (erased) {
      why = ["erased"];
    } else if (found === "withdrawn") {
      why = ["withdrawn"];
    }
    const shown = seen ? unedited(draft, gone) : withheld(draft, ...why);
    // Whom it goes to may have been said just now.
    const outside = isOutside(this.env, draft);
    return Teammate.#card(
      row,
      shown,
      { ...around, gone, outside },
      this.#files(draft)
    );
  }
  static #actions(
    row: Row,
    draft: Draft,
    usable: boolean,
    copied: Card["copied"],
    user: string
  ) {
    const actions: Card["actions"] = [];
    if (isLocked(draft)) {
      const state = mailOf(draft)?.state;
      if (state === "queued") {
        actions.push("undoSend");
      }
      if (state === "unknown" && row.owner_id === user) {
        actions.push("resolveSend");
      }
      return actions;
    }
    if (draft.state === "writing") {
      actions.push("dismissDraft");
    }
    if (draft.state === "review") {
      actions.push("dismissDraft");
      if (copied) {
        actions.push("finishDraft");
      }
      if (canRedraft(row, draft)) {
        actions.push("redraft");
        if (usable) {
          actions.push("copyDraft");
          if (draft.failure === null) {
            actions.push("approveSend");
          }
        }
      }
    }
    if (isClosed(draft)) {
      actions.push("undoDraft");
    }
    return actions;
  }
  static #written(proof: Proof | null) {
    const {
      block,
      matches,
      questions,
      uncounted,
      unmatched,
      priceFiles,
      unreadableFiles,
      missing,
      noReplyReason,
      notes = [],
      slots,
      timesUntil,
      mailbox,
    } = { mailbox: undefined, ...(proof ?? unwritten) };
    return {
      block,
      lines: matches,
      questions,
      uncounted,
      unmatched,
      priceFiles,
      unreadableFiles,
      missing,
      noReplyReason,
      notes,
      slots,
      timesUntil,
      mailsRead: (mailbox?.at ?? []).map((at) => new Date(at).toISOString()),
    };
  }
  static #card(
    row: Row,
    draft: Draft,
    {
      previews,
      people,
      gone,
      user,
      workflow,
      outside,
      ...around
    }: Around & Pick<Look, "gone">,
    files: Reference[],
    from: Sources = noSources
  ): Card {
    const proof = draft.proof === null ? null : around.proof;
    const copied = copyOf(draft, people);
    const usable =
      around.fresh && draft.body !== null && proof?.noReplyReason === null;
    const reasons = stored<Reason[]>(draft.reasons, "array");
    if (proof && !around.fresh && !isClosed(draft)) {
      reasons.unshift(around.sameWays ? "changed" : "playbook");
    }
    return {
      teammateId: row.id,
      generation: row.generation,
      draftId: draft.id,
      revision: draft.revision,
      threadId: draft.thread_id,
      state: draft.state,
      to: draft.contact,
      outside,
      subject: draft.subject,
      task: askedIn(draft),
      body: draft.body,
      ...editOf(draft),
      ...deliveryOf(draft, people),
      ...signatureOf(draft),
      ...Teammate.#written(proof),
      reasons,
      failure: draft.failure,
      // One whose turn came waits for nothing.
      failureCode:
        draft.state === "writing" && draft.lease_until === null
          ? around.waitsFor
          : draft.failure_code,
      requester: personIn(people, draft.author),
      ...(workflow === undefined ? {} : { workflow }),
      requestedAt: iso(draft.created_at),
      ...remarksOf(draft, { people, user }, gone),
      copied,
      settled:
        draft.settled_at === null
          ? null
          : {
              by: personIn(people, draft.decided_by),
              at: iso(draft.settled_at),
            },
      sources: previews(
        { ...from, files },
        proof ?? { cited: [] },
        proof?.pins.length
      ),
      actions: Teammate.#actions(row, draft, usable, copied, user),
      updatedAt: iso(draft.updated_at),
    };
  }
  /** The draft as the reviewer has it before them, written and still to be decided on. */
  #inReview(key: Decision) {
    const current = this.#draft(key.draftId);
    if (
      current.revision !== key.revision ||
      current.state !== "review" ||
      current.body === null ||
      isLocked(current)
    ) {
      refuse("conflict");
    }
    return current;
  }
  async copy(
    by: Identity,
    key: Input<"copyDraft">
  ): ReturnType<TeammatesApi["copyDraft"]> {
    const { card } = await this.#read(by.userId, key);
    if (card.revision !== key.revision || !card.actions.includes("copyDraft")) {
      return refuse("conflict");
    }
    const check = async () =>
      await requireTeammate(this.env, by.userId, key, "review", "working");
    await this.#requireFound(await check(), this.#draft(key.draftId));
    if (card.slots.length > 0) {
      const row = await check();
      const { requireFree } = await import("./calendar.ts");
      await requireFree(this.env, actor(row), card.slots, async () => {
        await check();
      });
    }
    return await this.#serial(async () => {
      const draft = this.#draft(key.draftId);
      const people = await this.#people([draft.copied_by]);
      const { gone, found } = await this.#look(
        by.userId,
        key,
        draft,
        true,
        false
      );
      if (ownerGone(draft, gone)) {
        return refuse("changed");
      }
      if (found !== "current") {
        return refuse(found === "unavailable" ? "unavailable" : "changed");
      }
      const seenCopy = this.#commit(
        eventFor(actorOf(by), key, "draft.copied", {
          draftId: key.draftId,
          revision: key.revision,
          edited: key.body !== card.body,
        }),
        () => {
          const current = this.#inReview(key);
          if (!this.#holds(proofOf(current))) {
            refuse("conflict");
          }
          const seen = copyOf(current, people);
          const at = seen?.at ?? null;
          // A fresh copy may follow your own.
          if (seen && seen.by.userId !== by.userId && key.seenCopy !== at) {
            refuse("copied_by_other");
          }
          return at;
        }
      );
      return {
        text: [key.body, card.block].filter(Boolean).join("\n\n"),
        seenCopy,
      };
    });
  }
  /**
   * Notes that a copy reached the clipboard, and what it says where that
   * isn't what was written: whoever it is for reads those words. It did,
   * whatever has changed since it was allowed.
   */
  async confirmCopy(by: Identity, key: Input<"confirmCopy">): Promise<Card> {
    return await this.#serial(async () => {
      const row = await requireTeammate(this.env, by.userId, key, "review");
      const draft = this.#draft(key.draftId);
      // Somebody never shown this revision has their evidence checked as
      // `copyDraft` does; one that can't be checked now is still noted, as
      // it reached the clipboard.
      const shownKey = `${by.userId} ${draft.id}`;
      const isShown = this.#shown.get(shownKey) === key.revision;
      const { state } = isShown
        ? { state: null }
        : await this.#evidenceOf(by.userId, draft, false);
      const around = await this.#around(key, row, draft, by.userId);
      const look = await this.#look(by.userId, key, draft);
      const { gone, found } = look;
      const current = this.#inReview(key);
      if (
        state === "withdrawn" ||
        state === "erased" ||
        (!isShown && (ownerGone(current, gone) || found === "withdrawn"))
      ) {
        return refuse("conflict");
      }
      const verified =
        !isShown && state !== "unavailable" && found === "current";
      const { text } = key;
      const block = proofOf(current)?.block ?? "";
      const under = block === "" ? "" : `\n\n${block}`;
      if (
        Array.from(text, (point) => point).length >
        replyTextMax + Array.from(under, (point) => point).length
      ) {
        return refuse("invalid");
      }
      const edited = text !== messageOf({ ...current, block }).text;
      this.#commit(
        eventFor(actorOf(by), key, "draft.copy_confirmed", {
          draftId: key.draftId,
          revision: key.revision,
          edited,
        }),
        () => {
          // The clipboard's completion must still match the receipt at
          // authorization, even across your tabs.
          const liveDraft = this.#inReview(key);
          const seen = copyOf(liveDraft, around.people);
          if (key.seenCopy !== (seen?.at ?? null)) {
            refuse("copied_by_other");
          }
          // Only its text is copied, so a subject somebody approved isn't in it.
          const { subject } = liveDraft;
          const before = mailOf(liveDraft);
          const mail = copiedMail(
            before,
            edited ? editBy(before, by.userId, { subject, text }) : undefined
          );
          // The timestamp also identifies this receipt, even for two
          // confirmations in the same millisecond.
          this.#sql.exec(
            "update drafts set copied_by=?,copied_at=max(?,coalesce(copied_at+1,0)),copied_edited=?,mail=? where id=?",
            by.userId,
            Date.now(),
            Number(edited),
            mail && JSON.stringify(mail),
            key.draftId
          );
        }
      );
      // New words at the same revision: nobody else still counts as shown this draft.
      for (const entry of edited ? this.#shown.keys() : []) {
        if (entry !== shownKey && entry.endsWith(` ${draft.id}`)) {
          this.#shown.delete(entry);
        }
      }
      if (verified) {
        this.#shown.set(shownKey, key.revision);
      }
      this.#learn(key.draftId, by.userId);
      return this.#answered(by.userId, row, current, around, look);
    });
  }
  /**
   * Keeps what `by` asked to have changed, and the reply as they had
   * `rewritten` it, beside what was written, also where writing it again
   * fails. Of the figures in it, theirs are those that stood nowhere yet: not
   * in the customer's words, what stood over their mail or a file, what is kept
   * about the reader, and not in this reply, a version before it or what was
   * looked up for one. Of a figure that only the company's sources or such a
   * fact gave nothing is kept: it has to go when its source does.
   */
  #keepAsked(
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
  ) {
    const draft = this.#draft(id);
    const proof = proofOf(draft);
    if (proof) {
      const body = draft.body ?? "";
      const looked = proof.found ? [linesOf(proof.found)] : [];
      const files = this.#files(draft).flatMap(({ name, text: said }) => [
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
                draft.note ?? "",
                draft.task,
                ...files,
                ...stood,
                // Never in `stood`: what is kept about the reader goes once forgotten.
                ...this.#facts("contact_hash", draft.contact_hash).map(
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
      this.#sql.exec(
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
  }
  /**
   * Takes what was written for `draft` as its reviewer removes a file: neither
   * a new prompt nor a failed redraft may reuse content derived from it.
   */
  #dropWritten(draft: Draft) {
    const { id } = draft;
    const proof = proofOf(this.#draft(id));
    this.#sql.exec(
      "update drafts set body=null,proof=?,reasons=? where id=?",
      proof && JSON.stringify(withoutText(proof)),
      JSON.stringify([draft.audience === "outside" ? "outside" : "internal"]),
      id
    );
  }
  async decide(
    by: Pick<Identity, "userId" | "staff">,
    ...[key, action]:
      | [Input<"redraft">, "redraft" | "dismiss" | "undo"]
      | [Input<"finishDraft">, "finish"]
  ): Promise<Card> {
    const redraft = action === "redraft";
    // Only what is written on needs its evidence: a reply is finished,
    // dismissed or brought back also while the Brain can't answer.
    const previous = redraft ? await this.#read(by.userId, key) : undefined;
    const check = async () => {
      await requireTeammate(this.env, by.userId, key, "review", "working");
    };
    const { keptWith, linesOf, references, validateReferences } =
      await import("./writing.ts");
    const { withTakenOut } = await import("./lessons.ts");
    const added = await references(
      this.env,
      redraft ? (key.files ?? []) : [],
      check
    );
    const { card, stopped } = await this.#serial(async () => {
      const profile = await requireTeammate(
        this.env,
        by.userId,
        key,
        "review",
        redraft ? "working" : "any"
      );
      const draft = this.#draft(key.draftId);
      // Read before it is done: after that, nothing may fail and say it wasn't.
      // One brought back is in review again, its times checked as there.
      const around = await this.#around(
        key,
        profile,
        draft,
        by.userId,
        isClosed(draft) && action !== "undo"
      );
      const look = await this.#look(by.userId, key, draft, redraft);
      if (
        draft.revision !== key.revision ||
        (draft.state === "writing" && !redraft && action !== "dismiss") ||
        isLocked(draft) ||
        isClosed(draft) !== (action === "undo")
      ) {
        return refuse("conflict");
      }
      const removed = redraft ? (key.removeFiles ?? []) : [];
      const goesOn =
        redraft && requireRedraft(profile, draft, previous, look.found);
      // Where nothing was written, nothing of it is gone but a file.
      const keeps = keepsPrior(draft, goesOn, removed);
      const now = Date.now();
      const state = {
        redraft: "writing",
        finish: "done",
        dismiss: "dismissed",
        undo: "review",
      }[action];
      const event = {
        redraft: "redrafted",
        finish: "finished",
        dismiss: "dismissed",
        undo: "undone",
      }[action];
      const settled = action === "dismiss" || action === "finish";
      const rewritten = keeps ? rewritingOf(draft, by.userId, key) : undefined;
      const nextJob = redraftJobOf(draft, by.userId, key, redraft, keeps);
      const decider = settled ? by.userId : null;
      const settledAt = settled ? now : null;
      this.#commit(
        eventFor(actorOf(by), key, `draft.${event}`, {
          draftId: draft.id,
          revision: draft.revision + 1,
        }),
        () => {
          if (action === "finish") {
            const copied = copyOf(this.#draft(draft.id), around.people);
            if (!copied) {
              throw teammateErrors.create("teammate.not_copied");
            }
            // A second tab can replace the receipt without changing the revision.
            if (key.seenCopy !== copied.at) {
              refuse("copied_by_other");
            }
          }
          // What it asks may rest on what went out of this one.
          if (
            (redraft || action === "dismiss") &&
            this.#asks()?.from.includes(draft.id) === true
          ) {
            this.#unask();
          }
          if (redraft) {
            this.#sql.exec(
              "update drafts set copied_by=null,copied_at=null,copied_edited=null,failure=null,failure_code=null where id=?",
              draft.id
            );
            // Before a file goes, and what was written with it.
            this.#keepAsked(
              draft.id,
              {
                by: by.userId,
                text: key.instruction ?? "",
                now: key.body,
              },
              rewritten,
              { linesOf, withTakenOut }
            );
          } else if (draft.state === "writing") {
            // Brought back, it is one that wasn't written.
            this.#sql.exec(
              "update drafts set failure='writing' where id=?",
              draft.id
            );
          }
          if (added.length || removed.length) {
            const current = this.#files(draft);
            if (removed.some((index) => index >= current.length)) {
              refuse("invalid");
            }
            const files = [
              ...current.filter((_, index) => !removed.includes(index)),
              ...added.map((file) => ({ ...file, added: true as const })),
            ];
            validateReferences(files);
            if (removed.length) {
              this.#dropWritten(draft);
            }
            this.#sql.exec(
              "update messages set files=? where id=?",
              JSON.stringify(keptWith(files, draft.note)),
              draft.message_id
            );
          }
          // What was copied is what its reader got, until it is written again.
          const before = mailOf(this.#draft(draft.id));
          const mail =
            rewritten === undefined
              ? (redraft ? editorsIn : copyIn)(before)
              : rewrittenBy(before, by.userId);
          const { rowsWritten } = this.#sql.exec(
            "update drafts set mail=?,lease_until=null,state=?,job=?,decided_by=?,settled_at=? where id=? and revision=?",
            mail && JSON.stringify(mail),
            state,
            nextJob,
            decider,
            settledAt,
            draft.id,
            key.revision
          );
          if (rowsWritten === 0) {
            refuse("conflict");
          }
          this.#moved(draft.id, now);
        }
      );
      return {
        stopped: this.#stop(draft.id),
        card: this.#answered(by.userId, profile, draft, around, look),
      };
    });
    if (redraft || stopped) {
      this.#writeWaiting();
    }
    await this.#project(key.draftId);
    return card;
  }
  /**
   * Moves the mail of a draft on, which takes a revision: whoever acts on
   * the one before finds it changed. A claimed send stays due, so that the
   * first alarm after a restart that cut it off finds it.
   */
  #recordMail(
    draft: Draft,
    next: Mail,
    event: AuditEvent,
    decidedBy: string | null,
    to?: Target
  ) {
    const now = Date.now();
    const before = mailOf(draft);
    const { edited, edit, editors, addressed } = before ?? {};
    const signature =
      before?.state === "queued"
        ? before.mailbox?.signature
        : before?.signature;
    const mayBeOut = ["sending", "unknown", "sent"].includes(next.state);
    // What didn't go out goes to nobody yet again, so that a wrong address can be put right.
    const back =
      addressed === true &&
      (next.state === "draft" || next.state === "refused");
    // An approval says itself what was edited; what follows only keeps it.
    const mail: Mail =
      next.state === "queued"
        ? {
            ...(editors ? { editors } : {}),
            ...next,
            ...(to === undefined ? {} : { addressed: true }),
          }
        : {
            ...next,
            ...(editors ? { editors } : {}),
            ...(edited ? { edited } : {}),
            ...(edit ? { edit } : {}),
            ...(addressed && !back ? { addressed } : {}),
            ...(mayBeOut && signature !== undefined ? { signature } : {}),
          };
    const due: Partial<Record<Mail["state"], number>> = {
      queued: now + undoMs,
      sending: now,
    };
    const sent = mail.state === "sent";
    this.#commit(event, () => {
      const { rowsWritten } = this.#sql.exec(
        "update drafts set mail=?,mail_due=?,decided_by=?,state=?,settled_at=? where id=? and revision=? and state='review'",
        JSON.stringify(mail),
        due[mail.state] ?? null,
        decidedBy,
        sent ? "done" : "review",
        sent ? now : null,
        draft.id,
        draft.revision
      );
      if (rowsWritten === 0) {
        refuse("conflict");
      }
      if (back) {
        // One erased meanwhile stays so.
        this.#sql.exec(
          "update threads set contact=null,contact_hash=id,person_id=null,audience='former' where id=? and contact is not null",
          draft.thread_id
        );
      } else if (to !== undefined) {
        const filled = this.#sql.exec(
          "update threads set contact=?,contact_hash=?,person_id=?,audience=? where id=? and contact is null and contact_hash is not null",
          to.address,
          to.hash,
          to.person,
          to.audience,
          draft.thread_id
        );
        if (filled.rowsWritten === 0) {
          refuse("conflict");
        }
      }
      this.#moved(draft.id, now);
    });
  }
  /** The mailbox `by` chose and whom the reply goes to (`to` where its request didn't say), where it may still go there and the times `text` names are free. */
  async #mailable(
    by: Identity,
    key: Key,
    draft: Draft,
    chosen: Omit<Mailbox, "provider">,
    text: string,
    to?: string
  ): Promise<{ mailbox: Mailbox; target: Target }> {
    const check = async () =>
      await requireTeammate(this.env, by.userId, key, "review", "working");
    const row = await check();
    const { mailboxOf, slotsKept } = await import("./mail.ts");
    const mailbox = await mailboxOf(this.env, by, chosen);
    const target = await targetOf(
      this.env,
      draft.contact ?? to ?? refuse("changed"),
      row.outside_mail
    );
    if (draft.contact !== null && target.person !== draft.participant) {
      return refuse("changed");
    }
    const slots = slotsKept(proofOf(draft)?.slots ?? [], text);
    if (slots.length > 0) {
      const { requireFree } = await import("./calendar.ts");
      await requireFree(this.env, actor(row), slots, async () => {
        await check();
      });
    }
    return { mailbox, target };
  }
  /**
   * Lets an erasure of any of `edges` find what is written next to `target`,
   * and refuses it for somebody who is being erased, or whose address became
   * a colleague's meanwhile, or stopped being one's.
   */
  async #reach(
    { teammateId, generation }: Pick<Key, "generation" | "teammateId">,
    target: Target,
    edges: Edge[]
  ) {
    if (
      target.person === null &&
      this.#sql
        .exec(
          "select 1 from erasure_cleanup where kind='address' and lookup=?",
          target.hash
        )
        .toArray().length > 0
    ) {
      refuse("excluded");
    }
    const db = drizzle(this.env.DB);
    const guard = permitted(teammateId, edges);
    const [first, ...rest] = touchEdges(this.env, teammateId, edges, guard);
    await db.batch([first ?? refuse("invalid"), ...rest]);
    if (
      (await db.get<{ ok: number }>(
        sql`select 1 ok from teammates where id=${teammateId} and generation=${generation} and state='active' and ${guard} and (select id from users where lower(email)=${target.address}) is ${target.person}`
      )) === undefined
    ) {
      refuse("conflict");
    }
  }
  /**
   * Has a reply go out from `by`'s mailbox, once the time to undo it is over.
   * Whom it goes to is what its request said; where that said nobody, whom
   * its reviewer says here, for this approval alone.
   */
  async approveSend(by: Identity, key: Input<"approveSend">): Promise<Card> {
    const { userId } = by;
    const { subject, text } = key;
    const { card } = await this.#read(userId, key);
    if (
      card.revision !== key.revision ||
      !card.actions.includes("approveSend")
    ) {
      return refuse("conflict");
    }
    if (card.to !== null && card.to !== key.to) {
      return refuse("changed");
    }
    const written = messageOf(card);
    const edited = subject !== written.subject || text !== written.text;
    // A gap its reviewer left. Brackets it was written with are a price list's own words.
    if (
      unresolvedPlaceholdersOf(text).some((gap) => !written.text.includes(gap))
    ) {
      return refuse("invalid");
    }
    const approved = this.#draft(key.draftId);
    const [{ mailbox, target }] = await allInOrder([
      this.#mailable(by, key, approved, key, text, key.to),
      requireTeammate(this.env, userId, key, "review", "working").then(
        async (row) => {
          await this.#requireFound(row, approved);
        }
      ),
    ]);
    // A signature counts as no edit, so nothing else may stand in its place.
    const { signatureStands } = await import("./mail.ts");
    if (!(await signatureStands(this.env, userId, mailbox))) {
      return refuse("conflict");
    }
    // Core knew the address when it wrote the draft: only another is new to it.
    const to = approved.contact === null ? target : undefined;
    const edges = to === undefined ? [] : await edgesTo(this.env, to);
    const queued = await this.#serial(async () => {
      if (to !== undefined) {
        await checkAddresses(this.env, key.teammateId, edges);
        await this.#reach(key, to, edges);
      }
      const row = await requireTeammate(
        this.env,
        userId,
        key,
        "review",
        "working"
      );
      const draft = this.#draft(key.draftId);
      const around = await this.#around(key, row, draft, userId);
      const look = await this.#look(userId, key, draft, true);
      this.#inReview(key);
      if (!around.fresh || ownerGone(draft, look.gone)) {
        return refuse("changed");
      }
      if (look.found !== "current") {
        return refuse(look.found === "unavailable" ? "unavailable" : "changed");
      }
      // Your own copy counts too: it may have been sent from another tab.
      if ((copyOf(draft, around.people)?.at ?? null) !== key.seenCopy) {
        return refuse("copied_by_other");
      }
      this.#recordMail(
        draft,
        {
          state: "queued",
          generation: key.generation,
          revision: draft.revision + 1,
          mailbox,
          ...(edited
            ? { edited, ...editBy(mailOf(draft), userId, { subject, text }) }
            : {}),
        },
        eventFor(actorOf(by), key, "mail.approved", {
          draftId: draft.id,
          revision: draft.revision,
          connectionId: mailbox.connectionId,
          edited,
        }),
        userId,
        to
      );
      return this.#answered(userId, row, draft, around, look);
    });
    await this.#project(key.draftId);
    return queued;
  }
  /**
   * Takes back a reply that waits to be sent, or settles one nobody knows was.
   * While nobody can say whether `by` may read it, only whoever approved it,
   * who had read it, takes it back, and is given it without what is in it.
   */
  async reviewSend(
    by: Identity,
    key: Decision | Input<"resolveSend">
  ): Promise<Card> {
    const outcome = "outcome" in key ? key.outcome : "undone";
    const undo = outcome === "undone";
    const need = undo ? "review" : "owner";
    const card = await this.#serial(async () => {
      const row = await requireTeammate(this.env, by.userId, key, need);
      const draft = this.#draft(key.draftId);
      let readable = true;
      try {
        await this.#allowed(key, draft, by.userId);
      } catch (error) {
        // While connect can't say, a send is still taken back in time.
        if (
          !undo ||
          draft.decided_by !== by.userId ||
          teammateErrors.codeOf(error) !== "teammate.unavailable"
        ) {
          throw error;
        }
        readable = false;
      }
      const mail = mailOf(draft);
      if (
        draft.revision !== key.revision ||
        mail?.state !== (undo ? "queued" : "unknown")
      ) {
        return refuse("conflict");
      }
      if (outcome === "not_sent") {
        const { outcomeOf } = await import("./mail.ts");
        const receipt = mail.state === "unknown" ? mail.receipt : null;
        const known = await outcomeOf(this.env, draft.decided_by, receipt);
        if (known?.state !== "refused") {
          return refuse("send_unknown");
        }
      }
      // Taking a reply back never waits on connect, and nothing is offered on
      // one that isn't shown or was sent, so its times aren't checked.
      const around = await this.#around(
        key,
        row,
        draft,
        by.userId,
        !readable || undo || outcome === "sent"
      );
      const found = readable
        ? await this.#mayReadFound(by.userId, draft)
        : "unavailable";
      const { gone } = await requireTeammate(
        this.env,
        by.userId,
        key,
        need,
        "any",
        {
          parties: draft,
          acting: false,
          wrote: wroteOf(draft),
        }
      );
      const next = {
        undone: { state: "draft" },
        sent: { state: "sent" },
        not_sent: { state: "refused", code: "teammate.send_refused" },
      } as const;
      this.#recordMail(
        draft,
        next[outcome],
        eventFor(actorOf(by), key, undo ? "mail.undone" : "mail.resolved", {
          draftId: draft.id,
          revision: draft.revision,
          outcome,
        }),
        draft.decided_by
      );
      if (outcome === "sent") {
        this.#learn(draft.id, by.userId);
      }
      if (!readable) {
        const { id } = draft;
        this.#shown.delete(`${by.userId} ${id}`);
        const unread = {
          contact: null,
          contact_hash: null,
          subject: "",
          task: "",
          note: null,
        };
        return Teammate.#card(
          row,
          { ...withheld(this.#draft(id), "withdrawn"), ...unread },
          { ...around, outside: false, gone },
          []
        );
      }
      return this.#answered(by.userId, row, draft, around, { gone, found });
    });
    await this.#project(key.draftId);
    return card;
  }
  /**
   * Sends a reply whose time to undo it is over, with all that let it be
   * approved checked again. Throws while it surely wasn't sent; once claimed
   * it is never sent again, and only connect's own refusal says it wasn't.
   * Undefined where connect was cut off or still runs it, so it is asked after.
   */
  async #dispatch(
    draft: Draft,
    {
      generation,
      revision,
      mailbox: chosen,
      edit,
    }: Extract<Mail, { state: "queued" }>
  ): Promise<Outcome | undefined> {
    const user = draft.decided_by;
    if (user === null || chosen === null) {
      return refuse("forbidden");
    }
    const member = await memberOf(this.env, user);
    if (!member || member.identity.staff || member.identity.guest) {
      return refuse("forbidden");
    }
    const { receiptOf, sendMail } = await import("./mail.ts");
    const { sendFailure } = await import("../home/send.ts");
    const key = { teammateId: this.#id(), generation, draftId: draft.id };
    const block = proofOf(draft)?.block ?? "";
    const { subject, text } = edit ?? messageOf({ ...draft, block });
    const { mailbox } = await this.#mailable(
      member.identity,
      key,
      draft,
      chosen,
      text
    );
    // However long ago it was approved, it goes out on what an app says now.
    const row = await requireTeammate(this.env, user, key, "review", "working");
    await this.#requireFound(row, draft);
    // Last of all that takes time, so that nothing it rests on is older.
    const { card, fresh } = await this.#read(user, key);
    if (!fresh || card.revision !== revision || card.to === null) {
      return refuse("changed");
    }
    const receipt = receiptOf(mailbox, draft.id, revision);
    let claimed = false;
    try {
      await sendMail(this.env, user, mailbox, {
        to: card.to,
        subject,
        text,
        press: receipt.press,
        beforeSend: async () => {
          await this.#serial(async () => {
            const { gone, found } = await this.#look(user, key, draft, true);
            const current = this.#draft(draft.id);
            if (
              current.revision !== revision ||
              current.decided_by !== user ||
              !this.#holds(proofOf(current)) ||
              ownerGone(current, gone) ||
              // As it was read to be sent: the clean-up may have been since.
              editorGone(draft, gone)
            ) {
              refuse("changed");
            }
            if (found !== "current") {
              refuse(found === "unavailable" ? "unavailable" : "changed");
            }
            this.#recordMail(
              current,
              { state: "sending", generation, receipt },
              eventFor({ type: "system" }, key, "mail.claimed", {
                draftId: draft.id,
                revision,
              }),
              user
            );
            claimed = true;
          });
        },
      });
      return { state: "sent" };
    } catch (error) {
      if (!claimed) {
        throw error;
      }
      log.warn("teammate.send_failed", {
        draftId: draft.id,
        ...errorFields(error),
      });
      const code = connectErrors.codeOf(error);
      if (!isExpectedError(error) || code === "connect.call_in_progress") {
        return undefined;
      }
      const failure = sendFailure(error);
      return failure === "unknown"
        ? { state: "unknown" }
        : {
            state: "refused",
            code:
              failure === "off"
                ? "teammate.mailbox_unavailable"
                : "teammate.send_refused",
          };
    }
  }
  /**
   * How a reply that is due went; undefined where that can't be told yet.
   * One that couldn't be checked surely wasn't sent, so it is tried again.
   * One that is claimed already was cut off by a restart: it is never sent
   * again, and connect says whether it went.
   */
  async #sent(draft: Draft): Promise<Outcome | undefined> {
    const mail = mailOf(draft);
    if (mail?.state !== "queued") {
      const { outcomeOf } = await import("./mail.ts");
      const receipt = mail?.state === "sending" ? mail.receipt : null;
      return await outcomeOf(this.env, draft.decided_by, receipt);
    }
    try {
      return await this.#dispatch(draft, mail);
    } catch (error) {
      log.warn("teammate.send_refused", {
        draftId: draft.id,
        ...errorFields(error),
      });
      const code =
        teammateErrors.codeOf(error) ??
        (connectErrors.codeOf(error) === undefined
          ? "teammate.unavailable"
          : "teammate.mailbox_unavailable");
      return code === "teammate.unavailable"
        ? undefined
        : { state: "refused", code };
    }
  }
  /** Sends the first reply that is due and keeps how that went, or has it wait. */
  async #deliver(now: number) {
    const [due] = this.#sql
      .exec<{ id: string }>(
        "select id from drafts where mail_due<=? order by mail_due,id limit 1",
        now
      )
      .toArray();
    if (!due) {
      return;
    }
    const draft = this.#draft(due.id);
    const mail = mailOf(draft);
    const known = await this.#sent(draft);
    await this.#serial(() => {
      const [current] = this.#sql
        .exec<Draft>(`${fields} where d.id=?`, draft.id)
        .toArray();
      const pending = current === undefined ? null : mailOf(current);
      // Undone, approved again or erased meanwhile: this says nothing of it.
      if (
        current === undefined ||
        (pending?.state !== "sending" &&
          !(
            pending?.state === "queued" &&
            mail?.state === "queued" &&
            pending.revision === mail.revision
          ))
      ) {
        return;
      }
      if (known === undefined && this.#sendLater(current.id, pending.since)) {
        return;
      }
      const receipt = pending.state === "sending" ? pending.receipt : null;
      const outcome: Outcome =
        known ??
        (pending.state === "sending"
          ? { state: "unknown" }
          : { state: "refused", code: "teammate.unavailable" });
      this.#recordMail(
        current,
        outcome.state === "unknown" ? { ...outcome, receipt } : outcome,
        eventFor(
          { type: "system" },
          { teammateId: this.#id(), generation: pending.generation },
          "mail.finished",
          {
            draftId: draft.id,
            revision: current.revision,
            outcome: outcome.state === "refused" ? outcome.code : outcome.state,
          }
        ),
        current.decided_by
      );
      if (outcome.state === "sent") {
        this.#learn(draft.id, current.decided_by);
      }
    });
    await this.#project(draft.id);
  }
  /**
   * Has a reply wait until it is asked about again, each time as long as it
   * waited already; false once that took too long. It keeps its revision,
   * so that it can still be undone.
   */
  #sendLater(id: string, since = Date.now()): boolean {
    const now = Date.now();
    const waited = now - since;
    if (waited >= sendMostMs) {
      return false;
    }
    this.#sql.exec(
      "update drafts set mail=json_set(mail,'$.since',?),mail_due=?,updated_at=? where id=?",
      since,
      Math.min(now + Math.max(undoMs, waited), since + sendMostMs),
      now,
      id
    );
    return true;
  }
  async #project(id: string) {
    const [d] = this.#sql
      .exec<{
        teammate_id: string;
        /** Who asked for it; nobody where a workflow did for them. */
        requester: string | null;
        workflow: string | null;
        created_at: number;
        sync_version: number;
        state: string;
        updated_at: number;
        sync_attempts: number;
      }>(
        "select teammate_id,sync_version,state,updated_at,sync_attempts,d.created_at,iif(m.workflow is null,m.person_id,null) requester,m.workflow from drafts d join messages m on m.id=d.message_id cross join meta where d.id=? and sync_due is not null",
        id
      )
      .toArray();
    if (!d) {
      return;
    }
    try {
      const projected = await this.env.DB.prepare(
        `insert into teammate_drafts(teammate_id,draft_id,sync_version,state,updated_at,requester_key,workflow,requested_at) select ?,?,?,?,?,?,?,? where exists(select 1 from teammates where id=? and state!='erased' and erasure_floor<?) on conflict(teammate_id,draft_id) do update set sync_version=excluded.sync_version,state=excluded.state,requester_key=excluded.requester_key,updated_at=excluded.updated_at where excluded.sync_version>teammate_drafts.sync_version`
      )
        .bind(
          d.teammate_id,
          id,
          d.sync_version,
          d.state,
          d.updated_at,
          d.requester === null
            ? null
            : await requestDigest(this.env, ["requests", d.requester]),
          d.workflow,
          d.created_at,
          d.teammate_id,
          d.sync_version
        )
        .run();
      if (!projected.meta.changes) {
        const row = await this.env.DB.prepare(
          "select sync_version from teammate_drafts where teammate_id=? and draft_id=?"
        )
          .bind(d.teammate_id, id)
          .first<number>("sync_version");
        if (row !== d.sync_version) {
          // A floor advance may be awaiting local reconciliation. Keep this snapshot dirty.
          this.#sql.exec(
            "update drafts set sync_due=? where id=? and sync_version=?",
            Date.now() + projectGraceMs,
            id,
            d.sync_version
          );
          this.#wake();
          return;
        }
      }
      this.#sql.exec(
        "update drafts set sync_due=null,sync_attempts=0 where id=? and sync_version=?",
        id,
        d.sync_version
      );
    } catch (error) {
      if (d.sync_attempts >= 4) {
        log.error("teammate.projection_failed", {
          draftId: id,
          ...errorFields(error),
        });
      }
      this.#sql.exec(
        "update drafts set sync_attempts=sync_attempts+1,sync_due=? where id=? and sync_version=?",
        Date.now() + ([5000, 15_000, 45_000][d.sync_attempts] ?? 60_000),
        id,
        d.sync_version
      );
    }
    this.#wake();
  }
  /**
   * Has every draft whose time to be written is up wait again, or ends it
   * where that happened too often. Whoever asked for other words sits in
   * front of them, so where the teammate holds they soon have the old ones
   * back. It asks nobody anything, so nothing holds it up.
   */
  #expire(now: number) {
    const teammateId = this.#id();
    const hold = this.#hold();
    const over = this.#sql
      .exec<Pick<Draft, "id" | "job" | "revision" | "lease_until">>(
        "select id,revision,job,lease_until from drafts where state='writing' and (lease_until<=?1 or lease_until is null and body is not null and max(updated_at,?2)<=?1-?3)",
        now,
        hold?.since ?? now,
        quarterMs
      )
      .toArray();
    this.ctx.storage.transactionSync(() => {
      for (const draft of over) {
        const { generation, tries = 0 } = jobOf(draft);
        if (draft.lease_until !== null && tries < triesMost) {
          this.#sql.exec(
            "update drafts set lease_until=null,job=iif(?,json_set(job,'$.alone',json('true')),job) where id=?",
            tries > 1 ? 1 : 0,
            draft.id
          );
          continue;
        }
        this.#sql.exec(
          "update drafts set state='review',job=null,lease_until=null,failure='writing',failure_code=? where id=?",
          (draft.lease_until === null ? hold?.code : null) ??
            "teammate.unavailable",
          draft.id
        );
        this.#moved(draft.id, now, now);
        this.#outbox.add(
          eventFor(
            { type: "system" },
            { teammateId, generation },
            "draft.written",
            {
              draftId: draft.id,
              revision: draft.revision + 1,
              outcome: "expired",
            }
          )
        );
      }
    });
    for (const draft of over) {
      this.#stop(draft.id);
    }
  }
  /**
   * Begins what is being written again, by what holds now. It is no fault of
   * the draft, so it doesn't count as a try.
   */
  #interrupt() {
    this.#sql.exec(
      "update drafts set lease_until=null,job=json_set(job,'$.tries',coalesce(json_extract(job,'$.tries'),1)-1) where state='writing' and lease_until is not null"
    );
    for (const id of this.#writers.keys()) {
      this.#stop(id);
    }
    this.#writeWaiting();
  }
  /** Keeps a teammate whose creation went through, and empties the object of one whose didn't. */
  async #prepared(now: number) {
    const [meta] = this.#sql
      .exec<{ teammate_id: string; prepare_until: number }>(
        "select * from meta where prepare_until<=?",
        now
      )
      .toArray();
    if (!meta) {
      return;
    }
    try {
      const check = await this.env.DB.prepare(
        "select exists(select 1 from teammates where id=?) found,unixepoch()*1000 as now"
      )
        .bind(meta.teammate_id)
        .first<{ found: number; now: number }>();
      if (check?.found === 1) {
        this.#sql.exec("update meta set prepare_until=null");
      } else if (check && check.now >= meta.prepare_until) {
        this.#purge();
      }
    } catch (error) {
      log.warn("teammate.prepared_unread", errorFields(error));
      this.#sql.exec("update meta set prepare_until=?", now + 60_000);
    }
  }
  override async alarm() {
    const now = Date.now();
    try {
      if (this.#sql.exec("select 1 from meta").toArray().length > 0) {
        this.#expire(now);
        this.#writeWaiting();
        await this.#prepared(now);
      }
      const rows = this.#sql
        .exec<{ id: string }>(
          "select id from drafts where sync_due<=? order by sync_due,id limit 20",
          now
        )
        .toArray();
      await Promise.all([
        this.#outbox.drain(),
        this.#deliver(now),
        ...rows.map(async ({ id }) => {
          await this.#project(id);
        }),
      ]);
    } finally {
      this.#wake();
    }
  }
  #purge() {
    this.ctx.storage.transactionSync(() => {
      this.#sql.exec("delete from threads");
      this.#sql.exec("delete from playbook_versions");
      this.#sql.exec("delete from facts");
      this.#sql.exec("delete from erasure_cleanup");
      this.#sql.exec("delete from addressed_threads");
      this.#sql.exec("update meta set terminal=1,prepare_until=null");
    });
    for (const id of this.#writers.keys()) {
      this.#stop(id);
    }
    this.#wake();
  }

  /**
   * Deletes a batch of what is past its time at `now` (`oldDrafts`), here and
   * then, with nobody waiting for it, in the lists. Answers how many went
   * from those.
   */
  async clearOld(now: number): Promise<number> {
    const [meta] = this.#sql.exec("select 1 from meta").toArray();
    if (meta === undefined) {
      return 0;
    }
    await this.#serial(() => {
      // Nothing is left to find in one that was erased.
      const busy = [...this.#looks].map(({ draftId }) => draftId);
      const ids = oldDrafts(this.#sql, now, busy);
      this.ctx.storage.transactionSync(() => {
        deleteDrafts(this.#sql, ids);
      });
      if (ids.length > 0) {
        log.info("teammate.old_drafts_cleared", { count: ids.length });
      }
    });
    return await unlistDeleted(this.env.DB, this.#sql, this.#id());
  }

  /**
   * A chat that read a reply before its reviewer said whom it goes to knows
   * it by its thread (`unaddressed`): that is erased with them.
   */
  async #forgottenUnnamed({
    lookup,
    operation_id: operation,
    teammate_id: id,
  }: Cleanup) {
    const said = this.#sql
      .exec<{ id: string }>(
        `select t.id from threads t join drafts d on d.thread_id=t.id where (t.contact_hash=?1 or t.person_id=?1) and json_extract(d.mail,'$.addressed')
        union
        select thread_id id from addressed_threads where contact_hash=?1 or person_id=?1`,
        lookup
      )
      .toArray();
    await this.env.DB.prepare(
      "insert or ignore into teammate_erasures(teammate_id,kind,lookup,key_version,phase,operation_id,completed_at) select ?,'address',value,?,'done',?,? from json_each(?)"
    )
      .bind(
        id,
        emailKeyVersion,
        operation,
        Date.now(),
        JSON.stringify(said.map((thread) => thread.id))
      )
      .run();
  }

  async cleanup(job: Cleanup): Promise<boolean> {
    return await this.#serial(async () => {
      const { kind, lookup, operation_id: operation, teammate_id: id } = job;
      if (kind === "teammate") {
        this.#purge();
        return true;
      }
      const meta = this.#sql
        .exec<{ terminal: number }>("select terminal from meta")
        .one();
      if (meta.terminal) {
        return true;
      }
      if (kind === "left") {
        return !(await this.#ownerLeft(lookup));
      }
      const now = Date.now();
      const person = kind === "person";
      const employee =
        person ||
        !!(await this.env.DB.prepare(
          "select 1 from person_erasures where email_hash=?"
        )
          .bind(lookup)
          .first());
      const [existing] = this.#sql
        .exec<{ floor: number }>(
          "select floor from erasure_cleanup where kind=? and lookup=? and operation_id=?",
          kind,
          lookup,
          operation
        )
        .toArray();
      const floor =
        existing?.floor ??
        this.ctx.storage.transactionSync(() => {
          const version = this.#version();
          this.#sql.exec(
            "insert or replace into erasure_cleanup(kind,lookup,operation_id,floor) values(?,?,?,?)",
            kind,
            lookup,
            operation,
            version
          );
          return version;
        });
      const pending = this.#sql
        .exec(
          "select 1 from erasure_cleanup where kind='projection' and operation_id=?",
          operation
        )
        .toArray().length;
      let more = false;
      await this.#forgottenUnnamed(job);
      if (!pending) {
        const stopped: string[] = [];
        this.ctx.storage.transactionSync(() => {
          // What it asks may come from their words, also where it stands with a reply to another.
          this.#unask();
          this.#sql.exec(
            `delete from facts where ${person ? "person_id=?1 or about_id=?1" : "contact_hash=?1"}`,
            lookup
          );
          this.#sql.exec(
            `delete from addressed_threads where ${person ? "person_id=?1" : "contact_hash=?1"}`,
            lookup
          );
          const affected = this.#sql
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
          more = affected.length === 50;
          for (const item of affected) {
            this.#forget(item.id);
            if (!employee) {
              this.#sql.exec(
                "insert or ignore into erasure_cleanup(kind,lookup,operation_id,floor) values('projection',?,?,?),('request',?,?,?)",
                item.id,
                operation,
                floor,
                item.request_key,
                operation,
                floor
              );
              stopped.push(item.id);
              this.#sql.exec("delete from threads where id=?", item.thread_id);
              continue;
            }
            if (person) {
              this.#sql.exec(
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
              this.#sql.exec(
                "update drafts set copied_by=null,copied_at=null,copied_edited=null,mail=iif(json_extract(mail,'$.copied'),json_remove(mail,'$.edit'),mail) where id=? and copied_by=?",
                item.id,
                lookup
              );
              // Their words may be in what was edited after them: that goes too, and
              // is refused where it waits. That somebody else edited it stays.
              this.#sql.exec(
                "update drafts set mail=json_set(iif(json_extract(mail,'$.state')='queued' and json_extract(mail,'$.edit') is not null,json_set(json_remove(mail,'$.edit'),'$.mailbox',null),json_remove(mail,'$.edit')),'$.editors',json((select json_group_array(iif(value=?1,null,value)) from json_each(mail,'$.editors')))) where id=?2 and exists(select 1 from json_each(mail,'$.editors') where value=?1)",
                lookup,
                item.id
              );
              // That a change was asked for stays, and counts; the words were theirs, and what those were about goes with them.
              this.#sql.exec(
                "update drafts set proof=json_remove(proof,'$.about') where id=?2 and json_extract(proof,'$.about.by')=?1",
                lookup,
                item.id
              );
              this.#sql.exec(
                "update drafts set proof=json_set(proof,'$.asked',json((select json_group_array(json(iif(json_extract(value,'$.by')=?1,'{\"by\":null,\"text\":\"\"}',value))) from json_each(proof,'$.asked')))) where id=?2 and exists(select 1 from json_each(proof,'$.asked') where json_extract(value,'$.by')=?1)",
                lookup,
                item.id
              );
              // Nobody asks for it any more, so its turn ends without a reply.
              const { rowsWritten } = this.#sql.exec(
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
                  this.#removeText(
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
              this.#sql.exec(
                "update messages set person_id=null,body='',files='[]' where thread_id=? and person_id=?",
                item.thread_id,
                lookup
              );
              this.#sql.exec(
                "update threads set subject='' where id=? and exists(select 1 from messages where thread_id=? and person_id is null)",
                item.thread_id,
                item.thread_id
              );
            }
            stopped.push(item.id);
            this.#sql.exec(
              `update threads set audience='former',contact=null,contact_hash=null,person_id=null where id=? and ${person ? "person_id" : "contact_hash"}=?`,
              item.thread_id,
              lookup
            );
            this.#sql.exec(
              "update drafts set mail=json_remove(mail,'$.edit','$.signature'),state=case when state='writing' then 'review' else state end,job=null,lease_until=null,body=null,proof=null,lesson=null,failure=null,failure_code=null,copied_by=null,copied_at=null,copied_edited=null,reasons=? where id=?",
              JSON.stringify([
                "changed",
                item.audience === "outside" ? "outside" : "internal",
              ]),
              item.id
            );
            this.#moved(item.id, now, now);
          }
          if (person) {
            const n = this.#sql
              .exec(
                "update playbook_versions set updated_by=null where version in (select version from playbook_versions where updated_by=? limit ?) returning version",
                lookup,
                50 - affected.length
              )
              .toArray().length;
            more ||= n + affected.length === 50;
          }
        });
        for (const draftId of stopped) {
          this.#stop(draftId);
        }
      }
      const ids = this.#sql
        .exec<{ lookup: string }>(
          "select lookup from erasure_cleanup where kind='projection' and operation_id=? limit 50",
          operation
        )
        .toArray();
      const db = this.env.DB;
      await db.batch([
        db
          .prepare(
            "update teammates set erasure_floor=max(erasure_floor,?) where id=?"
          )
          .bind(floor, id),
        ...(person
          ? [
              db
                .prepare(
                  "update teammate_drafts set requester_key=null where teammate_id=? and requester_key=?"
                )
                .bind(id, await requestDigest(this.env, ["requests", lookup])),
            ]
          : []),
        db
          .prepare(
            "delete from teammate_drafts where teammate_id=? and sync_version<=? and draft_id in (select value from json_each(?))"
          )
          .bind(id, floor, JSON.stringify(ids.map((item) => item.lookup))),
      ]);
      this.ctx.storage.transactionSync(() => {
        this.#sql.exec(
          "delete from erasure_cleanup where kind='projection' and operation_id=?",
          operation
        );
        const dirty = this.#sql
          .exec<{ id: string }>(
            "select id from drafts where sync_version<=? and sync_due is not null limit 50",
            floor
          )
          .toArray();
        for (const draft of dirty) {
          this.#sql.exec(
            "update drafts set sync_version=?,sync_due=? where id=?",
            this.#version(),
            now,
            draft.id
          );
        }
        more ||= dirty.length === 50;
      });
      this.#writeWaiting();
      return !more && !pending;
    });
  }
}
