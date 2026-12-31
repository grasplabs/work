import { chatIdSchema } from "@grasp-os/shared/ids";
import { env } from "cloudflare:workers";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { vi } from "vite-plus/test";

import {
  chatTurns,
  modelUsage,
  providerHealth,
} from "../src/db/core/schema.ts";
import { latestProvider } from "./model-provider.ts";

// What the gateway recorded after each response (src/models/usage.ts), read
// from core's D1 as the spend overview reads it. The gateway records in
// the background, after the answer: a test that reads what a call it just
// made recorded waits for it (`recordedUsage`, `answersRecorded`).

/** Whose usage a sum counts: whose key, and for whom. */
export interface UsageFilter {
  /** The organization (default), a person, or Grasp. */
  credential?: "organization" | "personal" | "platform";
  personId?: string;
  feature?: string;
}

const whereOf = (month: string, filter: UsageFilter): SQL | undefined =>
  and(
    eq(modelUsage.period, month),
    eq(modelUsage.credential, filter.credential ?? "organization"),
    filter.personId === undefined
      ? undefined
      : eq(modelUsage.personId, filter.personId),
    filter.feature === undefined
      ? undefined
      : eq(modelUsage.feature, filter.feature)
  );

/** What `filter`'s usage in `month` cost, in micros, rounded. */
export const spentMicros = async (
  month: string,
  filter: UsageFilter = {}
): Promise<number> => {
  const [row] = await drizzle(env.DB)
    .select({ total: sql<number | null>`sum(${modelUsage.cost})` })
    .from(modelUsage)
    .where(whereOf(month, filter));
  return Math.round((row?.total ?? 0) * 1_000_000);
};

/** `filter`'s usage rows in `month`, oldest first. */
export const usageRows = async (month: string, filter: UsageFilter = {}) =>
  await drizzle(env.DB)
    .select()
    .from(modelUsage)
    .where(whereOf(month, filter))
    .orderBy(modelUsage.createdAt);

/**
 * `filter`'s usage rows in `month` once there are at least `count`: the
 * gateway writes them in the background, after the answer.
 */
export const recordedUsage = async (
  month: string,
  count: number,
  filter: UsageFilter = {}
) =>
  await vi.waitFor(
    async () => {
      const rows = await usageRows(month, filter);
      if (rows.length < count) {
        throw new Error(`${String(rows.length)} of ${String(count)} recorded`);
      }
      return rows;
    },
    { timeout: 5000, interval: 20 }
  );

/**
 * Once the gateway recorded every answer `provider` gave in full
 * (model-provider.ts): the usage row of each answered request's ID, which
 * it writes in the background after the answer. Only those rows count:
 * one for a stream cancelled after it began, which the provider never
 * finished, is no answer of its count.
 */
export const answersRecorded = async (provider: {
  readonly answered: () => readonly (string | undefined)[];
}): Promise<void> => {
  const answered = provider.answered();
  const ids = answered.filter((id) => id !== undefined);
  if (ids.length < answered.length) {
    throw new Error("An answered request came without the gateway's ID");
  }
  // A query binds at most 100 values in D1: the IDs are read a part at a time.
  const parts = Array.from({ length: Math.ceil(ids.length / 100) }, (_, at) =>
    ids.slice(at * 100, at * 100 + 100)
  );
  await vi.waitFor(
    async () => {
      const found = await Promise.all(
        parts.map(
          async (part) =>
            await drizzle(env.DB)
              .select({ id: modelUsage.id })
              .from(modelUsage)
              .where(inArray(modelUsage.id, part))
        )
      );
      const recorded = found.flat().length;
      if (recorded < ids.length) {
        throw new Error(
          `${String(recorded)} of ${String(ids.length)} recorded`
        );
      }
    },
    { timeout: 5000, interval: 20 }
  );
};

/**
 * The month an eval's model calls count in, whatever the clock says: a run
 * across midnight at a month's end still reads one total.
 */
export const evalBudgetMonth = "2400-01";

/**
 * What an eval's model calls cost, in micros, once the gateway recorded
 * every answer of the provider answering now (`answersRecorded`).
 */
export const charged = async (): Promise<number> => {
  const provider = latestProvider();
  if (provider !== undefined) {
    await answersRecorded(provider);
  }
  return await spentMicros(evalBudgetMonth);
};

/** How each provider's requests fared last, by whose key. */
export const providerHealthRows = async () =>
  await drizzle(env.DB).select().from(providerHealth);

/**
 * The records of `chatId`'s turns (src/chat/turn-records.ts), in the order they
 * were asked, once there are `count`: each is written in the background
 * as its turn settles.
 */
export const turnRecordsOf = async (chatId: string, count: number) =>
  await vi.waitFor(
    async () => {
      const rows = await drizzle(env.DB)
        .select()
        .from(chatTurns)
        .where(eq(chatTurns.chatId, chatIdSchema.parse(chatId)))
        .orderBy(chatTurns.sentAt);
      if (rows.length < count) {
        throw new Error(`${String(rows.length)} of ${String(count)} recorded`);
      }
      return rows;
    },
    { timeout: 5000, interval: 20 }
  );
