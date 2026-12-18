import { z } from "zod";

import type { EntityKind } from "./contract.ts";
import { unerasedSql } from "./memories.ts";
import { isRestoring } from "./restoring.ts";

// What erasure deletes of memories (erasure.ts): the memories resting on
// a version it deletes, or drawn from a source it erases, or those a
// writer's erasure hid (`deleteMemories`, a batch at a time), each
// with its names and its confirmations; every confirmation made over one
// of them, whole, so none shows to readers the erased memory once hid it
// from; then the links to an entity that rested on what they gave
// (`withdrawLinks`); then each entity no memory mentions any more, so no
// name or identifier outlives the last memory that gave it. Run in the
// caller's transaction. Each answers the sets of readers
// (`reader_sets.id`) its memories and marks named by key, for the caller
// to drop once unused.

/** The names and identifiers a memory gave an entity, as the walk reads them: each its type and folded value. */
const namesSchema = z.array(z.tuple([z.string(), z.string()]));

type Name = z.infer<typeof namesSchema>[number];

/** Rows of memories, as the walk reads a list of them. */
const rowsSchema = z.array(z.int());

/**
 * Whether the memory `alias` is hidden by no erasure, not even one under
 * way (`unerasedSql`, or a version being erased): one hidden only waits
 * for its delete, which walks again what it gave.
 */
const unhiddenSql = (alias: string): string => `(${unerasedSql(alias)}
  AND (${alias}.source IS NULL OR NOT EXISTS (
    SELECT 1 FROM source_versions AS based
    JOIN erasing_versions ON erasing_versions.version_row = based.row
    WHERE based.source = ${alias}.source AND based.version = ${alias}.version
  )))`;

/**
 * Whether what the memory `alias` gave an entity holds a link of a
 * memory read by the readers whose set's key is `readers` (an
 * expression): read by them, as it is stored; not retired, so a memory
 * its writer took back keeps no one on an entity; hidden by no erasure
 * (`unhiddenSql`); and resting on no source taken out of use (removal.ts:
 * it has no current version). Never whom its source's current version
 * is read by: that decides a new link (entities.ts `coveredSql`), so
 * widening who may read a source never parts what it joined.
 */
const givesSql = (alias: string, readers: string): string => `(
  ${alias}.readers = ${readers} AND ${alias}.retired_at IS NULL
  AND ${unhiddenSql(alias)}
  AND (${alias}.source IS NULL OR EXISTS (
    SELECT 1 FROM current_versions WHERE current_versions.source = ${alias}.source
  ))
)`;

/** A memory that mentions an entity being walked (`withdrawLinks`), as the walk reads it. */
interface Mention extends Record<string, SqlStorageValue> {
  row: number;
  readers: string;
  /** 1 when it is about the entity, and when it relates to it. */
  about: number;
  related: number;
  /**
   * 1 when its add linked its side on the entity on evidence: one side
   * alone, as an add never links both sides of a relation to one entity
   * on evidence (remember.ts `entityRowsOf`); a relation of an entity to
   * itself by its id never moves.
   */
  evidence: number;
  /** The memories it replaces that are about the entity (`rowsSchema`, JSON), when it is too. */
  replaces: string;
  /** 1 when what it gave the entity holds a link of a memory of its readers (`givesSql`). */
  gives: number;
  /** What it gave the entity (`namesSchema`, JSON). */
  names: string;
}

/**
 * `?1` the entity's row, `?2` the row the walk starts after: the
 * memories after it that mention the entity, in their order, but those
 * an erasure hides (`unhiddenSql`). Each side through its own index; what
 * each replaces and gave the entity by a seek of its own row.
 */
const tailSql = `
SELECT m.row AS row, m.readers AS readers, m.entity = ?1 AS about,
  m.object IS ?1 AS related,
  CASE WHEN m.entity = ?1 AND m.object IS ?1 THEN 0
    WHEN m.entity = ?1 THEN m.entity_by_evidence
    ELSE m.object_by_evidence END AS evidence,
  CASE WHEN m.entity = ?1 THEN (
    SELECT json_group_array(replaced.row) FROM memory_replacements AS named
    CROSS JOIN memories AS replaced ON replaced.row = named.replaced
    WHERE named.memory = m.row AND replaced.entity = ?1
  ) ELSE '[]' END AS replaces,
  ${givesSql("m", "m.readers")} AS gives,
  (SELECT json_group_array(json_array(type, folded)) FROM entity_names
    WHERE memory = m.row AND entity = ?1) AS names
FROM (
  SELECT row FROM memories WHERE entity = ?1 AND row > ?2
  UNION SELECT row FROM memories WHERE object = ?1 AND row > ?2
) AS mention
CROSS JOIN memories AS m ON m.row = mention.row
WHERE ${unhiddenSql("m")}
ORDER BY m.row`;

