import {
  changeReused,
  entityIdSchema,
  entityKinds,
  erasedSource,
  memoriesPerAddMax,
  memoryIdSchema,
  memoryTypes,
  quoteMaxLength,
  refusalPrefix,
  statementMaxLength,
  storeErased,
  valueMaxLength,
} from "@grasp-os/brain/contract";
import type {
  Brain,
  EntityId,
  EntityKind,
  EntityNamesCursor,
  Identifier,
  MemoriesCursor,
  Memory,
  MemoryChangeOutcome,
  MemoryId,
  PackMemory,
  PersonReader,
  Reader,
} from "@grasp-os/brain/contract";
import {
  memoryAboutSchema as codeMemoryAboutSchema,
  memoryText,
  valueRules,
} from "@grasp-os/runtime/brain";
import { brainMemoryErrors } from "@grasp-os/shared/brain-memories";
import { brainSourceErrors } from "@grasp-os/shared/brain-sources";
import { z } from "zod";

import { landed } from "../brain-audited.ts";
import { personReaderOf } from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import { saidOf } from "./recall-contract.ts";
import type { RecalledMemory } from "./recall-contract.ts";
import { changeSchema, versionRefOf } from "./source-keys.ts";
import { ownBrain } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked, whileNotRestoring } from "./validation.ts";

// Memories, for a person core verified (GRA-1743): what a person's own
// chat saves of what they said (agent-remember.ts, through
// brain-memories.ts), and their undo. Everything written here is the
// person's own word (writer and speaker both them), readable by them
// alone, and kept in their own store (`person:<id>`), never in the shared
// one: the plan's rule is that a memory an agent writes is readable only
// by those who can read everything its chat read, and a person's own chat
// read only what they may. An instruction is the Brain's to keep its
// writer's own (`owner` of that writer), which this is.
export const attributeNames = [...new Set(valueRules.map(({ name }) => name))];

/** Of those, the ones that hold many values side by side. */
const manyValueAttributes = [
  ...new Set(valueRules.flatMap(({ name, many }) => (many ? [name] : []))),
];

/**
 * What a memory a person says may name, as the Brain lists them, and the
 * Brain's own bounds on its texts: for the chat's tool to offer, so the
 * model chooses from these and no other number is invented.
 */
export const memoryChoices = {
  kinds: entityKinds,
  types: memoryTypes,
  attributes: attributeNames,
  manyValueAttributes,
  valueMaxLength,
  statementMaxLength,
  quoteMaxLength,
  replacesMax: memoriesPerAddMax,
} as const;

/**
 * What a memory is about: the person themselves (`own`, their own entity:
 * `ownEntityIdAs`), an entity by its id in the person's own store, or by
 * its kind and the names and exact identifiers given, linked to one the
 * store holds on an identifier alone.
 */
const memoryAboutSchema = codeMemoryAboutSchema.extend({
  own: z.literal(true).optional(),
  // A card of theirs apart from every other (brain `NewEntity.apart`):
  // memory-changes.ts `ownAboutShared`.
  apart: z.literal(true).optional(),
});

const rememberedSchema = z.strictObject({
  change: changeSchema,
  about: memoryAboutSchema,
  attribute: z.enum(attributeNames).optional(),
  value: memoryText(valueMaxLength).optional(),
  type: z.enum(memoryTypes),
  statement: memoryText(statementMaxLength),
  quote: memoryText(quoteMaxLength),
  // Their own earlier memories this one replaces (`ownWordAs`), as the
  // Brain takes them (contract.ts `NewMemory.replaces`).
  replaces: z.array(memoryIdSchema).min(1).max(memoriesPerAddMax).optional(),
});

/** A memory a person said, to save for them (`rememberAs`), as its schema takes it. */
export type Remembered = z.input<typeof rememberedSchema>;

/**
 * What `rememberAs` saved: the memory and the entity it is about, and the
 * memory's own fields as the store holds them (`kept`), read back from
 * it: what the person is shown, never what the caller asked for.
 */
export interface RememberedMemory {
  memory: MemoryId;
  entity: EntityId;
  /** The original placement and time, stable even when a recount moves the memory. */
  receipt: { entity: EntityId; change: string; at: Date };
  kept: Pick<Memory, "type" | "attribute" | "value" | "statement">;
}

/**
 * `error`, an erased store's or key's refusal (the Brain's own words), as
 * the code core gives it everywhere (`brain.source_erased`): final, never
 * tried again. Any other error as it is.
 */
export const erasedAs = (error: unknown): unknown =>
  error instanceof Error &&
  (error.message === erasedSource || error.message === storeErased)
    ? brainSourceErrors.create("brain.source_erased")
    : error;

