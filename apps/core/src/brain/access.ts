import {
  entityIdSchema,
  memoryIdSchema,
  readableCheckMax,
  speakerSchema,
} from "@grasp-os/brain/contract";
import type {
  Brain,
  CheckedPin,
  EntityId,
  Erased,
  ErasedMemory,
  ReadableMemoriesRequest,
  ReadableMemory,
  Reader,
  SourceVersionRef,
  Speaker,
} from "@grasp-os/brain/contract";
import { errorName, log } from "@grasp-os/shared/log";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { z } from "zod";

import { memberRole } from "../auth/identity.ts";
import { chatTurnOf } from "../chat/source-keys.ts";
import { connectionAccessOf } from "../connections/owners.ts";
import { forgottenCaptures, skillDeletions } from "../db/core/schema.ts";
import { refusedOr } from "../http/refused.ts";
import { workspace } from "../platform/durable-objects.ts";
import { personalWorkspaceId } from "../platform/personal-workspace.ts";
import { erasureBegun } from "./erasure-begun.ts";
import { readerOf } from "./readers.ts";
import type { Reach, ReaderEnv } from "./readers.ts";
import {
  memoryKeyOf,
  memoryStoreSchema,
  pinnedPlacementKey,
} from "./recall-contract.ts";
import type {
  MemoryStore,
  RecalledMemory,
  StoredMemoryPlace,
} from "./recall-contract.ts";
import { owedRecordErasures } from "./record-access.ts";
import { withheldRunsOf } from "./run-access.ts";
import { skillOfKey } from "./skill-keys.ts";
import { connectionOfSource } from "./source-connections.ts";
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
  const owners = await connectionAccessOf(env, connections).catch(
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

/**
 * Of `person`'s captures through `connections`, the keys whose forgetting
 * is recorded and whose erasure is still owed
 * (connections/captures/forgetting.ts): withheld from every read of their own
 * store until it is done. Only those rows, by an index that holds them alone.
 */
const owedForgetsOf = async (
  env: Pick<Env, "DB">,
  person: string,
  connections: readonly string[]
): Promise<string[]> => {
  if (connections.length === 0) {
    return [];
  }
  const rows = await drizzle(env.DB)
    .select({ id: forgottenCaptures.sourceId })
    .from(forgottenCaptures)
    .where(
      and(
        sql`${forgottenCaptures.erasing} = 1`,
        eq(forgottenCaptures.personId, person),
        sql`${forgottenCaptures.connectionId} IN (SELECT value FROM json_each(${JSON.stringify(connections)}))`
      )
    );
  return rows.map(({ id }) => id);
};

// A forget recorded before its erasure (connections/captures/forgetting.ts):
// its key alone is withheld until both of the Brain's stores erased it, as the
// erasure may fail or be cut off and be finished later by the clock. Only
// the erasures owed are read, by an index that holds them alone. One that
// can't be read withholds every capture of the read, as a connection
// whose owner can't be told does.
const owedCapturesOf = async (
  env: ReaderEnv,
  person: string,
  connections: string[],
  failure: "deny" | "retry"
): Promise<Set<string> | undefined> => {
  try {
    const keys = await owedForgetsOf(env, person, connections);
    return new Set(keys.map((id) => sourceKeyOf({ producer: "capture", id })));
  } catch (error) {
    if (failure === "retry") {
      throw error;
    }
    log.warn("brain.capture_forgets_failed", { errorName: errorName(error) });
    return undefined;
  }
};

// Only three distinct live web chats of this owner, or one private skill.
// Repeat at gateway send and at settlement, including pending deletions.
const canPropose = async (env: Env, person: string, sources: string[]) => {
  if (
    (await erasureBegun(env, person)) ||
    (await memberRole(env, person)) === undefined
  ) {
    return false;
  }
  if (sources.length === 1) {
    const skill = skillOfKey(sources[0] ?? "");
    if (skill?.scope !== "person") {
      return false;
    }
    // removeOwnSkill records the deletion before erasing the store's copy.
    const deletion = await drizzle(env.DB)
      .select({ name: skillDeletions.name })
      .from(skillDeletions)
      .where(
        and(
          eq(skillDeletions.personId, person),
          eq(skillDeletions.name, skill.name)
        )
      )
      .get();
    return deletion === undefined;
  }
  const chats = sources.flatMap((key) => {
    const turn = key.startsWith("chat:")
      ? chatTurnOf(key.slice("chat:".length))
      : undefined;
    return turn?.personId === person ? [turn.chatId] : [];
  });
  return (
    sources.length === 3 &&
    new Set(chats).size === 3 &&
    (await workspace(env, personalWorkspaceId(person)).holdsChats(
      person,
      chats
    ))
  );
};

export const withheldSources = async (
  env: ReaderEnv,
  person: string,
  keys: Iterable<string>,
  failure: "deny" | "retry"
) => {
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
  const connections = [...captures.keys()];
  const [lost, readable, owed] = await Promise.all([
    withheldRunsOf(env, person, runs),
    readableCapturesOf(env, person, connections, failure),
    owedCapturesOf(env, person, connections, failure),
  ]);
  for (const run of lost) {
    withheld.add(runPrefix + run);
  }
  for (const [connection, sources] of captures) {
    for (const source of sources) {
      if (!readable.has(connection) || owed === undefined) {
        withheld.add(source);
      } else if (source.endsWith("/")) {
        // A search's whole group of the connection: each key of it whose
        // erasure is owed.
        for (const key of owed) {
          if (key.startsWith(source)) {
            withheld.add(key);
          }
        }
      } else if (owed.has(source)) {
        withheld.add(source);
      }
    }
  }
  return withheld;
};

/** The same live check for searches, individual reads, pins and exports. */
export const personalSourceAccess = (env: Env) => ({
  prefixes: [{ prefix: runPrefix }, { prefix: capturePrefix, grouped: true }],
  async withheld(
    person: string,
    asked: Iterable<string>,
    purpose: "deny" | "retry" | "proposal" = "deny"
  ): Promise<Set<string>> {
    if (purpose !== "proposal") {
      return await withheldSources(env, person, asked, purpose);
    }
    const keys = [...asked];
    if (
      keys.some((key) => key.startsWith("chat:") || key.startsWith("skill:"))
    ) {
      return (await canPropose(env, person, keys)) ? new Set() : new Set(keys);
    }
    return await withheldSources(env, person, keys, "deny");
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
const readableIn = async (
  store: Pick<Brain, "readableVersions">,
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
const readableMemoriesIn = async (
  store: Pick<Brain, "readableMemories">,
  reader: Reader,
  memories: Readonly<ReadableMemoriesRequest["memories"]>,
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

// A conversation keeps only its last check, never a promise across turns.
// Membership has no single counter: the exact current reader includes
// teams, place and connection audiences, account proofs and expiring groups.
interface Verdict<T> {
  epoch: string;
  pins: T[];
}

type Verdicts<T> = Map<string, Verdict<T>>;

export interface HistoryVerdicts {
  versions: Verdicts<SourceVersionRef>;
  memories: Verdicts<ReadableMemory>;
}

export interface HistoryRead {
  readers: Map<Reach, Promise<Reader>>;
  epochs: Map<MemoryStore, Promise<string>>;
  revocable: { prefix: string }[];
  previous: HistoryVerdicts | undefined;
  next: HistoryVerdicts;
}

const historyReader = async (
  env: ReaderEnv,
  personId: string,
  reach: Reach,
  history: HistoryRead | undefined
) => {
  const reading = history?.readers.get(reach) ?? readerOf(env, personId, reach);
  history?.readers.set(reach, reading);
  return await reading;
};

// A cold batch gets its epoch in the same RPC as its pins. Only a
// matching batch needs the cheap epoch read, shared across this turn.
// Never cache a miss: a new source may satisfy it without revoking access.
const historyBatch = <T>(
  history: HistoryRead,
  place: MemoryStore,
  store: Brain,
  reader: Reader,
  previous: Verdicts<T>,
  next: Verdicts<T>,
  asked: readonly unknown[],
  about?: EntityId
) => {
  const key = JSON.stringify([place, reader, about, asked]);
  const reuse = async (cached: Verdict<T>) => {
    const current = history.epochs.get(place) ?? store.accessEpoch(reader);
    history.epochs.set(place, current);
    if (cached.epoch !== (await current)) {
      return null;
    }
    next.set(key, cached);
    return cached.pins;
  };
  const remember = (pins: CheckedPin<T>[], local: T[] = pins): T[] => {
    const [first] = pins;
    if (first?.epoch !== undefined) {
      const { epoch } = first;
      delete first.epoch;
      if (local.length === asked.length) {
        next.set(key, { epoch, pins: local });
      }
    }
    return pins;
  };
  const cached = previous.get(key);
  return { reuse: cached && reuse(cached), remember };
};

const checkedVersions = async (
  history: HistoryRead | undefined,
  place: MemoryStore,
  store: Brain,
  reader: Reader,
  versions: SourceVersionRef[]
) => {
  const previous = history?.previous;
  if (!history || !previous) {
    return await readableIn(store, reader, versions);
  }
  const local = ({ source }: SourceVersionRef) =>
    !history.revocable.some(({ prefix }) => source.startsWith(prefix));
  const read = async (part: SourceVersionRef[]) =>
    await store.readableVersions({ reader, versions: part, withEpoch: true });
  return await checkedInParts(versions, async (part) => {
    const stable = part.filter(local);
    if (stable.length === 0) {
      return await readableIn(store, reader, part);
    }
    const batch = historyBatch(
      history,
      place,
      store,
      reader,
      previous.versions,
      history.next.versions,
      stable
    );
    if (!batch.reuse) {
      // A cold check includes live pins in the same RPC.
      const pins = await read(part);
      return batch.remember(pins, pins.filter(local));
    }
    const [reused, live] = await Promise.all([
      batch.reuse,
      readableIn(
        store,
        reader,
        part.filter((pin) => !local(pin))
      ),
    ]);
    const checkedLocal = reused ?? batch.remember(await read(stable));
    return [...checkedLocal, ...live];
  });
};

const checkedMemories = async (
  history: HistoryRead | undefined,
  place: MemoryStore,
  store: Brain,
  reader: Reader,
  memories: ReadableMemoriesRequest["memories"],
  about?: EntityId
) => {
  const previous = history?.previous;
  if (!history || !previous) {
    return await readableMemoriesIn(store, reader, memories, about);
  }
  return await checkedInParts(memories, async (part) => {
    const batch = historyBatch(
      history,
      place,
      store,
      reader,
      previous.memories,
      history.next.memories,
      part,
      about
    );
    return (
      (await batch.reuse) ??
      batch.remember(
        await store.readableMemories({
          reader,
          memories: part,
          about,
          withEpoch: true,
        })
      )
    );
  });
};

/**
 * Of `versions`, those the member `personId` may read now, as
 * `readSourceVersionAs` decides it, in the order given and each once,
 * without reading their text: for core to check what a chat once read
 * before it sends it again (chat/assistant/history-access.ts), or a run what it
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
  { reach = "person", history }: { reach?: Reach; history?: HistoryRead } = {}
): Promise<Ref[]> => {
  const asked = checked(pinnedVersionRefsSchema, versions).map(keyOfPin);
  if (asked.length === 0) {
    return [];
  }
  const reader = await historyReader(env, personId, reach, history);
  const keys = [
    ...new Map(asked.map((key) => [versionKeyOf(key), key] as const)).values(),
  ];
  const inShared = await checkedVersions(
    history,
    "shared",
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
      : await refusedOr(
          async () => await checkedVersions(history, "own", own, reader, rest),
          []
        );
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

interface MemoryCheck {
  memory: string;
  placement?: { about: EntityId; object: EntityId | null } | undefined;
}

const requestOf = ({ memory, placement }: MemoryCheck) =>
  placement ? { memory, ...placement } : memory;

const placementKey = ({
  memory,
  about,
  object,
}: Pick<ReadableMemory, "memory" | "about" | "object">) =>
  JSON.stringify([memory, about, object]);

const memoryPlacesSchema = z.array(
  z.strictObject({
    store: memoryStoreSchema,
    memory: memoryIdSchema,
    placement: z
      .strictObject({
        about: entityIdSchema,
        object: entityIdSchema.nullable(),
      })
      .optional(),
  })
);

/**
 * Can a destination gated on every one of `teams` receive the shared
 * Brain data a chat read? Use the same reader as an App's recall, so the
 * person must still belong to the relevant teams. The chat's own-store
 * reads have a different rule (personal confirmation). Only a personal
 * recall can have such a version, and only the owner's store can prove it.
 * A memory with `about` (a standing pin in chat/assistant/history-access.ts) is
 * checked against that entity, a read per entity,
 * as its replay asks it: retired or not, while it is still about it.
 */
export const coversBrainReads = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  teams: readonly string[],
  versions: readonly (PinnedVersionRef & { personal: boolean })[],
  memories: readonly (MemoryCheck & { about?: EntityId })[]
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
        await readableMemoriesIn(shared, reader, those.map(requestOf), about)
    ),
  ]);
  // The store returns a placement in the pin's ids only after resolving
  // both endpoints in the same snapshot as the visibility check.
  for (const [index, group] of [...byEntity.values()].entries()) {
    const found = readable[index] ?? [];
    const ids = new Set(found.map(({ memory }) => memory));
    const placements = new Set(found.map(placementKey));
    if (
      group.some(({ memory, placement }) =>
        placement
          ? !placements.has(placementKey({ memory, ...placement }))
          : !ids.has(memory)
      )
    ) {
      return false;
    }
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

/** A readable memory of a store, with the name it gave its subject (`ReadableMemory`). */
export interface ReadablePlacedMemory extends PlacedMemory {
  aboutName: string | null;
}

/**
 * Of `memories`, those the member `personId` may read now and their
 * writer has not retired, as the store judges it (`readableMemories`):
 * read with the teams core counts them in now, in the order given and
 * each once, with the entities the reader sees now and the name each
 * memory gave its subject. One a newer memory ended, or
 * whose time is over, stays, as an older version of a source does. As
 * far as `reach` goes, as the recall that handed them read: below
 * `person`, no memory of their own store is readable, as that store is
 * never asked. For core to check what a chat once handed over before it
 * sends it again (chat/assistant/history-access.ts). Each is asked of the store
 * it names, and of no other: the shared one, or their own. Their own store
 * refusing answers none of its own; failing, it throws (`refusedOr`), as
 * what can't be checked is never taken as unreadable. Refused once they
 * are no longer a member. With `about`, of each store those about that
 * entity now, retired or not where the store links them on evidence
 * (`readableMemories`). For the server only, as `addSource`.
 */
export const readableMemoriesAs = async (
  env: BrainEnv & ReaderEnv,
  personId: string,
  memories: readonly (StoredMemoryPlace & MemoryCheck)[],
  {
    reach = "person",
    about,
    history,
  }: { reach?: Reach; about?: EntityId; history?: HistoryRead } = {}
): Promise<ReadablePlacedMemory[]> => {
  const asked = checked(memoryPlacesSchema, memories);
  if (asked.length === 0) {
    return [];
  }
  const reader = await historyReader(env, personId, reach, history);
  const own = ownBrainOf(env, reader);
  const idsIn = (store: MemoryStore) =>
    asked.filter((ref) => ref.store === store).map(requestOf);
  const shared = idsIn("shared");
  const ownIds = idsIn("own");
  const [inShared, inOwn] = await Promise.all([
    shared.length === 0
      ? []
      : checkedMemories(history, "shared", brain(env), reader, shared, about),
    ownIds.length === 0 || own === undefined
      ? []
      : refusedOr(
          async () =>
            await checkedMemories(history, "own", own, reader, ownIds, about),
          []
        ),
  ]);
  const found = [
    ...inShared.map((item) => ({ store: "shared" as const, ...item })),
    ...inOwn.map((item) => ({ store: "own" as const, ...item })),
  ];
  const byId = new Map(found.map((item) => [memoryKeyOf(item), item]));
  const byPlacement = new Map(
    found.map((item) => [pinnedPlacementKey(item, item), item])
  );
  const seen = new Set<string>();
  return asked.flatMap((ref) => {
    const { placement } = ref;
    const key = placement
      ? pinnedPlacementKey(ref, placement)
      : memoryKeyOf(ref);
    const item = (placement ? byPlacement : byId).get(key);
    if (item === undefined || seen.has(key)) {
      return [];
    }
    seen.add(key);
    return [item];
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

/** The pin of `memory` as a recall handed it over, with what it rests on. */
export const recalledMemoryPin = (memory: RecalledMemory): PinnedMemory => ({
  store: memory.store,
  memory: memory.memory,
  basis: {
    source: memory.source?.source ?? null,
    writer: memory.writer,
    learnedAt: memory.learnedAt.getTime(),
    speaker: memory.speaker,
    about: memory.about,
    object: memory.object,
  },
});

/** A memory an answer rests on, with its source as core names it. */
export const memoryPin = (
  store: MemoryStore,
  { memory, source, writer, learnedAt, speaker, about, object }: ErasedMemory
): PinnedMemory => ({
  store,
  memory,
  basis: {
    source: source === null ? null : sourceRefOf(source),
    writer,
    learnedAt,
    speaker,
    about,
    object,
  },
});

export const pinnedMemorySchema = z.strictObject({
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
});
const pinnedMemoriesSchema = z.array(pinnedMemorySchema);

/**
 * Of `keys` and `memories`, those an erasure took for good in `store`
 * (`erasedOf`): one call for as many of both as a check takes, one more
 * for each part past that (`checkedInParts`).
 */
const erasedIn = async (
  store: Brain,
  keys: readonly string[],
  memories: readonly ErasedMemory[]
): Promise<Erased> => {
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

const syncGroupKey = (key: string) => key.split("/", 1)[0] ?? key;

/** The personal ledger knows about groups, but after storage loss it
 * can be empty until the next write. The shared ledger also records
 * each completed erasure, with a disconnect recorded as one exact key. */
export const erasedHomeSources = async (
  env: BrainEnv,
  personId: string,
  keys: readonly string[]
): Promise<string[]> => {
  const [shared, own] = await Promise.all([
    erasedIn(
      brain(env),
      [...new Set([...keys, ...keys.map(syncGroupKey)])],
      []
    ),
    erasedIn(ownBrain(env, personId), keys, []),
  ]);
  const closed = new Set([...shared.sources, ...own.sources]);
  return keys.filter((key) => closed.has(key) || closed.has(syncGroupKey(key)));
};

const sourceRefsSchema = z.array(z.union([sourceRefSchema, skillSourceSchema]));

/**
 * Of `sources` and `memories` a chat of the member `personId`'s once
 * read, those an erasure took for good, as the erasure ledger says it
 * (`erasedOf`), whoever may read them now, in the order given: for core
 * to replace what the chat shows of them (chat/assistant/history-access.ts
 * `erasedSources`). Never one whose readers only changed, a retired
 * memory, an older version, nor a memory a lost storage lacks: the chat
 * keeps showing those. Skills are checked only in their own store. Other
 * sources and shared memories are checked against the shared ledger,
 * which personal erasures also close. D1 covers forgotten captures and
 * organizational records while the store still owes their erasure.
 * Their own store checks their memories and remaining personal sources
 * (such as turns under a deleted chat's key). At `company` reach only what
 * the shared store holds counts: nothing of the person's own is asked.
 * Refused at either once they are no longer a member. Throws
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
  },
  { reach = "person" }: { reach?: Extract<Reach, "person" | "company"> } = {}
): Promise<{
  sources: PinnedVersionRef["source"][];
  memories: PlacedMemory[];
}> => {
  const refs = checked(sourceRefsSchema, sources);
  const pins = checked(pinnedMemoriesSchema, memories);
  if (refs.length === 0 && pins.length === 0) {
    return { sources: [], memories: [] };
  }
  const own = ownBrainOf(env, await readerOf(env, personId, reach));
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
  // A capture whose forget is recorded and its erasure still owed
  // (connections/captures/forgetting.ts) is erased for good once that erasure
  // is finished, which nothing undoes: told so from the record on, as every
  // read of their store withholds it (`personalSourceAccess`). A record
  // that can't be read throws, as a store does.
  const captureConnections = [
    ...new Set(
      refs.flatMap((ref) => {
        const connection = connectionOfSource(ref);
        return ref.producer === "capture" && typeof connection === "string"
          ? [connection]
          : [];
      })
    ),
  ];
  // Read D1 first. The clock may clear a pending key as soon as the
  // ledger closes it, so reading the ledger first could miss both.
  const records = await owedRecordErasures(env, keys);
  const [shared, owed] = await Promise.all([
    erasedIn(
      brain(env),
      keys.filter((key) => !key.startsWith(ownSkillPrefix)),
      askedIn("shared")
    ),
    own === undefined ? [] : owedForgetsOf(env, personId, captureConnections),
  ]);
  const closed = new Set([
    ...shared.sources,
    ...records,
    ...owed.map((id) => sourceKeyOf({ producer: "capture", id })),
  ]);
  const inOwn =
    own === undefined
      ? { sources: [], memories: [] }
      : await erasedIn(
          own,
          keys.filter((key) => mayBeOwn(key) && !closed.has(key)),
          askedIn("own")
        );
  for (const key of inOwn.sources) {
    closed.add(key);
  }
  const places = [
    ...shared.memories.map((item) => ({ store: "shared" as const, ...item })),
    ...inOwn.memories.map((item) => ({ store: "own" as const, ...item })),
  ];
  const gone = new Map(
    places.map((place) => [pinnedPlacementKey(place, place), place])
  );
  return {
    sources: refs.filter((ref) => closed.has(sourceKeyOf(ref))),
    memories: pins.flatMap(
      (pin) => gone.get(pinnedPlacementKey(pin, pin.basis)) ?? []
    ),
  };
};
