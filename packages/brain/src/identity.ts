import type { Reader } from "./contract.ts";
import { unerasedSql, visibleSql } from "./memory-access.ts";
import { readableSql } from "./reader-sets.ts";

// A hidden mention must neither supply a match nor make a name ambiguous.
// Reads use the reader's actual visibility. An add's receipt can only use
// evidence available to its entire audience. Erasure has no reader and
// closes all reachable personal anchors, including their memory ids.
// Only a single synchronous read shares these index probes. In
// particular, a second read (even for the same person) starts empty.
const probes = Symbol("identity probes");
type IdentityReader = Reader & { [probes]?: Map<string, Evidence[]> };
export const forIdentityRead = (reader: Reader): IdentityReader => ({
  ...reader,
  [probes]: new Map(),
});
type Audience = IdentityReader | string | null;

interface Evidence extends Record<string, SqlStorageValue> {
  row: number;
  id: string;
  kind: string;
  type: string;
  folded: string;
  memory: number;
  subject: number;
  object: number | null;
  retired: number;
}

const visibleTo = (audience: Audience): string => {
  if (typeof audience === "object" && audience !== null) {
    return visibleSql("m");
  }
  const exact = audience === null ? "1" : "m.readers=?5";
  const covers =
    audience === null ? "1" : "based_set.key=?5 AND current_set.key=?5";
  return `${exact} AND ${unerasedSql("m")} AND (m.source IS NULL OR EXISTS(
 SELECT 1 FROM source_versions based
 JOIN current_versions pointer ON pointer.source=based.source
 JOIN source_versions current ON current.row=pointer.version_row
 JOIN reader_sets based_set ON based_set.id=based.reader_set
 JOIN reader_sets current_set ON current_set.id=current.reader_set
 WHERE based.source=m.source AND based.version=m.version AND ${covers}
 AND based.row NOT IN (SELECT version_row FROM erasing_versions)))`;
};

const otherEnds = (evidence: Evidence[], reached: Set<number>) => {
  const frontier: number[] = [];
  for (const { subject, object, retired } of evidence) {
    if (object === null || retired === 1) {
      continue;
    }
    for (const row of [subject, object]) {
      if (!reached.has(row)) {
        reached.add(row);
        frontier.push(row);
      }
    }
  }
  return frontier;
};

/** Walk the two indexes of entity_names. Visit each anchor and each
 * typed, folded key once, never following an unreadable edge. */
