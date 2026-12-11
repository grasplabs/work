import { actorOf, createAuditEvent } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import type { Gap, GapSignature, GapStep } from "@grasp-os/shared/brain";
import {
  brainGapAnswerSchema,
  brainGapErrors,
  brainRecordIdSchema,
  brainRecordSchema,
} from "@grasp-os/shared/brain-records";
import { issuesOf } from "@grasp-os/shared/errors";
import type { RosterPerson } from "@grasp-os/shared/onboarding";
import { isAdmin, requireAdmin, roleErrors } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import {
  auditedBatch,
  outboxedEventWhere,
  outboxedIfChanged,
  storedEvent,
} from "./audit-outbox.ts";
import { activeMember } from "./auth/auth.ts";
import type { GapRecord } from "./brain-records.ts";
import {
  brainGapStates,
  brainRecords,
  notifications,
  users,
} from "./db/core/schema.ts";
import { onboardingStore } from "./onboarding/store-stub.ts";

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
//   in; Grasp's staff never do, so the company's memory is never signed
//   by someone outside it. Each answer is audited.
// - An answerer's name read by a member (GRA-2528): an answer is signed
//   by a role, the answerer's title on the staff list when they answered
//   (`signatureOf`), kept with it (`answered_as`), so a later change of
//   title or of the list changes no answer. Every member reads the words
//   and the role; only the company's admins also read who answered
//   (`gapsWith`, given the reader), and that is the one way a gap is read:
//   `brain.read`, `brain.openGaps`, the gap each call returns and a chat's
//   agent, which reads as its person and is given no answer at all
//   (agent-brain.ts). The audit log names the answerer as its actor, and
//   only admins read it.
// - A role that names its one holder: who answers is told before saving
//   how their answer will be signed and whether they alone hold that role
//   (`Gap.signedAs`, on every open gap a person reads, asked of them or
//   not). With no title on the list an answer is signed by no role,
//   never by a name.
// - An answerer's name frozen at write: an answer keeps who gave it by
//   user id, and an admin reads that person's name as it is now.
// - An answer that can't be erased: an admin removes one, with who gave
//   it and the role it was signed by, and the gap reads as an answer
//   removed (`answer_removed_at`), never as closed without one; a
//   person's erasure forgets them as anyone's answerer, by name and by
//   role, as a role one person held still points at them
//   (`eraseGapAnswerer`, from person-erasure.ts's `brain` area): the
//   answer stays the company's, unsigned. Someone who only left keeps
//   their role on their answers.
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

/** Where a gap stands, by what became of it. */
const stepOf = (state: GapState | undefined): GapStep => {
  if (state === undefined) {
    return "notAsked";
  }
  if (state.closedAt === null) {
    return state.askedAt === null ? "notAsked" : "asked";
  }
  if (state.answer !== null) {
    return "answered";
  }
  return state.answerRemovedAt === null ? "closedUnanswered" : "answerRemoved";
};

/**
 * `gap` with what became of it, as the brain reads it: the role that
 * answered for everyone, and who answered by their name now, from
 * `names`, which holds names only for an admin's read; none once they are
 * gone.
 */
