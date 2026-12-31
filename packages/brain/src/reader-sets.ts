import { eq } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";
import { z } from "zod";

import type { Access, Reader } from "./contract.ts";
import { readerSetMembers, readerSets } from "./db/schema.ts";

/** One principal of a set of readers: a person or a group. */
interface Principal {
  kind: "person" | "group";
  principal: string;
}

/** The principals `access` names: none when nobody is known to read it. */
const principalsOf = (access: Access): Principal[] => {
  switch (access.kind) {
    case "owner": {
      return [{ kind: "person", principal: access.person }];
    }
    case "audience": {
      return [{ kind: "group", principal: access.group }];
    }
    case "readers": {
      return access.groups.map((group) => ({
        kind: "group",
        principal: group,
      }));
    }
    case "none": {
      return [];
    }
    default: {
      throw new Error("Unknown access");
    }
  }
};

/** Code unit order: the same in every locale, so a key never depends on one. */
const byCodeUnits = (a: string, b: string): number => {
  if (a === b) {
    return 0;
  }
  return a < b ? -1 : 1;
};

/**
 * A set's key: each principal as JSON, `[kind, id]`, sorted, in a JSON
 * array. The same principals in any order give the same key.
 */
const keyOf = (principals: readonly Principal[]): string =>
  `[${principals
    .map(({ kind, principal }) => JSON.stringify([kind, principal]))
    .toSorted(byCodeUnits)
    .join(",")}]`;

/** The key of the set of readers `access` names. */
export const readerSetKeyOf = (access: Access): string =>
  keyOf(principalsOf(access));

/** A key's principals as {@link keyOf} writes them, before they are checked to be one. */
const keyPrincipalsSchema = z.array(
  z.tuple([z.enum(["person", "group"]), z.string()])
);

/**
 * The access `principals` names, as `principalsOf` makes them: none, one
 * person, or groups alone (one group's audience, or readers of several).
 * Undefined for any other mix, which no access names.
 */
const accessOfPrincipals = (
  principals: readonly (readonly ["person" | "group", string])[]
): Access | undefined => {
  const [first, ...rest] = principals;
  if (first === undefined) {
    return { kind: "none" };
  }
  if (first[0] === "person") {
    return rest.length === 0 ? { kind: "owner", person: first[1] } : undefined;
  }
  if (rest.length === 0) {
    return { kind: "audience", group: first[1] };
  }
  const groups = principals.flatMap(([kind, principal]) =>
    kind === "group" ? [principal] : []
  );
  return groups.length === principals.length
    ? { kind: "readers", groups }
    : undefined;
};

/** The principals `key` was written from ({@link keyOf}): undefined for text that isn't a key. */
const principalsOfKey = (key: string) => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    parsed = undefined;
  }
  return keyPrincipalsSchema.safeParse(parsed).data;
};

/** The principals the set of readers keyed `key` holds, each as written there: none for text that isn't a key. */
const principalsHeld = (key: string): ReadonlySet<string> =>
  new Set(
    (principalsOfKey(key) ?? []).map((principal) => JSON.stringify(principal))
  );

/**
 * Whether `access` names a principal the set of readers keyed `before`
 * doesn't: a change of readers that adds one. A key that isn't one adds
 * every principal.
 */
export const addsReaders = (before: string, access: Access): boolean => {
  const held = principalsHeld(before);
  return principalsOf(access).some(
    ({ kind, principal }) => !held.has(JSON.stringify([kind, principal]))
  );
};

/**
 * The readers of `access` the set keyed `before` has too: the access a
 * change that may only take readers away gives (contract.ts
 * `changeReaders`, `narrowOnly`). None when they share none, or when
 * `before` isn't a key: a key it can't read gives nobody anything.
 */
export const narrowedAccess = (before: string, access: Access): Access => {
  const held = principalsHeld(before);
  const kept = principalsOf(access).flatMap(({ kind, principal }) =>
    held.has(JSON.stringify([kind, principal]))
      ? [[kind, principal] as const]
      : []
  );
  return accessOfPrincipals(kept) ?? { kind: "none" };
};

/**
 * The access a set of readers' key names: the inverse of
 * {@link readerSetKeyOf}, the one way the Brain reads a key back. Undefined
 * for anything `readerSetKeyOf` doesn't write, so a key it can't name is
 * never read as someone's.
 */
export const accessOfKey = (key: string): Access | undefined => {
  const principals = principalsOfKey(key);
  const access =
    principals === undefined ? undefined : accessOfPrincipals(principals);
  return access !== undefined && readerSetKeyOf(access) === key
    ? access
    : undefined;
};

