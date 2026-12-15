import { actorOf } from "@grasp-os/shared/audit";
import { modelErrors } from "@grasp-os/shared/models";
import type { Identity } from "@grasp-os/shared/rpc";
import type { z } from "zod";

import { aiRoutesOf, readAiSettings, smallModelOf } from "./ai-model-choice.ts";
import { workspace } from "./durable-objects.ts";
import type { HomePrompt } from "./home-skills.ts";
import { parseModelRef } from "./model-catalog.ts";
import { models } from "./models.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// Every model call a person's Home makes (the triage of home-brief.ts, the
// drafts of home-drafts.ts), and what Home may spend on them on one of the
// company's days: kept in their own Workspace object (`home_spend`) in
// millionths of a US dollar, at the provider's list prices, as the gateway
// says each call cost. Past the first bound no card is prepared before
// someone opens it; past the second nothing runs in the background until
// the company's next day. What a person asks for themself always runs,
// and counts. About what a call will cost (`projectedSpendOf`) is reserved
// before it is made, in the same transaction as the check of the bound, so
// neither one dear call nor several at once pass it; what it did cost
// takes its place after. One that fails keeps its reservation: the gateway
// doesn't say what it cost, and letting go of it would let a call that
// keeps failing run past the bound unseen.

/** The bounds of a day, in millionths of a US dollar. */
export const homeSpendLimits = {
  /** 0.8 cents: nothing is prepared ahead any more. */
  ahead: 8000,
  /** 1 cent: nothing runs in the background any more. */
  background: 10_000,
} as const;

/** Thrown in place of a call that would take Home past its share of the day. */
export class HomeSpentError extends Error {
  constructor() {
    super("Home spent its share of the day on models");
    this.name = "HomeSpentError";
  }
}

/** Bytes of a prompt to a token, at the fewest usual: an estimate on the high side. */
const bytesPerToken = 3;

/** Tokens a call of Home's is expected to answer, on the high side. */
const answerTokens = 1500;

/**
 * About what a call of `model` with `prompt` will cost, in millionths of a
 * US dollar: 0 for a model with no list price (a client's own endpoint).
 */
export const projectedSpendOf = (
  model: string,
  { system, prompt }: HomePrompt
): number => {
  const prices = parseModelRef(model)?.catalog.cost;
  if (prices === undefined) {
    return 0;
  }
  const bytes = new TextEncoder().encode(system + prompt).length;
  // Prices are US dollars a million tokens, so tokens times price is
  // millionths of a dollar.
  return Math.ceil(
    (bytes / bytesPerToken) * prices.input + answerTokens * prices.output
  );
};

/** The organization's active small model ID right now, or undefined when no model is configured. */
export const activeSmallModel = async (
  env: Env
): Promise<string | undefined> => {
  const [routes, { choice, source, small, grasp }] = await Promise.all([
    aiRoutesOf(env),
    readAiSettings(env),
  ]);
  return smallModelOf(routes, choice, source, small, grasp);
};

/**
 * Who a call is made for: the person, who asked for it (`asked`), or
 * nobody yet: what Home makes ready `ahead`, or refreshes in the
 * `background`.
 */
export type HomeCaller = "asked" | "ahead" | "background";

/**
 * One call of `person`'s Home to the organization's model for small tasks,
 * counted on the company's day `day`. Throws `HomeSpentError`, before
 * anything is sent, when nobody asked for it and the day's share is spent;
 * and whatever the gateway throws.
 */
export const homeModelCall = async <Output>(
  env: Env,
  person: Identity,
  { day, caller }: { day: string; caller: HomeCaller },
  call: {
    prompt: HomePrompt;
    purpose: string;
    schema: z.ZodType<Output>;
    /** The sources the prompt holds, for the audit log. */
    provenance: string[];
    timeoutMs: number;
    /** The small model, when the caller read it already. */
    modelId?: string | undefined;
  }
): Promise<Output> => {
  const own = workspace(env, personalWorkspaceId(person.userId));
  const modelId = call.modelId ?? (await activeSmallModel(env));
  if (modelId === undefined) {
    throw modelErrors.create("model.no_provider");
  }
  const projected = projectedSpendOf(modelId, call.prompt);
  const reserved = await own.reserveHomeSpend(
    person.userId,
    day,
    projected,
    caller === "asked" ? null : homeSpendLimits[caller]
  );
  if (!reserved) {
    throw new HomeSpentError();
  }
  const { output, cost } = await models(env).small({
    purpose: call.purpose,
    trigger: actorOf(person),
    work: { platform: "home_briefing" },
    effort: "low",
    timeoutMs: call.timeoutMs,
    provenance: call.provenance,
    system: call.prompt.system,
    input: call.prompt.prompt,
    schema: call.schema,
  });
  await own.settleHomeSpend(
    person.userId,
    day,
    projected,
    Math.ceil(cost * 1_000_000)
  );
  return output;
};
