import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { memberOf } from "./connections.ts";
import { homeBriefDue } from "./db/core/schema.ts";
import { holds } from "./db/d1.ts";
import { workspace } from "./durable-objects.ts";
import {
  homeBriefAutoMinIntervalMs,
  homeCardRetryMs,
} from "./home-brief-cache.ts";
import {
  daysAround,
  erasedSql,
  makeHomeBrief,
  missingRestores,
  pruneBriefStates,
  setAsideAmong,
  standing,
} from "./home-brief.ts";
import { homeChoicesOf, usableConnectionsFor } from "./home-choices.ts";
import { prepareCards } from "./home-drafts.ts";
import { observeHomeShadow } from "./home-shadow.ts";
import type { ShadowSample } from "./home-shadow.ts";
import {
  activeSmallModel,
  HomeSpentError,
  shadowEnabled,
} from "./home-spend.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// The Home briefs refreshed in the background, on the clock task
// `home.auto_refresh` (clock.ts): whose, when, and what is made ready in
// each. The brief itself is home-brief.ts, its cards' replies
// home-drafts.ts, and what both may spend on a day home-spend.ts.

/**
 * Post-write erasure guard for background auto-refresh: cleans up the user's
 * Home on recorded erasure (or forgets only this run's brief if D1 could not
 * be read) without ever throwing into `brain-sync`.
 */
const checkAutoBriefErasure = async (
  env: Env,
  personId: string,
  claim: string
): Promise<boolean> => {
  let erased: boolean | undefined;
  try {
    erased = await holds(env, erasedSql(personId));
  } catch (error) {
    log.warn("home.auto_refresh_erasure_check_failed", errorFields(error));
  }
  try {
    if (erased === true) {
      await workspace(env, personalWorkspaceId(personId)).forgetHome(personId, [
        "preferences",
        "brief",
      ]);
      return false;
    }
    if (erased === undefined) {
      await workspace(env, personalWorkspaceId(personId)).forgetHomeBrief(
        personId,
        claim
      );
      return false;
    }
  } catch (error) {
    log.warn("home.auto_refresh_cleanup_failed", errorFields(error));
    return false;
  }
  return true;
};

/**
 * Prepares the first cards of the brief just kept that aren't yet, in one
 * call, so Home opens on replies ready to read, and a mail that just came
 * gets its turn wherever it stands. One that failed before waits until none
 * is left that didn't, and for `homeCardRetryMs`, so those that keep failing
 * hold up no other; it is then tried on its own, so it takes none with it.
 * Never fails the refresh: Home prepares the rest once the person opens it.
 */
const prepareFirst = async (
  env: Env,
  person: Identity,
  now: Date
): Promise<void> => {
  try {
    const { entries, restored } = await workspace(
      env,
      personalWorkspaceId(person.userId)
    ).homeBriefForFeed(person.userId);
    // One brought back whose mail is gone is never prepared: it takes no turn.
    const gone = await missingRestores(
      env,
      person,
      entries.map(({ entry }) => entry),
      restored
    );
    const cards = entries.flatMap(({ id, entry, prepared, failedAt }) =>
      entry.kind === "reply" && prepared === null && !gone.has(entry.key)
        ? [
            {
              itemId: id,
              at: Date.parse(entry.at ?? entry.latestAt),
              failedAt: failedAt?.getTime() ?? null,
            },
          ]
        : []
    );
    const aside = await setAsideAmong(env, person.userId, cards, now);
    const waiting = cards.filter(({ itemId }) => !aside.has(itemId));
    const fresh = waiting.filter(({ failedAt }) => failedAt === null);
    const again = waiting
      .flatMap(({ itemId, failedAt }) =>
        failedAt !== null && failedAt <= now.getTime() - homeCardRetryMs
          ? [{ itemId, failedAt }]
          : []
      )
      .toSorted((one, other) => one.failedAt - other.failedAt);
    const next =
      fresh.length > 0
        ? fresh.slice(0, homeBriefLimits.maxPrepared)
        : again.slice(0, 1);
    if (next.length > 0) {
      await prepareCards(
        env,
        person,
        { itemIds: next.map(({ itemId }) => itemId), ahead: true },
        now
      );
    }
  } catch (error) {
    log.warn("home.prepare_ahead_failed", errorFields(error));
  }
};

