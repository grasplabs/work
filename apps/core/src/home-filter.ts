import {
  decisionModelId,
  decisionRouteOf,
} from "@grasp-os/shared/ai-providers";
import { sha256Hex } from "@grasp-os/shared/encoding";
import type { Identity } from "@grasp-os/shared/rpc";

import { aiRoutesOf, graspAiOf, readAiSettings } from "./ai-model-choice.ts";
import { workspace } from "./durable-objects.ts";
import { personalWorkspaceId } from "./personal-workspace.ts";

// This release has no approval by default. Only attest validated-v1 after
// independent evaluation of these exact thresholds and this rubric. Shadow
// enrollment never attests to that review.
export const pilotPolicy = {
  validated: true,
  version: 1,
  minRoutine: 0.98,
  maxAction: 0.01,
  maxUpdate: 0.02,
  maxConsequence: 0.01,
} as const;

export const pilotRoute = (env: Env) => {
  const route = decisionRouteOf(env);
  if (
    !route ||
    env.HOME_DECISION_FILTER !== "true" ||
    env.HOME_DECISION_POLICY !== "validated-v1" ||
    "AI_PROVIDER_ORIGIN" in env ||
    "AI_NETWORK" in env
  ) {
    return null;
  }
  return route;
};

export const pilotRevision = async (env: Env, person: Identity) => {
  const route = pilotRoute(env);
  if (!route) {
    return null;
  }
  try {
    const [{ source, grasp }, routes] = await Promise.all([
      readAiSettings(env),
      aiRoutesOf(env),
    ]);
    if (
      source !== "grasp" ||
      routes.decisionUrl !== route.url ||
      !graspAiOf(routes, grasp)
    ) {
      return null;
    }
    // A previous Workspace deployment can't recover a receipt. Fail open.
    await workspace(env, personalWorkspaceId(person.userId)).filteredHomeMail(
      person.userId
    );
    return await sha256Hex(
      JSON.stringify([decisionModelId, route.url, pilotPolicy, "rubric-1"])
    );
  } catch {
    return null;
  }
};
