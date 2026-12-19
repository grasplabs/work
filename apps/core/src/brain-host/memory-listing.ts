import {
  contestedCursorSchema,
  entitiesCursorSchema,
  entityIdSchema,
  memoriesCursorSchema,
  valueMaxLength,
  versionChangeCursorSchema,
} from "@grasp-os/brain-next/contract";
import type {
  Brain,
  ContestedCursor,
  EntitiesCursor,
  Entity,
  EntityId,
  EntityKind,
  Identifier,
  MemoriesCursor,
  Memory,
  PersonReader,
  ReadableMemory,
  Reader,
  VersionChangeCursor,
  VersionChangePart,
  entityAttributes,
} from "@grasp-os/brain-next/contract";
import { memoryText } from "@grasp-os/runtime/brain";
import { brainShelfSearchMinLength } from "@grasp-os/shared/brain-memories";
import type {
  BrainEntityKind,
  BrainMemoryAttribute,
} from "@grasp-os/shared/brain-memories";
import { z } from "zod";

import { checkedInParts } from "./access.ts";
import {
  entityNamesOf,
  isSharedEntityRef,
  sharedEntityRefPrefix,
  sharedMemoryOfRef,
} from "./memories.ts";
import { personReaderOf } from "./readers.ts";
import type { ReaderEnv } from "./readers.ts";
import { memoryStoreSchema } from "./recall-contract.ts";
import { sourceKeyOf, sourceRefOf, versionRefSchema } from "./source-keys.ts";
import type { SourceRef } from "./source-keys.ts";
import { brain, ownBrain, ownOr } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

// The Brain's Memories page (GRA-1746), for a person core verified: the
// entities they may see, what the Brain remembers about one, history
// included, the facts sources disagree on, and their confirmation or
// correction. Each reads as them, from what they may read alone, in the
// store each entity and memory is in: their own (theirs alone) or the
// shared one, whose ids are their own, so each is named with its store.
// A listing reads their own store first, then the shared one, a page of
// one store's at a time, with that store's own place to go on from: what
// they may not read takes no place in a page nor says more follow.

/** Which store: the person's own (theirs alone), or the shared one. */
export type MemoryStoreName = "own" | "shared";

// The page's own lists of kinds and attributes (shared's
// brain-memories.ts, which can't reach the Brain's contract) are the
// Brain's, both ways: a kind or an attribute added to one fails here.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;

type AnyAttribute = {
  [K in EntityKind]: keyof (typeof entityAttributes)[K];
}[EntityKind];

const _listsAgree: [
  Same<EntityKind, BrainEntityKind>,
  Same<AnyAttribute, BrainMemoryAttribute>,
] = [true, true];

/** `store` as `reader` reaches it. */
export const storeNamed = (
  env: BrainEnv,
  reader: PersonReader,
  store: MemoryStoreName
): Brain => (store === "own" ? ownBrain(env, reader.person) : brain(env));

/** Where a listing goes on: in `store`, after `after` (from its start when absent). */
export interface StorePlace<C> {
  store: MemoryStoreName;
  after?: C;
}

/** A page of a listing across both stores, and where it goes on: null at the last. */
export interface AcrossStores<T, C> {
  items: T[];
  next: StorePlace<C> | null;
}

/** A page of one store's listing, as each of the Brain's listings pages. */
interface StorePage<T, C> {
  items: T[];
  more: boolean;
  next?: C;
}

/**
 * A page of a listing across the person's own store and the shared one,
 * from `from` (their own store's start when absent): a page of the store
 * it is in, and once their own store has no more, the shared one's first
 * page with it. Their own store's part is left out while it fails
 * (`ownOr`), never the shared one's.
 */
const acrossStores = async <T, C>(
  from: StorePlace<C> | undefined,
  read: (store: MemoryStoreName, after?: C) => Promise<StorePage<T, C>>
): Promise<AcrossStores<T, C>> => {
  const place: StorePlace<C> = from ?? { store: "own" };
  const page =
    place.store === "own"
      ? await ownOr(async () => await read("own", place.after), {
          items: [],
          more: false,
        })
      : await read("shared", place.after);
  const { items } = page;
  if (page.more && page.next !== undefined) {
    return { items, next: { store: place.store, after: page.next } };
  }
  if (place.store === "shared") {
    return { items, next: null };
  }
  const shared = await read("shared");
  return {
    items: [...items, ...shared.items],
    next:
      shared.more && shared.next !== undefined
        ? { store: "shared", after: shared.next }
        : null,
  };
};

