import type {
  ConnectionAudience,
  ConnectionOwner,
} from "@grasp-os/shared/connect";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { isAdmin } from "@grasp-os/shared/roles";
import type { Role } from "@grasp-os/shared/roles";
import { and, eq, inArray, isNotNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { union } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import { storedTeamsOf, unreadableTeam } from "./brain-grant-teams.ts";
import { audienceOf, audiencesRead } from "./connection-audiences.ts";
import { connectionOwnersOf } from "./connections.ts";
import {
  apps as appsTable,
  brainDefaultReads,
  permissions,
  triggerResources,
  workflowBindingApprovals,
  workflowCatalogContracts,
} from "./db/core/schema.ts";
import { inList } from "./db/d1.ts";

// Provenance on sharing. An App keeps what it reads (in its storage, its
// workflows' state, what its pages show), so sharing it must not reach
// anyone who couldn't read that where it comes from.
//
// What an App may have read: every connection it was ever granted, and
// every team a grant to read
// the Brain ever named (only its members may read what it recalled of
// one: brain-recall.ts); and, through grants on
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
// A granted source that doesn't resolve (connect doesn't know the
// connection) fails closed: nobody reads it but the App's owner and
// admins, who aren't checked, since what the App read of it can't be
// placed.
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
// Sharing an App with a person, or with a team (each of its people now),
// is refused when anyone it would reach can't read one of its sources
// (app-members.ts). The same check runs on every call of someone whose
// role in the App comes from whom it is shared with (app-access.ts), so a
// person who joins a team later, or a source the App is granted after it
// was shared, reaches nobody who can't read it. The App's owner and the
// organization's admins aren't checked: they manage the App whatever it
// read.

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
  /** An admin manages every App whatever it read (app-members.ts). */
  admin: boolean;
}

/** A `Reader` from a role and teams, as the callers have them. */
export const readerOf = (
  userId: string,
  teamIds: string[],
  role: Role
): Reader => ({
  userId,
  teamIds,
  admin: isAdmin(role),
});

const actionsSchema = z.array(z.string());

/** The teams a stored `teams` value names; `unreadableTeam` for one that doesn't read as IDs. */
const teamsIn = (stored: string | null): string[] =>
  storedTeamsOf(stored) ?? [unreadableTeam];

/**
 * The graph of calls between Apps is walked this deep, and this wide, and
 * no further: it runs on every call of everyone an App is shared with. An
 * App past either cap is an unresolved source (`app:*`), so it fails closed.
 */
