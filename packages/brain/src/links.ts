import { z } from "zod";

import type { EntityKind } from "./contract.ts";
import { holdsSql } from "./entities.ts";
import { unerasedSql } from "./memories.ts";
import { isRestoring } from "./restoring.ts";

// Recounting the links an add made on evidence (contract.ts "Cards and
// links"). An add links an entity on exact evidence earlier memories
// gave, an identifier or an exact name (remember.ts `entityRowsOf`), and
// keeps whether it did on the memory (`entity_by_evidence`,
// `object_by_evidence`). Such a link holds while a memory that stays on
// the entity gives that evidence and holds a link (entities.ts
// `holdsSql`, the one rule an add links by too). A link by the entity's
// id, as the store's own, or to a new entity is the add's own word and
// always stays; so does every memory stored before migration 0038, which
// keeps neither flag (none was backfilled).
//
// What stays is a fixpoint from the memories linked by their own word:
// one on evidence stays when what it was linked on is given by one that
// stays, before or after it, so the order evidence came in never
// decides. A memory and those it replaces (`memory_replacements`) stay or
// part together, as its writer said they are about one entity. An entity
// with no memory of its own word left is kept by its earliest memory, so
// erasing the memory that made it parts no one for nothing.
//
// One mechanism decides when to recount: migration 0038's triggers keep
// what may have held a link and holds it no more (`link_seeds`): a name
// or identifier gone, or a memory retired, hidden by an erasure, resting
// on a source taken out of use or given other readers. The next recount
// (`relinkLost`) starts from those names alone, by the index of names,
// and follows the memories linked on them, at any row, to what those gave
// in turn: never the entity's other memories, nor another entity's. While
// a restore runs it waits, as the lines after may give the evidence, and
// the restore recounts once it ends, done or failed (restore.ts).
//
// What parts is linked as an add would link it: an identifier joins
// every other memory that gives it; a name joins the one set an
// identifier holds that gives it, none when two do, else the others that
// give it alone; each set to the entity an add would link it to now, when
// that entity is newer, else to a new one. A confirmation over memories
// that no longer share an entity goes whole, as an erasure's does
// (forget.ts). Moving only parts memories: each keeps its readers, what
// it says and its basis (migration 0038's triggers hold it to that).

/** A name or identifier a memory gave an entity: its type and folded value. */
type Name = readonly [type: string, folded: string];

const namesSchema = z.array(z.tuple([z.string(), z.string()]));
const rowsSchema = z.array(z.int());

/** Whether the memory `alias` is hidden by no erasure, not even one under way: one hidden waits only for its delete. */
const unhiddenSql = (alias: string): string => `(${unerasedSql(alias)}
  AND (${alias}.source IS NULL OR NOT EXISTS (
    SELECT 1 FROM source_versions AS based
    JOIN erasing_versions ON erasing_versions.version_row = based.row
    WHERE based.source = ${alias}.source AND based.version = ${alias}.version
  )))`;

/**
 * How the memory `alias` is on the entity `?1`: 0 by its add's own word,
 * 1 on evidence, 2 as what it replaces is (its about side follows them).
 * A relation of the entity to itself is so by its id alone (migration
 * 0038), both sides one.
 */
const sideSql = (alias: string): string => `(CASE
  WHEN ${alias}.entity = ?1 THEN CASE
    WHEN ${alias}.entity_by_evidence THEN 1
    WHEN EXISTS (
      SELECT 1 FROM memory_replacements AS named WHERE named.memory = ${alias}.row
    ) THEN 2
    ELSE 0 END
  WHEN ${alias}.object_by_evidence THEN 1
  ELSE 0 END)`;

/**
 * `?1` the entity's row: whether a memory linked to it by its own word is
 * left that holds a link (`sideSql` 0, `holdsSql`), or it is the store's
 * own; else the row of its earliest memory left that holds one, or, none
 * holding, its earliest left: what keeps it. So a memory of its own word
 * that holds nothing (retired, its source removed or narrowed away)
 * keeps no one on it, nor parts its others from it, as one erased
 * wouldn't. One seek of each side's index, the earliest by row.
 */
const anchorSql = `
SELECT EXISTS (SELECT 1 FROM own_entity WHERE entity = ?1)
  OR EXISTS (
    SELECT 1 FROM memories AS m
    WHERE m.entity = ?1 AND m.entity_by_evidence = 0
      AND ${holdsSql("m", "m.readers")}
      AND NOT EXISTS (
        SELECT 1 FROM memory_replacements AS named WHERE named.memory = m.row
      )
  )
  OR EXISTS (
    SELECT 1 FROM memories AS m
    WHERE m.object = ?1 AND m.object_by_evidence = 0 AND m.entity <> ?1
      AND ${holdsSql("m", "m.readers")}
  ) AS worded,
  coalesce((SELECT min(first) FROM (
    SELECT (SELECT m.row FROM memories AS m
      WHERE m.entity = ?1 AND ${holdsSql("m", "m.readers")}
      ORDER BY m.row LIMIT 1) AS first
    UNION ALL
    SELECT (SELECT m.row FROM memories AS m
      WHERE m.object = ?1 AND ${holdsSql("m", "m.readers")}
      ORDER BY m.row LIMIT 1)
  )), (SELECT min(first) FROM (
    SELECT (SELECT m.row FROM memories AS m
      WHERE m.entity = ?1 AND ${unhiddenSql("m")} ORDER BY m.row LIMIT 1) AS first
    UNION ALL
    SELECT (SELECT m.row FROM memories AS m
      WHERE m.object = ?1 AND ${unhiddenSql("m")} ORDER BY m.row LIMIT 1)
  ))) AS earliest`;

