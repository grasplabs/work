import type { Access, Identifier, Reader, Speaker } from "./contract.ts";
import { erasedConfirmer } from "./contract.ts";
import { foldIdentifier } from "./entities.ts";
import { hashOf } from "./files.ts";
import {
  checkIdentitySize,
  maxIdentityRows,
  identityMapping,
} from "./identity.ts";
import { unerasedSql } from "./memory-access.ts";
import { accessOfKey } from "./reader-sets.ts";

// A person's erasure in the shared store (contract.ts
// `erasePersonShared`; erasure.ts runs it through the ledger): erasing a
// person removes what the Brain derived about them and what is in their
// own word, and keeps the company's sources, even where their text names
// them. That is how the plan's "removes their personal content
// everywhere" reads for the shared store (decided 16 November, GRA-1747).
// A person's own store is erased whole instead (erasure.ts).
//
// Which entity is theirs is decided on exact evidence alone: an
// identifier the host verified as theirs, which a memory gave the entity
// (entities.ts), never a name. An entity of kind `person` holding one is
// their card, whole, whatever else it holds (another address of theirs, a
// reference, or, on a card two people were wrongly joined on, the other
// one's address: their card comes back only from a new version of a
// source naming them without her address): every memory about
// it or relating to it is covered, so it goes with its names. Any other
// entity holding one (a team, a project or a customer whose contact
// address was theirs, a shared desk) loses only that identifier: nothing
// else of it goes, so no one can take a team's or a project's knowledge
// with them by giving it their address. Every memory in their own word
// (its speaker is them) is covered too, whatever it is about. Covered
// memories are hidden at once (memories.ts `unerasedSql`, by
// `person_erasure_memories`) and deleted by the tick. A confirmation of
// theirs stands, its confirmer replaced by `erasedConfirmer`. Every export
// started before it is stale, if it changed anything (it holds what
// changed).
//
// What it closed stays closed, for good (`person_erasure_subjects`, and
// the erasure's own record for the person): an admin releasing the
// address in core doesn't reopen it here. A write leaves a closed
// identifier out and writes the rest, answering as it would for an
// identifier it holds nowhere. What is drawn from a source (extraction, a
// write resting on a version, a restore of one) also leaves out an entity
// of kind `person` holding a closed identifier, with what is about it or
// relates to it, and what is in their word, so nothing drawn again from a
// source that stays makes their card again (by a name it may).
//
// The store and the ledger keep a person and an identifier as SHA-256
// hashes, never plain: the person by their id (as the erasure's subject),
// an identifier as `identifier:<type>:<folded>`. An entity is closed by
// its id (`entity:<id>`), the store's own UUID, no one's personal data.

const encoder = new TextEncoder();

const subjectOfText = async (text: string): Promise<string> =>
  await hashOf(encoder.encode(text));

/** The ledger's name for a person: the SHA-256 of their id. */
export const personSubjectOf = async (person: string): Promise<string> =>
  await subjectOfText(person);

/** The text a person's erasure hashes an identifier from. */
const identifierTextOf = (identifier: Identifier): string =>
  `identifier:${identifier.type}:${foldIdentifier(identifier)}`;

/** The SHA-256 a person's erasure closes an identifier by. */
export const identifierSubjectOf = async (
  identifier: Identifier
): Promise<string> => await subjectOfText(identifierTextOf(identifier));

/** What a person's erasure closes an entity by: its id. */
export const entityClosureOf = (id: string): string => `entity:${id}`;

/**
 * What a person's erasure closes a memory by: its id, a UUID never used
 * again. Snapshots and hosts can know the memory on different cards.
 */
export const memoryClosureOf = (id: string): string => `memory:${id}`;

/** The person whose word `speaker` is, if an internal person's. */
const personOf = (speaker: Speaker): string | undefined =>
  speaker.kind === "internal" ? speaker.person : undefined;

/**
 * What a write names, as a person's erasure closes it, made before its
 * transaction: each entity's identifiers' subjects, in its order, and the
 * subject of the person whose word each memory is (null for anyone else).
 */
export interface Naming {
  identifiers: string[][];
  speakers: (string | null)[];
}

