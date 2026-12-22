import { currentReadMax } from "@grasp-os/brain/contract";
import type {
  Brain,
  EntityId,
  MemoriesCursor,
  Memory,
  MemoryId,
  Reader,
} from "@grasp-os/brain/contract";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";

import { chunks } from "../db/d1.ts";
import {
  checkedInParts,
  erasedForGoodAs,
  readableMemoriesAs,
  readableVersionsAs,
  versionKeyOf,
} from "./access.ts";
import { readerOf } from "./readers.ts";
import { recallOwnedAs } from "./recall.ts";
import { recordAccess } from "./record-access.ts";
import { sourceKeyOf } from "./source-keys.ts";
import type { SourceVersionRef } from "./source-keys.ts";
import { brain } from "./stores.ts";

// Core owns the proof. Only intake ranks results. Later readers must be
// able to reproduce every supplied word without searching for it again.
interface Passage {
  kind: "passage";
  source: SourceVersionRef;
  position: number;
  memoryId: null;
  offset: number;
  length: number;
  digest: string;
  contested: false;
}

interface MemoryPin {
  kind: "memory";
  source: SourceVersionRef | null;
  position: null;
  memoryId: MemoryId;
  /** The cards it was on for this reader, as a chat's pin keeps them. */
  placement: { about: EntityId; object: EntityId | null };
  offset: null;
  length: null;
  digest: string;
  contested: boolean;
}

/** Comes only from core's own storage, never from a model or a client: an
 * outcome is about a pin core itself recorded. */
export type Pin = Passage | MemoryPin;
export interface Evidence {
  pin: Pin;
  text: string;
}
/** What a pin still stands for, to this reader now. "withdrawn" says that
 * they can't read it now, not why. `erasedForGoodAs` says whether an erasure
 * took it: ask that before deleting anything for good. */
export type Check = "current" | "changed" | "withdrawn" | "unavailable";

type PassageRequest =
  | Passage
  | (Omit<Passage, "offset" | "length" | "digest"> & { excerpt: string });
type Candidate = PassageRequest | MemoryPin;
type Failure = Exclude<Check, "current">;
type Result = Evidence | Failure;

const normalized = (text: string) => text.replaceAll(/\p{White_Space}+/gu, " ");
const versionOf = ({ source, version }: SourceVersionRef) =>
  versionKeyOf({ source: sourceKeyOf(source), version });

const passageOf = async (
  pin: PassageRequest,
  source: string
): Promise<Result> => {
  if ("excerpt" in pin) {
    const { excerpt, ...ref } = pin;
    const offset = source.indexOf(excerpt);
    if (offset === -1 || !excerpt) {
      return "changed";
    }
    return {
      pin: {
        ...ref,
        offset,
        length: excerpt.length,
        digest: await sha256Hex(excerpt),
      },
      text: excerpt,
    };
  }
  const text = source.slice(pin.offset, pin.offset + pin.length);
  return text.length === pin.length && (await sha256Hex(text)) === pin.digest
    ? { pin, text }
    : "changed";
};

// Only current memories. One a later report replaced is not evidence.
const memoriesOf = async (
  store: Brain,
  reader: Reader,
  entity: string,
  ids: Set<string>
) => {
  const found = new Map<MemoryId, Memory>();
  let after: MemoriesCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page supplies the next cursor
    const page = await store.readMemories({
      reader,
      entity,
      history: false,
      ...(after && { after }),
    });
    for (const memory of page.memories) {
      if (ids.has(memory.id)) {
        found.set(memory.id, memory);
      }
    }
    after = page.next;
  } while (after && found.size < ids.size);
  return found;
};

const memoryOf = async (pin: MemoryPin, memory: Memory): Promise<Result> => {
  if (
    (memory.source && versionKeyOf(memory.source)) !==
      (pin.source && versionOf(pin.source)) ||
    memory.contested !== pin.contested ||
    (await sha256Hex(memory.statement)) !== pin.digest
  ) {
    return "changed";
  }
  return { pin, text: memory.statement };
};

// Do not turn an outage into a withdrawal. A loss of membership, by
// contrast, applies to the whole request.
const unavailable = (error: unknown): undefined => {
  if (permissionErrors.codeOf(error) === "permission.person_inactive") {
    throw error;
  }
  log.warn("brain.evidence_read_failed", { errorName: errorName(error) });
};

