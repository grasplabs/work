import type { AuditActor, AuditEntry } from "@grasp-os/shared/audit";
import { dependencyErrors, packageKey } from "@grasp-os/shared/dependencies";
import type {
  DependencyFinding,
  DependencySubject,
} from "@grasp-os/shared/dependencies";
import { graspLockSchema } from "@grasp-os/shared/packages";
import type { GraspLock } from "@grasp-os/shared/packages";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { z } from "zod";

import { auditedBatch, outboxed, outboxedIfChanged } from "../audit-outbox.ts";
import type { OutboxEnv } from "../audit-outbox.ts";
import { dependencyRequests, sdkReleaseManifests } from "../db/core/schema.ts";
import type { MalwareFound } from "./malware.ts";

// The requests and approvals as builds, loads and the clock read them,
// and the refusal of known malware they share: apart from asking and
// deciding (requests.ts), which read who someone is, so a build reads an
// approval without reaching the App registry.

/** That a row of `dependency_requests` is `subject`'s, as SQL. */
export const ofSubject = (subject: DependencySubject): SQL =>
  and(
    eq(dependencyRequests.subjectType, subject.type),
    eq(dependencyRequests.subjectId, subject.id)
  ) ?? sql`0`;

/** What the audit log names a subject as, as every other event of an App does. */
export const auditTargetOf = (
  subject: DependencySubject
): { type: "app"; id: string } => ({ type: "app", id: subject.id });

type Row = typeof dependencyRequests.$inferSelect;

/** What a request keeps of its review, as JSON in `snapshot`. */
const snapshotSchema = z.object({
  lock: graspLockSchema,
  findings: z.array(z.custom<DependencyFinding>()),
  /** The packages it takes out of the subject's approved set, by name. */
  removed: z.array(z.string()),
});

export const snapshotOf = (row: Pick<Row, "snapshot">) =>
  snapshotSchema.parse(JSON.parse(row.snapshot));

/** The audit entry of something that happened to a request: identifiers only. */
export const requestEntry = (
  actor: AuditActor,
  action: string,
  row: Pick<Row, "id" | "subjectType" | "subjectId" | "graphHash" | "packages">,
  detail: Record<string, string | number | boolean | null> = {}
): AuditEntry => ({
  actor,
  action: `dependency.${action}`,
  target: { type: "dependency_request", id: row.id },
  detail: {
    [row.subjectType]: row.subjectId,
    graphHash: row.graphHash,
    packages: row.packages,
    ...detail,
  },
});

/**
 * The statuses of an approval still in force for what was built on it: the
 * subject's one current approval (`approved`), and one a later approval
 * of the subject replaced (`retired`), which a release built before
 * keeps running on. Only the current approval is proposed against or
 * built; malware revokes both.
 */
export const inForce = ["approved", "retired"] as const;

/**
 * The statements that withdraw `subject`'s approvals once it is gone (an
 * App removed, as `gone` says when they run), for a
 * batch that does that: what is in force is revoked, so the clock stops
 * scanning it and nothing of it is served, audited by `actor`; a request
 * still waiting goes, as nobody can decide it now.
 */
export const withdrawnWith = (
  db: DrizzleD1Database,
  actor: AuditActor,
  subject: DependencySubject,
  gone: SQL,
  at: Date
) =>
  [
    db
      .update(dependencyRequests)
      .set({
        status: "revoked",
        endedAt: at,
        endedReason: "Withdrawn: the App was removed.",
      })
      .where(
        and(
          ofSubject(subject),
          inArray(dependencyRequests.status, [...inForce]),
          gone
        )
      ),
    outboxedIfChanged(db, {
      actor,
      action: "dependency.withdrawn",
      target: auditTargetOf(subject),
      detail: { [subject.type]: subject.id },
    }),
    db
      .delete(dependencyRequests)
      .where(
        and(ofSubject(subject), eq(dependencyRequests.status, "pending"), gone)
      ),
  ] as const;

/**
 * The statements that withdraw App `app`'s replaced approvals no kept
 * release runs on any more (none of its releases records their graph,
 * in its server modules or its pages: `package_graphs`; one sealed before
 * that was recorded keeps every graph), for the batch of release retention that
 * deletes a release: the clock then scans only what can still run.
 * Audited by core.
 */
