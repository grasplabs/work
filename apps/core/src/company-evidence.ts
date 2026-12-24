import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";

import {
  asQuestion,
  companyEvidenceAs,
  companyEvidenceStatesAs,
} from "./brain/index.ts";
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

// The most restrictive first: "changed" still shows what was written, so it
// never stands for a pin whose access couldn't be told.
const failures = ["erased", "withdrawn", "unavailable", "changed"] as const;
const stateOf = (results: readonly (Check | Evidence)[]): Check =>
  failures.find((state) => results.includes(state)) ?? "current";

const stateOfFailure = (error: unknown): Check => {
  if (permissionErrors.codeOf(error) === "permission.person_inactive") {
    return "withdrawn";
  }
  log.warn("brain.evidence_check_failed", { errorName: errorName(error) });
  return "unavailable";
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
    const state = stateOf(results);
    return {
      state,
      evidence:
        state === "current"
          ? results.filter((result) => typeof result !== "string")
          : [],
    };
  } catch (error) {
    return { state: stateOfFailure(error), evidence: [] };
  }
};

/** The state `checkCompanyEvidence` gives, for whoever needs none of the
 * text: no source's file is read. Its `pins` come from core alone too. */
export const verifyCompanyEvidence = async (
  env: Env,
  readerId: string,
  pins: readonly Pin[]
): Promise<Check> => {
  try {
    return stateOf(await companyEvidenceStatesAs(env, readerId, pins));
  } catch (error) {
    return stateOfFailure(error);
  }
};

/**
 * The same of each of `drafts`, by the pins it rests on, in their order:
 * one look at the Brain for them all.
 */
export const verifyCompanyEvidenceOfEach = async (
  env: Env,
  readerId: string,
  drafts: readonly (readonly Pin[])[]
): Promise<Check[]> => {
  const pins = drafts.flat();
  if (pins.length === 0) {
    return drafts.map(() => "current");
  }
  try {
    const checks = await companyEvidenceStatesAs(env, readerId, pins);
    const states = new Map(checks.map((state, at) => [pins[at], state]));
    return drafts.map((each) =>
      stateOf(each.map((pin) => states.get(pin) ?? "unavailable"))
    );
  } catch (error) {
    const state = stateOfFailure(error);
    return drafts.map((each) => (each.length === 0 ? "current" : state));
  }
};
