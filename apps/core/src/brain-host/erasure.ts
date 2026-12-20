import {
  erasureReasons,
  isStillDeleting,
  removalsMax,
  stillDeletingAtMostMs,
} from "@grasp-os/brain/contract";
import type {
  Brain,
  ErasureReason,
  KeyState,
  SourceErasure,
} from "@grasp-os/brain/contract";
import { z } from "zod";

import { forgetOwnStoreHealth } from "../brain-own-stores.ts";
import { sourceReadersSchema } from "./readers.ts";
import type { ReaderEnv, SourceReaders } from "./readers.ts";
import { sourceKeyOf, sourceRefSchema } from "./source-keys.ts";
import type { SourceRef } from "./source-keys.ts";
import { brain, ownBrain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, idSchema } from "./validation.ts";

// Erasure: for good, apart from ordinary removal, where a new version
// keeps the one before as history. Each erasure is in the Brain's ledger
// before it returns, and nothing it covers is found or read from then on;
// the Brain deletes the rest on core's clock, its files included once no
// version holds them, and erases it again after a restore of its store.
// For core's server code only, once whoever asks may erase it: neither
// function checks, and both answer alike whatever there was to erase.
const sourceErasureSchema = z.strictObject({
  source: sourceRefSchema,
  readers: sourceReadersSchema,
  reason: z.enum(erasureReasons),
  asGroup: z.literal(true).optional(),
});

// Only an admin's erasure of a person: a withdrawal erases what is
// withdrawn as its source (`eraseSource`), and the person stays a member.
const personErasureSchema = z.strictObject({
  personId: idSchema,
  reason: z.literal("person_erased"),
});

/**
 * Erases `request` from `personId`'s own store, then closes its key in the
 * shared store: the one way anything kept in a person's own store is
 * erased (`eraseSource`, `eraseOwnGroup`), so every such erasure is in
 * the shared ledger, which staff's erasure lookup reads (brain-report.ts),
 * and none is answered "not erased" there. The shared entry is the key's
 * hash and a time, never content; the shared store holds nothing under
 * the key, and holds no group (it ignores `asGroup`). Only once the own
 * store returned: the shared ledger never says erased while a copy can
 * be read or come back after a restore. A failure of either throws, and
 * the caller's retry does both, in order; both are safe to repeat.
 * Answers what the own store answered.
 */
const erasedFromOwnStore = async (
  env: BrainEnv,
  personId: string,
  request: SourceErasure
): Promise<Awaited<ReturnType<Brain["eraseSource"]>>> => {
  const answered = await ownBrain(env, personId).eraseSource(request);
  await brain(env).eraseSource({
    source: request.source,
    reason: request.reason,
  });
  return answered;
};

/**
 * Erases `source` for good: every version, with everything kept of it,
 * and every source added in it as their group (`addSource`), all in one
 * call to the store. Its key is closed: a later add of it, or in it as a
 * group, is refused, so a producer's late retry never brings it back. Safe to repeat. For a producer's deletion
 * for good, or the end of its retention. `readers` are the source's, as
 * its producer adds it: its key is closed in the person's own store when
 * they name one, then in the shared store (`keptIn`).
 *
 * Only a call that returned is in the Brain's ledger. A call that fails
 * or throws must be retried until it succeeds: until then, a restore of
 * the Brain's store can bring the source back.
 */
export const eraseSource = async (
  env: BrainEnv,
  erased: {
    source: SourceRef;
    readers: SourceReaders;
    reason: ErasureReason;
    /**
     * That `source` is a group's (`addSource`'s `group`), though no add
     * may have named it yet: its person's own store erases it as one, so
     * every key under it stays refused, even after a restore of that
     * store. For one person's own alone; the shared store holds no group.
     */
    asGroup?: true;
  }
): Promise<void> => {
  const { source, readers, reason, asGroup } = checked(
    sourceErasureSchema,
    erased
  );
  const request = { source: sourceKeyOf(source), reason };
  if (readers.kind === "owner") {
    await erasedFromOwnStore(env, readers.personId, {
      ...request,
      ...(asGroup === undefined ? {} : { asGroup }),
    });
    return;
  }
  await brain(env).eraseSource(request);
};