/** What `entities` and `speakers` name (`Naming`). */
export const namingOf = async (
  entities: readonly { identifiers?: readonly Identifier[] | undefined }[],
  speakers: readonly Speaker[]
): Promise<Naming> => ({
  identifiers: await Promise.all(
    entities.map(
      async ({ identifiers = [] }) =>
        await Promise.all(
          identifiers.map(
            async (identifier) => await identifierSubjectOf(identifier)
          )
        )
    )
  ),
  speakers: await Promise.all(
    speakers.map(async (speaker) => {
      const person = personOf(speaker);
      return person === undefined ? null : await personSubjectOf(person);
    })
  ),
});

/** Of `subjects`, those a person's erasure closed: one seek each. */
export const closedOf = (
  sql: SqlStorage,
  subjects: readonly string[]
): Set<string> =>
  subjects.length === 0
    ? new Set()
    : new Set(
        sql
          .exec<{ subject: string }>(
            `SELECT subject FROM person_erasure_subjects
            WHERE subject IN (SELECT value FROM json_each(?1))`,
            JSON.stringify(subjects)
          )
          .toArray()
          .map(({ subject }) => subject)
      );

/** Whether a person's erasure took the person whose subject is `person`. */
export const isErasedPerson = (
  sql: SqlStorage,
  person: string | null | undefined
): boolean =>
  person !== null &&
  person !== undefined &&
  sql
    .exec(
      "SELECT 1 FROM erasures WHERE kind = 'person' AND subject = ? LIMIT 1",
      person
    )
    .toArray().length > 0;

/**
 * `entities` (`identifiers` theirs, in order) as a write keeps them: every
 * identifier a person's erasure closed stripped; and the keys of those of
 * kind `person` that held one: the erased person's card, by exact
 * evidence, which what is drawn from a source leaves out whole
 * (`leavingOutCards`).
 */
export const strippedOf = <
  Entity extends {
    kind: string;
    key: string;
    identifiers?: readonly Identifier[] | undefined;
  },
>(
  sql: SqlStorage,
  entities: readonly Entity[],
  identifiers: readonly string[][]
): { entities: Entity[]; erased: Set<string> } => {
  const closed = closedOf(sql, identifiers.flat());
  const erased = new Set<string>();
  const stripped = entities.map((entity, index) => {
    const given = entity.identifiers ?? [];
    const subjects = identifiers[index] ?? [];
    const kept = given.filter(
      (_identifier, at) => !closed.has(subjects[at] ?? "")
    );
    if (entity.kind === "person" && kept.length < given.length) {
      erased.add(entity.key);
    }
    return kept.length === given.length
      ? entity
      : { ...entity, identifiers: kept };
  });
  return { entities: stripped, erased };
};

/**
 * What is drawn from a source (`entities` and `memories`, `identifiers`
 * the entities' in order) as a person's erasure leaves it: every closed
 * identifier stripped (`strippedOf`); an entity of kind `person` that held
 * one is the erased person's card, left out with every memory about it or
 * relating to it; an entity no memory left names is left out too. So
 * nothing drawn again from a source that stays makes or feeds their card.
 */
export const leavingOutCards = <
  Entity extends {
    kind: string;
    key: string;
    identifiers?: readonly Identifier[] | undefined;
  },
  Memory extends { about: string; object?: string | undefined },
>(
  sql: SqlStorage,
  {
    entities,
    memories,
  }: { entities: readonly Entity[]; memories: readonly Memory[] },
  identifiers: readonly string[][]
): { entities: Entity[]; memories: Memory[] } => {
  const stripped = strippedOf(sql, entities, identifiers);
  const kept = memories.filter(
    ({ about, object }) =>
      !(
        stripped.erased.has(about) ||
        (object !== undefined && stripped.erased.has(object))
      )
  );
  const named = new Set(
    kept.flatMap(({ about, object }) =>
      object === undefined ? [about] : [about, object]
    )
  );
  return {
    entities: stripped.entities.filter(({ key }) => named.has(key)),
    memories: kept,
  };
};

/** An identifier as the store keeps it on a name (`entity_names`): its type and folded value. */
export type HeldIdentifier = readonly [type: string, folded: string];

/**
 * An entity holding one of a person's identifiers: their card (kind
 * `person`), taken whole, or anyone else's, which only loses theirs.
 */
export interface HeldEntity {
  row: number;
  id: string;
  alone: boolean;
}

