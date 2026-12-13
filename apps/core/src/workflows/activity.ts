import {
  runActivityQuerySchema,
  workflowErrors,
} from "@grasp-os/shared/workflows";
import type { RunActivity } from "@grasp-os/shared/workflows";
import { count, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Member } from "../auth/identity.ts";
import { runView, visibleToMember } from "./run-view.ts";
import type { RunScope } from "./run-view.ts";

const dayMs = 24 * 60 * 60 * 1000;

/**
 * The Runs tab counts visible starts. Grasp's admin counts all starts. A run
 * that failed on Tuesday after starting on Monday counts against Monday.
 * Read just the window through workflow_resource_runs_newest_idx.
 */
export const activityOf = async (
  env: Env,
  scope: RunScope,
  input?: unknown,
  now = new Date()
): Promise<RunActivity> => {
  const parsed = runActivityQuerySchema.safeParse(input);
  if (!parsed.success) {
    throw workflowErrors.create("workflow.invalid");
  }
  const first = Math.floor(now.getTime() / dayMs) - parsed.data.days + 1;
  const days = Array.from({ length: parsed.data.days }, (_, index) => ({
    day: new Date((first + index) * dayMs).toISOString().slice(0, 10),
    completed: 0,
    failed: 0,
  }));
  const db = drizzle(env.DB);
  const run = runView(
    db,
    scope,
    (columns) =>
      sql`${columns.createdAt} >= ${first * dayMs} AND ${columns.createdAt} <= ${now.getTime()}`
  );
  if (run === undefined) {
    return { days, runs: { total: 0 } };
  }
  // Divide by an integer literal. D1 binds a number as a real, which
  // would group by fractions of a day.
  const day = sql<number>`${run.createdAt} / ${sql.raw(String(dayMs))}`;
  const rows = await db
    .select({
      day,
      total: count(),
      completed: sql<number>`count(*) FILTER (WHERE ${run.status} = 'completed')`,
      failed: sql<number>`count(*) FILTER (WHERE ${run.status} = 'failed')`,
    })
    .from(run)
    .groupBy(day);
  let total = 0;
  for (const row of rows) {
    const entry = days[row.day - first];
    if (entry !== undefined) {
      entry.completed = row.completed;
      entry.failed = row.failed;
    }
    total += row.total;
  }
  return { days, runs: { total } };
};

export const runActivity = async (
  env: Env,
  by: Member,
  input?: unknown,
  now = new Date()
): Promise<RunActivity> => {
  const { scope } = await visibleToMember(env, by);
  return await activityOf(env, scope, input, now);
};