/**
 * `?1` the entity's row, `?2` and `?3` a name's type and folded value,
 * `?4` a set of readers' key, `?5` the memory that keeps the entity (-1
 * for none): whether a memory that always stays on it, its own word or
 * that one, gives it, holding a link of those readers. By the name first
 * (its index): never every name the entity's memories gave.
 */
const anchoredSql = `
SELECT 1 FROM entity_names AS held INDEXED BY entity_names_folded_idx
CROSS JOIN memories AS m ON m.row = held.memory
WHERE held.type = ?2 AND held.folded = ?3 AND held.entity = ?1
  AND (m.row = ?5 OR ${sideSql("m")} = 0) AND ${holdsSql("m", "?4")}
LIMIT 1`;

/**
 * `?1` the entity's row, `?2` and `?3` a name, `?4` a set of readers' key:
 * the memories of those readers linked to it on evidence that gave it
 * that name, hidden by no erasure. By the name's index.
 */
const giversSql = `
SELECT m.row AS row FROM entity_names AS held INDEXED BY entity_names_folded_idx
CROSS JOIN memories AS m ON m.row = held.memory
WHERE held.type = ?2 AND held.folded = ?3 AND held.entity = ?1
  AND m.readers = ?4 AND ${sideSql("m")} = 1 AND ${unhiddenSql("m")}`;

/**
 * `?1` the entity's row, `?2` and `?3` a name, `?4` a set of readers'
 * key: the memories that give the entity that name holding a link of
 * those readers, by the name's index, for the recount to find one it
 * didn't weigh (`stayingOf`).
 */
const holdingSql = `
SELECT m.row AS row FROM entity_names AS held INDEXED BY entity_names_folded_idx
CROSS JOIN memories AS m ON m.row = held.memory
WHERE held.type = ?2 AND held.folded = ?3 AND held.entity = ?1
  AND ${holdsSql("m", "?4")}`;

/** A memory that mentions the entity being recounted, as the recount reads it. */
interface Mention extends Record<string, SqlStorageValue> {
  row: number;
  readers: string;
  /** 1 when it is about the entity, and when it relates to it. */
  about: number;
  related: number;
  /** `sideSql`. */
  side: number;
  /** 1 when what it gave the entity holds a link of a memory of its readers. */
  gives: number;
  /** The entities it is about and relates to now, by row. */
  subject: number;
  object: number | null;
  /** What it gave the entity (`namesSchema`, JSON). */
  names: string;
  /** The memories it replaces (`rowsSchema`, JSON), and those replacing it. */
  replaces: string;
  replacedBy: string;
}

/** `?1` the entity's row, `?2` rows (JSON): those of them that mention it, hidden by no erasure (`Mention`). */
const mentionsSql = `
SELECT m.row AS row, m.readers AS readers, m.entity = ?1 AS about,
  m.object IS ?1 AS related, ${sideSql("m")} AS side,
  ${holdsSql("m", "m.readers")} AS gives,
  m.entity AS subject, m.object AS object,
  (SELECT json_group_array(json_array(type, folded)) FROM entity_names
    WHERE memory = m.row AND entity = ?1) AS names,
  (SELECT json_group_array(named.replaced) FROM memory_replacements AS named
    WHERE named.memory = m.row) AS replaces,
  (SELECT json_group_array(named.memory) FROM memory_replacements AS named
    INDEXED BY memory_replacements_replaced_idx
    WHERE named.replaced = m.row) AS replacedBy
FROM json_each(?2) AS asked
CROSS JOIN memories AS m ON m.row = asked.value
WHERE (m.entity = ?1 OR m.object IS ?1) AND ${unhiddenSql("m")}`;

/**
 * The evidence an add links a side on (remember.ts `entityRowsOf`), of
 * what that side gave: its identifiers, or, given none, its names of two
 * words or more (linking.ts `linkedByName`).
 */
export const linkedOn = (names: readonly Name[]): Name[] => {
  const identifiers = names.filter(([type]) => type !== "name");
  return identifiers.length > 0
    ? identifiers
    : names.filter(([, folded]) => folded.includes(" "));
};

/** Evidence of one set of readers, as the recount keys it. */
const keyOf = (readers: string, [type, folded]: Name): string =>
  JSON.stringify([readers, type, folded]);

const keySchema = z.tuple([z.string(), z.string(), z.string()]);

/**
 * What keeps the entity at `entity` when no memory of its own word is
 * left (`anchorSql`): its earliest memory left, and whether it gave the
 * entity an identifier. None (row -1) while one of its own word is left.
 */
interface Keeper {
  row: number;
  identified: boolean;
}

