import { exactCandidatesMax, listPageMax, recallLimit } from "./contract.ts";
import type {
  FoundBy,
  FoundMemory,
  FoundPassage,
  Finding,
  ListedSource,
  OrderedPassage,
  Pack,
  SourceList,
} from "./contract.ts";
import { foldName } from "./entities.ts";
import { exactsOf, foundIn } from "./exact.ts";
import {
  byBytes,
  byFreshness,
  byNearness,
  byWordsFound,
  foundOrder,
  lengthPenalty,
  phrasingOf,
  termWeights,
} from "./order.ts";
import { fuse, packOf } from "./pack.ts";
import type { Entry } from "./pack.ts";
import { hasTellingWord, holdsTerm, termsOf, wordsOf } from "./words.ts";
import type { Word, WordMemo } from "./words.ts";

// A recall's pack from what one store or several found (`Finding`, each a
// store's `find`): the stores a reader may read from are searched apart,
// and their lists are merged here into the lists one store holding all of
// them would have found, then fused and packed (pack.ts) as recall.ts
// specifies. A store's own `recall` is this over that store alone.
//
// How each way combines the stores' lists before fusion:
//
// - Automatic words: add frequencies before reranking the bounded
//   candidates. With more than four lists worth of tied combinations,
//   the local cut can omit a hit that another store would promote.
// - Explicit words: a passage's score depends only on its own words, so
//   the best N across stores are among each store's best N. If the combined
//   list is short, each store already looked up enough stop-only passages
//   to fill it.
// - Exact: for each part, a store gives its first `exactCandidatesMax`
//   candidates in the statement's order (held as a phrase in the word
//   index first, then newer, shorter, by source and place), and says when
//   it had more (`capped`). The first `exactCandidatesMax` of all are
//   among those; a part is capped when a store capped it or all together
//   give more. Only then is each candidate checked to hold the part as
//   written (a date, to mention one of its days), and each part's list
//   ordered by the merged words list's rank, as one store does.
// - Meaning: each store's nearest, by cosine, merged by cosine. One store
//   re-scores the `rescoreCandidates` codes nearest by Hamming distance
//   (vectors.ts), so two stores re-score up to twice as many: a passage
//   one store holding both would have passed over may come in, nearer
//   than one it would have kept; never one less near. With at most that
//   many codes in all, it is the same.
//
// Ties between stores go to the store given first (`findings`' order), so
// the order is total even for a source held twice. A chunk's row is its
// store's; here it is made unique over all stores.

/** Whether the store can use a query vector. Test before embedding,
 * without stemming or extracting exact parts when a telling word suffices. */
export const canUseMeaning = (question: string): boolean =>
  hasTellingWord(question) || exactsOf(question).length > 0;

/**
 * Even a term or a capped exact part can change what a pack says was
 * not found. Only when every list is empty can we skip repacking the
 * shared store for the private-read check. Unranked names are no finding.
 */
export const foundNothing = ({
  memories,
  otherSubjects: _unranked,
  automatic: _automatic,
  companyCoverage: _coverage,
  restrictedRows: _restricted,
  restrictedMemories: _restrictedMemories,
  restrictedConfirmations: _restrictedConfirmations,
  ...passages
}: Finding): boolean =>
  Object.values(passages).every((list) => list.length === 0) &&
  Object.values(memories).every((list) => list.length === 0);

/** A passage of the store `store` (its index in `findings`). */
type Of<T extends FoundPassage> = T & { store: number; restricted: boolean };

/** After a way's counts: newer, shorter, by source and place, then store. */
const byPassage = (a: Of<OrderedPassage>, b: Of<OrderedPassage>): number =>
  b.addedAt - a.addedAt ||
  a.length - b.length ||
  byBytes(a.source, b.source) ||
  a.position - b.position ||
  a.store - b.store;