const evidenceOf = (
  sql: SqlStorage,
  audience: Audience,
  at: number,
  seeds: readonly number[],
  relations: boolean
) => {
  const initial = new Set(seeds);
  const reached = new Set(initial);
  const keys = new Set<string>();
  const evidence: Evidence[] = [];
  const replacements: [number, number][] = [];
  const reader = typeof audience === "string" ? null : audience;
  const bindings = (values: unknown[]) => [
    JSON.stringify(values),
    reader?.person ?? null,
    JSON.stringify(reader?.groups ?? []),
    at,
    ...(typeof audience === "string" ? [audience] : []),
  ];
  const read = (join: string, values: unknown[]) => {
    const cache = reader?.[probes];
    const key = cache === undefined ? "" : JSON.stringify([at, join, values]);
    const known = cache?.get(key);
    if (known !== undefined) {
      return known;
    }
    const rows = sql
      .exec<Evidence>(
        `WITH ${readableSql}
 SELECT e.row,e.id,e.kind,n.type,n.folded,n.memory,m.entity AS subject,m.object, (m.retired_at IS NOT NULL AND m.retired_at<=?4) AS retired
 FROM json_each(?1) asked CROSS JOIN entity_names n ON ${join}
 CROSS JOIN entities e ON e.row=n.entity
 CROSS JOIN memories m ON m.row=n.memory
 WHERE e.apart=0 AND (n.type <> 'name' OR instr(n.folded,' ')>0)
 AND m.learned_at<=?4
 AND ${visibleTo(audience)}`,
        ...bindings(values)
      )
      .toArray();
    cache?.set(key, rows);
    return rows;
  };
  let frontier = [...reached];
  const hasReplacements =
    sql.exec("SELECT 1 FROM memory_replacements LIMIT 1").toArray().length > 0;
  const followReplacements = (batch: number[], more: number[]) => {
    // Replacing several memories explicitly ties their subjects. A single
    // replacement already has the original anchor.
    if (hasReplacements) {
      for (const { a, b } of sql.exec<{ a: number; b: number }>(
        `WITH ${readableSql},
    targets AS (
      SELECT r.memory,r.replaced FROM json_each(?1) asked
      CROSS JOIN memories x ON x.entity=asked.value
      CROSS JOIN memory_replacements r ON r.memory=x.row
      UNION SELECT r.memory,r.replaced FROM json_each(?1) asked
      CROSS JOIN memories x ON x.entity=asked.value
      CROSS JOIN memory_replacements r ON r.replaced=x.row)
    SELECT m.entity AS a,prior.entity AS b FROM targets t
    JOIN memories m ON m.row=t.memory JOIN memories prior ON prior.row=t.replaced
    WHERE m.entity<>prior.entity AND m.learned_at<=?4 AND ${visibleTo(audience)}
      AND ${unerasedSql("prior")} AND (m.retired_at IS NULL OR m.retired_at>?4)`,
        ...bindings(batch)
      )) {
        replacements.push([a, b]);
        for (const row of [a, b]) {
          if (!reached.has(row)) {
            reached.add(row);
            more.push(row);
          }
        }
      }
    }
  };
  let expand = relations;
  while (frontier.length || expand) {
    // The card may have reached a relation through an alias. Resolve its
    // other end too, without turning a card read into a graph traversal.
    if (!frontier.length) {
      expand = false;
      frontier = otherEnds(evidence, reached);
      if (!frontier.length) {
        break;
      }
    }
    const next: (string | number)[][] = [];
    for (const item of read("n.entity=asked.value", frontier)) {
      evidence.push(item);
      if (item.retired === 1 && !initial.has(item.row)) {
        continue;
      }
      const key = [item.type, item.folded, item.kind];
      const token = JSON.stringify(key);
      if (!keys.has(token)) {
        keys.add(token);
        next.push([...key, item.row]);
      }
    }
    const batch = frontier;
    frontier = [];
    followReplacements(batch, frontier);
    if (!next.length) {
      continue;
    }
    // Two index ranges skip every occurrence on the anchor just
    // visited, however many times that source repeats the same name.
    for (const direction of ["<", ">"]) {
      for (const item of read(
        `n.type=asked.value ->> 0 AND n.folded=asked.value ->> 1
        AND n.entity ${direction} (asked.value ->> 3) AND (SELECT kind FROM entities WHERE row=n.entity)=asked.value ->> 2`,
        next
      )) {
        if (!reached.has(item.row)) {
          reached.add(item.row);
          frontier.push(item.row);
        }
      }
    }
  }
  return {
    replacements,
    bindings,
    evidence: evidence.toSorted(
      (a, b) =>
        a.memory - b.memory ||
        Number(a.row !== a.subject) - Number(b.row !== b.subject) ||
        a.row - b.row
    ),
  };
};

const addTo = <K, V>(map: Map<K, Set<V>>, key: K, value: V) => {
  const values = map.get(key) ?? new Set<V>();
  values.add(value);
  map.set(key, values);
};

const holdersOf = (
  names: Map<string, Set<number>>,
  identified: Set<number>,
  root: (row: number) => number
) => {
  const holders = new Map<number, Set<number>>();
  for (const rows of names.values()) {
    const known = new Set(
      [...rows].filter((row) => identified.has(row)).map(root)
    );
    for (const row of rows) {
      if (identified.has(row)) {
        continue;
      }
      for (const holder of known) {
        addTo(holders, row, holder);
        if ((holders.get(row)?.size ?? 0) > 1) {
          break;
        }
      }
    }
  }
  return holders;
};

const attachNames = (
  names: Map<string, Set<number>>,
  identified: Set<number>,
  root: (row: number) => number,
  join: (a: number, b: number) => void
) => {
  // Decide all name-only attachments against the same identifier sets.
  // Two names pointing to different holders must never merge the holders.
  const holders = holdersOf(names, identified, root);
  for (const [row, targets] of holders) {
    const [only] = targets;
    if (targets.size === 1 && only !== undefined) {
      join(row, only);
    }
  }
  const pending = new Map<number, Set<number>>();
  for (const rows of names.values()) {
    const loose = [...rows].filter(
      (row) => !identified.has(row) && !holders.has(row)
    );
    const attached = new Set(
      [...rows].filter((row) => holders.get(row)?.size === 1).map(root)
    );
    const [target] = attached;
    if (target !== undefined && attached.size === 1) {
      for (const row of loose) {
        addTo(pending, row, target);
      }
    }
    const [first] = loose;
    if (first !== undefined) {
      for (const row of loose) {
        join(first, row);
      }
    }
  }
  const groups = new Map<number, Set<number>>();
  for (const [row, targets] of pending) {
    for (const target of targets) {
      addTo(groups, root(row), target);
    }
  }
  for (const [row, targets] of groups) {
    const [target] = targets;
    if (target !== undefined && targets.size === 1) {
      join(row, target);
    }
  }
};

