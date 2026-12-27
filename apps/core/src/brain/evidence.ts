import { searchedPartsOf } from "@grasp-os/brain";
import { currentReadMax } from "@grasp-os/brain/contract";
import type {
  Brain,
  MemoriesCursor,
  Memory,
  MemoryId,
  Reader,
} from "@grasp-os/brain/contract";
import { firstLineOf } from "@grasp-os/shared/brain-sources";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { stripIgnorables } from "@grasp-os/shared/visible-text";

import { chunks } from "../db/d1.ts";
import {
  checkedInParts,
  erasedForGoodAs,
  readableMemoriesAs,
  readableVersionsAs,
  recalledMemoryPin,
  versionKeyOf,
} from "./access.ts";
import type { HistoryRead, MemoryBasis, PinnedMemory } from "./access.ts";
import { readerOf } from "./readers.ts";
import { pinnedPlacementKey } from "./recall-contract.ts";
import type { Recall } from "./recall-contract.ts";
import { recallCompanyWithReaderAs } from "./recall.ts";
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

/** Personal data: it can hold the user ID of whoever said it, and card IDs.
 * It must be deleted with its draft, and whoever stores drafts must delete
 * both when the draft's owner is erased or leaves: no check here does. */
interface MemoryPin {
  kind: "memory";
  source: SourceVersionRef | null;
  position: null;
  memoryId: MemoryId;
  /** What it rests on besides `source`, with the cards it was on for this
   * reader: what the erasure ledger tells an erased memory by. */
  basis: Omit<MemoryBasis, "source">;
  offset: null;
  length: null;
  digest: string;
  contested: boolean;
}

/** Comes only from core's own storage, never from a model or a client: its
 * outcome is for core alone, as `erasedForGoodAs` is. */
export type Pin = Passage | MemoryPin;
export interface Evidence {
  /** The first visible line of a passage's document, when it has one. */
  title?: string;
  /** Whom or what a memory is about, by a name that memory itself gave. */
  about?: string;
  pin: Pin;
  text: string;
}
/**
 * What a pin still stands for, to this reader now:
 * - "current": it says the same, and its text comes with it.
 * - "changed": they can read it, but it no longer says the same.
 * - "withdrawn": they can't read it now, for a while or for good.
 * - "erased": the erasure ledger names it, for good. Nobody need have chosen
 *   that. A sync also lets go of a file that lives on: one that moved between
 *   two picked places, and came back under a new key; one whose place is
 *   picked no more; and one edited into something the Brain can't take.
 * - "unavailable": it couldn't be told; ask again.
 * What was made from it may be deleted on "erased" alone, and only where it
 * can be made again. On any other but "current" it is kept, and not used.
 */
export type Check =
  | "current"
  | "changed"
  | "withdrawn"
  | "erased"
  | "unavailable";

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
      ...(title !== "" && { title }),
    };
  }
  const text = source.slice(pin.offset, pin.offset + pin.length);
  return text.length === pin.length && (await sha256Hex(text)) === pin.digest
    ? { pin, text, ...(title !== "" && { title }) }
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

/** What each of `pins`, on the cards `about` names, says to `reader` now. */
const memoryResultsOf = async (
  store: Brain,
  reader: Reader,
  pins: readonly MemoryPin[],
  about: ReadonlyMap<string, string> | undefined
): Promise<Map<Candidate, Result>> => {
  const results = new Map<Candidate, Result>();
  const byEntity = Map.groupBy(pins, (pin) => about?.get(pin.memoryId));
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
  return results;
};

/**
 * Text as whoever writes from it or checks it reads it. The characters
 * nobody sees go: they could tell a model what its reviewer can't read. A
 * pin's digest is of the text with them, as the store has it.
 */
const legible = (text: string) => stripIgnorables(text, "emoji");