/** The entities holding one of `identifiers` (above), in one statement. */
export const entitiesHolding = (
  sql: SqlStorage,
  identifiers: readonly HeldIdentifier[]
): HeldEntity[] =>
  identifiers.length === 0
    ? []
    : sql
        .exec<{ row: number; id: string; alone: number }>(
          `SELECT DISTINCT entities.row AS row, entities.id AS id,
            entities.kind = 'person' AS alone
          FROM json_each(?1) AS given
          CROSS JOIN entity_names
            ON entity_names.type = given.value ->> 0
            AND entity_names.folded = given.value ->> 1
          CROSS JOIN entities ON entities.row = entity_names.entity
          ORDER BY entities.row`,
          JSON.stringify(identifiers)
        )
        .toArray()
        .map(({ row, id, alone }) => ({ row, id, alone: alone === 1 }));

/** What a person's erasure applies to: as the host gave it, or as a replay found it. */
export interface PersonFound {
  /** The person's id as memories and confirmations hold it (none in a store that holds nothing of theirs). */
  people: string[];
  /** Their identifiers as names hold them. */
  identifiers: HeldIdentifier[];
  /** What the erasure closes besides their entities: its identifiers' subjects (and, from a ledger entry, the entities it closed). */
  subjects: string[];
}

// A memory requires its own audience and, for a source, both the based
// and current version's audiences. Add only a missing principal at each
// step. Two different people's private views can never be combined.
// Enumerate one view at a time so the work limit applies before a
// product of three large audiences could be allocated.
const includingAudience = function* includingAudience(
  reader: Reader,
  access: Access | undefined
): Generator<Reader> {
  if (!access || access.kind === "none") {
    return;
  }
  if (access.kind === "owner") {
    if (reader.person === null || reader.person === access.person) {
      yield { ...reader, person: access.person };
    }
    return;
  }
  const groups = access.kind === "audience" ? [access.group] : access.groups;
  if (groups.some((group) => reader.groups.includes(group))) {
    yield reader;
    return;
  }
  for (const group of groups) {
    yield { ...reader, groups: [...reader.groups, group].toSorted() };
  }
};

interface ErasureView {
  reader: Reader;
  followed: Set<string>;
  parent: ReadonlyMap<number, number>;
}

// A directory shared across groups can require the same evidence in
// many views. Count the work of every batch across those views.
const maxErasureResolvedRows = maxIdentityRows * 16;

