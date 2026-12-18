import {
  changeReused,
  entityKinds,
  memoryTypes,
  valueMaxLength,
} from "@grasp-os/brain-next/contract";
import type {
  Entity,
  EntityId,
  MemoryChangeOutcome,
  statementMaxLength,
} from "@grasp-os/brain-next/contract";
import { memoryText } from "@grasp-os/runtime/brain";
import {
  brainMemoryErrors,
  brainMemoryStatementMaxLength,
} from "@grasp-os/shared/brain-memories";
import { z } from "zod";

import {
  attributeNames,
  erasedAs,
  keptMemory,
  ownAboutShared,
  rememberFirstOf,
  sharedMemoryRefOf,
} from "./memories.ts";
import type { Remembered, RememberedMemory } from "./memories.ts";
import { entityRefSchema, storeNamed } from "./memory-listing.ts";
import { personReaderOf } from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import { memoryPlaceSchema, memoryRefSchema } from "./recall-contract.ts";
import type { StoredMemoryPlace } from "./recall-contract.ts";
import { ownBrain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

/**
 * The member `personId` settles a fact sources disagree on: confirms
 * memory `memory`, current and one they may read, over the current
 * memories they may read that say otherwise, as their own word (the
 * Brain's `confirmMemory`): `nothing` alike for one there isn't, they may
 * not read, that isn't current, or that nothing they may read contests (a
 * saved memory is taken as correct). Refused once they are no longer a
 * member.
 */
export const confirmAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memory: StoredMemoryPlace | Readonly<Record<string, unknown>>
): Promise<MemoryChangeOutcome> => {
  const { store, memory: id } = checked(memoryPlaceSchema, memory);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  try {
    return await storeNamed(env, reader, store).confirmMemory({
      memory: id,
      reader,
    });
  } catch (error) {
    throw erasedAs(error);
  }
};

const correctionSchema = z.strictObject({
  wrong: memoryRefSchema,
  right: memoryText(valueMaxLength),
  // Minted once by the page when the person starts the correction.
  change: z.uuid(),
});

/** A correction, as `correctAs` takes it. */
export type Correction = z.input<typeof correctionSchema>;

/**
 * The member `personId` says memory `wrong` is wrong, and what is right
 * (`right`): saved as their own word, readable by them alone, in their own
 * store (`rememberAs`), and confirmed there over what they may read that
 * says otherwise. About the same entity: in their own store by its id;
 * from the shared one, the entity of theirs that stands for it, by its id
 * (`ownAboutShared`), made at the first correction with no name of its
 * own (`liveNamed` names it), the memory it corrects named by its id too,
 * with the shared entity it is about (`sharedMemoryRefOf`): while every
 * memory so corrected is still about that shared entity, the person's own
 * one is named by it (memory-listing.ts `standingFor`). Under the same
 * attribute when it holds a value, so a newer correction of a one-value
 * attribute ends the one before. A wrong memory that is their own word is
 * one the correction replaces (`NewMemory.replaces`): ended, kept as
 * history, whatever its attribute (on a many-value one the correction
 * would otherwise stand beside it), and current again once the
 * correction's own save is undone, never what it replaced in turn.
 *
 * The shared store is left as it is: a correction others may read would
 * widen what the person read, theirs to publish, not this. What is saved
 * is built from what never changes for one correction (the entity's id
 * and kind, the memory's attribute and type, the text), so the same
 * `change` again answers what it saved while the wrong memory is one they
 * may still read, whatever else has happened to it since (ended by it, or
 * retired), and confirms again, a repeat that records nothing new. Once they may no longer read it (its source narrowed or
 * erased), a retry answers null, as for any memory they may not read: a
 * correction an earlier try saved stays in their own store, where the
 * page shows it. The same `change`
 * with other text is refused (`brain.correction_reused`). Null alike when
 * the memory isn't one they may read and when it is a relation. Refused
 * once they are no longer a member.
 */
export const correctAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  correction: Correction | Readonly<Record<string, unknown>>
): Promise<RememberedMemory | null> => {
  const { wrong, right, change } = checked(correctionSchema, correction);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const store = storeNamed(env, reader, wrong.store);
  const [read, entity] = await Promise.all([
    keptMemory(store, reader, wrong.entity, wrong.memory),
    store.readEntity({ entity: wrong.entity, reader }),
  ]);
  // A relation names another entity, which the person's own word can't:
  // it is not one a correction takes, alike for one there isn't.
  if (read === undefined || entity === null || read.object !== null) {
    return null;
  }
  // No name of the shared entity is copied: a copy would outlive a
  // narrowing or an erasure of the source that gave it. The page names
  // it live (`liveNamed`), while the memory it corrects, by its id, is
  // still about that entity: a recount of links may part it from it.
  const abouts =
    wrong.store === "own"
      ? [{ id: entity.id, kind: entity.kind }]
      : await ownAboutShared(ownBrain(env, reader.person), reader, entity, [
          sharedMemoryRefOf(entity.id, read.id),
        ]);
  const attribute = read.attribute ?? undefined;
  // Their own word it replaces (`NewMemory.replaces`): ended, kept as
  // history, and current again once the correction's save is undone.
  const theirs = wrong.store === "own" && read.writer === reader.person;
  let saved: RememberedMemory;
  try {
    saved = await rememberFirstOf(
      env,
      personId,
      {
        change: `correct:${change}`,
        ...(attribute === undefined ? {} : { attribute, value: right }),
        type: read.type,
        statement: right,
        quote: right,
        ...(theirs ? { replaces: [read.id] } : {}),
      },
      abouts
    );
  } catch (error) {
    if (error instanceof Error && error.message === changeReused) {
      throw brainMemoryErrors.create("brain.correction_reused");
    }
    throw error;
  }
  try {
    // A correction takes a side against what it corrects: confirmed as
    // it is saved, whatever contests it in their own store.
    await ownBrain(env, reader.person).confirmMemory({
      memory: saved.memory,
      reader,
      correction: true,
    });
  } catch (error) {
    throw erasedAs(error);
  }
  return saved;
};