/** Every store's `pick` of its finding, tagged with its store, its row made unique. */
const allOf = <T extends FoundPassage>(
  findings: readonly Finding[],
  pick: (finding: Finding) => readonly T[]
): Of<T>[] =>
  findings.flatMap((finding, store) =>
    pick(finding).map((passage) => ({
      ...passage,
      restricted: finding.restrictedRows?.has(passage.row) === true,
      row: passage.row * findings.length + store,
      store,
    }))
  );

/** `passage` as an entry of a way's list (pack.ts), found by `how`. */
const foundAs = (
  { row, source, version, position, text, addedAt, readAt }: FoundPassage,
  how: FoundBy
): Entry => ({
  kind: "passage",
  key: `passage ${row}`,
  passage: {
    row,
    source,
    version,
    position,
    text,
    addedAt,
    found: how,
    ...(readAt === undefined ? {} : { readAt }),
  },
});

/** The words way's list, best first, and the telling terms it found. */
const byWords = (
  findings: readonly Finding[]
): { found: Entry[]; terms: Set<number> } => {
  const counts: number[] = [];
  const wider: number[] = [];
  for (const { automatic } of findings) {
    if (!automatic) {
      continue;
    }
    for (const [term, count] of (
      automatic.readerCounts ?? automatic.counts
    ).entries()) {
      wider[term] = (wider[term] ?? 0) + count;
    }
    for (const [term, count] of automatic.counts.entries()) {
      counts[term] = (counts[term] ?? 0) + count;
    }
  }
  const open = termWeights(counts);
  const reader = termWeights(wider);
  const telling = allOf(findings, ({ words }) => words)
    .map((hit) => {
      const rarity = hit.restricted ? reader : open;
      const phrasing = hit.matches ? phrasingOf(hit.stops, hit.length) : 0;
      return {
        ...hit,
        phrasing,
        score: hit.matches ? rarity(hit.matches) - lengthPenalty(phrasing) : 0,
      };
    })
    .toSorted(
      (a, b) =>
        b.bodyWords - a.bodyWords ||
        b.words - a.words ||
        (a.matches && b.matches ? b.exact - a.exact : 0) ||
        b.score - a.score ||
        b.phrasing - a.phrasing ||
        b.stops - a.stops ||
        b.exact - a.exact ||
        byPassage(a, b)
    )
    .slice(0, recallLimit);
  const stops = allOf(findings, ({ stopWords }) => stopWords)
    .toSorted((a, b) => b.stops - a.stops || byPassage(a, b))
    .slice(0, recallLimit - telling.length);
  return {
    found: [
      ...telling.map((passage) => foundAs(passage, "words")),
      ...stops.map((passage) => foundAs(passage, "stop words")),
    ],
    terms: new Set(
      findings.flatMap(({ terms, checkedTerms }) => [
        ...terms,
        ...checkedTerms.map(({ term }) => term),
      ])
    ),
  };
};

/**
 * The exact way's lists, one per part, the parts it found and those it
 * capped, its lists in the words way's order (`byWordsRank`). A date's
 * list holds only the passages mentioning its day that the words way's
 * list doesn't (exact.ts rule 3): what the date finds that the words
 * missed. A passage the words list holds counts once, by its words, so a
 * day many passages mention never lifts them twice above an ID's or a
 * phrase's passage; the date's own words are the words way's.
 */
