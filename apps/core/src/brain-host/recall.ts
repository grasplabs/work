import {
  canUseMeaning,
  foundNothing,
  packAcross,
} from "@grasp-os/brain/across";
import { packItemTokens, packMemoryTokens } from "@grasp-os/brain/contract";
import type {
  Brain,
  EntityId,
  ErasedMemory,
  Finding,
  FoundMemory,
  Memory,
  Pack,
  Reader,
  RecallRequest,
} from "@grasp-os/brain/contract";
import { shippedModel } from "@grasp-os/embed/model-files";
import { log } from "@grasp-os/shared/log";

import { recordAccess, recordPrefix } from "../brain-record-access.ts";
import { questionVectorOf } from "../embedder.ts";
import { memoryPin, recalledMemoryPin, withheldSources } from "./access.ts";
import type { PinnedMemory } from "./access.ts";
import { entityNamesOf, sharedEntityRefPrefix } from "./memories.ts";
import { standingMemoriesOf } from "./memory-listing.ts";
import { memberGroupsOf, readerFor } from "./readers.ts";
import type { Reach, ReaderEnv } from "./readers.ts";
import {
  pinnedPlacementKey,
  questionSchema,
  saidOf,
} from "./recall-contract.ts";
import type {
  MemoryStore,
  Recall,
  RecalledItem,
  RecalledMemory,
  RecalledPack,
  RecalledPassages,
} from "./recall-contract.ts";
import { sourceKeyOf, sourceRefOf, versionRefOf } from "./source-keys.ts";
import { brain, ownBrainOf } from "./stores.ts";
import type { BrainEnv } from "./stores.ts";
import { checked } from "./validation.ts";

type RecallEnv = BrainEnv &
  ReaderEnv &
  Pick<Env, "EMBEDDER" | "MODEL_FILES" | "RUNTIME_PROFILE">;
type Membership = ReturnType<typeof memberGroupsOf>;

/** Whether `vector` is one the Brain takes: finite numbers, not all zero. */
const isUsableVector = (vector: readonly number[]): boolean =>
  vector.length > 0 &&
  vector.every((value) => Number.isFinite(value)) &&
  vector.some((value) => value !== 0);

/**
 * `question`'s vector by core's question embedder, for the Brain to
 * search by meaning too. Without a telling word or an exact part the
 * Brain ignores a vector (`find`), though it still looks up entities
 * such as Will in "Who is Will?". If the embedder fails to give a usable
 * vector in time, the Brain counts the reason for staff and recall goes
 * ahead by words and exact parts. No log names the question or the person.
 */
export const meaningOf = async (
  env: Pick<
    Env,
    | "EMBEDDER"
    | "MODEL_FILES"
    | "DURABLE_OBJECT_JURISDICTION"
    | "RUNTIME_PROFILE"
  >,
  question: string
): Promise<Pick<RecallRequest, "meaning" | "withoutMeaning">> => {
  if (!canUseMeaning(question)) {
    return {};
  }
  const embedded = await questionVectorOf(env, question);
  if (embedded.kind === "vector" && isUsableVector(embedded.vector)) {
    // With the floor measured for the model core ships, the one that
    // embeds its questions and passages.
    return {
      meaning: {
        model: embedded.model,
        vector: embedded.vector,
        floor: shippedModel.meaningFloor,
      },
    };
  }
  if (embedded.kind === "files_missing") {
    // Every recall goes so until the files are there. A deployment without
    // them fails its probe, so a warning per recall would say nothing new.
    // Staff still count each one.
    return { withoutMeaning: "failed" };
  }
  const reason = embedded.kind === "none" ? embedded.reason : "unusable";
  log.warn("brain.recall.without_meaning", { reason });
  return { withoutMeaning: reason };
};

/**
 * What a recall reads as: the person, with their own store (`person`),
 * only with `personal` and not `company`: where its answer reaches them
 * alone; their teams; or the company.
 */
const reachOf = ({ personal, company = false }: Recall): Reach => {
  if (company) {
    return "company";
  }
  return personal ? "person" : "teams";
};

/**
 * The Brain's request of a recall by the member `personId`, as core counts
 * them now: the question checked as the Brain checks it before the
 * embedder sees any of it, and embedded while their reader is read. With
 * `personal`, as the person (`person`: their own store too); without, as
 * their teams (a reader with no person: no `owner` source matches); with
 * `company`, as the company and, of `teams`, those they are in now.
 */
const recallRequestAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall,
  sources: "search" | "automatic" | "sdk",
  membership?: Membership
): Promise<{ request: RecallRequest; company?: Reader }> => {
  const { question: asked, budget, asOf, teams } = recall;
  // Code can never ask for memories or have them affect its budget.
  const only = sources === "sdk" ? "passages" : recall.only;
  const question = checked(questionSchema, asked);
  const reach = reachOf(recall);
  const [member, meaning] = await Promise.all([
    membership ??
      memberGroupsOf(env, personId, sources === "sdk" ? "sdk" : reach),
    asOf === undefined ? meaningOf(env, question) : {},
  ]);
  const reader = readerFor(member, reach, teams);
  const company =
    sources === "automatic" && reach === "person"
      ? readerFor(member, "company")
      : undefined;
  return {
    ...(company && { company }),
    request: {
      question,
      ...(sources === "automatic" && { mode: sources }),
      reader,
      budget,
      ...(only === undefined ? {} : { only }),
      ...(asOf === undefined ? {} : { asOf }),
      ...meaning,
    },
  };
};

/**
 * What a recall's stores found (`findingsOf`): the shared store's, then
 * the reader's own when the reader names them.
 */
type Findings =
  | readonly [shared: SharedFinding]
  | readonly [shared: SharedFinding, own: OwnFinding];

type SharedFinding = Finding & {
  omittedFacts?: ReadonlyMap<string, string>;
  lateRivals?: ReadonlySet<string>;
};

/**
 * What the reader's own store found, with, of each subject of it linked
 * to a shared one, the shared memories its corrections corrected, which
 * it stands on (`unstandingOf`): pinned with what links it (`linkPins`).
 */
type OwnFinding = Finding & CheckedLinks;

/** `items` of a pack, each citing its source as its producer named it. */
const recalledItems = (items: Pack["items"]): RecalledItem[] =>
  items.map(({ source, ...item }) => ({
    source: sourceRefOf(source),
    ...item,
  }));

/**
 * The store each memory `findings` found is in (`findingsOf`: the shared
 * store's first, then the reader's own), by id.
 */
const storesOf = (findings: readonly Finding[]): Map<string, MemoryStore> =>
  new Map(
    findings.flatMap(({ memories }, at) =>
      Object.values(memories)
        .flat()
        .map(({ id }) => [id, at === 0 ? "shared" : "own"] as const)
    )
  );

/**
 * What a pack hands over, as one comparable value: each item's citation,
 * text and how it was found, the memories by id, the contested facts, the
 * words it says were not found and whether it was cut short. Include
 * semantic matches and revision dates as the model sees them.
 */
const handedOver = ({
  items,
  memories,
  contested,
  notFound,
  truncated,
}: Pack): string =>
  JSON.stringify([
    items.map(({ source, version, position, text, found }) => [
      source,
      version,
      position,
      text,
      found,
    ]),
    memories.map(({ memory, found, supersededBy, supersededAt }) => [
      memory,
      found === "meaning",
      supersededBy,
      supersededAt,
    ]),
    contested.map(({ about, attribute, memories: sides }) => [
      about,
      attribute,
      sides,
    ]),
    notFound,
    truncated,
  ]);

/**
 * Whether `pack`, packed from `findings`, hands over anything else than
 * the pack of the shared store's finding alone would: an item or memory
 * of the reader's own store, the same items in another order (an own
 * passage the budget left out still took a rank), or only a word it found
 * that is then not said not found, or a passage of it the budget left
 * out. Built again in memory from what was found, with no other read. An
 * own match that changes nothing handed over (one ranked past what a way
 * lists, say) gives nothing only the person may read.
 */
const differsByOwn = (
  { question, budget }: RecallRequest,
  [shared, own]: Findings,
  pack: Pack,
  original?: Original
): boolean =>
  ((own !== undefined && !foundNothing(own)) ||
    (original?.findings[1] !== undefined &&
      !foundNothing(original.findings[1]))) &&
  handedOver(pack) !==
    handedOver(
      packAcross(
        question,
        budget.tokens,
        [shared],
        original && {
          question: original.question,
          findings: [original.findings[0]],
        }
      )
    );

const factKeyOf = ({ about, attribute }: Pick<Memory, "about" | "attribute">) =>
  JSON.stringify([about, attribute]);

const includeCounterparts = (
  kept: Finding["memories"],
  counterparts: FoundMemory[]
) => {
  // Keep the company's placement for handover. Group disputes by the
  // subject the person's correction actually links to, even when only
  // their team knows that two company cards name the same person.
  const subjects = new Map(counterparts.map((hit) => [hit.id, hit]));
  const seen = new Set<string>();
  for (const hit of Object.values(kept).flat()) {
    seen.add(hit.id);
    const counterpart = subjects.get(hit.id);
    if (counterpart) {
      hit.contested ||= counterpart.contested;
      if (counterpart.about !== hit.about) {
        hit.linkedAbout = counterpart.about;
      }
    }
  }
  for (const hit of counterparts) {
    if (!seen.has(hit.id)) {
      kept.rivals.push(hit);
      seen.add(hit.id);
    }
  }
};

const matchedMemories = ({ memories }: Finding) =>
  Object.values(memories).flat();

