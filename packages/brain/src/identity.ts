import type { Reader } from "./contract.ts";
import { unerasedSql, visibleSql } from "./memory-access.ts";
import { byBytes } from "./order.ts";
import { readableSql } from "./reader-sets.ts";

// A hidden mention must neither supply a match nor make a name ambiguous.
// Reads use the reader's actual visibility. An add's receipt can only use
// evidence available to its entire audience. Live erasure closes
// the views linked by visible evidence. Replay uses recorded closures.
// Only a single synchronous read shares these index probes. In
// particular, a second read (even for the same person) starts empty.
const probes = Symbol("identity probes");
type IdentityReader = Reader & {
  [probes]?: { scope: string; results: Map<string, Evidence[]>; rows: number };
};
export const forIdentityRead = (
  reader: Reader,
  withheld?: ReadonlySet<string>
): IdentityReader => ({
  ...reader,
  [probes]: {
    scope:
      withheld !== undefined && withheld.size > 0
        ? JSON.stringify({ groups: reader.groups, withheld: [...withheld] })
        : JSON.stringify(reader.groups),
    results: new Map(),
    rows: 0,
  },
});
// Every witness, rival and ranking query in this read must see the same
// upstream exclusions, including identity evidence used before any limit.
export const memoryScope = (reader: IdentityReader) =>
  reader[probes]?.scope ?? JSON.stringify(reader.groups);

type Audience =
  | IdentityReader
  | string
  | { required: string; commonGroup: string | undefined };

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

// A version may have gained readers since the add. It must still
// include every principal named by that add.
const coversSql = (set: string) => `NOT EXISTS (
 SELECT 1 FROM json_each(?5) required WHERE NOT EXISTS (
 SELECT 1 FROM reader_set_members held WHERE held.reader_set=${set}
 AND held.kind=required.value ->> 0 AND held.principal=required.value ->> 1))`;

const coveredEvidence = (readers: string, covers: (set: string) => string) =>
  `${readers} AND ${unerasedSql("m")} AND (m.source IS NULL OR EXISTS(
 SELECT 1 FROM source_versions based
 JOIN current_versions pointer ON pointer.source=based.source
 JOIN source_versions current ON current.row=pointer.version_row
 WHERE based.source=m.source AND based.version=m.version AND ${covers("based.reader_set")} AND ${covers("current.reader_set")}
 AND based.row NOT IN (SELECT version_row FROM erasing_versions)))`;

const visibleTo = (audience: Audience): string => {
  if (typeof audience !== "string" && "groups" in audience) {
    return visibleSql("m");
  }
  // Withdrawing an earlier copy needs evidence available to every one
  // of its readers, including a directory shared by the whole company.
  const covers = (set: string) =>
    typeof audience === "string"
      ? coversSql(set)
      : `(${set}=(SELECT id FROM reader_sets WHERE key=?5)
       OR EXISTS (SELECT 1 FROM reader_set_members company
       WHERE company.reader_set=${set} AND company.kind='group' AND company.principal=?6)
       OR ${coversSql(set)})`;
  const readers =
    typeof audience === "string"
      ? "m.readers=?5"
      : `(m.readers=?5 OR ${covers("(SELECT id FROM reader_sets WHERE key=m.readers)")})`;
  return coveredEvidence(readers, covers);
};

// Never return a partial cluster. In particular a partial walk could
// turn an ambiguous name into a unique match or miss a person's data.
export const maxIdentityRows = 8192;
// Each end of a writer's relation may need a full repeat check.
export const maxWriterWalk = 2 * maxIdentityRows;
// Allow an initial seek and gaps between actual edges. Count misses
// too, so interleaved unrelated targets cannot cause quadratic work.
const maxRelationProbes = 4 * maxIdentityRows;

export class IdentityLimitError extends Error {
  override name = "IdentityLimitError";
  readonly limit: number;

  constructor(limit: number) {
    super(
      limit === maxRelationProbes
        ? "Too many relation checks to resolve identities safely. Narrow the request."
        : "Too many connected mentions to resolve safely. Narrow the request."
    );
    this.limit = limit;
  }
}
export const checkIdentitySize = (size: number, limit = maxIdentityRows) => {
  if (size > limit) {
    throw new IdentityLimitError(limit);
  }
};

// Split only an oversized batch. Each half still resolves every connected
// anchor, so a single cluster that is too large is never partially read.
export const identityBatches = <K, T>(
  rows: readonly K[],
  read: (batch: readonly K[]) => T[],
  onSplit?: () => number | undefined
): T[] => {
  try {
    return read(rows);
  } catch (error) {
    // Splitting cannot recover a cumulative erasure budget.
    if (
      !(error instanceof IdentityLimitError) ||
      (error.limit !== maxIdentityRows && error.limit !== maxRelationProbes) ||
      rows.length < 2
    ) {
      throw error;
    }
    const prefix = onSplit?.();
    const middle =
      prefix !== undefined && rows.length > prefix
        ? prefix
        : Math.floor(rows.length / 2);
    return [
      ...identityBatches(rows.slice(0, middle), read, onSplit),
      ...identityBatches(rows.slice(middle), read, onSplit),
    ];
  }
};

type Relations =
  | boolean
  | {
      whole?: readonly number[];
      attribute?: string;
      oneValue?: boolean;
    };

type IdentityKey = Pick<Evidence, "kind" | "type" | "folded">;

const evidenceBindings = (audience: Audience, at: number) => {
  const reader =
    typeof audience !== "string" && "groups" in audience ? audience : null;
  const required: SqlStorageValue[] = [];
  if (typeof audience === "string") {
    required.push(audience);
  } else if ("required" in audience) {
    required.push(audience.required, audience.commonGroup ?? null);
  }
  const bindings = (values: unknown[]) => [
    JSON.stringify(values),
    reader?.person ?? null,
    reader ? memoryScope(reader) : "[]",
    at,
    ...required,
  ];
  return { reader, bindings };
};

const singleWord = (key: IdentityKey) =>
  key.type === "name" && !key.folded.includes(" ");

const orderedEvidence = (evidence: Evidence[], standing: boolean) => ({
  // A one-word label can corroborate an otherwise matching identifier
  // for a correction. It cannot discover an anchor or join two cards.
  labels: standing ? evidence.filter(singleWord) : undefined,
  evidence: (standing
    ? evidence.filter((item) => !singleWord(item))
    : evidence
  ).toSorted(
    (a, b) =>
      a.memory - b.memory ||
      Number(a.row !== a.subject) - Number(b.row !== b.subject) ||
      a.row - b.row ||
      byBytes(a.type, b.type) ||
      byBytes(a.folded, b.folded)
  ),
});

// Seek outgoing targets on the subject index. Stored cardinality is
// authoritative even if the host later retires a definition.
const relationEnds = (
  sql: SqlStorage,
  audience: Audience,
  bindings: ReturnType<typeof evidenceBindings>["bindings"],
  anchors: number[],
  attribute: string | undefined,
  oneValue: boolean | undefined
) => {
  let index = "";
  if (attribute !== undefined) {
    index = "INDEXED BY memories_entity_idx";
  } else if (oneValue === true) {
    index = "INDEXED BY memories_entity_object_idx";
  }
  return sql.exec<{ other: number }>(
    `WITH ${readableSql}
      SELECT m.object AS other FROM json_each(?1) asked CROSS JOIN memories m ${index} ON m.entity=asked.value
      WHERE m.object IS NOT NULL AND m.learned_at<=?4 AND ${visibleTo(audience)}
      ${oneValue === true ? "AND m.one_value=1" : ""}
      ${attribute === undefined ? "" : "AND m.attribute=?"}
      ${
        index
          ? ""
          : `UNION ALL SELECT m.entity FROM json_each(?1) asked CROSS JOIN memories m ON m.object=asked.value
      WHERE m.learned_at<=?4 AND ${visibleTo(audience)}`
      }`,
    ...bindings(anchors),
    ...(attribute === undefined ? [] : [attribute])
  );
};