/** Translate store refusals before deciding whether a reply was lost. */
export const landedMemory = async <T>(
  write: () => Promise<T>,
  reused: "brain.memory_reused" | "brain.share_reused" = "brain.memory_reused"
): Promise<T> =>
  await landed(async () => {
    try {
      return await whileNotRestoring(write);
    } catch (error) {
      if (error instanceof Error && error.message === changeReused) {
        throw brainMemoryErrors.create(reused);
      }
      const refusal = erasedAs(error);
      if (
        refusal instanceof Error &&
        refusal.message.startsWith(refusalPrefix)
      ) {
        throw brainSourceErrors.create("brain.request_invalid");
      }
      throw refusal;
    }
  });

/**
 * Memory `memory` about `entity` in `store`, as `reader` reads it, history
 * included (with `history: false`, only while current: believed and true
 * now): every page, read at the first page's moment, until it is found.
 * Undefined when none holds it.
 */
export const keptMemory = async (
  store: Brain,
  reader: Reader,
  entity: EntityId,
  memory: MemoryId,
  { history = true }: { history?: boolean } = {}
): Promise<Memory | undefined> => {
  let after: MemoriesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await store.readMemories({
      entity,
      reader,
      history,
      ...(after === undefined ? {} : { after }),
    });
    const found = page.memories.find(({ id }) => id === memory);
    if (found !== undefined) {
      return found;
    }
    after = page.more ? page.next : undefined;
  } while (after !== undefined);
  return undefined;
};

/**
 * Memory `memory` in `store` as `reader` reads it (`keptMemory`), with
 * the entity it is on: `entity`, the one an add answered (a retry
 * answers what its first try saved), or, once a recount of links parted
 * it from that one (brain links.ts), the one it is on now, by its
 * id (`readableMemories`), as the reader may read it. Undefined when
 * none holds it.
 */
export const placedMemory = async (
  store: Brain,
  reader: Reader,
  entity: EntityId,
  memory: MemoryId
): Promise<{ entity: EntityId; kept: Memory } | undefined> => {
  const kept = await keptMemory(store, reader, entity, memory);
  if (kept !== undefined) {
    return { entity, kept };
  }
  const [now] = await store.readableMemories({ memories: [memory], reader });
  const moved =
    now === undefined || now.about === entity
      ? undefined
      : await keptMemory(store, reader, now.about, memory);
  return now === undefined || moved === undefined
    ? undefined
    : { entity: now.about, kept: moved };
};

/**
 * Saves what the member `personId` said as their own memory, readable by
 * them alone, in their own store: about an entity of theirs (by id, as
 * they may see it), or one found by an exact identifier there, or a new
 * one. Their new word on the same entity and one-value attribute ends
 * their earlier memory, which stays as history. `change` names this one
 * save, minted by core (a chat's tool call): the same change again
 * answers what it saved. Refused once they are no longer a member, and by
 * the Brain for what its rules refuse (an attribute their entity's kind
 * doesn't have, say).
 */
export const rememberAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  remembered: Remembered
): Promise<RememberedMemory> => {
  const { change, about, quote, ...memory } = checked(
    rememberedSchema,
    remembered
  );
  const reader = await personReaderOf(env, personId);
  const { person } = reader;
  const added = await landedMemory(
    async () =>
      await ownBrain(env, person).addMemories({
        change,
        access: { kind: "owner", person },
        // An entity's id is taken only as they may see it.
        reader,
        entities: [{ key: "about", ...about }],
        memories: [
          {
            about: "about",
            ...memory,
            speaker: { kind: "internal", person },
            basis: { kind: "writer", writer: person, quote },
          },
        ],
      })
  );
  const [saved] = added.memories;
  const entity = added.entities.about;
  if (saved === undefined || entity === undefined) {
    throw new Error("The Brain kept no memory");
  }
  const placed = await placedMemory(
    ownBrain(env, person),
    reader,
    entity,
    saved
  );
  if (placed === undefined) {
    throw new Error("The Brain kept no memory");
  }
  const { type, attribute, value, statement } = placed.kept;
  return {
    memory: saved,
    entity: placed.entity,
    receipt: {
      entity,
      change: JSON.stringify(["own", person, change]),
      at: placed.kept.learnedAt,
    },
    kept: { type, attribute, value, statement },
  };
};

/**
 * The statements of the member `personId`'s own memories `ids` (distinct)
 * about `entity`, in their own store, in their own word (written by them,
 * never drawn from a source), current or history (a replay of a save
 * still finds what its first try ended), in the order asked: what a save
 * of theirs that replaces them is checked against (agent-remember.ts).
 * Null when any isn't one: alike for none, one in another store, one
 * drawn from a source and one an erasure hides. Every page of the
 * entity's memories read at one moment, until each is found. Refused once
 * they are no longer a member.
 */
