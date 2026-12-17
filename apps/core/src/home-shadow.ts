import {
  decisionModelId,
  decisionRouteOf,
} from "@grasp-os/shared/ai-providers";
import { withinTime } from "@grasp-os/shared/deadline";
import type { ConnectionId } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import type { Identity } from "@grasp-os/shared/rpc";

import { homeConnectionsOf } from "./home-choices.ts";
import { decisionDeadlineMs, minimizeInboxEvidence } from "./home-decision.ts";
import type { InboxEvidence } from "./home-decision.ts";
import { shadowEnabled, shadowModelCall } from "./home-spend.ts";

// Frozen for synthetic calibration and observation only. No observation
// authorizes suppression or writes a verdict to the brief.
export const shadowPolicy = {
  validated: true,
  version: 1,
  minRoutine: 0.98,
  maxAction: 0.01,
  maxUpdate: 0.02,
  maxConsequence: 0.01,
} as const;

export type ShadowCandidate = {
  connectionId: ConnectionId;
  provenance: string[];
  evidence: InboxEvidence;
  home: "action" | "ignore";
} | null;

export interface ShadowSample {
  day?: string;
  candidates: ShadowCandidate[];
}

// Mail cannot opt in or choose a route. Recheck access after preparation.
// Only counts cross the logging boundary, even if a provider echoes mail
// in its error. Provenance stays in the gateway's restricted audit path.
export const observeHomeShadow = async (
  env: Env,
  person: Identity,
  { day, candidates }: ShadowSample
): Promise<void> => {
  const route = decisionRouteOf(env);
  if (
    !route ||
    !shadowEnabled(env) ||
    day === undefined ||
    !candidates.length
  ) {
    return;
  }
  const started = Date.now();
  const counts = {
    bothFilter: 0,
    bothTriage: 0,
    shadowFilterHomeAction: 0,
    shadowTriageHomeIgnore: 0,
    abstained: candidates.filter((candidate) => candidate === null).length,
    failed: 0,
    skippedBudget: 0,
    skippedDeadline: 0,
    inputTokens: 0,
    outputTokens: 0,
    requests: 0,
  };
  let reason = "none";
  try {
    const allowed = await withinTime(
      async () => await homeConnectionsOf(env, person),
      decisionDeadlineMs
    );
    const eligible = candidates.flatMap((candidate) => {
      if (candidate === null || !allowed.enabled.has(candidate.connectionId)) {
        return [];
      }
      return typeof minimizeInboxEvidence(candidate.evidence) === "string"
        ? []
        : [candidate];
    });
    counts.abstained = candidates.length - eligible.length;
    if (!eligible.length) {
      return;
    }
    const result = await shadowModelCall(env, person, day, {
      policy: shadowPolicy,
      endsAt: started + decisionDeadlineMs,
      items: eligible.map(({ evidence }) => evidence),
      provenance: eligible.flatMap(({ provenance }) => provenance),
    });
    if (typeof result === "string") {
      reason = result;
    } else {
      counts.inputTokens = result.inputTokens;
      counts.outputTokens = result.outputTokens;
      counts.requests = result.requests;
      if (result.outcome === "answered") {
        for (const [index, { home }] of eligible.entries()) {
          const filter = result.filtered.includes(index);
          if (home === "ignore") {
            counts[filter ? "bothFilter" : "shadowTriageHomeIgnore"] += 1;
          } else {
            counts[filter ? "shadowFilterHomeAction" : "bothTriage"] += 1;
          }
        }
        return;
      }
      reason = result.outcome;
    }
    if (reason === "budget") {
      counts.skippedBudget = eligible.length;
    } else if (reason === "timeout") {
      counts.skippedDeadline = eligible.length;
    } else {
      counts.failed = eligible.length;
    }
  } catch {
    if (Date.now() >= started + decisionDeadlineMs) {
      reason = "timeout";
      counts.skippedDeadline = candidates.length - counts.abstained;
    } else {
      reason = "failed";
      counts.failed = candidates.length - counts.abstained;
    }
  } finally {
    log.info("home.decision_shadow", {
      policyVersion: shadowPolicy.version,
      model: decisionModelId,
      route: route.location,
      batchSize: 1,
      ms: Date.now() - started,
      reason,
      ...counts,
    });
  }
};