/**
 * `?1` the entity's row, `?2` the row the walk starts after, `?3` a set
 * of readers' key, `?4` and `?5` a name's or identifier's type and folded
 * value: whether a memory up to that row gives it the entity, holding a
 * link of those readers (`givesSql`). By the name first (its index):
 * never every name the entity's memories gave.
 */
const givenBeforeSql = `
SELECT 1 FROM entity_names AS held INDEXED BY entity_names_folded_idx
CROSS JOIN memories AS m ON m.row = held.memory
WHERE held.type = ?4 AND held.folded = ?5 AND held.entity = ?1
  AND held.memory <= ?2 AND ${givesSql("m", "?3")}
LIMIT 1`;

/**
 * The evidence an add links a side on (remember.ts `entityRowsOf`), of
 * what that side gave: its identifiers, or, given none, its names of two
 * words or more (linking.ts `linkedByName`).
 */
const linkedOn = (names: readonly Name[]): Name[] => {
  const identifiers = names.filter(([type]) => type !== "name");
  return identifiers.length > 0
    ? identifiers
    : names.filter(([, folded]) => folded.includes(" "));
};

/** Evidence of one set of readers, as the walk keys it. */
const keyOf = (readers: string, [type, folded]: Name): string =>
  JSON.stringify([readers, type, folded]);

/** `value` added to the list `map` holds at `key`. */
const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
};

/** Evidence memories of the walk link on (`linkedOn`), with the places of those that do. */
interface Need {
  readers: string;
  name: Name;
  /** Whether it is an identifier, not a name. */
  identifier: boolean;
  needers: number[];
}

/**
 * Moves the memory at `row` (`mention`) off the entity `from` (its row
 * and id) onto `to`: its side on `from`, the names it gave `from`, and,
 * for a relation to `from`, what a newer memory of its lineage must match
 * to end it (remember.ts `valueKeyFor`: the related entity's id, after
 * the restatement filed under no attribute). Migration 0038's triggers
 * hold every part of it to that.
 */
const moveMention = (
  sql: SqlStorage,
  mention: Mention,
  from: { row: number; id: string },
  to: { row: number; id: string }
): void => {
  if (mention.related === 1) {
    sql.exec(
      `UPDATE memories SET object = ?2, value_key = CASE
        WHEN value_key = ?3 THEN ?4
        WHEN substr(value_key, -length(?3) - 1) = ':' || ?3
          THEN substr(value_key, 1, length(value_key) - length(?3)) || ?4
        ELSE value_key END
      WHERE row = ?1`,
      mention.row,
      to.row,
      from.id,
      to.id
    );
  }
  if (mention.about === 1) {
    sql.exec(
      "UPDATE memories SET entity = ?2 WHERE row = ?1",
      mention.row,
      to.row
    );
  }
  sql.exec(
    "UPDATE entity_names SET entity = ?3 WHERE memory = ?1 AND entity = ?2",
    mention.row,
    from.row,
    to.row
  );
};

/**
 * What the walk reads of `tail` (`tailSql`), walked after the row
 * `after`, before it settles which memories stay (`staying`): which
 * memories replace which (`ties`), by place in `tail`; the evidence each
 * memory on evidence links on (`linkedOn`), with the places of those that
 * do (`needed`); and those that stay whatever else stays (`kept`): one its
 * add linked by its word (the entity's id, as the store's own, or new),
 * and one that replaces a memory up to `after`.
 */
const readOf = (
  tail: readonly Mention[],
  names: readonly Name[][],
  after: number
) => {
  const at = new Map(tail.map(({ row }, place) => [row, place]));
  const ties = new Map<number, number[]>();
  const needed = new Map<string, Need>();
  const kept: number[] = [];
  for (const [place, mention] of tail.entries()) {
    const replaces = rowsSchema.parse(JSON.parse(mention.replaces));
    const tied = replaces.flatMap((row) => at.get(row) ?? []);
    for (const other of tied) {
      pushTo(ties, place, other);
      pushTo(ties, other, place);
    }
    if (
      replaces.some((row) => row <= after) ||
      (tied.length === 0 && mention.evidence === 0)
    ) {
      kept.push(place);
    } else if (mention.evidence === 1) {
      for (const name of linkedOn(names[place] ?? [])) {
        const key = keyOf(mention.readers, name);
        const need = needed.get(key);
        if (need === undefined) {
          needed.set(key, {
            readers: mention.readers,
            name,
            identifier: name[0] !== "name",
            needers: [place],
          });
        } else {
          need.needers.push(place);
        }
      }
    }
  }
  return { ties, needed, kept };
};