/** Outcome of one person's background Home brief auto-refresh attempt. */
export type AutoRefreshOutcome =
  | { status: "refreshed" }
  | { status: "ineligible" }
  | { status: "failed" }
  | { status: "reschedule"; retryAt: number };

/**
 * Debounced background refresh of `personId`'s Home brief triggered by the
 * dedicated `home.auto_refresh` clock task. Runs only when the org has models
 * configured, the person is an active non-erased member, they already have an
 * existing Home brief or saved Home preferences, no other brief run holds a
 * live claim, and at least `homeBriefAutoMinIntervalMs` has elapsed since the
 * last background refresh. Strictly non-fatal.
 */
export const autoRefreshHomeBrief = async (
  env: Env,
  personId: string,
  now: Date = new Date(),
  resolvedModelId?: string
): Promise<AutoRefreshOutcome> => {
  try {
    const modelId = resolvedModelId ?? (await activeSmallModel(env));
    if (modelId === undefined) {
      return { status: "ineligible" };
    }
    if (!(await standing(env, personId))) {
      return { status: "ineligible" };
    }
    const resolved = await memberOf(env, personId);
    if (resolved === null) {
      return { status: "ineligible" };
    }
    const own = workspace(env, personalWorkspaceId(personId));
    const claim = crypto.randomUUID();
    const claimed = await own.claimAutoHomeBrief(
      personId,
      claim,
      homeBriefAutoMinIntervalMs,
      now.getTime()
    );
    if (claimed.status === "ineligible") {
      return { status: "ineligible" };
    }
    if (claimed.status === "busy" || claimed.status === "cooldown") {
      return { status: "reschedule", retryAt: claimed.retryAt };
    }
    const shadow: ShadowSample = { candidates: [] };
    let published:
      | { status: "kept"; itemIds: string[] }
      | { status: "lapsed" | "changed" };
    try {
      const [kept, priorBrief, cached, usable] = await Promise.all([
        own.homePreferences(personId),
        own.homeBrief(personId),
        own.homeBriefThreads(personId),
        usableConnectionsFor(env, resolved.person, personId),
      ]);
      const cachedMap = new Map(
        cached.map((decision) => [decision.threadKey, decision] as const)
      );
      const { brief, threadDecisions, reads } = await makeHomeBrief(
        env,
        resolved.identity,
        homeChoicesOf(kept, usable),
        usable,
        now,
        priorBrief.brief,
        cachedMap,
        {
          modelId,
          caller: "background",
          ...(shadowEnabled(env) ? { shadow } : {}),
        }
      );
      published = await own.publishHomeBrief(
        personId,
        claim,
        brief,
        kept.version,
        threadDecisions,
        reads
      );
    } catch (error) {
      try {
        await workspace(env, personalWorkspaceId(personId)).releaseHomeBrief(
          personId,
          claim
        );
      } catch (releaseError) {
        log.warn("home.brief_release_failed", errorFields(releaseError));
      }
      const alive = await checkAutoBriefErasure(env, personId, claim);
      if (alive && error instanceof HomeSpentError) {
        // The last brief stays, for the person to refresh, until the
        // company's next day.
        const { tomorrow } = await daysAround(env, now);
        return { status: "reschedule", retryAt: tomorrow.getTime() };
      }
      log.warn("home.auto_refresh_failed", errorFields(error));
      return { status: "failed" };
    }
    const alive = await checkAutoBriefErasure(env, personId, claim);
    if (!alive || published.status !== "kept") {
      return { status: "failed" };
    }
    await pruneBriefStates(env, personId, published.itemIds);
    // Someone erased meanwhile keeps none of it: their object then holds
    // no card for it to be kept on (workspace.ts `keepHomeCards`).
    await prepareFirst(env, resolved.identity, now);
    // Only a published brief can be compared. Its cards, cache and drafts
    // are already committed and never depend on an optional answer.
    if (shadow.candidates.length) {
      await observeHomeShadow(env, resolved.identity, shadow);
    }
    return { status: "refreshed" };
  } catch (error) {
    log.warn("home.auto_refresh_failed", errorFields(error));
    return { status: "failed" };
  }
};

