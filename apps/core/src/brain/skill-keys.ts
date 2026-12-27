import type { SourceId } from "@grasp-os/brain/contract";
import type { HomeSkillMeta, SkillNeeds } from "@grasp-os/brain/skill-needs";
import { skillNameSchema } from "@grasp-os/brain/skills";
import { z } from "zod";

import { skillsKind } from "./source-keys.ts";
import type { SkillVersionRef } from "./source-keys.ts";
import { checked, idSchema } from "./validation.ts";

// Skills (GRA-1826, GRA-1754, GRA-1844): how things are done, as
// `SKILL.md` documents, kept whole like instruction files (never indexed,
// so recall never returns one), each a source under `skillsKind`:
//
// - Grasp's own (`scope` "grasp"), which each release ships, readable by
//   every current member, as the company's instruction file.
// - Shared ones, each for an audience (`SkillAudience`), added only as an
//   admin's decision on a share says (`writeSharedSkill`, from
//   skills/shares.ts), in the shared store: the company's (`company`),
//   readable by every current member, and a team's (`team`), readable by
//   that team's members alone, as core counts them at each read. Which
//   of them a reader gets is the store's to filter, by the reader's
//   groups, in its own statement.
// - A person's own (`person`), which they write for themselves
//   (`addOwnSkill`): in their own store (`ownBrain`), readable by them
//   alone (`owner`), never in the shared one. Its key names no person
//   (`skill:person:<name>`): the store it is in is the person's, and only
//   the reader core has just verified ever names that store.
//
// A skill is guidance and grants no access. Which skills a chat gets is
// brain/skill-selection.ts's rule (a skill's needs, and which of one name takes
// the place of another), and who may share or decide one is
// skills/shares.ts's; each writer here checks who calls it too. No producer
// can name a skill's key (`kindsWithoutColon`).

/** Where a skill comes from: Grasp's release, the company, a team, or one person. */
const skillScopes = ["grasp", "company", "team", "person"] as const;

/** Where a skill comes from. */
export type SkillScope = (typeof skillScopes)[number];

export const skillSchema = z.union([
  z.strictObject({
    scope: z.enum(["grasp", "company", "person"]),
    name: skillNameSchema,
  }),
  z.strictObject({
    scope: z.literal("team"),
    team: idSchema,
    name: skillNameSchema,
  }),
]);

/** A skill, by where it comes from (a team's, by its team) and its name. */
export type Skill = z.infer<typeof skillSchema>;

const versionSchema = z.int().positive();

export const skillAtSchema = z.union([
  z.strictObject({
    scope: z.enum(["grasp", "company", "person"]),
    name: skillNameSchema,
    version: versionSchema,
  }),
  z.strictObject({
    scope: z.literal("team"),
    team: idSchema,
    name: skillNameSchema,
    version: versionSchema,
  }),
]);

/** A listed or selected skill, taken as the skill at its version it names: what else it carries is dropped. */
export const pickedSkillAtSchema = z
  .looseObject({
    scope: z.unknown(),
    team: z.unknown().optional(),
    name: z.unknown(),
    version: z.unknown(),
  })
  .transform(({ scope, team, name, version }) =>
    scope === "team" ? { scope, team, name, version } : { scope, name, version }
  )
  .pipe(skillAtSchema);

/** A skill at one version: what a selection pins, and a read takes. */
export type SkillAt = z.infer<typeof skillAtSchema>;

/** A skill at its current version, and when to use it. */
export type SkillCardAt = SkillAt & { description: string };

/**
 * A skill at its current version, when to use it, and what it needs to be
 * of use; a team's, with its team's name too.
 */
export type SkillListed = SkillCardAt & {
  needs: SkillNeeds;
  home: HomeSkillMeta;
  teamName?: string;
  score?: number;
};

/** A skill at one version, whole. */
export type SkillVersion = SkillAt & { text: string };

/** Installed by every release and omitted from company exports. */
export const shippedSkillsPrefix = `${skillsKind}:grasp:`;

/** The keys of the teams' skills start with this; then the team's ID, ":", and the name. */
export const teamSkillPrefix = `${skillsKind}:team:`;

/** The Brain's key for `skill`: its scope is part of it, and a team's skill its team. */
export const skillKeyOf = (skill: Skill): SourceId =>
  skill.scope === "team"
    ? `${teamSkillPrefix}${skill.team}:${skill.name}`
    : `${skillsKind}:${skill.scope}:${skill.name}`;

/** `key` as the skill it names, or null for one that isn't a skill's. */
export const skillOfKey = (key: SourceId): Skill | null => {
  if (key.startsWith(teamSkillPrefix)) {
    // A name holds no ":": the last one ends the team's ID.
    const rest = key.slice(teamSkillPrefix.length);
    const at = rest.lastIndexOf(":");
    const parsed = skillSchema.safeParse({
      scope: "team",
      team: rest.slice(0, at),
      name: rest.slice(at + 1),
    });
    return at > 0 && parsed.success ? parsed.data : null;
  }
  const [kind, scope, name, ...rest] = key.split(":");
  const parsed = skillSchema.safeParse({ scope, name });
  return kind === skillsKind && rest.length === 0 && parsed.success
    ? parsed.data
    : null;
};

/**
 * `skill` at its version as a run keeps it (`SkillVersionRef`), whatever
 * else it carries (a selection's description).
 */
export const skillVersionRefOf = (given: SkillAt): SkillVersionRef => {
  const at = checked(pickedSkillAtSchema, given);
  return {
    source: {
      producer: skillsKind,
      id: skillKeyOf(at).slice(skillsKind.length + 1),
    },
    version: at.version,
  };
};