/** Reader sets granted by any of the groups bound as JSON. */
export const groupSetsSql = (binding: number) => `
  SELECT reader_set_members.reader_set FROM json_each(coalesce(?${binding} -> 'groups', ?${binding})) AS asked
  CROSS JOIN reader_set_members
    ON reader_set_members.kind = 'group'
    AND reader_set_members.principal = asked.value
`;

/**
 * Withheld individual keys and groups, expanded inside SQLite before each
 * search limit. A trailing slash denotes the group. In binary order its
 * range ends at the next character after slash, "0". Use the source index
 * so hiding one group never requires scanning the other groups.
 */
export const withheldSourcesSql = (
  binding: number,
  path: "$" | "$.withheld" = "$"
) => `
  SELECT value FROM json_each(?${binding}, '${path}')
  UNION ALL
  SELECT current_versions.source AS value
  FROM json_each(?${binding}, '${path}') AS hidden
  CROSS JOIN current_versions
  WHERE substr(hidden.value, -1) = '/'
    AND current_versions.source > hidden.value
    AND current_versions.source < (substr(hidden.value, 1, length(hidden.value) - 1) || '0')`;

/**
 * The sets of readers a reader is in, as a common table `readable` for a
 * statement whose `?2` is the reader's person and `?3` their groups
 * (a JSON array, or the groups field of a memory search scope that
 * also carries withheld sources). Match principals with their kind, so a
 * person never matches a group of the same name. An empty set matches
 * no one. No person (`?2` null) matches no person's set: SQL's `=` is
 * never true of null. Each set once.
 *
 * One lookup of the members' index per principal, whatever SQLite's
 * statistics say: the groups come first (`CROSS JOIN` keeps SQLite to
 * that order), and a `UNION` rather than an `OR`, which SQLite's planner
 * may answer, once it has statistics, by reading every member.
 *
 * Apply upstream exclusions once to the version pointers used as memory
 * evidence. Repeating the exclusion inside each nested visibility test
 * exceeds workerd's SQLite expression depth limit.
 *
 * `+?2`, not `?2`: SQLite may plan a statement for the values bound to a
 * bare parameter that is a whole side of an `=` or `IS`, or a whole
 * `LIMIT`, and then plans it again when they are bound anew, as they are
 * for each run (test/plan-once.node.test.ts). For the largest built
 * on this one that takes tens of milliseconds, more than the read itself,
 * so those write their own parameters so too. The plus changes neither the
 * value nor how it compares: a parameter has no affinity or collation.
 */
export const readableSql = `withheld_sources AS MATERIALIZED (${withheldSourcesSql(3, "$.withheld")}),
standing_versions AS NOT MATERIALIZED (
  SELECT source, version_row FROM current_versions WHERE source NOT IN withheld_sources
),
readable AS (
  SELECT reader_set FROM reader_set_members
  WHERE kind = 'person' AND principal = +?2
  UNION
${groupSetsSql(3)}
)`;

/**
 * Most values one statement may bind in SQLite in Durable Objects:
 * Cloudflare's platform limit ("Maximum bound parameters per query: 100",
 * https://developers.cloudflare.com/durable-objects/platform/limits/).
 */
const boundParametersMax = 100;

/** Most members one insert writes: each binds its set, kind and principal. */
const membersPerInsert = Math.floor(boundParametersMax / 3);

/**
 * The set of readers `access` names, made the first time it is needed and
 * shared by every item with the same readers after that. Call it in the
 * transaction that writes the item, so a set and its members are whole
 * before anything points at it.
 */
export const readerSetOf = (
  db: DrizzleSqliteDODatabase,
  access: Access
): number => {
  const principals = principalsOf(access);
  const key = keyOf(principals);
  const known = db
    .select({ id: readerSets.id })
    .from(readerSets)
    .where(eq(readerSets.key, key))
    .get();
  if (known !== undefined) {
    return known.id;
  }
  const { id } = db
    .insert(readerSets)
    .values({ key })
    .returning({ id: readerSets.id })
    .get();
  // A few at a time: each row binds three values, and a statement may
  // bind no more than SQLite in Durable Objects allows
  // (`boundParametersMax`), so a long list goes in several statements of
  // the same transaction.
  for (let at = 0; at < principals.length; at += membersPerInsert) {
    db.insert(readerSetMembers)
      .values(
        principals
          .slice(at, at + membersPerInsert)
          .map((principal) => ({ readerSet: id, ...principal }))
      )
      .run();
  }
  return id;
};

/** A narrower scope can never add a group or a personal grant. */
export const companyOf = (
  reader: Reader,
  groups?: readonly string[]
): Reader | undefined => {
  if (groups === undefined) {
    return undefined;
  }
  const held = new Set(reader.groups);
  return { person: null, groups: groups.filter((group) => held.has(group)) };
};
