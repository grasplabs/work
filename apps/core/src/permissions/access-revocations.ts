import { appIdSchema } from "@grasp-os/shared/ids";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import {
  and,
  asc,
  eq,
  gt,
  gte,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import {
  accessRevocations,
  apps,
  teamMembers,
  teams,
} from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { insertWhere, value } from "../db/insert-where.ts";
import { appObject } from "../platform/durable-objects.ts";

// Telling an App's open pages that someone's access to it may have
// dropped (spec 11.4). Our own writes that can take a role in an App away
// (unsharing it or lowering whom it is shared with, apps/members.ts; a
// member removed from the organization or given a lower role,
// organization/members.ts) and those that can take an App's data from code (its
// release revoked, apps/versions/release-retention.ts) or from people it is
// shared with (what widens what it may have read, reach-widened.ts; a shared
// connection's audience narrowed or gone, connections/audiences.ts,
// connections/captures/shared-reads.ts), for everyone of the App,
// keep a revocation for each App they reached in their own batch
// (`revocationsOf`), so it commits with the change or not at all, and tell
// the objects from those rows once it has (`tellKept`); the clock
// tells again whatever is still kept (`retryAccessRevocations`). Better
// Auth's team endpoints (a team left or deleted, auth/auth.ts) commit in
// the plugin's own batch, so they keep theirs just after it
// (`teamAccessMayHaveDropped`). The App's object tells each connection of
// those people that follows the App's live queries, and the connection checks
// their access again at once (apps/pages/query-subscriptions.ts): a page of
// someone who lost it is cleared within the event's delivery, with no commit
// and no periodic recheck needed.
//
// An admin's role reaches every App, so its loss keeps one revocation for
// every App (a null `app_id`), not one per App: the change's batch stays
// one row however many Apps there are, within D1's limits (GRA-650). It is
// expanded, a page of Apps at a time in ID order, into one row per App,
// each page with the cursor that moves past it in one batch, and the
// every-App row goes once no App is left above the cursor; each page's
// rows are told at once and kept like any other until their object takes
// them. Right after the change, and every minute after, as many pages are
// expanded and told as `expansionBudget` allows. None of this grants
// anything: what the person may do is decided by the role the change
// already wrote, which a connection checks again within its session
// recheck (seconds) before anything more is pushed; the rows only clear
// what their open pages show sooner than that, an idle one included.
//
// The event says only "look again", never who lost what: the connection's
// own check, read now, decides. So an event that names too many people,
// arrives late or twice, or comes from anywhere else changes nothing for
// someone who still has their role. Only core reaches an App's object.

/** How many Apps' objects are told at once. */
const toldAtOnce = 16;

/**
 * How long to wait before telling an object again that couldn't be reached:
 * an object that is away for a moment is told within a second.
 */
const retryDelaysMs = [100, 500] as const;

/**
 * `attempt`, run again after `retryDelaysMs` while it fails: a lookup or
 * an object away for a moment is tried once more. Throws what the last
 * attempt threw.
 */
const withRetries = async <T>(attempt: () => Promise<T>): Promise<T> => {
  for (let tried = 0; ; tried += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- one attempt after the other
      return await attempt();
    } catch (error) {
      const delay = retryDelaysMs[tried];
      if (delay === undefined) {
        throw error;
      }
      // oxlint-disable-next-line no-await-in-loop -- one attempt after the other
      await scheduler.wait(delay);
    }
  }
};

/**
 * Keeps a revocation `app`'s object couldn't be told of, for the clock
 * trigger to tell it again (`retryAccessRevocations`). A database away
 * too is logged: the pages then fall back on the check before each push.
 */
const keepForLater = async (
  env: Env,
  app: AppId,
  userIds: readonly string[] | null
): Promise<void> => {
  try {
    await drizzle(env.DB)
      .insert(accessRevocations)
      .values({
        id: crypto.randomUUID(),
        appId: app,
        userIds: userIds === null ? null : [...userIds],
        createdAt: new Date(),
      });
  } catch (error) {
    log.error("app.access_revocation_lost", {
      appId: app,
      ...errorFields(error),
    });
  }
};

