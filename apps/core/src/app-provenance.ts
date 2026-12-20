import { connectionAccessMax } from "@grasp-os/shared/connect";
import type {
  ConnectionAudience,
  ConnectionOwner,
} from "@grasp-os/shared/connect";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, errorName, log } from "@grasp-os/shared/log";
import type { PermissionObjectType } from "@grasp-os/shared/permissions";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { union } from "drizzle-orm/sqlite-core";

import { memberReads, teamsOf } from "./auth/identity.ts";
import { storedTeamsOf, unreadableTeam } from "./brain/grant-teams.ts";
import {
  audienceOf,
  audiencesRead,
  sameAudience,
} from "./connection-audiences.ts";
import { connectionOwnersOf } from "./connection-owners.ts";
import {
  apps as appsTable,
  brainDefaultReads,
  brainOutsideReads,
  permissions,
  triggerResources,
  bindingApprovals,
  workflowCatalogContracts,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";
import { connectionOfSource } from "./source-connections.ts";

/** What the walk reads: core's database, members' teams and connect's owners. */
type ProvenanceEnv = Pick<Env, "DB" | "SIGN_IN" | "CONNECT">;

// Workflow threat model. The runner, a builder, an admin, and a decision's
// recipient can all be different people. A workflow can retain an App's
// answer or trigger input long after the grant is revoked. Neither a role
// nor permission to answer a decision entitles a viewer to those sources.
// Check current access on every projection, including old results, errors,
// state, files, trace branches and prompts. Never infer it from who started
// the run or from a successful share. A missing source fails closed.
//
// Provenance on sharing. An App keeps what it reads (in its storage, its
// workflows' state, what its pages show), so sharing it must not reach
// anyone who couldn't read that where it comes from.
//
// What an App may have read: every connection it was ever granted, and
// every team a grant to read
// the Brain ever named (only its members may read what it recalled of
// one: brain/code-recall.ts); and, through grants on
// independent workflows, what those workflows may have read, and what
// another App holding a grant on one sent it, whatever the depth
// (`reachedThroughCalls`, `workflow:<id>` in the graph), each grant an
// edge each way its data can flow (`edgesOf`): following a workflow's runs
// (`read`) brings their output in; starting it (`start`) sends input in
// and brings its result back; sending its runs an event (`send`) sends
// data in; and a workflow granted to call an App's function (`call`)
// sends what it holds into the App's data and gets the function's answer
// back; and a trigger granted to start a workflow (`trigger:<id>`) sends
// what started it into its runs (the workflow holds the trigger's data).
// A connector trigger's grant to hear a connection's events is a
// connection it was granted, as any other; an email address's or a
// webhook's trigger holds no connection: what it starts runs with was
// written by anyone outside, a source Grasp can't place (`outside`). So
// is an event binding a workflow was ever approved that lets outsiders
// send its runs events (`outsideIn`): one whose target names a webhook
// source (event-waits.ts), or whose contract takes a type from outside
// (replies to a run's mail: run-inboxes.ts). Such a source
// names no reader either: nobody's own store, and the address or URL is
// the builder's to hand out, so it limits neither whom an App is shared
// with nor the private-read mark (private-reads.ts); it counts as a
// source for the outside-text mark (agent-apps.ts) and for guests
// (`guestRefusalOf`). So does an App the graph reaches that was ever
// shared with a guest (`guestsIn`, a fact the share writes and nothing
// clears): someone outside the company wrote to its store through its
// pages, which it keeps once the share ends; but not for guests, whom it
// doesn't keep from one another. A schedule's trigger starts runs with its own fixed
// input, which brings nothing in. An App's store is its own and no grant
// reaches another's (data-stores.ts), so stores add no edge. Once granted
// counts for good, revoked or not: the App may still hold what it read. An
// App the graph reaches that has no row fails closed, as an unresolved
// source (`app:<id>`), and so does a graph past the caps below (`app:*`).
// Who may read each: a personal connection (such as a mailbox) only its
// owner; a shared connection its audience (connection-audiences.ts,
// GRA-2322), as it is now: nobody until an admin chooses, one team, or
// everyone, the group that alone may use it in chat too. One being erased
// or closed by a disconnect has none, so nobody.
// A missing or disconnected source closes the App to every reader,
// including owners and admins. Management remains available.
//
// An App's code is treated as free of provenance: every file is taken
// to hold no data, which nothing checks: builders must not put data into
// code. A blueprint copy (app-blueprints.ts) doesn't inherit its source's
// provenance: it has no sources until an admin grants its requests, and
// its code is the source's.
//
// The sources are read once, and each person is decided in memory
// (`unreadableBy`), so checking a whole team costs a few queries, not a
// few per person.
//
// A share must pass for every current recipient, including an owner or
// admin in a team. Check each read again because team membership, grants
// and connection audiences can change after sharing. Management alone
// never entitles someone to read retained data.

/** A source as the audit log and refusals name it. */
const sourceId = (type: "connection" | "app" | "brain", id: string): string =>
  `${type}:${id}`;

/**
 * The connection an unresolved source (`AppSources.unresolved`) names,
 * if it is one: a connection connect no longer knows. `null` for an App
 * the walk couldn't place (`app:<id>`, `app:*`), which names none.
 */
export const unresolvedConnectionOf = (source: string): string | null => {
  const prefix = sourceId("connection", "");
  return source.startsWith(prefix) ? source.slice(prefix.length) : null;
};

/** A connection an App may have read, with its audience now if shared. */
export type SourceConnection = ConnectionOwner & {
  /** Who may read it, for a shared one; nobody for a personal one. */
  audience: ConnectionAudience;
};

/** What an App may have read, as `sourcesOf` finds it. */
export interface AppSources {
  connections: SourceConnection[];
  /**
   * The teams a grant to read the Brain ever named (GRA-1842): what it
   * recalled of each, only that team's members may read.
   */
  brainTeams: string[];
  /** Granted sources that don't resolve, as `sourceId` names them. */
  unresolved: string[];
  /**
   * What lets anyone outside write what it may hold, by ID: email address
   * and webhook triggers, and event bindings that take events from
   * outside (`outsideIn`), and each App it reaches that was ever shared
   * with a guest, by App ID (`guestsIn`). From a source Grasp can't place,
   * and read by nobody in particular (the header).
   */
  outside: string[];
}

/** What an App holds that has no sources at all. */
export const noSources = (): AppSources => ({
  connections: [],
  brainTeams: [],
  unresolved: [],
  outside: [],
});

/** A person, as provenance decides what they read. */
export interface Reader {
  userId: string;
  teamIds: string[];
}

export const readerOf = (userId: string, teamIds: string[]): Reader => ({
  userId,
  teamIds,
});

/** The teams a stored `teams` value names; `unreadableTeam` for one that doesn't read as IDs. */
const teamsIn = (stored: string | null): string[] =>
  storedTeamsOf(stored) ?? [unreadableTeam];

/**
 * The graph of calls between Apps is walked this deep, and this wide, and
 * no further: every reader must pass this check. An
 * App past either cap is an unresolved source (`app:*`), so it fails closed.
 */
export const sourceWalkDepth = 32;
// Beyond the Apps asked about. A batch shares one walk; when its union
// trips this cap, each App the cap left unresolved is walked again on its
// own, with a cap of its own (`reachedThroughCalls`), so asking about many
// Apps at once doesn't hide one that passes alone.
const maxReached = 500;
// Those walks again share one budget, whatever the number of Apps asked
// about: this many levels that still had to be queried (each node's edges
// are queried once a request, `Walked`), and this many nodes expanded.
// Past it, the Apps not yet walked, and the rest of the walk it ran out
// in, stay unresolved (`app:*`).
const maxRetryLevels = 2 * sourceWalkDepth;
const maxRetryNodes = 20 * maxReached;

/** A workflow's and a trigger's place in the graph, apart from any App's ID. */
const workflowPrefix = "workflow:";
const workflowNode = (id: string): string => `${workflowPrefix}${id}`;
const triggerPrefix = "trigger:";
const triggerNode = (id: string): string => `${triggerPrefix}${id}`;
/** Whether `node` is an App's (or an ID that should be one), not a workflow's or a trigger's. */
const isAppNode = (node: string): boolean =>
  !(node.startsWith(workflowPrefix) || node.startsWith(triggerPrefix));
/** An App's ID as a node: one that looks like a workflow's or a trigger's is no App. */
const appNode = (id: string): string => (isAppNode(id) ? id : `invalid:${id}`);
/** A node of the graph from a permission side's type and ID: an App's for any other type. */
const nodeFrom = (kind: string, id: string): string => {
  if (kind === "workflow") {
    return workflowNode(id);
  }
  return kind === "trigger" ? triggerNode(id) : appNode(id);
};
/** The IDs of the nodes of `nodes` that start with `prefix`. */
const idsAfter = (prefix: string, nodes: Iterable<string>): string[] =>
  [...nodes].flatMap((node) =>
    node.startsWith(prefix) ? [node.slice(prefix.length)] : []
  );

/** The Apps among `nodes`: those of an App's shape. */
const appsAmong = (nodes: Iterable<string>): AppId[] =>
  [...nodes].flatMap((node) => {
    const app = appIdSchema.safeParse(node);
    return isAppNode(node) && app.success ? [app.data] : [];
  });

/** Adds `value` to the set of `at` in `map`. */
const note = (
  map: Map<string, Set<string>>,
  at: string,
  value: string
): void => {
  map.set(at, (map.get(at) ?? new Set()).add(value));
};

/** What `reachedThroughCalls` finds of each App. */
interface Reach {
  /** The nodes whose data it may hold (Apps, workflows), itself included. */
  nodes: Set<string>;
  /** Edges that don't resolve, as `sourceId` names them. */
  unresolved: Set<string>;
}

/** A node's edges, as `edgesOf` finds them: each `from` may hold `to`'s data. */
type Edges = { from: string; to: string }[];

/**
 * What one request has queried of the graph, shared by all its walks: a
 * node's edges and whether an App has a row don't change within it, so
 * each is queried once, however many walks reach it.
 */
interface Walked {
  edges: Map<string, Edges>;
  known: Map<string, boolean>;
}

/** Whether `held` lists one of `actions`. */
const allows = (...actions: string[]): string =>
  `EXISTS (SELECT 1 FROM json_each(held.actions) WHERE value IN (${actions.map((action) => `'${action}'`).join(", ")}))`;

// The graph, as SQL on a permission `held`, ever granted, revoked since or
// not: its one definition, followed forwards by the walk (`edgesOf`) and
// backwards from a grant's subject, in the grant's batch (`holdersSql`).
// Its nodes are a permission's sides, `(type, id)`: an App, a workflow or a
// trigger. The types are named unindexed (`+`), so a query seeks each node
// by the side it is on.

/**
 * The grants whose subject may hold what their object holds:
 *
 * - a workflow's `call` of an App's function: the App's answer comes back;
 * - any grant of an App or a workflow on a workflow: the holder holds the
 *   workflow's data, as main always counted it (a grant of `send` alone
 *   brings nothing back, but loosening an existing sharing protection is
 *   not this rule's to do); `read` brings its runs' output in.
 */
const subjectHoldsObject = sql.raw(`(
  (+held.subject_type = 'workflow' AND +held.object_type = 'app')
  OR (+held.subject_type IN ('app', 'workflow') AND +held.object_type = 'workflow'
    AND json_array_length(held.actions) > 0)
)`);

/**
 * The grants whose object may hold what their subject holds:
 *
 * - a workflow's `call` of an App's function: what it sends lands in the
 *   App's data;
 * - a trigger's `start` of a workflow: what started a run goes into it;
 * - `start` and `send` of an App or a workflow on a workflow: the
 *   arguments, or an event, go into its runs.
 */
const objectHoldsSubject = sql.raw(`(
  (+held.subject_type = 'workflow' AND +held.object_type = 'app')
  OR (+held.subject_type = 'trigger' AND +held.object_type = 'workflow'
    AND ${allows("start")})
  OR (+held.subject_type IN ('app', 'workflow') AND +held.object_type = 'workflow'
    AND ${allows("start", "send")})
)`);

/** A side of `held`, as SQL: its type, a node's kind, and its ID. */
const side = (of: "subject" | "object") => ({
  kind: sql.raw(`held.${of}_type`),
  id: sql.raw(`held.${of}_id`),
});

/** That `of`'s side of `held` is a node of `nodes` (a table of `kind` and `id`). */
const sideIn = (of: "subject" | "object", nodes: string): string =>
  `(held.${of}_type = ${nodes}.kind AND held.${of}_id = ${nodes}.id)`;

/**
 * Every node that may hold what `subject` holds, as recursive SQL ending
 * in `holding(kind, id)`, `subject` among them: the graph followed back
 * from it, however many steps, at once. In a grant's batch after the
 * grant itself, so its own edges count.
 */
export const holdersSql = (subject: { kind: string; id: string }): SQL => {
  const [subjectSide, objectSide] = [side("subject"), side("object")];
  return sql`holding(kind, id) AS (
    SELECT ${subject.kind}, ${subject.id}
    UNION
    SELECT ${subjectSide.kind}, ${subjectSide.id}
    FROM holding CROSS JOIN ${permissions} AS held
    WHERE ${sql.raw(sideIn("object", "holding"))} AND held.granted_at IS NOT NULL
      AND ${subjectHoldsObject}
    UNION
    SELECT ${objectSide.kind}, ${objectSide.id}
    FROM holding CROSS JOIN ${permissions} AS held
    WHERE ${sql.raw(sideIn("subject", "holding"))} AND held.granted_at IS NOT NULL
      AND ${objectHoldsSubject}
  )`;
};

/**
 * The edges with either end among `nodes` (`[kind, id]`), as SQL rows of
 * `fromKind`, `fromId`, `toKind` and `toId`.
 */
const edgesSql = (nodes: readonly (readonly [string, string])[]): SQL => {
  const either = sql.raw(
    `(${sideIn("subject", "frontier")} OR ${sideIn("object", "frontier")})`
  );
  const edge = (from: "subject" | "object", to: "subject" | "object") =>
    sql`SELECT ${side(from).kind} AS fromKind, ${side(from).id} AS fromId,
      ${side(to).kind} AS toKind, ${side(to).id} AS toId
    FROM frontier CROSS JOIN ${permissions} AS held
    WHERE ${either} AND held.granted_at IS NOT NULL`;
  return sql`WITH frontier(kind, id) AS (
      SELECT json_extract(value, '$[0]'), json_extract(value, '$[1]')
      FROM json_each(${JSON.stringify(nodes)})
    )
    ${edge("subject", "object")} AND ${subjectHoldsObject}
    UNION ALL
    ${edge("object", "subject")} AND ${objectHoldsSubject}`;
};

/**
 * The edges of one level of the graph, from and to `frontier` (its Apps
 * and workflows), every grant ever given (`subjectHoldsObject`,
 * `objectHoldsSubject`): each `from` may hold the data of `to`. By node
 * of the frontier: each node's are those it alone would have found. One
 * query; none for a frontier with nothing to look up.
 */
const edgesOf = async (
  env: ProvenanceEnv,
  frontier: { apps: AppId[]; workflows: string[] }
): Promise<Map<string, Edges>> => {
  const { apps: frontierApps, workflows } = frontier;
  const nodes = [
    ...frontierApps.map((id) => ["app", id] as const),
    ...workflows.map((id) => ["workflow", id] as const),
  ];
  if (nodes.length === 0) {
    return new Map();
  }
  const rows = await drizzle(env.DB).all<{
    fromKind: string;
    fromId: string;
    toKind: string;
    toId: string;
  }>(edgesSql(nodes));
  const found = new Map<string, Edges>(
    [...frontierApps, ...workflows.map(workflowNode)].map((node) => [node, []])
  );
  for (const { fromKind, fromId, toKind, toId } of rows) {
    const edge = {
      from: nodeFrom(fromKind, fromId),
      to: nodeFrom(toKind, toId),
    };
    found.get(edge.from)?.push(edge);
    if (edge.to !== edge.from) {
      found.get(edge.to)?.push(edge);
    }
  }
  return found;
};

/**
 * The edges of `nodes`, querying only those of the nodes `walked` doesn't
 * hold yet, if `mayQuery` lets it. Undefined when it would have to query
 * and may not.
 */
const edgesThrough = async (
  env: ProvenanceEnv,
  walked: Walked,
  nodes: readonly string[],
  mayQuery: () => boolean
): Promise<Edges | undefined> => {
  const missing = nodes.filter((node) => !walked.edges.has(node));
  if (missing.length > 0) {
    if (!mayQuery()) {
      return undefined;
    }
    const found = await edgesOf(env, {
      // An ID an edge names that isn't an App's shape can't be one: it
      // doesn't resolve (`walk`), and has no edges of its own. Nor has a
      // trigger here: it holds nothing of what it starts.
      apps: appsAmong(missing),
      workflows: idsAfter(workflowPrefix, missing),
    });
    for (const node of missing) {
      walked.edges.set(node, found.get(node) ?? []);
    }
  }
  return nodes.flatMap((node) => walked.edges.get(node) ?? []);
};

/** What the walks again of a batch may still spend (`maxRetryLevels`). */
interface Budget {
  levels: number;
  nodes: number;
}

/**
 * One walk of `reachedThroughCalls` for all of `apps` at once, and whether
 * it stopped at the width cap. It spends of `budget`, and stops where that
 * runs out, as at a cap.
 */
const walk = async <Start extends string>(
  env: ProvenanceEnv,
  walked: Walked,
  apps: readonly Start[],
  budget: Budget
): Promise<{ reach: Map<Start, Reach>; capped: boolean }> => {
  const holds = new Map<string, Set<string>>();
  const explored = new Set<string>();
  let frontier = [...new Set<string>(apps)];
  let depth = 0;
  // A frontier left unexpanded at a cap stays in `frontier`.
  while (
    frontier.length > 0 &&
    depth < sourceWalkDepth &&
    explored.size + frontier.length <= apps.length + maxReached
  ) {
    if (frontier.length > budget.nodes) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- one level at a time
    const edges = await edgesThrough(env, walked, frontier, () => {
      budget.levels -= 1;
      return budget.levels >= 0;
    });
    if (edges === undefined) {
      break;
    }
    budget.nodes -= frontier.length;
    depth += 1;
    for (const node of frontier) {
      explored.add(node);
    }
    const next = new Set<string>();
    for (const { from, to } of edges) {
      note(holds, from, to);
      if (!explored.has(to)) {
        next.add(to);
      }
    }
    frontier = [...next];
  }
  const capped =
    frontier.length > 0 &&
    explored.size + frontier.length > apps.length + maxReached;
  const unexpanded = new Set(frontier);
  // Every App an edge reached must be one: a binding's target without a
  // row (or of no App's shape) fails closed.
  const unknown = [...explored].filter(
    (id) => isAppNode(id) && !walked.known.has(id)
  );
  if (unknown.length > 0) {
    const rows = await drizzle(env.DB)
      .select({ id: appsTable.id })
      .from(appsTable)
      .where(inList(appsTable.id, unknown));
    const found = new Set(rows.map(({ id }) => id));
    for (const id of unknown) {
      walked.known.set(id, found.has(id));
    }
  }
  const reach = new Map<Start, Reach>(
    apps.map((app) => {
      // Share edge queries, never a starting node's allowance. A second
      // start inside this graph could otherwise shorten a long path or
      // let this start borrow extra width.
      const unresolved = new Set<string>();
      const reached = new Map<string, number>([[app, 0]]);
      // Insertion order visits the nearest nodes first, including cycles.
      for (const [at, distance] of reached) {
        for (const held of holds.get(at) ?? []) {
          if (reached.has(held)) {
            continue;
          }
          if (distance + 1 >= sourceWalkDepth || reached.size > maxReached) {
            unresolved.add(sourceId("app", "*"));
            break;
          }
          reached.set(held, distance + 1);
        }
      }
      const nodes = new Set<string>();
      for (const id of reached.keys()) {
        const isApp = appIdSchema.safeParse(id).success;
        if (unexpanded.has(id)) {
          unresolved.add(sourceId("app", "*"));
        } else if (
          !isAppNode(id) ||
          (isApp && (id === app || walked.known.get(id) === true))
        ) {
          nodes.add(id);
        } else {
          unresolved.add(sourceId("app", id));
        }
      }
      return [app, { nodes, unresolved }];
    })
  );
  return { reach, capped };
};

/**
 * The nodes (Apps, and the workflows between them) whose data each of
 * `apps` may hold through grants on workflows, itself included, following
 * every grant ever given (`edgesOf`), as sources are, up to the caps; and
 * what of them doesn't resolve: an App that has no row, or an App past the
 * caps (`app:*`). One query a level of the graph, both directions at once.
 */
const reachedThroughCalls = async <Node extends string>(
  env: ProvenanceEnv,
  apps: readonly Node[]
): Promise<Map<Node, Reach>> => {
  const walked: Walked = { edges: new Map(), known: new Map() };
  const { reach, capped } = await walk(env, walked, apps, {
    levels: Infinity,
    nodes: Infinity,
  });
  if (!capped || apps.length === 1) {
    return reach;
  }
  // The batch's union tripped the cap: walk each App it left unresolved
  // again on its own, as if asked about alone, one after another so each
  // finds what the others queried, within one budget for them all. One
  // the budget doesn't reach keeps what the batch found: `app:*`.
  const again = apps.filter(
    (app) => reach.get(app)?.unresolved.has(sourceId("app", "*")) === true
  );
  const budget: Budget = { levels: maxRetryLevels, nodes: maxRetryNodes };
  for (const app of again) {
    if (budget.levels < 0 || budget.nodes <= 0) {
      break;
    }
    // oxlint-disable-next-line no-await-in-loop -- each finds the others' edges
    const one = await walk(env, walked, [app], budget);
    for (const [walkedApp, of] of one.reach) {
      reach.set(walkedApp, of);
    }
  }
  return reach;
};

/**
 * That a permission's object is of `type`, unary-plussed off
 * `permissions_object_idx`: beside `heldByAny`, SQLite would otherwise
 * read every grant of that type in the company to find the few the walk's
 * nodes hold, which the subject's index finds by subject.
 */
const objectOfType = (type: PermissionObjectType) =>
  sql`+${permissions.objectType} = ${type}`;

/**
 * That a permission's subject is one of `nodes`: an App, a workflow or a
 * trigger of the graph.
 */
const heldByAny = (nodes: readonly string[]) =>
  or(
    and(
      eq(permissions.subjectType, "app"),
      inList(permissions.subjectId, nodes.filter(isAppNode))
    ),
    and(
      eq(permissions.subjectType, "workflow"),
      inList(permissions.subjectId, idsAfter(workflowPrefix, nodes))
    ),
    and(
      eq(permissions.subjectType, "trigger"),
      inList(permissions.subjectId, idsAfter(triggerPrefix, nodes))
    )
  );

/**
 * What of `nodes` lets anyone outside write what it holds
 * (`AppSources.outside`), by ID with the node it is the source of, ever,
 * revoked or not: an email address's
 * and a webhook's trigger, and each event binding a workflow of them was
 * approved whose target names a webhook source, or whose contract takes a
 * type from outside or can't be found as approved (fails closed).
 */
const outsideIn = (db: DrizzleD1Database, nodes: readonly string[]) =>
  union(
    db
      .select({
        id: triggerResources.id,
        node: sql<string>`${triggerPrefix} || ${triggerResources.id}`.as(
          "node"
        ),
      })
      .from(triggerResources)
      .where(
        and(
          inList(triggerResources.id, idsAfter(triggerPrefix, nodes)),
          inArray(triggerResources.kind, ["email", "webhook"])
        )
      ),
    db
      .select({
        id: bindingApprovals.id,
        node: sql<string>`${workflowPrefix} || ${bindingApprovals.subjectId}`.as(
          "node"
        ),
      })
      .from(bindingApprovals)
      .where(
        and(
          eq(bindingApprovals.subjectType, "workflow"),
          eq(bindingApprovals.kind, "event"),
          inList(bindingApprovals.subjectId, idsAfter(workflowPrefix, nodes)),
          or(
            sql`json_extract(${bindingApprovals.target}, '$.source') IS NOT NULL`,
            sql`NOT EXISTS (SELECT 1 FROM ${workflowCatalogContracts} AS approved
              WHERE approved.key = ${bindingApprovals.contractId}
                AND approved.fingerprint = ${bindingApprovals.declarationHash}
                AND NOT EXISTS (SELECT 1 FROM json_each(approved.contract, '$.events') AS taken
                  WHERE json_extract(taken.value, '$.ingress') IS NOT NULL))`
          )
        )
      )
  );

/**
 * Each App of `nodes` that was ever shared with a guest
 * (`apps.guest_shared_at`), by its ID: someone outside the company wrote
 * to its store through its pages, which it still holds once the share
 * ended (`AppSources.outside`).
 */
const guestsIn = (db: DrizzleD1Database, nodes: readonly string[]) =>
  db
    .select({
      id: appsTable.id,
      // Its own name: the same column twice would read back as one.
      node: sql<string>`${appsTable.id}`.as("node"),
    })
    .from(appsTable)
    .where(
      and(
        inList(appsTable.id, nodes.filter(isAppNode)),
        isNotNull(appsTable.guestSharedAt)
      )
    );

/** Reads deny access on an outage. A queued delivery must retry it. */
export type OnSourceFailure = "deny" | "retry";

/** Grants and unresolved sources in Core, before asking Connect who owns them. */
const sourceGrantsOf = async <Node extends string>(
  env: ProvenanceEnv,
  apps: readonly Node[],
  walked?: ReadonlyMap<Node, Reach>
) => {
  const reach =
    walked ??
    (apps.length === 0
      ? new Map<Node, Reach>()
      : await reachedThroughCalls(env, apps));
  const all = [...new Set([...reach.values()].flatMap((of) => [...of.nodes]))];
  const sourceGrant = and(
    isNotNull(permissions.grantedAt),
    or(
      objectOfType("connection"),
      // A grant to read the Brain that names teams (only an App's does).
      and(objectOfType("platform"), isNotNull(permissions.teams))
    )
  );
  const db = drizzle(env.DB);
  const [rows, outsideRows, guestRows] =
    all.length === 0
      ? [[], [], []]
      : await db.batch([
          db
            .select({
              type: permissions.subjectType,
              app: permissions.subjectId,
              object: permissions.objectType,
              id: permissions.objectId,
              teams: permissions.teams,
            })
            .from(permissions)
            .where(and(heldByAny(all), sourceGrant)),
          outsideIn(db, all),
          guestsIn(db, all),
        ]);
  const outsideOf = Map.groupBy(
    [...outsideRows, ...guestRows],
    ({ node }) => node
  );
  /** What one node was granted: connections and teams. */
  interface Granted {
    connected: Set<string>;
    teams: Set<string>;
  }
  const own = new Map<string, Granted>(
    all.map((node) => [node, { connected: new Set(), teams: new Set() }])
  );
  const add = (
    of: Granted | undefined,
    { object, id, teams }: { object: string; id: string; teams: string | null }
  ): void => {
    if (object === "platform") {
      for (const team of teamsIn(teams)) {
        of?.teams.add(team);
      }
    } else {
      of?.connected.add(id);
    }
  };
  for (const row of rows) {
    const { type, app } = row;
    add(own.get(nodeFrom(type, app)), row);
  }
  const granted = new Map(
    apps.map((app) => {
      const reached = [...(reach.get(app)?.nodes ?? [app])].map((node) =>
        own.get(node)
      );
      return [
        app,
        {
          connected: new Set(
            reached.flatMap((of) => [...(of?.connected ?? [])])
          ),
          teams: [...new Set(reached.flatMap((of) => [...(of?.teams ?? [])]))],
        },
      ];
    })
  );
  return { granted, reach, outsideOf };
};

/** Permanent Brain teams enforced on workflow readers, including through
 * Apps. An unresolved graph cannot establish a destination audience. */
export const workflowBrainTeamsOf = async (
  env: Env,
  ids: readonly string[]
): Promise<Map<string, string[]>> => {
  const unique = [...new Set(ids)];
  const { granted, reach } = await sourceGrantsOf(
    env,
    unique.map(workflowNode)
  );
  const teams = new Map<string, string[]>();
  for (const id of unique) {
    const node = workflowNode(id);
    const held = granted.get(node);
    if (held && reach.get(node)?.unresolved.size === 0) {
      teams.set(id, held.teams);
    }
  }
  return teams;
};

/** The Brain needs only the presence of a grant. No connection lookup
 * can turn an existing grant into a source-free workflow. */
export const workflowsWithoutSources = async (
  env: ProvenanceEnv,
  ids: readonly string[]
): Promise<Set<string>> => {
  const unique = [...new Set(ids)];
  const { granted, reach } = await sourceGrantsOf(
    env,
    unique.map(workflowNode)
  );
  return new Set(
    unique.filter((id) => {
      const node = workflowNode(id);
      const held = granted.get(node);
      return (
        held?.connected.size === 0 &&
        held.teams.length === 0 &&
        reach.get(node)?.unresolved.size === 0
      );
    })
  );
};

/** What `sourceGrantsOf` found one node granted: connections and Brain teams. */
interface Grants {
  connected: Set<string>;
  teams: string[];
}

interface OwnerBatch<Node> {
  ids: Set<string>;
  nodes: Node[];
}

/**
 * A target must fit in one Connect snapshot. An oversized graph stays
 * unresolved even if other batches between them verified every one of
 * its connections. Retrying the same graph cannot make it fit.
 */
const ownerBatches = <Node extends string>(
  granted: ReadonlyMap<Node, Grants>,
  onFailure: OnSourceFailure | ((node: Node) => void)
): OwnerBatch<Node>[] => {
  const batches: OwnerBatch<Node>[] = [];
  for (const [node, { connected }] of granted) {
    if (connected.size === 0) {
      continue;
    }
    if (connected.size > connectionAccessMax) {
      if (typeof onFailure === "function") {
        onFailure(node);
      }
      continue;
    }
    let batch = batches.at(-1);
    if (
      !batch ||
      (batch.ids.size + connected.size > connectionAccessMax &&
        new Set([...batch.ids, ...connected]).size > connectionAccessMax)
    ) {
      batch = { ids: new Set(), nodes: [] };
      batches.push(batch);
    }
    batch.nodes.push(node);
    for (const id of connected) {
      batch.ids.add(id);
    }
  }
  return batches;
};

/**
 * An earlier page can go stale before a later one resolves. Recheck
 * ownership and status together in Connect, treating changed or missing
 * sources as unresolved. Never upgrade a page from the later read.
 */
const verifiedOwners = async (
  env: ProvenanceEnv,
  ids: string[]
): Promise<ConnectionOwner[]> => {
  const owners = await connectionOwnersOf(env, ids);
  const access = await env.CONNECT.connectionAccess(ids);
  const current = new Map(access.map((row) => [row.id, row]));
  return owners.filter(({ id, ownerUserId, status }) => {
    const now = current.get(id);
    return now?.ownerUserId === ownerUserId && now.status === status;
  });
};

/** Each target keeps its batch's answer, even for IDs shared across batches. */
const sourcesAsked = async <Node extends string>(
  env: ProvenanceEnv,
  apps: readonly Node[],
  walked?: ReadonlyMap<Node, Reach>,
  onFailure: OnSourceFailure | ((node: Node) => void) = "deny"
) => {
  const { granted, reach, outsideOf } = await sourceGrantsOf(env, apps, walked);
  const batches = ownerBatches(granted, onFailure);
  const ownersByNode = new Map<Node, Map<string, ConnectionOwner>>();
  const readBatch = async ({ ids, nodes }: OwnerBatch<Node>) => {
    try {
      const owners = await verifiedOwners(env, [...ids]);
      const byId = new Map(owners.map((owner) => [owner.id, owner]));
      for (const node of nodes) {
        ownersByNode.set(node, byId);
      }
    } catch (error) {
      if (onFailure === "retry") {
        throw error;
      }
      log.warn("apps.connection_owners_failed", {
        errorName: errorName(error),
      });
      if (typeof onFailure === "function") {
        for (const node of nodes) {
          onFailure(node);
        }
      }
    }
  };
  const [audiences] = await Promise.all([
    batches.length === 0 ? [] : audiencesRead(drizzle(env.DB)),
    Promise.all(batches.map(readBatch)),
  ]);
  const audienceIn = new Map(
    audiences.map(({ connectionId, teamId }) => [connectionId, teamId])
  );
  return { granted, reach, outsideOf, ownersByNode, audienceIn };
};

/**
 * The sources of each node of `granted`, as `asked` names their
 * connections: one it doesn't name is unresolved.
 */
const sourcesFrom = <Node extends string>(
  granted: ReadonlyMap<Node, Grants>,
  {
    reach,
    outsideOf,
    ownersByNode,
    audienceIn,
  }: Omit<Awaited<ReturnType<typeof sourcesAsked<Node>>>, "granted">
): Map<Node, AppSources> =>
  new Map(
    [...granted].map(([app, { connected, teams }]) => {
      const sources: AppSources = {
        connections: [],
        brainTeams: teams,
        unresolved: [...(reach.get(app)?.unresolved ?? [])],
        outside: [...(reach.get(app)?.nodes ?? [])].flatMap((node) =>
          (outsideOf.get(node) ?? []).map(({ id }) => id)
        ),
      };
      const ownerOf = ownersByNode.get(app);
      for (const id of connected) {
        const owner = ownerOf?.get(id);
        if (owner === undefined) {
          sources.unresolved.push(sourceId("connection", id));
        } else {
          sources.connections.push({
            ...owner,
            audience:
              owner.ownerUserId === null
                ? audienceOf(audienceIn.get(id))
                : { kind: "nobody" },
          });
        }
      }
      return [app, sources];
    })
  );

/**
 * The current sources of each starting App or workflow, including those
 * of the Apps, workflows and triggers whose data they may hold
 * (`reachedThroughCalls`), as `sourcesAsked` reads them.
 */
const sourcesOfNodes = async <Node extends string>(
  env: ProvenanceEnv,
  apps: readonly Node[],
  walked?: ReadonlyMap<Node, Reach>,
  onFailure: OnSourceFailure | ((node: Node) => void) = "deny"
): Promise<Map<Node, AppSources>> => {
  const asked = await sourcesAsked(env, apps, walked, onFailure);
  return sourcesFrom(asked.granted, asked);
};

export const sourcesOfApps = sourcesOfNodes<AppId>;

/**
 * What `app` holds, from one walk of the graph (`reachedThroughCalls`,
 * every grant ever given, both ways each carries data): the sources it
 * may have read (`sourcesOf`), and the other Apps whose data it may hold
 * through grants on workflows. What an App's Brain write is held to
 * (brain/app-write-gate.ts), and its users' role read with it
 * (`requireAppRole`'s `sources`). One the walk can't place, or a walk
 * past its caps, is among `sources.unresolved`.
 */
export const holdingsOf = async (
  env: ProvenanceEnv,
  app: AppId
): Promise<{ sources: AppSources; otherApps: string[] }> => {
  const reach = await reachedThroughCalls(env, [app]);
  const sources = await sourcesOfApps(env, [app], reach);
  return {
    sources: sources.get(app) ?? noSources(),
    otherApps: [...(reach.get(app)?.nodes ?? [])].filter(
      (id) => id !== app && isAppNode(id)
    ),
  };
};

/** The sources `app` may have read, as they are now. */
export const sourcesOf = async (
  env: ProvenanceEnv,
  app: AppId,
  onFailure: OnSourceFailure = "deny"
): Promise<AppSources> => {
  const sources = await sourcesOfApps(env, [app], undefined, onFailure);
  return sources.get(app) ?? noSources();
};

const markUnchecked = (unchecked: Set<string>) => (node: string) => {
  if (node.startsWith(workflowPrefix)) {
    unchecked.add(node.slice(workflowPrefix.length));
  }
};

/** One graph walk per batch. Only display callers can opt to keep
 * unrelated results if connection ownership cannot be checked. */
const workflowSourcesById = async (
  env: ProvenanceEnv,
  ids: readonly string[],
  unchecked?: Set<string>
): Promise<Map<string, AppSources>> => {
  const sources = await sourcesOfNodes(
    env,
    [...new Set(ids)].map(workflowNode),
    undefined,
    unchecked === undefined ? "retry" : markUnchecked(unchecked)
  );
  return new Map(
    [...sources].map(([node, held]) => [
      node.slice(workflowPrefix.length),
      held,
    ])
  );
};

export const workflowSourcesOf = async (
  env: ProvenanceEnv,
  id: string
): Promise<AppSources> => {
  const sources = await workflowSourcesById(env, [id]);
  const found = sources.get(id);
  if (!found) {
    throw new Error("Missing workflow source check");
  }
  return found;
};

/** What an App holds, as `heldBy` finds it. */
export interface Held {
  /** Something the walk can't place, or a walk past its caps. */
  unplaced: boolean;
  /** A connection ever granted, shared ones too. */
  connection: boolean;
  /** A grant to read the Brain, ever, or a Brain read by default. */
  brain: boolean;
  /**
   * What the Brain kept of a connection, handed to it or to what it
   * reaches, ever (`markBrainOutsideRead`).
   */
  brainOutside: boolean;
  /** What lets anyone outside write what it holds (`outsideIn`). */
  outside: boolean;
  /** A guest it was ever shared with (`guestsIn`). */
  guest: boolean;
}

/** What an App holds when the walk can't place it. */
const unplacedHeld: Held = {
  unplaced: true,
  connection: false,
  brain: false,
  brainOutside: false,
  outside: false,
  guest: false,
};

/**
 * What App `app` holds, itself or through the workflows, triggers and
 * Apps whose data it may hold (`reachedThroughCalls`): a source once
 * held counts for good, revoked or not, a guest share once ended too. Decides which guests it takes (`guestRefusalOf`), and whether a
 * run that takes what it answers took in what came from outside the
 * company (`outsideHeld`). One walk, and one round trip past it; no call
 * to connect.
 */
export const heldBy = async (env: ProvenanceEnv, app: AppId): Promise<Held> => {
  const walked = await reachedThroughCalls(env, [app]);
  const reach = walked.get(app);
  if (reach === undefined || reach.unresolved.size > 0) {
    return unplacedHeld;
  }
  const nodes = [...reach.nodes];
  const reachedApps = nodes.filter(isAppNode);
  const reachedWorkflows = idsAfter(workflowPrefix, nodes);
  const db = drizzle(env.DB);
  const granted = (object: SQL | undefined) =>
    db
      .select({ id: permissions.id })
      .from(permissions)
      .where(and(isNotNull(permissions.grantedAt), object, heldByAny(nodes)))
      .limit(1);
  /** Of `table`'s subjects, one `heldBy`'s walk reached, if any. */
  const reachedIn = (
    table: typeof brainDefaultReads | typeof brainOutsideReads
  ) =>
    db
      .select({ id: table.subjectId })
      .from(table)
      .where(
        or(
          and(
            eq(table.subjectType, "app"),
            inList(table.subjectId, reachedApps)
          ),
          and(
            eq(table.subjectType, "workflow"),
            inList(table.subjectId, reachedWorkflows)
          )
        )
      )
      .limit(1);
  const [
    [connected],
    [brainGrant],
    [read],
    [recalledOutside],
    [outside],
    [guest],
  ] = await db.batch([
    granted(objectOfType("connection")),
    granted(
      and(
        objectOfType("platform"),
        or(
          isNotNull(permissions.teams),
          sql`EXISTS (SELECT 1 FROM json_each(${permissions.actions}) WHERE value = 'brain')`
        )
      )
    ),
    // A Brain read by default, declaring no permission to, counts exactly
    // as a grant (GRA-2218).
    reachedIn(brainDefaultReads),
    reachedIn(brainOutsideReads),
    outsideIn(db, nodes).limit(1),
    guestsIn(db, nodes).limit(1),
  ]);
  return {
    unplaced: false,
    connection: connected !== undefined,
    brain: brainGrant !== undefined || read !== undefined,
    brainOutside: recalledOutside !== undefined,
    outside: outside !== undefined,
    guest: guest !== undefined,
  };
};

/**
 * Why an App that holds `held` takes no guests, if it doesn't (GRA-2235):
 * `app.guest_sources` for the company's data (a connection, the Brain,
 * or what the walk can't place), otherwise `app.guest_outside` for what
 * lets anyone outside write what it holds. Its guests don't count: they
 * are kept from nothing another guest wrote. Held to on sharing
 * (app-members.ts) and on each guest's request (app-access.ts).
 */
export const guestRefusalOf = (
  held: Held
): "app.guest_sources" | "app.guest_outside" | undefined => {
  if (held.unplaced || held.connection || held.brain) {
    return "app.guest_sources";
  }
  return held.outside ? "app.guest_outside" : undefined;
};

/**
 * Whether an App that holds `held` may hold what came from outside the
 * company: a connection's data, what the Brain kept of one, what anyone
 * outside writes to, what a guest wrote, or what the walk can't place.
 * What a run takes from it then marks the run (run-evidence.ts
 * `markOutsideData`).
 */
export const outsideHeld = (held: Held): boolean =>
  held.unplaced ||
  held.connection ||
  held.brainOutside ||
  held.outside ||
  held.guest;

/**
 * Marks App or workflow `subject`, for good (`brain_outside_reads`), when
 * what the Brain hands it rests on what it kept of a connection
 * (`connectionOfSource`: a passage of a connection's record, a memory
 * drawn from one): before it is handed over, so whatever reads what the
 * subject keeps is told it may carry a third party's words (`heldBy`).
 * What the company wrote itself (an upload, an interview, its own notes)
 * marks nothing. A mark that can't be written refuses the read.
 */
export const markBrainOutsideRead = async (
  env: ProvenanceEnv,
  subject: { type: "app" | "workflow"; id: string },
  restsOn: readonly {
    readonly source: Parameters<typeof connectionOfSource>[0];
  }[]
): Promise<void> => {
  if (!restsOn.some(({ source }) => connectionOfSource(source) !== undefined)) {
    return;
  }
  await drizzle(env.DB)
    .insert(brainOutsideReads)
    .values({
      subjectType: subject.type,
      subjectId: subject.id,
      firstReadAt: new Date(),
    })
    .onConflictDoNothing();
};

/**
 * What App `app` holds (`heldBy`), read once it answered a call: for
 * what the answer may hand on. A read before the call misses a fact
 * that lands while the App runs, such as a share with a guest whose
 * text the App's query then reads; each fact is written before what it
 * lets in, and none is ever cleared, so a read after the answer sees
 * every one the answer may hold. A failure of the walk can't undo a
 * call that ran, so it counts as what the walk can't place.
 */
export const heldOnceAnswered = async (
  env: ProvenanceEnv,
  app: AppId
): Promise<Held> => {
  try {
    return await heldBy(env, app);
  } catch (error) {
    log.warn("app.held_once_answered_failed", {
      app,
      ...errorFields(error),
    });
    return unplacedHeld;
  }
};

/**
 * The Brain teams of `teams` that `reader` isn't in, as `brain:<team id>`:
 * none when they are in all. A team's content in the Brain is its
 * members' alone, an admin's and an App's owner's too.
 */
export const unreadableTeamsBy = (
  teams: readonly string[],
  reader: { readonly teamIds: readonly string[] }
): string[] =>
  teams.flatMap((team) =>
    reader.teamIds.includes(team) ? [] : [sourceId("brain", team)]
  );

/** Only the permanent team grants matter for a chat's Brain check.
 * Walking the graph needn't ask Connect about unrelated connections. */
export const appBrainReadsFit = async (
  env: Env,
  apps: readonly AppId[],
  teamIds: readonly string[]
): Promise<boolean> => {
  const { granted, reach } = await sourceGrantsOf(env, apps);
  return apps.every((app) => {
    const held = granted.get(app);
    return (
      held !== undefined &&
      reach.get(app)?.unresolved.size === 0 &&
      unreadableTeamsBy(held.teams, { teamIds }).length === 0
    );
  });
};

/** Whether an App has read from anything at all. */
export const hasSources = (sources: AppSources): boolean =>
  sources.connections.length > 0 ||
  sources.brainTeams.length > 0 ||
  sources.unresolved.length > 0;

/**
 * Whether `reader` may read what came from `connection`: their own
 * personal one, or a shared one whose audience holds them.
 */
const readsConnection = (
  { ownerUserId, audience, status }: SourceConnection,
  reader: Reader
): boolean => {
  // Like personal Brain captures, retained data remains the owner's
  // while signing in again. Disconnecting ends that access.
  if (ownerUserId !== null) {
    return ownerUserId === reader.userId && status !== "disconnected";
  }
  // Shared data requires a live connection, as in activeAudiences.
  if (status !== "active") {
    return false;
  }
  return (
    audience.kind === "everyone" ||
    (audience.kind === "team" && reader.teamIds.includes(audience.teamId))
  );
};

/**
 * The sources in `sources` that `reader` can't read, as
 * `connection:<id>` and `brain:<team id>`, and those unresolved; none when
 * they may read all. A team's content in the Brain is its members' alone,
 * admins' too (brain/index.ts reads as a person's teams); a shared
 * connection is its audience's alone.
 */
export const unreadableBy = (sources: AppSources, reader: Reader): string[] => [
  ...sources.connections.flatMap((connection) =>
    readsConnection(connection, reader)
      ? []
      : [sourceId("connection", connection.id)]
  ),
  ...unreadableTeamsBy(sources.brainTeams, reader),
  ...sources.unresolved,
];

/** Check all the sources against the same current team memberships. */
const readableSources = async (
  env: ProvenanceEnv,
  person: string,
  sources: Map<string, AppSources>
): Promise<Map<string, AppSources>> => {
  const teams = [...sources.values()].some(
    (of) =>
      of.brainTeams.length > 0 ||
      of.connections.some((c) => c.audience.kind === "team")
  )
    ? await teamsOf(env, person)
    : [];
  const reader = readerOf(
    person,
    teams.map(({ id }) => id)
  );
  return new Map(
    [...sources].filter(([, held]) => unreadableBy(held, reader).length === 0)
  );
};

interface RunTarget {
  workflowId: string;
  app: string | null;
}

const runTargetKey = ({ workflowId, app }: RunTarget): string =>
  JSON.stringify([workflowId, app]);

/** Walk each root with its own graph limits, then check both roots of
 * each distinct run target against the same Connect snapshot. */
const runSourcesAsked = async (
  env: ProvenanceEnv,
  runs: readonly RunTarget[],
  unchecked?: Set<string>
) => {
  const targets = new Map(runs.map((run) => [runTargetKey(run), run]));
  const roots = new Set<string>();
  for (const { workflowId, app } of targets.values()) {
    roots.add(workflowNode(workflowId));
    if (app !== null) {
      roots.add(appNode(app));
    }
  }
  const walked = await reachedThroughCalls(env, [...roots]);
  const reach = new Map<string, Reach>();
  for (const [key, { workflowId, app }] of targets) {
    const workflow = walked.get(workflowNode(workflowId));
    const starter = app === null ? undefined : walked.get(appNode(app));
    if (!workflow || (app !== null && !starter)) {
      throw new Error("Missing run source walk");
    }
    reach.set(
      key,
      starter
        ? {
            nodes: new Set([...workflow.nodes, ...starter.nodes]),
            unresolved: new Set([
              ...workflow.unresolved,
              ...starter.unresolved,
            ]),
          }
        : workflow
    );
  }
  const failed = (key: string) => {
    const target = targets.get(key);
    if (target) {
      unchecked?.add(target.workflowId);
    }
  };
  return await sourcesAsked(env, [...reach.keys()], reach, failed);
};

/**
 * A run's workflow and the App that started it, checked in one walk, for
 * a person's own store and the workflow run page. Both read roles before
 * the walk and again before serving details. The walk waits on
 * connect, and what it reads is of other moments: the grants before
 * connect is asked, the connections' states as connect answers, the
 * audiences beside it. Once a shared connection is among them, what can
 * have widened meanwhile is read again after connect answers: the
 * person's teams (read beside the walk too) with the audiences, and the
 * grants of every node the walk reached with the edges out of them. A
 * team counts only if they were in it both times; a node with a shared
 * connection whose audience changed meanwhile (narrowed, widened, set or
 * taken away) is withheld; and so is one granted a connection connect
 * wasn't asked about, or an edge to a node the walk didn't reach. So
 * what opened while connect was asked (an audience, a team, a connection
 * signed into again) never meets a source granted meanwhile, which the
 * walk didn't see, and what closed meanwhile holds. What the grants and
 * edges held before connect was asked counts beside what they hold after.
 */
export const runsWithReadableSources = async <Run extends RunTarget>(
  env: ProvenanceEnv,
  person: string,
  runs: readonly Run[],
  unchecked?: Set<string>
): Promise<Run[]> => {
  const [asked, teamsBefore] = await Promise.all([
    runSourcesAsked(env, runs, unchecked),
    teamsOf(env, person),
  ]);
  const before = sourcesFrom(asked.granted, asked);
  const shared = [...before.values()].some(({ connections }) =>
    connections.some(({ ownerUserId }) => ownerUserId === null)
  );
  const reached = [
    ...new Set([...asked.reach.values()].flatMap(({ nodes: of }) => [...of])),
  ];
  const db = drizzle(env.DB);
  const [[teamsAfter, audiences], grantsNow, edgesNow] = await Promise.all([
    shared || [...before.values()].some(({ brainTeams }) => brainTeams.length)
      ? db.batch([memberReads(env, db, person)[1], audiencesRead(db)])
      : [[], []],
    shared
      ? sourceGrantsOf(env, [...asked.reach.keys()], asked.reach)
      : undefined,
    shared
      ? edgesOf(env, {
          apps: appsAmong(reached),
          workflows: idsAfter(workflowPrefix, reached),
        })
      : undefined,
  ]);
  const sources =
    grantsNow === undefined
      ? before
      : sourcesFrom(
          new Map(
            [...asked.granted].map(([node, { connected, teams }]) => {
              const now = grantsNow.granted.get(node);
              return [
                node,
                {
                  connected: new Set([...connected, ...(now?.connected ?? [])]),
                  teams: [...new Set([...teams, ...(now?.teams ?? [])])],
                },
              ];
            })
          ),
          asked
        );
  /** Whether a node `node`'s walk reached now holds one it didn't reach. */
  const grew = (node: string): boolean => {
    const held = asked.reach.get(node)?.nodes ?? new Set();
    return [...held].some((at) =>
      (edgesNow?.get(at) ?? []).some(
        ({ from, to }) => from === at && !held.has(to)
      )
    );
  };
  const stillIn = new Set(teamsAfter.map(({ id }) => id));
  const reader = readerOf(
    person,
    teamsBefore.flatMap(({ id }) => (stillIn.has(id) ? [id] : []))
  );
  const heldNow = new Map(
    audiences.map(({ connectionId, teamId }) => [connectionId, teamId])
  );
  const readable = new Set(
    [...sources].flatMap(([node, held]) =>
      unreadableBy(held, reader).length === 0 &&
      !grew(node) &&
      held.connections.every(
        ({ id, ownerUserId, audience }) =>
          ownerUserId !== null ||
          sameAudience(audience, audienceOf(heldNow.get(id)))
      )
        ? [node]
        : []
    )
  );
  return runs.filter((run) => readable.has(runTargetKey(run)));
};

/**
 * A shared workflow can retain what any step read, including through an
 * App or a trigger. A role, an approval or a later revocation cannot give
 * another person the right to that data. Use the same graph as Apps,
 * including past grants. An unresolved source keeps the data private.
 */
export const readableWorkflows = async (
  env: ProvenanceEnv,
  ids: readonly string[],
  person: string,
  unchecked?: Set<string>
): Promise<Map<string, AppSources>> => {
  const sources = await workflowSourcesById(env, ids, unchecked);
  return await readableSources(env, person, sources);
};

export const mayReadWorkflowData = async (
  env: ProvenanceEnv,
  id: string,
  person: string
): Promise<boolean> => {
  const allowed = await readableWorkflows(env, [id], person);
  return allowed.has(id);
};