// Core withholds a record while its projection is owed too. Only an
// erasure, owed or done, withdraws it for good.
const withheldRecordsOf = async (
  env: Env,
  readerId: string,
  refs: readonly SourceVersionRef[]
): Promise<ReadonlyMap<string, Failure>> => {
  const withheld = await recordAccess(env).withheld(
    refs.map(({ source }) => sourceKeyOf(source)),
    "retry"
  );
  if (withheld.size === 0) {
    return new Map();
  }
  const { sources } = await erasedForGoodAs(env, readerId, {
    sources: refs.flatMap(({ source }) =>
      withheld.has(sourceKeyOf(source)) ? [source] : []
    ),
    memories: [],
  });
  const erased = new Set(sources.map(sourceKeyOf));
  return new Map(
    [...withheld].map((key) => [
      key,
      erased.has(key) ? "withdrawn" : "unavailable",
    ])
  );
};

const pinAccessOf = async (
  env: Env,
  readerId: string,
  reader: Reader,
  pins: readonly Candidate[]
) => {
  const store = brain(env);
  const refs = pins.flatMap(({ source }) => (source === null ? [] : [source]));
  const keys = [...new Set(refs.map(({ source }) => sourceKeyOf(source)))];
  const memoryPins = pins.filter((pin) => pin.kind === "memory");
  const places = memoryPins.map(({ memoryId }) => ({
    store: "shared" as const,
    memory: memoryId,
  }));
  const placed = memoryPins.map(({ memoryId, placement }) => ({
    store: "shared" as const,
    memory: memoryId,
    placement,
  }));

  // Keep independent checks separate. A failed store read must not hide a
  // known withdrawal, or turn a temporary outage into permanent erasure.
  const [withheld, readable, current, memories, inPlace] = await Promise.all([
    withheldRecordsOf(env, readerId, refs).catch(unavailable),
    readableVersionsAs(env, readerId, refs, { reach: "company" }).catch(
      unavailable
    ),
    checkedInParts(
      keys,
      async (sources) => await store.currentVersionRefs({ reader, sources })
    ).catch(unavailable),
    readableMemoriesAs(env, readerId, places, { reach: "company" }).catch(
      unavailable
    ),
    readableMemoriesAs(env, readerId, placed, { reach: "company" }).catch(
      unavailable
    ),
  ]);

  const allowed = readable && new Set(readable.map(versionOf));
  const live =
    current && new Map(current.map(({ source, version }) => [source, version]));
  const about =
    memories &&
    new Map(memories.map(({ memory, about: entity }) => [memory, entity]));
  const stillPlaced = inPlace && new Set(inPlace.map(({ memory }) => memory));
  const memoryFailure = ({ memoryId }: Candidate): Failure | undefined => {
    if (memoryId === null) {
      return undefined;
    }
    if (about?.has(memoryId) === false) {
      return "withdrawn";
    }
    if (!about || !stillPlaced) {
      return "unavailable";
    }
    // Readable, but now said of another card than the draft was told.
    return stillPlaced.has(memoryId) ? undefined : "changed";
  };
  const denied = (pin: Candidate): Failure | undefined => {
    const memory = memoryFailure(pin);
    if (pin.source === null) {
      return memory;
    }
    const key = sourceKeyOf(pin.source.source);
    const standing = withheld?.get(key);
    if (standing) {
      return standing;
    }
    // The store omits records when its D1 read fails. Only Core's
    // retrying standing check can confirm a record's withdrawal.
    const record = pin.source.source.producer === "record";
    if (record && !withheld) {
      return "unavailable";
    }
    if (
      memory === "withdrawn" ||
      allowed?.has(versionOf(pin.source)) === false ||
      live?.has(key) === false
    ) {
      return record ? "unavailable" : "withdrawn";
    }
    // The store judges a memory's quote against each new version of its
    // source, in the transaction that adds it. An edit that keeps the
    // quote keeps the memory current.
    if (
      pin.kind === "passage" &&
      live &&
      live.get(key) !== pin.source.version
    ) {
      return "changed";
    }
    return withheld && allowed && live ? memory : "unavailable";
  };
  return { denied, about };
};

