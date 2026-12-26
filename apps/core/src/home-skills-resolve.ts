import type { HeldCapabilities } from "@grasp-os/brain/skill-needs";
import type { Authority } from "@grasp-os/shared/permissions";
import { skillErrors } from "@grasp-os/shared/skills";
import { cleanTeammateText } from "@grasp-os/shared/teammates";

import { homeSkillsFor, readHomeSkillFor } from "./brain/skill-selection.ts";
import type { HeldNow, HomeSkillCard } from "./brain/skill-selection.ts";
import { homeSuitePlanOf } from "./home-skills.ts";
import type { HomeSkill, HomeSkills } from "./home-skills.ts";
import { ownWritersOf } from "./teammate-access.ts";

/** `held`, asked once at most however often it is called. */
const once = (held: HeldNow): HeldNow => {
  let holds: Promise<HeldCapabilities> | undefined;
  return async () => {
    holds ??= held();
    return await holds;
  };
};

/**
 * The person's own Souls as spokes, so that a mail one of them is for finds
 * it: it writes the reply itself (home-soul.ts), and none is ever read here.
 */
const soulSpokesOf = async (
  env: Env,
  by: Authority
): Promise<HomeSkillCard[]> => {
  const souls = await ownWritersOf(env, by.onBehalfOf);
  return souls.map(({ role, generation, name, ...soul }) => ({
    card: {
      scope: "person",
      // As a skill's name is written, so without the ID's underscore.
      name: soul.teammateId.replace("tm_", "soul-"),
      description: `How ${cleanTeammateText(name)} answers mail: ${cleanTeammateText(role)}`,
      version: generation,
    },
    home: {
      readTools: [],
      readInput: {},
      writeTools: [],
      alwaysInclude: false,
      only: true,
      exclude: false,
    },
    soul: { ...soul, name: cleanTeammateText(name) },
  }));
};

/**
 * `skills` read whole, each at the version listed: one gone by the time
 * it is read (a team's the person just left) is left out.
 */
const readWhole = async (
  env: Env,
  by: Authority,
  held: HeldNow,
  skills: readonly HomeSkillCard[]
): Promise<HomeSkill[]> => {
  const read = await Promise.all(
    skills.map(async (skill): Promise<HomeSkill | null> => {
      try {
        const { text } = await readHomeSkillFor(env, by, held, {
          skill: skill.card,
        });
        return { ...skill, text };
      } catch (error) {
        if (skillErrors.codeOf(error) === "skills.not_found") {
          return null;
        }
        throw error;
      }
    })
  );
  return read.filter((skill) => skill !== null);
};

/**
 * The Home suite of the person `by` acts for (home-skills.ts): every skill
 * they may use, as the Brain gives it to them alone (brain/skill-selection.ts
 * `homeSkillsFor`: their own over their teams', over the company's, over
 * Grasp's, and only those whose needs `held` meets, asked once at most).
 * The hub and the policies are read whole; the spokes only listed, by
 * name and description, until a card is routed to one
 * (`readRoutedSpokes`), and the person's own Souls with them
 * (`soulSpokesOf`). Refused (`permission.person_inactive`) once the person
 * is no longer a member, as every read is.
 */
export const resolveHomeSkillsForPerson = async (
  env: Env,
  by: Authority,
  held: HeldNow
): Promise<HomeSkills> => {
  const heldOnce = once(held);
  const [skills, souls] = await Promise.all([
    homeSkillsFor(env, by, heldOnce),
    soulSpokesOf(env, by),
  ]);
  const plan = homeSuitePlanOf(skills);
  const hub = [plan.triage, plan.draft].filter((skill) => skill !== null);
  const [read, mandatoryPolicies] = await Promise.all([
    readWhole(env, by, heldOnce, hub),
    readWhole(env, by, heldOnce, plan.policies),
  ]);
  const named = (name: string | undefined) =>
    read.find(({ card }) => card.name === name) ?? null;
  return {
    triageSkill: named(plan.triage?.card.name),
    draftSkill: named(plan.draft?.card.name),
    mandatoryPolicies,
    availableSpokes: [...souls, ...plan.spokes],
  };
};

/**
 * The spokes a card was routed to (home-skills.ts `routedSpokesOf`), read
 * whole for its draft, each at the version listed; one gone since is left
 * out, and the card drafted without it.
 */
export const readRoutedSpokes = async (
  env: Env,
  by: Authority,
  held: HeldNow,
  routed: readonly HomeSkillCard[]
): Promise<HomeSkill[]> => await readWhole(env, by, once(held), routed);