const keeperOf = (sql: SqlStorage, entity: number): Keeper => {
  const { worded, earliest } = sql
    .exec<{ worded: number; earliest: number | null }>(anchorSql, entity)
    .one();
  if (worded === 1 || earliest === null) {
    return { row: -1, identified: false };
  }
  return {
    row: earliest,
    identified:
      sql
        .exec(
          `SELECT 1 FROM entity_names
          WHERE entity = ?1 AND memory = ?2 AND type <> 'name' LIMIT 1`,
          entity,
          earliest
        )
        .toArray().length > 0,
  };
};

/**
 * The memory a seek of what always stays may count as staying
 * (`anchoredSql`'s `?5`): the keeper when it gave an identifier, as all it
 * keeps rests on what it gave; one linked by a name alone keeps whom
 * that name joins it to (`stayingOf`), which only the recount can tell.
 */
const anchorRowOf = ({ row, identified }: Keeper): number =>
  identified ? row : -1;

/**
 * Whether a memory that always stays on the entity at `entity` gives one
 * of `names` holding a link of the readers `readers` (`anchoredSql`):
 * what an add asks before it relates an entity to itself on evidence
 * (remember.ts `entityRowsOf`).
 */
export const anchoredOn = (
  sql: SqlStorage,
  entity: number,
  readers: string,
  names: readonly Name[]
): boolean => {
  const keeper = anchorRowOf(keeperOf(sql, entity));
  return names.some(
    ([type, folded]) =>
      sql.exec(anchoredSql, entity, type, folded, readers, keeper).toArray()
        .length > 0
  );
};

/** `value` added to the list `map` holds at `key`. */
const pushTo = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list === undefined) {
    map.set(key, [value]);
  } else {
    list.push(value);
  }
};

/** A mention as the recount weighs it, with what it read of it parsed. */
interface Unit {
  mention: Mention;
  names: Name[];
  /** What it replaces, and with those replacing it: what stays or parts with it. */
  replaces: number[];
  ties: number[];
  /** The evidence it was linked on, keyed (`keyOf`): none but on evidence. */
  needs: string[];
}

/**
 * The unit `mention` read (`mentionsSql`). Tied to what it replaces and
 * what replaces it only as what it is about: its writer said those are
 * about one entity, never that they relate to one (a newer "Sam reports
 * to Anna" replaces "Sam reports to Jan").
 */
const unitOf = (mention: Mention): Unit => {
  const names = namesSchema.parse(JSON.parse(mention.names));
  const replaces = rowsSchema.parse(JSON.parse(mention.replaces));
  return {
    mention,
    names,
    replaces,
    ties:
      mention.about === 1
        ? [...replaces, ...rowsSchema.parse(JSON.parse(mention.replacedBy))]
        : [],
    needs:
      mention.side === 1
        ? linkedOn(names).map((name) => keyOf(mention.readers, name))
        : [],
  };
};

/**
 * The memories a recount of the entity at `entity` weighs, from what may
 * have held a link and holds it no more (`seeds`): the memory a seed
 * names, when it is left, and every memory linked to it on evidence a
 * seed names that no memory always staying gives (`anchoredSql`), with
 * what those give in turn and what they replace or are replaced by, until
 * nothing more is reached. Never another memory of the entity: what isn't
 * reached rests on nothing that changed, so it stays.
 */
const reachedOf = (
  sql: SqlStorage,
  entity: number,
  keeper: Keeper,
  seeds: readonly { memory: number; key: string }[]
): Map<number, Unit> => {
  const anchor = anchorRowOf(keeper);
  const units = new Map<number, Unit>();
  const keys = new Set<string>();
  const pending: string[] = [];
  const asked = new Set<number>();
  let rows: number[] = [];
  const want = (row: number): void => {
    if (!asked.has(row)) {
      asked.add(row);
      rows.push(row);
    }
  };
  const reach = (key: string): void => {
    if (!keys.has(key)) {
      keys.add(key);
      pending.push(key);
    }
  };
  for (const { memory, key } of seeds) {
    if (memory > 0) {
      want(memory);
    }
    reach(key);
  }
  if (keeper.row > 0 && !keeper.identified) {
    want(keeper.row);
  }
  while (rows.length > 0 || pending.length > 0) {
    for (let key = pending.pop(); key !== undefined; key = pending.pop()) {
      const [readers, type, folded] = keySchema.parse(JSON.parse(key));
      if (
        sql.exec(anchoredSql, entity, type, folded, readers, anchor).toArray()
          .length > 0
      ) {
        continue;
      }
      for (const { row } of sql.exec<{ row: number }>(
        giversSql,
        entity,
        type,
        folded,
        readers
      )) {
        want(row);
      }
    }
    const batch = rows;
    rows = [];
    for (const mention of sql.exec<Mention>(
      mentionsSql,
      entity,
      JSON.stringify(batch)
    )) {
      const unit = unitOf(mention);
      units.set(mention.row, unit);
      for (const name of mention.gives === 1 ? unit.names : []) {
        reach(keyOf(mention.readers, name));
      }
      for (const tied of unit.ties) {
        want(tied);
      }
    }
  }
  return units;
};

/**
 * Sets of rows, each named by its first row, joined as they meet, and
 * whether one holds an identifier (`mark`).
 */
