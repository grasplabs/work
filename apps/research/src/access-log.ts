import { and, desc, eq, gt, lte, min } from "drizzle-orm";
import type { DrizzleSqliteDODatabase } from "drizzle-orm/durable-sqlite";

import { accessLog } from "./db/schema.ts";

const minute = 60_000;
const day = 86_400_000;
const retention = 30 * day;
// One entry for listening to an interview's recording, not one per clip:
// another play by the same staff member within this long adds none.
const listeningSession = 15 * minute;

/**
 * What staff opened or changed, and when, kept independently of the
 * content: evidence of access and deletion. A random study ID is the only
 * link. Never copy participant data here.
 */
export class AccessLog {
  readonly #db: DrizzleSqliteDODatabase;

  constructor(db: DrizzleSqliteDODatabase) {
    this.#db = db;
  }

  /** Adds an entry, and says whether it did: a listening session adds one. */
  add(staff: string, action: string, interview: string | null, now: number) {
    if (action === "audio" && interview !== null) {
      // One entry per listening session, whatever else they read meanwhile.
      const last = this.#db
        .select({ at: accessLog.accessedAt })
        .from(accessLog)
        .where(
          and(
            eq(accessLog.interviewId, interview),
            eq(accessLog.staffEmail, staff),
            eq(accessLog.action, "audio")
          )
        )
        .orderBy(desc(accessLog.accessedAt), desc(accessLog.id))
        .limit(1)
        .get();
      if (last && last.at > now - listeningSession) {
        return false;
      }
    }
    this.#db
      .insert(accessLog)
      .values({
        interviewId: interview,
        staffEmail: staff,
        action,
        accessedAt: now,
      })
      .run();
    return true;
  }

  /** The latest entries of `interview`, newest first. */
  recent(interview: string, now: number) {
    return this.#db
      .select({
        at: accessLog.accessedAt,
        staff: accessLog.staffEmail,
        action: accessLog.action,
      })
      .from(accessLog)
      .where(
        and(
          eq(accessLog.interviewId, interview),
          gt(accessLog.accessedAt, now - retention)
        )
      )
      .orderBy(desc(accessLog.accessedAt), desc(accessLog.id))
      .limit(10)
      .all();
  }

  /** Forgets the entries whose time is up at `now`. */
  prune(now: number) {
    this.#db
      .delete(accessLog)
      .where(lte(accessLog.accessedAt, now - retention))
      .run();
  }

  /** When the oldest entry's time is up, if there is one. */
  nextExpiry() {
    const oldest = this.#db
      .select({ at: min(accessLog.accessedAt) })
      .from(accessLog)
      .get()?.at;
    return oldest === null || oldest === undefined ? null : oldest + retention;
  }
}
