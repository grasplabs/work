import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";
import { uploadExtensionOf } from "@grasp-os/shared/uploads";

import {
  asQuestion,
  companyEvidenceAs,
  companyEvidenceStatesAs,
  meaningOf,
} from "./brain/index.ts";
import type { Check, Evidence, Pin, Recall } from "./brain/index.ts";

export type { Check, Evidence, Pin } from "./brain/index.ts";

/**
 * Whether someone outside the company may have written what `pin` names: an
 * agent read it through a shared connection (connection-capture.ts). What
 * colleagues put in, or picked the folder of, is the company's own word. A
 * memory's speaker doesn't tell: a colleague's upload has an outside one too.
 */
export const fromOutside = ({ source }: Pin): boolean =>
  source?.source.producer === "connected";

/** Most characters of what a piece of evidence is about: a document can open with a whole paragraph. */
const aboutMax = 160;

/**
 * What whoever writes from a piece of evidence is told of it, a teammate and
 * Home alike: its words, whom or what they are about (of a passage, how its
 * document opens), whether they are an outsider's (`knowledgeRules`) and
 * whether the company's sources disagree on them.
 */
export const toldOf = ({ pin, text, title, about }: Evidence) => ({
  about: (about ?? title)?.slice(0, aboutMax).toWellFormed() ?? null,
  outside: fromOutside(pin),
  contested: pin.contested,
  text,
});

/**
 * What the document of a piece of evidence is called: its first line, where
 * that reads as a heading, or the file's name, without what kind of file it is.
 * Only of an upload: a chat, a memory or what a sync brings, which can be a
 * mail, opens with somebody's words.
 */
export const headingOf = ({ pin, title }: Evidence): string | null => {
  const line = title?.replace(/^#+\s*/u, "") ?? "";
  const extension = uploadExtensionOf(line);
  const heading =
    extension === undefined ? line : line.slice(0, -extension.length - 1);
  return pin.kind === "passage" &&
    pin.source.source.producer === "upload" &&
    /^(?!.*[@:?])\p{L}.{0,58}[\p{L}\p{N})]$/u.test(heading)
    ? heading
    : null;
};

/** `question`'s vector, once for every search a draft makes of it. */
export const meaningFor = async (env: Env, question: string) =>
  await meaningOf(env, asQuestion(question));

/**
 * The subject and task or newest request, supplied together as question.
 * With `asOf`, only what was known then and still stands now.
 */
export const readCompanyEvidence = async (
  env: Env,
  readerId: string,
  question: string,
  how: Pick<Recall, "asOf" | "meaning"> = {}
): Promise<Evidence[]> => {
  const results = await companyEvidenceAs(env, readerId, {
    ...how,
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
/** How what rests on all of `results` stands: as its most restrictive. */
export const stateOf = (results: readonly (Check | Evidence)[]): Check =>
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
