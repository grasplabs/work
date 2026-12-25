import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import { isAdmin } from "@grasp-os/shared/roles";
import type { WorkflowResource } from "@grasp-os/shared/workflow-resources";
import {
  failedRunDays,
  handledRunDays,
  runFilterStatuses,
  runsPageSize,
  workflowErrors,
} from "@grasp-os/shared/workflows";
import type {
  LatestRun,
  ListedRun,
  RunFilterStatus,
  RunsPage,
  RunStatus,
  WorkflowSummary,
} from "@grasp-os/shared/workflows";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import type { SQL, SQLWrapper } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { alias } from "drizzle-orm/sqlite-core";
import { z } from "zod";

import type { Member } from "../auth/identity.ts";
import { servesRecordedBinding } from "../binding-approvals.ts";
import {
  bindingApprovals,
  sdkResourceBindings,
  users,
  workflowDecisions,
  workflowResourceRuns,
} from "../db/core/schema.ts";
import {
  answerableBy,
  resourceDecisionPending,
  stillOpen,
} from "../decisions/decisions.ts";
import { aiWaitsByRun } from "./admission.ts";
import {
  listOf,
  runView,
  scopeOf,
  seenBy,
  sourcesOf,
  visibleToMember,
  waits,
} from "./run-view.ts";
import type { RunScope, RunWhere } from "./run-view.ts";
import { goesOn, queuedRun, shownStatus, unended } from "./runs.ts";

// Every independent workflow a person has a role in, and their runs: the
// Workflows page, its Runs tab and the workflow view, with the runs their
// pages list them: every run for a builder, their own for a user
// (run-view.ts).
//
// A run waits when one of its decisions still takes answers, as
// answering decides it (`resourceDecisionPending`): open, not past its
// deadline, and its run going on, no cancel of it admitted. It goes on
// once someone answers it, on the decision's own page. A run that waits
// otherwise (a sleep, a decision past its deadline that it hasn't timed
// out yet) goes on by itself, and counts as running; so does one whose
// cancel was admitted, until the engine stops it.
//
// A run that goes on without a decision to wait for, while a step of it is
// held for a working AI provider key (ai-waits.ts), shows as queued
// (admission.ts, `aiWaitsByRun`), with the provider and since when. The
// Running filter lists it: it goes on by itself, not a failure.
//
// The queries are written for a D1 without statistics (a fresh one never
// has them), where SQLite picks indexes by the query's shape alone. A
// filter that must not pick an index of its own is written `+column`,
// which SQLite never looks up by an index. Waiting runs are read from the
// open decisions (`workflow_decisions_status_opened_idx`), runs that
// haven't ended by status. An admin sees every run, so their lists walk one
// index in the order they return rows and stop at a page: runs newest
// first by `workflow_resource_runs_created_idx`, failed runs by
// `workflow_resource_runs_status_ended_idx`. Anyone else may see few of all
// those runs, and one workflow may have few of them, so those lists look up
// each workflow's own page of runs (`pageOfEach`) and merge them: what they
// read grows with the workflows someone sees, and with their own runs of
// those they only use, never with everyone's runs.
// workflow-overview.test.ts checks the plans.

type Db = DrizzleD1Database;

const dayMs = 24 * 60 * 60 * 1000;

const latestRunSchema = z.object({
  id: z.string(),
  workflow: z.string(),
  status: z.enum([
    "starting",
    "running",
    "paused",
    "completed",
    "failed",
    "cancelled",
  ]),
  createdAt: z.number(),
  waits: z.number(),
});

type LatestRow = z.infer<typeof latestRunSchema>;

/**
 * Each of the workflows `workflows`' latest run of those `by` sees: any
 * run of one they build (`workflow_resource_runs_newest_idx`), their own of
 * one they use (`workflow_resource_runs_principal_idx`). One query, which
 * looks each up newest first and stops at one, so it reads one run a
 * workflow however many runs each has.
 */