// A name can be unique for A+B even when a namesake in C would veto it
// for A+B+C. Start with each audience of the exact anchors. Follow each
// newly visible key to its other audiences, keeping the principals that
// established the link. An alias can thus lead into a third group.
const erasureMembers = (
  sql: SqlStorage,
  cards: number[],
  identifiers: readonly HeldIdentifier[],
  subjects: readonly string[]
) => {
  // A live request hashes its identifiers in input order. A checked copy
  // and a written copy of the same address are one holder, even when the
  // restore never wrote that address. Ledger replay never infers links.
  const holders = Map.groupBy(
    sql.exec<{ row: number; address: number }>(
      `SELECT n.entity AS row, given.key AS address
    FROM json_each(?1) given CROSS JOIN entity_names n
      ON n.type=given.value ->> 0 AND n.folded=given.value ->> 1
    CROSS JOIN memories m ON m.row=n.memory WHERE ${unerasedSql("m")}
    UNION SELECT e.row, given.key FROM json_each(?2) given
    CROSS JOIN restore_cards c ON c.subject=given.value
    CROSS JOIN entities e ON e.id=c.entity`,
      JSON.stringify(identifiers),
      JSON.stringify(subjects)
    ),
    (item) => item.address
  );
  const copies = [...holders.values()]
    .filter((group) => group.length > 1)
    .map((group) => group.map(({ row }) => row));

  const views = new Map<string, ErasureView>();
  // Bound both the candidates considered (including duplicate views)
  // and the cumulative anchors or evidence processed across all views.
  let expansions = 0;
  let resolved = 0;
  const countResolved = (rows: number) => {
    resolved += rows;
    checkIdentitySize(resolved, maxErasureResolvedRows);
  };
  const extend = (
    reader: Reader,
    followed: Set<string>,
    parent: ReadonlyMap<number, number>,
    mentions: string,
    values: readonly (string | number)[]
  ) => {
    const visit = (
      view: Reader,
      required: (Access | undefined)[],
      index: number
    ) => {
      expansions += 1;
      checkIdentitySize(expansions);
      if (index < required.length) {
        for (const next of includingAudience(view, required[index])) {
          visit(next, required, index + 1);
        }
        return;
      }
      const token = JSON.stringify([view.person, view.groups]);
      if (!views.has(token)) {
        views.set(token, { reader: view, followed, parent });
      }
    };
    for (const { audience, based, current } of sql.exec<{
      audience: string;
      based: string | null;
      current: string | null;
    }>(
      `WITH mentions AS (${mentions})
       SELECT DISTINCT m.readers AS audience,b.key AS based,c.key AS current
       FROM mentions CROSS JOIN memories m ON m.row=mentions.memory
       LEFT JOIN source_versions v ON v.source=m.source AND v.version=m.version
       LEFT JOIN current_versions p ON p.source=m.source
       LEFT JOIN source_versions now ON now.row=p.version_row
       LEFT JOIN reader_sets b ON b.id=v.reader_set
       LEFT JOIN reader_sets c ON c.id=now.reader_set`,
      JSON.stringify(values)
    )) {
      const required = [...new Set([audience, based, current])].flatMap((key) =>
        key === null ? [] : [accessOfKey(key)]
      );
      visit(reader, required, 0);
    }
  };
  extend(
    { person: null, groups: [] },
    new Set(),
    new Map(),
    "SELECT n.memory FROM json_each(?1) a CROSS JOIN entity_names n ON n.entity=a.value",
    cards
  );
  const closed = new Set<number>();
  // Map iteration includes the new views added by extend. A limit failure
  // aborts the transaction, never recording a partial erasure as complete.
  for (const { reader, followed, parent } of views.values()) {
    // Exact identifiers can cover independent cards. Decide membership
    // across the whole view before following any batch's live keys.
    const liveKeys: ((members: ReadonlySet<number>) => string[])[] = [];
    const mapping = identityMapping(
      sql,
      reader,
      Number.MAX_SAFE_INTEGER,
      cards,
      undefined,
      false,
      {
        copies,
        onBatch: (identity) => {
          countResolved(
            Math.max(identity.mapping.length, identity.evidenceRows)
          );
          liveKeys.push(identity.liveKeysOf);
        },
      }
    );
    const targets = new Set(cards.map((row) => mapping.get(row)));
    const roots = new Map<number, number>();
    let changed = false;
    for (const [row, root] of mapping) {
      if (targets.has(root)) {
        closed.add(row);
        roots.set(row, root);
        changed ||= parent.get(row) !== root;
      }
    }
    // Joining two existing holders can make a name unique without
    // adding a member. Revisit its audiences when their roots change.
    const members = new Set(roots.keys());
    const keys = new Set(
      liveKeys
        .flatMap((keysOf) => keysOf(members))
        .filter((key) => changed || !followed.has(key))
    );
    if (keys.size) {
      extend(
        reader,
        changed ? keys : new Set([...followed, ...keys]),
        roots,
        `SELECT n.memory FROM json_each(?1) k CROSS JOIN entity_names n
         ON n.type=k.value ->> 0 AND n.folded=k.value ->> 1
         CROSS JOIN entities e ON e.row=n.entity AND e.kind='person' AND e.apart=0`,
        [...keys]
      );
    }
  }
  return closed;
};

/**
 * Applies a person's erasure `key` to what `found` names, in the caller's
 * transaction (above): what it closes recorded; on each entity of theirs
 * alone (holding one of their identifiers, or closed by its id), every
 * memory about it or relating to it hidden and the entity closed, and
 * each of those closed by its id too (`memoryClosureOf`); every memory
 * closed by its id hidden; on any
 * other entity, their identifiers' names deleted; the
 * memories in their word hidden; a confirmation made over a memory it
 * hides kept over the rest; their confirmations' confirmer replaced; and, when any of that changed something, every export started
 * before it made stale (exports.ts `namedSql`, by a row naming the
 * erasure's subject). Each statement seeks by an index: the names by
 * identifier, the memories by entity, by object and by the person whose
 * word they are, the confirmations by person. Answers how many rows it
 * changed; the same again changes none.
 */
