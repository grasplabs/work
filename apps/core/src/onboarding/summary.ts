import { dayOf } from "@grasp-os/shared/admin/org-record";
import { requestErrors } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import type { OnboardingView } from "@grasp-os/shared/onboarding";
import type { GateView } from "@grasp-os/shared/onboarding-gate";
import {
  onboardingSummaryMaxBytes,
  onboardingSummaryMaxSkewMs,
  onboardingSummaryPurpose,
  onboardingSummaryRequestSchema,
} from "@grasp-os/shared/onboarding-summary";
import type { OnboardingSummary } from "@grasp-os/shared/onboarding-summary";

import { adminSigned } from "../console-signed.ts";
import { errorResponse } from "../errors.ts";
import { gateView } from "./gate.ts";
import { closesOn } from "./rules.ts";
import { onboardingStore } from "./store-stub.ts";

// The onboarding as the admin's grid shows it (GRA-325): where it
// stands, in numbers only, for the admin alone (console-signed.ts). The
// admin holds no client data, and nothing here is any: no name, no team,
// no word anyone said, and no number for anything smaller than the whole.

const dayMs = 24 * 60 * 60 * 1000;

/** Whole days from one ISO day to another. */
const daysBetween = (from: string, to: string): number =>
  Math.round(
    (Date.parse(`${to}T12:00:00Z`) - Date.parse(`${from}T12:00:00Z`)) / dayMs
  );

/**
 * The onboarding as the admin shows it, from what core holds, at `now`:
 * from its view and gate, or from the admin snapshot, which carries both
 * (admin-summary.ts).
 */
export const summaryOf = (
  view: Pick<OnboardingView, "roster" | "plan" | "agreed" | "paused">,
  gate: Pick<GateView, "open" | "ready" | "known">,
  now: string
): OnboardingSummary => {
  const today = dayOf(now);
  const { plan, roster } = view;
  const started = plan !== null && today >= plan.start;
  const over = plan !== null && today > closesOn(plan);
  const stage = (): OnboardingSummary["stage"] => {
    if (roster === null && gate.open) {
      return "none";
    }
    if (gate.open) {
      return "open";
    }
    if (gate.ready || over) {
      return "waiting";
    }
    return started ? "interviews" : "preparing";
  };
  // The agreements hold up the interviews whether or not the company is in.
  const begun = roster !== null || plan !== null;
  const needs = [
    begun && !view.agreed,
    view.paused,
    !gate.open && gate.ready,
  ].filter(Boolean).length;
  return {
    stage: stage(),
    day:
      plan !== null && started && !over
        ? daysBetween(plan.start, today) + 1
        : null,
    days: plan?.days ?? null,
    known: gate.known,
    needs,
  };
};

/**
 * The admin's request for the summary: 200 with it, once the request is
 * signed, fresh and well formed; 403 for anything else, logged with why.
 */
export const onboardingSummaryResponse = async (
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (request.method !== "POST") {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  const asked = await adminSigned(request, env, {
    purpose: onboardingSummaryPurpose,
    schema: onboardingSummaryRequestSchema,
    maxBytes: onboardingSummaryMaxBytes,
    maxSkewMs: onboardingSummaryMaxSkewMs,
  });
  if (typeof asked === "string") {
    log.info("onboarding.summary.refused", { reason: asked });
    return errorResponse(
      403,
      requestErrors.create("request.forbidden"),
      requestId
    );
  }
  const now = new Date().toISOString();
  const view = await onboardingStore(env).view(now);
  const gate = await gateView(env, view, now);
  return Response.json(summaryOf(view, gate, now), {
    headers: { "cache-control": "no-store" },
  });
};
