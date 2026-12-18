import { createAuditEvent } from "@grasp-os/shared/audit";
import { brainErrors } from "@grasp-os/shared/brain";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import {
  auditedBatch,
  keepEvent,
  outboxedIfChanged,
  uuidFromHash,
} from "./audit-outbox.ts";
import { mayAct } from "./auth/membership-sql.ts";
import { eraseSource, ownCaptureKeyState } from "./brain-next.ts";
import {
  captureKeyOf,
  captureKeyParts,
  mayHoldCapturesOf,
} from "./connection-capture-key.ts";
import type { CaptureKeyParts } from "./connection-capture-key.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import { captureAllowances } from "./db/core/schema.ts";
import { insertWhere } from "./db/insert-where.ts";
import { erasureBegan } from "./source-readers.ts";

// Forgetting one capture (GRA-2668, of GRA-1876; the threat model is on
// the issue). A capture is what a person's agent or run read through
// their own connection, kept in their own store alone
// (connection-capture.ts). Its key names the connection, the person, the
// tool and the item, hashed (connection-capture-key.ts `captureIdOf`), so
// the same item read again by the same tool lands on the same key.
//
// - Forgetting erases that key in their own store (`eraseSource`): every
//   version, the memories drawn from it, its passages and vectors, queued
//   work, and any export holding it, recorded in the Brain's ledger, so a
//   restore of an older copy erases it again. The key stays closed, which
//   is the exclusion: every later read of the item by that tool, and a
//   capture under way as it is forgotten, is refused there (`erased`).
//   The ledger holds the key's SHA-256 alone, never what was read.
// - Keeping it again is the person's explicit choice (`allowCapture`),
//   made only while the connection is still their own and connected, and
//   only of a key they forgot: the item's next generation, a key never
//   used (`captureKeyOf`), and the moment of the choice, are written in
//   one statement that holds only if no one else moved it first and the
//   person may still act. A read core received before that moment is kept
//   nowhere (`captureIdAt`), so neither a read under way while it was
//   forgotten, nor one before, lands in the new generation. Nothing erased
//   is ever opened again: a restore of core's database to before the
//   choice only puts reads back on a closed key.
// - Only the person's own captures, through a connection connect says is
//   theirs and of the kind capture keeps reads from (`mayHoldCapturesOf`),
//   asked again at each call. A key that names anything else, or that
//   their own store never held, is answered as one that isn't there
//   (`brain.forget_missing`), alike: someone else's capture is in their
//   own store, which no one else's call reaches.
// - Only that key: what another tool read of the same item, another
//   person's capture of it, a shared connection's record of it (`connected`)
//   and what Brain sync copied of it (`sync`, keyed by sync's own item IDs,
//   not tools') are kept by their own rules and stay.
// - Each is audited by IDs alone: the connection and the capture's key, a
//   hash. A forget is erased first and recorded after, once by an ID made
//   from the key, so a retry records it once; a choice to keep it again is
//   recorded in the batch that makes it.

/** What a person names: a source of the Sources page. */
const sourceSchema = z.object({
  producer: z.literal("capture"),
  id: z.string(),
});

/** That nothing the person may change is there, alike for every reason. */
const missing = (): Error => brainErrors.create("brain.forget_missing");

/**
 * `source` as one of `personId`'s own captures: the parts of its key, and
 * whether its connection takes calls now, as connect says at this call.
 * Throws `brain.forget_missing` for any other.
 */
const ownCaptureOf = async (
  env: Pick<Env, "CONNECT">,
  personId: string,
  source: unknown
): Promise<CaptureKeyParts & { active: boolean }> => {
  const named = sourceSchema.safeParse(source);
  const parts = named.success ? captureKeyParts(named.data.id) : undefined;
  // Asked alike whatever was named, and refused in one place for every
  // reason, so no answer tells someone else's capture from no one's.
  const [owner] = await (parts === undefined
    ? Promise.resolve([])
    : connectionOwnersOf(env, [parts.connectionId]));
  if (
    parts === undefined ||
    owner === undefined ||
    !mayHoldCapturesOf(owner, personId)
  ) {
    throw missing();
  }
  return { ...parts, active: owner.status === "active" };
};

