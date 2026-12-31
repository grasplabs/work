import type { AdminSoulSignals } from "@grasp-os/shared/admin-snapshot";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { teammateObject } from "../platform/durable-objects.ts";
import { erasing } from "./access.ts";

// How the company's teammates fare, for Grasp's admin to show on the
// client's Setup (its src/clients/soul-signals.ts) through the admin
// snapshot (staff/snapshot.ts). Each teammate counts its own drafts
// when asked and nothing is kept, so what is erased counts no more. Only the
// sums leave here: never which teammate, whose, or what a draft was about.

const dayMs = 86_400_000;
/** What is shown, and the weeks before it that it is held to. */
const days = 7;
const daysBefore = 28;
/**
 * How many teammates count at once, however many the company has: enough
 * that all but the largest answer within what the snapshot waits.
 */
const askedAtOnce = 64;

/**
 * How the company's teammates fared up to `now`, all together. Null while an
 * erasure still has to clean one of them: its count would hold what is
 * erased, and a sum without it would mislead.
 */
export const soulSignalsOf = async (
  env: Env,
  now: Date
): Promise<AdminSoulSignals | null> => {
  const longer = days + daysBefore;
  // Only those with work in that time are asked: any other counts nothing.
  const worked = await drizzle(env.DB).all<{
    id: string;
    erasing: number;
  }>(
    sql`select id,${erasing(sql`teammates.id`)} erasing from teammates where state!='erased' and exists (select 1 from teammate_drafts d where d.teammate_id=teammates.id and d.state in ('review','dismissed','done') and d.updated_at>=${now.getTime() - longer * dayMs})`
  );
  if (worked.some((teammate) => teammate.erasing === 1)) {
    return null;
  }
  const fares = await mapConcurrently(
    worked,
    askedAtOnce,
    async ({ id }) => await teammateObject(env, id).fares(days, longer)
  );
  const none = { asWritten: 0, changed: 0, unused: 0, noAnswer: 0, unknown: 0 };
  const signals: AdminSoulSignals = {
    days,
    daysBefore,
    lately: { ...none },
    before: { ...none },
    waiting: 0,
    unwritten: 0,
  };
  for (const { lately, all, open } of fares) {
    for (const what of [
      "asWritten",
      "changed",
      "unused",
      "noAnswer",
      "unknown",
    ] as const) {
      signals.lately[what] += lately[what];
      signals.before[what] += all[what] - lately[what];
    }
    // Not used as it was first written either.
    signals.lately.changed += lately.askedAgain;
    signals.before.changed += all.askedAgain - lately.askedAgain;
    signals.waiting += open.waiting;
    signals.unwritten += lately.unwritten + open.stuck;
  }
  return signals;
};
