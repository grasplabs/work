import { actorOf } from "@grasp-os/shared/audit";
import { modelErrors } from "@grasp-os/shared/models";
import type { Identity } from "@grasp-os/shared/rpc";
import type { z } from "zod";

import type { HomePrompt } from "./home-skills.ts";
import {
  aiRoutesOf,
  readAiSettings,
  smallModelOf,
} from "./models/ai-model-choice.ts";
import { parseModelRef } from "./models/catalog.ts";
import type { ModelAnswer } from "./models/models.ts";
import {
  models,
  SmallModelChangedError,
  structuredSystem,
} from "./models/models.ts";
import { workspace } from "./platform/durable-objects.ts";
import { personalWorkspaceId } from "./platform/personal-workspace.ts";

// Every model call a person's Home makes (the triage of home-brief.ts, the
// drafts of home-drafts.ts), and what Home may spend on them on one of the
// company's days: kept in their own Workspace object (`home_spend`) in
// millionths of a US dollar, at the provider's list prices, as the gateway
// says each call cost. A usual day stays well under both bounds, so every
// mail that asks for a reply has one ready. Past the first no card is
// prepared before someone asks for it; past the second nothing runs in the
// background until the company's next day. What a person asks for themself
// always runs, and counts. The most a call can cost (`projectedSpendOf`:
// all it sends, and the whole answer it may give) is reserved before it is
// made, in the same transaction as the check of the bound, and a call whose
// reservation would pass its own caller's bound isn't made: neither one
// dear call nor several at once pass it. The call goes to the model it was
// reserved for or isn't made: when the organization chose another
// meanwhile, the reservation is let go of and made anew at that one's
// price, against the same bound. What a call did cost takes its place
// after. One that fails keeps its reservation: the gateway doesn't say
// what it cost, and letting go of it would let a call that keeps failing
// run past the bound unseen.
//
// A model too dear for that envelope (a client's own choice) never fits its
// reservation: nothing runs by itself then, and Home still makes what the
// person asks for.

/** The bounds of a day, in millionths of a US dollar. */
export const homeSpendLimits = {
  /** 20 cents, a full day's mail prepared: nothing is prepared ahead any more. */
  ahead: 200_000,
  /** 25 cents: nothing runs in the background any more. */
  background: 250_000,
  /** 50 cents, kept apart (`soulsShareOf`): the person's own Souls write no reply any more that nobody asked for (home-soul.ts). */
  souls: 500_000,
} as const;

/**
 * What a person's own Souls write on Home counts under, on the company's
 * day `day`. Their replies come from the organization's main model, so a
 * few of them would use up what Home's own calls may spend.
 */
export const soulsShareOf = (day: string): string => `${day} souls`;

/** Thrown in place of a call that would take Home past its share of the day. */
export class HomeSpentError extends Error {
  constructor() {
    super("Home spent its share of the day on models");
    this.name = "HomeSpentError";
  }
}

/**
 * Bytes of a request to a token, on the low side so what is reserved is on
 * the high one: mail in European languages takes three or four, JSON,
 * addresses and Chinese down to two.
 */
const bytesPerToken = 2;

/**
 * The most a call of `model` with `prompt` can cost, in millionths of a US
 * dollar, when its answer must match `schema`, which the gateway sends with
 * it, takes `maxTokens` at most and is asked for `attempts` times: 0 for a
 * model with no list price (a client's own endpoint).
 */
export const projectedSpendOf = (
  model: string,
  { system, prompt }: HomePrompt,
  { schema, maxTokens }: { schema: z.ZodType; maxTokens: number },
  attempts: 1 | 2 = 1
): number => {
  const prices = parseModelRef(model)?.catalog.cost;
  if (prices === undefined) {
    return 0;
  }
  const bytes = new TextEncoder().encode(
    structuredSystem(system, schema) + prompt
  ).length;
  // Prices are US dollars a million tokens, so tokens times price is
  // millionths of a dollar. Asked again, it reads its first answer too.
  return Math.ceil(
    attempts *
      ((bytes / bytesPerToken) * prices.input + maxTokens * prices.output) +
      (attempts - 1) * maxTokens * prices.input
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

/** What a call of a person's Home asks. */
interface HomeCall<Output> {
  prompt: HomePrompt;
  purpose: string;
  schema: z.ZodType<Output>;
  /** The sources the prompt holds, for the audit log. */
  provenance: string[];
  /** Throws, before each request, once the prompt may no longer be sent. */
  reauthorize?: () => Promise<void>;
  /** Most tokens it may answer, what it thinks first among them. */
  maxTokens: number;
  timeoutMs: number;
  /** The small model, when the caller read it already. */
  modelId?: string | undefined;
}

/**
 * Sends `call`, `reserved` on `day` for the model `modelId`, and puts what
 * it cost in the reservation's place. When the organization chose another
 * model since, nothing was sent: the reservation is let go of, and
 * `startOver` makes the call for the new one.
 */
const sendReserved = async <Output>(
  env: Env,
  person: Identity,
  call: HomeCall<Output>,
  {
    day,
    asked,
    modelId,
    reserved,
  }: { day: string; asked: boolean; modelId: string; reserved: number },
  startOver: (call: HomeCall<Output>) => Promise<Output>
): Promise<Output> => {
  const own = workspace(env, personalWorkspaceId(person.userId));
  let answer: ModelAnswer<Output>;
  try {
    answer = await models(env).small(
      {
        purpose: call.purpose,
        trigger: actorOf(person),
        work: { platform: "home_briefing" },
        effort: "low",
        maxTokens: call.maxTokens,
        askAgain: asked,
        timeoutMs: call.timeoutMs,
        provenance: call.provenance,
        ...(call.reauthorize === undefined
          ? {}
          : { reauthorize: call.reauthorize }),
        system: call.prompt.system,
        input: call.prompt.prompt,
        schema: call.schema,
      },
      modelId
    );
  } catch (error) {
    if (!(error instanceof SmallModelChangedError)) {
      throw error;
    }
    await own.settleHomeSpend(person.userId, day, reserved, 0);
    return await startOver({ ...call, modelId: error.model });
  }
  await own.settleHomeSpend(
    person.userId,
    day,
    reserved,
    Math.ceil(answer.cost * 1_000_000)
  );
  return answer.output;
};

/**
 * One call of `person`'s Home to the organization's model for small tasks,
 * counted on the company's day `day`. Throws `HomeSpentError`, before
 * anything is sent, when nobody asked for it and the day's share is spent;
 * and whatever the gateway throws. One the organization changed its model
 * under, before it was sent, starts over for the new one.
 */
export const homeModelCall = async <Output>(
  env: Env,
  person: Identity,
  { day, caller }: { day: string; caller: HomeCaller },
  call: HomeCall<Output>
): Promise<Output> => {
  const own = workspace(env, personalWorkspaceId(person.userId));
  const modelId = call.modelId ?? (await activeSmallModel(env));
  if (modelId === undefined) {
    throw modelErrors.create("model.no_provider");
  }
  // An answer that doesn't fit is asked for once more only when the person
  // waits for it: in the background, the next run tries again.
  const asked = caller === "asked";
  const projected = projectedSpendOf(modelId, call.prompt, call, asked ? 2 : 1);
  const reserved = await own.reserveHomeSpend(
    person.userId,
    day,
    projected,
    asked ? null : homeSpendLimits[caller]
  );
  if (!reserved) {
    throw new HomeSpentError();
  }
  return await sendReserved(
    env,
    person,
    call,
    { day, asked, modelId, reserved: projected },
    async (again) => await homeModelCall(env, person, { day, caller }, again)
  );
};