/**
 * Tells `app`'s object that another of its versions was made current
 * (apps/versions/activation.ts, `activateVersion`), once that committed, so
 * the pages that follow its version read it again (apps/pages/rpc.ts,
 * `watchVersion`); tried again after `retryDelaysMs` while the object can't
 * be reached. An object that restarted meanwhile let go of every connection,
 * and each looks again as it follows anew, reading the version then. One that
 * still can't be reached gets a revocation for everyone, kept for the clock
 * (`keepForLater`): the looks it causes read the version too, so no page
 * misses it. Never throws: the version is current already.
 */
export const versionMadeCurrent = async (
  env: Env,
  app: AppId
): Promise<void> => {
  try {
    await withRetries(async () => await appObject(env, app).versionChanged());
  } catch (error) {
    log.error("app.version_change_untold", {
      appId: app,
      ...errorFields(error),
    });
    await keepForLater(env, app, null);
  }
};

/** A revocation kept in the table, told until its object takes it. */
export type KeptRevocation = typeof accessRevocations.$inferSelect;

/** The insert of a revocation of `userIds`' access to each App `where` finds. */
const appsRevoked = (
  db: DrizzleD1Database,
  userIds: readonly string[] | null,
  where: SQL | undefined
) =>
  db.insert(accessRevocations).select(
    db
      .select({
        id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
        appId: apps.id,
        userIds: value(
          userIds === null ? null : JSON.stringify(userIds),
          "user_ids"
        ),
        attempts: sql<number>`0`.as("attempts"),
        createdAt: value(Date.now(), "created_at"),
        afterAppId: sql<null>`NULL`.as("after_app_id"),
      })
      .from(apps)
      .where(where)
  );

/** How many Apps one page of an every-App revocation expands to. */
const expandedAtOnce = 200;

/**
 * How much one call expands and tells of the every-App revocations it is
 * given, at most: about this many Apps, or this long, whichever comes
 * first; the clock expands the rest a minute later.
 */
const expansionBudget = { apps: 2000, ms: 5000 } as const;

/**
 * How many objects of an expanded page are told at once: more than a change
 * tells (`toldAtOnce`), since a page's objects are mostly asleep and each
 * takes a moment to wake.
 */
const expandedToldAtOnce = 64;

/** What expanding one page came to. */
interface ExpandedPage {
  /** The rows written, one per App. */
  readonly rows: KeptRevocation[];
  /** The cursor the row is at now. */
  readonly cursor: string | null;
  /** Whether nothing more of the row is this call's to expand. */
  readonly done: boolean;
}

/**
 * Expands the next page of every-App revocation `row`: one row per App
 * above its cursor `after`, up to `expandedAtOnce` in App ID order, written in one
 * batch with the cursor moved past them, or with the row dropped once no
 * App is left above them. Only while the row is still at the cursor read:
 * a page another expansion wrote meanwhile writes nothing again, and this
 * call then leaves the row to it.
 */
const expandPage = async (
  env: Env,
  row: KeptRevocation,
  after: string | null
): Promise<ExpandedPage> => {
  const db = drizzle(env.DB);
  const stillAt = and(
    eq(accessRevocations.id, row.id),
    isNull(accessRevocations.appId),
    after === null
      ? isNull(accessRevocations.afterAppId)
      : eq(accessRevocations.afterAppId, after)
  );
  const page = await db
    .select({ id: apps.id })
    .from(apps)
    .where(after === null ? undefined : gt(apps.id, after))
    .orderBy(asc(apps.id))
    .limit(expandedAtOnce);
  const ids = page.map(({ id }) => id);
  const last = ids.at(-1);
  const moved =
    last === undefined || ids.length < expandedAtOnce
      ? db.delete(accessRevocations).where(stillAt)
      : db.update(accessRevocations).set({ afterAppId: last }).where(stillAt);
  if (last === undefined) {
    await moved;
    return { rows: [], cursor: after, done: true };
  }
  const [expanded] = await db.batch([
    appsRevoked(
      db,
      row.userIds,
      sql`${inList(apps.id, ids)} AND EXISTS (SELECT 1 FROM ${accessRevocations} WHERE ${stillAt})`
    ).returning(),
    moved,
  ]);
  return {
    rows: expanded,
    cursor: last,
    // Nothing written: another expansion moved the row on first.
    done: expanded.length === 0 || ids.length < expandedAtOnce,
  };
};