const byExact = (
  findings: readonly Finding[],
  exacts: ReturnType<typeof exactsOf>,
  byWordsRank: ReadonlyMap<number, number>
) => {
  const candidates = allOf(findings, ({ exact }) => exact);
  const capped = new Set(
    findings.flatMap((finding) => finding.capped.map(({ part }) => part))
  );
  // Each part's first `exactCandidatesMax` of all stores, as one store's
  // statement ranks them.
  const among = new Map<number, number[]>();
  for (const [part] of exacts.entries()) {
    const ranked = candidates
      .filter(({ parts }) => parts.includes(part))
      .toSorted(
        (a, b) =>
          Number(b.nearParts.includes(part)) -
            Number(a.nearParts.includes(part)) || byPassage(a, b)
      );
    // Automatic recall already verified the restricted candidates in
    // the shared store. They compete for rank, but cannot spend the
    // company and personal stores' allowance for verifying coverage.
    let open = 0;
    for (const { row, restricted } of ranked) {
      if (!restricted) {
        open += 1;
        if (open > exactCandidatesMax) {
          capped.add(part);
          continue;
        }
      }
      among.set(row, [...(among.get(row) ?? []), part]);
    }
  }
  const held = candidates.map((candidate) => ({
    candidate,
    parts: new Set(
      candidate.restricted
        ? candidate.parts
        : foundIn(candidate.text, exacts, among.get(candidate.row) ?? [])
    ),
  }));
  const rankOf = ({ row }: FoundPassage): number =>
    byWordsRank.get(row) ?? recallLimit;
  const lists = exacts.map(({ kind }, part) =>
    held
      .filter(
        ({ candidate, parts }) =>
          parts.has(part) &&
          (kind !== "date" || !byWordsRank.has(candidate.row))
      )
      .map(({ candidate }) => candidate)
      .toSorted((a, b) => rankOf(a) - rankOf(b) || byPassage(a, b))
      .slice(0, recallLimit)
      .map((passage) => foundAs(passage, "exact"))
  );
  return {
    lists,
    // Dates already in the words list get protection, not a second vote.
    dates: new Set(
      held.flatMap(({ candidate, parts }) =>
        [...parts].some((part) => exacts[part]?.kind === "date")
          ? [candidate.row]
          : []
      )
    ),
    parts: new Set(
      held.flatMap(({ candidate, parts }) =>
        candidate.restricted ? [] : [...parts]
      )
    ),
    capped,
  };
};

/** The meaning way's list: the nearest of all stores, by cosine. */
const byMeaning = (findings: readonly Finding[]): Entry[] =>
  allOf(findings, ({ meaning }) => meaning)
    .toSorted((a, b) => byNearness(a, b) || a.store - b.store)
    .slice(0, recallLimit)
    .map((passage) => foundAs(passage, "meaning"));

/** A memory of the store `store`, as merged. */
type MemoryOf = FoundMemory & { store: number };

/** A memory's key in the fused lists: its store's and its id. */
const memoryKeyOf = ({ store, id }: Pick<MemoryOf, "store" | "id">): string =>
  `memory ${store} ${id}`;

/**
 * After a way's own order: order.ts `byFreshness`, the order each store
 * cut its own lists in, then by store.
 */
const byMemory = (a: MemoryOf, b: MemoryOf): number =>
  byFreshness(foundOrder(a), foundOrder(b)) || a.store - b.store;

/** A fact in its own store, or in the first store when linked to it. */
const factKey = ({ store, about, attribute }: MemoryOf, linkedAbout?: string) =>
  JSON.stringify([
    linkedAbout === undefined ? store : 0,
    linkedAbout ?? about,
    attribute,
  ]);

const linkKey = (memory: MemoryOf) =>
  memory.store === 0 ? memoryKeyOf(memory) : factKey(memory);

interface SharedFact {
  key: string;
  about: string;
  corrected: boolean;
  contested: boolean;
  ids: Set<string>;
}

const byPlacement = (a: SharedFact, b: SharedFact): number =>
  Number(b.corrected) - Number(a.corrected) ||
  b.ids.size - a.ids.size ||
  (a.corrected ? 0 : Number(b.contested) - Number(a.contested)) ||
  byBytes(a.about, b.about);

/**
 * Two searches can place the same report on different cards. Starting
 * only at disputes and corrections, follow shared reports and personal
 * corrections to collect every side found by either search. Prefer the
 * corrected card, then the one that saw the most distinct reports.
 */
