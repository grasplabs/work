import { homeBriefLimits } from "@grasp-os/shared/home-preferences";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import { and, asc, eq, exists, gt, lte, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { standing } from "./auth/membership-sql.ts";
import { daysAround } from "./company-day.ts";
import { memberOf } from "./connection-person.ts";
import { accounts, homeBriefDue } from "./db/core/schema.ts";
import {
  homeBriefAutoMinIntervalMs,
  homeCardRetryMs,
} from "./home-brief-cache.ts";
import { expired } from "./home-brief.ts";
import { prepareCards } from "./home-drafts.ts";
import { withDueFollowUps } from "./home-follow-ups.ts";
import { withStandingDrafts } from "./home-knowledge.ts";
import { refreshHomeBrief } from "./home-refresh.ts";
import { setAsideAmong } from "./home-set-aside.ts";
import { activeSmallModel, HomeSpentError } from "./home-spend.ts";
import { workspace } from "./platform/durable-objects.ts";
import { personalWorkspaceId } from "./platform/personal-workspace.ts";

// The Home briefs refreshed in the background, on the clock task
// `home.auto_refresh` (clock.ts): whose, when, and what is made ready in
// each. The brief itself is home-brief.ts, its cards' replies
// home-drafts.ts, and what both may spend on a day home-spend.ts.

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
    const ended = await refreshHomeBrief(env, resolved.identity, claim, {
      now,
      modelId,
      caller: "background",
    });
    if (ended !== "kept") {
      return { status: "failed" };
    }
    // Someone erased meanwhile keeps none of it: their object then holds
    // no card for it to be kept on (home-store.ts `keepHomeCards`).
    await prepareFirst(env, resolved.identity, now);
    return { status: "refreshed" };
  } catch (error) {
    if (error instanceof HomeSpentError) {
      // The last brief stays, for the person to refresh, until the
      // company's next day.
      const { tomorrow } = await daysAround(env, now);
      return { status: "reschedule", retryAt: tomorrow.getTime() };
    }
    log.warn("home.auto_refresh_failed", errorFields(error));
    return { status: "failed" };
  }
};

/**
 * The longest a refresh that failed waits before it is tried again: mail
 * that comes meanwhile waits as long, as it keeps the row's place.
 */
const retryMostMs = 30 * 60 * 1000;

/**
 * When a refresh that failed at `now` is tried again: after as long as its
 * mail has waited, so a refresh that keeps failing is tried ever less.
 */
const retryAfterFailure = (markedAt: Date, now: Date): number =>
  now.getTime() +
  Math.min(
    retryMostMs,
    Math.max(homeBriefAutoMinIntervalMs, now.getTime() - markedAt.getTime())
  );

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
 * their 5-minute cooldown, whose brief is being made already, or whose
 * refresh failed is put off in place, so no mail is dropped. Each refresh
 * runs in that person's own object (workspace.ts `refreshHome`): every clock
 * task shares this invocation, and what it may ask of D1. `clock` says what
 * time it is.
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
    // One more, to tell a full run.
    .limit(rowsPerRun + 1);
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
      return { status: "failed" };
    }
  };
  /** Refreshes one person's Home and settles their row. */
  const refresh = async ({
    userId,
    markedAt,
  }: (typeof due)[number]): Promise<void> => {
    const outcome = await outcomeOf(userId);
    // The mark this run read alone: sync moves `marked_at` on with every
    // mark (brain/sync/applying.ts `marksHomeDue`), so a row marked since stays
    // due as it was.
    const observed = and(
      eq(homeBriefDue.userId, userId),
      eq(homeBriefDue.markedAt, markedAt)
    );
    if (outcome.status === "refreshed" || outcome.status === "ineligible") {
      await db.delete(homeBriefDue).where(observed);
      return;
    }
    const retryAt =
      outcome.status === "failed"
        ? retryAfterFailure(markedAt, clock())
        : outcome.retryAt;
    await db
      .update(homeBriefDue)
      .set({ dueAt: sql`max(${homeBriefDue.dueAt}, ${retryAt})` })
      .where(observed);
  };
  const beyond = due.splice(rowsPerRun).length;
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
  const pending = due.length + beyond;
  if (pending > 0) {
    log.info("home.auto_refresh_run_full", { pending });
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