const pinAccessOf = async (
  env: Env,
  readerId: string,
  reader: Reader,
  pins: readonly Candidate[]
) => {
  const store = brain(env);
  // Every check below is of this one reader. It keeps no verdict.
  const history: HistoryRead = {
    readers: new Map([["company", Promise.resolve(reader)]]),
    epochs: new Map(),
    revocable: [],
    previous: undefined,
    next: { versions: new Map(), memories: new Map() },
  };
  const refs = pins.flatMap(({ source }) => (source === null ? [] : [source]));
  const keys = [...new Set(refs.map(({ source }) => sourceKeyOf(source)))];
  const memoryPins = pins.filter((pin) => pin.kind === "memory");
  const places = memoryPins.map(({ memoryId }) => ({
    store: "shared" as const,
    memory: memoryId,
  }));
  const placed = memoryPins.map(({ memoryId, basis: { about, object } }) => ({
    store: "shared" as const,
    memory: memoryId,
    placement: { about, object },
  }));

  // Keep independent checks separate: a failed one settles only its own pins.
  const [withheld, readable, current, memories, inPlace] = await Promise.all([
    recordAccess(env).withheld(keys, "retry").catch(unavailable),
    readableVersionsAs(env, readerId, refs, {
      reach: "company",
      history,
    }).catch(unavailable),
    checkedInParts(
      keys,
      async (sources) => await store.currentVersionRefs({ reader, sources })
    ).catch(unavailable),
    readableMemoriesAs(env, readerId, places, {
      reach: "company",
      history,
    }).catch(unavailable),
    readableMemoriesAs(env, readerId, placed, {
      reach: "company",
      history,
    }).catch(unavailable),
  ]);

  const allowed = readable && new Set(readable.map(versionOf));
  const live =
    current && new Map(current.map(({ source, version }) => [source, version]));
  const about =
    memories &&
    new Map(memories.map(({ memory, about: entity }) => [memory, entity]));
  const names =
    memories &&
    new Map(
      memories.flatMap(({ memory, aboutName }) =>
        aboutName === null ? [] : [[memory, aboutName] as const]
      )
    );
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
    // Core withholds a record while the store still owes it, and the store
    // omits every record when its own D1 read fails: neither says the
    // reader lost it.
    const record = pin.source.source.producer === "record";
    if (record && withheld?.has(key) !== false) {
      return "unavailable";
    }
    if (
      allowed?.has(versionOf(pin.source)) === false ||
      live?.has(key) === false
    ) {
      return record ? "unavailable" : "withdrawn";
    }
    // "changed" says they can read it, which only a full answer tells.
    if (!withheld || !allowed || !live) {
      return "unavailable";
    }
    // The store judges a memory's quote against each new version of its
    // source, in the transaction that adds it. An edit that keeps the
    // quote keeps the memory current.
    return pin.kind === "passage" && live.get(key) !== pin.source.version
      ? "changed"
      : memory;
  };
  return { denied, about, names };
};

/** What is looked for, and as of when. */
type Sought = Pick<Recall, "question" | "meaning" | "asOf">;

const searched = async (
  env: Env,
  readerId: string,
  reader: Reader,
  request: Sought & Pick<Recall, "budget">
): Promise<{ candidates: Candidate[]; truncated: boolean }> => {
  const { pack, fromOwn } = await recallCompanyWithReaderAs(
    env,
    readerId,
    reader,
    request,
    { recordOutcome: false }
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
    pack.memories.map(async (memory): Promise<MemoryPin> => {
      const { writer, learnedAt, speaker, about, object } =
        recalledMemoryPin(memory).basis;
      return {
        kind: "memory",
        source: memory.source,
        memoryId: memory.memory,
        basis: { writer, learnedAt, speaker, about, object },
        position: null,
        offset: null,
        length: null,
        digest: await sha256Hex(memory.statement),
        contested: memory.contested,
      };
    })
  );
  return {
    candidates: [...passages, ...memories],
    truncated: pack.truncated,
  };
};

/** Whether `part` quotes some of the passage that `whole` gives more of. */
const holds = (whole: Candidate, part: Candidate): boolean =>
  "excerpt" in whole &&
  "excerpt" in part &&
  whole.position === part.position &&
  versionOf(whole.source) === versionOf(part.source) &&
  whole.excerpt.includes(part.excerpt);

/** What identifies a search candidate so later searches don't add the same one again. */
const candidateKey = (pin: Candidate): string =>
  pin.kind === "memory"
    ? `m:${pin.memoryId}`
    : JSON.stringify([
        "p",
        versionOf(pin.source),
        pin.position,
        "excerpt" in pin ? pin.excerpt : pin.digest,
      ]);