const setsOf = () => {
  const first = new Map<number, number>();
  const marked = new Set<number>();
  const of = (row: number): number => {
    let found = row;
    for (let up = first.get(found); up !== undefined && up !== found;) {
      found = up;
      up = first.get(found);
    }
    first.set(row, found);
    return found;
  };
  const join = (one: number, other: number): void => {
    const [a, b] = [of(one), of(other)];
    if (a !== b) {
      const [root, child] = a < b ? [a, b] : [b, a];
      first.set(child, root);
      if (marked.delete(child)) {
        marked.add(root);
      }
    }
  };
  const mark = (row: number): void => {
    marked.add(of(row));
  };
  const isMarked = (row: number): boolean => marked.has(of(row));
  return { of, join, mark, isMarked };
};

type Sets = ReturnType<typeof setsOf>;

/** The sets an identifier holds (`setsOf` `mark`) that `giving` are in: two at most, as two are as many as any. */
const heldBy = (giving: readonly number[], sets: Sets): Set<number> => {
  const holders = new Set<number>();
  for (const row of giving) {
    if (holders.size > 1) {
      break;
    }
    if (sets.isMarked(row)) {
      holders.add(sets.of(row));
    }
  }
  return holders;
};

/**
 * Joins each set `targets` gives sets to (by a row of it) to the one of
 * least first row of all those its rows are given, all read before any
 * is joined: so a set joins one set alone, whichever of its rows were
 * given which (a memory and one it replaces, each giving another's
 * address, retired), and joining one, which may lower its set's first
 * row, never changes which another joins, whatever order they come in.
 * A set holding one of `placed`, a memory that still gives what it is
 * joined by, joins none: what gives nothing never takes a set elsewhere
 * than what still gives puts it. One given none joins none.
 */
const attached = (
  sets: Sets,
  targets: ReadonlyMap<number, readonly number[]>,
  placed: Iterable<number>
): void => {
  const kept = new Set([...placed].map((row) => sets.of(row)));
  const chosen = new Map<number, number>();
  for (const [row, rows] of targets) {
    const set = sets.of(row);
    for (const one of kept.has(set) ? [] : rows) {
      const target = sets.of(one);
      const least = chosen.get(set);
      if (least === undefined || target < least) {
        chosen.set(set, target);
      }
    }
  }
  for (const [set, target] of chosen) {
    sets.join(target, set);
  }
};

/**
 * Joins each of `members` (a set no identifier holds, with its rows of
 * `parting`) to the one set holding the names its memories were linked
 * on (`holderOf`, read before any is joined), by the set, so two of one
 * set (a memory and one it replaces) never take it to two; none when two
 * hold them or one of them is `ambiguous`, as an add linked on names two
 * entities hold links to none (linking.ts `linkedByName`): those it
 * answers as `blocked`. Answers the rows it joined.
 */
const joinedToHolders = (
  members: Iterable<readonly [number, readonly number[]]>,
  parting: ReadonlyMap<number, Unit>,
  sets: Sets,
  holderOf: ReadonlyMap<string, number>,
  ambiguous: ReadonlySet<string>
): { joined: number[]; blocked: number[] } => {
  const joining = new Map<number, number>();
  const blocked: number[] = [];
  const joined: number[] = [];
  for (const [set, rows] of members) {
    // One joined in an earlier round is held already.
    if (rows.some((row) => sets.isMarked(row))) {
      continue;
    }
    const holders = new Set<number>();
    let unclear = false;
    for (const row of rows) {
      for (const key of parting.get(row)?.needs ?? []) {
        const holder = holderOf.get(key);
        if (ambiguous.has(key)) {
          unclear = true;
        } else if (holder !== undefined) {
          // Its holder as it is now: a set joined to one may have lowered
          // its first row since the name was read.
          holders.add(sets.of(holder));
        }
      }
    }
    const [only] = holders;
    if (unclear || holders.size > 1) {
      blocked.push(set);
    } else if (holders.size === 1 && only !== undefined) {
      joining.set(set, only);
      joined.push(...rows);
    }
  }
  for (const [set, only] of joining) {
    sets.join(only, set);
  }
  return { joined, blocked };
};

/**
 * Of each name no set holds (`unheld`), joins those of `parting` that
 * give it and are in no held set nor in one `blocked` (an add would have
 * linked it to none, `joinedToHolders`), and attaches each of them that
 * gives nothing to one set alone (`attached`), unless its set holds one
 * that still gives a name or an identifier (`placed`), or one that gave
 * an identifier (`identifying`): what its identifiers give places such a
 * set (`partsOf`), never a name another of its memories gave.
 */
const joinedUnheld = (
  parting: ReadonlyMap<number, Unit>,
  sets: Sets,
  unheld: readonly string[],
  blocked: ReadonlySet<number>,
  named: {
    naming: ReadonlyMap<string, readonly number[]>;
    identifying: ReadonlyMap<number, readonly string[]>;
    placed: readonly number[];
  }
): void => {
  // Which sets an identifier holds is read before any is joined: such a
  // set joins here only by a row that still gives the name, and none of
  // its rows that give nothing joins or attaches to another here.
  const identified = new Set([...named.identifying.keys()].map(sets.of));
  const unattached = new Map<number, number[]>();
  const gives = (row: number) => parting.get(row)?.mention.gives === 1;
  for (const key of unheld) {
    const alone = (named.naming.get(key) ?? []).filter((row) => {
      const set = sets.of(row);
      return !(
        sets.isMarked(row) ||
        blocked.has(set) ||
        (!gives(row) && identified.has(set))
      );
    });
    const one = alone.find(gives);
    for (const row of one === undefined ? [] : alone) {
      if (gives(row)) {
        sets.join(one ?? row, row);
      } else {
        pushTo(unattached, row, one ?? row);
      }
    }
  }
  attached(sets, unattached, named.placed);
};

