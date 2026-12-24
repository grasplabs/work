import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { Gap } from "@grasp-os/shared/brain";
import {
  brainGapAnswerSchema,
  brainGapErrors,
  brainRecordIdSchema,
  brainRecordSchema,
} from "@grasp-os/shared/brain-records";
import { issuesOf } from "@grasp-os/shared/errors";
import { isAdmin, requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  outboxedEventWhere,
  outboxedIfChanged,
  storedEvent,
} from "../audit-outbox.ts";
import { activeMember } from "../auth/auth.ts";
import {
  brainGapStates,
  brainRecords,
  notifications,
  users,
} from "../db/core/schema.ts";
import { insertWhere } from "../db/insert-where.ts";
import { notificationWhere } from "../notifications.ts";
import { onboardingStore } from "../onboarding/store-stub.ts";
import { requireStillAdmin, stillAdminSql } from "../organization-admin.ts";
import type { GapRecord } from "./records.ts";

// What became of the brain's gaps (`brain.askAboutGap`, `answerGap`,
// `closeGap`): the gap record itself is never written over (brain-records
// .ts); its ask, answer and close are kept beside it, in
// `brain_gap_states`: its answer and close set once, its ask each time
// an admin asks while it is open. Threat model, and how each is closed
// (the design is on GRA-527, the chat that answers from it on GRA-531):
//
// - Someone asking about or closing a gap who shouldn't: the company's own
//   admins alone ask, close one unanswered and redact an answer. Every
//   member may answer, in their own words, as the brain is theirs to fill
//   in. Each answer is audited.
// - An answerer's name frozen at write: an answer keeps who gave it by
//   user id, and the brain shows that person's name as it is now.
// - An answer that can't be erased: an admin redacts one; a person's
//   erasure forgets them as anyone's answerer (`eraseGapAnswerer`, from
//   person-erasure.ts's `brain` area).
// - An answer written over, or a closed gap reopened: every close is
//   guarded in SQL (`closed_at IS NULL`), so of two racing answers one
//   lands and the other is refused, and nothing reopens a gap.
// - An answer in the audit log: events name the gap, never its answer.
// - An agent answering for a person: these are a person's own calls on
//   `/rpc`, never on App or agent stubs.
// - An ask that reaches nobody, shown as asked: an ask is delivered as a
//   notification to each member holding the gap's role (`ownersOf`: the
//   staff list's title, matched to the member by the email they sign in
//   with), written in the batch that marks it asked, and only while one
//   of them is a member; with nobody to ask it is refused
//   (`brain.gap_no_owner`) and nothing is kept.
// - An ask reaching the wrong person: only a member whose staff-list
//   title is the gap's role, never someone removed (`activeMember`, in
//   the batch), at most `maxAsked` of them. The notification carries the
//   gap's id; its question, which every member reads anyway, is read
//   from the record as it is listed, and only while the gap is open.
// - Asking again to reopen a gap, or to bury its owner in notices: a
//   further ask is the same guarded write (`closed_at IS NULL`), so it
//   never lands on a closed gap, and it is told through the one
//   notification a person has per gap, made unread and current again,
//   so however often an admin asks, the owner has one notice of it.
//   Each ask is audited, with who asked.

type GapState = typeof brainGapStates.$inferSelect;

/** The ISO date of `at`: `YYYY-MM-DD`. */
const dayOf = (at: Date): string => at.toISOString().slice(0, 10);

/** What became of each gap among `ids`, by gap. */
export const gapStatesOf = async (
  env: Env,
  ids: readonly string[]
): Promise<Map<string, GapState>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select()
    .from(brainGapStates)
    // Every id as one bound parameter: D1 binds at most 100 to a statement.
    .where(
      sql`${brainGapStates.gapId} IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`
    );
  return new Map(rows.map((row) => [row.gapId, row]));
};

/** The names people have now, by user id, among `ids`. */
const namesOf = async (
  env: Env,
  ids: readonly string[]
): Promise<Map<string, string>> => {
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB)
    .select({ id: users.id, name: users.name })
    .from(users)
    // Every id as one bound parameter: D1 binds at most 100 to a statement.
    .where(
      sql`${users.id} IN (SELECT value FROM json_each(${JSON.stringify(wanted)}))`
    );
  return new Map(rows.map(({ id, name }) => [id, name]));
};

