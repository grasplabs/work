import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, exists, gt, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { memberOf } from "./connections.ts";
import { accounts, homeBriefDue } from "./db/core/schema.ts";
import { holds } from "./db/d1.ts";
import { workspace } from "./durable-objects.ts";
import {
  homeBriefAutoMinIntervalMs,
  homeCardRetryMs,
} from "./home-brief-cache.ts";
import {
  daysAround,
  erasedSql,
  expired,
  makeHomeBrief,
  pruneBriefStates,
  standing,
} from "./home-brief.ts";
import { homeChoicesOf, usableConnectionsFor } from "./home-choices.ts";
import { prepareCards } from "./home-drafts.ts";
import { withDueFollowUps } from "./home-follow-ups.ts";
import { withStandingDrafts } from "./home-knowledge.ts";
import { setAsideAmong } from "./home-set-aside.ts";
import { activeSmallModel, HomeSpentError } from "./home-spend.ts";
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
 * Prepares the first cards of the brief just kept that aren't yet, so Home
 * opens on replies ready to read, and a mail that just came gets its turn
 * wherever it stands. One that failed before waits for `homeCardRetryMs`, and
 * comes after all that didn't, so those that keep failing hold up no other.
 * Never fails the refresh: Home prepares the rest once the person opens it.
 */
const prepareFirst = async (
  env: Env,
  person: Identity,
  now: Date
): Promise<void> => {
  try {
    const kept = await workspace(
      env,
      personalWorkspaceId(person.userId)
    ).homeBriefForFeed(person.userId);
    const due = await withDueFollowUps(env, person.userId, kept.entries, now);
    const cards = due.flatMap(({ id: itemId, entry, prepared, failedAt }) =>
      entry.kind === "reply" && !expired(entry, now.getTime())
        ? [
            {
              itemId,
              at: Date.parse(entry.at ?? entry.latestAt),
              entry,
              prepared,
              failedAt: failedAt?.getTime() ?? null,
            },
          ]
        : []
    );
    const aside = await setAsideAmong(env, person.userId, cards, now);
    const standingNow = await withStandingDrafts(
      env,
      person.userId,
      cards.filter(({ itemId }) => !aside.has(itemId))
    );
    const waiting = standingNow.filter(({ prepared }) => prepared === null);
    const fresh = waiting.filter(({ failedAt }) => failedAt === null);
    const again = waiting
      .flatMap(({ itemId, failedAt }) =>
        failedAt !== null && failedAt <= now.getTime() - homeCardRetryMs
          ? [{ itemId, failedAt }]
          : []
      )
      .toSorted((one, other) => one.failedAt - other.failedAt);
    const next = [...fresh, ...again].slice(0, homeBriefLimits.maxPrepared);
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
    return { status: "refreshed" };
  } catch (error) {
    log.warn("home.auto_refresh_failed", errorFields(error));
    return { status: "failed" };
  }
};

/** Most due rows taken in one run. */
const rowsPerRun = 100;
/**
 * How many people are refreshed at once: a slow one holds up only their own
 * lane. No more, as the company's model provider limits what it answers at a
 * time.
 */
const lanes = 10;
/**
 * Nobody new is started after this much of a run, so the last brief
 * (`briefTimeoutMs`) and its replies end inside the clock's lease
 * (`clockLeaseMs`).
 */
const startForMs = 2 * 60 * 1000;
/** Whoever signed in longer ago than this is away: Friday's sign-in covers Monday. */
const awayAfterMs = 4 * 24 * 60 * 60 * 1000;

/**
 * Clock task `home.auto_refresh`: refreshes the Homes due in
 * `home_brief_due`, the longest due first, of people who are there. The row
 * of someone away stays as it is, due as they sign in again. Someone in
 * their 5-minute cooldown, or whose brief is being made already, is put off
 * in place, so mail that came meanwhile is never dropped. Each refresh runs
 * in that person's own object (workspace.ts `refreshHome`): every clock task
 * shares this invocation, and what it may ask of D1. `clock` says what time
 * it is.
 */