/**
 * Joins those of `parting` linked on a name (`byName`, keyed) as
 * `partsOf` says, once identifiers joined `sets`: answers the names two
 * sets an identifier holds give, which join no one. Which sets hold a
 * name is read before any is joined to one, and a set joins one on its
 * names, none when two hold them or one is held by two: so the order
 * names come in never decides. Again from the names those it joined
 * give, until none joins: an alias that joined Anna on her name holds
 * the other name it gives as hers, as an add after it would find it,
 * never as a second set's. Of a name no set holds, those that give it
 * join one another, and one that gives nothing (retired, its source
 * removed or narrowed away) attaches to one set alone (`attached`): a
 * name its writer took back joins no two.
 */
const joinedByName = (
  parting: ReadonlyMap<number, Unit>,
  sets: Sets,
  byName: ReadonlySet<string>,
  named: {
    naming: ReadonlyMap<string, readonly number[]>;
    giving: ReadonlyMap<string, readonly number[]>;
    identifying: ReadonlyMap<number, readonly string[]>;
    placed: readonly number[];
  }
): Set<string> => {
  const ambiguous = new Set<string>();
  const holderOf = new Map<string, number>();
  const givenBy = new Map<number, string[]>();
  for (const key of byName) {
    for (const row of named.giving.get(key) ?? []) {
      pushTo(givenBy, row, key);
    }
  }
  // Each set no identifier holds, with its rows, and the sets each name
  // is needed by: a round after the first weighs again only the sets
  // needing a name it read, as no other's holders changed. Such a set
  // joins nothing until it joins a holder, so each keeps its first row.
  const members = new Map<number, number[]>();
  const neededBy = new Map<string, Set<number>>();
  for (const [row, { needs }] of parting) {
    if (!sets.isMarked(row)) {
      const set = sets.of(row);
      pushTo(members, set, row);
      for (const key of needs) {
        const needing = neededBy.get(key) ?? new Set<number>();
        needing.add(set);
        neededBy.set(key, needing);
      }
    }
  }
  const blocked = new Set<number>();
  let weighed: Iterable<number> = members.keys();
  // A name read again after a round may be held by two sets now: it
  // blocks a set from then on, never undoing one an earlier round joined
  // on another name. Which round reads a name the memories decide, never
  // the order they come in.
  for (let read: Iterable<string> = byName; ;) {
    for (const key of read) {
      const holders = heldBy(named.giving.get(key) ?? [], sets);
      const [only] = holders;
      if (holders.size > 1) {
        ambiguous.add(key);
        holderOf.delete(key);
      } else if (only !== undefined) {
        holderOf.set(key, only);
      }
    }
    const { joined, blocked: unclear } = joinedToHolders(
      [...weighed].map((set) => [set, members.get(set) ?? []] as const),
      parting,
      sets,
      holderOf,
      ambiguous
    );
    for (const set of unclear) {
      blocked.add(set);
    }
    if (joined.length === 0) {
      break;
    }
    const next = new Set(joined.flatMap((row) => givenBy.get(row) ?? []));
    read = next;
    weighed = new Set(
      [...next].flatMap((key) => [...(neededBy.get(key) ?? [])])
    );
  }
  joinedUnheld(
    parting,
    sets,
    [...byName].filter((key) => !(ambiguous.has(key) || holderOf.has(key))),
    blocked,
    named
  );
  return ambiguous;
};

/**
 * The sets `parting` part in, as an add would have linked them, each
 * named by its first row: one with those it replaces or is replaced by;
 * then those giving an identifier together (`gives`); then each set that
 * holds none of those but one that gives nothing (retired, its source
 * removed or narrowed away) with the set of least row that one of its
 * identifiers is given by, so it never joins two sets; then one linked
 * on a name with the one set an identifier holds that gives it, where
 * one alone does, and the names it gives in turn; where two do, with
 * none (as ambiguous as two entities holding the name, linking.ts
 * `linkedByName`), not even with others named so alone, nor by another
 * of its names; where none does, with the others no such set holds that
 * give it, and one that gives nothing with one of those sets alone
 * (`joinedByName`). Only an identifier given holds a set: one taken
 * back holds none, so it makes no name another's. A name of one word
 * joins no one, as at an add. Each unit read once, and two holders are
 * enough: never every set against every name, and no order decides.
 * Answers too the names found ambiguous.
 */