const gapWith = (
  gap: GapRecord,
  state: GapState | undefined,
  names: ReadonlyMap<string, string>
): Gap => {
  const asked = state?.askedAt ?? null;
  const closed = state?.closedAt ?? null;
  const answer = state?.answer ?? null;
  const answeredAs = state?.answeredAs ?? null;
  const answerer = state?.answeredBy ?? null;
  const answeredBy = answerer === null ? undefined : names.get(answerer);
  return {
    ...gap,
    step: stepOf(state),
    ...(asked === null ? {} : { askedAt: dayOf(asked) }),
    ...(closed === null ? {} : { closedAt: dayOf(closed) }),
    ...(answer === null ? {} : { answer }),
    ...(answeredAs === null ? {} : { answeredAs }),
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

/** A role or title as compared: case and spacing aside. */
const roleKey = (role: string): string =>
  role.trim().replaceAll(/\s+/gu, " ").toLowerCase();

/** The people on the staff list (the onboarding's roster). */
const staffList = async (env: Env): Promise<readonly RosterPerson[]> => {
  const { roster } = await onboardingStore(env).view();
  return roster?.people ?? [];
};

/**
 * How an answer by whoever signs in with `email` to a gap the role `owner`
 * can answer is signed, by the staff list `people`: their title there. Of
 * several titles, the gap's owner's when it is one of them, else none, as
 * nothing says which of them spoke; none when the list gives them no
 * title. With it, whether nobody else on the list holds it: a person
 * without an address counts, as everyone who reads the role knows them.
 */
const signatureOf = (
  people: readonly RosterPerson[],
  email: string,
  owner: string
): GapSignature => {
  const address = email.toLowerCase();
  const titles = new Map(
    people
      .filter(
        (person) =>
          person.email !== "" &&
          person.email.toLowerCase() === address &&
          roleKey(person.title) !== ""
      )
      .map(({ title }) => [roleKey(title), title])
  );
  const [only] = titles.size === 1 ? [...titles.keys()] : [];
  const key = only ?? (titles.has(roleKey(owner)) ? roleKey(owner) : null);
  const role = key === null ? undefined : titles.get(key);
  if (key === null || role === undefined) {
    return { onlyHolder: false };
  }
  const holders = new Set(
    people
      .filter(({ title }) => roleKey(title) === key)
      .map(({ id, email: theirs }) =>
        theirs === "" ? `id:${id}` : theirs.toLowerCase()
      )
  );
  return { role, onlyHolder: holders.size === 1 };
};

/** Whether `gap` is still open: neither answered nor closed. */
const isOpen = (gap: Gap): boolean => gap.closedAt === undefined;

/**
 * Who reads the brain's gaps: a person in their own session, by the
 * address they sign in with, who may answer an open gap unless they are
 * Grasp's staff; or a chat's agent acting for one, given no address, as it
 * answers nothing.
 */
export type GapReader = Pick<Identity, "role" | "staff"> &
  Partial<Pick<Identity, "email">>;

/**
 * `gaps`, each with what became of it, as `reader` reads them: who
 * answered, by name, for the company's admins alone; on each open gap,
 * for a reader who may answer it, how their answer would be signed, read
 * from the staff list once, and only when a gap is open.
 */
export const gapsWith = async (
  env: Env,
  reader: GapReader,
  gaps: readonly GapRecord[]
): Promise<Gap[]> => {
  const states = await gapStatesOf(
    env,
    gaps.map(({ id }) => id)
  );
  const names = isAdmin(reader.role)
    ? await namesOf(
        env,
        [...states.values()].flatMap(({ answeredBy }) => answeredBy ?? [])
      )
    : new Map<string, string>();
  const read = gaps.map((gap) => gapWith(gap, states.get(gap.id), names));
  const { email } = reader;
  if (email === undefined || reader.staff || !read.some(isOpen)) {
    return read;
  }
  const people = await staffList(env);
  return read.map((gap) =>
    isOpen(gap)
      ? { ...gap, signedAs: signatureOf(people, email, gap.owner) }
      : gap
  );
};

/** `gap` with what became of it now, as `reader` reads it. */
const readGap = async (
  env: Env,
  reader: GapReader,
  gap: GapRecord
): Promise<Gap> => {
  const [read] = await gapsWith(env, reader, [gap]);
  return read ?? gapWith(gap, undefined, new Map());
};

/**
 * Of `gaps`, the brain's gaps as `person` reads them (`brainGaps`), the
 * open ones they may answer from their inbox (`brain.openGaps`):
 * every one for the company's own admins, asked of someone or not; for
 * anyone else only those asked of them (a `gap_asked` notification of
 * theirs), so nobody reads from here what was asked of someone else; none
 * for Grasp's staff, who answer none.
 * Taken from what `brain.read` serves, not read again from the records,
 * so a gap says here exactly what it says there: nothing an admin took
 * out of the brain, and a kickoff's team by the team that followed it.
 */
export const openGaps = async (
  env: Env,
  person: Identity,
  gaps: readonly Gap[]
): Promise<Gap[]> => {
  if (person.staff) {
    return [];
  }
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

/**
 * The members who hold `owner`, the role a gap names: those on the
 * staff list (the onboarding's roster) with that title, found by the
 * email they sign in with, while they are members. At most
 * {@link maxAsked}, by name.
 */
const ownersOf = async (env: Env, owner: string): Promise<string[]> => {
  const people = await staffList(env);
  const emails = [
    ...new Set(
      people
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
  const before = await readGap(env, person, gap);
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
    db
      .insert(notifications)
      .select(
        sql`SELECT ${crypto.randomUUID()}, ${owner}, 'gap_asked', NULL, NULL, ${gap.id}, ${now}, ${now}, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL WHERE ${storedEvent(event.id)} AND ${activeMember(env, owner)}`
      )
      .onConflictDoUpdate({
        target: [notifications.personId, notifications.gapId],
        targetWhere: sql`gap_id IS NOT NULL`,
        set: { updatedAt: sql`excluded.updated_at`, readAt: null },
      });
  const [asked] = await auditedBatch(env, db, [
    // The WHERE keeps SQLite from reading ON CONFLICT as a join.
    db
      .insert(brainGapStates)
      .select(
        sql`SELECT ${gap.id}, ${now}, NULL, NULL, NULL, NULL, NULL WHERE (${anyOwner})`
      )
      .onConflictDoUpdate({
        target: brainGapStates.gapId,
        set: { askedAt: sql`excluded.asked_at` },
        setWhere: sql`${brainGapStates.closedAt} IS NULL`,
      }),
    outboxedEventWhere(db, event, sql`changes() > 0`),
    notify(first),
    ...rest.map(notify),
  ]);
  const after = await readGap(env, person, gap);
  // Asked by this call only if its guarded write changed the row: an
  // answer or close that landed first leaves it closed, and none of the
  // owners a member any more leaves it as it was.
  if (asked.meta.changes === 0) {
    throw brainGapErrors.create(
      after.closedAt === undefined ? "brain.gap_no_owner" : "brain.gap_closed"
    );
  }
  return after;
};

/**
 * Closes `gap` as `person`, with `answer` in their words, signed by their
 * role on the staff list as it is now (`signatureOf`), or none; refuses a
 * gap closed already, whoever closed it first.
 */
const close = async (
  env: Env,
  person: Identity,
  gap: GapRecord,
  answer: string | null
): Promise<Gap> => {
  const db = drizzle(env.DB);
  const answeredBy = answer === null ? null : person.userId;
  const answeredAs =
    answer === null
      ? null
      : (signatureOf(await staffList(env), person.email, gap.owner).role ??
        null);
  const [closed] = await auditedBatch(env, db, [
    db
      .insert(brainGapStates)
      .values({
        gapId: gap.id,
        closedAt: new Date(),
        answer,
        answeredBy,
        answeredAs,
      })
      .onConflictDoUpdate({
        target: brainGapStates.gapId,
        set: {
          closedAt: sql`excluded.closed_at`,
          answer: sql`excluded.answer`,
          answeredBy: sql`excluded.answered_by`,
          answeredAs: sql`excluded.answered_as`,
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
    throw brainGapErrors.create("brain.gap_closed");
  }
  return await readGap(env, person, gap);
};

/**
 * Answers the open gap `gapId` in `person`'s words, signed by their role,
 * and closes it: for every member, never Grasp's staff.
 */
export const answerGap = async (
  env: Env,
  person: Identity,
  gapId: unknown,
  answer: unknown
): Promise<Gap> => {
  if (person.staff) {
    throw roleErrors.create("role.forbidden");
  }
  const parsed = brainGapAnswerSchema.safeParse(answer);
  if (!parsed.success) {
    throw brainGapErrors.create("brain.gap_invalid", {
      issues: issuesOf(parsed.error),
    });
  }
  const gap = await gapOf(env, gapId);
  return await close(env, person, gap, parsed.data);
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
 * Takes the answer of the gap `gapId` away, with who gave it and the role
 * it was signed by, keeping it closed as an answer removed: for the
 * company's admins.
 */
export const redactGapAnswer = async (
  env: Env,
  person: Identity,
  gapId: unknown
): Promise<Gap> => {
  requireAdmin(person);
  const gap = await gapOf(env, gapId);
  const db = drizzle(env.DB);
  await auditedBatch(env, db, [
    db
      .update(brainGapStates)
      .set({
        answer: null,
        answeredBy: null,
        answeredAs: null,
        answerRemovedAt: new Date(),
      })
      .where(
        and(eq(brainGapStates.gapId, gap.id), isNotNull(brainGapStates.answer))
      ),
    outboxedIfChanged(db, {
      actor: actorOf(person),
      action: "brain.gap.redacted",
      target: { type: "brain_gap", id: gap.id },
    }),
  ]);
  return await readGap(env, person, gap);
};

/**
 * Forgets `userId` as anyone's answerer, as `actor`, when they are erased
 * (person-erasure.ts): their answers stay, as the company's, unsigned: by
 * no name and by no role, as a role one person held still names them.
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
      .set({ answeredBy: null, answeredAs: null })
      .where(inArray(brainGapStates.answeredBy, [userId])),
    outboxedIfChanged(db, {
      actor,
      action: "brain.gap.answerer_erased",
      target: { type: "user", id: userId },
    }),
  ]);
};