/** Whether one of `pins` is a memory from the passage's own source that says it word for word. */
const isRemembered = async (
  passage: PassageRequest & { excerpt: string },
  pins: readonly Candidate[]
): Promise<boolean> => {
  const version = versionOf(passage.source);
  const fromSource = pins.filter(
    (pin): pin is MemoryPin =>
      pin.kind === "memory" &&
      pin.source !== null &&
      versionOf(pin.source) === version
  );
  if (fromSource.length === 0) {
    return false;
  }
  const digest = await sha256Hex(passage.excerpt);
  return fromSource.some((pin) => pin.digest === digest);
};

/** Most tokens of what the first search finds, and of all the others together. */
const searchTokens = 4000;

/** Most searches after the first: a mail of loose words, which anyone can send, would take dozens. */
const laterSearches = 7;

/**
 * What a question finds, before what only its later words add: a search
 * counts its first ones alone. `meaning` is the whole question's.
 */
const candidatesOf = async (
  env: Env,
  readerId: string,
  reader: Reader,
  { question, meaning, asOf }: Sought
): Promise<Candidate[]> => {
  const searches = [
    question,
    ...searchedPartsOf(question).slice(1).slice(-laterSearches),
  ];
  const later = Math.floor(searchTokens / (searches.length - 1));
  const found = await Promise.all(
    searches.map(
      async (each, i) =>
        await searched(env, readerId, reader, {
          question: each,
          asOf,
          // The whole question's meaning covers its parts: one of each would
          // take the embedder from the people whose chats wait for it.
          meaning: i === 0 ? meaning : Promise.resolve({}),
          budget: { tokens: i === 0 ? searchTokens : later },
        })
    )
  );
  const seen = new Map<string, Candidate>();
  const fromFirst = new Set<Candidate>();
  for (const [at, { candidates }] of found.entries()) {
    for (const pin of candidates) {
      const key = candidateKey(pin);
      if (!seen.has(key)) {
        seen.set(key, pin);
        if (at === 0) {
          fromFirst.add(pin);
        }
      }
    }
  }
  const pins = [...seen.values()];
  // A search with less room quotes a passage that another gave whole.
  const whole = pins.filter(
    (pin) => !pins.some((other) => other !== pin && holds(other, pin))
  );
  // Nor does a later search add the text of a fact that is there as a memory.
  const repeated =
    found.length <= 1
      ? []
      : await Promise.all(
          whole.map(
            async (pin) =>
              "excerpt" in pin &&
              !fromFirst.has(pin) &&
              (await isRemembered(pin, whole))
          )
        );
  const kept = whole.filter((_, at) => repeated[at] !== true);
  try {
    await brain(env).noteRecallOutcome({
      empty: kept.length === 0,
      truncated: found.some(({ truncated }) => truncated),
    });
  } catch {
    log.warn("brain.recall.outcome_failed", {});
  }
  return kept;
};

/** A memory `readCompanyEvidence` found, as the erasure ledger and a chat's history name it. */
export const ledgerPinOf = ({
  memoryId,
  source,
  basis,
}: MemoryPin): PinnedMemory => ({
  store: "shared",
  memory: memoryId,
  basis: { ...basis, source: source?.source ?? null },
});

/**
 * How each of `pins` stands once everything is read, for `readerId` as they
 * are then. What access denies is asked of the erasure ledger, which tells an
 * erasure from a store that lacks a source for now. It answers nothing while
 * a restore runs: what isn't readable then is "unavailable".
 */
const settledAccessOf = async (
  env: Env,
  readerId: string,
  pins: readonly Candidate[]
): Promise<(pin: Candidate) => Failure | undefined> => {
  const reader = await readerOf(env, readerId, "company");
  const { denied } = await pinAccessOf(env, readerId, reader, pins);
  const refused = pins.filter((pin) => denied(pin) !== undefined);
  const ledger = await erasedForGoodAs(
    env,
    readerId,
    {
      sources: refused.flatMap(({ source }) => source?.source ?? []),
      memories: refused.flatMap((pin) =>
        pin.kind === "memory" ? [ledgerPinOf(pin)] : []
      ),
    },
    { reach: "company" }
  ).catch(unavailable);
  const sources = new Set(ledger?.sources.map(sourceKeyOf));
  const memories = new Set(
    ledger?.memories.map((place) => pinnedPlacementKey(place, place))
  );
  const erased = (pin: Candidate) =>
    (pin.source !== null && sources.has(sourceKeyOf(pin.source.source))) ||
    (pin.kind === "memory" &&
      memories.has(pinnedPlacementKey(ledgerPinOf(pin), pin.basis)));
  return (pin) => {
    const failure = denied(pin);
    if (failure && erased(pin)) {
      return "erased";
    }
    return failure && !ledger ? "unavailable" : failure;
  };
};