export const applyPerson = (
  sql: SqlStorage,
  {
    key,
    subject,
    confirmed,
  }: { key: string; subject: string; confirmed: boolean },
  { people, identifiers, subjects }: PersonFound
): number => {
  let changed = 0;
  const holding = entitiesHolding(sql, identifiers);
  // And each card of kind `person` a restore's export gives with one of the
  // identifiers it closes (`restore_cards`): the store may hold its lines by
  // name alone yet, a restore not through. Taken by its id; their rows go.
  const closing = [
    ...subjects,
    ...sql
      .exec<{ entity: string }>(
        `SELECT DISTINCT entity FROM restore_cards
        WHERE subject IN (SELECT value FROM json_each(?1))`,
        JSON.stringify(subjects)
      )
      .toArray()
      .map(({ entity }) => entityClosureOf(entity)),
  ];

  // And each card the erasure closed by its id (a ledger entry's): in a
  // copy of the store from before her address reached it, it holds none.
  // An id is the store's own UUID, so it names that card and no other.
  const byId = sql
    .exec<{ row: number; id: string }>(
      `SELECT row, id FROM entities
      WHERE id IN (SELECT substr(value, 8) FROM json_each(?1)
        WHERE value LIKE 'entity:%')`,
      JSON.stringify(closing)
    )
    .toArray()
    .filter(({ row }) => !holding.some((entity) => entity.row === row))
    .map(({ row, id }) => ({ row, id, alone: true }));
  const entities = [...holding, ...byId];
  // Ledger replay carries the exact closures. Recomputing a cluster
  // against older evidence could erase somebody else on that snapshot.
  // A partial restore may have written a name and its aliases before
  // the identifying line. Its checked card is also a live starting point.
  const cards = entities.filter(({ alone }) => alone).map(({ row }) => row);
  if (!confirmed && cards.length > 0) {
    const closedRows = new Set(entities.map(({ row }) => row));
    for (const row of erasureMembers(sql, cards, identifiers, subjects)) {
      if (!closedRows.has(row)) {
        const { id } = sql
          .exec<{ id: string }>("SELECT id FROM entities WHERE row=?", row)
          .one();
        entities.push({ row, id, alone: true });
      }
    }
  }
  // What a restore recorded by their identifiers, and of every card taken
  // (its other identifiers too), goes: it explained nothing else.
  sql.exec(
    `DELETE FROM restore_cards
    WHERE subject IN (SELECT value FROM json_each(?1))
      OR entity IN (SELECT value FROM json_each(?2))`,
    JSON.stringify(subjects),
    JSON.stringify([
      ...closing.flatMap((closed) =>
        closed.startsWith("entity:") ? [closed.slice(7)] : []
      ),
      ...entities.flatMap(({ id, alone }) => (alone ? [id] : [])),
    ])
  );
  for (const closed of [
    ...closing,
    ...entities.flatMap(({ id, alone }) =>
      alone ? [entityClosureOf(id)] : []
    ),
  ]) {
    // Kept by the first erasure that closed it.
    sql.exec(
      `INSERT OR IGNORE INTO person_erasure_subjects (subject, erasure)
      VALUES (?1, ?2)`,
      closed,
      key
    );
  }
  // A later mention must never reuse a closed card or an address
  // whose evidence has just lost an identifier.
  sql.exec(
    "UPDATE entities SET address=NULL WHERE address IS NOT NULL AND row IN (SELECT value FROM json_each(?))",
    JSON.stringify(entities.map(({ row }) => row))
  );
  const given = JSON.stringify(identifiers);
  for (const { row, alone } of entities) {
    if (alone) {
      // A host may have pinned it under another reader's view.
      sql.exec(
        `INSERT OR IGNORE INTO person_erasure_subjects (subject, erasure)
        SELECT 'memory:' || m.id, ?2 FROM memories AS m WHERE m.entity = ?1
        UNION SELECT 'memory:' || m.id, ?2 FROM memories AS m WHERE m.object = ?1`,
        row,
        key
      );
    }
    changed += alone
      ? sql.exec(
          `INSERT OR IGNORE INTO person_erasure_memories (memory, erasure)
          SELECT row, ?2 FROM memories WHERE entity = ?1
          UNION SELECT row, ?2 FROM memories WHERE object = ?1`,
          row,
          key
        ).rowsWritten
      : sql.exec(
          `DELETE FROM entity_names
          WHERE entity = ?1 AND type <> 'name'
            AND EXISTS (
              SELECT 1 FROM json_each(?2) AS given
              WHERE given.value ->> 0 = entity_names.type
                AND given.value ->> 1 = entity_names.folded
            )`,
          row,
          given
        ).rowsWritten;
  }
  // Replay memory closures even in a snapshot with different evidence.
  changed += sql.exec(
    `INSERT OR IGNORE INTO person_erasure_memories (memory, erasure)
    SELECT m.row, ?2 FROM json_each(?1) AS closed
    CROSS JOIN memories AS m ON m.id = substr(closed.value, 8)
    WHERE closed.value LIKE 'memory:%'`,
    JSON.stringify(closing),
    key
  ).rowsWritten;
  const theirs = JSON.stringify(people);
  changed += sql.exec(
    `INSERT OR IGNORE INTO person_erasure_memories (memory, erasure)
    SELECT row, ?2 FROM memories
    WHERE speaker ->> 'kind' = 'internal'
      AND speaker ->> 'person' IN (SELECT value FROM json_each(?1))`,
    theirs,
    key
  ).rowsWritten;
  // A confirmation made over a memory it hides stands over the rest: the
  // memory it overruled goes, the confirmed one stays confirmed (the
  // tick's delete would take every confirmation made over what it
  // deletes).
  changed += sql.exec(
    `DELETE FROM memory_confirmed_over
    WHERE memory IN (
      SELECT memory FROM person_erasure_memories WHERE erasure = ?1
    )`,
    key
  ).rowsWritten;
  changed += sql.exec(
    `UPDATE memory_confirmations SET person = ?2
    WHERE person IN (SELECT value FROM json_each(?1))`,
    theirs,
    erasedConfirmer
  ).rowsWritten;
  if (changed > 0) {
    sql.exec(
      `INSERT OR IGNORE INTO export_sources (export, subject, version, written)
      SELECT id, ?1, 0, 1 FROM exports`,
      subject
    );
  }
  return changed;
};

