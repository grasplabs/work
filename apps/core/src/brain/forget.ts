import { actorOf } from "@grasp-os/shared/audit";
import type { AuditActor } from "@grasp-os/shared/audit";
import { brainErrors, brainForgetTargetSchema } from "@grasp-os/shared/brain";
import type {
  BrainForgetPreview,
  BrainForgetTarget,
} from "@grasp-os/shared/brain";
import { requireAdmin } from "@grasp-os/shared/roles";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, eq, inArray, isNotNull, isNull } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";

import { auditedBatch, outboxedIfChanged } from "../audit-outbox.ts";
import { brainRecords } from "../db/core/schema.ts";
import { retriedBatch } from "../db/d1.ts";
import { requireStillAdmin, stillAdminSql } from "../organization-admin.ts";
import {
  recordSourceId,
  settleRecordProjections,
} from "./record-projection.ts";
import { forgottenBodyOf } from "./records.ts";

// Taking a source, or some things that were said, out of the brain on an
// admin's word (`brain.forgetPreview`, `brain.forget`): the prototype's
// `lib/brain-forget.ts`. It takes whole records the admin names; since the
// cutover removed the term purge (decision B), it is how an admin takes a
// record's words out. What the onboarding learned is none of its records
// (GRA-1748): a person's own removal of their interview (GRA-332) stays
// the onboarding's.
//
// Threat model, and how each is closed:
//
// - Someone who shouldn't take things out: admins alone, on the live
//   session.
// - Words left behind: a removed record's body is replaced, not marked.
//   A statement keeps only its type and id; a source its type, id, kind
//   and day, so what still names it can say it was removed. Until all
//   its statements are erased, reads hide them and strip links to them.
//   The source's tombstone tells the clock to finish any interrupted
//   removal, even if nobody asks again.
// - Something said in the source left: a source goes with every
//   statement whose source it is. Close the source before looking up
//   statements. Earlier inserts are then included and later ones refused.
//   A retry and the clock can both take the remaining statements.
// - It coming back: the row stays, its id taken. The same record sent
//   again is left as removed, and nothing new may name it (brain/records.ts
//   `freshOf`).
// - The audit trail holding what was said: each record taken is audited
//   by its key alone (type and id), in the batch that takes it, and only
//   when the batch changed it, so a second call records nothing.
// - A preview that says less than goes: preview and forget find what goes
//   the same way; forget takes what is there when it runs.

/** Records one batch takes out: two statements each. */
const recordsPerBatch = 40;

/** A record that goes, as stored. */
interface Going {
  id: string;
  type: string;
  body: string;
}

const recordColumns = {
  id: brainRecords.id,
  type: brainRecords.type,
  body: brainRecords.body,
};

/** The source to take, if any. Its tombstone still permits a cleanup retry. */
const sourceOf = async (
  env: Env,
  target: BrainForgetTarget
): Promise<Going | null> => {
  if (!("source" in target)) {
    return null;
  }
  const source = await drizzle(env.DB)
    .select({ ...recordColumns, forgottenAt: brainRecords.forgottenAt })
    .from(brainRecords)
    .where(
      and(eq(brainRecords.id, target.source), eq(brainRecords.type, "source"))
    )
    .get();
  if (source === undefined) {
    throw brainErrors.create("brain.forget_missing");
  }
  return source.forgottenAt === null ? source : null;
};

const liveStatement = and(
  eq(brainRecords.type, "statement"),
  isNull(brainRecords.forgottenAt)
);

/** Statements still to take, whether named directly or by their source. */
const statementsOf = async (
  env: Env,
  target: BrainForgetTarget
): Promise<Going[]> => {
  if ("source" in target) {
    return await drizzle(env.DB)
      .select(recordColumns)
      .from(brainRecords)
      .where(and(liveStatement, eq(recordSourceId, target.source)));
  }
  const wanted = [...new Set(target.statements)];
  const rows = await drizzle(env.DB)
    .select({ ...recordColumns, forgottenAt: brainRecords.forgottenAt })
    .from(brainRecords)
    .where(
      and(eq(brainRecords.type, "statement"), inArray(brainRecords.id, wanted))
    );
  if (rows.length !== wanted.length) {
    throw brainErrors.create("brain.forget_missing");
  }
  return rows.flatMap(({ forgottenAt, ...row }) =>
    forgottenAt === null ? [row] : []
  );
};