export const unusedRetiredWithdrawn = (
  db: DrizzleD1Database,
  app: string,
  at: Date
) =>
  [
    db
      .update(dependencyRequests)
      .set({
        status: "revoked",
        endedAt: at,
        endedReason: "Withdrawn: no kept release runs on it.",
      })
      .where(
        and(
          ofSubject({ type: "app", id: app }),
          eq(dependencyRequests.status, "retired"),
          sql`NOT EXISTS (SELECT 1 FROM sdk_release_manifests AS kept
            WHERE kept.app_id = ${app}
              AND (kept.package_graphs IS NULL
                OR EXISTS (SELECT 1 FROM json_each(kept.package_graphs) AS graph
                  WHERE graph.value = ${dependencyRequests.graphHash})))`
        )
      ),
    outboxedIfChanged(db, {
      actor: { type: "system" },
      action: "dependency.withdrawn",
      target: auditTargetOf({ type: "app", id: app }),
      detail: { app, reason: "unused" },
    }),
  ] as const;

/** The request of `subject` in `status`, newest decision first, if any. */
export const latest = async (
  env: Pick<Env, "DB">,
  subject: DependencySubject,
  status: Row["status"],
  graphHash?: string
): Promise<Row | undefined> =>
  await drizzle(env.DB)
    .select()
    .from(dependencyRequests)
    .where(
      and(
        ofSubject(subject),
        eq(dependencyRequests.status, status),
        graphHash === undefined
          ? undefined
          : eq(dependencyRequests.graphHash, graphHash)
      )
    )
    .orderBy(desc(dependencyRequests.decidedAt))
    .limit(1)
    .get();

/** Most findings one malware refusal audits, each as its own event. */
const malwareAuditedMax = 25;

/**
 * The audit entries of a refusal of `found` as known malware for
 * `subject`, `at` a resolve, an approval or the clock's rescan, or at a
 * resolve that left out the types-only packages it found (`types`, the
 * request going on without them): one per package and report, the first
 * {@link malwareAuditedMax}.
 */
export const malwareEntries = (
  actor: AuditActor,
  subject: DependencySubject,
  found: readonly MalwareFound[],
  at: "resolve" | "approval" | "rescan" | "types"
): AuditEntry[] =>
  found.slice(0, malwareAuditedMax).map((malware) => ({
    actor,
    action: "dependency.malware_refused",
    target: auditTargetOf(subject),
    detail: {
      [subject.type]: subject.id,
      package: malware.package.name,
      version: malware.package.version,
      advisory: malware.advisory,
      found: found.length,
      at,
    },
  }));

/**
 * Audits `found`, known malware among the types-only packages of a lock
 * `subject` asked for, which the resolve leaves out (`malwareEntries`
 * `types`): they never run, so the request goes on without them, the
 * packages they typed typed loosely.
 */
export const auditTypesMalware = async (
  env: OutboxEnv & Pick<Env, "DB">,
  actor: AuditActor,
  subject: DependencySubject,
  found: readonly [MalwareFound, ...MalwareFound[]]
): Promise<void> => {
  const db = drizzle(env.DB);
  const [first, ...rest] = malwareEntries(actor, subject, found, "types").map(
    (entry) => outboxed(db, entry)
  );
  if (first !== undefined) {
    await auditedBatch(env, db, [first, ...rest]);
  }
};

/**
 * Refuses `found` as known malware for `subject` (Nick's decision of
 * 2026-10-19: confirmed malware is refused, every other finding warns),
 * audited first. No approval can admit it.
 */
export const refuseMalware = async (
  env: OutboxEnv & Pick<Env, "DB">,
  actor: AuditActor,
  subject: DependencySubject,
  found: readonly [MalwareFound, ...MalwareFound[]],
  at: "resolve" | "approval"
): Promise<never> => {
  const db = drizzle(env.DB);
  const [first, ...rest] = malwareEntries(actor, subject, found, at).map(
    (entry) => outboxed(db, entry)
  );
  if (first !== undefined) {
    await auditedBatch(env, db, [first, ...rest]);
  }
  throw dependencyErrors.create("dependency.malware", {
    packages: found.map(
      (malware) => `${packageKey(malware.package)} (${malware.advisory})`
    ),
  });
};

/**
 * When `row`'s graph was last found clean of malware: at its last rescan
 * (rescan.ts), or, before any, as it was approved, which scans it first
 * (requests.ts `refuseKnownMalware`). Undefined for a row never approved.
 */
export const lastCleanScan = (
  row: Pick<Row, "malwareCheckedAt" | "decidedAt">
): Date | undefined => row.malwareCheckedAt ?? row.decidedAt ?? undefined;

/**
 * The lock of `subject`'s graph `graphHash` while it is the subject's
 * current approval, that approval and when it was last found clean
 * (`lastCleanScan`): the one way to a graph's packages for a build or an
 * export. `dependency.revoked` for a graph core revoked;
 * `dependency.approval_required` for anything else, one a later approval
 * replaced too.
 */