/** The capture source of `key`. */
const captureSource = (key: string) => ({
  producer: "capture" as const,
  id: key,
});

/**
 * Forgets `source`, one of `personId`'s own captures: erases it for good
 * from their own store and keeps its key closed (the header). Safe to
 * repeat, also once its connection was disconnected. Throws
 * `brain.forget_missing` for anything else, and what the Brain throws
 * when the erasure failed: then it must be asked again.
 */
export const forgetCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const { connectionId, first, generation } = await ownCaptureOf(
    env,
    personId,
    source
  );
  const key = captureKeyOf(first, generation);
  const ref = captureSource(key);
  // A key their own store never held is not theirs to close.
  if ((await ownCaptureKeyState(env, { personId, source: ref })) === "free") {
    throw missing();
  }
  await eraseSource(env, {
    source: ref,
    readers: { kind: "owner", personId },
    reason: "deleted",
  });
  const action = "brain.capture.forgotten";
  await keepEvent(env, drizzle(env.DB), {
    ...createAuditEvent(
      {
        actor: { type: "person", userId: personId },
        action,
        target: { type: "connection", id: connectionId },
        detail: { source: key },
      },
      "core"
    ),
    id: uuidFromHash(await sha256Hex(JSON.stringify([action, key]))),
  });
};

/**
 * Lets later reads of the item `source` names (one of `personId`'s own
 * captures, as it was before they forgot it) be kept again, under its next
 * generation, from now on (the header): only while its connection is
 * theirs and takes calls, and its key was erased. Safe to repeat: a key
 * still kept, or one already let go past, changes nothing. Throws
 * `brain.forget_missing` for anything else.
 */
export const allowCapture = async (
  env: Env,
  personId: string,
  source: unknown
): Promise<void> => {
  const { connectionId, first, generation, active } = await ownCaptureOf(
    env,
    personId,
    source
  );
  if (!active) {
    throw missing();
  }
  const db = drizzle(env.DB);
  const generationNow = async (): Promise<number> => {
    const [row] = await db
      .select({ generation: captureAllowances.generation })
      .from(captureAllowances)
      .where(eq(captureAllowances.sourceId, first));
    return row?.generation ?? 0;
  };
  const current = await generationNow();
  if (generation < current) {
    return;
  }
  const state =
    generation === current
      ? await ownCaptureKeyState(env, {
          personId,
          source: captureSource(captureKeyOf(first, current)),
        })
      : "free";
  if (state === "held") {
    return;
  }
  if (state === "free") {
    throw missing();
  }
  const next = current + 1;
  const mayStill = sql`NOT ${erasureBegan(personId)} AND ${mayAct(personId)}`;
  const allowedAt = new Date();
  const moved =
    current === 0
      ? insertWhere(
          db,
          captureAllowances,
          {
            sourceId: first,
            personId,
            connectionId,
            generation: next,
            allowedAt,
          },
          sql`NOT EXISTS (SELECT 1 FROM ${captureAllowances} WHERE ${captureAllowances.sourceId} = ${first}) AND ${mayStill}`
        )
      : db
          .update(captureAllowances)
          .set({ generation: next, allowedAt })
          .where(
            and(
              eq(captureAllowances.sourceId, first),
              eq(captureAllowances.generation, current),
              mayStill
            )
          );
  await auditedBatch(env, db, [
    moved,
    outboxedIfChanged(db, {
      actor: { type: "person", userId: personId },
      action: "brain.capture.allowed",
      target: { type: "connection", id: connectionId },
      detail: { source: first, generation: next },
    }),
  ]);
  // Moved by a call beside this one, it was let go all the same; not at
  // all, they may no longer act.
  if ((await generationNow()) <= current) {
    throw missing();
  }
};