// A name can link the correction in one question while its words
// independently match the other. Withhold the personal fact in both,
// unless either search still supplies the missing shared report.
const correctionsWithoutRivals = (found: Findings, other?: Findings) => {
  const searches = other ? [found, other] : [found];
  const missing = new Map(
    searches.flatMap(([shared]) => [...(shared.omittedFacts ?? [])])
  );
  const excluded = new Set<string>();
  if (missing.size === 0) {
    return excluded;
  }
  for (const [shared] of searches) {
    for (const { id } of matchedMemories(shared)) {
      missing.delete(id);
    }
  }
  const facts = new Set(missing.values());
  for (const hit of searches.flatMap(([, own]) =>
    own ? matchedMemories(own) : []
  )) {
    if (
      hit.linkedAbout !== undefined &&
      facts.has(factKeyOf({ about: hit.linkedAbout, attribute: hit.attribute }))
    ) {
      excluded.add(factKeyOf(hit));
    }
  }
  return excluded;
};

const withoutCorrections = (
  found: Findings,
  excluded: ReadonlySet<string>
): Findings => {
  const [shared, own] = found;
  if (!own || excluded.size === 0) {
    return found;
  }
  const keep = (hit: FoundMemory) => !excluded.has(factKeyOf(hit));
  const { words, meaning, entities, rivals } = own.memories;
  return [
    shared,
    {
      ...own,
      memories: {
        words: words.filter(keep),
        meaning: meaning.filter(keep),
        entities: entities.filter(keep),
        rivals: rivals.filter(keep),
      },
    },
  ];
};

/**
 * Check each private anchor independently. Losing the shared fact behind a
 * correction must not withhold an explicit note on that person. Keep the
 * checked fact with its correction for replay (memory-listing.ts
 * `standingMemoriesOf`).
 */
interface CheckedLinks {
  withheld: Set<EntityId>;
  standing: Map<EntityId, readonly ErasedMemory[]>;
}

const unstandingOf = async (
  env: BrainEnv,
  own: Brain,
  reader: Reader,
  finding: Finding
): Promise<CheckedLinks> => {
  const linked = finding.subjects.flatMap(({ entity, linked: shared }) =>
    shared === null ? [] : [{ entity, shared }]
  );
  const judged = await Promise.all(
    linked.map(async ({ entity, shared }) => {
      const { identifiers } = await entityNamesOf(own, reader, entity, {
        forgotten: true,
      });
      return {
        entity,
        kept: await standingMemoriesOf(env, reader, shared, identifiers),
      };
    })
  );
  return {
    withheld: new Set(
      judged.flatMap(({ entity, kept }) => (kept === undefined ? [entity] : []))
    ),
    standing: new Map(
      judged.flatMap(({ entity, kept }) =>
        kept === undefined ? [] : [[entity, kept] as const]
      )
    ),
  };
};

/**
 * `finding`, of the reader's own store, with no subject linked to a shared
 * one it stands for no more (`unstandingOf`): none of its memories found
 * along the entities a question names, by meaning or as a rival, which
 * that link may have reached, nor linked to the shared subject. Those
 * its own words find are still found, as theirs, named by no shared
 * entity. With what each that stands rests on (`OwnFinding`).
 */
const withheldLinks = (
  finding: Finding,
  { withheld, standing }: CheckedLinks
): OwnFinding => {
  if (withheld.size === 0) {
    return { ...finding, standing, withheld };
  }
  const stands = ({ about, object }: Pick<FoundMemory, "about" | "object">) =>
    !withheld.has(about) && (object === null || !withheld.has(object));
  const kept = (memory: FoundMemory) =>
    stands(memory) && (memory.via?.every(stands) ?? true);
  const unlinked = (memory: FoundMemory): FoundMemory => {
    if (!withheld.has(memory.about)) {
      return memory;
    }
    const { linkedAbout: _linked, ...rest } = memory;
    return rest;
  };
  return {
    ...finding,
    standing,
    withheld,
    subjects: finding.subjects.map((subject) =>
      withheld.has(subject.entity) ? { ...subject, linked: null } : subject
    ),
    memories: {
      words: finding.memories.words.map(unlinked),
      meaning: finding.memories.meaning.filter(kept),
      entities: finding.memories.entities.filter(kept),
      rivals: finding.memories.rivals.filter(kept),
    },
  };
};

/**
 * What every store `request`'s reader may read from finds for it: the shared
 * store, and their own when the reader names them (`ownBrainOf`), the
 * shared store first, as ties go to the store given first.
 */