const partsOf = (parting: ReadonlyMap<number, Unit>) => {
  const sets = setsOf();
  const naming = new Map<string, number[]>();
  const giving = new Map<string, number[]>();
  const byName = new Set<string>();
  const identifying = new Map<number, string[]>();
  const placed = new Set<number>();
  for (const [row, { mention, names, ties }] of parting) {
    sets.of(row);
    for (const tied of ties) {
      if (parting.has(tied)) {
        sets.join(row, tied);
      }
    }
    for (const name of names) {
      const [type, folded] = name;
      if (type === "name" && !folded.includes(" ")) {
        continue;
      }
      const key = keyOf(mention.readers, name);
      if (type === "name") {
        byName.add(key);
      } else {
        pushTo(identifying, row, key);
      }
      pushTo(naming, key, row);
      if (mention.gives === 1) {
        pushTo(giving, key, row);
        placed.add(row);
        if (type !== "name") {
          sets.mark(row);
        }
      }
    }
  }
  for (const [key, rows] of giving) {
    const [one] = rows;
    if (one !== undefined && !byName.has(key)) {
      for (const row of rows) {
        sets.join(one, row);
      }
    }
  }
  const gives = (row: number) => parting.get(row)?.mention.gives === 1;
  const ids = [...identifying.keys()];
  attached(
    sets,
    new Map(
      ids
        .filter((row) => !gives(row))
        .map((row) => [
          row,
          (identifying.get(row) ?? []).flatMap(
            (key) => giving.get(key)?.slice(0, 1) ?? []
          ),
        ])
    ),
    ids.filter(gives)
  );
  return {
    of: sets.of,
    ambiguous: joinedByName(parting, sets, byName, {
      naming,
      giving,
      identifying,
      placed: [...placed],
    }),
  };
};

/**
 * Which of `units` stay on the entity at `entity` (above): one of its own
 * word, and the keeper (`keeperOf`) with those it would be linked with
 * (`partsOf`); one on evidence that one that stays gives, or a memory not
 * weighed does (`holdingSql`, a seek for each evidence nothing weighed
 * that stays gives); with each, those it replaces or is replaced by; and
 * one that replaces none weighed (hidden, waiting for their delete), as
 * it can't follow them.
 */
const stayingOf = (
  sql: SqlStorage,
  entity: number,
  keeper: Keeper,
  units: ReadonlyMap<number, Unit>
): Set<number> => {
  const needers = new Map<string, number[]>();
  for (const [row, { needs }] of units) {
    for (const key of needs) {
      pushTo(needers, key, row);
    }
  }
  const stays = new Set<number>();
  const queue: number[] = [];
  const stay = (row: number): void => {
    if (units.has(row) && !stays.has(row)) {
      stays.add(row);
      queue.push(row);
    }
  };
  const given = new Set<string>();
  const sought = new Set<string>();
  const give = (key: string): void => {
    if (!given.has(key)) {
      given.add(key);
      for (const row of needers.get(key) ?? []) {
        stay(row);
      }
    }
  };
  const settle = (): void => {
    for (let row = queue.pop(); row !== undefined; row = queue.pop()) {
      const unit = units.get(row);
      if (unit?.mention.gives === 1) {
        for (const name of unit.names) {
          give(keyOf(unit.mention.readers, name));
        }
      }
      for (const tied of unit?.ties ?? []) {
        stay(tied);
      }
    }
  };
  const round = (): void => {
    settle();
    for (const key of needers.keys()) {
      if (given.has(key) || sought.has(key)) {
        continue;
      }
      sought.add(key);
      const [readers, type, folded] = keySchema.parse(JSON.parse(key));
      // Stops at the first not weighed: those weighed were read already.
      for (const { row } of sql.exec<{ row: number }>(
        holdingSql,
        entity,
        type,
        folded,
        readers
      )) {
        if (!units.has(row)) {
          give(key);
          settle();
          break;
        }
      }
    }
  };
  for (const [row, { mention, replaces }] of units) {
    if (
      mention.side === 0 ||
      row === anchorRowOf(keeper) ||
      (mention.side === 2 && !replaces.some((other) => units.has(other)))
    ) {
      stay(row);
    }
  }
  round();
  if (units.has(keeper.row) && !stays.has(keeper.row)) {
    const parting = new Map([...units].filter(([row]) => !stays.has(row)));
    const { of } = partsOf(parting);
    for (const row of parting.keys()) {
      if (of(row) === of(keeper.row)) {
        stay(row);
      }
    }
    round();
  }
  return stays;
};

/**
 * `?1` the entity's row, `?2` names (JSON `[type, folded]`), `?3` a set of
 * readers' key, `?4` its kind: the entities other than it of that kind,
 * not the store's own, holding one of them by a memory holding a link of
 * those readers (`holdsSql`), least first, two at most.
 */
const holdersSql = `
SELECT DISTINCT held.entity AS entity
FROM json_each(?2) AS asked
CROSS JOIN entity_names AS held INDEXED BY entity_names_folded_idx
  ON held.type = asked.value ->> 0 AND held.folded = asked.value ->> 1
CROSS JOIN memories AS m ON m.row = held.memory
CROSS JOIN entities ON entities.row = held.entity
WHERE held.entity <> ?1 AND entities.kind = ?4
  AND held.entity NOT IN (SELECT entity FROM own_entity)
  AND ${holdsSql("m", "?3")}
ORDER BY held.entity
LIMIT 2`;

/** The entities `holdersSql` answers for readers' key and names, as `holdersOfIn` reads them. */
type HoldersOf = (readers: string, names: readonly Name[]) => number[];

/**
 * `holdersSql` for the entity at `entity` (of `kind`), read once per
 * readers' key and names for one recount: the sets that part read it
 * before any moves, and many named alike that nothing holds (retired,
 * each a set of its own) would otherwise each read every memory giving
 * that name.
 */
