import type { Usage } from "@earendil-works/pi-ai";
import { cacheTokensFit } from "@grasp-os/shared/admin-command";
import type { ProviderTokens } from "@grasp-os/shared/admin-command";
import { graspAi } from "@grasp-os/shared/ai-providers";
import { isRecord } from "@grasp-os/shared/json";
import { errorFields, log } from "@grasp-os/shared/log";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import type { DrizzleD1Database } from "drizzle-orm/d1";

import { graspAiLimitKind } from "./ai-model-choice.ts";
import { graspAiRequests } from "./db/core/schema.ts";
import { isUniqueViolation, retriedBatch } from "./db/d1.ts";
import type { ModelRef } from "./model-catalog.ts";
import { listPricesOf, nanosPerDollar, usageCost } from "./model-prices.ts";
import type { ListPrices } from "./model-prices.ts";
import { spendMonth } from "./model-spend.ts";

// Shadow accounting only. Provider list cost is neither a provider invoice
// nor authorization to debit a customer. One D1 per organization.

export interface Quote {
  prices: ListPrices;
  reservedNanos: number;
}

/** Hold the most the provider can report, including an entirely new cache
 * and the most expensive tier. Neither the request's size nor an expected
 * cache hit can establish a hard limit on its input: images, files, sealed
 * thinking and what the provider adds itself count for more than they
 * weigh. Only its answer has one, the cap it is sent with (`answerCapOf`).
 * So a monthly limit under what one request holds on the model lets none
 * of its requests through. */
export const quoteModel = (
  { provider, id, catalog }: ModelRef,
  answerCap: number = catalog.maxTokens
): Quote => {
  const prices = listPricesOf(provider, id, catalog.cost);
  // Some catalog windows are the price break, not the extended window the
  // provider accepts.
  const window =
    (prices.tiers?.length ?? 0) > 0
      ? Math.max(1_048_576, catalog.contextWindow)
      : catalog.contextWindow;
  const reservedNanos = Math.max(
    ...[prices, ...(prices.tiers ?? [])].map((rate) => {
      const input = Math.max(
        rate.input,
        rate.cacheRead,
        rate.cacheWrite,
        provider === "anthropic" ? rate.input * 2 : 0
      );
      return Math.ceil((window * input + answerCap * rate.output) * 1000);
    })
  );
  return { prices, reservedNanos };
};

/** A number of tokens, as opposed to whatever else a provider sent. */
export const isCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

/** The cap on the answer in the request as pi made it: Anthropic's
 * `max_tokens` and OpenAI's `max_output_tokens`. Both hold an answer to it,
 * thinking included, and pi has raised a caller's cap for thinking by
 * then. None for a request without a usable one. */
export const answerCapOf = (payload: unknown): number | undefined => {
  if (!isRecord(payload)) {
    return undefined;
  }
  const cap = payload.max_tokens ?? payload.max_output_tokens;
  return isCount(cap) && cap > 0 ? cap : undefined;
};

/** `tokens`, unless they can't be one answer's. */
const wholeTokens = (tokens: ProviderTokens): ProviderTokens | undefined =>
  tokens.inputTokens > 0 && cacheTokensFit(tokens) ? tokens : undefined;

/** Anthropic counts cached tokens apart from its input, and may leave out
 * what it didn't cache. */
const anthropicTokens = (
  usage: Record<string, unknown>
): ProviderTokens | undefined => {
  const { input_tokens: input, output_tokens: output } = usage;
  const read = usage.cache_read_input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  const lifetimes = usage.cache_creation ?? {};
  const hour = isRecord(lifetimes)
    ? (lifetimes.ephemeral_1h_input_tokens ?? 0)
    : undefined;
  return isCount(input) &&
    isCount(output) &&
    isCount(read) &&
    isCount(write) &&
    isCount(hour)
    ? wholeTokens({
        inputTokens: input + read + write,
        outputTokens: output,
        cacheReadTokens: read,
        cacheWriteTokens: write,
        cacheWriteHourTokens: hour,
      })
    : undefined;
};

/** OpenAI counts cached tokens inside its input. A missing count of writes
 * matters only for a model that charges for them. */
const openAiTokens = (
  usage: unknown,
  chargesWrites: boolean
): ProviderTokens | undefined => {
  if (!isRecord(usage) || !isRecord(usage.input_tokens_details)) {
    return undefined;
  }
  const { input_tokens: input, output_tokens: output } = usage;
  const { cached_tokens: read, cache_write_tokens: told } =
    usage.input_tokens_details;
  const write = chargesWrites ? told : (told ?? 0);
  return isCount(input) && isCount(output) && isCount(read) && isCount(write)
    ? wholeTokens({
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: read,
        cacheWriteTokens: write,
        cacheWriteHourTokens: 0,
      })
    : undefined;
};