/** The records by id, in the order the preview shows them. */
const previewOf = (
  source: Going | null,
  statements: Going[]
): BrainForgetPreview => ({
  source: source?.id ?? null,
  statements: statements.map(({ id }) => id).toSorted(),
});

/**
 * Takes `going` out of the brain as `actor`: each record's body replaced
 * by what stays of it, and audited by its key alone, only when it was
 * still there to take. The same guard makes it safe to retry a batch
 * whose reply was lost, even if the clock took the record meanwhile.
 * Only while `holds`, for who asks.
 */
const takeOut = async (
  env: Env,
  actor: AuditActor,
  going: readonly Going[],
  holds?: SQL
): Promise<void> => {
  const db = drizzle(env.DB);
  const forgottenAt = new Date();
  const withdraw = { projection: "erase" } as const;
  const take = (record: Going) =>
    [
      db
        .update(brainRecords)
        .set({ body: forgottenBodyOf(record), forgottenAt, ...withdraw })
        .where(
          and(
            eq(brainRecords.id, record.id),
            isNull(brainRecords.forgottenAt),
            holds
          )
        ),
      outboxedIfChanged(db, {
        actor,
        action: "brain.records.forgotten",
        target: { type: "brain_record", id: `${record.type}:${record.id}` },
      }),
      // Close every passage with its source, even if statement cleanup
      // is interrupted. Tools and teams keep their own D1 records.
      ...(record.type === "source"
        ? [
            db
              .update(brainRecords)
              .set(withdraw)
              .where(
                and(
                  inArray(brainRecords.type, ["statement", "tool", "team"]),
                  eq(recordSourceId, record.id),
                  isNull(brainRecords.forgottenAt),
                  holds
                )
              ),
          ]
        : []),
    ] as const;
  for (let at = 0; at < going.length; at += recordsPerBatch) {
    const [first, ...rest] = going
      .slice(at, at + recordsPerBatch)
      .flatMap(take);
    if (first !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one bounded batch after another
      await retriedBatch(
        async () => await auditedBatch(env, db, [first, ...rest])
      );
    }
  }
};

/** Erases one batch left by interrupted source removals. Returns true if there may be more. */
export const sweepForgottenBrainStatements = async (
  env: Env
): Promise<boolean> => {
  const source = alias(brainRecords, "source");
  const pending = await drizzle(env.DB)
    .select(recordColumns)
    .from(brainRecords)
    .innerJoin(source, eq(source.id, recordSourceId))
    .where(
      and(
        liveStatement,
        eq(source.type, "source"),
        isNotNull(source.forgottenAt)
      )
    )
    .orderBy(brainRecords.position)
    .limit(recordsPerBatch);
  await takeOut(env, { type: "system" }, pending);
  const more = await settleRecordProjections(env);
  return more || pending.length === recordsPerBatch;
};

/** What taking `input` out of the brain would take, as `person` asks: for admins. */
export const forgetPreview = async (
  env: Env,
  person: Identity,
  input: unknown
): Promise<BrainForgetPreview> => {
  requireAdmin(person);
  const target = brainErrors.parse(
    "brain.invalid",
    brainForgetTargetSchema,
    input
  );
  return previewOf(
    await sourceOf(env, target),
    await statementsOf(env, target)
  );
};

/** Takes `input` out of the brain, for good, as `person`: for admins. Returns what it took. */
export const forget = async (
  env: Env,
  person: Identity,
  input: unknown
): Promise<BrainForgetPreview> => {
  requireAdmin(person);
  const target = brainErrors.parse(
    "brain.invalid",
    brainForgetTargetSchema,
    input
  );
  const actor = actorOf(person);
  const admin = stillAdminSql(env, person);
  const source = await sourceOf(env, target);
  if (source !== null) {
    await takeOut(env, actor, [source], admin);
  }
  const statements = await statementsOf(env, target);
  await takeOut(env, actor, statements, admin);
  // Demoted meanwhile, what was left stays: refused, not told it all went.
  await requireStillAdmin(env, person);
  await settleRecordProjections(env, "erase");
  return previewOf(source, statements);
};
