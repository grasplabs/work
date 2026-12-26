import type { LabRow } from "@grasp-os/shared/interview-lab";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  isNotNull,
  lt,
  lte,
  min,
  sql,
} from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { interviews } from "./db/schema.ts";
import {
  contactExpiresAt,
  contactWindowMs,
  eraseContact,
  rowOf,
  rowRevision,
  shownDelivery,
  visibleRow,
} from "./record.ts";
import type { StudyInterview } from "./record.ts";

/**
 * What a live call changes every few seconds, kept in columns of their
 * own: a heartbeat, a recorded clip or a line of the guide's speech
 * writes these few numbers, never the whole interview.
 */
type Live = "voice" | "finalUpload" | "speechCharacters" | "recordedMs";
type Stored = Omit<StudyInterview, Live>;

const liveColumns = (record: StudyInterview) => ({
  voicePass: record.voice?.pass ?? null,
  voiceUntil: record.voice?.until ?? null,
  voiceDeadline: record.voice?.deadline ?? null,
  uploadPass: record.finalUpload?.pass ?? null,
  uploadUntil: record.finalUpload?.until ?? null,
  speechCharacters: record.speechCharacters,
  recordedMs: record.recordedMs ?? null,
});

const storedOf = ({
  voice: _voice,
  finalUpload: _finalUpload,
  speechCharacters: _speechCharacters,
  recordedMs: _recordedMs,
  ...stored
}: StudyInterview): Stored => stored;

// The list reads the recorded time from its column, which a clip changes
// without making the row again.
const rowJsonOf = (record: StudyInterview) => {
  const { recordedMs: _recordedMs, ...row } = rowOf(record);
  return JSON.stringify(row);
};

/** Each column `write` sets, all but the order issued. */
const columnsOf = (record: StudyInterview) => ({
  expiresAt: record.expiresAt,
  contactExpiresAt: contactExpiresAt(record),
  reviewDueAt: record.reviewAt,
  recipientEmail: record.email?.toLowerCase() ?? null,
  rowRev: rowRevision,
  rowJson: rowJsonOf(record),
  recordJson: JSON.stringify(storedOf(record)),
  ...liveColumns(record),
});

type Row = typeof interviews.$inferSelect;
const recordOf = (row: Row): StudyInterview => ({
  // SAFETY: only `write` stores interviews, each a StudyInterview without
  // its live columns, as JSON.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  ...(JSON.parse(row.recordJson) as Stored),
  voice:
    row.voicePass !== null &&
    row.voiceUntil !== null &&
    row.voiceDeadline !== null
      ? {
          pass: row.voicePass,
          until: row.voiceUntil,
          deadline: row.voiceDeadline,
        }
      : null,
  finalUpload:
    row.uploadPass !== null && row.uploadUntil !== null
      ? { pass: row.uploadPass, until: row.uploadUntil }
      : undefined,
  speechCharacters: row.speechCharacters,
  recordedMs: row.recordedMs ?? undefined,
});

/** The study's interviews: one row each, its record and its list row. */
export class InterviewStore {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /** The interview `id`, expired or not. */
  read(id: string): StudyInterview | undefined {
    const row = this.#db
      .select()
      .from(interviews)
      .where(eq(interviews.id, id))
      .get();
    return row && recordOf(row);
  }

  /** The interview `id` until it expires, without contact details once due. */
  live(id: string): StudyInterview | undefined {
    const record = this.read(id);
    const now = Date.now();
    // Never serve contact details while their erasure alarm is delayed.
    if (record) {
      const due = contactExpiresAt(record);
      if (due !== null && due <= now) {
        eraseContact(record);
      }
    }
    return record && record.expiresAt > now ? record : undefined;
  }

  /** Writes all of `record`, a new one last in the order issued. */
  write(record: StudyInterview) {
    const columns = columnsOf(record);
    this.#db
      .insert(interviews)
      .values({
        id: record.id,
        seq: sql`(SELECT coalesce(max(${interviews.seq}), 0) + 1 FROM ${interviews})`,
        ...columns,
      })
      .onConflictDoUpdate({ target: interviews.id, set: columns })
      .run();
  }

  /** Writes the live call's state of `record` alone. */
  touch(record: StudyInterview) {
    this.#db
      .update(interviews)
      .set(liveColumns(record))
      .where(eq(interviews.id, record.id))
      .run();
  }

  erase(id: string) {
    this.#db.delete(interviews).where(eq(interviews.id, id)).run();
  }