/** Follows one answer's events as the provider sent them and gives what
 * they end up counting, once they gave every count its price depends on. pi
 * reads a missing or broken count as none, so its usage alone cannot tell.
 * Nor can this alone: an event is seen here before pi takes it in, which
 * may fail (`countedAs`). */
export const usageCounter = ({ catalog }: ModelRef) => {
  let anthropic: Record<string, unknown> = {};
  let sofar: ProviderTokens | undefined;
  let counted: ProviderTokens | undefined;
  return (event: unknown): ProviderTokens | undefined => {
    if (!isRecord(event)) {
      return counted;
    }
    if (event.type === "message_start") {
      const { message } = event;
      anthropic =
        isRecord(message) && isRecord(message.usage) ? message.usage : {};
      sofar = undefined;
      counted = undefined;
    } else if (event.type === "message_delta") {
      // The final count is often of the output alone: the input is then
      // as the answer's start said.
      const usage = isRecord(event.usage) ? event.usage : {};
      anthropic = {
        ...anthropic,
        ...Object.fromEntries(
          Object.entries(usage).filter(([, value]) => value !== null)
        ),
      };
      sofar = isCount(usage.output_tokens)
        ? anthropicTokens(anthropic)
        : undefined;
    } else if (event.type === "message_stop") {
      // Each count is of the answer so far: only its end makes one final.
      counted = sofar;
    } else if (
      event.type === "response.completed" ||
      event.type === "response.incomplete"
    ) {
      counted = isRecord(event.response)
        ? openAiTokens(event.response.usage, catalog.cost.cacheWrite > 0)
        : undefined;
    }
    return counted;
  };
};

/** Whether `usage`, which is what gets priced, is the provider's own whole
 * count (`usageCounter`) in every token. */
export const countedAs = (
  counted: ProviderTokens | undefined,
  usage: Usage
): boolean =>
  counted !== undefined &&
  counted.inputTokens === usage.input + usage.cacheRead + usage.cacheWrite &&
  counted.outputTokens === usage.output &&
  counted.cacheReadTokens === usage.cacheRead &&
  counted.cacheWriteTokens === usage.cacheWrite &&
  counted.cacheWriteHourTokens === (usage.cacheWrite1h ?? 0);

/** Whether the provider's status says it took nothing on. Timeouts,
 * conflicts and a cancelled request may describe work already under way. */
export const tookNothing = (status: number): boolean =>
  status >= 400 && status < 500 && ![408, 409, 499].includes(status);

export interface Reservation {
  id: string;
  period: string;
  reservedNanos: number;
}

const fitsBudget = (
  period: string,
  reservedNanos: number
) => sql`${reservedNanos}
      + coalesce((SELECT spent_nanos FROM grasp_ai_months WHERE period = ${period}), 0)
      + coalesce((SELECT sum(held_nanos) FROM grasp_ai_requests WHERE period = ${period} AND held_nanos > 0), 0)
      <= ${nanosPerDollar} * coalesce((
        SELECT CASE WHEN json_type(value, '$.limitUsd') = 'integer'
          AND json_extract(value, '$.limitUsd') BETWEEN 1 AND ${graspAi.maxMonthlyLimitUsd}
          THEN json_extract(value, '$.limitUsd') ELSE 0 END
        FROM org_settings WHERE kind = ${graspAiLimitKind}
      ), ${graspAi.monthlyLimitUsd})`;

/** Avoid accepting a chat that cannot start. A chat names no cap of its
 * own, so this asks for what its first request holds. Only the conditional
 * insert below authorizes spending. */
export const canStart = async (env: Env, ref: ModelRef) => {
  const { reservedNanos } = quoteModel(ref);
  const row = await drizzle(env.DB).get<{ ok: number }>(
    sql`SELECT ${fitsBudget(spendMonth(env), reservedNanos)} AS ok`
  );
  return row.ok === 1;
};

const pending = (id: string) =>
  and(eq(graspAiRequests.id, id), eq(graspAiRequests.state, "pending"));

const providerId = /^[a-zA-Z0-9._:-]{1,128}$/u;

const providerIdOf = (id: string | undefined): string | null =>
  id !== undefined && providerId.test(id) ? id : null;

/** The answer's tokens a second taken for one nobody saw all of. */
const unseenTokensPerSecond = 100;

/** What a request that ended without the provider's whole count is taken to
 * have cost: `usage`, as far as it is known or estimated, but with an answer
 * as long as the `ms` since it was sent allowed, up to its cap. A model may
 * think for minutes and show little or nothing of it, and all of it is
 * billed. 0 when nothing is known of its prompt. */
