import { auditDetailMaxKeys, delegateActorOf } from "@grasp-os/shared/audit";
import {
  verifyWebGrant,
  webOpenRequestSchema,
  webSearchRequestSchema,
  webUrlMaxLength,
} from "@grasp-os/shared/capability";
import type {
  WebOpenRequest,
  WebSearchRequest,
} from "@grasp-os/shared/capability";
import type { WebPageText, WebSearchHit } from "@grasp-os/shared/connect";
import { authoritySchema } from "@grasp-os/shared/permissions";
import { eq, lt, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { getDomain } from "tldts";

import { recordEvents } from "../audit.ts";
import { webSearchUsage as usage } from "../db/schema.ts";
import { fromDateFor, linkup } from "./linkup.ts";
import { askablePageOf } from "./public-url.ts";

export interface WebSearchAdapter {
  /** What one query costs, and one page. */
  millidollars: number;
  /** Only explicit refusals release the reservation. Throws when the charge is uncertain. */
  search: (
    query: string,
    deadline: number,
    maxResults: number,
    fromDate?: string
  ) => Promise<WebSearchHit[] | "unbilled">;
  /** The page at `url`, as `search` settles its charge. */
  open: (url: URL, deadline: number) => Promise<WebPageText | "unbilled">;
}

/** Shared wall-clock budget for one parallel batch of up to 3 Linkup queries. */
const batchTimeoutMs = 3000;

/** Results requested from Linkup per query: 6 for single-query calls, 5 for 2–3-query batches. */
const maxResultsPerQuery = (queryCount: number) => (queryCount === 1 ? 6 : 5);

/** Most unique pages returned across one search batch: 6 for 1 query, 8 for 2–3 queries. */
const maxMergedHits = (queryCount: number) => (queryCount === 1 ? 6 : 8);

const dedupeKey = (rawUrl: string): string => {
  const parsed = URL.parse(rawUrl);
  if (!parsed) {
    return rawUrl;
  }
  parsed.hash = "";
  return parsed.href;
};

/** Interleave hits across parallel query results, deduplicating by normalized HTTPS URL. */
const mergeHits = (
  batches: readonly (readonly WebSearchHit[])[],
  limit: number
) => {
  const seen = new Set<string>();
  const merged: WebSearchHit[] = [];
  let longest = 0;
  for (const batch of batches) {
    longest = Math.max(longest, batch.length);
  }
  for (let index = 0; index < longest && merged.length < limit; index += 1) {
    for (const batch of batches) {
      const hit = batch[index];
      if (hit === undefined) {
        continue;
      }
      const key = dedupeKey(hit.url);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(hit);
      if (merged.length >= limit) {
        break;
      }
    }
  }
  return merged;
};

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

/**
 * Forgets the searches of days whose spend is no longer read. The day
 * before today's is kept too: it still guards a request signed just before
 * midnight against a replay.
 */
export const pruneWebSearchUsage = async (env: Env): Promise<void> => {
  await drizzle(env.DB)
    .delete(usage)
    .where(lt(usage.day, today() - 1));
};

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

type WebAnswer<T> = { value: T; count: number; hosts: string[] } | undefined;

/**
 * One request a chat's agent signed, a search or a page: reserves what it may
 * cost, runs it, and records what it did and cost as it settles.
 */
const dispatch = async <T>(
  env: Env,
  keys: readonly string[],
  request: WebSearchRequest | WebOpenRequest,
  config: NonNullable<ReturnType<typeof configuration>>,
  calls: number,
  run: (deadline: number) => Promise<{ answer: WebAnswer<T>; billed: number }>
): Promise<T> => {
  const { actor, agentId, chat, requestId, deadline, operation } =
    await verifyWebGrant(keys, request);
  const authority = authoritySchema.parse({
    subject: { type: "agent", agentId },
    onBehalfOf: actor,
    mode: "interactive",
  });
  const { budget, adapter } = config;
  const reservedMillidollars = calls * adapter.millidollars;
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
          millidollars: sql<number>`${-reservedMillidollars}`.as(
            "millidollars"
          ),
        })
        .from(sql`(SELECT 1)`)
        .where(sql`${spent(day)} <= ${budget - reservedMillidollars}`)
    )
    .onConflictDoNothing()
    .returning();
  if (!reserved.length) {
    throw unavailable();
  }
  const { answer, billed } = await run(deadline);
  const millidollars = billed * adapter.millidollars;
  const domains = new Set(
    answer?.hosts.flatMap((host) => getDomain(host) ?? [])
  );
  const detail = Object.fromEntries(
    [...domains]
      .slice(0, auditDetailMaxKeys - 3)
      .map((domain, i) => [`domain${i + 1}`, domain])
  );
  await recordEvents(
    env,
    [
      {
        actor: delegateActorOf(authority),
        action: answer ? operation : `${operation}_failed`,
        detail: {
          chat,
          count: answer?.count ?? 0,
          ...("queries" in request ? { queries: calls } : {}),
          ...detail,
        },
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
  if (!answer) {
    throw unavailable();
  }
  return answer.value;
};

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
  const { queries, freshness } = parsed.data;
  const queryCount = queries.length;
  return await dispatch(
    env,
    keys,
    parsed.data,
    config,
    queryCount,
    async (deadline) => {
      const batchDeadline = Math.min(deadline, Date.now() + batchTimeoutMs);
      const fromDate =
        freshness === undefined ? undefined : fromDateFor(freshness);
      const outcomes = await Promise.all(
        queries.map(
          async (query) =>
            await config.adapter
              .search(
                query,
                batchDeadline,
                maxResultsPerQuery(queryCount),
                fromDate
              )
              .catch(() => null)
        )
      );
      const billed = outcomes.filter((each) => each !== "unbilled").length;
      const succeeded = outcomes.filter((each): each is WebSearchHit[] =>
        Array.isArray(each)
      );
      if (succeeded.length === 0) {
        return { answer: undefined, billed };
      }
      const hits = mergeHits(succeeded, maxMergedHits(queryCount));
      return {
        answer: {
          value: hits,
          count: hits.length,
          hosts: hits.map(({ host }) => host),
        },
        billed,
      };
    }
  );
};

/**
 * Opens one public page, by the same key, budget and audit as a search. Only
 * under the standard terms: whether the EU ones (`eu-zdr-approved`) cover
 * Linkup's fetch as they do its search isn't confirmed.
 */
export const openWebPage = async (
  env: Env,
  keys: readonly string[],
  input: unknown
): Promise<WebPageText> => {
  const config = configuration(env);
  const parsed = webOpenRequestSchema.safeParse(input);
  const url = parsed.success
    ? askablePageOf(parsed.data.url, webUrlMaxLength)
    : undefined;
  if (
    !config ||
    !parsed.success ||
    url === undefined ||
    config.policy !== "standard" ||
    config.policy !== parsed.data.policyRevision
  ) {
    throw unavailable();
  }
  return await dispatch(env, keys, parsed.data, config, 1, async (deadline) => {
    const page = await config.adapter.open(url, deadline).catch(() => null);
    return page === null || page === "unbilled"
      ? { answer: undefined, billed: page === null ? 1 : 0 }
      : { answer: { value: page, count: 1, hosts: [page.host] }, billed: 1 };
  });
};