  /**
   * A page of the list, newest first, before `before` in the order
   * issued. A row an older `rowOf` made is made again and kept. Its
   * delivery shows as `shownDelivery` says, by whether it is `sending`.
   */
  page(
    before: number | undefined,
    now: number,
    size: number,
    sending: ReadonlySet<string>
  ) {
    const page = this.#db
      .select({
        id: interviews.id,
        seq: interviews.seq,
        rowRev: interviews.rowRev,
        rowJson: interviews.rowJson,
        recordedMs: interviews.recordedMs,
      })
      .from(interviews)
      .where(
        and(
          before === undefined ? undefined : lt(interviews.seq, before),
          gt(interviews.expiresAt, now)
        )
      )
      .orderBy(desc(interviews.seq))
      .limit(size + 1)
      .all();
    const rows = page
      .slice(0, size)
      .map(({ id, rowRev, rowJson, recordedMs }) => {
        let json = rowJson;
        const record = rowRev === rowRevision ? undefined : this.read(id);
        if (record) {
          json = rowJsonOf(record);
          this.#db
            .update(interviews)
            .set({ rowRev: rowRevision, rowJson: json })
            .where(eq(interviews.id, id))
            .run();
        }
        // SAFETY: `write` and this refresh store rows, each a LabRow
        // without its recorded time, as JSON.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        const row = JSON.parse(json) as Omit<LabRow, "recordedMs">;
        const delivery = shownDelivery(row.delivery, sending.has(id));
        return {
          ...visibleRow(row, now),
          ...(delivery !== undefined && { delivery }),
          recordedMs: recordedMs ?? undefined,
        };
      });
    return {
      rows,
      before: page.length > size ? (page[size - 1]?.seq ?? null) : null,
    };
  }

  /** Whether `email` has an interview that hasn't expired. */
  hasOpen(email: string, now: number) {
    return (
      this.#db
        .select({ id: interviews.id })
        .from(interviews)
        .where(
          and(
            eq(interviews.recipientEmail, email.toLowerCase()),
            gt(interviews.expiresAt, now),
            // The erasure alarm can be delayed or rescheduled for a retry.
            gt(
              sql<number>`json_extract(${interviews.rowJson}, '$.createdAt')`,
              now - contactWindowMs
            )
          )
        )
        .get() !== undefined
    );
  }

  /** Up to `limit` interviews due for deletion at `now`. */
  expired(now: number, limit: number) {
    return this.#db
      .select({ id: interviews.id })
      .from(interviews)
      .where(lte(interviews.expiresAt, now))
      .orderBy(asc(interviews.expiresAt))
      .limit(limit)
      .all()
      .map(({ id }) => id);
  }

  /** Up to `limit` live interviews whose contact details are due for erasure. */
  contactsDue(now: number, limit: number) {
    return this.#db
      .select({ id: interviews.id })
      .from(interviews)
      .where(
        and(
          lte(interviews.contactExpiresAt, now),
          gt(interviews.expiresAt, now)
        )
      )
      .orderBy(asc(interviews.contactExpiresAt))
      .limit(limit)
      .all()
      .map(({ id }) => id);
  }

  /**
   * Makes `id` due for contact erasure at `at` instead, whatever its record
   * says: never again for null.
   */
  setContactDue(id: string, at: number | null) {
    this.#db
      .update(interviews)
      .set({ contactExpiresAt: at })
      .where(eq(interviews.id, id))
      .run();
  }

  /** The live interview whose review is due first at `now`, if any. */
  reviewDue(now: number) {
    return this.#db
      .select({ id: interviews.id })
      .from(interviews)
      .where(
        and(lte(interviews.reviewDueAt, now), gt(interviews.expiresAt, now))
      )
      .orderBy(asc(interviews.reviewDueAt))
      .limit(1)
      .get()?.id;
  }

  /**
   * When the next interview is due for anything: deletion, erasure of its
   * contact details or its review. Each read by its own index.
   */
  nextDue(): number | null {
    const first = (
      column:
        | typeof interviews.expiresAt
        | typeof interviews.contactExpiresAt
        | typeof interviews.reviewDueAt
    ) =>
      this.#db
        .select({ at: min(column) })
        .from(interviews)
        .where(isNotNull(column))
        .get()?.at ?? null;
    const times = [
      first(interviews.expiresAt),
      first(interviews.contactExpiresAt),
      first(interviews.reviewDueAt),
    ].filter((at) => at !== null);
    return times.length ? Math.min(...times) : null;
  }
}