const findingsOf = async (
  env: BrainEnv,
  request: RecallRequest,
  shared: Finding,
  standalone: Finding | undefined,
  own: Brain | undefined,
  company?: Reader
): Promise<Findings> => {
  const store = brain(env);
  if (!own || !standalone) {
    return [shared];
  }
  // Only a subject the reader actually named, as visible in this search.
  // Never send a name to the personal store or resolve a link by spelling.
  const { otherSubjects } = shared;
  const ranked = shared.subjects.map(({ entity }) => entity);
  // Linked seeds can displace an entire path at the memory limit. Rank
  // the combined walk once, retaining the independent passage search.
  const findOwn = async (others: EntityId[]) => {
    const { withoutMeaning: _missing, ...search } = request;
    const linked = await own.find({
      ...search,
      ...(request.mode === "automatic" && { withSnapshot: true as const }),
      linkedMemories: true,
      links: { prefix: sharedEntityRefPrefix, ranked, others },
    });
    const { snapshot, ...passages } = standalone;
    const local: Finding = {
      ...passages,
      subjects: linked.subjects,
      memories: linked.memories,
    };
    if (snapshot && snapshot.epoch === linked.snapshot?.epoch) {
      local.snapshot = {
        epoch: snapshot.epoch,
        revocable: snapshot.revocable || linked.snapshot.revocable,
        revocableKeys: [
          ...new Set([
            ...snapshot.revocableKeys,
            ...linked.snapshot.revocableKeys,
          ]),
        ],
      };
    }
    const links = await unstandingOf(env, own, request.reader, local);
    return { local, links };
  };
  if (ranked.length === 0 && !otherSubjects) {
    return [
      shared,
      { ...standalone, standing: new Map(), withheld: new Set() },
    ];
  }
  const { local, links } = await findOwn(
    otherSubjects ? [...otherSubjects.witnesses.keys()] : []
  );
  if (!otherSubjects) {
    return [shared, withheldLinks(local, links)];
  }
  // One batch, bounded by the subjects of words hits and both ends
  // of ranked relations in the personal store. Only
  // shared ids go back to the shared store, never a personal fact.
  const subjects = new Map<string, string>();
  for (const { linked, entity } of local.subjects) {
    if (linked === null || links.withheld.has(entity)) {
      continue;
    }
    const memory = otherSubjects.witnesses.get(linked);
    if (memory !== undefined) {
      subjects.set(linked, memory);
    }
  }
  if (subjects.size > 0) {
    const extra = await store.counterparts({
      reader: request.reader,
      at: otherSubjects.at,
      ...(company && {
        companyGroups: company.groups,
        companyOnly: [...subjects.keys()].filter((id) =>
          otherSubjects.companyOnly.has(id)
        ),
      }),
      subjects: [...subjects],
    });
    shared.subjects.push(...extra.subjects);
    // These rivals were not part of the shared snapshot. Keep their
    // pairing separate so a later repack cannot expose just the correction.
    const linked = {
      ...shared,
      ...(extra.restrictedConfirmations && {
        restrictedConfirmations: new Set([
          ...(shared.restrictedConfirmations ?? []),
          ...extra.restrictedConfirmations,
        ]),
      }),
      ...(extra.restricted && {
        lateRivals: extra.restricted,
      }),
      memories: { ...shared.memories, rivals: [...shared.memories.rivals] },
    };
    includeCounterparts(linked.memories, extra.rivals);
    if (extra.subjects.length !== subjects.size) {
      // A witness disappeared between reads. Rebuild the walk from
      // verified seeds alone: even a distant hit may have depended on
      // the missing name or displaced an independent hit at the limit.
      const verified = await findOwn(
        extra.subjects.map(({ entity }) => entity)
      );
      return [linked, withheldLinks(verified.local, verified.links)];
    }
    return [linked, withheldLinks(local, links)];
  }
  return [shared, withheldLinks(local, links)];
};

/** `packed`, packed from `findings`, as a recall for `personId` hands it over. */
const recalledOf = (
  { items, memories, contested, notFound, truncated }: Pack,
  findings: Findings,
  personId: string,
  original?: Original
): RecalledPack => {
  const stores = storesOf(findings);
  const others = original && storesOf(original.findings);
  return {
    items: recalledItems(items),
    memories: memories.map((memory) => {
      const store = stores.get(memory.memory) ?? others?.get(memory.memory);
      // A packed memory is one a store found: never one of none.
      if (store === undefined) {
        throw new Error("A packed memory no store found");
      }
      return {
        ...memory,
        store,
        source: versionRefOf(memory.source),
        said: saidOf(memory, personId),
      };
    }),
    contested,
    notFound,
    truncated,
  };
};

interface Original {
  question: string;
  findings: Findings;
}

/** What a recall packed, and what it was packed from (`packedAs`). */
interface SearchResult {
  company?: Reader | undefined;
  request: RecallRequest;
  // A follow-up can supply a missing rival. Only paired findings count
  // toward ownership.
  found: Findings;
}

interface Packed extends SearchResult {
  pack: RecalledPack;
  findings: Findings;
  packed: Pack;
  original?: Original | undefined;
}