/**
 * Most full Home briefs refreshed in a single `home.auto_refresh` minute tick.
 * Sized for wall-time safety inside `clockLeaseMs` and model-cost pacing (each
 * brief takes up to `briefTimeoutMs` and under 420 subrequests (home-brief.ts), a small
 * share of Cloudflare's 10,000 Workers Paid default / 1,000,000 admin-configured
 * limit — see `shared-reads.ts`).
 */
const autoRefreshBriefsPerTick = 8;
/** Most due rows inspected per tick so ineligible/cooldown skips do not starve ready users. */
const autoRefreshBatchMax = 25;

/**
 * Clock task `home.auto_refresh`: drains due rows from `home_brief_due` in
 * FIFO order (`due_at ASC`), bounded to `maxBriefs` full brief refreshes per
 * minute tick. Users in their 5-minute cooldown or with a brief already running
 * are rescheduled in place (`due_at = max(due_at, retryAt)`) so mail arriving
 * during cooldown is never dropped; completed rows are deleted conditionally on
 * `marked_at = row.markedAt` so mail arriving mid-refresh stays queued without
 * ever pushing an already-queued user to the back of the line. Both change
 * only the mark this tick read.
 */
export const drainDueHomeBriefs = async (
  env: Env,
  now: Date = new Date(),
  maxBriefs: number = autoRefreshBriefsPerTick
): Promise<void> => {
  const db = drizzle(env.DB);
  const due = await db
    .select({
      userId: homeBriefDue.userId,
      markedAt: homeBriefDue.markedAt,
    })
    .from(homeBriefDue)
    .where(lte(homeBriefDue.dueAt, now))
    .orderBy(asc(homeBriefDue.dueAt))
    .limit(autoRefreshBatchMax);
  if (due.length === 0) {
    return;
  }
  const modelId = await activeSmallModel(env);
  if (modelId === undefined) {
    return;
  }
  let briefsRun = 0;
  for (const { userId, markedAt } of due) {
    if (briefsRun >= maxBriefs) {
      log.info("home.auto_refresh_tick_capped", {
        pending: due.length,
        briefsRun,
      });
      return;
    }
    // oxlint-disable-next-line no-await-in-loop -- one person at a time within tick bound
    const outcome = await autoRefreshHomeBrief(env, userId, now, modelId);
    // The mark this tick read alone: sync moves `marked_at` on with every
    // mark (brain-sync.ts `marksHomeDue`), so a row marked since stays due
    // as it was.
    const observed = and(
      eq(homeBriefDue.userId, userId),
      eq(homeBriefDue.markedAt, markedAt)
    );
    if (outcome.status === "reschedule") {
      // oxlint-disable-next-line no-await-in-loop -- preserve queued refresh until cooldown/claim clears
      await db
        .update(homeBriefDue)
        .set({
          dueAt: sql`max(${homeBriefDue.dueAt}, ${outcome.retryAt})`,
        })
        .where(observed);
    } else {
      // oxlint-disable-next-line no-await-in-loop -- one person at a time
      await db.delete(homeBriefDue).where(observed);
      if (outcome.status !== "ineligible") {
        briefsRun += 1;
      }
    }
  }
};