const sourceRemovalSchema = z.strictObject({
  source: sourceRefSchema,
  readers: sourceReadersSchema,
});

/**
 * Takes `source` out of use for good and keeps its history (the Brain's
 * `removeSources`): from when it returns, nothing of it is found, listed
 * or read by anyone, what was drawn from it included, and nothing new is
 * drawn from it; its key is closed, so an add to it is refused
 * (`brain.source_removed`), and nothing puts it back in use. An export
 * holds it removed. `eraseSource` still erases it for good. `readers`
 * are the source's, as its producer adds it: the store they name holds
 * it. For core's server code only, once whoever asks may remove it. Safe
 * to repeat, and answers alike whatever there was.
 */
export const removeSource = async (
  env: BrainEnv,
  removed: { source: SourceRef; readers: SourceReaders }
): Promise<void> => {
  const { source, readers } = checked(sourceRemovalSchema, removed);
  const store =
    readers.kind === "owner" ? ownBrain(env, readers.personId) : brain(env);
  await store.removeSources({ sources: [sourceKeyOf(source)] });
};

const sharedRemovalSchema = z.array(sourceRefSchema);

/**
 * Takes `sources`, each one the shared store holds, out of use there as
 * `removeSource` takes one: each batch of up to `removalsMax` (the store's
 * own bound) in one call and one transaction of the store. Safe to repeat.
 * For the onboarding's team claims that stop standing, before the change
 * that drops them commits (GRA-1946).
 */
export const removeSharedSources = async <T extends SourceRef>(
  env: BrainEnv,
  sources: readonly T[],
  beforeBatch?: (batch: readonly T[]) => () => void
): Promise<void> => {
  const keys = checked(sharedRemovalSchema, sources).map((source) =>
    sourceKeyOf(source)
  );
  const store = brain(env);
  for (let at = 0; at < keys.length; at += removalsMax) {
    // Record the intent before the RPC. Only acknowledge a returned batch.
    const committed = beforeBatch?.(sources.slice(at, at + removalsMax));
    // oxlint-disable-next-line no-await-in-loop -- one batch at a time
    await store.removeSources({ sources: keys.slice(at, at + removalsMax) });
    committed?.();
  }
};

const ownRemovalSchema = z.strictObject({
  personId: idSchema,
  sources: z.array(sourceRefSchema).min(1).max(removalsMax),
});

/**
 * Takes `sources`, each one `personId`'s alone, out of use in their own
 * store, as `removeSource` takes one, all in one call and one transaction
 * of the store (up to `removalsMax`). Safe to repeat.
 */
export const removeOwnSources = async (
  env: BrainEnv,
  removed: { personId: string; sources: readonly SourceRef[] }
): Promise<void> => {
  const { personId, sources } = checked(ownRemovalSchema, removed);
  await ownBrain(env, personId).removeSources({
    sources: sources.map((source) => sourceKeyOf(source)),
  });
};

const ownCaptureKeySchema = z.strictObject({
  personId: idSchema,
  source: sourceRefSchema.extend({ producer: z.literal("capture") }),
});

/**
 * What `personId`'s own store has of the capture `source` (the Brain's
 * `keyState`): `erased` once an erasure closed it, its own or its
 * connection's group's (a disconnect), whether or not it ever held it;
 * `held` while a version of it is kept; `free` when it was never given
 * it, and for a store erased whole. A capture alone, the one kind core lets a person forget
 * by its key, in their own store alone, the only one that holds any: for
 * core's server code, to tell a capture of theirs from a key nothing ever
 * kept (capture-forgetting.ts), once they asked.
 */
export const ownCaptureKeyState = async (
  env: BrainEnv,
  asked: { personId: string; source: SourceRef }
): Promise<KeyState> => {
  const { personId, source } = checked(ownCaptureKeySchema, asked);
  return await ownBrain(env, personId).keyState(sourceKeyOf(source));
};

const ownGroupErasureSchema = z.strictObject({
  personId: idSchema,
  group: sourceRefSchema,
  reason: z.enum(erasureReasons),
});