// Restricted evidence can affect trimming or displace support even
// when it misses the budget. Repack both snapshots from their own open
// candidates if no independent restricted hit is handed over.
const citesRestricted = (pack: Pack, shared: SharedFinding) => {
  // A late rival only completes a correction. It cannot admit itself.
  if (
    pack.memories.some(
      (hit) =>
        shared.restrictedMemories?.has(hit.memory) === true &&
        (hit.found !== "contested" ||
          shared.lateRivals?.has(hit.memory) !== true)
    )
  ) {
    return true;
  }
  const rows = shared.restrictedRows;
  if (!rows) {
    return false;
  }
  return [
    ...shared.words,
    ...shared.meaning,
    ...shared.exact,
    ...shared.stopWords,
  ].some(
    (hit) =>
      rows.has(hit.row) &&
      pack.items.some(
        (item) =>
          item.source === hit.source &&
          item.version === hit.version &&
          item.position === hit.position
      )
  );
};

const hasEvidence = (pack: Pack) =>
  pack.items.length > 0 || pack.memories.length > 0;

const hasRestrictedMatch = (shared: SharedFinding) =>
  [
    ...shared.memories.words,
    ...shared.memories.meaning,
    ...shared.memories.entities,
  ].some(
    (hit) =>
      shared.restrictedMemories?.has(hit.id) === true &&
      shared.lateRivals?.has(hit.id) !== true
  ) ||
  [
    ...shared.words,
    ...shared.meaning,
    ...shared.exact,
    ...shared.stopWords,
  ].some((hit) => shared.restrictedRows?.has(hit.row) === true);

const openFindings = (found: Findings): Findings => {
  const [shared, own] = found;
  const {
    restrictedRows,
    restrictedMemories,
    restrictedConfirmations,
    lateRivals,
    ...base
  } = shared;
  if (
    !restrictedRows &&
    !restrictedMemories &&
    !restrictedConfirmations &&
    !lateRivals
  ) {
    return found;
  }
  const open = (hit: { row: number }) => restrictedRows?.has(hit.row) !== true;
  const omittedFacts = new Map<string, string>();
  const openMemories = (hits: FoundMemory[]) =>
    hits.flatMap((hit) => {
      if (
        restrictedMemories?.has(hit.id) !== true &&
        lateRivals?.has(hit.id) !== true
      ) {
        return restrictedConfirmations?.has(hit.id) === true
          ? [{ ...hit, confirmed: null, confirmedByReader: false }]
          : [hit];
      }
      if (hit.supersededBy === undefined) {
        omittedFacts.set(hit.id, factKeyOf(hit));
      }
      return [];
    });
  const kept = {
    ...base,
    words: shared.words.filter(open),
    meaning: shared.meaning.filter(open),
    exact: shared.exact.filter(open),
    stopWords: shared.stopWords.filter(open),
    memories: {
      words: openMemories(shared.memories.words),
      meaning: openMemories(shared.memories.meaning),
      entities: openMemories(shared.memories.entities),
      rivals: openMemories(shared.memories.rivals),
    },
    omittedFacts,
  };
  return own ? [kept, own] : [kept];
};

// A rewrite can omit the name that exposed a withdrawn link. Apply
// either pass's failed standing checks to both before grouping rivals.
const withoutLostLinks = (pass: Findings, other?: Findings): Findings => {
  const [shared, own] = pass;
  const lost = other?.[1]?.withheld;
  return own && lost && lost.size > 0
    ? [
        shared,
        withheldLinks(own, {
          standing: own.standing,
          withheld: new Set([...own.withheld, ...lost]),
        }),
      ]
    : pass;
};

/** `found` packed for `request`. */
const packedFrom = (
  personId: string,
  {
    request,
    found,
    first,
    company,
  }: SearchResult & { first?: SearchResult | undefined },
  open = false
): Packed => {
  const available = open ? openFindings(found) : found;
  const previous = first && (open ? openFindings(first.found) : first.found);
  const latest = withoutLostLinks(available, previous);
  const earlier = previous && withoutLostLinks(previous, available);
  const excluded = correctionsWithoutRivals(latest, earlier);
  const findings = withoutCorrections(latest, excluded);
  const prior = earlier && withoutCorrections(earlier, excluded);
  const original = first &&
    prior && {
      question: first.request.question,
      findings: prior,
    };
  const packed = packAcross(
    request.question,
    request.budget.tokens,
    findings,
    original
  );
  if (
    !open &&
    [found[0], first?.found[0]].some(
      (hit) =>
        hit?.restrictedRows ??
        hit?.restrictedMemories ??
        hit?.restrictedConfirmations ??
        hit?.lateRivals
    ) &&
    !citesRestricted(packed, findings[0]) &&
    !(original && citesRestricted(packed, original.findings[0]))
  ) {
    const fallback = packedFrom(
      personId,
      { request, found, first, company },
      true
    );
    // Prefer company evidence that fits. If neither pack fits anything,
    // a still-present team match (including a private correction's other
    // side) owns the cut. Withheld evidence must never count toward it.
    if (
      !packed.truncated ||
      hasEvidence(packed) ||
      hasEvidence(fallback.packed) ||
      ![findings[0], original?.findings[0]].some(
        (hit) => hit !== undefined && hasRestrictedMatch(hit)
      )
    ) {
      return fallback;
    }
  }
  return {
    pack: recalledOf(packed, findings, personId, original),
    company,
    original,
    request,
    found,
    findings,
    packed,
  };
};