const joinDisputes = (
  all: MemoryOf[],
  links: Map<string, string>,
  corrections: ReadonlyMap<string, ReadonlySet<string>>
) => {
  const facts = new Map<string, SharedFact>();
  const placements = new Map<string, Set<SharedFact>>();
  const place = (memory: MemoryOf, about: string) => {
    const id = linkKey(memory);
    const key = factKey(memory, about);
    let fact = facts.get(key);
    if (!fact) {
      fact = {
        key,
        about,
        corrected: corrections.has(key),
        contested: false,
        ids: new Set(),
      };
      facts.set(key, fact);
    }
    // A correction connects cards even where no shared report was found.
    // Only shared reports count toward the choice of card.
    if (memory.store === 0) {
      fact.contested ||= memory.contested;
      fact.ids.add(id);
    }
    const cards = placements.get(id) ?? new Set<SharedFact>();
    cards.add(fact);
    placements.set(id, cards);
  };
  for (const memory of all) {
    if (
      memory.attribute === null ||
      (memory.store !== 0 && memory.linkedAbout === undefined)
    ) {
      continue;
    }
    place(memory, memory.linkedAbout ?? memory.about);
    // A company name may be the only witness for a personal correction.
    // Connect that placement to the reader's through this report alone.
    if (
      memory.store === 0 &&
      memory.linkedAbout !== undefined &&
      corrections.has(factKey(memory))
    ) {
      place(memory, memory.about);
    }
  }
  const placementKeys = (fact: SharedFact) => [
    ...fact.ids,
    ...(corrections.get(fact.key) ?? []),
  ];
  const connected = (start: SharedFact) => {
    const component = new Set([start]);
    for (const fact of component) {
      for (const id of placementKeys(fact)) {
        for (const other of placements.get(id) ?? []) {
          component.add(other);
        }
      }
    }
    return component;
  };
  const seen = new Set<SharedFact>();
  for (const start of facts.values()) {
    if (seen.has(start) || !(start.contested || start.corrected)) {
      continue;
    }
    const component = connected(start);
    let winner = start;
    for (const fact of component) {
      seen.add(fact);
      if (byPlacement(fact, winner) < 0) {
        winner = fact;
      }
    }
    if (component.size > 1) {
      for (const fact of component) {
        for (const id of placementKeys(fact)) {
          links.set(id, winner.about);
        }
      }
    }
  }
};

/**
 * Every memory `findings` found, tagged with its store, as one fact per
 * side a link joins (a link found along entities also applies to the
 * words hit for the same fact and to any sides neither way ranked), by
 * fact: what `memoriesOf` groups before either list is cut, and
 * `findingsWithout` withholds whole.
 */
const factsOf = (
  findings: readonly Finding[],
  other?: readonly Finding[]
): {
  words: MemoryOf[];
  meaning: MemoryOf[];
  entities: MemoryOf[];
  facts: Map<string, MemoryOf[]>;
} => {
  const tagged = (
    pick: (memories: Finding["memories"]) => FoundMemory[]
  ): MemoryOf[] =>
    findings.flatMap((finding, store) =>
      pick(finding.memories).map((memory) => ({ ...memory, store }))
    );
  const meaning = tagged((list) => list.meaning);
  const words = tagged((list) => list.words);
  const entities = tagged((list) => list.entities);
  // A correction found by either question contests the fact in both.
  const sides =
    other?.flatMap((finding, store) =>
      Object.values(finding.memories).flatMap((list) =>
        list.map((memory) => ({ ...memory, store }))
      )
    ) ?? [];
  const all = [
    ...sides,
    ...meaning,
    ...words,
    ...entities,
    ...tagged((list) => list.rivals),
  ];
  // The company and personal views can place the same shared hit on
  // different cards. Carry its reader placement by id only, never to
  // a namesake the company happened to place on that card too.
  const links = new Map<string, string>();
  const corrections = new Map<string, Set<string>>();
  const contestedIds = new Set<string>();
  for (const memory of all) {
    if (memory.contested) {
      contestedIds.add(memoryKeyOf(memory));
    }
    if (memory.linkedAbout !== undefined) {
      const key = linkKey(memory);
      links.set(key, memory.linkedAbout);
      if (memory.store !== 0 && memory.attribute !== null) {
        const shared = factKey(memory, memory.linkedAbout);
        const personal = corrections.get(shared) ?? new Set<string>();
        personal.add(key);
        corrections.set(shared, personal);
      }
    }
  }
  if (corrections.size > 0 || (sides.length > 0 && contestedIds.size > 0)) {
    joinDisputes(all, links, corrections);
  }
  for (const memory of all) {
    const linked = links.get(linkKey(memory));
    if (linked !== undefined) {
      memory.linkedAbout = linked;
    }
    memory.contested ||= contestedIds.has(memoryKeyOf(memory));
  }
  const distinct = new Map(all.map((memory) => [memoryKeyOf(memory), memory]));
  const facts = Map.groupBy(distinct.values(), (memory) =>
    factKey(memory, memory.linkedAbout)
  );
  return { words, meaning, entities, facts };
};

