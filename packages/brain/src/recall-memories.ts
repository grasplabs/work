import {
  attributeAliases,
  entityKinds,
  memoryAttributeSchema,
  recallLimit,
  vectorModelNameOf,
} from "./contract.ts";
import type {
  Counterparts,
  CounterpartsRequest,
  ErasedMemory,
  Finding,
  FoundMemory,
  Reader,
  RecallRequest,
} from "./contract.ts";
import { foldIdentifier, foldName } from "./entities.ts";
import {
  IdentityLimitError,
  identityBatches,
  memoryScope,
  identityMapping,
  resolveIdentity,
} from "./identity.ts";
import {
  endedAtSql,
  eligibleReport,
  executeMemories,
  candidatesOuter,
  chosenMemories,
  memoriesByWords,
  memoriesSql,
  memoryOf,
  rankedMemoryOf,
  memoryRows,
  restingMemoriesOf,
  retiredSql,
  orderOf,
  visibleSql,
} from "./memories.ts";
import type {
  CandidateRow,
  MemoryRow,
  MemorySearch,
  MemoryStatement,
} from "./memories.ts";
import { memoryScores, nearestMemories } from "./memory-vectors.ts";
import { byBytes, byFreshness, foundOrder } from "./order.ts";
import { readableSql } from "./reader-sets.ts";
import type { WayRunner } from "./recall-counts.ts";
import { jsonSlices, sqliteStringMaxBytes } from "./sql-lists.ts";
import { hasTellingWord, sequenceOf, termsOf, wordsOf } from "./words.ts";

// Memories in recall (GRA-1742): what recall.ts `find` adds to the
// passages. Two ways, a few statements each, all synchronous, so a recall
// stays one read of one snapshot:
//
// - Words: the current memories the reader may read that hold the
//   question's telling words (memories.ts `memoriesByWords`), scored on
//   their own words alone.
// - Entities: the entities the question names (a name a memory the
//   reader may read gave, held in the question as whole words, or an exact
//   identifier written in it), then one or two steps along the relations
//   the reader may read that are current as of the moment asked. An entity
//   with more than `hubRelationsMax` such relations is a hub: it is never
//   stepped through, so one entity related to almost everything neither
//   floods the pack nor slows recall. What is returned: every fact of an
//   entity reached, and every relation whose two ends were both reached
//   (a relation is a memory about both, GRA-1742), at the step of its
//   nearer end, or of its other end when the nearer is a hub; a relation
//   leading to an entity not reached (a third step) is not. Nearest step
//   first, at most `recallLimit`, the contract's bound on each way's list.
//   A question asking for an attribute can reserve places for answers
//   on neighbours together with their supporting relations before the
//   nearest-first cut.
//
// And, for each memory found that is contested, the other current sides
// the reader may read, so the pack carries both with their sources.
//
// Every statement filters by the reader inside itself before anything is
// counted, ordered or cut (memories.ts `visibleSql`, `memoriesSql`): a
// named entity is one a readable memory names so, a hub is counted on
// the current relations the reader may read, and every order is on a
// memory's own fields. So what a reader gets is what a store without the
// memories hidden from them would give.

/**
 * Most current relations the reader may read before an entity is a hub,
 * not stepped through. GRA-1742 asks for "a cap on entities that are
 * connected to almost everything"; the number is ours, chosen here: well
 * above the relations a person, customer or supplier usually has, well
 * below a company-wide tool or team. Measure before moving it.
 */
export const hubRelationsMax = 25;

/** Steps along relations from a named entity: one or two (GRA-1742). */
export const stepsMax = 2;

/** Punctuation and symbols at either end of a word of the question. */
const edges = /^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu;

/** Runs of white space. */
const spaces = /\s+/u;