/**
 * Keeps, in a change's batch, a revocation for each App `reached` (a
 * condition on `apps`) once `changed` holds when the statement runs, for
 * `userIds` (everyone, when `null`): so the change and what it must tell
 * commit together, and a database away after the commit loses nothing.
 * The Apps are read at that point of the batch, so put it before anything
 * there that takes away what found them (a removal's team memberships).
 * Only Apps that exist are kept: an App deleted meanwhile gives no row,
 * and never fails the change. Every App, when `reached` is undefined: one
 * row for all of them, however many there are, expanded later
 * (`expandPage`).
 *
 * Returns the rows kept, for `tellKept` to tell straight away.
 */
export const revocationsOf = (
  db: DrizzleD1Database,
  reached: SQL | undefined,
  userIds: readonly string[] | null,
  changed: SQL
) => {
  const insert =
    reached === undefined
      ? insertWhere(
          db,
          accessRevocations,
          {
            id: sql`lower(hex(randomblob(16)))`,
            appId: null,
            userIds: userIds === null ? null : [...userIds],
            attempts: 0,
            createdAt: new Date(),
            afterAppId: null,
          },
          changed
        )
      : appsRevoked(db, userIds, and(reached, changed));
  return insert.returning();
};

/**
 * Tells the object of one revocation a change kept (`revocationsOf`), trying
 * again after `retryDelaysMs`: whether it took it. One that still can't be
 * reached is logged, and its row left to the clock trigger, which tells it
 * again: a second word changes nothing.
 */
const toldOne = async (env: Env, row: KeptRevocation): Promise<boolean> => {
  try {
    await withRetries(async () => {
      await appObject(env, appIdSchema.parse(row.appId)).accessRevoked(
        row.userIds
      );
    });
    return true;
  } catch (error) {
    log.warn("app.access_revocation_failed", {
      appId: row.appId ?? undefined,
      ...errorFields(error),
    });
    return false;
  }
};

/**
 * Tells the objects of `rows`, each one App's, `atOnce` at a time, then
 * drops the rows their objects took in one statement, however many: a page
 * of an every-App revocation costs one query to drop, not one per App. A
 * row the database won't drop is left to the clock trigger, which tells
 * it again.
 */
const tellEach = async (
  env: Env,
  rows: readonly KeptRevocation[],
  atOnce = toldAtOnce
): Promise<void> => {
  const taken: string[] = [];
  for (let at = 0; at < rows.length; at += atOnce) {
    const told = rows.slice(at, at + atOnce);
    // oxlint-disable-next-line no-await-in-loop -- a few objects at a time
    const took = await Promise.all(
      told.map(async (row) => ((await toldOne(env, row)) ? [row.id] : []))
    );
    taken.push(...took.flat());
  }
  if (taken.length === 0) {
    return;
  }
  try {
    await drizzle(env.DB)
      .delete(accessRevocations)
      .where(inList(accessRevocations.id, taken));
  } catch (error) {
    log.warn("app.access_revocation_keep_failed", {
      revocations: taken.length,
      ...errorFields(error),
    });
  }
};

/** Every-App revocations that fail to expand this often are dropped, logged. */
const maxExpansionFailures = 10;

/** Counts a failed expansion of every-App revocation `id`, if it can. */
const expansionFailed = async (env: Env, id: string): Promise<void> => {
  try {
    await drizzle(env.DB)
      .update(accessRevocations)
      .set({ attempts: sql`${accessRevocations.attempts} + 1` })
      .where(eq(accessRevocations.id, id));
  } catch (error) {
    log.warn("app.access_revocation_keep_failed", errorFields(error));
  }
};

/**
 * Expands the every-App revocations `everyApp`, in order, a page after the
 * other, telling each page's objects as it is written, within
 * `expansionBudget`: what is left is the clock's. Answers how many failed to
 * expand.
 */
const expandWithin = async (
  env: Env,
  everyApp: readonly KeptRevocation[]
): Promise<number> => {
  const started = Date.now();
  let told = 0;
  let failed = 0;
  const spent = () =>
    told >= expansionBudget.apps || Date.now() - started >= expansionBudget.ms;
  for (const row of everyApp) {
    let cursor = row.afterAppId;
    while (!spent()) {
      let page: ExpandedPage;
      try {
        // oxlint-disable-next-line no-await-in-loop -- a page after the other
        page = await expandPage(env, row, cursor);
      } catch (error) {
        failed += 1;
        log.warn("app.access_revocation_expand_failed", errorFields(error));
        // oxlint-disable-next-line no-await-in-loop -- once, then the next row
        await expansionFailed(env, row.id);
        break;
      }
      // oxlint-disable-next-line no-await-in-loop -- told before the next page
      await tellEach(env, page.rows, expandedToldAtOnce);
      told += page.rows.length;
      if (page.done) {
        break;
      }
      ({ cursor } = page);
    }
  }
  return failed;
};

