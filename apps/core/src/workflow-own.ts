import { isAdmin } from "@grasp-os/shared/roles";
import { workflowOwnListed } from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowActivity,
  WorkflowFile,
} from "@grasp-os/shared/workflow-resources";
import { and, desc, eq, gt, isNull, isNotNull, lt, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import type { Acting } from "./auth/identity.ts";
import { ofSubject } from "./binding-approvals.ts";
import {
  bindingApprovals,
  workflowResourceRuns,
  workflowResourceVersions,
  workflowRunFiles,
  workflowStartReceipts,
} from "./db/core/schema.ts";
import { requireWorkflowRole } from "./workflow-resources.ts";
import { runsEvidence } from "./workflows/resource-reads.ts";
import type { EvidenceState } from "./workflows/resource-reads.ts";
import { retentionCutoff } from "./workflows/retention.ts";

// A workflow's own files and activity (GRA-515), for its page: the files
// its runs wrote, and what happened to it. Reads only, nothing audited, as
// reading the workflow's runs and versions isn't. From the threat model:
//
// - Someone with no role in the workflow learning of it: every read
//   starts from `requireWorkflowRole`, which answers one they have no role
//   in as one that doesn't exist.
// - A run's results reaching someone it didn't act for: a run's files can
//   hold what it read for its person, so they are listed as its results
//   are shown (`resourceRunFor`): to that person and the organization's
//   admins. A listing is what a file is, never its bytes: nothing serves
//   those outside the run itself (workflows/run-files.ts). Nor of a run
//   that may no longer read what it read (a source erased, a memory a
//   person's erasure took: GRA-1985): its files are left out, as its
//   result is withheld. Runs in
//   the activity are as `listResourceRuns` shows them: every one to the
//   workflow's builders, a user's own to a user.

/** The most files and activity entries a read answers: the newest. */
const pageSize = workflowOwnListed;

/**
 * The files workflow `id`'s runs wrote, newest first, of the runs `by` may
 * see the results of, and only while each run may still read what it
 * read (resource-reads.ts `runsEvidence`, GRA-1985): a withheld run's
 * files are left out and the page filled past them, so it answers as if
 * that run wrote none, each run checked once.
 */
export const workflowFiles = async (
  env: Env,
  by: Acting,
  id: unknown,
  now?: number
): Promise<WorkflowFile[]> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const files = workflowRunFiles;
  const runs = workflowResourceRuns;
  const db = drizzle(env.DB);
  const cutoff = retentionCutoff(now);
  /** A page of the files after `after` (by when finished, then ID), newest first. */
  const pageAfter = async (after?: { at: Date; id: string }) =>
    await db
      .select({
        id: files.id,
        runId: files.runId,
        principalId: runs.principalId,
        name: files.name,
        type: files.type,
        size: files.size,
        finishedAt: files.finishedAt,
      })
      .from(files)
      .innerJoin(
        runs,
        and(
          eq(runs.id, files.runId),
          eq(runs.workflowResourceId, files.workflowResourceId)
        )
      )
      .innerJoin(workflowStartReceipts, eq(workflowStartReceipts.id, runs.id))
      .where(
        and(
          eq(files.workflowResourceId, workflow.id),
          eq(files.state, "done"),
          isNotNull(files.finishedAt),
          isNull(workflowStartReceipts.detailsRemovedAt),
          or(isNull(runs.endedAt), gt(runs.endedAt, cutoff)),
          // A run's results: its person's and admins' (`resourceRunFor`).
          isAdmin(by.role) ? undefined : eq(runs.principalId, by.userId),
          after === undefined
            ? undefined
            : or(
                lt(files.finishedAt, after.at),
                and(eq(files.finishedAt, after.at), lt(files.id, after.id))
              )
        )
      )
      .orderBy(desc(files.finishedAt), desc(files.id))
      .limit(pageSize);
  const evidence = new Map<string, EvidenceState>();
  const listed: WorkflowFile[] = [];
  let after: { at: Date; id: string } | undefined;
  while (listed.length < pageSize) {
    // oxlint-disable-next-line no-await-in-loop -- a page at a time, as filled
    const rows = await pageAfter(after);
    const pending = rows.filter(({ runId }) => !evidence.has(runId));
    if (pending.length > 0) {
      // runsEvidence deduplicates runs within the page.
      // oxlint-disable-next-line no-await-in-loop -- fill past refused runs a page at a time
      const states = await runsEvidence(
        env,
        pending.map(({ runId, principalId }) => ({
          runId,
          workflowId: workflow.id,
          principal: principalId,
        }))
      );
      for (const [runId, state] of states) {
        evidence.set(runId, state);
      }
    }
    for (const row of rows) {
      if (listed.length === pageSize) {
        return listed;
      }
      const state = evidence.get(row.runId);
      if (state === undefined || state === "unchecked") {
        throw new Error("Could not verify workflow file access.");
      }
      if (row.finishedAt !== null && state === "holds") {
        listed.push({
          id: row.id,
          runId: row.runId,
          name: row.name,
          type: row.type,
          size: row.size,
          writtenAt: row.finishedAt.toISOString(),
        });
      }
    }
    const last = rows.at(-1);
    if (
      rows.length < pageSize ||
      last === undefined ||
      last.finishedAt === null
    ) {
      break;
    }
    after = { at: last.finishedAt, id: last.id };
  }
  return listed;
};