/**
 * `gap` with what became of it, as the brain reads it: who answered by
 * their name now, from `names`; none once they are gone.
 */
const gapWith = (
  gap: GapRecord,
  state: GapState | undefined,
  names: ReadonlyMap<string, string>
): Gap => {
  const asked = state?.askedAt ?? null;
  const closed = state?.closedAt ?? null;
  const answer = state?.answer ?? null;
  const answerer = state?.answeredBy ?? null;
  const answeredBy = answerer === null ? undefined : names.get(answerer);
  return {
    ...gap,
    ...(asked === null ? {} : { askedAt: dayOf(asked) }),
    ...(closed === null ? {} : { closedAt: dayOf(closed) }),
    ...(answer === null ? {} : { answer }),
    ...(answeredBy === undefined ? {} : { answeredBy }),
  };
};

/** The gap `gapId` names, as added; refuses one the brain doesn't have. */
const gapOf = async (env: Env, gapId: unknown): Promise<GapRecord> => {
  const id = brainRecordIdSchema.safeParse(gapId);
  if (!id.success) {
    throw brainGapErrors.create("brain.gap_not_found");
  }
  const row = await drizzle(env.DB)
    .select({ body: brainRecords.body })
    .from(brainRecords)
    .where(and(eq(brainRecords.type, "gap"), eq(brainRecords.id, id.data)))
    .get();
  if (row === undefined) {
    throw brainGapErrors.create("brain.gap_not_found");
  }
  const record = brainRecordSchema.parse(JSON.parse(row.body));
  if (record.type !== "gap") {
    throw brainGapErrors.create("brain.gap_not_found");
  }
  const { type: _gap, ...gap } = record;
  return gap;
};

/** `gaps`, each with what became of it, as the brain reads them. */
export const gapsWith = async (
  env: Env,
  gaps: readonly GapRecord[]
): Promise<Gap[]> => {
  const states = await gapStatesOf(
    env,
    gaps.map(({ id }) => id)
  );
  const names = await namesOf(
    env,
    [...states.values()].flatMap(({ answeredBy }) => answeredBy ?? [])
  );
  return gaps.map((gap) => gapWith(gap, states.get(gap.id), names));
};

/** `gap` with what became of it now. */
const readGap = async (env: Env, gap: GapRecord): Promise<Gap> => {
  const [read] = await gapsWith(env, [gap]);
  return read ?? gapWith(gap, undefined, new Map());
};

/**
 * Of `gaps`, the brain's gaps as every member reads them (`brainGaps`),
 * the open ones `person` may answer from their inbox (`brain.openGaps`):
 * every one for the company's own admins, asked of someone or not; for
 * anyone else only those asked of them (a `gap_asked` notification of
 * theirs), so nobody reads from here what was asked of someone else.
 * Taken from what `brain.read` serves, not read again from the records,
 * so a gap says here exactly what it says there: nothing an admin took
 * out of the brain, and a kickoff's team by the team that followed it.
 */
export const openGaps = async (
  env: Env,
  person: Identity,
  gaps: readonly Gap[]
): Promise<Gap[]> => {
  const open = gaps.filter(({ closedAt }) => closedAt === undefined);
  if (isAdmin(person.role) || open.length === 0) {
    return open;
  }
  const asked = await drizzle(env.DB)
    .select({ gap: notifications.gapId })
    .from(notifications)
    .where(
      and(
        eq(notifications.personId, person.userId),
        eq(notifications.type, "gap_asked")
      )
    );
  const ofThem = new Set(asked.map(({ gap }) => gap));
  return open.filter(({ id }) => ofThem.has(id));
};

/** Most people one ask reaches: those holding the role, by name. */
const maxAsked = 20;

/** A role or title as compared: case and spacing aside. */
const roleKey = (role: string): string =>
  role.trim().replaceAll(/\s+/gu, " ").toLowerCase();

/**
 * The members who hold `owner`, the role a gap names: those on the
 * staff list (the onboarding's roster) with that title, found by the
 * email they sign in with, while they are members. At most
 * {@link maxAsked}, by name.
 */