/**
 * Tells the objects of the revocations a change kept in its batch
 * (`revocationsOf`), a few at a time, from the rows themselves; an
 * every-App revocation is expanded and told within `expansionBudget`,
 * which reads the Apps. Never throws: the change has committed, and
 * whatever isn't told now the clock tells.
 */
export const tellKept = async (
  env: Env,
  kept: readonly KeptRevocation[]
): Promise<void> => {
  await tellEach(
    env,
    kept.filter(({ appId }) => appId !== null)
  );
  // Each every-App revocation, as far as the budget goes; the clock
  // trigger expands the rest (`retryAccessRevocations`).
  await expandWithin(
    env,
    kept.filter(({ appId }) => appId === null)
  );
};

/** Most kept revocations one run of the clock tells. */
const retriedAtOnce = 100;

/**
 * How long a kept revocation is told for: a day, counted from when it was
 * kept, however often it was tried. One whose object is away longer
 * is logged and dropped; the pages then fall back on the check before
 * each push.
 */
const keptForMs = 24 * 60 * 60 * 1000;

/** Tells one kept revocation again: dropped once taken. Answers whether it was. */
const retryOne = async (
  env: Env,
  row: typeof accessRevocations.$inferSelect
): Promise<boolean> => {
  const db = drizzle(env.DB);
  try {
    await appObject(env, appIdSchema.parse(row.appId)).accessRevoked(
      row.userIds
    );
  } catch (error) {
    log.warn("app.access_revocation_retry_failed", {
      appId: row.appId ?? undefined,
      ...errorFields(error),
    });
    // Told again at a later run, behind those tried less often, until
    // it is a day old (`dropExpired`).
    await db
      .update(accessRevocations)
      .set({ attempts: sql`${accessRevocations.attempts} + 1` })
      .where(eq(accessRevocations.id, row.id));
    return false;
  }
  await db.delete(accessRevocations).where(eq(accessRevocations.id, row.id));
  return true;
};

/**
 * How long an every-App revocation is kept unexpanded at most: a week. It
 * moves on by up to `expansionBudget` a run, so one still there then has
 * failed for days.
 */
const everyAppKeptForMs = 7 * keptForMs;

/**
 * Drops, logged, every kept revocation of one App a day old, whether or
 * not a run would reach it: one behind many others, or behind a steady
 * stream of new ones, is never kept longer. An every-App revocation is
 * kept while it is expanded, each App's row it writes then kept a day of
 * its own, unless it is a week old or failed to expand
 * `maxExpansionFailures` times: then it too is dropped, logged.
 */
const dropExpired = async (env: Env): Promise<void> => {
  const now = Date.now();
  const lost = await drizzle(env.DB)
    .delete(accessRevocations)
    .where(
      or(
        and(
          isNotNull(accessRevocations.appId),
          lt(accessRevocations.createdAt, new Date(now - keptForMs))
        ),
        and(
          isNull(accessRevocations.appId),
          or(
            lt(accessRevocations.createdAt, new Date(now - everyAppKeptForMs)),
            gte(accessRevocations.attempts, maxExpansionFailures)
          )
        )
      )
    )
    .returning({ id: accessRevocations.id, appId: accessRevocations.appId });
  for (const { id, appId } of lost) {
    log.error(
      "app.access_revocation_lost",
      appId === null ? { revocationId: id, scope: "every_app" } : { appId }
    );
  }
};

/** Most every-App revocations one run of the clock expands. */
const expandedRowsAtOnce = 5;

/**
 * Expands the every-App revocations still kept within `expansionBudget`,
 * least failed first and oldest first among them, so one that keeps failing
 * never holds the others back, telling the objects of the rows written: what
 * isn't told now is kept, and told by a later run. Answers how many failed to
 * expand.
 */
