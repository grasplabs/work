import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";

import { asQuestion, toldStanding } from "./brain-search.ts";
import { companyEvidenceAs } from "./brain.ts";
import type { Check, Evidence, Pin } from "./brain.ts";

export type { Check, Evidence, Pin } from "./brain.ts";

// Keep today's onboarding and record standing out of the contract. An
// outage must be retriable, never grounds to scrub a draft.
const standing = (env: Env, nowMs: number) =>
  toldStanding(env, nowMs, "retry").withhold;

/** The subject and task or newest request, supplied together as question. */
export const readCompanyEvidence = async (
  env: Env,
  readerId: string,
  { question, nowMs }: { question: string; nowMs: number }
): Promise<Evidence[]> => {
  const results = await companyEvidenceAs(
    env,
    readerId,
    { question: asQuestion(question) },
    standing(env, nowMs)
  );
  if (results.includes("unavailable")) {
    throw new Error("Company evidence could not be checked");
  }
  return results.filter((result) => typeof result !== "string");
};

export const checkCompanyEvidence = async (
  env: Env,
  readerId: string,
  { pins, nowMs }: { pins: readonly Pin[]; nowMs: number }
): Promise<{ state: Check; evidence: Evidence[] }> => {
  try {
    const results = await companyEvidenceAs(
      env,
      readerId,
      { pins },
      standing(env, nowMs)
    );
    for (const state of ["withdrawn", "changed", "unavailable"] as const) {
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