/** Any side can report a dispute, or different stores can disagree on the value. */
const contestedIn = (sides: readonly MemoryOf[]): boolean => {
  const [first] = sides;
  if (sides.some((side) => side.contested)) {
    return true;
  }
  // With two stores, any two distinct values imply a cross-store disagreement,
  // even when one report agrees with the correction linking them.
  if (!first || !sides.some((side) => side.store !== first.store)) {
    return false;
  }
  const value = foldName(first.value ?? "");
  return sides.some((side) => foldName(side.value ?? "") !== value);
};

/**
 * The memory ways' lists, merged over the stores as one store's
 * statements order them (memories.ts, recall-memories.ts): by words, more
 * of the question's telling words first, then more as written; along
 * entities, requested paths and attributes before distance. Within
 * each rank use `byMemory`, taking the first
 * `recallLimit` of all, the order each store cut its own in. A contested
 * memory carries every side found, including a linked one-value fact
 * from the reader's own store. Keep store-local ids for pins and citations.
 */
const memoriesOf = (
  findings: readonly Finding[],
  otherFindings?: readonly Finding[]
): { words: Entry[]; meaning: Entry[]; entities: Entry[] } => {
  // Grouped before either list is cut so a shared hit can never crowd out
  // its correction.
  const { words, meaning, entities, facts } = factsOf(findings, otherFindings);
  const byKey = new Map(
    entities.map((memory) => [memoryKeyOf(memory), memory])
  );
  // Cut the merged list by path. A second store's relations cannot
  // displace every answer before the pack has seen a single pair.
  const pathStart = (memory: MemoryOf) =>
    memory.bridge === undefined
      ? memory
      : byKey.get(memoryKeyOf({ store: memory.store, id: memory.bridge }));
  const byPath = (a: MemoryOf, b: MemoryOf) => {
    const left = pathStart(a) ?? a;
    const right = pathStart(b) ?? b;
    return (
      (right.priority ?? 0) - (left.priority ?? 0) ||
      left.step - right.step ||
      byMemory(left, right) ||
      a.step - b.step ||
      byMemory(a, b)
    );
  };
  const groupOf = (memory: MemoryOf) => {
    const key = memoryKeyOf(memory);
    const reports = facts.get(factKey(memory, memory.linkedAbout)) ?? [];
    const sides = reports.filter((side) => side.supersededBy === undefined);
    const previous = reports.find(
      (side) =>
        side.store === memory.store &&
        side.id === memory.previous &&
        side.supersededBy === memory.id
    );
    const contested = contestedIn(sides);
    return {
      key,
      memory: { ...memory, contested },
      ...(previous
        ? { previous: { key: memoryKeyOf(previous), memory: previous } }
        : {}),
      rivals: contested
        ? sides
            .filter((other) => memoryKeyOf(other) !== key)
            .map((other) => ({
              key: memoryKeyOf(other),
              memory: { ...other, contested },
            }))
        : [],
    };
  };
  const entryOf = (
    memory: MemoryOf,
    found: "words" | "entities" | "meaning"
  ): Entry => {
    const bridge = found === "entities" ? memory.bridge : undefined;
    const support =
      bridge === undefined
        ? undefined
        : byKey.get(memoryKeyOf({ store: memory.store, id: bridge }));
    return {
      kind: "memory",
      found,
      ...groupOf(memory),
      ...(support && { support: groupOf(support) }),
    };
  };
  return {
    meaning: meaning
      .toSorted((a, b) => (b.score ?? 0) - (a.score ?? 0) || byMemory(a, b))
      .slice(0, recallLimit)
      .map((memory) => entryOf(memory, "meaning")),
    words: words
      .toSorted(
        (a, b) =>
          byWordsFound(
            { ...foundOrder(a), words: a.words, exact: a.exact },
            { ...foundOrder(b), words: b.words, exact: b.exact }
          ) || a.store - b.store
      )
      .slice(0, recallLimit)
      .map((memory) => entryOf(memory, "words")),
    entities: entities
      .filter((memory) => pathStart(memory) !== undefined)
      .toSorted(byPath)
      .slice(0, recallLimit)
      .map((memory) => entryOf(memory, "entities")),
  };
};