// Seek past repeated mentions on each anchor in either direction.
const anchorKeys = (rows = "?1") => `keys(entity,type,folded) AS (
    SELECT asked.value,t.value,(SELECT min(n.folded) FROM entity_names n
    WHERE n.entity=asked.value AND n.type=t.value)
    FROM json_each(${rows}) asked CROSS JOIN json_each('["email","name","ref"]') t
    UNION ALL
    SELECT k.entity,k.type,(SELECT min(n.folded) FROM entity_names n
    WHERE n.entity=k.entity AND n.type=k.type AND n.folded>k.folded)
    FROM keys k WHERE k.folded IS NOT NULL
  )`;

const reverseKeys = (filter = "") => `keys(entity,type,folded,kind,seed) AS (
    SELECT (SELECT min(n.entity) FROM entity_names n
      WHERE n.type=asked.value ->> 0 AND n.folded=asked.value ->> 1),
      asked.value ->> 0,asked.value ->> 1,asked.value ->> 2,asked.value ->> 3
    FROM json_each(?1) asked ${filter}
    UNION ALL
    SELECT (SELECT min(n.entity) FROM entity_names n
      WHERE n.type=k.type AND n.folded=k.folded AND n.entity>k.entity),
      k.type,k.folded,k.kind,k.seed FROM keys k WHERE k.entity IS NOT NULL
  )`;

/** Walk the two indexes of entity_names. Visit each anchor and each
 * typed, folded key once, never following an unreadable edge. */