/** What happened to workflow `id`, newest first, as `by` may see it. */
export const workflowActivity = async (
  env: Env,
  by: Acting,
  id: unknown
): Promise<WorkflowActivity[]> => {
  const workflow = await requireWorkflowRole(env, by, id, "user");
  const db = drizzle(env.DB);
  const approvals = bindingApprovals;
  const runs = workflowResourceRuns;
  const binding = {
    alias: approvals.alias,
    bindingKind: approvals.kind,
    version: approvals.reviewedVersion,
  };
  const subject = ofSubject({ type: "workflow", id: workflow.id });
  const [versions, approved, revoked, runRows] = await db.batch([
    db
      .select({
        version: workflowResourceVersions.version,
        by: workflowResourceVersions.authorId,
        at: workflowResourceVersions.createdAt,
      })
      .from(workflowResourceVersions)
      .where(eq(workflowResourceVersions.workflowResourceId, workflow.id))
      .orderBy(
        desc(workflowResourceVersions.createdAt),
        desc(workflowResourceVersions.version)
      )
      .limit(pageSize),
    db
      .select({
        ...binding,
        at: approvals.approvedAt,
        by: approvals.approvedBy,
      })
      .from(approvals)
      .where(subject)
      .orderBy(desc(approvals.approvedAt), desc(approvals.id))
      .limit(pageSize),
    db
      .select({ ...binding, at: approvals.revokedAt, by: approvals.revokedBy })
      .from(approvals)
      .where(
        and(
          subject,
          isNotNull(approvals.revokedAt),
          isNotNull(approvals.revokedBy)
        )
      )
      .orderBy(desc(approvals.revokedAt), desc(approvals.id))
      .limit(pageSize),
    db
      .select({
        id: runs.id,
        version: runs.version,
        principal: runs.principalId,
        status: runs.status,
        createdAt: runs.createdAt,
        endedAt: runs.endedAt,
      })
      .from(runs)
      .where(
        and(
          eq(runs.workflowResourceId, workflow.id),
          // As `listResourceRuns` shows them.
          workflow.role === "builder"
            ? undefined
            : eq(runs.principalId, by.userId)
        )
      )
      .orderBy(
        desc(sql`coalesce(${runs.endedAt}, ${runs.createdAt})`),
        desc(runs.id)
      )
      .limit(pageSize),
  ]);
  const entries: WorkflowActivity[] = [
    ...versions.map((row): WorkflowActivity => ({
      kind: "version",
      at: row.at.toISOString(),
      by: row.by,
      version: row.version,
    })),
    ...approved.map((row): WorkflowActivity => ({
      ...row,
      kind: "binding",
      change: "approved",
      at: row.at.toISOString(),
    })),
    ...revoked.flatMap((row): WorkflowActivity[] =>
      row.at === null || row.by === null
        ? []
        : [
            {
              ...row,
              kind: "binding",
              change: "revoked",
              at: row.at.toISOString(),
              by: row.by,
            },
          ]
    ),
    ...runRows.flatMap((row): WorkflowActivity[] => {
      const run = {
        kind: "run",
        runId: row.id,
        principal: row.principal,
        version: row.version,
        status: row.status,
      } as const;
      return [
        { ...run, at: row.createdAt.toISOString(), change: "started" },
        ...(row.endedAt === null
          ? []
          : [
              {
                ...run,
                at: row.endedAt.toISOString(),
                change: "ended" as const,
              },
            ]),
      ];
    }),
  ];
  return entries
    .toSorted((one, other) => other.at.localeCompare(one.at))
    .slice(0, pageSize);
};
