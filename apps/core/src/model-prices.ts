import type { Api, Model, Usage } from "@earendil-works/pi-ai";
import { calculateCost } from "@earendil-works/pi-ai/models";
import type { ProviderTokens } from "@grasp-os/shared/admin-command";
import { jsonOf } from "@grasp-os/shared/request-body";
import { z } from "zod";

// What a model request cost, in US dollars at its provider's list prices:
// pi's own `calculateCost` over the usage the provider reported, which
// prices a model's tiers (past a number of prompt tokens, all of a request
// at the tier's prices: OpenAI's GPT-5.4 and later past 272K) and
// Anthropic's one-hour cache writes. Anthropic's long-context premium,
// which pi's catalog doesn't price, is added here as a tier
// (`listPricesOf`). An estimate for an overview, never a bill: the
// provider's invoice is the bill.

export const nanosPerDollar = 1_000_000_000;

/** A model's prices as pi's catalog gives them: US dollars per million tokens. */
export type ListPrices = Model<Api>["cost"];

/** The prompt tokens past which Anthropic's long-context premium applies. */
const longContextTokens = 200_000;

/**
 * The Claude models that may be charged Anthropic's long-context premium:
 * 2x input and 1.5x output (cache prices scaled with input) for a whole
 * request whose prompt, cached tokens included, is over 200K tokens.
 *
 * Source: Anthropic's pricing page, "Long context pricing"
 * (https://platform.claude.com/docs/en/about-claude/pricing), read on
 * 2026-10-10. It confirms that Claude 4.6 and later models (except Haiku
 * 5.5, which pi's catalog doesn't offer) take the full 1M window at
 * standard prices. It no longer states the premium for earlier models,
 * so Sonnet 4.5 and Sonnet 4, the earlier models with a window past 200K,
 * carry it here to be safe: their 1M-context beta was priced 2x/1.5x
 * past 200K. Opus 4.5 and Haiku 4.5 have a 200K window, so they can't
 * reach it.
 */
const longContextPremium = /^claude-sonnet-4(?:-5)?(?:-\d{8})?$/u;

/**
 * A model's prices as pi's catalog gives them, with Anthropic's
 * long-context premium as a tier past 200K prompt tokens for the models
 * that carry it, which the catalog leaves out.
 */
export const listPricesOf = (
  provider: string,
  id: string,
  prices: ListPrices
): ListPrices => {
  if (provider !== "anthropic" || !longContextPremium.test(id)) {
    return prices;
  }
  const { input, output, cacheRead, cacheWrite } = prices;
  return {
    ...prices,
    tiers: [
      ...(prices.tiers ?? []),
      {
        inputTokensAbove: longContextTokens,
        input: input * 2,
        output: output * 1.5,
        cacheRead: cacheRead * 2,
        cacheWrite: cacheWrite * 2,
      },
    ],
  };
};

/**
 * What `usage` cost on `model` (pi's catalog entry of `provider`'s model
 * `id`), in US dollars at its list prices (`listPricesOf`), as pi's
 * `calculateCost` prices it; 0 for a count that isn't one.
 */
export const usageCost = (
  { provider, id, model }: { provider: string; id: string; model: Model<Api> },
  usage: Usage
): number => {
  const { total } = calculateCost(
    { ...model, cost: listPricesOf(provider, id, model.cost) },
    // pi writes the cost into the usage it is given: never the caller's.
    { ...usage, cost: { ...usage.cost } }
  );
  return Number.isFinite(total) && total > 0 ? total : 0;
};

const rate = z.number().nonnegative();
const rates = {
  input: rate,
  output: rate,
  cacheRead: rate,
  cacheWrite: rate,
};

/** The prices a request on Grasp's AI was reserved at, as its row keeps
 * them (`reserveRequest`). Anything else is not priced. */
const frozenPricesSchema = z.strictObject({
  version: z.literal(1),
  usdPerMillion: z.strictObject({
    ...rates,
    tiers: z
      .array(
        z.strictObject({ ...rates, inputTokensAbove: z.int().nonnegative() })
      )
      .exactOptional(),
  }),
  // What pi's `calculateCost` charges for them.
  cacheWriteHourMultiplier: z.literal(2),
});

/**
 * What `used`, as the provider's records count it, cost at the prices
 * `frozen` when the request was made, never today's, in billionths of a
 * dollar; null where they can't be priced exactly.
 */
export const frozenListNanos = (
  catalog: Model<Api>,
  frozen: string | null,
  used: ProviderTokens
): number | null => {
  const prices = frozenPricesSchema.safeParse(jsonOf(frozen ?? ""));
  if (!prices.success) {
    return null;
  }
  const { total } = calculateCost(
    { ...catalog, cost: prices.data.usdPerMillion },
    {
      input: used.inputTokens - used.cacheReadTokens - used.cacheWriteTokens,
      output: used.outputTokens,
      cacheRead: used.cacheReadTokens,
      cacheWrite: used.cacheWriteTokens,
      cacheWrite1h: used.cacheWriteHourTokens,
      totalTokens: used.inputTokens + used.outputTokens,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    }
  );
  const nanos = Math.round(total * nanosPerDollar);
  return Number.isSafeInteger(nanos) ? nanos : null;
};