/** An entity in one of the stores, as a listing names it. */
export interface StoredEntity {
  store: MemoryStoreName;
  id: EntityId;
  kind: EntityKind;
  name: string | null;
  /**
   * The person's own entity stands for a shared one (a correction made
   * it) that they may no longer read: shown with no name at all, as for
   * one there isn't.
   */
  unreadable: boolean;
  /**
   * The person's own entity stands for a shared one, whose name it is
   * shown by (`liveNamed`): a name others said, so what is about it is
   * never shared (`publishAs`).
   */
  borrowed: boolean;
  /**
   * The shared entity a borrowed one stands for, while they may read it:
   * what a forgotten memory of theirs about it is saved again about
   * (`addAs`), as no name of it is theirs to keep.
   */
  standsFor?: EntityId;
}

/**
 * Whether the person's own entity whose identifiers are `identifiers`,
 * standing for the shared entity `shared`, is that entity's still, as
 * `reader` may see it: every shared memory a correction of it corrected
 * (memories.ts `sharedMemoryRefOf`), forgotten since or not, corrected
 * while it was about that entity, one they may read, about it now,
 * whether its writer retired it since or not, unless it was the
 * entity's by its add's own word: retired, that one stays where it is
 * whomever the entity is now (brain-next `readableMemories`), so the
 * memory that made Anna's card with Jan's address, retired, names her
 * correction of it by Jan's never.
 * Once a recount of links parted one from it (brain-next links.ts), or
 * they may no longer read one, its own memories may be of two entities,
 * which nothing of them tells apart: it is named by neither, nor linked
 * to either (`liveNamed`, recall.ts), its memories still theirs. One read
 * of the shared store per `readableCheckMax` corrected memories; none for
 * one no correction made. While it stands, those shared memories, as the
 * shared store answers them (`ReadableMemory`): what a chat that linked
 * it pins, to check again as here (recall.ts `linkPins`); undefined once
 * it stands no more.
 */
export const standingMemoriesOf = async (
  env: BrainEnv,
  reader: Reader,
  shared: EntityId,
  identifiers: readonly Identifier[]
): Promise<ReadableMemory[] | undefined> => {
  const refs = identifiers.flatMap((each) => sharedMemoryOfRef(each) ?? []);
  if (refs.some(({ entity }) => entity !== shared)) {
    return undefined;
  }
  const corrected = [...new Set(refs.map(({ memory }) => memory))];
  if (corrected.length === 0) {
    return [];
  }
  const kept = await checkedInParts(
    corrected,
    async (part) =>
      await brain(env).readableMemories({
        memories: part,
        reader,
        about: shared,
      })
  );
  return kept.length === corrected.length ? kept : undefined;
};

/** Whether the card is that shared entity's still (`standingMemoriesOf`). */
export const standingFor = async (
  env: BrainEnv,
  reader: Reader,
  shared: EntityId,
  identifiers: readonly Identifier[]
): Promise<boolean> =>
  (await standingMemoriesOf(env, reader, shared, identifiers)) !== undefined;

/**
 * `entity` as the page names it, as `reader` may see it now. One of the
 * person's own that a correction made stands for a shared entity
 * (`sharedEntityRefOf`) and holds no name of its own: its name is that
 * shared entity's earliest name the reader may see, read live from the
 * shared store, as the page reads a shared entity, never kept; when they
 * may no longer read it, or it is gone, or a memory a correction of it
 * corrected is no longer about it (`standingFor`), alike, `unreadable`.
 * Any other
 * entity as the store gives it. Per entity: the store has no read of
 * several entities at once, so a page of own entities takes at most a
 * page of these, each two reads (its identifiers, the shared entity).
 */
