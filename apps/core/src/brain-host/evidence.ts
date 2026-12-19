import { currentReadMax } from "@grasp-os/brain/contract";
import type {
  Brain,
  ContestedCursor,
  MemoriesCursor,
  Memory,
  MemoryId,
  Reader,
} from "@grasp-os/brain/contract";
import { firstLineOf } from "@grasp-os/shared/brain-sources";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";

import { chunks } from "../db/d1.ts";
import {
  checkedInParts,
  readableMemoriesAs,
  readableVersionsAs,
  versionKeyOf,
} from "./access.ts";
import { readerOf } from "./readers.ts";
import type { Withhold } from "./recall.ts";
import { recallOwnedAs } from "./recall.ts";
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
  offset: null;
  length: null;
  digest: string;
  contested: boolean;
}

export type Pin = Passage | MemoryPin;
export interface Evidence {
  title?: string;
  pin: Pin;
  text: string;
}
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
  source: string,
  title: string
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
      title,
    };
  }
  const text = source.slice(pin.offset, pin.offset + pin.length);
  return text.length === pin.length && (await sha256Hex(text)) === pin.digest
    ? { pin, text, title }
    : "changed";
};

// A contested fact can have more sides than listContested returns. Match
// the attribute on this entity, not just the first page of side IDs.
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
  const contested = new Set<string>();
  let cursor: ContestedCursor | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page supplies the next cursor
    const page = await store.listContested({
      reader,
      entity,
      ...(cursor && { after: cursor }),
    });
    for (const fact of page.facts) {
      contested.add(fact.attribute);
    }
    cursor = page.next;
  } while (cursor);
  return { found, contested };
};

const memoryOf = async (
  pin: MemoryPin,
  memory: Memory,
  contested: ReadonlySet<string>
): Promise<Result> => {
  if (
    (memory.source && versionKeyOf(memory.source)) !==
      (pin.source && versionOf(pin.source)) ||
    (memory.attribute !== null && contested.has(memory.attribute)) !==
      pin.contested ||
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

const accessOf = async (
  env: Env,
  readerId: string,
  reader: Reader,
  pins: readonly Candidate[],
  withhold: Withhold
) => {
  const store = brain(env);
  const refs = pins.flatMap(({ source }) => (source === null ? [] : [source]));
  const keys = [...new Set(refs.map(({ source }) => sourceKeyOf(source)))];
  const places = pins.flatMap(({ memoryId }) =>
    memoryId === null ? [] : [{ store: "shared" as const, memory: memoryId }]
  );

  // Keep independent checks separate. A failed store read must not hide a
  // known withdrawal, or turn a temporary outage into permanent erasure.
  const [withheld, readable, current, memories] = await Promise.all([
    withhold.of(keys).catch(unavailable),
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
  ]);

  const allowed = readable && new Set(readable.map(versionOf));
  const live =
    current && new Map(current.map(({ source, version }) => [source, version]));
  const about =
    memories &&
    new Map(memories.map(({ memory, about: entity }) => [memory, entity]));
  const memoryFailure = ({ memoryId }: Candidate): Failure | undefined => {
    if (memoryId === null) {
      return undefined;
    }
    if (!about) {
      return "unavailable";
    }
    return about.has(memoryId) ? undefined : "withdrawn";
  };
  const denied = (pin: Candidate): Failure | undefined => {
    const memory = memoryFailure(pin);
    if (pin.source === null) {
      return memory;
    }
    const key = sourceKeyOf(pin.source.source);
    if (withheld?.has(key) === true) {
      return "withdrawn";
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
    if (live && live.get(key) !== pin.source.version) {
      return "changed";
    }
    return withheld && allowed && live ? memory : "unavailable";
  };
  return { denied, about };
};

const candidatesOf = async (
  env: Env,
  readerId: string,
  question: string,
  withhold: Withhold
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
    "search",
    withhold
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
      async ({ source, memory, statement, contested }): Promise<MemoryPin> => ({
        kind: "memory",
        source,
        memoryId: memory,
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

/** Only a fresh question ranks. A pin is checked in place even when a
 * later search would no longer return it. Keep pack order across batches. */
export const companyEvidenceAs = async (
  env: Env,
  readerId: string,
  request: { question: string } | { pins: readonly Pin[] },
  withhold: Withhold
): Promise<Result[]> => {
  const pins =
    "pins" in request
      ? request.pins
      : await candidatesOf(env, readerId, request.question, withhold);
  const store = brain(env);
  const reader = await readerOf(env, readerId, "company");
  const { denied, about } = await accessOf(
    env,
    readerId,
    reader,
    pins,
    withhold
  );
  const results = new Map<Candidate, Result>();
  const missing: Candidate[] = [];
  const eligible = pins.filter((pin) => {
    const failure = denied(pin);
    if (failure) {
      results.set(pin, failure);
    }
    return !failure;
  });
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
    for (const key of sources) {
      if (!files.some((file) => file.source === key)) {
        missing.push(...(passages.get(key) ?? []));
      }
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
              ? await passageOf(pin, text, firstLineOf(file.text))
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
      const page = await memoriesOf(
        store,
        reader,
        entity,
        new Set(group.map((pin) => pin.memoryId))
      ).catch(unavailable);
      if (page) {
        await Promise.all(
          group.map(async (pin) => {
            const memory = page.found.get(pin.memoryId);
            if (memory) {
              results.set(pin, await memoryOf(pin, memory, page.contested));
            } else {
              missing.push(pin);
            }
          })
        );
      }
    })
  );
  // An erasure can land after the access check. A missing file by itself
  // proves no withdrawal, nor does an ended (still readable) memory.
  if (missing.length > 0) {
    const latest = await accessOf(env, readerId, reader, missing, withhold);
    for (const pin of missing) {
      results.set(
        pin,
        latest.denied(pin) ??
          (pin.kind === "memory" ? "changed" : "unavailable")
      );
    }
  }
  return pins.map((pin) => results.get(pin) ?? "unavailable");
};
