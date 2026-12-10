import type { ListedConnection } from "@grasp-os/shared/connect";
import { isExpectedError } from "@grasp-os/shared/errors";
import {
  dismissHomeCardSchema,
  homeBriefErrors,
  homeBriefLimits,
  homeBriefNoticePayloadSchema,
  homePreferencesSchema,
  reopenHomeCardSchema,
  setHomeFeedbackSchema,
  snoozeHomeCardSchema,
} from "@grasp-os/shared/home-brief";
import type {
  HomeBriefApi,
  HomeBriefCard,
  HomeBriefView,
  HomePreferences,
} from "@grasp-os/shared/home-brief";
import { errorFields, log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";
import type { HomeItemSource } from "@grasp-os/shared/waiting";
import { waitUntil } from "cloudflare:workers";
import { and, desc, eq, lt, lte, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import type { z } from "zod";

import { companyDayKey, companyDayZone, dayKeyIn } from "./company-day.ts";
import type { ConnectionsRpc } from "./connections.ts";
import {
  homeBriefCards,
  homeBriefRuns,
  homePreferences,
} from "./db/core/schema.ts";
import { workspace } from "./durable-objects.ts";
import {
  briefQuestion,
  keepBrief,
  markBriefFailed,
} from "./home-brief-writer.ts";
import type {
  BriefedConnection,
  HomeBriefFinish,
} from "./home-brief-writer.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";
import { CoreRpcTarget } from "./rpc-target.ts";
import { withPerson } from "./session-check.ts";
import type { SessionCheck } from "./session-check.ts";

// A person's Home brief (@grasp-os/shared/home-brief). Everything here is
// the session's person's own, by the user ID their session check returned,
// never one a caller names: their choices (`home_preferences`), their
// day's run (`home_brief_runs`) and its notices (`home_brief_cards`), each
// read and written only `WHERE user_id` is theirs.
//
// Reading the brief asks no model and no connection: it is what was kept.
// Only `refresh`, which the person asks for, writes one: it claims the day's
// run by compare-and-set, one at a time and not again within the cooldown
// of the last that was ready, reads the connections the person uses
// through the session's own `connections` (with its checks), and asks the
// brief's turn in their hidden chat (home-brief-writer.ts), which reads
// through connect as their own chat does. Not audited: what is kept
// changes nothing anyone but the person sees, and every call the turn
// makes is audited as the agent's, as in any chat.

/** The namespaces the brief reads through: the session's own. */
export interface HomeBriefSources {
  connections: Pick<ConnectionsRpc, "list" | "catalog">;
}

/** What a person chose before they chose anything. */
const noPreferences: HomePreferences = {
  enabledConnectionIds: [],
  focusRules: [],
  muteRules: [],
};

const dayMs = 24 * 3_600_000;

/** A card's row, as core keeps it. */
type CardRow = typeof homeBriefCards.$inferSelect;

/** `row` as the person reads it, a snooze that ran out by `now` open. */
const cardOf = (row: CardRow, now: number): HomeBriefCard => {
  const lapsed =
    row.status === "snoozed" &&
    (row.snoozeUntil === null || row.snoozeUntil.getTime() <= now);
  const payload = homeBriefNoticePayloadSchema.safeParse(
    JSON.parse(row.payloadJson)
  );
  return {
    id: row.id,
    dayKey: row.dayKey,
    kind: row.kind,
    connectionId: row.connectionId,
    source: {
      id: row.sourceId,
      name: row.sourceName,
      logo: row.sourceLogo,
      account: row.sourceAccount,
    },
    sourceUrl: row.sourceUrl,
    title: row.title,
    summary: row.summary,
    payload: payload.success ? payload.data : {},
    status: lapsed ? "open" : row.status,
    snoozeUntil:
      lapsed || row.snoozeUntil === null ? null : row.snoozeUntil.toISOString(),
    feedback: row.feedback,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
};

/** `userId`'s choices, as kept; none chosen yet when there are none. */
const preferencesOf = async (
  db: DrizzleD1Database,
  userId: string
): Promise<{ preferences: HomePreferences; kept: string | null }> => {
  const row = await db
    .select()
    .from(homePreferences)
    .where(eq(homePreferences.userId, userId))
    .get();
  if (row === undefined) {
    return { preferences: noPreferences, kept: null };
  }
  try {
    const stored: Record<keyof HomePreferences, unknown> = {
      enabledConnectionIds: JSON.parse(row.enabledConnectionIds),
      focusRules: JSON.parse(row.focusRules),
      muteRules: JSON.parse(row.muteRules),
    };
    const parsed = homePreferencesSchema.safeParse(stored);
    if (parsed.success) {
      return { preferences: parsed.data, kept: row.muteRules };
    }
  } catch {
    // Read as none, below.
  }
  log.warn("home.preferences_unread", { userId });
  return { preferences: noPreferences, kept: row.muteRules };
};

/**
 * Brings back `userId`'s cards whose snooze ran out by `now`, and drops
 * those past `cardRetentionDays`. Best effort, after the answer: the next
 * read does it again, and a lapsed snooze reads open meanwhile (`cardOf`).
 */
const tidied = async (
  db: DrizzleD1Database,
  userId: string,
  now: number
): Promise<void> => {
  try {
    await db.batch([
      db
        .update(homeBriefCards)
        .set({ status: "open", snoozeUntil: null, updatedAt: new Date(now) })
        .where(
          and(
            eq(homeBriefCards.userId, userId),
            eq(homeBriefCards.status, "snoozed"),
            or(
              sql`${homeBriefCards.snoozeUntil} IS NULL`,
              lte(homeBriefCards.snoozeUntil, new Date(now))
            )
          )
        ),
      db
        .delete(homeBriefCards)
        .where(
          and(
            eq(homeBriefCards.userId, userId),
            lt(
              homeBriefCards.createdAt,
              new Date(now - homeBriefLimits.cardRetentionDays * dayMs)
            )
          )
        ),
    ]);
  } catch (error) {
    log.warn("home.cards_untidied", errorFields(error));
  }
};

/** `userId`'s brief for `dayKey` as of `now`, as kept. */
const viewOf = async (
  db: DrizzleD1Database,
  userId: string,
  dayKey: string,
  now: number
): Promise<HomeBriefView> => {
  const [{ preferences }, run, rows] = await Promise.all([
    preferencesOf(db, userId),
    db
      .select()
      .from(homeBriefRuns)
      .where(eq(homeBriefRuns.userId, userId))
      .get(),
    db
      .select()
      .from(homeBriefCards)
      .where(
        and(
          eq(homeBriefCards.userId, userId),
          eq(homeBriefCards.dayKey, dayKey)
        )
      )
      .orderBy(desc(homeBriefCards.createdAt))
      .limit(homeBriefLimits.maxCardsPerDay),
  ]);
  const today = run?.dayKey === dayKey ? run : undefined;
  const stale =
    today?.status === "running" &&
    today.startedAt.getTime() <= now - homeBriefLimits.staleRunTimeoutMs;
  const lastRefreshAt = run?.lastRefreshAt?.getTime() ?? null;
  const next =
    today?.status === "ready" && lastRefreshAt !== null
      ? lastRefreshAt + homeBriefLimits.refreshCooldownMs
      : null;
  const cards = rows.map((row) => cardOf(row, now));
  if (
    rows.some(
      (row) =>
        row.status === "snoozed" &&
        (row.snoozeUntil === null || row.snoozeUntil.getTime() <= now)
    )
  ) {
    waitUntil(tidied(db, userId, now));
  }
  let runStatus: HomeBriefView["runStatus"] = today?.status ?? "idle";
  if (stale) {
    runStatus = "failed";
  }
  return {
    dayKey,
    runStatus,
    summaryText: today?.summaryText ?? null,
    cards,
    lastRefreshAt:
      lastRefreshAt === null ? null : new Date(lastRefreshAt).toISOString(),
    nextRefreshAt:
      next !== null && next > now ? new Date(next).toISOString() : null,
    preferences,
  };
};

/**
 * Claims `userId`'s run for `dayKey` at `now`, in one statement: refused
 * while a run that isn't stale runs (`running`), and within the cooldown
 * of the day's last that was ready (`cooldown`). Two refreshes at once
 * never both claim it.
 */
const claimRun = async (
  db: DrizzleD1Database,
  userId: string,
  dayKey: string,
  now: number
): Promise<"claimed" | "running" | "cooldown"> => {
  const staleBefore = now - homeBriefLimits.staleRunTimeoutMs;
  const cooledAfter = now - homeBriefLimits.refreshCooldownMs;
  const claimed = await db
    .insert(homeBriefRuns)
    .values({
      userId,
      dayKey,
      status: "running",
      summaryText: null,
      startedAt: new Date(now),
      finishedAt: null,
      lastRefreshAt: null,
    })
    .onConflictDoUpdate({
      target: homeBriefRuns.userId,
      set: {
        dayKey,
        status: "running",
        startedAt: new Date(now),
        finishedAt: null,
        // The day's summary stays while the next is written.
        summaryText: sql`CASE WHEN ${homeBriefRuns.dayKey} = ${dayKey} THEN ${homeBriefRuns.summaryText} ELSE NULL END`,
      },
      setWhere: sql`NOT (${homeBriefRuns.status} = 'running' AND ${homeBriefRuns.startedAt} > ${staleBefore})
        AND NOT (${homeBriefRuns.status} = 'ready' AND ${homeBriefRuns.dayKey} = ${dayKey} AND ${homeBriefRuns.lastRefreshAt} IS NOT NULL AND ${homeBriefRuns.lastRefreshAt} > ${cooledAfter})`,
    })
    .returning({ userId: homeBriefRuns.userId });
  if (claimed.length > 0) {
    return "claimed";
  }
  const run = await db
    .select({ status: homeBriefRuns.status })
    .from(homeBriefRuns)
    .where(eq(homeBriefRuns.userId, userId))
    .get();
  return run?.status === "running" ? "running" : "cooldown";
};

/**
 * The connections `person` uses (their own and the shared ones listed to
 * them), each with how the catalog names it, as the session's
 * `connections` lists them.
 */
const usedBy = async (
  connections: HomeBriefSources["connections"],
  person: Identity
): Promise<{ connection: ListedConnection; source: HomeItemSource }[]> => {
  const [listed, catalog] = await Promise.all([
    connections.list(),
    connections.catalog(),
  ]);
  const entries = new Map(
    catalog.entries.map((entry) => [`${entry.source}:${entry.id}`, entry])
  );
  return listed.flatMap((connection) => {
    if (
      connection.ownerUserId !== null &&
      connection.ownerUserId !== person.userId
    ) {
      return [];
    }
    const entry = entries.get(`${connection.source}:${connection.provider}`);
    return [
      {
        connection,
        source: {
          id: connection.provider,
          name: entry?.name ?? connection.name,
          logo: entry?.logo ?? null,
          account: connection.accountName,
        },
      },
    ];
  });
};

/** The card an input names, or `home.card_not_found`. */
const cardIdOf = <S extends z.ZodType<{ cardId: string }>>(
  schema: S,
  input: unknown
): z.output<S> => {
  const parsed = schema.safeParse(input);
  if (!parsed.success) {
    throw homeBriefErrors.create("home.card_not_found");
  }
  return parsed.data;
};

/** What the person may do with their Home brief. */
export class HomeBriefRpc extends CoreRpcTarget implements HomeBriefApi {
  readonly #env: Env;
  readonly #db: DrizzleD1Database;
  readonly #check: SessionCheck;
  readonly #sources: HomeBriefSources;

  constructor(env: Env, check: SessionCheck, sources: HomeBriefSources) {
    super();
    this.#env = env;
    this.#db = drizzle(env.DB);
    this.#check = check;
    this.#sources = sources;
  }

  async read(): Promise<HomeBriefView> {
    return await withPerson(this.#check, async ({ userId }) => {
      const now = Date.now();
      const dayKey = await companyDayKey(this.#env.DB, new Date(now));
      return await viewOf(this.#db, userId, dayKey, now);
    });
  }

  async refresh(): Promise<HomeBriefView> {
    return await withPerson(this.#check, async (person) => {
      const now = Date.now();
      const timeZone = await companyDayZone(this.#env.DB);
      const dayKey = dayKeyIn(timeZone, new Date(now));
      const claim = await claimRun(this.#db, person.userId, dayKey, now);
      if (claim === "cooldown") {
        throw homeBriefErrors.create("home.refresh_cooldown");
      }
      if (claim === "claimed") {
        const run = { userId: person.userId, dayKey, startedAt: now };
        try {
          await this.#write(person, run, timeZone);
        } catch (error) {
          await markBriefFailed(this.#db, run, Date.now());
          if (isExpectedError(error)) {
            log.warn("home.brief_refused", {
              userId: person.userId,
              code: error.code,
            });
          } else {
            log.error("home.brief_unasked", {
              userId: person.userId,
              ...errorFields(error),
            });
          }
        }
      }
      return await viewOf(this.#db, person.userId, dayKey, Date.now());
    });
  }

  /**
   * Has the brief of the run claimed (`run`) written: by the turn in the
   * person's hidden chat (home-brief-writer.ts), which goes on after this
   * answers, of the connections they chose that are active, the first
   * `maxConnectionsReadPerRun` of them; with none, at once, empty, with
   * no model asked.
   */
  async #write(
    person: Identity,
    run: Pick<HomeBriefFinish, "userId" | "dayKey" | "startedAt">,
    timeZone: string
  ): Promise<void> {
    const [{ preferences }, used] = await Promise.all([
      preferencesOf(this.#db, person.userId),
      usedBy(this.#sources.connections, person),
    ]);
    const enabled = new Set<string>(preferences.enabledConnectionIds);
    const read = used
      .filter(
        ({ connection }) =>
          connection.status === "active" &&
          (enabled.size === 0 || enabled.has(connection.id))
      )
      .slice(0, homeBriefLimits.maxConnectionsReadPerRun);
    const finish: HomeBriefFinish = {
      ...run,
      sources: Object.fromEntries(
        read.map(({ connection, source }) => [connection.id, source])
      ),
    };
    if (read.length === 0) {
      await keepBrief(
        this.#db,
        finish,
        { summaryText: null, notices: [] },
        Date.now()
      );
      return;
    }
    const connections: BriefedConnection[] = read.map(({ connection }) => ({
      id: connection.id,
      name: connection.name,
      account: connection.accountName,
    }));
    await workspace(this.#env, personalWorkspaceId(person.userId)).askHomeBrief(
      person.userId,
      {
        text: briefQuestion({
          dayKey: run.dayKey,
          timeZone,
          connections,
          preferences,
        }),
      },
      finish
    );
    log.info("home.brief_asked", {
      userId: person.userId,
      connections: read.length,
    });
  }

  async savePreferences(
    prefs: z.input<typeof homePreferencesSchema>
  ): Promise<HomePreferences> {
    return await withPerson(this.#check, async (person) => {
      const parsed = homePreferencesSchema.safeParse(prefs);
      if (!parsed.success) {
        throw homeBriefErrors.create("home.invalid_preferences");
      }
      const chosen = parsed.data;
      if (chosen.enabledConnectionIds.length > 0) {
        const listed = await usedBy(this.#sources.connections, person);
        const used = new Set<string>(
          listed.map(({ connection }) => connection.id)
        );
        if (!chosen.enabledConnectionIds.every((id) => used.has(id))) {
          throw homeBriefErrors.create("home.connection_not_accessible");
        }
      }
      const row = {
        enabledConnectionIds: JSON.stringify(chosen.enabledConnectionIds),
        focusRules: JSON.stringify(chosen.focusRules),
        muteRules: JSON.stringify(chosen.muteRules),
        updatedAt: new Date(),
      };
      await this.#db
        .insert(homePreferences)
        .values({ userId: person.userId, ...row })
        .onConflictDoUpdate({ target: homePreferences.userId, set: row });
      log.info("home.preferences_saved", { userId: person.userId });
      return chosen;
    });
  }

  async setFeedback(input: z.input<typeof setHomeFeedbackSchema>): Promise<{
    feedback: "up" | "down" | null;
    preferences: HomePreferences;
  }> {
    return await withPerson(this.#check, async ({ userId }) => {
      const parsed = setHomeFeedbackSchema.safeParse(input);
      if (!parsed.success) {
        throw homeBriefErrors.create("home.invalid_feedback");
      }
      const { cardId, feedback, muteRule } = parsed.data;
      const rated = await this.#db
        .update(homeBriefCards)
        .set({ feedback, updatedAt: new Date() })
        .where(
          and(eq(homeBriefCards.id, cardId), eq(homeBriefCards.userId, userId))
        )
        .returning({ id: homeBriefCards.id });
      if (rated.length === 0) {
        throw homeBriefErrors.create("home.card_not_found");
      }
      const { preferences } =
        muteRule === undefined
          ? await preferencesOf(this.#db, userId)
          : { preferences: await this.#muted(userId, muteRule) };
      log.info("home.card_rated", {
        userId,
        feedback: feedback ?? "none",
        muted: muteRule === undefined ? 0 : 1,
      });
      return { feedback, preferences };
    });
  }

  /**
   * Adds `rule` to what `userId`'s brief leaves out, unless it is there
   * already (whatever its case); refused once they keep the most. Written
   * only over the list it was read as (compare-and-set), read again when
   * another write came first.
   */
  async #muted(userId: string, rule: string): Promise<HomePreferences> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // oxlint-disable-next-line no-await-in-loop -- again only when another write came first
      const { preferences, kept } = await preferencesOf(this.#db, userId);
      const lower = rule.toLowerCase();
      if (preferences.muteRules.some((each) => each.toLowerCase() === lower)) {
        return preferences;
      }
      if (preferences.muteRules.length >= homeBriefLimits.maxRulesPerList) {
        throw homeBriefErrors.create("home.rules_limit_reached");
      }
      const next = {
        ...preferences,
        muteRules: [...preferences.muteRules, rule],
      };
      const now = new Date();
      // oxlint-disable-next-line no-await-in-loop -- see above
      const written = await (kept === null
        ? this.#db
            .insert(homePreferences)
            .values({
              userId,
              enabledConnectionIds: JSON.stringify(next.enabledConnectionIds),
              focusRules: JSON.stringify(next.focusRules),
              muteRules: JSON.stringify(next.muteRules),
              updatedAt: now,
            })
            .onConflictDoNothing()
            .returning({ userId: homePreferences.userId })
        : this.#db
            .update(homePreferences)
            .set({ muteRules: JSON.stringify(next.muteRules), updatedAt: now })
            .where(
              and(
                eq(homePreferences.userId, userId),
                eq(homePreferences.muteRules, kept)
              )
            )
            .returning({ userId: homePreferences.userId }));
      if (written.length > 0) {
        return next;
      }
    }
    throw homeBriefErrors.create("home.invalid_preferences");
  }

  async snooze(
    input: z.input<typeof snoozeHomeCardSchema>
  ): Promise<HomeBriefCard> {
    return await withPerson(this.#check, async ({ userId }) => {
      const { cardId } = cardIdOf(
        dismissHomeCardSchema,
        typeof input === "object" && input !== null && "cardId" in input
          ? { cardId: input.cardId }
          : undefined
      );
      const parsed = snoozeHomeCardSchema.safeParse(input);
      const now = Date.now();
      const until = parsed.success
        ? Date.parse(parsed.data.snoozeUntil)
        : Number.NaN;
      if (
        Number.isNaN(until) ||
        until < now + homeBriefLimits.minSnoozeMs ||
        until > now + homeBriefLimits.maxSnoozeMs
      ) {
        throw homeBriefErrors.create("home.invalid_snooze");
      }
      return await this.#set(userId, cardId, now, {
        status: "snoozed",
        snoozeUntil: new Date(until),
      });
    });
  }

  async dismiss(
    input: z.input<typeof dismissHomeCardSchema>
  ): Promise<HomeBriefCard> {
    return await withPerson(this.#check, async ({ userId }) => {
      const { cardId } = cardIdOf(dismissHomeCardSchema, input);
      return await this.#set(userId, cardId, Date.now(), {
        status: "dismissed",
        snoozeUntil: null,
      });
    });
  }

  async reopen(
    input: z.input<typeof reopenHomeCardSchema>
  ): Promise<HomeBriefCard> {
    return await withPerson(this.#check, async ({ userId }) => {
      const { cardId } = cardIdOf(reopenHomeCardSchema, input);
      return await this.#set(userId, cardId, Date.now(), {
        status: "open",
        snoozeUntil: null,
      });
    });
  }

  /** Sets `userId`'s card `cardId` aside as `to` (or open again), or `home.card_not_found`. */
  async #set(
    userId: string,
    cardId: string,
    now: number,
    to: Pick<CardRow, "status" | "snoozeUntil">
  ): Promise<HomeBriefCard> {
    const [row] = await this.#db
      .update(homeBriefCards)
      .set({ ...to, updatedAt: new Date(now) })
      .where(
        and(eq(homeBriefCards.id, cardId), eq(homeBriefCards.userId, userId))
      )
      .returning();
    if (row === undefined) {
      throw homeBriefErrors.create("home.card_not_found");
    }
    log.info("home.card_set_aside", { userId, status: to.status });
    return cardOf(row, now);
  }
}