const latestRuns = async (
  db: Db,
  by: Member,
  workflows: readonly WorkflowResource[],
  now: Date
): Promise<LatestRow[]> => {
  if (workflows.length === 0) {
    return [];
  }
  const wanted = JSON.stringify(
    workflows.map(({ id, role }) => [id, role === "builder" ? null : by.userId])
  );
  const runs = workflowResourceRuns;
  const rows = await db.all(sql`
    SELECT latest.id, latest.workflow_resource_id AS workflow, latest.status,
      latest.created_at AS createdAt,
      ${waits(now, sql`latest.id`)} AS waits
    FROM json_each(${wanted}) AS wanted
    INNER JOIN ${runs} AS latest ON latest.id = CASE
      WHEN wanted.value ->> 1 IS NULL THEN (
        SELECT id FROM ${runs}
        WHERE workflow_resource_id = wanted.value ->> 0
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      ) ELSE (
        SELECT id FROM ${runs}
        WHERE workflow_resource_id = wanted.value ->> 0
          AND principal_id = wanted.value ->> 1
        ORDER BY created_at DESC, id DESC
        LIMIT 1
      ) END`);
  return z.array(latestRunSchema).parse(rows);
};

/**
 * The latest runs `rows` by workflow: `waiting` while one waits for a
 * decision; one that goes on otherwise may be held for its AI provider.
 */
const latestByWorkflow = async (
  db: Db,
  rows: readonly LatestRow[]
): Promise<Map<string, LatestRun>> => {
  const queues = await aiWaitsByRun(
    db,
    rows.flatMap(({ id, status, waits: waiting }) =>
      goesOn(status) && waiting !== 1 ? [id] : []
    )
  );
  return new Map(
    rows.map((row) => {
      const status: RunStatus =
        row.waits === 1 ? "waiting" : shownStatus(row.status);
      const queue = queues.get(row.id);
      return [
        row.workflow,
        {
          id: runIdSchema.parse(row.id),
          ...(status === "running" && queue !== undefined
            ? { status: "queued" as const, ...queue }
            : { status }),
          createdAt: new Date(row.createdAt).toISOString(),
        },
      ];
    })
  );
};

/**
 * How many of the runs `scope` sees match `where`, by workflow, read
 * through the view in the order `where`'s own index gives them.
 */
const countedBy = async (
  db: Db,
  scope: RunScope,
  where: RunWhere
): Promise<Map<string, number>> => {
  const run = runView(db, scope, where, true);
  if (run === undefined) {
    return new Map();
  }
  const rows = await db
    .select({ workflow: run.workflow, count: sql<number>`count(*)` })
    .from(run)
    .groupBy(sql`${run.workflow}`);
  return new Map(rows.map(({ workflow, count }) => [workflow, count]));
};

/**
 * How many of the runs `scope` sees wait for a decision now, by workflow:
 * counted from the open decisions (`workflow_decisions_status_opened_idx`),
 * each run once, so the count reads what is open, never every run ended
 * long ago.
 */
const waitingBy = async (
  db: Db,
  scope: RunScope,
  now: Date
): Promise<Map<string, number>> => {
  const seen = seenBy(scope);
  if (seen === undefined) {
    return new Map();
  }
  const rows = await db
    .select({
      workflow: workflowResourceRuns.workflowResourceId,
      count: sql<number>`count(DISTINCT ${workflowResourceRuns.id})`,
    })
    .from(workflowDecisions)
    .innerJoin(
      workflowResourceRuns,
      eq(workflowResourceRuns.id, workflowDecisions.resourceRunId)
    )
    .where(and(resourceDecisionPending(now), seen))
    .groupBy(workflowResourceRuns.workflowResourceId);
  return new Map(rows.map(({ workflow, count }) => [workflow, count]));
};

/**
 * How many of the things the live version of each of `workflows` uses no
 * approval serves, by workflow: what core refuses its starts for
 * (binding-requests.ts lists them to admins). Each version's bindings are
 * looked up by it, so it reads only those.
 */
const unapprovedBy = async (
  db: Db,
  workflows: readonly WorkflowResource[]
): Promise<Map<string, number>> => {
  const live = JSON.stringify(
    workflows.flatMap(({ id, currentVersion }) =>
      currentVersion === null ? [] : [[id, currentVersion]]
    )
  );
  const declared = sdkResourceBindings;
  const rows = await db.all(sql`
    SELECT ${declared.resourceId} AS workflow, count(*) AS count
    FROM json_each(${live}) AS live CROSS JOIN ${declared}
    WHERE ${declared.resourceId} = live.value ->> 0
      AND ${declared.resourceVersion} = live.value ->> 1
      AND NOT EXISTS (
        SELECT 1 FROM ${bindingApprovals}
        WHERE ${servesRecordedBinding("workflow")}
      )
    GROUP BY ${declared.resourceId}`);
  return new Map(
    z
      .array(z.object({ workflow: z.string(), count: z.number() }))
      .parse(rows)
      .map(({ workflow, count }) => [workflow, count])
  );
};