/**
 * Erases the group `group` (`addSource`'s `group`) from `personId`'s own
 * store, as `eraseSource` with `asGroup` does there: every source added
 * in it, in one call, and the group closed, so a later add in it is
 * refused, also after a restore of the store. For a group only their own
 * store can hold content of: what an agent read through their own
 * connection (core's `addSource` refuses a capture any other readers).
 * Its key is then closed in the shared ledger too, as every erasure from
 * an own store is (`erasedFromOwnStore`): a record, not content, so
 * staff's lookup answers erased for it. Answers how many sources it
 * erased, the same each time it is repeated (none once their store was
 * erased whole). Safe to repeat; one that throws, in either store, must
 * be repeated until it answers.
 */
export const eraseOwnGroup = async (
  env: BrainEnv,
  erased: { personId: string; group: SourceRef; reason: ErasureReason }
): Promise<number> => {
  const { personId, group, reason } = checked(ownGroupErasureSchema, erased);
  const answered = await erasedFromOwnStore(env, personId, {
    source: sourceKeyOf(group),
    reason,
    asGroup: true,
  });
  if (answered === undefined) {
    throw new Error("A person's own store answers what it erased");
  }
  return answered.sources;
};

/**
 * Erases what only `personId` may read, for an admin's erasure of the
 * person (`person_erased`): their own store, whole, the one place it is
 * kept (their uploads, chats and runs, their instruction file, their
 * memories, every version). Deleted for good, it holds nothing and takes
 * nothing from then on. Safe to repeat. What the shared store derived
 * about them, and what is in their own word there, is
 * `erasePersonShared`'s; what they shared with a team or everyone stays.
 *
 * Answers `erased` once it is all done, or `still_deleting` while their
 * own store waits out the time an add under way has to write a file
 * (about 15 minutes after the first call): no failure, so the caller
 * keeps the erasure pending, quietly, and calls again. Throws when it
 * failed (the record of an erasure couldn't be written, say).
 *
 * Only a call that answered `erased` is done. Until then, a restore of
 * the Brain's store can bring what it covers back.
 */
export const erasePerson = async (
  env: BrainEnv & ReaderEnv,
  erased: { personId: string; reason: "person_erased" }
): Promise<"erased" | "still_deleting"> => {
  const { personId, reason } = checked(personErasureSchema, erased);
  try {
    await ownBrain(env, personId).erasePerson({ person: personId, reason });
  } catch (error) {
    if (isStillDeleting(error)) {
      return "still_deleting";
    }
    throw error;
  }
  // Only once their store is erased, so no tick of it under way can write
  // the row again (the store counts its report as a write under way). A
  // failure throws, and the caller's retry removes it.
  await forgetOwnStoreHealth(env, personId);
  return "erased";
};

export const sharedPersonErasureSchema = z.strictObject({
  personId: idSchema,
  // As sign-in kept it: the Brain checks it by its own identifier rule.
  email: z.string().min(1).nullable(),
});

/**
 * Erases every memory `writer` wrote in the shared store, learned up to
 * now (the Brain's `eraseWriter`): for an App whose data is reset or whose
 * store is deleted, `app:<id>`, as core names its code's writer. Hidden
 * from every read once it returns, recorded in the Brain's ledger so a
 * restore can't bring them back; what the writer adds afterwards is kept.
 * Answers when it was recorded and how many memories it covered, the same
 * on every repeat of `change` (one per store deletion, one per data reset
 * request), which erases nothing more: what one audit event of it says. A
 * call that throws must be repeated, with the same change, until it
 * answers.
 */
export const eraseWriter = async (
  env: BrainEnv,
  erased: { writer: string; reason: ErasureReason; change: string }
): Promise<Awaited<ReturnType<Brain["eraseWriter"]>>> =>
  await brain(env).eraseWriter(erased);

/**
 * Whether a person's erasure asked for at `askedAt` has had their own store
 * answer that it is still deleting for longer than the Brain allows
 * (`stillDeletingAtMostMs`: two graces and an item's time): then it is
 * stuck, and person-erasure.ts counts and logs it.
 */
export const stillDeletingTooLong = (
  askedAt: Date,
  now: Date = new Date()
): boolean => now.getTime() - askedAt.getTime() > stillDeletingAtMostMs;