/** Whether the store refused an add as a change it holds with other content. */
const reused = (error: unknown): boolean =>
  error instanceof Error && error.message === changeReused;

// The page's bound on a memory a person adds (its field's `maxLength`) is
// the Brain's on a statement: a type error the day the two part.
const addedStatementMax: typeof statementMaxLength =
  brainMemoryStatementMaxLength;

/**
 * Control characters and the marks that turn text's direction: a name the
 * page showed carries none (`addingSchema`), so none can make one of the
 * person's own read as another.
 */
const unshownCharacters =
  /[\p{Cc}\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/u;

const addingSchema = z.strictObject({
  about: entityRefSchema,
  shown: z
    .strictObject({
      kind: z.enum(entityKinds),
      name: memoryText(valueMaxLength).refine(
        (name) => !unshownCharacters.test(name),
        "a name the page showed holds no control or direction marks"
      ),
    })
    .optional(),
  type: z.enum(memoryTypes).default("fact"),
  attribute: z.enum(attributeNames).optional(),
  value: memoryText(valueMaxLength).optional(),
  statement: memoryText(addedStatementMax),
  // Minted once by the page when the person starts writing it.
  change: z.uuid(),
});

/** A memory the person adds on their Memories page, as `addAs` takes it. */
export type Adding = z.input<typeof addingSchema>;

/**
 * The member `personId` adds a memory on their Memories page, in their
 * own word (`statement`, its own quote), readable by them alone, in their
 * own store (`rememberAs`): about `about` as they may see it now, in their
 * own store by its id, or from the shared one, the entity of theirs that
 * stands for it, found by its exact identifier alone (`sharedEntityRefOf`,
 * as `correctAs` finds it), so no name of the shared entity is copied and
 * nothing of it outlives their access. Of `type` (a fact unless given),
 * under `attribute` with `value` when given (the Brain's rules refuse one
 * the entity's kind lacks): what a forgotten memory of theirs said, saved
 * again by the page's Undo. The person's own entity takes it whatever is
 * left of it (a forget of its last memory hides it from every read), and
 * one of theirs by its id also once they forgot every memory of it
 * (brain-next contract.ts `EntityRequest.forgotten`): so Undo saves it
 * again on the entity it was on, by its id, with the name the page showed
 * it by (`shown`), never by what a forgotten memory gave, which links
 * nothing and names nothing (brain-next entities.ts `holdsSql`).
 * About a shared entity, the one of theirs that stands for it, by its id
 * (`ownAboutShared`). The same `change` again answers what it saved; with
 * other content it is refused (`brain.memory_reused`). Null when the
 * entity isn't one they may see, alike for one there isn't, unless the
 * page says how it showed one of their own (`shown`, its kind and name,
 * for an Undo of one an erasure took since): then about that name, which
 * links as any add by its name does (linking.ts `linkedByName`), or makes
 * one of theirs by that name. One of theirs that stands for a shared
 * entity is saved again about that shared one (`standsFor`), by its
 * exact identifier, never a name. Refused once they are no longer a
 * member.
 */
export const addAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  adding: Adding | Readonly<Record<string, unknown>>
): Promise<RememberedMemory | null> => {
  const { about, change, shown, ...memory } = checked(addingSchema, adding);
  const reader = await personReaderOf(env, personId);
  const own = ownBrain(env, reader.person);
  let entity: Entity | null;
  let yours: EntityId | null;
  let hidden: Entity | null = null;
  try {
    [entity, yours] = await Promise.all([
      storeNamed(env, reader, about.store).readEntity({
        entity: about.id,
        reader,
      }),
      about.store === "own" ? own.ownEntity({ reader }) : null,
    ]);
    // In their own store, also one whose every memory they forgot: an
    // Undo saves it again there by its id.
    if (entity === null && about.store === "own") {
      hidden = await own.readEntity({
        entity: about.id,
        reader,
        forgotten: true,
      });
    }
  } catch (error) {
    throw erasedAs(error);
  }
  // With the name the page showed it by, which a forgotten memory gave
  // and names nothing now; a retry asks so too once the first revived it.
  const named = (them: Entity) => ({
    id: them.id,
    kind: them.kind,
    names: shown === undefined ? [] : [shown.name],
  });
  let abouts: Remembered["about"][] = [];
  if (yours !== null && yours === about.id) {
    // The person themselves, also once every memory about them was
    // forgotten, which no read sees: their own entity is never lost.
    abouts = [{ kind: "person", own: true }];
  } else if (hidden !== null) {
    abouts = [named(hidden)];
  } else if (entity !== null && about.store === "own") {
    abouts = [
      { id: entity.id, kind: entity.kind },
      ...(shown === undefined ? [] : [named(entity)]),
    ];
  } else if (entity !== null) {
    abouts = await ownAboutShared(own, reader, entity);
  } else if (about.store === "own" && shown !== undefined) {
    // Theirs, gone since (an erasure took what was left of it): named
    // again as they saw it, in their own store alone.
    abouts = [{ kind: shown.kind, names: [shown.name] }];
  }
  if (abouts.length === 0) {
    return null;
  }
  try {
    return await rememberFirstOf(
      env,
      personId,
      { change: `add:${change}`, ...memory, quote: memory.statement },
      abouts
    );
  } catch (error) {
    throw reused(error)
      ? brainMemoryErrors.create("brain.memory_reused")
      : error;
  }
};