const holdersOfIn = (
  sql: SqlStorage,
  entity: number,
  kind: EntityKind
): HoldersOf => {
  const read = new Map<string, number[]>();
  return (readers, names) => {
    const key = JSON.stringify(
      names.map((name) => keyOf(readers, name)).toSorted()
    );
    const known = read.get(key);
    if (known !== undefined) {
      return known;
    }
    const holders = sql
      .exec<{ entity: number }>(
        holdersSql,
        entity,
        JSON.stringify(names),
        readers,
        kind
      )
      .toArray()
      .map((held) => held.entity);
    read.set(key, holders);
    return holders;
  };
};

/**
 * The entity a set of `units` that parts from the entity at `entity`
 * joins, as an add of what it names would link it (`holdersOf`), by what those
 * of it that hold a link gave (each once), or, none holding, what all
 * gave: by its identifiers, the least entity holding one (entities.ts
 * `linkedBy`);
 * given none, the one entity holding its names of two words or more,
 * none when two do or the recount found one ambiguous (`ambiguous`).
 * Only one made after the entity, as a memory never moves onto an older
 * one, and never the other side of a memory of the set: otherwise none.
 */
const joinedOf = (
  { entity, holdersOf }: { entity: number; holdersOf: HoldersOf },
  units: readonly Unit[],
  ambiguous: ReadonlySet<string>
): number | undefined => {
  const [first] = units;
  if (first === undefined) {
    return undefined;
  }
  const { readers } = first.mention;
  // What those that still give a link gave, each once; else what all gave.
  const givers = units.filter(({ mention }) => mention.gives === 1);
  const names = [
    ...new Map(
      (givers.length > 0 ? givers : units)
        .flatMap(({ names: given }) => given)
        .map((name) => [keyOf(readers, name), name] as const)
    ).values(),
  ];
  const identifiers = names.filter(([type]) => type !== "name");
  const asked = identifiers.length > 0 ? identifiers : linkedOn(names);
  if (
    asked.length === 0 ||
    (identifiers.length === 0 &&
      asked.some((name) => ambiguous.has(keyOf(readers, name))))
  ) {
    return undefined;
  }
  const holders = holdersOf(readers, asked);
  const [least] = holders;
  if (least === undefined || (identifiers.length === 0 && holders.length > 1)) {
    return undefined;
  }
  return least > entity ? least : undefined;
};

/**
 * Moves the memory at `row` off the entity `from` onto `to` (each its row
 * and id), as a recount parts it, recording the move with the restore
 * whose failure made it (`restore`, null for none): a relation of the
 * entity to itself whole; a relation to it, its object and the key a
 * newer memory of its lineage must match to end it (remember.ts
 * `valueKeyFor`: the related entity's id, after the restatement filed
 * under no attribute); a memory about it, its subject; and the names it
 * gave the entity with it.
 */
const move = (
  sql: SqlStorage,
  row: number,
  from: { row: number; id: string },
  to: { row: number; id: string },
  restore: string | null
): void => {
  sql.exec(
    `UPDATE memories SET
      entity = CASE WHEN entity = ?2 THEN ?3 ELSE entity END,
      object = CASE WHEN object IS ?2 THEN ?3 ELSE object END,
      value_key = CASE WHEN object IS NOT ?2 THEN value_key
        WHEN value_key = ?4 THEN ?5
        WHEN substr(value_key, -length(?4) - 1) = ':' || ?4
          THEN substr(value_key, 1, length(value_key) - length(?4)) || ?5
        ELSE value_key END
    WHERE row = ?1`,
    row,
    from.row,
    to.row,
    from.id,
    to.id
  );
  sql.exec(
    "UPDATE entity_names SET entity = ?3 WHERE memory = ?1 AND entity = ?2",
    row,
    from.row,
    to.row
  );
  if (restore !== null) {
    sql.exec(
      `INSERT INTO moved_memories (memory, restore) VALUES (?1, ?2)
      ON CONFLICT (memory) DO UPDATE SET restore = excluded.restore`,
      row,
      restore
    );
  }
};

/**
 * `?1` moved memories' rows (JSON): the confirmations made of or over one
 * of them whose memories are no longer all about one entity. Each goes
 * whole, as an erasure's does (forget.ts `deleteMemories`): its readers
 * were those of what it was made over, so what is left of it would show
 * to readers it was hidden from.
 */
const tornSql = `
SELECT DISTINCT confirmation FROM (
  SELECT confirmed.row AS confirmation FROM json_each(?1) AS moved
  CROSS JOIN memory_confirmations AS confirmed ON confirmed.memory = moved.value
  UNION SELECT over.confirmation FROM json_each(?1) AS moved
  CROSS JOIN memory_confirmed_over AS over ON over.memory = moved.value
) AS touched
WHERE EXISTS (
  SELECT 1 FROM memory_confirmations AS confirmed
  JOIN memories AS m ON m.row = confirmed.memory
  JOIN memory_confirmed_over AS over ON over.confirmation = confirmed.row
  JOIN memories AS rival ON rival.row = over.memory
  WHERE confirmed.row = touched.confirmation AND rival.entity IS NOT m.entity
)`;