export const ownWordAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  entity: string,
  ids: readonly string[]
): Promise<string[] | null> => {
  const reader = await personReaderOf(env, personId);
  const store = ownBrain(env, reader.person);
  const asked = new Set(ids);
  const found = new Map<string, string>();
  let after: MemoriesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await store.readMemories({
      entity: checked(entityIdSchema, entity),
      reader,
      history: true,
      ...(after === undefined ? {} : { after }),
    });
    for (const memory of page.memories) {
      // Their own word alone: written by them (one drawn from a source
      // has no writer).
      if (asked.has(memory.id) && memory.writer === reader.person) {
        found.set(memory.id, memory.statement);
      }
    }
    after = page.more ? page.next : undefined;
  } while (after !== undefined && found.size < asked.size);
  const statements = ids.flatMap((id) => found.get(id) ?? []);
  return statements.length === ids.length ? statements : null;
};

/**
 * The names and identifiers of `entity` that `reader` may see in `store`,
 * each page read; with `forgotten`, in their own store, also those only a
 * memory they forgot gave (what a correction recorded of what it
 * corrected stays so: memory-listing.ts `standingFor`).
 */
export const entityNamesOf = async (
  store: Brain,
  reader: Reader,
  entity: EntityId,
  { forgotten = false }: { forgotten?: boolean } = {}
): Promise<{ names: string[]; identifiers: Identifier[] }> => {
  const names: string[] = [];
  const identifiers: Identifier[] = [];
  let after: EntityNamesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page after the last
    const page = await store.readEntityNames({
      entity,
      reader,
      ...(after === undefined ? {} : { after }),
      ...(forgotten ? { forgotten } : {}),
    });
    for (const { type, value } of page.names) {
      if (type === "name") {
        names.push(value);
      } else {
        identifiers.push({ type, value });
      }
    }
    after = page.more ? page.next : undefined;
  } while (after !== undefined);
  return { names, identifiers };
};

/**
 * The exact identifier a person's own entity carries for the shared
 * entity it stands for (`correctAs`): one form, minted here alone, by
 * which their notes and corrections of that shared entity find the card
 * of theirs that stands for it (memory-changes.ts `ownAboutShared`).
 * Kept only in their own store, and never shown as one of the entity's
 * identifiers (`ownEntityAs` leaves it out).
 */
export const sharedEntityRefPrefix = "grasp:shared-entity:";

/** The identifier of the person's own entity for shared entity `id`. */
export const sharedEntityRefOf = (id: EntityId): Identifier => ({
  type: "ref",
  value: `${sharedEntityRefPrefix}${id}`,
});

/** Whether `identifier` is one `sharedEntityRefOf` made: an entity's id after its prefix, as `sharedMemoryOfRef` reads one. */
export const isSharedEntityRef = ({ type, value }: Identifier): boolean =>
  type === "ref" &&
  value.startsWith(sharedEntityRefPrefix) &&
  entityIdSchema.safeParse(value.slice(sharedEntityRefPrefix.length)).success;

/**
 * The exact identifier a correction gives the person's own entity for the
 * shared memory it corrects (`correctAs`), beside the shared entity's: the
 * memory's id, which never changes, while the entity it is about may (a
 * recount of links parts it onto another: brain links.ts), with the
 * shared entity it was about when corrected. So the own entity is named by
 * the shared one only while every memory its corrections corrected is
 * still about it (memory-listing.ts `standingFor`). Never an identity of
 * its own: a memory gives it only with that shared entity's
 * (`sharedEntityRefOf`), so it links to no entity that one doesn't, and a
 * correction of the same memory once it is about another shared entity
 * names another one. Kept only in their own store, and never shown.
 */
export const sharedMemoryRefPrefix = "grasp:shared-memory:";

/** The identifier a correction of shared memory `memory`, about shared entity `entity`, gives (above). */
export const sharedMemoryRefOf = (
  entity: EntityId,
  memory: MemoryId
): Identifier => ({
  type: "ref",
  value: `${sharedMemoryRefPrefix}${entity}:${memory}`,
});

