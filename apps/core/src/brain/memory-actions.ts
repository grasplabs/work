import type { BrainMemoryOutcome } from "@grasp-os/shared/brain-memories";

import { auditedIdOf } from "../audit-outbox.ts";
import { audited } from "./audited.ts";
import type { MemoryCaller } from "./audited.ts";
import { forgetAs, rememberAs } from "./memories.ts";
import type { Remembered, RememberedMemory } from "./memories.ts";
import { addAs, confirmAs, correctAs } from "./memory-changes.ts";
import type { Adding, Correction } from "./memory-changes.ts";
import type { StoredMemoryPlace } from "./recall-contract.ts";
import { publishAs, unpublishAs } from "./sharing.ts";
import type { Share, Shared } from "./sharing.ts";

export type { MemoryCaller } from "./audited.ts";

// A person's memories for a caller acting for them (GRA-1743, threat model
// on the issue): their own chat saving what they said (agent-remember.ts)
// and their undo (brain/memories-rpc.ts), and on the Brain's Memories page
// (GRA-1746) their settling of a fact sources disagree on, their
// correction of a memory, and a memory they add there. What is saved is the person's
// own word, readable by them alone (memories.ts says why), unless they
// share it with a team of theirs or the company themselves (GRA-1815):
// a new memory in the shared store, theirs staying as it is. Core sets
// the caller, never the input.
//
// Audited in two steps: the attempt, with the person and the change, is
// in the audit log before anything is written (a call the log can't take
// writes nothing), and its outcome, the memory or the refusal, follows
// through core's outbox, which never fails the call: a memory that was
// written always reaches the caller, to show and undo.

type Detail = Record<string, string | number | boolean | null>;

/**
 * The field `name` of `value`, as a caller outside TypeScript sent it:
 * undefined for anything that isn't an object, null included. The audit
 * log's details are built from it before anything is checked, so a value
 * that holds no such field is refused afterwards, with its attempt kept.
 */
const fieldOf = (value: unknown, name: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, name)
    : undefined;

/** How many memories `remembered` replaces, when it names any: never which. */
const replacesOf = (remembered: unknown): Detail => {
  const replaces = fieldOf(remembered, "replaces");
  return Array.isArray(replaces) ? { replaces: replaces.length } : {};
};

/** `value` if it is a string, else null. */
const stringOf = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

/**
 * Saves what `caller`'s person said as their own memory, readable by them
 * alone (`rememberAs`). Audited as `brain.memory.remembered`.
 */
export const rememberFor = async (
  env: Env,
  caller: MemoryCaller,
  remembered: Remembered
): Promise<RememberedMemory> =>
  await audited(
    env,
    caller,
    "brain.memory.remembered",
    {
      change: stringOf(fieldOf(remembered, "change")),
      // How many of their memories it replaces, never which.
      ...replacesOf(remembered),
    },
    async () => await rememberAs(env, caller.person, remembered),
    ({ memory, receipt }) => ({ memory, entity: receipt.entity }),
    { doneOnce: ({ receipt }) => receipt }
  );

/**
 * `caller`'s person adds a memory on their Memories page about an entity
 * they may see, in their own word, readable by them alone (`addAs`); the
 * same again for a retry of it. Null for an entity they may not see.
 * Audited as `brain.memory.remembered`, as a save in their chat is: the
 * entity and the change, then the memory saved, or `nothing`.
 */
export const addFor = async (
  env: Env,
  caller: MemoryCaller,
  adding: Adding | Readonly<Record<string, unknown>>
): Promise<RememberedMemory | null> => {
  const about = fieldOf(adding, "about");
  const store = fieldOf(about, "store");
  return await audited(
    env,
    caller,
    "brain.memory.remembered",
    {
      store: store === "own" || store === "shared" ? store : null,
      entity: auditedIdOf(fieldOf(about, "id")),
      change: auditedIdOf(fieldOf(adding, "change")),
    },
    async () => await addAs(env, caller.person, adding),
    (saved): Detail =>
      saved === null
        ? { result: "nothing" }
        : {
            result: "done",
            memory: saved.memory,
            entity: saved.receipt.entity,
          },
    { doneOnce: (saved) => saved?.receipt }
  );
};

/**
 * Retires one of `caller`'s person's own memories (`forgetAs`): `done`,
 * again for one retired before; `nothing` for none (an erased one
 * included), another's, or an expired one. Audited as
 * `brain.memory.forgotten`, with `cause`, a short code, when it isn't
 * the person's own act (unseen-memories.ts).
 */
export const forgetFor = async (
  env: Env,
  caller: MemoryCaller,
  memory: string,
  cause?: string
) =>
  await audited(
    env,
    caller,
    "brain.memory.forgotten",
    {
      memory: auditedIdOf(memory),
      ...(cause === undefined ? {} : { cause }),
    },
    async () => await forgetAs(env, caller.person, memory),
    (outcome) => ({ result: outcome })
  );