const liveNamed = async (
  env: BrainEnv,
  reader: PersonReader,
  store: MemoryStoreName,
  entity: Entity
): Promise<StoredEntity> => {
  const plain = { store, ...entity, unreadable: false, borrowed: false };
  if (store !== "own" || entity.name !== null) {
    return plain;
  }
  // What its forgotten memories gave too: a correction it holds no more
  // still corrected what it did, of the card it was on.
  const { identifiers } = await entityNamesOf(
    ownBrain(env, reader.person),
    reader,
    entity.id,
    { forgotten: true }
  );
  const standsFor = identifiers.find(isSharedEntityRef);
  if (standsFor === undefined) {
    return plain;
  }
  const id = standsFor.value.slice(sharedEntityRefPrefix.length);
  const [shared, standing] = await Promise.all([
    brain(env).readEntity({ entity: id, reader }),
    standingFor(env, reader, id, identifiers),
  ]);
  return shared === null || !standing
    ? { ...plain, unreadable: true, borrowed: true }
    : { ...plain, name: shared.name, borrowed: true, standsFor: shared.id };
};

/**
 * Most entities a page of the shelf holds (`shelfAs`): each is read whole
 * for its card, so a page is a screen's worth, never a store's.
 */
const shelfPageSize = 24;

/** Most statements a card of the shelf shows of its entity. */
const shelfPreviewMemories = 3;

/**
 * An entity on the person's shelf (`shelfAs`), as `StoredEntity` names it,
 * with its card: whether it is the person themselves (`ownEntityIdAs`),
 * how many memories about it are current for them, the first few of those
 * statements, in the store's order, and whether sources disagree on a
 * fact of it that nobody settled yet as they may see it (`contested`: a
 * confirmation settles it, its sides staying current). Read as they may
 * read it, alone.
 */
export interface ShelfEntity extends StoredEntity {
  you: boolean;
  count: number;
  /** Whether it holds more current memories than `count`, which the card read no further. */
  more: boolean;
  preview: string[];
  contested: boolean;
}

/**
 * `entity`'s card, as `reader` may read it in `store`: the first page of
 * its current memories they may read, so nothing hidden from them is
 * counted, shown or makes it contested, and a card costs the shared Brain
 * one read however much it holds (`more` past it). A store gives a fact's
 * sides together, its confirmed one first, so a fact on that page is
 * judged whole; one only later pages hold isn't seen.
 */
const shelvedOf = async (
  store: Brain,
  reader: PersonReader,
  entity: StoredEntity,
  you: boolean
): Promise<ShelfEntity> => {
  let count = 0;
  // The one-value attributes sources disagree on, and those a person
  // settled: a confirmation stands beside the sides, which stay current.
  const disputed = new Set<string>();
  const settled = new Set<string>();
  const preview: string[] = [];
  const page = await store.readMemories({ entity: entity.id, reader });
  for (const memory of page.memories) {
    count += 1;
    if (memory.contested && memory.attribute !== null) {
      disputed.add(memory.attribute);
      if (memory.confirmed !== null) {
        settled.add(memory.attribute);
      }
    }
    if (preview.length < shelfPreviewMemories) {
      preview.push(memory.statement);
    }
  }
  const contested = [...disputed].some((attribute) => !settled.has(attribute));
  return { ...entity, you, count, more: page.more, preview, contested };
};

const shelfWantedSchema = z.strictObject({
  // A word of one letter would match nearly everything the Brain holds.
  search: memoryText(valueMaxLength)
    .refine((search) => search.trim().length >= brainShelfSearchMinLength)
    .optional(),
  from: z
    .strictObject({
      store: memoryStoreSchema,
      after: entitiesCursorSchema.optional(),
    })
    .optional(),
});

/**
 * A page of the member `personId`'s shelf: the entities they may see, of
 * every kind, matching `search` when given (the Brain's `findEntities`:
 * their names, and what memories they may read say), their own store's
 * first, then the shared one's, each in the order the store finds them,
 * from `from`, each with its card (`ShelfEntity`). Unsearched, the person
 * themselves leads the first page, once they said anything about
 * themselves, and no later one. Refused once they are no longer a member.
 */