const candidateKey = (entry: Entry) =>
  entry.kind === "memory"
    ? entry.key
    : JSON.stringify([
        entry.passage.source,
        entry.passage.version,
        entry.passage.position,
      ]);

const rankedFor = (
  question: string,
  findings: readonly Finding[],
  automatic: boolean,
  other?: readonly Finding[]
) => {
  const exacts = exactsOf(question);
  const terms = termsOf(question);
  const words = byWords(findings);
  const exact = byExact(
    findings,
    exacts,
    new Map(
      words.found.flatMap((entry, rank) =>
        entry.kind === "passage" ? [[entry.passage.row, rank]] : []
      )
    )
  );
  const memories = memoriesOf(findings, other);
  const dated = (index: number) => exacts[index]?.kind === "date";
  const { ranked, trimmed } = fuse(
    [
      ...exact.lists.filter((_, index) => !dated(index)),
      words.found,
      ...exact.lists.filter((_, index) => dated(index)),
      memories.words,
      memories.entities,
      byMeaning(findings),
      memories.meaning,
    ],
    automatic,
    exact.dates
  );
  return { ranked, exacts, terms, exact, words, trimmed };
};

interface Original {
  question: string;
  findings: readonly Finding[];
}

/**
 * The pack for `question` within `budget` tokens from what `findings` (one
 * per store, each `find` of the same request) found: the stores' lists
 * merged per way, fused by rank (on a tie, the phrases' and IDs' first, in
 * the question's order, then words, then the dates', so a day many
 * passages mention never puts its own first before an ID's or a phrase's,
 * then meaning) and packed, with the parts of the question no store found
 * by words or exact and no packed memory holds: its phrases and IDs, but
 * those capped, then its telling words, but those of its IDs and of its
 * dates found (a date stands for its words once a passage or packed
 * memory mentions its day, or more do than were checked, exact.ts rule
 * 3). The same pack, for one finding, as one store makes.
 */