const ownersOf = async (env: Env, owner: string): Promise<string[]> => {
  const { roster } = await onboardingStore(env).view();
  const emails = [
    ...new Set(
      (roster?.people ?? [])
        .filter(
          ({ title, email }) =>
            email !== "" && roleKey(title) === roleKey(owner)
        )
        .map(({ email }) => email.toLowerCase())
    ),
  ];
  if (emails.length === 0) {
    return [];
  }
  const rows = await drizzle(env.DB)
    .select({ id: users.id })
    .from(users)
    .where(
      and(
        // Every email as one bound parameter: D1 binds at most 100.
        sql`lower(${users.email}) IN (SELECT value FROM json_each(${JSON.stringify(emails)}))`,
        activeMember(env, users.id)
      )
    )
    .orderBy(asc(users.name), asc(users.id))
    .limit(maxAsked);
  return rows.map(({ id }) => id);
};

/**
 * Asks `gapId` of the members who hold its owner's role (`ownersOf`), as
 * `person`: for admins. The ask is kept with a notification for
 * each of them in one batch, so the gap shows as asked only once its
 * question is theirs to read (notifications.ts): never when nobody holds
 * the role, nor when none of them is a member by the time it is written.
 * An open gap may be asked again, of who holds the role by then: the ask
 * kept is the newest, and each owner's one notification of the gap is
 * unread and current again. A closed gap is refused, closed before the
 * ask or while it was made.
 */
export const askAboutGap = async (
  env: Env,
  person: Identity,
  gapId: unknown
): Promise<Gap> => {
  requireAdmin(person);
  const gap = await gapOf(env, gapId);
  const before = await readGap(env, gap);
  if (before.closedAt !== undefined) {
    throw brainGapErrors.create("brain.gap_closed");
  }
  const owners = await ownersOf(env, gap.owner);
  const [first, ...rest] = owners;
  if (first === undefined) {
    throw brainGapErrors.create("brain.gap_no_owner");
  }
  const db = drizzle(env.DB);
  const now = Date.now();
  const anyOwner = sql.join(
    owners.map((owner) => activeMember(env, owner)),
    sql` OR `
  );
  const event = createAuditEvent(
    {
      actor: actorOf(person),
      action: "brain.gap.asked",
      target: { type: "brain_gap", id: gap.id },
      // Whom it was asked of, by user id: never their emails.
      provenance: owners,
      detail: { asked: owners.length },
    },
    "core"
  );
  /**
   * The notification that asks `owner`, once the ask is recorded: the
   * one they have of this gap from an earlier ask, unread and current
   * again, or a new one.
   */
  const notify = (owner: string) =>
    notificationWhere(
      db,
      {
        id: crypto.randomUUID(),
        personId: owner,
        type: "gap_asked",
        gapId: gap.id,
        createdAt: new Date(now),
      },
      sql`${storedEvent(event.id)} AND ${activeMember(env, owner)}`
    ).onConflictDoUpdate({
      target: [notifications.personId, notifications.gapId],
      targetWhere: sql`gap_id IS NOT NULL`,
      set: { updatedAt: sql`excluded.updated_at`, readAt: null },
    });
  const [asked] = await auditedBatch(env, db, [
    // The WHERE keeps SQLite from reading ON CONFLICT as a join.
    insertWhere(
      db,
      brainGapStates,
      {
        gapId: gap.id,
        askedAt: new Date(now),
        closedAt: null,
        answer: null,
        answeredBy: null,
      },
      sql`(${anyOwner}) AND ${stillAdminSql(env, person)}`
    ).onConflictDoUpdate({
      target: brainGapStates.gapId,
      set: { askedAt: sql`excluded.asked_at` },
      setWhere: sql`${brainGapStates.closedAt} IS NULL`,
    }),
    outboxedEventWhere(db, event, sql`changes() > 0`),
    notify(first),
    ...rest.map(notify),
  ]);
  const after = await readGap(env, gap);
  // Asked by this call only if its guarded write changed the row: an
  // answer or close that landed first leaves it closed, and none of the
  // owners a member any more, or `person` no longer an admin, leaves it
  // as it was.
  if (asked.meta.changes === 0) {
    await requireStillAdmin(env, person);
    throw brainGapErrors.create(
      after.closedAt === undefined ? "brain.gap_no_owner" : "brain.gap_closed"
    );
  }
  return after;
};

/**
 * Closes `gap` as `person`, with `answer` in their words, for any member,
 * or none, for admins: held by the write. Refuses a gap closed already,
 * whoever closed it first.
 */