/** A possessive ending on a name, as in "Acme’s status". */
const possessive = /['’]s$/iu;
// Dropping the ending of “it's” would name IT and bring a restricted
// team's memories into an unrelated request.
const contraction =
  /^(?:[Ii]t|[Hh]e|[Ss]he|[Tt]hat|[Tt]here|[Hh]ere|[Ww]hat|[Ww]ho|[Ww]here|[Ww]hen|[Ww]hy|[Hh]ow|[Ll]et)['’]s$/u;

const vocabulary = memoryAttributeSchema.options.map((attribute) => ({
  attribute,
  parts: attribute.split("_"),
  aliases: sequenceOf(attributeAliases[attribute] ?? ""),
}));
const attributeWords = new Set(
  vocabulary.flatMap(({ parts, aliases }) => [...parts, ...aliases])
);
const requestedAttributes = (words: Set<string>) =>
  new Set<string>(
    vocabulary.flatMap(({ attribute, parts, aliases }) =>
      parts.every((word) => words.has(word)) ||
      aliases.some((word) => words.has(word))
        ? [attribute]
        : []
    )
  );

const qualifiers = new Set<string>([
  ...entityKinds,
  ...sequenceOf(
    "department group afdeling groep abteilung gruppe équipe service département groupe equipo departamento grupo"
  ),
]);

const sentenceEnd = /[.!?…][\p{Pe}\p{Pf}"']*$/u;
const quoted = /^["'“‘«„].+["'”’»“][.!?,;:]*$/u;
const withoutPossessive = (word: string) =>
  contraction.test(word) ? word : word.replace(possessive, "");

const nameTokens = (words: string[], bare: string[]) =>
  bare.flatMap((raw, index) => {
    const name = withoutPossessive(raw);
    const written = words[index] ?? "";
    return name
      .normalize("NFKC")
      .split(spaces)
      .map((part) => ({
        key: foldName(part),
        part,
        written,
        possessive: name !== raw,
      }));
  });

type NameTokens = ReturnType<typeof nameTokens>;
const capitalized = /^\p{Lu}/u;
const germanDeterminer =
  /^(?:d(?:er|ie|as|em|en|es)|(?:ein|kein|mein|dein|sein|unser|euer|eur|ihr)(?:e|en|em|er|es)?)$/u;

// A sentence starts with a capital anyway. A German determiner can
// likewise introduce a capitalized common noun. In both cases let
// readable prose decide, just as for a word typed in lowercase.
const cueFor = (
  tokens: NameTokens,
  token: NameTokens[number],
  index: number
) => {
  const { key, part, written } = token;
  const previous = tokens[index - 1];
  if (/^\p{Lu}{2,}$/u.test(part)) {
    return "acronym";
  }
  if (
    /\p{Lu}/u.test(part.slice(1)) ||
    (capitalized.test(part) &&
      (token.possessive ||
        (previous &&
          !sentenceEnd.test(previous.written) &&
          !germanDeterminer.test(previous.key))))
  ) {
    return "capital";
  }
  if (quoted.test(written)) {
    return "quoted";
  }
  const after = tokens[index + 1];
  if (
    after &&
    !sentenceEnd.test(written) &&
    !qualifiers.has(key) &&
    !attributeWords.has(key) &&
    qualifiers.has(after.key)
  ) {
    return "qualified";
  }
  return null;
};

const nameCues = (words: string[], bare: string[]) => {
  const tokens = nameTokens(words, bare);
  const cues = new Map<string, NonNullable<ReturnType<typeof cueFor>>>();
  for (const [index, token] of tokens.entries()) {
    const { key } = token;
    const cue = cueFor(tokens, token, index);
    if (
      cue &&
      (cue === "acronym" ||
        !cues.has(key) ||
        (cue === "capital" && cues.get(key) !== "acronym"))
    ) {
      cues.set(key, cue);
    }
  }
  return cues;
};

const nameWord = (word: string, cues: ReturnType<typeof nameCues>) => {
  const cue = cues.get(word);
  // The passage stop lists omit two English modals that are also names.
  if (
    (!hasTellingWord(word) || word === "can" || word === "may") &&
    cue !== "acronym"
  ) {
    return [
      word,
      (cue === "capital" || cue === "quoted") && word.length >= 3
        ? "person"
        : "stop",
    ] as const;
  }
  return [word, cue ? "name" : "probe"] as const;
};

/** What the question may name an entity by (`namedBy`). */
interface Named {
  /**
   * The question's words as names are folded, in order: as written, and,
   * when it differs, without the punctuation at either end of each word.
   * A final possessive also counts as punctuation for name matching.
   * A name the question holds is a run of one form's words.
   */
  forms: ReturnType<typeof nameWord>[][];
  /** Its identifiers, each `[type, folded]`. */
  identifiers: [string, string][];
}

/**
 * What the question may name an entity by, as names and identifiers are
 * compared (entities.ts): its words folded as names are, as written and
 * without the punctuation at either end of each word, so a name is found
 * only as whole words of one form; and each word as an email and as a
 * reference. Folded whole, then split: a mark may fold into a space
 * ("x´y" is "x y").
 * No recogniser of names: an entity is found only by a name or identifier
 * a memory gave it, exactly. Its size is the question's, which the
 * contract bounds (`questionMaxLength`).
 */
const namedBy = (question: string): Named => {
  const words = question.split(spaces).filter((word) => word.length > 0);
  const bareWords = words.map((word) => word.replaceAll(edges, ""));
  const cues = nameCues(words, bareWords);
  const identifiers = new Map<string, [string, string]>();
  for (const word of new Set([...words, ...bareWords])) {
    if (word.includes("@")) {
      const email = foldIdentifier({ type: "email", value: word });
      identifiers.set(`email ${email}`, ["email", email]);
    }
    if (word.includes(":")) {
      identifiers.set(`ref ${word}`, ["ref", word]);
    }
  }
  const forms = new Map<string, string[]>();
  const variants = [words, bareWords];
  if (bareWords.some((word) => possessive.test(word))) {
    variants.push(bareWords.map(withoutPossessive));
  }
  for (const form of variants) {
    const folded = foldName(form.join(" "));
    forms.set(
      folded,
      folded.split(" ").filter((word) => word.length > 0)
    );
  }
  return {
    forms: [...forms.values()]
      .filter((form) => form.length > 0)
      .map((form) => form.map((word) => nameWord(word, cues))),
    identifiers: [...identifiers.values()],
  };
};

/**
 * `?1` the question's forms (JSON, `Named.forms`), `?4` the moment, `?5`
 * its identifiers (JSON, each `[type, folded]`): the entities a memory the
 * reader may read, learned and not retired by then (memories.ts
 * `retiredSql`: a forgotten memory names nothing, as for a find), gives a
 * name the question holds as whole words, or one of its identifiers, each
 * with the least such memory as its witness.
 *
 * A name the question holds is a run of one form's words, so each run is
 * sought in the index of names (`entity_names_folded_idx`) by equality:
 * every word, and a run one word longer only while some name begins with
 * the run and a space (one probe of the same index, at most one row). The
 * question's words are a table of their own, read by position, so a step
 * costs the same however far into the question it is. What it reads is a
 * few rows a step, and its steps are at most each word of the question
 * times the words of the longest name a run of it begins, and one: never
 * more for the names the store holds, alike or not. (At the contract's
 * limits a question folds into 6,001 words, and a name into 250.)
 *
 * The probe asks only whether to seek further, of any name: what is found
 * is a name equal to a run, checked against the reader, so a name the
 * reader may not read never changes the answer; it costs the steps a
 * readable one does, and nothing for the names that share its first words.
 */
const namedSql = `
WITH RECURSIVE ${readableSql},
words (form, position, word, cue) AS MATERIALIZED (
  SELECT form.key, word.key, word.value ->> 0, word.value ->> 1
  FROM json_each(?1) AS form, json_each(form.value) AS word
),
runs (form, next, run, cue) AS (
  SELECT form, position + 1, word, cue FROM words
  UNION ALL
  SELECT runs.form, runs.next + 1, runs.run || ' ' || words.word,
    CASE WHEN runs.cue='stop' AND words.cue='stop' THEN 'stop' ELSE 'name' END
  FROM runs CROSS JOIN words
    ON words.form = runs.form AND words.position = runs.next
  WHERE EXISTS (
    SELECT 1 FROM entity_names
    WHERE entity_names.type = 'name'
      AND entity_names.folded >= runs.run || ' '
      AND entity_names.folded < runs.run || '!'
  )
),
sought AS MATERIALIZED (SELECT DISTINCT run, cue FROM runs WHERE cue IN ('name','person','probe')),
held AS MATERIALIZED (
  SELECT entity_names.entity AS entity, entity_names.memory AS memory, sought.cue AS cue, CASE WHEN sought.cue='probe' THEN sought.run END AS probe
  FROM sought CROSS JOIN entity_names
    ON entity_names.type = 'name' AND entity_names.folded = sought.run
  UNION ALL
  SELECT entity_names.entity, entity_names.memory, 'identifier', NULL
  FROM json_each(?5) AS identifier
  CROSS JOIN entity_names
    ON entity_names.type = identifier.value ->> 0
    AND entity_names.folded = identifier.value ->> 1
)
SELECT held.entity AS entity, subject.id AS id, NULL AS linked, held.probe,
  min(m.id) AS memory
FROM held
CROSS JOIN entities AS subject ON subject.row = held.entity
CROSS JOIN memories AS m ON m.row = held.memory
WHERE (held.cue <> 'person' OR subject.kind='person')
  AND m.learned_at <= ?4 AND NOT ${retiredSql("m", "?4")}
  AND ${visibleSql("m")}
GROUP BY held.entity,held.probe`;

/**
 * `?1` shared entity ids (JSON, at most `linkedPerStatement`), `?4` the
 * moment, `?5` their reference prefix: the entities a memory the reader
 * may read, learned and not retired by then, gives the reference of one
 * of those ids, each with the least such id and memory. One seek of
 * `entity_names` an id.
 */
const linkedSql = `
WITH ${readableSql}
SELECT entity_names.entity AS entity, subject.id AS id,
  min(shared.value) AS linked, min(m.id) AS memory
FROM json_each(?1) AS shared
CROSS JOIN entity_names
  ON entity_names.type = 'ref' AND entity_names.folded = ?5 || shared.value
CROSS JOIN entities AS subject ON subject.row = entity_names.entity
CROSS JOIN memories AS m ON m.row = entity_names.memory
WHERE m.learned_at <= ?4 AND NOT ${retiredSql("m", "?4")}
  AND ${visibleSql("m")}
GROUP BY entity_names.entity`;

/**
 * Most shared ids `linkedSql` binds at once: each is a UUID, 39 bytes in
 * the list with its quotes and comma, so a slice stays well inside
 * `sqliteStringMaxBytes`. The shared store sends every subject it found
 * named, however many: they are read a slice at a time, in the same
 * synchronous read, so a long list is never refused and never cut.
 */
const linkedPerStatement = Math.floor(sqliteStringMaxBytes / 64);

/**
 * Whether the relation `m` is one the reader may read, current as of
 * `?4`: learned and started by then, not ended for the reader (memories.ts
 * `endedAtSql`), not yet expired.
 */
const currentRelationSql = `m.learned_at <= ?4 AND ${visibleSql("m")}
  AND (m.valid_from IS NULL OR m.valid_from <= ?4)
  AND (m.valid_until IS NULL OR m.valid_until > ?4)
  AND ${endedAtSql} IS NULL`;

const relationRows = (
  table: string,
  asked: string
) => `SELECT m.row FROM ${asked} AS asked
    CROSS JOIN ${table} AS m ON m.entity = asked.value AND m.object IS NOT NULL
    UNION SELECT m.row FROM ${asked} AS asked
    CROSS JOIN ${table} AS m ON m.object = asked.value`;

/**
 * `?1` entities (JSON rows) to step from, none a hub: the relations on
 * them the reader may read that are current as of `?4`, with both their
 * ends.
 */
const stepSql = memoriesSql({
  relations: true,
  scope: {
    eligible: eligibleReport,
    wholePairs: true,
    base: `WITH anchors AS MATERIALIZED (
  SELECT i.anchor AS value FROM json_each(?1) asked JOIN identity_map i ON i.card=asked.value
  ) ${relationRows("main.memories", "anchors")}`,
  },
  anchors:
    "SELECT value AS entity,NULL AS object FROM json_each(?1) WHERE ?20 IS ?20",
  base: relationRows("memories", "json_each(?1)"),
  filter: "judged.is_current = 1",
  columns: ", m.entity AS entity_end, m.object AS object_end",
  order: "m.row",
});

// Every arm a seek from this step's entities (and those reached) into
// memories' indexes: `memories_entity_object_idx` for an entity's facts
// and for the relations between two given entities, so a hub's own
// relations, out or in, are never read whole.
const stepRows = (
  table: string
) => `SELECT m.row FROM here CROSS JOIN ${table} AS m
      ON m.entity = here.entity
    WHERE here.whole = 1
    UNION SELECT m.row FROM here CROSS JOIN ${table} AS m
      ON m.object = here.entity
    WHERE here.whole = 1
    UNION SELECT m.row FROM here CROSS JOIN ${table} AS m
      ON m.entity = here.entity AND m.object IS NULL
    WHERE here.whole = 0
    UNION SELECT m.row FROM here CROSS JOIN reached
    CROSS JOIN ${table} AS m
      ON m.entity = here.entity AND m.object = reached.entity
    WHERE here.whole = 0
    UNION SELECT m.row FROM here CROSS JOIN reached
    CROSS JOIN ${table} AS m
      ON m.entity = reached.entity AND m.object = here.entity
    WHERE here.whole = 0`;

/**
 * `?1` one step of the walk (JSON: `here`, each `[row, whole]`; `before`,
 * the rows read whole at an earlier step; `reached`, every row the walk
 * has reached, this step's too): the current memories the reader may read
 * about the entities of this step, as candidates (memories.ts
 * `candidatesOuter`), for the walk to order and cut with the room it has
 * left (`byEntities`). Of an entity read `whole`, its facts and its
 * relations; of another (a hub, or one on the last step), its own facts
 * and its relations to entities the walk reached: a relation between two
 * reached entities is a memory about both (GRA-1742), and one leading
 * further is not. Those on an entity of an earlier step read whole are
 * left out: that step gave them already.
 */
const stepReadSql: MemoryStatement = {
  scope: {
    eligible: eligibleReport,
    wholePairs: true,
    base: `WITH here AS MATERIALIZED (
  SELECT i.anchor AS entity, asked.value ->> 1 AS whole FROM json_each(?1,'$.here') asked
  JOIN identity_map i ON i.card=asked.value ->> 0
), reached AS MATERIALIZED (
  SELECT i.anchor AS entity FROM json_each(?1,'$.reached') asked JOIN identity_map i ON i.card=asked.value
) ${stepRows("main.memories")}`,
  },
  relations: false,
  // The graph walk already knows every anchor in this step. Resolve
  // those and the opposite ends of their relations without running the
  // whole ranking query a second time to rediscover the same anchors.
  anchors:
    "SELECT value AS entity,NULL AS object FROM json_each(?1,'$.reached') WHERE ?20 IS ?20 UNION ALL SELECT value ->> 0,NULL FROM json_each(?1,'$.here')",
  preferred: false,
  statement: memoriesSql({
    prelude: `here AS MATERIALIZED (
  SELECT value ->> 0 AS entity, value ->> 1 AS whole
  FROM json_each(?1, '$.here')
),
before AS MATERIALIZED (
  SELECT value AS entity FROM json_each(?1, '$.before')
),
reached AS MATERIALIZED (
  SELECT value AS entity FROM json_each(?1, '$.reached')
)`,
    base: stepRows("memories"),
    filter: `judged.is_current = 1
    AND m.entity NOT IN (SELECT entity FROM before)
    AND (m.object IS NULL OR m.object NOT IN (SELECT entity FROM before))`,
    order: "m.row",
    columns:
      ", m.object AS object_row, about.kind AS subject_kind, object.kind AS object_kind",
    outer: candidatesOuter(
      ", entity_row, about, object, object_row, subject_kind, object_kind, attribute, CASE WHEN one_value AND object IS NULL THEN attribute END AS scalar"
    ),
  }).statement,
};

/** How a memory is ordered and placed: what `FoundMemory` adds to `Memory`. */
const foundOf = (
  row: MemoryRow,
  search: MemorySearch,
  extra: { step?: number }
): FoundMemory => ({
  ...rankedMemoryOf(row, search),
  words: 0,
  exact: 0,
  step: extra.step ?? 0,
  context: null,
});

/**
 * Runs `statement`, one that judges memories (memories.ts `memoriesSql`,
 * `endedAtSql`), with the reader's bindings around `first`.
 */
const run = <T extends Record<string, SqlStorageValue>>(
  sql: SqlStorage,
  statement: MemoryStatement,
  first: SqlStorageValue,
  reader: Reader,
  at: number,
  limit: number
): T[] =>
  executeMemories<T>(
    sql,
    statement,
    reader,
    at,
    first,
    reader.person,
    memoryScope(reader),
    at,
    limit,
    ...Array.from<null>({ length: 15 }).fill(null)
  ).toArray();

// Keep each physical index cursor open until we can stop. No sort or
// projection of a hub's other relations, and no restart at a page edge.
// A restatement across anchors can reduce this upper bound. Skip reports
// already disproved while judging another alias in a previous page.
const isHub = (
  sql: SqlStorage,
  anchors: readonly number[],
  reader: Reader,
  at: number
) => {
  const page: number[] = [];
  let count = 0;
  const superseded = new Set<number>();
  const judge = () => {
    count += chosenMemories(sql, page, reader, at, superseded).length;
    page.length = 0;
    return count > hubRelationsMax;
  };
  const members = new Set(anchors);
  for (const outgoing of [true, false]) {
    for (const row of sql.exec<{ row: number; entity: number }>(
      `WITH ${readableSql} SELECT m.row,m.entity FROM json_each(?1) asked
        CROSS JOIN memories m ON ${outgoing ? "m.entity=asked.value AND m.object IS NOT NULL" : "m.object=asked.value"}
        WHERE ${currentRelationSql} AND ?20 IS ?20`,
      JSON.stringify(anchors),
      reader.person,
      memoryScope(reader),
      at,
      ...Array.from<null>({ length: 16 }).fill(null)
    )) {
      if ((!outgoing && members.has(row.entity)) || superseded.has(row.row)) {
        continue;
      }
      page.push(row.row);
      if (page.length > hubRelationsMax && judge()) {
        return true;
      }
    }
  }
  return count + page.length > hubRelationsMax && judge();
};

// A directed probe and the following breadth-first step share a snapshot.
// Cache both outcomes so neither counts a neighbour's relations twice.
const hubChecks = (sql: SqlStorage, { reader, at }: MemorySearch) => {
  const checked = new Map<number, boolean>();
  const unavailable = new Set<number>();
  const check = (entity: number, anchors: readonly number[]) => {
    const hub = checked.get(entity) ?? isHub(sql, anchors, reader, at);
    checked.set(entity, hub);
    return hub;
  };
  const hubsOf = (frontier: readonly number[]) => {
    const unknown = frontier.filter((entity) => !checked.has(entity));
    if (unknown.length) {
      const mapping = identityMapping(
        sql,
        reader,
        at,
        unknown,
        undefined,
        false
      );
      const groups = Map.groupBy([...mapping.keys()], (row) =>
        mapping.get(row)
      );
      for (const entity of unknown) {
        check(entity, groups.get(entity) ?? [entity]);
      }
    }
    return new Set(frontier.filter((entity) => checked.get(entity) === true));
  };
  return { check, hubsOf, unavailable };
};

interface NamedSubject extends Record<string, SqlStorageValue> {
  entity: number;
  id: string;
  linked: string | null;
  memory: string;
}

/** The lesser of two ids, as SQLite's `min` orders text. */
const least = (a: string, b: string): string => (byBytes(a, b) <= 0 ? a : b);

const byName = (
  sql: SqlStorage,
  question: string,
  reader: Reader,
  at: number,
  inProse: (word: string) => boolean
) => {
  const asked = namedBy(question);
  const subjects = new Map<number, NamedSubject>();
  for (const subject of sql.exec<NamedSubject & { probe: string | null }>(
    namedSql,
    JSON.stringify(asked.forms),
    reader.person,
    memoryScope(reader),
    at,
    JSON.stringify(asked.identifiers)
  )) {
    if (subject.probe !== null && inProse(subject.probe)) {
      continue;
    }
    const prior = subjects.get(subject.entity);
    if (!prior || byBytes(subject.memory, prior.memory) < 0) {
      subjects.set(subject.entity, subject);
    }
  }
  return subjects;
};

/**
 * Resolve names before ranking, one row an entity: named by the question
 * or linked to a shared subject. A linked one keeps its least link and,
 * as witness, the least memory that links it. Linked first, then by id.
 */
const namedSubjects = (
  sql: SqlStorage,
  question: string,
  reader: Reader,
  at: number,
  links: Exclude<RecallRequest["links"], "shared">,
  inProse: (word: string) => boolean
): NamedSubject[] => {
  const subjects = byName(sql, question, reader, at, inProse);
  const shared = links ? [...new Set([...links.ranked, ...links.others])] : [];
  for (const slice of jsonSlices(shared, linkedPerStatement)) {
    for (const subject of sql.exec<NamedSubject & { linked: string }>(
      linkedSql,
      slice,
      reader.person,
      memoryScope(reader),
      at,
      links?.prefix ?? ""
    )) {
      // A link's witness replaces a name's: the subject is linked.
      const held = subjects.get(subject.entity);
      subjects.set(
        subject.entity,
        held === undefined || held.linked === null
          ? subject
          : {
              ...held,
              linked: least(held.linked, subject.linked),
              memory: least(held.memory, subject.memory),
            }
      );
    }
  }
  // Only a subject's own batch decides its card. Merge witnesses and
  // rank once across all batches, including links to the same card.
  const cards = identityBatches([...subjects.values()], (batch) => {
    const identity = resolveIdentity(
      sql,
      reader,
      at,
      batch.map(({ entity }) => entity)
    );
    return batch.map((item) => ({
      ...item,
      entity: identity.canonical(item.entity),
      id: identity.id(item.entity) ?? item.id,
    }));
  });
  const resolved = new Map<number, NamedSubject>();
  for (const item of cards) {
    const { entity } = item;
    const held = resolved.get(entity);
    if (held && held.linked !== null && item.linked !== null) {
      resolved.set(entity, {
        ...held,
        linked: least(held.linked, item.linked),
        memory: least(held.memory, item.memory),
      });
    } else if (
      !held ||
      (held.linked === null &&
        (item.linked !== null || byBytes(item.memory, held.memory) < 0))
    ) {
      resolved.set(entity, item);
    }
  }
  return [...resolved.values()].toSorted(
    (a, b) =>
      Number(a.linked === null) - Number(b.linked === null) ||
      byBytes(a.id, b.id)
  );
};

/** A personal search also needs the evidence for its bounded set of links. */
const subjectsOf = (
  sql: SqlStorage,
  direct: NamedSubject[],
  reader: Reader,
  at: number
): Finding["subjects"] => {
  const evidence = new Map(
    restingMemoriesOf(
      sql,
      direct.map(({ memory }) => memory),
      reader,
      at
    ).map((record) => [record.memory, record])
  );
  return direct.map(({ id, linked, memory }) => {
    const record = evidence.get(memory);
    if (!record) {
      throw new Error("Missing the memory that named a subject");
    }
    return { entity: id, linked, evidence: record };
  });
};

type StepCandidate = CandidateRow & {
  priority: number;
  object_row: number | null;
  subject_kind: string;
  object_kind: string | null;
  about: string;
  attribute: string | null;
  entity_row: number;
  object: string | null;
  scalar: string | null;
};

const rankedStep = (
  sql: SqlStorage,
  step: { here: number[][]; before: number[]; reached: number[] },
  search: MemorySearch
): StepCandidate[] =>
  run<StepCandidate>(
    sql,
    {
      ...stepReadSql,
      relations: step.here.some(([, whole]) => whole === 1),
      whole: step.here.flatMap(([row, whole]) =>
        whole === 1 && row !== undefined ? [row] : []
      ),
    },
    JSON.stringify(step),
    search.reader,
    search.at,
    -1
  )
    .map((candidate) => ({ ...orderOf(candidate, search), candidate }))
    .toSorted(byFreshness)
    .map(({ candidate }) => ({ ...candidate, priority: 0 }));

/** Beyond the ranked hits, read one representative per named scalar.
 * For a local dispute rivalsOf reads every side. */
const chosenRows = (
  ranked: StepCandidate[],
  room: number,
  direct: ReadonlyMap<number, string | null>
): number[] => {
  const represented = new Set<string>();
  return ranked
    .filter(({ entity_row: entity, scalar }, index) => {
      if (scalar === null || !direct.has(entity)) {
        return index < room;
      }
      const key = `${entity}:${scalar}`;
      const first = !represented.has(key);
      represented.add(key);
      return index < room || first;
    })
    .map(({ row }) => row);
};

/** Either store's words or entity hits can bring a dispute into the pack.
 * Keep just ids for the other shared names until the personal search has
 * ranked its hits. Small sets fit in the first read. */
const directSubjects = (
  named: NamedSubject[],
  words: Reached[],
  ranked: StepCandidate[],
  linking: NonNullable<RecallRequest["links"]>
) => {
  const byWords = new Set(words.map(({ about }) => about));
  const byRank = new Set(
    ranked.slice(0, recallLimit).map((hit) => hit.entity_row)
  );
  const byShared = new Set(linking === "shared" ? [] : linking.ranked);
  const witnesses = new Map<string, string>();
  const direct: NamedSubject[] = [];
  for (const subject of named) {
    const { id, entity, linked, memory } = subject;
    if (
      (linking === "shared" && named.length <= recallLimit) ||
      byWords.has(id) ||
      byRank.has(entity) ||
      (linked !== null && byShared.has(linked))
    ) {
      direct.push(subject);
    } else if (linking === "shared") {
      witnesses.set(id, memory);
    }
  }
  return { direct, witnesses };
};

// Keep one shortest path from a linked subject per neighbor. A relation
// can be too long to pack even when a short fact on its other end fits.
const linkedPaths = () => {
  const paths = new Map<string, ErasedMemory[]>();
  const start = (subjects: NamedSubject[]) => {
    for (const { id, linked } of subjects) {
      if (linked !== null) {
        paths.set(id, []);
      }
    }
  };
  const follow = (row: MemoryRow, outgoing: boolean) => {
    const { about, object } = row;
    if (object === null) {
      return;
    }
    const path = paths.get(outgoing ? about : object);
    const next = outgoing ? object : about;
    if (path && !paths.has(next)) {
      paths.set(next, [
        ...path,
        {
          memory: row.id,
          source: row.source,
          writer: row.writer,
          learnedAt: row.learned_at,
          speaker: memoryOf(row).speaker,
          about,
          object,
        },
      ]);
    }
  };
  const record = (memory: FoundMemory) => {
    const via = new Set([
      ...(memory.via ?? []),
      ...(paths.get(memory.about) ?? []),
    ]);
    if (memory.object !== null) {
      for (const relation of paths.get(memory.object) ?? []) {
        via.add(relation);
      }
    }
    if (via.size) {
      memory.via = [...via];
    }
  };
  return { start, follow, record };
};

// Look at only the best few distinct neighbours, even across many named
// subjects. The ordinary walk still fills unused space nearest first.
const targetsMax = 6;
const answersMax = 4;

// Each seek starts at an anchor of a visible neighbour. Read only the
// requested attributes, never all facts on that neighbour. The reverse
// index has no attribute prefix, so skip hubs before seeking incoming
// relations. chosenMemories resolves both ends and judges the selected
// reports again, including restatements across aliases.
const answersOf = (
  sql: SqlStorage,
  targets: number[],
  attributes: Set<string>,
  search: MemorySearch,
  hubs: ReturnType<typeof hubChecks>
) => {
  const { reader, at } = search;
  const answers: Reached[] = [];
  for (const target of targets) {
    try {
      const mapping = identityMapping(
        sql,
        reader,
        at,
        [target],
        undefined,
        false
      );
      const anchors = [...mapping].flatMap(([row, card]) =>
        card === target ? [row] : []
      );
      if (!anchors.length) {
        anchors.push(target);
      }
      if (hubs.check(target, anchors)) {
        continue;
      }
      // Use the physical order only for paging. Judge each page across
      // aliases before counting it against the per-attribute allowance.
      const current: MemoryRow[] = [];
      for (const outgoing of [true, false]) {
        const seek = outgoing ? "m.entity=asked.value" : "m.object=asked.value";
        for (const attribute of attributes) {
          const rows = sql.exec<{ row: number }>(
            `WITH ${readableSql} SELECT m.row FROM json_each(?1) asked
            CROSS JOIN memories m ON ${seek}
            WHERE m.attribute=?5 AND ${currentRelationSql}
            ORDER BY m.learned_at DESC, m.row DESC`,
            JSON.stringify(anchors),
            reader.person,
            memoryScope(reader),
            at,
            attribute,
            ...Array.from<null>({ length: 15 }).fill(null)
          );
          const page: number[] = [];
          const start = current.length;
          const superseded = new Set<number>();
          for (const { row } of rows) {
            if (superseded.has(row)) {
              continue;
            }
            page.push(row);
            if (page.length === recallLimit) {
              current.push(
                ...chosenMemories(sql, page, reader, at, superseded)
              );
              page.length = 0;
              if (current.length - start >= recallLimit) {
                break;
              }
            }
          }
          current.push(...chosenMemories(sql, page, reader, at, superseded));
        }
      }
      answers.push(...current.map((row) => foundOf(row, search, { step: 1 })));
    } catch (error) {
      if (!(error instanceof IdentityLimitError)) {
        throw error;
      }
      // A partial identity can change which facts stand. Do not retry
      // that same card in the ordinary walk or lose other targets.
      hubs.unavailable.add(target);
    }
  }
  return answers.toSorted((a, b) => byFreshness(foundOrder(a), foundOrder(b)));
};

const kindAliases: Record<(typeof entityKinds)[number], string> = {
  person: "people persoon mensen Personen personne persona",
  team: "ploeg équipe equipo",
  customer: "client klant klanten Kunde Kunden cliente",
  supplier: "vendor leverancier Lieferant Lieferanten fournisseur proveedor",
  project: "Projekt projet proyecto",
  product: "Produkt produit producto",
  tool: "gereedschap Werkzeug outil herramienta",
  routine: "task taak taken Aufgabe tâche tarea rutina",
  app: "application applicatie Anwendung aplicación",
  workflow: "werkstroom werkstromen Arbeitsablauf Arbeitsabläufe flux flujo",
  connection: "verbinding Verbindung connexion conexión",
  term: "begrip Begriff terme término",
};
const stemsOf = (text: string) =>
  wordsOf(text).flatMap(({ word, stems }) => [word, ...stems]);
const kindTerms = entityKinds.map((kind) => ({
  kind,
  forms: stemsOf(`${kind} ${kindAliases[kind]}`),
}));

const neighboursOf = (
  ranked: StepCandidate[],
  reached: ReadonlySet<number>,
  terms: ReadonlySet<string>
) => {
  const bridges = new Map<string, StepCandidate>();
  const targets: number[] = [];
  const requestedKind = (edge: StepCandidate) =>
    terms.has(
      reached.has(edge.entity_row)
        ? (edge.object_kind ?? "")
        : edge.subject_kind
    );
  const relations = ranked.filter((hit) => hit.object !== null);
  for (const edge of relations.toSorted(
    (a, b) => Number(requestedKind(b)) - Number(requestedKind(a))
  )) {
    if (edge.object === null || edge.object_row === null) {
      continue;
    }
    const outgoing = reached.has(edge.entity_row);
    const target = outgoing ? edge.object_row : edge.entity_row;
    const id = outgoing ? edge.object : edge.about;
    if (!reached.has(target) && !bridges.has(id)) {
      bridges.set(id, edge);
      targets.push(target);
      if (targets.length === targetsMax) {
        break;
      }
    }
  }
  return { bridges, targets };
};

const directedPaths = (
  sql: SqlStorage,
  search: MemorySearch,
  ranked: StepCandidate[],
  reached: Set<number>,
  question: string,
  words: Reached[],
  hubs: ReturnType<typeof hubChecks>
) => {
  const attributes = requestedAttributes(new Set(sequenceOf(question)));
  const byWords = words.length > 0 && termsOf(question).telling.length >= 2;
  if (!attributes.size && !byWords) {
    return [];
  }
  for (const hit of ranked) {
    if (hit.attribute !== null && attributes.has(hit.attribute)) {
      hit.priority = 3;
    }
  }
  const terms = new Set(stemsOf(question));
  const kinds = new Set<string>(
    kindTerms
      .filter(({ forms }) => forms.some((form) => terms.has(form)))
      .map(({ kind }) => kind)
  );
  const { bridges, targets } = neighboursOf(
    ranked.toSorted((a, b) => b.priority - a.priority),
    reached,
    kinds
  );
  if (!targets.length) {
    return [];
  }
  const direct = new Set(ranked.map(({ id }) => id));
  const matches = attributes.size
    ? answersOf(sql, targets, attributes, search, hubs)
    : [];
  const paths = [...matches, ...(byWords ? words : [])].flatMap((answer) => {
    const bridge =
      bridges.get(answer.about) ??
      (answer.object === null ? undefined : bridges.get(answer.object));
    if (!bridge || direct.has(answer.id)) {
      return [];
    }
    direct.add(answer.id);
    // "Who owns the workflow used by …" asks for the owner before
    // other uses. Keep freshness order within each preference.
    return [
      {
        answer,
        bridge,
        repeated: Number(answer.attribute === bridge.attribute),
      },
    ];
  });
  const answers: Reached[] = [];
  const traversed = new Set<string | null>();
  for (const { answer, bridge } of paths.toSorted(
    (a, b) => a.repeated - b.repeated
  )) {
    traversed.add(bridge.attribute);
    bridge.priority = 2;
    answers.push({ ...answer, step: 1, priority: 2, bridge: bridge.id });
    if (answers.length === answersMax) {
      break;
    }
  }
  // Other edges matching the traversal verb ("uses") are less
  // informative than the one carrying an answer. Keep direct answers
  // to the requested attribute ("owner") ahead of both.
  for (const hit of ranked) {
    if (hit.priority === 3 && traversed.has(hit.attribute)) {
      hit.priority = 1;
    }
  }
  return answers;
};

const collectStep = (
  sql: SqlStorage,
  search: MemorySearch,
  {
    step,
    ranked,
    answers,
    links,
    reached,
    paths,
  }: {
    step: number;
    ranked: StepCandidate[];
    answers: Reached[];
    links: ReadonlyMap<number, string | null>;
    reached: ReadonlySet<number>;
    paths: ReturnType<typeof linkedPaths>;
  },
  entities: Reached[],
  rivals: Reached[]
) => {
  const { reader, at } = search;
  const room = recallLimit - entities.length - answers.length;
  const placed = new Set(entities.map(({ id }) => id));
  const priorities = new Map(
    ranked.filter((hit) => hit.priority).map((hit) => [hit.id, hit.priority])
  );
  const rows = chosenMemories(
    sql,
    chosenRows(
      ranked.filter((hit) => !placed.has(hit.id)),
      room,
      links
    ),
    reader,
    at
  );
  for (const [index, row] of rows.entries()) {
    const memory = foundOf(row, search, { step });
    const priority = priorities.get(memory.id);
    if (priority !== undefined) {
      memory.priority = priority;
    }
    if (step > 0 && memory.contested) {
      // Even if only one side made the directed cut, a later walk
      // reaches its rivals through the very same relation.
      const directed = entities.find(
        (hit) =>
          hit.bridge !== undefined &&
          hit.about === memory.about &&
          hit.attribute === memory.attribute
      );
      if (directed?.bridge !== undefined) {
        memory.bridge = directed.bridge;
      }
    }
    paths.record(memory);
    if (priority === 2) {
      paths.follow(row, reached.has(row.entity_row));
    }
    const subject = links.get(row.entity_row);
    if (typeof subject === "string" && row.one_value === 1) {
      memory.linkedAbout = subject;
    }
    const list = index < room ? entities : rivals;
    list.push(memory);
  }
  for (const answer of answers) {
    paths.record(answer);
    entities.push(answer);
  }
};

/** Keep possible sides outside the ranked list. Only a ranked hit in
 * either store can bring them into the pack. */
const byEntities = (
  sql: SqlStorage,
  named: NamedSubject[],
  words: Reached[],
  search: MemorySearch,
  linking: RecallRequest["links"],
  paths: ReturnType<typeof linkedPaths>,
  question: string
): Pick<Finding["memories"], "entities" | "rivals"> &
  Pick<Finding, "subjects" | "otherSubjects"> => {
  const { reader, at } = search;
  const matched: Pick<Finding, "subjects" | "otherSubjects"> = { subjects: [] };
  const entities: Reached[] = [];
  const rivals: Reached[] = [];
  if (named.length === 0) {
    return { ...matched, entities, rivals };
  }
  // After reserving complete directed paths, fill the remaining slots
  // nearest first. A step's candidates are judged by one
  // statement, ordered and cut here (order.ts `byFreshness`), and the
  // chosen read whole by a second (memories.ts `chosenMemories`), in the
  // same synchronous step: no await between them, so both read one
  // snapshot, and the second judges them again all the same.
  const links = new Map<number, string | null>();
  const reached = new Set<number>();
  const checks = hubChecks(sql, search);
  const before: number[] = [];
  let frontier = named.map(({ entity }) => entity);
  for (let step = 0; ; step += 1) {
    for (const entity of frontier) {
      reached.add(entity);
    }
    // The last step is never stepped through: whether one of its entities
    // is a hub doesn't matter there, so it isn't counted.
    const last = step === stepsMax;
    const hubs = last ? new Set<number>() : checks.hubsOf(frontier);
    const whole = last ? [] : frontier.filter((entity) => !hubs.has(entity));
    const wholeSet = new Set(whole);
    const ranked = rankedStep(
      sql,
      {
        here: frontier.map((entity) => [entity, wholeSet.has(entity) ? 1 : 0]),
        before,
        reached: [...reached],
      },
      search
    );
    const answers =
      step === 0
        ? directedPaths(sql, search, ranked, reached, question, words, checks)
        : [];

    if (step === 0 && linking !== undefined) {
      const { direct, witnesses } = directSubjects(
        named,
        words,
        ranked,
        linking
      );
      paths.start(direct);
      for (const { entity, linked } of direct) {
        links.set(entity, linked);
      }
      matched.subjects = subjectsOf(sql, direct, reader, at);
      if (witnesses.size > 0) {
        matched.otherSubjects = { at: new Date(at), witnesses };
      }
    }
    collectStep(
      sql,
      search,
      {
        step,
        ranked: ranked.toSorted((a, b) => b.priority - a.priority),
        answers,
        links,
        reached,
        paths,
      },
      entities,
      rivals
    );
    if (entities.length >= recallLimit || whole.length === 0) {
      return { ...matched, entities, rivals };
    }
    before.push(...whole);
    const next = new Set<number>();
    for (const row of run<
      MemoryRow & { entity_end: number; object_end: number }
    >(sql, stepSql, JSON.stringify(whole), reader, at, -1)) {
      const { entity_end: from, object_end: to } = row;
      for (const end of [from, to]) {
        if (!reached.has(end) && !checks.unavailable.has(end)) {
          paths.follow(row, end === to);
          next.add(end);
        }
      }
    }
    if (next.size === 0) {
      return { ...matched, entities, rivals };
    }
    frontier = [...next];
  }
};

/**
 * `?1` the facts (JSON, each `[entity id, attribute]`): their current
 * memories the reader may read, as of `?4`.
 */
const sidesSql = memoriesSql({
  relations: "one",
  scope: {
    wholePairs: true,
    base: `SELECT m.row FROM json_each(?1) asked
    CROSS JOIN entities subject ON subject.id=asked.value ->> 0
    JOIN identity_map i ON i.card=subject.row
    CROSS JOIN main.memories m ON m.entity=i.anchor AND m.attribute=asked.value ->> 1 AND m.one_value=1`,
  },
  seeds:
    "SELECT subject.row,NULL FROM json_each(?1) asked CROSS JOIN entities subject ON subject.id=asked.value ->> 0",
  base: `SELECT m.row FROM json_each(?1) AS asked
    CROSS JOIN entities AS subject ON subject.id = asked.value ->> 0
    CROSS JOIN memories AS m ON m.entity = subject.row
      AND m.attribute = asked.value ->> 1 AND m.one_value = 1`,
  filter: "(judged.is_current = 1 OR judged.superseded_by IS NOT NULL)",
  order: "confirmation IS NULL, m.learned_at DESC, m.id DESC",
});

/**
 * The other current sides the reader may read of each contested memory
 * in `found`, those not found already: every one, so the pack carries a
 * contested fact whole.
 */
const rivalsOf = (
  sql: SqlStorage,
  found: readonly Reached[],
  search: MemorySearch
): Reached[] => {
  const facts = new Map<string, [string, string]>();
  const paths = new Map<string, Set<ErasedMemory>>();
  const ids = new Set(found.map(({ id }) => id));
  const previous = new Set(found.map((hit) => hit.previous));
  for (const memory of found) {
    if (
      (memory.contested || memory.previous !== undefined) &&
      memory.attribute !== null
    ) {
      const key = `${memory.about}:${memory.attribute}`;
      if (memory.via) {
        const via = paths.get(key) ?? new Set();
        for (const relation of memory.via) {
          via.add(relation);
        }
        paths.set(key, via);
      }
      facts.set(key, [memory.about, memory.attribute]);
    }
  }
  if (facts.size === 0) {
    return [];
  }
  return memoryRows(
    sql,
    sidesSql,
    JSON.stringify([...facts.values()]),
    search.reader,
    search.at,
    -1
  )
    .filter(
      ({ id, superseded_by }) =>
        !ids.has(id) && (superseded_by === null || previous.has(id))
    )
    .map((row) => {
      const rival = foundOf(row, search, {});
      const via = paths.get(`${rival.about}:${rival.attribute}`);
      if (via) {
        rival.via = [...via];
      }
      return rival;
    });
};

/** A name can come from either end of a relation. Check that the
 * original witness still names this entity and the reader can read it
 * before fetching any evidence or facts, in the same snapshot. */
export const counterpartsOf = (
  sql: SqlStorage,
  { reader, subjects, at: moment }: CounterpartsRequest
): Counterparts => {
  const at = moment.getTime();
  const search = { reader, at };
  const named = identityBatches(subjects, (batch) => {
    const anchors = sql
      .exec<{ row: number }>(
        "SELECT row FROM entities WHERE id IN (SELECT value ->> 0 FROM json_each(?))",
        JSON.stringify(batch)
      )
      .toArray();
    return resolveIdentity(
      sql,
      reader,
      at,
      anchors.map(({ row }) => row)
    )
      .queryAnchors<NamedSubject>(
        `WITH ${readableSql}
    SELECT DISTINCT subject.row AS entity, subject.id AS id,
      NULL AS linked, m.id AS memory
    FROM json_each(?1) AS asked
    CROSS JOIN entities AS subject ON subject.id = asked.value ->> 0
    CROSS JOIN memories AS m ON m.id = asked.value ->> 1
    CROSS JOIN entity_names AS n ON n.memory = m.row
    JOIN identity_map i ON i.anchor=n.entity AND i.card=subject.row
    WHERE m.learned_at <= ?4 AND NOT ${retiredSql("m", "?4")}
      AND ${visibleSql("m")}`,
        JSON.stringify(batch),
        reader.person,
        memoryScope(reader),
        at
      )
      .toArray();
  });
  const direct = new Map(named.map(({ entity }) => [entity, null]));
  // No walk or relation reads. Only the subject's own facts can disagree.
  const ranked = rankedStep(
    sql,
    {
      here: named.map(({ entity }) => [entity, 0]),
      before: [],
      reached: [],
    },
    search
  );
  const rivals = chosenMemories(
    sql,
    chosenRows(ranked, 0, direct),
    reader,
    at
  ).map((row) => foundOf(row, search, {}));
  rivals.push(...rivalsOf(sql, rivals, search));
  return { subjects: subjectsOf(sql, named, reader, at), rivals };
};

/** Resolve every way's hits together, using the immutable citation, never
 * the current version's text. Recheck access (including withheld sources)
 * before seeking a chunk. Older and cross-chunk quotes keep their quote
 * alone. The chunk index is unique on (version_row, position). */
const contextsOf = (sql: SqlStorage, reader: Reader, hits: Reached[]) => {
  const ids = new Set(
    hits
      .filter((hit) => hit.source !== null && hit.quote !== null)
      .map((hit) => hit.id)
  );
  const contexts = new Map<string, FoundMemory["context"]>();
  if (!ids.size) {
    return contexts;
  }
  for (const { id, position, text } of sql.exec<{
    id: string;
    position: number;
    text: string;
  }>(
    `WITH ${readableSql}
    SELECT m.id,c.position,c.text FROM json_each(?1) asked
    CROSS JOIN memories m ON m.id=asked.value
    CROSS JOIN source_versions v ON v.source=m.source AND v.version=m.version
    CROSS JOIN chunks c ON c.version_row=v.row AND c.position=m.chunk_position
    WHERE m.chunk_position IS NOT NULL AND ${visibleSql("m")}`,
    JSON.stringify([...ids]),
    reader.person,
    memoryScope(reader)
  )) {
    contexts.set(id, { position, text });
  }
  return contexts;
};

/** A memory a way found, before its context is read. */
export type Reached = FoundMemory;

export const memoriesByMeaning = (
  sql: SqlStorage,
  search: MemorySearch,
  meaning: NonNullable<RecallRequest["meaning"]>
): Reached[] => {
  const name = vectorModelNameOf(meaning.model);
  const current = nearestMemories(
    sql,
    search.reader,
    name,
    meaning.vector,
    (page) => chosenMemories(sql, page, search.reader, search.at)
  );
  if (!current.length) {
    return [];
  }
  const scores = memoryScores(
    sql,
    name,
    meaning.vector,
    current.map((row) => row.row)
  );
  return current
    .flatMap((row) => {
      const score = scores.get(row.row);
      return score !== undefined && score >= meaning.floor
        ? [{ ...foundOf(row, search, {}), score }]
        : [];
    })
    .toSorted(
      (a, b) =>
        b.score - a.score ||
        byFreshness(
          { ...a, confirmed: !!a.confirmed, learnedAt: a.learnedAt.getTime() },
          { ...b, confirmed: !!b.confirmed, learnedAt: b.learnedAt.getTime() }
        )
    )
    .slice(0, recallLimit);
};

/**
 * The words way over memories: the current memories the reader may read
 * as of `at` that hold the question's telling words (memories.ts
 * `memoriesByWords`). Run with the words way over passages, as one way.
 */
export const memoriesByTheirWords = (
  sql: SqlStorage,
  search: MemorySearch & { question: string }
): Reached[] =>
  memoriesByWords(sql, search).map((memory) => ({
    ...memory,
    step: 0,
    context: null,
  }));

const factKey = (hit: Reached) => `${hit.about}:${hit.attribute}`;

// A correction can miss the question entirely, or the wider reader's
// ranking may have cut the fact. Rejudge each single-value fact by id
// in the original reader's identity projection, in this same snapshot.
// Keep the narrower placement and drop a disputed group as a whole.
export const currentFactsFor = (
  sql: SqlStorage,
  memories: Finding["memories"],
  reader: Reader,
  at: number,
  attached: ReadonlySet<string>
): Finding["memories"] => {
  const hits = new Map(
    Object.values(memories)
      .flat()
      .filter(
        ({ attribute, supersededBy }) =>
          attribute !== null && supersededBy === undefined
      )
      .map((hit) => [hit.id, hit])
  );
  if (hits.size === 0) {
    return memories;
  }
  const singles = sql
    .exec<{ row: number; id: string }>(
      "SELECT row, id FROM memories WHERE id IN (SELECT value FROM json_each(?)) AND one_value = 1",
      JSON.stringify([...hits.keys()])
    )
    .toArray();
  const wider = reader;
  const current = identityBatches(singles, (batch) =>
    chosenMemories(
      sql,
      batch.map(({ row }) => row),
      wider,
      at
    )
  );
  // The host can supply a dispute across public cards. For a dispute
  // displaced from its ranking, the company hits must supply every side.
  const search = { reader: wider, at };
  const disputed = current
    .filter((row) => row.contested === 1)
    .map((row) => foundOf(row, search, {}));
  const joined = disputed.filter(({ id }) => attached.has(id));
  const displaced = disputed.filter(
    ({ id }) => !attached.has(id) && hits.get(id)?.contested === true
  );
  const incomplete = new Set(
    [
      ...rivalsOf(sql, joined, search).filter(
        ({ id, supersededBy }) =>
          supersededBy === undefined && !attached.has(id)
      ),
      ...rivalsOf(sql, displaced, search).filter(
        ({ id, supersededBy }) => supersededBy === undefined && !hits.has(id)
      ),
    ].map(factKey)
  );
  const complete = new Set(
    [...joined, ...displaced]
      .filter((hit) => !incomplete.has(factKey(hit)))
      .map(({ id }) => id)
  );
  const eligible = new Set(
    current
      .filter((row) => row.contested === 0 || complete.has(row.id))
      .map(({ id }) => id)
  );
  const excluded = new Set<string>();
  for (const { id } of singles) {
    const hit = hits.get(id);
    if (hit && !eligible.has(id)) {
      excluded.add(factKey(hit));
    }
  }
  // A historical side can accompany the company answer only when the
  // original reader sees the same revision, including its predecessor.
  const previous = new Map(current.map((row) => [row.id, row.previous]));
  const kept = (hit: FoundMemory) =>
    !excluded.has(factKey(hit)) &&
    (hit.supersededBy === undefined ||
      previous.get(hit.supersededBy) === hit.id);
  return {
    words: memories.words.filter(kept),
    meaning: memories.meaning.filter(kept),
    entities: memories.entities.filter(kept),
    rivals: memories.rivals.filter(kept),
  };
};

/**
 * The memories the reader may read for `question` as of `at`
 * (milliseconds): those its words found (`words`, from
 * `memoriesByTheirWords`), those along the entities it names, through
 * `way` (which counts it) for a question of some word, and the other sides
 * of the contested ones (above). Only look up surrounding chunks when
 * the caller requested passages.
 */
export const findMemories = (
  sql: SqlStorage,
  {
    question,
    words,
    meaning,
    links,
    withPassages,
    inProse,
    ...scope
  }: MemorySearch & {
    question: string;
    words: Reached[];
    meaning: Reached[];
    links: RecallRequest["links"];
    withPassages: boolean;
    inProse: (word: string) => boolean;
  },
  way: WayRunner
): Pick<Finding, "subjects" | "otherSubjects" | "memories"> => {
  const paths = linkedPaths();
  const { reader, at } = scope;
  const search = () => {
    const linking = reader.person === null ? undefined : links;
    const named = namedSubjects(
      sql,
      question,
      reader,
      at,
      linking === "shared" ? undefined : linking,
      inProse
    );
    return byEntities(sql, named, words, scope, linking, paths, question);
  };
  const { entities, rivals, ...matched } =
    question.trim() === ""
      ? { subjects: [], entities: [], rivals: [] }
      : way("entities", search);
  const ranked = [...words, ...meaning, ...entities];
  rivals.push(...rivalsOf(sql, [...ranked, ...rivals], scope));
  // A semantic hit can outlive the ranked graph hit for the same
  // statement. Keep its path for the host's standing and replay checks.
  for (const hit of [...meaning, ...rivals]) {
    paths.record(hit);
  }
  // Only an actual dispute in the ranked results needs its other sides'
  // surrounding chunks. Possible cross-store matches keep their quotes.
  const disputes = new Set(ranked.filter((hit) => hit.contested).map(factKey));
  const contexts = withPassages
    ? contextsOf(sql, reader, [
        ...ranked,
        ...rivals.filter((hit) => disputes.has(factKey(hit))),
      ])
    : undefined;
  const withContext = (hit: Reached) =>
    contexts ? { ...hit, context: contexts.get(hit.id) ?? null } : hit;
  return {
    ...matched,
    memories: {
      words: words.map(withContext),
      meaning: meaning.map(withContext),
      entities: entities.map(withContext),
      rivals: rivals.map((hit) =>
        disputes.has(factKey(hit)) ? withContext(hit) : hit
      ),
    },
  };
};