export const drainDueHomeBriefs = async (
  env: Env,
  clock: () => Date = () => new Date()
): Promise<void> => {
  const db = drizzle(env.DB);
  const started = clock();
  const due = await db
    .select({
      userId: homeBriefDue.userId,
      markedAt: homeBriefDue.markedAt,
    })
    .from(homeBriefDue)
    .where(
      and(
        lte(homeBriefDue.dueAt, started),
        // Every sign-in moves this on. A session doesn't tell: its row goes
        // as the person signs out, or once it is read after its end.
        exists(
          db
            .select({ id: accounts.id })
            .from(accounts)
            .where(
              and(
                eq(accounts.userId, homeBriefDue.userId),
                gt(
                  accounts.updatedAt,
                  new Date(started.getTime() - awayAfterMs)
                )
              )
            )
        )
      )
    )
    .orderBy(asc(homeBriefDue.dueAt), asc(homeBriefDue.markedAt))
    .limit(rowsPerRun);
  if (due.length === 0) {
    return;
  }
  const modelId = await activeSmallModel(env);
  if (modelId === undefined) {
    return;
  }
  const outcomeOf = async (userId: string): Promise<AutoRefreshOutcome> => {
    try {
      return await workspace(env, personalWorkspaceId(userId)).refreshHome(
        userId,
        modelId,
        clock()
      );
    } catch (error) {
      // Their object broke off, as at a deploy: later again, behind the rest.
      log.warn("home.auto_refresh_broke_off", errorFields(error));
      return {
        status: "reschedule",
        retryAt: clock().getTime() + homeBriefAutoMinIntervalMs,
      };
    }
  };
  /** Refreshes one person's Home and settles their row. */
  const refresh = async ({
    userId,
    markedAt,
  }: (typeof due)[number]): Promise<void> => {
    const outcome = await outcomeOf(userId);
    // The mark this run read alone: sync moves `marked_at` on with every
    // mark (brain/sync.ts `marksHomeDue`), so a row marked since stays due
    // as it was.
    const observed = and(
      eq(homeBriefDue.userId, userId),
      eq(homeBriefDue.markedAt, markedAt)
    );
    await (outcome.status === "reschedule"
      ? db
          .update(homeBriefDue)
          .set({
            dueAt: sql`max(${homeBriefDue.dueAt}, ${outcome.retryAt})`,
          })
          .where(observed)
      : db.delete(homeBriefDue).where(observed));
  };
  const lastStart = started.getTime() + startForMs;
  const lane = async (): Promise<void> => {
    while (clock().getTime() < lastStart) {
      const next = due.shift();
      if (next === undefined) {
        return;
      }
      // oxlint-disable-next-line no-await-in-loop -- one person at a time in each lane
      await refresh(next);
    }
  };
  const ended = await Promise.allSettled(Array.from({ length: lanes }, lane));
  if (due.length > 0) {
    log.info("home.auto_refresh_run_full", { pending: due.length });
  }
  // Only now: a run that failed is over for the clock, which starts the next.
  const failed = ended.find(({ status }) => status === "rejected");
  if (failed?.status === "rejected") {
    throw failed.reason;
  }
};

/**
 * Puts `userId`'s Home at the front of the line, as they look at it. Only
 * one that is due: one put off for its cooldown waits it out. Never fails
 * what they look at.
 */
export const refreshHomeFirst = async (
  env: Env,
  userId: string
): Promise<void> => {
  try {
    await drizzle(env.DB)
      .update(homeBriefDue)
      .set({ dueAt: new Date(0) })
      .where(
        and(
          eq(homeBriefDue.userId, userId),
          gt(homeBriefDue.dueAt, new Date(0)),
          lte(homeBriefDue.dueAt, new Date())
        )
      );
  } catch (error) {
    log.warn("home.refresh_first_failed", errorFields(error));
  }
};