/** That a run ended `status` since `since`. */
const endedSince =
  (status: "completed" | "failed", since: Date): RunWhere =>
  (run) =>
    sql`${run.status} = ${status} AND ${run.endedAt} >= ${since.getTime()}`;

/** The names of the people `ids`, by ID. */
const ownerNames = async (
  db: Db,
  ids: readonly string[]
): Promise<Map<string, string>> => {
  if (ids.length === 0) {
    return new Map();
  }
  const rows = await db
    .select({ id: users.id, name: users.name })
    .from(users)
    .where(sql`${users.id} IN ${listOf([...new Set(ids)])}`);
  return new Map(rows.map(({ id, name }) => [id, name]));
};

/**
 * Every independent workflow `by` has a role in, by name: each with its
 * owner, latest run, its runs waiting now, those failed lately, those it
 * handled this week (from the runs ended since) and what no admin approved
 * of what it uses: a fixed number of queries, whatever the number of
 * workflows.
 */
export const workflowOverview = async (
  env: Env,
  by: Member
): Promise<WorkflowSummary[]> => {
  const { workflows, scope } = await visibleToMember(env, by);
  if (workflows.length === 0) {
    return [];
  }
  const db = drizzle(env.DB);
  const now = new Date();
  const failedSince = new Date(now.getTime() - failedRunDays * dayMs);
  const handledSince = new Date(now.getTime() - handledRunDays * dayMs);
  const [latest, waiting, failed, handled, unapproved, owners] =
    await Promise.all([
      latestRuns(db, by, workflows, now),
      waitingBy(db, scope, now),
      countedBy(db, scope, endedSince("failed", failedSince)),
      countedBy(db, scope, endedSince("completed", handledSince)),
      unapprovedBy(db, workflows),
      ownerNames(
        db,
        workflows.map(({ owner }) => owner)
      ),
    ]);
  const lastRuns = await latestByWorkflow(db, latest);
  return workflows.map((workflow) => ({
    workflowId: workflowResourceIdSchema.parse(workflow.id),
    name: workflow.name,
    title: workflow.title,
    version: workflow.currentVersion,
    owner: {
      userId: workflow.owner,
      name: owners.get(workflow.owner) ?? null,
    },
    lastRun: lastRuns.get(workflow.id) ?? null,
    waiting: waiting.get(workflow.id) ?? 0,
    failed: failed.get(workflow.id) ?? 0,
    handled: handled.get(workflow.id) ?? 0,
    unapproved: unapproved.get(workflow.id) ?? 0,
  }));
};

/** The groups a list without a status reads, in their order. */
const runGroups = ["waiting", "failed", "rest"] as const;

/** Where a page ended: its last run's group, and its place in that group's order. */
const placeSchema = z.tuple([z.enum(runGroups), z.int(), z.string()]);
type Place = z.infer<typeof placeSchema>;

const runFilterSchema = z
  .strictObject({
    status: z.enum(runFilterStatuses).optional(),
    workflow: z.string().optional(),
    after: z
      .string()
      .transform((text, context) => {
        try {
          return placeSchema.parse(JSON.parse(text));
        } catch {
          context.addIssue({ code: "custom", message: "Not a page's `next`" });
          return z.NEVER;
        }
      })
      .optional(),
  })
  .optional();

/** One more than a page: whether there are more tells itself. */
const pageAndOne = runsPageSize + 1;

const runs = workflowResourceRuns;
const listedColumns = {
  id: runs.id,
  workflowResourceId: runs.workflowResourceId,
  principalId: runs.principalId,
  version: runs.version,
  status: runs.status,
  createdAt: runs.createdAt,
  endedAt: runs.endedAt,
};

/** What a listed run comes with: its group, and what that group is ordered by. */
const placed = (
  group: Place[0],
  at: SQLWrapper,
  id: typeof runs.id | typeof workflowDecisions.id
) => ({
  group: sql<Place[0]>`${group}`.as("run_group"),
  at: sql<number>`${at}`.as("place_at"),
  key: sql<string>`${id}`.as("place_id"),
});

/** That a row of `group` comes after `after`, newest first by `at`, then `id`. */
const past = (
  after: Place | undefined,
  group: Place[0],
  at: SQLWrapper,
  id: SQLWrapper
): SQL | undefined => {
  if (after === undefined) {
    return undefined;
  }
  const [last, lastAt, lastId] = after;
  if (last === group) {
    return sql`(${at}, ${id}) < (${lastAt}, ${lastId})`;
  }
  return runGroups.indexOf(last) > runGroups.indexOf(group)
    ? sql`0`
    : undefined;
};