/**
 * Recounts the links of the entity `id` from what may have held one and
 * holds it no more (`seeds`, above), moving what parts, in the caller's
 * transaction; a move recorded with `restore` (`moved_memories`). Its
 * cost: a seek for each name reached, a read of each memory reached, and
 * a write for each moved; never the entity's other memories.
 */
const relink = (
  sql: SqlStorage,
  id: string,
  seeds: readonly { memory: number; key: string }[],
  restore: string | null
): void => {
  const [held] = sql
    .exec<{ row: number; kind: EntityKind }>(
      "SELECT row, kind FROM entities WHERE id = ?",
      id
    )
    .toArray();
  if (held === undefined) {
    return;
  }
  const entity = held.row;
  const keeper = keeperOf(sql, entity);
  const units = reachedOf(sql, entity, keeper, seeds);
  const stays = stayingOf(sql, entity, keeper, units);
  const parting = new Map(
    [...units].filter(([row]) => !stays.has(row)).toSorted(([a], [b]) => a - b)
  );
  if (parting.size === 0) {
    return;
  }
  const { of, ambiguous } = partsOf(parting);
  const sets = new Map<number, Unit[]>();
  for (const [row, unit] of parting) {
    pushTo(sets, of(row), unit);
  }
  const targets = new Map<number, { row: number; id: string }>();
  const holdersOf = holdersOfIn(sql, entity, held.kind);
  for (const [set, members] of sets) {
    const joined = joinedOf({ entity, holdersOf }, members, ambiguous);
    // Never onto a memory's other side: it would relate it to itself.
    const sideways = members.some(
      ({ mention }) => mention.subject === joined || mention.object === joined
    );
    targets.set(
      set,
      joined === undefined || sideways
        ? sql
            .exec<{ row: number; id: string }>(
              "INSERT INTO entities (id, kind) VALUES (?, ?) RETURNING row, id",
              crypto.randomUUID(),
              held.kind
            )
            .one()
        : sql
            .exec<{ row: number; id: string }>(
              "SELECT row, id FROM entities WHERE row = ?",
              joined
            )
            .one()
    );
  }
  // In their order: one a memory replaces moves before it.
  for (const [row] of parting) {
    const to = targets.get(of(row));
    if (to !== undefined) {
      move(sql, row, { row: entity, id }, to, restore);
    }
  }
  // An export being written takes each memory where it is as its part is
  // read, but only what the store had learned as it started, a retirement
  // since left out: written on across a move, it would hold a link beside
  // what was parted from it. Its snapshot is gone (`exports.stamp`), so
  // its own run fails it (exports.ts `writePart`); one started after
  // takes the store as it is.
  sql.exec("UPDATE exports SET stamp = NULL WHERE state = 'writing'");
  const torn = JSON.stringify(
    sql
      .exec<{ confirmation: number }>(
        tornSql,
        JSON.stringify([...parting.keys()])
      )
      .toArray()
      .map(({ confirmation }) => confirmation)
  );
  sql.exec(
    "DELETE FROM memory_confirmed_over WHERE confirmation IN (SELECT value FROM json_each(?))",
    torn
  );
  sql.exec(
    "DELETE FROM memory_confirmations WHERE row IN (SELECT value FROM json_each(?))",
    torn
  );
};

/**
 * Keeps, for the next recount (`relinkLost`), what a restore leaves out
 * of the store (restore.ts): `names` a line passed over would have given
 * the entity `entity` (its id), with its readers, by `memory` (0: none the
 * store holds), or the identifiers it strips of one it writes.
 */
export const keepLost = (
  sql: SqlStorage,
  entity: string,
  memory: number,
  readers: string,
  names: readonly Name[]
): void => {
  sql.exec(
    `INSERT INTO link_seeds (entity, memory, readers, type, folded)
    SELECT ?1, ?2, ?3, value ->> 0, value ->> 1 FROM json_each(?4)`,
    entity,
    memory,
    readers,
    JSON.stringify(names)
  );
};

/** Whether links are left to recount (`relinkLost`): a seek of the seeds. */
export const linksPending = (sql: SqlStorage): boolean =>
  sql.exec("SELECT 1 FROM link_seeds LIMIT 1").toArray().length > 0;

/**
 * Recounts the links of every entity something that held one was taken
 * from (`link_seeds`, above), in the caller's transaction, and forgets
 * what it kept; a move recorded as `restore`'s when a failed restore is
 * settled (restore.ts). Nothing while a restore runs: it recounts once it
 * ends.
 */
export const relinkLost = (
  sql: SqlStorage,
  restore: string | null = null
): void => {
  if (isRestoring(sql)) {
    return;
  }
  const byEntity = new Map<string, { memory: number; key: string }[]>();
  for (const { entity, memory, readers, type, folded } of sql.exec<{
    entity: string;
    memory: number;
    readers: string;
    type: string;
    folded: string;
  }>(
    "DELETE FROM link_seeds RETURNING entity, memory, readers, type, folded"
  )) {
    pushTo(byEntity, entity, {
      memory,
      key: keyOf(readers, [type, folded]),
    });
  }
  for (const [entity, seeds] of [...byEntity].toSorted(([a], [b]) =>
    a < b ? -1 : 1
  )) {
    relink(sql, entity, seeds, restore);
  }
};