export const approvedLock = async (
  env: Pick<Env, "DB">,
  subject: DependencySubject,
  graphHash: string
): Promise<{
  approval: string;
  lock: GraspLock;
  scannedAt: Date | undefined;
}> => {
  const row = await latest(env, subject, "approved", graphHash);
  if (row) {
    return {
      approval: row.id,
      lock: snapshotOf(row).lock,
      scannedAt: lastCleanScan(row),
    };
  }
  const revoked = await latest(env, subject, "revoked", graphHash);
  throw dependencyErrors.create(
    revoked ? "dependency.revoked" : "dependency.approval_required"
  );
};

/**
 * The lock of `subject`'s current approval, if any: what a new request
 * adds to, or takes packages out of.
 */
export const latestApprovedLock = async (
  env: Pick<Env, "DB">,
  subject: DependencySubject
): Promise<GraspLock | undefined> => {
  const approved = await latest(env, subject, "approved");
  return approved === undefined ? undefined : snapshotOf(approved).lock;
};

/** The graph of `subject`'s current approval, if any. */
export const latestApproval = async (
  env: Pick<Env, "DB">,
  subject: DependencySubject
): Promise<string | undefined> => {
  const approved = await latest(env, subject, "approved");
  return approved?.graphHash;
};

/** The rows `releaseGraphsRevokedRead` reads from: each release's graphs. */
const revokedGraphsFrom = sql`${sdkReleaseManifests}, json_each(${sdkReleaseManifests.packageGraphs}) AS graph`;

/** The one test of a graph of `app`'s `version` no longer in force, over `revokedGraphsFrom`. */
const revokedGraphOf = (app: string, version: number | SQL): SQL =>
  sql`${sdkReleaseManifests.appId} = ${app} AND ${sdkReleaseManifests.version} = ${version} AND NOT EXISTS (SELECT 1 FROM ${dependencyRequests} WHERE ${dependencyRequests.graphHash} = graph.value AND ${inArray(dependencyRequests.status, [...inForce])})`;

/**
 * The package graphs release `version` of `app` records (`package_graphs`,
 * its server's and its pages') that are no longer in force for anyone
 * (`inForce`): revoked as malware since (rescan.ts), as a statement for
 * the caller's batch. None while every one is in force: a release loads
 * only then, decided this one way wherever it is loaded or gated. One
 * sealed before graphs were recorded bundles none and records none.
 * `version` may be SQL, as an App's current version is read by the batch
 * itself.
 */
export const releaseGraphsRevokedRead = (
  db: DrizzleD1Database,
  app: string,
  version: number | SQL
) =>
  db
    .select({ graphHash: sql<string>`graph.value` })
    .from(revokedGraphsFrom)
    .where(revokedGraphOf(app, version));

/**
 * Refuses a release one of whose package graphs `releaseGraphsRevokedRead`
 * read as no longer in force (`dependency.revoked`): revoked as malware
 * since, so it loads none of them. Every path that loads, runs, migrates
 * or makes a release current decides on it: a load (app-releases.ts `releaseFrom`), a
 * read-back (`readBackRelease`), and making it current (apps.ts
 * `requireRunnableRelease`, and `releaseGraphsInForceSql` in the
 * statement).
 */
export const requireGraphsInForce = (revoked: readonly unknown[]): void => {
  if (revoked.length > 0) {
    throw dependencyErrors.create("dependency.revoked");
  }
};

/**
 * Holds while every package graph release `version` of `app` records is
 * in force, as the statement runs: `releaseGraphsRevokedRead`'s test, for
 * a statement that makes the release current, so a revocation never lands
 * between a check and the change.
 */
export const releaseGraphsInForceSql = (
  app: string,
  version: number | SQL
): SQL =>
  sql`NOT EXISTS (SELECT 1 FROM ${revokedGraphsFrom} WHERE ${revokedGraphOf(app, version)})`;

/**
 * Whether any of `graphs`, the approved package graphs a build of a draft
 * or a release's pages import (their builds' `packageGraph`),
 * is no longer in force for anyone (`inForce`), read now in one
 * statement. Nothing of such a build is served, loaded or handed to a
 * frame: checked at every use, never only when the revocation is told.
 */
export const bundlesRevoked = async (
  env: Env,
  graphs: Iterable<string>
): Promise<boolean> => {
  const bundled = [...graphs];
  if (bundled.length === 0) {
    return false;
  }
  const inForceNow = await drizzle(env.DB)
    .selectDistinct({ graphHash: dependencyRequests.graphHash })
    .from(dependencyRequests)
    .where(
      and(
        inArray(dependencyRequests.graphHash, bundled),
        inArray(dependencyRequests.status, [...inForce])
      )
    )
    .all();
  const held = new Set(inForceNow.map(({ graphHash }) => graphHash));
  return bundled.some((graph) => !held.has(graph));
};
