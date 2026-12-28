import { heldNothing, skillLookupOf } from "@grasp-os/brain/skill-needs";
import type { SkillLookup } from "@grasp-os/brain/skill-needs";
import { skillBodyOf } from "@grasp-os/brain/skills";
import { errorFields, log } from "@grasp-os/shared/log";
import { cleanTeammateText } from "@grasp-os/shared/teammates";

import { asQuestion, listSkillsAs, readSkillAs } from "../brain/index.ts";
import type { Recall } from "../brain/index.ts";

// How the company handles a request like the one a teammate answers: a skill
// an admin approved for everyone. Never a team's or a person's own, which its
// backup may not read, nor one of Grasp's, which are for chats and Home.

/** A company skill at its version, as a draft was written by it. */
export interface SkillPin {
  name: string;
  version: number;
}
export interface Guidance extends SkillPin {
  /** What it says, without its card. */
  text: string;
  /** What it has looked up for a reply; null when nothing. */
  lookup: SkillLookup | null;
}

/** What `pin` says, for `personId`: null once it is taken away, or they may not read it. */
const guidanceAs = async (
  env: Env,
  personId: string,
  { name, version }: SkillPin
): Promise<Guidance | null> => {
  const read = await readSkillAs(
    env,
    personId,
    { scope: "company", name, version },
    { reach: "company" }
  );
  return read === null
    ? null
    : {
        name,
        version,
        // An admin approved what they saw, so nobody is told what can't be seen.
        text: cleanTeammateText(skillBodyOf(read.text)),
        lookup: skillLookupOf(read.text) ?? null,
      };
};

/**
 * Whether a skill is about a request, by the store's score: a point for each
 * telling word they share, and (1 + cosine) / 2 for a meaning past the
 * model's floor. One shared word is chance. Meaning alone has to be as near
 * as a question comes to its answer in another language (0.42, `engram1` in
 * packages/embed): at the floor, unrelated texts still pass.
 */
const fits = (score: number) => score !== 1 && score >= (1 + 0.42) / 2;

/** What a draft's skill says, for whoever checks it or has it redrafted: one that can't be read now is left out. */
export const skillShown = async (
  env: Env,
  personId: string,
  pin: SkillPin | undefined
): Promise<Guidance | null> => {
  if (pin === undefined) {
    return null;
  }
  return await guidanceAs(env, personId, pin).catch((error: unknown) => {
    log.warn("teammate.skill_unread", errorFields(error));
    return null;
  });
};

/**
 * The company's skill that fits `question` best, else the one the draft was
 * written by before, which a redraft's instruction can hide from the
 * search, or none. One that needs an app isn't for a reply, which calls none.
 */
export const skillFor = async (
  env: Env,
  personId: string,
  question: string,
  meaning: Recall["meaning"],
  before?: SkillPin
): Promise<Guidance | null> => {
  const found = await listSkillsAs(env, personId, new Set(), {
    reach: "company",
    search: {
      task: asQuestion(question),
      meaning,
      held: async () => await Promise.resolve(heldNothing),
    },
  });
  const best = found.find(({ score = 0 }) => fits(score));
  return best
    ? await guidanceAs(env, personId, best)
    : await skillShown(env, personId, before);
};