const expandKept = async (env: Env): Promise<number> => {
  const everyApp = await drizzle(env.DB)
    .select()
    .from(accessRevocations)
    .where(isNull(accessRevocations.appId))
    .orderBy(asc(accessRevocations.attempts), asc(accessRevocations.createdAt))
    .limit(expandedRowsAtOnce);
  return await expandWithin(env, everyApp);
};

/**
 * Tells the objects of the revocations still kept: those a change kept that
 * weren't told yet (`revocationsOf`), and those an object couldn't be told of
 * (`keepForLater`), least tried first, once those a day old are dropped; and
 * a page more of each every-App revocation (`expandKept`). The clock runs it
 * every minute. Answers how many failed: objects that couldn't be told, and
 * every-App revocations that couldn't be expanded.
 */
export const retryAccessRevocations = async (env: Env): Promise<number> => {
  await dropExpired(env);
  let failed = await expandKept(env);
  const kept = await drizzle(env.DB)
    .select()
    .from(accessRevocations)
    .where(isNotNull(accessRevocations.appId))
    // The least tried first: one whose object stays away moves behind
    // those not tried yet, so it never holds them back.
    .orderBy(asc(accessRevocations.attempts), asc(accessRevocations.createdAt))
    .limit(retriedAtOnce);
  for (let at = 0; at < kept.length; at += toldAtOnce) {
    // oxlint-disable-next-line no-await-in-loop -- a few objects at a time
    const told = await Promise.all(
      kept
        .slice(at, at + toldAtOnce)
        .map(async (row) => await retryOne(env, row))
    );
    failed += told.filter((taken) => !taken).length;
  }
  return failed;
};

/**
 * Keeps, in a team change's batch, the revocation a team left needs: one
 * for every App (a null `app_id`, expanded later), for `userIds`
 * (everyone, when `null`), once `left` holds when the statement runs. A
 * team can reach an App in more ways than whom it is shared with: as its
 * owner's or an admin's, rows a table's team rule shows (data-stores/rules.ts),
 * what a Brain grant recalled of the team (apps/access.ts), a shared
 * connection whose audience is the team (apps/provenance.ts); so every App
 * looks again, as for an admin's demotion. The one way a team left
 * revokes: the directory's (directory/teams.ts) and Better Auth's
 * endpoints alike (`teamAccessMayHaveDropped`).
 */
export const teamLeftRevocations = (
  db: DrizzleD1Database,
  userIds: readonly string[] | null,
  left: SQL
) => revocationsOf(db, undefined, userIds, left);

/**
 * `teamLeftRevocations` once `userId` left team `teamId` through Better
 * Auth's endpoint (everyone, `null`, once the team is deleted: who was in
 * it can't be read now, and a snapshot read before could miss someone who
 * joined meanwhile), kept only while the membership, or the team, is gone
 * when it runs, and told (`tellKept`); the clock tells what isn't
 * (`retryAccessRevocations`). Never throws: Better Auth's change has
 * committed already.
 *
 * Residual, accepted (GRA-564, GRA-635): Better Auth's team endpoints
 * commit in the plugin's own batch, which our hook runs after and can't
 * join, so a database away for longer than the retries loses this event,
 * logged. Nothing leaks: every push still checks access first, so nothing
 * new reaches the person; their page is only cleared later. Kept a second
 * time (a retry after a commit whose answer was lost) only tells twice.
 */
export const teamAccessMayHaveDropped = async (
  env: Env,
  teamId: string,
  userId: string | null
): Promise<void> => {
  const db = drizzle(env.DB);
  const left =
    userId === null
      ? sql`NOT EXISTS (SELECT 1 FROM ${teams} WHERE ${teams.id} = ${teamId})`
      : sql`NOT EXISTS (SELECT 1 FROM ${teamMembers} WHERE ${teamMembers.teamId} = ${teamId} AND ${teamMembers.userId} = ${userId})`;
  try {
    const kept = await withRetries(
      async () =>
        await teamLeftRevocations(db, userId === null ? null : [userId], left)
    );
    await tellKept(env, kept);
  } catch (error) {
    log.error("app.access_revocation_failed", errorFields(error));
  }
};

/** `teamAccessMayHaveDropped` once team `teamId` is deleted, for everyone. */
export const teamGone = async (env: Env, teamId: string): Promise<void> => {
  await teamAccessMayHaveDropped(env, teamId, null);
};
