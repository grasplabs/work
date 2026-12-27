import type { AuditActor } from "@grasp-os/shared/audit";
import { createAuditEvent } from "@grasp-os/shared/audit";
import type { DependencySubject } from "@grasp-os/shared/dependencies";
import { packageKey } from "@grasp-os/shared/dependencies";
import { errorFields, log } from "@grasp-os/shared/log";
import { packageErrors } from "@grasp-os/shared/packages";
import { waitUntil } from "cloudflare:workers";
import { and, asc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { preparePreview } from "../apps/drafts/drafts.ts";
import {
  auditedBatch,
  outboxedEventWhere,
  storedEvent,
} from "../audit/outbox.ts";
import {
  apps,
  dependencyRequests,
  sdkReleaseManifests,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { packageNoticed } from "../organization/notifications.ts";
import { revocationsOf, tellKept } from "../permissions/access-revocations.ts";
import {
  inForce,
  malwareEntries,
  requestEntry,
  snapshotOf,
} from "./approvals.ts";
import { scanPackages } from "./malware.ts";
import { buildersOf } from "./subjects.ts";

// Approvals in force (`inForce`: current, or replaced but still what an
// older release runs on) scanned again on core's clock (clock/clock.ts): each
// at most every `rescanMs`, the longest unscanned first, a few a run.
// A build asks neither source itself: it stands on the last clean scan
// while that is at most `cleanScanMaxAgeMs` old (packages/build.ts).
// What could go wrong, and what stops it:
//
// - Malware reported after approval running on: every row in force of a
//   graph a report covers is revoked, by core, whichever App it is of, in
//   one batch, each with its audit event and a notice to its builders.
//   Nothing of a revoked graph is built or served any more.
// - A new advisory going unnoticed: one not known of a current approval
//   as it was approved, or at its last scan, is audited and told to its
//   builders once; the approval stands, as every other finding only warns.
// - Sources out of reach taken as clean: a scan that can't read either
//   source changes nothing, is logged, and ends the run; the next asks
//   again.

/**
 * How old an approval's last clean scan may be for a build to stand on
 * it (`lastCleanScan`): Nick's decision of 2026-11-28, which replaced a
 * scan at every build. Past it, builds are refused until a rescan finds
 * the graph clean again.
 */
export const cleanScanMaxAgeMs = 6 * 60 * 60 * 1000;

/**
 * How long an approval goes between two scans: half of what a build
 * stands on, so sources out of reach for up to that long stop no build.
 */
export const rescanMs = cleanScanMaxAgeMs / 2;

/**
 * Most approvals one run scans, {@link rescanConcurrency} at a time. Each
 * takes two calls of connect's and about three D1 queries, beside the
 * other quarter-hour tasks of the clock's one alarm, well inside its
 * subrequests: 40 a run, every quarter hour, scan 480 approvals in
 * force within `rescanMs`.
 */
export const rescanBatch = 40;

/** Approvals one run scans at once: connect's registry reads stay few. */
const rescanConcurrency = 4;

/** Core itself, as the actor of what no person decided. */
const coreActor: AuditActor = { type: "system" };

type Row = typeof dependencyRequests.$inferSelect;

/** That `row` is still in force as the statement runs, as SQL. */
const stillInForce = (row: Pick<Row, "id">) =>
  sql`EXISTS (SELECT 1 FROM ${dependencyRequests} WHERE ${dependencyRequests.id} = ${row.id} AND ${dependencyRequests.status} IN ('approved', 'retired'))`;

/**
 * Revokes every row in force of `row`'s graph for `malware`, by core: one
 * audit event and builders' notice each, every App sharing
 * the graph at once, in one batch, and again for an approval that lands
 * meanwhile. Each App's releases built on the graph
 * are out of force from then on (apps/versions/release-in-force.ts), whichever
 * App's approval kept the graph in force, and the open pages of every App
 * approved with it or with a release recording it are told as for a
 * release an admin revoked: a revocation kept in the
 * same batch (`revocationsOf`) and told once it committed (`tellKept`), so
 * a page that asks for nothing more stops, and its live queries end.
 */
const revokeGraph = async (
  env: Env,
  row: Row,
  scanned: Awaited<ReturnType<typeof scanPackages>>,
  at: Date
): Promise<void> => {
  const [malware] = scanned.malware;
  if (malware === undefined) {
    return;
  }
  const db = drizzle(env.DB);
  const sharing = await db
    .select()
    .from(dependencyRequests)
    .where(
      and(
        eq(dependencyRequests.graphHash, row.graphHash),
        eq(dependencyRequests.subjectType, "app"),
        inArray(dependencyRequests.status, [...inForce])
      )
    );
  const statements = await Promise.all(
    sharing.map(async (each) => {
      const subject: DependencySubject = {
        type: each.subjectType,
        id: each.subjectId,
      };
      const revoked = createAuditEvent(
        requestEntry(coreActor, "revoked", each, {
          reason: "malware",
          package: malware.package.name,
          version: malware.package.version,
          advisory: malware.advisory,
          found: scanned.malware.length,
        }),
        "core"
      );
      return [
        outboxedEventWhere(db, revoked, stillInForce(each)),
        db
          .update(dependencyRequests)
          .set({
            status: "revoked",
            endedAt: at,
            endedReason: `Reported as malware: ${packageKey(malware.package)} (${malware.advisory})`,
            malwareCheckedAt: at,
          })
          .where(
            and(eq(dependencyRequests.id, each.id), storedEvent(revoked.id))
          ),
        ...malwareEntries(coreActor, subject, scanned.malware, "rescan").map(
          (entry) =>
            outboxedEventWhere(
              db,
              createAuditEvent(entry, "core"),
              storedEvent(revoked.id)
            )
        ),
        ...packageNoticed(env, db, {
          type: "package_revoked",
          app: subject.id,
          package: malware.package,
          advisory: malware.advisory,
          personIds: await buildersOf(env, subject),
          recorded: storedEvent(revoked.id),
        }),
      ];
    })
  );
  const appIds = [...new Set(sharing.map(({ subjectId }) => subjectId))];
  if (appIds.length === 0) {
    return;
  }
  // Every App that runs or builds on the graph: those approved with it,
  // and those with a release recording it, which may be in force again
  // through another App's approval of the graph alone. Bound as one
  // parameter each however many there are (`inList`). Read before the
  // rows it revokes change: kept only when one is in force still as the
  // batch runs, which the batch then revokes.
  const told = revocationsOf(
    db,
    or(
      inList(apps.id, appIds),
      sql`EXISTS (SELECT 1 FROM ${sdkReleaseManifests} AS recorded,
        json_each(recorded.package_graphs) AS graph
        WHERE recorded.app_id = ${apps.id} AND graph.value = ${row.graphHash})`
    ),
    null,
    sql`EXISTS (SELECT 1 FROM ${dependencyRequests}
      WHERE ${inList(
        dependencyRequests.id,
        sharing.map(({ id }) => id)
      )}
        AND ${inArray(dependencyRequests.status, [...inForce])})`
  );
  const [kept] = await auditedBatch(env, db, [told, ...statements.flat()]);
  await tellKept(env, kept);
  // Each App's preview built with the graph is built anew at once
  // (apps/drafts/preview.ts `prepare`). Best effort: what hands a preview's
  // build to a frame checks its graphs itself, so a lost one hands out nothing
  // that bundles the graph either.
  for (const app of appIds) {
    waitUntil(preparePreview(env, app, { packages: true }));
  }
  // An approval of the graph that landed since `sharing` was read keeps it
  // in force for every App: again, until none is left.
  await revokeGraph(env, row, scanned, at);
};

/**
 * Scans approval `row` again: revoked for malware, its builders told of
 * any advisory it didn't know, its scan time moved on. False when the
 * sources couldn't be read: nothing changes, and it is logged.
 */
const rescanApproval = async (
  env: Env,
  row: Row,
  at: Date
): Promise<boolean> => {
  const subject: DependencySubject = {
    type: row.subjectType,
    id: row.subjectId,
  };
  const { lock } = snapshotOf(row);
  let scanned: Awaited<ReturnType<typeof scanPackages>>;
  try {
    scanned = await scanPackages(env, Object.values(lock.packages));
  } catch (error) {
    // Seen before its builds go overdue, and tried again only once the
    // others due have been.
    log.error("dependencies.rescan_unread", {
      request: row.id,
      errorCode: packageErrors.codeOf(error) ?? "internal.unexpected",
      ...errorFields(error),
    });
    await drizzle(env.DB)
      .update(dependencyRequests)
      .set({ malwareAttemptedAt: at })
      .where(eq(dependencyRequests.id, row.id));
    return false;
  }
  if (scanned.malware.length > 0) {
    await revokeGraph(env, row, scanned, at);
    return true;
  }
  const db = drizzle(env.DB);
  const builders = await buildersOf(env, subject);
  const known = new Set(row.advisories);
  // Advisories are told of the current approval only: a replaced one runs
  // only what was built before, until it is built again.
  const found =
    row.status === "approved"
      ? scanned.advisories.filter(({ advisory }) => !known.has(advisory.id))
      : [];
  const events = found.map(({ advisory, package: ref }) =>
    createAuditEvent(
      requestEntry(coreActor, "advisory_found", row, {
        package: ref.name,
        version: ref.version,
        advisory: advisory.id,
        severity: advisory.severity,
      }),
      "core"
    )
  );
  const advisories = [
    ...new Set([...known, ...found.map(({ advisory }) => advisory.id)]),
  ];
  // Only while it is still the approval this read, at the scan time it
  // read: two runs never tell the same advisory twice.
  const scannedNow = sql`EXISTS (SELECT 1 FROM ${dependencyRequests} WHERE ${dependencyRequests.id} = ${row.id} AND ${dependencyRequests.malwareCheckedAt} = ${at.getTime()})`;
  await auditedBatch(env, db, [
    db
      .update(dependencyRequests)
      .set({ malwareCheckedAt: at, advisories })
      .where(
        and(
          eq(dependencyRequests.id, row.id),
          eq(dependencyRequests.status, row.status),
          row.malwareCheckedAt === null
            ? isNull(dependencyRequests.malwareCheckedAt)
            : eq(dependencyRequests.malwareCheckedAt, row.malwareCheckedAt)
        )
      ),
    ...events.map((event) => outboxedEventWhere(db, event, scannedNow)),
    ...found.flatMap(({ advisory, package: ref }, index) =>
      packageNoticed(env, db, {
        type: "package_advisory",
        app: subject.id,
        package: ref,
        advisory: advisory.id,
        personIds: builders,
        recorded: storedEvent(events[index]?.id ?? ""),
      })
    ),
  ]);
  return true;
};

/**
 * When an approval was last found clean, as SQL: its last rescan, else
 * its approval (`lastCleanScan`).
 */
const cleanScanSql = sql`coalesce(${dependencyRequests.malwareCheckedAt}, ${dependencyRequests.decidedAt}, 0)`;

/**
 * Scans the approvals due again (`rescanMs` since their last clean scan),
 * the one longest untried first (a scan that failed counts as a try, so
 * one that keeps failing goes behind the rest), at most
 * {@link rescanBatch} a run, a few at once. A failed scan is passed over;
 * a whole batch failing says the sources are out of reach, and ends the
 * run, to be asked again by the next.
 */
export const rescanPackages = async (
  env: Env,
  at: Date = new Date()
): Promise<void> => {
  const due = await drizzle(env.DB)
    .select()
    .from(dependencyRequests)
    .where(
      and(
        // A workflow's, from before workflows lost their packages, is
        // never served again: nothing to rescan.
        eq(dependencyRequests.subjectType, "app"),
        inArray(dependencyRequests.status, [...inForce]),
        sql`${cleanScanSql} < ${at.getTime() - rescanMs}`
      )
    )
    .orderBy(
      asc(
        sql`max(${cleanScanSql}, coalesce(${dependencyRequests.malwareAttemptedAt}, 0))`
      )
    )
    .limit(rescanBatch);
  for (let first = 0; first < due.length; first += rescanConcurrency) {
    // oxlint-disable-next-line no-await-in-loop -- a few at a time, bounded
    const scanned = await Promise.all(
      due
        .slice(first, first + rescanConcurrency)
        .map(async (row) => await rescanApproval(env, row, at))
    );
    if (!scanned.includes(true)) {
      return;
    }
  }
};