/** A retired mention may still appear as history of a live card. It
 * never lends a name or an identifier, or joins two live cards. */
const historyOf = (
  all: Evidence[],
  live: Map<number, string>,
  identifiers: Map<string, Set<number>>,
  names: Map<string, Set<number>>,
  root: (row: number) => number
) => {
  const history = new Map<number, number>();
  for (const [row, items] of Map.groupBy(
    all.filter((item) => item.retired === 1 && !live.has(item.row)),
    (item) => item.row
  )) {
    const identified = items.some((item) => item.type !== "name");
    const candidates = new Set<number>();
    for (const item of items) {
      if (identified && item.type === "name") {
        continue;
      }
      const index = identified ? identifiers : names;
      for (const other of index.get(
        JSON.stringify([item.kind, item.type, item.folded])
      ) ?? []) {
        candidates.add(root(other));
        if (candidates.size > 1) {
          break;
        }
      }
    }
    const [target] = candidates;
    if (candidates.size === 1 && target !== undefined && target < row) {
      history.set(row, target);
    }
  }
  return history;
};

// A relation can name both ends by id without giving either a name.
// It still rules out identifying them through a third mention.
const distinctEnds = (
  sql: SqlStorage,
  audience: Audience,
  bindings: SqlStorageValue[],
  apart: Map<number, Set<number>>
) => {
  for (const { subject, object } of sql.exec<{
    subject: number;
    object: number;
  }>(
    `WITH ${readableSql}
    SELECT DISTINCT m.entity AS subject,m.object AS object
    FROM json_each(?1) asked CROSS JOIN memories m ON m.entity=asked.value
    WHERE m.object IN (SELECT value FROM json_each(?1)) AND m.object<>m.entity
    AND m.learned_at<=?4 AND (m.retired_at IS NULL OR m.retired_at>?4) AND ${visibleTo(audience)}`,
    ...bindings
  )) {
    addTo(apart, subject, object);
    addTo(apart, object, subject);
  }
};

/** A relation between distinct anchors is a negative assertion. Keep it
 * even when a third mention would indirectly join its two sides. */
