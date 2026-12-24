import { brainQuestionMaxLength } from "@grasp-os/shared/brain-sources";
import { lazy } from "@grasp-os/shared/lazy";
import { errorName, log } from "@grasp-os/shared/log";
import { permissionErrors } from "@grasp-os/shared/permissions";

import {
  asQuestion,
  companyEvidenceAs,
  companyEvidenceStatesAs,
} from "./brain/index.ts";
import type { Check, Evidence, Pin } from "./brain/index.ts";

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

// On first use: making the first segmenter of a kind loads its break rules.
const sentences = lazy(
  () => new Intl.Segmenter("und", { granularity: "sentence" })
);
/** The sentences of `text` that ask something, those a mail breaks over lines included. */
const questionsIn = (text: string): string[] => {
  const unbroken = text.replaceAll(/(?<!\n)\r?\n(?!\r?\n)/gu, " ");
  return [...sentences().segment(unbroken)]
    .map(({ segment }) => segment.trim())
    .filter((sentence) => /[?？][\p{P}\s]{0,3}$/u.test(sentence));
};

/** Most questions of one mail that are looked up apart: each is a search. */
const apartMax = 8;
/** The tokens of evidence a draft gets, however much its mail asks. */
const evidenceTokens = 4000;
/** What the questions looked up apart share of them, and the most one takes. */
const apartTokens = 2400;
const questionTokens = 1000;

/** What a search goes by beside the words of the mail. */
interface Beside {
  /** What the mail is about: in front of each question. */
  subject?: string | null | undefined;
  /**
   * Whom the reply goes to: the Brain finds a customer by their address,
   * however little the mail says of who they are. Last in the search for the
   * whole mail alone: a search counts only the first words of a question,
   * and in front it would take the place of others.
   */
  to?: string;
  /** Only what was known then and still stands now. */
  asOf?: Date | undefined;
}

/**
 * What the company knows of a mail or a task: of `text` as a whole, and of
 * each question in it by itself, under its subject. A search goes by the
 * first words of what it is asked alone (`termsOf` in the Brain's words.ts,
 * `asQuestion`), so in a long mail the last question would find nothing.
 */
export const readCompanyEvidence = async (
  env: Env,
  readerId: string,
  text: string,
  { subject, to, asOf }: Beside = {}
): Promise<Evidence[]> => {
  const [whole = "", ...apart] = new Set(
    [text, ...questionsIn(text).slice(0, apartMax)].map((asked) =>
      asQuestion(`${subject ?? ""}\n\n${asked}`)
    )
  );
  const address = to === undefined ? "" : `\n\n${to}`;
  const each = Math.min(
    questionTokens,
    Math.floor(apartTokens / Math.max(1, apart.length))
  );
  const results = await companyEvidenceAs(env, readerId, {
    lookups: [
      {
        question:
          whole.slice(0, brainQuestionMaxLength - address.length) + address,
        tokens: evidenceTokens - each * apart.length,
      },
      ...apart.map((question) => ({ question, tokens: each })),
    ],
    ...(asOf === undefined ? {} : { asOf }),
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

/**
 * How the evidence of `pins` stands for a person, reading no source's file.
 * They come only from core's own storage, never from a model or a client,
 * because "erased" answers for any key named, whoever may read it. `told` is
 * what replies that went out before rested on: they were said, so that it
 * says something else by now takes nothing back.
 */
export const verifyCompanyEvidence = async (
  env: Env,
  readerId: string,
  pins: readonly Pin[],
  told: readonly Pin[] = []
): Promise<Check> => {
  try {
    const states = await companyEvidenceStatesAs(env, readerId, [
      ...pins,
      ...told,
    ]);
    return stateOf(
      states.map((state, at) =>
        at >= pins.length && state === "changed" ? "current" : state
      )
    );
  } catch (error) {
    return stateOfFailure(error);
  }
};

/** The state `verifyCompanyEvidence` gives, and while it is current the text of `pins`. */
export const checkCompanyEvidence = async (
  env: Env,
  readerId: string,
  pins: readonly Pin[],
  told: readonly Pin[] = []
): Promise<{ state: Check; evidence: Evidence[] }> => {
  try {
    const [results, before] = await Promise.all([
      companyEvidenceAs(env, readerId, { pins }),
      told.length === 0
        ? ("current" as const)
        : verifyCompanyEvidence(env, readerId, [], told),
    ]);
    const state = stateOf([...results, before]);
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

/**
 * The state of each of `drafts`, by the pins it rests on, in their order:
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