/**
 * Makes the export `restoring` stale (exports.ts `staleSql`) when a
 * person's erasure closed one of `closures` (`entityClosureOf`,
 * `memoryClosureOf`: what its lines give, restore.ts `checkPart`), as any
 * export taken before that erasure is: its lines are passed over, yet its
 * files still hold them, so none is served. One seek of the closures each.
 */
export const staleIfClosed = (
  sql: SqlStorage,
  restoring: string,
  closures: readonly string[]
): void => {
  sql.exec(
    `INSERT OR IGNORE INTO export_sources (export, subject, version, written)
    SELECT DISTINCT ?1, erasures.subject, 0, 1
    FROM json_each(?2) AS asked
    JOIN person_erasure_subjects AS closed ON closed.subject = asked.value
    JOIN erasures ON erasures.key = closed.erasure`,
    restoring,
    JSON.stringify(closures)
  );
};

/**
 * Closes, for a restore of the export `restoring` (restore.ts `checkPart`),
 * each card its lines give: `entities` with the subjects of the
 * identifiers each line gives them (`identifiers`, in order). One of kind
 * `person` holding an identifier a person's erasure closed is theirs, by
 * the rule an add leaves it out by (`strippedOf`): closed by its id under
 * that erasure, so every line about it or relating to it is passed over
 * (restore.ts `passesOverMemory`), whichever comes first; and `restoring`
 * made stale, as it holds their card. The store holds nothing of it to
 * hide: a restore writes no line before every part is checked, and an
 * erasure meanwhile took any card the check had recorded
 * (`restore_cards`, `applyPerson`). In the caller's transaction.
 */