const candidatesOf = async (
  env: Env,
  readerId: string,
  question: string
): Promise<Candidate[]> => {
  const { pack, fromOwn } = await recallOwnedAs(
    env,
    readerId,
    {
      question,
      budget: { tokens: 4000 },
      company: true,
      personal: false,
    },
    "search"
  );
  if (fromOwn || pack.memories.some(({ store }) => store !== "shared")) {
    throw new Error("Company recall returned personal evidence");
  }
  const passages = pack.items.map(({ source, version, position, text }) => ({
    kind: "passage" as const,
    source: { source, version },
    position,
    memoryId: null,
    excerpt: normalized(text),
    contested: false as const,
  }));
  const memories = await Promise.all(
    pack.memories.map(
      async ({
        source,
        memory,
        about,
        object,
        statement,
        contested,
      }): Promise<MemoryPin> => ({
        kind: "memory",
        source,
        memoryId: memory,
        placement: { about, object },
        position: null,
        offset: null,
        length: null,
        digest: await sha256Hex(statement),
        contested,
      })
    )
  );
  return [...passages, ...memories];
};

/**
 * How each of `pins` stands once everything is read. The erasure ledger
 * answers only while the store is complete, not during a restore. Until it
 * does, a source that isn't there is unavailable. Once it does, every pin is
 * looked at again, on the complete store.
 */
const settledAccessOf = async (
  env: Env,
  readerId: string,
  reader: Reader,
  pins: readonly Candidate[]
): Promise<(pin: Candidate) => Failure | undefined> => {
  const { denied } = await pinAccessOf(env, readerId, reader, pins);
  const lost = pins.filter((pin) => denied(pin) === "withdrawn");
  if (lost.length === 0) {
    return denied;
  }
  const ledger = await erasedForGoodAs(env, readerId, {
    sources: lost.flatMap(({ source }) => source?.source ?? []),
    memories: [],
  }).catch(unavailable);
  if (ledger) {
    const again = await pinAccessOf(env, readerId, reader, pins);
    return again.denied;
  }
  return (pin) => {
    const failure = denied(pin);
    return failure === "withdrawn" ? "unavailable" : failure;
  };
};

/** Only a fresh question ranks. A pin is checked in place even when a
 * later search would no longer return it. Keep pack order across batches. */
export const companyEvidenceAs = async (
  env: Env,
  readerId: string,
  request: { question: string } | { pins: readonly Pin[] }
): Promise<Result[]> => {
  const pins =
    "pins" in request
      ? request.pins
      : await candidatesOf(env, readerId, request.question);
  const store = brain(env);
  const reader = await readerOf(env, readerId, "company");
  const { denied, about } = await pinAccessOf(env, readerId, reader, pins);
  const results = new Map<Candidate, Result>();
  const eligible = pins.filter((pin) => denied(pin) === undefined);
  const passages = Map.groupBy(
    eligible.filter((pin) => pin.kind === "passage"),
    (pin) => sourceKeyOf(pin.source.source)
  );
  const byEntity = Map.groupBy(
    eligible.filter((pin) => pin.kind === "memory"),
    (pin) => about?.get(pin.memoryId)
  );

  // Bound full texts in memory to one batch. Never use a replacement
  // that landed between the version check and the file read.
  for (const sources of chunks([...passages.keys()], currentReadMax)) {
    // oxlint-disable-next-line no-await-in-loop -- release each batch before reading more
    const files = await store
      .readCurrent({ reader, sources })
      .catch(unavailable);
    if (!files) {
      continue;
    }
    for (const file of files) {
      const text = normalized(file.text);
      const group = passages.get(file.source) ?? [];
      // oxlint-disable-next-line no-await-in-loop -- digest slices before releasing the file
      await Promise.all(
        group.map(async (pin) => {
          results.set(
            pin,
            file.version === pin.source.version
              ? await passageOf(pin, text)
              : "changed"
          );
        })
      );
    }
  }
  await Promise.all(
    [...byEntity].map(async ([entity, group]) => {
      if (entity === undefined) {
        return;
      }
      const found = await memoriesOf(
        store,
        reader,
        entity,
        new Set(group.map((pin) => pin.memoryId))
      ).catch(unavailable);
      if (found) {
        await Promise.all(
          group.map(async (pin) => {
            const memory = found.get(pin.memoryId);
            // One that ended may still be read: it changed.
            results.set(pin, memory ? await memoryOf(pin, memory) : "changed");
          })
        );
      }
    })
  );
  // Every pin's outcome is settled here, after all reads: a denial takes the
  // place of the text, and what is neither read nor denied is unavailable.
  const deniedNow = await settledAccessOf(env, readerId, reader, pins);
  return pins.map((pin) => deniedNow(pin) ?? results.get(pin) ?? "unavailable");
};
