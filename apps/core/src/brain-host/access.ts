import {
  entityIdSchema,
  memoryIdSchema,
  readableCheckMax,
  speakerSchema,
} from "@grasp-os/brain-next/contract";
import type {
  Brain,
  EntityId,
  ErasedMemory,
  ReadableMemory,
  Reader,
  Speaker,
} from "@grasp-os/brain-next/contract";
import { errorName, log } from "@grasp-os/shared/log";
import { z } from "zod";

import { withheldRunsOf } from "../brain-run-access.ts";
import { connectionOwnersOf } from "../connection-owners.ts";
import { refusedOr } from "../refused.ts";
import { connectionOfSource } from "../source-connections.ts";
import { readerOf } from "./readers.ts";
import type { Reach, ReaderEnv } from "./readers.ts";
import { memoryKeyOf, memoryStoreSchema } from "./recall-contract.ts";
import type { MemoryStore, StoredMemoryPlace } from "./recall-contract.ts";
import { skillOfKey } from "./skill-keys.ts";
import {
  skillsKind,
  sourceKeyOf,
  sourceRefOf,
  sourceRefSchema,
  versionRefSchema,
} from "./source-keys.ts";
import type { PinnedVersionRef, SourceRef } from "./source-keys.ts";
import { brain, ownBrain, ownBrainOf } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

const runPrefix = sourceKeyOf({ producer: "run", id: "" });
const capturePrefix = sourceKeyOf({ producer: "capture", id: "" });

// A disconnect answers before the erasure of the owner's captures. Even
// a late capture must be invisible while that erasure waits or retries.
// A lost sign-in alone leaves the connection with its owner.
const readableCapturesOf = async (
  env: ReaderEnv,
  person: string,
  connections: string[],
  failure: "deny" | "retry"
): Promise<Set<string>> => {
  const owners = await connectionOwnersOf(env, connections).catch(
    (error: unknown) => {
      // Do not commit an incomplete export on a temporary failure. For
      // interactive reads, keep unrelated sources available.
      if (failure === "retry") {
        throw error;
      }
      log.warn("brain.capture_owners_failed", { errorName: errorName(error) });
      return [];
    }
  );
  return new Set(
    owners
      .filter(
        ({ ownerUserId, status }) =>
          ownerUserId === person && status !== "disconnected"
      )
      .map(({ id }) => id)
  );
};

/** The same live check for searches, individual reads, pins and exports. */
export const personalSourceAccess = (env: ReaderEnv) => ({
  prefixes: [{ prefix: runPrefix }, { prefix: capturePrefix, grouped: true }],
  async withheld(
    person: string,
    keys: Iterable<string>,
    failure: "deny" | "retry" = "deny"
  ): Promise<Set<string>> {
    const runs: string[] = [];
    const captures = new Map<string, string[]>();
    const withheld = new Set<string>();
    for (const key of keys) {
      if (key.startsWith(runPrefix)) {
        runs.push(key.slice(runPrefix.length));
      } else if (key.startsWith(capturePrefix)) {
        const connection = connectionOfSource({
          producer: "capture",
          id: key.slice(capturePrefix.length),
        });
        if (connection === null || connection === undefined) {
          withheld.add(key);
          continue;
        }
        const group = captures.get(connection) ?? [];
        group.push(key);
        captures.set(connection, group);
      }
    }
    const [lost, readable] = await Promise.all([
      withheldRunsOf(env, person, runs),
      readableCapturesOf(env, person, [...captures.keys()], failure),
    ]);
    for (const run of lost) {
      withheld.add(runPrefix + run);
    }
    for (const [connection, sources] of captures) {
      if (!readable.has(connection)) {
        for (const source of sources) {
          withheld.add(source);
        }
      }
    }
    return withheld;
  },
});

/** A version as a key of the Brain names it, as one string. */
export const versionKeyOf = ({
  source,
  version,
}: {
  source: string;
  version: number;
}): string => `${version}:${source}`;

