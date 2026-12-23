import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";

import { asQuestion, companyEvidenceAs } from "./brain/index.ts";
import type { Check, Evidence, Pin } from "./brain/index.ts";

export type { Check, Evidence, Pin } from "./brain/index.ts";

/** The subject and task or newest request, supplied together as question. */
export const readCompanyEvidence = async (
  env: Env,
  readerId: string,
  question: string
): Promise<Evidence[]> => {
  const results = await companyEvidenceAs(env, readerId, {
    question: asQuestion(question),
  });
  if (results.includes("unavailable")) {
    throw new Error("Company evidence could not be checked");
  }
  return results.filter((result) => typeof result !== "string");
};

/** `pins` come only from core's own storage, never from a model or a client,
 * because "erased" answers for any key named, whoever may read it. */
export const checkCompanyEvidence = async (
  env: Env,
  readerId: string,
  pins: readonly Pin[]
): Promise<{ state: Check; evidence: Evidence[] }> => {
  try {
    const results = await companyEvidenceAs(env, readerId, { pins });
    // The most restrictive first: "changed" still shows what was written,
    // so it never stands for a pin whose access couldn't be told.
    for (const state of [
      "erased",
      "withdrawn",
      "unavailable",
      "changed",
    ] as const) {
      if (results.includes(state)) {
        return { state, evidence: [] };
      }
    }
    return {
      state: "current",
      evidence: results.filter((result) => typeof result !== "string"),
    };
  } catch (error) {
    if (permissionErrors.codeOf(error) === "permission.person_inactive") {
      return { state: "withdrawn", evidence: [] };
    }
    log.warn("brain.evidence_check_failed", { errorName: errorName(error) });
    return { state: "unavailable", evidence: [] };
  }
};
