import {
  aiCredentialPlaceholder,
  decisionModelId,
  decisionRouteOf,
} from "@grasp-os/shared/ai-providers";
import type { AuditActor } from "@grasp-os/shared/audit";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";

import { aiRoutesOf, graspAiOf, readAiSettings } from "./ai-model-choice.ts";
import {
  decisionBatches,
  decisionDeadlineMs,
  decisionSpend,
  projectedDecisionSpend,
  readDecision,
} from "./home-decision.ts";
import type { InboxDecision } from "./home-decision.ts";
import { graspAiMonth, spendMonth } from "./model-spend.ts";
import { decisionFetch } from "./model-transport-connect.ts";
import { keepingProvenance, recordResponse } from "./model-usage.ts";

const purpose = "home.inbox.decision";
const provider = "vertex-decisions";

const approved = async (env: Env, url: string, signal: AbortSignal) => {
  const { source, grasp } = await readAiSettings(env);
  if (source !== "grasp" || signal.aborted) {
    return false;
  }
  const [routes, month] = await Promise.all([
    aiRoutesOf(env),
    graspAiMonth(env, spendMonth(env)),
  ]);
  return (
    routes.decisionUrl === url &&
    graspAiOf(routes, grasp) !== undefined &&
    !month.reached &&
    !signal.aborted
  );
};

const signalOf = (own: AbortSignal, caller?: AbortSignal) =>
  caller ? AbortSignal.any([own, caller]) : own;

/** One optional stage per refresh. Only the indexes safe to filter leave
 * this function. A failed stage discards every decision, including earlier
 * successes, but never discards the usage they incurred. */
export const decideInbox = async (
  env: Env,
  call: InboxDecision & { trigger: AuditActor; provenance: readonly string[] }
) => {
  const route = decisionRouteOf(env);
  const filtered: number[] = [];
  const fallback = {
    filtered: [],
    microDollars: 0,
    requests: 0,
    inputTokens: 0,
    outputTokens: 0,
    outcome: "unavailable" as const,
  };
  if (
    !route ||
    "AI_PROVIDER_ORIGIN" in env ||
    "AI_NETWORK" in env ||
    call.signal?.aborted === true
  ) {
    return fallback;
  }
  const policy = Object.freeze({ ...call.policy });
  const batches = decisionBatches({ ...call, policy });
  if (
    !batches.length ||
    batches.some((batch) => !Number.isFinite(projectedDecisionSpend(batch)))
  ) {
    return fallback;
  }
  const started = Date.now();
  const remaining = Math.min(
    decisionDeadlineMs,
    (call.endsAt ?? Number.POSITIVE_INFINITY) - started
  );
  if (remaining <= 0) {
    return { ...fallback, outcome: "timeout" };
  }
  const controller = new AbortController();
  const limit = deadline(remaining, signalOf(controller.signal, call.signal));
  const { signal, endsAt } = limit;
  let timedOut = false;
  const expired = () => {
    if (Date.now() >= endsAt) {
      timedOut = true;
      controller.abort();
    }
    return signal.aborted;
  };
  let microDollars = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let requests = 0;
  let answered = 0;
  try {
    // D1, binding discovery and module loading have no signal of their own.
    const stopped = whenAborted(signal);
    if (!(await Promise.race([approved(env, route.url, signal), stopped]))) {
      return fallback;
    }
    const [{ experimental_decide: decide }, { createGoogleGenerativeAI }] =
      await Promise.race([
        Promise.all([import("ai"), import("@ai-sdk/google")]),
        stopped,
      ]);
    const queue = batches.values();
    const work = async (): Promise<void> => {
      const batch = queue.next().value;
      if (!batch || expired()) {
        return;
      }
      const reserve = projectedDecisionSpend(batch);
      const google = createGoogleGenerativeAI({
        apiKey: aiCredentialPlaceholder,
        baseURL: route.baseURL,
        fetch: decisionFetch(env, route, {
          signal,
          endsAt,
          providerRequest: crypto.randomUUID(),
        }),
      });
      requests += 1;
      microDollars += reserve;
      try {
        const response = await Promise.race([
          decide({
            model: google.decisionModel(decisionModelId),
            state: batch.state,
            questions: batch.questions,
            maxRetries: 0,
            abortSignal: signal,
            telemetry: {
              isEnabled: false,
              recordInputs: false,
              recordOutputs: false,
            },
          }),
          stopped,
        ]);
        if (expired()) {
          return;
        }
        const result = readDecision(batch, policy, response);
        const { usage } = result;
        const cost = decisionSpend(usage.inputTokens, usage.outputTokens);
        if (cost === null) {
          throw new Error("Missing decision price");
        }
        inputTokens += usage.inputTokens;
        outputTokens += usage.outputTokens;
        microDollars += cost - reserve;
        answered += 1;
        filtered.push(...result.filtered);
      } catch {
        controller.abort();
        return;
      }
      await work();
    };
    await Promise.all([work(), work()]);
  } catch {
    controller.abort();
  } finally {
    limit.clear();
  }
  const success = !expired() && answered === batches.length;
  const failure =
    timedOut || limit.stopped() === "timeout" ? "timeout" : "failed";
  const outcome = success ? "answered" : failure;
  if (requests > 0) {
    const at = Date.now();
    const id = crypto.randomUUID();
    const cost = (decisionSpend(inputTokens, outputTokens) ?? 0) / 1_000_000;
    await recordResponse(env, {
      at,
      spend: { trigger: call.trigger, work: { platform: "home_briefing" } },
      entry: keepingProvenance(
        call.provenance,
        (provenance, provenanceDropped) => ({
          actor: call.trigger,
          provenance,
          action: "model.call",
          requestId: id,
          model: {
            provider,
            model: decisionModelId,
            inputTokens,
            outputTokens,
          },
          cost: { amount: cost, currency: "USD" },
          detail: {
            purpose,
            provenanceDropped,
            policyVersion: policy.version,
            requests,
            answered,
            filtered: success ? filtered.length : 0,
            outcome,
            ms: at - started,
            credential: "platform",
            transport: "connect",
            region: route.location,
          },
        })
      ),
      ...(answered === 0
        ? {}
        : {
            usage: {
              id,
              model: `${provider}/${decisionModelId}`,
              purpose,
              credential: "platform",
              feature: "organization",
              inputTokens,
              outputTokens,
              cacheReadTokens: 0,
              cacheWriteTokens: 0,
              cost,
              estimated: false,
            },
          }),
    });
  }
  return {
    filtered: success ? filtered.toSorted((a, b) => a - b) : [],
    microDollars: Math.ceil(microDollars),
    outcome,
    requests,
    inputTokens,
    outputTokens,
  };
};