/**
 * What `check` answers of `asked`, asked of at most `readableCheckMax`
 * at a time (the store's bound on one check), all at once.
 */
export const checkedInParts = async <T, R>(
  asked: readonly T[],
  check: (part: T[]) => Promise<R[]>
): Promise<R[]> => {
  const parts = Array.from(
    { length: Math.ceil(asked.length / readableCheckMax) },
    (_, at) => asked.slice(at * readableCheckMax, (at + 1) * readableCheckMax)
  );
  const answered = await Promise.all(
    parts.map(async (part) => await check(part))
  );
  return answered.flat();
};

/** Of `versions` (keys), those `reader` may read in `store` now. */
export const readableIn = async (
  store: Brain,
  reader: Reader,
  versions: readonly { source: string; version: number }[]
): Promise<{ source: string; version: number }[]> =>
  await checkedInParts(
    versions,
    async (part) => await store.readableVersions({ versions: part, reader })
  );

/**
 * Of `memories` (ids), those `reader` may read in `store` now, not
 * retired, each with the entities it is on now; with `about`, those
 * about that entity now, as the store answers it (`readableMemories`).
 */
export const readableMemoriesIn = async (
  store: Brain,
  reader: Reader,
  memories: readonly string[],
  about?: EntityId
): Promise<ReadableMemory[]> =>
  await checkedInParts(
    memories,
    async (part) =>
      await store.readableMemories({
        memories: part,
        reader,
        ...(about === undefined ? {} : { about }),
      })
  );

/** Only a pin, never a producer writing a source, may name a skill. */
const skillSourceSchema = z.strictObject({
  producer: z.literal(skillsKind),
  id: z.string().refine((id) => skillOfKey(`${skillsKind}:${id}`) !== null),
});

export const pinnedVersionRefSchema = z.union([
  versionRefSchema,
  versionRefSchema.extend({ source: skillSourceSchema }),
]);

const pinnedVersionRefsSchema = z.array(pinnedVersionRefSchema);

/** A personal skill's key names no owner. Only their store can answer it. */
export const ownSkillPrefix = `${skillsKind}:person:`;

const keyOfPin = ({ source, version }: PinnedVersionRef) => ({
  source: sourceKeyOf(source),
  version,
});

const mayBeShared = ({ source }: { source: string }): boolean =>
  !source.startsWith(ownSkillPrefix);

const mayBeOwn = (key: string): boolean =>
  !key.startsWith(`${skillsKind}:`) || key.startsWith(ownSkillPrefix);

/**
 * Of `versions`, those the member `personId` may read now, as
 * `readSourceVersionAs` decides it, in the order given and each once,
 * without reading their text: for core to check what a chat once read
 * before it sends it again (history-access.ts), or a run what it
 * recalled (workflows/resource-reads.ts): as far as `reach` goes, as the
 * recall that handed them read; a skill's version too, as a run that
 * read it keeps it (`skillVersionRefOf`). Of the shared store, and of
 * their own for those the shared one doesn't answer (with the `person`
 * reach alone): a source is in one of them (`keptIn`). Their own store
 * refusing answers none of its own; failing, it throws (`refusedOr`), as
 * what can't be checked is never taken as unreadable. Refused once they
 * are no longer a member. For the server only, as `addSource`.
 */
