import {
  brainOf,
  erasedSource,
  personalBrainOf,
} from "@grasp-os/brain-next/contract";
import type {
  Access,
  Brain,
  KeyState,
  Reader,
  SourceId,
} from "@grasp-os/brain-next/contract";
import { log } from "@grasp-os/shared/log";

import { inJurisdiction } from "../durable-objects.ts";

export type BrainEnv = Pick<Env, "BRAIN_STORE" | "DURABLE_OBJECT_JURISDICTION">;

// Two kinds of store (@grasp-os/brain-next `BrainStore`), both in core's
// jurisdiction: the shared one, holding what more than one person may
// read, and each person's own, holding what only they may read (`owner`).
// A source's store follows from its readers (`keptIn`), so a source
// keeps its kind of readers, and its person, for its whole life: who may
// read it changes only by a person's act that makes a new source (a new
// key). Narrowing a shared source to one person is refused (`keptIn`).
// Widening one person's own to a group can't be told apart from a new
// shared source without knowing whose it was, so producers never do it:
// were one to, the private versions would stay readable to their person
// alone and go with that person's erasure. Erasing a source closes its
// key in the shared store and, for one person's own, in theirs too
// (`eraseSource`). Whoever names a person's own store
// reaches what only they may read: `ownBrain` is the one place one is
// named, and each caller passes the reader core has just verified
// (`readerOf`), the owner named in the same call's access, or the person
// whose store is erased; never anyone else.

/** The shared store: what more than one person may read. */
export const brain = (env: BrainEnv): Brain =>
  brainOf(inJurisdiction(env, env.BRAIN_STORE));

/** `person`'s own store: what only they may read (above). */
export const ownBrain = (env: BrainEnv, person: string): Brain =>
  personalBrainOf(inJurisdiction(env, env.BRAIN_STORE), person);

/**
 * The own store of `reader`, as `readerOf` verified them, or none for a
 * reader with no person (code's recall, as their teams alone): such a
 * reader never addresses anyone's own store.
 */
export const ownBrainOf = (env: BrainEnv, reader: Reader): Brain | undefined =>
  reader.person === null ? undefined : ownBrain(env, reader.person);

/**
 * What the reader's own store answers to `read`, or `missing` when it
 * fails, logged by a fixed name alone: where a read joins what is shared
 * with what is theirs, their own part may go missing, never the shared
 * part. (A recall that reads their own store fails instead: it would
 * answer as if they held nothing.)
 */
export const ownOr = async <T>(
  read: () => Promise<T>,
  missing: T
): Promise<T> => {
  try {
    return await read();
  } catch {
    log.warn("brain.own_store_unavailable", {});
    return missing;
  }
};

/** What an add that would narrow a shared source to one person answers. */
const narrowed =
  "Refused: a source keeps the readers it was first added for, so one added for more than one person can't become one person's own: add it as a new source";

/**
 * The refusal of an add of a key the shared store has (`keyState`): as
 * erased when an erasure closed it there (`erasedSource`, which
 * producers take as final), as narrowed when a version of it is kept.
 */
const refusalOf = (state: KeyState): Error =>
  new Error(state === "erased" ? erasedSource : narrowed);

/**
 * `add` run on the store `source` is kept in for `access` (`keptIn`).
 * One person's own only while the shared store was never given its key,
 * asked before and again after: a shared source is never narrowed into a
 * person's own store, where its shared versions would stay readable to
 * those taken off. A shared add of the key that landed in between (two
 * producers at once) has the key erased and closed in their own store,
 * every version of it, and this add refused; one after the second ask is
 * a widening, which producers never do. So an earlier version of theirs
 * is lost only when a team add of the same key lands between the two asks
 * of a later add of theirs: a producer's bug. A refusal at the first ask
 * erases nothing: it can't tell what an earlier add of theirs kept from a
 * copy a failed call left, and a refused call never erases a person's own
 * content. What a failed second ask or clean-up leaves is theirs alone to
 * read, and goes with their erasure.
 */
export const keptIn = async <T>(
  env: BrainEnv,
  source: SourceId,
  access: Access,
  add: (store: Brain) => Promise<T>
): Promise<T> => {
  if (access.kind !== "owner") {
    return await add(brain(env));
  }
  const shared = brain(env);
  const before = await shared.keyState(source);
  if (before !== "free") {
    throw refusalOf(before);
  }
  const own = ownBrain(env, access.person);
  const added = await add(own);
  const after = await shared.keyState(source);
  if (after !== "free") {
    // A clean-up that fails throws its own error: the add failed.
    await own.eraseSource({ source, reason: "deleted" });
    throw refusalOf(after);
  }
  return added;
};