export const unseenNanosOf = (
  { provider, id, catalog }: ModelRef,
  usage: Usage,
  {
    ms,
    answerCap = catalog.maxTokens,
  }: { ms: number; answerCap?: number | undefined }
): number => {
  if (usage.input + usage.cacheRead + usage.cacheWrite === 0) {
    return 0;
  }
  const unseen = Math.min(
    Math.ceil((Math.max(0, ms) / 1000) * unseenTokensPerSecond),
    answerCap
  );
  return (
    usageCost(
      { provider, id, model: catalog },
      { ...usage, output: Math.max(usage.output, unseen) }
    ) * nanosPerDollar
  );
};

/** What a request without the provider's whole count goes on holding: twice
 * what it is taken to have cost, never more than it was reserved at.
 * The reservation is for the longest request the model takes, so keeping
 * it whole would close the month to everyone after a few stopped answers.
 * Twice, for what such a count can't see: a prompt written to the cache,
 * at up to twice the price of input, and text that takes more tokens than
 * usual. Without one, all of it. */
export const heldFor = (
  { reservedNanos }: Pick<Reservation, "reservedNanos">,
  estimatedNanos: number
): number =>
  estimatedNanos > 0
    ? Math.min(reservedNanos, Math.ceil(estimatedNanos * 2))
    : reservedNanos;

/** Ends a request that got no answer, at what it goes on holding: nothing
 * for one unsent or explicitly refused, and `heldFor` for one whose outcome
 * is unknown, until it is checked against provider records.
 * Never throws: a hold this can't end stays pending, and so counted and,
 * after an hour, shown for review. */
export const endUnanswered = async (
  env: Pick<Env, "DB">,
  { id }: Pick<Reservation, "id">,
  heldNanos: number,
  providerRequestId?: string
): Promise<void> => {
  try {
    await retriedBatch(
      async () =>
        await drizzle(env.DB)
          .update(graspAiRequests)
          .set({
            state: heldNanos === 0 ? "refused" : "review",
            heldNanos,
            providerRequestId: providerIdOf(providerRequestId),
            endedAt: new Date(),
          })
          .where(pending(id))
    );
  } catch (error) {
    log.error("model.hold_not_ended", { ...errorFields(error), request: id });
  }
};

/** No read-then-write race, including with a staff limit change. The insert
 * has to win before sending anything. Never retry dispatch on a lost ACK.
 * The request's ID is made here, new for each try, so when D1 loses its
 * answer a row under that ID can only be this try's own, unsent, and is
 * released. Not when D1 says the ID was taken: that row is not proved ours,
 * and its hold stays. */
export const reserveRequest = async (
  env: Pick<Env, "DB" | "SPEND_MONTH">,
  model: string,
  { prices, reservedNanos }: Quote
): Promise<Reservation | undefined> => {
  if (!Number.isSafeInteger(reservedNanos) || reservedNanos <= 0) {
    throw new Error("Missing Grasp AI reservation price");
  }
  const id = crypto.randomUUID();
  const now = new Date();
  const period = spendMonth(env, now);
  const snapshot = JSON.stringify({
    version: 1,
    usdPerMillion: prices,
    cacheWriteHourMultiplier: 2,
  });
  try {
    const result = await drizzle(env.DB).run(sql`
    INSERT INTO grasp_ai_requests
      (id, period, model, prices, reserved_nanos, held_nanos, state, created_at)
    SELECT ${id}, ${period}, ${model}, ${snapshot}, ${reservedNanos}, ${reservedNanos}, 'pending', ${now.getTime()}
    WHERE ${fitsBudget(period, reservedNanos)}
  `);
    return result.meta.changes === 1
      ? { id, period, reservedNanos }
      : undefined;
  } catch (error) {
    if (!isUniqueViolation(error)) {
      await endUnanswered(env, { id }, 0);
    }
    throw error;
  }
};

export interface Settlement {
  reservation: Reservation;
  /** What an estimate's hold goes by (`heldFor`). */
  unseenNanos: number;
  providerRequestId?: string;
  cacheWriteHourTokens?: number;
}

/** In the same batch as the idempotent usage insert. A partial count
 * is an estimate: the overview shows it, and the limit goes on holding for
 * it (`heldFor`) until staff settle it. */
export const settleRequest = (
  db: DrizzleD1Database,
  {
    reservation,
    unseenNanos,
    providerRequestId,
    cacheWriteHourTokens,
  }: Settlement,
  { costNanos, estimated }: { costNanos: number; estimated: boolean },
  at: Date
) =>
  db
    .update(graspAiRequests)
    .set({
      state:
        estimated || costNanos > reservation.reservedNanos
          ? "review"
          : "reported",
      heldNanos: estimated ? heldFor(reservation, unseenNanos) : 0,
      providerRequestId: providerIdOf(providerRequestId),
      cacheWriteHourTokens: cacheWriteHourTokens ?? 0,
      endedAt: at,
    })
    .where(pending(reservation.id));
