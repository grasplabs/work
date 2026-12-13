// A skill's name, as the Agent Skills format has it, and how one is made
// from words or from typing. A module of its own that imports nothing: the
// routes' search checks reach `skillSlugOf` (opportunity-drafts.ts), and
// all they import comes with the app's start, where parse-skill-doc.ts's
// Markdown and YAML parsers don't belong.

/** A skill's name, as the Agent Skills format has it: lowercase letters, digits and single hyphens. */
const skillNamePattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;

/** Most characters of a skill's name, as the format has it. */
const skillNameMaxLength = 64;

/**
 * A skill's name from any words: lowercase letters, digits and hyphens,
 * as a `SKILL.md` names it; empty when nothing of them is left.
 */
export const skillSlugOf = (words: string): string =>
  words
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .slice(0, skillNameMaxLength)
    .replaceAll(/^-+|-+$/gu, "");

/**
 * A name as it is typed: what the format allows, with a hyphen for
 * anything else, and a hyphen at its end kept so the next word can follow.
 */
export const typedSkillName = (typed: string): string =>
  typed
    .normalize("NFKD")
    .replaceAll(/\p{M}/gu, "")
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replace(/^-+/u, "")
    .slice(0, skillNameMaxLength);

/** Whether `name` is a skill's name as the format has it. */
export const isSkillName = (name: string): boolean =>
  name.length <= skillNameMaxLength && skillNamePattern.test(name);
