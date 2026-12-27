import { brainOf } from "@grasp-os/brain/contract";
import { heldNothing, homeSkillMetaOf } from "@grasp-os/brain/skill-needs";
import { env } from "cloudflare:workers";

import type { HeldNow } from "../src/brain/skill-selection.ts";
import releaseSkills from "../src/builtins/release-skills.ts";
import { inJurisdiction } from "../src/platform/durable-objects.ts";

// A test-only seam: a skill written straight into the Brain's store, as a
// writer core doesn't have yet would (the company's approved publish,
// GRA-1754), or as an older release left one. Product code can't import
// it: it lives with the tests. The key and readers are brain/index.ts's
// (`skillKeyOf`, readable by the company's group).

/** Writes `text` as the next version of the skill `scope`/`name`. */
export const storeSkill = async (
  scope: "grasp" | "company",
  name: string,
  text: string
): Promise<number> => {
  const { version } = await brainOf(
    inJurisdiction(env, env.BRAIN_STORE)
  ).addInstructions({
    source: `skill:${scope}:${name}`,
    change: crypto.randomUUID(),
    text,
    access: { kind: "audience", group: "company" },
  });
  return version;
};

/** What a caller holds when nothing is: a skill that needs anything is left out. */
export const holdsNothing: HeldNow = async () =>
  await Promise.resolve(heldNothing);

/** What a caller holds: these providers' connections and these tools. */
export const holding =
  ({
    connections = [],
    tools = [],
  }: {
    connections?: string[];
    tools?: string[];
  }): HeldNow =>
  async () =>
    await Promise.resolve(
      (connections.length === 0 ? ["test"] : connections).map((provider) => ({
        provider,
        tools: new Set(tools),
      }))
    );

/**
 * The release's Home skills as the company's: core's tests ship fixture
 * skills as Grasp's (#shipped-skills), which hold none of Home's.
 */
export const storeHomeSkills = async (): Promise<void> => {
  const homes = releaseSkills.filter(
    ({ text }) => homeSkillMetaOf(text)?.only === true
  );
  for (const { name, text } of homes) {
    // oxlint-disable-next-line no-await-in-loop -- a few, one at a time
    await storeSkill("company", name, text);
  }
};