export const shelfAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { search?: string; from?: StorePlace<EntitiesCursor> }
    | Readonly<Record<string, unknown>>
): Promise<AcrossStores<ShelfEntity, EntitiesCursor>> => {
  const { search, from } = checked(shelfWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const own = ownBrain(env, reader.person);
  const yours = await ownOr(async () => await own.ownEntity({ reader }), null);
  const isYou = (store: MemoryStoreName, id: EntityId): boolean =>
    store === "own" && id === yours;
  // Unsearched, the person themselves stands first, alone of the listing.
  const pinned = search === undefined && yours !== null;
  const page = await acrossStores(from, async (name, after) => {
    const store = storeNamed(env, reader, name);
    const found = await store.findEntities({
      reader,
      limit: shelfPageSize,
      ...(search === undefined ? {} : { search }),
      ...(after === undefined ? {} : { after }),
    });
    const listed = found.entities.filter(
      ({ id }) => !(pinned && isYou(name, id))
    );
    return {
      items: await Promise.all(
        listed.map(
          async (each) =>
            await shelvedOf(
              store,
              reader,
              await liveNamed(env, reader, name, each),
              isYou(name, each.id)
            )
        )
      ),
      more: found.more,
      next: found.next,
    };
  });
  if (!pinned || from !== undefined || yours === null) {
    return page;
  }
  const you = await ownOr(
    async () => await own.readEntity({ entity: yours, reader }),
    null
  );
  if (you === null) {
    return page;
  }
  const shelved = await ownOr(
    async () =>
      await shelvedOf(
        own,
        reader,
        { store: "own", ...you, unreadable: false, borrowed: false },
        true
      ),
    null
  );
  return shelved === null
    ? page
    : { items: [shelved, ...page.items], next: page.next };
};

export const entityRefSchema = z.strictObject({
  store: memoryStoreSchema,
  id: entityIdSchema,
});

/**
 * A memory as the page shows it: the store's own, with the source it was
 * drawn from as its producer named it, and the entity it relates to with
 * its earliest name the reader may see.
 */
export interface StoredMemory extends Omit<Memory, "source" | "object"> {
  store: MemoryStoreName;
  source: { source: SourceRef; version: number } | null;
  object: { id: EntityId; name: string | null } | null;
}

/** `memories` of `store`, as the page shows them to `reader` (above). */
export const storedMemories = async (
  store: Brain,
  name: MemoryStoreName,
  reader: Reader,
  memories: readonly Memory[]
): Promise<StoredMemory[]> => {
  const objects = [
    ...new Set(
      memories.flatMap(({ object }) => (object === null ? [] : [object]))
    ),
  ];
  const names = new Map(
    await Promise.all(
      objects.map(async (id) => {
        const read = await store.readEntity({ entity: id, reader });
        return [id, read?.name ?? null] as const;
      })
    )
  );
  return memories.map(({ source, object, ...memory }) => ({
    ...memory,
    store: name,
    source:
      source === null
        ? null
        : { source: sourceRefOf(source.source), version: source.version },
    object:
      object === null ? null : { id: object, name: names.get(object) ?? null },
  }));
};

const memoriesWantedSchema = z.strictObject({
  entity: entityRefSchema,
  after: memoriesCursorSchema.optional(),
});

/** A page of an entity's memories, and where it goes on: null at the last. */
export interface StoredMemoryPage {
  /**
   * The entity as the reader may see it now (`liveNamed`), what the page
   * names it by: null alike when there is none and when they may no
   * longer see it.
   */
  entity: StoredEntity | null;
  memories: StoredMemory[];
  next: MemoriesCursor | null;
}

/**
 * A page of what the Brain remembers about `entity` that the member
 * `personId` may read, history included, in the store's order, after
 * `after`: none, alike, for an entity there isn't or they may not see.
 * Refused once they are no longer a member.
 */
export const memoriesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { entity: { store: MemoryStoreName; id: string }; after?: MemoriesCursor }
    | Readonly<Record<string, unknown>>
): Promise<StoredMemoryPage> => {
  const { entity, after } = checked(memoriesWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const store = storeNamed(env, reader, entity.store);
  const [page, read] = await Promise.all([
    store.readMemories({
      entity: entity.id,
      reader,
      history: true,
      ...(after === undefined ? {} : { after }),
    }),
    store.readEntity({ entity: entity.id, reader }),
  ]);
  return {
    entity:
      read === null ? null : await liveNamed(env, reader, entity.store, read),
    memories: await storedMemories(store, entity.store, reader, page.memories),
    next: page.more && page.next !== undefined ? page.next : null,
  };
};

/** A fact sources disagree on, as the page shows it. */
export interface StoredContestedFact {
  about: StoredEntity;
  attribute: string;
  sides: StoredMemory[];
  more: boolean;
}

const contestedWantedSchema = z.strictObject({
  from: z
    .strictObject({
      store: memoryStoreSchema,
      after: contestedCursorSchema.optional(),
    })
    .optional(),
});

/**
 * A page of the facts sources disagree on that the member `personId` may
 * read, their own store's first, then the shared one's, from `from`: each
 * with the entity it is about and its first sides, as the store gives
 * them. Refused once they are no longer a member.
 */
export const contestedAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { from?: StorePlace<ContestedCursor> }
    | Readonly<Record<string, unknown>> = {}
): Promise<AcrossStores<StoredContestedFact, ContestedCursor>> => {
  const { from } = checked(contestedWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  return await acrossStores(from, async (name, after) => {
    const store = storeNamed(env, reader, name);
    const page = await store.listContested({
      reader,
      ...(after === undefined ? {} : { after }),
    });
    const facts = await Promise.all(
      page.facts.map(async ({ about, attribute, memories, more }) => {
        const entity = await store.readEntity({ entity: about, reader });
        // Read after the listing: who may read a source can change in
        // between, and a fact they may no longer read is left out, as the
        // store leaves out what that change hides (contract v11).
        return entity === null
          ? []
          : [
              {
                about: await liveNamed(env, reader, name, entity),
                attribute,
                sides: await storedMemories(store, name, reader, memories),
                more,
              },
            ];
      })
    );
    return { items: facts.flat(), more: page.more, next: page.next };
  });
};

/** A memory of a version's change, as the page shows it (`versionChangeAs`). */
export interface ChangedStoredMemory {
  part: VersionChangePart;
  memory: StoredMemory;
  rivals: StoredMemory[];
  moreRivals: boolean;
}

/** An entity a page of a version's change names, as the page shows it. */
export interface ChangedStoredEntity extends StoredEntity {
  /** The version made it seen: their first memory of it rests on it. */
  firstSeen: boolean;
}

/** A page of what a version of a source changed, and where it goes on: null at the last. */
export interface StoredVersionChange {
  memories: ChangedStoredMemory[];
  entities: ChangedStoredEntity[];
  next: VersionChangeCursor | null;
}

const versionChangeWantedSchema = versionRefSchema.extend({
  after: versionChangeCursorSchema.optional(),
});

/**
 * A page of what version `version` of `source` changed that the member
 * `personId` may read (the Brain's `readVersionChange`): what it added,
 * what it ended, the rivals of what it added that stands contested, and
 * the entities those name, after `after`. Null alike for a version there
 * isn't and one they may not read. Of the store the source is kept in:
 * the shared one, else their own, as `readSourceVersionAs` reads it.
 * Refused once they are no longer a member.
 */
export const versionChangeAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  wanted:
    | { source: SourceRef; version: number; after?: VersionChangeCursor }
    | Readonly<Record<string, unknown>>
): Promise<StoredVersionChange | null> => {
  const { source, version, after } = checked(versionChangeWantedSchema, wanted);
  // The person on their own Brain page: both stores (`"person"` reach).
  const reader = await personReaderOf(env, personId);
  const request = {
    source: sourceKeyOf(source),
    version,
    reader,
    ...(after === undefined ? {} : { after }),
  };
  const shared = await brain(env).readVersionChange(request);
  const name: MemoryStoreName = shared === null ? "own" : "shared";
  const store = storeNamed(env, reader, name);
  const page = shared ?? (await store.readVersionChange(request));
  if (page === null) {
    return null;
  }
  const shown = async (memories: readonly Memory[]) =>
    await storedMemories(store, name, reader, memories);
  return {
    memories: await Promise.all(
      page.memories.map(async ({ part, memory, rivals, moreRivals }) => {
        const [[stored], storedRivals] = await Promise.all([
          shown([memory]),
          shown(rivals),
        ]);
        if (stored === undefined) {
          throw new Error("A memory of a change shown as none");
        }
        return { part, memory: stored, rivals: storedRivals, moreRivals };
      })
    ),
    entities: await Promise.all(
      page.entities.map(async ({ firstSeen, ...entity }) => ({
        ...(await liveNamed(env, reader, name, entity)),
        firstSeen,
      }))
    ),
    next: page.more && page.next !== undefined ? page.next : null,
  };
};