/** Read each waiting run once, by its latest open decision. */
const waitingRuns = (
  db: Db,
  seen: SQL,
  now: Date,
  after: Place | undefined
) => {
  const later = alias(workflowDecisions, "later");
  return db
    .select({
      ...listedColumns,
      ...placed("waiting", workflowDecisions.openedAt, workflowDecisions.id),
    })
    .from(workflowDecisions)
    .innerJoin(
      workflowResourceRuns,
      eq(workflowResourceRuns.id, workflowDecisions.resourceRunId)
    )
    .where(
      and(
        resourceDecisionPending(now),
        seen,
        past(
          after,
          "waiting",
          workflowDecisions.openedAt,
          workflowDecisions.id
        ),
        // Its latest open decision alone, so each run comes once: of the
        // same run, so pending as it is once it is open. By the index
        // named, as `waits` reads a run's decisions.
        sql`NOT EXISTS (
          SELECT 1 FROM ${workflowDecisions} AS ${later}
            INDEXED BY workflow_decisions_resource_run_step_idx
          WHERE ${later.resourceRunId} = ${workflowDecisions.resourceRunId}
            AND ${stillOpen(later, now)}
            AND (${later.openedAt}, ${later.id})
              > (${workflowDecisions.openedAt}, ${workflowDecisions.id})
        )`
      )
    )
    .orderBy(desc(workflowDecisions.openedAt), desc(workflowDecisions.id))
    .limit(pageAndOne);
};

/**
 * The IDs `page` finds in each of `workflows`, as one select: `page` reads
 * the runs of one workflow, `wanted.value`, and stops at a page.
 */
const pageOfEach = (workflows: readonly string[], page: SQLWrapper): SQL =>
  sql`SELECT found.id FROM json_each(${JSON.stringify(workflows)}) AS wanted
    CROSS JOIN ${runs} AS found ON found.id IN ${page}`;

/**
 * A status filter reads one group. Without a filter, read waiting runs,
 * failures and the rest in one D1 transaction so a run changing groups
 * cannot be skipped or repeated within a page. `everyones` is whether
 * `scope` holds every workflow there is.
 */
const listedRuns = async (
  db: Db,
  scope: RunScope,
  now: Date,
  everyones: boolean,
  { status, after }: { status?: RunFilterStatus; after?: Place }
) => {
  const seen = seenBy(scope);
  if (seen === undefined) {
    return [];
  }
  const page = (
    where: SQL,
    group: "failed" | "rest" = "rest",
    at: SQLWrapper = runs.createdAt
  ) => {
    const listed = db
      .select({ ...listedColumns, ...placed(group, at, runs.id) })
      .from(runs);
    const onward = past(after, group, at, runs.id);
    if (everyones) {
      return listed
        .where(and(seen, where, onward))
        .orderBy(desc(at), desc(runs.id))
        .limit(pageAndOne);
    }
    const ofOne = (whose: SQL | undefined, matching: SQL) =>
      db
        .select({ id: runs.id })
        .from(runs)
        .where(
          and(
            sql`${runs.workflowResourceId} = wanted.value`,
            whose,
            matching,
            onward
          )
        )
        .orderBy(desc(at), desc(runs.id))
        .limit(pageAndOne);
    return listed
      .where(
        sql`${runs.id} IN (${pageOfEach(scope.workflows, ofOne(undefined, where))}
          UNION ALL ${pageOfEach(
            scope.ownWorkflows,
            // The person's own, by them: never a colleague's by status.
            ofOne(eq(runs.principalId, scope.principal), sql`+(${where})`)
          )})`
      )
      .orderBy(sql`+${at} DESC`, desc(runs.id))
      .limit(pageAndOne);
  };
  const waiting = waitingRuns(db, seen, now, after);
  const failed = page(sql`${runs.status} = 'failed'`, "failed", runs.endedAt);
  if (status === "waiting") {
    return await waiting;
  }
  if (status === "failed") {
    return await failed;
  }
  if (status === "running") {
    // Found by status (or, of a workflow they only use, among the person's
    // own), not in a walk of the newest: few runs go on.
    return await page(
      sql`${runs.status} IN ${listOf(unended)} AND NOT ${waits(now)}`,
      "rest",
      sql`+${runs.createdAt}`
    );
  }
  if (status === "done") {
    return await page(sql`+${runs.status} IN ('completed', 'cancelled')`);
  }
  const rest = page(sql`+${runs.status} <> 'failed' AND NOT ${waits(now)}`);
  const groups = await db.batch([waiting, failed, rest]);
  return groups.flat();
};

