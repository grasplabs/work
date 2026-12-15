import type { Authority } from "@grasp-os/shared/permissions";
import { skillErrors } from "@grasp-os/shared/skills";

import { readSkillFor, skillsFor } from "./brain-skills.ts";
import type { HeldNow, SkillCard } from "./brain-skills.ts";
import { homeSkillPrefix, homeSuiteOf } from "./home-skills.ts";
import type { HomeSkills } from "./home-skills.ts";
import type { HeldCapabilities } from "./skill-needs.ts";

/**
 * The Home suite of the person `by` acts for (home-skills.ts), as the
 * Brain gives it to them alone: Home reaches only them, so their own
 * skills and their teams' count, over the company's, over Grasp's
 * (brain-skills.ts `skillsFor`). Only the `home-…` skills whose needs
 * `held` meets are listed and read, each whole at the version listed;
 * `held` is asked once at most. A skill that is gone by the time it is
 * read (a team's they just left) is left out; the person no longer being
 * a member is refused (`permission.person_inactive`), as every read is.
 */
export const resolveHomeSkillsForPerson = async (
  env: Env,
  by: Authority,
  held: HeldNow
): Promise<HomeSkills> => {
  let holds: Promise<HeldCapabilities> | undefined;
  const heldOnce: HeldNow = async () => await (holds ??= held());
  const listed = await skillsFor(env, by, "person", heldOnce);
  const read = await Promise.all(
    listed
      .filter(({ name }) => name.startsWith(homeSkillPrefix))
      .map(async (card): Promise<{ card: SkillCard; text: string } | null> => {
        try {
          const { text } = await readSkillFor(env, by, "person", heldOnce, {
            skill: card,
          });
          return { card, text };
        } catch (error) {
          if (skillErrors.codeOf(error) === "skills.not_found") {
            return null;
          }
          throw error;
        }
      })
  );
  return homeSuiteOf(read.filter((skill) => skill !== null));
};
