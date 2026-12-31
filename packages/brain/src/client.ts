import { withinTime } from "@grasp-os/shared/deadline";

import type {
  Brain,
  EntityId,
  ErasedMemory,
  Finding,
  FoundMemory,
  Memory,
  Pack,
  PackMemory,
  Reader,
  RecallRequest,
} from "./contract.ts";
import {
  entityNamesOf,
  sharedEntityRefPrefix,
  standingMemoriesOf,
} from "./links.ts";
import { foundNothing, packAcross } from "./recall-across-stores.ts";
import { planRecall, searchesOf } from "./recall-plan.ts";
import type { RecallConversation, RecallPlan } from "./recall-plan.ts";

/** A host authorizes the reader and binds its stores. No namespace or credentials cross this boundary. */
export type BrainStoreHandle = Pick<
  Brain,
  | "find"
  | "accessEpoch"
  | "counterparts"
  | "readEntityNames"
  | "readableMemories"
  | "noteRecallOutcome"
>;

export interface BrainClientOptions {
  shared: BrainStoreHandle;
  own?: BrainStoreHandle | undefined;
  /** Prefixes excluded from automatic frequency counts in the shared store. */
  checked?: string[];
  /** Recheck revocable candidates in both stores. Without this check a resolved search stands alone. */
  stillAllowed?: (shared: string[], own: string[]) => Promise<boolean>;
  onOutcomeError?: (error: unknown) => void | Promise<void>;
}

export interface RecallScope {
  reader: Reader;
  company?: Reader | undefined;
}
type MemoryStore = "own" | "shared";
type LocatedMemory = PackMemory & { store: MemoryStore };
export interface ClientPack extends Omit<Pack, "memories"> {
  memories: LocatedMemory[];
}
interface MemoryPin {
  store: MemoryStore;
  basis: ErasedMemory;
}
const memoryPin = (
  store: MemoryStore,
  { memory, source, writer, learnedAt, speaker, about, object }: ErasedMemory
): MemoryPin => ({
  store,
  basis: { memory, source, writer, learnedAt, speaker, about, object },
});
const placementKey = (
  store: MemoryStore,
  { memory, about, object }: Pick<ErasedMemory, "memory" | "about" | "object">
) => JSON.stringify([store, memory, about, object]);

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
          ...original,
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
 * checked fact with its correction for replay (links.ts
 * `standingMemoriesOf`).
 */
interface CheckedLinks {
  withheld: Set<EntityId>;
  standing: Map<EntityId, readonly ErasedMemory[]>;
}