export const closeCards = (
  sql: SqlStorage,
  restoring: string,
  entities: readonly {
    id: string;
    kind: string;
    identifiers: readonly Identifier[];
  }[],
  identifiers: readonly string[][]
): void => {
  const { erased } = strippedOf(
    sql,
    entities.map((entity) => ({ ...entity, key: entity.id })),
    identifiers
  );
  for (const [index, { id }] of entities.entries()) {
    const [by] = erased.has(id)
      ? sql
          .exec<{ key: string; person: string }>(
            `SELECT closed.erasure AS key, erasures.subject AS person
            FROM person_erasure_subjects AS closed
            JOIN erasures ON erasures.key = closed.erasure
            WHERE closed.subject IN (SELECT value FROM json_each(?1))
            LIMIT 1`,
            JSON.stringify(identifiers[index] ?? [])
          )
          .toArray()
      : [];
    if (by !== undefined) {
      sql.exec(
        `INSERT OR IGNORE INTO person_erasure_subjects (subject, erasure)
        VALUES (?1, ?2)`,
        entityClosureOf(id),
        by.key
      );
      // The export holds her card: stale as any export taken before her
      // erasure (exports.ts `staleSql`), so no file of it is served, it
      // lists none, and it is retired once its restore is through. Set
      // here, as the store may not have known it when she was erased.
      sql.exec(
        `INSERT OR IGNORE INTO export_sources (export, subject, version, written)
        VALUES (?1, ?2, 0, 1)`,
        restoring,
        by.person
      );
    }
  }
};

/**
 * Most hashes one step of a replay makes for its person entries
 * (`foundForReplay`), where the clock can't bound it: it moves only on
 * I/O. A step holds every call while it runs, so its hashing is kept to
 * a small share of the step's 10 s (erasure.ts `replayStepMs`), as a page
 * of the ledger is. Measured in workerd: about 3 µs a candidate with its
 * rows read (111 ms for 40,000), so this many take about 0.15 s. A replay
 * past it goes on in the next step from the hashes made.
 */
export const replayHashesPerStep = 50_000;

/**
 * What a replay keeps for `foundForReplay` until it is through: each
 * text's SHA-256 made so far (`hashed`), and the candidates, read once
 * (`candidates`): a replay takes no call meanwhile, so they stay what they
 * were, and an entry it applies only hides or rewrites what they name.
 */
export interface ReplayMemo {
  hashed: Map<string, string>;
  candidates?: {
    people: string[];
    identifiers: { type: "email" | "ref"; folded: string }[];
  };
}

/**
 * What a replay of the ledger entry naming `subject` (a person) and
 * closing `subjects` applies to this copy of the store: their ids and
 * identifiers as it holds them, found by hashing the candidates (each
 * person a memory is in the word of or a confirmation names, each
 * identifier a name holds), as the entry keeps no plain value. Run while
 * the store takes nothing else (a replay), so nothing lands in between.
 * The candidates are read once in a replay and each hash made once
 * (`memo`); before each new hash `due` may stop the step
 * (`replayHashesPerStep`), and the next step goes on from what it made.
 */
export const foundForReplay = async (
  sql: SqlStorage,
  subject: string,
  subjects: readonly string[],
  memo: ReplayMemo,
  due: () => void
): Promise<PersonFound> => {
  const hashOfText = async (text: string): Promise<string> => {
    const known = memo.hashed.get(text);
    if (known !== undefined) {
      return known;
    }
    due();
    const made = await subjectOfText(text);
    memo.hashed.set(text, made);
    return made;
  };
  memo.candidates ??= {
    people: sql
      .exec<{ person: string }>(
        `SELECT DISTINCT speaker ->> 'person' AS person FROM memories
        WHERE speaker ->> 'kind' = 'internal'
        UNION SELECT DISTINCT person FROM memory_confirmations`
      )
      .toArray()
      .map(({ person }) => person),
    identifiers: sql
      .exec<{ type: "email" | "ref"; folded: string }>(
        "SELECT DISTINCT type, folded FROM entity_names WHERE type <> 'name'"
      )
      .toArray(),
  };
  const closed = new Set(subjects);
  const people: string[] = [];
  for (const person of memo.candidates.people) {
    // oxlint-disable-next-line no-await-in-loop -- one hash at a time
    if ((await hashOfText(person)) === subject) {
      people.push(person);
    }
  }
  const identifiers: HeldIdentifier[] = [];
  for (const { type, folded } of memo.candidates.identifiers) {
    const text = identifierTextOf({ type, value: folded });
    // oxlint-disable-next-line no-await-in-loop -- one hash at a time
    if (closed.has(await hashOfText(text))) {
      identifiers.push([type, folded]);
    }
  }
  return { people, identifiers, subjects: [...subjects] };
};