const evidenceOf = (
  sql: SqlStorage,
  audience: Audience,
  at: number,
  seeds: readonly number[],
  relations: Relations,
  supplied: readonly IdentityKey[],
  standing = false
) => {
  const initial = new Set(seeds);
  const { whole, attribute, oneValue } =
    typeof relations === "boolean" ? {} : relations;
  const reached = new Set(whole ?? initial);
  const keys = new Set<string>();
  const next: (string | number)[][] = [];
  const follow = (item: IdentityKey, row: number) => {
    if (singleWord(item)) {
      return;
    }
    const { type, folded, kind } = item;
    const key = [type, folded, kind];
    const token = JSON.stringify(key);
    if (!keys.has(token)) {
      keys.add(token);
      next.push([...key, row]);
    }
  };
  // A correction may supply keys held outside the specified card.
  // Check all of them for ambiguity in the first reverse lookup.
  for (const key of supplied) {
    follow(key, seeds[0] ?? 0);
  }
  const evidence: Evidence[] = [];
  checkIdentitySize(initial.size);
  const { reader, bindings } = evidenceBindings(audience, at);
  // Seek past repeated mentions on the same anchor. A hub can be
  // named by thousands of relations but needs one live witness per key.
  const witness = (live: boolean) => `(SELECT n.memory FROM entity_names n
   CROSS JOIN memories m ON m.row=n.memory
   WHERE n.entity=k.entity AND n.type=k.type AND n.folded=k.folded
   AND m.learned_at<=?4 ${live ? "AND (m.retired_at IS NULL OR m.retired_at>?4)" : ""}
   AND ${visibleTo(audience)} ORDER BY n.memory ASC LIMIT 1)`;
  // Writer supersession compares live copies only. A retired company
  // mention can point to an anchor whose live team identity differs.
  const liveOnly = typeof audience !== "string" && "required" in audience;
  const anchorSql = `WITH RECURSIVE ${readableSql},
  ${anchorKeys()}
  SELECT e.row,e.id,e.kind,k.type,k.folded,m.row AS memory,m.entity AS subject,m.object,
    (m.retired_at IS NOT NULL AND m.retired_at<=?4) AS retired
  FROM keys k CROSS JOIN entities e ON e.row=k.entity
  CROSS JOIN memories m ON m.row=${liveOnly ? witness(true) : `coalesce(${witness(true)},${witness(false)})`}
  WHERE e.apart=0 AND k.folded IS NOT NULL ${standing ? "" : "AND (k.type<>'name' OR instr(k.folded,' ')>0)"}`;
  // Seek past all occurrences on each anchor before checking the next.
  // Other reads also use withdrawn witnesses to discover history.
  const reverseSql = `WITH RECURSIVE ${readableSql},
  ${reverseKeys()}
  SELECT e.row,e.id,e.kind,k.type,k.folded,m.row AS memory,m.entity AS subject,m.object,
    (m.retired_at IS NOT NULL AND m.retired_at<=?4) AS retired
  FROM keys k CROSS JOIN entities e ON e.row=k.entity AND e.kind=k.kind
  CROSS JOIN memories m ON m.row=${witness(liveOnly)}
  WHERE k.entity<>k.seed AND e.apart=0`;
  const read = (reverse: boolean, values: unknown[]) => {
    const cache = reader?.[probes];
    const key =
      cache === undefined
        ? ""
        : JSON.stringify([at, standing, reverse, values]);
    const known = cache?.results.get(key);
    if (known !== undefined) {
      return known;
    }
    const rows = [];
    for (const row of sql.exec<Evidence>(
      reverse ? reverseSql : anchorSql,
      ...bindings(values)
    )) {
      rows.push(row);
      checkIdentitySize(rows.length);
    }
    // Bound the whole read to one extra walk. A single large card can
    // reuse its probes for naming, paging and checking the returned pins.
    if (
      cache &&
      cache.results.size < 64 &&
      cache.rows + rows.length <= maxIdentityRows &&
      key.length < 32_768
    ) {
      cache.results.set(key, rows);
      cache.rows += rows.length;
    }
    return rows;
  };
  let frontier = [...reached];
  const include = (row: number) => {
    if (!reached.has(row)) {
      reached.add(row);
      checkIdentitySize(reached.size);
      frontier.push(row);
    }
  };
  let expand = Boolean(relations);
  while (frontier.length || expand) {
    // The card may have reached a relation through an alias. Resolve its
    // other end too, without turning a card read into a graph traversal.
    if (!frontier.length) {
      expand = false;
      const ends = relationEnds(
        sql,
        audience,
        bindings,
        [...reached],
        attribute,
        oneValue
      );
      for (const { other } of ends) {
        include(other);
      }
      // A mixed step reads hubs only as endpoints. Their other
      // relations are outside this walk, even alongside a whole card.
      for (const row of initial) {
        include(row);
      }
      if (!frontier.length) {
        break;
      }
    }
    for (const item of read(false, frontier)) {
      evidence.push(item);
      checkIdentitySize(evidence.length);
      if (item.retired === 1 && !initial.has(item.row)) {
        continue;
      }
      follow(item, item.row);
    }
    frontier = [];
    if (!next.length) {
      continue;
    }
    for (const item of read(true, next)) {
      include(item.row);
    }
    next.length = 0;
  }
  return {
    bindings,
    ...orderedEvidence(evidence, standing),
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
  join: (a: number, b: number) => boolean,
  apart: Map<number, Set<number>>
) => {
  // Decide all name-only attachments against the same identifier sets.
  // Two names pointing to different holders must never merge the holders.
  // A relation proves there are namesakes, even if only one of them
  // has an identifier. Neither pass can use that name to choose a side.
  const ambiguous = (rows: Set<number>) => {
    const roots = new Set([...rows].map(root));
    return [...roots].some((group) =>
      [...(apart.get(group) ?? [])].some((other) => roots.has(root(other)))
    );
  };
  const usable = new Map([...names].filter(([, rows]) => !ambiguous(rows)));
  const holders = holdersOf(usable, identified, root);
  const joined = new Set<number>();
  for (const [row, targets] of holders) {
    const [only] = targets;
    if (targets.size === 1 && only !== undefined && join(row, only)) {
      joined.add(row);
    }
  }
  const pending = new Map<number, Set<number>>();
  for (const rows of usable.values()) {
    if (ambiguous(rows)) {
      continue;
    }
    const loose = [...rows].filter(
      (row) => !identified.has(row) && !holders.has(row)
    );
    const attached = new Set(
      [...rows].filter((row) => joined.has(row)).map(root)
    );
    for (const row of loose) {
      for (const target of attached) {
        addTo(pending, row, target);
        if ((pending.get(row)?.size ?? 0) > 1) {
          break;
        }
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

/** Identifiers take precedence over names. Only live evidence counts,
 * and all matching keys must agree on one card. */
const soleHolder = (
  items: readonly IdentityKey[],
  identifiers: Map<string, Set<number>>,
  names: Map<string, Set<number>>,
  root: (row: number) => number
): number | undefined => {
  const identified = items.some((item) => item.type !== "name");
  const index = identified ? identifiers : names;
  let target: number | undefined;
  for (const { kind, type, folded } of items) {
    if (identified && type === "name") {
      continue;
    }
    for (const row of index.get(JSON.stringify([kind, type, folded])) ?? []) {
      const holder = root(row);
      if (target !== undefined && target !== holder) {
        return undefined;
      }
      target = holder;
    }
  }
  return target;
};

// Give the keys integer affinity so SQLite builds a covering index for
// each join instead of scanning the mapping twice per projected report.
const identityMapSql = (index: number) => `identity_map AS MATERIALIZED (
 SELECT CAST(value ->> 0 AS INTEGER) AS anchor,CAST(value ->> 1 AS INTEGER) AS card FROM json_each(?${index})
 )`;

const checkHolders = (
  sql: SqlStorage,
  audience: Audience,
  bindings: ReturnType<typeof evidenceBindings>["bindings"],
  history: Map<number, number>,
  unchecked: (string | number)[][],
  cards?: () => [number, number][]
) => {
  // A retired bystander never expands the walk. Every live key on
  // the target has already been walked, so a live holder of a missing
  // key must be outside it. Check those keys without following them.
  if (unchecked.length) {
    const parameters = bindings(unchecked);
    const mapping = cards ? `, ${identityMapSql(parameters.length + 1)}` : "";
    if (cards) {
      parameters.push(JSON.stringify(cards()));
    }
    for (const { row } of sql.exec<{ row: number }>(
      `WITH ${readableSql}${mapping}
       SELECT k.value ->> 0 AS row FROM json_each(?1) k WHERE EXISTS (
         SELECT 1 FROM entity_names n
         CROSS JOIN entities e ON e.row=n.entity AND e.apart=0 AND e.kind=k.value ->> 1
         CROSS JOIN memories m ON m.row=n.memory
         WHERE n.type=k.value ->> 2 AND n.folded=k.value ->> 3
         AND m.learned_at<=?4 AND (m.retired_at IS NULL OR m.retired_at>?4)
         AND ${visibleTo(audience)}
         ${cards ? "AND NOT EXISTS (SELECT 1 FROM identity_map i WHERE i.anchor=n.entity AND i.card=k.value ->> 4)" : ""})`,
      ...parameters
    )) {
      history.delete(row);
    }
  }
};

const matchingLabel = (
  labels: Evidence[] | undefined,
  root: (row: number) => number
) => {
  const liveLabels = new Map<number, Set<string>>();
  const withdrawnLabels = new Map<number, Set<string>>();
  for (const { row, retired, folded } of labels ?? []) {
    if (retired) {
      addTo(withdrawnLabels, row, folded);
    } else {
      addTo(liveLabels, root(row), folded);
    }
  }
  return (row: number, target: number) => {
    const words = [...(withdrawnLabels.get(row) ?? [])];
    return words.some((word) => liveLabels.get(target)?.has(word) === true)
      ? words
      : [];
  };
};

/** A retired mention may still appear as history of a live card. It
 * never lends a name or an identifier, or joins two live cards. */
const historyOf = (
  sql: SqlStorage,
  audience: Audience,
  { bindings, evidence: all, labels }: ReturnType<typeof evidenceOf>,
  live: Map<number, string>,
  identifiers: Map<string, Set<number>>,
  names: Map<string, Set<number>>,
  root: (row: number) => number,
  erasing: boolean
) => {
  const standing = labels !== undefined;
  const matchingWords = matchingLabel(labels, root);
  const history = new Map<number, number>();
  const unchecked: (string | number)[][] = [];
  for (const [row, items] of Map.groupBy(
    all.filter((item) => item.retired === 1 && !live.has(item.row)),
    (item) => item.row
  )) {
    const target = soleHolder(items, identifiers, names, root);
    if (target === undefined || (!erasing && !standing && target >= row)) {
      continue;
    }
    // A mailbox can change hands. For a person require a live,
    // unambiguous full name as well, for both history and standing.
    // A short organization name can corroborate an identifier, but
    // must never overrule a different full name.
    const indexed = items.filter(({ type }) => type === "name");
    const hasHolder = indexed.some(({ kind, type, folded }) =>
      names.has(JSON.stringify([kind, type, folded]))
    );
    if (hasHolder && soleHolder(indexed, identifiers, names, root) !== target) {
      continue;
    }
    if (!hasHolder) {
      const kind = items[0]?.kind;
      if (kind === undefined || kind === "person") {
        continue;
      }
      if (standing) {
        const words = matchingWords(row, target);
        if (indexed.length || !words.length) {
          continue;
        }
        // Short labels never expand the walk. Check every supplied one
        // for a competing live holder, including outside this card.
        for (const word of words) {
          unchecked.push([row, kind, "name", word, target]);
        }
      }
    }
    history.set(row, target);
    for (const { kind, type, folded } of items) {
      const holders = type === "name" ? names : identifiers;
      if (!holders.has(JSON.stringify([kind, type, folded]))) {
        unchecked.push([row, kind, type, folded]);
      }
    }
  }
  checkHolders(
    sql,
    audience,
    bindings,
    history,
    unchecked,
    standing ? () => [...live.keys()].map((row) => [row, root(row)]) : undefined
  );
  return history;
};

const relationPairs = (
  sql: SqlStorage,
  subjects: readonly number[],
  objects: readonly number[],
  budget: { seeks: number }
) => {
  const count = (size: number) => {
    checkIdentitySize(budget.seeks + size, maxRelationProbes);
    budget.seeks += size;
  };
  // A single endpoint already takes only one direct seek per alias.
  const [from] = subjects;
  const [to] = objects;
  if (subjects.length === 1 && from !== undefined) {
    count(objects.length);
    return objects.map((object) => [from, object] as const);
  }
  if (objects.length === 1 && to !== undefined) {
    count(subjects.length);
    return subjects.map((subject) => [subject, to] as const);
  }
  // Intersect two ordered sets by seeking past gaps. An IN lookup per
  // subject would probe every pair of aliases, even on a sparse graph.
  const candidates = new Set(objects);
  const sorted = objects.toSorted((a, b) => a - b);
  const ceiling = (value: number) => {
    let low = 0;
    let high = sorted.length;
    while (low < high) {
      const middle = Math.floor((low + high) / 2);
      if ((sorted[middle] ?? 0) < value) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    return sorted[low];
  };
  const pairs: (readonly [number, number])[] = [];
  let pending = subjects.map((subject) => [subject, sorted[0]]);
  while (pending.length) {
    const next = [];
    count(pending.length);
    for (const { subject, object } of sql.exec<{
      subject: number;
      object: number | null;
    }>(
      `SELECT asked.value ->> 0 AS subject,
      (SELECT min(m.object) FROM memories m WHERE m.entity=asked.value ->> 0
      AND m.object>=asked.value ->> 1) AS object FROM json_each(?1) asked`,
      JSON.stringify(pending)
    )) {
      if (object === null) {
        continue;
      }
      if (candidates.has(object)) {
        pairs.push([subject, object]);
      }
      const after = ceiling(object + 1);
      if (after !== undefined) {
        next.push([subject, after]);
      }
    }
    pending = next;
  }
  return pairs;
};

// A relation can name both ends by id without giving either a name.
// It still rules out identifying them through a third mention.
const distinctEnds = (
  sql: SqlStorage,
  audience: Audience,
  anchors: number[],
  bindings: (values: unknown[]) => SqlStorageValue[],
  apart: Map<number, Set<number>>
) => {
  const pairs = relationPairs(sql, anchors, anchors, { seeks: 0 }).filter(
    ([a, b]) => a !== b
  );
  let edges = 0;
  if (pairs.length) {
    for (const { subject, object } of sql.exec<{
      subject: number;
      object: number;
    }>(
      `WITH ${readableSql}
        SELECT pair.value ->> 0 AS subject,pair.value ->> 1 AS object FROM json_each(?1) pair
        WHERE EXISTS (SELECT 1 FROM memories m WHERE m.entity=pair.value ->> 0 AND m.object=pair.value ->> 1
        AND m.learned_at<=?4 AND (m.retired_at IS NULL OR m.retired_at>?4) AND ${visibleTo(audience)})`,
      ...bindings(pairs)
    )) {
      edges += 1;
      checkIdentitySize(edges);
      addTo(apart, subject, object);
      addTo(apart, object, subject);
    }
  }
  return pairs;
};

const rootOf = (parent: Map<number, number>) => (row: number) => {
  let first = row;
  while (parent.has(first)) {
    first = parent.get(first) ?? first;
  }
  if (first !== row) {
    parent.set(row, first);
  }
  return first;
};

const hasGroup = (
  set: string
) => `EXISTS(SELECT 1 FROM reader_set_members member
    WHERE member.reader_set=${set} AND member.kind='group')`;

const liveGroupEvidence = `m.retired_at IS NULL AND m.learned_at<=?4
    AND ${coveredEvidence(hasGroup("(SELECT id FROM reader_sets WHERE key=m.readers)"), hasGroup)}`;

// A new key on a common anchor or a relation to a peer can distinguish
// even otherwise identical mentions.
const distinguishes = `(
  n.entity IN (SELECT anchor FROM known)
  OR EXISTS(SELECT 1 FROM memories m CROSS JOIN entities peer ON peer.row=m.object
    WHERE m.entity=n.entity AND m.object<>n.entity AND peer.kind=n.kind AND peer.apart=0 AND ${liveGroupEvidence})
  OR EXISTS(SELECT 1 FROM memories m CROSS JOIN entities peer ON peer.row=m.entity
    WHERE m.object=n.entity AND m.entity<>n.entity AND peer.kind=n.kind AND peer.apart=0 AND ${liveGroupEvidence})
)`;

// A reader may belong to any combination of teams. Extra keys can
// introduce namesakes, and an extra relation can distinguish two
// otherwise identical anchors. A still wider view might hide that
// disagreement again. Test the boundary of each common component for
// extra evidence, without walking a private card or enumerating views.
const repeatWitnesses = (
  evidence: Evidence[],
  card: (row: number) => number,
  identified: ReadonlySet<number>,
  constrained: ReadonlySet<number>
) => {
  const components = new Map<number, number>();
  const root = rootOf(components);
  // One bit per physical anchor in this walk (at most maxIdentityRows).
  // Intersecting these sets proves a single holder witnessed every key,
  // even when different team mentions have different common witnesses.
  const anchors = new Map<number, number>();
  const sizes = new Map<number, number>();
  const keys = new Map<
    string,
    IdentityKey & { row: number; holders: bigint }
  >();
  for (const { row, type, folded, kind } of evidence) {
    const index = anchors.get(row) ?? anchors.size;
    anchors.set(row, index);
    sizes.set(row, (sizes.get(row) ?? 0) + 1);
    // oxlint-disable-next-line no-bitwise -- one bit per anchor
    const bit = 1n << BigInt(index);
    const key = JSON.stringify([type, folded, kind]);
    const other = keys.get(key);
    if (other === undefined) {
      keys.set(key, { row, type, folded, kind, holders: bit });
    } else {
      // An identifier split by a relation cannot guarantee which card
      // a repeat joins, even if a single anchor has all the keys.
      if (type !== "name" && card(row) !== card(other.row)) {
        other.holders = 0n;
      } else if (other.holders !== 0n) {
        // oxlint-disable-next-line no-bitwise -- add this anchor to the holder set
        other.holders |= bit;
      }
      const a = root(row);
      const b = root(other.row);
      if (a !== b) {
        components.set(a, b);
      }
    }
  }
  const consistent = new Set(
    [...anchors.keys()].filter((row) => card(row) !== row).map(root)
  );
  // An identified witness already supplies a holder for each of its
  // names. A name-only witness can instead have been held back by a tie
  // in attachNames. Dropping one name can break that tie and change who
  // joins in the second pass. In a divided component require an exact
  // repeat, with all its keys visible together.
  const divided = new Set(
    [...anchors.keys()].filter((row) => card(row) !== card(root(row))).map(root)
  );
  // In a divided component, an earlier repeat can reorder joins against
  // a relation, even for an identified holder or a non-endpoint. In a
  // single-card component every constraint leads outside the component.
  const constrainedComponents = new Set(
    [...constrained].map(root).filter((component) => divided.has(component))
  );
  const strict = new Set<number>();
  let stable = 0n;
  const exact = new Map<number, bigint>();
  for (const [row, index] of anchors) {
    const component = root(row);
    if (constrainedComponents.has(component)) {
      continue;
    }
    // oxlint-disable-next-line no-bitwise -- one bit per anchor
    const bit = 1n << BigInt(index);
    if (identified.has(row) || !divided.has(component)) {
      // oxlint-disable-next-line no-bitwise -- any subset is safe here
      stable |= bit;
    } else {
      const size = sizes.get(row) ?? 0;
      if (size > 1) {
        strict.add(component);
      }
      // oxlint-disable-next-line no-bitwise -- only a complete repeat is safe
      exact.set(size, (exact.get(size) ?? 0n) | bit);
    }
  }
  const repeats = (values: unknown[], together: number | null) => {
    const complete =
      together === values.length || values.length === 1
        ? (exact.get(values.length) ?? 0n)
        : 0n;
    // oxlint-disable-next-line no-bitwise -- require one common witness
    let holders = stable | complete;
    for (const value of values) {
      // oxlint-disable-next-line no-bitwise -- intersect common holder sets
      holders &= keys.get(JSON.stringify(value))?.holders ?? 0n;
    }
    return holders !== 0n;
  };
  return { anchors, keys, root, consistent, strict, repeats };
};

const repeatCoverage = (together: string | null) => {
  if (together === null) {
    return { mentions: 0, width: null };
  }
  const counts: unknown = JSON.parse(together);
  if (
    !Array.isArray(counts) ||
    typeof counts[0] !== "number" ||
    typeof counts[1] !== "number"
  ) {
    throw new TypeError("Missing identity coverage");
  }
  return { mentions: counts[0], width: counts[1] };
};

const uncertainMatches = (
  sql: SqlStorage,
  audience: Audience,
  bindings: ReturnType<typeof evidenceBindings>["bindings"],
  evidence: Evidence[],
  pairs: (readonly [number, number])[],
  card: (row: number) => number,
  identified: ReadonlySet<number>,
  constrained: ReadonlySet<number>
) => {
  const { anchors, keys, root, consistent, strict, repeats } = repeatWitnesses(
    evidence,
    card,
    identified,
    constrained
  );
  const active = (row: number) => consistent.has(root(row));
  // A nonempty group audience on the memory and both versions can
  // be read by some combination of teams. A hidden or owner-only
  // source cannot veto a shared copy. Return only common anchor ids
  // and common keys. An unknown key supplies only a veto.
  const extra = `(m.source IS NOT NULL OR m.readers<>?5)
    AND ${liveGroupEvidence} AND NOT (${visibleTo(audience)})`;
  const newKey = `json_array(n.entity,n.type,n.folded) NOT IN (SELECT json_array(anchor,type,folded) FROM known)`;
  // Remove vetoed components before walking other teams' repeats.
  const known = `known AS MATERIALIZED(SELECT CAST(value ->> 0 AS INTEGER) AS anchor,value ->> 1 AS type,value ->> 2 AS folded,
      value ->> 3 AS kind FROM json_each(?7))`;
  const held = JSON.stringify(
    evidence.map(({ row, type, folded, kind }) => [row, type, folded, kind])
  );
  const boundary = [
    ...[...anchors.keys()].filter(active).map((row) => [row]),
    ...pairs.filter(([a, b]) => active(a) && root(a) === root(b)),
  ];
  for (const { row } of sql.exec<{ row: number }>(
    `WITH ${known}
    SELECT k.value ->> 0 AS row FROM json_each(?1) k WHERE CASE json_array_length(k.value)
       WHEN 1 THEN EXISTS(SELECT 1 FROM entity_names n CROSS JOIN memories m ON m.row=n.memory
         WHERE n.entity=k.value ->> 0 AND (n.type<>'name' OR instr(n.folded,' ')>0) AND ${extra} AND ${newKey})
       WHEN 2 THEN EXISTS(SELECT 1 FROM memories m WHERE m.entity=k.value ->> 0 AND m.object=k.value ->> 1 AND ${extra})
       ELSE 0
      END`,
    ...bindings(boundary),
    held
  )) {
    consistent.delete(root(row));
    if (!consistent.size) {
      return { active, checked: 0 };
    }
  }
  // Both ends of a relation may each need a full proof. Keep those
  // walks together without letting one borrow the other's allowance.

  const counts = new Map<number, number>();
  let checked = 0;
  // For a divided component, group live mentions by everything that
  // controls visibility. A reader can see only some groups, so each
  // must repeat all the keys. Count the extra mentions in this proof.
  // Stream distinct extra anchors. Bound the total number of live keys
  // checked, including harmless repeats. Split independent components as
  // usual. A single unfinished proof cannot end an earlier copy.
  for (const { component, matches, veto, together } of sql.exec<{
    component: number;
    matches: string;
    veto: number;
    together: string | null;
  }>(
    `WITH RECURSIVE ${known}, ${reverseKeys()}
    SELECT n.seed AS component,(
      WITH RECURSIVE ${anchorKeys("json_array(n.entity)")}
      SELECT json_group_array(CASE WHEN json_array(l.type,l.folded,n.kind) IN (SELECT json_array(type,folded,kind) FROM known)
        THEN json_array(l.type,l.folded,n.kind) END)
      FROM (SELECT k.type,k.folded FROM keys k
        WHERE k.folded IS NOT NULL AND (k.type<>'name' OR instr(k.folded,' ')>0)
          AND EXISTS(SELECT 1 FROM entity_names x CROSS JOIN memories m ON m.row=x.memory
            WHERE x.entity=k.entity AND x.type=k.type AND x.folded=k.folded AND ${liveGroupEvidence})
        LIMIT ${maxIdentityRows + 1}) l
    ) AS matches,${distinguishes} AS veto,CASE WHEN n.seed IN (SELECT value FROM json_each(?8)) THEN (
      SELECT json_array(sum(mentions),min(width)) FROM (
        SELECT count(*) AS mentions,count(DISTINCT key) AS width FROM (
          SELECT json_array(x.type,x.folded) AS key,m.readers,m.source,m.version
          FROM entity_names x CROSS JOIN memories m ON m.row=x.memory
          WHERE x.entity=n.entity AND (x.type<>'name' OR instr(x.folded,' ')>0) AND ${liveGroupEvidence}
          LIMIT ${maxIdentityRows + 1}
        ) GROUP BY readers,source,version
      )
    ) END AS together FROM (
      SELECT DISTINCT c.entity,c.kind,c.seed FROM keys c CROSS JOIN entities e ON e.row=c.entity
      WHERE e.apart=0 AND e.kind=c.kind
        AND json_array(c.entity,c.type,c.folded) NOT IN (SELECT json_array(anchor,type,folded) FROM known)
        AND EXISTS(SELECT 1 FROM entity_names x CROSS JOIN memories m ON m.row=x.memory
          WHERE x.entity=c.entity AND x.type=c.type AND x.folded=c.folded AND ${extra})
    ) n`,
    ...bindings(
      [...keys.values()]
        .filter(({ row }) => active(row))
        .map(({ row, type, folded, kind }) => [type, folded, kind, root(row)])
    ),
    held,
    JSON.stringify([...strict])
  )) {
    // Finish the last anchor, including the key that proves overflow.
    // Split only if there is another anchor left to decide.
    if (checked > maxWriterWalk) {
      throw new IdentityLimitError(maxIdentityRows);
    }
    const values: unknown = JSON.parse(matches);
    if (!Array.isArray(values) || !values.length) {
      throw new TypeError("Missing identity keys");
    }
    // A repeat may itself rule out a component. Still bound the SQL
    // stream if another component remains to be checked.
    const { mentions, width } = repeatCoverage(together);
    const work = Math.max(mentions, values.length);
    checked += work;
    if (!consistent.has(component)) {
      continue;
    }
    const count = (counts.get(component) ?? 0) + work;
    counts.set(component, count);
    if (veto || count > maxIdentityRows || !repeats(values, width)) {
      consistent.delete(component);
      if (!consistent.size) {
        break;
      }
    }
  }
  return { active, checked: Math.min(checked, maxWriterWalk) };
};

export interface IdentityPage {
  accepted: number;
  canStart: () => boolean;
  failure?: IdentityLimitError;
}

interface WriterProjection {
  hasPrefix?: boolean;
  // The reader can have more aliases than the copy's audience. Check
  // only the endpoints the visibility query selected, in cursor order.
  mapVisible?: (visible: ReadonlySet<number>) => Map<number, number>;
  // Shortened in place to the prefix whose pairs were checked.
  requested: number[];
  budget: { seeks: number };
}

// A bounded read must stay bounded even if either endpoint has aliases.
// Project only the requested rows and anything that can supersede them
// or contest a one-value fact. Named replacements already seek by row.
export type ProjectionScope =
  | "ids"
  | "rows"
  | {
      base: string;
      wholePairs: true;
      eligible?: string;
    }
  | {
      wholePairs: false;
      eligible?: string;
      superseded?: Set<number>;
      written?: WriterProjection;
    };

const allRows = `SELECT m.row FROM identity_map i CROSS JOIN main.memories m ON m.entity=i.anchor
 UNION SELECT m.row FROM identity_map i CROSS JOIN main.memories m ON m.object=i.anchor`;

const requestedRows = "SELECT value AS row FROM json_each(?1)";

interface RequestedPair {
  position: number;
  subjects: number[];
  objects: number[];
}

// A writer can resume after the last fully checked report. Walk
// distinct pairs in cursor order, keeping the same budget across all
// audiences and batches. A single pair must fit on a fresh page.
const writerPairs = (
  sql: SqlStorage,
  ordered: RequestedPair[],
  { requested, budget, hasPrefix = false }: WriterProjection
) => {
  const pairs: (readonly [number, number])[] = [];
  for (const { position, subjects, objects } of ordered) {
    const used = budget.seeks;
    try {
      for (const pair of relationPairs(sql, subjects, objects, budget)) {
        pairs.push(pair);
      }
    } catch (error) {
      if (
        !(error instanceof IdentityLimitError) ||
        error.limit !== maxRelationProbes ||
        (!hasPrefix && used === 0 && position === 0)
      ) {
        throw error;
      }
      requested.length = position;
      break;
    }
  }
  return [JSON.stringify(pairs)];
};

const requestedPairs = (
  sql: SqlStorage,
  first: SqlStorageValue,
  cards: Map<number, number>,
  members: Map<number, number[]>,
  written: WriterProjection | undefined
) => {
  const targets = new Map<number, Set<number>>();
  const ordered: RequestedPair[] = [];
  let possible = 0;
  for (const { position, entity, object } of sql.exec<{
    position: number;
    entity: number;
    object: number;
  }>(
    `SELECT ${written ? "r.key" : "DISTINCT 0"} AS position,m.entity,m.object FROM json_each(?1) r
    CROSS JOIN main.memories m ON m.row=r.value WHERE m.one_value=0 AND m.object IS NOT NULL
    ${written ? "ORDER BY r.key" : ""}`,
    first
  )) {
    const from = cards.get(entity);
    const to = cards.get(object);
    if (
      from === undefined ||
      to === undefined ||
      targets.get(from)?.has(to) === true
    ) {
      continue;
    }
    addTo(targets, from, to);
    if (written) {
      const subjects = members.get(from) ?? [];
      const objects = members.get(to) ?? [];
      possible += subjects.length * objects.length;
      ordered.push({ position, subjects, objects });
    }
  }
  return { targets, ordered, possible };
};

// Ask for each logical pair once. If either side is a single anchor
// the direct seeks are already linear. Otherwise intersect the two
// ordered indexes, just as when ruling out joins between distinct ends.
const reportPairs = (
  sql: SqlStorage,
  mapping: readonly (readonly [number, number])[],
  scope: ProjectionScope | undefined,
  first: SqlStorageValue
) => {
  if (
    scope === undefined ||
    scope === "ids" ||
    (scope !== "rows" && scope.wholePairs)
  ) {
    return [];
  }
  // Row selections always bind the requested row ids at ?1.
  const cards = new Map(mapping);
  const members = new Map<number, number[]>();
  for (const [anchor, card] of mapping) {
    const anchors = members.get(card) ?? [];
    anchors.push(anchor);
    members.set(card, anchors);
  }
  const written = scope === "rows" ? undefined : scope.written;
  const { targets, ordered, possible } = requestedPairs(
    sql,
    first,
    cards,
    members,
    written
  );
  // One seek can skip several aliases. Use the upper bound only to
  // decide if batching is safe, never to charge for unmade probes.
  if (written && written.budget.seeks + possible > maxRelationProbes) {
    return writerPairs(sql, ordered, written);
  }
  // Subjects can share a search only when their entire destination
  // sets agree. Pooling unrelated pairs can probe a hub against every
  // alias of somebody else's target, even on a two-result page.
  const groups = Map.groupBy([...targets], ([, to]) =>
    JSON.stringify([...to].toSorted((a, b) => a - b))
  );
  const pairs: (readonly [number, number])[] = [];
  const budget = written?.budget ?? { seeks: 0 };
  for (const group of groups.values()) {
    const subjects = group.flatMap(([from]) => members.get(from) ?? []);
    const objects = [...(group[0]?.[1] ?? [])].flatMap(
      (to) => members.get(to) ?? []
    );
    for (const pair of relationPairs(sql, subjects, objects, budget)) {
      pairs.push(pair);
    }
  }
  return [JSON.stringify(pairs)];
};

const projectionRows = (
  scope: ProjectionScope | undefined,
  pairIndex: number
) => {
  if (scope === undefined) {
    return allRows;
  }
  if (scope === "ids") {
    return "SELECT m.row FROM json_each(?1) asked CROSS JOIN main.memories m ON m.id=asked.value";
  }
  const base =
    scope === "rows" || !scope.wholePairs ? requestedRows : scope.base;
  // Whole subjects and reached pairs already cover every restatement
  // with the same two ends. A row selection must seek them explicitly.
  return `WITH requested AS MATERIALIZED (${base}),
  facts AS MATERIALIZED (
    SELECT DISTINCT a.card, m.attribute FROM requested r
    CROSS JOIN main.memories m ON m.row=r.row AND m.one_value=1
    JOIN identity_map a ON a.anchor=m.entity
  )
  SELECT row FROM requested
  UNION SELECT m.row FROM facts f JOIN identity_map i ON i.card=f.card
  CROSS JOIN main.memories m ON m.entity=i.anchor AND m.attribute=f.attribute
  ${
    scope === "rows" || !scope.wholePairs
      ? `UNION SELECT m.row FROM (
    SELECT DISTINCT a.card, s.attribute, s.lineage, s.value_key FROM requested r
    CROSS JOIN main.memories s ON s.row=r.row AND s.one_value=0 AND s.object IS NULL
    JOIN identity_map a ON a.anchor=s.entity
  ) s JOIN identity_map i ON i.card=s.card
  CROSS JOIN main.memories m ON m.entity=i.anchor AND m.attribute IS s.attribute
    AND m.lineage=s.lineage AND m.value_key=s.value_key
  UNION SELECT m.row FROM json_each(?${pairIndex}) pair
  CROSS JOIN main.memories m ON m.entity=pair.value ->> 0 AND m.object=pair.value ->> 1`
      : ""
  }`;
};

// A current-only recall need not judge every repeated report against
// every other. Keep the last eligible assertion per projected value.
// One-value facts retain all sides for disputes and confirmations.
const latestReports = (
  sql: SqlStorage,
  mapping: readonly (readonly [number, number])[],
  scope: Exclude<ProjectionScope, string>,
  eligible: string,
  parameters: SqlStorageValue[],
  pairs: string[]
) => {
  const cards = new Map(mapping);
  const seen = new Set<string>();
  const superseded = scope.wholePairs ? undefined : scope.superseded;
  const written = scope.wholePairs ? undefined : scope.written;
  const rows = [];
  for (const m of sql.exec<{
    cacheable: number;
    row: number;
    entity: number;
    object: number | null;
    attribute: string | null;
    lineage: string;
    one_value: number;
    value_key: string;
  }>(
    `WITH ${readableSql}, ${identityMapSql(5)}
    SELECT m.row,m.entity,m.object,m.attribute,m.lineage,m.one_value,m.value_key,
      ${written ? "m.readers=?3" : "1"} AS cacheable
    FROM (${projectionRows(scope, 6)}) requested CROSS JOIN main.memories m ON m.row=requested.row
    WHERE ${superseded ? "" : "m.one_value=1 OR "}(${eligible})
    ORDER BY m.lineage_order DESC,m.row DESC`,
    ...parameters.slice(0, 4),
    JSON.stringify(mapping),
    ...pairs
  )) {
    if (!m.one_value || superseded) {
      const value =
        m.object === null
          ? m.value_key
          : [
              cards.get(m.object) ?? m.object,
              m.attribute === null ? m.value_key.slice(0, 65) : null,
            ];
      const key = JSON.stringify([
        cards.get(m.entity) ?? m.entity,
        m.attribute,
        m.lineage,
        m.one_value ? null : value,
      ]);
      if (seen.has(key)) {
        // Writer pages bind the earlier audience at ?3. A wider
        // report needs its own judgement before it can be discarded.
        // This is a read-local shortcut. Beyond one walk's worth of
        // discarded ids, later batches simply judge those rows again.
        if (
          superseded &&
          superseded.size < maxIdentityRows &&
          m.cacheable === 1
        ) {
          superseded.add(m.row);
        }
        continue;
      }
      seen.add(key);
    }
    rows.push(m.row);
  }
  // A writer can still list a future report. It cannot yet supersede
  // an older one, but must be judged against the latest started report.
  if (written) {
    return [...new Set([...rows, ...written.requested])];
  }
  return rows;
};

/** Project both relation ends before SQLite judges lineage, rivals,
 * confirmations, ranking and pagination. Never write the projection. */
export const projection =
  (
    sql: SqlStorage,
    mapping: readonly (readonly [number, number])[],
    scope?: ProjectionScope
  ) =>
  <T extends Record<string, SqlStorageValue>>(
    statement: string,
    ...parameters: SqlStorageValue[]
  ) => {
    const written =
      typeof scope === "object" && !scope.wholePairs
        ? scope.written
        : undefined;
    // The identity walk may have shortened the page, even when no
    // aliases remain. Pair checks can shorten it further below.
    if (written?.mapVisible) {
      parameters[0] = JSON.stringify(written.requested);
    }
    if (!mapping.some(([row, to]) => row !== to)) {
      return sql.exec<T>(statement, ...parameters);
    }
    const pairs = reportPairs(sql, mapping, scope, parameters[0] ?? null);
    if (written) {
      parameters[0] = JSON.stringify(written.requested);
    }
    const latest =
      typeof scope === "object" && scope.eligible !== undefined
        ? latestReports(sql, mapping, scope, scope.eligible, parameters, pairs)
        : undefined;
    return sql.exec<T>(
      `WITH ${identityMapSql(parameters.length + 1)}, memories AS MATERIALIZED (
 SELECT coalesce(a.card,m.entity) AS entity,coalesce(b.card,m.object) AS object,
 CASE WHEN b.card IS NULL THEN m.value_key WHEN m.attribute IS NULL THEN substr(m.value_key,1,65)||target.id ELSE target.id END AS value_key,m.*
 FROM (${latest ? `SELECT value AS row FROM json_each(?${parameters.length + 2})` : projectionRows(scope, parameters.length + 2)}) reached
 CROSS JOIN main.memories m ON m.row=reached.row
 LEFT JOIN identity_map a ON a.anchor=m.entity LEFT JOIN identity_map b ON b.anchor=m.object
 LEFT JOIN entities target ON target.row=b.card
 )
 SELECT * FROM (${statement})`,
      ...parameters,
      JSON.stringify(mapping),
      ...(latest ? [JSON.stringify(latest)] : pairs)
    );
  };

/** A relation between distinct anchors is a negative assertion. Keep it
 * even when a third mention would indirectly join its two sides. */
const resolveEvidence = (
  sql: SqlStorage,
  audience: Audience,
  seeds: readonly number[],
  { bindings, evidence: all, labels }: ReturnType<typeof evidenceOf>,
  preferred?: number,
  copies?: readonly number[]
) => {
  const evidence = all.filter((item) => item.retired === 0);
  const parent = new Map<number, number>();
  const ids = new Map<number, string>();
  const apart = new Map<number, Set<number>>();
  const identifiers = new Map<string, Set<number>>();
  const names = new Map<string, Set<number>>();
  const root = rootOf(parent);
  const join = (one: number, other: number) => {
    const a = root(one);
    const b = root(other);
    if (a === b) {
      return true;
    }
    const [first, second] = a < b ? [a, b] : [b, a];
    const conflicts = apart.get(second) ?? [];
    for (const row of conflicts) {
      if (root(row) === first) {
        return false;
      }
    }
    parent.set(second, first);
    apart.delete(second);
    for (const row of conflicts) {
      addTo(apart, first, row);
    }
    return true;
  };
  for (const { row, id, kind, type, folded } of evidence) {
    ids.set(row, id);
    addTo(
      type === "name" ? names : identifiers,
      JSON.stringify([kind, type, folded]),
      row
    );
  }
  const pairs =
    ids.size > 1
      ? distinctEnds(sql, audience, [...ids.keys()], bindings, apart)
      : [];
  // Keep the original relation ends before joins move them to roots.
  const constrained = new Set(apart.keys());
  // Replacement records end facts. Only live evidence joins subjects.
  const identified = new Set<number>();
  const joinHolders = (rows: Iterable<number>) => {
    let first: number | undefined;
    for (const row of rows) {
      if (ids.has(row)) {
        first ??= row;
        join(first, row);
        identified.add(row);
      }
    }
  };
  for (const rows of identifiers.values()) {
    joinHolders(rows);
  }
  const erasing = copies !== undefined;
  // An erasure closes the entire physical anchor, across all views. A
  // hidden, retired or checked but not yet restored identifier prevents
  // a name-only join. Only verified anchors of this person that are
  // live in this view can count as one holder.
  if (erasing) {
    for (const { row } of sql.exec<{ row: number }>(
      `SELECT e.row FROM json_each(?1) asked CROSS JOIN entities e ON e.row=asked.value
       WHERE EXISTS (SELECT 1 FROM entity_names n CROSS JOIN memories m ON m.row=n.memory
         WHERE n.entity=e.row AND n.type IN ('email','ref') AND ${unerasedSql("m")})
          OR EXISTS (SELECT 1 FROM restore_cards c WHERE c.entity=e.id)`,
      JSON.stringify([...new Set(all.map((item) => item.row))])
    )) {
      identified.add(row);
    }
    joinHolders(copies);
  }
  const byIdentifier = new Map([...identified].map((row) => [row, root(row)]));
  attachNames(names, identified, root, join, apart);
  const retired = historyOf(
    sql,
    audience,
    { bindings, evidence: all, labels },
    ids,
    identifiers,
    names,
    root,
    erasing
  );
  if (erasing) {
    for (const row of identified) {
      retired.delete(row);
    }
  }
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
  // Distinct ends already prevented conflicting joins. A relation
  // supplies no reason to change a name group's stable address.
  const representative = (row: number) => retired.get(row) ?? root(row);
  const canonical = (row: number) =>
    preferred !== undefined && representative(row) === representative(preferred)
      ? preferred
      : representative(row);
  const mapping = [...new Set([...seeds, ...all.map((item) => item.row)])].map(
    (row) => [row, canonical(row)] as const
  );
  let evidenceRows = all.length;
  if (
    typeof audience !== "string" &&
    "required" in audience &&
    mapping.some(([row, to]) => row !== to)
  ) {
    const { active, checked } = uncertainMatches(
      sql,
      audience,
      bindings,
      evidence,
      pairs,
      root,
      identified,
      constrained
    );
    evidenceRows = Math.max(evidenceRows, checked);
    for (const [index, [row, to]] of mapping.entries()) {
      if (!active(to)) {
        mapping[index] = [row, row];
      }
    }
  }
  return {
    holder: (keys: readonly IdentityKey[]) =>
      soleHolder(keys, identifiers, names, root),
    receipt: (row: number) => ids.get(byIdentifier.get(row) ?? canonical(row)),
    canonical,
    id: (row: number) => ids.get(canonical(row)),
    membersOf: (rows: readonly number[]) => {
      const groups = new Set(rows.map(canonical));
      return mapping.flatMap(([from, to]) => (groups.has(to) ? [from] : []));
    },
    // Only live evidence visible in this very read can establish that
    // an old pin id and today's chosen id still name the same card.
    aliases: () =>
      new Map([...ids].map(([row, id]) => [id, ids.get(canonical(row))])),
    liveKeysOf: (members: ReadonlySet<number>) =>
      evidence.flatMap(({ row, type, folded, kind }) =>
        members.has(row) ? [JSON.stringify([type, folded, kind])] : []
      ),
    mapping,
    evidenceRows,
    // Name and witness reads need the anchor mapping alone. Keep the
    // physical indexes available instead of copying a hub's adjacency.
    queryAnchors: <T extends Record<string, SqlStorageValue>>(
      statement: string,
      ...parameters: SqlStorageValue[]
    ) =>
      sql.exec<T>(
        `WITH ${identityMapSql(parameters.length + 1)} SELECT * FROM (${statement})`,
        ...parameters,
        JSON.stringify(mapping)
      ),
    query: projection(sql, mapping),
  };
};

export const resolveIdentity = (
  sql: SqlStorage,
  audience: Audience,
  at: number,
  seeds: readonly number[],
  preferred?: number,
  relations: Relations = false
) =>
  resolveEvidence(
    sql,
    audience,
    seeds,
    evidenceOf(sql, audience, at, seeds, relations, []),
    preferred
  );

// Only the batch seeded with a retired anchor follows all its keys.
// A bystander match in another batch cannot decide its card.
export const identityMapping = (
  sql: SqlStorage,
  reader: Audience,
  at: number,
  seeds: readonly number[],
  preferred: number | undefined,
  relations: Relations,
  options?: {
    copies?: number[];
    onSplit?: () => number | undefined;
    onBatch: (identity: ReturnType<typeof resolveIdentity>) => void;
    // A writer page can stop between complete walks and resume at the
    // first report for which it has not checked both endpoints.
    page?: IdentityPage;
  }
) => {
  const mapping = new Map<number, number>();
  const seeded = new Set(seeds);
  const whole =
    typeof relations === "object" && relations.whole !== undefined
      ? new Set(relations.whole)
      : undefined;
  const walk = (batch: readonly number[]) => {
    if (options?.page && !options.page.canStart()) {
      return [];
    }
    const batchSet = batch === seeds ? seeded : new Set(batch);
    const expansion =
      whole === undefined
        ? relations
        : {
            ...(typeof relations === "object" ? relations : {}),
            whole: batch.filter((row) => whole.has(row)),
          };
    const identity = resolveEvidence(
      sql,
      reader,
      batch,
      evidenceOf(sql, reader, at, batch, expansion, []),
      preferred,
      options?.copies
    );
    options?.onBatch(identity);
    if (options?.page) {
      options.page.accepted += batch.length;
    }
    for (const [row, card] of identity.mapping) {
      // A later writer seed might be deferred. Keep the live alias
      // already proved by this complete walk so it can still end a
      // report on the current page. Its own batch always takes priority.
      if (
        batchSet.has(row) ||
        (options?.page && !mapping.has(row)) ||
        (!seeded.has(row) && (row !== card || !mapping.has(row)))
      ) {
        mapping.set(row, card);
      }
    }
    return [];
  };
  try {
    identityBatches(seeds, walk, options?.onSplit);
  } catch (error) {
    // All earlier batches completed. Only a paged writer can stop
    // before this seed, and only at a complete report boundary.
    if (!(error instanceof IdentityLimitError && options?.page)) {
      throw error;
    }
    options.page.failure = error;
  }
  return mapping;
};

// Split the index walks, never the statement that judges rivals, ranks and pages.
export const memoryProjection = (
  sql: SqlStorage,
  reader: Reader,
  at: number,
  seeds: readonly number[],
  preferred: number | undefined,
  relations: Relations,
  scope?: ProjectionScope
) => {
  const mapVisible =
    typeof scope === "object" && !scope.wholePairs
      ? scope.written?.mapVisible
      : undefined;
  const mapping = mapVisible
    ? mapVisible(new Set(seeds))
    : identityMapping(sql, reader, at, seeds, preferred, relations);
  return projection(sql, [...mapping], scope);
};

/** Would this evidence alone place a correction on the specified card? */
export const matchesIdentity = (
  sql: SqlStorage,
  audience: Audience,
  at: number,
  subject: number,
  keys: readonly IdentityKey[]
) => {
  const seeds = [subject];
  const found = evidenceOf(sql, audience, at, seeds, false, keys);
  const identity = resolveEvidence(sql, audience, seeds, found);
  return identity.holder(keys) === identity.canonical(subject);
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
  const seeds = rows.flatMap(({ entity, object }) =>
    object === null ? [entity] : [entity, object]
  );
  // Resolve the requested card too. A withdrawn preferred anchor
  // cannot use the more permissive history placement as a live link.
  if (preferred !== undefined) {
    seeds.push(preferred);
  }
  const identity = resolveEvidence(
    sql,
    reader,
    seeds,
    evidenceOf(sql, reader, at, seeds, false, [], preferred !== undefined),
    preferred
  );
  return { ...identity, query: projection(sql, identity.mapping, "ids") };
};