const unstandingOf = async (
  store: BrainStoreHandle,
  own: BrainStoreHandle,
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
        kept: await standingMemoriesOf(store, reader, shared, identifiers),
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
 * Join the independent searches through verified links. Put the shared
 * store first so it wins ties.
 */
const findingsOf = async (
  store: BrainStoreHandle,
  request: RecallRequest,
  shared: Finding,
  standalone: Finding | undefined,
  own: BrainStoreHandle | undefined,
  company?: Reader
): Promise<Findings> => {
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
    const links = await unstandingOf(store, own, request.reader, local);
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

/** `packed`, packed from `findings`, with the store of each memory. */
const recalledOf = (
  { items, memories, contested, notFound, truncated }: Pack,
  findings: Findings,
  original?: Original
): ClientPack => {
  const stores = storesOf(findings);
  const others = original && storesOf(original.findings);
  return {
    items,
    memories: memories.map((memory) => {
      const store = stores.get(memory.memory) ?? others?.get(memory.memory);
      // A packed memory is one a store found: never one of none.
      if (store === undefined) {
        throw new Error("A packed memory no store found");
      }
      return {
        ...memory,
        store,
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
  evenly?: boolean | undefined;
}

/** What a recall packed, and what it was packed from (`packedFrom`). */
interface SearchResult {
  company?: Reader | undefined;
  request: RecallRequest;
  // A follow-up can supply a missing rival. Only paired findings count
  // toward ownership.
  found: Findings;
}

interface Packed extends SearchResult {
  pack: ClientPack;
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
  {
    request,
    found,
    first,
    company,
  }: SearchResult & {
    first?: (SearchResult & Pick<Original, "evenly">) | undefined;
  },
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
      evenly: first.evenly,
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
    const fallback = packedFrom({ request, found, first, company }, true);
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
    pack: recalledOf(packed, findings, original),
    company,
    original,
    request,
    found,
    findings,
    packed,
  };
};

const findAs = async (
  { shared: store, own: personal, checked }: BrainClientOptions,
  { request, company }: Pick<SearchResult, "request" | "company">
): Promise<SearchResult> => {
  const snapshot = request.mode === "automatic" && {
    withSnapshot: true as const,
  };
  const own = request.reader.person === null ? undefined : personal;
  const [shared, standalone] = await Promise.all([
    store.find({
      ...request,
      // Revocable records still do not vote on automatic term frequencies.
      ...snapshot,
      ...(request.mode === "automatic" && checked && { checked }),
      ...(company && { companyGroups: company.groups }),
      ...(own && { links: "shared" as const }),
    }),
    own?.find({
      ...request,
      ...snapshot,
      links: { prefix: sharedEntityRefPrefix, ranked: [], others: [] },
    }),
  ]);
  const findings = await findingsOf(
    store,
    request,
    shared,
    standalone,
    own,
    company
  );
  return { request, company, found: findings };
};

const handedPlacements = (pack: ClientPack) =>
  new Set(pack.memories.map((memory) => placementKey(memory.store, memory)));

/** Keep the first pin for each placement outside `seen`. */
const once = (pins: MemoryPin[], seen = new Set<string>()) =>
  pins.filter((pin) => {
    const key = placementKey(pin.store, pin.basis);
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
  pack: ClientPack
): { resting: MemoryPin[]; standing: MemoryPin[] } => {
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
    // the entity it was corrected on (`readableMemories`, `about`).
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
  pack: ClientPack,
  ...each: ReturnType<typeof linkPins>[]
): ReturnType<typeof linkPins> => ({
  resting: once(
    each.flatMap(({ resting }) => resting),
    handedPlacements(pack)
  ),
  standing: once(each.flatMap(({ standing }) => standing)),
});

const pinsFor = (pack: ClientPack, findings: Findings, original?: Original) => {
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
      ? [
          memoryPin("shared", {
            memory: memory.memory,
            about,
            object: memory.object,
            writer: memory.writer,
            speaker: memory.speaker,
            learnedAt: memory.learnedAt.getTime(),
            source: memory.source?.source ?? null,
          }),
        ]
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
 * `packedFrom`'s pack, whether the person's own store made it differ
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

export type RecallPass = ReturnType<typeof withOwnership>;

const retains = (previous: Reader, next: Reader) => {
  const groups = new Set(next.groups);
  return previous.groups.every((group) => groups.has(group));
};

const sameEpochs = (earlier: Findings, next: Findings) =>
  earlier.length === next.length &&
  earlier.every(
    (result, index) =>
      result?.snapshot !== undefined &&
      result.snapshot.epoch === next[index]?.snapshot?.epoch
  );

type OutcomePack = Pick<Pack, "truncated"> & {
  items: readonly unknown[];
  memories: readonly unknown[];
};

/** Count a settled search once, even if it needed several lookups. */
const noteRecallOutcome = async (
  { shared, onOutcomeError }: BrainClientOptions,
  { mode }: RecallRequest,
  { items, memories, truncated }: OutcomePack
) => {
  try {
    await shared.noteRecallOutcome({
      mode,
      empty: items.length === 0 && memories.length === 0,
      truncated,
    });
  } catch (error) {
    // Neither a failed diagnostic nor its reporter may discard a completed pack.
    try {
      await onOutcomeError?.(error);
    } catch {
      // Reporting is best effort.
    }
  }
};

const startTurnRecall = (
  options: BrainClientOptions,
  literal: RecallRequest,
  company?: Reader
) => {
  const request = { ...literal, mode: "automatic" as const };
  const search = async () =>
    packedFrom(await findAs(options, { request, company }));
  const first = search();
  const firstPass = async () => withOwnership(await first);
  /** Whether what `earlier` found may still join what `later` did. */
  const joins = async (earlier: Findings, later: Findings) =>
    sameEpochs(earlier, later) &&
    (!earlier.some((result) => result?.snapshot?.revocable === true) ||
      (await options.stillAllowed?.(
        earlier[0].snapshot?.revocableKeys ?? [],
        earlier[1]?.snapshot?.revocableKeys ?? []
      )) === true);
  let settled = false;
  return {
    first: firstPass(),
    noteOutcome: async (pack: OutcomePack) => {
      if (settled) {
        return;
      }
      settled = true;
      await noteRecallOutcome(options, request, pack);
    },
    // The host refreshes membership before preparing a second search. Delaying
    // embedding until read() leaves fallback available if the embedder fails.
    prepareNext: async (scope: RecallScope) => {
      const prior = await first;
      // The personal store is bound to the first reader for the whole turn.
      if (prior.request.reader.person !== scope.reader.person) {
        throw new Error("Cannot change reader during recall");
      }
      const keepFirst =
        retains(prior.request.reader, scope.reader) &&
        (!prior.company ||
          (scope.company !== undefined &&
            retains(prior.company, scope.company)));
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
            return withOwnership(packedFrom(await findAs(options, prior)));
          }
          const { reader } = prior.request;
          const [sharedEpoch, ownEpoch] = await Promise.all([
            options.shared.accessEpoch(reader),
            own && options.own?.accessEpoch(reader),
          ]);
          return shared.snapshot.epoch === sharedEpoch &&
            (!own || own.snapshot?.epoch === ownEpoch)
            ? withOwnership(prior)
            : null;
        },
        read: async (
          query: Pick<RecallRequest, "question" | "meaning" | "withoutMeaning">,
          evenly: boolean
        ) => {
          // Refresh the literal first. A resolved question wins any intervening change.
          const earlier =
            keepFirst && refresh ? await findAs(options, prior) : prior;
          const next = await findAs(options, {
            request: {
              ...request,
              reader: scope.reader,
              question: query.question,
              meaning: query.meaning,
              withoutMeaning: query.withoutMeaning,
            },
            company: scope.company,
          });
          if (keepFirst && (await joins(earlier.found, next.found))) {
            return withOwnership(
              packedFrom({ ...next, first: { ...earlier, evenly } })
            );
          }
          if (!evenly) {
            return withOwnership(packedFrom(next));
          }
          // A closing doesn't say what the opening asks: search that again.
          const again = await findAs(options, {
            request: { ...request, reader: scope.reader },
            company: scope.company,
          });
          return withOwnership(
            packedFrom(
              (await joins(next.found, again.found))
                ? { ...next, first: { ...again, evenly } }
                : again
            )
          );
        },
      };
    },
  };
};

export interface SearchWindow {
  /** Milliseconds since the epoch, including the host's work after the search. */
  deadline: number;
  /** Leave this much time for fallback and handover after a second pass. */
  reserveMs: number;
}

type SearchPlan = Extract<RecallPlan, { action: "search" }>;
type Deferred = Extract<RecallPlan, { action: "defer" }>;

export type ConversationalRecallRequest = RecallConversation &
  Pick<RecallRequest, "budget"> & {
    embed?: (
      query: string
    ) => Promise<Pick<RecallRequest, "meaning" | "withoutMeaning">>;
    /** Search the original words when a decision fails. By default, read nothing. */
    fallbackOnDefer?: boolean;
    /** Set false to count the result yourself after a successful handover. */
    recordOutcome?: boolean;
    /** Open a run only for a search, before resolving membership or embedding. */
    beforeSearch?: (
      query: string,
      resolved?: string
    ) => Promise<SearchWindow | undefined>;
    onDefer?: (reason: Deferred["reason"]) => void;
    onFallback?: () => void;
  } & (
    | { reader: Reader; scope?: never }
    | {
        reader?: never;
        /** Resolve membership afresh before each pass. */
        scope: () => Promise<RecallScope>;
      }
  );

export type ConversationalRecallResult =
  | Exclude<RecallPlan, SearchPlan>
  | (SearchPlan & RecallPass & { noteOutcome: () => Promise<void> });

const before = async <T>(
  deadline: number | undefined,
  work: () => Promise<T>
) => {
  if (deadline === undefined) {
    return await work();
  }
  const left = deadline - Date.now();
  if (left <= 0) {
    throw new DOMException("The recall took too long", "TimeoutError");
  }
  return await withinTime(work, left);
};

type StoresFor = (reader: Reader) => BrainClientOptions;

const searchConversation = async (
  storesFor: StoresFor,
  request: ConversationalRecallRequest,
  plan: SearchPlan
) => {
  const { query, resolved, closing } = plan;
  const other = resolved ?? closing;
  const { budget, embed } = request;
  const scope = async (): Promise<RecallScope> =>
    request.scope ? await request.scope() : { reader: request.reader };
  const queryFor = async (question: string) => {
    const { meaning, withoutMeaning } = (await embed?.(question)) ?? {};
    return { question, meaning, withoutMeaning };
  };
  const window = await request.beforeSearch?.(query, other);
  const deadline = window?.deadline;
  const { turn, first } = await before(deadline, async () => {
    const [{ reader, company }, literal] = await Promise.all([
      scope(),
      queryFor(query),
    ]);
    const search = startTurnRecall(
      storesFor(reader),
      { ...literal, reader, budget },
      company
    );
    return { turn: search, first: await search.first };
  });

  const finish = async (pass: RecallPass) => {
    const noteOutcome = async () => {
      await turn.noteOutcome(pass.pack);
    };
    if (request.recordOutcome !== false) {
      await noteOutcome();
    }
    return { ...plan, ...pass, noteOutcome };
  };
  const cutoff = window ? window.deadline - window.reserveMs : undefined;
  const remaining = cutoff === undefined ? undefined : cutoff - Date.now();
  if (other === undefined || (remaining !== undefined && remaining < 1)) {
    return await finish(first);
  }
  // Unknown membership cannot authorize a fallback, even on timeout.
  const prepare = async () => await turn.prepareNext(await scope());
  const next =
    remaining === undefined
      ? await prepare()
      : await withinTime(prepare, remaining);
  let second: RecallPass;
  try {
    second = await before(
      cutoff,
      async () => await next.read(await queryFor(other), resolved === undefined)
    );
  } catch (error) {
    const fallback = await before(deadline, next.fallback);
    if (!fallback) {
      throw error;
    }
    request.onFallback?.();
    return await finish(fallback);
  }
  return await finish(second);
};

/** Bind stores directly, or lazily for a reader verified after the decision. */
export const createBrainClient = (options: BrainClientOptions | StoresFor) => {
  const storesFor = typeof options === "function" ? options : () => options;
  const search = async (
    stores: BrainClientOptions,
    request: RecallRequest,
    company?: Reader
  ) => packedFrom(await findAs(stores, { request, company }));

  /**
   * Resolve a conversation before reading either store.
   *
   * @example
   * const result = await brain.recall({ question, history, model, reader, budget });
   * if (result.action === "search") {
   *   return result.pack;
   * }
   */
  function recall(
    request: ConversationalRecallRequest
  ): Promise<ConversationalRecallResult>;
  function recall(request: RecallRequest): Promise<ClientPack>;
  async function recall(
    request: RecallRequest | ConversationalRecallRequest
  ): Promise<ClientPack | ConversationalRecallResult> {
    if (!("model" in request)) {
      const stores = storesFor(request.reader);
      const { pack } = await search(stores, request);
      await noteRecallOutcome(stores, request, pack);
      return pack;
    }
    const plan = await planRecall(request);
    if (plan.action === "skip") {
      return plan;
    }
    if (plan.action === "defer") {
      request.onDefer?.(plan.reason);
      if (request.fallbackOnDefer !== true) {
        return plan;
      }
      return await searchConversation(storesFor, request, {
        action: "search",
        ...searchesOf(request.question),
      });
    }
    return await searchConversation(storesFor, request, plan);
  }

  return {
    /** Include private-read attribution and the dependencies to recheck on replay. */
    recallOwned: async (
      request: RecallRequest,
      company?: Reader,
      { recordOutcome = true }: { recordOutcome?: boolean } = {}
    ) => {
      const stores = storesFor(request.reader);
      const result = withOwnership(await search(stores, request, company));
      if (recordOutcome) {
        await noteRecallOutcome(stores, request, result.pack);
      }
      return result;
    },
    recall,
    /** Code gets shared passages alone, with no contribution from memory ranking. */
    recallPassages: async (request: RecallRequest) => {
      if (request.reader.person !== null) {
        throw new Error("Passage recall requires a non-personal reader");
      }
      const stores = storesFor(request.reader);
      const pack = packAcross(request.question, request.budget.tokens, [
        await stores.shared.find({ ...request, only: "passages" }),
      ]);
      await noteRecallOutcome(stores, request, pack);
      const { items, notFound, truncated } = pack;
      return { items, notFound, truncated };
    },
  };
};

export type BrainClient = ReturnType<typeof createBrainClient>;