/** Count each completed search once, however many lookups it needed. */
const noteRecallOutcome = async (
  env: BrainEnv,
  { mode }: Pick<RecallRequest, "mode">,
  { items, memories, truncated }: Pack | RecalledPack
): Promise<void> => {
  try {
    await brain(env).noteRecallOutcome({
      mode,
      empty: items.length === 0 && memories.length === 0,
      truncated,
    });
  } catch {
    // A failed diagnostic must never discard a completed pack.
  }
};

const findAs = async (
  env: RecallEnv,
  { request, company }: Pick<SearchResult, "request" | "company">
): Promise<SearchResult> => {
  const snapshot = request.mode === "automatic" && {
    withSnapshot: true as const,
  };
  const store = brain(env);
  const own = ownBrainOf(env, request.reader);
  const [shared, standalone] = await Promise.all([
    store.find({
      ...request,
      // Revocable records still do not vote on automatic term frequencies.
      ...snapshot,
      ...(request.mode === "automatic" && { checked: [recordPrefix] }),
      ...(company && { companyGroups: company.groups }),
      ...(request.reader.person !== null && { links: "shared" as const }),
    }),
    own?.find({
      ...request,
      ...snapshot,
      links: { prefix: sharedEntityRefPrefix, ranked: [], others: [] },
    }),
  ]);
  const findings = await findingsOf(
    env,
    request,
    shared,
    standalone,
    own,
    company
  );
  return { request, company, found: findings };
};

const packedAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall,
  mode: "automatic" | "search" = "search"
): Promise<Packed> => {
  const asked = await recallRequestAs(env, personId, recall, mode);
  return packedFrom(personId, await findAs(env, asked));
};

const handedPlacements = (pack: RecalledPack) =>
  new Set(pack.memories.map((memory) => pinnedPlacementKey(memory, memory)));

/** Keep the first pin for each placement outside `seen`. */
const once = (pins: PinnedMemory[], seen = new Set<string>()) =>
  pins.filter((pin) => {
    const key = pinnedPlacementKey(pin, pin.basis);
    const fresh = !seen.has(key);
    seen.add(key);
    return fresh;
  });

/** Older memories can supply both the shared name and the personal
 * identifier linking a correction to it. Recheck both on replay
 * (`resting`), and the shared memories its corrections corrected, about
 * the entity they were corrected on (`standing`), as the link stands only
 * while each is still about it (`unstandingOf`). */
const linkPins = (
  [shared, own]: Findings,
  pack: RecalledPack
): { resting: PinnedMemory[]; standing: PinnedMemory[] } => {
  if (!own) {
    return { resting: [], standing: [] };
  }
  const personal = new Set<string>();
  const ownIds = new Set<string>();
  const include = ({ about, object }: Pick<Memory, "about" | "object">) => {
    personal.add(about);
    if (object !== null) {
      personal.add(object);
    }
  };
  for (const memory of pack.memories) {
    if (memory.store === "own") {
      ownIds.add(memory.memory);
      include(memory);
    }
  }
  const relations = Object.values(own.memories)
    .flat()
    .flatMap(({ id, via }) => (via && ownIds.has(id) ? via : []));
  for (const relation of relations) {
    include(relation);
  }
  const linkedSubjects = own.subjects.filter(
    ({ entity, linked }) => linked !== null && personal.has(entity)
  );
  const sharedIds = new Set(linkedSubjects.map(({ linked }) => linked));
  return {
    resting: once(
      [
        ...relations.map((relation) => memoryPin("own", relation)),
        ...linkedSubjects.map(({ evidence }) => memoryPin("own", evidence)),
        ...shared.subjects
          .filter(({ entity }) => sharedIds.has(entity))
          .map(({ evidence }) => memoryPin("shared", evidence)),
      ],
      handedPlacements(pack)
    ),
    // Pinned even when handed over too: a memory handed over is rechecked
    // as readable, while one a correction stands on must still be about
    // the entity it was corrected on (`readableMemoriesAt`, `about`).
    standing: once(
      linkedSubjects.flatMap(({ entity }) =>
        (own.standing.get(entity) ?? []).map((memory) =>
          memoryPin("shared", memory)
        )
      )
    ),
  };
};

/**
 * The pins of `each` (`linkPins`) as one for `pack`: each placement's first,
 * resting ones only where `pack` doesn't hand that placement over, standing
 * ones even where it does.
 */