export const resolveIdentity = (
  sql: SqlStorage,
  audience: Audience,
  at: number,
  seeds: readonly number[],
  preferred?: number,
  relations = false
) => {
  const {
    replacements,
    bindings,
    evidence: all,
  } = evidenceOf(sql, audience, at, seeds, relations);
  const evidence = all.filter((item) => item.retired === 0);
  const parent = new Map<number, number>();
  const ids = new Map<number, string>();
  const apart = new Map<number, Set<number>>();
  const identifiers = new Map<string, Set<number>>();
  const names = new Map<string, Set<number>>();
  const root = (row: number) => {
    let first = row;
    while (parent.has(first)) {
      first = parent.get(first) ?? first;
    }
    if (first !== row) {
      parent.set(row, first);
    }
    return first;
  };
  const join = (one: number, other: number) => {
    const a = root(one);
    const b = root(other);
    if (a === b) {
      return;
    }
    const [first, second] = a < b ? [a, b] : [b, a];
    const conflicts = apart.get(second) ?? [];
    for (const row of conflicts) {
      if (root(row) === first) {
        return;
      }
    }
    parent.set(second, first);
    for (const row of conflicts) {
      addTo(apart, first, row);
    }
  };
  for (const { row, id, kind, type, folded } of evidence) {
    ids.set(row, id);
    addTo(
      type === "name" ? names : identifiers,
      JSON.stringify([kind, type, folded]),
      row
    );
  }
  if (ids.size > 1 || replacements.length > 0) {
    distinctEnds(
      sql,
      audience,
      bindings([...ids.keys(), ...replacements.flat()]),
      apart
    );
  }
  for (const [a, b] of replacements) {
    join(a, b);
  }
  const identified = new Set<number>();
  for (const rows of identifiers.values()) {
    const [first] = rows;
    if (first === undefined) {
      continue;
    }
    for (const row of rows) {
      join(first, row);
      identified.add(row);
    }
  }
  for (const [a, b] of replacements) {
    if (identified.has(a) || identified.has(b)) {
      identified.add(a);
      identified.add(b);
    }
  }
  const byIdentifier = new Map([...identified].map((row) => [row, root(row)]));
  attachNames(names, identified, root, join);
  const retired = historyOf(all, ids, identifiers, names, root);
  // An explicit fact with no indexable name is still live. Never
  // displace it through another assertion the writer withdrew.
  if (retired.size > 0) {
    for (const { row } of sql.exec<{ row: number }>(
      `WITH ${readableSql}
      SELECT asked.value AS row FROM json_each(?1) asked
      WHERE EXISTS (SELECT 1 FROM memories m WHERE (m.entity=asked.value OR m.object=asked.value)
        AND m.learned_at<=?4 AND (m.retired_at IS NULL OR m.retired_at>?4) AND ${visibleTo(audience)})`,
      ...bindings([...retired.keys()])
    )) {
      retired.delete(row);
    }
  }
  // An otherwise anonymous name group keeps the address of the
  // relation that distinguishes it from the other side.
  const related = new Map<number, number>();
  const known = new Set([...identified].map(root));
  for (const { row, object } of evidence) {
    const group = root(row);
    if (object !== null && !known.has(group) && !related.has(group)) {
      related.set(group, row);
    }
  }
  const representative = (row: number) =>
    retired.get(row) ?? related.get(root(row)) ?? root(row);
  const canonical = (row: number) =>
    preferred !== undefined && representative(row) === representative(preferred)
      ? preferred
      : representative(row);
  const mapping = [
    ...new Set([
      ...seeds,
      ...replacements.flat(),
      ...all.map((item) => item.row),
    ]),
  ].map((row) => [row, canonical(row)] as const);
  return {
    receipt: (row: number) => ids.get(byIdentifier.get(row) ?? canonical(row)),
    canonical,
    id: (row: number) => ids.get(canonical(row)),
    membersOf: (rows: readonly number[]) => {
      const groups = new Set(rows.map(canonical));
      return mapping.flatMap(([from, to]) => (groups.has(to) ? [from] : []));
    },
    /** Project both relation ends before SQLite judges lineage, rivals,
     * confirmations, ranking and pagination. Never write the projection. */
    query: <T extends Record<string, SqlStorageValue>>(
      statement: string,
      ...parameters: SqlStorageValue[]
    ) => {
      if (!mapping.some(([row, to]) => row !== to)) {
        return sql.exec<T>(statement, ...parameters);
      }
      return sql.exec<T>(
        `WITH identity_map AS MATERIALIZED (
 SELECT value ->> 0 AS anchor,value ->> 1 AS card FROM json_each(?${parameters.length + 1})
 ), memories AS MATERIALIZED (
 SELECT coalesce(a.card,m.entity) AS entity,coalesce(b.card,m.object) AS object,
 CASE WHEN b.card IS NULL THEN m.value_key WHEN m.attribute IS NULL THEN substr(m.value_key,1,65)||target.id ELSE target.id END AS value_key,m.*
 FROM (SELECT m.row FROM identity_map i CROSS JOIN main.memories m ON m.entity=i.anchor
 UNION SELECT m.row FROM identity_map i CROSS JOIN main.memories m ON m.object=i.anchor) reached
 CROSS JOIN main.memories m ON m.row=reached.row
 LEFT JOIN identity_map a ON a.anchor=m.entity LEFT JOIN identity_map b ON b.anchor=m.object
 LEFT JOIN entities target ON target.row=b.card
 ),entity_names AS MATERIALIZED (
 SELECT i.card AS entity,n.memory,n.type,n.folded,n.value FROM identity_map i
 CROSS JOIN main.entity_names n ON n.entity=i.anchor
 )
 SELECT * FROM (${statement})`,
        ...parameters,
        JSON.stringify(mapping)
      );
    },
  };
};

/** Resolve only the endpoints of the memories being pinned or checked. */
export const identityOfMemories = (
  sql: SqlStorage,
  reader: Reader,
  at: number,
  memories: readonly string[],
  preferred?: number
) => {
  const rows = sql
    .exec<{ entity: number; object: number | null }>(
      "SELECT entity,object FROM memories WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(memories)
    )
    .toArray();
  return resolveIdentity(
    sql,
    reader,
    at,
    rows.flatMap(({ entity, object }) =>
      object === null ? [entity] : [entity, object]
    ),
    preferred
  );
};