export const readableVersionsAs = async <Ref extends PinnedVersionRef>(
  env: BrainEnv & ReaderEnv,
  personId: string,
  versions: readonly Ref[],
  { reach = "person" }: { reach?: Reach } = {}
): Promise<Ref[]> => {
  const asked = checked(pinnedVersionRefsSchema, versions).map(keyOfPin);
  if (asked.length === 0) {
    return [];
  }
  const reader = await readerOf(env, personId, reach);
  const keys = [
    ...new Map(asked.map((key) => [versionKeyOf(key), key] as const)).values(),
  ];
  const inShared = await readableIn(
    brain(env),
    reader,
    keys.filter(mayBeShared)
  );
  const shared = new Set(inShared.map((key) => versionKeyOf(key)));
  const rest = keys.filter(
    (key) => mayBeOwn(key.source) && !shared.has(versionKeyOf(key))
  );
  const own = ownBrainOf(env, reader);
  const inOwn =
    rest.length === 0 || own === undefined
      ? []
      : await refusedOr(async () => await readableIn(own, reader, rest), []);
  const kept = new Set([...shared, ...inOwn.map((key) => versionKeyOf(key))]);
  const seen = new Set<string>();
  // `asked` is `versions` checked, at the same places.
  return versions.filter((_, at) => {
    const ask = asked[at];
    const key = ask === undefined ? undefined : versionKeyOf(ask);
    if (key === undefined || !kept.has(key) || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
};

const memoryPlacesSchema = z.array(
  z.strictObject({ store: memoryStoreSchema, memory: memoryIdSchema })
);

/**
 * Can a destination gated on every one of `teams` receive the shared
 * Brain data a chat read? Use the same reader as an App's recall, so the
 * person must still belong to the relevant teams. The chat's own-store
 * reads have a different rule (personal confirmation). Only a personal
 * recall can have such a version, and only the owner's store can prove it.
 * A memory with `about` (one a linked correction stands on, history-access.ts
 * `brainStandingMemoryRead`) is asked about that entity, a read per entity,
 * as its replay asks it: retired or not, while it is still about it.
 */
export const coversBrainReads = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  teams: readonly string[],
  versions: readonly (PinnedVersionRef & { personal: boolean })[],
  memories: readonly { memory: string; about?: EntityId }[]
): Promise<boolean> => {
  if (versions.length === 0 && memories.length === 0) {
    return true;
  }
  const reader = await readerOf(env, personId, "company", teams);
  const keys = versions.map(keyOfPin);
  const shared = brain(env);
  const byEntity = Map.groupBy(memories, ({ about }) => about);
  const [visible, ...readable] = await Promise.all([
    readableIn(shared, reader, keys.filter(mayBeShared)),
    ...[...byEntity].map(
      async ([about, those]) =>
        await readableMemoriesIn(
          shared,
          reader,
          those.map(({ memory }) => memory),
          about
        )
    ),
  ]);
  const allowed = new Set(
    [...byEntity.keys()].flatMap((about, at) =>
      (readable[at] ?? []).map(({ memory }) => JSON.stringify([memory, about]))
    )
  );
  if (
    !memories.every(({ memory, about }) =>
      allowed.has(JSON.stringify([memory, about]))
    )
  ) {
    return false;
  }
  const seen = new Set(visible.map(versionKeyOf));
  const missing = [];
  for (const [index, key] of keys.entries()) {
    if (!seen.has(versionKeyOf(key))) {
      if (versions[index]?.personal !== true || !mayBeOwn(key.source)) {
        return false;
      }
      missing.push(key);
    }
  }
  if (missing.length === 0) {
    return true;
  }
  const own = await readableIn(
    ownBrain(env, personId),
    { person: personId, groups: [] },
    missing
  );
  const privateKeys = new Set(own.map(versionKeyOf));
  return missing.every((key) => privateKeys.has(versionKeyOf(key)));
};

/** A memory of a store, with the entities it is about and relates to now (`ReadableMemory`). */
export interface PlacedMemory extends StoredMemoryPlace {
  about: string;
  object: string | null;
}

/**
 * Of `memories`, those the member `personId` may read now and their
 * writer has not retired, as the store judges it (`readableMemories`):
 * read with the teams core counts them in now, in the order given and
 * each once, with the entities each is on now, which a recount of links
 * may have moved since it was handed over. One a newer memory ended, or
 * whose time is over, stays, as an older version of a source does. As
 * far as `reach` goes, as the recall that handed them read: below
 * `person`, no memory of their own store is readable, as that store is
 * never asked. For core to check what a chat once handed over before it
 * sends it again (history-access.ts). Each is asked of the store it
 * names, and of no other: the shared one, or their own. Their own store
 * refusing answers none of its own; failing, it throws (`refusedOr`), as
 * what can't be checked is never taken as unreadable. Refused once they
 * are no longer a member. With `about`, of each store those about that
 * entity now, retired or not where the store links them on evidence
 * (`readableMemories`). For the server only, as `addSource`.
 */
export const readableMemoriesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memories: readonly StoredMemoryPlace[],
  { reach = "person", about }: { reach?: Reach; about?: EntityId } = {}
): Promise<PlacedMemory[]> => {
  const asked = checked(memoryPlacesSchema, memories);
  if (asked.length === 0) {
    return [];
  }
  const reader = await readerOf(env, personId, reach);
  const own = ownBrainOf(env, reader);
  const idsIn = (store: MemoryStore): string[] => [
    ...new Set(
      asked.flatMap((ref) => (ref.store === store ? [ref.memory] : []))
    ),
  ];
  const shared = idsIn("shared");
  const ownIds = idsIn("own");
  const [inShared, inOwn] = await Promise.all([
    shared.length === 0
      ? []
      : readableMemoriesIn(brain(env), reader, shared, about),
    ownIds.length === 0 || own === undefined
      ? []
      : refusedOr(
          async () => await readableMemoriesIn(own, reader, ownIds, about),
          []
        ),
  ]);
  const placed = new Map<string, PlacedMemory>(
    [
      ...inShared.map((found) => ({ store: "shared" as const, ...found })),
      ...inOwn.map((found) => ({ store: "own" as const, ...found })),
    ].map((found) => [memoryKeyOf(found), found])
  );
  const seen = new Set<string>();
  return asked.flatMap((ref) => {
    const key = memoryKeyOf(ref);
    const found = placed.get(key);
    if (found === undefined || seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [found];
  });
};

/**
 * What a memory rests on, as a chat pinned it when a recall handed it
 * over: the source it was drawn from, its writer, and when the store
 * learned it (ms); whose word it is, and the entity it is about and the
 * one it relates to, which a person's erasure takes it by. What the
 * erasure ledger names, so an erasure of it is told by them alone
 * (`erasedForGoodAs`), never by whether the store holds the memory now.
 */
export interface MemoryBasis {
  source: SourceRef | null;
  writer: string | null;
  learnedAt: number;
  speaker: Speaker;
  about: string;
  object: string | null;
}

/** A memory a chat was handed, with what it rests on (`MemoryBasis`). */
export interface PinnedMemory extends StoredMemoryPlace {
  basis: MemoryBasis;
}

/** A memory an answer rests on, with its source as core names it. */
export const memoryPin = (
  store: MemoryStore,
  { memory, source, ...basis }: ErasedMemory
): PinnedMemory => ({
  store,
  memory,
  basis: { ...basis, source: source === null ? null : sourceRefOf(source) },
});

const pinnedMemoriesSchema = z.array(
  z.strictObject({
    store: memoryStoreSchema,
    memory: memoryIdSchema,
    basis: z.strictObject({
      source: sourceRefSchema.nullable(),
      writer: z.string().min(1).nullable(),
      learnedAt: z.int().nonnegative(),
      speaker: speakerSchema,
      about: entityIdSchema,
      object: entityIdSchema.nullable(),
    }),
  })
);

/**
 * Of `keys` and `memories`, those an erasure took for good in `store`
 * (`erasedOf`): one call for as many of both as a check takes, one more
 * for each part past that (`checkedInParts`).
 */
const erasedIn = async (
  store: Brain,
  keys: readonly string[],
  memories: readonly ErasedMemory[]
): Promise<{ sources: string[]; memories: string[] }> => {
  const asked: ({ source: string } | { memory: ErasedMemory })[] = [
    ...keys.map((source) => ({ source })),
    ...memories.map((memory) => ({ memory })),
  ];
  const erased = await checkedInParts(asked, async (part) => {
    const answer = await store.erasedOf({
      sources: part.flatMap((item) => ("source" in item ? [item.source] : [])),
      memories: part.flatMap((item) => ("memory" in item ? [item.memory] : [])),
    });
    return [
      ...answer.sources.map((source) => ({ source })),
      ...answer.memories.map((memory) => ({ memory })),
    ];
  });
  return {
    sources: erased.flatMap((item) => ("source" in item ? [item.source] : [])),
    memories: erased.flatMap((item) => ("memory" in item ? [item.memory] : [])),
  };
};

const sourceRefsSchema = z.array(z.union([sourceRefSchema, skillSourceSchema]));

/**
 * Of `sources` and `memories` a chat of the member `personId`'s once
 * read, those an erasure took for good, as the erasure ledger says it
 * (`erasedOf`), whoever may read them now, in the order given: for core
 * to replace what the chat shows of them (history-access.ts
 * `erasedSources`). Never one whose readers only changed, a retired
 * memory, an older version, nor a memory a lost storage lacks: the chat
 * keeps showing those. Skills are checked only in their own store. Other
 * sources and the shared memories are asked of the
 * shared store, whose ledger an erasure from a person's own store closes
 * too, in one call; then, in one more, their own store: the sources it
 * didn't call erased (a key under an erased group of theirs: a deleted
 * chat's turns) and the memories of their own. Refused once they are no
 * longer a member, as their own store is named for them alone. Throws
 * what a store throws (one restoring an export refuses): the caller then
 * shows none of what it would replace. For the server only, as
 * `addSource`.
 */
export const erasedForGoodAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  {
    sources,
    memories,
  }: {
    sources: readonly PinnedVersionRef["source"][];
    memories: readonly PinnedMemory[];
  }
): Promise<{
  sources: PinnedVersionRef["source"][];
  memories: StoredMemoryPlace[];
}> => {
  const refs = checked(sourceRefsSchema, sources);
  const pins = checked(pinnedMemoriesSchema, memories);
  if (refs.length === 0 && pins.length === 0) {
    return { sources: [], memories: [] };
  }
  const own = ownBrainOf(env, await readerOf(env, personId, "person"));
  if (own === undefined) {
    throw new Error("A member reads as a person");
  }
  const keys = [...new Set(refs.map((ref) => sourceKeyOf(ref)))];
  const askedIn = (store: MemoryStore): ErasedMemory[] =>
    pins.flatMap(({ store: kind, memory, basis }) =>
      kind === store
        ? [
            {
              memory,
              source: basis.source === null ? null : sourceKeyOf(basis.source),
              writer: basis.writer,
              learnedAt: basis.learnedAt,
              speaker: basis.speaker,
              about: basis.about,
              object: basis.object,
            },
          ]
        : []
    );
  const shared = await erasedIn(
    brain(env),
    keys.filter((key) => !key.startsWith(ownSkillPrefix)),
    askedIn("shared")
  );
  const closed = new Set(shared.sources);
  const inOwn = await erasedIn(
    own,
    keys.filter((key) => mayBeOwn(key) && !closed.has(key)),
    askedIn("own")
  );
  for (const key of inOwn.sources) {
    closed.add(key);
  }
  const gone = new Set([
    ...shared.memories.map((memory) =>
      memoryKeyOf({ store: "shared", memory })
    ),
    ...inOwn.memories.map((memory) => memoryKeyOf({ store: "own", memory })),
  ]);
  return {
    sources: refs.filter((ref) => closed.has(sourceKeyOf(ref))),
    memories: pins.flatMap(({ store, memory }) =>
      gone.has(memoryKeyOf({ store, memory })) ? [{ store, memory }] : []
    ),
  };
};