/**
 * Which memories of `tail` (`tailSql`) stay on the entity at `entity`,
 * walked after the row `after`: those that stay whatever else does
 * (`readOf`), and, until nothing changes, one on evidence that a memory
 * that stays gives (`givesSql`), before or after it, or one up to `after`
 * does. A memory and those it replaces stay or part together, as its
 * writer said they are about one entity. So the order sources came in
 * never decides, nor a memory hidden or taken back. Its cost: a seek for
 * each evidence no memory after `after` that stays gives
 * (`givenBeforeSql`), never one per memory. Answers too what `readOf`
 * read.
 */
const staying = (
  sql: SqlStorage,
  entity: number,
  after: number,
  tail: readonly Mention[],
  names: readonly Name[][]
) => {
  const { ties, needed, kept } = readOf(tail, names, after);
  const stays = tail.map(() => false);
  const queue: number[] = [];
  const stay = (place: number): void => {
    if (stays[place] !== true) {
      stays[place] = true;
      queue.push(place);
    }
  };
  for (const place of kept) {
    stay(place);
  }
  const given = new Set<string>();
  const give = (key: string): void => {
    if (!given.has(key)) {
      given.add(key);
      for (const place of needed.get(key)?.needers ?? []) {
        stay(place);
      }
    }
  };
  const settle = (): void => {
    for (let place = queue.pop(); place !== undefined; place = queue.pop()) {
      const mention = tail[place];
      if (mention?.gives === 1) {
        for (const name of names[place] ?? []) {
          give(keyOf(mention.readers, name));
        }
      }
      for (const other of ties.get(place) ?? []) {
        stay(other);
      }
    }
  };
  settle();
  for (const [key, { readers, name }] of needed) {
    if (
      !given.has(key) &&
      sql.exec(givenBeforeSql, entity, after, readers, ...name).toArray()
        .length > 0
    ) {
      give(key);
      settle();
    }
  }
  return { stays, needed, ties };
};

/** Sets of places, each named by its first place, joined as they meet. */
const partsOf = (count: number) => {
  const first = Array.from({ length: count }, (_, place) => place);
  const of = (place: number): number => {
    let found = place;
    while (first[found] !== found) {
      found = first[found] ?? found;
    }
    first[place] = found;
    return found;
  };
  const join = (one: number, other: number): void => {
    const [a, b] = [of(one), of(other)];
    first[Math.max(a, b)] = Math.min(a, b);
  };
  /** Joins `needers` that another of `giving` gives to all of `giving`. */
  const joinGiven = (giving: readonly number[], needers: number[]): void => {
    const joined = needers.filter(
      (place) =>
        giving.length > 1 || (giving.length === 1 && giving[0] !== place)
    );
    const [one] = giving;
    if (one !== undefined && joined.length > 0) {
      for (const place of [...giving, ...joined]) {
        join(one, place);
      }
    }
  };
  return { of, join, joinGiven };
};

/**
 * Of the memories that part (`parting`), each set an identifier holds
 * (`identified`), that gives the name of `needed` each memory links on
 * by a name, judged before any name joins one: by memory.
 */
const heldByName = (
  needed: ReadonlyMap<string, Need>,
  givers: ReadonlyMap<string, number[]>,
  sets: ReturnType<typeof partsOf>,
  identified: ReadonlySet<number>,
  parting: (place: number) => boolean
): Map<number, Set<number>> => {
  const byName = new Map<number, Set<number>>();
  for (const [key, { identifier, needers }] of needed) {
    const holding = identifier
      ? []
      : (givers.get(key) ?? [])
          .map((place) => sets.of(place))
          .filter((set) => identified.has(set));
    for (const place of identifier ? [] : needers.filter(parting)) {
      const found = byName.get(place) ?? new Set<number>();
      for (const set of holding) {
        found.add(set);
      }
      byName.set(place, found);
    }
  }
  return byName;
};