const close = async (
  env: Env,
  person: Identity,
  gap: GapRecord,
  answer: string | null
): Promise<Gap> => {
  const db = drizzle(env.DB);
  const answeredBy = answer === null ? null : person.userId;
  const holds =
    answer === null
      ? stillAdminSql(env, person)
      : activeMember(env, person.userId);
  const [closed] = await auditedBatch(env, db, [
    insertWhere(
      db,
      brainGapStates,
      {
        gapId: gap.id,
        askedAt: null,
        closedAt: new Date(),
        answer,
        answeredBy,
      },
      holds
    ).onConflictDoUpdate({
      target: brainGapStates.gapId,
      set: {
        closedAt: sql`excluded.closed_at`,
        answer: sql`excluded.answer`,
        answeredBy: sql`excluded.answered_by`,
      },
      setWhere: sql`${brainGapStates.closedAt} IS NULL`,
    }),
    outboxedIfChanged(db, {
      actor: actorOf(person),
      action: answer === null ? "brain.gap.closed" : "brain.gap.answered",
      target: { type: "brain_gap", id: gap.id },
    }),
  ]);
  // Closed by this call only if its guarded write changed the row: of two
  // racing closes, the second changes nothing.
  if (closed.meta.changes === 0) {
    const now = await db.get<{ held: number }>(sql`SELECT ${holds} AS held`);
    if (now.held === 0) {
      throw roleErrors.create("role.forbidden");
    }
    throw brainGapErrors.create("brain.gap_closed");
  }
  return await readGap(env, gap);
};

/**
 * `answer` as an answer to a gap, or `brain.gap_invalid`: checked before
 * anything is read of the gap, so every reader is refused alike.
 */
export const gapAnswerOf = (answer: unknown): string => {
  const parsed = brainGapAnswerSchema.safeParse(answer);
  if (!parsed.success) {
    throw brainGapErrors.create("brain.gap_invalid", {
      issues: issuesOf(parsed.error),
    });
  }
  return parsed.data;
};

/**
 * Answers the open gap `gapId` in `person`'s words and name (`answer`, as
 * `gapAnswerOf` gave it), and closes it.
 */
export const answerGap = async (
  env: Env,
  person: Identity,
  gapId: unknown,
  answer: string
): Promise<Gap> => {
  const gap = await gapOf(env, gapId);
  return await close(env, person, gap, answer);
};

/** Closes the open gap `gapId` without an answer: for admins. */
export const closeGap = async (
  env: Env,
  person: Identity,
  gapId: unknown
): Promise<Gap> => {
  requireAdmin(person);
  const gap = await gapOf(env, gapId);
  return await close(env, person, gap, null);
};

/**
 * Takes the answer of the gap `gapId` away, and who gave it, keeping it
 * closed: for the company's admins.
 */
export const redactGapAnswer = async (
  env: Env,
  person: Identity,
  gapId: unknown
): Promise<Gap> => {
  requireAdmin(person);
  const gap = await gapOf(env, gapId);
  const db = drizzle(env.DB);
  const [redacted] = await auditedBatch(env, db, [
    db
      .update(brainGapStates)
      .set({ answer: null, answeredBy: null })
      .where(
        and(
          eq(brainGapStates.gapId, gap.id),
          isNotNull(brainGapStates.answer),
          stillAdminSql(env, person)
        )
      ),
    outboxedIfChanged(db, {
      actor: actorOf(person),
      action: "brain.gap.redacted",
      target: { type: "brain_gap", id: gap.id },
    }),
  ]);
  if (redacted.meta.changes === 0) {
    await requireStillAdmin(env, person);
  }
  return await readGap(env, gap);
};

/**
 * Forgets `userId` as anyone's answerer, as `actor`, when they are erased
 * (person-erasure.ts): their answers stay, as the company's, said by no
 * one.
 */
export const eraseGapAnswerer = async (
  env: Env,
  actor: AuditActor,
  userId: string
): Promise<void> => {
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(brainGapStates)
      .set({ answeredBy: null })
      .where(inArray(brainGapStates.answeredBy, [userId])),
    outboxedIfChanged(db, {
      actor,
      action: "brain.gap.answerer_erased",
      target: { type: "user", id: userId },
    }),
  ]);
};