/**
 * For each of the runs `runIds`, the latest of its open decisions `by` may
 * answer now (`answerableBy`), if any: one read of their decisions by run
 * (`workflow_decisions_resource_run_step_idx`), its status unary-plussed
 * off the organization-wide status index.
 */
const answerableDecisions = async (
  env: Env,
  db: Db,
  by: Member,
  runIds: readonly string[],
  now: Date
): Promise<Map<string, string>> => {
  if (runIds.length === 0) {
    return new Map();
  }
  const open = await db
    .select({
      id: workflowDecisions.id,
      runId: workflowDecisions.resourceRunId,
      deciders: workflowDecisions.deciders,
    })
    .from(workflowDecisions)
    .where(
      and(
        sql`${workflowDecisions.resourceRunId} IN ${listOf(runIds)}`,
        sql`+${workflowDecisions.status} = 'open'`,
        gt(workflowDecisions.expiresAt, now)
      )
    )
    .orderBy(desc(workflowDecisions.openedAt), desc(workflowDecisions.id));
  const answerable = await answerableBy(env, by, open);
  const byRun = new Map<string, string>();
  for (const { id, runId } of open) {
    if (runId !== null && answerable.has(id) && !byRun.has(runId)) {
      byRun.set(runId, id);
    }
  }
  return byRun;
};

/**
 * Runs `by` can see, as `input` (a `RunFilter`) narrows them: waiting
 * first, then failed (latest ended first), then the rest, newest first;
 * at most a page, and what lists the ones after it. A run waiting for a decision
 * says so (`waiting`), with the decision when `by` may answer it now.
 */
export const listAllRuns = async (
  env: Env,
  by: Member,
  input?: unknown
): Promise<RunsPage> => {
  const parsed = runFilterSchema.safeParse(input);
  if (!parsed.success) {
    throw workflowErrors.create("workflow.invalid");
  }
  const { workflow, ...filter } = parsed.data ?? {};
  const visible = await visibleToMember(env, by);
  const workflows =
    workflow === undefined
      ? visible.workflows
      : visible.workflows.filter(({ id }) => id === workflow);
  const scope = scopeOf(by, workflows);
  const names = new Map(workflows.map(({ id, name }) => [id, name]));
  const db = drizzle(env.DB);
  const now = new Date();
  const matched = await listedRuns(
    db,
    scope,
    now,
    workflow === undefined && isAdmin(by.role),
    filter
  );
  const found = matched.slice(0, runsPageSize);
  const last = matched.length > runsPageSize ? found.at(-1) : undefined;
  const waitingIds = found.flatMap((row) =>
    row.group === "waiting" ? [row.id] : []
  );
  const [answering, queues, sources] = await Promise.all([
    answerableDecisions(env, db, by, waitingIds, now),
    // A run waiting for a decision says so; one that goes on otherwise
    // may be held for its AI provider.
    aiWaitsByRun(
      db,
      found.flatMap((row) => (goesOn(row.status) ? [row.id] : []))
    ),
    sourcesOf(
      db,
      found.map(({ id }) => id)
    ),
  ]);
  return {
    runs: found.map((row): ListedRun => {
      const waiting = row.group === "waiting";
      const listed: ListedRun = {
        id: runIdSchema.parse(row.id),
        workflowId: workflowResourceIdSchema.parse(row.workflowResourceId),
        name: names.get(row.workflowResourceId) ?? "",
        version: row.version,
        startedBy: { type: "person", userId: row.principalId },
        source: sources.get(row.id) ?? "trigger",
        status: waiting ? "waiting" : shownStatus(row.status),
        createdAt: row.createdAt.toISOString(),
        endedAt: row.endedAt?.toISOString() ?? null,
      };
      // Only a run that waits links its decision: one whose cancel was
      // admitted takes no answer, whatever the decision's row says.
      const answered = waiting ? answering.get(row.id) : undefined;
      const withDecision =
        answered === undefined ? listed : { ...listed, decision: answered };
      return waiting
        ? withDecision
        : queuedRun(withDecision, queues.get(row.id));
    }),
    next:
      last === undefined
        ? null
        : JSON.stringify([last.group, last.at, last.key] satisfies Place),
  };
};