/**
 * The sets the memories of `tail` that don't stay (`stays`) part in, as
 * an add would have linked them (remember.ts `entityRowsOf`), each named
 * by its first memory's place: one that links on an identifier joins
 * every other giving it (`gives`), and one that replaces another joins
 * it; then one that links on a name joins the one set an identifier
 * holds that gives it, where only one does (two are as ambiguous as two
 * entities holding the name, linking.ts `linkedByName`), and otherwise
 * every other memory no such set holds that gives it. Its cost: each
 * memory and each evidence once.
 */
const partingOf = (
  tail: readonly Mention[],
  names: readonly Name[][],
  { stays, needed, ties }: ReturnType<typeof staying>
): ((place: number) => number) => {
  const sets = partsOf(tail.length);
  const parting = (place: number): boolean => stays[place] === false;
  const givers = new Map<string, number[]>();
  for (const [place, mention] of tail.entries()) {
    if (parting(place) && mention.gives === 1) {
      for (const name of names[place] ?? []) {
        pushTo(givers, keyOf(mention.readers, name), place);
      }
    }
  }
  for (const [key, { identifier, needers }] of needed) {
    if (identifier) {
      sets.joinGiven(givers.get(key) ?? [], needers.filter(parting));
    }
  }
  for (const [place, others] of ties) {
    for (const other of others.filter(() => parting(place))) {
      if (parting(other)) {
        sets.join(place, other);
      }
    }
  }
  const identifiedSets = (): Set<number> =>
    new Set(
      tail.flatMap((_, place) =>
        parting(place) && (names[place] ?? []).some(([type]) => type !== "name")
          ? [sets.of(place)]
          : []
      )
    );
  const identified = identifiedSets();
  const byName = heldByName(needed, givers, sets, identified, parting);
  for (const [place, held] of byName) {
    const [only] = held;
    if (
      held.size === 1 &&
      only !== undefined &&
      !identified.has(sets.of(place))
    ) {
      sets.join(only, place);
    }
  }
  const held = identifiedSets();
  const free = (place: number): boolean =>
    parting(place) && !held.has(sets.of(place));
  for (const [key, { identifier, needers }] of needed) {
    if (!identifier) {
      sets.joinGiven(
        (givers.get(key) ?? []).filter(free),
        needers.filter(free)
      );
    }
  }
  return sets.of;
};

/**
 * Withdraws the links to the entity at `entity` that rested on what was
 * deleted or taken from it, the first of it after the row `after`: a
 * link an add made on evidence (an identifier or an exact name:
 * remember.ts `entityRowsOf`) holds only while a memory left on the
 * entity gives that evidence (`staying`). A link the add made by the
 * entity's id, as the store's own, or to a new entity is its own word
 * and stays.
 *
 * Only memories after `after` are walked: those before were linked
 * before what was taken was given. Those that don't stay part by the
 * evidence they share (`partingOf`): one entity of the same kind for each
 * set, in the order of their first memory, a memory with those it
 * replaces. When nothing up to `after` is left that an erasure doesn't
 * hide and nothing after it stays, the first set keeps the entity, so its
 * id isn't changed for nothing. A confirmation made over a memory that
 * is now about another entity than the one confirmed is made over it no
 * more: it was made over what said otherwise of one entity, so neither
 * cites, nor rests on, the other's. Moving only ever parts memories: each
 * keeps its readers, and a new entity is seen only through the memories
 * that mention it. Its cost: the entity's memories after `after`, each
 * read once with what it gave, a seek for each evidence (`staying`), and
 * a write for each memory moved.
 */
