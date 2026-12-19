import {
  canUseMeaning,
  findingsWithout,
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
import { exactsOf, foundIn } from "@grasp-os/brain/exact";
import { termsOf } from "@grasp-os/brain/words";
import { shippedModel } from "@grasp-os/embed/model-files";
import { withinTime } from "@grasp-os/shared/deadline";
import { log } from "@grasp-os/shared/log";

import { workspace } from "../durable-objects.ts";
import { questionVectorMs, questionVectorOf } from "../embedder.ts";
import { personalWorkspaceId } from "../personal-workspace.ts";
import {
  readableIn,
  readableMemoriesIn,
  memoryPin,
  versionKeyOf,
} from "./access.ts";
import type { PinnedMemory } from "./access.ts";
import {
  entityNamesOf,
  profileFor,
  sharedEntityRefPrefix,
} from "./memories.ts";
import { standingMemoriesOf } from "./memory-listing.ts";
import { memberGroupsOf, personReaderFor, readerFor } from "./readers.ts";
import type { Reach, ReaderEnv } from "./readers.ts";
import { memoryKeyOf, questionSchema, saidOf } from "./recall-contract.ts";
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
  Pick<Env, "EMBEDDER" | "MODEL_FILES" | "RUNTIME_PROFILE" | "WORKSPACES">;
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
  env: BrainEnv &
    ReaderEnv &
    Pick<Env, "EMBEDDER" | "MODEL_FILES" | "RUNTIME_PROFILE">,
  personId: string,
  recall: Recall,
  sources: "search" | "automatic" | "sdk",
  membership?: Membership,
  embedding?: ReturnType<typeof meaningOf>
): Promise<{ request: RecallRequest; company?: Reader }> => {
  const { question: asked, budget, asOf, teams } = recall;
  // Code can never ask for memories or have them affect its budget.
  const only = sources === "sdk" ? "passages" : recall.only;
  const question = checked(questionSchema, asked);
  const reach = reachOf(recall);
  const [member, meaning] = await Promise.all([
    membership ??
      memberGroupsOf(env, personId, sources === "sdk" ? "sdk" : reach),
    // Only current passages can be found by meaning.
    asOf === undefined && only !== "memories"
      ? (embedding ?? meaningOf(env, question))
      : {},
  ]);
  return {
    ...(sources === "automatic" && reach === "person"
      ? { company: readerFor(member, "company") }
      : {}),
    request: {
      question,
      reader: readerFor(member, reach, teams),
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
  | readonly [shared: Finding]
  | readonly [shared: Finding, own: OwnFinding];

/**
 * What the reader's own store found, with, of each subject of it linked
 * to a shared one, the shared memories its corrections corrected, which
 * it stands on (`unstandingOf`): pinned with what links it (`linkPins`).
 */
type OwnFinding = Finding & {
  standing: ReadonlyMap<EntityId, readonly ErasedMemory[]>;
};

/**
 * Which of the sources (`producer:id`) a recall's stores found its caller
 * withholds (brain-search.ts `toldStanding`): of those under `prefixes`
 * alone, which the stores are told it checks (the request's `checked`),
 * so they say what they found of them beyond their lists apart. `of` is
 * asked once a search, after the stores answered and before anything is
 * packed of what they found (across.ts `findingsWithout`), so nothing
 * withheld takes room, cuts the pack short or counts as found; and, for
 * the recall before a question, once more of a pass's sources before it
 * is handed over (`TurnPass`).
 */
export interface Withhold {
  prefixes: readonly string[];
  of: (sources: readonly string[]) => Promise<ReadonlySet<string>>;
}

/**
 * Every source `found` names under `prefixes`: its passages', its
 * memories', and the ones the stores name beyond their lists, for a
 * term (`checkedTerms`) or a capped part (`capped`).
 */
const checkedIn = (found: Findings, prefixes: readonly string[]): string[] =>
  [
    ...new Set(
      found.flatMap((finding) => [
        ...[
          ...finding.words,
          ...finding.stopWords,
          ...finding.exact,
          ...finding.meaning,
          ...finding.checkedTerms,
        ].map(({ source }) => source),
        ...finding.capped.flatMap(({ past }) => (past === null ? [] : [past])),
        ...Object.values(finding.memories).flatMap((list) =>
          list.flatMap(({ source }) => (source === null ? [] : [source.source]))
        ),
      ])
    ),
  ].filter((source) => prefixes.some((prefix) => source.startsWith(prefix)));

/** `found` without `withheld`: `found` itself when that is nothing. */
const findingsLeft = (
  request: RecallRequest,
  found: Findings,
  withheld: ReadonlySet<string>,
  other?: Findings
): Findings => {
  if (withheld.size === 0) {
    return found;
  }
  const { question, checked: prefixes } = request;
  if (prefixes === undefined) {
    throw new Error(
      "A recall withholds sources the stores weren't told it checks"
    );
  }
  const [shared, own] = findingsWithout(
    { question, checked: prefixes },
    found,
    (source) => withheld.has(source),
    other
  );
  if (shared === undefined) {
    throw new Error("A recall found nothing in the shared store");
  }
  // What the own store's links stand on is of the subjects, which
  // withholding leaves as they were.
  return own === undefined || found[1] === undefined
    ? [shared]
    : [shared, { ...own, standing: found[1].standing }];
};

/** `items` of a pack, each citing its source as its producer named it. */
const recalledItems = (items: Pack["items"]): RecalledItem[] =>
  items.map(({ source, version, position, text, whole, found, readAt }) => ({
    source: sourceRefOf(source),
    version,
    position,
    text,
    whole,
    found,
    ...(readAt === undefined ? {} : { readAt }),
  }));

/**
 * The store each memory `findings` found is in (`findingsOf`: the shared
 * store's first, then the reader's own), by id.
 */
const storesOf = (findings: readonly Finding[]): Map<string, MemoryStore> =>
  new Map(
    findings.flatMap(({ memories }, at) =>
      [...memories.words, ...memories.entities, ...memories.rivals].map(
        ({ id }) => [id, at === 0 ? "shared" : "own"] as const
      )
    )
  );

/**
 * What a pack hands over, as one comparable value: each item's citation,
 * text and how it was found, the memories by id, the contested facts, the
 * words it says were not found and whether it was cut short. A memory's
 * way of being found is left out: the model is never told it (turn-recall.ts
 * `forModel`), and `isThin` reads a memory found by words or by entities
 * alike.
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
    memories.map(({ memory }) => memory),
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

/** A person's use of memories, per store (`usedOf`), for its requests. */
type Used = Record<MemoryStore, NonNullable<RecallRequest["used"]>>;

/**
 * The last time a search handed each memory to `personId`'s own chat,
 * at or before `until`, as their Workspace keeps it with the run
 * (workspace.ts `memoriesUsed`). A handover says nothing about whether
 * it helped. Each store uses it for freshness only after relevance and
 * explicit confirmation (including corrections) have tied. Their
 * own use alone, and only in the requests: no store keeps it. Read
 * alongside the question's embedding, within the same bound
 * (`questionVectorMs`), so it adds no wait to a recall that has one. A
 * ranking hint: a lookup that fails or is slow leaves the recall unranked
 * by use, logged by the error's name alone, never failed.
 */
const usedOf = async (
  env: Pick<Env, "WORKSPACES" | "DURABLE_OBJECT_JURISDICTION">,
  personId: string,
  until: Date
): Promise<Used> => {
  try {
    return await withinTime(
      async () =>
        await workspace(env, personalWorkspaceId(personId)).memoriesUsed(
          until.getTime()
        ),
      questionVectorMs
    );
  } catch (error) {
    log.warn("brain.recall.without_use", {
      error: error instanceof Error ? error.name : "unknown",
    });
  }
  return { own: new Map(), shared: new Map() };
};

const factKeyOf = ({ about, attribute }: Pick<Memory, "about" | "attribute">) =>
  JSON.stringify([about, attribute]);

const closeByMeaning = (hit: { score: number }) => hit.score >= 0.5;

/**
 * A weak automatic match can block every later connector call. For example,
 * "mail" alone brings a team's inbox notes into a request to check email.
 * Keep a restricted answer when the question names an entity, has an exact
 * match, shares two telling words (one if there is only one), or matches by
 * meaning well above the search floor. With the shipped model the team's
 * inbox note scored below 0.50 on unrelated mail tasks and above it on the
 * questions about that note. Explicit searches keep the full search floor.
 */
const sharedForTurn = async (
  store: Brain,
  request: RecallRequest,
  reader: Reader,
  shared: Finding,
  used: Used["shared"]
): Promise<Finding> => {
  const minimum = Math.min(2, termsOf(request.question).telling.length);
  const strong = (hit: { words: number }) => hit.words >= minimum;
  const { words, stopWords, exact, meaning, memories } = shared;
  if (
    stopWords.length === 0 &&
    words.every(strong) &&
    meaning.every(closeByMeaning) &&
    memories.words.every(strong) &&
    memories.entities.every((hit) => hit.step === 0)
  ) {
    return shared;
  }
  const versions = new Map(
    [...words, ...stopWords, ...meaning, ...exact].map((hit) => [
      versionKeyOf(hit),
      { source: hit.source, version: hit.version },
    ])
  );
  const matched = [...memories.words, ...memories.entities, ...memories.rivals];
  const ids = new Set(matched.map(({ id }) => id));
  const [visible, readable] = await Promise.all([
    readableIn(store, reader, [...versions.values()]),
    readableMemoriesIn(store, reader, [...ids]),
  ]);
  if (visible.length === versions.size && readable.length === ids.size) {
    return shared;
  }
  const open = new Set(visible.map(versionKeyOf));
  const restricted = (hit: { source: string; version: number }) =>
    !open.has(versionKeyOf(hit));
  const allowed = new Set(readable.map(({ memory }) => memory));
  // Count every side when deciding whether a contested fact is restricted.
  // Never show just the company side of a disagreement the person can see.
  const contested = new Set<string>();
  const checkSides = (hits: readonly Memory[]) => {
    for (const hit of hits) {
      if (hit.contested && !allowed.has(hit.id)) {
        contested.add(factKeyOf(hit));
      }
    }
  };
  checkSides(matched);
  const common = (hit: Memory) =>
    allowed.has(hit.id) && !contested.has(factKeyOf(hit));
  // The index finds candidates containing the words in any order.
  const parts = exactsOf(request.question);
  if (
    exact.some(
      (hit) => restricted(hit) && foundIn(hit.text, parts, hit.parts).length > 0
    ) ||
    words.some((hit) => strong(hit) && restricted(hit)) ||
    meaning.some((hit) => closeByMeaning(hit) && restricted(hit)) ||
    memories.entities.some((hit) => hit.step === 0 && !common(hit)) ||
    memories.words.some((hit) => strong(hit) && !common(hit))
  ) {
    return shared;
  }
  // Rebuild terms, caps and contested groups from the company search.
  // Reuse the already ranked public meaning hits without another vector scan.
  const company = await store.find({
    question: request.question,
    budget: request.budget,
    reader,
    used,
    ...(request.asOf === undefined ? {} : { asOf: request.asOf }),
    ...(request.only === undefined ? {} : { only: request.only }),
    ...(request.checked === undefined ? {} : { checked: request.checked }),
  });
  // Keep only memories both readers found. The company alone may see an
  // older fact that a team correction superseded, or a different dispute.
  for (const list of Object.values(company.memories)) {
    checkSides(list);
  }
  // A team-only alias can find a public fact the company search misses.
  // Keep the person's direct facts available to contest a linked correction,
  // without ranking them or bringing back incidental team hits.
  const direct = new Set(shared.subjects.map(({ entity }) => entity));
  const kept = {
    words: company.memories.words.filter(common),
    entities: company.memories.entities.filter(common),
    rivals: company.memories.rivals.filter(common),
  };
  const seen = new Set(
    Object.values(kept)
      .flat()
      .map(({ id }) => id)
  );
  const counterparts = matched.filter(
    (hit) =>
      hit.object === null && hit.attribute !== null && direct.has(hit.about)
  );
  for (const hit of counterparts) {
    if (!seen.has(hit.id)) {
      kept.rivals.push(hit);
      seen.add(hit.id);
    }
  }
  return {
    ...company,
    subjects: shared.subjects,
    otherSubjects: shared.otherSubjects,
    meaning: meaning.filter((hit) => !restricted(hit)),
    memories: kept,
  };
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
 * along the entities a question names or as a rival, which that link may
 * have reached, nor linked to the shared subject (`linkedAbout`). Those
 * its own words find are still found, as theirs, named by no shared
 * entity. With what each that stands rests on (`OwnFinding`).
 */
const withheldLinks = (
  finding: Finding,
  { withheld, standing }: CheckedLinks
): OwnFinding => {
  if (withheld.size === 0) {
    return { ...finding, standing };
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
    subjects: finding.subjects.map((subject) =>
      withheld.has(subject.entity) ? { ...subject, linked: null } : subject
    ),
    memories: {
      words: finding.memories.words.map(unlinked),
      entities: finding.memories.entities.filter(kept),
      rivals: finding.memories.rivals.filter(kept),
    },
  };
};

/**
 * What every store `request`'s reader may read from finds for it: the shared
 * store, and their own when the reader names them (`ownBrainOf`), the
 * shared store first, as ties go to the store given first. With `used`,
 * each store is given the reader's use of its own memories (`usedOf`).
 */
const findingsOf = async (
  env: BrainEnv,
  request: RecallRequest,
  used?: Used,
  company?: Reader
): Promise<Findings> => {
  const store = brain(env);
  const own = ownBrainOf(env, request.reader);
  const found = await store.find({
    ...request,
    ...(used && { used: used.shared }),
    ...(own && { links: "shared" as const }),
  });
  if (!own) {
    return [found];
  }
  const shared =
    company && used
      ? await sharedForTurn(store, request, company, found, used.shared)
      : found;
  // Only a subject the reader actually named, as visible in this search.
  // Never send a name to the personal store or resolve a link by spelling.
  const { otherSubjects } = shared;
  const ranked = shared.subjects.map(({ entity }) => entity);
  const findOwn = async (others: EntityId[]) => {
    const local = await own.find({
      ...request,
      ...(used && { used: used.own }),
      links: { prefix: sharedEntityRefPrefix, ranked, others },
    });
    const links = await unstandingOf(env, own, request.reader, local);
    return { local, links };
  };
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
      subjects: [...subjects],
    });
    shared.subjects.push(...extra.subjects);
    shared.memories.rivals.push(...extra.rivals);
    if (extra.subjects.length !== subjects.size) {
      // A witness disappeared between reads. Rebuild the walk from
      // verified seeds alone: even a distant hit may have depended on
      // the missing name or displaced an independent hit at the limit.
      const verified = await findOwn(
        extra.subjects.map(({ entity }) => entity)
      );
      return [shared, withheldLinks(verified.local, verified.links)];
    }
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
interface Packed {
  pack: RecalledPack;
  request: RecallRequest;
  found: Findings;
  checks: readonly string[];
  withheld: ReadonlySet<string>;
  findings: Findings;
  packed: Pack;
  first?: Packed | undefined;
  original?: Original | undefined;
}

/** `found` packed for `request` without `withheld`. */
const packedFrom = (
  personId: string,
  {
    request,
    found,
    checks,
    withheld,
    first,
  }: Pick<Packed, "request" | "found" | "checks" | "withheld" | "first">
): Packed => {
  const findings = findingsLeft(request, found, withheld, first?.found);
  const original = first && {
    question: first.request.question,
    findings: findingsLeft(first.request, first.found, withheld, found),
  };
  const packed = packAcross(
    request.question,
    request.budget.tokens,
    findings,
    original
  );
  return {
    pack: recalledOf(packed, findings, personId, original),
    first,
    original,
    request,
    found,
    checks,
    withheld,
    findings,
    packed,
  };
};

/**
 * `recallAs`'s pack, with what it was packed from: the request, what each
 * store found, what of it was withheld (`withheld`, of the sources under
 * `withhold`'s prefixes it found, `checks`), and the pack as the stores'
 * contract gives it.
 */
const packedAs = async (
  env: RecallEnv,
  personId: string,
  recall: Recall,
  {
    mode = "search",
    usage,
    membership,
    embedding,
    literal,
    withhold,
  }: {
    mode?: "automatic" | "search";
    usage?: Promise<Used> | undefined;
    membership?: Membership | undefined;
    embedding?: ReturnType<typeof meaningOf> | undefined;
    literal?: Promise<Packed> | undefined;
    withhold?: Withhold | undefined;
  } = {}
): Promise<Packed> => {
  // Ranked by their use only where the answer reaches them alone: a
  // recall as their teams or the company (a channel, a thread, a turn
  // they didn't start, code) is ordered as for anyone, and
  // their Workspace isn't asked.
  const [{ request: asked, company }, used] = await Promise.all([
    recallRequestAs(env, personId, recall, mode, membership, embedding),
    reachOf(recall) === "person"
      ? (usage ?? usedOf(env, personId, recall.asOf ?? new Date()))
      : undefined,
  ]);
  const request =
    withhold === undefined
      ? asked
      : { ...asked, checked: [...withhold.prefixes] };
  const found = await findingsOf(env, request, used, company);
  const checks =
    withhold === undefined ? [] : checkedIn(found, withhold.prefixes);
  const withheld =
    withhold === undefined || checks.length === 0
      ? new Set<string>()
      : await withhold.of(checks);
  const first = await literal;
  return packedFrom(personId, {
    request,
    found,
    first,
    checks: first ? [...first.checks, ...checks] : checks,
    withheld: first ? new Set([...first.withheld, ...withheld]) : withheld,
  });
};

/** Of `pins`, each first of its memory, none of those in `seen`. */
const once = (pins: PinnedMemory[], seen = new Set<string>()) =>
  pins.filter((pin) => {
    const key = memoryKeyOf(pin);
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
  const handed = pack.memories.map(memoryKeyOf);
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
  const relations = [...own.memories.entities, ...own.memories.rivals].flatMap(
    ({ id, via }) => (via && ownIds.has(id) ? via : [])
  );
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
      new Set(handed)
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
 * The pins of `each` (`linkPins`) as one for `pack`: each memory's first,
 * resting ones only where `pack` doesn't hand that memory over, standing
 * ones even where it does.
 */
const joinedPins = (
  pack: RecalledPack,
  ...each: ReturnType<typeof linkPins>[]
): ReturnType<typeof linkPins> => ({
  resting: once(
    each.flatMap(({ resting }) => resting),
    new Set(pack.memories.map(memoryKeyOf))
  ),
  standing: once(each.flatMap(({ standing }) => standing)),
});

const pinsFor = (
  pack: RecalledPack,
  findings: Findings,
  original?: Original
) => {
  const pins = linkPins(findings, pack);
  return original
    ? joinedPins(pack, pins, linkPins(original.findings, pack))
    : pins;
};

/**
 * `packedAs`'s pack, whether the person's own store made it differ
 * (`differsByOwn`) and the pins of the links it rests on (`linkPins`).
 * Where something found was withheld (`Withhold`), both are also as what
 * was found would be handed over: withholding never lowers the chat's
 * mark nor drops a pin.
 */
const withOwnership = (
  { pack, request, found, findings, packed, first, original }: Packed,
  personId: string
) => {
  const fromOwn = differsByOwn(request, findings, packed, original);
  const pins = pinsFor(pack, findings, original);
  if (found === findings && first?.found === original?.findings) {
    return { pack, fromOwn, ...pins };
  }
  const unfiltered = first && {
    question: first.request.question,
    findings: first.found,
  };
  const whole = packAcross(
    request.question,
    request.budget.tokens,
    found,
    unfiltered
  );
  const wholePins = pinsFor(
    recalledOf(whole, found, personId, unfiltered),
    found,
    unfiltered
  );
  return {
    pack,
    fromOwn: fromOwn || differsByOwn(request, found, whole, unfiltered),
    ...joinedPins(pack, pins, wholePins),
  };
};

/** A pack, whether the person's own store made it differ, and the pins it rests on. */
type Owned = ReturnType<typeof withOwnership>;

/**
 * A pass of a turn's recall (`startTurnRecallAs`), as `withOwnership`
 * gives it, with the sources under its `Withhold`'s prefixes it found
 * and didn't withhold (`kept`), and `without`: the pass packed again
 * from what it found, within `tokens`, without `fallen` too, as though
 * the stores had found it so. Only in memory, with no read: so what fell
 * after the pass read what stands, while the analysis or the second pass
 * ran, is never handed over (turn-recall.ts `recalled`). What it
 * withheld before stays withheld; and its mark and pins are joined with
 * the pass's own, so packing it again never lowers the chat's mark nor
 * drops a pin.
 */
export interface TurnPass extends Owned {
  kept: readonly string[];
  without: (fallen: ReadonlySet<string>, tokens: number) => Owned;
}

/** `packed` as a pass of a turn's recall (`TurnPass`). */
const turnPassOf = (packed: Packed, personId: string): TurnPass => {
  const owned = withOwnership(packed, personId);
  return {
    ...owned,
    kept: packed.checks.filter((source) => !packed.withheld.has(source)),
    without: (fallen, tokens) => {
      const again = withOwnership(
        packedFrom(personId, {
          request: { ...packed.request, budget: { tokens } },
          found: packed.found,
          first: packed.first,
          checks: packed.checks,
          withheld: new Set([...packed.withheld, ...fallen]),
        }),
        personId
      );
      return {
        pack: again.pack,
        fromOwn: owned.fromOwn || again.fromOwn,
        ...joinedPins(again.pack, again, owned),
      };
    },
  };
};

/**
 * Start a turn's search and profile together, from the same membership.
 * A rewrite can reuse the person's ranking hints, never their access:
 * it resolves membership again after the model answers.
 */
export const startTurnRecallAs = (
  env: RecallEnv,
  personId: string,
  {
    question,
    budget,
    personal,
    withhold,
  }: Pick<Recall, "question" | "budget" | "personal"> & { withhold?: Withhold }
) => {
  // Only the question vector and usage hints can cross the analysis.
  // Read both questions and the profile under one new membership, even
  // if the analysis fails or suggests no different wording.
  const embedding = meaningOf(env, checked(questionSchema, question));
  const usage = personal ? usedOf(env, personId, new Date()) : undefined;
  const start = () => {
    const membership = memberGroupsOf(
      env,
      personId,
      personal ? "person" : "company"
    );
    const profile = async () =>
      await profileFor(env, personReaderFor(await membership), budget);
    const search = async (
      query: string,
      tokens: number,
      original?: Promise<Packed>
    ) =>
      await packedAs(
        env,
        personId,
        { question: query, budget: { tokens }, personal, company: !personal },
        {
          mode: "automatic",
          usage,
          membership,
          literal: original,
          withhold,
          embedding: query === question ? embedding : undefined,
        }
      );
    const literal = search(question, budget.tokens);
    const first = async () => turnPassOf(await literal, personId);
    return {
      profile: personal ? profile() : undefined,
      first: first(),
      followUp: async (query: string, tokens: number) =>
        turnPassOf(await search(query, tokens), personId),
      resolved: async (query: string) =>
        turnPassOf(await search(query, budget.tokens, literal), personId),
    };
  };
  const { first, profile } = start();
  return { first, profile, afterAnalysis: start };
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
  mode: "automatic" | "search" = "search",
  withhold?: Withhold
): Promise<{
  pack: RecalledPack;
  fromOwn: boolean;
  resting: PinnedMemory[];
  standing: PinnedMemory[];
}> =>
  withOwnership(
    await packedAs(env, personId, recall, { mode, withhold }),
    personId
  );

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
  const { pack } = await packedAs(env, personId, recall);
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
  env: BrainEnv &
    ReaderEnv &
    Pick<Env, "EMBEDDER" | "MODEL_FILES" | "RUNTIME_PROFILE">,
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
  const { items, notFound, truncated } = packAcross(
    request.question,
    request.budget.tokens,
    await findingsOf(env, request)
  );
  return { items: recalledItems(items), notFound, truncated };
};

/** Where an item of a pack is: its source, version and place. */
const placeOf = ({ source, version, position }: RecalledItem): string =>
  JSON.stringify([sourceKeyOf(source), version, position]);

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

/**
 * Of two copies of one memory, the fuller: the one that takes more of the
 * budget holds all the other does (its statement, then its quote, then the
 * passage around it: a memory's quote and passage are its own, whatever
 * the question), `one` on a tie.
 */
const fuller = (
  one: RecalledMemory,
  other: RecalledMemory | undefined
): RecalledMemory =>
  other !== undefined && memoryTokens(other) > memoryTokens(one) ? other : one;

/**
 * The copies of one passage two recalls hold, `one` and `other` (if any):
 * one of them when its text holds the other's (the whole passage, or the
 * same excerpt), else both. Each recall chose its excerpt for its own
 * question (pack.ts `quoteOf`), so neither need hold the other: the
 * opening one found and the answer the other did are both kept, which
 * both recalls' budgets already paid for.
 */
const excerpts = (
  one: RecalledItem,
  other: RecalledItem | undefined
): RecalledItem[] => {
  if (other === undefined || one.text.includes(other.text)) {
    return [one];
  }
  return other.text.includes(one.text) ? [other] : [one, other];
};

/**
 * Two recalls for one reader as one pack, `second` packed within what
 * `first` left of the budget (`recalledTokens`), so nothing of either is
 * left out for room: the first's passages and memories in their order,
 * then the second's others in theirs. A memory both hold is held once, as
 * the fuller copy, which holds all the other does. A passage both hold
 * (the same place of the same version) is held once when one excerpt
 * holds the other, else as both excerpts, the second's right after the
 * first's (`excerpts`). So nothing shows less than either recall gave,
 * and the pack takes no more than both did: within the budget. What was
 * not found is the second's (asked for what the first meant), true of the
 * pack. A
 * contested fact is listed with every side either recall listed: each
 * packed every side of a fact or none. Cut short when either was.
 */
export const mergeRecalled = (
  first: RecalledPack,
  second: RecalledPack
): RecalledPack => {
  const secondItems = new Map(
    second.items.map((item) => [placeOf(item), item])
  );
  const secondMemories = new Map(
    second.memories.map((memory) => [memoryKeyOf(memory), memory])
  );
  const firstPlaces = new Set(first.items.map((item) => placeOf(item)));
  const firstKeys = new Set(
    first.memories.map((memory) => memoryKeyOf(memory))
  );
  const facts = new Map<string, Pack["contested"][number]>();
  for (const { about, attribute, memories } of [
    ...first.contested,
    ...second.contested,
  ]) {
    const key = factKeyOf({ about, attribute });
    const sides = facts.get(key)?.memories ?? [];
    facts.set(key, {
      about,
      attribute,
      memories: [...new Set([...sides, ...memories])],
    });
  }
  return {
    items: [
      ...first.items.flatMap((item) =>
        excerpts(item, secondItems.get(placeOf(item)))
      ),
      ...second.items.filter((item) => !firstPlaces.has(placeOf(item))),
    ],
    memories: [
      ...first.memories.map((memory) =>
        fuller(memory, secondMemories.get(memoryKeyOf(memory)))
      ),
      ...second.memories.filter(
        (memory) => !firstKeys.has(memoryKeyOf(memory))
      ),
    ],
    contested: [...facts.values()],
    notFound: second.notFound,
    truncated: first.truncated || second.truncated,
  };
};