/** A memory's place as the audit log may name it: its store and well-formed ids, never what a caller sent instead. */
const placeOf = (memory: unknown) => {
  const store = fieldOf(memory, "store");
  return {
    store: store === "own" || store === "shared" ? store : null,
    memory: auditedIdOf(fieldOf(memory, "memory")),
  };
};

/**
 * `caller`'s person settles a fact sources disagree on, confirming one
 * side they may read (`confirmAs`): `done`, or `nothing` alike for none,
 * one they may not read, one not current, or one nothing contests.
 * Audited as `brain.memory.confirmed`.
 */
export const confirmFor = async (
  env: Env,
  caller: MemoryCaller,
  memory: StoredMemoryPlace | Readonly<Record<string, unknown>>
) =>
  await audited(
    env,
    caller,
    "brain.memory.confirmed",
    placeOf(memory),
    async () => await confirmAs(env, caller.person, memory),
    (outcome) => ({ result: outcome })
  );

/**
 * `caller`'s person says a memory is wrong, with what is right
 * (`correctAs`): saved as their own word, theirs alone, and confirmed; the
 * same again for a retry of it. Null alike for a memory they may not read
 * and for a relation. Audited as `brain.memory.corrected`, with the memory
 * saved: one success per change.
 */
export const correctFor = async (
  env: Env,
  caller: MemoryCaller,
  correction: Correction | Readonly<Record<string, unknown>>
) =>
  await audited(
    env,
    caller,
    "brain.memory.corrected",
    {
      ...placeOf(fieldOf(correction, "wrong")),
      change: auditedIdOf(fieldOf(correction, "change")),
    },
    async () => await correctAs(env, caller.person, correction),
    (saved): Detail =>
      saved === null
        ? { result: "nothing" }
        : { result: "done", saved: saved.memory, entity: saved.receipt.entity },
    { doneOnce: (saved) => saved?.receipt }
  );

/**
 * The audience of a share as the audit log may name it: `company`, a
 * `team`, or null for anything else; and the team's id only once
 * `publishAs` answered, which checked they are in it: never an id a
 * caller sent that names no team of theirs.
 */
const audienceOf = (share: unknown, checkedTeam: boolean): Detail => {
  const audience = fieldOf(share, "audience");
  if (audience === "company") {
    return { audience: "company" };
  }
  const team = stringOf(fieldOf(audience, "team"));
  if (team === null) {
    return { audience: null };
  }
  return checkedTeam ? { audience: "team", team } : { audience: "team" };
};

/**
 * `caller`'s person shares a fact or decision of their own store with a
 * team they are in or the company, as they were shown it (`publishAs`):
 * a new memory in their own word in the shared store; null alike for one
 * not theirs to share and one that no longer says what they were shown.
 * Audited as `brain.memory.published`: the memory shared, the audience
 * and the change, then the memory made, or `nothing`. Ids alone, never
 * what it says. A share repeated keeps one outcome: the event of its
 * change, at the time the copy was made (`doneOnce`).
 */
export const publishFor = async (
  env: Env,
  caller: MemoryCaller,
  share: Share | Readonly<Record<string, unknown>>
): Promise<Shared | null> =>
  await audited(
    env,
    caller,
    "brain.memory.published",
    {
      memory: auditedIdOf(fieldOf(fieldOf(share, "memory"), "memory")),
      change: auditedIdOf(fieldOf(share, "change")),
      ...audienceOf(share, false),
    },
    async () => await publishAs(env, caller.person, share),
    (shared): Detail =>
      shared === null
        ? { result: "nothing" }
        : {
            result: "done",
            published: shared.memory,
            entity: shared.entity,
            ...audienceOf(share, true),
          },
    { doneOnce: (shared) => shared?.once }
  );

/**
 * `caller`'s person takes back a memory they shared (`unpublishAs`):
 * `done`, again for one taken back before; `nothing` alike for none and
 * one not theirs. Audited as `brain.memory.unpublished`, one outcome per
 * take-back however often it is repeated: the event of its change, at
 * the time it was taken back (`doneOnce`).
 */
export const unpublishFor = async (
  env: Env,
  caller: MemoryCaller,
  memory: string
): Promise<BrainMemoryOutcome> => {
  const retired = await audited(
    env,
    caller,
    "brain.memory.unpublished",
    { memory: auditedIdOf(memory) },
    async () => await unpublishAs(env, caller.person, memory),
    (taken): Detail => ({ result: taken === null ? "nothing" : "done" }),
    {
      doneOnce: (taken) =>
        taken?.change === null || taken === null
          ? undefined
          : { change: taken.change, at: taken.retiredAt },
    }
  );
  return retired === null ? "nothing" : "done";
};