export const withdrawLinks = (
  sql: SqlStorage,
  entity: number,
  after: number
): void => {
  const [held] = sql
    .exec<{ id: string; kind: EntityKind; kept: number }>(
      `SELECT id, kind,
        EXISTS (SELECT 1 FROM own_entity WHERE entity = ?1)
        OR EXISTS (SELECT 1 FROM memories AS m
          WHERE m.entity = ?1 AND m.row <= ?2 AND ${unhiddenSql("m")})
        OR EXISTS (SELECT 1 FROM memories AS m
          WHERE m.object = ?1 AND m.row <= ?2 AND ${unhiddenSql("m")})
        AS kept
      FROM entities WHERE row = ?1`,
      entity,
      after
    )
    .toArray();
  if (held === undefined) {
    return;
  }
  const tail = sql.exec<Mention>(tailSql, entity, after).toArray();
  const names = tail.map(({ names: given }) =>
    namesSchema.parse(JSON.parse(given))
  );
  const stayed = staying(sql, entity, after, tail, names);
  const setOf = partingOf(tail, names, stayed);
  const from = { row: entity, id: held.id };
  const groups = new Map<number, typeof from>();
  const moved: number[] = [];
  let anchored = held.kept === 1 || stayed.stays.includes(true);
  for (const [place, mention] of tail.entries()) {
    if (stayed.stays[place] === true) {
      continue;
    }
    const set = setOf(place);
    let group = groups.get(set);
    if (group === undefined) {
      if (anchored) {
        const id = crypto.randomUUID();
        group = {
          id,
          row: sql
            .exec<{ row: number }>(
              "INSERT INTO entities (id, kind) VALUES (?, ?) RETURNING row",
              id,
              held.kind
            )
            .one().row,
        };
      } else {
        group = from;
        anchored = true;
      }
      groups.set(set, group);
    }
    // In their order: one a memory replaces has moved before it.
    if (group !== from) {
      moveMention(sql, mention, from, group);
      moved.push(mention.row);
    }
  }
  if (moved.length > 0) {
    sql.exec(
      `DELETE FROM memory_confirmed_over
      WHERE (confirmation, memory) IN (
        SELECT over.confirmation, over.memory
        FROM json_each(?1) AS moved
        CROSS JOIN memory_confirmations AS confirmed
          ON confirmed.memory = moved.value
        CROSS JOIN memory_confirmed_over AS over
          ON over.confirmation = confirmed.row
        UNION SELECT over.confirmation, over.memory
        FROM json_each(?1) AS moved
        CROSS JOIN memory_confirmed_over AS over ON over.memory = moved.value
      ) AND (SELECT entity FROM memories WHERE row = memory) IS NOT (
        SELECT m.entity FROM memory_confirmations AS confirmed
        JOIN memories AS m ON m.row = confirmed.memory
        WHERE confirmed.row = confirmation
      )`,
      JSON.stringify(moved)
    );
  }
};

/**
 * Keeps the entities `ids` for a restore under way to withdraw their
 * links after the row `after` once every line is back
 * (`withdrawRestored`): the lines after it, not yet back, may be linked
 * on what was taken. The earliest row kept for each.
 */
export const withdrawOnceRestored = (
  sql: SqlStorage,
  ids: readonly string[],
  after: number
): void => {
  sql.exec(
    `INSERT INTO restore_withdrawals (entity, after)
    SELECT value, ?2 FROM json_each(?1) WHERE true
    ON CONFLICT (entity) DO UPDATE SET after = min(after, excluded.after)`,
    JSON.stringify(ids),
    after
  );
};

/**
 * Withdraws the links of the entity at `entity` (its id `id`) after the
 * row `after` (`withdrawLinks`), now and, while a restore runs, again
 * once every line is back (`withdrawOnceRestored`).
 */
export const withdrawFrom = (
  sql: SqlStorage,
  { entity, id }: { entity: number; id: string },
  after: number
): void => {
  withdrawLinks(sql, entity, after);
  if (isRestoring(sql)) {
    withdrawOnceRestored(sql, [id], after);
  }
};

/** Withdraws the links a restore kept to withdraw once done (`withdrawOnceRestored`), in its last transaction. */
export const withdrawRestored = (sql: SqlStorage): void => {
  const kept = sql
    .exec<{ entity: number; after: number }>(
      `SELECT entities.row AS entity, restore_withdrawals.after AS after
      FROM restore_withdrawals
      JOIN entities ON entities.id = restore_withdrawals.entity
      ORDER BY entities.row`
    )
    .toArray();
  for (const { entity, after } of kept) {
    withdrawLinks(sql, entity, after);
  }
  sql.exec("DELETE FROM restore_withdrawals");
};

/** The ids of the stored sets of readers whose keys are `keys`. */
const setsOf = (sql: SqlStorage, keys: readonly string[]): number[] =>
  keys.length === 0
    ? []
    : sql
        .exec<{ id: number }>(
          "SELECT id FROM reader_sets WHERE key IN (SELECT value FROM json_each(?))",
          JSON.stringify([...new Set(keys)])
        )
        .toArray()
        .map(({ id }) => id);