/** The shared entity and memory `identifier` names, if `sharedMemoryRefOf` made it. */
export const sharedMemoryOfRef = ({
  type,
  value,
}: Identifier): { entity: EntityId; memory: MemoryId } | undefined => {
  if (type !== "ref" || !value.startsWith(sharedMemoryRefPrefix)) {
    return undefined;
  }
  const [entity, memory, ...rest] = value
    .slice(sharedMemoryRefPrefix.length)
    .split(":");
  const ids = {
    entity: entityIdSchema.safeParse(entity),
    memory: memoryIdSchema.safeParse(memory),
  };
  return ids.entity.success && ids.memory.success && rest.length === 0
    ? { entity: ids.entity.data, memory: ids.memory.data }
    : undefined;
};

/** Whether `identifier` is one core gives a person's own card for what it stands for (`sharedEntityRefOf`, `sharedMemoryRefOf`). */
export const isCoreRef = (identifier: Identifier): boolean =>
  isSharedEntityRef(identifier) || sharedMemoryOfRef(identifier) !== undefined;

/**
 * An entity of a person's own store, as they may read it: its kind, the
 * earliest name they may see (`name`), and every name and exact
 * identifier they may see.
 */
export interface OwnEntity {
  kind: EntityKind;
  name: string | null;
  names: string[];
  identifiers: Identifier[];
}

/**
 * The entity `entity` of the member `personId`'s own store, as they may
 * read it: what a memory about it is about, named as the store holds it,
 * every page of its names read at the first page's moment. Null alike
 * when there is none or they may not. Refused once they are no longer a
 * member.
 */
export const ownEntityAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  entity: string
): Promise<OwnEntity | null> => {
  const id = checked(entityIdSchema, entity);
  const reader = await personReaderOf(env, personId);
  const store = ownBrain(env, reader.person);
  const read = await store.readEntity({ entity: id, reader });
  if (read === null) {
    return null;
  }
  const { names, identifiers } = await entityNamesOf(store, reader, id);
  return {
    kind: read.kind,
    name: read.name,
    names,
    // What stands for a shared entity or memory is core's own link, not
    // one of it.
    identifiers: identifiers.filter((each) => !isCoreRef(each)),
  };
};

/**
 * The id of the member `personId`'s own entity: the person they are, in
 * their own store, made fresh by the first memory of their own word about
 * themselves ("me": `rememberAs` with `own`) and never found by a name or
 * an identifier. Null until then. Refused once they are no longer a
 * member.
 */
export const ownEntityIdAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string
): Promise<EntityId | null> => {
  const reader = await personReaderOf(env, personId);
  return await ownBrain(env, reader.person).ownEntity({ reader });
};

/**
 * The verified reader's profile (the Brain's `readProfile`, GRA-1745):
 * the current memories about their own entity in their own word, from
 * their own store, as their recall hands memories over (each with its
 * store, source and whose word), newest first, as many as fit
 * `budget.tokens`, stopping at the first that doesn't. Built now from what they
 * may read, never kept. Each is `found` along their own entity
 * (`entities`). Refused once they are no longer a member.
 */
export const profileFor = async (
  env: BrainEnv,
  reader: PersonReader,
  budget: { tokens: number }
): Promise<RecalledMemory[]> => {
  const { memories } = await ownBrain(env, reader.person).readProfile({
    reader,
    budget,
  });
  return memories.map((memory) => {
    const { id, value: _value, endedAt: _endedAt, ...held } = memory;
    const packed: PackMemory = {
      ...held,
      memory: id,
      context: null,
      confirmed: memory.confirmed !== null,
      found: "entities",
    };
    return {
      ...packed,
      store: "own",
      source: versionRefOf(memory.source),
      said: saidOf(packed, reader.person),
    };
  });
};

/**
 * Undoes the save of one of the member `personId`'s own memories
 * (`rememberAs`), current, ended by a newer one of theirs, or retired
 * before: it never becomes current again, and stays as history; what the
 * save replaced is current again, whatever happened since (the Brain's
 * `RetireRequest.undo`). Only a save's own Undo calls it: the
 * notice's in Grasp and on a chat app, and the retirement of a save whose
 * notice nobody saw (unseen-memories.ts). `done` again for one they
 * retired before, so a retry never reads as not found. `nothing` alike
 * when there is no such memory (an erased one included), when it isn't
 * theirs, and when it has expired. Refused once they are no longer a
 * member.
 */
export const forgetAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memory: string
): Promise<MemoryChangeOutcome> => {
  const id = checked(memoryIdSchema, memory);
  const reader = await personReaderOf(env, personId);
  const retired = await landedMemory(
    async () =>
      await ownBrain(env, reader.person).retireMemory({
        memory: id,
        reader,
        writer: reader.person,
        // Their own store holds only their own word, so one forget of a
        // memory is theirs: a retry is the same change.
        change: `forget:${id}`,
        undo: true,
      })
  );
  return retired === null ? "nothing" : "done";
};
