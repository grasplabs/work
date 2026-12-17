import { auditDetailMaxKeys, delegateActorOf } from "@grasp-os/shared/audit";
import {
  verifyWebGrant,
  webSearchRequestSchema,
} from "@grasp-os/shared/capability";
import type { WebSearchHit } from "@grasp-os/shared/connect";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { getDomain } from "tldts";

import { recordEvents } from "../audit.ts";
import { webSearchUsage as usage } from "../db/schema.ts";
import { linkup } from "./linkup.ts";

export interface WebSearchAdapter {
  millidollars: number;
  /** Only explicit refusals release the reservation. Throws when the charge is uncertain. */
  search: (
    query: string,
    deadline: number
  ) => Promise<WebSearchHit[] | "unbilled">;
}

const configuration = (env: Env) => {
  const amount = env.WEB_SEARCH_DAILY_MILLIDOLLARS ?? "";
  const budget = Number(amount);
  const jurisdiction = env.DURABLE_OBJECT_JURISDICTION;
  if (
    jurisdiction !== undefined &&
    jurisdiction !== "eu" &&
    jurisdiction !== "none"
  ) {
    return null;
  }
  const policy = jurisdiction === "none" ? "standard" : "eu-zdr-approved";
  const key = env.LINKUP_API_KEY;
  if (
    env.RUNTIME_PROFILE !== "cloudflare" ||
    env.LINKUP_PROCESSING_POLICY !== policy ||
    key === undefined ||
    !/^[!-~]+$/u.test(key) ||
    !/^[1-9]\d*$/u.test(amount) ||
    !Number.isSafeInteger(budget) ||
    budget <= 0
  ) {
    return null;
  }
  return { budget, policy, adapter: linkup(key) };
};
const today = () => Math.floor(Date.now() / 86_400_000);
// Pending reservations are negative. They count against the budget until
// settled with the audit event, even if the Worker dies after dispatch.
const spent = (day: number) =>
  sql<number>`(SELECT coalesce(sum(abs(${usage.millidollars})),0) FROM ${usage} WHERE ${usage.day}=${day})`;

export const webSearchPolicy = async (env: Env) => {
  const config = configuration(env);
  if (!config) {
    return null;
  }
  const row = await drizzle(env.DB)
    .select({ used: spent(today()) })
    .from(sql`(SELECT 1)`)
    .get();
  return row !== undefined &&
    row.used + config.adapter.millidollars <= config.budget
    ? config.policy
    : null;
};

const unavailable = () =>
  new Error("Web search is unavailable. Try again later.");
export const searchWeb = async (
  env: Env,
  keys: readonly string[],
  input: unknown
): Promise<WebSearchHit[]> => {
  const config = configuration(env);
  const parsed = webSearchRequestSchema.safeParse(input);
  if (
    !config ||
    !parsed.success ||
    config.policy !== parsed.data.policyRevision
  ) {
    throw unavailable();
  }
  const request = parsed.data;
  const { actor, agentId, chat, requestId, deadline } = await verifyWebGrant(
    keys,
    request
  );
  const authority = authoritySchema.parse({
    subject: { type: "agent", agentId },
    onBehalfOf: actor,
    mode: "interactive",
  });
  const { budget, adapter } = config;
  const day = today();
  const db = drizzle(env.DB);
  // The unique request ID and the UTC day's spend are checked in the
  // same statement. An interrupted dispatch remains charged conservatively.
  const reserved = await db
    .insert(usage)
    .select(
      db
        .select({
          requestId: sql<string>`${requestId}`.as("request_id"),
          day: sql<number>`${day}`.as("day"),
          millidollars: sql<number>`${-adapter.millidollars}`.as(
            "millidollars"
          ),
        })
        .from(sql`(SELECT 1)`)
        .where(sql`${spent(day)} <= ${budget - adapter.millidollars}`)
    )
    .onConflictDoNothing()
    .returning();
  if (!reserved.length) {
    throw unavailable();
  }
  const outcome = await adapter
    .search(request.query, deadline)
    .catch(() => null);
  const millidollars = outcome === "unbilled" ? 0 : adapter.millidollars;
  const hits = outcome === "unbilled" ? null : outcome;
  const domains = new Set(hits?.flatMap(({ host }) => getDomain(host) ?? []));
  const detail = Object.fromEntries(
    [...domains]
      .slice(0, auditDetailMaxKeys - 2)
      .map((domain, i) => [`domain${i + 1}`, domain])
  );
  await recordEvents(
    env,
    [
      {
        actor: delegateActorOf(authority),
        action: hits ? "web.search" : "web.search_failed",
        detail: { chat, count: hits?.length ?? 0, ...detail },
        cost: {
          amount: millidollars / 1000,
          currency: "USD",
        },
      },
    ],
    [
      db
        .update(usage)
        .set({ millidollars })
        .where(eq(usage.requestId, requestId)),
    ]
  );
  if (!hits) {
    throw unavailable();
  }
  return hits;
};