const joinedPins = (
  pack: RecalledPack,
  ...each: ReturnType<typeof linkPins>[]
): ReturnType<typeof linkPins> => ({
  resting: once(
    each.flatMap(({ resting }) => resting),
    handedPlacements(pack)
  ),
  standing: once(each.flatMap(({ standing }) => standing)),
});

const pinsFor = (
  pack: RecalledPack,
  findings: Findings,
  original?: Original
) => {
  // A company hit can dispute a private correction only via a team
  // alias. Recheck that grouping even when a different memory supplied
  // the name and yet another was corrected.
  const subjects = new Map(
    pack.contested.flatMap(({ about, memories }) =>
      memories.map((id) => [id, about] as const)
    )
  );
  const disputed = pack.memories.flatMap((memory) => {
    const about = subjects.get(memory.memory);
    return memory.store === "shared" &&
      about !== undefined &&
      about !== memory.about
      ? [recalledMemoryPin({ ...memory, about })]
      : [];
  });
  return joinedPins(
    pack,
    linkPins(findings, pack),
    ...(original ? [linkPins(original.findings, pack)] : []),
    { resting: disputed, standing: [] }
  );
};

/**
 * `packedAs`'s pack, whether the person's own store made it differ
 * (`differsByOwn`) and the pins of the links it rests on (`linkPins`).
 */
const withOwnership = ({
  pack,
  request,
  findings,
  packed,
  original,
}: Packed) => ({
  pack,
  fromOwn: differsByOwn(request, findings, packed, original),
  ...pinsFor(pack, findings, original),
});

export type TurnPass = ReturnType<typeof withOwnership>;

const retains = (previous: Reader, next: Reader) => {
  const groups = new Set(next.groups);
  return previous.groups.every((group) => groups.has(group));
};

// A D1 withdrawal leaves the Brain epoch unchanged. Recheck every
// candidate that could have affected the literal ranking or term counts.
const stillAllowed = async (
  env: RecallEnv,
  personId: string,
  [shared, own]: Findings
) => {
  const records = shared.snapshot?.revocableKeys ?? [];
  const personal = own?.snapshot?.revocableKeys ?? [];
  const [lostRecords, lostPersonal] = await Promise.all([
    records.length > 0 ? recordAccess(env).withheld(records) : undefined,
    personal.length > 0
      ? withheldSources(env, personId, personal, "deny")
      : undefined,
  ]);
  return (lostRecords?.size ?? 0) === 0 && (lostPersonal?.size ?? 0) === 0;
};

const sameEpochs = (earlier: Findings, next: Findings) =>
  earlier.length === next.length &&
  earlier.every(
    (result, index) =>
      result?.snapshot !== undefined &&
      result.snapshot.epoch === next[index]?.snapshot?.epoch
  );

/**
 * Start a turn's search with current membership.
 * The follow-up search resolves membership again before reading.
 */
export const startTurnRecallAs = (
  env: RecallEnv,
  personId: string,
  {
    question,
    budget,
    personal,
  }: Pick<Recall, "question" | "budget" | "personal">
) => {
  const scope = { personal, company: !personal };
  const first = packedAs(
    env,
    personId,
    { ...scope, question, budget },
    "automatic"
  );
  const firstPass = async () => withOwnership(await first);
  return {
    first: firstPass(),
    // Only the turn knows which pack survived both passes and withdrawals.
    noteOutcome: async (pack: RecalledPack) => {
      await noteRecallOutcome(env, { mode: "automatic" }, pack);
    },
    // Check access before deciding whether even a failed second search
    // can fall back to the first. A lost group can affect rivals, pins
    // and coverage as well as the excerpts that made it into the pack.
    prepareNext: async (query: string) => {
      const prior = await first;
      const reach = personal ? "person" : "company";
      const refreshed = memberGroupsOf(env, personId, reach);
      const current = await refreshed;
      // A connection can remain readable through a team while losing
      // the company scope that admitted a weak match.
      const keepFirst =
        retains(prior.request.reader, readerFor(current, reach)) &&
        (!prior.company ||
          retains(prior.company, readerFor(current, "company")));
      // D1 can revoke a record or run without changing either store.
      // Only a pass that encountered such candidates needs another read.
      // Reuse the vector and let each store authorize before ranking.
      const refresh = prior.found.some(
        (result) => result?.snapshot?.revocable === true
      );
      const [shared, own] = prior.found;
      return {
        fallback: async () => {
          if (!keepFirst || !shared.snapshot || (own && !own.snapshot)) {
            return null;
          }
          if (refresh) {
            return withOwnership(
              packedFrom(personId, await findAs(env, prior))
            );
          }
          // A timeout gives us no second snapshot to compare.
          const { reader } = prior.request;
          const [sharedEpoch, ownEpoch] = await Promise.all([
            brain(env).accessEpoch(reader),
            own && ownBrainOf(env, reader)?.accessEpoch(reader),
          ]);
          return shared.snapshot.epoch === sharedEpoch &&
            (!own || own.snapshot?.epoch === ownEpoch)
            ? withOwnership(prior)
            : null;
        },
        read: async () => {
          const asked = await recallRequestAs(
            env,
            personId,
            { ...scope, question: query, budget },
            "automatic",
            refreshed
          );
          // Read the resolved subject last so it wins if either store
          // changes while refreshing the literal question.
          const earlier =
            keepFirst && refresh ? await findAs(env, prior) : prior;
          const next = await findAs(env, asked);
          if (
            !keepFirst ||
            !sameEpochs(earlier.found, next.found) ||
            (refresh && !(await stillAllowed(env, personId, earlier.found)))
          ) {
            return withOwnership(packedFrom(personId, next));
          }
          return withOwnership(
            packedFrom(personId, { ...next, first: earlier })
          );
        },
      };
    },
  };
};