/** Only a fresh question ranks. A pin is checked in place even when a
 * later search would no longer return it. Keep pack order across batches. */
export const companyEvidenceAs = async (
  env: Env,
  readerId: string,
  request: Sought | { pins: readonly Pin[] }
): Promise<Result[]> => {
  const reader = await readerOf(env, readerId, "company");
  const pins =
    "pins" in request
      ? request.pins
      : await candidatesOf(env, readerId, reader, request);
  const store = brain(env);
  const remembered = async () => {
    const memoryPins = pins.filter((pin) => pin.kind === "memory");
    if (memoryPins.length === 0) {
      return {
        memories: new Map<Candidate, Result>(),
        names: undefined,
      };
    }
    const { denied, about, names } = await pinAccessOf(
      env,
      readerId,
      reader,
      memoryPins
    );
    const eligible = memoryPins.filter((pin) => denied(pin) === undefined);
    const memories = await memoryResultsOf(store, reader, eligible, about);
    return { memories, names };
  };
  // The store itself gives the reader no text they may not read.
  const passagesOf = async () => {
    const results = new Map<Candidate, Result>();
    const passages = Map.groupBy(
      pins.filter((pin) => pin.kind === "passage"),
      (pin) => sourceKeyOf(pin.source.source)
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
        const title = firstLineOf(legible(file.text));
        const group = passages.get(file.source) ?? [];
        // oxlint-disable-next-line no-await-in-loop -- digest slices before releasing the file
        await Promise.all(
          group.map(async (pin) => {
            results.set(
              pin,
              file.version === pin.source.version
                ? await passageOf(pin, text, title)
                : "changed"
            );
          })
        );
      }
    }
    return results;
  };
  const [results, { memories, names }] = await Promise.all([
    passagesOf(),
    remembered(),
  ]);
  // Every pin's outcome is settled here, after all reads: a denial takes the
  // place of the text, and what is neither read nor denied is unavailable.
  const deniedNow = await settledAccessOf(env, readerId, pins);
  return pins.map((pin) => {
    const result =
      deniedNow(pin) ?? results.get(pin) ?? memories.get(pin) ?? "unavailable";
    if (typeof result === "string") {
      return result;
    }
    const { title, text } = result;
    const rawName =
      pin.kind === "memory" ? names?.get(pin.memoryId) : undefined;
    const subject = rawName === undefined ? "" : legible(rawName).trim();
    return {
      pin: result.pin,
      text: legible(text),
      ...(title !== undefined && title !== "" && { title }),
      ...(subject !== "" && { about: subject }),
    };
  });
};

/**
 * What `companyEvidenceAs` says of each of `pins`, for whoever needs none of
 * their text: no source's file is read. In normal operation a version's number
 * names one text for good (`record` in the Brain's sources.ts), so a passage
 * of the version that is current and readable still says what it was pinned
 * with. What only its file tells goes unsaid: that the file itself is lost, or
 * that a Brain restore from an older export reused a version number for new
 * text (the full read when opening the draft still checks the digest).
 */
export const companyEvidenceStatesAs = async (
  env: Env,
  readerId: string,
  pins: readonly Pin[]
): Promise<Check[]> => {
  const memoryPins = pins.filter((pin) => pin.kind === "memory");
  let memories: ReadonlyMap<Candidate, Result> = new Map();
  if (memoryPins.length > 0) {
    const reader = await readerOf(env, readerId, "company");
    const { denied, about } = await pinAccessOf(
      env,
      readerId,
      reader,
      memoryPins
    );
    memories = await memoryResultsOf(
      brain(env),
      reader,
      memoryPins.filter((pin) => denied(pin) === undefined),
      about
    );
  }
  // After every read, as above: a denial takes the place of what was read.
  const deniedNow = await settledAccessOf(env, readerId, pins);
  return pins.map((pin) => {
    const failure = deniedNow(pin);
    if (failure !== undefined || pin.kind === "passage") {
      return failure ?? "current";
    }
    const result = memories.get(pin) ?? "unavailable";
    return typeof result === "string" ? result : "current";
  });
};
