import type { OwnAgentsUsage } from "@grasp-os/shared/agents";
import { and, eq, inArray, isNotNull, ne, or, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { agents, modelUsage } from "./db/core/schema.ts";

/** The month before `month` (`yyyy-mm`), as a month. */
export const monthBefore = (month: string): string => {
  const [year = 0, of = 1] = month.split("-").map(Number);
  return of === 1
    ? `${year - 1}-12`
    : `${year}-${String(of - 1).padStart(2, "0")}`;
};

/**
 * What each person's own agents used in `month` and the month before, per
 * person who has any, the most spent this month first: for admins, who
 * learn how many each has and what they cost, never what they are.
 */
export const ownAgentsUsage = async (
  env: Env,
  month: string
): Promise<OwnAgentsUsage[]> => {
  const before = monthBefore(month);
  const db = drizzle(env.DB);
  const [owned, rows] = await Promise.all([
    db
      .select({ personId: agents.ownerId, agents: sql<number>`count(*)` })
      .from(agents)
      .where(and(isNotNull(agents.ownerId), ne(agents.state, "deleted")))
      .groupBy(agents.ownerId),
    db
      .select({
        personId: agents.ownerId,
        period: modelUsage.period,
        spent: sql<number>`sum(${modelUsage.cost})`,
        requests: sql<number>`count(*)`,
      })
      .from(modelUsage)
      .innerJoin(agents, eq(agents.id, modelUsage.agentId))
      .where(
        and(
          isNotNull(agents.ownerId),
          inArray(modelUsage.period, [month, before]),
          eq(modelUsage.triggerType, "agent"),
          or(
            eq(modelUsage.credential, "organization"),
            eq(modelUsage.feature, "organization")
          )
        )
      )
      .groupBy(agents.ownerId, modelUsage.period),
  ]);
  const of = (personId: string, period: string) =>
    rows.find((row) => row.personId === personId && row.period === period);
  return owned
    .flatMap(({ personId, agents: count }) => {
      if (personId === null) {
        return [];
      }
      const now = of(personId, month);
      return [
        {
          personId,
          agents: count,
          month,
          spent: now?.spent ?? 0,
          spentBefore: of(personId, before)?.spent ?? 0,
          requests: now?.requests ?? 0,
        },
      ];
    })
    .toSorted(
      (a, b) => b.spent - a.spent || a.personId.localeCompare(b.personId)
    );
};