/**
 * `recallAs`'s pack, and beside it whether the person's own store, where
 * everything only they may read is kept, made it differ from what the
 * shared store alone would hand over (`fromOwn`, `differsByOwn`): an item
 * or a memory of it, or only which words it says were not found or that
 * it was cut short. Core's own bookkeeping for marking the chat it goes to
 * (private-reads.ts, turn-recall.ts), never part of what recall answers,
 * nor handed to the model, code or a page.
 */
export const recallOwnedAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall,
  mode: "automatic" | "search" = "search"
): Promise<{
  pack: RecalledPack;
  fromOwn: boolean;
  resting: PinnedMemory[];
  standing: PinnedMemory[];
}> => {
  const packed = await packedAs(env, personId, recall, mode);
  const owned = withOwnership(packed);
  await noteRecallOutcome(env, packed.request, owned.pack);
  return owned;
};

/**
 * A pack of what the member `personId` may read for `question`, as core
 * counts them now, within `budget.tokens` (the Brain's estimate,
 * `tokensOf`), and, with `asOf`, of each source as it was then: the
 * Brain's `recall`, by words, exact parts, the entities the question
 * names and meaning: passages and memories, each
 * citing its source, version and place, and the contested facts among
 * them; what was not found and whether the budget cut it short, all from
 * what they may read alone. With `personal`, from the shared store and
 * their own together, packed as one store holding both would pack them
 * (`packAcross`); without, from the shared store alone, as their teams
 * may read it, or with `company` as the company and, of `teams`, those they
 * are in. Refused once they are no longer a member, or when `personId`
 * isn't an ID. Each memory names the store it is in. What the chat hands
 * its model before a question (turn-recall.ts, each memory pinned and
 * checked again before every later request: `readableMemoriesAs`) and the
 * Brain page's search show. Code (`recallFor`) takes passages alone
 * (`recallPassagesAs`).
 */
export const recallAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall
): Promise<RecalledPack> => {
  const { pack, request } = await packedAs(env, personId, recall);
  await noteRecallOutcome(env, request, pack);
  return pack;
};

/**
 * A pack of the passages alone that the member `personId` may read for
 * `question`, as `recallAs` finds them, the whole budget theirs: the
 * stores find passages alone, so no memory is read,
 * takes room, reaches the caller, or counts as found in `notFound`, and
 * no memory way can fail the recall. What code recalls (`recallFor`, the
 * SDK's `BrainPack`).
 */
export const recallPassagesAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall
): Promise<RecalledPassages> => {
  // Code can never name a personal reader. Only sources the SDK can
  // cite may compete for a place in its pack.
  const { request } = await recallRequestAs(
    env,
    personId,
    { ...recall, personal: false },
    "sdk"
  );
  const store = brain(env);
  const pack = packAcross(request.question, request.budget.tokens, [
    await store.find(request),
  ]);
  await noteRecallOutcome(env, request, pack);
  const { items, notFound, truncated } = pack;
  return { items: recalledItems(items), notFound, truncated };
};

/** A passage of a pack as the Brain counts it (`packItemTokens`). */
const itemTokens = (item: RecalledItem): number =>
  packItemTokens({ ...item, source: sourceKeyOf(item.source) });

/** A memory of a pack as the Brain counts it (`packMemoryTokens`). */
const memoryTokens = (memory: RecalledMemory): number =>
  packMemoryTokens({
    ...memory,
    source:
      memory.source === null
        ? null
        : {
            source: sourceKeyOf(memory.source.source),
            version: memory.source.version,
          },
  });

/**
 * The tokens `pack` takes, as the Brain counts them (`packItemTokens`,
 * `packMemoryTokens`): never more than the budget it was packed within.
 */
export const recalledTokens = ({ items, memories }: RecalledPack): number =>
  items.reduce((sum, item) => sum + itemTokens(item), 0) +
  memories.reduce((sum, memory) => sum + memoryTokens(memory), 0);
