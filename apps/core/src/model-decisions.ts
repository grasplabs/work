import {
  aiCredentialPlaceholder,
  decisionModelId,
  decisionRouteOf,
} from "@grasp-os/shared/ai-providers";
import type { AuditActor } from "@grasp-os/shared/audit";
import { deadline, whenAborted } from "@grasp-os/shared/deadline";
import { waitUntil } from "cloudflare:workers";

import { aiRoutesOf, graspAiOf, readAiSettings } from "./ai-model-choice.ts";
import {
  decisionBatches,
  decisionDeadlineMs,
  decisionSpend,
  decisionPrices,
  projectedDecisionSpend,
  readDecision,
} from "./home-decision.ts";
import type { InboxDecision } from "./home-decision.ts";
import { endUnanswered, reserveRequest, tookNothing } from "./model-meter.ts";
import { decisionFetch } from "./model-transport-connect.ts";
import type { UsageRecord } from "./model-usage.ts";
import { keepingProvenance, recordResponse } from "./model-usage.ts";

const purpose = "home.inbox.decision";
const provider = "vertex-decisions";

const approved = async (env: Env, url: string, signal: AbortSignal) => {
  const { source, grasp } = await readAiSettings(env);
  if (source !== "grasp" || signal.aborted) {
    return false;
  }
  const routes = await aiRoutesOf(env);
  return (
    routes.decisionUrl === url &&
    graspAiOf(routes, grasp) !== undefined &&
    !signal.aborted
  );
};

/** The most input a decision can be charged for, held against the monthly
 * limit: Gemini Decision 2's input window
 * (https://docs.cloud.google.com/gemini/platform/models/gemini/decision,
 * read on 2026-12-22). The request's size bounds nothing the provider adds.
 * A decision has no priced output. */
const decisionWindowTokens = 262_144;

// A D1 write can commit after the deadline, before anything is sent. One
// that fails has released its own hold (`reserveRequest`).
const releaseUnsent = async (
  env: Env,
  holding: ReturnType<typeof reserveRequest>
) => {
  const late = await holding.catch(() => null);
  if (late) {
    await endUnanswered(env, late, true);
  }
};

/** Whether Grasp still pays, read once a batch has its hold: who pays may
 * have changed while it waited for it. Not when that can't be told in time. */
const stillPays = async (env: Env, stopped: Promise<never>) => {
  try {
    const { source } = await Promise.race([readAiSettings(env), stopped]);
    return source === "grasp";
  } catch {
    return false;
  }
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
  const records: UsageRecord[] = [];
  const model = `${provider}/${decisionModelId}`;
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
      const holding = reserveRequest(env, model, {
        prices: { ...decisionPrices, cacheRead: 0, cacheWrite: 0 },
        reservedNanos: Math.ceil(
          decisionWindowTokens * 1000 * decisionPrices.input
        ),
      });
      const reservation = await Promise.race([holding, stopped]).catch(() => {
        waitUntil(releaseUnsent(env, holding));
      });
      if (!reservation) {
        controller.abort();
        return;
      }
      const pays = await stillPays(env, stopped);
      if (expired() || !pays) {
        controller.abort();
        waitUntil(endUnanswered(env, reservation, true));
        return;
      }
      const { id } = reservation;
      // Known from the headers on, also when the answer is never read.
      let refused = false;
      let providerRequestId: string | undefined;
      const google = createGoogleGenerativeAI({
        apiKey: aiCredentialPlaceholder,
        baseURL: route.baseURL,
        fetch: decisionFetch(
          env,
          route,
          { signal, endsAt, providerRequest: id },
          (status, requestId) => {
            refused = tookNothing(status);
            providerRequestId = requestId;
          }
        ),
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
          waitUntil(endUnanswered(env, reservation, false, providerRequestId));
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
        records.push({
          id,
          model,
          purpose,
          credential: "platform",
          feature: "organization",
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: 0,
          cacheWriteTokens: 0,
          cost: cost / 1_000_000,
          estimated: false,
          settlement: {
            reservation,
            ...(providerRequestId === undefined ? {} : { providerRequestId }),
          },
        });
        filtered.push(...result.filtered);
      } catch {
        controller.abort();
        // The Home day keeps its own reserve either way (home-spend.ts).
        waitUntil(endUnanswered(env, reservation, refused, providerRequestId));
        return;
      }
      await work();
    };
    await Promise.allSettled([work(), work()]);
  } catch {
    controller.abort();
  } finally {
    limit.clear();
  }
  const answered = records.length;
  const success = !expired() && answered === batches.length;
  const failure =
    timedOut || limit.stopped() === "timeout" ? "timeout" : "failed";
  const outcome = success ? "answered" : failure;
  if (requests > 0) {
    const at = Date.now();
    const id = crypto.randomUUID();
    const cost = (decisionSpend(inputTokens, outputTokens) ?? 0) / 1_000_000;
    // Admission already holds the full amount. Keep settlement alive
    // without holding the ordinary inbox refresh past its deadline.
    waitUntil(
      recordResponse(env, {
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
        usage: records,
      })
    );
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
