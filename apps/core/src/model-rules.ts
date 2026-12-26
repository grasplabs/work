import type { AuditActor } from "@grasp-os/shared/audit";
import { permissionErrors } from "@grasp-os/shared/permissions";
import type { Authority, WorkContext } from "@grasp-os/shared/permissions";

import { requireWorkContext } from "./chat/assistant/work-contexts.ts";
import type { WorkContextEnv } from "./chat/assistant/work-contexts.ts";

// What the gateway checks every model call against before anything is
// sent (models.ts), beyond the allowlist, which always applies: that the
// call works in a context its authority can work in. A call without one,
// or with another's, is refused, so no call is made in a context that
// isn't its own, or none. Nothing limits spend: clients pay their
// providers on their own keys, and what each response cost is recorded
// after it (model-usage.ts).

/** What the gateway checks a call by. */
export interface RulesInput {
  /** `<provider>/<model>`, one the deployment allows. */
  model: string;
  /** Who or what asked. */
  trigger: AuditActor;
  /** IDs of the resources that fed the prompt. */
  provenance: readonly string[];
  /**
   * Where the call works. The type lets it be missing only for a caller
   * that isn't type-checked: the gateway refuses such a call.
   */
  work?:
    | { authority: Authority; context: WorkContext }
    /** Core's own onboarding. */
    | { onboarding: true }
    /** Core's own platform features, such as its upkeep of the Brain. */
    | {
        platform:
          | "brain_upkeep"
          | "stephen_requests"
          | "provider_test"
          | "agent_builder"
          | "opportunities"
          | "dictation"
          | "home_briefing"
          | "teammate";
      }
    | { platform: "app_picture"; app: string };
}

/** Why the gateway refused a call: the code, and what said so. */
export interface Refusal {
  code:
    | "model.no_provider"
    | "model.not_allowed"
    | "model.personal_unavailable"
    | "model.answer_too_long"
    | "model.grasp_limit_reached"
    | "permission.context_invalid";
  because?: string;
}

/**
 * Checks that a call works in a context its authority can work in: refused
 * as `permission.context_invalid` without a `work` context, or with one
 * its authority can't work in (another App's, say), or that doesn't exist.
 * Core's own onboarding and platform features always have theirs.
 */
export const judgeCall = async (
  env: WorkContextEnv,
  { work }: Pick<RulesInput, "work">
): Promise<{ ok: true } | ({ ok: false } & Refusal)> => {
  if (work === undefined) {
    return { ok: false, code: "permission.context_invalid" };
  }
  if ("onboarding" in work || "platform" in work) {
    return { ok: true };
  }
  try {
    await requireWorkContext(env, work.authority, work.context);
  } catch (error) {
    if (permissionErrors.codeOf(error) === "permission.context_invalid") {
      return { ok: false, code: "permission.context_invalid" };
    }
    throw error;
  }
  return { ok: true };
};
