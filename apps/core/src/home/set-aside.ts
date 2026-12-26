import { and, eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { homeItemState } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";

/**
 * Of mail cards `cards`, by item ID and when their latest message came,
 * the IDs of those `userId` marked done and no message came to since, or
 * put off until later than `now`.
 */
export const setAsideAmong = async (
  env: Env,
  userId: string,
  cards: readonly { itemId: string; at: number }[],
  now: Date
): Promise<Set<string>> => {
  if (cards.length === 0) {
    return new Set();
  }
  const cameLast = new Map(cards.map(({ itemId, at }) => [itemId, at]));
  const states = await drizzle(env.DB)
    .select({
      itemId: homeItemState.itemId,
      status: homeItemState.status,
      snoozeUntil: homeItemState.snoozeUntil,
      updatedAt: homeItemState.updatedAt,
    })
    .from(homeItemState)
    .where(
      and(
        eq(homeItemState.userId, userId),
        inList(homeItemState.itemId, [...cameLast.keys()])
      )
    );
  return new Set(
    states
      .filter(({ itemId, status, snoozeUntil, updatedAt }) => {
        const at = cameLast.get(itemId);
        return (
          at !== undefined &&
          // A date still to come says nothing of when it came
          // (decisions/waiting-rpc.ts).
          (status === "snoozed"
            ? snoozeUntil !== null && snoozeUntil > now
            : at <= updatedAt.getTime() || at > now.getTime())
        );
      })
      .map(({ itemId }) => itemId)
  );
};