const maxDepth = 32;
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
const maxRetryLevels = 2 * maxDepth;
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
/** A permission's subject as a node, by its type: an App's for any other. */
const nodeOf: Partial<Record<string, (id: string) => string>> = {
  workflow: workflowNode,
  trigger: triggerNode,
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

/** A permission as the graph reads it: who holds it, on what, to do what. */
type GraphGrant = Pick<
  typeof permissions.$inferSelect,
  "subjectType" | "subjectId" | "objectType" | "objectId" | "actions"
>;

/**
 * The edges one grant makes, once given: each `from` may hold the data of
 * `to`. The graph's one definition, for the walk (`edgesOf`) and for what
 * a grant about to land widens (`appsHolding`).
 */
const edgesOfGrant = ({
  subjectType,
  subjectId,
  objectType,
  objectId,
  actions,
}: GraphGrant): Edges => {
  if (objectType === "app") {
    // `call`, a workflow's on one of an App's functions: what the
    // workflow sends lands in the App's data (the App holds the
    // workflow's), and the function's answer comes back (the workflow
    // holds the App's).
    if (subjectType !== "workflow") {
      return [];
    }
    const [appAt, workflowAt] = [appNode(objectId), workflowNode(subjectId)];
    return [
      { from: appAt, to: workflowAt },
      { from: workflowAt, to: appAt },
    ];
  }
  if (objectType !== "workflow") {
    return [];
  }
  const granted = actionsSchema.parse(JSON.parse(actions));
  const to = workflowNode(objectId);
  if (subjectType === "trigger") {
    // `start`: what started the run goes into it. A trigger holds
    // nothing of the workflow's.
    return granted.includes("start")
      ? [{ from: to, to: triggerNode(subjectId) }]
      : [];
  }
  if (subjectType !== "app" && subjectType !== "workflow") {
    return [];
  }
  const holder =
    subjectType === "app" ? appNode(subjectId) : workflowNode(subjectId);
  // Which way each action carries data, holder `from` holding `to`'s:
  // - any grant at all: the holder holds the workflow's data, as main
  //   always counted it (a grant of `send` alone brings nothing back,
  //   but loosening an existing sharing protection is not this rule's
  //   to do);
  // - `start`: the arguments go into the run (the workflow holds the
  //   starter's data), and what the run returns comes back;
  // - `read`: following its runs brings their output in;
  // - `send`: an event goes into its runs (the workflow holds the
  //   sender's).
  return [
    ...(granted.length > 0 ? [{ from: holder, to }] : []),
    ...(granted.includes("start") || granted.includes("send")
      ? [{ from: to, to: holder }]
      : []),
  ];
};

/**
 * How many grants were ever given on a workflow or an App, as SQL: every
 * row that can make an edge (`edgesOfGrant`). A permission is never
 * deleted, nor its `granted_at` cleared, so this only grows, and it grows
 * whenever the graph gains an edge: a walk read under one count holds
 * while the count does (`grantPermission`). Through
 * `permissions_object_idx`, reading each such row once.
 */
export const graphLinksSql = sql<number>`(SELECT count(*) FROM ${permissions}
  WHERE ${permissions.objectType} IN ('workflow', 'app')
    AND ${permissions.grantedAt} IS NOT NULL)`;

/** The graph's links now (`graphLinksSql`). */
export const graphLinksOf = async (env: Env): Promise<number> => {
  const { links } = await drizzle(env.DB).get<{ links: number }>(
    sql`SELECT ${graphLinksSql} AS links`
  );
  return links;
};

/**
 * The edges of one level of the graph, from and to `frontier` (its Apps,
 * workflows and triggers), every grant ever given (`edgesOfGrant`): each
 * `from` may hold the data of `to`. By node of the frontier: each node's
 * are those it alone would have found.
 */
const edgesOf = async (
  env: Env,
  frontier: { apps: AppId[]; workflows: string[]; triggers?: string[] }
): Promise<Map<string, Edges>> => {
  const { apps: frontierApps, workflows, triggers = [] } = frontier;
  const db = drizzle(env.DB);
  const grant = {
    subjectType: permissions.subjectType,
    subjectId: permissions.subjectId,
    objectType: permissions.objectType,
    objectId: permissions.objectId,
    actions: permissions.actions,
  };
  // Grants ever given on an independent workflow, to an App, another
  // workflow or a trigger, either end in the frontier.
  const run = await db
    .select(grant)
    .from(permissions)
    .where(
      and(
        eq(permissions.objectType, "workflow"),
        isNotNull(permissions.grantedAt),
        or(
          and(
            eq(permissions.subjectType, "app"),
            inList(permissions.subjectId, frontierApps)
          ),
          and(
            eq(permissions.subjectType, "workflow"),
            inList(permissions.subjectId, workflows)
          ),
          and(
            eq(permissions.subjectType, "trigger"),
            inList(permissions.subjectId, triggers)
          ),
          and(
            inArray(permissions.subjectType, ["app", "workflow", "trigger"]),
            inList(permissions.objectId, workflows)
          )
        )
      )
    );
  // Grants ever given to a workflow to call an App's functions, either
  // end in the frontier.
  const calls = await db
    .select(grant)
    .from(permissions)
    .where(
      and(
        eq(permissions.subjectType, "workflow"),
        eq(permissions.objectType, "app"),
        isNotNull(permissions.grantedAt),
        or(
          inList(permissions.objectId, frontierApps),
          inList(permissions.subjectId, workflows)
        )
      )
    );
  const found = new Map<string, Edges>(
    [
      ...frontierApps,
      ...workflows.map(workflowNode),
      ...triggers.map(triggerNode),
    ].map((node) => [node, []])
  );
  for (const row of [...run, ...calls]) {
    for (const edge of edgesOfGrant(row)) {
      found.get(edge.from)?.push(edge);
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
  env: Env,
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
  env: Env,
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
    depth < maxDepth &&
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
      const reached = new Set<string>([app]);
      const queue: string[] = [app];
      for (let at = queue.shift(); at !== undefined; at = queue.shift()) {
        for (const held of holds.get(at) ?? []) {
          if (!reached.has(held)) {
            reached.add(held);
            queue.push(held);
          }
        }
      }
      const unresolved = new Set<string>();
      const nodes = new Set<string>();
      for (const id of reached) {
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
const reachedThroughCalls = async (
  env: Env,
  apps: readonly AppId[]
): Promise<Map<AppId, Reach>> => {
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

/** A permission's subject as a node, by its type: none for an agent's. */
const subjectNodeOf: Partial<Record<string, (id: string) => string>> = {
  app: appNode,
  ...nodeOf,
};

/**
 * The Apps that may hold what `grant`'s subject holds once the grant
 * lands, itself if an App: every App whose walk (`reachedThroughCalls`)
 * would reach the subject, through every grant ever given and `grant`
 * itself (`edgesOfGrant`). So every App a grant widens: whatever is new
 * reaches it only through the subject. An agent's reaches none.
 *
 * The same graph walked back from the subject, a level at a time (two
 * queries each), to its end. No caps: it runs as an admin grants, not on
 * everyone's calls, and an App it left out would stay open to code Grasp
 * didn't serve (data-policy.ts). Like the walk, it follows a grant
 * revoked since: a revoked link carries nothing granted after it, so this
 * may name an App more than it needs to, never one less, and an admin
 * classifies that one again. One graph, not a second one of active
 * grants to drift from it.
 */
export const appsHolding = async (
  env: Env,
  grant: GraphGrant
): Promise<AppId[]> => {
  const subject = subjectNodeOf[grant.subjectType]?.(grant.subjectId);
  if (subject === undefined) {
    return [];
  }
  const granting = edgesOfGrant(grant);
  const holding = new Set([subject]);
  let frontier = [subject];
  while (frontier.length > 0) {
    // oxlint-disable-next-line no-await-in-loop -- one level at a time
    const found = await edgesOf(env, {
      apps: appsAmong(frontier),
      workflows: idsAfter(workflowPrefix, frontier),
      triggers: idsAfter(triggerPrefix, frontier),
    });
    const next: string[] = [];
    for (const node of frontier) {
      for (const { from, to } of [...(found.get(node) ?? []), ...granting]) {
        if (to === node && !holding.has(from)) {
          holding.add(from);
          next.push(from);
        }
      }
    }
    frontier = next;
  }
  return appsAmong(holding);
};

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
        id: workflowBindingApprovals.id,
        node: sql<string>`${workflowPrefix} || ${workflowBindingApprovals.workflowResourceId}`.as(
          "node"
        ),
      })
      .from(workflowBindingApprovals)
      .where(
        and(
          eq(workflowBindingApprovals.kind, "event"),
          inList(
            workflowBindingApprovals.workflowResourceId,
            idsAfter(workflowPrefix, nodes)
          ),
          or(
            sql`json_extract(${workflowBindingApprovals.target}, '$.source') IS NOT NULL`,
            sql`NOT EXISTS (SELECT 1 FROM ${workflowCatalogContracts} AS approved
              WHERE approved.key = ${workflowBindingApprovals.contractId}
                AND approved.fingerprint = ${workflowBindingApprovals.fingerprint}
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

/**
 * The sources each of the Apps `apps` may have read, as they are now, and
 * those of the Apps whose data they may hold through calls between Apps
 * (`reachedThroughCalls`), in a few queries whatever their number: those
 * that follow the calls, one for all their permissions, and one series of
 * pages to connect for all their connections.
 */
export const sourcesOfApps = async (
  env: Env,
  apps: readonly AppId[],
  /** The walk of `apps`, when the caller made it already (`holdingsOf`). */
  walked?: ReadonlyMap<AppId, Reach>
): Promise<Map<AppId, AppSources>> => {
  const reach =
    walked ??
    (apps.length === 0
      ? new Map<AppId, Reach>()
      : await reachedThroughCalls(env, apps));
  const all = [...new Set([...reach.values()].flatMap((of) => [...of.nodes]))];
  const sourceGrant = and(
    isNotNull(permissions.grantedAt),
    or(
      eq(permissions.objectType, "connection"),
      // A grant to read the Brain that names teams (only an App's does).
      and(eq(permissions.objectType, "platform"), isNotNull(permissions.teams))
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
    add(own.get(nodeOf[type]?.(app) ?? appNode(app)), row);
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
  const connectionIds = [
    ...new Set(
      [...granted.values()].flatMap(({ connected }) => [...connected])
    ),
  ];
  const [owners, audiences] =
    connectionIds.length === 0
      ? [[], []]
      : await Promise.all([
          connectionOwnersOf(env, connectionIds),
          audiencesRead(drizzle(env.DB)),
        ]);
  const ownerOf = new Map(owners.map((owner) => [owner.id, owner]));
  const audienceIn = new Map(
    audiences.map(({ connectionId, teamId }) => [connectionId, teamId])
  );
  return new Map(
    [...granted].map(([app, { connected, teams }]) => {
      const sources: AppSources = {
        connections: [],
        brainTeams: teams,
        unresolved: [...(reach.get(app)?.unresolved ?? [])],
        outside: [...(reach.get(app)?.nodes ?? [])].flatMap((node) =>
          (outsideOf.get(node) ?? []).map(({ id }) => id)
        ),
      };
      for (const id of connected) {
        const owner = ownerOf.get(id);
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
};

/**
 * What `app` holds, from one walk of the graph (`reachedThroughCalls`,
 * every grant ever given, both ways each carries data): the sources it
 * may have read (`sourcesOf`), and the other Apps whose data it may hold
 * through grants on workflows. What an App's Brain write is held to
 * (brain-app-writes.ts), and its users' role read with it
 * (`requireAppRole`'s `sources`). One the walk can't place, or a walk
 * past its caps, is among `sources.unresolved`.
 */
export const holdingsOf = async (
  env: Env,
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
export const sourcesOf = async (env: Env, app: AppId): Promise<AppSources> => {
  const sources = await sourcesOfApps(env, [app]);
  return sources.get(app) ?? noSources();
};

/** What an App holds, as `heldBy` finds it. */
export interface Held {
  /** Something the walk can't place, or a walk past its caps. */
  unplaced: boolean;
  /** A connection ever granted, shared ones too. */
  connection: boolean;
  /** A grant to read the Brain, ever, or a Brain read by default. */
  brain: boolean;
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
export const heldBy = async (env: Env, app: AppId): Promise<Held> => {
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
  const [[connected], [brainGrant], [read], [outside], [guest]] =
    await db.batch([
      granted(eq(permissions.objectType, "connection")),
      granted(
        and(
          eq(permissions.objectType, "platform"),
          or(
            isNotNull(permissions.teams),
            sql`EXISTS (SELECT 1 FROM json_each(${permissions.actions}) WHERE value = 'brain')`
          )
        )
      ),
      // A Brain read by default, declaring no permission to, counts exactly
      // as a grant (GRA-2218).
      db
        .select({ id: brainDefaultReads.subjectId })
        .from(brainDefaultReads)
        .where(
          or(
            and(
              eq(brainDefaultReads.subjectType, "app"),
              inList(brainDefaultReads.subjectId, reachedApps)
            ),
            and(
              eq(brainDefaultReads.subjectType, "workflow"),
              inList(brainDefaultReads.subjectId, reachedWorkflows)
            )
          )
        )
        .limit(1),
      outsideIn(db, nodes).limit(1),
      guestsIn(db, nodes).limit(1),
    ]);
  return {
    unplaced: false,
    connection: connected !== undefined,
    brain: brainGrant !== undefined || read !== undefined,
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
 * company: a connection's data, what anyone outside writes to, what a
 * guest wrote, or what the walk can't place. What a run takes from it
 * then marks the run (run-evidence.ts `markOutsideData`).
 */
export const outsideHeld = (held: Held): boolean =>
  held.unplaced || held.connection || held.outside || held.guest;

/**
 * What App `app` holds (`heldBy`), read once it answered a call: for
 * what the answer may hand on. A read before the call misses a fact
 * that lands while the App runs, such as a share with a guest whose
 * text the App's query then reads; each fact is written before what it
 * lets in, and none is ever cleared, so a read after the answer sees
 * every one the answer may hold. A failure of the walk can't undo a
 * call that ran, so it counts as what the walk can't place.
 */
export const heldOnceAnswered = async (env: Env, app: AppId): Promise<Held> => {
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
 * Whether any grant to read the Brain naming teams was ever granted, as a
 * statement to batch with others (`anyTeamGrant`): one row, or none.
 */
export const teamGrantRead = (db: DrizzleD1Database) =>
  db
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.objectType, "platform"),
        isNotNull(permissions.teams),
        isNotNull(permissions.grantedAt)
      )
    )
    .limit(1);

/**
 * Whether any grant to read the Brain naming teams was ever granted: one
 * statement, through `permissions_object_idx` (object type first), so it
 * reads only the platform's grants, a few per App. Until one is, no App
 * holds a team's content and nobody's access depends on teams.
 */
export const anyTeamGrant = async (env: Env): Promise<boolean> => {
  const granted = await teamGrantRead(drizzle(env.DB));
  return granted.length > 0;
};

/**
 * The teams whose Brain content each of `apps` may hold (`brainTeams`):
 * every team a grant to read the Brain ever named, of it or of the Apps
 * and workflows whose data it may hold through grants
 * (`reachedThroughCalls`), revoked or not; an App past the walk's caps
 * counts `unreadableTeam` while any grant names teams. For deciding its owner and admins, whom the
 * other sources don't bind (`sourcesOfApps` holds the same for everyone
 * else): no call to connect.
 */
export const brainTeamsOfApps = async (
  env: Env,
  apps: readonly AppId[],
  /** Whether any grant names teams, read already in the same check (`anyTeamGrant`). */
  teamGrant?: boolean
): Promise<Map<AppId, string[]>> => {
  // Most deployments have no team grant: then no App holds a team's
  // content, and nothing is walked.
  if (apps.length === 0 || !(teamGrant ?? (await anyTeamGrant(env)))) {
    return new Map();
  }
  const reach = await reachedThroughCalls(env, apps);
  const nodes = [
    ...new Set([...reach.values()].flatMap((of) => [...of.nodes])),
  ];
  const rows = await drizzle(env.DB)
    .select({
      type: permissions.subjectType,
      subject: permissions.subjectId,
      teams: permissions.teams,
    })
    .from(permissions)
    .where(
      and(
        isNotNull(permissions.grantedAt),
        eq(permissions.objectType, "platform"),
        isNotNull(permissions.teams),
        or(
          and(
            eq(permissions.subjectType, "app"),
            inList(permissions.subjectId, nodes.filter(isAppNode))
          ),
          and(
            eq(permissions.subjectType, "workflow"),
            inList(permissions.subjectId, idsAfter(workflowPrefix, nodes))
          )
        )
      )
    );
  const own = new Map<string, string[]>();
  for (const { type, subject, teams } of rows) {
    const node = type === "workflow" ? workflowNode(subject) : appNode(subject);
    own.set(node, [...(own.get(node) ?? []), ...teamsIn(teams)]);
  }
  // Past the walk's caps, what it holds can't be placed: closed (only
  // ever reached while some grant names teams, above).
  const cappedApps = new Set(
    apps.filter(
      (app) => reach.get(app)?.unresolved.has(sourceId("app", "*")) === true
    )
  );

  return new Map(
    apps.map((app) => {
      const capped = cappedApps.has(app) ? [unreadableTeam] : [];
      const teams = [...(reach.get(app)?.nodes ?? [app])].flatMap(
        (node) => own.get(node) ?? []
      );
      return [app, [...new Set([...teams, ...capped])]];
    })
  );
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

/**
 * Whether someone in the teams `teamIds` may read every team's Brain
 * content App `app` may hold (`brainTeamsOfApps`): what its owner and
 * admins are held to.
 */
export const mayReadBrainTeamsOf = async (
  env: Env,
  app: AppId,
  teamIds: readonly string[],
  /** Whether any grant names teams, read already in the same check (`anyTeamGrant`). */
  teamGrant?: boolean
): Promise<boolean> => {
  const teams = await brainTeamsOfApps(env, [app], teamGrant);
  return unreadableTeamsBy(teams.get(app) ?? [], { teamIds }).length === 0;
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
  { ownerUserId, audience }: SourceConnection,
  reader: Reader
): boolean => {
  if (ownerUserId !== null) {
    return ownerUserId === reader.userId;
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
 * admins' too (brain-next.ts reads as a person's teams); a shared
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