export const packAcross = (
  question: string,
  budget: number,
  findings: readonly Finding[],
  original?: Original
): Pack => {
  const automatic = [...findings, ...(original?.findings ?? [])].some(
    (finding) => finding.automatic !== undefined
  );
  const { ranked, exacts, terms, exact, words, trimmed } = rankedFor(
    question,
    findings,
    automatic,
    original?.findings
  );
  let cut = trimmed;
  if (original) {
    // The resolved subject ranks first. Append the original question's
    // other hits before fitting quotes, contested groups and context once.
    // The two snapshots can reuse a row for different passage versions.
    const seen = new Set(ranked.map(candidateKey));
    const fallback = rankedFor(
      original.question,
      original.findings,
      automatic,
      findings
    );
    cut ||= fallback.trimmed;
    // A literal-only passage needs its own matching excerpt when the
    // budget cannot fit the whole passage.
    const asked = { terms: fallback.terms.telling, exacts: fallback.exacts };
    for (const entry of fallback.ranked) {
      if (!seen.has(candidateKey(entry))) {
        ranked.push(entry.kind === "passage" ? { ...entry, asked } : entry);
      }
    }
  }
  const pack = packOf(
    ranked,
    { terms: terms.telling, exacts },
    budget,
    [],
    automatic
  );
  // What a packed memory holds, as packed (its statement, and its quote
  // when the budget gave it), was found too.
  const memo: WordMemo = new Map();
  const held = pack.memories.map(({ statement, quote }) => {
    const text = quote === null ? statement : `${statement}\n${quote}`;
    return { text, words: wordsOf(text, memo) };
  });
  // A passage admitted only by the literal question may also answer
  // a term the resolved search didn't find.
  // In automatic recall the index reports company coverage alone.
  // Count a restricted passage only to the extent actually handed over.
  if (original || findings.some((finding) => finding.companyCoverage)) {
    for (const { text } of pack.items) {
      held.push({ text, words: wordsOf(text, memo) });
    }
  }
  const every = exacts.map((_, index) => index);
  const partsHeld = new Set(
    held.flatMap(({ text }) => foundIn(text, exacts, every))
  );
  const found = (index: number) =>
    exact.parts.has(index) || exact.capped.has(index) || partsHeld.has(index);
  // An ID stands for its words, and a date found for its: none is said
  // not found apart.
  const standing = new Set(
    exacts
      .filter(
        ({ kind }, index) => kind === "id" || (kind === "date" && found(index))
      )
      .flatMap(({ words: of }) => of)
  );
  const notFound = [
    ...exacts
      .filter(({ kind }, index) => kind !== "date" && !found(index))
      .map(({ asked: part }) => part),
    ...terms.telling
      .filter(
        (term, index) =>
          !words.terms.has(index) &&
          !standing.has(term.word) &&
          !held.some((memory) => holdsTerm(memory.words, term))
      )
      .map(({ word }) => word),
  ];
  return { ...pack, notFound, truncated: pack.truncated || cut };
};

/** Every passage `finding` holds, by any way. */
const passagesOf = ({
  words,
  stopWords,
  exact,
  meaning,
}: Finding): FoundPassage[] => [...words, ...stopWords, ...exact, ...meaning];

/**
 * `findings` (one per store, each `find` of `request`) without what any
 * of them found of the sources `gone` names among those the request's
 * `checked` prefixes name (the host's: a team's claim or drawing no
 * longer standing), before anything is packed of them: so none of it
 * takes room in the budget, makes the pack cut short, or counts as found
 * in `notFound`. No other source is ever taken out. Each of its passages
 * goes from every way, and each of its memories with every side of a
 * fact it contests (`contestedIn`, in any store, as `memoriesOf` groups
 * them): a contested fact goes whole or not at all, so no side is handed
 * over alone, or as if nothing contested it. What each store says of
 * what it found beyond its lists counts only where nothing gone is
 * behind it: a telling term a checked source holds (`checkedTerms`) only
 * while the one source it names isn't gone or a passage listed and kept
 * holds it, and a capped part only while the candidate past its most
 * isn't gone, nor any of its candidates, unless those of sources no
 * prefix names take it past its most alone (`past` null). On the safe
 * side: such a term or part may then be said not found though another
 * passage past the lists holds it. A telling term a source no prefix names holds
 * (`terms`) stays found. The names found (`subjects`, `otherSubjects`)
 * stay: their pins are checked again on every replay. `findings` itself
 * where nothing is gone.
 */