/** `rows` of memories deleted whole: answers the sets of readers they named. */
export const deleteMemories = (
  sql: SqlStorage,
  rows: readonly number[]
): number[] => {
  if (rows.length === 0) {
    return [];
  }
  const listed = JSON.stringify(rows);
  // Where on each entity they mentioned the first of them was: what the
  // links after it may have rested on (`withdrawLinks`).
  const cuts = sql
    .exec<{ entity: number; id: string; after: number }>(
      `SELECT mentioned.entity AS entity, entities.id AS id,
        min(mentioned.row) - 1 AS after
      FROM (
        SELECT entity, row FROM memories WHERE row IN (SELECT value FROM json_each(?1))
        UNION ALL SELECT object, row FROM memories
        WHERE row IN (SELECT value FROM json_each(?1)) AND object IS NOT NULL
      ) AS mentioned
      JOIN entities ON entities.row = mentioned.entity
      GROUP BY mentioned.entity`,
      listed
    )
    .toArray();
  const touched = sql
    .exec<{ entity: number | null; readers: string }>(
      `SELECT entity, readers FROM memories WHERE row IN (SELECT value FROM json_each(?1))
      UNION SELECT object, readers FROM memories
      WHERE row IN (SELECT value FROM json_each(?1)) AND object IS NOT NULL`,
      listed
    )
    .toArray();
  // Their confirmations, and every one made over any of them, whole.
  const confirmations = JSON.stringify(
    sql
      .exec<{ row: number }>(
        `SELECT row FROM memory_confirmations
        WHERE memory IN (SELECT value FROM json_each(?1))
        UNION SELECT confirmation FROM memory_confirmed_over
        WHERE memory IN (SELECT value FROM json_each(?1))`,
        listed
      )
      .toArray()
      .map(({ row }) => row)
  );
  sql.exec(
    `DELETE FROM memory_confirmed_over
    WHERE confirmation IN (SELECT value FROM json_each(?))`,
    confirmations
  );
  sql.exec(
    "DELETE FROM memory_confirmations WHERE row IN (SELECT value FROM json_each(?))",
    confirmations
  );
  sql.exec(
    "DELETE FROM entity_names WHERE memory IN (SELECT value FROM json_each(?))",
    listed
  );
  // Their words and stems go with them (migration 0008's trigger).
  sql.exec(
    "DELETE FROM memories WHERE row IN (SELECT value FROM json_each(?))",
    listed
  );
  for (const { entity, id, after } of cuts) {
    withdrawFrom(sql, { entity, id }, after);
  }
  const gone = sql
    .exec<{ id: string }>(
      `DELETE FROM entities WHERE row IN (
        SELECT touched.value FROM json_each(?1) AS touched
        WHERE NOT EXISTS (SELECT 1 FROM memories WHERE memories.entity = touched.value)
          AND NOT EXISTS (SELECT 1 FROM memories WHERE memories.object = touched.value)
          -- The store's own entity stays with no memories (own-entity.ts).
          AND NOT EXISTS (SELECT 1 FROM own_entity WHERE own_entity.entity = touched.value)
      ) RETURNING id`,
      JSON.stringify(touched.flatMap(({ entity }) => entity ?? []))
    )
    .toArray();
  // A card a restore given up recorded goes with what it recorded of it.
  if (gone.length > 0) {
    sql.exec(
      "DELETE FROM restore_cards WHERE entity IN (SELECT value FROM json_each(?))",
      JSON.stringify(gone.map(({ id }) => id))
    );
  }
  return setsOf(
    sql,
    touched.map(({ readers }) => readers)
  );
};

/** The rows of memories `statement` names with `bindings`. */
const rowsOf = (
  sql: SqlStorage,
  statement: string,
  ...bindings: SqlStorageValue[]
): number[] =>
  sql
    .exec<{ row: number }>(statement, ...bindings)
    .toArray()
    .map(({ row }) => row);

/**
 * Deletes the memories resting on the version at `versionRow`, and its
 * marks of being fully extracted, as the version is deleted: answers the
 * sets of readers they named.
 */
export const eraseMemoriesOn = (
  sql: SqlStorage,
  versionRow: number
): number[] => {
  const [version] = sql
    .exec<{ source: string; version: number }>(
      "SELECT source, version FROM source_versions WHERE row = ?",
      versionRow
    )
    .toArray();
  if (version === undefined) {
    return [];
  }
  const marks = sql
    .exec<{ readers: string }>(
      `DELETE FROM memory_extractions WHERE source = ? AND version = ?
      RETURNING readers`,
      version.source,
      version.version
    )
    .toArray()
    .map(({ readers }) => readers);
  return [
    ...setsOf(sql, marks),
    ...deleteMemories(
      sql,
      rowsOf(
        sql,
        "SELECT row FROM memories WHERE source = ? AND version = ?",
        version.source,
        version.version
      )
    ),
  ];
};
