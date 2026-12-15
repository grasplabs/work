import homeAttio from "../skills/home-attio/SKILL.md";
import homeDraft from "../skills/home-draft/SKILL.md";
import homeTriage from "../skills/home-triage/SKILL.md";
import type { ShippedSkill } from "./shipped-skills.ts";

/**
 * Grasp's own skills this release ships (`#shipped-skills`). Each is a
 * `SKILL.md` in apps/core/skills/<name>/, imported here and listed by its
 * folder's name, which its frontmatter gives too; a name listed whose file
 * isn't there fails the build. Core's tests ship their own instead
 * (test/fixtures/skills/skills.ts).
 *
 * Home's suite (home-skills.ts): `home-triage` and `home-draft`, the hub,
 * and `home-attio`, a spoke for whoever has Attio connected.
 */
const skills: readonly ShippedSkill[] = [
  { name: "home-attio", text: homeAttio },
  { name: "home-draft", text: homeDraft },
  { name: "home-triage", text: homeTriage },
];
export default skills;