export const findingsWithout = (
  { question, checked }: { question: string; checked: readonly string[] },
  findings: readonly Finding[],
  gone: (source: string) => boolean,
  other?: readonly Finding[]
): readonly Finding[] => {
  const goes = (source: string): boolean =>
    checked.some((prefix) => source.startsWith(prefix)) && gone(source);
  const passageGoes = ({ source }: FoundPassage): boolean => goes(source);
  const memoryGoes = ({ source }: FoundMemory): boolean =>
    source !== null && goes(source.source);
  if (
    ![...findings, ...(other ?? [])].some(
      (finding) =>
        passagesOf(finding).some(passageGoes) ||
        Object.values(finding.memories).some((list) => list.some(memoryGoes)) ||
        finding.checkedTerms.some(({ source }) => goes(source)) ||
        finding.capped.some(({ past }) => past !== null && goes(past))
    )
  ) {
    return findings;
  }
  const out = new Set<string>();
  const disputed = new Set<string>();
  for (const sides of factsOf(findings, other).facts.values()) {
    const current = sides.filter((side) => side.supersededBy === undefined);
    const whole = contestedIn(current);
    if (whole) {
      for (const side of sides) {
        disputed.add(memoryKeyOf(side));
      }
    }
    const falling =
      whole && current.some(memoryGoes) ? sides : sides.filter(memoryGoes);
    for (const memory of falling) {
      out.add(memoryKeyOf(memory));
    }
  }
  const { telling } = termsOf(question);
  const memo: WordMemo = new Map();
  const holds = (passages: readonly FoundPassage[], term: Word): boolean =>
    passages.some(({ text }) => holdsTerm(wordsOf(text, memo), term));
  const kept = <T extends FoundPassage>(passages: readonly T[]): T[] =>
    passages.filter((passage) => !passageGoes(passage));
  return findings.map((finding, store) => {
    const memoryKept = (memory: FoundMemory): boolean =>
      !out.has(memoryKeyOf({ ...memory, store }));
    const rivals = finding.memories.rivals.filter(memoryKept);
    const entities = finding.memories.entities
      .filter(memoryKept)
      .filter((memory) => {
        if (
          memory.bridge === undefined ||
          !out.has(memoryKeyOf({ store, id: memory.bridge }))
        ) {
          return true;
        }
        // Only the route fell away. The fact still stands against any
        // independent match, but can no longer introduce the dispute.
        if (
          memory.contested ||
          disputed.has(memoryKeyOf({ store, id: memory.id }))
        ) {
          const { bridge: _bridge, priority: _priority, ...side } = memory;
          rivals.push(side);
        }
        return false;
      });
    // A mixed list cannot stand in for the missing company witness.
    // packAcross counts any actual replacement in the pack.
    const remaining = finding.companyCoverage ? [] : kept(passagesOf(finding));
    const goneParts = new Set(
      finding.exact
        .filter((hit) => hit.restricted !== true && passageGoes(hit))
        .flatMap(({ parts }) => parts)
    );
    return {
      ...finding,
      words: kept(finding.words),
      stopWords: kept(finding.stopWords),
      exact: kept(finding.exact),
      meaning: kept(finding.meaning),
      checkedTerms: finding.checkedTerms.filter(({ term, source }) => {
        const word = telling[term];
        return word !== undefined && (!goes(source) || holds(remaining, word));
      }),
      capped: finding.capped.filter(
        ({ part, past }) =>
          past === null || (!goes(past) && !goneParts.has(part))
      ),
      memories: {
        words: finding.memories.words.filter(memoryKept),
        meaning: finding.memories.meaning.filter(memoryKept),
        entities,
        rivals,
      },
    };
  });
};

/**
 * One page of `limit` (`listPageMax` when left out) from `pages`, one per
 * store, each the store's page for the same request: merged by `order`,
 * the stores' own, so the page is the one a single store holding them all
 * would answer; more follow when a store has more or the merge left some
 * out. The last item is where the next page starts, in every store.
 */
const pageAcross = <T>(
  pages: readonly { items: readonly T[]; more: boolean }[],
  order: (a: T, b: T) => number,
  limit = listPageMax
): { items: T[]; more: boolean } => {
  const merged = pages.flatMap(({ items }) => items).toSorted(order);
  return {
    items: merged.slice(0, limit),
    more: merged.length > limit || pages.some(({ more }) => more),
  };
};

/**
 * The page of sources one store holding all of `lists` would list (each a
 * store's `listSources` of the same request): newest current version
 * first, then by key, as the stores order them.
 */
export const sourcesAcross = (
  lists: readonly SourceList[],
  limit?: number
): SourceList => {
  const { items, more } = pageAcross(
    lists.map(({ sources, more: more_ }) => ({ items: sources, more: more_ })),
    (a: ListedSource, b: ListedSource) =>
      b.addedAt.getTime() - a.addedAt.getTime() || byBytes(b.source, a.source),
    limit
  );
  return { sources: items, more };
};
